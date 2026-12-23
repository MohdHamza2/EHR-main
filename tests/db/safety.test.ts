// Closing the loop: results a laboratory sent that could not be filed, the second check for high-alert medicines,
// the two-administrator rule for account resets and the audit receipt. Against a real database.
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";
import { setRestricted, breakGlass } from "@/server/access";
import * as admin from "@/server/admin";
import { workCounts } from "@/server/dashboard";
import * as ward from "@/server/inpatient";
import { importHl7, resolveUnfiled, unfiledHistory, unfiledResults } from "@/server/lab";
import * as nursing from "@/server/nursing";
import { ownStays } from "@/server/portal";

const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
if (!/_(test|e2e)$/.test(dbName) && process.env.ALLOW_DB_TESTS !== "1") throw new Error(`Refusing to write test data into "${dbName}". Use a database whose name ends in _test.`);

const who: Record<string, Actor> = {};
const status = (code: number) => expect.objectContaining({ status: code });
let farhan: { id: string; mrn: string; dob: string };

beforeAll(async () => {
  for (const u of await db.user.findMany()) who[u.email.split("@")[0]] = { id: u.id, name: u.name, role: u.role, patientId: u.patientId };
  const p = await db.patient.findFirstOrThrow({ where: { firstName: "Farhan" } });
  farhan = { id: p.id, mrn: p.mrn, dob: p.dateOfBirth.toISOString().slice(0, 10).replace(/-/g, "") };
});

const oru = (id: string, ...obx: string[]) => [
  `MSH|^~\\&|LIS|Safety Test Lab|EHR|SANATIVA|20261223080000||ORU^R01|${id}|P|2.5.1`,
  `PID|1||${farhan.mrn}^^^SH^MR||Khan^Farhan||${farhan.dob}|M`,
  "OBR|1|||MICRO^Microbiology",
  ...obx,
].join("\r");
const mine = async (a: Actor) => (await unfiledResults(a)).filter((u) => u.patientId === farhan.id);

describe("a result the laboratory sent that could not be filed", () => {
  it("is filed where it can be, and the rest goes on the clinicians' list instead of vanishing", async () => {
    const r = await importHl7(who.lab, { message: oru("SAFE1", "OBX|1|NM|718-7^Haemoglobin^LN||13.1|g/dL|13-17||||F", "OBX|2|ST|630-4^Urine culture^LN||E. coli, more than 100000 CFU/mL||||||F", "OBX|3|NM|2823-3^Potassium^LN||4.1|mmol/L|||||I") });
    expect(r.imported).toBe(1);
    const list = await mine(who["dr.rao"]);
    expect(list.map((u) => u.testName).sort()).toEqual(["Potassium", "Urine culture"]);
    expect(list.find((u) => u.testName === "Urine culture")!.reason).toContain("E. coli");
    expect(await unfiledResults(who["dr.rao"], farhan.id)).toHaveLength(2); // the chart's own notice
  });

  it("is kept even when nothing in the message could be filed, and a repeat of the message adds nothing", async () => {
    const text = oru("SAFE2", "OBX|1|ST|600-7^Blood culture^LN||No growth after 5 days||||||F");
    await expect(importHl7(who.lab, { message: text })).rejects.toThrow(/clinicians have been told/);
    await expect(importHl7(who.lab, { message: text })).rejects.toEqual(status(400)); // the laboratory tries again
    expect((await mine(who["nurse.priya"])).filter((u) => u.testName === "Blood culture")).toHaveLength(1);
  });

  it("keeps two results with one name, a name with a colon in it, and another patient's message that reuses a number", async () => {
    const two = oru("SAFE3", "OBX|1|ST|11475-1^Culture: blood^LN||Staphylococcus aureus||||||F", "OBX|2|ST|11475-1^Culture: blood^LN||Escherichia coli||||||F");
    await expect(importHl7(who.lab, { message: two })).rejects.toEqual(status(400));
    const kept = (await mine(who["dr.rao"])).filter((u) => u.testName === "Culture: blood");
    expect(kept.map((u) => u.reason).sort()).toEqual(['"Escherichia coli" is not a plain number', '"Staphylococcus aureus" is not a plain number']);
    const asha = await db.patient.findFirstOrThrow({ where: { firstName: "Asha" } });
    const hers = two.replace(farhan.mrn, asha.mrn).replace(farhan.dob, asha.dateOfBirth.toISOString().slice(0, 10).replace(/-/g, "")); // the same control number, another patient
    await expect(importHl7(who.lab, { message: hers })).rejects.toEqual(status(400));
    expect(await db.unfiledResult.count({ where: { patientId: asha.id, messageId: "SAFE3" } })).toBe(2);
    await db.unfiledResult.deleteMany({ where: { patientId: asha.id } });
    const long = "Mixed growth. ".repeat(30); // a long report is kept well past its first line, and marked where it is cut
    await expect(importHl7(who.lab, { message: oru("SAFE4", `OBX|1|ST|630-4^Sputum culture^LN||${long}||||||F`) })).rejects.toEqual(status(400));
    expect((await mine(who["dr.rao"])).find((u) => u.testName === "Sputum culture")!.reason).toMatch(/^"Mixed growth\. Mixed growth\..{200,}cut short/);
    await expect(importHl7(who.lab, { message: oru("SAFE5") }), "nothing to tell anyone about").rejects.not.toThrow(/clinicians have been told/);
  });

  it("counts in the menu; clinicians see it, and a physician closes it by saying what was done", async () => {
    const before = (await workCounts(who["dr.rao"])).unackResults!;
    const abnormal = await db.labResult.count({ where: { isAbnormal: true, acknowledgedAt: null, patient: { deletedAt: null } } });
    expect(before - abnormal).toBeGreaterThanOrEqual(6);
    for (const a of [who.lab, who.frontdesk, who.pharmacy, who.admin]) await expect(unfiledResults(a)).rejects.toEqual(status(403));
    const culture = (await mine(who["nurse.priya"])).find((u) => u.testName === "Blood culture")!; // a nurse sees it
    for (const a of [who.lab, who["nurse.priya"]]) await expect(resolveUnfiled(a, culture.id, { resolution: "Entered by hand" }), "like acknowledging a result, this is a physician's step").rejects.toEqual(status(403));
    await expect(resolveUnfiled(who["dr.rao"], culture.id, { resolution: "ok" })).rejects.toThrow(); // must say what was done
    await resolveUnfiled(who["dr.rao"], culture.id, { resolution: "Read the report: no growth. Noted in the chart." });
    await expect(resolveUnfiled(who["dr.rao"], culture.id, { resolution: "Seen again later" })).rejects.toEqual(status(409));
    expect((await workCounts(who["dr.rao"])).unackResults).toBe(before - 1);
    expect(await unfiledHistory(who["nurse.priya"], farhan.id)).toEqual([expect.objectContaining({ testName: "Blood culture", resolvedByName: who["dr.rao"].name, resolution: "Read the report: no growth. Noted in the chart." })]); // the note stays readable
  });

  it("says whose result is waiting on a restricted record, not what it is", async () => {
    await setRestricted(who["dr.rao"], farhan.id, true);
    const seen = (await mine(who["nurse.priya"]))[0];
    expect(seen).toMatchObject({ hidden: true, testName: "", reason: "", facility: "" });
    await expect(unfiledHistory(who["nurse.priya"], farhan.id)).rejects.toEqual(status(423));
    await expect(unfiledResults(who["nurse.priya"], farhan.id)).rejects.toEqual(status(423));
    await expect(resolveUnfiled(who["dr.rao"], seen.id, { resolution: "Entered by hand" }), "even the physician must open the record first").rejects.toEqual(status(423));
    await breakGlass(who["dr.rao"], farhan.id, { reason: "Lifting the restriction after the test" });
    await setRestricted(who["dr.rao"], farhan.id, false);
  });
});

describe("a high-alert medicine", () => {
  let stayId: string, insulin: string;
  const nurse = () => who["nurse.priya"], doctor = () => who["dr.rao"];

  beforeAll(async () => {
    await ward.createWard(who.admin, { name: "Safety Test Ward", kind: "GENERAL", beds: 1 });
    const bed = (await ward.freeBeds(nurse())).find((b) => b.label.startsWith("Safety Test Ward"))!;
    stayId = (await ward.admit(nurse(), farhan.id, { bedId: bed.id, reason: "Second-check test" })).id;
    insulin = (await db.medicationRequest.create({ data: { patientId: farhan.id, medicationCode: "insulin glargine", medicationDisplay: "Insulin glargine 100 units/mL", dosageInstruction: "10 units at night" } })).id;
  });

  it("is marked on the round with how its timing was read", async () => {
    const line = (await nursing.nursingChart(nurse(), stayId)).lines.find((l) => l.id === insulin)!;
    expect(line).toMatchObject({ highAlert: "insulin", readAs: "once a day (every 24 hours)", check: undefined });
  });

  it("cannot be recorded as given without a second person's check, and that person cannot be the one who asked", async () => {
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN" })).rejects.toThrow(/high-alert medicine \(insulin\)/);
    const check = await nursing.requestDoseCheck(nurse(), stayId, insulin);
    expect((await nursing.requestDoseCheck(nurse(), stayId, insulin)).id).toBe(check.id); // asking twice is one request
    await expect(nursing.confirmDoseCheck(nurse(), check.id), "checking your own request").rejects.toEqual(status(403));
    await expect(nursing.confirmDoseCheck(who.pharmacy, check.id)).rejects.toEqual(status(403));
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN" }), "asked but not yet checked").rejects.toEqual(status(409));
    await nursing.confirmDoseCheck(doctor(), check.id);
    await expect(nursing.confirmDoseCheck(doctor(), check.id)).rejects.toEqual(status(409)); // once
    await expect(nursing.recordDose(doctor(), stayId, insulin, { status: "GIVEN" }), "the checker recording it themselves is not independent").rejects.toEqual(status(409));
    expect((await nursing.nursingChart(nurse(), stayId)).lines.find((l) => l.id === insulin)!.check).toMatchObject({ checkedBy: doctor().name, askedByMe: true });
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN", reason: "Any reason written for another question" }), "an ordinary reason does not waive the check").resolves.toMatchObject({ status: "GIVEN", secondCheck: `second check by ${doctor().name}` });
    const dose = await db.medicationAdministration.findFirstOrThrow({ where: { medicationRequestId: insulin }, orderBy: { recordedAt: "desc" } });
    expect((await db.doseCheck.findUniqueOrThrow({ where: { id: check.id } })).usedAt).not.toBeNull();
    expect((await db.auditEvent.findFirstOrThrow({ where: { resourceId: dose.id, action: "mar.given" } })).outcomeDescription).toContain(`second check by ${doctor().name}`);
  });

  it("uses a check once; a reason for something else never waives it; and a dose with no second person says so on the dose", async () => {
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: insulin } }); // so the next dose is not also "early"
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN" }), "the earlier check was used up").rejects.toEqual(status(409));
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN", reason: "Prescriber confirmed the early dose by phone" }), "the reason box is for other questions").rejects.toEqual(status(409));
    // a check that was confirmed is spent when the dose is then held: the patient's state changed
    const spare = await nursing.requestDoseCheck(nurse(), stayId, insulin);
    await nursing.confirmDoseCheck(doctor(), spare.id);
    expect((await nursing.requestDoseCheck(nurse(), stayId, insulin)).id, "no second, spare check while one is ready").toBe(spare.id);
    await nursing.recordDose(nurse(), stayId, insulin, { status: "HELD", reason: "Blood sugar 3.4 mmol/L" });
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN", reason: "Sugar now 9.1 mmol/L, prescriber agrees" })).rejects.toEqual(status(409));
    const dose = await nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN", reason: "Sugar now 9.1 mmol/L, prescriber agrees", soloReason: "Night shift, no second nurse or doctor on the ward" });
    expect(dose.secondCheck).toBe("NO second check: Night shift, no second nurse or doctor on the ward");
    expect((await nursing.nursingChart(nurse(), stayId)).history[0].secondCheck).toContain("NO second check");
    expect((await db.auditEvent.findFirstOrThrow({ where: { resourceId: dose.id, action: "mar.given" } })).outcomeDescription).toContain("NO second check");
    // Two people ask at the same moment: one request, not two. And a spare that did exist is spent by the dose, so it cannot authorise the next one.
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: insulin } });
    const [a, b] = await Promise.all([nursing.requestDoseCheck(nurse(), stayId, insulin), nursing.requestDoseCheck(doctor(), stayId, insulin)]);
    expect(a.id).toBe(b.id);
    const extra = await db.doseCheck.create({ data: { admissionId: stayId, patientId: farhan.id, medicationRequestId: insulin, requestedById: nurse().id, requestedByName: nurse().name, checkedById: doctor().id, checkedByName: doctor().name, checkedAt: new Date() } });
    const asker = a.requestedById === nurse().id ? nurse() : doctor(), other = asker === nurse() ? doctor() : nurse();
    await nursing.confirmDoseCheck(other, a.id);
    await nursing.recordDose(asker, stayId, insulin, { status: "GIVEN" });
    expect((await db.doseCheck.findUniqueOrThrow({ where: { id: extra.id } })).usedAt, "the spare went with the dose").not.toBeNull();
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: insulin } });
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN" }), "nothing is left to authorise another dose").rejects.toEqual(status(409));
    // an ordinary medicine never asks for a check
    const plain = await db.medicationRequest.create({ data: { patientId: farhan.id, medicationCode: "paracetamol", medicationDisplay: "Paracetamol 500 mg tablet", dosageInstruction: "1-0-1" } });
    await expect(nursing.requestDoseCheck(nurse(), stayId, plain.id)).rejects.toEqual(status(400));
    expect((await nursing.recordDose(nurse(), stayId, plain.id, { status: "GIVEN" })).status).toBe("GIVEN");
    expect((await nursing.roundSummary(nurse()))[stayId].untimed).toBeGreaterThanOrEqual(1); // "1-0-1" is not read, and the board says so (his seeded inhaler wording is another)
  });
});

describe("what a patient sees of a hospital stay", () => {
  it("shows the discharge summary and follow-up to that patient only, once the stay has ended", async () => {
    expect(await ownStays(who["farhan.khan"])).toHaveLength(0); // still admitted
    const stay = await db.admission.findFirstOrThrow({ where: { patientId: farhan.id, status: "ADMITTED" } });
    await ward.discharge(who["dr.rao"], stay.id, { disposition: "HOME", dischargeSummary: "Admitted for the second-check test. Well on discharge.", followUp: "Clinic in two weeks" });
    const mine = await ownStays(who["farhan.khan"]);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ followUp: "Clinic in two weeks", dischargedByName: who["dr.rao"].name });
    expect((await ownStays(who["asha.verma"])).some((s) => s.id === stay.id)).toBe(false);
    await expect(ownStays(who["dr.rao"])).rejects.toEqual(status(403));
  });
});

describe("account resets and the audit log", () => {
  it("needs two administrators to reset both the password and two-step sign-in of one account, however long one waits", async () => {
    const second = await db.user.create({ data: { email: "second.admin@sanativa.health", name: "Second Admin", role: "ADMIN", password: "x" } });
    const target = await db.user.create({ data: { email: "target.nurse@sanativa.health", name: "Target Nurse", role: "NURSE", password: "x", totpSecret: "x", totpEnabledAt: new Date() } });
    const other: Actor = { id: second.id, name: second.name, role: "ADMIN", patientId: null };
    await admin.resetPassword(who.admin, target.id);
    await expect(admin.resetTwoFactor(who.admin, target.id), "the same administrator").rejects.toEqual(status(403));
    await db.user.update({ where: { id: target.id }, data: { passwordResetAt: new Date(Date.now() - 40 * 24 * 3600_000) } });
    await expect(admin.resetTwoFactor(who.admin, target.id), "waiting does not lift it").rejects.toEqual(status(403));
    await admin.resetTwoFactor(other, target.id); // a second person can
    await expect(admin.resetPassword(other, target.id), "and now the second person is held too").rejects.toEqual(status(403));
    await admin.resetPassword(who.admin, target.id); // each may repeat their own half
    // The owner takes the account back: sets their own password, then sets up two-step again. Both holds are gone.
    await db.user.update({ where: { id: target.id }, data: { mustChangePassword: false } });
    await admin.resetTwoFactor(who.admin, target.id);
    await expect(admin.resetPassword(who.admin, target.id)).rejects.toEqual(status(403));
    await db.user.update({ where: { id: target.id }, data: { totpSecret: "y", totpEnabledAt: new Date(Date.now() + 1000) } });
    await admin.resetPassword(who.admin, target.id);
    expect(await db.auditEvent.count({ where: { action: "user.takeover.refused", resourceId: target.id } })).toBe(4);
  });

  it("checks the log against a receipt kept outside the database", async () => {
    const first = await admin.verifyAuditChain(who.admin);
    if (!first.intact) throw new Error("chain broken");
    const receipt = `${first.headSeq}:${first.head!.slice(0, 32)}`;
    expect(await admin.verifyAuditChain(who.admin, receipt)).toMatchObject({ intact: true, kept: "ok" });
    expect(await admin.verifyAuditChain(who.admin, `${first.headSeq + 100000}:${first.head!.slice(0, 32)}`)).toMatchObject({ kept: "missing" }); // the newest entries were cut off
    expect(await admin.verifyAuditChain(who.admin, `${first.headSeq}:${"0".repeat(32)}`)).toMatchObject({ kept: "changed" });
    expect(await admin.verifyAuditChain(who.admin, "not a receipt")).toMatchObject({ kept: "unreadable" });
    await expect(admin.verifyAuditChain(who["dr.rao"], receipt)).rejects.toEqual(status(403));
  });
});
