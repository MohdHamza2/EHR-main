// In-patient care: wards, beds, admission, transfer and discharge.
// A bed is "occupied" only because an open admission points at it; nothing stores that separately, so the
// board cannot disagree with the stays. The database refuses a second open stay for one patient or one bed.
import { z } from "zod";
import { mustBeIds, textId } from "@/lib/bound";
import { db } from "@/lib/db";
import { audit, WITH_AUDIT } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { news2, observationsOverdue, stayDays } from "@/lib/clinical/scores";
import { BRAND } from "@/lib/brand";
import { buildAdt } from "@/lib/hl7";
import { identityOf } from "@/lib/ai/deidentify";
import { draftLetter } from "@/lib/ai/tasks";
import { assertChartAccess, assertNotDied, closedRecords, outsideTeam, teamOnly } from "./access";
import { dayOf } from "@/lib/death";
import { reportWardDeath } from "./deaths";
import { chartFacts, chartForTask, toScoreInput, toVitalSets } from "./chart";

export const WARD_KINDS = { GENERAL: "General", ICU: "Intensive care", MATERNITY: "Maternity", PAEDIATRIC: "Paediatric", ISOLATION: "Isolation" } as const;
export const DISPOSITIONS = { HOME: "Home", TRANSFERRED: "Transferred to another hospital", LEFT_AGAINST_ADVICE: "Left against medical advice", DIED: "Died" } as const;
const DAY = 24 * 3600 * 1000;
const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const unique = (e: { code?: string; meta?: { target?: unknown } }, column: string) => e.code === "P2002" && String(e.meta?.target ?? "").includes(column);

// ─── Wards and beds (set-up; no patient data) ─────────────────────────────────
const wardInput = z.object({ name: z.string().trim().min(2, "Name the ward").max(60), kind: z.enum(Object.keys(WARD_KINDS) as [keyof typeof WARD_KINDS]), beds: z.coerce.number().int().min(1, "A ward needs at least one bed").max(60) });

export async function createWard(actor: Actor, raw: unknown) {
  authorize(actor, "wards:manage");
  const i = wardInput.parse(raw);
  const ward = await db.ward.create({ data: { name: i.name, kind: i.kind, beds: { create: Array.from({ length: i.beds }, (_, n) => ({ label: String(n + 1) })) } } }).catch((e) => {
    if (unique(e, "name")) throw new AppError("A ward with that name already exists.", 409);
    throw e;
  });
  await audit(actor, { type: "create", action: "ward.create", resourceType: "Ward", resourceId: ward.id, detail: `${i.name}, ${i.beds} bed(s)` });
}

export async function addBeds(actor: Actor, wardId: string, raw: unknown) {
  authorize(actor, "wards:manage");
  mustBeIds(wardId);
  const { count } = z.object({ count: z.coerce.number().int().min(1).max(30) }).parse(raw);
  const ward = await db.ward.findUnique({ where: { id: wardId }, include: { beds: { select: { label: true } } } });
  if (!ward) throw notFound("Ward not found.");
  const next = Math.max(0, ...ward.beds.map((b) => Number(b.label) || 0)) + 1;
  await db.bed.createMany({ data: Array.from({ length: count }, (_, n) => ({ wardId, label: String(next + n) })) });
  await audit(actor, { type: "update", action: "ward.beds.add", resourceType: "Ward", resourceId: wardId, detail: `${count} bed(s)` });
}

/** For administrators: wards and how many beds each has. Nothing about who is in them. */
export async function wardSetup(actor: Actor) {
  authorize(actor, "wards:manage");
  const wards = await db.ward.findMany({ orderBy: { name: "asc" }, include: { beds: { select: { status: true, admissions: { where: { status: "ADMITTED" }, select: { id: true } } } } } });
  const roster = await db.wardStaff.findMany({ orderBy: { addedAt: "asc" }, select: { id: true, wardId: true, userId: true, user: { select: { name: true, isActive: true } } } });
  return wards.map((w) => ({ id: w.id, name: w.name, kind: w.kind, beds: w.beds.length, occupied: w.beds.filter((b) => b.admissions.length).length, outOfService: w.beds.filter((b) => b.status === "OUT_OF_SERVICE").length, staff: roster.filter((r) => r.wardId === w.id) }));
}

/** Nurses with an account, to fill a ward's roster from. */
export async function rosterChoices(actor: Actor) {
  authorize(actor, "wards:manage");
  return db.user.findMany({ where: { role: "NURSE", isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } });
}

/**
 * A ward's roster: the nurses who work there. Where the clinic uses care-team access, a ward with a roster opens its patients' charts to
 * those nurses without a reason, and asks any other nurse for one. It is kept by whoever sets up the wards, who reads no chart, so no
 * nurse puts herself on a ward.
 */
export async function addToRoster(actor: Actor, wardId: string, raw: unknown) {
  authorize(actor, "wards:manage");
  mustBeIds(wardId);
  const { userId } = z.object({ userId: z.string().min(1, "Choose a nurse") }).parse(raw);
  const ward = await db.ward.findUnique({ where: { id: wardId }, select: { name: true } });
  if (!ward) throw notFound("Ward not found.");
  const nurse = await db.user.findFirst({ where: { id: userId, role: "NURSE", isActive: true }, select: { name: true } });
  if (!nurse) throw new AppError("Choose a nurse from the list.", 400);
  const { count } = await db.wardStaff.createMany({ data: [{ wardId, userId, addedById: actor.id, addedByName: actor.name }], skipDuplicates: true });
  if (!count) throw new AppError("That nurse is already on this ward's roster.", 409);
  await audit(actor, { type: "create", action: "ward.roster.add", resourceType: "Ward", resourceId: wardId, detail: `${nurse.name} on ${ward.name}` });
}

export async function removeFromRoster(actor: Actor, wardId: string, entryId: string) {
  authorize(actor, "wards:manage");
  mustBeIds(wardId, entryId);
  const entry = await db.wardStaff.findFirst({ where: { id: z.string().parse(entryId), wardId }, select: { id: true, user: { select: { name: true } }, ward: { select: { name: true } } } });
  if (!entry) throw notFound("That name is no longer on the roster.");
  await db.wardStaff.deleteMany({ where: { id: entry.id } });
  await audit(actor, { type: "delete", action: "ward.roster.remove", resourceType: "Ward", resourceId: wardId, detail: `${entry.user.name} off ${entry.ward.name}` });
}

// ─── The bed board ────────────────────────────────────────────────────────────
/** Every ward with its beds, who is in each, and for each in-patient the latest early-warning score and whether observations are late. */
export async function bedBoard(actor: Actor) {
  authorize(actor, "inpatient:read");
  await audit(actor, { type: "read", action: "inpatient.board.view", resourceType: "Admission" });
  const wards = await db.ward.findMany({
    where: { isActive: true }, orderBy: { name: "asc" },
    include: { beds: { include: { admissions: { where: { status: "ADMITTED" }, take: 1, include: { patient: { select: { id: true, firstName: true, lastName: true, mrn: true, restricted: true } } } } } } },
  });
  const patientIds = wards.flatMap((w) => w.beds.flatMap((b) => b.admissions.map((a) => a.patientId)));
  const obs = patientIds.length
    ? await db.observation.findMany({ where: { patientId: { in: patientIds }, category: "vital-signs", status: "FINAL", effectiveDateTime: { gte: new Date(Date.now() - DAY) } }, select: { patientId: true, code: true, effectiveDateTime: true, valueQuantity: true, valueString: true } })
    : [];
  const now = new Date();
  // A restricted record this person has not opened with a reason: the board still shows who is in the bed and their early-warning score, not why they were admitted
  const closed = await closedRecords(actor, patientIds);
  return wards.map((w) => ({
    id: w.id, name: w.name, kind: w.kind,
    beds: w.beds.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })).map((b) => {
      const stay = b.admissions[0];
      const latest = stay && toVitalSets(obs.filter((o) => o.patientId === stay.patientId))[0];
      const last = latest && { at: latest.at, news2: news2(toScoreInput(latest)) };
      return { id: b.id, label: b.label, status: b.status, stay: stay && { id: stay.id, patient: stay.patient, closed: closed.has(stay.patientId), reason: closed.has(stay.patientId) ? "Not shown: open the chart first, with a reason" : stay.reason, attendingName: stay.attendingName, admittedAt: stay.admittedAt, expectedDischarge: stay.expectedDischarge, day: stayDays(stay.admittedAt, now), last, overdue: observationsOverdue(last, now) } };
    }),
  }));
}

/** Free beds, for the admit and transfer forms. */
export async function freeBeds(actor: Actor) {
  authorize(actor, "inpatient:read");
  const beds = await db.bed.findMany({ where: { status: "AVAILABLE", ward: { isActive: true }, admissions: { none: { status: "ADMITTED" } } }, include: { ward: { select: { name: true } } } });
  return beds.map((b) => ({ id: b.id, label: `${b.ward.name} · bed ${b.label}` })).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}

export async function setBedStatus(actor: Actor, bedId: string, raw: unknown) {
  authorize(actor, "inpatient:manage");
  // checked here too, not only in the action: in this function an object in the id's place would mean every record
  bedId = textId.parse(bedId);
  const status = z.enum(["AVAILABLE", "CLEANING", "OUT_OF_SERVICE"]).parse(raw);
  const { count } = await db.bed.updateMany({ where: { id: bedId, admissions: { none: { status: "ADMITTED" } } }, data: { status } });
  if (!count) throw new AppError("That bed is occupied or no longer exists.", 409);
  await audit(actor, { type: "update", action: "bed.status", resourceType: "Bed", resourceId: bedId, detail: status });
}

// ─── Admission, transfer, discharge ───────────────────────────────────────────
const admitInput = z.object({
  bedId: z.string().min(1, "Choose a bed"),
  reason: z.string().trim().min(3, "Give the reason for admission").max(300),
  diagnosis: optional(200),
  attendingName: optional(100),
  attendingId: optional(40),
  expectedDischarge: z.preprocess((v) => v || undefined, z.coerce.date().optional()),
});

/** Physicians with an account, to choose the attending physician from when a patient is admitted. */
export async function attendingChoices(actor: Actor) {
  authorize(actor, "inpatient:manage");
  return db.user.findMany({ where: { role: "PHYSICIAN", isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } });
}

export async function admit(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "inpatient:manage");
  mustBeIds(patientId);
  await assertChartAccess(actor, patientId); // a restricted record needs a stated reason before anything is written to it
  const { attendingId: chosen, ...i } = admitInput.parse(raw);
  // the attending by account: the physician chosen, or, as before, whoever admits when no name was given. So a stay made here always stores an account, and only a name sent in words is matched by name.
  const attending = chosen ? await db.user.findFirst({ where: { id: chosen, role: "PHYSICIAN", isActive: true }, select: { id: true, name: true } }) : !i.attendingName ? { id: actor.id, name: actor.name } : null;
  if (chosen && !attending) throw new AppError("Choose the attending physician from the list.", 400);
  if (!(await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { id: true } }))) throw notFound("Patient not found.");
  await assertNotDied(patientId, "they cannot be admitted");
  const bed = await db.bed.findFirst({ where: { id: i.bedId, status: "AVAILABLE", ward: { isActive: true } }, include: { ward: { select: { name: true } } } });
  if (!bed) throw new AppError("That bed is not available. Choose another.", 409);
  const stay = await db.admission.create({
    data: { patientId, ...i, attendingName: attending?.name ?? i.attendingName ?? actor.name, attendingId: attending?.id ?? null, admittedById: actor.id, admittedByName: actor.name, openPatientKey: patientId, openBedKey: i.bedId },
  }).catch((e) => {
    if (unique(e, "openPatientKey")) throw new AppError("This patient is already admitted. Open the current stay to move or discharge them.", 409);
    if (unique(e, "openBedKey")) throw new AppError("That bed has just been taken. Choose another.", 409);
    throw e;
  });
  await audit(actor, { type: "create", action: "inpatient.admit", resourceType: "Admission", resourceId: stay.id, patientId, detail: `${bed.ward.name} bed ${bed.label} · attending ${stay.attendingName}` });
  return stay;
}

const openStay = (id: string) => db.admission.findFirst({ where: { id, status: "ADMITTED" }, include: { bed: { include: { ward: { select: { name: true } } } } } });

// shortcut: a nurse who opened the chart with a reason may move the patient, also into her own ward, and is then on its team for the stay. It is audited and the patient sees both steps; refuse it (as setAttending does) if a clinic wants moves made by the sending ward only.
export async function transfer(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "inpatient:manage");
  mustBeIds(id);
  const i = z.object({ bedId: z.string().min(1, "Choose a bed"), reason: optional(200) }).parse(raw);
  const stay = await openStay(id);
  if (!stay) throw new AppError("This stay has ended or does not exist.", 409);
  await assertChartAccess(actor, stay.patientId);
  const to = await db.bed.findFirst({ where: { id: i.bedId, status: "AVAILABLE", ward: { isActive: true } }, include: { ward: { select: { name: true } } } });
  if (!to || to.id === stay.bedId) throw new AppError("That bed is not available. Choose another.", 409);
  const from = `${stay.bed.ward.name} bed ${stay.bed.label}`, dest = `${to.ward.name} bed ${to.label}`;
  await db.$transaction([
    // Conditional on the stay still being open in the bed we read: a discharge or another move in between changes nothing here
    db.admission.update({ where: { id, openBedKey: stay.bedId }, data: { bedId: to.id, openBedKey: to.id } }),
    db.bedTransfer.create({ data: { admissionId: id, fromLabel: from, toLabel: dest, reason: i.reason, movedByName: actor.name } }),
    db.bed.update({ where: { id: stay.bedId }, data: { status: "CLEANING" } }),
  ]).catch((e) => {
    if (unique(e, "openBedKey")) throw new AppError("That bed has just been taken. Choose another.", 409);
    if (e.code === "P2025") throw new AppError("This stay changed while you were working. Reload and try again.", 409);
    throw e;
  });
  await audit(actor, { type: "update", action: "inpatient.transfer", resourceType: "Admission", resourceId: id, patientId: stay.patientId, detail: `${from} to ${dest}` });
}

const dischargeInput = z.object({
  disposition: z.enum(Object.keys(DISPOSITIONS) as [keyof typeof DISPOSITIONS]),
  dischargeSummary: z.string().trim().min(20, "Write the discharge summary before ending the stay").max(8000),
  followUp: optional(600),
  aiDrafted: z.preprocess((v) => v === "true" || v === true, z.boolean()),
  diedAt: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Give the time of death as a date and a time").optional()),
});

/** End the stay. The summary is the physician's: an AI draft only fills the box, and discharging is what signs it. */
export async function discharge(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "inpatient:discharge");
  mustBeIds(id);
  const i = dischargeInput.parse(raw);
  const stay = await openStay(id);
  if (!stay) throw new AppError("This stay has already ended.", 409);
  await assertChartAccess(actor, stay.patientId);
  const now = new Date(), diedAt = i.disposition === "DIED" && i.diedAt ? new Date(`${i.diedAt}:00`) : now;
  // the field gives whole minutes, so the stay's start is taken to the minute too; a day that does not exist is not rolled into the next month
  if (Number.isNaN(diedAt.getTime()) || diedAt > now || diedAt.getTime() < Math.floor(stay.admittedAt.getTime() / 60_000) * 60_000 || (i.disposition === "DIED" && i.diedAt && dayOf(diedAt) !== i.diedAt.slice(0, 10))) throw new AppError("The time of death has to be during this stay, and not in the future.", 400);
  // One step, and only if the patient is still in the bed we read: a move in between must not leave the wrong bed marked for cleaning
  const count = await db.$transaction(async (tx) => {
    const ended = await tx.admission.updateMany({
      where: { id, status: "ADMITTED", openBedKey: stay.bedId },
      data: { status: "DISCHARGED", openPatientKey: null, openBedKey: null, dischargedAt: new Date(), dischargedByName: actor.name, disposition: i.disposition, dischargeSummary: i.dischargeSummary, followUp: i.followUp, summaryAiDrafted: i.aiDrafted },
    });
    if (ended.count) await tx.bed.update({ where: { id: stay.bedId }, data: { status: "CLEANING" } });
    // reminders, messages and the recall list stop for this patient now; the portal account and booked visits wait for a second person to confirm
    const death = ended.count && i.disposition === "DIED" ? await reportWardDeath(tx, actor, stay.patientId, diedAt) : null;
    // written with the discharge: a stay that has ended cannot be ended again to write its entries later
    if (ended.count) await audit(actor, { type: "update", action: "inpatient.discharge", resourceType: "Admission", resourceId: id, patientId: stay.patientId, detail: `${i.disposition}${i.aiDrafted ? ", summary started from an AI draft" : ""}` }, tx);
    if (death) await audit(actor, { type: "create", action: "death.record", resourceType: "DeathRecord", resourceId: death.id, patientId: stay.patientId, detail: `died ${dayOf(diedAt)}, from the hospital stay; waiting for a second person` }, tx);
    return ended.count;
  }, WITH_AUDIT);
  if (!count) throw new AppError("This stay changed while you were working. Reload and try again.", 409);
}

/**
 * Another physician takes over a patient in hospital. Done by someone already looking after the patient, for a colleague:
 * where the clinic uses care-team access, a reason alone is not enough, and nobody names themself.
 */
export async function setAttending(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "inpatient:manage");
  mustBeIds(id);
  const { attendingId } = z.object({ attendingId: z.string().min(1, "Choose the attending physician") }).parse(raw);
  const stay = await openStay(id);
  if (!stay) throw new AppError("This stay has ended or does not exist.", 409);
  await assertChartAccess(actor, stay.patientId);
  if (await outsideTeam(actor, stay.patientId)) throw new AppError("Only a person on this patient's care team can hand the patient over to another physician.", 403);
  if (teamOnly(actor) && attendingId === actor.id) throw new AppError("You cannot name yourself as the attending physician. Ask the present attending or a nurse of the ward.", 400);
  const next = await db.user.findFirst({ where: { id: attendingId, role: "PHYSICIAN", isActive: true }, select: { id: true, name: true } });
  if (!next) throw new AppError("Choose the attending physician from the list.", 400);
  if (next.id === stay.attendingId) throw new AppError(`${next.name} is already the attending physician.`, 409);
  // only while the stay is still open in the bed we read, under the attending we read: two handovers at once do not both go through
  const { count } = await db.admission.updateMany({ where: { id, status: "ADMITTED", openBedKey: stay.bedId, attendingId: stay.attendingId }, data: { attendingId: next.id, attendingName: next.name } });
  if (!count) throw new AppError("This stay was changed a moment ago. Reload and try again.", 409);
  await audit(actor, { type: "update", action: "inpatient.attending.change", resourceType: "Admission", resourceId: id, patientId: stay.patientId, detail: `Attending physician: ${next.name} (was ${stay.attendingName})` });
  // a physician who was on the team only as the attending can no longer open this stay: the page sends them back to the wards
  return { open: !(await outsideTeam(actor, stay.patientId)) };
}

/** Whose stay this is, so the page can send a reader who must first give a reason to the right chart. */
export async function stayPatient(actor: Actor, id: string) {
  authorize(actor, "inpatient:read");
  mustBeIds(id);
  const stay = await db.admission.findFirst({ where: { id, patient: { deletedAt: null } }, select: { patientId: true } });
  if (!stay) throw notFound("Stay not found.");
  await audit(actor, { type: "read", action: "inpatient.stay.locate", resourceType: "Admission", resourceId: id, patientId: stay.patientId });
  return stay.patientId;
}

/** One stay with its moves, for the stay page and the printed summary. */
export async function getStay(actor: Actor, id: string) {
  authorize(actor, "inpatient:read");
  mustBeIds(id);
  const stay = await db.admission.findFirst({
    where: { id, patient: { deletedAt: null } },
    include: { bed: { include: { ward: true } }, transfers: { orderBy: { movedAt: "asc" } }, patient: { select: { id: true, firstName: true, lastName: true, mrn: true, dateOfBirth: true, gender: true } } },
  });
  if (!stay) throw notFound("Stay not found.");
  await assertChartAccess(actor, stay.patientId);
  await audit(actor, { type: "read", action: "inpatient.stay.view", resourceType: "Admission", resourceId: id, patientId: stay.patientId });
  return { ...stay, days: stayDays(stay.admittedAt, stay.dischargedAt ?? stay.withdrawnAt ?? new Date()) };
}

/** A patient's stays, newest first, for the chart. */
export async function staysOf(actor: Actor, patientId: string) {
  authorize(actor, "inpatient:read");
  mustBeIds(patientId);
  await assertChartAccess(actor, patientId);
  return db.admission.findMany({ where: { patientId }, orderBy: { admittedAt: "desc" }, take: 20, include: { bed: { include: { ward: { select: { name: true } } } } } });
}

/** Facts a discharge summary may use: the chart, the stay, and the notes written during it. */
export async function draftDischargeSummary(actor: Actor, id: string) {
  authorize(actor, "inpatient:discharge");
  mustBeIds(id);
  authorize(actor, "ai:use");
  const stay = await openStay(id);
  if (!stay) throw new AppError("This stay has already ended.", 409);
  await assertChartAccess(actor, stay.patientId);
  const chart = await chartForTask(stay.patientId);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const facts = [
    { id: "H1", text: `Admitted on ${day(stay.admittedAt)} to ${stay.bed.ward.name}. Reason for admission: ${stay.reason}` },
    ...(stay.diagnosis ? [{ id: "H2", text: `Working diagnosis: ${stay.diagnosis}` }] : []),
    { id: "H3", text: `Day ${stayDays(stay.admittedAt)} of the stay. Attending: ${stay.attendingName}` },
    ...chart.notes.filter((n) => n.createdAt >= stay.admittedAt && n.status === "SIGNED").slice(0, 6).map((n, k) => ({ id: `N${k + 1}`, text: `Signed note on ${day(n.createdAt)}. Assessment: ${n.assessment || "none"}. Plan: ${n.plan || "none"}`.slice(0, 700) })),
    ...chartFacts(chart),
  ];
  await audit(actor, { type: "ai", action: "inpatient.summary.ai-draft", resourceType: "Admission", resourceId: id, patientId: stay.patientId });
  return draftLetter({ userId: actor.id, patientId: stay.patientId, identity: identityOf(chart) }, "discharge", facts);
}

const withdrawInput = z.object({ reason: z.string().trim().min(5, "Say why this stay is withdrawn").max(300) });

/**
 * A stay entered for the wrong patient is withdrawn, not deleted: it stays on the record, marked, and no longer counts as a
 * stay (the bed is free, nothing is billed, and it is not proof that the patient was alive that day). Only while nothing has
 * been charted in it: a dose or a fluid entry belongs to someone, and moving it is not something a button should do.
 */
export async function withdrawStay(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "inpatient:manage");
  // checked here too, not only in the action: in this function an object in the id's place would mean every record
  id = textId.parse(id);
  const i = withdrawInput.parse(raw);
  const stay = await db.admission.findFirst({
    where: { id, patient: { deletedAt: null } },
    select: { patientId: true, status: true, disposition: true, patient: { select: { deceasedBoolean: true } }, _count: { select: { doses: true, doseChecks: true, fluids: true, handovers: true, carePlan: true } } },
  });
  if (!stay) throw notFound("Stay not found.");
  await assertChartAccess(actor, stay.patientId);
  if (stay.status === "WITHDRAWN") throw new AppError("This stay has already been withdrawn.", 409);
  if (stay.status === "DISCHARGED") authorize(actor, "inpatient:discharge"); // a physician signed its summary, so a physician withdraws it
  const c = stay._count;
  if (c.doses + c.doseChecks + c.fluids + c.handovers + c.carePlan > 0) throw new AppError("A dose, a second check, a fluid entry, a handover or a care plan need has been charted in this stay, so it cannot be withdrawn. End the stay and say in the summary what happened.", 409);
  if (stay.disposition === "DIED" && stay.patient.deceasedBoolean) throw new AppError("This stay ended with the patient's death. Correct the death record on the patient's page first.", 409);
  if (await db.invoiceLine.count({ where: { sourceRef: `bed:${id}` } })) throw new AppError("This stay is on a bill, so it cannot be withdrawn.", 409);
  // shortcut: a dose, second check, fluid entry or handover charted between these checks and the end of the transaction below lands on a withdrawn stay, and a bill line can be added then (the stay is held while the withdrawal waits for the audit trail: milliseconds as a rule, 30 seconds at most); lock the stay and look at it again in the nursing and billing writes, as the care plan does, when a ward runs many hands at once
  const nothing = { none: {} };
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Admission" WHERE id = ${id} FOR UPDATE`; // wait for anyone writing to this stay's care plan, so the check below sees what they wrote
    const { count } = await tx.admission.updateMany({
      where: { id, status: stay.status, doses: nothing, doseChecks: nothing, fluids: nothing, handovers: nothing, carePlan: nothing }, // nothing charted since it was read
      data: { status: "WITHDRAWN", openPatientKey: null, openBedKey: null, withdrawnAt: new Date(), withdrawnByName: actor.name, withdrawnReason: i.reason },
    });
    if (!count) throw new AppError("This stay changed while you were working. Reload and try again.", 409);
    await audit(actor, { type: "update", action: "inpatient.stay.withdraw", resourceType: "Admission", resourceId: id, patientId: stay.patientId, detail: i.reason }, tx);
  }, WITH_AUDIT);
}

/** The stay as an HL7 v2 message for another system: cancelled (A11) once withdrawn, discharge (A03) once discharged, otherwise the last bed move (A02) or the admission (A01). */
export async function adtMessage(actor: Actor, id: string) {
  mustBeIds(id);
  const stay = await getStay(actor, id);
  const move = stay.status === "ADMITTED" ? stay.transfers.at(-1) : undefined;
  const event = stay.status === "WITHDRAWN" ? "A11" : stay.status === "DISCHARGED" ? "A03" : move ? "A02" : "A01";
  const at = stay.withdrawnAt ?? stay.dischargedAt ?? move?.movedAt ?? stay.admittedAt;
  const [priorWard, priorBed] = move?.fromLabel.split(/ bed (?=[^ ]+$)/) ?? []; // written by transfer() as "<ward> bed <label>"
  await audit(actor, { type: "export", action: "hl7.adt.export", resourceType: "Admission", resourceId: id, patientId: stay.patientId, detail: event });
  return {
    filename: `${stay.patient.mrn}-${event}.hl7`,
    body: buildAdt({
      event, at, controlId: `${event}${at.getTime().toString(36)}${id.slice(-8)}`, sender: { app: BRAND.short, facility: BRAND.name },
      patient: { mrn: stay.patient.mrn, familyName: stay.patient.lastName, givenName: stay.patient.firstName, dateOfBirth: stay.patient.dateOfBirth, gender: stay.patient.gender },
      visit: { number: stay.id, ward: stay.bed.ward.name, bed: stay.bed.label, priorWard, priorBed, attending: stay.attendingName, reason: stay.reason, admittedAt: stay.admittedAt, dischargedAt: stay.dischargedAt, disposition: stay.disposition },
    }),
  };
}
