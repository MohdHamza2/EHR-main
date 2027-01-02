// Steps that cannot be repeated are saved with their audit entry or not at all, against a real database:
// a note and its signature, a medicine handed over, each step on a death record, and the end of a hospital stay.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";
import { dayOf } from "@/lib/death";
import { verifyAuditChain } from "@/server/admin";
import { prescribe } from "@/server/clinical";
import * as deaths from "@/server/deaths";
import * as ward from "@/server/inpatient";
import * as notes from "@/server/notes";
import * as pharmacy from "@/server/pharmacy";
import { behind, together, withoutAudit } from "./audit-fault";

const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
if (!/_(test|e2e)$/.test(dbName) && process.env.ALLOW_DB_TESTS !== "1") throw new Error(`Refusing to write test data into "${dbName}". Use a database whose name ends in _test.`);

const who: Record<string, Actor> = {};
const FAULT = { code: "P2002" }; // the audit table's own clash, passed on as it is
let n = 0;
const patient = async () => (await db.patient.create({ data: { mrn: `SHAUDIT${String(++n).padStart(4, "0")}`, firstName: "Audit", lastName: `Check${n}`, dateOfBirth: new Date("1960-01-01"), gender: "MALE" } })).id;

beforeAll(async () => {
  for (const u of await db.user.findMany()) who[u.email.split("@")[0]] = { id: u.id, name: u.name, role: u.role, patientId: u.patientId };
});

// Test files run in no fixed order: nothing another file counts (a waiting death step, a batch on the shelf, a ward, a prescription) is left behind.
afterAll(async () => {
  const mine = { in: (await db.patient.findMany({ where: { mrn: { startsWith: "SHAUDIT" } }, select: { id: true } })).map((p) => p.id) };
  await db.deathRecord.deleteMany({ where: { patientId: mine } });
  await db.patient.updateMany({ where: { id: mine }, data: { deceasedBoolean: false, dateOfDeath: null } });
  await db.dispense.deleteMany({ where: { patientId: mine } });
  await db.medicationRequest.deleteMany({ where: { patientId: mine } });
  await db.stockMovement.deleteMany({ where: { stockItem: { batchNumber: "TOGETHER-1" } } });
  await db.stockItem.deleteMany({ where: { batchNumber: "TOGETHER-1" } });
  await db.admission.deleteMany({ where: { patientId: mine } });
  await db.bed.deleteMany({ where: { ward: { name: "Together Ward" } } });
  await db.ward.deleteMany({ where: { name: "Together Ward" } });
});

describe("a step and the audit entry that says who took it", () => {
  it("saves a note, a signature and a discard with their entries, or not at all", async () => {
    const dr = who["dr.rao"], p = await patient(), body = { subjective: "Cough for three days", assessment: "Viral upper respiratory infection", plan: "Fluids and rest" };
    // no entry, no note: signed or as a draft
    for (const sign of [true, false]) expect(await withoutAudit(() => notes.saveNote(dr, p, body, sign))).toMatchObject(FAULT);
    expect(await db.clinicalNote.count({ where: { patientId: p } })).toBe(0);
    expect(await db.encounter.count({ where: { patientId: p } }), "nor the visit it would have opened").toBe(0);
    await together("ClinicalNote", "id", await notes.saveNote(dr, p, body, true), "note.sign");
    const draft = await notes.saveNote(dr, p, body, false);
    await together("ClinicalNote", "id", draft, "note.save");

    // no entry, no signature
    const state = (id: string) => db.clinicalNote.findUnique({ where: { id }, select: { status: true, signedAt: true, encounter: { select: { status: true } } } });
    expect(await withoutAudit(() => notes.signNote(dr, draft))).toMatchObject(FAULT);
    expect(await state(draft)).toEqual({ status: "DRAFT", signedAt: null, encounter: { status: "IN_PROGRESS" } });
    // two presses at once sign it once, and say so once
    const presses = await Promise.allSettled([notes.signNote(dr, draft), notes.signNote(dr, draft)]);
    expect(presses.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(presses.find((x) => x.status === "rejected")).toMatchObject({ reason: { status: 409 } });
    expect(await db.auditEvent.count({ where: { action: "note.sign", resourceId: draft } })).toBe(1);
    expect(await state(draft)).toMatchObject({ status: "SIGNED", encounter: { status: "FINISHED" } });
    await together("ClinicalNote", "id", draft, "note.sign");

    // no entry, no discard
    const second = await notes.saveNote(dr, p, body, false);
    expect(await withoutAudit(() => notes.discardDraft(dr, second))).toMatchObject(FAULT);
    expect(await state(second)).toMatchObject({ status: "DRAFT", encounter: { status: "IN_PROGRESS" } });
    // a draft signed in the instant of its discard is part of the record and stays: the discard has read a draft and waits for the row
    const signed = (id: string) => (tx: Parameters<Parameters<typeof behind>[0]>[0]) => tx.clinicalNote.update({ where: { id }, data: { status: "SIGNED", signedAt: new Date() } });
    const refused = { status: 409, message: expect.stringMatching(/just been signed or discarded/) }; // the words of the check made under the lock, not of the one before it
    expect(await behind(signed(second), () => notes.discardDraft(dr, second))).toEqual(refused);
    expect(await state(second)).toMatchObject({ status: "SIGNED" });
    // and a signature that arrives while a colleague's is being saved does not sign it a second time
    const fourth = await notes.saveNote(dr, p, body, false);
    expect(await behind(signed(fourth), () => notes.signNote(dr, fourth))).toEqual(refused);
    expect(await db.auditEvent.count({ where: { action: "note.sign", resourceId: fourth } }), "the refused signature left no entry").toBe(0);
    // and a discard that goes through leaves its entry
    const third = await notes.saveNote(dr, p, body, false);
    await notes.discardDraft(dr, third);
    expect(await state(third)).toBeNull();
    expect(await db.auditEvent.count({ where: { action: "note.draft.discard", resourceId: third } })).toBe(1);
  });

  it("hands over a medicine, takes it off the shelf and writes the entry together, or does none of them", async () => {
    const p = await patient(), name = "Cetirizine 10 mg tablet";
    expect((await prescribe(who["dr.rao"], p, { drug: name, instructions: "1 tablet at night", duration: "10 days" })).ok).toBe(true);
    await pharmacy.receiveStock(who.pharmacy, { name, batchNumber: "TOGETHER-1", expiresOn: new Date(Date.now() + 300 * 86_400_000).toISOString(), quantity: 10 });
    const order = (await pharmacy.dispenseQueue(who.pharmacy)).find((o) => o.patientId === p)!;
    const batch = await db.stockItem.findUniqueOrThrow({ where: { name_batchNumber: { name, batchNumber: "TOGETHER-1" } } });
    const handOver = () => pharmacy.dispense(who.pharmacy, order.id, { quantity: "10 tablets", reviewed: true, stockItemId: batch.id, units: 10 });
    const shelf = async () => [(await db.stockItem.findUniqueOrThrow({ where: { id: batch.id } })).quantity, await db.stockMovement.count({ where: { stockItemId: batch.id, reason: "DISPENSED" } })];

    const fault = await withoutAudit(handOver);
    expect(fault, "the audit trail's own fault").toMatchObject(FAULT);
    expect(fault?.status, "not read as 'already handed over'").toBeUndefined();
    expect(await db.dispense.count({ where: { medicationRequestId: order.id } })).toBe(0);
    expect(await shelf(), "the shelf is as it was").toEqual([10, 0]);

    await handOver();
    await together("Dispense", "id", (await db.dispense.findFirstOrThrow({ where: { medicationRequestId: order.id } })).id, "pharmacy.dispense");
    expect(await shelf()).toEqual([0, 1]);
    // a second hand-over is still told what happened, in its own words
    await expect(pharmacy.dispense(who.pharmacy, order.id, { quantity: "10 tablets", reviewed: true })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already been handed over/) });
  });

  it("records, confirms and takes back a death with its entry, or not at all", async () => {
    const p = await patient(), told = { date: dayOf(new Date(Date.now() - 86_400_000)), time: "", note: "Son, by telephone", checked: "yes" };
    const state = () => db.patient.findUniqueOrThrow({ where: { id: p }, select: { deceasedBoolean: true, dateOfDeath: true, _count: { select: { deathRecords: true } } } });
    const open = async (id: string) => (await db.deathRecord.findUniqueOrThrow({ where: { id }, select: { openKey: true } })).openKey;

    expect(await withoutAudit(() => deaths.recordDeath(who.frontdesk, p, told))).toMatchObject(FAULT);
    expect(await state(), "no entry, no step: reminders go on").toEqual({ deceasedBoolean: false, dateOfDeath: null, _count: { deathRecords: 0 } });
    const reported = await deaths.recordDeath(who.frontdesk, p, told);
    await together("DeathRecord", "id", reported.id, "death.record");

    expect(await withoutAudit(() => deaths.decideDeath(who["nurse.priya"], reported.id, "CONFIRMED"))).toMatchObject(FAULT);
    expect(await state(), "no entry, no confirmation").toMatchObject({ deceasedBoolean: true, dateOfDeath: null });
    expect(await open(reported.id), "the step still waits").toBe(p);
    await deaths.decideDeath(who["nurse.priya"], reported.id, "CONFIRMED");
    await together("DeathRecord", "id", reported.id, "death.confirm");
    await together("Patient", "id", p, "death.confirm", reported.id);
    expect((await state()).dateOfDeath).not.toBeNull();

    const wrong = { kind: "RETRACTION", note: "Recorded on the wrong patient" };
    expect(await withoutAudit(() => deaths.requestDeathCorrection(who["nurse.priya"], p, wrong))).toMatchObject(FAULT);
    expect((await state())._count.deathRecords).toBe(1);
    const back = await deaths.requestDeathCorrection(who["nurse.priya"], p, wrong);
    await together("DeathRecord", "id", back.id, "death.correct.request");
    expect(await withoutAudit(() => deaths.decideDeath(who["dr.rao"], back.id, "CONFIRMED"))).toMatchObject(FAULT);
    expect(await state(), "the death is still on the record").toMatchObject({ deceasedBoolean: true });
    await deaths.decideDeath(who["dr.rao"], back.id, "CONFIRMED");
    await together("DeathRecord", "id", back.id, "death.confirm");
    expect(await state()).toMatchObject({ deceasedBoolean: false, dateOfDeath: null });
  });

  it("ends a hospital stay as died with both of its entries, or not at all", async () => {
    const p = await patient();
    await ward.createWard(who.admin, { name: "Together Ward", kind: "GENERAL", beds: 1 });
    const bed = (await ward.freeBeds(who["nurse.priya"])).find((b) => b.label.startsWith("Together Ward"))!;
    const stay = (await ward.admit(who["nurse.priya"], p, { bedId: bed.id, reason: "Observation after a fall" })).id;
    const end = () => ward.discharge(who["dr.rao"], stay, { disposition: "DIED", dischargeSummary: "Died in hospital during the audit test. A synthetic patient." });

    expect(await withoutAudit(end)).toMatchObject(FAULT);
    expect(await db.admission.findUniqueOrThrow({ where: { id: stay }, select: { status: true, bed: { select: { status: true } } } }), "the stay goes on, and its bed is not marked for cleaning").toEqual({ status: "ADMITTED", bed: { status: "AVAILABLE" } });
    expect(await db.patient.findUniqueOrThrow({ where: { id: p }, select: { deceasedBoolean: true, _count: { select: { deathRecords: true } } } })).toEqual({ deceasedBoolean: false, _count: { deathRecords: 0 } });
    await end();
    await together("Admission", "id", stay, "inpatient.discharge");
    await together("DeathRecord", "id", (await db.deathRecord.findFirstOrThrow({ where: { patientId: p } })).id, "death.record");
  });

  it("leaves the audit trail one unbroken line", async () => {
    expect(await verifyAuditChain(who.admin)).toMatchObject({ intact: true });
  });
});
