// Operating theatre lists: which operation is in which theatre and when, and the three safety pauses of each one.
// Every function takes the acting user, checks the permission first and writes an audit entry.
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { audit, WITH_AUDIT } from "@/lib/audit";
import { authorize, can, ownPatientId, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { dayOf } from "@/lib/death";
import { CALL_OUTCOMES, PRIMARY_PHONE } from "./appointments";
import { ANAESTHESIA, PREP_AHEAD_DAYS, callHelps, standingSince, prepNeeds, type PrepNeed, canCancel, canPrepare, openedBy, openingsSeen, paperOld, plannedAs, preparationStale, stampPast, canCount, canImplant, canMove, COUNT_KEYS, COUNT_KINDS, countState, countWords, implantExpired, canNameAnaesthetist, canNote, canRecord, canSignRecord, dayRange, endOf, stampAfter, nextStep, noteReady, noteState, overlaps, recordReady, recordState, SIDES, STEPS, STEP_KEYS, type Anaesthesia, type Side } from "@/lib/theatre";
import { gtinValid, looksLikeBarcode } from "@/lib/udi";
import { assertChartAccess, closedRecords, NOT_SHOWN } from "./access";
import { mustBeFlags, mustBeIds } from "@/lib/bound";

const HOUR = 3_600_000;
const MAX_MINUTES = 720;
const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const clock = (d: Date) => d.toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const unique = (e: { code?: string; meta?: { target?: unknown } }, column: string) => e.code === "P2002" && String(e.meta?.target ?? "").includes(column);

// ─── Theatres (set-up; no patient data) ───────────────────────────────────────
export async function createTheatre(actor: Actor, raw: unknown) {
  authorize(actor, "wards:manage");
  const { name } = z.object({ name: z.string().trim().min(2, "Name the theatre").max(60) }).parse(raw);
  const row = await db.theatre.create({ data: { name } }).catch((e) => {
    if (unique(e, "name")) throw new AppError("A theatre with that name already exists.", 409);
    throw e;
  });
  await audit(actor, { type: "create", action: "theatre.create", resourceType: "Theatre", resourceId: row.id, detail: name });
}

// an operation still to come; one of a patient whose record was archived holds nothing
const TO_COME = { status: { in: ["BOOKED", "IN_THEATRE"] }, patient: { deletedAt: null } };

/** Take a theatre out of use, or bring it back. One with an operation still to come is not closed: move or cancel those first. */
export async function setTheatreActive(actor: Actor, id: string, active: boolean) {
  authorize(actor, "wards:manage");
  mustBeIds(id); mustBeFlags(active);
  await db.$transaction(async (tx) => {
    const [held] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Theatre" WHERE id = ${id} FOR UPDATE`; // in turn with a booking being made in it
    if (!held) throw notFound("Theatre not found.");
    if (!active && (await tx.operation.count({ where: { theatreId: id, ...TO_COME } }))) throw new AppError("This theatre has operations still to come. Move or cancel them first.", 409);
    await tx.theatre.update({ where: { id }, data: { isActive: active } });
  });
  await audit(actor, { type: "update", action: active ? "theatre.reopen" : "theatre.close", resourceType: "Theatre", resourceId: id });
}

/** The theatres, for the set-up screen (with how many operations are still to come: a number, no names) and for the booking form. */
export async function theatres(actor: Actor) {
  if (!can(actor, "wards:manage")) authorize(actor, "theatre:read");
  const rows = await db.theatre.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, isActive: true, _count: { select: { operations: { where: TO_COME } } } } });
  return rows.map((t) => ({ id: t.id, name: t.name, isActive: t.isActive, toCome: t._count.operations }));
}

// ─── Booking ─────────────────────────────────────────────────────────────────
const slot = {
  theatreId: z.string().min(1, "Choose the theatre"),
  start: z.coerce.date({ message: "Give the day and time" }),
  minutes: z.coerce.number().int("Whole minutes").min(10, "At least 10 minutes").max(MAX_MINUTES, "At most 12 hours: check the number"),
};
const bookInput = z.object({
  ...slot,
  procedure: z.string().trim().min(3, "Name the operation").max(200),
  side: z.enum(Object.keys(SIDES) as [Side, ...Side[]], { message: "Choose the side" }),
  anaesthesia: z.enum(Object.keys(ANAESTHESIA) as [Anaesthesia, ...Anaesthesia[]], { message: "Choose the anaesthesia" }),
  surgeonId: z.string().min(1, "Choose the surgeon"),
  anaesthetistId: optional(60), // named now, or later from the theatre list
  note: optional(500),
});

/** A time on the list: from today on, and within a year. An emergency is booked for now and done at once. */
function assertTime(start: Date, now = new Date()) {
  if (start < dayRange(undefined, now).from) throw new AppError("That time is before today. The list is for operations still to be done.", 400);
  if (start.getTime() > now.getTime() + 366 * 24 * HOUR) throw new AppError("That is more than a year away: check the date.", 400);
}

type Want = { theatreId: string; patientId: string; surgeonId: string; anaesthetistId?: string | null; start: Date; minutes: number };
/** Another operation that has this person, as surgeon or as anaesthetist, at an overlapping time. One that finished early has given its time back. */
async function elsewhere(tx: Prisma.TransactionClient, personId: string, want: { start: Date; minutes: number }, except: string | null) {
  const near = await tx.operation.findMany({
    where: { id: except ? { not: except } : undefined, status: { not: "CANCELLED" }, start: { lt: endOf(want), gt: new Date(want.start.getTime() - MAX_MINUTES * 60_000) }, OR: [{ surgeonId: personId }, { anaesthetistId: personId }], patient: { deletedAt: null } },
    select: { start: true, minutes: true, signOutAt: true },
  });
  return near.find((o) => overlaps(o, want) && !(o.signOutAt && o.signOutAt <= want.start));
}
const until = (o: { start: Date; minutes: number }) => `until ${endOf(o).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}`;
/**
 * Refuse a time that is taken: the theatre, the patient, the surgeon or the anaesthetist cannot be in two operations at once.
 * The patient and the theatre are held while this is checked and written, so two bookings for the same theatre or the same patient go in turn.
 */
async function reserve<T>(want: Want, except: string | null, write: (tx: Prisma.TransactionClient, theatreName: string) => Promise<T>) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${want.patientId} FOR UPDATE`; // in turn with a death being confirmed, as for a visit
    const p = await tx.patient.findFirst({ where: { id: want.patientId, deletedAt: null }, select: { dateOfDeath: true } });
    if (!p) throw notFound("Patient not found.");
    if (p.dateOfDeath) throw new AppError("This patient is recorded as having died, so an operation cannot be booked. If that is wrong, ask for a correction on the patient's record.", 409);
    const [theatre] = await tx.$queryRaw<{ name: string }[]>`SELECT name FROM "Theatre" WHERE id = ${want.theatreId} AND "isActive" FOR UPDATE`;
    if (!theatre) throw new AppError("That theatre is not in use. Choose another.", 409);
    const near = await tx.operation.findMany({
      where: { id: except ? { not: except } : undefined, status: { not: "CANCELLED" }, start: { lt: endOf(want), gt: new Date(want.start.getTime() - MAX_MINUTES * 60_000) }, OR: [{ theatreId: want.theatreId }, { patientId: want.patientId }], patient: { deletedAt: null } },
      select: { theatreId: true, patientId: true, start: true, minutes: true, signOutAt: true },
    });
    // an operation that finished early has given its time back: the patient can return to theatre, and the theatre and the surgeon take the next case
    const clash = near.filter((o) => overlaps(o, want) && !(o.signOutAt && o.signOutAt <= want.start));
    const room = clash.find((o) => o.theatreId === want.theatreId), same = clash.find((o) => o.patientId === want.patientId);
    if (same) throw new AppError(`This patient already has an operation booked at that time (${until(same)}).`, 409);
    if (room) throw new AppError(`${theatre.name} is taken at that time (${until(room)}). Choose a later time or another theatre.`, 409);
    // shortcut: the surgeon and the anaesthetist are not held, so two bookings for one of them in two theatres made in the same instant can both pass; hold their account rows when lists are booked by many hands at once
    // a move keeps the anaesthetist the operation has now, read here, after the patient is held, so a move and a naming go in turn
    const gasId = except ? (await tx.operation.findUnique({ where: { id: except }, select: { anaesthetistId: true } }))?.anaesthetistId : want.anaesthetistId;
    const hands = await elsewhere(tx, want.surgeonId, want, except), gas = gasId ? await elsewhere(tx, gasId, want, except) : undefined;
    if (hands) throw new AppError(`The surgeon is in another operation at that time (${until(hands)}).`, 409);
    if (gas) throw new AppError(`The anaesthetist is in another operation at that time (${until(gas)}).`, 409);
    return write(tx, theatre.name);
  });
}

async function physician(id: string, as: "surgeon" | "anaesthetist") {
  const u = await db.user.findFirst({ where: { id, role: "PHYSICIAN", isActive: true }, select: { id: true, name: true } });
  if (!u) throw new AppError(`Choose a physician with an open account as the ${as}.`, 400);
  return u;
}

/** The physicians an operation can be booked for, as surgeon or as anaesthetist. */
export async function surgeonChoices(actor: Actor) {
  authorize(actor, "theatre:manage");
  return db.user.findMany({ where: { role: "PHYSICIAN", isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } });
}

/** Put an operation on a theatre list. Booked from the patient's chart, by someone who may open it. */
export async function bookOperation(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "theatre:manage");
  mustBeIds(patientId);
  const i = bookInput.parse(raw);
  await assertChartAccess(actor, patientId);
  assertTime(i.start);
  const who = await physician(i.surgeonId, "surgeon"), gas = i.anaesthetistId ? await physician(i.anaesthetistId, "anaesthetist") : null;
  const { row, theatre } = await reserve({ ...i, patientId, anaesthetistId: gas?.id }, null, async (tx, theatre) => ({
    theatre,
    row: await tx.operation.create({ data: { patientId, theatreId: i.theatreId, procedure: i.procedure, side: i.side, anaesthesia: i.anaesthesia, surgeonId: who.id, surgeonName: who.name, anaesthetistId: gas?.id, anaesthetistName: gas?.name, anaesthetistById: gas ? actor.id : null, start: i.start, minutes: i.minutes, note: i.note, bookedById: actor.id, bookedByName: actor.name } }),
  }));
  await audit(actor, { type: "create", action: "theatre.operation.book", resourceType: "Operation", resourceId: row.id, patientId, detail: `${theatre}, ${clock(i.start)}${gas ? `, anaesthetist ${gas.name}` : ""}` });
  return row;
}

/** Nobody has said the patient has the words as they stand. */
const UNREAD = { preparationReadAt: null, preparationReadByName: null, preparationReadById: null };
const OP = { preparationUnsetAt: true, preparationPriorAt: true, preparationPriorHanded: true, id: true, patientId: true, theatreId: true, surgeonId: true, anaesthetistId: true, anaesthetistById: true, start: true, minutes: true, status: true, signInAt: true, timeOutAt: true, signOutAt: true, preparation: true, preparationAt: true, preparationByName: true, preparationFor: true, preparationTheatreId: true, preparationPrintedAt: true, preparationHanded: true, preparationOpenedBy: true } as const;
/** The operation, after the check that this person may open the patient's chart. Every change below starts with it. */
async function operationOf(actor: Actor, id: string) {
  const op = await db.operation.findFirst({ where: { id: z.string().parse(id), patient: { deletedAt: null } }, select: OP });
  if (!op) throw notFound("Operation not found.");
  await assertChartAccess(actor, op.patientId);
  return op;
}

/** Move an operation that has not started to another time or theatre. */
export async function moveOperation(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "theatre:manage");
  mustBeIds(id);
  const i = z.object(slot).parse(raw);
  const op = await operationOf(actor, id);
  if (!canMove(op)) throw new AppError("Only an operation that has not started can be moved.", 409);
  assertTime(i.start);
  const theatre = await reserve({ ...i, patientId: op.patientId, surgeonId: op.surgeonId }, op.id, async (tx, theatre) => {
    const { count } = await tx.operation.updateMany({ where: { id: op.id, status: "BOOKED" }, data: { theatreId: i.theatreId, start: i.start, minutes: i.minutes, ...((i.start.getTime() !== op.start.getTime() || i.theatreId !== op.theatreId) && { ...UNREAD, preparationUnsetAt: stampPast(standingSince(op)) }) } }); // read for the plan before this one; a change of length alone is not a new plan for the patient
    if (!count) throw new AppError("This operation changed while you were working. Reload and try again.", 409);
    return theatre;
  });
  await audit(actor, { type: "update", action: "theatre.operation.move", resourceType: "Operation", resourceId: op.id, patientId: op.patientId, detail: `${theatre}, ${clock(i.start)} (was ${clock(op.start)})` });
}

/**
 * Name the anaesthetist of an operation, change them, or clear the name. Possible while the operation is booked or under way.
 * The one named is reminded of an anaesthetic record still owed and, where care-team access is on, is on the patient's team, unless they named themself.
 */
export async function setAnaesthetist(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "theatre:manage");
  mustBeIds(id);
  const { anaesthetistId } = z.object({ anaesthetistId: optional(60) }).parse(raw);
  const op = await operationOf(actor, id);
  if (!canNameAnaesthetist(op)) throw new AppError("The anaesthetist is named while the operation is booked or under way.", 409);
  // The same name again changes nothing, and who named them stays as it was.
  // The one case that is a change: a colleague saving the name of someone who had named themself, which makes it a colleague's naming.
  const confirms = !!op.anaesthetistId && op.anaesthetistById === op.anaesthetistId && actor.id !== op.anaesthetistId;
  if ((anaesthetistId ?? null) === op.anaesthetistId && !confirms) return;
  const gas = anaesthetistId ? await physician(anaesthetistId, "anaesthetist") : null;
  const was = await db.$transaction(async (tx) => {
    // In turn with a move or the sign in of this operation, which hold the patient too. NO KEY: the first save of a note or record
    // holds the operation and then needs the patient for its foreign key, so a full lock here could leave the two waiting on each other.
    await tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${op.patientId} FOR NO KEY UPDATE`;
    const now = await tx.operation.findUniqueOrThrow({ where: { id: op.id }, select: { status: true, start: true, minutes: true, signInAt: true, anaesthetistName: true } });
    if (!canNameAnaesthetist(now)) throw new AppError("This operation changed while you were working. Reload and try again.", 409);
    // shortcut: as for the surgeon, the person is not held, so the same person named on two operations in the same instant can pass twice
    if (gas && now.signInAt) {
      // under way: the planned hour no longer says where people are, so the question is who is in theatre now
      // shortcut: someone free now but booked into an operation that starts before this one ends passes, and the sign in checks the patient, not the people; check the people at the sign in when a clinic runs theatres side by side
      if (await tx.operation.count({ where: { id: { not: op.id }, status: "IN_THEATRE", OR: [{ surgeonId: gas.id }, { anaesthetistId: gas.id }], patient: { deletedAt: null } } })) throw new AppError(`${gas.name} is in another operation that is under way.`, 409);
    } else if (gas) {
      const busy = await elsewhere(tx, gas.id, now, op.id);
      if (busy) throw new AppError(`${gas.name} is in another operation at that time (${until(busy)}).`, 409);
    }
    const { count } = await tx.operation.updateMany({ where: { id: op.id, status: { in: ["BOOKED", "IN_THEATRE"] } }, data: { anaesthetistId: gas?.id ?? null, anaesthetistName: gas?.name ?? null, anaesthetistById: gas ? actor.id : null } });
    if (!count) throw new AppError("This operation changed while you were working. Reload and try again.", 409); // signed out or called off in this instant: those do not hold the patient
    return now.anaesthetistName;
  });
  // who was named, and who before: the trail explains why each of them could open the chart
  await audit(actor, { type: "update", action: "theatre.operation.anaesthetist", resourceType: "Operation", resourceId: op.id, patientId: op.patientId, detail: gas && gas.id === op.anaesthetistId ? `${gas.name} (confirmed by a colleague; had named themself)` : `${gas?.name ?? "name cleared"} (was ${was ?? "not named"})` });
}

/** Call an operation off, with the reason. Possible until the first cut. */
export async function cancelOperation(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "theatre:manage");
  mustBeIds(id);
  const { reason, inError } = z.object({ reason: z.string().trim().min(5, "Say why the operation is called off").max(300), inError: z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean()) }).parse(raw);
  const op = await operationOf(actor, id);
  const mistake = inError && !op.signInAt; // after the sign in the patient was there: the portal shows no such cancellation, so the tick means nothing
  if (!canCancel(op)) throw new AppError(op.status === "IN_THEATRE" ? "The operation has started, so it is finished with the sign out. Write what happened in the notes." : "This operation is already finished or cancelled.", 409);
  await db.$transaction(async (tx) => {
    const { count } = await tx.operation.updateMany({ where: { id: op.id, OR: [{ status: "BOOKED" }, { status: "IN_THEATRE", timeOutAt: null }] }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelledByName: actor.name, cancelReason: reason, bookedInError: mistake } });
    if (!count) throw new AppError("This operation changed while you were working. Reload and try again.", 409);
    await audit(actor, { type: "update", action: "theatre.operation.cancel", resourceType: "Operation", resourceId: op.id, patientId: op.patientId, detail: mistake ? "booked by mistake" : undefined }, tx);
  }, WITH_AUDIT);
}

// control characters, zero-width spaces, letters that draw nothing, and the marks that force an order on screen (a time could read backwards); the joiners Indian scripts need and the plain direction marks are kept
const UNSEEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B\u2060\uFEFF\u202A-\u202E\u2066-\u2069\u115F\u1160\u3164\uFFA0]/g;
const prepInput = z.object({
  // every field is required: a call that leaves the words out is not a request to remove them
  preparation: z.string().max(4000).transform((v) => v.replace(/\r\n?/g, "\n").replace(UNSEEN, "").trim()).pipe(z.string().max(2000, "Keep the instructions under 2,000 characters").refine((v) => !v || /[\p{L}\p{N}]/u.test(v), "Write the instructions in words")),
  seen: z.string().max(40), // when the instructions this form was filled from were written; empty if there were none
  planned: z.string().max(80), // the planned start and theatre the page showed when the box was filled
});


/**
 * Write, change or clear what the patient is told to do before a booked operation: when to come, eating and drinking, medicines, what to bring.
 * These are the clinic's own words, shown to the patient on the portal exactly as written. No model drafts them and no rule is applied to them.
 * Saving the same words after a move says they hold for the new time, and only a page that showed the new time and theatre can say so.
 * Returns when the copy now held was written, which the form sends with its next save.
 */
export async function setPreparation(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "theatre:manage");
  mustBeIds(id);
  const { preparation, seen, planned } = prepInput.parse(raw);
  const op = await operationOf(actor, id);
  if (!canPrepare(op)) throw new AppError("Preparation instructions are written while the operation is still to come.", 409);
  // written for the time and theatre the writer was shown: a page opened before a move would otherwise vouch for a time nobody read them against
  if (plannedAs(op) !== planned) throw new AppError(`This operation was moved after you opened this page: it is now planned for ${clock(op.start)}. What you typed is still here: copy it, reload, and write it for the new time and place.`, 409);
  // the form sends the whole text, so one filled from an older copy would wipe what a colleague has written since
  if ((op.preparationAt?.toISOString() ?? "") !== seen) throw new AppError(`${op.preparationByName ?? "A colleague"} changed these instructions after you opened this page. What you typed is still here: copy it, then reload to see theirs.`, 409);
  const stale = preparationStale(op);
  if (preparation === (op.preparation ?? "") && !stale) return seen; // nothing to change
  const data = preparation ? { preparation, preparationAt: stampPast(op.preparationPrintedAt, stampPast(op.preparationAt).getTime()), preparationByName: actor.name, preparationFor: op.start, preparationTheatreId: op.theatreId, ...UNREAD } : { preparation: null, preparationAt: null, preparationByName: null, preparationFor: null, preparationTheatreId: null, preparationUnsetAt: stampPast(standingSince(op)), ...UNREAD }; // what the patient said they read is not these words
  // and only if nothing changed between that reading and this write
  const { count } = await db.operation.updateMany({ where: { id: op.id, status: "BOOKED", start: op.start, theatreId: op.theatreId, preparationAt: op.preparationAt, preparationPrintedAt: op.preparationPrintedAt }, data });
  if (!count) throw new AppError("This operation changed while you were working. Reload and try again.", 409);
  // what was done, never the words: they are on the operation, and the trail is read by people who may not open the chart
  await audit(actor, { type: op.preparation ? "update" : "create", action: "theatre.operation.preparation", resourceType: "Operation", resourceId: op.id, patientId: op.patientId, detail: !preparation ? "removed" : !op.preparation ? "written" : preparation === op.preparation ? "kept for the new time" : "changed" });
  return data.preparationAt?.toISOString() ?? "";
}

const stepInput = z.object({ step: z.enum(STEP_KEYS), confirmed: z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean()), counts: z.string().max(10).optional() });

/** Record one of the three pauses as made, by the person signed in, now. In order only, and only with the box ticked. */
export async function recordStep(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "theatre:manage");
  mustBeIds(id);
  const i = stepInput.parse(raw);
  if (!i.confirmed) throw new AppError("Tick the box to say this was done. If it was not, do it before going on.", 400);
  const op = await operationOf(actor, id);
  const due = nextStep(op);
  if (!due) throw new AppError("This operation is already finished or cancelled.", 409);
  if (due !== i.step) throw new AppError(`${STEPS[due].label} (${STEPS[due].when}) comes first.`, 409);
  const now = new Date(), by = actor.name;
  let off = "";
  const write = async (tx: Prisma.TransactionClient) => {
    if (i.step === "SIGN_OUT") {
      // held with the counts: a count is not written under a sign out that did not see it
      await tx.$queryRaw`SELECT id FROM "Operation" WHERE id = ${op.id} FOR UPDATE`;
      const counts = countState(await tx.operationCount.findMany({ where: { operationId: op.id }, select: TALLY }));
      if (counts.state === "OPEN") throw new AppError("Counts are being kept for this operation. Write down the closing count before the sign out.", 409);
      // the person signing out ticks a different sentence when the count does not agree: they must have been shown it
      if ((counts.state === "DIFFERS") !== (i.counts === "DIFFERS")) throw new AppError("The counts changed since this page was loaded. Reload, and read the sign out again.", 409);
      if (counts.state === "DIFFERS") off = ` (closing count does not agree: ${countWords(counts.differences)})`;
    }
    if (i.step !== "SIGN_IN") {
      // a patient who died after the sign in is not cut: the operation is cancelled. One who died on the table is still signed out.
      if (i.step === "TIME_OUT" && (await tx.patient.findUniqueOrThrow({ where: { id: op.patientId }, select: { dateOfDeath: true } })).dateOfDeath) throw new AppError("This patient is recorded as having died. Cancel the operation, or ask for a correction on the patient's record.", 409);
      const stamp = i.step === "TIME_OUT" ? { where: { timeOutAt: null }, data: { timeOutAt: now, timeOutByName: by } } : { where: { timeOutAt: { not: null }, signOutAt: null }, data: { signOutAt: now, signOutByName: by, status: "DONE" } };
      return (await tx.operation.updateMany({ where: { id: op.id, status: "IN_THEATRE", signInAt: { not: null }, ...stamp.where }, data: stamp.data })).count;
    }
    // the patient is held: a death being confirmed and a second theatre signing the same patient in go in turn with this
    await tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${op.patientId} FOR UPDATE`;
    if (dayOf(now) < dayOf(op.start)) throw new AppError(`This operation is booked for ${clock(op.start)}. Move it to today before signing the patient in.`, 409);
    const p = await tx.patient.findUniqueOrThrow({ where: { id: op.patientId }, select: { dateOfDeath: true } });
    if (p.dateOfDeath) throw new AppError("This patient is recorded as having died. Cancel the operation, or ask for a correction on the patient's record.", 409);
    if (await tx.operation.count({ where: { patientId: op.patientId, status: "IN_THEATRE", id: { not: op.id } } })) throw new AppError("This patient is already signed in for another operation. Finish or cancel that one first.", 409);
    return (await tx.operation.updateMany({ where: { id: op.id, status: "BOOKED", signInAt: null, start: op.start }, data: { signInAt: now, signInByName: by, status: "IN_THEATRE" } })).count;
  };
  await db.$transaction(async (tx) => {
    if (!(await write(tx))) throw new AppError("Someone recorded this a moment ago. Reload to see where the operation stands.", 409);
    await audit(actor, { type: "update", action: "theatre.operation.step", resourceType: "Operation", resourceId: op.id, patientId: op.patientId, detail: STEPS[i.step].label + off }, tx);
  }, WITH_AUDIT);
}

// ─── Counts ──────────────────────────────────────────────────────────────────
const TALLY = { kind: true, swabs: true, sharps: true, instruments: true, at: true, voidedAt: true } as const;
const COUNT = { id: true, ...TALLY, withName: true, note: true, byName: true, voidedByName: true, voidReason: true } as const;
const whole = z.string().trim().regex(/^\d{1,3}$/, "Give each count as a number").transform(Number); // a blank box is not a zero
const countInput = z.object({ kind: z.enum(COUNT_KEYS), swabs: whole, sharps: whole, instruments: whole, withName: z.string().trim().min(2, "Say who counted with you").max(80), note: optional(500) });
const why = z.object({ reason: z.string().trim().min(5, "Say why, in a few words").max(300) });

/** Write down one count, as counted by the person signed in and a second person. Counts are kept as written. */
export async function recordCount(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "theatre:manage");
  mustBeIds(id);
  const i = countInput.parse(raw);
  const op = await operationOf(actor, id);
  if (i.withName.toLowerCase() === actor.name.trim().toLowerCase()) throw new AppError("A count is made by two people. Give the name of the person who counted with you. If your colleague has the same name, add their role.", 400);
  const after = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Operation" WHERE id = ${op.id} FOR UPDATE`; // with the sign out, and with another count
    const cur = await tx.operation.findUniqueOrThrow({ where: { id: op.id }, select: { status: true, counts: { select: TALLY } } });
    const now = stampAfter(cur.counts); // stamped once the row is held, so counts are in the order they were written
    if (!canCount(cur)) throw new AppError("Counts are written down while the patient is in theatre: after the sign in and before the sign out.", 409);
    const first = cur.counts.some((c) => c.kind === "FIRST" && !c.voidedAt);
    if (i.kind === "FIRST" && first) throw new AppError("The first count is already written down. If it is wrong, strike it out and enter it again.", 409);
    if (i.kind !== "FIRST" && !first) throw new AppError("Write down the first count before anything else.", 409);
    if (i.kind === "ADDED" && !(i.swabs + i.sharps + i.instruments)) throw new AppError("Say what was added.", 400);
    const state = countState([...cur.counts, { ...i, at: now, voidedAt: null }]);
    // a count that does not agree is still written down, but never without what was done about it
    if (i.kind === "CLOSING" && state.state === "DIFFERS" && (i.note?.length ?? 0) < 5) throw new AppError(`This count does not agree: ${countWords(state.differences)}. Count again, or say what was done about it (the surgeon told, the search, an X-ray) and save.`, 409);
    await tx.operationCount.create({ data: { operationId: op.id, ...i, byId: actor.id, byName: actor.name, at: now } });
    return state;
  });
  await audit(actor, { type: "create", action: "theatre.count.record", resourceType: "Operation", resourceId: op.id, patientId: op.patientId, detail: COUNT_KINDS[i.kind] + (i.kind === "CLOSING" && after.state === "DIFFERS" ? `: does not agree, ${countWords(after.differences)}` : "") });
}

/** Strike out a count entered wrongly. It stays on the sheet, struck through, with who and why. */
export async function voidCount(actor: Actor, countId: string, raw: unknown) {
  authorize(actor, "theatre:manage");
  mustBeIds(countId);
  const i = why.parse(raw);
  const c = await db.operationCount.findUnique({ where: { id: z.string().parse(countId) }, select: { id: true, operationId: true, kind: true } });
  if (!c) throw notFound("Count not found.");
  const op = await operationOf(actor, c.operationId);
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Operation" WHERE id = ${op.id} FOR UPDATE`;
    const cur = await tx.operation.findUniqueOrThrow({ where: { id: op.id }, select: { status: true, counts: { select: TALLY } } });
    if (!canCount(cur)) throw new AppError("The count sheet is closed with the sign out. What needs saying now goes in the operation note.", 409);
    if (!(await tx.operationCount.updateMany({ where: { id: c.id, voidedAt: null }, data: { voidedAt: stampAfter(cur.counts), voidedByName: actor.name, voidReason: i.reason } })).count) throw new AppError("This count is already struck out.", 409);
  });
  await audit(actor, { type: "update", action: "theatre.count.void", resourceType: "Operation", resourceId: op.id, patientId: op.patientId, detail: COUNT_KINDS[c.kind as keyof typeof COUNT_KINDS] ?? c.kind });
}

// ─── Implants ────────────────────────────────────────────────────────────────
const IMPLANT = { id: true, description: true, manufacturer: true, deviceId: true, lot: true, serial: true, expiresOn: true, site: true, byName: true, at: true, voidedAt: true, voidedByName: true, voidReason: true } as const;
const implantInput = z.object({
  description: z.string().trim().min(3, "Say what the implant is").max(200),
  manufacturer: z.string().trim().min(2, "Give the maker").max(120),
  // a scanner aimed at the wrong box types the whole barcode into it and presses Enter: that is not a lot
  lot: z.string().trim().min(1, "Give the lot or batch number").max(80).refine((v) => !looksLikeBarcode(v), "This is the whole barcode, not the lot. Scan it into the barcode box, or type only the lot"),
  serial: optional(80).refine((v) => !v || !looksLikeBarcode(v), "This is the whole barcode, not the serial number. Scan it into the barcode box, or type only the serial number"),
  // the GTIN of the pack's barcode: 14 digits, the last one checking the others, so a mistyped one is refused
  deviceId: z.preprocess((v) => (typeof v === "string" && !v.trim() ? undefined : v), z.string().trim().regex(/^\d{14}$/, "The device identifier is the 14 digits after (01) on the label").refine(gtinValid, "That device identifier has a wrong digit. Scan the barcode again, or leave it empty").optional()),
  expiresOn: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Give the expiry date as a day").optional()),
  site: optional(120),
});
const like = (v: string) => v.replace(/[\\%_]/g, "\\$&"); // % and _ are only characters
const same = (v: string) => ({ equals: like(v), mode: "insensitive" as const });

/** Record something left in the patient on purpose, from its sticker: what, the maker, and the lot and serial numbers. */
export async function recordImplant(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "theatre:manage");
  mustBeIds(id);
  const i = implantInput.parse(raw);
  const op = await operationOf(actor, id);
  if (!canImplant(op)) throw new AppError("An implant is recorded once the operation has begun: after the time out.", 409);
  const expiresOn = i.expiresOn ? new Date(`${i.expiresOn}T00:00:00.000Z`) : null;
  // 31 February is not read as 3 March
  if (expiresOn && (Number.isNaN(expiresOn.getTime()) || expiresOn.toISOString().slice(0, 10) !== i.expiresOn)) throw new AppError("That expiry date is not a day in the calendar.", 400);
  const made = await db.$transaction(async (tx) => {
    if (i.serial) {
      // a serial number belongs to one implant: a second one is a sticker read twice, or put on the wrong record. Two saves of the same sticker go in turn.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${[i.manufacturer, i.lot, i.serial].join("|").toLowerCase()}))`;
      if (await tx.operationImplant.count({ where: { voidedAt: null, operation: { patient: { deletedAt: null } }, manufacturer: same(i.manufacturer), lot: same(i.lot), serial: same(i.serial) } })) throw new AppError("An implant with this maker, lot and serial number is already recorded. A serial number belongs to one implant: check the sticker.", 409);
      if (i.deviceId) { // the maker is typed and may be spelt two ways; the device identifier is not
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${[i.deviceId, i.serial].join("|").toLowerCase()}))`;
        if (await tx.operationImplant.count({ where: { voidedAt: null, operation: { patient: { deletedAt: null } }, deviceId: i.deviceId, serial: same(i.serial) } })) throw new AppError("An implant with this device identifier and serial number is already recorded. A serial number belongs to one implant: check the sticker.", 409);
      }
    }
    return tx.operationImplant.create({ data: { operationId: op.id, ...i, expiresOn, byId: actor.id, byName: actor.name }, select: { id: true } });
  });
  await audit(actor, { type: "create", action: "theatre.implant.record", resourceType: "OperationImplant", resourceId: made.id, patientId: op.patientId, detail: `lot ${i.lot}${implantExpired(expiresOn, op.signInAt ?? op.start) ? ", past its expiry date" : ""}` });
}

/** Withdraw an implant entered in error. It is kept, marked as withdrawn, and leaves the register. */
export async function voidImplant(actor: Actor, implantId: string, raw: unknown) {
  authorize(actor, "theatre:manage");
  mustBeIds(implantId);
  const i = why.parse(raw);
  const m = await db.operationImplant.findUnique({ where: { id: z.string().parse(implantId) }, select: { id: true, operationId: true, lot: true } });
  if (!m) throw notFound("Implant not found.");
  const op = await operationOf(actor, m.operationId);
  if (!(await db.operationImplant.updateMany({ where: { id: m.id, voidedAt: null }, data: { voidedAt: new Date(), voidedByName: actor.name, voidReason: i.reason } })).count) throw new AppError("This implant is already withdrawn.", 409);
  await audit(actor, { type: "update", action: "theatre.implant.void", resourceType: "OperationImplant", resourceId: m.id, patientId: op.patientId, detail: `lot ${m.lot}` });
}

/**
 * The implant register: who received an implant of this lot, serial number, maker or kind. This is what a recall is traced by.
 * A record this person may not open is found only by its whole lot or serial number, as a recall notice gives it; what the
 * implant is and who made it stay hidden, and the finding is written in that patient's own trail.
 */
export async function implantRegister(actor: Actor, raw: unknown) {
  authorize(actor, "theatre:read");
  const q = z.string().trim().max(80).catch("").parse(raw ?? "");
  if (q.length < 2) return { q, rows: [], more: false, archived: 0 };
  const has = { contains: like(q), mode: "insensitive" as const }, match = [{ lot: has }, { serial: has }, { deviceId: has }, { manufacturer: has }, { description: has }];
  const found = await db.operationImplant.findMany({
    where: { voidedAt: null, operation: { patient: { deletedAt: null } }, OR: match },
    // within one operation, in the order entered: without that the database may give them in any order
    orderBy: [{ operation: { start: "desc" } }, { at: "asc" }, { id: "asc" }], take: 501, // closed records are dropped below, so more is read than is shown
    select: { ...IMPLANT, operation: { select: { id: true, start: true, signInAt: true, patientId: true, patient: { select: { firstName: true, lastName: true, mrn: true } } } } },
  });
  const closed = await closedRecords(actor, found.map((m) => m.operation.patientId));
  const low = q.toLowerCase();
  const all = found.filter((m) => !closed.has(m.operation.patientId) || (low.length >= 4 && (m.lot.toLowerCase() === low || m.serial?.toLowerCase() === low))) // four characters at least: a short number is too easy to guess
    .map(({ operation: o, ...m }) => {
    const shut = closed.has(o.patientId);
    return { ...m, ...(shut ? { description: NOT_SHOWN, manufacturer: NOT_SHOWN, deviceId: null, site: null, expiresOn: null } : {}), closed: shut, expired: !shut && implantExpired(m.expiresOn, o.signInAt ?? o.start), operationId: o.id, start: o.start, patientId: o.patientId, patient: o.patient };
  });
  const rows = all.slice(0, 100), more = all.length > 100 || found.length > 500;
  // a recall is the one search where a patient in an archived record still matters: they are counted, not listed
  const archived = await db.operationImplant.count({ where: { voidedAt: null, operation: { patient: { deletedAt: { not: null } } }, OR: match } });
  await audit(actor, { type: "read", action: "theatre.implants.search", resourceType: "OperationImplant", detail: `"${q}": ${rows.length}${more ? " or more" : ""} found` });
  for (const patientId of new Set(rows.filter((m) => m.closed).map((m) => m.patientId))) await audit(actor, { type: "read", action: "theatre.implants.found", resourceType: "OperationImplant", patientId, detail: `by lot or serial number "${q}"` });
  return { q, rows, more, archived };
}

// ─── Reading ─────────────────────────────────────────────────────────────────
// shortcut: the "booked by mistake" tick cannot be changed once the operation is cancelled; staff see it on the list and the chart. Add a correction step if clinics tick it wrongly.
const ROW = { preparationReadAt: true, preparationReadByName: true, bookedInError: true, preparation: true, preparationAt: true, preparationByName: true, preparationFor: true, preparationTheatreId: true, preparationPrintedAt: true, preparationHanded: true, preparationOpenedBy: true, id: true, patientId: true, theatreId: true, procedure: true, side: true, anaesthesia: true, surgeonName: true, anaesthetistId: true, anaesthetistName: true, start: true, minutes: true, note: true, status: true, bookedByName: true, signInAt: true, signInByName: true, timeOutAt: true, timeOutByName: true, signOutAt: true, signOutByName: true, cancelledAt: true, cancelledByName: true, cancelReason: true, opNote: { select: { signedAt: true } }, anaesthetic: { select: { signedAt: true } }, counts: { orderBy: { at: "asc" }, select: COUNT }, implants: { orderBy: { at: "asc" }, select: IMPLANT } } as const;
type Row = Prisma.OperationGetPayload<{ select: typeof ROW }>;
const shown = ({ opNote, anaesthetic, counts, implants, ...o }: Row, closed: boolean) => ({
  ...o, closed, paperOpeners: closed ? "" : openedBy(o.preparationOpenedBy), paperToken: closed ? "0" : openingsSeen(o), canCount: canCount(o), canImplant: canImplant(o), count: countState(closed ? [] : counts), counts: closed ? [] : counts, implants: closed ? [] : implants.map((m) => ({ ...m, expired: implantExpired(m.expiresOn, o.signInAt ?? o.start) })), next: nextStep(o), canCancel: canCancel(o), canPrepare: canPrepare(o), prepStale: !closed && preparationStale(o), prepPaperOld: !closed && canPrepare(o) && paperOld(o), canMove: canMove(o), canName: canNameAnaesthetist(o), end: endOf(o), noteState: noteState(o, opNote), recordState: recordState(o, anaesthetic),
  // a record this person may not open without a reason: who is on the list and when, not what is being done
  ...(closed ? { procedure: NOT_SHOWN, side: null, anaesthesia: null, note: null, cancelReason: null, bookedInError: false, preparation: null, preparationAt: null, preparationByName: null, preparationFor: null, preparationTheatreId: null, preparationPrintedAt: null, preparationHanded: false, preparationOpenedBy: [], ...UNREAD } : {}),
});

/** One day's list, theatre by theatre, in the order the operations are planned. */
export async function theatreList(actor: Actor, day?: string) {
  authorize(actor, "theatre:read");
  const range = dayRange(day);
  // today's list also carries what an earlier day left open: an operation that ran past midnight, and one booked that never started.
  // Each still holds its theatre, and is finished, moved or called off from here.
  const ops = await db.operation.findMany({ where: { OR: [{ start: { gte: range.from, lt: range.to } }, ...(range.today ? [{ status: { in: ["BOOKED", "IN_THEATRE"] }, start: { lt: range.from } }] : [])], patient: { deletedAt: null } }, orderBy: { start: "asc" }, select: { ...ROW, patient: { select: { id: true, firstName: true, lastName: true, mrn: true, admissions: { where: { status: "ADMITTED" }, take: 1, select: { bed: { select: { label: true, ward: { select: { name: true } } } } } } } } } });
  // a surgeon's own finished operations whose note is not signed yet, oldest first: an unwritten note is the easiest thing in a theatre to forget
  const unsigned = { surgeonId: actor.id, status: "DONE", patient: { deletedAt: null }, OR: [{ opNote: { is: null } }, { opNote: { is: { signedAt: null } } }] };
  const owed = can(actor, "theatre:note") ? await db.operation.findMany({
    where: unsigned, orderBy: { signOutAt: "asc" }, take: 20,
    select: { id: true, patientId: true, procedure: true, start: true, opNote: { select: { signedAt: true } }, patient: { select: { firstName: true, lastName: true, mrn: true } } },
  }) : [];
  // and the operations this person was named the anaesthetist of that have no signed record: finished (a local case owes none unless one was begun), or called off with a draft left
  const unrecorded = { anaesthetistId: actor.id, patient: { deletedAt: null }, OR: [{ status: "DONE", OR: [{ anaesthetic: { is: { signedAt: null } } }, { anaesthetic: { is: null }, anaesthesia: { notIn: ["LOCAL", "NONE"] } }] }, { status: "CANCELLED", anaesthetic: { is: { signedAt: null } } }] };
  const records = can(actor, "theatre:note") ? await db.operation.findMany({
    where: unrecorded, orderBy: { start: "asc" }, take: 20,
    select: { id: true, patientId: true, procedure: true, start: true, anaesthetic: { select: { signedAt: true } }, patient: { select: { firstName: true, lastName: true, mrn: true } } },
  }) : [];
  const closed = await closedRecords(actor, [...ops, ...owed, ...records].map((o) => o.patientId));
  const rooms = await db.theatre.findMany({ where: { OR: [{ isActive: true }, { id: { in: ops.map((o) => o.theatreId) } }] }, orderBy: { name: "asc" }, select: { id: true, name: true, isActive: true } });
  await audit(actor, { type: "read", action: "theatre.list.view", resourceType: "Operation", detail: range.key });
  return {
    day: range,
    owed: owed.length < 20 ? owed.length : await db.operation.count({ where: unsigned }), // the list below shows the 20 oldest
    awaiting: owed.map((o) => ({ id: o.id, patientId: o.patientId, patient: o.patient, start: o.start, drafted: !!o.opNote, procedure: closed.has(o.patientId) ? NOT_SHOWN : o.procedure })),
    recordsOwed: records.length < 20 ? records.length : await db.operation.count({ where: unrecorded }),
    recordsAwaiting: records.map((o) => ({ id: o.id, patientId: o.patientId, patient: o.patient, start: o.start, drafted: !!o.anaesthetic, procedure: closed.has(o.patientId) ? NOT_SHOWN : o.procedure })),
    theatres: rooms.map((t) => ({
      ...t,
      operations: ops.filter((o) => o.theatreId === t.id).map(({ patient, ...o }) => ({ ...shown(o, closed.has(o.patientId)), carried: o.start < range.from, patient: { id: patient.id, firstName: patient.firstName, lastName: patient.lastName, mrn: patient.mrn }, bed: patient.admissions[0] && `${patient.admissions[0].bed.ward.name}, bed ${patient.admissions[0].bed.label}` })),
    })),
  };
}

const CALL = { outcome: true, note: true, byName: true, at: true } as const;
/**
 * The calls about preparing as a patient's page shows them: the last five, the newest first, each kept in view after the operation has left the preparation list.
 * One made before things came to stand as they do (the words saved again or removed, or the operation moved) is marked, since it says nothing of how things are now.
 */
const callsFor = <C extends { at: Date }>(calls: C[], o: Parameters<typeof standingSince>[0]) => {
  const since = standingSince(o);
  return calls.slice(0, 5).map((c) => ({ ...c, earlier: !since || c.at <= since }));
};

/** A patient's operations, newest first, for the chart. */
export async function operationsOf(actor: Actor, patientId: string) {
  authorize(actor, "theatre:read");
  mustBeIds(patientId);
  await assertChartAccess(actor, patientId);
  const ops = await db.operation.findMany({ where: { patientId, patient: { deletedAt: null } }, orderBy: { start: "desc" }, take: 50, select: { ...ROW, preparationUnsetAt: true, preparationCalls: { orderBy: { at: "desc" }, take: 5, select: CALL }, theatre: { select: { name: true } } } });
  if (ops.length) await audit(actor, { type: "read", action: "theatre.operations.view", resourceType: "Operation", patientId }); // the chart's own entry covers an empty list
  const of = { where: { operationId: { in: ops.map((o) => o.id) } }, include: { addenda: { orderBy: { at: "asc" as const } } } };
  const [notes, records] = await Promise.all([db.operationNote.findMany(of), db.anaestheticRecord.findMany(of)]);
  const writes = can(actor, "theatre:note");
  // a draft is not yet part of the record: those who cannot write one are told only that it exists
  const forReader = <T extends { authorName: string; signedAt: Date | null }>(n: T | undefined) => (!n ? null : n.signedAt || writes ? n : { authorName: n.authorName, signedAt: null });
  return ops.map(({ theatre, preparationUnsetAt, preparationCalls, ...o }) => ({ ...shown(o, false), theatre: theatre.name, calls: callsFor(preparationCalls, { preparationAt: o.preparationAt, preparationUnsetAt }), opNote: forReader(notes.find((x) => x.operationId === o.id)), anaesthetic: forReader(records.find((x) => x.operationId === o.id)) }));
}

const text = (max: number) => z.string().trim().max(max).default("");
const noteInput = z.object({
  findings: text(4000), performed: text(4000), complications: text(2000), specimens: text(500), team: text(500), plan: text(4000),
  bloodLossMl: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().int().min(0).max(20000).optional()),
  seen: z.string().max(40).default(""), // when the draft this form was filled from was last saved; empty if there was none
});

/**
 * Write the operation note, or sign it. It is a draft until signed, and any physician who may open the chart can carry a draft on:
 * the person who signs is its author. A signed note is never changed; see addToOperationNote.
 */
export async function saveOperationNote(actor: Actor, id: string, raw: unknown, sign: boolean) {
  authorize(actor, "theatre:note");
  mustBeIds(id); mustBeFlags(sign);
  const op = await operationOf(actor, id);
  if (op.status === "CANCELLED" || !canNote(op)) throw new AppError("The operation note is written once the operation has begun, after the time out.", 409);
  const { seen, ...n } = noteInput.parse(raw);
  if (sign && !op.signOutAt) throw new AppError("The note is signed after the sign out. Until then, save it as a draft.", 409);
  if (sign && !noteReady(n)) throw new AppError("Write what was found and what was done before signing.", 400);
  const now = new Date(), data = { ...n, bloodLossMl: n.bloodLossMl ?? null, authorId: actor.id, authorName: actor.name, signedAt: sign ? now : null };
  const savedAt = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Operation" WHERE id = ${op.id} FOR UPDATE`; // two people saving the same note take turns
    const had = await tx.operationNote.findUnique({ where: { operationId: op.id }, select: { id: true, authorId: true, authorName: true, signedAt: true, updatedAt: true } });
    if (had?.signedAt) throw new AppError("This note is signed and cannot be changed. Add to it instead.", 409);
    // the form sends every field, so one filled from an older copy would wipe what a colleague has saved since
    if (had && had.updatedAt.toISOString() !== seen) throw new AppError(`${had.authorName} saved this draft after you opened this page. What you typed is still here: copy it, then reload to see theirs.`, 409);
    if (had) await tx.operationNote.update({ where: { id: had.id }, data });
    else await tx.operationNote.create({ data: { ...data, operationId: op.id, patientId: op.patientId } });
    // read back, so the form is told the copy it now holds exactly as the database has it
    const savedAt = (await tx.operationNote.findUniqueOrThrow({ where: { operationId: op.id }, select: { updatedAt: true } })).updatedAt;
    // saved with it: what is signed cannot be signed again to write the entry later
    await audit(actor, { type: had ? "update" : "create", action: sign ? "theatre.note.sign" : "theatre.note.save", resourceType: "Operation", resourceId: op.id, patientId: op.patientId, detail: had && had.authorId !== actor.id ? `draft begun by ${had.authorName}` : undefined }, tx);
    return savedAt;
  }, WITH_AUDIT);
  return savedAt.toISOString(); // what the form sends as "seen" with its next save
}

/** Add to a signed operation note: a correction, a late finding, a histology result. The note itself stays as signed. */
export async function addToOperationNote(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "theatre:note");
  mustBeIds(id);
  const op = await operationOf(actor, id);
  const i = z.object({ text: z.string().trim().min(5, "Write what is to be added.").max(4000) }).parse(raw);
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Operation" WHERE id = ${op.id} FOR UPDATE`;
    const note = await tx.operationNote.findUnique({ where: { operationId: op.id }, select: { id: true, signedAt: true, _count: { select: { addenda: true } } } });
    if (!note?.signedAt) throw new AppError("This note is not signed yet. Until it is, change the note itself.", 409);
    if (note._count.addenda >= 20) throw new AppError("This note has 20 additions already. Write a visit note instead.", 409);
    await tx.operationNoteAddendum.create({ data: { noteId: note.id, text: i.text, byId: actor.id, byName: actor.name } });
    await audit(actor, { type: "create", action: "theatre.note.addendum", resourceType: "Operation", resourceId: op.id, patientId: op.patientId }, tx);
  }, WITH_AUDIT);
}

const when = z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.date({ message: "Give the day and time" }).optional());
const recordInput = z.object({
  asaClass: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().int().min(1).max(6).optional()),
  asaEmergency: z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean()),
  technique: z.union([z.literal(""), z.enum(Object.keys(ANAESTHESIA) as [Anaesthesia, ...Anaesthesia[]])]).default(""),
  assessment: text(4000), airway: text(300), drugs: text(4000), events: text(2000), recovery: text(4000), startedAt: when, endedAt: when,
  seen: z.string().max(40).default(""),
});

/**
 * Write the anaesthetic record, or sign it. It opens at the sign in, so the assessment can be written before the anaesthetic is given,
 * and like the operation note it is a draft any physician who may open the chart can carry on, signed once after the sign out,
 * or once the operation is called off: an anaesthetic given before that stays on the record.
 */
export async function saveAnaestheticRecord(actor: Actor, id: string, raw: unknown, sign: boolean) {
  authorize(actor, "theatre:note");
  mustBeIds(id); mustBeFlags(sign);
  const op = await operationOf(actor, id);
  if (!canRecord(op)) throw new AppError("The anaesthetic record is written from the sign in on.", 409);
  const { seen, ...r } = recordInput.parse(raw);
  const now = new Date();
  for (const t of [r.startedAt, r.endedAt]) if (t && t.getTime() > now.getTime() + 5 * 60_000) throw new AppError("A time in this record is in the future. Check the day and the hour.", 400);
  for (const t of [r.startedAt, r.endedAt]) if (t && t.getTime() < op.signInAt!.getTime() - 24 * HOUR) throw new AppError("A time in this record is more than a day before the sign in. Check the day.", 400);
  if (r.startedAt && r.endedAt && r.endedAt < r.startedAt) throw new AppError("The anaesthetic ends after it starts. Check the two times.", 400);
  if (r.asaEmergency && !r.asaClass) throw new AppError("Choose the ASA class, or untick Emergency.", 400);
  if (sign && !canSignRecord(op)) throw new AppError("The record is signed after the sign out. Until then, save it as a draft.", 409);
  if (sign && !recordReady(r)) throw new AppError("Choose the anaesthesia given and write the drugs given before signing.", 400);
  const data = { ...r, asaClass: r.asaClass ?? null, startedAt: r.startedAt ?? null, endedAt: r.endedAt ?? null, authorId: actor.id, authorName: actor.name, signedAt: sign ? now : null };
  const savedAt = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Operation" WHERE id = ${op.id} FOR UPDATE`;
    const had = await tx.anaestheticRecord.findUnique({ where: { operationId: op.id }, select: { id: true, authorId: true, authorName: true, signedAt: true, updatedAt: true } });
    if (had?.signedAt) throw new AppError("This record is signed and cannot be changed. Add to it instead.", 409);
    if (had && had.updatedAt.toISOString() !== seen) throw new AppError(`${had.authorName} saved this draft after you opened this page. What you typed is still here: copy it, then reload to see theirs.`, 409);
    if (had) await tx.anaestheticRecord.update({ where: { id: had.id }, data });
    else await tx.anaestheticRecord.create({ data: { ...data, operationId: op.id, patientId: op.patientId } });
    const savedAt = (await tx.anaestheticRecord.findUniqueOrThrow({ where: { operationId: op.id }, select: { updatedAt: true } })).updatedAt;
    // saved with it: what is signed cannot be signed again to write the entry later
    await audit(actor, { type: had ? "update" : "create", action: sign ? "theatre.anaesthetic.sign" : "theatre.anaesthetic.save", resourceType: "Operation", resourceId: op.id, patientId: op.patientId, detail: had && had.authorId !== actor.id ? `draft begun by ${had.authorName}` : undefined }, tx);
    return savedAt;
  }, WITH_AUDIT);
  return savedAt.toISOString();
}

/** Add to a signed anaesthetic record. The record itself stays as signed. */
export async function addToAnaestheticRecord(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "theatre:note");
  mustBeIds(id);
  const op = await operationOf(actor, id);
  const i = z.object({ text: z.string().trim().min(5, "Write what is to be added.").max(4000) }).parse(raw);
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Operation" WHERE id = ${op.id} FOR UPDATE`;
    const record = await tx.anaestheticRecord.findUnique({ where: { operationId: op.id }, select: { id: true, signedAt: true, _count: { select: { addenda: true } } } });
    if (!record?.signedAt) throw new AppError("This record is not signed yet. Until it is, change the record itself.", 409);
    if (record._count.addenda >= 20) throw new AppError("This record has 20 additions already. Write a visit note instead.", 409);
    await tx.anaestheticAddendum.create({ data: { recordId: record.id, text: i.text, byId: actor.id, byName: actor.name } });
    await audit(actor, { type: "create", action: "theatre.anaesthetic.addendum", resourceType: "Operation", resourceId: op.id, patientId: op.patientId }, tx);
  }, WITH_AUDIT);
}

/** What is signed about one operation, for printing: the operation as it ran, the operation note and the anaesthetic record. Drafts are not printed. */
export async function operationSheet(actor: Actor, id: string) {
  authorize(actor, "theatre:read");
  mustBeIds(id);
  const addenda = { orderBy: { at: "asc" as const } };
  const op = await db.operation.findFirst({
    where: { id: z.string().parse(id), patient: { deletedAt: null } },
    select: { ...ROW, opNote: { include: { addenda } }, anaesthetic: { include: { addenda } }, theatre: { select: { name: true } }, patient: { select: { firstName: true, lastName: true, mrn: true, dateOfBirth: true, gender: true } } },
  });
  if (!op) throw notFound("Operation not found.");
  await assertChartAccess(actor, op.patientId);
  const note = op.opNote?.signedAt ? op.opNote : null, record = op.anaesthetic?.signedAt ? op.anaesthetic : null;
  if (!note && !record) throw notFound("Nothing about this operation is signed yet.");
  await audit(actor, { type: "read", action: "theatre.note.print", resourceType: "Operation", resourceId: op.id, patientId: op.patientId });
  return { ...op, opNote: note, anaesthetic: record };
}

/**
 * How to prepare for one operation still to come, on a sheet to hand to a patient who does not use the portal: the clinic's own words, as written.
 * Paper does not change with the record. So a sheet is made only while the words are for the planned time and place, and opening one is remembered:
 * after a later change the team is asked whether a paper is out (`paperOld`). Opening is not handing over: it neither clears that note nor says the patient has a sheet:
 * only `settlePaper` does.
 */
export async function preparationSheet(actor: Actor, id: string) {
  authorize(actor, "theatre:paper");
  mustBeIds(id);
  const op = await db.operation.findFirst({
    where: { id: z.string().parse(id), patient: { deletedAt: null } },
    select: { ...OP, procedure: true, side: true, surgeonName: true, theatre: { select: { name: true } }, patient: { select: { firstName: true, lastName: true, mrn: true, dateOfBirth: true, gender: true } } },
  });
  if (!op) throw notFound("Operation not found.");
  await assertChartAccess(actor, op.patientId);
  // one whose day has passed without it starting is not to come either: no paper is made for it
  if (!canPrepare(op) || !op.preparation || op.start < dayRange(undefined).from) throw notFound("Nothing is written on how to prepare for this operation.");
  if (preparationStale(op)) throw new AppError("These instructions were written before the operation was moved. The theatre team reads them again on the chart and saves them for the new time; then a sheet can be printed.", 409);
  // a paper already out keeps its stamp, whether it is this one again or an earlier one now out of date; a change under such a sheet is after that stamp, so it is flagged
  const paperOut = paperOld(op), stampedAt = op.preparationPrintedAt ?? stampPast(op.preparationAt);
  // shortcut: one name is kept for every opening, with no cap, and a page that renders again after an answer counts as an opening; keep a count and each name once if a sheet is ever opened thousands of times
  // every opening is written onto the operation with who opened it, and the first also stamps it. The same guard as a save: the paper carries exactly what was read, or is not made
  const { count } = await db.operation.updateMany({ where: { id: op.id, status: "BOOKED", start: op.start, theatreId: op.theatreId, preparationAt: op.preparationAt, preparationPrintedAt: op.preparationPrintedAt }, data: { preparationPrintedAt: stampedAt, preparationOpenedBy: { push: actor.name } } });
  if (!count) throw new AppError("This operation changed while the sheet was being made. Reload to print it as it is now.", 409);
  await audit(actor, { type: "read", action: "theatre.preparation.print", resourceType: "Operation", resourceId: op.id, patientId: op.patientId });
  return { ...op, preparation: op.preparation, stampedAt, paperOut };
}

const NO_PRIOR = { preparationPriorAt: null, preparationPriorHanded: false };
const paperInput = z.object({ how: z.enum(["sheet", "told", "none", "mistake"]), seen: z.string().max(40).default(""), planned: z.string().max(80).default("") });
/**
 * After a printed sheet went out of date: the patient now has the current one, or was told that the old one no longer holds. Only this clears the note.
 * "The patient has the new sheet" is said from that sheet, and carries the words and the plan it showed: if either has changed since, it is not the current one.
 * After an operation is called off, "told" also answers the reminder that a sheet may be with the patient.
 * Opening a sheet is not handing it over: the patient counts as holding one only once someone says so ("sheet", said once for the words as they are).
 * Until then "none" answers the note truthfully when no sheet was handed over; after it, the honest answer is that the patient was told.
 * "mistake" takes back a hand-over that was said in error: what it replaced is put back, be that a sheet only opened or an earlier paper now out of date.
 */
export async function settlePaper(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "theatre:paper");
  mustBeIds(id);
  const { how, seen, planned } = paperInput.parse(raw);
  const op = await operationOf(actor, id);
  // "told" answers a paper that is out of date. "This sheet" is also said when no paper counts any more (a colleague said "told" while it was open): it is out from now on
  const calledOff = op.status === "CANCELLED";
  const out = !!op.preparationPrintedAt, handed = op.preparationHanded;
  const ok = !calledOff && !canPrepare(op) ? false : how === "mistake" ? handed : how === "none" ? out && !handed && (calledOff || paperOld(op)) : calledOff ? how === "told" && out : how === "told" ? paperOld(op) : !handed || paperOld(op);
  if (!ok) throw new AppError("There is nothing to record about a printed sheet of this operation.", 409);
  // "none" speaks for everyone who opened the sheet, as its page showed them: it carries how many openings that page knew of, and one since then is not answered unasked
  // "mistake" takes back the answer its page showed, once: pressed again from a page loaded before, it would take back the hand-over that the first press put back
  if (how === "mistake" && String(op.preparationPrintedAt?.getTime() ?? 0) !== seen) throw new AppError("This was already taken back or answered since this page was loaded. Reload to see how it stands.", 409);
  if (how === "none" && openingsSeen(op) !== seen) throw new AppError("This sheet has been opened again since this page was loaded. Reload: the note names everyone to ask.", 409);
  if (how === "sheet" && (!op.preparation || preparationStale(op))) throw new AppError("There is no sheet to hand over: the instructions are not written for the planned time. Save them first, then print.", 409);
  if (how === "sheet" && ((op.preparationAt?.toISOString() ?? "") !== seen || plannedAs(op) !== planned)) throw new AppError("The instructions or the plan changed after this sheet was opened, so it is not the current one. Open the sheet again and hand that one over.", 409);
  // a new sheet is out from now on, so a later change is flagged again; a patient who was told holds no paper that counts
  const { count } = await db.operation.updateMany({ where: { id: op.id, status: op.status, start: op.start, theatreId: op.theatreId, preparationAt: op.preparationAt, preparationPrintedAt: op.preparationPrintedAt, preparationHanded: handed, preparationOpenedBy: { equals: op.preparationOpenedBy } }, data: how === "sheet" ? { preparationPrintedAt: stampPast(op.preparationAt, stampPast(op.preparationPrintedAt).getTime()), preparationHanded: true, preparationPriorAt: op.preparationPrintedAt, preparationPriorHanded: handed }
    // taken back: what that answer replaced is put back as it was, an earlier paper that is out of date and the patient's included
    : how === "mistake" ? { preparationPrintedAt: op.preparationPriorAt ?? op.preparationPrintedAt, preparationHanded: !!op.preparationPriorAt && op.preparationPriorHanded, ...NO_PRIOR }
    : { preparationPrintedAt: null, preparationHanded: false, preparationOpenedBy: [], ...NO_PRIOR } });
  if (!count) throw new AppError("This operation changed while you were working. Reload and try again.", 409);
  await audit(actor, { type: "update", action: "theatre.preparation.paper", resourceType: "Operation", resourceId: op.id, patientId: op.patientId, detail: how === "sheet" ? "sheet handed over" : how === "mistake" ? "hand-over taken back" : how === "none" ? "no sheet was handed over" : calledOff ? "patient told it is called off" : "patient told" });
}

/**
 * For whoever hands papers over without opening the chart (the front desk): this patient's operations that have a sheet to hand over, or a paper that is
 * out of date or belongs to an operation since called off. This list gives when, where and what to do about the paper. The sheet it leads to is the
 * patient's own paper and does name the operation and carry the instructions: opening it is recorded, and the patient sees who did.
 */
export async function papersOf(actor: Actor, patientId: string) {
  authorize(actor, "theatre:paper");
  mustBeIds(patientId);
  const id = z.string().parse(patientId);
  if ((await closedRecords(actor, [id])).has(id)) return { closed: true, rows: [] }; // not even whether an operation is planned
  // to come, with words written or a paper out; or called off within the last month with a paper out: an old paper is not chased for ever
  const today = dayRange(undefined).from, since = new Date(today.getTime() - 30 * 24 * 3_600_000);
  const ops = await db.operation.findMany({
    where: { patientId: id, patient: { deletedAt: null }, OR: [{ status: "BOOKED", start: { gte: today }, OR: [{ preparation: { not: null } }, { preparationPrintedAt: { not: null } }] }, { status: "CANCELLED", start: { gte: since }, preparationPrintedAt: { not: null } }] },
    orderBy: { start: "asc" }, take: 20, select: { ...OP, preparationReadAt: true, preparationReadByName: true, preparationReadById: true, preparationCalls: { orderBy: { at: "desc" }, take: 5, select: CALL }, theatre: { select: { name: true } }, patient: { select: { deceasedBoolean: true } } },
  });
  if (ops.length) await audit(actor, { type: "read", action: "theatre.papers.view", resourceType: "Patient", resourceId: id, patientId: id });
  return { closed: false, rows: ops.map((o) => {
    const printable = canPrepare(o) && !!o.preparation && !preparationStale(o);
    return {
      id: o.id, start: o.start, theatre: o.theatre.name, calledOff: o.status === "CANCELLED", printable, paperOld: canPrepare(o) && paperOld(o), paperAt: o.preparationPrintedAt, handed: o.preparationHanded, openers: openedBy(o.preparationOpenedBy), token: openingsSeen(o),
      // the patient's word on the words as they stand: whether it can be recorded now, and a record already there, with whether it is this person's own to take back
      seen: o.preparationAt?.toISOString() ?? "",
      sayable: printable && !o.preparationHanded && !o.preparationReadAt && !o.patient.deceasedBoolean,
      calls: callsFor(o.preparationCalls, o),
      said: printable && o.preparationReadAt ? { at: o.preparationReadAt, byName: o.preparationReadByName, mine: !!o.preparationReadById && o.preparationReadById === actor.id } : null,
    };
  }) };
}

/**
 * Booked operations of the coming days whose patient is not yet known to have how to prepare, the soonest first.
 * The theatre team sees each one; the front desk only those with words or a paper, as on its patient page, and not what is being done.
 * A record closed to the reader: the team is told who, when and that something is missing, as the theatre list tells them who and when, or nobody would see it; the desk is told nothing.
 */
export async function preparationWorklist(actor: Actor) {
  authorize(actor, "theatre:paper");
  const team = can(actor, "theatre:read"), from = dayRange(undefined).from, to = new Date(from);
  to.setDate(to.getDate() + PREP_AHEAD_DAYS + 1);
  // shortcut: the first 500 booked operations of the period are read and sorted out here, upgrade to a query on what is missing if a hospital ever books more
  const ops = await db.operation.findMany({
    // a patient recorded as having died is not chased, as with reminders: that stops before anyone confirms
    where: { status: "BOOKED", start: { gte: from, lt: to }, patient: { deletedAt: null, deceasedBoolean: false }, ...(team ? {} : { OR: [{ preparation: { not: null } }, { preparationPrintedAt: { not: null } }] }) },
    orderBy: { start: "asc" }, take: 500,
    select: { id: true, patientId: true, procedure: true, start: true, theatreId: true, preparation: true, preparationAt: true, preparationFor: true, preparationTheatreId: true, preparationPrintedAt: true, preparationHanded: true, preparationReadAt: true, preparationUnsetAt: true, theatre: { select: { name: true } }, preparationCalls: { orderBy: { at: "desc" }, take: 20, select: { outcome: true, note: true, byName: true, at: true } }, patient: { select: { firstName: true, lastName: true, mrn: true, noReminders: true, telecoms: PRIMARY_PHONE, portalUser: { where: { isActive: true, mustChangePassword: false, lastLoginAt: { not: null } }, select: { lastLoginAt: true } } } } },
  });
  const closed = await closedRecords(actor, ops.map((o) => o.patientId));
  // shown the words by the portal: an account in use (not one still on its temporary password, which shows nothing) signed in to since the words were last saved.
  // A session that began before them does not count, which errs towards a sheet being handed over. Shown is not read: the patient says that themself.
  const rows = ops.map(({ patient: { portalUser, noReminders, telecoms, ...patient }, theatre, preparationCalls, ...o }) => {
    const needs = prepNeeds(o, portalUser.some((u) => !!o.preparationAt && u.lastLoginAt! >= o.preparationAt)), phone = telecoms[0]?.value ?? null, since = standingSince(o);
    return {
      id: o.id, patientId: o.patientId, patient, start: o.start, theatre: theatre.name, procedure: team ? o.procedure : null, needs, printable: !!o.preparation && !preparationStale(o), seen: o.preparationAt?.toISOString() ?? "",
      // a telephone call about preparing, where there is something to tell: the number, and whether the patient may be rung
      call: callHelps(needs) ? { phone, allowed: !!phone && !noReminders, noCalls: noReminders } : null,
      // the calls made about things as they stand: after the words were last saved, removed, or left behind by a move
      calls: since ? preparationCalls.filter((c) => c.at > since).slice(0, 3) : [],
      since: since?.toISOString() ?? "", // sent back with a call, which is then about things as this page showed them
      closed: closed.has(o.patientId),
    };
  })
    .filter((r) => r.needs.length && (team || !r.closed))
    .map((r) => (r.closed ? { ...r, procedure: NOT_SHOWN, needs: [] as PrepNeed[], printable: false, seen: "", call: null, calls: [], since: "" } : r));
  await audit(actor, { type: "read", action: "theatre.preparation.worklist", resourceType: "Operation", detail: `${rows.length} listed` });
  return { team, days: PREP_AHEAD_DAYS, more: ops.length === 500, rows };
}

/**
 * A patient's implant card: every implant recorded as placed in them and not withdrawn, the latest operation first.
 * What a card carries follows Regulation (EU) 2017/745, Article 18(1)(a): the device, its lot and serial number and its maker; plus where and when it went in.
 */
async function implantsOf(patientId: string, finished = false) {
  const patient = await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { firstName: true, lastName: true, mrn: true, dateOfBirth: true, gender: true } });
  if (!patient) throw notFound("Patient not found.");
  const rows = await db.operationImplant.findMany({
    where: { voidedAt: null, operation: { patientId, ...(finished && { status: "DONE" }) } },
    orderBy: [{ operation: { timeOutAt: "desc" } }, { at: "asc" }],
    select: { id: true, description: true, manufacturer: true, deviceId: true, lot: true, serial: true, site: true, at: true, operation: { select: { procedure: true, side: true, surgeonName: true, timeOutAt: true } } },
  });
  // an implant is recorded only from the first cut on, so the time out is the day it went in
  return { patientId, patient, implants: rows.map(({ operation: o, at, ...m }) => ({ ...m, placedOn: o.timeOutAt ?? at, procedure: o.procedure, side: o.side, surgeonName: o.surgeonName })) };
}

/** The implant card of a patient, for the clinic to print and hand over. */
export async function implantCard(actor: Actor, patientId: string) {
  authorize(actor, "theatre:read");
  mustBeIds(patientId);
  const id = z.string().parse(patientId);
  await assertChartAccess(actor, id);
  const card = await implantsOf(id);
  if (!card.implants.length) throw notFound("No implant is recorded for this patient.");
  await audit(actor, { type: "read", action: "theatre.implants.card", resourceType: "Patient", resourceId: id, patientId: id });
  return card;
}

/**
 * My operations still to come, from today on, and any called off before I went to theatre (unless it was booked by mistake): when, what, where and by whom.
 * It is a plan, so it is shown to the patient it is for and is not in the record export. Nothing the team wrote for itself
 * (the booking remark, why one was called off, who booked it) is given.
 */
export async function ownComingOperations(actor: Actor) {
  const patientId = ownPatientId(actor);
  const ops = await db.operation.findMany({
    where: { patientId, patient: { deletedAt: null }, start: { gte: dayRange(undefined).from }, OR: [{ status: "BOOKED" }, { status: "CANCELLED", signInAt: null, bookedInError: false }] }, // a booking that was itself a mistake was never the patient's plan
    orderBy: { start: "asc" }, take: 20,
    select: { id: true, procedure: true, side: true, anaesthesia: true, surgeonName: true, anaesthetistName: true, start: true, status: true, cancelledAt: true, theatreId: true, preparation: true, preparationAt: true, preparationFor: true, preparationTheatreId: true, preparationReadAt: true, preparationReadByName: true, theatre: { select: { name: true } } },
  });
  if (ops.length) await audit(actor, { type: "read", action: "portal.operations.view", resourceType: "Operation", patientId });
  // how to prepare, in the clinic's words, for one still booked; when the operation has moved since: the start it was written for, if that changed, and whether the theatre did
  return ops.map(({ theatre, theatreId, preparation, preparationAt, preparationFor, preparationTheatreId, preparationReadAt, preparationReadByName, ...o }) => {
    const told = o.status === "BOOKED" && !!preparation, moved = told && preparationStale({ preparation, preparationFor, preparationTheatreId, start: o.start, theatreId });
    return { ...o, theatre: theatre.name, preparation: told ? preparation : null, preparationAt: told ? preparationAt : null, preparationReadAt: told && !moved ? preparationReadAt : null, preparationReadByStaff: told && !moved && !!preparationReadByName, preparationMoved: moved, preparationFor: moved && preparationFor?.getTime() !== o.start.getTime() ? preparationFor : null, preparationElsewhere: moved && preparationTheatreId !== theatreId };
  });
}

/**
 * Staff record that the patient told them, by phone or in person, that they have how to prepare as the words stand: read on the portal or the sheet, or gone through together.
 * It counts as the patient's own "I have read this" does, names who recorded it, and can be taken back if it was recorded by mistake. What the patient pressed themself is not staff's to take back.
 */
export async function recordPreparationSaid(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "theatre:paper");
  mustBeIds(id);
  const { how, seen } = z.object({ how: z.enum(["said", "mistake"]), seen: z.string().max(40) }).parse(raw);
  const op = await operationOf(actor, id);
  const plan = { id: op.id, status: "BOOKED", start: op.start, theatreId: op.theatreId, preparationAt: op.preparationAt };
  if (how === "mistake") {
    // the record the page showed, once: pressed again from a page loaded before, it would take back what a colleague recorded since
    // the theatre team takes back any staff record, on the chart; the front desk, which does not open the chart, only what it recorded itself
    const team = can(actor, "theatre:manage"), whose = team ? { preparationReadByName: { not: null } } : { preparationReadById: actor.id };
    const { count } = !/^\d{1,14}$/.test(seen) ? { count: 0 } : await db.operation.updateMany({ where: { ...plan, preparationReadAt: new Date(Number(seen)), ...whose }, data: UNREAD });
    if (!count) throw new AppError(team ? "There is nothing recorded by staff to take back here, or it changed since this page was loaded. Reload to see how it stands." : "There is nothing here that you recorded yourself, or it changed since this page was loaded. Reload to see how it stands; what a colleague recorded is taken back by a nurse or physician on the chart.", 409);
  } else {
    if (!canPrepare(op) || !op.preparation || preparationStale(op) || op.preparationAt?.toISOString() !== seen) throw new AppError("These instructions, or the plan they were written for, changed after this page was loaded. Reload, and ask the patient about the instructions as they are now.", 409);
    if (dayOf(op.start) < dayOf(new Date())) throw new AppError("This operation was planned for a day that has passed, so nothing is recorded about preparing for it. The theatre team moves it or calls it off.", 409);
    // and not of a patient recorded as having died, whom the list no longer shows either
    const { count } = await db.operation.updateMany({ where: { ...plan, preparationReadAt: null, patient: { deceasedBoolean: false } }, data: { preparationReadAt: new Date(), preparationReadByName: actor.name, preparationReadById: actor.id } });
    if (!count) throw new AppError("This is already recorded, the operation changed while you were working, or the patient is recorded as having died. Reload to see how it stands.", 409);
  }
  await audit(actor, { type: "update", action: "theatre.preparation.said", resourceType: "Operation", resourceId: op.id, patientId: op.patientId, detail: how === "said" ? "the patient said they have the instructions" : "taken back" });
}

const callInput = z.object({ seen: z.string().max(40), outcome: z.enum(CALL_OUTCOMES, { message: "Choose what happened" }), note: z.string().trim().max(200).optional().transform((v) => v || undefined) });
/**
 * Record one telephone call to a patient about how to prepare: it says who rang, when and what happened, so nobody rings twice in an hour and a patient not reached is seen.
 * Only where a call can help: instructions stand for the planned time and the patient is not known to have them, or a paper they hold is out of date.
 * A patient who asked not to be telephoned is not rung. No message is offered: what patients agreed to for SMS and WhatsApp does not cover an operation.
 */
export async function recordPreparationCall(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "theatre:paper");
  mustBeIds(id);
  const i = callInput.parse(raw);
  const op = await operationOf(actor, id);
  if (!canPrepare(op) || dayOf(op.start) < dayOf(new Date())) throw new AppError("This operation is no longer to come, so no call about preparing for it is recorded.", 409);
  // as the page showed it: a call about words since changed, or a plan since moved, is not filed as if it were about the new ones
  if ((standingSince(op)?.toISOString() ?? "") !== i.seen) throw new AppError("The instructions or the plan changed after this page was loaded. Reload, and ring about how things stand now.", 409);
  const { preparationReadAt, patient } = await db.operation.findUniqueOrThrow({ where: { id: op.id }, select: { preparationReadAt: true, patient: { select: { deceasedBoolean: true, noReminders: true, telecoms: PRIMARY_PHONE } } } });
  if (patient.deceasedBoolean) throw new AppError("This patient has died, so no call is recorded.", 409);
  if (!callHelps(prepNeeds({ ...op, preparationReadAt }, false))) throw new AppError("There is nothing to tell this patient by telephone now: no instructions are written for the planned time, or the patient already has them. Reload to see how it stands.", 409);
  if (patient.noReminders) throw new AppError("This patient asked not to be telephoned.", 409);
  if (!patient.telecoms[0]) throw new AppError("There is no telephone number on the record.", 409);
  await db.preparationCall.create({ data: { operationId: op.id, outcome: i.outcome, note: i.note, byId: actor.id, byName: actor.name, at: stampPast(standingSince(op)) } }); // shortcut: the stamps pass the operation's own stamps, not its newest call, so a clock stepped back between a call and a later change could leave that call showing; upgrade to passing the newest call if the server's clock cannot be trusted
  await audit(actor, { type: "create", action: "theatre.preparation.call", resourceType: "Operation", resourceId: op.id, patientId: op.patientId, detail: i.outcome.toLowerCase().replace("_", " ") }); // the outcome only: the note stays on the list
}

/**
 * The patient says they have read how to prepare, as the words stand on the page they pressed it on. The clinic then knows the instructions reached them.
 * Words written for another time cannot be confirmed, and saving the words again clears what was said.
 */
export async function confirmPreparationRead(actor: Actor, id: string, raw: unknown) {
  mustBeIds(id);
  const patientId = ownPatientId(actor);
  const { seen } = z.object({ seen: z.string().max(40) }).parse(raw);
  const op = await db.operation.findFirst({ where: { id, patientId, patient: { deletedAt: null } }, select: { status: true, start: true, theatreId: true, preparation: true, preparationAt: true, preparationFor: true, preparationTheatreId: true, preparationReadAt: true } });
  if (!op) throw notFound("Operation not found.");
  const changed = new AppError("These instructions, or the plan they were written for, changed after this page was loaded. Reload, read them again, and then say that you have.", 409);
  if (!canPrepare(op) || !op.preparation || preparationStale(op) || op.preparationAt?.toISOString() !== seen) throw changed;
  if (op.preparationReadAt) return; // said already, of these words
  const { count } = await db.operation.updateMany({ where: { id, patientId, status: "BOOKED", start: op.start, theatreId: op.theatreId, preparationAt: op.preparationAt, preparationReadAt: null }, data: { preparationReadAt: new Date() } });
  if (!count) throw changed;
  await audit(actor, { type: "update", action: "portal.preparation.read", resourceType: "Operation", resourceId: id, patientId });
}

/** My own implant card. An empty one is not an error: most people have no implant. Like the rest of the portal it shows what is finished: an implant appears once its operation is signed out. */
export async function ownImplantCard(actor: Actor) {
  const patientId = ownPatientId(actor);
  const card = await implantsOf(patientId, true);
  if (card.implants.length) await audit(actor, { type: "read", action: "portal.implants.view", resourceType: "Patient", resourceId: patientId, patientId });
  return card;
}
