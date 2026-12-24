// Version 1.5: the papers a patient takes home (visit summary, discharge summary, bill) and a report typed at the bench.
import { expect, test } from "@playwright/test";
import { as, openChart } from "./helpers";

test("the visit summary, discharge summary and bill print on one layout, for staff and for the patient they belong to", async ({ browser }) => {
  const patient = await as(browser, "asha"); // seen, admitted, discharged and billed earlier in this run
  await patient.goto("/portal");
  await patient.getByRole("region", { name: "After my visits" }).getByRole("link", { name: "Open to print" }).first().click();
  const sheet = patient.getByRole("article");
  await expect(sheet.getByRole("heading", { name: "Visit summary" })).toBeVisible();
  await expect(sheet).toContainText("Keep taking your tablets every day");
  await expect(sheet.getByRole("heading", { name: "Your medicines now" })).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Your next appointments" })).toBeVisible();
  const visit = new URL(patient.url()).pathname;
  await patient.emulateMedia({ media: "print" });
  await expect(patient.getByRole("link", { name: "← Back" })).toBeHidden(); // the menu and buttons stay off the paper
  await expect(patient.getByRole("button", { name: "Print" })).toBeHidden();
  await expect(patient.getByText("This portal is not monitored around the clock")).toBeHidden();
  await patient.screenshot({ path: "test-results/evidence/visit-summary-print.png", fullPage: true });
  await patient.emulateMedia({ media: "screen" });

  await patient.goto("/portal");
  await patient.getByText(/Read the discharge summary/).first().click();
  await patient.getByRole("link", { name: "Open to print" }).filter({ visible: true }).last().click();
  await expect(sheet.getByRole("heading", { name: "Discharge summary" })).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Follow-up" })).toBeVisible();
  await expect(sheet).toContainText("Signed by Dr.");
  const stay = new URL(patient.url()).pathname;
  await patient.emulateMedia({ media: "print" });
  await patient.screenshot({ path: "test-results/evidence/discharge-summary-print.png", fullPage: true });
  await patient.emulateMedia({ media: "screen" });

  await patient.goto("/portal/bills");
  await patient.getByRole("link", { name: "Open to print" }).first().click();
  await expect(sheet.getByRole("heading", { name: /^(Receipt|Bill)$/ })).toBeVisible();
  await expect(sheet).toContainText(/INV-\d{6}/);
  await expect(sheet.getByRole("row", { name: /Total/ })).toContainText("₹");
  const bill = new URL(patient.url()).pathname;
  await patient.emulateMedia({ media: "print" });
  await patient.screenshot({ path: "test-results/evidence/bill-print.png", fullPage: true });

  const other = await as(browser, "farhan"); // another patient gets none of them
  for (const path of [visit, stay, bill]) expect((await other.request.get(path)).status(), path).toBe(404);

  const [noteId, stayId, billId] = [visit, stay, bill].map((p) => p.split("/").pop()!);
  const doctor = await as(browser, "doctor"); // staff print the same papers from the record
  const id = await openChart(doctor, "Verma");
  await doctor.goto(`/patients/${id}/visit/${noteId}`);
  await expect(doctor.getByRole("article").getByRole("heading", { name: "Visit summary" })).toBeVisible();
  await doctor.goto(`/wards/stay/${stayId}`);
  await doctor.getByRole("link", { name: "Print for the patient" }).click();
  await expect(doctor.getByRole("article").getByRole("heading", { name: "Discharge summary" })).toBeVisible();
  const desk = await as(browser, "frontdesk");
  await desk.goto(`/billing/${billId}`);
  await desk.getByRole("link", { name: /Print (receipt|bill)/ }).click();
  await expect(desk.getByRole("article")).toContainText(/INV-\d{6}/);
  // and each only where their work needs it
  expect(await (await desk.request.get(`/patients/${id}/visit/${noteId}`)).text()).not.toContain("Keep taking your tablets");
  expect(await (await desk.request.get(`/wards/stay/${stayId}/summary`)).text()).not.toContain("Follow-up");
  expect(await (await doctor.request.get(`/billing/${billId}/print`)).text()).not.toMatch(/INV-\d{6}/);
  for (const p of [patient, other, doctor, desk]) await p.context().close();
});

test("the bench types a culture report against an order, and it waits for a physician to read", async ({ browser }) => {
  const doctor = await as(browser, "doctor");
  await openChart(doctor, "Khan", "results");
  await doctor.getByLabel("Urine culture and sensitivity").check();
  await doctor.getByRole("button", { name: "Order tests" }).click();

  const lab = await as(browser, "lab");
  await lab.goto("/lab");
  const waiting = lab.getByRole("article").filter({ hasText: "Khan" }).filter({ hasText: "Urine culture and sensitivity: write the report" });
  const before = await waiting.count();
  const order = waiting.last();
  await order.getByText("Urine culture and sensitivity: write the report").click();
  await order.getByLabel("Specimen").fill("Mid-stream urine");
  await order.getByLabel("Report", { exact: true }).fill("Significant growth of a single organism.");
  await order.getByLabel(/Organisms and sensitivities/).fill("ampicillin R"); // a sensitivity with no organism is refused in words
  await order.getByRole("button", { name: "File report" }).click();
  await expect(order.getByRole("alert")).toContainText("no organism is named above it");
  await order.getByLabel(/Organisms and sensitivities/).fill("Escherichia coli | >100,000 CFU/mL\nampicillin R\nnitrofurantoin S 16");
  await lab.screenshot({ path: "test-results/evidence/bench-culture-entry.png", fullPage: true });
  await order.getByRole("button", { name: "File report" }).click();
  await expect(waiting, "the order leaves the bench queue once its report is filed").toHaveCount(before - 1);

  await doctor.goto("/results?list=reports");
  const report = doctor.getByRole("article", { name: /Urine culture and sensitivity/ }).filter({ hasText: "Khan" });
  await expect(report).toContainText("Escherichia coli");
  await expect(report).toContainText(">100,000 CFU/mL");
  await expect(report.getByRole("row", { name: /nitrofurantoin/ })).toContainText("S · sensitive");
  await expect(report.getByRole("row", { name: /nitrofurantoin/ })).toContainText("16");
  await report.getByRole("button", { name: "I have read this report" }).click();
  await expect(doctor.getByRole("article", { name: /Urine culture and sensitivity/ }).filter({ hasText: "Khan" })).toHaveCount(0);
  for (const p of [doctor, lab]) await p.context().close();
});

// Version 1.6: the ABHA check, in practice mode (the browser tests run with ABDM_MODE=mock; nothing leaves the machine).
test("the front desk checks an ABHA number with a code, and the screen says plainly that practice mode verified nothing", async ({ browser }) => {
  const desk = await as(browser, "frontdesk");
  await desk.goto("/patients?q=Khan");
  await desk.getByRole("link", { name: /^Khan,/ }).click();
  await desk.getByLabel("ABHA number (optional)").fill("91-0000-0000-0041");
  await desk.getByRole("button", { name: "Save details" }).click();
  await expect(desk.getByText("Details saved.")).toBeVisible();
  const check = desk.getByRole("region", { name: "ABHA number check" });
  await expect(check).toContainText("This number has not been checked with ABDM.");
  await check.getByRole("button", { name: "Send a code to the patient's phone" }).click();
  await expect(check).toContainText("Practice mode: nothing was sent.");
  await check.getByLabel("Code the patient received").fill("000000");
  await check.getByRole("button", { name: "Check the code" }).click();
  await expect(check.getByRole("alert")).toContainText("That code is not right.");
  await check.getByLabel("Code the patient received").fill("123456");
  await check.getByRole("button", { name: "Check the code" }).click();
  await expect(check).toContainText("Practice check finished. This is not a real verification.");
  await desk.screenshot({ path: "test-results/evidence/abha-practice-check.png", fullPage: true });
  await desk.reload();
  await expect(desk.getByRole("region", { name: "ABHA number check" })).toContainText(/Practice check on .* No real verification has been made\./);
  await desk.context().close();
});
