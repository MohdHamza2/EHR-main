// The ward nurse's work on one hospital stay: the medicines round (medication administration record) and the
// fluid balance chart. The rules for "due", "early" and "low urine output" are in lib/clinical/nursing.ts.
// Records are only added: a dose line is never edited, and a fluid line can be removed only by whoever charted it.
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { VITALS } from "@/lib/clinical/catalog";
import { checkPrescription } from "@/lib/clinical/medSafety";
import { doseStatus, FLUID_ROUTES, fluidBalance, frequencyOf, isIntake, tooEarly, urineOutput, type FluidRoute } from "@/lib/clinical/nursing";
import { assertChartAccess } from "./access";
import { safetyContext } from "./clinical";

const DAY = 24 * 3600 * 1000;
export const DOSE_STATUS = { GIVEN: "Given", HELD: "Held", REFUSED: "Refused by patient" } as const;
const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);

/** The stay, after the restricted-record check. Every function here starts with it. */
async function stayOf(actor: Actor, stayId: string) {
  const stay = await db.admission.findFirst({ where: { id: stayId, patient: { deletedAt: null } }, select: { id: true, patientId: true, status: true, admittedAt: true } });
  if (!stay) throw notFound("Stay not found.");
  await assertChartAccess(actor, stay.patientId);
  return stay;
}

/** An allergy on file that names this drug or its class. Only allergies: interactions were judged when it was prescribed. */
const allergyTo = (drug: string, allergies: string[]) => checkPrescription(drug, { activeMedications: [], conditionCodes: [], allergies }).find((a) => a.kind === "allergy");

/** Everything the stay page shows a nurse: each prescribed medicine with where its next dose stands, the last doses, and the fluid chart. */
export async function nursingChart(actor: Actor, stayId: string) {
  authorize(actor, "inpatient:read");
  const stay = await stayOf(actor, stayId);
  const now = new Date();
  const [meds, doses, fluids, weight, ctx] = await Promise.all([
    db.medicationRequest.findMany({ where: { patientId: stay.patientId, status: "ACTIVE" }, orderBy: { authoredOn: "asc" }, select: { id: true, medicationDisplay: true, dosageInstruction: true } }),
    db.medicationAdministration.findMany({ where: { admissionId: stay.id }, orderBy: { recordedAt: "desc" }, take: 400 }),
    db.fluidEntry.findMany({ where: { admissionId: stay.id, at: { gte: new Date(now.getTime() - DAY) } }, orderBy: { at: "desc" } }),
    db.observation.findFirst({ where: { patientId: stay.patientId, code: VITALS.weightKg.code, status: "FINAL" }, orderBy: { effectiveDateTime: "desc" }, select: { valueQuantity: true } }),
    safetyContext(stay.patientId),
  ]);
  const lines = meds.map((m) => {
    const mine = doses.filter((d) => d.medicationRequestId === m.id);
    const given = mine.filter((d) => d.status === "GIVEN");
    const status = doseStatus(frequencyOf(m.dosageInstruction), mine[0]?.recordedAt, given[0]?.recordedAt, now);
    return {
      id: m.id, drug: m.medicationDisplay, instruction: m.dosageInstruction, state: status.state, dueAt: status.dueAt, early: tooEarly(status, now),
      lastGiven: given[0] && { at: given[0].recordedAt, by: given[0].recordedByName }, givenIn24h: given.filter((d) => d.recordedAt.getTime() > now.getTime() - DAY).length,
      allergy: allergyTo(m.medicationDisplay, ctx.allergies)?.title,
    };
  });
  const rows = fluids.map((f) => ({ route: f.route, volumeMl: f.volumeMl, at: f.at }));
  const weightKg = weight?.valueQuantity == null ? undefined : Number(weight.valueQuantity);
  await audit(actor, { type: "read", action: "nursing.chart.view", resourceType: "Admission", resourceId: stay.id, patientId: stay.patientId });
  return {
    open: stay.status === "ADMITTED", lines, history: doses.slice(0, 25),
    fluids: fluids.map((f) => ({ id: f.id, route: f.route, volumeMl: f.volumeMl, at: f.at, by: f.recordedByName, mine: f.recordedById === actor.id })),
    balance: fluidBalance(rows, now), weightKg, urine: urineOutput(rows, weightKg, now),
  };
}

const doseInput = z.object({ status: z.enum(Object.keys(DOSE_STATUS) as [keyof typeof DOSE_STATUS]), reason: optional(300) });

/**
 * Record one dose as given, held or refused.
 * A dose is not recorded as given when the drug matches an allergy on file (the prescriber must review it), and a dose
 * earlier than the schedule allows needs a stated reason. The prescription row is locked, so two nurses recording the
 * same dose at the same moment are taken one after the other and the second sees the first.
 */
export async function recordDose(actor: Actor, stayId: string, medicationRequestId: string, raw: unknown) {
  authorize(actor, "meds:administer");
  const i = doseInput.parse(raw);
  const stay = await stayOf(actor, stayId);
  if (stay.status !== "ADMITTED") throw new AppError("This stay has ended, so doses can no longer be recorded on it.", 409);
  if (i.status !== "GIVEN" && !i.reason) throw new AppError("Say why the dose was not given.", 400);
  const { allergies } = await safetyContext(stay.patientId);
  const dose = await db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "MedicationRequest" WHERE id = ${medicationRequestId} AND "patientId" = ${stay.patientId} AND status = 'ACTIVE' FOR UPDATE`;
    if (locked.length === 0) throw new AppError("That prescription is no longer active. Reload the page.", 409);
    const med = await tx.medicationRequest.findUniqueOrThrow({ where: { id: medicationRequestId }, select: { medicationDisplay: true, dosageInstruction: true } });
    if (i.status === "GIVEN") {
      const allergy = allergyTo(med.medicationDisplay, allergies);
      if (allergy) throw new AppError(`Not recorded. ${allergy.title}. Do not give it; ask the prescriber to review the prescription, and record the dose as held.`, 409);
      const [last, lastGiven] = await Promise.all([
        tx.medicationAdministration.findFirst({ where: { admissionId: stay.id, medicationRequestId }, orderBy: { recordedAt: "desc" }, select: { recordedAt: true } }),
        tx.medicationAdministration.findFirst({ where: { admissionId: stay.id, medicationRequestId, status: "GIVEN" }, orderBy: { recordedAt: "desc" }, select: { recordedAt: true, recordedByName: true } }),
      ]);
      const status = doseStatus(frequencyOf(med.dosageInstruction), last?.recordedAt, lastGiven?.recordedAt);
      if (status.state === "done") throw new AppError(`This single dose was already given by ${lastGiven!.recordedByName}.`, 409);
      if (tooEarly(status) && !i.reason) throw new AppError(`The last dose was given at ${lastGiven!.recordedAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })} by ${lastGiven!.recordedByName}, so this one is early. If the prescriber asked for it, give the reason.`, 409);
    }
    return tx.medicationAdministration.create({
      data: { admissionId: stay.id, patientId: stay.patientId, medicationRequestId, drug: med.medicationDisplay, instruction: med.dosageInstruction, status: i.status, reason: i.reason, recordedById: actor.id, recordedByName: actor.name },
    });
  });
  await audit(actor, { type: "create", action: `mar.${i.status.toLowerCase()}`, resourceType: "MedicationAdministration", resourceId: dose.id, patientId: stay.patientId, detail: i.reason ? "with a reason" : undefined });
  return dose;
}

const fluidInput = z.object({
  route: z.enum(Object.keys(FLUID_ROUTES) as [FluidRoute]),
  volumeMl: z.coerce.number().int("Whole millilitres").min(1, "Enter the volume in mL").max(5000, "More than 5 litres in one entry: check the number"),
  at: z.preprocess((v) => v || undefined, z.coerce.date().optional()),
});

export async function recordFluid(actor: Actor, stayId: string, raw: unknown) {
  authorize(actor, "clinical:write");
  authorize(actor, "inpatient:read");
  const i = fluidInput.parse(raw);
  const stay = await stayOf(actor, stayId);
  if (stay.status !== "ADMITTED") throw new AppError("This stay has ended, so the fluid chart is closed.", 409);
  const at = i.at ?? new Date();
  if (at.getTime() > Date.now() + 5 * 60_000 || at < stay.admittedAt) throw new AppError("The time must be during this stay and not in the future.", 400);
  const row = await db.fluidEntry.create({ data: { admissionId: stay.id, patientId: stay.patientId, route: i.route, volumeMl: i.volumeMl, at, recordedById: actor.id, recordedByName: actor.name } });
  await audit(actor, { type: "create", action: "nursing.fluid.add", resourceType: "FluidEntry", resourceId: row.id, patientId: stay.patientId, detail: isIntake(i.route) ? "intake" : "output" });
  return row;
}

/** Take back a line charted by mistake. Only the person who charted it, and only while the stay is open. */
export async function removeFluid(actor: Actor, id: string) {
  authorize(actor, "clinical:write");
  const row = await db.fluidEntry.findUnique({ where: { id }, select: { admissionId: true, recordedById: true } });
  if (!row) throw notFound("Entry not found.");
  const stay = await stayOf(actor, row.admissionId);
  if (row.recordedById !== actor.id || stay.status !== "ADMITTED") throw new AppError("Only the person who charted an entry can remove it, and only during the stay.", 403);
  await db.fluidEntry.delete({ where: { id } });
  await audit(actor, { type: "delete", action: "nursing.fluid.remove", resourceType: "FluidEntry", resourceId: id, patientId: stay.patientId });
}

/** For the bed board: per open stay, how many scheduled doses are due and overdue right now. Counts only. */
export async function roundSummary(actor: Actor) {
  authorize(actor, "inpatient:read");
  const stays = await db.admission.findMany({ where: { status: "ADMITTED" }, select: { id: true, patientId: true } });
  if (stays.length === 0) return {} as Record<string, { due: number; overdue: number }>;
  const [meds, doses] = await Promise.all([
    db.medicationRequest.findMany({ where: { patientId: { in: stays.map((s) => s.patientId) }, status: "ACTIVE" }, select: { id: true, patientId: true, dosageInstruction: true } }),
    db.medicationAdministration.findMany({ where: { admissionId: { in: stays.map((s) => s.id) } }, orderBy: { recordedAt: "desc" }, distinct: ["medicationRequestId", "status"], select: { admissionId: true, medicationRequestId: true, status: true, recordedAt: true } }),
  ]);
  const now = new Date();
  const out: Record<string, { due: number; overdue: number }> = {};
  for (const s of stays) {
    const count = { due: 0, overdue: 0 };
    for (const m of meds.filter((x) => x.patientId === s.patientId)) {
      const mine = doses.filter((d) => d.admissionId === s.id && d.medicationRequestId === m.id); // newest first
      const state = doseStatus(frequencyOf(m.dosageInstruction), mine[0]?.recordedAt, mine.find((d) => d.status === "GIVEN")?.recordedAt, now).state;
      if (state === "due" || state === "overdue") count[state]++;
    }
    out[s.id] = count;
  }
  await audit(actor, { type: "read", action: "nursing.round.summary", resourceType: "Admission" });
  return out;
}
