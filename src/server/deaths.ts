// A death on the record. One person records it and reminders stop at once; a different person confirms it, and only then
// is the portal account closed and are booked visits cancelled. Taking it back or changing the date needs two people too.
import type { Prisma } from "@prisma/client";
import { DEATH_CANCEL } from "@/lib/theatre";
import { z } from "zod";
import { db } from "@/lib/db";
import { audit, WITH_AUDIT } from "@/lib/audit";
import { authorize, can, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { formatDate } from "@/lib/utils";
import { correctionInput, dayOf, deathInput, diedAtOf, impossible, whyNotDecide, whyNotRefuse, type Died } from "@/lib/death";
import { closedRecords } from "./access";
import { mustBeIds } from "@/lib/bound";

type Tx = Prisma.TransactionClient;
const DAY = 86_400_000;
const key = z.string().min(1).max(64); // ids arrive from the browser: a string and nothing else reaches a query
const by = (actor: Actor) => ({ requestedById: actor.id, requestedByName: actor.name, requestedByClinical: can(actor, "death:confirm") });
const lock = (tx: Tx, patientId: string) => tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${patientId} FOR UPDATE`; // every step on one patient takes its turn

/** The patient, locked, with no step already waiting: the state a new step starts from. */
async function ready(tx: Tx, patientId: string) {
  await lock(tx, patientId);
  const p = await tx.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { id: true, dateOfBirth: true, deceasedBoolean: true, dateOfDeath: true, deathRecords: { where: { openKey: { not: null } }, select: { id: true } } } });
  if (!p) throw notFound("Patient not found.");
  if (p.deathRecords.length) throw new AppError("A step on this patient's death record is already waiting for a second person. It has to be decided first.", 409);
  return p;
}

/** `typed` is the day as entered, so a day that does not exist is caught; a stored step passes its own day. */
async function assertPossible(tx: Tx, p: { id: string; dateOfBirth: Date }, d: Died, typed: string, now: Date) {
  const seen = await tx.appointment.findFirst({ where: { patientId: p.id, status: { in: ["ARRIVED", "FULFILLED"] } }, orderBy: { start: "desc" }, select: { start: true } });
  // a stay entered for the wrong patient and withdrawn does not count; one with doses or fluids charted cannot be withdrawn and still does
  const stay = await tx.admission.findFirst({ where: { patientId: p.id, status: { not: "WITHDRAWN" } }, orderBy: { admittedAt: "desc" }, select: { admittedAt: true } });
  const why = impossible(d, typed, p.dateOfBirth, now, seen?.start, stay?.admittedAt);
  if (why) throw new AppError(why, 400);
}

async function open(tx: Tx, actor: Actor, patientId: string, d: Died & { source: "WARD" | "REPORTED"; note: string }) {
  await tx.patient.update({ where: { id: patientId }, data: { deceasedBoolean: true } }); // reminders, messages and the recall list read this: they stop before anyone confirms
  return tx.deathRecord.create({ data: { patientId, kind: "DEATH", ...d, ...by(actor), openKey: patientId }, select: { id: true } });
}

/** Record that a patient has died, as the clinic was told. It waits for a second person. */
export async function recordDeath(actor: Actor, rawId: unknown, raw: unknown, now = new Date()) {
  authorize(actor, "patients:write");
  const patientId = key.parse(rawId);
  const i = deathInput.parse(raw);
  const d = diedAtOf(i.date, i.time);
  const row = await db.$transaction(async (tx) => {
    const p = await ready(tx, patientId);
    if (p.deceasedBoolean) throw new AppError(p.dateOfDeath ? `This patient is already recorded as having died on ${formatDate(p.dateOfDeath)}. To change that, ask for a correction.` : "This record is already marked as died, with no date. To add the date, ask for a correction.", 409);
    await assertPossible(tx, p, d, i.date, now);
    const made = await open(tx, actor, patientId, { ...d, source: "REPORTED", note: i.note });
    // saved with the step: a step nobody is named for could not be recorded a second time while it waits
    await audit(actor, { type: "create", action: "death.record", resourceType: "DeathRecord", resourceId: made.id, patientId, detail: `died ${i.date}; waiting for a second person` }, tx);
    return made;
  }, WITH_AUDIT);
  return { id: row.id };
}

/** A hospital stay that ended as died, inside the discharge's own transaction. Returns the new step, or null when the record already shows a death. */
export async function reportWardDeath(tx: Tx, actor: Actor, patientId: string, diedAt: Date) {
  mustBeIds(patientId);
  await lock(tx, patientId);
  const p = await tx.patient.findUniqueOrThrow({ where: { id: patientId }, select: { deceasedBoolean: true, deathRecords: { where: { openKey: { not: null } }, select: { id: true } } } });
  // never passed over in silence: a report someone could still refuse or withdraw must not be the only trace of a death on the ward
  if (p.deathRecords.length) throw new AppError("A step on this patient's death record is waiting for a second person. Decide it on the patient's record, then end the stay.", 409);
  if (p.deceasedBoolean) return null;
  return open(tx, actor, patientId, { diedAt, timeKnown: true, source: "WARD", note: "The hospital stay ended as died." });
}

/** Ask for a death on the record to be taken back, or for its date to be changed. Nothing changes until a second person confirms. */
export async function requestDeathCorrection(actor: Actor, rawId: unknown, raw: unknown, now = new Date()) {
  authorize(actor, "patients:write");
  const patientId = key.parse(rawId);
  const i = correctionInput.parse(raw);
  const d = i.kind === "DATE_CHANGE" ? diedAtOf(i.date, i.time) : null;
  const row = await db.$transaction(async (tx) => {
    const p = await ready(tx, patientId);
    if (!p.deceasedBoolean) throw new AppError("This patient is not recorded as having died.", 409);
    if (d && i.kind === "DATE_CHANGE") await assertPossible(tx, p, d, i.date, now);
    const made = await tx.deathRecord.create({ data: { patientId, kind: i.kind, ...d, note: i.note, ...by(actor), openKey: patientId }, select: { id: true } });
    await audit(actor, { type: "create", action: "death.correct.request", resourceType: "DeathRecord", resourceId: made.id, patientId, detail: i.kind === "RETRACTION" ? "the patient has not died; waiting for a second person" : "date of death; waiting for a second person" }, tx);
    return made;
  }, WITH_AUDIT);
  return { id: row.id };
}

const decision = z.enum(["CONFIRMED", "REFUSED", "WITHDRAWN"]);
const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** Confirm or refuse a step someone else recorded, or withdraw your own. */
export async function decideDeath(actor: Actor, rawId: unknown, raw: unknown, now = new Date()) {
  authorize(actor, "patients:write");
  const id = key.parse(rawId), outcome = decision.parse(raw);
  const found = await db.deathRecord.findFirst({ where: { id, patient: { deletedAt: null } }, select: { patientId: true } });
  if (!found) throw notFound("That step was not found.");
  const patientId = found.patientId;
  const decide = async (tx: Tx) => {
    await lock(tx, patientId);
    const r = await tx.deathRecord.findFirst({ where: { id, openKey: { not: null } }, include: { patient: { select: { id: true, dateOfBirth: true, dateOfDeath: true } } } });
    if (!r) throw new AppError("This step has already been decided.", 409);
    if (outcome === "WITHDRAWN") {
      if (r.requestedById !== actor.id) throw new AppError("Only the person who recorded a step can withdraw it.", 403);
    } else {
      const me = { id: actor.id, clinical: can(actor, "death:confirm") };
      const why = whyNotDecide(r, me) ?? (outcome === "REFUSED" ? whyNotRefuse(r, me) : null);
      if (why) throw new AppError(why, 403);
    }
    const end = { outcome, openKey: null, decidedAt: now, decidedById: actor.id, decidedByName: actor.name };
    if (outcome !== "CONFIRMED") {
      // a report nobody confirmed lets reminders start again; a correction nobody confirmed changes nothing
      if (r.kind === "DEATH") await tx.patient.update({ where: { id: patientId }, data: { deceasedBoolean: false } });
      await tx.deathRecord.update({ where: { id }, data: end });
      return { kind: r.kind, effect: "", ids: "" };
    }
    if (r.kind === "RETRACTION") {
      // what was closed and cancelled since the last time a death was taken back: an account an administrator closed before that stays closed
      const since = (await tx.deathRecord.findFirst({ where: { patientId, kind: "RETRACTION", outcome: "CONFIRMED" }, orderBy: { decidedAt: "desc" }, select: { decidedAt: true } }))?.decidedAt;
      const rows = await tx.deathRecord.findMany({ where: { patientId, outcome: "CONFIRMED", ...(since ? { decidedAt: { gt: since } } : {}) }, select: { closedUserIds: true, cancelledVisitIds: true } });
      const accounts = rows.flatMap((x) => x.closedUserIds), cancelledVisitIds = rows.flatMap((x) => x.cancelledVisitIds);
      // only the accounts the death closed, and only if they are still this patient's
      const reopened = accounts.length ? (await tx.user.updateMany({ where: { id: { in: accounts }, patientId, role: "PATIENT", isActive: false }, data: { isActive: true } })).count : 0;
      await tx.patient.update({ where: { id: patientId }, data: { deceasedBoolean: false, dateOfDeath: null } });
      await tx.deathRecord.update({ where: { id }, data: { ...end, cancelledVisitIds } }); // kept on this row too, so the desk is shown what to book again
      // operations the death called off are not put back (their times may be taken): the person confirming is told how many to book again
      const lost = await tx.operation.count({ where: { patientId, status: "CANCELLED", cancelReason: DEATH_CANCEL, ...(since ? { cancelledAt: { gt: since } } : {}) } });
      return { kind: r.kind, effect: `${plural(reopened, "portal account")} reopened${lost ? `, ${plural(lost, "operation")} called off at the death to book again (if a printed sheet on how to prepare was handed over for one, it is no longer tracked: tell the patient)` : ""}`, ids: `accounts ${accounts.join(",") || "none"}` };
    }
    // a visit may have been attended, or the day may have been wrong, since the step was recorded
    await assertPossible(tx, r.patient, { diedAt: r.diedAt!, timeKnown: r.timeKnown }, dayOf(r.diedAt!), now);
    await tx.patient.update({ where: { id: patientId }, data: { deceasedBoolean: true, dateOfDeath: r.diedAt } });
    if (r.patient.dateOfDeath) {
      // only the date changes: the portal and the visits were dealt with when the death was confirmed
      await tx.deathRecord.update({ where: { id }, data: end });
      return { kind: r.kind, effect: `now ${dayOf(r.diedAt!)}`, ids: "" };
    }
    // the record gets its date of death here, for a death or for a mark that had no date: the portal closes and visits still to come are cancelled
    const accounts = await tx.user.findMany({ where: { patientId, role: "PATIENT", isActive: true }, select: { id: true } });
    const visits = await tx.appointment.findMany({ where: { patientId, OR: [{ status: "REQUESTED" }, { status: "BOOKED", start: { gt: now } }] }, select: { id: true } });
    const closedUserIds = accounts.map((u) => u.id), cancelledVisitIds = visits.map((v) => v.id);
    await tx.user.updateMany({ where: { id: { in: closedUserIds } }, data: { isActive: false, sessionVersion: { increment: 1 } } }); // every open session ends
    await tx.appointment.updateMany({ where: { id: { in: cancelledVisitIds } }, data: { status: "CANCELLED" } });
    // an operation still to come is called off too; one already in theatre is finished or cancelled by the team there
    const operations = (await tx.operation.updateMany({ where: { patientId, status: "BOOKED" }, data: { status: "CANCELLED", cancelledAt: now, cancelledByName: actor.name, cancelReason: DEATH_CANCEL } })).count;
    // nobody is asked to tell the patient about a printed sheet on how to prepare any more
    // shortcut: the mark is not kept for a death that is later taken back (whoever confirms that is told in words), keep it on the death record if clinics need it
    await tx.operation.updateMany({ where: { patientId, preparationPrintedAt: { not: null } }, data: { preparationPrintedAt: null, preparationHanded: false, preparationOpenedBy: [], preparationPriorAt: null, preparationPriorHanded: false } });
    await tx.deathRecord.update({ where: { id }, data: { ...end, closedUserIds, cancelledVisitIds } });
    return { kind: r.kind, effect: `${plural(closedUserIds.length, "portal account")} closed, ${plural(cancelledVisitIds.length, "visit")} cancelled${operations ? `, ${plural(operations, "operation")} called off` : ""}`, ids: `accounts ${closedUserIds.join(",") || "none"}; visits ${cancelledVisitIds.join(",") || "none"}` };
  };
  // the decision, everything it closes or reopens, and the entry that says who decided are saved together or not at all: a decided step cannot be decided again
  const done = await db.$transaction(async (tx) => {
    const d = await decide(tx);
    await audit(actor, { type: "update", action: `death.${outcome === "CONFIRMED" ? "confirm" : outcome === "REFUSED" ? "refuse" : "withdraw"}`, resourceType: "DeathRecord", resourceId: id, patientId, detail: [d.kind, d.effect, d.ids].filter(Boolean).join("; ") }, tx);
    return d;
  }, WITH_AUDIT);
  return { message: outcome === "CONFIRMED" ? `Confirmed${done.effect ? `: ${done.effect}` : ""}.` : outcome === "REFUSED" ? "Refused. Nothing on the record was changed by it." : "Withdrawn." };
}

const step = { include: { patient: { select: { id: true, firstName: true, lastName: true, mrn: true } } } } as const;

/** Steps waiting for a second person, and those decided in the last 30 days with the visits a death cancelled that are still cancelled. */
export async function deathSteps(actor: Actor, now = new Date()) {
  authorize(actor, "patients:write");
  const me = { id: actor.id, clinical: can(actor, "death:confirm") };
  const [waiting, decided] = await Promise.all([
    db.deathRecord.findMany({ where: { openKey: { not: null }, patient: { deletedAt: null } }, orderBy: { requestedAt: "asc" }, take: 100, ...step }),
    db.deathRecord.findMany({ where: { decidedAt: { gte: new Date(now.getTime() - 30 * DAY) }, patient: { deletedAt: null } }, orderBy: { decidedAt: "desc" }, take: 50, ...step }),
  ]);
  // a restricted record this person has not opened with a reason: the name and the step only, as in every other list
  const hidden = await closedRecords(actor, [...new Set([...waiting, ...decided].map((r) => r.patientId))]);
  const visits = await db.appointment.findMany({
    where: { id: { in: decided.filter((r) => !hidden.has(r.patientId)).flatMap((r) => r.cancelledVisitIds) }, status: "CANCELLED" }, orderBy: { start: "asc" }, // one put back since is no longer the desk's to book
    select: { id: true, start: true, reason: true, practitioner: { select: { firstName: true, lastName: true } } },
  });
  // operations a death called off and that are still called off: a number per patient, so the people deciding see it after the button has gone
  const lost = await db.operation.groupBy({ by: ["patientId"], where: { patientId: { in: decided.filter((r) => !hidden.has(r.patientId)).map((r) => r.patientId) }, status: "CANCELLED", cancelReason: DEATH_CANCEL }, _count: true });
  await audit(actor, { type: "search", action: "death.list.view", resourceType: "DeathRecord", detail: `${waiting.length} waiting, ${decided.length} decided in 30 days` });
  const shown = <T extends { patientId: string; note: string }>(r: T) => (hidden.has(r.patientId) ? { ...r, note: "" } : r);
  return {
    waiting: waiting.map((r) => ({ ...shown(r), mine: r.requestedById === actor.id, blocked: whyNotDecide(r, me), noRefuse: whyNotRefuse(r, me) })),
    decided: decided.map((r) => ({ ...shown(r), cancelled: visits.filter((v) => r.cancelledVisitIds.includes(v.id)), operations: lost.find((l) => l.patientId === r.patientId)?._count ?? 0 })),
  };
}
