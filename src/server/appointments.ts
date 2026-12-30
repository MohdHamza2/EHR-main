import { z } from "zod";
import { canStep, VISIT_WORDS } from "@/lib/visit-status";
import { afterDeath } from "@/lib/death";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, can, ownPatientId, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { MESSAGE_CHANNELS, mobileDigits } from "@/lib/patient-messages";
import { closedRecords, NOT_SHOWN } from "./access";
import { mustBeIds } from "@/lib/bound";

const MIN = 60_000;
const LIVE = ["REQUESTED", "BOOKED", "ARRIVED"] as const;
export const PRIMARY_PHONE = { where: { system: "PHONE" as const }, orderBy: { isPrimary: "desc" as const }, take: 1, select: { value: true } };
export const AGREED = { replacedAt: null, granted: true }; // a patient's current yes to messages on a channel

// shortcut: date + time are read in the server's time zone, set TZ to the clinic's zone. Upgrade to per-clinic zones when one deployment serves more than one.
const when = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), time: z.string().regex(/^\d{2}:\d{2}$/) });
const bookingInput = when.extend({
  patientId: z.string().min(1),
  practitionerId: z.string().min(1, "Choose a clinician"),
  durationMin: z.coerce.number().int().min(5).max(240).default(15),
  reason: z.string().trim().min(2, "Enter a reason for the visit").max(200),
  type: z.enum(["IN_PERSON", "TELEHEALTH"]).default("IN_PERSON"),
});

export const dayBounds = (day: string) => {
  const from = new Date(`${day}T00:00:00`);
  if (Number.isNaN(from.getTime())) throw new AppError("Invalid date.", 400);
  return { from, to: new Date(from.getTime() + 24 * 60 * MIN) };
};

/**
 * The reason for a visit is clinical: a clinician who may not open the chart without a reason does not read it off the schedule.
 * The desk, which books the visit and wrote the reason down, still sees it.
 */
async function veilReasons<T extends { patientId: string; reason: string; reminders?: { note: string | null }[] }>(actor: Actor, rows: T[]): Promise<T[]> {
  if (!can(actor, "clinical:read")) return rows;
  const closed = await closedRecords(actor, rows.map((r) => r.patientId));
  // the note on a reminder call is free text too ("says the pain is worse")
  return rows.map((r) => (closed.has(r.patientId) ? { ...r, reason: NOT_SHOWN, ...(r.reminders ? { reminders: r.reminders.map((x) => ({ ...x, note: null })) } : {}) } : r));
}

export async function listAppointments(actor: Actor, day: string) {
  authorize(actor, "schedule:read");
  const { from, to } = dayBounds(day);
  await audit(actor, { type: "read", action: "schedule.view", resourceType: "Appointment", detail: day });
  return veilReasons(actor, await db.appointment.findMany({
    where: { start: { gte: from, lt: to }, patient: { deletedAt: null } },
    orderBy: { start: "asc" },
    include: {
      patient: { select: { id: true, firstName: true, lastName: true, mrn: true, preferredLanguage: true, noReminders: true, deceasedBoolean: true, dateOfDeath: true, telecoms: PRIMARY_PHONE, messageConsents: { where: { replacedAt: null }, select: { channel: true, granted: true, number: true } } } },
      practitioner: { select: { id: true, firstName: true, lastName: true, prefix: true } },
      reminders: { orderBy: { at: "asc" }, select: { outcome: true, note: true, byName: true, at: true } },
    },
  }));
}

// ─── Reminders ────────────────────────────────────────────────────────────────
// shortcut: a person telephones, or sends a message from the clinic's own phone, and records it; nothing is sent by this system until the clinic has a messaging provider (ROADMAP)
export const REMINDER_OUTCOMES = { REACHED: "Spoke to the patient or family", MESSAGE_LEFT: "Left a message", NO_ANSWER: "No answer", SMS: "Sent an SMS", WHATSAPP: "Sent a WhatsApp message" } as const;
export const CALL_OUTCOMES = ["REACHED", "MESSAGE_LEFT", "NO_ANSWER"] as const;
export const REMINDED: readonly string[] = ["REACHED", "SMS", "WHATSAPP"]; // nothing more to do for the appointment
// to be reminded: booked, not yet reminded, and either a number to call for a patient who has not asked to be left alone, or an agreement to messages
const remindable = { status: "BOOKED" as const, reminders: { none: { outcome: { in: [...REMINDED] } } }, patient: { deletedAt: null, deceasedBoolean: false, OR: [{ noReminders: false, telecoms: { some: { system: "PHONE" as const } } }, { messageConsents: { some: AGREED } }] } };

/** How many of tomorrow's booked appointments still need a reminder. */
export async function remindersDue(actor: Actor) {
  authorize(actor, "schedule:read");
  const day = new Date(Date.now() + 24 * 60 * MIN).toLocaleDateString("en-CA");
  const { from, to } = dayBounds(day);
  return { day, count: await db.appointment.count({ where: { ...remindable, start: { gte: from, lt: to } } }) };
}

export const reminderInput = z.object({ outcome: z.enum(["REACHED", "MESSAGE_LEFT", "NO_ANSWER", "SMS", "WHATSAPP"]), note: z.string().trim().max(200).optional().transform((v) => v || undefined) });

/** Record one reminder for a booked appointment that has not started. A patient who asked not to be called is not called, and a message goes only to a number the patient agreed to. */
export async function recordReminder(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "schedule:write");
  mustBeIds(id);
  const i = reminderInput.parse(raw);
  const { r, patientId } = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Appointment" WHERE id = ${id} FOR UPDATE`; // two desks recording the same call take turns
    const a = await tx.appointment.findFirst({ where: { id, patient: { deletedAt: null } }, select: { patientId: true, status: true, start: true, patient: { select: { noReminders: true, deceasedBoolean: true, telecoms: PRIMARY_PHONE, messageConsents: { where: AGREED, select: { id: true, channel: true, number: true } } } }, reminders: { where: { outcome: { in: [...REMINDED] } }, take: 1, select: { id: true } } } });
    if (!a) throw notFound("Appointment not found.");
    if (a.status !== "BOOKED" || a.start.getTime() < Date.now()) throw new AppError("A reminder is recorded only for a booked appointment that has not started yet.", 409);
    if (a.patient.deceasedBoolean) throw new AppError("This patient has died, so no reminder is recorded.", 409);
    const byMessage = i.outcome === "SMS" || i.outcome === "WHATSAPP", mobile = mobileDigits(a.patient.telecoms[0]?.value);
    const consent = byMessage && mobile ? a.patient.messageConsents.find((c) => c.channel === i.outcome && c.number === mobile) : undefined;
    if (byMessage && !consent) throw new AppError(`This patient has not agreed to ${MESSAGE_CHANNELS[i.outcome as keyof typeof MESSAGE_CHANNELS]} reminders at the mobile number on the record.`, 409);
    if (!byMessage && a.patient.noReminders) throw new AppError("This patient asked not to be telephoned about appointments.", 409);
    if (a.reminders.length) throw new AppError("This patient has already been reminded of this appointment.", 409);
    return { r: await tx.appointmentReminder.create({ data: { appointmentId: id, outcome: i.outcome, note: i.note, consentId: consent?.id, byId: actor.id, byName: actor.name } }), patientId: a.patientId };
  });
  await audit(actor, { type: "create", action: "appointment.reminder", resourceType: "Appointment", resourceId: id, patientId, detail: i.outcome.toLowerCase().replace("_", " ") }); // the outcome only: the note stays on the schedule
  return r;
}

/** Requests from the portal that nobody has given a slot yet. */
export async function pendingRequests(actor: Actor) {
  authorize(actor, "schedule:read");
  await audit(actor, { type: "read", action: "schedule.requests.view", resourceType: "Appointment" });
  return veilReasons(actor, await db.appointment.findMany({ where: { status: "REQUESTED", patient: { deletedAt: null } }, orderBy: { createdAt: "asc" }, take: 50, include: { patient: { select: { id: true, firstName: true, lastName: true, mrn: true } } } }));
}

export async function listPractitioners(actor: Actor) {
  authorize(actor, "schedule:read");
  return db.practitioner.findMany({ where: { active: true }, orderBy: { lastName: "asc" }, select: { id: true, firstName: true, lastName: true, prefix: true, specialty: true } });
}

async function assertFree(practitionerId: string, start: Date, durationMin: number, ignoreId?: string, client: Prisma.TransactionClient = db) {
  const end = start.getTime() + durationMin * MIN;
  const nearby = await client.appointment.findMany({
    where: { practitionerId, status: { in: [...LIVE] }, id: ignoreId ? { not: ignoreId } : undefined, start: { gte: new Date(start.getTime() - 240 * MIN), lt: new Date(end) } },
    select: { start: true, durationMin: true },
  });
  if (nearby.some((a) => a.start.getTime() + a.durationMin * MIN > start.getTime()))
    throw new AppError("That clinician already has an appointment at this time.", 409);
}

const DIED = "This patient is recorded as having died, so a visit cannot be booked. If that is wrong, ask for a correction on the patient's record.";
const NOT_ATTENDED = "This patient is recorded as having died before the day of this visit, so it cannot be marked as attended. Cancel the visit, or if the record is wrong ask for a correction on the patient's record.";
/** Book, confirm or put back a visit in turn with a death being confirmed: the visit is either refused here or cancelled there, never neither. */
const alive = <T>(patientId: string, change: (tx: Prisma.TransactionClient) => Promise<T>, refusal = DIED, refuses: (died: Date) => boolean = () => true) =>
  db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${patientId} FOR UPDATE`;
    const p = await tx.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { dateOfDeath: true } });
    if (!p) throw notFound("Patient not found.");
    if (p.dateOfDeath && refuses(p.dateOfDeath)) throw new AppError(refusal, 409);
    return change(tx);
  });

export async function bookAppointment(actor: Actor, raw: unknown) {
  authorize(actor, "schedule:write");
  const i = bookingInput.parse(raw);
  const start = new Date(`${i.date}T${i.time}:00`);
  const a = await alive(i.patientId, async (tx) => {
    await assertFree(i.practitionerId, start, i.durationMin, undefined, tx);
    return tx.appointment.create({ data: { patientId: i.patientId, practitionerId: i.practitionerId, start, durationMin: i.durationMin, reason: i.reason, type: i.type, createdById: actor.id } });
  });
  await audit(actor, { type: "create", action: "appointment.book", resourceType: "Appointment", resourceId: a.id, patientId: i.patientId });
  return a;
}

/** Give a portal request a clinician and a time. */
export async function confirmRequest(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "schedule:write");
  mustBeIds(id);
  const i = when.extend({ practitionerId: z.string().min(1, "Choose a clinician") }).parse(raw);
  const a = await db.appointment.findUnique({ where: { id } });
  if (!a || a.status !== "REQUESTED") throw notFound("Request not found.");
  const start = new Date(`${i.date}T${i.time}:00`);
  await alive(a.patientId, async (tx) => {
    await assertFree(i.practitionerId, start, a.durationMin, id, tx);
    // still a request: a death confirmed a moment ago has cancelled it
    // booked by whoever confirms it: for care-team access a visit counts as a tie only when someone else booked it
    const { count } = await tx.appointment.updateMany({ where: { id, status: "REQUESTED" }, data: { start, practitionerId: i.practitionerId, status: "BOOKED", createdById: actor.id } });
    if (!count) throw notFound("Request not found.");
  });
  await audit(actor, { type: "update", action: "appointment.confirm", resourceType: "Appointment", resourceId: id, patientId: a.patientId });
}

const statusInput = z.enum(["BOOKED", "ARRIVED", "FULFILLED", "CANCELLED", "NOSHOW"]);

export async function setAppointmentStatus(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "schedule:write");
  mustBeIds(id);
  const status = statusInput.parse(raw);
  const now = await db.appointment.findUnique({ where: { id }, select: { patientId: true, status: true, practitionerId: true, start: true, durationMin: true } });
  if (!now) throw notFound("Appointment not found.");
  if (now.status === status) return; // a second click on the same button
  if (!canStep(now.status, status)) throw new AppError(`This visit is ${VISIT_WORDS[now.status]}, so it cannot be changed to ${VISIT_WORDS[status]}.`, 409);
  const clinician = now.practitionerId;
  if (status === "BOOKED" && !clinician) throw new AppError("This was a request that was never given a clinician and a time, so it cannot be booked again. Book a new visit instead.", 409);
  const change = async (client: Prisma.TransactionClient) => {
    // a cancelled or missed slot may have been given to someone else since
    if (status === "BOOKED" && now.status !== "ARRIVED") await assertFree(clinician!, now.start, now.durationMin, id, client);
    // only from the status this was decided on: a death confirmed a moment ago has cancelled the visit
    // a cancelled visit put back is booked afresh, by whoever puts it back (see confirmRequest)
    const { count } = await client.appointment.updateMany({ where: { id, status: now.status }, data: { status, ...(now.status === "CANCELLED" ? { createdById: actor.id } : {}) } });
    if (!count) throw new AppError("This appointment was changed a moment ago. Reload the schedule and try again.", 409);
  };
  // a cancelled visit is not put back, to any status, once the record shows a death; a visit held before the death can still be marked as it went,
  // but one on a later day was not attended (by the day: a visit's time is when it was booked for, not when the patient came)
  await (status === "BOOKED" || now.status === "CANCELLED" ? alive(now.patientId, change)
    : status === "ARRIVED" || status === "FULFILLED" ? alive(now.patientId, change, NOT_ATTENDED, (died) => afterDeath(now.start, died, false))
    : change(db));
  await audit(actor, { type: "update", action: `appointment.${status.toLowerCase()}`, resourceType: "Appointment", resourceId: id, patientId: now.patientId });
}

// ─── Patient portal ───────────────────────────────────────────────────────────
const requestInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"),
  reason: z.string().trim().min(2, "Tell us the reason for the visit").max(200),
  type: z.enum(["IN_PERSON", "TELEHEALTH"]).default("IN_PERSON"),
});

export async function requestAppointment(actor: Actor, raw: unknown) {
  const patientId = ownPatientId(actor);
  const i = requestInput.parse(raw);
  const start = new Date(`${i.date}T09:00:00`); // preferred day; staff set the real time on confirmation
  if (start.getTime() < Date.now() - 24 * 60 * MIN) throw new AppError("Choose a date in the future.", 400);
  const a = await alive(patientId, async (tx) => {
    if ((await tx.appointment.count({ where: { patientId, status: "REQUESTED" } })) >= 3) throw new AppError("You already have 3 requests waiting. The clinic will contact you soon.", 429);
    return tx.appointment.create({ data: { patientId, start, reason: i.reason, type: i.type, status: "REQUESTED", createdById: actor.id } });
  }, "Appointments cannot be requested on this account. Please contact the clinic.");
  await audit(actor, { type: "create", action: "portal.appointment.request", resourceType: "Appointment", resourceId: a.id, patientId });
}

export async function cancelOwnAppointment(actor: Actor, id: string) {
  mustBeIds(id);
  const patientId = ownPatientId(actor);
  const { count } = await db.appointment.updateMany({ where: { id, patientId, status: { in: ["REQUESTED", "BOOKED"] } }, data: { status: "CANCELLED" } });
  if (!count) throw notFound("Appointment not found.");
  await audit(actor, { type: "update", action: "portal.appointment.cancel", resourceType: "Appointment", resourceId: id, patientId });
}
