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
  // the sample was never ticked as collected, so the bench says when it was taken: not in the future
  const local = (ms: number) => { const d = new Date(Date.now() + ms); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
  const taken = order.getByLabel("Sample taken at").last();
  await taken.fill(local(3 * 3_600_000));
  await order.getByRole("button", { name: "File report" }).click();
  await expect(order.getByRole("alert")).toContainText("cannot have been taken in the future");
  await taken.fill(local(-20 * 60_000));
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

test("the front desk sees tomorrow's reminder calls, records each attempt, and does not call a patient who asked not to be called", async ({ browser }) => {
  const desk = await as(browser, "frontdesk");
  const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString("en-CA");
  await desk.goto(`/schedule?day=${tomorrow}&patient=Khan`);
  const book = desk.getByRole("region", { name: "Book an appointment" }); // the portal-request form has a "Time" field too
  await book.getByLabel("Time").fill("03:20"); // an hour nobody else books
  await book.getByLabel("Reason for visit").fill("Blood pressure review");
  await book.getByRole("button", { name: "Book appointment" }).click();
  const row = desk.getByRole("listitem").filter({ hasText: "Blood pressure review" });
  await expect(row.getByText(/Reminder call:/)).toBeVisible();
  // from today's page the calls for tomorrow are one link away
  await desk.goto("/schedule");
  await desk.getByRole("link", { name: /reminders? to make for tomorrow/ }).click();
  // nothing is preselected: a call cannot be recorded as answered by a hurried click
  expect(await row.getByLabel(/Outcome of the call/).evaluate((e: HTMLSelectElement) => [e.value, e.checkValidity()])).toEqual(["", false]);
  await row.getByLabel(/Outcome of the call/).selectOption("NO_ANSWER");
  await row.getByRole("button", { name: "Record call" }).click();
  await expect(row.getByText(/Reminders: no answer \(Kavya Reddy/)).toBeVisible();
  await expect(row.getByRole("button", { name: "Record call" }), "still to be called").toBeVisible();
  await row.getByLabel(/Outcome of the call/).selectOption("REACHED");
  await row.getByLabel(/Note on the call/).fill("Will come with her son");
  await row.getByRole("button", { name: "Record call" }).click();
  await expect(row.getByText(/spoke to the patient or family \(Kavya Reddy, .*: Will come with her son\)/)).toBeVisible();
  await expect(row.getByRole("button", { name: "Record call" }), "reached: nothing more to do").toHaveCount(0);
  await desk.screenshot({ path: "test-results/evidence/reminder-calls.png", fullPage: true });
  // the patient asks not to be telephoned: a second visit shows that instead of the number
  await desk.goto("/patients?q=Khan");
  await desk.getByRole("link", { name: /^Khan,/ }).click();
  await desk.getByLabel("Asked not to be telephoned about appointments").check();
  await desk.getByRole("button", { name: "Save details" }).click();
  await expect(desk.getByText("Details saved.")).toBeVisible();
  await desk.goto(`/schedule?day=${tomorrow}&patient=Khan`);
  await book.getByLabel("Time").fill("04:20");
  await book.getByLabel("Reason for visit").fill("Dressing change");
  await book.getByRole("button", { name: "Book appointment" }).click();
  const second = desk.getByRole("listitem").filter({ hasText: "Dressing change" });
  await expect(second.getByText("Asked not to be telephoned about appointments.")).toBeVisible();
  await expect(second.getByRole("button", { name: "Record call" })).toHaveCount(0);
  await desk.context().close();
});

test("a patient agrees to WhatsApp reminders at the desk, one is sent from the schedule, and the patient changes the answer in the portal", async ({ browser }) => {
  const desk = await as(browser, "frontdesk");
  const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString("en-CA");
  const openRecord = async () => { await desk.goto("/patients?q=Verma"); await desk.getByRole("link", { name: /^Verma,/ }).click(); };
  await openRecord();
  const panel = desk.getByRole("region", { name: "Reminders by SMS and WhatsApp" });
  await expect(panel.getByText("not asked")).toHaveCount(2);
  await expect(panel.getByText(/It never contains test results, diagnoses or medicines/), "the words to say to the patient").toBeVisible();
  // nothing is preselected: a yes cannot be recorded by a hurried click
  expect(await panel.getByLabel("Answer", { exact: true }).evaluate((e: HTMLSelectElement) => [e.value, e.checkValidity()])).toEqual(["", false]);
  await panel.getByLabel("Reminders by").selectOption("WHATSAPP");
  await panel.getByLabel("Answer", { exact: true }).selectOption("yes");
  await panel.getByLabel("How the answer was given").selectOption("IN_PERSON");
  await panel.getByRole("button", { name: "Record answer" }).click();
  const whatsapp = panel.getByRole("listitem").filter({ hasText: "WhatsApp" }).first();
  await expect(whatsapp).toContainText("agreed to +919000010001 · in person · recorded by Kavya Reddy");
  await desk.screenshot({ path: "test-results/evidence/message-consent.png", fullPage: true });

  // tomorrow's visit: the schedule offers WhatsApp, not SMS, with a text that says nothing about the visit
  await desk.goto(`/schedule?day=${tomorrow}&patient=Verma`);
  const book = desk.getByRole("region", { name: "Book an appointment" });
  const visit = async (time: string, reason: string) => {
    await book.getByLabel("Time").fill(time);
    await book.getByLabel("Reason for visit").fill(reason);
    await book.getByRole("button", { name: "Book appointment" }).click();
    return desk.getByRole("listitem").filter({ hasText: reason });
  };
  const row = await visit("01:20", "Diabetes review");
  const href = await row.getByRole("link", { name: "open WhatsApp with the reminder for Asha Verma" }).getAttribute("href");
  expect(href).toMatch(/^https:\/\/wa\.me\/919000010001\?text=/);
  const text = decodeURIComponent(href!.split("text=")[1]);
  expect(text).toMatch(/^Sanativa Health: a reminder of your appointment on .* 1:20 am\. /i);
  expect(text, "the right day").toContain(new Date(Date.now() + 86_400_000).toLocaleString("en-IN", { day: "numeric", month: "long" }));
  expect(text, "no name and no reason for the visit").not.toMatch(/Diabetes|Asha|Verma/);
  await expect(row.getByRole("button", { name: "Record SMS sent" })).toHaveCount(0);
  await desk.screenshot({ path: "test-results/evidence/message-reminder.png", fullPage: true });
  await row.getByRole("button", { name: "Record WhatsApp sent" }).click();
  await expect(row.getByText(/Reminders: sent a WhatsApp message \(Kavya Reddy/)).toBeVisible();
  await expect(row.getByRole("button", { name: "Record call" }), "reminded: nothing more to do").toHaveCount(0);
  const second = await visit("01:50", "Foot check");
  await expect(second.getByRole("link", { name: /open WhatsApp/ })).toBeVisible();

  // the patient stops WhatsApp and turns SMS on, in the portal
  const patient = await as(browser, "asha");
  await patient.goto("/portal/appointments");
  const mine = patient.getByRole("region", { name: "Reminders on your phone" });
  await expect(mine.getByRole("listitem").filter({ hasText: "WhatsApp" })).toContainText("to +919000010001");
  await mine.getByRole("button", { name: "Stop WhatsApp reminders" }).click();
  await expect(mine.getByRole("button", { name: "Send me reminders by WhatsApp" })).toBeVisible();
  await mine.getByRole("button", { name: "Send me reminders by SMS" }).click();
  await expect(mine.getByRole("button", { name: "Stop SMS reminders" })).toBeVisible();
  await patient.screenshot({ path: "test-results/evidence/portal-reminders.png", fullPage: true });
  // what the desk recorded is in the patient's list of who touched the record (her own changes are not listed there)
  await patient.goto("/portal/access");
  await expect(patient.getByRole("row").filter({ hasText: "Recorded your answer about reminders by SMS or WhatsApp" }).first()).toContainText("Kavya Reddy");
  await patient.context().close();

  await desk.reload();
  await expect(second.getByRole("link", { name: /open WhatsApp/ }), "stopped by the patient").toHaveCount(0);
  expect(await second.getByRole("link", { name: "open SMS with the reminder for Asha Verma" }).getAttribute("href")).toMatch(/^sms:\+919000010001\?&body=Sanativa/);
  for (const r of [row, second]) { // leave her portal as the other tests expect it, and see each cancellation land before moving on
    await r.getByRole("button", { name: "Cancel" }).click();
    await expect(r.getByText("cancelled", { exact: true })).toBeVisible();
  }
  await openRecord();
  await expect(whatsapp).toContainText("does not agree in the patient portal · recorded by Asha Verma");
  await panel.getByText("Earlier answers").click();
  await expect(panel.getByText(/WhatsApp: agreed to \+919000010001, in person · recorded by Kavya Reddy/)).toBeVisible();
  // a new mobile number ends the agreement to SMS: the patient is asked again
  await desk.getByLabel("Mobile number").fill("98765 43210");
  await desk.getByRole("button", { name: "Save details" }).click();
  await expect(desk.getByText("Details saved.")).toBeVisible();
  await expect(panel.getByRole("listitem").filter({ hasText: "SMS" }).first()).toContainText("ask again");
  await desk.getByLabel("Mobile number").fill("+91 90000 10001");
  // "Details saved." is still on the page from the save before, so wait for this save itself and read the number back
  await Promise.all([desk.waitForResponse((r) => r.request().method() === "POST"), desk.getByRole("button", { name: "Save details" }).click()]);
  await desk.reload();
  await expect(desk.getByLabel("Mobile number")).toHaveValue("+91 90000 10001");
  await desk.context().close();
});

test("the recall list tells the desk who is due a visit but not which medicine, and a call is recorded", async ({ browser }) => {
  const desk = await as(browser, "frontdesk");
  await desk.goto("/schedule");
  await desk.getByRole("link", { name: "Recall list" }).click();
  await expect(desk.getByRole("heading", { name: "Recall list" })).toBeVisible();
  const row = desk.getByRole("listitem").filter({ hasText: "Arjun Mehta" }); // his demo prescription for 30 days was written 30 days ago
  await expect(row.getByText("A visit is due")).toBeVisible();
  await expect(desk.getByText(/Montelukast|running out|ran out/), "the desk is told neither the medicine nor why").toHaveCount(0);
  await expect(row.getByText(/Has not agreed to messages about a visit that is due/)).toBeVisible();
  const outcome = row.getByLabel("Outcome of the call to Arjun Mehta");
  expect(await outcome.evaluate((e: HTMLSelectElement) => [e.value, e.checkValidity()]), "nothing is preselected").toEqual(["", false]);
  await outcome.selectOption("NO_ANSWER");
  await row.getByLabel("Note on the call to Arjun Mehta").fill("rang once");
  await row.getByRole("button", { name: "Record call" }).click();
  await expect(row).toContainText("Contact so far: no answer (Kavya Reddy");
  await expect(desk.getByRole("region", { name: /^To contact/ }).getByRole("listitem").filter({ hasText: "Arjun Mehta" }), "an unanswered call leaves him to contact").toHaveCount(1);
  await desk.screenshot({ path: "test-results/evidence/recall-list.png", fullPage: true });

  // someone who may read the chart sees which medicine
  const nurse = await as(browser, "nurse");
  await nurse.goto("/schedule/recalls");
  await expect(nurse.getByRole("listitem").filter({ hasText: "Arjun Mehta" })).toContainText("A medicine is running out");
  await expect(nurse.getByRole("listitem").filter({ hasText: "Arjun Mehta" })).toContainText("Montelukast 5 mg chewable tablet");
  // the laboratory has no recall list
  const lab = await as(browser, "lab");
  await lab.goto("/schedule/recalls");
  await expect(lab.getByText("Arjun Mehta")).toHaveCount(0);

  // once someone is reached, he moves out of the list of people to contact
  await outcome.selectOption("REACHED");
  await row.getByRole("button", { name: "Record call" }).click();
  const contacted = desk.getByRole("region", { name: /^Contacted in the last 14 days/ }).getByRole("listitem").filter({ hasText: "Arjun Mehta" });
  await expect(contacted).toContainText("spoke to the patient or family (Kavya Reddy");
  await expect(contacted.getByRole("button", { name: "Record call" }), "no second call is asked for").toHaveCount(0);
  await contacted.getByRole("link", { name: "Book a visit for Arjun Mehta" }).click();
  await expect(desk).toHaveURL(/\/schedule\?patient=SH0000000006/);
  await expect(desk.getByLabel("Patient", { exact: true }).getByRole("option"), "the booking form opens on him").toHaveText(["Mehta, Arjun · SH0000000006"]);
});

test("a death is recorded by one person and confirmed by another, which ends the portal session and cancels the visit; two people take it back", async ({ browser }) => {
  const desk = await as(browser, "frontdesk"), today = new Date().toLocaleDateString("en-CA"), later = new Date(Date.now() + 9 * 86_400_000).toLocaleDateString("en-CA");
  await desk.goto(`/schedule?day=${later}&patient=Khan`);
  const book = desk.getByRole("region", { name: "Book an appointment" });
  await book.getByLabel("Time").fill("04:10"); // an hour nobody else books
  await book.getByLabel("Reason for visit").fill("Visit to be cancelled");
  await book.getByRole("button", { name: "Book appointment" }).click();
  await expect(desk.getByRole("listitem").filter({ hasText: "Visit to be cancelled" })).toBeVisible();

  // the desk records what it was told: a deliberate step, on the patient's own page
  const openRecord = async () => { await desk.goto("/patients?q=Khan"); await desk.getByRole("link", { name: /^Khan,/ }).click(); };
  await openRecord();
  const record = desk.getByRole("region", { name: "Death record" });
  await record.getByText("Record that this patient has died").click();
  await record.getByLabel("Date of death").fill(today);
  await record.getByLabel("Who told the clinic, and how").fill("Brother, at the front desk");
  expect(await record.getByRole("checkbox").evaluate((e: HTMLInputElement) => e.checkValidity()), "the right-patient box has to be ticked").toBe(false);
  await record.getByRole("checkbox").check();
  await record.getByRole("button", { name: "Record the death" }).click();
  await expect(record.getByText("Reported as having died: not yet confirmed")).toBeVisible();
  await expect(desk.getByText("reported as having died, not confirmed")).toBeVisible();
  await expect(record.getByRole("button", { name: "Confirm" }), "the person who recorded it cannot confirm it").toHaveCount(0);
  await expect(record.getByRole("button", { name: "Withdraw" })).toBeVisible();

  // until a second person confirms, the patient's portal still opens
  const farhan = await as(browser, "farhan");
  await farhan.goto("/portal");
  await expect(farhan.getByRole("heading", { level: 1 })).toBeVisible();
  expect(new URL(farhan.url()).pathname).toBe("/portal");

  // a physician is told in the menu, and confirms
  const doctor = await as(browser, "doctor");
  await doctor.goto("/");
  await expect(doctor.getByRole("link", { name: /Death records/ })).toBeVisible();
  await doctor.goto("/patients/deaths");
  const step = doctor.getByRole("region", { name: /^Waiting/ }).getByRole("listitem").filter({ hasText: "Farhan Khan" });
  await expect(step).toContainText("Brother, at the front desk");
  await doctor.screenshot({ path: "test-results/evidence/death-record.png", fullPage: true });
  await step.getByRole("button", { name: "Confirm" }).click();
  const decided = doctor.getByRole("region", { name: /^Decided/ }).getByRole("listitem").filter({ hasText: "Farhan Khan" });
  await expect(decided).toContainText(/1 portal account closed · \d+ visits? cancelled/);
  await expect(decided).toContainText("Visit to be cancelled");

  // his open session has ended, and nothing new is booked for him
  await farhan.goto("/portal");
  await expect(farhan).toHaveURL(/\/login/);
  await desk.goto(`/schedule?day=${later}&patient=Khan`);
  await book.getByLabel("Time").fill("04:40");
  await book.getByLabel("Reason for visit").fill("Should be refused");
  await book.getByRole("button", { name: "Book appointment" }).click();
  await expect(book.getByRole("alert")).toContainText("recorded as having died");

  // it was the wrong Farhan Khan: the desk asks for it to be taken back, and a nurse confirms
  await openRecord();
  await expect(record.getByText(/^Died on/)).toBeVisible();
  await record.getByText("Correct this record").click();
  await record.getByLabel("What is wrong").selectOption("RETRACTION");
  await record.getByLabel("Why the record is wrong").fill("The brother meant another Farhan Khan");
  await record.getByRole("button", { name: "Ask for the correction" }).click();
  await expect(record.getByText("Waiting for a second person:")).toBeVisible();
  await expect(record.getByText(/^Died on/), "nothing changes until a second person confirms").toBeVisible();
  const nurse = await as(browser, "nurse");
  await nurse.goto("/patients/deaths");
  await nurse.getByRole("region", { name: /^Waiting/ }).getByRole("listitem").filter({ hasText: "Farhan Khan" }).getByRole("button", { name: "Confirm" }).click();
  await expect(nurse.getByRole("region", { name: /^Waiting/ }).getByRole("listitem").filter({ hasText: "Farhan Khan" })).toHaveCount(0);
  await openRecord();
  await expect(record.getByText("A death recorded here was taken back")).toBeVisible();
  await expect(record).toContainText("see those still cancelled");
  await desk.screenshot({ path: "test-results/evidence/death-taken-back.png", fullPage: true });

  // the account the death closed signs in again
  const again = await (await browser.newContext()).newPage();
  await again.goto("/login");
  await again.getByLabel("Email").fill("farhan.khan@example.com");
  await again.getByLabel("Password").fill(process.env.SEED_PASSWORD!);
  await again.getByRole("button", { name: "Sign in" }).click();
  await again.waitForURL((u) => u.pathname === "/portal");

  // the laboratory has no death records
  const lab = await as(browser, "lab");
  await lab.goto("/patients/deaths");
  await expect(lab.getByText("Farhan Khan")).toHaveCount(0);
  for (const page of [desk, farhan, doctor, nurse, again, lab]) await page.context().close();
});

test("a stay entered for the wrong patient is withdrawn and the bed is free at once; a wrong click on the schedule is put right", async ({ browser }) => {
  const nurse = await as(browser, "nurse");
  await openChart(nurse, "Mehta", "care");
  await nurse.getByLabel("Reason for admission").fill("Chest pain, for observation");
  await nurse.getByRole("button", { name: "Admit to hospital" }).click();
  await nurse.waitForURL(/\/wards\/stay\//);
  const stayUrl = nurse.url();
  await nurse.getByText("This stay was entered for the wrong patient").click();
  await nurse.getByRole("button", { name: "Withdraw this stay" }).click(); // a reason is required
  await expect(nurse.getByText("Entered for the wrong patient", { exact: true })).toHaveCount(0);
  await nurse.getByLabel("Why this stay is withdrawn").fill("Meant for another patient with the same surname");
  await nurse.getByRole("button", { name: "Withdraw this stay" }).click();
  await expect(nurse.getByText("Entered for the wrong patient", { exact: true })).toBeVisible();
  await expect(nurse.getByText(/Meant for another patient with the same surname/)).toBeVisible();
  await expect(nurse.getByRole("button", { name: "Withdraw this stay" })).toHaveCount(0);
  await nurse.screenshot({ path: "test-results/evidence/stay-withdrawn.png", fullPage: true });
  expect(await (await nurse.request.get(stayUrl.replace("/wards/stay/", "/api/hl7/adt/"))).text()).toContain("ADT^A11^ADT_A09");
  // on the chart it is marked, and the patient is not in a bed: they can be admitted
  await openChart(nurse, "Mehta", "care");
  await expect(nurse.getByText("entered in error").first()).toBeVisible();
  await expect(nurse.getByRole("button", { name: "Admit to hospital" })).toBeVisible();

  // the schedule: "Arrived" and "No-show" clicked on the wrong row are undone; a visit that was done offers nothing more
  const desk = await as(browser, "frontdesk");
  const later = new Date(Date.now() + 4 * 86_400_000).toLocaleDateString("en-CA");
  await desk.goto(`/schedule?day=${later}&patient=Mehta`);
  const book = desk.getByRole("region", { name: "Book an appointment" });
  await book.getByLabel("Time").fill("03:40");
  await book.getByLabel("Reason for visit").fill("Wrong click check");
  await book.getByRole("button", { name: "Book appointment" }).click();
  const row = desk.getByRole("listitem").filter({ hasText: "Wrong click check" });
  const press = (name: string) => row.getByRole("button", { name, exact: true }).click();
  await press("Arrived");
  // an arrived visit has the most buttons: the row still fits a phone
  await expect(row.getByRole("button", { name: "Not arrived", exact: true })).toBeVisible();
  await desk.setViewportSize({ width: 375, height: 812 });
  expect(await desk.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), "sideways scrolling on a phone").toBeLessThanOrEqual(1);
  await desk.setViewportSize({ width: 1280, height: 720 });
  await press("Not arrived");
  await press("No-show");
  await press("Undo no-show");
  await press("Cancel");
  await press("Book again");
  await press("Arrived");
  await press("Visit done");
  await expect(row.getByRole("button", { name: "Visit done", exact: true })).toHaveCount(0);
  for (const name of ["Arrived", "Not arrived", "No-show", "Cancel", "Book again"]) await expect(row.getByRole("button", { name, exact: true })).toHaveCount(0);
  await desk.screenshot({ path: "test-results/evidence/schedule-steps.png", fullPage: true });
});
