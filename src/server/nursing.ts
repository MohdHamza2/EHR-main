// The ward nurse's work on one hospital stay: the medicines round (medication administration record) and the
// fluid balance chart. The rules for "due", "early" and "low urine output" are in lib/clinical/nursing.ts.
// Records are only added: a dose line is never edited, and a fluid line can be removed only by whoever charted it.
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { VITALS } from "@/lib/clinical/catalog";
import { checkPrescription, blocking, nameForChecks } from "@/lib/clinical/medSafety";
import { graceHours, doseStatus, FLUID_ROUTES, fluidBalance, frequencyOf, isIntake, slotStatus, tooEarly, urineOutput, type FluidRoute, CHECK_VALID_MINUTES, describeFrequency, UNRECOGNISED } from "@/lib/clinical/nursing";
import { FREQUENCIES, sigFrequency, sigOf, sigText } from "@/lib/clinical/sig";
import { alertClasses } from "@/server/formulary";
import { news2 } from "@/lib/clinical/scores";
import { identityOf } from "@/lib/ai/deidentify";
import { draftLetter } from "@/lib/ai/tasks";
import { closes, needsNote, PROGRESS, PROGRESS_SHORT, reviewDue, REVIEW_EVERY, REVIEW_HOURS, type Progress } from "@/lib/care-plan";
import { assertChartAccess } from "./access";
import { chartFacts, chartForTask, toScoreInput } from "./chart";
import { safetyContext } from "./clinical";
import { mustBeIds } from "@/lib/bound";

const DAY = 24 * 3600 * 1000;
export const DOSE_STATUS = { GIVEN: "Given", HELD: "Held", REFUSED: "Refused by patient" } as const;
const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);

/** The fields of a prescription the round needs. */
const MED = { id: true, patientId: true, medicationDisplay: true, dosageInstruction: true, authoredOn: true, note: true, doseAmount: true, doseUnit: true, route: true, frequency: true, scheduledTimes: true, asNeeded: true, minIntervalHours: true, durationDays: true, genericName: true, highAlert: true, highAlertBasis: true } as const;
type Med = Prisma.MedicationRequestGetPayload<{ select: typeof MED }>;

/**
 * How the round reads one prescription: from its fields when it has them (fixed times of day where it has those),
 * otherwise from its words. `start` is when the stay began: a time of day before the prescription or the stay is not a missed dose.
 */
function reading(m: Med, start: Date, handled: { recordedAt: Date; dueAt: Date | null }[], lastGiven: Date | undefined, now = new Date()) {
  const sig = sigOf(m);
  const frequency = sig ? sigFrequency(sig) : frequencyOf(m.dosageInstruction);
  const every = sig?.frequency ? FREQUENCIES[sig.frequency]?.everyHours : undefined;
  // `handled` is this stay's records for the prescription, newest first. With fixed times each record closes the time it names.
  const timed = !!(sig && !sig.asNeeded && every && sig.scheduledTimes.length);
  // A course written for a number of days stops being due when those days are over; a time of day at or after that moment is not one of its doses
  const ended = sig?.durationDays ? new Date(m.authoredOn.getTime() + sig.durationDays * DAY) : undefined;
  const status = timed
    ? slotStatus(sig!.scheduledTimes, every!, new Date(Math.max(start.getTime(), m.authoredOn.getTime())), handled.map((h) => ({ at: h.recordedAt, slot: h.dueAt })), lastGiven, now, ended)
    : doseStatus(frequency, handled[0]?.recordedAt, lastGiven, now);
  if (ended && ended <= now) {
    // The course is over, but a time inside it that nobody recorded still needs its record
    const left = timed ? [...(status.missed ?? []), ...((status.state === "due" || status.state === "overdue") && status.dueAt ? [status.dueAt] : [])].filter((s) => s < ended) : [];
    const closing = left.length ? { state: "overdue", dueAt: left.at(-1), missed: left.length > 1 ? left.slice(0, -1) : undefined, earliest: status.earliest } : { state: "done", earliest: status.earliest };
    return { status: closing as ReturnType<typeof doseStatus>, readAs: sigText(sig!), structured: true, ended, timed, plain: left.at(-1), ahead: undefined, grace: timed ? graceHours(every!) * 3_600_000 : 0, complete: false, single: status.state === "done" };
  }
  // The next time, once it is close: a dose given, held or refused a little ahead of its window answers that time.
  // The time a plain record answers is the dose showing as due, or, with nothing waiting, that next time.
  // While an older time still waits, the next time is offered beside it (`ahead`), so tonight's dose is not filed as yesterday's.
  const near = timed && status.next && status.next.getTime() - now.getTime() <= 2 * graceHours(every!) * 3_600_000 ? status.next : undefined;
  const waitingNow = status.state === "due" || status.state === "overdue";
  const plain = timed ? (waitingNow ? status.dueAt : near) : undefined;
  // A course of a set number of days with nothing waiting and no time left before its end: every dose has its record
  const complete = timed && !!ended && !waitingNow && !status.next;
  return { status, readAs: sig ? sigText(sig) : describeFrequency(frequency), structured: !!sig, ended: undefined, timed, plain, ahead: waitingNow ? near : undefined, grace: 0, complete, single: status.state === "done" };
}
const alertWords = (klass: string) => (klass === UNRECOGNISED ? "its name is not one this system recognises, so it is handled as high-alert until a prescriber or pharmacist says what it is" : klass);

/** The stay, after the restricted-record check. Every function here starts with it. */
async function stayOf(actor: Actor, stayId: string) {
  const stay = await db.admission.findFirst({ where: { id: stayId, patient: { deletedAt: null } }, select: { id: true, patientId: true, status: true, admittedAt: true, reason: true, diagnosis: true, bed: { select: { label: true, ward: { select: { name: true } } } } } });
  if (!stay) throw notFound("Stay not found.");
  await assertChartAccess(actor, stay.patientId);
  return stay;
}

/** An allergy on file that names this drug or its class. Only allergies: interactions were judged when it was prescribed. */
// The same line as prescribing draws: the "moderate" cephalosporin-with-penicillin caution does not stop a dose, a documented or same-class allergy does.
const allergiesTo = (drug: string, allergies: string[]) => blocking(checkPrescription(drug, { activeMedications: [], conditionCodes: [], allergies })).filter((a) => a.kind === "allergy");
const allergyTo = (drug: string, allergies: string[]) => allergiesTo(drug, allergies)[0];

const liveSince = (now: Date) => new Date(now.getTime() - CHECK_VALID_MINUTES * 60_000);

/** Everything the stay page shows a nurse: each prescribed medicine with where its next dose stands, the last doses, and the fluid chart. */
export async function nursingChart(actor: Actor, stayId: string) {
  authorize(actor, "inpatient:read");
  mustBeIds(stayId);
  const stay = await stayOf(actor, stayId);
  const now = new Date();
  const [meds, doses, fluids, weight, ctx, handovers, plan] = await Promise.all([
    db.medicationRequest.findMany({ where: { patientId: stay.patientId, status: "ACTIVE" }, orderBy: { authoredOn: "asc" }, select: MED }),
    db.medicationAdministration.findMany({ where: { admissionId: stay.id }, orderBy: { recordedAt: "desc" }, take: 400 }),
    db.fluidEntry.findMany({ where: { admissionId: stay.id, at: { gte: new Date(now.getTime() - DAY) } }, orderBy: { at: "desc" } }),
    db.observation.findFirst({ where: { patientId: stay.patientId, code: VITALS.weightKg.code, status: "FINAL" }, orderBy: { effectiveDateTime: "desc" }, select: { valueQuantity: true } }),
    safetyContext(stay.patientId),
    db.handover.findMany({ where: { admissionId: stay.id }, orderBy: { writtenAt: "desc" }, take: 3 }),
    carePlanOf(stay.id, now, stay.status === "ADMITTED"),
  ]);
  const checks = await db.doseCheck.findMany({ where: { admissionId: stay.id, usedAt: null, OR: [{ checkedAt: null, requestedAt: { gte: liveSince(now) } }, { checkedAt: { gte: liveSince(now) } }] }, orderBy: { requestedAt: "desc" } });
  const classes = await alertClasses(db, meds);
  const earlier = await db.medicationAdministration.findMany({ where: { medicationRequestId: { in: meds.map((m) => m.id) }, status: "GIVEN", admissionId: { not: stay.id } }, orderBy: { recordedAt: "desc" }, distinct: ["medicationRequestId"], select: { medicationRequestId: true, recordedAt: true } });
  const lines = meds.map((m, k) => {
    const mine = doses.filter((d) => d.medicationRequestId === m.id);
    const given = mine.filter((d) => d.status === "GIVEN");
    // A dose given during an earlier stay still counts as given: a single dose is not due again because the patient came back
    const { status, readAs, structured, ended, plain, ahead, timed, single } = reading(m, stay.admittedAt, mine, given[0]?.recordedAt ?? earlier.find((d) => d.medicationRequestId === m.id)?.recordedAt, now);
    const check = checks.find((c) => c.medicationRequestId === m.id);
    return {
      id: m.id, drug: m.medicationDisplay, instruction: m.dosageInstruction, state: status.state, dueAt: status.dueAt, slot: plain, ahead, missed: status.missed ?? [], early: tooEarly(status, now),
      // a course without fixed times that ended a short while ago: a dose given before the end can still be charted, with its time
      lateOnly: !!ended && !timed && !single && ended > stay.admittedAt && now.getTime() - ended.getTime() < LATE_CHART_HOURS * 3_600_000,
      readAs, structured, ended, highAlert: classes[k] && alertWords(classes[k]!), unrecognised: classes[k] === UNRECOGNISED, basis: m.highAlertBasis,
      check: check && { id: check.id, askedBy: check.requestedByName, askedAt: check.requestedAt, askedByMe: check.requestedById === actor.id, checkedBy: check.checkedByName, checkedAt: check.checkedAt, checkedByMe: check.checkedById === actor.id },
      lastGiven: given[0] && { at: given[0].recordedAt, by: given[0].recordedByName }, givenIn24h: given.filter((d) => d.recordedAt.getTime() > now.getTime() - DAY).length,
      allergy: allergyTo(nameForChecks(m.medicationDisplay, m.genericName), ctx.allergies)?.title, // what the brand contains, not only how it is written
    };
  });
  const rows = fluids.map((f) => ({ route: f.route, volumeMl: f.volumeMl, at: f.at }));
  const weightKg = weight?.valueQuantity == null ? undefined : Number(weight.valueQuantity);
  await audit(actor, { type: "read", action: "nursing.chart.view", resourceType: "Admission", resourceId: stay.id, patientId: stay.patientId });
  return {
    open: stay.status === "ADMITTED", lines, history: doses.slice(0, 25), handovers, plan,
    fluids: fluids.map((f) => ({ id: f.id, route: f.route, volumeMl: f.volumeMl, at: f.at, by: f.recordedByName, mine: f.recordedById === actor.id })),
    balance: fluidBalance(rows, now), weightKg, urine: urineOutput(rows, weightKg, now),
  };
}

// soloReason is its own field on purpose: a reason written for another question (an early dose, an overridden allergy) must never also waive the second check
const doseInput = z.object({
  status: z.enum(Object.keys(DOSE_STATUS) as [keyof typeof DOSE_STATUS]), reason: optional(300), soloReason: optional(300),
  // Fixed times of day: which waiting time this record is for. Left out, it is the dose the round is showing as due.
  slot: z.union([z.literal("").transform(() => undefined), z.string().datetime()]).optional(),
  // When it happened, for a dose charted after the fact. Left out, it is now.
  at: z.preprocess((v) => v || undefined, z.coerce.date().optional()),
});
/** How far back a dose may be charted with its own time: about one shift. An older one is recorded now, with what happened in the reason. */
const LATE_CHART_HOURS = 12;
const clock = (d: Date) => d.toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Record one dose as given, held or refused.
 * A dose is not recorded as given when the drug matches an allergy on file (the prescriber must review it), and a dose
 * earlier than the schedule allows needs a stated reason. The prescription row is locked, so two nurses recording the
 * same dose at the same moment are taken one after the other and the second sees the first.
 */
export async function recordDose(actor: Actor, stayId: string, medicationRequestId: string, raw: unknown) {
  authorize(actor, "meds:administer");
  mustBeIds(stayId, medicationRequestId);
  const i = doseInput.parse(raw);
  const stay = await stayOf(actor, stayId);
  if (stay.status !== "ADMITTED") throw new AppError("This stay has ended, so doses can no longer be recorded on it.", 409);
  if (i.status !== "GIVEN" && !i.reason) throw new AppError("Say why the dose was not given.", 400);
  const when = i.at ?? new Date();
  if (i.at && (when.getTime() > Date.now() + 5 * 60_000 || when < stay.admittedAt || when.getTime() < Date.now() - LATE_CHART_HOURS * 3_600_000)) throw new AppError(`The time must be during this stay, not in the future, and within the last ${LATE_CHART_HOURS} hours. For an older dose, leave the time empty and write what happened in the reason.`, 400);
  const { allergies } = await safetyContext(stay.patientId);
  // A record written late must not use, or use up, a second check asked for after the moment it describes: that check is for the next dose
  const upTo = i.at ? { lte: new Date(when.getTime() + 60_000) } : {};
  const asked = i.at ? { requestedAt: upTo } : {};
  let secondCheck: string | undefined;
  const dose = await db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "MedicationRequest" WHERE id = ${medicationRequestId} AND "patientId" = ${stay.patientId} AND status = 'ACTIVE' FOR UPDATE`;
    if (locked.length === 0) throw new AppError("That prescription is no longer active. Reload the page.", 409);
    const med = await tx.medicationRequest.findUniqueOrThrow({ where: { id: medicationRequestId }, select: MED });
    const [records, lastGiven] = await Promise.all([
      tx.medicationAdministration.findMany({ where: { admissionId: stay.id, medicationRequestId }, orderBy: { recordedAt: "desc" }, take: 60, select: { recordedAt: true, dueAt: true } }),
      tx.medicationAdministration.findFirst({ where: { medicationRequestId, status: "GIVEN" }, orderBy: { recordedAt: "desc" }, select: { recordedAt: true, recordedByName: true } }), // in any stay
    ]);
    if (i.at && when.getTime() + 60_000 <= med.authoredOn.getTime()) throw new AppError(`This was prescribed at ${clock(med.authoredOn)}, so a dose cannot have been given before then. Correct the time.`, 400);
    const { status, ended, timed, plain, ahead, grace, complete, single } = reading(med, stay.admittedAt, records, lastGiven?.recordedAt);
    // With fixed times of day a record answers one time: the one the round shows for a plain record, or an earlier one nobody recorded.
    // The screen always names the time it showed, so a page left open cannot file against a time that opened since.
    const waiting = timed ? [...(plain ? [plain] : []), ...(status.missed ?? []), ...(ahead ? [ahead] : [])] : [];
    const slot = i.slot ? waiting.find((w) => w.getTime() === new Date(i.slot!).getTime()) : undefined;
    if (i.slot && !slot) throw new AppError("That dose time already has a record, or is no longer waiting. Reload the page.", 409);
    // A page loaded while nothing was waiting names no time. If a time waits now, the page is out of date: it must not be guessed which dose was meant
    if (!i.slot && waiting.length) throw new AppError("A dose time has come due since this page was loaded. Reload the page and say which dose this record is for.", 409);
    // An earlier time is one before a time that already has a record, as well as one the round lists as missed
    const lastAnswered = Math.max(0, ...records.map((r) => r.dueAt?.getTime() ?? 0));
    // ...and so is a time of a course that has ended, once its own window has closed: what is recorded for it then is recorded late
    const earlierTime = !!slot && (!!status.missed?.includes(slot) || slot.getTime() < lastAnswered || (!!ended && when.getTime() > slot.getTime() + grace));
    if (earlierTime && !i.reason) throw new AppError(`Say what happened to the ${clock(slot!)} dose: it has no record.`, 400);
    // A time written in by hand must belong to the dose it is filed under: no earlier than that dose could have been given
    if (i.at && slot && when.getTime() < slot.getTime() - 2 * graceHours(FREQUENCIES[sigOf(med)!.frequency!]!.everyHours!) * 3_600_000) throw new AppError(`${clock(when)} is too early to be the ${clock(slot)} dose. Choose the dose this record is for, or correct the time.`, 400);
    // Nothing is recorded against a course after its end, given or not, except for a time of its own that still has no record,
    // or (without fixed times) with the time before the end that it happened
    if (ended && !(slot && slot < ended) && !(!timed && i.at && when < ended)) throw new AppError(`This course of ${med.durationDays} day(s) ended on ${ended.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}. If it should continue, ask the prescriber to prescribe it again.`, 409);
    if (i.status === "GIVEN") {
      const found = allergiesTo(nameForChecks(med.medicationDisplay, med.genericName), allergies);
      // The prescriber's own documented override of an alert is on the prescription. Then the dose can be charted, with the nurse's reason, so the record shows what was really given.
      // Every alert is looked at: one the prescriber overrode does not hide another recorded since.
      const allergy = found.find((a) => !(med.note?.startsWith("Safety override by") && med.note.includes(a.title))) ?? found[0];
      const overridden = !!allergy && !!med.note?.startsWith("Safety override by") && med.note.includes(allergy.title);
      if (allergy && !overridden) throw new AppError(`Not recorded. ${allergy.title}. Do not give it; ask the prescriber to review the prescription, and record the dose as held.`, 409);
      if (allergy && !i.reason) throw new AppError(`${allergy.title}. The prescriber overrode this alert when prescribing. To record the dose as given, write the reason, for example that you confirmed it with the prescriber.`, 409);
      if (single) throw new AppError(`This single dose was already given by ${lastGiven!.recordedByName}.`, 409);
      if (complete && !slot && !i.reason) throw new AppError(`Every dose of this course of ${med.durationDays} day(s) has its record. If the prescriber asked for one more, give the reason.`, 409);
      if (tooEarly(status, when) && !i.reason) throw new AppError(`The last dose was given at ${lastGiven!.recordedAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })} by ${lastGiven!.recordedByName}, so this one is early. If the prescriber asked for it, give the reason.`, 409);
      const [klass] = await alertClasses(tx, [med]);
      if (klass) {
        // Independent means a different person: the check must not have been confirmed by whoever is recording the dose
        // ...and it must have been made for this dose: confirmed shortly before the time the dose was given, not after it
        const check = await tx.doseCheck.findFirst({ where: { admissionId: stay.id, medicationRequestId, usedAt: null, checkedAt: { gte: liveSince(when), ...upTo }, checkedById: { not: actor.id } }, orderBy: { checkedAt: "desc" } });
        if (!check && (i.soloReason?.length ?? 0) < 10) throw new AppError(`${med.medicationDisplay} ${klass === UNRECOGNISED ? `needs a second check: ${alertWords(klass)}` : `is a high-alert medicine (${klass})`}. Ask a second nurse or doctor to check it independently before it is given. Only if nobody else can be reached, say why in the box "No second person available".`, 409);
        // A recorded dose spends every check waiting for this prescription, not only the one it relied on: a spare must never authorise the next dose
        if (check) await tx.doseCheck.updateMany({ where: { admissionId: stay.id, medicationRequestId, usedAt: null, ...asked }, data: { usedAt: new Date() } });
        secondCheck = check ? `second check by ${check.checkedByName}` : `NO second check: ${i.soloReason}`;
      }
    }
    if (i.status !== "GIVEN") await tx.doseCheck.updateMany({ where: { admissionId: stay.id, medicationRequestId, usedAt: null, ...asked }, data: { usedAt: new Date() } });
    return tx.medicationAdministration.create({
      data: { admissionId: stay.id, patientId: stay.patientId, medicationRequestId, drug: med.medicationDisplay, instruction: med.dosageInstruction, status: i.status, reason: i.reason, secondCheck, dueAt: slot ?? null, recordedAt: when, recordedById: actor.id, recordedByName: actor.name },
    }).catch((e: { code?: string }) => {
      // the database allows one record for one time of one prescription in a stay
      if (e?.code === "P2002") throw new AppError("That dose time already has a record. Reload the page.", 409);
      throw e;
    });
  });
  await audit(actor, { type: "create", action: `mar.${i.status.toLowerCase()}`, resourceType: "MedicationAdministration", resourceId: dose.id, patientId: stay.patientId, detail: [dose.dueAt ? `for the ${clock(dose.dueAt)} dose` : "", secondCheck?.slice(0, 60), i.reason ? "with a reason" : "", i.at ? `charted ${Math.round((Date.now() - when.getTime()) / 60_000)} min after it happened` : ""].filter(Boolean).join("; ") || undefined });
  return dose;
}

/** Ask for a second person's independent check of a high-alert medicine. Asking twice returns the request already open. */
export async function requestDoseCheck(actor: Actor, stayId: string, medicationRequestId: string) {
  authorize(actor, "meds:administer");
  mustBeIds(stayId, medicationRequestId);
  const stay = await stayOf(actor, stayId);
  if (stay.status !== "ADMITTED") throw new AppError("This stay has ended.", 409);
  const med = await db.medicationRequest.findFirst({ where: { id: medicationRequestId, patientId: stay.patientId, status: "ACTIVE" }, select: MED });
  if (!med) throw new AppError("That prescription is no longer active. Reload the page.", 409);
  if (!(await alertClasses(db, [med]))[0]) throw new AppError("This medicine is not on the high-alert list, so it needs no second check.", 400);
  // One waiting or one confirmed and unused is enough: no spares. The prescription row is locked, as when a dose is
  // recorded, so two people asking at the same moment are taken one after the other and the second gets the first's request.
  const { row, made } = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "MedicationRequest" WHERE id = ${medicationRequestId} FOR UPDATE`;
    const live = liveSince(new Date());
    const open = await tx.doseCheck.findFirst({ where: { admissionId: stay.id, medicationRequestId, usedAt: null, OR: [{ checkedAt: null, requestedAt: { gte: live } }, { checkedAt: { gte: live } }] } });
    if (open) return { row: open, made: false };
    return { row: await tx.doseCheck.create({ data: { admissionId: stay.id, patientId: stay.patientId, medicationRequestId, requestedById: actor.id, requestedByName: actor.name } }), made: true };
  });
  if (!made) return row;
  await audit(actor, { type: "create", action: "mar.check.request", resourceType: "DoseCheck", resourceId: row.id, patientId: stay.patientId });
  return row;
}

/** The second person confirms, from their own sign-in, that they checked the medicine, dose, route and patient themselves. Never the person who asked. */
export async function confirmDoseCheck(actor: Actor, id: string) {
  authorize(actor, "meds:administer");
  mustBeIds(id);
  const check = await db.doseCheck.findUnique({ where: { id } });
  if (!check) throw notFound("Request not found.");
  const stay = await stayOf(actor, check.admissionId);
  if (stay.status !== "ADMITTED") throw new AppError("This stay has ended.", 409);
  if (check.requestedById === actor.id) throw new AppError("The second check must be made by a different person, signed in as themselves.", 403);
  const { count } = await db.doseCheck.updateMany({ where: { id, checkedAt: null, usedAt: null, requestedAt: { gte: liveSince(new Date()) } }, data: { checkedById: actor.id, checkedByName: actor.name, checkedAt: new Date() } });
  if (!count) throw new AppError("This request was already answered or is too old. Ask again.", 409);
  await audit(actor, { type: "update", action: "mar.check.confirm", resourceType: "DoseCheck", resourceId: id, patientId: stay.patientId });
}

const fluidInput = z.object({
  route: z.enum(Object.keys(FLUID_ROUTES) as [FluidRoute]),
  volumeMl: z.coerce.number().int("Whole millilitres").min(1, "Enter the volume in mL").max(5000, "More than 5 litres in one entry: check the number"),
  at: z.preprocess((v) => v || undefined, z.coerce.date().optional()),
});

export async function recordFluid(actor: Actor, stayId: string, raw: unknown) {
  authorize(actor, "clinical:write");
  mustBeIds(stayId);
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
  mustBeIds(id);
  const row = await db.fluidEntry.findUnique({ where: { id }, select: { admissionId: true, recordedById: true, route: true, volumeMl: true, at: true } });
  if (!row) throw notFound("Entry not found.");
  const stay = await stayOf(actor, row.admissionId);
  if (row.recordedById !== actor.id || stay.status !== "ADMITTED") throw new AppError("Only the person who charted an entry can remove it, and only during the stay.", 403);
  await db.fluidEntry.delete({ where: { id } });
  await audit(actor, { type: "delete", action: "nursing.fluid.remove", resourceType: "FluidEntry", resourceId: id, patientId: stay.patientId, detail: `${row.route} ${row.volumeMl} mL charted for ${row.at.toISOString()}` }); // the row is gone; the audit entry is what remains of it
}

// ─── The nursing care plan ────────────────────────────────────────────────────
// shortcut: the newest 50 reviews of a need are read (16 days at one a shift); page them when stays run longer
const NEED = { id: true, problem: true, goal: true, interventions: true, reviewHours: true, status: true, createdAt: true, createdByName: true, resolvedAt: true, resolvedByName: true, reviews: { orderBy: { at: "desc" }, take: 50, select: { id: true, progress: true, note: true, byName: true, at: true } } } as const;

/** A stay's needs: those still open first, the one whose review is due soonest on top, then the closed ones. Once the stay has ended nothing is due. */
async function carePlanOf(admissionId: string, now: Date, open = true) {
  const items = await db.carePlanItem.findMany({ where: { admissionId }, orderBy: { createdAt: "asc" }, select: NEED });
  return items
    .map((i) => ({ ...i, due: open ? reviewDue({ ...i, lastReviewAt: i.reviews[0]?.at }, now) : null }))
    .sort((a, b) => (a.due ? a.due.dueAt.getTime() : Infinity) - (b.due ? b.due.dueAt.getTime() : Infinity));
}

const MAX_OPEN_NEEDS = 20;
const needInput = z.object({
  problem: z.string().trim().min(3, "Name the need").max(120),
  goal: z.string().trim().min(3, "Say what the aim is").max(300),
  interventions: z.string().trim().min(3, "Say what is to be done").max(1000),
  reviewHours: z.coerce.number().refine((n): n is (typeof REVIEW_HOURS)[number] => (REVIEW_HOURS as number[]).includes(n), "Choose how often to look again"),
});

/** Add a need to the care plan of a stay. The words are the nurse's; the system only keeps them and says when a review is due. */
export async function addCareNeed(actor: Actor, stayId: string, raw: unknown) {
  authorize(actor, "clinical:write");
  mustBeIds(stayId);
  authorize(actor, "inpatient:read");
  const i = needInput.parse(raw);
  const stay = await stayOf(actor, stayId);
  if (stay.status !== "ADMITTED") throw new AppError("This stay has ended, so its care plan is closed.", 409);
  const row = await db.$transaction(async (tx) => {
    // the stay is locked while its plan is read and written: two people adding the same need at once, or a need added as the stay ends, do not both go through
    const [held] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Admission" WHERE id = ${stay.id} AND status = 'ADMITTED' FOR UPDATE`;
    if (!held) throw new AppError("This stay has ended, so its care plan is closed.", 409);
    const open = await tx.carePlanItem.findMany({ where: { admissionId: stay.id, status: "ACTIVE" }, select: { problem: true } });
    if (open.some((o) => o.problem.toLowerCase() === i.problem.toLowerCase())) throw new AppError("That need is already on the care plan. Review it instead of adding it again.", 409);
    if (open.length >= MAX_OPEN_NEEDS) throw new AppError(`A care plan holds ${MAX_OPEN_NEEDS} open needs. Close one that is met before adding another.`, 409);
    return tx.carePlanItem.create({ data: { admissionId: stay.id, patientId: stay.patientId, ...i, createdById: actor.id, createdByName: actor.name } });
  });
  await audit(actor, { type: "create", action: "nursing.careplan.add", resourceType: "CarePlanItem", resourceId: row.id, patientId: stay.patientId, detail: `review ${REVIEW_EVERY[i.reviewHours]}` });
  return row;
}

const reviewInput = z.object({ progress: z.enum(Object.keys(PROGRESS) as [Progress, ...Progress[]]), note: optional(500) });

/** Look at a need again: is it better, the same or worse, or is it finished. Closing a need is a review like any other, so the last word on it is kept. */
export async function reviewCareNeed(actor: Actor, itemId: string, raw: unknown) {
  authorize(actor, "clinical:write");
  mustBeIds(itemId);
  authorize(actor, "inpatient:read");
  const i = reviewInput.parse(raw);
  if (needsNote(i.progress) && !i.note) throw new AppError(i.progress === "WORSE" ? "Say in a few words what is worse, and who has been told." : "Say in a few words why this need is closed before its aim was met.", 400);
  const item = await db.carePlanItem.findUnique({ where: { id: z.string().parse(itemId) }, select: { id: true, admissionId: true, status: true } });
  if (!item) throw notFound("That need is not on the care plan.");
  const stay = await stayOf(actor, item.admissionId);
  if (stay.status !== "ADMITTED") throw new AppError("This stay has ended, so its care plan is closed.", 409);
  await db.$transaction(async (tx) => {
    // the stay is held too: a review recorded as the stay ends is refused, not written after it
    const [held] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Admission" WHERE id = ${stay.id} AND status = 'ADMITTED' FOR UPDATE`;
    if (!held) throw new AppError("This stay has ended, so its care plan is closed.", 409);
    // only while it is still open: two nurses closing the same need, or one reviewing as the other closes, do not both go through
    const { count } = await tx.carePlanItem.updateMany({ where: { id: item.id, status: "ACTIVE" }, data: closes(i.progress) ? { status: "RESOLVED", resolvedAt: new Date(), resolvedByName: actor.name } : { status: "ACTIVE" } });
    if (!count) throw new AppError("This need was closed a moment ago.", 409);
    await tx.carePlanReview.create({ data: { itemId: item.id, progress: i.progress, note: i.note, byId: actor.id, byName: actor.name } });
  });
  await audit(actor, { type: "update", action: "nursing.careplan.review", resourceType: "CarePlanItem", resourceId: item.id, patientId: stay.patientId, detail: PROGRESS_SHORT[i.progress] });
}

// ─── Shift handover ───────────────────────────────────────────────────────────
const handoverInput = z.object({ handover: z.string().trim().min(20, "Write the handover: at least a sentence").max(8000), aiDrafted: z.preprocess((v) => v === "true" || v === true, z.boolean()) });

/** Save the handover for the next shift. It is the nurse's own note: an AI draft only fills the box. */
export async function saveHandover(actor: Actor, stayId: string, raw: unknown) {
  authorize(actor, "inpatient:manage");
  mustBeIds(stayId);
  const i = handoverInput.parse(raw);
  const stay = await stayOf(actor, stayId);
  if (stay.status !== "ADMITTED") throw new AppError("This stay has ended, so there is no next shift to hand over to.", 409);
  const row = await db.handover.create({ data: { admissionId: stay.id, patientId: stay.patientId, text: i.handover, aiDrafted: i.aiDrafted, writtenById: actor.id, writtenByName: actor.name } });
  await audit(actor, { type: "create", action: "nursing.handover.save", resourceType: "Handover", resourceId: row.id, patientId: stay.patientId, detail: i.aiDrafted ? "started from an AI draft" : undefined });
  return row;
}

const STATE_WORDS = { due: "a dose is due now", overdue: "a dose is overdue", "not-due": "no dose due yet", "as-needed": "given only when needed", done: "single dose given", unscheduled: "no timing on the prescription" } as const;

/** An AI first draft of the handover, built only from the stay, the latest observations, the medicines round, the fluid chart and the chart facts. */
export async function draftHandover(actor: Actor, stayId: string) {
  authorize(actor, "inpatient:manage");
  mustBeIds(stayId);
  authorize(actor, "ai:use");
  const stay = await stayOf(actor, stayId);
  if (stay.status !== "ADMITTED") throw new AppError("This stay has ended.", 409);
  const now = new Date();
  const [chart, meds, doses, fluids, plan] = await Promise.all([
    chartForTask(stay.patientId),
    db.medicationRequest.findMany({ where: { patientId: stay.patientId, status: "ACTIVE" }, orderBy: { authoredOn: "asc" }, select: MED }),
    db.medicationAdministration.findMany({ where: { admissionId: stay.id }, orderBy: { recordedAt: "desc" }, take: 400 }),
    db.fluidEntry.findMany({ where: { admissionId: stay.id, at: { gte: new Date(now.getTime() - DAY) } } }),
    carePlanOf(stay.id, now),
  ]);
  const time = (d: Date) => d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }); // the clinic's clock (TZ), as on the screen, not UTC
  const latest = chart.vitals[0];
  const score = latest && news2(toScoreInput(latest));
  const rows = fluids.map((f) => ({ route: f.route, volumeMl: f.volumeMl, at: f.at }));
  const balance = fluidBalance(rows, now);
  const urine = urineOutput(rows, chart.vitals.find((v) => v.values.weightKg !== undefined)?.values.weightKg, now);
  const facts = [
    { id: "S1", text: `In ${stay.bed.ward.name}, bed ${stay.bed.label}, admitted on ${time(stay.admittedAt)}. Reason for admission: ${stay.reason}` },
    ...(stay.diagnosis ? [{ id: "S2", text: `Working diagnosis: ${stay.diagnosis}` }] : []),
    ...(latest ? [{ id: "O1", text: `Latest observations at ${time(latest.at)}: ${Object.entries(latest.values).map(([k, v]) => `${VITALS[k as keyof typeof VITALS].label} ${v} ${VITALS[k as keyof typeof VITALS].unit}`).join(", ")}. NEWS2 early-warning score ${score!.score}, ${score!.risk} risk` }] : [{ id: "O1", text: "No observations are recorded" }]),
    ...meds.map((m, k) => {
      const mine = doses.filter((d) => d.medicationRequestId === m.id);
      const given = mine.find((d) => d.status === "GIVEN");
      const { state, missed } = reading(m, stay.admittedAt, mine, given?.recordedAt, now).status;
      return { id: `R${k + 1}`, text: `${m.medicationDisplay}${m.dosageInstruction ? `, ${m.dosageInstruction}` : ""}: ${STATE_WORDS[state]}${missed?.length ? `; no record for the dose(s) due at ${missed.map(time).join(", ")}` : ""}${given ? `; last given at ${time(given.recordedAt)}` : "; not given yet during this stay"}` };
    }),
    ...doses.filter((d) => d.status !== "GIVEN" && d.recordedAt.getTime() > now.getTime() - DAY).slice(0, 6).map((d, k) => ({ id: `D${k + 1}`, text: `${d.drug} was ${d.status === "HELD" ? "held" : "refused by the patient"} at ${time(d.recordedAt)}${d.reason ? `: ${d.reason}` : ""}` })),
    ...(rows.length ? [{ id: "B1", text: `Fluids in the last 24 hours: in ${balance.intake} mL, out ${balance.output} mL, balance ${balance.balance} mL` }] : []),
    ...(urine?.low ? [{ id: "B2", text: `Urine output ${urine.mlPerKgHour} mL/kg/h over the last 6 hours, which is below the 0.5 mL/kg/h kidney-injury limit` }] : []),
    // Ids R and B above, not M and F: the chart's own facts use those, and a statement is checked against the fact it cites.
    // The eight needs due soonest, each on one line and cut short: a nurse's free text must not read as a second fact or crowd out the rest.
    ...plan.filter((n) => n.status === "ACTIVE").slice(0, 8).map((n, k) => ({ id: `N${k + 1}`, text: `Nursing care plan: ${n.problem}${n.reviews[0] ? `. Last reviewed at ${time(n.reviews[0].at)}: ${PROGRESS_SHORT[n.reviews[0].progress as Progress] ?? n.reviews[0].progress}${n.reviews[0].note ? ` (${n.reviews[0].note})` : ""}` : ". Not reviewed yet"}${n.due?.overdue ? `; a review was due at ${time(n.due.dueAt)}` : ""}. Aim: ${n.goal}. To do: ${n.interventions}`.replace(/\s+/g, " ").slice(0, 500) })), // how it stands comes first, so the cut only shortens the free text
    ...chartFacts(chart),
  ];
  await audit(actor, { type: "ai", action: "nursing.handover.ai-draft", resourceType: "Admission", resourceId: stay.id, patientId: stay.patientId });
  return draftLetter({ userId: actor.id, patientId: stay.patientId, identity: identityOf(chart) }, "handover", facts);
}

const DOSE = { admissionId: true, medicationRequestId: true, status: true, recordedAt: true, dueAt: true } as const;
/** For the bed board: per open stay, how many scheduled doses are due and overdue right now. Counts only. */
export async function roundSummary(actor: Actor) {
  authorize(actor, "inpatient:read");
  const stays = await db.admission.findMany({ where: { status: "ADMITTED" }, select: { id: true, patientId: true, admittedAt: true } });
  if (stays.length === 0) return {} as Record<string, { due: number; overdue: number; untimed: number; plan: number }>;
  const [meds, doses] = await Promise.all([
    db.medicationRequest.findMany({ where: { patientId: { in: stays.map((s) => s.patientId) }, status: "ACTIVE" }, select: MED }),
    // The latest record of each kind for every prescription, and every record of the last two days: with fixed times of day each one closes its own time
    db.medicationAdministration.findMany({ where: { admissionId: { in: stays.map((s) => s.id) } }, orderBy: { recordedAt: "desc" }, distinct: ["medicationRequestId", "status"], select: DOSE }).then(async (latest) => [...(await db.medicationAdministration.findMany({ where: { admissionId: { in: stays.map((s) => s.id) }, recordedAt: { gte: new Date(Date.now() - 2 * DAY) } }, orderBy: { recordedAt: "desc" }, take: 5000, select: DOSE })), ...latest].sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime())),
  ]);
  const now = new Date();
  // care plan needs whose review time has passed: a count, as for doses
  const needs = await db.carePlanItem.findMany({ where: { admissionId: { in: stays.map((s) => s.id) }, status: "ACTIVE" }, select: { admissionId: true, status: true, createdAt: true, reviewHours: true, reviews: { orderBy: { at: "desc" }, take: 1, select: { at: true } } } });
  const out: Record<string, { due: number; overdue: number; untimed: number; plan: number }> = {};
  for (const s of stays) {
    const count = { due: 0, overdue: 0, untimed: 0, plan: needs.filter((n) => n.admissionId === s.id && reviewDue({ ...n, lastReviewAt: n.reviews[0]?.at }, now)?.overdue).length };
    for (const m of meds.filter((x) => x.patientId === s.patientId)) {
      const mine = doses.filter((d) => d.admissionId === s.id && d.medicationRequestId === m.id); // newest first
      const { state, missed } = reading(m, s.admittedAt, mine, mine.find((d) => d.status === "GIVEN")?.recordedAt, now).status;
      if (missed?.length) count.overdue++; // a time nobody recorded counts as overdue even while a later dose is only due
      else if (state === "due" || state === "overdue") count[state]++;
      if (state === "unscheduled") count.untimed++; // never called due or overdue, so the board says so instead of saying nothing
    }
    out[s.id] = count;
  }
  await audit(actor, { type: "read", action: "nursing.round.summary", resourceType: "Admission" });
  return out;
}
