// Layout on phone, tablet and desktop; accessibility; keyboard use; and how long the main screens take.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { auth, type Role } from "./helpers";

const SCREENS: [Role | null, string][] = [[null, "/login"], ["doctor", "/"], ["doctor", "/patients"], ["doctor", "/wards"], ["doctor", "/knowledge"], ["frontdesk", "/billing"], ["frontdesk", "/billing/unbilled"], ["frontdesk", "/schedule"], ["frontdesk", "/patients/deaths"], ["frontdesk", "/schedule/recalls"], ["lab", "/lab"], ["pharmacist", "/pharmacy/stock"], ["pharmacist", "/pharmacy/orders"], ["admin", "/admin"], ["admin", "/ai"], ["asha", "/portal"], ["asha", "/portal/bills"]];
const SIZES = { phone: { width: 375, height: 812 }, tablet: { width: 768, height: 1024 }, desktop: { width: 1440, height: 900 } };

for (const [size, viewport] of Object.entries(SIZES)) {
  test(`every main screen fits a ${size} without sideways scrolling`, async ({ browser }) => {
    for (const [role, path] of SCREENS) {
      const ctx = await browser.newContext({ viewport, ...(role ? { storageState: auth(role) } : {}) });
      const page = await ctx.newPage();
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${path} is ${overflow}px wider than a ${size}`).toBeLessThanOrEqual(1);
      if (path === "/" || path === "/portal") await page.screenshot({ path: `test-results/evidence/${size}${path === "/" ? "-today" : "-portal"}.png`, fullPage: true });
      await ctx.close();
    }
  });
}

test("no serious accessibility problems on the main screens and a patient chart (axe, WCAG 2.1 A and AA)", async ({ browser }) => {
  test.setTimeout(180_000);
  const found: string[] = [];
  const scan = async (role: Role | null, path: string) => {
    const ctx = await browser.newContext(role ? { storageState: auth(role) } : {});
    const page = await ctx.newPage();
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    for (const v of violations.filter((x) => x.impact === "serious" || x.impact === "critical")) found.push(`${path}: ${v.id} (${v.nodes.length}) ${v.nodes[0].target.join(" ")}`);
    return { page, ctx };
  };
  for (const [role, path] of SCREENS) await (await scan(role, path)).ctx.close();
  const { page, ctx } = await scan("doctor", "/patients?q=Iyer");
  const href = await page.getByRole("link", { name: /^Iyer,/ }).getAttribute("href");
  await ctx.close();
  for (const tab of ["summary", "vitals", "medications", "results", "imaging", "notes", "care", "record"]) await (await scan("doctor", `${href}?tab=${tab}`)).ctx.close();
  expect(found, found.join("\n")).toEqual([]);
});

test("sign-in and the main menu work from the keyboard alone", async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/login");
  await page.keyboard.press("Tab");
  for (let i = 0; i < 6 && !(await page.getByLabel("Email").evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press("Tab");
  await page.keyboard.type("lab@sanativa.health");
  await page.keyboard.press("Tab");
  await page.keyboard.type(process.env.SEED_PASSWORD!);
  await page.keyboard.press("Enter");
  await page.waitForURL((u) => u.pathname === "/lab");
  // every menu link can be reached with Tab and shows where the focus is
  const seen = new Set<string>();
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press("Tab");
    const info = await page.evaluate(() => { const a = document.activeElement as HTMLElement; const s = getComputedStyle(a); return { href: a.getAttribute("href"), ring: s.outlineStyle !== "none" || s.boxShadow !== "none" }; });
    if (info.href) { seen.add(info.href); expect(info.ring, `focus is visible on ${info.href}`).toBe(true); }
  }
  expect([...seen]).toContain("/lab");
  await page.keyboard.press("Shift+Tab");
  await page.context().close();
});

test("the main screens answer quickly", async ({ browser }) => {
  const timings: string[] = [];
  for (const [role, path] of [["doctor", "/"], ["doctor", "/patients"], ["doctor", "/wards"], ["frontdesk", "/billing"], ["lab", "/lab"], ["asha", "/portal"]] as [Role, string][]) {
    const ctx = await browser.newContext({ storageState: auth(role) });
    const page = await ctx.newPage();
    await page.goto(path); // first visit warms the route
    await page.goto(path);
    const t = await page.evaluate(() => { const n = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming; return { server: Math.round(n.responseStart - n.requestStart), loaded: Math.round(n.loadEventEnd - n.startTime) }; });
    timings.push(`${path} as ${role}: server ${t.server} ms, loaded ${t.loaded} ms`);
    expect(t.server, `${path} server time`).toBeLessThan(1500);
    expect(t.loaded, `${path} load time`).toBeLessThan(4000);
    await ctx.close();
  }
  console.log(timings.join("\n"));
});
