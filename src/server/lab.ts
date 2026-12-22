// Laboratory: clinicians order tests, the bench collects and enters results, and results from an
// outside lab arrive as HL7 messages. The bench role sees who the sample belongs to and nothing else of the chart.
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { findLabTest } from "@/lib/clinical/catalog";
import { parseOru } from "@/lib/hl7";
import { labResultData } from "./clinical";

const orderInput = z.object({
  tests: z.array(z.string()).min(1, "Choose at least one test").max(15).transform((names, ctx) => {
    const known = [...new Set(names.map((n) => findLabTest(n)?.name))];
    if (known.includes(undefined)) ctx.addIssue({ code: "custom", message: "Choose tests from the list" });
    return known as string[];
  }),
  priority: z.enum(["ROUTINE", "URGENT"]).default("ROUTINE"),
  reason: z.string().trim().max(300).optional().transform((v) => v || undefined),
});

export async function orderLabs(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "labs:order");
  const i = orderInput.parse(raw);
  if (!(await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { id: true } }))) throw notFound("Patient not found.");
  const order = await db.labOrder.create({ data: { patientId, ...i, orderedById: actor.id, orderedByName: actor.name } });
  await audit(actor, { type: "create", action: "lab.order", resourceType: "LabOrder", resourceId: order.id, patientId, detail: `${i.tests.length} test(s), ${i.priority.toLowerCase()}` });
  return order;
}

export async function cancelLabOrder(actor: Actor, id: string) {
  authorize(actor, "labs:order");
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
  const done = await db.labResult.findMany({ where: { orderId: { in: orders.map((o) => o.id) } }, select: { orderId: true, testName: true } });
  return orders.map((o) => ({ ...o, pending: o.tests.filter((t) => !done.some((d) => d.orderId === o.id && d.testName === t)) }));
}

export async function markCollected(actor: Actor, id: string) {
  authorize(actor, "labs:process");
  const { count } = await db.labOrder.updateMany({ where: { id, status: "ORDERED" }, data: { status: "COLLECTED", collectedAt: new Date(), collectedByName: actor.name } });
  if (!count) throw new AppError("This sample is already collected, resulted or cancelled.", 409);
  const order = await db.labOrder.findUniqueOrThrow({ where: { id } });
  await audit(actor, { type: "update", action: "lab.order.collect", resourceType: "LabOrder", resourceId: id, patientId: order.patientId });
}

const number = z.preprocess((v) => (v === "" || v === undefined || v === null ? undefined : Number(v)), z.number().finite().optional());

/** Enter values for some or all tests of an order. The order closes when every test has a result. */
export async function enterResults(actor: Actor, id: string, raw: Record<string, unknown>) {
  authorize(actor, "labs:process");
  const order = await db.labOrder.findUnique({ where: { id } });
  if (!order) throw notFound("Order not found.");
  if (order.status === "RESULTED" || order.status === "CANCELLED") throw new AppError("This order is closed.", 409);
  const already = (await db.labResult.findMany({ where: { orderId: id }, select: { testName: true } })).map((r) => r.testName);
  const entries = order.tests.filter((t) => !already.includes(t)).flatMap((t) => {
    const value = number.parse(raw[`value:${t}`]);
    return value === undefined ? [] : [{ testName: t, value }];
  });
  if (entries.length === 0) throw new AppError("Enter at least one value.", 400);
  const collectedAt = order.collectedAt ?? new Date();
  const closes = already.length + entries.length === order.tests.length;
  const saved = await db.$transaction(async (tx) => {
    const rows = await Promise.all(entries.map((e) => tx.labResult.create({ data: labResultData(order.patientId, actor.id, { ...e, collectedAt, orderId: id }) })));
    await tx.labOrder.update({ where: { id }, data: { collectedAt, collectedByName: order.collectedByName ?? actor.name, ...(closes ? { status: "RESULTED", resultedAt: new Date() } : { status: "COLLECTED" }) } });
    return rows;
  });
  await audit(actor, { type: "create", action: "lab.order.result", resourceType: "LabOrder", resourceId: id, patientId: order.patientId, detail: `${saved.length} result(s), ${saved.filter((r) => r.isAbnormal).length} abnormal, ${saved.filter((r) => r.isCritical).length} critical` });
  return { saved: saved.length, abnormal: saved.filter((r) => r.isAbnormal).length, critical: saved.filter((r) => r.isCritical).length, closed: closes };
}

/**
 * Import one HL7 v2 result message (ORU^R01) from an outside laboratory or analyser.
 * The patient must match on record number AND on date of birth (or family name when the message has no date of birth):
 * two identifiers, so a mistyped number cannot file results in the wrong chart.
 */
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
  if (await db.labResult.count({ where: { sourceMessageId: m.controlId, performingLab: m.facility || null } })) throw new AppError(`Message ${m.controlId} was already imported. Nothing was added.`, 409);
  const patient = await db.patient.findFirst({ where: { mrn: m.patient.mrn, deletedAt: null }, select: { id: true, lastName: true, dateOfBirth: true } });
  const sameDay = patient && m.patient.dateOfBirth === patient.dateOfBirth.toISOString().slice(0, 10);
  const sameName = patient && !m.patient.dateOfBirth && !!m.patient.familyName && m.patient.familyName.toLowerCase() === patient.lastName.toLowerCase();
  if (!patient || !(sameDay || sameName)) {
    await audit(actor, { type: "create", action: "lab.hl7.import", resourceType: "LabResult", outcome: "failure", detail: `message ${m.controlId.slice(0, 40)}: patient not matched` });
    throw new AppError("No patient matches both the record number and the date of birth in this message. Nothing was imported; check the identifiers with the laboratory.", 400);
  }
  if (m.observations.length === 0) throw new AppError(`The message has no numeric results to import. ${m.skipped.join("; ")}`.trim(), 400);
  const order = m.placerOrder ? await db.labOrder.findFirst({ where: { id: m.placerOrder, patientId: patient.id, status: { in: ["ORDERED", "COLLECTED"] } } }) : null;
  const now = new Date();
  const rows = await db.$transaction(async (tx) => {
    const saved = await Promise.all(m.observations.map((o) => tx.labResult.create({
      data: labResultData(patient.id, actor.id, { testName: o.name, loinc: o.system === "LN" ? o.code : undefined, value: o.value, unit: o.unit, low: o.low, high: o.high, collectedAt: o.at && o.at <= now ? o.at : now, orderId: order?.id, performingLab: m.facility || undefined, sourceMessageId: m.controlId }),
    })));
    if (order) await tx.labOrder.update({ where: { id: order.id }, data: { status: "RESULTED", resultedAt: now, collectedAt: order.collectedAt ?? saved[0].collectedAt } });
    return saved;
  });
  await audit(actor, { type: "create", action: "lab.hl7.import", resourceType: "LabResult", patientId: patient.id, detail: `message ${m.controlId.slice(0, 40)}: ${rows.length} imported, ${m.skipped.length} skipped, ${rows.filter((r) => r.isCritical).length} critical` });
  return { imported: rows.length, abnormal: rows.filter((r) => r.isAbnormal).length, critical: rows.filter((r) => r.isCritical).length, skipped: m.skipped, linkedToOrder: !!order };
}
