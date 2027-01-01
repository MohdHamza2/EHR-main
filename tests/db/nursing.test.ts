// The nurse's medicines round, the fluid chart and outside results in another unit, against a real database.
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";
import { addLabResult } from "@/server/clinical";
import * as ward from "@/server/inpatient";
import { importHl7, unfiledResults } from "@/server/lab";
import * as nursing from "@/server/nursing";
import { breakGlass, setRestricted } from "@/server/access";

const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
if (!/_(test|e2e)$/.test(dbName) && process.env.ALLOW_DB_TESTS !== "1") throw new Error(`Refusing to write test data into "${dbName}". Use a database whose name ends in _test.`);

const who: Record<string, Actor> = {};
const status = (code: number) => expect.objectContaining({ status: code });
const HOUR = 3600_000;
let asha: string, stayId: string, metformin: string, telmisartan: string;

beforeAll(async () => {
  for (const u of await db.user.findMany()) who[u.email.split("@")[0]] = { id: u.id, name: u.name, role: u.role, patientId: u.patientId };
  asha = (await db.patient.findFirstOrThrow({ where: { firstName: "Asha" } })).id;
  await ward.createWard(who.admin, { name: "Nursing Test Ward", kind: "GENERAL", beds: 1 });
  const bed = (await ward.freeBeds(who["nurse.priya"])).find((b) => b.label.startsWith("Nursing Test Ward"))!;
  stayId = (await ward.admit(who["nurse.priya"], asha, { bedId: bed.id, reason: "Nursing round test" })).id;
  const meds = await db.medicationRequest.findMany({ where: { patientId: asha, status: "ACTIVE" } });
  metformin = meds.find((m) => m.medicationDisplay.startsWith("Metformin"))!.id;
  telmisartan = meds.find((m) => m.medicationDisplay.startsWith("Telmisartan"))!.id;
});

describe("the medicines round", () => {
  it("shows each prescription as due, and only nurses and physicians may record a dose", async () => {
    const chart = await nursing.nursingChart(who["nurse.priya"], stayId);
    expect(chart.lines.map((l) => l.state)).toEqual(["due", "due"]);
    await expect(nursing.recordDose(who.frontdesk, stayId, metformin, { status: "GIVEN" })).rejects.toEqual(status(403));
    await expect(nursing.recordDose(who.pharmacy, stayId, metformin, { status: "GIVEN" })).rejects.toEqual(status(403));
    await expect(nursing.nursingChart(who.admin, stayId)).rejects.toEqual(status(403));
  });

  it("records a dose, then refuses a second one inside the interval unless a reason is given", async () => {
    await nursing.recordDose(who["nurse.priya"], stayId, metformin, { status: "GIVEN" });
    const line = (await nursing.nursingChart(who["nurse.priya"], stayId)).lines.find((l) => l.id === metformin)!;
    expect(line).toMatchObject({ state: "not-due", early: true, givenIn24h: 1 });
    await expect(nursing.recordDose(who["nurse.priya"], stayId, metformin, { status: "GIVEN" })).rejects.toEqual(status(409));
    await nursing.recordDose(who["dr.rao"], stayId, metformin, { status: "GIVEN", reason: "Prescriber asked for an extra dose" });
    expect(await db.medicationAdministration.count({ where: { admissionId: stayId, medicationRequestId: metformin, status: "GIVEN" } })).toBe(2);
  });

  it("a dose charted late carries the time it was given, and the next dose is counted from then", async () => {
    const nurse = who["nurse.priya"], ago = (h: number) => new Date(Date.now() - h * 3600_000);
    const stay = await db.admission.findUniqueOrThrow({ where: { id: stayId } });
    await db.admission.update({ where: { id: stayId }, data: { admittedAt: ago(12.5) } });
    const med = await db.medicationRequest.create({ data: { patientId: stay.patientId, medicationCode: "amlodipine", medicationDisplay: "Amlodipine 5 mg tablet", dosageInstruction: "1 tablet twice a day", authoredOn: ago(12.5) } });
    for (const at of [ago(-1), ago(13)]) await expect(nursing.recordDose(nurse, stayId, med.id, { status: "GIVEN", at: at.toISOString() }), at.toISOString()).rejects.toEqual(status(400));
    // not before the medicine was prescribed
    const newer = await db.medicationRequest.create({ data: { patientId: stay.patientId, medicationCode: "cetirizine", medicationDisplay: "Cetirizine 10 mg tablet", dosageInstruction: "1 tablet at night", authoredOn: ago(2) } });
    await expect(nursing.recordDose(nurse, stayId, newer.id, { status: "GIVEN", at: ago(3).toISOString() })).rejects.toThrow(/was prescribed at/);
    // ...but the minute it was prescribed in is fine: the form gives whole minutes
    const justNow = await db.medicationRequest.create({ data: { patientId: stay.patientId, medicationCode: "cetirizine", medicationDisplay: "Cetirizine 10 mg tablet", dosageInstruction: "1 tablet at night", authoredOn: new Date(ago(2).getTime() + 30_000) } });
    await nursing.recordDose(nurse, stayId, justNow.id, { status: "GIVEN", at: ago(2).toISOString() });
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: justNow.id } });
    await db.medicationRequest.updateMany({ where: { id: { in: [newer.id, justNow.id] } }, data: { status: "STOPPED" } });
    // a one-day course that ended an hour ago: a dose given before the end can still be charted, with its time; one "now" cannot
    const course = await db.medicationRequest.create({ data: { patientId: stay.patientId, medicationCode: "metoprolol", medicationDisplay: "Metoprolol 25 mg tablet", dosageInstruction: "25 mg by mouth twice a day for 1 day", doseAmount: 25, doseUnit: "mg", route: "ORAL", frequency: "BD", durationDays: 1, authoredOn: ago(25) } });
    await expect(nursing.recordDose(nurse, stayId, course.id, { status: "GIVEN" })).rejects.toThrow(/ended on/);
    expect((await nursing.nursingChart(nurse, stayId)).lines.find((l) => l.id === course.id), "the round still offers the form, for a dose given before the end").toMatchObject({ state: "done", lateOnly: true });
    const before = ago(2);
    expect((await nursing.recordDose(nurse, stayId, course.id, { status: "GIVEN", at: before.toISOString() })).recordedAt).toEqual(before);
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: course.id } });
    await db.medicationRequest.update({ where: { id: course.id }, data: { status: "STOPPED" } });
    const given = ago(11.5);
    const dose = await nursing.recordDose(nurse, stayId, med.id, { status: "GIVEN", at: given.toISOString() });
    expect(dose.recordedAt).toEqual(given);
    expect(Date.now() - dose.chartedAt.getTime()).toBeLessThan(60_000);
    // twelve-hourly: 11.5 hours after the dose the next one is no longer early; counted from the moment of charting it would be
    expect((await nursing.nursingChart(nurse, stayId)).lines.find((l) => l.id === med.id)).toMatchObject({ lastGiven: { at: given }, early: false });
    await nursing.recordDose(nurse, stayId, med.id, { status: "GIVEN" });
    // a time that makes the dose early still needs the reason
    await expect(nursing.recordDose(nurse, stayId, med.id, { status: "GIVEN", at: ago(0.5).toISOString() })).rejects.toEqual(status(409));
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: med.id } }); // later tests count this patient's doses
    await db.medicationRequest.update({ where: { id: med.id }, data: { status: "STOPPED" } });
    await db.admission.update({ where: { id: stayId }, data: { admittedAt: stay.admittedAt } });
  });

  it("lets only one of two simultaneous recordings of the same dose through", async () => {
    const results = await Promise.allSettled([1, 2].map(() => nursing.recordDose(who["nurse.priya"], stayId, telmisartan, { status: "GIVEN" })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.medicationAdministration.count({ where: { admissionId: stayId, medicationRequestId: telmisartan } })).toBe(1);
  });

  it("needs a reason to hold or refuse, and shows an overdue dose on the bed board", async () => {
    await expect(nursing.recordDose(who["nurse.priya"], stayId, metformin, { status: "HELD" })).rejects.toEqual(status(400));
    // Move every metformin record 14 hours back: twice daily plus the one-hour window has passed.
    await db.medicationAdministration.updateMany({ where: { admissionId: stayId, medicationRequestId: metformin }, data: { recordedAt: new Date(Date.now() - 14 * HOUR) } });
    expect((await nursing.roundSummary(who["nurse.priya"]))[stayId]).toEqual({ due: 0, overdue: 1, untimed: 0, plan: 0 });
    await nursing.recordDose(who["nurse.priya"], stayId, metformin, { status: "REFUSED", reason: "Nausea" });
    expect((await nursing.roundSummary(who["nurse.priya"]))[stayId]).toEqual({ due: 0, overdue: 0, untimed: 0, plan: 0 });
  });

  it("will not record a drug the patient is allergic to as given", async () => {
    const amox = await db.medicationRequest.create({ data: { patientId: asha, medicationCode: "amoxicillin", medicationDisplay: "Amoxicillin 500 mg capsule", dosageInstruction: "1 capsule three times daily" } });
    const line = (await nursing.nursingChart(who["nurse.priya"], stayId)).lines.find((l) => l.id === amox.id)!;
    expect(line.allergy).toMatch(/penicillin/i);
    await expect(nursing.recordDose(who["nurse.priya"], stayId, amox.id, { status: "GIVEN", reason: "ordered" })).rejects.toEqual(status(409));
    await nursing.recordDose(who["nurse.priya"], stayId, amox.id, { status: "HELD", reason: "Penicillin allergy on file; prescriber informed" });
    await db.medicationRequest.update({ where: { id: amox.id }, data: { status: "STOPPED" } });
    await expect(nursing.recordDose(who["nurse.priya"], stayId, amox.id, { status: "HELD", reason: "x" })).rejects.toEqual(status(409)); // no longer active
  });

  it("stops an as-needed medicine being charted twice within minutes, and lets a prescriber's documented allergy override be charted with a reason", async () => {
    const nurse = who["nurse.priya"];
    const prn = await db.medicationRequest.create({ data: { patientId: asha, medicationCode: "paracetamol", medicationDisplay: "Paracetamol 500 mg tablet", dosageInstruction: "2 tablets every 6 hours as needed" } });
    await nursing.recordDose(nurse, stayId, prn.id, { status: "GIVEN" });
    await expect(nursing.recordDose(who["dr.rao"], stayId, prn.id, { status: "GIVEN" })).rejects.toThrow(/this one is early/);
    await nursing.recordDose(nurse, stayId, prn.id, { status: "GIVEN", reason: "Second tablet of the same dose, charted separately" });

    // Cephalosporin with a penicillin allergy is a caution at prescribing, not a stop: it must be chartable
    const cef = await db.medicationRequest.create({ data: { patientId: asha, medicationCode: "ceftriaxone", medicationDisplay: "Ceftriaxone 1 g injection", dosageInstruction: "once daily" } });
    expect((await nursing.recordDose(nurse, stayId, cef.id, { status: "GIVEN" })).status).toBe("GIVEN");

    const over = await db.medicationRequest.create({ data: { patientId: asha, medicationCode: "amoxicillin", medicationDisplay: "Amoxicillin 250 mg capsule", dosageInstruction: "three times daily" } });
    const title = (await nursing.nursingChart(nurse, stayId)).lines.find((l) => l.id === over.id)!.allergy!;
    await expect(nursing.recordDose(nurse, stayId, over.id, { status: "GIVEN", reason: "ordered" }), "no override on the prescription: a hard stop").rejects.toThrow(/Do not give it/);
    await db.medicationRequest.update({ where: { id: over.id }, data: { note: `Safety override by Dr Rao: allergy was a mild rash in childhood, tolerated since. Alerts overridden: ${title}` } });
    await expect(nursing.recordDose(nurse, stayId, over.id, { status: "GIVEN" })).rejects.toThrow(/overrode this alert/);
    expect((await nursing.recordDose(nurse, stayId, over.id, { status: "GIVEN", reason: "Confirmed with Dr Rao at the bedside" })).reason).toBe("Confirmed with Dr Rao at the bedside");
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: { in: [prn.id, cef.id, over.id] } } }); // the export test below counts the doses of the earlier steps
    await db.medicationRequest.deleteMany({ where: { id: { in: [prn.id, cef.id, over.id] } } });
  });
});

describe("shift handover and the printed prescription", () => {
  it("saves a nurse's handover on the stay and refuses people who do not run the ward", async () => {
    const text = "Situation: admitted for the nursing round test. Assessment: stable. Recommendation: repeat observations at 18:00.";
    await expect(nursing.saveHandover(who.frontdesk, stayId, { handover: text })).rejects.toEqual(status(403));
    await expect(nursing.saveHandover(who["nurse.priya"], stayId, { handover: "too short" })).rejects.toThrow();
    await nursing.saveHandover(who["nurse.priya"], stayId, { handover: text, aiDrafted: "true" });
    const chart = await nursing.nursingChart(who["nurse.priya"], stayId);
    expect(chart.handovers[0]).toMatchObject({ text, aiDrafted: true, writtenByName: who["nurse.priya"].name });
    await expect(nursing.draftHandover(who.frontdesk, stayId)).rejects.toEqual(status(403));
  });

  it("builds the prescription sheet for clinicians and for the patient's own portal only", async () => {
    const { prescriptionSheet } = await import("@/server/clinical");
    const { ownPrescription } = await import("@/server/portal");
    const sheet = await prescriptionSheet(who["dr.rao"], asha);
    expect(sheet.allergies).toContain("Penicillin");
    expect(sheet.medicines.map((m) => m.medicationDisplay)).toEqual(expect.arrayContaining(["Metformin 500 mg tablet", "Telmisartan 40 mg tablet"]));
    await expect(prescriptionSheet(who.frontdesk, asha)).rejects.toEqual(status(403));
    await expect(prescriptionSheet(who.pharmacy, asha)).rejects.toEqual(status(403));
    const own = await ownPrescription(who["asha.verma"]);
    expect(own.patient.id).toBe(asha);
    await expect(ownPrescription(who["dr.rao"])).rejects.toEqual(status(403));
  });
});

describe("the nursing care plan", () => {
  const need = { problem: "Risk of falling", goal: "No fall during this stay", interventions: "Call bell within reach, bed at lowest height", reviewHours: "8" };
  const assistant = { id: "plan-test-assistant", name: "Assistant", role: "MEDICAL_ASSISTANT", patientId: null } as Actor;
  let fall: string, again: string;

  it("lets the people who chart add a need, and refuses the desk, the patient, a duplicate and a made-up review interval", async () => {
    await expect(nursing.addCareNeed(who.frontdesk, stayId, need)).rejects.toEqual(status(403));
    await expect(nursing.addCareNeed(who["asha.verma"], stayId, need)).rejects.toEqual(status(403));
    await expect(nursing.addCareNeed(who["nurse.priya"], stayId, { ...need, reviewHours: "5" })).rejects.toThrow();
    await expect(nursing.addCareNeed(who["nurse.priya"], stayId, { ...need, goal: "" })).rejects.toThrow();
    // two people adding the same need at the same moment: one goes through
    const both = await Promise.allSettled([nursing.addCareNeed(who["nurse.priya"], stayId, need), nursing.addCareNeed(who["dr.rao"], stayId, need)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    fall = (await db.carePlanItem.findFirstOrThrow({ where: { admissionId: stayId, status: "ACTIVE" } })).id;
    expect(await db.carePlanItem.count({ where: { admissionId: stayId } })).toBe(1);
    await expect(nursing.addCareNeed(who["dr.rao"], stayId, { ...need, problem: "risk of FALLING" })).rejects.toEqual(status(409));
    const row = (await nursing.nursingChart(who["nurse.priya"], stayId)).plan.find((n) => n.id === fall)!;
    expect(row).toMatchObject({ problem: "Risk of falling", status: "ACTIVE", reviews: [] });
    expect(row.due).toMatchObject({ overdue: false });
    expect(await db.auditEvent.count({ where: { action: "nursing.careplan.add", patientId: asha } })).toBe(1);
  });

  it("counts a review that is overdue on the bed board, and a review moves the next one on", async () => {
    expect((await nursing.roundSummary(who["nurse.priya"]))[stayId].plan).toBe(0);
    await db.carePlanItem.update({ where: { id: fall }, data: { createdAt: new Date(Date.now() - 9 * HOUR) } });
    expect((await nursing.roundSummary(who["nurse.priya"]))[stayId].plan).toBe(1);
    expect((await nursing.nursingChart(who["nurse.priya"], stayId)).plan[0].due?.overdue).toBe(true);
    await expect(nursing.reviewCareNeed(who.frontdesk, fall, { progress: "SAME" })).rejects.toEqual(status(403));
    await expect(nursing.reviewCareNeed(who["nurse.priya"], fall, { progress: "GONE" })).rejects.toThrow();
    await expect(nursing.reviewCareNeed(who["nurse.priya"], fall, { progress: "WORSE" }), "worse needs a few words").rejects.toEqual(status(400));
    await expect(nursing.reviewCareNeed(who["nurse.priya"], "no-such-need", { progress: "SAME" })).rejects.toEqual(status(404));
    await nursing.reviewCareNeed(who["nurse.priya"], fall, { progress: "WORSE", note: "Unsteady on standing; physician told" });
    const row = (await nursing.nursingChart(who["dr.rao"], stayId)).plan.find((n) => n.id === fall)!;
    expect(row.reviews[0]).toMatchObject({ progress: "WORSE", note: "Unsteady on standing; physician told", byName: who["nurse.priya"].name });
    expect(row.due?.overdue).toBe(false);
    expect((await nursing.roundSummary(who["nurse.priya"]))[stayId].plan).toBe(0);
  });

  it("closes a need once: dropping it early needs a reason, and of two people closing at the same moment one goes through", async () => {
    await expect(nursing.reviewCareNeed(who["nurse.priya"], fall, { progress: "STOPPED" })).rejects.toEqual(status(400));
    const both = await Promise.allSettled([nursing.reviewCareNeed(who["nurse.priya"], fall, { progress: "MET" }), nursing.reviewCareNeed(who["dr.rao"], fall, { progress: "MET" })]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await db.carePlanReview.count({ where: { itemId: fall, progress: "MET" } }), "the one that lost left no review behind").toBe(1);
    await expect(nursing.reviewCareNeed(who["nurse.priya"], fall, { progress: "SAME" })).rejects.toEqual(status(409));
    const row = (await nursing.nursingChart(who["nurse.priya"], stayId)).plan.find((n) => n.id === fall)!;
    expect(row).toMatchObject({ status: "RESOLVED", due: null });
    expect(row.resolvedAt).toBeInstanceOf(Date);
    // a closed need frees its name: the same need can come back later in the stay
    again = (await nursing.addCareNeed(who["nurse.priya"], stayId, { ...need, reviewHours: "24" })).id;
  });

  it("keeps the need due soonest on top, holds no more than twenty open needs, and closes a dropped need with its reason", async () => {
    const pain = { problem: "Pain", goal: "Comfortable at rest", interventions: "Ask about pain each round", reviewHours: "8" };
    await expect(nursing.addCareNeed(who.admin, stayId, pain), "the administrator reads no chart").rejects.toEqual(status(403));
    const id = (await nursing.addCareNeed(assistant, stayId, pain)).id; // a medical assistant charts too
    expect((await nursing.nursingChart(who["nurse.priya"], stayId)).plan.slice(0, 2).map((n) => n.problem)).toEqual(["Pain", "Risk of falling"]);
    await db.carePlanItem.createMany({ data: Array.from({ length: 18 }, (_, k) => ({ admissionId: stayId, patientId: asha, problem: `Filler ${k}`, goal: "x", interventions: "x", reviewHours: 24, createdByName: "test" })) });
    await expect(nursing.addCareNeed(who["nurse.priya"], stayId, { ...pain, problem: "One too many" })).rejects.toThrow(/20 open needs/);
    await db.carePlanItem.deleteMany({ where: { admissionId: stayId, problem: { startsWith: "Filler" } } });
    await nursing.reviewCareNeed(who["nurse.priya"], id, { progress: "STOPPED", note: "Pain settled after the dressing change" });
    expect(await db.carePlanItem.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "RESOLVED", resolvedByName: who["nurse.priya"].name });
    expect(await db.auditEvent.count({ where: { action: "nursing.careplan.review", patientId: asha, outcomeDescription: "no longer needed" } })).toBe(1);
  });

  it("asks for a reason before the plan of a restricted record is read or changed", async () => {
    await db.chartAccessGrant.deleteMany({ where: { patientId: asha, userId: who["nurse.priya"].id } });
    await setRestricted(who["dr.rao"], asha, true);
    try {
      await expect(nursing.addCareNeed(who["nurse.priya"], stayId, { ...need, problem: "Wound care" })).rejects.toEqual(status(423));
      await expect(nursing.reviewCareNeed(who["nurse.priya"], again, { progress: "SAME" })).rejects.toEqual(status(423));
      await expect(nursing.nursingChart(who["nurse.priya"], stayId)).rejects.toEqual(status(423));
    } finally {
      await breakGlass(who["dr.rao"], asha, { reason: "Lifting the restriction after the test" });
      await setRestricted(who["dr.rao"], asha, false);
    }
    expect(await db.carePlanItem.count({ where: { admissionId: stayId, status: "ACTIVE" } }), "nothing was added or closed meanwhile").toBe(1);
  });
});

describe("the fluid chart", () => {
  it("adds up intake and output, and flags low urine output against the patient's weight", async () => {
    await db.admission.update({ where: { id: stayId }, data: { admittedAt: new Date(Date.now() - 10 * HOUR) } });
    const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR).toISOString();
    await nursing.recordFluid(who["nurse.priya"], stayId, { route: "IV", volumeMl: "1000", at: at(8) });
    await nursing.recordFluid(who["nurse.priya"], stayId, { route: "URINE", volumeMl: "250", at: at(7) });
    await nursing.recordFluid(who["nurse.priya"], stayId, { route: "URINE", volumeMl: "150", at: at(2) });
    const chart = await nursing.nursingChart(who["nurse.priya"], stayId);
    expect(chart.balance).toMatchObject({ intake: 1000, output: 400, balance: 600 });
    expect(chart.weightKg).toBe(72.5);
    expect(chart.urine).toEqual({ mlPerKgHour: 0.34, low: true }); // 150 mL / 72.5 kg / 6 h
  });

  it("refuses a time outside the stay, an absurd volume, and people without the right", async () => {
    await expect(nursing.recordFluid(who["nurse.priya"], stayId, { route: "ORAL", volumeMl: "200", at: new Date(Date.now() - 48 * HOUR).toISOString() })).rejects.toEqual(status(400));
    await expect(nursing.recordFluid(who["nurse.priya"], stayId, { route: "ORAL", volumeMl: "9000" })).rejects.toThrow();
    await expect(nursing.recordFluid(who.frontdesk, stayId, { route: "ORAL", volumeMl: "200" })).rejects.toEqual(status(403));
  });

  it("lets only the person who charted a line remove it", async () => {
    const row = await nursing.recordFluid(who["nurse.priya"], stayId, { route: "ORAL", volumeMl: "200" });
    await expect(nursing.removeFluid(who["dr.rao"], row.id)).rejects.toEqual(status(403));
    await nursing.removeFluid(who["nurse.priya"], row.id);
    expect(await db.fluidEntry.count({ where: { id: row.id } })).toBe(0);
  });

  it("closes the round and the chart when the stay ends", async () => {
    await ward.discharge(who["dr.rao"], stayId, { disposition: "HOME", dischargeSummary: "Nursing round test finished. Patient well and going home." });
    await expect(nursing.recordDose(who["nurse.priya"], stayId, telmisartan, { status: "HELD", reason: "x" })).rejects.toEqual(status(409));
    await expect(nursing.recordFluid(who["nurse.priya"], stayId, { route: "ORAL", volumeMl: "100" })).rejects.toEqual(status(409));
    const chart = await nursing.nursingChart(who["nurse.priya"], stayId);
    expect(chart.open).toBe(false);
    // the care plan stays readable and is closed to change
    const left = chart.plan.find((n) => n.status === "ACTIVE")!;
    await expect(nursing.addCareNeed(who["nurse.priya"], stayId, { problem: "Pain", goal: "Comfortable at rest", interventions: "Ask about pain each round", reviewHours: "8" })).rejects.toEqual(status(409));
    await expect(nursing.reviewCareNeed(who["nurse.priya"], left.id, { progress: "MET" })).rejects.toEqual(status(409));
    expect(left.due, "nothing is due once the stay has ended").toBeNull();
  });

  it("puts the doses in the FHIR export: given as completed, held or refused as not-done with the reason", async () => {
    const { fhirEverything } = await import("@/server/fhir");
    const bundle = await fhirEverything(who["dr.rao"], asha, "MedicationAdministration");
    const rows = bundle.entry.map((e) => e.resource as unknown as { status: string; statusReason?: { text: string }[]; context: { reference: string } });
    expect(rows.filter((r) => r.status === "completed").length).toBe(3);
    expect(rows.find((r) => r.statusReason?.[0].text === "Refused by the patient: Nausea")).toMatchObject({ status: "not-done", context: { reference: `Encounter/${stayId}` } });
    const plans = (await fhirEverything(who["dr.rao"], asha, "CarePlan")).entry.map((e) => e.resource as unknown as { status: string; title: string; period: { end?: string }; encounter: { reference: string }; activity: { detail: { status: string; description: string } }[] });
    // met = completed; dropped = revoked; left open when the stay ended = revoked, never "active" on a finished stay
    expect(plans.map((p) => `${p.title}: ${p.status}`).sort()).toEqual(["Pain: revoked", "Risk of falling: completed", "Risk of falling: revoked"]);
    const left = plans.find((p) => p.title === "Risk of falling" && p.status === "revoked")!;
    expect(left).toMatchObject({ encounter: { reference: `Encounter/${stayId}` }, activity: [{ detail: { status: "stopped", description: "Call bell within reach, bed at lowest height" } }] });
    expect(left.period.end, "it ended with the stay").toBeTruthy();
  });
});

describe("outside results in another unit", () => {
  it("converts a listed unit, keeps the original in the note, and judges the converted value", async () => {
    const lab = await addLabResult(who["dr.rao"], asha, { testName: "Creatinine", value: "168", unit: "µmol/L", collectedAt: new Date().toISOString() });
    expect(lab).toMatchObject({ value: 1.9, unit: "mg/dL", interpretation: "high", referenceHigh: 1.3 });
    expect(lab.notes).toContain("Reported as 168 µmol/L");
    await expect(addLabResult(who["dr.rao"], asha, { testName: "Creatinine", value: "12", unit: "g/L", collectedAt: new Date().toISOString() })).rejects.toEqual(status(400));
    // 1.40: a count as an Indian laboratory prints it, and an INR sent with "INR" as its unit
    const platelets = await addLabResult(who["dr.rao"], asha, { testName: "Platelets", value: "2.5", unit: "lakhs/cumm", collectedAt: new Date().toISOString() });
    expect(platelets).toMatchObject({ value: 250, unit: "10^3/uL", interpretation: "normal", referenceLow: 150 });
    expect(platelets.notes).toBe("Reported as 2.5 lakhs/cumm; converted to 250 10^3/uL (× 100).");
    const inr = await addLabResult(who["dr.rao"], asha, { testName: "INR", value: "1.1", unit: "INR", collectedAt: new Date().toISOString() });
    expect(inr).toMatchObject({ value: 1.1, unit: "", interpretation: "normal" });
    // a unit that is only renamed keeps the range typed from the laboratory's report; a converted one does not
    const renamed = await addLabResult(who["dr.rao"], asha, { testName: "Platelets", value: "420", unit: "10^9/L", low: "150", high: "400", collectedAt: new Date().toISOString() });
    expect(renamed).toMatchObject({ value: 420, unit: "10^3/uL", referenceHigh: 400, interpretation: "high" });
    const shifted = await addLabResult(who["dr.rao"], asha, { testName: "Platelets", value: "420000", unit: "/cumm", low: "150000", high: "400000", collectedAt: new Date().toISOString() });
    expect(shifted).toMatchObject({ value: 420, unit: "10^3/uL", referenceLow: 150, referenceHigh: 450, interpretation: "normal" });
    await expect(addLabResult(who["dr.rao"], asha, { testName: "Hemoglobin", value: "8.4", unit: "mmol/L", collectedAt: new Date().toISOString() }), "two conventions, a factor of four apart").rejects.toEqual(status(400));
  });

  it("does the same for a laboratory message, and still skips a unit that is not on the list", async () => {
    const msg = [
      "MSH|^~\\&|LIS|Unit Test Lab|EHR|SANATIVA|20261223080000||ORU^R01|UNITCONV1|P|2.5.1",
      "PID|1||SH0000000001^^^SH^MR||Verma^Asha||19680314|F",
      "OBR|1|||CHEM^Chemistry",
      "OBX|1|NM|1558-6^Fasting glucose^LN||7.2|mmol/L|3.9-5.5||||F|||20261223073000",
      "OBX|2|NM|2823-3^Potassium^LN||16|mg/dL|||||F|||20261223073000",
    ].join("\r");
    const r = await importHl7(who.lab, { message: msg });
    expect(r.imported).toBe(1);
    expect(r.skipped.join(" ")).toMatch(/Potassium.*not converted/);
    const glucose = await db.labResult.findFirstOrThrow({ where: { sourceMessageId: "UNITCONV1" } });
    expect(glucose).toMatchObject({ value: 130, unit: "mg/dL", referenceHigh: 99, interpretation: "high" });
    expect(glucose.notes).toContain("7.2 mmol/L");
  });

  it("converts a count sent per cubic millimetre, keeps the sender's range when the unit is only renamed, and never converts another test's code", async () => {
    const msg = [
      "MSH|^~\\&|LIS|Unit Test Lab|EHR|SANATIVA|20261223090000||ORU^R01|UNITCONV2|P|2.5.1",
      "PID|1||SH0000000001^^^SH^MR||Verma^Asha||19680314|F",
      "OBR|1|||HAEM^Haematology",
      "OBX|1|NM|6690-2^WBC^LN||7500|cells/cumm|4000-11000||||F|||20261223083000",
      "OBX|2|NM|777-3^Platelets^LN||420|10*9/L|150-400||||F|||20261223083000",
      "OBX|3|NM|26465-5^WBC^LN||8000|/uL|0-5||||F|||20261223083000", // the same name under a code that is not this record's blood count
      "OBX|4|NM|FLUIDWBC^WBC^L||8|/uL|0-5||||F|||20261223083000", // and under the laboratory's own code: nothing says which sample
      "OBX|5|NM|14682-9^Creatinine^LN||168|umol/L|62-106||||F|||20261223083000", // the code a result in moles properly carries
      "OBX|6|NM|K^Potassium^L||6.8|mEq/L|3.6-5.0||||F|||20261223083000", // only another name for mmol/L: filed, and critical, as mmol/L would be
      "OBX|7|NM|6298-4^Potassium^ln||4.4|mmol/L|||||F|||20261223083000", // another code in this record's unit: filed, and said
      "OBX|8|NM|2161-8^Creatinine^LN||8.8|mmol/L|||||F|||20261223083000", // another code and a unit that is not converted at all
      "OBX|9|NM|2828-2^Potassium^LN||4.3|mEq/L|||||F|||20261223083000", // another code and only another name for the unit: filed, and said
      "OBX|10|NM|PLT^Platelets^L||8000|/cumm|||||F|||20261223083000", // not converted without a code, and it would be critical
      "OBX|11|NM|UCR^Creatinine^L||8.8|mmol/L|||||F|||20261223083000", // no code and a unit that is not converted at all
    ].join("\r");
    const r = await importHl7(who.lab, { message: msg });
    expect(r.imported).toBe(6);
    expect(r.skipped.join(" ")).toMatch(/WBC.*26465-5.*not converted/);
    expect(await db.unfiledResult.findMany({ where: { messageId: "UNITCONV2" }, orderBy: { position: "asc" }, select: { testName: true, reason: true } }), "both are on the clinicians' list, with what to do").toEqual([
      { testName: "WBC", reason: 'reported as 8000 "/uL" under the code 26465-5, which is not this record\'s code for WBC (6690-2), so it is not converted; check with the laboratory which test and sample this is before entering it' },
      { testName: "WBC", reason: 'reported as 8 "/uL" with no LOINC code to say which test and sample it is, so it is not converted; check with the laboratory which test and sample this is before entering it' },
      { testName: "Creatinine", reason: 'reported as 8.8 "mmol/L", this record uses mg/dL and that unit is not converted; it was sent under the code 2161-8, not this record\'s code for Creatinine (2160-0), so check with the laboratory which test and sample this is before entering it' },
      { testName: "Platelets", reason: 'URGENT: if this is this record\'s Platelets it is 8 10^3/uL, a critical value. Reported as 8000 "/cumm" with no LOINC code to say which test and sample it is, so it is not converted; check with the laboratory which test and sample this is before entering it' },
      { testName: "Creatinine", reason: 'reported as 8.8 "mmol/L", this record uses mg/dL and that unit is not converted; it has no LOINC code to say which test and sample it is, so check with the laboratory which test and sample this is before entering it' },
    ]);
    // on the clinicians' list the one that would be critical comes first, ahead of older ones, and is counted
    const waiting = await unfiledResults(who["dr.rao"], asha);
    expect(waiting.rows.map((u) => [u.testName, u.urgent]).slice(0, 2)).toEqual([["Platelets", true], ["Potassium", false]]);
    expect(waiting.rows.filter((u) => u.urgent)).toHaveLength(1);
    expect(waiting.urgent).toBe(1);
    expect((await unfiledResults(who["dr.rao"])).rows[0], "and on the list of every patient").toMatchObject({ testName: "Platelets", urgent: true });
    const filed = await db.labResult.findMany({ where: { sourceMessageId: "UNITCONV2" }, orderBy: [{ testName: "asc" }, { value: "asc" }] });
    expect(filed.map((l) => [l.testName, l.value, l.unit, l.referenceLow, l.referenceHigh, l.interpretation])).toEqual([
      ["Creatinine", 1.9, "mg/dL", 0.6, 1.3, "high"],
      ["Platelets", 420, "10^3/uL", 150, 400, "high"], // only renamed: judged by the laboratory's own range, as it would be in 10^3/uL
      ["Potassium", 4.3, "mmol/L", 3.5, 5.1, "normal"],
      ["Potassium", 4.4, "mmol/L", 3.5, 5.1, "normal"],
      ["Potassium", 6.8, "mmol/L", 3.6, 5, "critical"], // the laboratory's own range kept, and the record's critical limit applied
      ["WBC", 7.5, "10^3/uL", 4, 11, "normal"], // converted: the laboratory's range was per cubic millimetre, so the record's applies
    ]);
    expect(filed.map((l) => l.notes?.includes("Sent under the code") ?? false), "only the results under another code say so").toEqual([false, false, true, true, false, false]);
    expect(filed[2].notes).toBe("Reported as 4.3 mEq/L; converted to 4.3 mmol/L (same quantity, another name for the unit). Sent under the code 2828-2, which is not this record's code for Potassium (2823-3): check that it is the same test and sample.");
    expect(filed[3].notes).toBe("Sent under the code 6298-4, which is not this record's code for Potassium (2823-3): check that it is the same test and sample.");
    await db.unfiledResult.deleteMany({ where: { messageId: "UNITCONV2" } }); // other files count what waits on the list
  });
});
