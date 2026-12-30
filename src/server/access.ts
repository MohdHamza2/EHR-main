// Restricted records ("break the glass"). A physician can mark a chart restricted, for a staff member,
// a public figure or anyone who asks. It can still be opened by the care team, but only by stating a reason,
// and each opening is recorded and shown to the patient in their access log.
//
// Care-team access (CARE_TEAM_ACCESS, off unless the clinic turns it on). A clinician opens a chart freely only when on
// the patient's care team; anyone else states a reason in the same way. The team is worked out from the record, so
// nobody keeps a list for it to work: see onTeams. A name can also be added by hand.
import { z } from "zod";
import { mustBeIds, textId } from "@/lib/bound";
import { ANAESTHETIST_AHEAD_DAYS, ANAESTHETIST_DAYS, OPEN_DAYS, SURGEON_DAYS } from "@/lib/theatre";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, can, type Actor } from "@/lib/auth/session";
import { env } from "@/lib/env";
import { AppError, notFound } from "@/lib/errors";

const GRANT_HOURS = 4;
export const RESTRICTED = 423; // the status the chart page looks for

/** What a list shows in place of the detail of a record the reader may not open without a reason. */
export const NOT_SHOWN = "Not shown: open the chart first, with a reason";
export const NOT_ON_TEAM = "You are not on this patient's care team. State why you need to open the record.";
export const TEAM_VISIT_MONTHS = 12;
/** Why a person is on a patient's care team, most lasting first. */
export const TEAM_REASONS = {
  NAMED: "you are named on the care team",
  PRIMARY: "you are the patient's own physician",
  VISIT: `you are the clinician of a visit in the last ${TEAM_VISIT_MONTHS} months or coming up`,
  SURGEON: `you are the surgeon of an operation booked, under way or finished in the last ${SURGEON_DAYS} days`,
  ANAESTHETIST: `you are the anaesthetist of an operation in the coming ${ANAESTHETIST_AHEAD_DAYS} days, under way, or finished in the last ${ANAESTHETIST_DAYS} days`,
  TODAY: "the patient has a visit today",
  THEATRE: "the patient has an operation today",
  WARD: "the patient is in hospital now",
} as const;
export type TeamReason = keyof typeof TEAM_REASONS;

/** The rule applies to the people who read charts. The desk, the bench and the counter never reach one, and keep the narrow views they have. */
export const teamOnly = (actor: Actor) => env().CARE_TEAM_ACCESS && can(actor, "clinical:read");

/**
 * Of these patients, those whose care team this person is on, and why:
 * named by hand; the patient's own physician; the clinician of a visit in the last year or coming up; a nurse or medical
 * assistant on the day of a visit; and, while the patient is in hospital, the nurses of the ward (every nurse, where the ward has no roster)
 * and the physician who admitted them or is attending. An operation ties its surgeon (from booking until some weeks after it) and,
 * on its day, the nurses, who run the theatre list.
 * A visit or an operation the reader booked themself is no tie: booking one would otherwise be a way onto any team without giving a reason.
 */
export async function onTeams(actor: Actor, patientIds: string[], now = new Date()): Promise<Map<string, TeamReason>> {
  const ids = [...new Set(patientIds)], patientId = { in: ids }, mine = actor.practitionerId;
  if (!ids.length) return new Map();
  const since = new Date(now); since.setMonth(since.getMonth() - TEAM_VISIT_MONTHS);
  const morning = new Date(now); morning.setHours(0, 0, 0, 0);
  const held = { status: { in: ["BOOKED", "ARRIVED", "FULFILLED"] as ("BOOKED" | "ARRIVED" | "FULFILLED")[] }, OR: [{ createdById: null }, { createdById: { not: actor.id } }] };
  // A ward with a roster puts its own nurses on the team; a ward with none keeps every nurse, so nothing changes until a clinic fills one in.
  // shortcut: a roster says who works on a ward, not who is on shift; add shifts when the clinic keeps them here.
  // The attending physician is the account chosen at admission; a stay with no account stored (from before 1.15, or sent with a name only) is matched by the name written on it.
  const stay = actor.role === "NURSE" ? { bed: { ward: { OR: [{ staff: { none: {} } }, { staff: { some: { userId: actor.id } } }] } } } : actor.role === "PHYSICIAN" ? { OR: [{ admittedById: actor.id }, { attendingId: actor.id }, { attendingId: null, attendingName: actor.name }] } : null;
  const none = Promise.resolve([] as { patientId: string }[]);
  const tomorrow = new Date(morning.getTime() + 86_400_000), notMine = { OR: [{ bookedById: null }, { bookedById: { not: actor.id } }] };
  // shortcut: every nurse is on the team on the day of an operation, as on the day of a visit; a theatre roster would narrow it, when the clinic keeps one here.
  // Both ties end: an operation booked and never started, or signed in and never signed out, does not keep anyone on a team for good.
  // One called off after the sign in counts like one that finished (the patient may have had an anaesthetic); one called off before it ties nobody.
  const weeksAgo = new Date(now.getTime() - SURGEON_DAYS * 86_400_000);
  const theatre = actor.role === "PHYSICIAN" ? { surgeonId: actor.id, OR: [{ status: "BOOKED", start: { gte: weeksAgo } }, { status: "IN_THEATRE", signInAt: { gte: weeksAgo } }, { status: "DONE", signOutAt: { gte: weeksAgo } }, { status: "CANCELLED", signInAt: { not: null }, cancelledAt: { gte: weeksAgo } }] }
    // the nurses: from the morning of the operation, while it is under way, and for the rest of the day it ends on (recovery)
    : actor.role === "NURSE" ? { OR: [{ status: "BOOKED", start: { gte: morning, lt: tomorrow } }, { status: "IN_THEATRE", signInAt: { gte: new Date(now.getTime() - OPEN_DAYS * 86_400_000) } }, { status: "DONE", signOutAt: { gte: morning } }, { status: "CANCELLED", signInAt: { not: null }, cancelledAt: { gte: morning } }] } : null;
  // the anaesthetist named on an operation, for a shorter time than the surgeon (and not from a booking far ahead), and never by naming themself
  const daysAgo = new Date(now.getTime() - ANAESTHETIST_DAYS * 86_400_000);
  const gas = actor.role === "PHYSICIAN" ? { anaesthetistId: actor.id, anaesthetistById: { not: actor.id }, OR: [{ status: "BOOKED", start: { gte: daysAgo, lte: new Date(now.getTime() + ANAESTHETIST_AHEAD_DAYS * 86_400_000) } }, { status: "IN_THEATRE", signInAt: { gte: daysAgo } }, { status: "DONE", signOutAt: { gte: daysAgo } }, { status: "CANCELLED", signInAt: { not: null }, cancelledAt: { gte: daysAgo } }] } : null;
  const [named, own, visits, today, wards, ops, gases] = await Promise.all([
    db.careTeamMember.findMany({ where: { patientId, userId: actor.id }, select: { patientId: true } }),
    mine ? db.patient.findMany({ where: { id: patientId, primaryPhysicianId: mine }, select: { id: true } }) : [],
    mine ? db.appointment.findMany({ where: { patientId, practitionerId: mine, ...held, start: { gte: since } }, select: { patientId: true }, distinct: ["patientId"] }) : none,
    actor.role === "NURSE" || actor.role === "MEDICAL_ASSISTANT" ? db.appointment.findMany({ where: { patientId, ...held, start: { gte: morning, lt: new Date(morning.getTime() + 86_400_000) } }, select: { patientId: true }, distinct: ["patientId"] }) : none,
    stay ? db.admission.findMany({ where: { patientId, status: "ADMITTED", ...stay }, select: { patientId: true } }) : none,
    theatre ? db.operation.findMany({ where: { patientId, AND: [theatre, notMine] }, select: { patientId: true }, distinct: ["patientId"] }) : none,
    gas ? db.operation.findMany({ where: { patientId, ...gas }, select: { patientId: true }, distinct: ["patientId"] }) : none,
  ]);
  const team = new Map<string, TeamReason>();
  const put = (why: TeamReason, found: string[]) => found.forEach((id) => team.has(id) || team.set(id, why));
  put("NAMED", named.map((r) => r.patientId)); put("PRIMARY", own.map((r) => r.id)); put("VISIT", visits.map((r) => r.patientId));
  if (actor.role === "PHYSICIAN") put("SURGEON", ops.map((r) => r.patientId));
  put("ANAESTHETIST", gases.map((r) => r.patientId));
  put("TODAY", today.map((r) => r.patientId)); put("THEATRE", ops.map((r) => r.patientId)); put("WARD", wards.map((r) => r.patientId));
  return team;
}

/** Whether this person, with care-team access on, is outside this patient's team. */
export const outsideTeam = async (actor: Actor, patientId: string) => teamOnly(actor) && !(await onTeams(actor, [patientId])).has(patientId);

/**
 * Throws unless this person may read the record now: it is not restricted and they are on the care team (or the clinic does not use
 * care-team access), or they have stated a reason in the last few hours. Call before reading clinical data by patient id.
 */
export async function assertChartAccess(actor: Actor, patientId: string): Promise<void> {
  mustBeIds(patientId);
  const p = await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { restricted: true } });
  if (!p || (!p.restricted && !(await outsideTeam(actor, patientId)))) return;
  const grant = await db.chartAccessGrant.findFirst({ where: { patientId, userId: actor.id, expiresAt: { gt: new Date() } }, select: { id: true } });
  if (!grant) throw new AppError(p.restricted ? "This record is restricted. State why you need to open it." : NOT_ON_TEAM, RESTRICTED);
}

/** New care is not started for a patient whose death two people have confirmed: it is nearly always the wrong record chosen. */
export async function assertNotDied(patientId: string, what: string): Promise<void> {
  mustBeIds(patientId);
  if (await db.patient.count({ where: { id: patientId, dateOfDeath: { not: null } } }))
    throw new AppError(`This patient is recorded as having died, so ${what}. If that is wrong, ask for a correction on the patient's record.`, 409);
}

/** Of these patients, those whose record is restricted, or outside this person's care teams, and that this person has not opened with a reason. Lists show them by name with the safety flag only. */
export async function closedRecords(actor: Actor, patientIds: string[]): Promise<Set<string>> {
  const team = teamOnly(actor);
  const found = patientIds.length ? await db.patient.findMany({ where: { id: { in: patientIds }, ...(team ? {} : { restricted: true }) }, select: { id: true, restricted: true } }) : [];
  const mine = team ? await onTeams(actor, found.filter((p) => !p.restricted).map((p) => p.id)) : null;
  const restricted = mine ? found.filter((p) => p.restricted || !mine.has(p.id)) : found;
  if (!restricted.length) return new Set();
  const grants = await db.chartAccessGrant.findMany({ where: { userId: actor.id, patientId: { in: restricted.map((p) => p.id) }, expiresAt: { gt: new Date() } }, select: { patientId: true } });
  const open = new Set(grants.map((g) => g.patientId));
  return new Set(restricted.map((p) => p.id).filter((id) => !open.has(id)));
}

export async function breakGlass(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "clinical:read");
  mustBeIds(patientId);
  const { reason } = z.object({ reason: z.string().trim().min(10, "Say why you need this record, in a few words").max(300) }).parse(raw);
  const p = await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { restricted: true } });
  if (!p || (!p.restricted && !(await outsideTeam(actor, patientId)))) throw notFound("Patient not found."); // nothing to open with a reason
  // the trace first: if it cannot be written, the record does not open
  await audit(actor, { type: "read", action: p.restricted ? "chart.restricted.open" : "chart.outside-team.open", resourceType: "Patient", resourceId: patientId, patientId, detail: `Reason given: ${reason}` });
  await db.chartAccessGrant.create({ data: { patientId, userId: actor.id, reason, expiresAt: new Date(Date.now() + GRANT_HOURS * 3600_000) } });
}

/**
 * The patient's own physician, who is on the care team for as long as they are recorded. The desk sets it, or a clinician for a colleague:
 * where the clinic uses care-team access, only a clinician on the team changes it, and nobody names themself.
 */
export async function setOwnPhysician(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "patients:write");
  // checked here too, not only in the action: in this function an object in the id's place would mean every record
  patientId = textId.parse(patientId);
  const { practitionerId } = z.object({ practitionerId: z.string().max(40).default("") }).parse(raw);
  // the desk reads no chart and cannot give a reason; on a restricted record it still keeps this registration detail, which opens nothing there by itself
  if (can(actor, "clinical:read")) await assertChartAccess(actor, patientId);
  if (teamOnly(actor)) {
    if (!(await onTeams(actor, [patientId])).has(patientId)) throw new AppError("Only a person on this patient's care team, or the front desk, can change the patient's own physician.", 403);
    if (practitionerId && practitionerId === actor.practitionerId) throw new AppError("You cannot name yourself as a patient's own physician. Ask a colleague on the care team, or the front desk.", 400);
  }
  const chosen = practitionerId ? await db.practitioner.findFirst({ where: { id: practitionerId, active: true }, select: { id: true, prefix: true, firstName: true, lastName: true } }) : null;
  if (practitionerId && !chosen) throw new AppError("Choose a clinician from the list.", 400);
  const { count } = await db.patient.updateMany({ where: { id: patientId, deletedAt: null }, data: { primaryPhysicianId: chosen?.id ?? null } });
  if (!count) throw notFound("Patient not found.");
  await audit(actor, { type: "update", action: "patient.own-physician.set", resourceType: "Patient", resourceId: patientId, patientId, detail: chosen ? `Own physician: ${[chosen.prefix, chosen.firstName, chosen.lastName].filter(Boolean).join(" ")}` : "Own physician: none recorded" });
}

const CLINICAL_ROLES = ["PHYSICIAN", "NURSE", "MEDICAL_ASSISTANT"] as const;

/** The care team as the chart shows it: the names added by hand, why the reader is on it, and who could be added. Null when the clinic does not use care-team access. */
export async function careTeam(actor: Actor, patientId: string) {
  authorize(actor, "clinical:read");
  mustBeIds(patientId);
  if (!env().CARE_TEAM_ACCESS) return null;
  await assertChartAccess(actor, patientId);
  const members = await db.careTeamMember.findMany({ where: { patientId }, orderBy: { addedAt: "asc" }, select: { id: true, userId: true, addedByName: true, addedAt: true, user: { select: { name: true, role: true, isActive: true } } } });
  const mine = (await onTeams(actor, [patientId])).get(patientId) ?? null, manage = !!mine && can(actor, "careteam:manage");
  const staff = manage
    ? await db.user.findMany({ where: { isActive: true, role: { in: [...CLINICAL_ROLES] }, id: { notIn: members.map((m) => m.userId) } }, orderBy: { name: "asc" }, select: { id: true, name: true, role: true }, take: 300 })
    : [];
  return { members, staff, mine, manage };
}

/** The names on a team are changed by a physician or nurse who is on it. A reason opens the record for a few hours; it does not hand out the team. */
async function assertOnTeam(actor: Actor, patientId: string) {
  authorize(actor, "careteam:manage");
  if (!env().CARE_TEAM_ACCESS) throw notFound("This clinic does not use care-team access.");
  await assertChartAccess(actor, patientId);
  if (!(await onTeams(actor, [patientId])).has(patientId)) throw new AppError("Only a person on this patient's care team can change who is named on it. Ask one of them, or have the front desk book the patient's visit with you.", 403);
}

/** Name a person on the care team. They then open this chart without stating a reason; the patient sees that they were added, and by whom. */
export async function addToCareTeam(actor: Actor, patientId: string, raw: unknown) {
  mustBeIds(patientId);
  await assertOnTeam(actor, patientId);
  const { userId } = z.object({ userId: z.string().min(1, "Choose a person") }).parse(raw);
  // being on the team for a day (a visit today, a stay on the ward) is not turned into being on it for good by one's own hand
  if (userId === actor.id) throw new AppError("You cannot name yourself on a care team. Ask a colleague who is on it.", 400);
  if (!(await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { id: true } }))) throw notFound("Patient not found.");
  const person = await db.user.findFirst({ where: { id: userId, isActive: true, role: { in: [...CLINICAL_ROLES] } }, select: { name: true, role: true } });
  if (!person) throw new AppError("Choose a physician, a nurse or a medical assistant with an open account.", 400);
  const { count } = await db.careTeamMember.createMany({ data: [{ patientId, userId, addedById: actor.id, addedByName: actor.name }], skipDuplicates: true });
  if (!count) throw new AppError(`${person.name} is already named on this care team.`, 409);
  await audit(actor, { type: "update", action: "careteam.add", resourceType: "Patient", resourceId: patientId, patientId, detail: `Added ${person.name} (${person.role})` });
}

export async function removeFromCareTeam(actor: Actor, patientId: string, memberId: string) {
  mustBeIds(patientId, memberId);
  await assertOnTeam(actor, patientId);
  const member = await db.careTeamMember.findFirst({ where: { id: z.string().parse(memberId), patientId }, select: { id: true, user: { select: { name: true } } } });
  if (!member) throw notFound("That name is no longer on the care team.");
  await db.careTeamMember.deleteMany({ where: { id: member.id } });
  await audit(actor, { type: "update", action: "careteam.remove", resourceType: "Patient", resourceId: patientId, patientId, detail: `Removed ${member.user.name}` });
}

export async function setRestricted(actor: Actor, patientId: string, restricted: boolean) {
  authorize(actor, "patients:restrict");
  // checked here too, not only in the action: in this function an object in the id's place would mean every record
  [patientId, restricted] = [textId.parse(patientId), z.boolean().parse(restricted)];
  if (!restricted) await assertChartAccess(actor, patientId); // lifting it needs a stated reason too, or lifting would be the way round it
  const { count } = await db.patient.updateMany({ where: { id: patientId, deletedAt: null }, data: { restricted } });
  if (!count) throw notFound("Patient not found.");
  if (!restricted) await db.chartAccessGrant.deleteMany({ where: { patientId } });
  await audit(actor, { type: "update", action: restricted ? "chart.restrict" : "chart.unrestrict", resourceType: "Patient", resourceId: patientId, patientId });
}
