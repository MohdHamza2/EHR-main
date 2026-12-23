// Version 1.4: a laboratory result that could not be filed reaches a clinician; a high-alert medicine needs a second
// person; the prescriber sees how the ward will read the instructions; the audit log is checked against a receipt;
// a patient reads their own discharge summary.
import { expect, test } from "@playwright/test";
import { as, done, openChart } from "./helpers";

test("a result the laboratory sent in words is not lost: a clinician sees it, deals with it, and it leaves the list", async ({ browser, request }) => {
  const doctor = await as(browser, "doctor");
  const id = await openChart(doctor, "Sharma", "results");
  const mrn = (await doctor.getByText(/MRN SH\d+/).first().innerText()).match(/SH\d+/)![0];
  const dob = (await (await doctor.request.get(`/api/fhir/Patient/${id}/$everything`)).json()).entry[0].resource.birthDate.replace(/-/g, "");
  const key = { Authorization: `Bearer ${process.env.HL7_API_KEY}` };
  const head = (n: string) => [`MSH|^~\\&|LIS|CITY LAB|||20261223120000||ORU^R01|${n}${Date.now()}|P|2.5.1`, `PID|1||${mrn}^^^CLINIC^MR||Sharma^Sunita||${dob}|F`, "OBR|1|||MICRO^Microbiology"];

  const mixed = await request.post("/api/hl7", { headers: key, data: [...head("UNF"), "OBX|1|NM|718-7^Haemoglobin^LN||12.9|g/dL|12-15||||F", "OBX|2|ST|630-4^Urine culture^LN||E. coli, more than 100000 CFU/mL||||||F"].join("\r") });
  expect([mixed.status(), await mixed.text()]).toEqual([200, expect.stringMatching(/1 result imported.*1 NOT filed: Urine culture/)]);
  const words = await request.post("/api/hl7", { headers: key, data: [...head("UNG"), "OBX|1|ST|600-7^Blood culture^LN||No growth after 5 days||||||F"].join("\r") });
  expect([words.status(), await words.text()]).toEqual([400, expect.stringContaining("clinicians have been told")]); // refused, and still not lost

  await doctor.reload();
  await expect(doctor.getByText("Not everything the laboratory sent is here")).toBeVisible(); // on the chart itself
  await doctor.goto("/results");
  const waiting = doctor.getByRole("region", { name: /Sent by a laboratory but not filed/ });
  await expect(waiting.getByRole("listitem").filter({ hasText: "Urine culture" })).toContainText("E. coli");
  await expect(waiting.getByRole("listitem").filter({ hasText: "Blood culture" })).toContainText("Sunita Sharma");
  await doctor.screenshot({ path: "test-results/evidence/unfiled-results.png", fullPage: true });

  const nurse = await as(browser, "nurse"); // a nurse sees what is waiting; saying what was done is the physician's step
  await nurse.goto("/results");
  await expect(nurse.getByRole("listitem").filter({ hasText: "Blood culture" })).toBeVisible();
  await expect(nurse.getByRole("button", { name: "Mark as dealt with" })).toHaveCount(0);
  const item = doctor.getByRole("listitem").filter({ hasText: "Blood culture" });
  await item.getByLabel(/What was done about Blood culture/).fill("Read the report: no growth after 5 days. No action needed.");
  await item.getByRole("button", { name: "Mark as dealt with" }).click();
  await expect(doctor.getByRole("listitem").filter({ hasText: "Blood culture" })).toHaveCount(0);
  await doctor.reload();
  await expect(doctor.getByRole("listitem").filter({ hasText: "Urine culture" })).toHaveCount(1);
  await doctor.goto(`/patients/${id}?tab=results`); // what was done stays readable on the chart
  await doctor.getByText(/could not be filed, and what was done \(1\)/).click();
  await expect(doctor.getByText("No action needed.")).toBeVisible();

  const lab = await as(browser, "lab"); // the bench has no business on the clinicians' list
  await lab.goto("/results");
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
  const box = doctor.getByLabel("Instructions", { exact: false });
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
