// Laboratory: clinicians order tests, the bench collects and enters results, and results from an
// outside lab arrive as HL7 messages. The bench role sees who the sample belongs to and nothing else of the chart.
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { afterDeath } from "@/lib/death";
import { findReportTest, isolatesOf, kindOf, MAX_REPORT_TEXT, parseIsolates, REPORT_KINDS, type Isolate, type ReportKind } from "@/lib/labReport";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { assertChartAccess, assertNotDied, closedRecords } from "./access";
import { findLabTest, interpretLab } from "@/lib/clinical/catalog";
import { BRAND } from "@/lib/brand";
import { buildOml, parseOru, sameUnit } from "@/lib/hl7";
import { convertToCatalogue } from "@/lib/clinical/units";
import { knownTest, labResultData } from "./clinical";
import { mustBeIds } from "@/lib/bound";

const orderInput = z.object({
  tests: z.array(z.string()).min(1, "Choose at least one test").max(15).transform((names, ctx) => {
    const known = [...new Set(names.map((n) => findLabTest(n)?.name ?? findReportTest(n)))];
    if (known.includes(undefined)) ctx.addIssue({ code: "custom", message: "Choose tests from the list" });
    return known as string[];
  }),
  priority: z.enum(["ROUTINE", "URGENT"]).default("ROUTINE"),
  reason: z.string().trim().max(300).optional().transform((v) => v || undefined),
});

export async function orderLabs(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "labs:order");
  mustBeIds(patientId);
  await assertChartAccess(actor, patientId); // a restricted record needs a stated reason before anything is written to it
  const i = orderInput.parse(raw);
  if (!(await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { id: true } }))) throw notFound("Patient not found.");
  await assertNotDied(patientId, "tests cannot be ordered");
  const order = await db.labOrder.create({ data: { patientId, ...i, orderedById: actor.id, orderedByName: actor.name } });
  await audit(actor, { type: "create", action: "lab.order", resourceType: "LabOrder", resourceId: order.id, patientId, detail: `${i.tests.length} test(s), ${i.priority.toLowerCase()}` });
  return order;
}

export async function cancelLabOrder(actor: Actor, id: string) {
  authorize(actor, "labs:order");
  mustBeIds(id);
  const mine = await db.labOrder.findUnique({ where: { id }, select: { patientId: true } });
  if (!mine) throw notFound("Order not found.");
  await assertChartAccess(actor, mine.patientId);
  const { count } = await db.labOrder.updateMany({ where: { id, status: { in: ["ORDERED", "COLLECTED"] } }, data: { status: "CANCELLED" } });
  if (!count) throw new AppError("This order is already resulted or cancelled.", 409);
  const order = await db.labOrder.findUniqueOrThrow({ where: { id } });
  await audit(actor, { type: "update", action: "lab.order.cancel", resourceType: "LabOrder", resourceId: id, patientId: order.patientId });
}

const benchPatient = { select: { firstName: true, lastName: true, mrn: true, dateOfBirth: true, gender: true } } as const;

/** Open orders for the bench, urgent first then oldest. */
export async function labQueue(actor: Actor) {
  authorize(actor, "labs:process");
  await audit(actor, { type: "read", action: "lab.queue.view", resourceType: "LabOrder" });
  const orders = await db.labOrder.findMany({ where: { status: { in: ["ORDERED", "COLLECTED"] }, patient: { deletedAt: null } }, orderBy: [{ priority: "desc" }, { orderedAt: "asc" }], take: 200, include: { patient: benchPatient } });
  const ids = orders.map((o) => o.id);
  const done = [...(await db.labResult.findMany({ where: { orderId: { in: ids } }, select: { orderId: true, testName: true } })), ...(await db.labReport.findMany({ where: { orderId: { in: ids }, status: { not: "PRELIMINARY" } }, select: { orderId: true, testName: true } }))];
  // the bench is told, so no new sample is taken; an order stays listed, because a sample drawn before the death is still reported
  const died = new Set((await db.patient.findMany({ where: { id: { in: orders.map((o) => o.patientId) }, dateOfDeath: { not: null } }, select: { id: true } })).map((p) => p.id));
  return orders.map((o) => ({ ...o, died: died.has(o.patientId), pending: o.tests.filter((t) => !done.some((d) => d.orderId === o.id && d.testName === t)) }));
}

export async function markCollected(actor: Actor, id: string) {
  authorize(actor, "labs:process");
  mustBeIds(id);
  const asked = await db.labOrder.findUnique({ where: { id }, select: { patientId: true } });
  if (asked) await assertNotDied(asked.patientId, "no new sample is taken"); // a sample already taken is still reported, from the same row
  const { count } = await db.labOrder.updateMany({ where: { id, status: "ORDERED" }, data: { status: "COLLECTED", collectedAt: new Date(), collectedByName: actor.name } });
  if (!count) throw new AppError("This sample is already collected, resulted or cancelled.", 409);
  const order = await db.labOrder.findUniqueOrThrow({ where: { id } });
  await audit(actor, { type: "update", action: "lab.order.collect", resourceType: "LabOrder", resourceId: id, patientId: order.patientId });
}

const takenAt = z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.date({ error: "Give the date and time the sample was taken" }).optional());
const WEEK = 7 * 24 * 3600 * 1000;

/**
 * When the sample of an order was taken. An order ticked as collected keeps that time. Otherwise it is what the bench says, or this moment:
 * not in the future, not long before the order, and never after a death on the record, where the bench has to say it.
 */
async function sampleTime(tx: Prisma.TransactionClient, order: { collectedAt: Date | null; orderedAt: Date; patientId: string }, given: Date | undefined, now: Date): Promise<Date> {
  if (order.collectedAt) return order.collectedAt;
  if (given && given > now) throw new AppError("The sample cannot have been taken in the future.", 400);
  if (given && given.getTime() < order.orderedAt.getTime() - WEEK) throw new AppError("That is more than a week before the test was ordered. Check the date the sample was taken.", 400);
  await tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${order.patientId} FOR UPDATE`; // in turn with a death being confirmed: a blank time is not filed as "now" just after it
  const patient = await tx.patient.findUniqueOrThrow({ where: { id: order.patientId }, select: { dateOfDeath: true, deathRecords: { where: { outcome: "CONFIRMED", diedAt: { not: null } }, orderBy: { decidedAt: "desc" }, take: 1, select: { timeKnown: true } } } });
  if (patient.dateOfDeath) {
    if (!given) throw new AppError("This patient has died. Say when the sample was taken: a result is filed only for a sample taken before the death.", 400);
    if (afterDeath(given, patient.dateOfDeath, patient.deathRecords[0]?.timeKnown !== false)) throw new AppError("That is after the patient's death on the record, and no sample is taken after a death. Check the time, or ask for a correction on the patient's record.", 409);
  }
  return given ?? now;
}

const number = z.preprocess((v) => (v === "" || v === undefined || v === null ? undefined : Number(v)), z.number().finite().optional());

/** Enter values for some or all tests of an order. The order closes when every test has a result. */
export async function enterResults(actor: Actor, id: string, raw: Record<string, unknown>) {
  authorize(actor, "labs:process");
  mustBeIds(id);
  const r = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "LabOrder" WHERE id = ${id} FOR UPDATE`; // two people saving the same order take turns, so a test cannot be filed twice
    const order = await tx.labOrder.findUnique({ where: { id } });
    if (!order) throw notFound("Order not found.");
    if (order.status === "RESULTED" || order.status === "CANCELLED") throw new AppError("This order is closed.", 409);
    const already = [...new Set([...(await tx.labResult.findMany({ where: { orderId: id }, select: { testName: true } })), ...(await tx.labReport.findMany({ where: { orderId: id, status: { not: "PRELIMINARY" } }, select: { testName: true } }))].map((x) => x.testName))];
    const entries = order.tests.filter((t) => !already.includes(t) && findLabTest(t)).flatMap((t) => {
      const value = number.parse(raw[`value:${t}`]);
      return value === undefined ? [] : [{ testName: t, value }];
    });
    if (entries.length === 0) throw new AppError("Enter at least one value.", 400);
    const collectedAt = await sampleTime(tx, order, takenAt.parse(raw.collectedAt), new Date());
    const closes = already.length + entries.length === order.tests.length;
    const saved = await Promise.all(entries.map((e) => tx.labResult.create({ data: labResultData(order.patientId, actor.id, { ...e, collectedAt, orderId: id }) })));
    await tx.labOrder.update({ where: { id }, data: { collectedAt, collectedByName: order.collectedByName ?? actor.name, ...(closes ? { status: "RESULTED", resultedAt: new Date() } : { status: "COLLECTED" }) } });
    return { patientId: order.patientId, saved: saved.length, abnormal: saved.filter((x) => x.isAbnormal).length, critical: saved.filter((x) => x.isCritical).length, closed: closes };
  });
  await audit(actor, { type: "create", action: "lab.order.result", resourceType: "LabOrder", resourceId: id, patientId: r.patientId, detail: `${r.saved} result(s), ${r.abnormal} abnormal, ${r.critical} critical` });
  return { saved: r.saved, abnormal: r.abnormal, critical: r.critical, closed: r.closed };
}

/**
 * Import one HL7 v2 result message (ORU^R01) from an outside laboratory or analyser.
 * The patient must match on record number AND date of birth: two identifiers, so a mistyped number cannot file
 * results in the wrong chart. A message without a valid date of birth is refused.
 * A catalogue test reported in another unit is converted only when the pair is on the published list in
 * lib/clinical/units.ts, and the original value is kept in the note. Any other unit is refused: creatinine in
 * µmol/L read as mg/dL would drive kidney function and drug-dose alerts from a wrong number.
 */
/** The LOINC code a result line carries, or "" when it gives a local code or none. */
const loincOf = (o: { system: string; code: string }) => (o.system.trim().toUpperCase() === "LN" ? o.code.trim() : "");

export async function importHl7(actor: Actor, raw: unknown) {
  authorize(actor, "labs:process");
  const { message } = z.object({ message: z.string().min(20, "Paste the whole message").max(200_000) }).parse(raw);
  let m;
  try {
    m = parseOru(message);
  } catch (e) {
    throw new AppError((e as Error).message, 400);
  }
  if (!m.controlId) throw new AppError("The message has no control number (MSH-10), so a repeat could not be recognised. Not imported.", 400);
  if ((await db.labResult.count({ where: { sourceMessageId: m.controlId, performingLab: m.facility || null } })) || (await db.inboundMessage.count({ where: { controlId: m.controlId, facility: m.facility || "" } }))) throw new AppError(`Message ${m.controlId} was already imported. Nothing was added.`, 409);
  if (!m.patient.dateOfBirth) throw new AppError("The message has no valid date of birth (PID-7), so the patient cannot be confirmed by two identifiers. Nothing was imported.", 400);
  const patient = await db.patient.findFirst({ where: { mrn: m.patient.mrn, deletedAt: null }, select: { id: true, dateOfBirth: true } });
  if (!patient || m.patient.dateOfBirth !== patient.dateOfBirth.toISOString().slice(0, 10)) {
    await audit(actor, { type: "create", action: "lab.hl7.import", resourceType: "LabResult", outcome: "failure", detail: `message ${m.controlId.slice(0, 40)}: patient not matched` });
    throw new AppError("No patient matches both the record number and the date of birth in this message. Nothing was imported; check the identifiers with the laboratory.", 400);
  }
  const skipped = [...m.skipped], notFiled = [...m.notFiled];
  const usable = m.observations.flatMap((o) => {
    const code = loincOf(o);
    const known = knownTest(o.name, code || undefined);
    const early = o.preliminary ? "Preliminary: the laboratory has not marked this result final." : undefined;
    if (!known) return [{ ...o, notes: early }];
    // The name matched, and a name does not say which sample was measured (white cells in spinal fluid, creatinine in urine).
    // shortcut: a result under another code that is in this record's unit, or in one that is only another name for it, is still
    // filed as this record's test, as since 1.2: refusing it would drop the critical limits for the other common codes of the same
    // test (potassium in blood). It carries a note naming the code. Upgrade when a laboratory lead has listed the codes to trust.
    const foreign = code && code !== known.loinc ? `Sent under the code ${code.slice(0, 20)}, which is not this record's code for ${known.name} (${known.loinc}): check that it is the same test and sample.` : undefined;
    const notes = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" ") || undefined;
    if (sameUnit(o.unit, known.unit)) return [{ ...o, notes: notes(early, foreign) }];
    // A unit that needs arithmetic is converted only when the code confirms the test: there the unit was the only sign that the
    // result is not this record's. Under another code, a local code or none it is left for a person, which also holds for the
    // pairs that were converted by name since 1.3 (creatinine in µmol/L from a laboratory that sends no LOINC code).
    const c = convertToCatalogue(known, o.value, o.unit, code); // only pairs on the published list; the original value goes into the note
    if (c) return [{ ...o, value: c.value, unit: known.unit, low: c.renamed ? o.low : undefined, high: c.renamed ? o.high : undefined, notes: notes(early, c.note, c.renamed ? foreign : undefined) }];
    const would = convertToCatalogue(known, o.value, o.unit); // what it would be as this record's test: set when the unit is listed and it was the code that stopped it
    const sample = "check with the laboratory which test and sample this is before entering it";
    // it now waits on a list, so one that would be critical says so first
    const urgent = would && interpretLab(would.value, known) === "critical" ? `${URGENT} if this is this record's ${known.name} it is ${would.value}${known.unit && ` ${known.unit}`}, a critical value. ` : "";
    const why = `${urgent}${urgent ? "Reported" : "reported"} as ${o.value} "${(o.unit || "no unit").slice(0, 40)}"` + (!would ? `, this record uses ${known.unit || "no unit"} and that unit is not converted; ${foreign ? `it was sent under the code ${code.slice(0, 20)}, not this record's code for ${known.name} (${known.loinc}), so ${sample}` : code ? "enter it by hand" : `it has no LOINC code to say which test and sample it is, so ${sample}`}`
      : code ? ` under the code ${code.slice(0, 20)}, which is not this record's code for ${known.name} (${known.loinc}), so it is not converted; ${sample}`
      : ` with no LOINC code to say which test and sample it is, so it is not converted; ${sample}`);
    skipped.push(`${o.name}: ${why}`);
    notFiled.push({ name: o.name, reason: why, order: o.order });
    return [];
  });
  // One message can answer several orders. Each result goes to the order its own test line names; one sent with no number
  // goes to the message's order only when the message names a single one, so it can never close somebody else's order.
  const numbers = m.orders.slice(0, 100);
  const orders = numbers.length ? await db.labOrder.findMany({ where: { id: { in: numbers }, patientId: patient.id, status: { in: ["ORDERED", "COLLECTED"] } } }) : [];
  const orderFor = (number?: string) => orders.find((o) => o.id === (number ?? (numbers.length === 1 ? numbers[0] : undefined)))?.id;
  const reports = m.reports.map((r, position) => ({
    orderId: orderFor(r.order), patientId: patient.id, kind: kindOf(`${r.testName}\n${r.text}`, r.isolates.length > 0), testName: r.testName, specimen: r.specimen, status: r.status, text: r.text, isolates: r.isolates, flagged: r.flagged,
    collectedAt: r.at, performingLab: m.facility || undefined, sourceKey: `${m.controlId}|${m.facility}|${patient.id}|${position}`.slice(0, 400), recordedById: actor.id, recordedByName: actor.name,
  }));
  // What could not be filed goes on the clinicians' list, so a result is never missing without anyone knowing. A repeat of the message adds nothing.
  // The place in the message is part of the key: two results with one name (two organisms) are both kept, and the same message sent again adds nothing
  const unfiled = notFiled.map((n, position) => ({ patientId: patient.id, orderId: orderFor(n.order), testName: n.name.slice(0, 120), reason: n.reason.slice(0, 400), messageId: m.controlId, facility: m.facility || "", position }));
  if (usable.length === 0 && reports.length === 0) {
    await db.unfiledResult.createMany({ data: unfiled, skipDuplicates: true });
    await audit(actor, { type: "create", action: "lab.hl7.import", resourceType: "LabResult", patientId: patient.id, outcome: "failure", detail: `message ${m.controlId.slice(0, 40)}: nothing filed, ${unfiled.length} put on the clinicians' list` });
    throw new AppError(`${m.observations.length === 0 ? "The message has no numeric results to import." : "Nothing could be imported."} ${skipped.join("; ")}${unfiled.length ? ". The clinicians have been told on their results list." : ""}`.trim().slice(0, 900), 400);
  }
  const now = new Date();
  let open = false;
  const rows = await db.$transaction(async (tx) => {
    await tx.inboundMessage.create({ data: { controlId: m.controlId, facility: m.facility || "" } });
    if (unfiled.length) await tx.unfiledResult.createMany({ data: unfiled, skipDuplicates: true }); // unique: a second copy of this message fails here and nothing of it is saved
    if (reports.length) await tx.labReport.createMany({ data: reports });
    const saved = await Promise.all(usable.map((o) => tx.labResult.create({
      data: labResultData(patient.id, actor.id, { testName: o.name, loinc: loincOf(o) || undefined, value: o.value, unit: o.unit, low: o.low, high: o.high, collectedAt: o.at && o.at <= now ? o.at : now, orderId: orderFor(o.order), performingLab: m.facility || undefined, sourceMessageId: m.controlId, notes: o.notes }),
    })));
    for (const order of orders) {
      // An order closes only when every test it asked for has a result; a partial message leaves the rest on the bench queue.
      const have = new Set([...(await tx.labResult.findMany({ where: { orderId: order.id }, select: { testName: true } })), ...(await tx.labReport.findMany({ where: { orderId: order.id, status: { not: "PRELIMINARY" } }, select: { testName: true } }))].map((x) => x.testName));
      // A test the laboratory marked unfinished keeps its own order open; one sent under no number keeps every order in the message open
      const stillOpen = m.partialOrders.includes(order.id) || m.partialOrders.includes("") || !order.tests.every((t) => have.has(t));
      open ||= stillOpen;
      // Only an order still waiting is touched: one cancelled while this message was being read stays cancelled
      await tx.labOrder.updateMany({ where: { id: order.id, status: { in: ["ORDERED", "COLLECTED"] } }, data: { collectedAt: order.collectedAt ?? saved.find((r) => r.orderId === order.id)?.collectedAt ?? now, ...(stillOpen ? { status: "COLLECTED" } : { status: "RESULTED", resultedAt: now }) } });
    }
    return saved;
  }).catch((e: { code?: string }) => {
    if (e.code === "P2002") throw new AppError(`Message ${m.controlId} was already imported. Nothing was added.`, 409);
    throw e;
  });
  await audit(actor, { type: "create", action: "lab.hl7.import", resourceType: "LabResult", patientId: patient.id, detail: `message ${m.controlId.slice(0, 40)}: ${rows.length} imported, ${reports.length} report(s) in words, ${skipped.length} skipped, ${rows.filter((r) => r.isCritical).length} critical` });
  return { reports: reports.length, imported: rows.length, abnormal: rows.filter((r) => r.isAbnormal).length, critical: rows.filter((r) => r.isCritical).length, skipped, linkedToOrder: orders.length > 0, orderStillOpen: open };
}

export const RESULTS_PAGE = 50;
/** How the reason for an unfiled result starts when it would be critical as this record's test. */
export const URGENT = "URGENT:";
const who = { patient: { select: { id: true, firstName: true, lastName: true, mrn: true } } } as const;
// shortcut: pages by position; an item dealt with meanwhile moves the rest up one. Fine for hundreds; use keyset paging for thousands.
const paging = (page: number) => ({ skip: (Math.min(Math.max(1, Math.floor(page) || 1), 10_000) - 1) * RESULTS_PAGE, take: RESULTS_PAGE });

/**
 * Results an outside laboratory sent that could not be filed, oldest first, until someone records what was done about
 * each. A page at a time with the true total, so a backlog can be worked through and nothing sits out of sight.
 */
export async function unfiledResults(actor: Actor, patientId?: string, page = 1) {
  authorize(actor, "clinical:read");
  if (patientId !== undefined) mustBeIds(patientId);
  if (patientId) await assertChartAccess(actor, patientId);
  const where = { resolvedAt: null, patientId, patient: { deletedAt: null } };
  // Those that would be critical come first, on whatever page; the rest follow, oldest first.
  // shortcut: urgency is read from how the reason starts, not from a column of its own; add one when a second kind of urgency appears.
  const first = { ...where, reason: { startsWith: URGENT } }, rest = { ...where, NOT: { reason: { startsWith: URGENT } } };
  const { skip, take } = paging(page), orderBy = [{ receivedAt: "asc" as const }, { id: "asc" as const }];
  const [urgent, top, total, oldest] = await Promise.all([
    db.unfiledResult.count({ where: first }),
    db.unfiledResult.findMany({ where: first, orderBy, skip, take, include: who }),
    db.unfiledResult.count({ where }),
    db.unfiledResult.findFirst({ where, orderBy: { receivedAt: "asc" }, select: { receivedAt: true } }),
  ]);
  const found = top.length < take ? [...top, ...(await db.unfiledResult.findMany({ where: rest, orderBy, skip: Math.max(0, skip - urgent), take: take - top.length, include: who }))] : top;
  if (!patientId) await audit(actor, { type: "read", action: "results.unfiled.view", resourceType: "UnfiledResult" });
  // A restricted record this person has not opened: whose result is waiting, not what it is
  const closed = await closedRecords(actor, found.map((r) => r.patientId));
  const rows = found.map((r) => ({ ...r, urgent: r.reason.startsWith(URGENT), ...(closed.has(r.patientId) ? { hidden: true, testName: "", reason: "", facility: "" } : { hidden: false }) }));
  return { rows, total, urgent, pages: Math.max(1, Math.ceil(total / RESULTS_PAGE)), oldest: oldest?.receivedAt ?? null };
}

// ─── Reports in words: cultures, microscopy, any result that is not one number ──
const reportInput = z.object({
  testName: z.string().trim().min(2, "Name the test").max(120),
  kind: z.enum(Object.keys(REPORT_KINDS) as [ReportKind, ...ReportKind[]]),
  specimen: z.string().trim().max(120).optional().transform((v) => v || undefined),
  status: z.enum(["PRELIMINARY", "FINAL", "CORRECTED"]).default("FINAL"),
  text: z.string().trim().min(3, "Write the report").max(MAX_REPORT_TEXT),
  isolates: z.string().max(6000).optional().transform((v) => v ?? ""),
  collectedAt: takenAt,
});

/**
 * The bench enters a report in words against an order: the text as read, and for a culture each organism with its
 * sensitivities. It is filed in the chart and waits on the physicians' list; the bench does not interpret it.
 */
export async function enterReport(actor: Actor, orderId: string, raw: unknown) {
  authorize(actor, "labs:process");
  mustBeIds(orderId);
  const i = reportInput.parse(raw);
  const parsed = parseIsolates(i.isolates);
  if ("problem" in parsed) throw new AppError(parsed.problem, 400);
  if (i.kind !== "CULTURE" && parsed.isolates.length) throw new AppError("Organisms and sensitivities belong on a culture report. Choose “Culture and sensitivity”, or clear that box.", 400);
  const now = new Date();
  const report = await db.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "LabOrder" WHERE id = ${orderId} AND status IN ('ORDERED', 'COLLECTED') FOR UPDATE`;
    if (!locked) throw new AppError("This order is no longer open. Reload the page.", 409);
    const order = await tx.labOrder.findUniqueOrThrow({ where: { id: orderId } });
    if (!order.tests.includes(i.testName)) throw new AppError("That test is not on this order.", 400);
    const collectedAt = await sampleTime(tx, order, i.collectedAt, now);
    const made = await tx.labReport.create({
      data: { patientId: order.patientId, orderId, kind: i.kind, testName: i.testName, specimen: i.specimen, status: i.status, text: i.text, isolates: parsed.isolates, flagged: parsed.isolates.length > 0, collectedAt, recordedById: actor.id, recordedByName: actor.name },
    });
    // The order closes when every test it asked for has a number or a final report
    const have = new Set([...(await tx.labResult.findMany({ where: { orderId }, select: { testName: true } })), ...(await tx.labReport.findMany({ where: { orderId, status: { not: "PRELIMINARY" } }, select: { testName: true } }))].map((x) => x.testName));
    // the sample's time is kept from the first report on, so a second report of the same order is not asked for it again
    await tx.labOrder.update({ where: { id: orderId }, data: { collectedAt, collectedByName: order.collectedByName ?? actor.name, ...(order.tests.every((t) => have.has(t)) ? { status: "RESULTED", resultedAt: now } : { status: "COLLECTED" }) } });
    return made;
  });
  await audit(actor, { type: "create", action: "lab.report.enter", resourceType: "LabReport", resourceId: report.id, patientId: report.patientId, detail: `${i.kind.toLowerCase()}, ${i.status.toLowerCase()}, ${parsed.isolates.length} organism(s)` });
  return report;
}

/** Reports in words that no physician has read yet, flagged and oldest first, a page at a time. */
export async function reportsToReview(actor: Actor, page = 1) {
  authorize(actor, "clinical:read");
  const where = { acknowledgedAt: null, patient: { deletedAt: null } };
  const [found, total, oldest] = await Promise.all([
    db.labReport.findMany({ where, orderBy: [{ flagged: "desc" }, { reportedAt: "asc" }, { id: "asc" }], ...paging(page), include: who }),
    db.labReport.count({ where }),
    db.labReport.findFirst({ where, orderBy: { reportedAt: "asc" }, select: { reportedAt: true } }),
  ]);
  await audit(actor, { type: "read", action: "results.reports.view", resourceType: "LabReport" });
  const closed = await closedRecords(actor, found.map((r) => r.patientId));
  const rows = found.map((r) => (closed.has(r.patientId) ? { ...r, hidden: true, testName: "", specimen: null, text: "", isolates: [] as Isolate[], performingLab: null } : { ...r, hidden: false, isolates: isolatesOf(r.isolates) }));
  return { rows, total, pages: Math.max(1, Math.ceil(total / RESULTS_PAGE)), oldest: oldest?.reportedAt ?? null };
}

/** Every report in words on one chart, newest first, read or not. */
export async function reportsFor(actor: Actor, patientId: string) {
  authorize(actor, "clinical:read");
  mustBeIds(patientId);
  await assertChartAccess(actor, patientId);
  const rows = await db.labReport.findMany({ where: { patientId }, orderBy: { reportedAt: "desc" }, take: 50 });
  return rows.map((r) => ({ ...r, isolates: isolatesOf(r.isolates) }));
}

/**
 * A physician records that they have read a report, with what they did about it when they wish. Only once: the
 * first reader's name and note stand. A preliminary report can be read too; the final one arrives as its own report.
 */
export async function acknowledgeReport(actor: Actor, id: string, raw: unknown = {}) {
  authorize(actor, "labs:acknowledge");
  mustBeIds(id);
  const { note } = z.object({ note: z.string().trim().max(300).optional().transform((v) => v || undefined) }).parse(raw);
  const row = await db.labReport.findUnique({ where: { id }, select: { patientId: true } });
  if (!row) throw notFound("Report not found.");
  await assertChartAccess(actor, row.patientId);
  const { count } = await db.labReport.updateMany({ where: { id, acknowledgedAt: null }, data: { acknowledgedAt: new Date(), acknowledgedById: actor.id, acknowledgedByName: actor.name, acknowledgeNote: note } });
  if (!count) throw new AppError("Someone has already read this report. Reload the page.", 409);
  await audit(actor, { type: "update", action: "lab.report.acknowledge", resourceType: "LabReport", resourceId: id, patientId: row.patientId });
}

/** What was done about the unfiled results on one chart, newest first, so the note a physician left stays readable. */
export async function unfiledHistory(actor: Actor, patientId: string) {
  authorize(actor, "clinical:read");
  mustBeIds(patientId);
  await assertChartAccess(actor, patientId);
  return db.unfiledResult.findMany({ where: { patientId, resolvedAt: { not: null } }, orderBy: { resolvedAt: "desc" }, take: 20, select: { id: true, testName: true, reason: true, receivedAt: true, resolvedAt: true, resolvedByName: true, resolution: true } });
}

const resolveInput = z.object({ resolution: z.string().trim().min(5, "Say what was done, for example: entered by hand, or repeat requested").max(300) });

/**
 * Take a result off that list by recording what was done about it. Only once: the first person's note stands.
 * A physician's step, like acknowledging an abnormal result: nobody has yet judged what an unfiled result means.
 */
export async function resolveUnfiled(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "labs:acknowledge");
  mustBeIds(id);
  const i = resolveInput.parse(raw);
  const row = await db.unfiledResult.findUnique({ where: { id }, select: { patientId: true } });
  if (!row) throw notFound("Entry not found.");
  await assertChartAccess(actor, row.patientId);
  const { count } = await db.unfiledResult.updateMany({ where: { id, resolvedAt: null }, data: { resolvedAt: new Date(), resolvedById: actor.id, resolvedByName: actor.name, resolution: i.resolution } });
  if (!count) throw new AppError("Someone has already dealt with this one. Reload the page.", 409);
  await audit(actor, { type: "update", action: "lab.unfiled.resolve", resourceType: "UnfiledResult", resourceId: id, patientId: row.patientId });
}

/** A laboratory order as an HL7 v2 OML^O21 message, for sending to an outside laboratory. Its placer number is the order id, which importHl7 matches the result on. */
export async function orderMessage(actor: Actor, id: string) {
  authorize(actor, "labs:process");
  mustBeIds(id);
  const o = await db.labOrder.findFirst({ where: { id, patient: { deletedAt: null } }, include: { patient: { select: { mrn: true, firstName: true, lastName: true, dateOfBirth: true, gender: true } } } });
  if (!o) throw notFound("Order not found.");
  await audit(actor, { type: "export", action: "hl7.order.export", resourceType: "LabOrder", resourceId: id, patientId: o.patientId });
  return {
    filename: `${o.patient.mrn}-order.hl7`,
    body: buildOml({
      controlId: `O${o.orderedAt.getTime().toString(36)}${id.slice(-8)}`, at: new Date(), sender: { app: BRAND.short, facility: BRAND.name },
      patient: { mrn: o.patient.mrn, familyName: o.patient.lastName, givenName: o.patient.firstName, dateOfBirth: o.patient.dateOfBirth, gender: o.patient.gender },
      order: { id: o.id, orderedAt: o.orderedAt, orderedBy: o.orderedByName, urgent: o.priority === "URGENT", reason: o.reason, tests: o.tests.map((name) => ({ name, loinc: findLabTest(name)?.loinc })) },
    }),
  };
}

/** The account results are filed under when a laboratory system sends them to POST /api/hl7. It can do what a lab technician can and nothing else. */
export const HL7_INTERFACE: Actor = { id: "hl7-interface", name: "Laboratory interface (HL7)", role: "LAB_TECH" };
