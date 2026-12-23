import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { ACVPU, CONSCIOUSNESS, findLabTest, interpretLab, LAB_TESTS, ON_OXYGEN, VITALS, type VitalKey } from "@/lib/clinical/catalog";
import { blocking, checkPrescription, type SafetyAlert } from "@/lib/clinical/medSafety";
import { sameUnit } from "@/lib/hl7";
import { convertToCatalogue } from "@/lib/clinical/units";
import { chartForTask, derive } from "./chart";
import { assertChartAccess, closedRecords } from "./access";

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const optionalNumber = (min: number, max: number) =>
  z.preprocess((v) => (v === "" || v === null || v === undefined ? undefined : Number(v)), z.number().min(min).max(max).optional());
// Checked on every call: a limit fixed when the server started would refuse today's date once it has run for a day.
export const pastDate = z.coerce.date().refine((d) => d.getTime() <= Date.now() + 24 * 3600 * 1000, "Date cannot be in the future");

async function ensurePatient(id: string) {
  if (!(await db.patient.findFirst({ where: { id, deletedAt: null }, select: { id: true } }))) throw notFound("Patient not found.");
}

// ─── Vitals ───────────────────────────────────────────────────────────────────
const vitalsInput = z
  .object({
    ...(Object.fromEntries(Object.entries(VITALS).map(([k, v]) => [k, optionalNumber(v.min, v.max)])) as Record<VitalKey, ReturnType<typeof optionalNumber>>),
    onOxygen: z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean()),
    consciousness: z.enum(ACVPU).optional().or(z.literal("").transform(() => undefined)),
  })
  .refine((v) => Object.keys(VITALS).some((k) => v[k as VitalKey] !== undefined), "Enter at least one measurement");

export async function recordVitals(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "clinical:write");
  const v = vitalsInput.parse(raw);
  await ensurePatient(patientId);
  await assertChartAccess(actor, patientId);
  const at = new Date();
  const base = { patientId, category: "vital-signs", effectiveDateTime: at, issued: at };
  const rows: Prisma.ObservationCreateManyInput[] = (Object.keys(VITALS) as VitalKey[])
    .filter((k) => v[k] !== undefined)
    .map((k) => ({ ...base, code: VITALS[k].code, codeDisplay: VITALS[k].label, valueQuantity: v[k] as number, valueUnit: VITALS[k].unit }));
  // Oxygen and consciousness only mean something alongside the measurements they qualify.
  if (v.spo2 !== undefined) rows.push({ ...base, code: ON_OXYGEN, codeDisplay: "On supplemental oxygen", valueString: String(v.onOxygen) });
  if (v.consciousness) rows.push({ ...base, code: CONSCIOUSNESS, codeDisplay: "Level of consciousness (ACVPU)", valueString: v.consciousness });
  await db.observation.createMany({ data: rows });
  await audit(actor, { type: "create", action: "vitals.record", resourceType: "Observation", patientId, detail: `${rows.length} values` });
}

// ─── Problems ─────────────────────────────────────────────────────────────────
const conditionInput = z.object({
  code: text(12).regex(/^[A-TV-Z]\d[\dA-Z](\.[\dA-Z]{1,4})?$/i, "Enter a valid ICD-10 code, for example E11.9").transform((c) => c.toUpperCase()),
  display: text(200),
  onsetDate: z.preprocess((v) => v || undefined, pastDate.optional()),
});

export async function addCondition(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "clinical:write");
  const i = conditionInput.parse(raw);
  await ensurePatient(patientId);
  await assertChartAccess(actor, patientId);
  const c = await db.condition.create({ data: { patientId, code: i.code, codeDisplay: i.display, onsetDate: i.onsetDate, category: "problem-list-item", recordedById: actor.id } });
  await audit(actor, { type: "create", action: "condition.add", resourceType: "Condition", resourceId: c.id, patientId });
}

export async function resolveCondition(actor: Actor, id: string) {
  authorize(actor, "clinical:write");
  await assertChartAccess(actor, (await db.condition.findUniqueOrThrow({ where: { id }, select: { patientId: true } })).patientId);
  const c = await db.condition.update({ where: { id }, data: { clinicalStatus: "RESOLVED", abatementDate: new Date() } });
  await audit(actor, { type: "update", action: "condition.resolve", resourceType: "Condition", resourceId: id, patientId: c.patientId });
}

// ─── Allergies ────────────────────────────────────────────────────────────────
const allergyInput = z.object({
  substance: text(120),
  reaction: optionalText(200),
  severity: z.enum(["MILD", "MODERATE", "SEVERE"]).optional().or(z.literal("").transform(() => undefined)),
});

export async function addAllergy(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "clinical:write");
  const i = allergyInput.parse(raw);
  await ensurePatient(patientId);
  await assertChartAccess(actor, patientId);
  const a = await db.allergyIntolerance.create({
    data: { patientId, code: i.substance.toLowerCase(), codeDisplay: i.substance, reactionManifestation: i.reaction, reactionSeverity: i.severity, criticality: i.severity === "SEVERE" ? "HIGH" : "LOW", category: ["MEDICATION"] },
  });
  await audit(actor, { type: "create", action: "allergy.add", resourceType: "AllergyIntolerance", resourceId: a.id, patientId });
}

/** Allergies are never deleted: a wrong entry is marked entered-in-error and drops off the list. */
export async function removeAllergy(actor: Actor, id: string) {
  authorize(actor, "clinical:write");
  await assertChartAccess(actor, (await db.allergyIntolerance.findUniqueOrThrow({ where: { id }, select: { patientId: true } })).patientId);
  const a = await db.allergyIntolerance.update({ where: { id }, data: { verificationStatus: "ENTERED_IN_ERROR", clinicalStatus: "INACTIVE" } });
  await audit(actor, { type: "update", action: "allergy.remove", resourceType: "AllergyIntolerance", resourceId: id, patientId: a.patientId });
}

// ─── Prescribing ──────────────────────────────────────────────────────────────
const prescriptionInput = z.object({
  drug: text(160),
  instructions: text(300),
  duration: optionalText(60),
  overrideReason: optionalText(500),
});

export async function safetyContext(patientId: string) {
  const chart = await chartForTask(patientId);
  const d = derive(chart);
  return {
    ageYears: d.age,
    egfr: d.egfr?.value,
    pregnant: d.activeCodes.some((c) => /^(O|Z3[34])/.test(c)), // ICD-10 chapter O, Z33/Z34 pregnancy supervision
    activeMedications: chart.medications.map((m) => m.medicationDisplay),
    allergies: chart.allergies.map((a) => a.codeDisplay),
    conditionCodes: d.activeCodes,
  };
}

/** Preview the safety check without saving anything. */
export async function checkMedication(actor: Actor, patientId: string, drug: string): Promise<SafetyAlert[]> {
  authorize(actor, "meds:prescribe");
  await assertChartAccess(actor, patientId);
  return checkPrescription(drug.slice(0, 160), await safetyContext(patientId));
}

export type PrescribeResult = { ok: true; alerts: SafetyAlert[] } | { ok: false; alerts: SafetyAlert[]; message: string };

export async function prescribe(actor: Actor, patientId: string, raw: unknown): Promise<PrescribeResult> {
  authorize(actor, "meds:prescribe");
  const i = prescriptionInput.parse(raw);
  await assertChartAccess(actor, patientId); // the alerts name the patient's allergies, medicines and conditions
  const alerts = checkPrescription(i.drug, await safetyContext(patientId));
  const hard = blocking(alerts);
  if (hard.length && (i.overrideReason?.length ?? 0) < 10)
    return { ok: false, alerts, message: "This order has safety alerts. To proceed, document your clinical reason (at least 10 characters)." };

  const order = await db.medicationRequest.create({
    data: {
      patientId, requesterId: actor.id, medicationCode: i.drug.toLowerCase(), medicationDisplay: i.drug, dosageInstruction: i.instructions, duration: i.duration,
      note: hard.length ? `Safety override by ${actor.name}: ${i.overrideReason}. Alerts overridden: ${hard.map((a) => a.title).join("; ")}` : undefined,
    },
  });
  await audit(actor, {
    type: "create", action: hard.length ? "medication.prescribe.override" : "medication.prescribe", resourceType: "MedicationRequest", resourceId: order.id, patientId,
    detail: hard.length ? `${hard.length} safety alert(s) overridden; the reason is in the order` : undefined, // no clinical text: administrators read this log
  });
  return { ok: true, alerts };
}

export async function stopMedication(actor: Actor, id: string) {
  authorize(actor, "meds:prescribe");
  await assertChartAccess(actor, (await db.medicationRequest.findUniqueOrThrow({ where: { id }, select: { patientId: true } })).patientId);
  const m = await db.medicationRequest.update({ where: { id }, data: { status: "STOPPED", validityPeriodEnd: new Date() } });
  await audit(actor, { type: "update", action: "medication.stop", resourceType: "MedicationRequest", resourceId: id, patientId: m.patientId });
}

// ─── Lab results and the acknowledgement safety net ───────────────────────────
const labInput = z.object({
  testName: text(80),
  value: z.coerce.number().finite(),
  unit: optionalText(30),
  low: optionalNumber(-1e6, 1e6),
  high: optionalNumber(-1e6, 1e6),
  collectedAt: pastDate,
});

/** The catalogue entry for a result, by name or LOINC code. */
export const knownTest = (name: string, loinc?: string) => findLabTest(name) ?? (loinc ? LAB_TESTS.find((t) => t.loinc === loinc) : undefined);

export interface LabEntry { testName: string; loinc?: string; value: number; unit?: string; low?: number; high?: number; collectedAt: Date; orderId?: string; performingLab?: string; sourceMessageId?: string; notes?: string }

/**
 * The one place a result row is built: the catalogue supplies the name, unit, reference range and critical limits,
 * and an abnormal result lands on the "results to review" list until a physician acknowledges it.
 * Callers authorize first.
 */
export function labResultData(patientId: string, recordedById: string, i: LabEntry): Prisma.LabResultUncheckedCreateInput {
  const known = knownTest(i.testName, i.loinc);
  const range = { low: i.low ?? known?.low, high: i.high ?? known?.high, criticalLow: known?.criticalLow, criticalHigh: known?.criticalHigh };
  const interpretation = interpretLab(i.value, range);
  return {
    patientId, testName: known?.name ?? i.testName, loincCode: known?.loinc ?? i.loinc, value: i.value, unit: i.unit || known?.unit || "",
    referenceLow: range.low, referenceHigh: range.high, interpretation, isAbnormal: interpretation !== "normal", isCritical: interpretation === "critical",
    collectedAt: i.collectedAt, recordedById, orderId: i.orderId, performingLab: i.performingLab, sourceMessageId: i.sourceMessageId, notes: i.notes,
  };
}

export async function addLabResult(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "labs:write");
  const i = labInput.parse(raw);
  const known = knownTest(i.testName);
  let entry: LabEntry = i;
  if (known && i.unit && !sameUnit(i.unit, known.unit)) {
    // A unit on the conversion list is converted and the original kept in the note; anything else is refused.
    const c = convertToCatalogue(known, i.value, i.unit);
    if (!c) throw new AppError(`${known.name} is recorded here in ${known.unit}, and "${i.unit}" is not a unit this system converts. Convert the value and enter it in ${known.unit}, or leave the unit empty.`, 400);
    entry = { ...i, value: c.value, unit: known.unit, low: undefined, high: undefined, notes: c.note }; // the sender's range was in the sender's unit
  }
  await ensurePatient(patientId);
  await assertChartAccess(actor, patientId);
  const lab = await db.labResult.create({ data: labResultData(patientId, actor.id, entry) });
  await audit(actor, { type: "create", action: "lab.add", resourceType: "LabResult", resourceId: lab.id, patientId, detail: lab.interpretation });
  return lab;
}

export async function acknowledgeLab(actor: Actor, id: string) {
  authorize(actor, "labs:acknowledge");
  const lab = await db.labResult.findUnique({ where: { id } });
  if (!lab) throw notFound("Result not found.");
  await assertChartAccess(actor, lab.patientId);
  if (lab.acknowledgedAt) throw new AppError("This result has already been acknowledged.", 409);
  await db.labResult.update({ where: { id }, data: { acknowledgedAt: new Date(), acknowledgedById: actor.id, acknowledgedByName: actor.name } });
  await audit(actor, { type: "update", action: "lab.acknowledge", resourceType: "LabResult", resourceId: id, patientId: lab.patientId });
}

/** Abnormal results nobody has acknowledged yet, critical and oldest first. */
export async function unacknowledgedResults(actor: Actor) {
  authorize(actor, "clinical:read");
  await audit(actor, { type: "read", action: "results.worklist.view", resourceType: "LabResult" });
  const rows = await db.labResult.findMany({
    where: { isAbnormal: true, acknowledgedAt: null, patient: { deletedAt: null } },
    orderBy: [{ isCritical: "desc" }, { reportedAt: "asc" }],
    take: 50,
    include: { patient: { select: { id: true, firstName: true, lastName: true, mrn: true } } },
  });
  // A restricted record this person has not opened with a reason: the list still says whose result is waiting and how serious, not what it is
  const closed = await closedRecords(actor, rows.map((r) => r.patientId));
  return rows.map((r) => (closed.has(r.patientId) ? { ...r, hidden: true, testName: "", value: 0, unit: "", referenceLow: null, referenceHigh: null } : { ...r, hidden: false }));
}

// ─── Immunizations ────────────────────────────────────────────────────────────
const immunizationInput = z.object({ vaccine: text(120), occurredAt: pastDate, lotNumber: optionalText(40) });

export async function addImmunization(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "clinical:write");
  const i = immunizationInput.parse(raw);
  await ensurePatient(patientId);
  await assertChartAccess(actor, patientId);
  const im = await db.immunization.create({ data: { patientId, ...i, recordedById: actor.id } });
  await audit(actor, { type: "create", action: "immunization.add", resourceType: "Immunization", resourceId: im.id, patientId });
}

// ─── The printed prescription ─────────────────────────────────────────────────
/** What a prescription sheet shows. Callers authorize and audit; the patient portal uses it for the patient's own record. */
export async function prescriptionData(patientId: string) {
  const patient = await db.patient.findFirst({
    where: { id: patientId, deletedAt: null },
    select: {
      id: true, firstName: true, lastName: true, mrn: true, dateOfBirth: true, gender: true,
      allergies: { where: { clinicalStatus: "ACTIVE", verificationStatus: { not: "ENTERED_IN_ERROR" } }, select: { codeDisplay: true } },
      medications: { where: { status: "ACTIVE" }, orderBy: { authoredOn: "asc" }, select: { id: true, medicationDisplay: true, dosageInstruction: true, duration: true, authoredOn: true, requesterId: true } },
    },
  });
  if (!patient) throw notFound("Patient not found.");
  const ids = [...new Set(patient.medications.flatMap((m) => (m.requesterId ? [m.requesterId] : [])))];
  const users = ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, practitioner: { select: { credentials: true, identifier: true } } } }) : [];
  const by = new Map(users.map((u) => [u.id, { name: u.name, credentials: u.practitioner?.credentials ?? null, registration: u.practitioner?.identifier ?? null }]));
  const { medications, allergies, ...who } = patient;
  return {
    patient: who, allergies: allergies.map((a) => a.codeDisplay), printedAt: new Date(),
    medicines: medications.map(({ requesterId, ...m }) => ({ ...m, prescriber: requesterId ? by.get(requesterId) ?? null : null })),
  };
}

export async function prescriptionSheet(actor: Actor, patientId: string) {
  authorize(actor, "clinical:read");
  await assertChartAccess(actor, patientId);
  const sheet = await prescriptionData(patientId);
  await audit(actor, { type: "read", action: "prescription.print", resourceType: "Patient", resourceId: patientId, patientId });
  return sheet;
}
