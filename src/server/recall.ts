// The recall list: patients who are due a visit and have none booked, and the calls and messages made to bring them in.
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, can, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { MESSAGE_CHANNELS, coversRecall, mobileDigits } from "@/lib/patient-messages";
import { ingredients } from "@/lib/clinical/medSafety";
import type { Prisma } from "@prisma/client";
import { RECONTACT_DAYS, REFILL_STALE_DAYS, refillsDue, type Refill } from "@/lib/recall";
import { AGREED, PRIMARY_PHONE, REMINDED, reminderInput } from "./appointments";
import { careGapsOf } from "./chart";
import { closedRecords } from "./access";
import { mustBeIds } from "@/lib/bound";

const DAY = 86_400_000;
export const RECALL_REASONS = { REFILL: "A medicine is running out", CHECK: "Care is overdue" } as const;
export type RecallReason = keyof typeof RECALL_REASONS;
const CHECK_LIMIT = 200;
const BOOKED_AHEAD_DAYS = 30; // a visit booked further ahead than this does not help someone whose tablets end this week
const SEEN_DAYS = 14; // seen this recently: the clinician has just decided what is needed
// Overdue care that brings a patient in: only what a visit settles. A vaccine the patient declined, or a medicine the
// clinician chose not to prescribe, would otherwise put the same person back on the list for ever; those stay on the chart.
const RECALL_GAPS = new Set(["dm-hba1c", "bp"]);

/** Patients the clinic may contact about a visit: alive, registered, not in a bed, record not restricted, and no visit waiting, coming up or just held. */
const eligible = (now: Date): Prisma.PatientWhereInput => ({
  deletedAt: null, deceasedBoolean: false, dateOfDeath: null, status: "ACTIVE", restricted: false,
  admissions: { none: { openPatientKey: { not: null } } },
  appointments: { none: { OR: [
    { status: "REQUESTED", createdAt: { gte: new Date(now.getTime() - BOOKED_AHEAD_DAYS * DAY) } }, // a request from the portal is waiting for a slot, whatever day was asked for; one nobody answered for a month no longer counts
    { status: { in: ["BOOKED", "ARRIVED"] }, start: { gte: new Date(now.getTime() - DAY), lte: new Date(now.getTime() + BOOKED_AHEAD_DAYS * DAY) } },
    { status: { in: ["ARRIVED", "FULFILLED"] }, start: { gte: new Date(now.getTime() - SEEN_DAYS * DAY) } },
  ] } },
});

// shortcut: overdue care per patient is kept in this process's memory for five minutes, so recording forty calls does not re-read two hundred charts forty times. A result filed meanwhile can take that long to remove a patient from the list (recording a contact always checks afresh). Store it nightly when a clinic has more than CHECK_LIMIT such patients
const gapCache = new Map<string, { until: number; titles: string[] }>();
async function overdueCare(id: string, now: Date, fresh: boolean) {
  const kept = gapCache.get(id);
  if (!fresh && kept && kept.until > Date.now()) return kept.titles;
  const titles = (await careGapsOf(id, now)).filter((g) => g.priority === "high" && RECALL_GAPS.has(g.id)).map((g) => g.title);
  if (gapCache.size > 2000) gapCache.clear();
  gapCache.set(id, { until: Date.now() + 5 * 60_000, titles });
  return titles;
}

type Due = { refills: Refill[]; checks: string[] };

/** Why each patient is due: for everyone eligible, or for the given patients only. */
async function due(now: Date, only?: string[]) {
  const patient = { ...eligible(now), ...(only ? { id: { in: only } } : {}) };
  const [orders, chronic] = await Promise.all([
    db.medicationRequest.findMany({
      where: { status: "ACTIVE", asNeeded: false, authoredOn: { gte: new Date(now.getTime() - (365 + REFILL_STALE_DAYS) * DAY) }, patient },
      select: { patientId: true, medicationDisplay: true, medicationCode: true, genericName: true, durationDays: true, authoredOn: true, dispenses: { select: { dispensedAt: true }, take: 1 },
        administrations: { orderBy: { recordedAt: "asc" }, take: 1, select: { admission: { select: { admittedAt: true } } } } },
    }),
    // shortcut: overdue care is worked out on each view for at most CHECK_LIMIT patients with a long-term condition, longest registered first; store it nightly when a clinic has more
    db.patient.findMany({ where: { ...patient, conditions: { some: { clinicalStatus: { in: ["ACTIVE", "RECURRENCE", "RELAPSE"] } } } }, orderBy: { createdAt: "asc" }, take: CHECK_LIMIT + 1, select: { id: true } }),
  ]);
  const byPatient = new Map<string, Due>();
  const at = (id: string) => byPatient.get(id) ?? byPatient.set(id, { refills: [], checks: [] }).get(id)!;
  // the supply is counted from the day it was handed over, or from the prescription when it was bought elsewhere
  // a medicine is known by what it contains, so another strength or brand of it counts as a renewal
  // shortcut: a name with a digit in it (Vitamin B12, B6) is cut at the digit by the shared ingredient reader, so two such medicines can be taken as one and a refill missed; fix it there, with the safety tests, when a clinic prescribes them for months at a time
  const contains = (o: { genericName: string | null; medicationDisplay: string; medicationCode: string }) =>
    [...new Set((o.genericName ? o.genericName.split(/[+/,]/) : [o.medicationDisplay]).flatMap(ingredients))].sort().join("+") || o.medicationCode;
  // an order written during a hospital stay, given on the ward and never handed over at the pharmacy was not a supply to take home.
  // A medicine the patient already took at home stays, even when the ward charted a dose of it
  // shortcut: a long-term medicine started on the ward and continued at home on the same order, bought outside, is not seen as running out; and an order written before the bed was assigned counts as a home supply. Link a prescription to its stay and mark discharge medicines when wards use this list
  const taken = orders.filter((o) => o.dispenses.length || !o.administrations[0] || o.authoredOn < o.administrations[0].admission.admittedAt);
  const supplies = taken.map((o) => ({ patientId: o.patientId, medicine: o.medicationDisplay, key: contains(o), durationDays: o.durationDays, start: o.dispenses[0]?.dispensedAt ?? o.authoredOn }));
  for (const [id, refills] of refillsDue(supplies, now)) at(id).refills = refills;
  const ids = chronic.slice(0, CHECK_LIMIT).map((p) => p.id);
  for (let n = 0; n < ids.length; n += 10) {
    await Promise.all(ids.slice(n, n + 10).map(async (id) => {
      const overdue = await overdueCare(id, now, !!only);
      if (overdue.length) at(id).checks = overdue;
    }));
  }
  return { byPatient, capped: chronic.length > CHECK_LIMIT };
}

const contact = (now: Date) => ({
  id: true, firstName: true, lastName: true, mrn: true, preferredLanguage: true, noReminders: true, deceasedBoolean: true, telecoms: PRIMARY_PHONE,
  messageConsents: { where: AGREED, select: { id: true, channel: true, number: true, notice: true } },
  recallContacts: { where: { at: { gte: new Date(now.getTime() - REFILL_STALE_DAYS * DAY) } }, orderBy: { at: "desc" as const }, take: 3, select: { outcome: true, note: true, byName: true, at: true } }, // last year's calls belong to another time the patient was due
});

/** How a patient may be contacted about a visit that is due: a call unless they asked not to be rung; a message only on a channel they agreed to, at the number on the record, after being told about these messages. */
function ways(p: { noReminders: boolean; telecoms: { value: string }[]; messageConsents: { id: string; channel: string; number: string | null; notice: string }[] }) {
  const phone = p.telecoms[0]?.value, mobile = mobileDigits(phone);
  return { phone, mobile, call: !!phone && !p.noReminders, messages: mobile ? p.messageConsents.filter((c) => c.number === mobile && coversRecall(c.notice)) : [] };
}
const settled = (last: { outcome: string; at: Date } | undefined, now: Date) => !!last && REMINDED.includes(last.outcome) && now.getTime() - last.at.getTime() < RECONTACT_DAYS * DAY;

/** Patients due a visit with none booked. Why (a medicine, a check, and when) is shown only to people who may read the chart; the desk sees that a visit is due. */
export async function recallList(actor: Actor, now = new Date()) {
  authorize(actor, "schedule:write");
  await audit(actor, { type: "read", action: "recall.list.view", resourceType: "Patient" });
  const clinical = can(actor, "clinical:read"), { byPatient, capped } = await due(now);
  const soonest = (id: string) => Math.min(Infinity, ...byPatient.get(id)!.refills.map((r) => r.runsOut.getTime()));
  const patients = await db.patient.findMany({ where: { id: { in: [...byPatient.keys()] } }, orderBy: [{ lastName: "asc" }, { firstName: "asc" }], select: contact(now) });
  // a clinician who may not open a patient's chart without a reason sees what the desk sees: that a visit is due
  const closed = clinical ? await closedRecords(actor, patients.map((p) => p.id)) : new Set<string>();
  const rows = patients.map((p) => {
    const d = byPatient.get(p.id)!, w = ways(p), clinical = !closed.has(p.id) && can(actor, "clinical:read");
    return {
      patient: { id: p.id, firstName: p.firstName, lastName: p.lastName, mrn: p.mrn, preferredLanguage: p.preferredLanguage },
      reasons: clinical ? [...(d.refills.length ? ["REFILL" as const] : []), ...(d.checks.length ? ["CHECK" as const] : [])] : undefined,
      runsOut: clinical && d.refills.length ? new Date(soonest(p.id)) : undefined,
      detail: clinical ? [...d.refills.map((r) => r.medicine), ...d.checks] : undefined,
      phone: w.phone, mobile: w.mobile, call: w.call, noCalls: p.noReminders, messages: w.messages.map((c) => c.channel),
      contacts: p.recallContacts, done: settled(p.recallContacts[0], now),
    };
  }).filter((r) => r.call || r.messages.length || !r.phone); // a patient who asked not to be rung and has not agreed to messages is left alone; one with no number stays, so it can be added
  const toContact = rows.filter((r) => !r.done);
  // soonest to run out first for people who may know why; for the desk the list stays in name order, so the order says nothing about the reason.
  // A row closed to the reader carries no date, so it sorts last with those that have none.
  const key = (r: (typeof rows)[number]) => r.runsOut?.getTime() ?? Infinity;
  return { toContact: clinical ? toContact.sort((a, b) => key(a) - key(b)) : toContact, contacted: rows.filter((r) => r.done), capped };
}

/** Record one call or message to a patient on the recall list. The reply carries no reason: it goes back to the browser of whoever recorded it. A patient who asked not to be rung is not rung, and a message goes only where the patient agreed to it. */
export async function recordRecall(actor: Actor, patientId: string, raw: unknown, now = new Date()) {
  authorize(actor, "schedule:write");
  mustBeIds(patientId);
  const i = reminderInput.parse(raw);
  const d = (await due(now, [patientId])).byPatient.get(patientId);
  const row = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${patientId} FOR UPDATE`; // two desks recording the same call take turns
    const p = await tx.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: contact(now) });
    if (!p) throw notFound("Patient not found.");
    if (p.deceasedBoolean) throw new AppError("This patient has died, so no contact is recorded.", 409);
    const w = ways(p), byMessage = i.outcome === "SMS" || i.outcome === "WHATSAPP";
    // the same answer for a patient who is not due and for one who is due but left off the list (asked not to be rung, no agreed message): the reply must not say which
    if (!d || (w.phone && !w.call && !w.messages.length)) throw new AppError("This patient is not on the recall list now. A visit may have been booked, or what was due may have been done, since the list was opened.", 409);
    const consent = byMessage ? w.messages.find((c) => c.channel === i.outcome) : undefined;
    if (byMessage && !consent) throw new AppError(`This patient has not agreed to ${MESSAGE_CHANNELS[i.outcome as keyof typeof MESSAGE_CHANNELS]} messages about a visit that is due, at the mobile number on the record.`, 409);
    if (!byMessage && !w.call) throw new AppError(p.noReminders ? "This patient asked not to be telephoned." : "There is no telephone number on the record.", 409);
    if (settled(p.recallContacts[0], now)) throw new AppError("This patient has already been contacted about this visit.", 409);
    return tx.recallContact.create({ data: { patientId, reasons: [...(d.refills.length ? ["REFILL"] : []), ...(d.checks.length ? ["CHECK"] : [])], outcome: i.outcome, note: i.note, consentId: consent?.id, byId: actor.id, byName: actor.name } });
  });
  await audit(actor, { type: "create", action: "recall.contact", resourceType: "Patient", resourceId: patientId, patientId, detail: i.outcome.toLowerCase().replace("_", " ") }); // the outcome only: the note stays on the list
  return { id: row.id }; // not the row: it holds the reason, which the desk is not told
}
