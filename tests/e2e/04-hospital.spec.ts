// Wards, discharge, billing and the patient's own view of it; restricted records; referrals.
import { expect, test } from "@playwright/test";
import { as, done, openChart } from "./helpers";

test("a patient is admitted, moved, discharged with a signed summary, billed, pays, and sees the bill", async ({ browser }) => {
  const nurse = await as(browser, "nurse");
  await openChart(nurse, "Verma", "care");
  await nurse.getByLabel("Bed").selectOption({ label: "Medical Ward A · bed 2" });
  await nurse.getByLabel("Reason for admission").fill("Poorly controlled diabetes, for insulin start");
  await nurse.getByRole("button", { name: "Admit to hospital" }).click();
  await nurse.waitForURL(/\/wards\/stay\//);
  const stayUrl = nurse.url();
  await expect(nurse.getByText("in hospital · day 1")).toBeVisible();
  await expect(nurse.getByText("A physician writes the discharge summary and ends the stay.")).toBeVisible(); // a nurse cannot discharge

  await nurse.getByLabel("New bed").selectOption({ label: "Intensive Care · bed 1" });
  await nurse.getByRole("button", { name: "Move patient" }).click();
  await done(nurse, /Patient moved/);
  await expect(nurse.getByText(/Medical Ward A bed 2 → Intensive Care bed 1/)).toBeVisible();
  expect(await (await nurse.request.get(stayUrl.replace("/wards/stay/", "/api/hl7/adt/"))).text()).toMatch(/ADT\^A02\^ADT_A02[\s\S]*PV1\|1\|I\|Intensive Care\^\^1\|\|\|Medical Ward A\^\^2/);

  await nurse.goto("/wards");
  const bed = nurse.getByRole("listitem").filter({ hasText: "Asha Verma" });
  await expect(bed).toContainText("occupied · day 1");
  await expect(nurse.getByRole("region", { name: "Medical Ward A" }).getByRole("listitem").filter({ hasText: /^Bed 2/ })).toContainText("being cleaned");
  await nurse.screenshot({ path: "test-results/evidence/bed-board.png", fullPage: true });

  const doctor = await as(browser, "doctor");
  await doctor.goto(stayUrl);
  await doctor.getByLabel("Discharge summary").fill("short");
  await doctor.getByRole("button", { name: "Sign summary and discharge" }).click();
  await expect(doctor.locator('p[role="alert"]')).toBeVisible(); // a one-word summary is refused
  await doctor.getByLabel("Discharge summary").fill("Admitted for insulin start. Blood sugars settled on basal insulin. Taught to self-inject. No hypoglycaemia.");
  await doctor.getByLabel("Follow-up").fill("Diabetes clinic in two weeks");
  await doctor.getByRole("button", { name: "Sign summary and discharge" }).click();
  await expect(doctor.getByRole("heading", { name: "Discharge summary" })).toBeVisible();
  await expect(doctor.getByText("Blood sugars settled on basal insulin.")).toBeVisible();
  expect(await (await doctor.request.get(stayUrl.replace("/wards/stay/", "/api/hl7/adt/"))).text()).toContain("ADT^A03^ADT_A03");

  const desk = await as(browser, "frontdesk");
  // Version 1.27: the desk finds her on the list of patients with services not yet billed, which says how much and not what
  await desk.goto("/billing");
  await desk.getByRole("link", { name: "Patients with services not yet billed" }).click();
  await expect(desk.getByRole("heading", { level: 1, name: "Not yet billed" })).toBeVisible();
  const owed = desk.locator("section[aria-labelledby=owed]").getByRole("listitem").filter({ hasText: "Verma, Asha" });
  await expect(owed).toContainText(/\d+ services?, the oldest on/);
  await expect(owed).toContainText("at the clinic's prices");
  await expect(desk.locator("main")).not.toContainText("Intensive Care");
  await desk.screenshot({ path: "test-results/evidence/not-yet-billed.png", fullPage: true });
  // her invoices, to look at before anything is charged again: none yet
  await owed.getByRole("link", { name: "Invoices of this patient" }).click();
  await expect(desk.getByRole("heading", { name: /^Invoices of Verma, Asha/ })).toBeVisible();
  await expect(desk.getByRole("region", { name: /^Invoices of Verma, Asha/ })).toContainText("No invoices here.");
  await desk.goBack();
  await owed.getByRole("button", { name: "Start invoice" }).click();
  await desk.waitForURL(/\/billing\/c/);
  const stay = desk.getByRole("listitem").filter({ hasText: "Intensive Care:" });
  await expect(stay).toContainText("₹9,000.00");
  // Version 1.28: a service that is not to be charged is marked with the reason, leaves the list, and can be put back
  const offered = await desk.getByRole("region", { name: "Not yet billed" }).getByRole("listitem").count();
  await stay.locator("summary").click();
  await stay.getByLabel("Why it is not to be billed").fill("The insurer is charged for this stay directly");
  await stay.getByRole("button", { name: "Mark as not to be billed" }).click();
  const marked = desk.getByRole("region", { name: "Marked as not to be billed" });
  await expect(marked).toContainText("Intensive Care:");
  await expect(marked).toContainText("The insurer is charged for this stay directly");
  await expect(desk.getByRole("listitem").filter({ hasText: "Intensive Care:" }), "only among the marked ones").toHaveCount(1);
  await desk.screenshot({ path: "test-results/evidence/not-to-be-billed.png", fullPage: true });
  await desk.goto("/billing/unbilled");
  await expect(owed, "listed only while something of hers is still waiting").toHaveCount(offered > 1 ? 1 : 0);
  const decided = desk.getByRole("region", { name: "Marked as not to be billed" });
  await expect(decided.getByRole("listitem").filter({ hasText: "Verma, Asha" })).toContainText("₹9,000.00 · The insurer is charged for this stay directly");
  await expect(decided, "who and how much, never what").not.toContainText("Intensive Care");
  await desk.screenshot({ path: "test-results/evidence/not-to-be-billed-list.png", fullPage: true });
  await desk.goBack();
  await marked.getByRole("button", { name: "Offer it for billing again" }).click();
  await expect(marked).toHaveCount(0);
  await stay.getByRole("button", { name: "Add" }).click();
  await expect(desk.getByRole("listitem").filter({ hasText: "Intensive Care:" })).toHaveCount(0); // billable once
  await desk.getByLabel("From the price list").selectOption({ label: "Consultation · ₹500.00" });
  await desk.getByRole("button", { name: "Add line" }).click();
  await expect(desk.getByRole("row", { name: /Total/ })).toContainText("₹9,500.00");
  await desk.getByRole("button", { name: "Issue invoice" }).click();
  await expect(desk.getByText("awaiting payment")).toBeVisible();
  await desk.getByLabel("Amount (₹)").fill("99999");
  await desk.getByRole("button", { name: "Record payment" }).click();
  await expect(desk.getByText("Only ₹9,500.00 is owed")).toBeVisible();
  await desk.getByLabel("Amount (₹)").fill("4000");
  await desk.getByLabel("Paid by").selectOption("UPI");
  await desk.getByRole("button", { name: "Record payment" }).click();
  await expect(desk.getByRole("row", { name: /Owed/ })).toContainText("₹5,500.00");
  await desk.getByLabel("Amount (₹)").fill("5500");
  await desk.getByRole("button", { name: "Record payment" }).click();
  await expect(desk.getByText("paid", { exact: true })).toBeVisible();
  await desk.screenshot({ path: "test-results/evidence/invoice-paid.png", fullPage: true });
  // the receipt on paper, with Hindi beside the fixed headings and nothing else translated
  await desk.goto(`${desk.url().replace(/[?#].*$/, "")}/print?lang=hi`);
  const receipt = desk.getByRole("article");
  await expect(receipt.getByRole("heading", { level: 1 })).toContainText("Receipt · रसीद");
  await expect(receipt.getByRole("columnheader", { name: /Amount/ })).toContainText("राशि");
  await expect(receipt).toContainText("a native speaker has not yet checked");
  await desk.screenshot({ path: "test-results/evidence/receipt-hindi.png", fullPage: true });
  // a credit note for the consultation that did not take place, then the refund of what was overpaid
  await desk.goto(desk.url().replace(/\/print.*$/, ""));
  await desk.getByText("Write a credit note").click();
  await desk.getByLabel("Amount to take off (₹)").fill("500");
  await desk.getByLabel("Reason for the credit note").fill("Consultation did not take place");
  await desk.getByRole("button", { name: "Write credit note" }).click();
  await expect(desk.getByRole("heading", { name: "Refund ₹500.00" })).toBeVisible();
  await desk.getByLabel("Reason for the refund").fill("Consultation did not take place");
  await desk.getByRole("button", { name: "Record refund" }).click();
  await expect(desk.getByRole("row", { name: /Refunded/ })).toContainText("₹500.00");
  await expect(desk.getByRole("heading", { name: /^Refund ₹/ })).toHaveCount(0);
  await desk.screenshot({ path: "test-results/evidence/invoice-refund.png", fullPage: true });
  // the billing desk has no way into the chart
  await desk.goto("/patients?q=Verma");
  await desk.getByRole("link", { name: /^Verma,/ }).click();
  await expect(desk.getByText("Clinical information is limited to the care team.")).toBeVisible();

  const patient = await as(browser, "asha");
  await patient.goto("/portal/bills");
  await expect(patient.getByRole("article")).toContainText("Intensive Care:");
  await expect(patient.getByRole("article")).toContainText("₹9,500.00");
  await expect(patient.getByRole("article").getByText("paid", { exact: true })).toBeVisible();
  for (const p of [nurse, doctor, desk, patient]) await p.context().close();
});

test("a restricted record asks for a reason before it opens, and the patient can see who opened it and why", async ({ browser }) => {
  const doctor = await as(browser, "doctor");
  const id = await openChart(doctor, "Khan", "record");
  await doctor.getByRole("button", { name: "Restrict this record" }).click();
  await expect(doctor.getByRole("heading", { name: "Restricted record" })).toBeVisible(); // even the person who restricted it must give a reason

  const nurse = await as(browser, "nurse");
  await nurse.goto(`/patients/${id}`);
  await expect(nurse.getByRole("heading", { name: "Restricted record" })).toBeVisible();
  expect((await doctor.request.get(`/api/fhir/Patient/${id}/$everything`)).status()).toBe(423); // the export is closed too
  await nurse.getByLabel("Why do you need this record?").fill("Asthma review in clinic this morning");
  await nurse.getByRole("button", { name: "Open the record" }).click();
  await expect(nurse.getByRole("heading", { level: 1 })).toContainText("Farhan Khan");
  await expect(nurse.getByText("restricted record")).toBeVisible();

  const patient = await as(browser, "farhan");
  await patient.goto("/portal/access");
  await expect(patient.getByText(/Asthma review in clinic this morning/)).toBeVisible();

  await doctor.getByLabel("Why do you need this record?").fill("Removing the restriction after the test");
  await doctor.getByRole("button", { name: "Open the record" }).click();
  await expect(doctor.getByRole("heading", { level: 1 })).toContainText("Farhan Khan"); // the reason is saved before the next page is asked for
  await doctor.goto(`/patients/${id}?tab=record`);
  await doctor.getByRole("button", { name: "Remove the restriction" }).click();
  await expect(doctor.getByRole("button", { name: "Restrict this record" })).toBeVisible();
  for (const p of [nurse, doctor, patient]) await p.context().close();
});

test("a referral letter is written, printed from its own page, and closed with the specialist's advice", async ({ browser }) => {
  const doctor = await as(browser, "doctor");
  await openChart(doctor, "Iyer", "care");
  await doctor.getByText("New referral").click();
  await doctor.getByLabel("Specialty").fill("Cardiology");
  await doctor.getByLabel("What are you asking the specialist?").fill("Atrial fibrillation: is ablation an option?");
  await doctor.getByLabel("Urgency").selectOption("URGENT");
  await doctor.getByLabel("Letter").fill("Dear colleague, this 61-year-old man has persistent atrial fibrillation on warfarin and bisoprolol. Please advise on rhythm control.");
  await doctor.getByRole("button", { name: "Sign and save referral" }).click();
  await done(doctor, /Referral saved/);
  await doctor.getByRole("listitem").filter({ hasText: "Cardiology" }).getByRole("link", { name: "Open" }).click();
  await expect(doctor.getByRole("heading", { name: "Referral to Cardiology" })).toBeVisible();
  await expect(doctor.getByText("awaiting an answer")).toBeVisible();
  await doctor.getByLabel("What the specialist advised").fill("Suitable for ablation. Listed for the procedure; continue warfarin.");
  await doctor.getByRole("button", { name: "Save answer and close" }).click();
  await expect(doctor.getByText("completed")).toBeVisible();
  await expect(doctor.getByText("Suitable for ablation.")).toBeVisible();
  await doctor.context().close();
});
