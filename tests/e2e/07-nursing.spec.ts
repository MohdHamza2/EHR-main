// Version 1.3: the nurse's medicines round, fluid chart and handover; the printed prescription; a study sent by a scanner gateway.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { phantomStudy } from "../../src/lib/dicom-fixture";
import { buildRelated } from "../../src/lib/multipart";
import { as, done, openChart } from "./helpers";

/** Serious or critical accessibility findings, and how far the page is wider than a phone. Both should be nothing. */
async function quality(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await page.setViewportSize({ width: 375, height: 812 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.setViewportSize({ width: 1280, height: 720 });
  return { serious: violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes[0].target.join(" ")}`), overflow: Math.max(0, overflow - 1) };
}

test("a nurse runs the medicines round, cannot double a dose, charts fluids and hands over to the next shift", async ({ browser }) => {
  const nurse = await as(browser, "nurse");
  await openChart(nurse, "Devi", "care");
  const beds = await nurse.getByLabel("Bed").locator("option").allTextContents();
  await nurse.getByLabel("Bed").selectOption({ label: beds.find((b) => /bed \d/.test(b))! });
  await nurse.getByLabel("Reason for admission").fill("Observation after a fall at home");
  await nurse.getByRole("button", { name: "Admit to hospital" }).click();
  await nurse.waitForURL(/\/wards\/stay\//);

  const round = nurse.getByRole("region", { name: "Medicines round" });
  await expect(round).toContainText("Levothyroxine 50 mcg tablet");
  await expect(round).toContainText("due now");
  await round.getByRole("button", { name: "Record dose" }).click();
  await expect(round).toContainText("not due yet");
  await expect(round).toContainText(/Last given .* by Priya Nair/);
  await round.getByRole("button", { name: "Record dose" }).click(); // the same dose again, minutes later
  await expect(round.locator('p[role="alert"]')).toContainText("this one is early");
  await round.getByLabel("What happened with Levothyroxine 50 mcg tablet").selectOption("REFUSED");
  await round.getByRole("button", { name: "Record dose" }).click();
  await expect(round.locator('p[role="alert"]')).toContainText("Say why the dose was not given");
  await round.getByText(/Doses recorded during this stay \(1\)/).click();
  await expect(round.getByRole("listitem").filter({ hasText: "Given" }).last()).toContainText("Priya Nair");

  const fluids = nurse.getByRole("region", { name: /Fluid balance/ });
  await fluids.getByLabel("What").selectOption("IV");
  await fluids.getByLabel("Volume (mL)").fill("500");
  await fluids.getByRole("button", { name: "Add to chart" }).click();
  await expect(fluids.getByRole("row").filter({ hasText: "Intravenous" })).toContainText("500 mL");
  await fluids.getByLabel("What").selectOption("URINE");
  await fluids.getByLabel("Volume (mL)").fill("200");
  await fluids.getByRole("button", { name: "Add to chart" }).click();
  await expect(fluids).toContainText("+300 mL");
  await fluids.getByRole("row").filter({ hasText: "Urine" }).getByRole("button", { name: "Remove" }).click();
  await expect(fluids).toContainText("+500 mL");

  const plan = nurse.getByRole("region", { name: "Nursing care plan" });
  await plan.getByLabel("Need", { exact: true }).fill("Risk of falling");
  await plan.getByLabel("Aim", { exact: true }).fill("No fall during this stay");
  await plan.getByLabel("What is to be done").fill("Call bell within reach, bed at lowest height");
  await plan.getByRole("button", { name: "Add to care plan" }).click();
  const needs = plan.getByRole("list", { name: "Open needs" });
  await expect(needs).toContainText("next review by");
  await plan.getByLabel(/How is it now: Risk of falling/).selectOption("WORSE");
  await plan.getByRole("button", { name: "Record review" }).click();
  await expect(plan.locator('p[role="alert"]')).toContainText("Say in a few words what is worse");
  await plan.getByLabel(/How is it now: Risk of falling/).selectOption("WORSE");
  await plan.getByLabel(/^Note/).fill("Unsteady on standing; physician told");
  await plan.getByRole("button", { name: "Record review" }).click();
  await expect(needs).toContainText("Unsteady on standing; physician told");

  const handover = nurse.getByRole("region", { name: "Shift handover" });
  await handover.getByLabel(/Handover for the next shift/).fill("Situation: admitted after a fall, comfortable. Assessment: observations stable. Recommendation: repeat observations at 22:00.");
  await handover.getByRole("button", { name: "Save handover" }).click();
  await done(nurse, /Handover saved/);
  await nurse.reload(); // the saved handover is in the database, not just on the screen
  await expect(nurse.getByRole("region", { name: "Shift handover" }).getByRole("article")).toContainText("repeat observations at 22:00");
  await expect(nurse.getByRole("region", { name: "Nursing care plan" }).getByRole("list", { name: "Open needs" })).toContainText(/worse.*Unsteady on standing/);
  await nurse.screenshot({ path: "test-results/evidence/nursing-round.png", fullPage: true });
  expect(await quality(nurse)).toEqual({ serious: [], overflow: 0 }); // accessible, and usable on a phone at the bedside

  await nurse.goto("/wards");
  await expect(nurse.getByRole("listitem").filter({ hasText: "Lakshmi Devi" })).not.toContainText("overdue");
  await nurse.context().close();
});

test("a prescription prints from the chart and from the patient's own portal, and nobody else's", async ({ browser }) => {
  const doctor = await as(browser, "doctor");
  const id = await openChart(doctor, "Verma", "medications");
  await doctor.getByRole("link", { name: "Print prescription" }).click();
  const sheet = doctor.getByRole("article");
  await expect(sheet.getByRole("heading", { name: "Prescription" })).toBeVisible();
  await expect(sheet).toContainText("Metformin 500 mg tablet");
  await expect(sheet).toContainText("Allergies: Penicillin");
  expect(await quality(doctor)).toEqual({ serious: [], overflow: 0 });
  await doctor.emulateMedia({ media: "print" });
  await expect(doctor.getByRole("button", { name: "Print" })).toBeHidden(); // buttons and the menu stay off the paper
  await expect(doctor.getByRole("link", { name: "← Back to the chart" })).toBeHidden();
  await doctor.screenshot({ path: "test-results/evidence/prescription-print.png", fullPage: true });

  const patient = await as(browser, "asha");
  await patient.goto("/portal");
  await patient.getByRole("link", { name: "Print my prescription" }).click();
  await expect(patient.getByRole("article")).toContainText("Metformin 500 mg tablet");
  const other = await as(browser, "farhan");
  expect(await (await other.request.get(`/patients/${id}/prescription`)).text()).not.toContain("Metformin");
  await other.goto("/portal/prescription");
  await expect(other.getByRole("article")).not.toContainText("Metformin");
  for (const p of [doctor, patient, other]) await p.context().close();
});

test("a scanner gateway stores a study over DICOMweb only with the key and two matching identifiers", async ({ browser, request }) => {
  const send = (key: string, dob: string, seed: number) => request.post("/api/dicomweb/studies", {
    data: Buffer.from(buildRelated(phantomStudy("SH0000000004", 3, 64, seed, dob), "e2e-boundary")),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": 'multipart/related; type="application/dicom"; boundary=e2e-boundary' },
  });
  const key = process.env.DICOMWEB_API_KEY!;
  expect((await send("wrong-key", "19750130", 4401)).status()).toBe(401);
  expect((await send(key, "19990101", 4401)).status()).toBe(409); // right record number, wrong date of birth
  const stored = await send(key, "19750130", 4401);
  expect(stored.status()).toBe(200);
  expect((await stored.json())["00081199"].Value).toHaveLength(3);
  // 40 slices of 512 x 512 is about 21 MB: more than the 16 MB at which the proxy would cut a request short
  const big = await request.post("/api/dicomweb/studies", { data: Buffer.from(buildRelated(phantomStudy("SH0000000004", 40, 512, 4402, "19750130"), "e2e-boundary")), headers: { Authorization: `Bearer ${key}`, "Content-Type": 'multipart/related; type="application/dicom"; boundary=e2e-boundary' } });
  expect([big.status(), (await big.json())["00081199"]?.Value.length]).toEqual([200, 40]);
  expect((await request.post("/api/dicomweb/studies", { data: "not multipart", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/dicom" } })).status()).toBe(415);

  const nurse = await as(browser, "nurse");
  await openChart(nurse, "Devi", "imaging");
  await expect(nurse.getByText(/3 images?/).first()).toBeVisible();
  await nurse.context().close();
});
