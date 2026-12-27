// Version 1.18: operating theatre lists. An administrator sets a theatre up, a physician books from the chart, a nurse records the three pauses.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { as, done, openChart } from "./helpers";

/** Serious or critical accessibility findings, and how far the page is wider than a phone. Both should be nothing. */
async function quality(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await page.setViewportSize({ width: 375, height: 812 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.setViewportSize({ width: 1280, height: 720 });
  return { serious: violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes[0].target.join(" ")}`), overflow: Math.max(0, overflow - 1) };
}

test("a theatre is set up, an operation is booked from the chart, and the team records sign in, time out and sign out in order", async ({ browser }) => {
  const admin = await as(browser, "admin");
  await admin.goto("/theatre");
  const setup = admin.getByRole("region", { name: "Theatre set-up" });
  await setup.getByLabel("Name").fill("Theatre 1");
  await setup.getByRole("button", { name: "Add theatre" }).click();
  await expect(setup.getByRole("listitem").filter({ hasText: "Theatre 1" })).toContainText("0 operations still to come");
  await expect(admin.getByRole("navigation", { name: "Day" }), "the administrator reads no list").toHaveCount(0);
  await admin.context().close();

  const doctor = await as(browser, "doctor");
  // the list's own "today", so the test does not depend on the clock of the machine that runs it
  await doctor.goto("/theatre");
  const previous = new URL((await doctor.getByRole("link", { name: "← Previous" }).getAttribute("href"))!, "http://x").searchParams.get("day")!;
  const today = new Date(new Date(`${previous}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
  await openChart(doctor, "Sharma", "care");
  const ops = doctor.getByRole("region", { name: "Operations" });
  await ops.getByLabel("Operation", { exact: true }).fill("Repair of inguinal hernia");
  await ops.getByLabel("Side").selectOption("RIGHT");
  await ops.getByLabel("Anaesthesia").selectOption("SPINAL");
  await ops.getByLabel("Planned start").fill(`${today}T08:00`);
  await ops.getByLabel("Minutes").fill("45");
  await ops.getByRole("button", { name: "Book operation" }).click();
  await done(doctor, /Operation booked/);
  await expect(ops.getByRole("listitem").first()).toContainText("side: Right");
  // a second operation for the same patient at an overlapping time is refused
  await ops.getByLabel("Operation", { exact: true }).fill("A second operation");
  await ops.getByLabel("Side").selectOption("NONE");
  await ops.getByLabel("Anaesthesia").selectOption("LOCAL");
  await ops.getByLabel("Planned start").fill(`${today}T08:30`);
  await ops.getByRole("button", { name: "Book operation" }).click();
  await expect(ops.locator('p[role="alert"]')).toContainText("already has an operation booked at that time");
  await doctor.context().close();

  const nurse = await as(browser, "nurse");
  await nurse.goto("/theatre");
  const row = nurse.getByRole("region", { name: "Theatre 1" }).getByRole("listitem").filter({ hasText: "Sharma" });
  await expect(row).toContainText("Repair of inguinal hernia · side: Right · anaesthesia: Spinal or epidural");
  await expect(row).toContainText("booked");
  await expect(row.getByText("Sign in, before anaesthesia")).toBeVisible();
  await row.getByRole("checkbox").check();
  await row.getByRole("button", { name: "Record sign in" }).click();
  await expect(row).toContainText("in theatre");
  await expect(row).toContainText(/Sign in .* by Priya Nair/);
  await expect(row.getByText("Move Sunita Sharma"), "it has started, so it is not moved").toHaveCount(0);
  await expect(row.getByText("Time out, before the first cut")).toBeVisible();
  await nurse.screenshot({ path: "test-results/evidence/theatre-list.png", fullPage: true });
  expect(await quality(nurse)).toEqual({ serious: [], overflow: 0 });
  await row.getByRole("checkbox").check();
  await row.getByRole("button", { name: "Record time out" }).click();
  await expect(row.getByText("Cancel the operation of Sunita Sharma"), "after the first cut it is finished, not cancelled").toHaveCount(0);
  await row.getByRole("checkbox").check();
  await row.getByRole("button", { name: "Record sign out" }).click();
  await expect(row).toContainText("done");
  await nurse.reload(); // in the database, not only on the screen
  await expect(nurse.getByRole("region", { name: "Theatre 1" }).getByRole("listitem").filter({ hasText: "Sharma" })).toContainText(/sign out .* by Priya Nair/);
  await openChart(nurse, "Sharma", "care");
  await expect(nurse.getByRole("region", { name: "Operations" }).getByRole("listitem").first()).toContainText("done");
  await nurse.context().close();

  const desk = await as(browser, "frontdesk");
  await desk.goto("/theatre");
  await expect(desk.getByText("Repair of inguinal hernia"), "the front desk has no theatre list").toHaveCount(0);
  await expect(desk.getByRole("link", { name: "Theatre" })).toHaveCount(0);
  await desk.context().close();
});
