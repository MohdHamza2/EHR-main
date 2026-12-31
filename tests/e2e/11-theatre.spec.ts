// Version 1.18: operating theatre lists. An administrator sets a theatre up, a physician books from the chart, a nurse records the three pauses.
// Version 1.19: the surgeon writes, signs and adds to the operation note.
// Version 1.20: the anaesthetic record, and the signed papers of an operation on one printed sheet.
// Version 1.21: the anaesthetist is named at the booking or from the list, and is reminded of a record still owed.
// Version 1.22: the count sheet the sign out waits for, implants copied from the sticker, and the implant register.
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
  // the anaesthetist is named from the list
  await row.getByText("Name the anaesthetist of Sunita Sharma").click();
  await row.getByLabel("Anaesthetist", { exact: true }).selectOption({ label: "Dr. Meera Rao" });
  await row.getByRole("button", { name: "Save anaesthetist" }).click();
  await expect(row).toContainText("anaesthetist Dr. Meera Rao");
  await expect(row.getByText("Change the anaesthetist of Sunita Sharma")).toBeVisible();
  await expect(row.getByLabel("Anaesthetist", { exact: true }).locator("option:checked"), "the box shows who is named now").toHaveText("Dr. Meera Rao");
  await row.getByRole("checkbox").check();
  await row.getByRole("button", { name: "Record sign in" }).click();
  await expect(row).toContainText("in theatre");
  await expect(row).toContainText(/Sign in .* by Priya Nair/);
  await expect(row.getByText("Move Sunita Sharma"), "it has started, so it is not moved").toHaveCount(0);
  await expect(row.getByText("Time out, before the first cut")).toBeVisible();
  await nurse.screenshot({ path: "test-results/evidence/theatre-list.png", fullPage: true });
  expect(await quality(nurse)).toEqual({ serious: [], overflow: 0 });
  // the count sheet: two people count before the first cut
  const counts = row.getByRole("group", { name: "Count sheet, Sunita Sharma" });
  const tally = async (swabs: number, sharps: number, instruments: number) => {
    await counts.getByLabel("swabs").fill(String(swabs));
    await counts.getByLabel("needles and blades").fill(String(sharps));
    await counts.getByLabel("instruments").fill(String(instruments));
    await counts.getByLabel("Counted with").fill("Sister Mary");
    await counts.getByRole("button", { name: "Write down this count" }).click();
  };
  await tally(10, 4, 20);
  await expect(counts).toContainText("First count, before the first cut: 10 swabs, 4 needles and blades, 20 instruments");
  await expect(counts).toContainText("closing count owed");
  await row.getByRole("checkbox").check();
  await row.getByRole("button", { name: "Record time out" }).click();
  await expect(row.getByText("Cancel the operation of Sunita Sharma"), "after the first cut it is finished, not cancelled").toHaveCount(0);
  // counting has begun, so the sign out waits for the closing count
  await expect(row).toContainText("Write down the closing count before the sign out");
  await expect(row.getByRole("button", { name: "Record sign out" })).toHaveCount(0);
  // a closing count one swab short is not saved without what was done; saved with it, the sign out says so
  await tally(9, 4, 20);
  await expect(counts).toContainText("This count does not agree: 1 swab missing");
  await counts.getByLabel(/what was done about it/).fill("Surgeon told; wound and drapes searched");
  await counts.getByRole("button", { name: "Write down this count" }).click();
  await expect(counts.getByText("The closing count does not agree: 1 swab missing")).toBeVisible();
  await expect(row.getByText("The closing count does not agree. The surgeon has been told")).toBeVisible();
  // the swab is found and counted again
  await tally(10, 4, 20);
  await expect(counts).toContainText("counts agree");
  await expect(row.getByText("Instrument, swab and needle counts are correct or do not apply")).toBeVisible();
  // the implant, copied from its sticker
  const implants = row.getByRole("group", { name: "Implants, Sunita Sharma" });
  await implants.getByText("Record an implant of Sunita Sharma").click();
  await implants.getByLabel("What it is").fill("Polypropylene mesh 15 x 10 cm");
  await implants.getByLabel("Maker").fill("Meshco");
  await implants.getByLabel("Lot or batch number").fill("LOT-7781");
  await implants.getByLabel("Where it was placed").fill("Right groin");
  await implants.getByRole("button", { name: "Record implant" }).click();
  await expect(implants).toContainText("Polypropylene mesh 15 x 10 cm (Right groin) · Meshco · lot LOT-7781");
  await nurse.screenshot({ path: "test-results/evidence/theatre-counts.png", fullPage: true });
  expect(await quality(nurse)).toEqual({ serious: [], overflow: 0 });
  await row.getByRole("checkbox").check();
  await row.getByRole("button", { name: "Record sign out" }).click();
  await expect(row).toContainText(/sign out .* by Priya Nair/); // the server has answered: the word "done" alone is also in the count sheet's own wording, so it did not wait
  await nurse.reload(); // in the database, not only on the screen
  await expect(nurse.getByRole("region", { name: "Theatre 1" }).getByRole("listitem").filter({ hasText: "Sharma" })).toContainText(/sign out .* by Priya Nair/);
  await openChart(nurse, "Sharma", "care");
  await expect(nurse.getByRole("region", { name: "Operations" }).getByRole("listitem").first()).toContainText("done");
  await expect(nurse.getByRole("group", { name: /Count sheet/ })).toContainText("counts agree");
  await expect(nurse.getByRole("group", { name: /Implants/ })).toContainText("lot LOT-7781");
  await expect(nurse.getByRole("group", { name: /Operation note/ })).toContainText("No operation note yet");
  // the register: who received this lot
  await nurse.goto("/theatre/implants");
  await nurse.getByLabel("Lot, serial number, device identifier, maker or kind of implant").fill("lot-7781");
  await nurse.getByRole("button", { name: "Search" }).click();
  const found = nurse.getByRole("region", { name: /1 found for/ });
  await expect(found).toContainText("Sunita Sharma");
  await expect(found).toContainText("Polypropylene mesh 15 x 10 cm (Right groin) · Meshco · lot LOT-7781");
  await nurse.screenshot({ path: "test-results/evidence/implant-register.png", fullPage: true });
  expect(await quality(nurse)).toEqual({ serious: [], overflow: 0 });
  await nurse.context().close();

  // the surgeon is reminded on the theatre page, writes the note on the chart, saves a draft, signs it and adds to it
  const surgeon = await as(browser, "doctor");
  await surgeon.goto("/theatre");
  const owed = surgeon.getByRole("region", { name: /Operation notes awaiting you \(1\)/ });
  await expect(owed).toContainText("Repair of inguinal hernia");
  await expect(surgeon.getByRole("region", { name: "Theatre 1" })).toContainText("no note yet");
  await owed.getByRole("link", { name: /Write the note/ }).click();
  const note = surgeon.getByRole("group", { name: /Operation note/ });
  await note.getByText("Write the operation note").click();
  await note.getByLabel("Findings").fill("Indirect inguinal sac, no bowel in it");
  await note.getByRole("button", { name: "Sign note" }).click();
  await expect(note.getByRole("alert"), "a note that does not say what was done is not signed").toContainText("what was done");
  await expect(note.getByLabel("Findings"), "what was typed is kept").toHaveValue("Indirect inguinal sac, no bowel in it");
  await note.getByLabel("What was done").fill("Sac reduced, mesh repair, skin closed in layers");
  await note.getByLabel("Blood loss (ml)").fill("40");
  await note.getByRole("button", { name: "Save draft" }).click();
  await done(surgeon, "Draft saved.");
  // a second save from the same form, without a reload: the form knows which copy it holds, so it is not refused as stale
  await note.getByLabel("Care after the operation").fill("Home tomorrow if comfortable");
  await Promise.all([surgeon.waitForResponse((r) => r.request().method() === "POST"), note.getByRole("button", { name: "Save draft" }).click()]);
  await expect(note.getByRole("button", { name: "Save draft" })).toBeEnabled();
  await expect(note.getByRole("alert")).toHaveCount(0);
  await surgeon.reload();
  await expect(note.getByLabel("What was done"), "the draft is in the database").toHaveValue("Sac reduced, mesh repair, skin closed in layers");
  await expect(note.getByLabel("Care after the operation"), "and so is the second save").toHaveValue("Home tomorrow if comfortable");
  await surgeon.screenshot({ path: "test-results/evidence/operation-note-draft.png", fullPage: true });
  await note.getByRole("button", { name: "Sign note" }).click(); // the "cannot be changed" question is confirmed by the helper
  await expect(note).toContainText(/Signed by Dr\. Meera Rao/);
  await expect(note.getByLabel("Findings"), "a signed note has no fields").toHaveCount(0);
  await note.getByText("Add to this note").click();
  await note.getByLabel("A correction, a late finding or a result").fill("Histology: benign lipoma of the cord");
  await note.getByRole("button", { name: "Add to the note" }).click();
  await expect(note).toContainText(/Added by Dr\. Meera Rao on .*: Histology: benign lipoma of the cord/);
  await surgeon.reload();
  await expect(note).toContainText("Blood loss");
  await expect(note).toContainText("Histology: benign lipoma of the cord");
  await surgeon.screenshot({ path: "test-results/evidence/operation-note.png", fullPage: true });
  expect(await quality(surgeon)).toEqual({ serious: [], overflow: 0 });
  // the anaesthetic record: the list says it is missing; it is refused a signature until it says what was given, then signed
  await surgeon.goto("/theatre");
  await expect(surgeon.getByRole("region", { name: /Operation notes awaiting you/ }), "nothing is owed any more").toHaveCount(0);
  await expect(surgeon.getByRole("region", { name: "Theatre 1" })).toContainText("note signed");
  await expect(surgeon.getByRole("region", { name: "Theatre 1" })).toContainText("no anaesthetic record yet");
  const recordsOwed = surgeon.getByRole("region", { name: /Anaesthetic records awaiting you/ });
  await expect(recordsOwed, "the one named as anaesthetist is reminded").toContainText("Sunita Sharma");
  await expect(recordsOwed.getByRole("link", { name: /Write the record/ })).toBeVisible();
  await openChart(surgeon, "Sharma", "care");
  const record = surgeon.getByRole("group", { name: /Anaesthetic record/ });
  await record.getByText("Write the anaesthetic record").click();
  await expect(record.getByLabel("Anaesthesia given"), "what was given is chosen, not copied from the booking").toHaveValue("");
  await expect(record).toContainText("booked: Spinal or epidural");
  await record.getByLabel("ASA physical status").selectOption("2");
  await record.getByLabel("Assessment before the operation").fill("Mallampati 2, fasted 8 hours");
  await record.getByRole("button", { name: "Sign record" }).click();
  await expect(record.getByRole("alert")).toContainText("drugs given");
  await record.getByLabel("Anaesthesia given").selectOption("SPINAL");
  await record.getByLabel("Drugs and fluids given").fill("Bupivacaine heavy 12 mg; Ringer lactate 1 litre");
  await record.getByRole("button", { name: "Sign record" }).click();
  await expect(record).toContainText(/Signed by Dr\. Meera Rao/);
  await expect(record).toContainText("ASA II");
  await surgeon.screenshot({ path: "test-results/evidence/anaesthetic-record.png", fullPage: true });
  // both signed papers on one sheet to print
  await surgeon.getByRole("link", { name: /^Print the signed papers/ }).click();
  const sheet = surgeon.getByRole("article");
  await expect(sheet.getByRole("heading", { level: 1 })).toHaveText("Operation note");
  await expect(sheet).toContainText("Sunita Sharma");
  await expect(sheet).toContainText("Sac reduced, mesh repair, skin closed in layers");
  await expect(sheet).toContainText("Histology: benign lipoma of the cord");
  await expect(sheet).toContainText("Bupivacaine heavy 12 mg");
  await expect(sheet).toContainText(/sign in .* · time out .* · sign out/);
  await expect(sheet).toContainText("Polypropylene mesh 15 x 10 cm (Right groin) · Meshco · lot LOT-7781");
  await expect(sheet).toContainText("The closing count agrees.");
  await surgeon.screenshot({ path: "test-results/evidence/operation-sheet.png", fullPage: true });
  expect(await quality(surgeon)).toEqual({ serious: [], overflow: 0 });
  await surgeon.goto("/theatre");
  await expect(surgeon.getByRole("region", { name: "Theatre 1" })).toContainText("anaesthetic record signed");
  await expect(surgeon.getByRole("region", { name: /Anaesthetic records awaiting you/ }), "signed: nothing is owed").toHaveCount(0);
  await surgeon.context().close();

  // a nurse reads the signed note and cannot add to it
  const reader = await as(browser, "nurse");
  await openChart(reader, "Sharma", "care");
  await expect(reader.getByRole("group", { name: /Operation note/ })).toContainText("Sac reduced, mesh repair");
  await expect(reader.getByText("Add to this note")).toHaveCount(0);
  await expect(reader.getByRole("group", { name: /Anaesthetic record/ })).toContainText("Bupivacaine heavy 12 mg");
  await expect(reader.getByText("Add to this record")).toHaveCount(0);
  await reader.context().close();

  const desk = await as(browser, "frontdesk");
  await desk.goto("/theatre");
  await expect(desk.getByText("Repair of inguinal hernia"), "the front desk has no theatre list").toHaveCount(0);
  await expect(desk.getByRole("link", { name: "Theatre" })).toHaveCount(0);
  await desk.context().close();
});

// Version 1.20: an operation called off after the sign in keeps its anaesthetic record, which is signed and printed with why.
test("an operation called off after the anaesthetic keeps its anaesthetic record", async ({ browser }) => {
  const doctor = await as(browser, "doctor");
  await doctor.goto("/theatre");
  const previous = new URL((await doctor.getByRole("link", { name: "← Previous" }).getAttribute("href"))!, "http://x").searchParams.get("day")!;
  const today = new Date(new Date(`${previous}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
  await openChart(doctor, "Verma", "care");
  const ops = doctor.getByRole("region", { name: "Operations" });
  await ops.getByLabel("Operation", { exact: true }).fill("Excision of a lipoma");
  await ops.getByLabel("Side").selectOption("LEFT");
  await ops.getByLabel("Anaesthesia").selectOption("GENERAL");
  await ops.getByLabel(/^Anaesthetist/).selectOption({ label: "Dr. Meera Rao" }); // named at the booking
  await ops.getByLabel("Planned start").fill(`${today}T14:00`);
  await ops.getByLabel("Minutes").fill("30");
  await ops.getByRole("button", { name: "Book operation" }).click();
  await done(doctor, /Operation booked/);

  const nurse = await as(browser, "nurse");
  await nurse.goto("/theatre");
  const row = nurse.getByRole("region", { name: "Theatre 1" }).getByRole("listitem").filter({ hasText: "Verma" });
  await row.getByRole("checkbox").check();
  await row.getByRole("button", { name: "Record sign in" }).click();
  await expect(row).toContainText("in theatre");
  await expect(row).toContainText("anaesthetist Dr. Meera Rao");
  await row.getByText(/Cancel the operation of .*Verma/).click();
  await row.getByLabel("Why it is called off").fill("Pressure fell after induction");
  await row.getByRole("button", { name: "Cancel operation" }).click();
  await expect(row.getByRole("button", { name: "Record time out" })).toHaveCount(0);
  await nurse.context().close();

  await openChart(doctor, "Verma", "care");
  const record = doctor.getByRole("group", { name: /Anaesthetic record/ });
  await record.getByText("Write the anaesthetic record").click();
  await expect(record).toContainText("This operation was called off");
  await expect(record.getByText("still under way")).toHaveCount(0);
  await record.getByLabel("Anaesthesia given").selectOption("GENERAL");
  await record.getByLabel("Drugs and fluids given").fill("Propofol 150 mg; fentanyl 100 micrograms");
  await record.getByLabel("Events and complications").fill("Pressure fell to 70 systolic after induction");
  await record.getByRole("button", { name: "Sign record" }).click();
  await expect(record).toContainText(/Signed by Dr\. Meera Rao/);
  await doctor.getByRole("region", { name: "Operations" }).getByRole("link", { name: /^Print the signed papers/ }).click();
  const sheet = doctor.getByRole("article");
  await expect(sheet.getByRole("heading", { level: 1 })).toHaveText("Anaesthetic record (operation called off)");
  await expect(sheet).toContainText("Pressure fell after induction");
  await expect(sheet).toContainText("Propofol 150 mg");
  await expect(sheet.getByText("not signed yet")).toHaveCount(0);
  await doctor.screenshot({ path: "test-results/evidence/operation-sheet-called-off.png", fullPage: true });
  await doctor.context().close();
});

// Version 1.23: the patient's implant card, printed by the clinic and opened by the patient on the portal.
test("an implant goes on a card the clinic prints and the patient opens on the portal", async ({ browser }) => {
  // before any implant: the patient is told there is none, and has no section for it
  const before = await as(browser, "asha");
  await before.goto("/portal/implants");
  await expect(before.getByText("No implant is recorded for you at this clinic.")).toBeVisible();
  await before.goto("/portal");
  await expect(before.getByRole("heading", { name: "My medicines" })).toBeVisible();
  await expect(before.getByRole("region", { name: "My implants" })).toHaveCount(0);
  await before.context().close();

  const doctor = await as(browser, "doctor");
  await doctor.goto("/theatre");
  const previous = new URL((await doctor.getByRole("link", { name: "← Previous" }).getAttribute("href"))!, "http://x").searchParams.get("day")!;
  const today = new Date(new Date(`${previous}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
  await openChart(doctor, "Verma", "care");
  const ops = doctor.getByRole("region", { name: "Operations" });
  await expect(ops.getByRole("link", { name: "Print the implant card" }), "no implant yet: no card").toHaveCount(0);
  await ops.getByLabel("Operation", { exact: true }).fill("Fixation of a fractured ankle");
  await ops.getByLabel("Side").selectOption("LEFT");
  await ops.getByLabel("Anaesthesia").selectOption("LOCAL");
  await ops.getByLabel("Planned start").fill(`${today}T16:00`);
  await ops.getByLabel("Minutes").fill("30");
  await ops.getByRole("button", { name: "Book operation" }).click();
  await done(doctor, /Operation booked/);
  // Version 1.29: how to prepare, in the clinic's own words, for the patient to read on the portal
  const prep = ops.getByRole("group", { name: "How to prepare, Fixation of a fractured ankle" });
  await expect(prep).toContainText("nothing written");
  const box = prep.getByLabel(/When to come and what to do before/), savePrep = prep.getByRole("button", { name: "Save for the patient" });
  await box.fill("Come to the ward at 14:00.");
  await savePrep.click();
  await expect(prep.getByRole("status")).toContainText("Saved.");
  // a second save from the same page, without a reload: the form knows the copy it now holds is its own (the patient reads the second line below)
  await box.fill("Come to the ward at 14:00.\nNothing to eat after 08:00.");
  await Promise.all([doctor.waitForResponse((r) => r.request().method() === "POST"), savePrep.click()]);
  await expect(prep.getByRole("status")).toContainText("Saved.");
  await expect(prep.getByRole("alert")).toHaveCount(0);
  await expect(prep.getByRole("note")).toHaveCount(0);
  await expect(prep).toContainText("for the portal");
  await expect(prep).toContainText("Written by Dr. Meera Rao");
  await doctor.screenshot({ path: "test-results/evidence/operation-preparation.png", fullPage: true });
  // Version 1.36: told by phone, the physician records the patient's word, and takes back one recorded by mistake
  await prep.getByRole("button", { name: /The patient says they have the instructions/ }).click();
  await expect(prep).toContainText(/Dr\. Meera Rao recorded on .* that the patient said, by phone or in person, that they have these instructions\./);
  await doctor.screenshot({ path: "test-results/evidence/preparation-said.png", fullPage: true });
  await prep.getByRole("button", { name: /Recorded by mistake/ }).click();
  await expect(prep.getByRole("button", { name: /The patient says they have the instructions/ })).toBeVisible();
  await expect(prep).not.toContainText("that the patient said, by phone or in person");
  // Version 1.37: the front desk records the patient's word on its own page, sees its record there, and takes back its own
  const clerk = await as(browser, "frontdesk");
  await clerk.goto(new URL(doctor.url()).pathname);
  const word = clerk.getByRole("region", { name: "Sheets on how to prepare for an operation" });
  await word.getByRole("button", { name: /The patient says they have the instructions/ }).click();
  await expect(word).toContainText(/You recorded on .* that the patient said, by phone or in person, that they have these instructions\./);
  await expect(word.getByRole("button", { name: /The patient says they have the instructions/ })).toHaveCount(0);
  await clerk.screenshot({ path: "test-results/evidence/desk-preparation-said.png", fullPage: true });
  expect(await quality(clerk)).toEqual({ serious: [], overflow: 0 });
  await word.getByRole("button", { name: /Recorded by mistake/ }).click();
  await expect(word.getByRole("button", { name: /The patient says they have the instructions/ })).toBeVisible();
  await expect(word).not.toContainText("You recorded on");
  // Version 1.38: the desk rings the patient about preparing and records the call on the preparation list
  await clerk.goto("/theatre/preparation");
  const ring = clerk.getByRole("region", { name: /to see to/ }).getByRole("listitem").filter({ hasText: "Asha Verma" });
  await expect(ring).toContainText("Telephone +91 90000 10001");
  await ring.getByLabel("Outcome of the call to Asha Verma").selectOption("NO_ANSWER");
  await ring.getByLabel("Note on the call to Asha Verma").fill("Rang twice");
  await ring.getByRole("button", { name: "Record call" }).click();
  await expect(ring).toContainText(/Telephoned .*: No answer · Kavya Reddy · Rang twice/);
  await clerk.screenshot({ path: "test-results/evidence/preparation-call.png", fullPage: true });
  expect(await quality(clerk)).toEqual({ serious: [], overflow: 0 });
  // Version 1.39: the call stays on the patient's page, for the desk and on the chart
  await ring.getByRole("link", { name: /Open patient/ }).click();
  await expect(clerk.getByRole("region", { name: "Sheets on how to prepare for an operation" })).toContainText(/Telephoned .*: No answer · Kavya Reddy · Rang twice/);
  await clerk.screenshot({ path: "test-results/evidence/desk-preparation-calls.png", fullPage: true });
  await clerk.context().close();
  // Version 1.35: the patient says on the portal that she has read them, and the team sees that on the chart
  const told = await as(browser, "asha");
  await told.goto("/portal/appointments");
  const howTo = told.getByRole("group", { name: "How to prepare, Fixation of a fractured ankle" });
  await howTo.getByRole("button", { name: /I have read this/ }).click();
  await expect(howTo).toContainText(/You told the clinic on .* that you have read this\./);
  await expect(howTo.getByRole("button", { name: /I have read this/ })).toHaveCount(0);
  await told.screenshot({ path: "test-results/evidence/portal-preparation-read.png", fullPage: true });
  expect(await quality(told)).toEqual({ serious: [], overflow: 0 });
  await told.context().close();
  await doctor.reload();
  await expect(prep).toContainText(/The patient said on the portal on .* that they have read these instructions\./);
  await expect(prep, "the desk's call, kept on the chart after the patient confirmed").toContainText(/Telephoned .*: No answer · Kavya Reddy · Rang twice/);
  // Version 1.30: the same words on a sheet to print, for a patient who does not use the portal
  const paper = await doctor.context().newPage();
  await paper.goto((await prep.getByRole("link", { name: /Print for a patient without the portal/ }).getAttribute("href"))!);
  const sheet = paper.getByRole("article", { name: "How to prepare for your operation" });
  await expect(sheet).toContainText("Fixation of a fractured ankle · Left");
  await expect(sheet).toContainText("Come to the ward at 14:00.");
  await expect(sheet).toContainText("Nothing to eat after 08:00.");
  await expect(sheet).toContainText("not when to arrive");
  await expect(sheet).not.toContainText("Dr. Meera Rao on"); // the paper says the clinic wrote it, as the portal does
  await paper.screenshot({ path: "test-results/evidence/preparation-sheet.png", fullPage: true });
  expect(await quality(paper)).toEqual({ serious: [], overflow: 0 });
  await paper.getByRole("link", { name: "+ हिन्दी" }).click();
  await expect(paper.getByRole("article")).toContainText("अपने ऑपरेशन की तैयारी कैसे करें");
  await expect(paper.getByRole("article")).toContainText("Come to the ward at 14:00.");
  // Version 1.31: the front desk, which does not open the chart, hands the same sheet over: its list says when and where; the sheet is the patient's paper and names the operation
  const front = await as(browser, "frontdesk");
  await front.goto(new URL(doctor.url()).pathname);
  const papers = front.getByRole("region", { name: "Sheets on how to prepare for an operation" });
  await expect(papers).toContainText(/Planned start in theatre: .* · Theatre 1/);
  await expect(front.getByRole("main")).not.toContainText("Fixation of a fractured ankle");
  await front.screenshot({ path: "test-results/evidence/desk-papers.png", fullPage: true });
  expect(await quality(front)).toEqual({ serious: [], overflow: 0 });
  await expect(papers).toContainText("each opening is recorded");
  await papers.getByRole("link", { name: /Print the sheet on how to prepare/ }).click();
  await expect(front.getByRole("article", { name: "How to prepare for your operation" })).toContainText("Come to the ward at 14:00.");
  await expect(front.getByRole("article"), "the patient's paper names the operation, and the desk reads it").toContainText("Fixation of a fractured ankle");
  await expect(front.getByRole("link", { name: "← Back to the patient" })).toBeVisible();
  // Version 1.32: looking is not handing over, so the desk is asked to say so when it does
  await expect(front.getByRole("note")).toContainText("does not say the patient has it");
  await expect(front.getByRole("button", { name: "The patient has this sheet" })).toBeVisible();
  await front.context().close();
  // the words change after two people opened the sheet: the chart asks whether it was handed over, and names them
  await box.fill("Come to the ward at 14:00.\nNothing to eat after 08:00.\nBring your medicines.");
  await savePrep.click();
  await expect(prep).toContainText("that paper is now out of date");
  await expect(prep, "two people opened the sheet; nobody said it was handed over").toContainText("nobody has said whether the patient was given it");
  await expect(prep.getByRole("button", { name: "No sheet was handed over" })).toBeVisible();
  await expect(prep, "the note names everyone to ask").toContainText(/opened for printing by Dr\. Meera Rao, [^,]+, first on/);
  await doctor.screenshot({ path: "test-results/evidence/paper-not-handed.png", fullPage: true });
  // opening the new sheet does not clear that note: looking is not handing over
  paper.on("dialog", (d) => void d.accept());
  await paper.goto(new URL(paper.url()).pathname);
  await expect(paper.getByRole("article")).toContainText("Bring your medicines.");
  await expect(paper.getByRole("note")).toContainText("does not clear the note on the chart");
  // the chart was read before that opening, so its answer is refused until it is read again
  await prep.getByRole("button", { name: "No sheet was handed over" }).click();
  await expect(prep.getByRole("alert").filter({ hasText: "opened again" })).toBeVisible();
  await doctor.reload();
  await expect(prep, "looked at, not handed over").toContainText("that paper is now out of date");
  // nobody handed a sheet over, and the chart can say so: the note is answered without anyone claiming the patient was told
  await prep.getByRole("button", { name: "No sheet was handed over" }).click();
  await expect(prep).not.toContainText("that paper is now out of date");
  // the sheet is opened again, handed over, and only then said to be with the patient
  await paper.reload();
  await expect(paper.getByRole("note")).toContainText("does not say the patient has it");
  await doctor.reload();
  await expect(prep).toContainText("nobody has said that the patient was given it");
  await paper.getByRole("button", { name: "The patient has this sheet" }).click();
  await expect(paper.getByRole("button", { name: "The patient has this sheet" })).toHaveCount(0);
  await expect(paper.getByRole("note")).toContainText("Recorded: the patient has this sheet");
  // Version 1.33: pressed by mistake, it is taken back, and said again once the sheet really is handed over
  await paper.getByRole("button", { name: "Recorded by mistake" }).click();
  await expect(paper.getByRole("note")).toContainText("does not say the patient has it");
  await paper.getByRole("button", { name: "The patient has this sheet" }).click();
  await expect(paper.getByRole("note")).toContainText("Recorded: the patient has this sheet");
  await doctor.reload();
  await expect(prep).toContainText("Bring your medicines.");
  await expect(prep).toContainText("The patient has this sheet (recorded");
  // another tab moves the operation by half an hour while this one still shows the old time
  const tab = await doctor.context().newPage();
  await tab.goto("/theatre");
  const fixation = tab.getByRole("region", { name: "Theatre 1" }).getByRole("listitem").filter({ hasText: "Fixation of a fractured ankle" });
  await expect(fixation).not.toContainText("written before this operation was moved");
  await fixation.getByText(/^Move .*Verma/).click();
  await fixation.getByLabel("New start").fill(`${today}T16:30`);
  await fixation.getByRole("button", { name: "Move operation" }).click();
  await expect(fixation).toContainText("written before this operation was moved");
  await expect(fixation).toContainText("The patient was handed a printed sheet on how to prepare");
  await fixation.getByText(/Cancel the operation of .*Verma/).click();
  await expect(fixation, "whoever calls it off is reminded of the paper").toContainText("Tell them the operation is called off.");
  await tab.close();
  // the paper cannot be printed again as it stands: the words were written for the old time
  await paper.reload();
  await expect(paper.getByRole("alert").filter({ hasText: "written before the operation was moved" })).toBeVisible();
  await expect(paper.getByRole("article")).toHaveCount(0);
  await paper.close();
  // this tab was filled for the old time: it cannot save, and what was typed stays in the box
  await box.fill("Come to the ward at 14:30.");
  await savePrep.click();
  await expect(prep.getByRole("alert")).toContainText("was moved after you opened this page");
  await expect(box).toHaveValue("Come to the ward at 14:30.");
  // Version 1.25: two more bookings, one called off for a reason and one that was a mistake
  for (const [procedure, time] of [["Release of a trigger finger", "18:00"], ["Removal of a wrist plate", "19:00"]]) {
    await ops.getByLabel("Operation", { exact: true }).fill(procedure);
    await ops.getByLabel("Side").selectOption("RIGHT");
    await ops.getByLabel("Anaesthesia").selectOption("NONE");
    await ops.getByLabel("Planned start").fill(`${today}T${time}`);
    await ops.getByLabel("Minutes").fill("30");
    await ops.getByRole("button", { name: "Book operation" }).click();
    await expect(ops.getByText(procedure)).toBeVisible();
  }
  // the page has refreshed with the new time under a box filled for the old one, and says so
  await expect(prep.getByRole("note")).toContainText("changed after this box was filled");
  await expect(prep).toContainText("that paper is now out of date: tell the patient");
  await expect(prep.getByRole("button", { name: "No sheet was handed over" }), "someone said the patient has it").toHaveCount(0);
  await prep.getByRole("button", { name: "The patient was told" }).click();
  await expect(prep).not.toContainText("that paper is now out of date");
  await expect(prep.getByRole("link", { name: /Print for a patient/ })).toHaveCount(0);
  await doctor.goto("/theatre");
  for (const [procedure, mistake] of [["Release of a trigger finger", false], ["Removal of a wrist plate", true]] as const) {
    const booked = doctor.getByRole("region", { name: "Theatre 1" }).getByRole("listitem").filter({ hasText: procedure });
    await booked.getByText(/Cancel the operation of .*Verma/).click();
    await booked.getByLabel("Why it is called off").fill(mistake ? "Booked on the wrong chart" : "Surgeon unwell");
    if (mistake) await booked.getByLabel(/booked by mistake/).check();
    await booked.getByRole("button", { name: "Cancel operation" }).click();
    await expect(booked).toContainText(mistake ? "Booked on the wrong chart · booked by mistake, not shown to the patient" : "Surgeon unwell");
  }
  await doctor.context().close();

  // once booked, the patient sees the plan on the portal; one called off on the table (the test above) is not a plan, nor is a mistaken booking
  const waiting = await as(browser, "asha");
  await waiting.goto("/portal/appointments");
  const planned = waiting.getByRole("region", { name: "My operation" });
  await expect(planned).toContainText(/Was planned for .* · Release of a trigger finger, right side · Theatre 1/);
  await expect(planned.getByText("called off", { exact: true })).toBeVisible();
  await expect(planned).not.toContainText("Surgeon unwell");
  await expect(planned).not.toContainText("Removal of a wrist plate");
  await expect(planned).not.toContainText("anaesthesia: none");
  await expect(planned).toContainText("not when to arrive");
  await expect(planned).toContainText(/Planned start in theatre: .* · Fixation of a fractured ankle, left side · Theatre 1/);
  await expect(planned).toContainText("Surgeon Dr. Meera Rao · planned anaesthesia: local");
  await expect(planned.getByText("booked", { exact: true })).toBeVisible();
  const how = planned.getByRole("group", { name: "How to prepare, Fixation of a fractured ankle" });
  await expect(how).toContainText("Come to the ward at 14:00.");
  await expect(how).toContainText("Nothing to eat after 08:00.");
  await expect(how.getByRole("note")).toContainText(/written when the operation was planned for .*A time or place in them may now be wrong\. If the operation is now earlier, anything to be done by a certain time may need to be done earlier\./);
  await expect(planned.getByRole("group", { name: /How to prepare/ }), "none for the one called off").toHaveCount(1);
  await expect(planned).not.toContainText("Excision of a lipoma");
  await waiting.screenshot({ path: "test-results/evidence/portal-operation.png", fullPage: true });
  expect(await quality(waiting)).toEqual({ serious: [], overflow: 0 });
  await waiting.context().close();

  const nurse = await as(browser, "nurse");
  await nurse.goto("/theatre");
  // Version 1.34: while its instructions are for another time, the coming operation is on the preparation list
  await nurse.getByRole("link", { name: "Preparation list" }).click();
  await nurse.waitForURL(/\/theatre\/preparation/);
  const todo = nurse.getByRole("region", { name: /to see to/ }).getByRole("listitem").filter({ hasText: "Fixation of a fractured ankle" });
  await expect(todo).toContainText("Asha Verma");
  await expect(todo).toContainText("The time or the theatre changed after the instructions were written");
  await expect(todo.getByRole("link", { name: /Sheet to print/ }), "no sheet until the words are checked").toHaveCount(0);
  await nurse.screenshot({ path: "test-results/evidence/preparation-list.png", fullPage: true });
  expect(await quality(nurse)).toEqual({ serious: [], overflow: 0 });
  await nurse.goto("/theatre");
  const row = nurse.getByRole("region", { name: "Theatre 1" }).getByRole("listitem").filter({ hasText: "Fixation of a fractured ankle" });
  await row.getByRole("checkbox").check();
  await row.getByRole("button", { name: "Record sign in" }).click();
  await expect(row).toContainText("in theatre");
  await row.getByRole("checkbox").check();
  await row.getByRole("button", { name: "Record time out" }).click();
  const implants = row.getByRole("group", { name: "Implants, Asha Verma" });
  await implants.getByText("Record an implant of Asha Verma").click();
  // Version 1.24: the pack's barcode is read into the form; reading it saves nothing
  const scan = implants.getByLabel(/^Barcode on the pack/), lot = implants.getByLabel("Lot or batch number");
  await scan.pressSequentially("010950600013435210AB21"); // as a scanner types it, with its separator as Ctrl+]
  await scan.press("Control+]");
  await scan.pressSequentially("21S-9");
  await scan.press("Enter");
  await expect(implants.getByText(/Read from the barcode: device identifier 09506000134352, lot AB21, serial number S-9\. Not in it: expiry date\./)).toBeVisible();
  await expect(lot).toHaveValue("AB21");
  await scan.fill("(01)09506000134353(10)WRONG"); // a digit misread: said, and nothing changed
  await implants.getByRole("button", { name: "Read barcode" }).click();
  await expect(implants.getByText(/device identifier in this barcode has a wrong digit/)).toBeVisible();
  await expect(lot).toHaveValue("AB21");
  // the failed scan is selected, so the next one replaces it: the label's second barcode, which fills what it holds and leaves the device identifier
  await scan.pressSequentially("(17)301231(10)LOT-5521(21)PL-0042");
  await scan.press("Enter");
  await expect(implants.getByText(/Not in it: device identifier\. A box the barcode did not fill is left as it was\./)).toBeVisible();
  await expect(lot).toHaveValue("LOT-5521");
  // with everything needed filled in, Enter in a box does not save: not in the barcode box, and not in the lot box a scanner was aimed at by mistake
  await implants.getByLabel("What it is").fill("Titanium plate, 6 holes");
  await implants.getByLabel("Maker").fill("Plateco");
  await scan.fill("(01)00614141999996(10)OTHER"); // another pack: nothing of the last one stays
  await scan.press("Enter");
  await expect(implants.getByText(/This is another pack/)).toBeVisible();
  await expect(implants.getByLabel(/^Serial number/)).toHaveValue("");
  await lot.press("Enter");
  await scan.fill("(01)09506000134352(17)301231(10)LOT-5521(21)PL-0042"); // as printed beside the barcode
  await scan.press("Enter");
  await expect(lot).toHaveValue("LOT-5521");
  await expect(implants.getByLabel(/^Serial number/)).toHaveValue("PL-0042");
  await expect(implants.getByLabel(/^Expiry date/)).toHaveValue("2030-12-31");
  await expect(implants.getByLabel(/^Device identifier/)).toHaveValue("09506000134352");
  await expect(implants.getByText("None recorded.")).toBeVisible(); // not saved yet
  await implants.getByLabel("Where it was placed").fill("Left ankle");
  await nurse.screenshot({ path: "test-results/evidence/implant-barcode.png", fullPage: true });
  expect(await quality(nurse)).toEqual({ serious: [], overflow: 0 });
  await implants.getByRole("button", { name: "Record implant" }).click();
  await expect(implants).toContainText("lot LOT-5521 · serial PL-0042 · device identifier 09506000134352");
  await row.getByRole("checkbox").check();
  await row.getByRole("button", { name: "Record sign out" }).click();
  await expect(row).toContainText("done");
  await nurse.reload(); // signed out in the database: the patient's own card waits for it
  await expect(nurse.getByRole("region", { name: "Theatre 1" }).getByRole("listitem").filter({ hasText: "Fixation of a fractured ankle" })).toContainText(/sign out .* by Priya Nair/);

  // the clinic's card, from the chart
  await openChart(nurse, "Verma", "care");
  await nurse.getByRole("link", { name: "Print the implant card" }).click();
  const card = nurse.getByRole("article", { name: "Implant card" });
  for (const text of ["Asha Verma", "Titanium plate, 6 holes", "Plateco", "LOT-5521", "PL-0042", "09506000134352", "Left ankle", "Fixation of a fractured ankle, left", "Dr. Meera Rao"]) await expect(card).toContainText(text);
  await nurse.screenshot({ path: "test-results/evidence/implant-card.png", fullPage: true });
  expect(await quality(nurse)).toEqual({ serious: [], overflow: 0 });
  await nurse.context().close();

  // the patient's own, on the portal
  const asha = await as(browser, "asha");
  await asha.goto("/portal");
  const mine = asha.getByRole("region", { name: "My implants" });
  await expect(mine).toContainText("Titanium plate, 6 holes (Left ankle) · placed on");
  await asha.screenshot({ path: "test-results/evidence/portal-implants.png", fullPage: true });
  await mine.getByRole("link", { name: "Open my implant card" }).click();
  const own = asha.getByRole("article", { name: "Implant card" });
  for (const text of ["Asha Verma", "LOT-5521", "PL-0042", "09506000134352", "It does not say whether a scan", "Only implants placed and recorded at this clinic are listed"]) await expect(own).toContainText(text);
  await asha.screenshot({ path: "test-results/evidence/portal-implant-card.png", fullPage: true });
  expect(await quality(asha)).toEqual({ serious: [], overflow: 0 });
  await asha.goto("/portal/appointments"); // the operation is done: it is no longer something to come
  await expect(asha.getByRole("heading", { name: "Appointments", level: 1 })).toBeVisible();
  const left = asha.getByRole("region", { name: "My operation" }); // only the one called off today is still listed
  await expect(left).toContainText("Release of a trigger finger");
  await expect(left).not.toContainText("Fixation of a fractured ankle");
  await expect(left).not.toContainText("not when to arrive");
  await asha.goto("/portal/access"); // that the clinic printed it is in her own trail
  await expect(asha.getByText("Opened your implant card to print").first()).toBeVisible();
  await asha.context().close();

  // Version 1.26: the finished operation, its anaesthesia and its implant are offered on the patient's bill
  const desk = await as(browser, "frontdesk");
  await desk.goto("/billing?q=Verma");
  await desk.getByRole("button", { name: "Start invoice" }).click();
  await desk.waitForURL(/\/billing\/c/);
  const unbilled = desk.getByRole("region", { name: "Not yet billed" });
  const operation = unbilled.getByRole("listitem").filter({ hasText: "Operation: Fixation of a fractured ankle" });
  await expect(operation).toContainText("₹15,000.00 · price code OT");
  await expect(unbilled.getByRole("listitem").filter({ hasText: "Anaesthesia: local" })).toContainText("₹800.00 · price code ANAES-LOCAL");
  // no price is set for the implant's device identifier: the desk is told the price code, and may type a price to add it once
  const implant = unbilled.getByRole("listitem").filter({ hasText: "Implant: Titanium plate, 6 holes (Plateco)" });
  await expect(implant).toContainText("price code IMP-09506000134352");
  await expect(implant.getByRole("button", { name: "Add", exact: true })).toHaveCount(0);
  await expect(unbilled).not.toContainText("Excision of a lipoma"); // called off on the table: not charged here
  await expect(unbilled).not.toContainText("Release of a trigger finger");
  await operation.getByRole("button", { name: "Add" }).click();
  await expect(desk.getByRole("table")).toContainText("Operation: Fixation of a fractured ankle");
  await expect(unbilled.getByRole("listitem").filter({ hasText: "Operation: Fixation of a fractured ankle" })).toHaveCount(0);
  await implant.getByLabel("Its price (₹)").fill("4200");
  await implant.getByRole("button", { name: "Add at this price" }).click();
  await expect(desk.getByRole("table")).toContainText("Implant: Titanium plate, 6 holes (Plateco)");
  await expect(desk.getByRole("row", { name: /Total/ })).toContainText("₹19,200.00");
  await expect(unbilled.getByRole("listitem").filter({ hasText: "Implant: Titanium plate" })).toHaveCount(0);
  await desk.screenshot({ path: "test-results/evidence/invoice-operation.png", fullPage: true });
  expect(await quality(desk)).toEqual({ serious: [], overflow: 0 });
  await desk.context().close();
});
