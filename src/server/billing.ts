// Billing: a price list, invoices and payments. The billing desk sees who was charged for what; it does not open charts.
// An invoice is editable while it is a draft, final once issued, and every amount is whole paise.
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, can, ownPatientId, type Actor } from "@/lib/auth/session";
import { AppError, forbidden, notFound } from "@/lib/errors";
import { stayDays } from "@/lib/clinical/scores";
import { rupees, toPaise } from "@/lib/money";

export const CATEGORIES = { CONSULTATION: "Consultation", LAB: "Laboratory", IMAGING: "Imaging", BED: "Bed and ward", PHARMACY: "Pharmacy", PROCEDURE: "Procedure", OTHER: "Other" } as const;
export const METHODS = { CASH: "Cash", CARD: "Card", UPI: "UPI", INSURANCE: "Insurance", OTHER: "Other" } as const;
const amount = z.preprocess(toPaise, z.number({ error: "Enter an amount such as 250 or 250.50" }).int().positive("The amount must be more than zero"));
const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const keys = <T extends object>(o: T) => Object.keys(o) as [keyof T & string];

// ─── Price list ───────────────────────────────────────────────────────────────
export async function priceList(actor: Actor) {
  if (!can(actor, "billing:manage") && !can(actor, "billing:prices")) throw forbidden();
  return db.chargeItem.findMany({ orderBy: [{ category: "asc" }, { name: "asc" }] });
}

const priceInput = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,29}$/, "Use letters, digits and dashes for the code, for example LAB-HBA1C"),
  name: z.string().trim().min(2, "Name the service").max(100),
  category: z.enum(keys(CATEGORIES)),
  price: amount,
});

export async function savePrice(actor: Actor, raw: unknown) {
  authorize(actor, "billing:prices");
  const i = priceInput.parse(raw);
  const data = { name: i.name, category: i.category, pricePaise: i.price, isActive: true };
  await db.chargeItem.upsert({ where: { code: i.code }, create: { code: i.code, ...data }, update: data });
  await audit(actor, { type: "update", action: "billing.price.save", resourceType: "ChargeItem", resourceId: i.code, detail: `${i.name}: ${rupees(i.price)}` });
}

export async function retirePrice(actor: Actor, code: string) {
  authorize(actor, "billing:prices");
  const { count } = await db.chargeItem.updateMany({ where: { code }, data: { isActive: false } });
  if (!count) throw notFound("Price not found.");
  await audit(actor, { type: "update", action: "billing.price.retire", resourceType: "ChargeItem", resourceId: code });
}

// ─── Invoices ─────────────────────────────────────────────────────────────────
const patientCard = { select: { id: true, firstName: true, lastName: true, mrn: true } } as const;

export async function listInvoices(actor: Actor, status?: string) {
  authorize(actor, "billing:manage");
  await audit(actor, { type: "read", action: "billing.list.view", resourceType: "Invoice" });
  const wanted = z.enum(["DRAFT", "ISSUED", "PAID", "VOID"]).optional().catch(undefined).parse(status);
  const [invoices, owed] = await Promise.all([
    db.invoice.findMany({ where: { status: wanted, patient: { deletedAt: null } }, orderBy: { seq: "desc" }, take: 100, include: { patient: patientCard } }),
    db.invoice.aggregate({ where: { status: "ISSUED" }, _sum: { totalPaise: true, paidPaise: true }, _count: true }),
  ]);
  return { invoices, owedPaise: (owed._sum.totalPaise ?? 0) - (owed._sum.paidPaise ?? 0), unpaid: owed._count };
}

export async function createInvoice(actor: Actor, patientId: string) {
  authorize(actor, "billing:manage");
  if (!(await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { id: true } }))) throw notFound("Patient not found.");
  const inv = await db.invoice.create({ data: { patientId, createdById: actor.id, createdByName: actor.name } });
  await audit(actor, { type: "create", action: "billing.invoice.create", resourceType: "Invoice", resourceId: inv.id, patientId });
  return inv;
}

/** Services this patient has had that are on no invoice yet. Each carries a reference so it can only ever be billed once. */
async function unbilled(patientId: string) {
  const since = new Date(Date.now() - 180 * 86_400_000);
  const [prices, visits, orders, studies, stays, dispenses] = await Promise.all([
    db.chargeItem.findMany({ where: { isActive: true } }),
    db.appointment.findMany({ where: { patientId, status: "FULFILLED", start: { gte: since } }, select: { id: true, start: true } }),
    db.labOrder.findMany({ where: { patientId, status: "RESULTED", orderedAt: { gte: since } }, select: { id: true, tests: true, orderedAt: true } }),
    db.imagingStudy.findMany({ where: { patientId, performedAt: { gte: since } }, select: { id: true, modality: true, bodyPart: true, performedAt: true } }),
    db.admission.findMany({ where: { patientId, status: "DISCHARGED", admittedAt: { gte: since } }, select: { id: true, admittedAt: true, dischargedAt: true, bed: { select: { ward: { select: { name: true, kind: true } } } } } }),
    db.dispense.findMany({ where: { patientId, dispensedAt: { gte: since }, stockItemId: { not: null }, units: { not: null } }, select: { id: true, units: true, stockItemId: true, medicationRequest: { select: { medicationDisplay: true } } } }),
  ]);
  const price = (...codes: string[]) => codes.map((c) => prices.find((p) => p.code === c)).find(Boolean);
  const slug = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "");
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const stock = await db.stockItem.findMany({ where: { id: { in: dispenses.map((d) => d.stockItemId!) } }, select: { id: true, unitPricePaise: true } });
  const items = [
    ...visits.map((v) => ({ sourceRef: `visit:${v.id}`, description: `Consultation on ${day(v.start)}`, quantity: 1, charge: price("CONSULT") })),
    ...orders.flatMap((o) => o.tests.map((t) => ({ sourceRef: `lab:${o.id}:${slug(t)}`, description: `Laboratory: ${t} (${day(o.orderedAt)})`, quantity: 1, charge: price(`LAB-${slug(t)}`, "LAB") }))),
    ...studies.map((s) => ({ sourceRef: `img:${s.id}`, description: `Imaging: ${s.modality} ${s.bodyPart} (${day(s.performedAt)})`, quantity: 1, charge: price(`IMG-${s.modality}`, "IMG") })),
    ...stays.map((s) => ({ sourceRef: `bed:${s.id}`, description: `${s.bed.ward.name}: ${day(s.admittedAt)} to ${day(s.dischargedAt!)}`, quantity: stayDays(s.admittedAt, s.dischargedAt!), charge: price(`BED-${s.bed.ward.kind}`, "BED") })),
    ...dispenses.map((d) => ({ sourceRef: `rx:${d.id}`, description: `Medicine: ${d.medicationRequest.medicationDisplay}`, quantity: d.units!, charge: { code: "PHARMACY", pricePaise: stock.find((s) => s.id === d.stockItemId)?.unitPricePaise ?? 0 } })),
  ];
  const billed = new Set((await db.invoiceLine.findMany({ where: { sourceRef: { in: items.map((i) => i.sourceRef) } }, select: { sourceRef: true } })).map((l) => l.sourceRef));
  const open = items.filter((i) => !billed.has(i.sourceRef));
  return {
    ready: open.filter((i) => i.charge && i.charge.pricePaise > 0).map((i) => ({ sourceRef: i.sourceRef, description: i.description, quantity: i.quantity, unitPaise: i.charge!.pricePaise, chargeCode: i.charge!.code })),
    unpriced: open.filter((i) => !i.charge || i.charge.pricePaise <= 0).map((i) => i.description),
  };
}

export async function getInvoice(actor: Actor, id: string) {
  authorize(actor, "billing:manage");
  const inv = await db.invoice.findFirst({ where: { id, patient: { deletedAt: null } }, include: { patient: { select: { ...patientCard.select, dateOfBirth: true } }, lines: { orderBy: { id: "asc" } }, payments: { orderBy: { receivedAt: "asc" } } } });
  if (!inv) throw notFound("Invoice not found.");
  await audit(actor, { type: "read", action: "billing.invoice.view", resourceType: "Invoice", resourceId: id, patientId: inv.patientId });
  return { ...inv, suggestions: inv.status === "DRAFT" ? await unbilled(inv.patientId) : { ready: [], unpriced: [] } };
}

const lineInput = z.object({ chargeCode: optional(30), description: optional(160), price: z.preprocess((v) => (v === "" || v == null ? undefined : toPaise(v)), z.number({ error: "Enter an amount such as 250 or 250.50" }).int().positive().optional()), quantity: z.coerce.number().int().min(1, "Quantity must be at least 1").max(999).default(1) });

/** Add one line to a draft, from the price list or typed. `sourceRef` (from the unbilled list) makes the same service unbillable twice. */
export async function addLine(actor: Actor, id: string, raw: unknown, sourceRef?: string) {
  authorize(actor, "billing:manage");
  const i = lineInput.parse(raw);
  const inv = await db.invoice.findFirst({ where: { id, status: "DRAFT" }, select: { patientId: true } });
  if (!inv) throw new AppError("Only a draft invoice can be changed.", 409);
  let line: { description: string; unitPaise: number; chargeCode?: string; quantity: number; sourceRef?: string };
  if (sourceRef) {
    const s = (await unbilled(inv.patientId)).ready.find((x) => x.sourceRef === sourceRef);
    if (!s) throw new AppError("That service is already on an invoice, or has no price.", 409);
    line = s; // the amount comes from the record of what was done, never from the request
  } else if (i.chargeCode) {
    const c = await db.chargeItem.findFirst({ where: { code: i.chargeCode, isActive: true } });
    if (!c) throw new AppError("Choose a service from the price list.", 400);
    line = { description: c.name, unitPaise: c.pricePaise, chargeCode: c.code, quantity: i.quantity };
  } else {
    if (!i.description || !i.price) throw new AppError("Choose a service, or type a description and an amount.", 400);
    line = { description: i.description, unitPaise: i.price, quantity: i.quantity };
  }
  const amountPaise = line.unitPaise * line.quantity;
  await db.$transaction([
    db.invoiceLine.create({ data: { invoiceId: id, ...line, amountPaise } }),
    db.invoice.update({ where: { id, status: "DRAFT" }, data: { totalPaise: { increment: amountPaise } } }),
  ]).catch((e) => {
    if (e.code === "P2002") throw new AppError("That service is already on an invoice.", 409);
    if (e.code === "P2025") throw new AppError("Only a draft invoice can be changed.", 409);
    throw e;
  });
  await audit(actor, { type: "update", action: "billing.line.add", resourceType: "Invoice", resourceId: id, patientId: inv.patientId, detail: rupees(amountPaise) }); // not what the line is for: administrators read these details
}

export async function removeLine(actor: Actor, lineId: string) {
  authorize(actor, "billing:manage");
  const line = await db.invoiceLine.findFirst({ where: { id: lineId, invoice: { status: "DRAFT" } }, include: { invoice: { select: { patientId: true } } } });
  if (!line) throw new AppError("Only a draft invoice can be changed.", 409);
  await db.$transaction([
    db.invoice.update({ where: { id: line.invoiceId, status: "DRAFT" }, data: { totalPaise: { decrement: line.amountPaise } } }),
    db.invoiceLine.delete({ where: { id: lineId } }),
  ]);
  await audit(actor, { type: "update", action: "billing.line.remove", resourceType: "Invoice", resourceId: line.invoiceId, patientId: line.invoice.patientId });
}

export async function issueInvoice(actor: Actor, id: string) {
  authorize(actor, "billing:manage");
  const { count } = await db.invoice.updateMany({ where: { id, status: "DRAFT", totalPaise: { gt: 0 } }, data: { status: "ISSUED", issuedAt: new Date() } });
  if (!count) throw new AppError("Add at least one line before issuing. An issued invoice cannot be issued again.", 409);
  const inv = await db.invoice.findUniqueOrThrow({ where: { id }, select: { patientId: true, totalPaise: true } });
  await audit(actor, { type: "update", action: "billing.invoice.issue", resourceType: "Invoice", resourceId: id, patientId: inv.patientId, detail: rupees(inv.totalPaise) });
}

const paymentInput = z.object({ amount, method: z.enum(keys(METHODS)), reference: optional(80) });

/** Take a payment against an issued invoice. Never more than is owed; the invoice is marked paid when nothing is left. */
export async function recordPayment(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "billing:manage");
  const i = paymentInput.parse(raw);
  const r = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${id} FOR UPDATE`; // two tills taking money for the same invoice take turns
    const inv = await tx.invoice.findUnique({ where: { id } });
    if (!inv) throw notFound("Invoice not found.");
    if (inv.status !== "ISSUED") throw new AppError(inv.status === "PAID" ? "This invoice is already paid in full." : "Payments can only be taken against an issued invoice.", 409);
    const owed = inv.totalPaise - inv.paidPaise;
    if (i.amount > owed) throw new AppError(`Only ${rupees(owed)} is owed on this invoice.`, 400);
    await tx.payment.create({ data: { invoiceId: id, amountPaise: i.amount, method: i.method, reference: i.reference, receivedByName: actor.name } });
    await tx.invoice.update({ where: { id }, data: { paidPaise: { increment: i.amount }, ...(i.amount === owed ? { status: "PAID" } : {}) } });
    return { patientId: inv.patientId, left: owed - i.amount };
  });
  await audit(actor, { type: "create", action: "billing.payment", resourceType: "Invoice", resourceId: id, patientId: r.patientId, detail: `${rupees(i.amount)} by ${i.method.toLowerCase()}` });
  return r;
}

export async function voidInvoice(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "billing:manage");
  const { reason } = z.object({ reason: z.string().trim().min(5, "Say why the invoice is being cancelled").max(300) }).parse(raw);
  // One step: the invoice is cancelled and its services become billable again together, or neither happens
  const count = await db.$transaction(async (tx) => {
    const done = await tx.invoice.updateMany({ where: { id, status: { in: ["DRAFT", "ISSUED"] }, paidPaise: 0 }, data: { status: "VOID", voidedAt: new Date(), voidReason: reason } });
    if (done.count) await tx.invoiceLine.updateMany({ where: { invoiceId: id }, data: { sourceRef: null } });
    return done.count;
  });
  if (!count) throw new AppError("An invoice with a payment against it cannot be cancelled here.", 409);
  const inv = await db.invoice.findUniqueOrThrow({ where: { id }, select: { patientId: true } });
  await audit(actor, { type: "update", action: "billing.invoice.void", resourceType: "Invoice", resourceId: id, patientId: inv.patientId, detail: reason });
}

/** A patient's own bills: issued and paid ones only, never drafts. */
export async function ownInvoices(actor: Actor) {
  const patientId = ownPatientId(actor);
  await audit(actor, { type: "read", action: "portal.bills.view", resourceType: "Invoice", patientId });
  return db.invoice.findMany({ where: { patientId, status: { in: ["ISSUED", "PAID"] } }, orderBy: { seq: "desc" }, take: 50, include: { lines: { orderBy: { id: "asc" } }, payments: { orderBy: { receivedAt: "asc" } } } });
}
