// The nurse's medicines round, the fluid chart and outside results in another unit, against a real database.
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";
import { addLabResult } from "@/server/clinical";
import * as ward from "@/server/inpatient";
import { importHl7 } from "@/server/lab";
import * as nursing from "@/server/nursing";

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

  it("lets only one of two simultaneous recordings of the same dose through", async () => {
    const results = await Promise.allSettled([1, 2].map(() => nursing.recordDose(who["nurse.priya"], stayId, telmisartan, { status: "GIVEN" })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.medicationAdministration.count({ where: { admissionId: stayId, medicationRequestId: telmisartan } })).toBe(1);
  });

  it("needs a reason to hold or refuse, and shows an overdue dose on the bed board", async () => {
    await expect(nursing.recordDose(who["nurse.priya"], stayId, metformin, { status: "HELD" })).rejects.toEqual(status(400));
    // Move every metformin record 14 hours back: twice daily plus the one-hour window has passed.
    await db.medicationAdministration.updateMany({ where: { admissionId: stayId, medicationRequestId: metformin }, data: { recordedAt: new Date(Date.now() - 14 * HOUR) } });
    expect((await nursing.roundSummary(who["nurse.priya"]))[stayId]).toEqual({ due: 0, overdue: 1 });
    await nursing.recordDose(who["nurse.priya"], stayId, metformin, { status: "REFUSED", reason: "Nausea" });
    expect((await nursing.roundSummary(who["nurse.priya"]))[stayId]).toEqual({ due: 0, overdue: 0 });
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
    expect((await nursing.nursingChart(who["nurse.priya"], stayId)).open).toBe(false);
  });
});

describe("outside results in another unit", () => {
  it("converts a listed unit, keeps the original in the note, and judges the converted value", async () => {
    const lab = await addLabResult(who["dr.rao"], asha, { testName: "Creatinine", value: "168", unit: "µmol/L", collectedAt: new Date().toISOString() });
    expect(lab).toMatchObject({ value: 1.9, unit: "mg/dL", interpretation: "high", referenceHigh: 1.3 });
    expect(lab.notes).toContain("Reported as 168 µmol/L");
    await expect(addLabResult(who["dr.rao"], asha, { testName: "Creatinine", value: "12", unit: "mg/L", collectedAt: new Date().toISOString() })).rejects.toEqual(status(400));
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
});
