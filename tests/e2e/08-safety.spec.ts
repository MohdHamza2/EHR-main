// Version 1.4: a laboratory result that could not be filed reaches a clinician; a high-alert medicine needs a second
// person; the prescriber sees how the ward will read the instructions; the audit log is checked against a receipt;
// a patient reads their own discharge summary.
import { expect, test } from "@playwright/test";
import { as, done, openChart } from "./helpers";

test("what a laboratory sends is never lost: a culture is filed whole for a physician to read, and a number that is not one waits on a list", async ({ browser, request }) => {
  const doctor = await as(browser, "doctor");
  const id = await openChart(doctor, "Sharma", "results");
  const mrn = (await doctor.getByText(/MRN SH\d+/).first().innerText()).match(/SH\d+/)![0];
  const dob = (await (await doctor.request.get(`/api/fhir/Patient/${id}/$everything`)).json()).entry[0].resource.birthDate.replace(/-/g, "");
  const key = { Authorization: `Bearer ${process.env.HL7_API_KEY}` };
  const head = (n: string) => [`MSH|^~\\&|LIS|CITY LAB|||20261223120000||ORU^R01|${n}${Date.now()}|P|2.5.1`, `PID|1||${mrn}^^^CLINIC^MR||Sharma^Sunita||${dob}|F`];

  const culture = await request.post("/api/hl7", { headers: key, data: [...head("CUL"), "SPM|1|||UR^Urine, mid-stream", "OBR|1|||630-4^Urine culture^LN",
    "OBX|1|NM|718-7^Haemoglobin^LN||12.9|g/dL|12-15||||F", "OBX|2|CE|11475-1^Organism identified^LN|1|ECO^Escherichia coli^L|||A|||F", "OBX|3|NM|4548-4^HbA1c^LN||>14|%|<5.7|H|||F",
    "OBR|2|||50545-3^Susceptibility panel^LN||||||||||||||||||||||11475-1&Organism identified&LN^1^Escherichia coli", "OBX|1|NM|18864-9^Ampicillin^LN||32|ug/mL||R|||F", "OBX|2|NM|18955-5^Nitrofurantoin^LN||16|ug/mL||S|||F"].join("\r") });
  expect([culture.status(), await culture.text()]).toEqual([200, expect.stringMatching(/1 result imported, 1 report\(s\) in words filed.*1 NOT filed: HbA1c/)]);
  const number = await request.post("/api/hl7", { headers: key, data: [...head("TRO"), "OBR|1|||10839-9^Troponin I^LN", "OBX|1|NM|10839-9^Troponin I^LN||<0.01|ng/mL|||||F"].join("\r") });
  expect([number.status(), await number.text()]).toEqual([400, expect.stringContaining("clinicians have been told")]); // refused, and still not lost

  await doctor.reload(); // on the chart itself: the report as the laboratory sent it, and a notice of what is missing
  await expect(doctor.getByText("Not everything the laboratory sent is here")).toBeVisible();
  const onChart = doctor.getByRole("article", { name: /Urine culture/ });
  await expect(onChart).toContainText("Specimen: Urine, mid-stream");
  await expect(onChart.getByRole("row", { name: /Ampicillin/ })).toContainText("R · resistant");
  await expect(doctor.getByRole("row", { name: /Ampicillin/ }).filter({ hasText: "32" }).locator("xpath=ancestor::section[@aria-labelledby='all-results']"), "a sensitivity is never a number in the results table").toHaveCount(0);

  await doctor.goto("/results?list=reports");
  const report = doctor.getByRole("article", { name: /Urine culture/ });
  await expect(report).toContainText("Sunita Sharma");
  await expect(report.getByRole("row", { name: /Nitrofurantoin/ })).toContainText("S · sensitive");
  await doctor.screenshot({ path: "test-results/evidence/culture-report.png", fullPage: true });
  const nurse = await as(browser, "nurse"); // a nurse reads it; marking it read is the physician's step
  await nurse.goto("/results?list=reports");
  await expect(nurse.getByRole("article", { name: /Urine culture/ })).toContainText("waiting for a physician to read it");
  await expect(nurse.getByRole("button", { name: "I have read this report" })).toHaveCount(0);
  await report.getByLabel(/What was done about Urine culture/).fill("Started nitrofurantoin");
  await report.getByRole("button", { name: "I have read this report" }).click();
  await expect(doctor.getByRole("article", { name: /Urine culture/ })).toHaveCount(0);

  await doctor.goto("/results?list=unfiled");
  const waiting = doctor.getByRole("region", { name: /Sent by a laboratory but not filed/ });
  await expect(waiting.getByRole("listitem").filter({ hasText: "HbA1c" })).toContainText("not a plain number");
  await expect(waiting.getByRole("listitem").filter({ hasText: "Troponin I" })).toContainText("Sunita Sharma");
  await doctor.screenshot({ path: "test-results/evidence/unfiled-results.png", fullPage: true });
  await nurse.goto("/results?list=unfiled");
  await expect(nurse.getByRole("listitem").filter({ hasText: "Troponin I" })).toBeVisible();
  await expect(nurse.getByRole("button", { name: "Mark as dealt with" })).toHaveCount(0);
  const item = doctor.getByRole("listitem").filter({ hasText: "Troponin I" });
  await item.getByLabel(/What was done about Troponin I/).fill("Phoned the laboratory: below their limit. No action needed.");
  await item.getByRole("button", { name: "Mark as dealt with" }).click();
  await expect(doctor.getByRole("listitem").filter({ hasText: "Troponin I" })).toHaveCount(0);
  await doctor.reload();
  await expect(doctor.getByRole("listitem").filter({ hasText: "HbA1c" })).toHaveCount(1);
  await doctor.goto(`/patients/${id}?tab=results`); // what was done stays readable on the chart
  await doctor.getByText(/could not be filed, and what was done \(1\)/).click();
  await expect(doctor.getByText("No action needed.")).toBeVisible();
  await expect(doctor.getByRole("article", { name: /Urine culture/ })).toContainText("Read by Dr."); // and so does who read the report

  const lab = await as(browser, "lab"); // the bench has no business on the clinicians' list
  await lab.goto("/results?list=reports");
  await expect(lab.getByText("Urine culture")).toHaveCount(0);
  for (const p of [doctor, nurse, lab]) await p.context().close();
});

test("a high-alert medicine cannot be recorded as given until a second person has checked it from their own sign-in", async ({ browser }) => {
  const nurse = await as(browser, "nurse");
  await openChart(nurse, "Iyer", "care"); // on warfarin
  const beds = await nurse.getByLabel("Bed").locator("option").allTextContents();
  await nurse.getByLabel("Bed").selectOption({ label: beds.find((b) => /bed \d/.test(b))! });
  await nurse.getByLabel("Reason for admission").fill("Breathless on exertion, for assessment");
  await nurse.getByRole("button", { name: "Admit to hospital" }).click();
  await nurse.waitForURL(/\/wards\/stay\//);
  const stayUrl = nurse.url();

  const line = nurse.getByRole("region", { name: "Medicines round" }).getByRole("listitem").filter({ hasText: "Warfarin 5 mg tablet" });
  await expect(line).toContainText("high-alert · anticoagulant");
  await expect(line).toContainText("The round reads this as: once a day (every 24 hours)");
  await line.getByRole("button", { name: "Record dose" }).click();
  await expect(line.locator('p[role="alert"]')).toContainText("Ask a second nurse or doctor to check it independently");
  await line.getByLabel(/Reason for Warfarin/).fill("A reason written for some other question"); // the ordinary reason box does not waive the check
  await line.getByRole("button", { name: "Record dose" }).click();
  await expect(line.locator('p[role="alert"]')).toContainText("high-alert medicine");
  await expect(line.getByLabel(/No second person available/)).toBeVisible();
  await line.getByRole("button", { name: "Ask for a second check" }).click();
  await expect(line).toContainText("Waiting for a second person to check (asked by Priya Nair");
  await expect(line.getByRole("button", { name: "I have checked it independently" })).toHaveCount(0); // not by the one who asked

  const doctor = await as(browser, "doctor");
  await doctor.goto(stayUrl);
  await doctor.getByRole("button", { name: "I have checked it independently" }).click();
  await expect(doctor.getByRole("region", { name: "Medicines round" })).toContainText("Someone else must record the dose.");

  await nurse.reload();
  await expect(line).toContainText(/Second check by Dr\. Meera Rao at/);
  await line.getByRole("button", { name: "Record dose" }).click();
  await expect(line).toContainText(/Last given .* by Priya Nair/);
  await nurse.screenshot({ path: "test-results/evidence/second-check.png", fullPage: true });
  await nurse.goto("/wards"); // the bed board does not stay silent about a medicine it cannot time
  await expect(nurse.getByText(/no timing read|dose[s]? (due|overdue)/).first()).toBeVisible();
  for (const p of [nurse, doctor]) await p.context().close();
});

test("the prescriber sees, while typing, how the ward round will read the instructions", async ({ browser }) => {
  const doctor = await as(browser, "doctor");
  await openChart(doctor, "Mehta", "medications");
  const box = doctor.getByLabel("Instructions in words");
  await box.fill("1 tablet twice daily after food");
  await expect(doctor.locator("#read-as")).toContainText("twice a day (every 12 hours)");
  await box.fill("1-0-1");
  await expect(doctor.locator("#read-as")).toContainText("no timing could be read");
  await expect(doctor.locator("#read-as")).toContainText("Nurses will not be told when it is due");
  await doctor.context().close();
});

test("the audit log is checked against a receipt kept outside the system", async ({ browser }) => {
  const admin = await as(browser, "admin");
  await admin.goto("/admin?tab=audit");
  await admin.getByRole("button", { name: "Check the log has not been altered" }).click();
  const said = await admin.getByRole("status").filter({ hasText: /Receipt for today/ }).first().innerText();
  const receipt = said.match(/Receipt for today: (\d+:[0-9a-f]{32})/)![1];
  await admin.getByLabel(/Receipt from an earlier check/).fill(receipt);
  await admin.getByRole("button", { name: "Check the log has not been altered" }).click();
  await done(admin, /Your receipt matches/);
  await admin.getByLabel(/Receipt from an earlier check/).fill(`99999999:${"0".repeat(32)}`); // an entry that is not there: the newest entries were cut off
  await admin.getByRole("button", { name: "Check the log has not been altered" }).click();
  await expect(admin.locator('p[role="alert"]').filter({ hasText: "no longer in the log" })).toBeVisible();
  await admin.context().close();
});

test("a patient reads their own discharge summary and follow-up", async ({ browser }) => {
  const patient = await as(browser, "asha"); // discharged earlier in this run by the hospital test
  await patient.goto("/portal");
  const stays = patient.getByRole("region", { name: "My hospital stays" });
  await expect(stays).toContainText("Follow-up:");
  await stays.getByText(/Read the discharge summary/).first().click();
  await expect(stays.getByText(/written for you and your own doctor/).first()).toBeVisible();
  await patient.screenshot({ path: "test-results/evidence/portal-stays.png", fullPage: true });
  await patient.context().close();
});

test("a prescription written as fields reads back in plain words, follows its times on the ward, and an unknown name is questioned", async ({ browser }) => {
  const doctor = await as(browser, "doctor");
  const id = await openChart(doctor, "Mehta", "medications");
  await doctor.getByLabel("Medicine and strength").fill("Cetirizine 10 mg tablet");
  await doctor.getByLabel("Dose", { exact: true }).fill("1");
  await doctor.getByLabel("Unit").selectOption("tablet");
  await doctor.getByLabel("How often").selectOption("BD");
  await expect(doctor.locator("#read-as")).toContainText("1 tablet by mouth twice a day at 08:00 and 20:00");
  await doctor.getByLabel("Times of day").fill("08:00");
  await expect(doctor.locator("#read-as")).toContainText("2 time"); // the fields disagree: said before anything is saved
  await expect(doctor.getByRole("button", { name: "Check and prescribe" })).toBeDisabled();
  await doctor.getByLabel("Times of day").fill("07:00, 19:00");
  await doctor.getByLabel("Days").fill("5");
  await doctor.screenshot({ path: "test-results/evidence/structured-prescription.png", fullPage: true });
  await doctor.getByRole("button", { name: "Check and prescribe" }).click();
  await expect(doctor.getByRole("region", { name: /Current medicines/ }).first()).toContainText("1 tablet by mouth twice a day at 07:00 and 19:00 for 5 days");

  // a name nothing recognises: the prescriber is asked what it is before anything is written
  await doctor.getByLabel("Medicine and strength").fill("Zyxomab 10 mg tablet");
  await doctor.getByLabel("Instructions in words").fill("1 tablet once a day");
  await doctor.getByRole("button", { name: "Check and prescribe" }).click();
  await expect(doctor.getByText("This name is not recognised")).toBeVisible();
  await expect(doctor.getByRole("region", { name: /Current medicines/ }).first()).not.toContainText("Zyxomab");
  await doctor.getByLabel("Active ingredient").fill("zyxomab");
  await doctor.getByLabel("Is it a high-alert medicine?").selectOption("no");
  await doctor.getByRole("button", { name: "Check and prescribe" }).click();
  await expect(doctor.getByRole("region", { name: /Current medicines/ }).first()).toContainText("Zyxomab 10 mg tablet");

  // the printed sheet carries a Telugu line for the prescription written as fields, and says what it is
  await doctor.goto(`/patients/${id}/prescription?lang=te`);
  const sheet = doctor.getByRole("article");
  await expect(sheet).toContainText("1 tablet by mouth twice a day at 07:00 and 19:00 for 5 days");
  await expect(sheet.locator('p[lang="te"]')).toContainText("07:00, 19:00");
  await expect(sheet.getByRole("heading", { level: 1 })).toContainText("Prescription · మందుల చీటీ");
  await expect(sheet).toContainText("have not yet been checked by a clinician who is a native speaker");
  await expect(sheet).toContainText("written in words and shown in English only");
  await doctor.emulateMedia({ media: "print" });
  await expect(doctor.getByRole("link", { name: "English" })).toBeHidden();
  await doctor.screenshot({ path: "test-results/evidence/prescription-telugu.png", fullPage: true });
  await doctor.context().close();

  const pharmacist = await as(browser, "pharmacist"); // the pharmacy keeps the clinic's list of names
  await pharmacist.goto("/pharmacy/medicines");
  await pharmacist.getByLabel(/Name as written/).fill("Zyxomab");
  await pharmacist.getByLabel(/Active ingredient/).fill("zyxomab");
  await pharmacist.getByRole("button", { name: /Save/ }).click();
  await expect(pharmacist.getByRole("row", { name: /zyxomab/ })).toBeVisible();
  await pharmacist.context().close();
});

test("a result typed in the unit the laboratory printed is converted with the original beside it, and an unclear unit is refused", async ({ browser }) => {
  const doctor = await as(browser, "doctor");
  await openChart(doctor, "Iyer", "results");
  const add = doctor.getByRole("region", { name: "Add a result" });
  await add.getByLabel("Test", { exact: true }).fill("Platelets");
  await add.getByLabel("Value").fill("2.5");
  await add.getByLabel(/^Unit/).fill("lakhs/cumm");
  await add.getByRole("button", { name: "Add result" }).click();
  await done(doctor, "Result added.");
  await expect(doctor.getByText("Reported as 2.5 lakhs/cumm; converted to 250 10^3/uL (× 100).").first()).toBeVisible();
  await doctor.screenshot({ path: "test-results/evidence/result-unit-converted.png", fullPage: true });
  // haemoglobin in mmol/L can mean two things a factor of four apart
  await add.getByLabel("Test", { exact: true }).fill("Hemoglobin");
  await add.getByLabel("Value").fill("8.4");
  await add.getByLabel(/^Unit/).fill("mmol/L");
  await add.getByRole("button", { name: "Add result" }).click();
  await expect(doctor.getByText(/Hemoglobin is recorded here in g\/dL, and "mmol\/L" is not a unit this system converts/)).toBeVisible();
  await doctor.context().close();
});

test("a laboratory's count that cannot be safely converted waits on the clinicians' list with its value and a warning, and another code is named on the chart", async ({ browser, request }) => {
  const doctor = await as(browser, "doctor");
  const id = await openChart(doctor, "Khan", "results");
  const mrn = (await doctor.getByText(/MRN SH\d+/).first().innerText()).match(/SH\d+/)![0];
  const dob = (await (await doctor.request.get(`/api/fhir/Patient/${id}/$everything`)).json()).entry[0].resource.birthDate.replace(/-/g, "");
  const sent = await request.post("/api/hl7", { headers: { Authorization: `Bearer ${process.env.HL7_API_KEY}` }, data: [
    `MSH|^~\\&|LIS|CITY LAB|||20261223120000||ORU^R01|UNIT${Date.now()}|P|2.5.1`, `PID|1||${mrn}^^^CLINIC^MR||Khan^X||${dob}|M`, "OBR|1|||CBC^Blood count^L",
    "OBX|1|NM|6690-2^WBC^LN||7500|cells/cumm|4000-11000||||F", // this record's code: converted
    "OBX|2|NM|PLT^Platelets^L||8000|/cumm|150000-450000||||F", // the laboratory's own code: nothing says which sample, and it would be critical
    "OBX|3|NM|6298-4^Potassium^LN||4.4|mmol/L|3.5-5.1||||F", // another code in this record's unit: filed, and said
  ].join("\r") });
  expect([sent.status(), await sent.text()]).toEqual([200, expect.stringMatching(/2 results imported.*1 NOT filed: Platelets/)]);

  await doctor.goto("/results?list=unfiled");
  const item = doctor.getByRole("region", { name: /Sent by a laboratory but not filed/ }).getByRole("listitem").filter({ hasText: "Platelets" });
  await expect(item).toContainText("URGENT: if this is this record's Platelets it is 8 10^3/uL, a critical value.");
  await expect(doctor.getByText("1 result a laboratory sent would be critical and is not in the record")).toBeVisible();
  await expect(doctor.getByRole("region", { name: /Sent by a laboratory but not filed/ }).getByRole("listitem").first(), "ahead of what has waited longer").toContainText("Platelets");
  await expect(item).toContainText('Reported as 8000 "/cumm" with no LOINC code to say which test and sample it is, so it is not converted; check with the laboratory which test and sample this is before entering it');
  await doctor.screenshot({ path: "test-results/evidence/unfiled-critical.png", fullPage: true });

  await doctor.goto(`/patients/${id}?tab=results`);
  await expect(doctor.getByText("Reported as 7500 cells/cumm; converted to 7.5 10^3/uL (÷ 1000).")).toBeVisible();
  await expect(doctor.getByText("Sent under the code 6298-4, which is not this record's code for Potassium (2823-3): check that it is the same test and sample.")).toBeVisible();
  await expect(doctor.getByRole("row", { name: /Platelets/ }), "the count that was not converted is nowhere among the results").toHaveCount(0);
  await expect(doctor.getByText("Would be critical if it is this patient's: Platelets.")).toBeVisible();
  await doctor.screenshot({ path: "test-results/evidence/result-other-code.png", fullPage: true });

  await doctor.goto("/results?list=unfiled"); // dealt with, so the next person is not sent after it again
  await item.getByLabel(/What was done about Platelets/).fill("Phoned the laboratory: a blood sample, count confirmed. Entered by hand and the ward told.");
  await item.getByRole("button", { name: "Mark as dealt with" }).click();
  await expect(item).toHaveCount(0);
  await doctor.context().close();
});
