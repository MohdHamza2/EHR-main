// Pharmacy purchasing: an order to a supplier, and deliveries received against it. Receiving puts the batch on the
// shelf through the same code as a delivery with no order, so the shelf count and its movements stay one story.
import { z } from "zod";
import { mustBeIds, textId } from "@/lib/bound";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { invoiceMatch, rupees, toPaise } from "@/lib/money";
import { putOnShelf, stockList } from "./pharmacy";

export const ORDER_STATUS = { DRAFT: "draft", SENT: "sent to the supplier", RECEIVED: "closed", CANCELLED: "cancelled" } as const;
const text = (min: number, max: number, message: string) => z.string().trim().min(min, message).max(max);

/** Orders, newest first, and the medicines at or below their reorder level that are on no open order. */
export async function purchaseOrders(actor: Actor) {
  authorize(actor, "stock:manage");
  const [orders, open, stock] = await Promise.all([
    db.purchaseOrder.findMany({ orderBy: { seq: "desc" }, take: 100, include: { lines: true, invoices: { where: { paidOn: null }, select: { id: true } } } }),
    db.purchaseOrderLine.findMany({ where: { purchaseOrder: { status: { in: ["DRAFT", "SENT"] } } }, select: { name: true, quantity: true, receivedQuantity: true } }), // every open order, however old
    stockList(actor),
  ]);
  const onOrder = new Set(open.filter((l) => l.receivedQuantity < l.quantity).map((l) => l.name.toLowerCase()));
  const low = [...new Set(stock.filter((s) => s.low).map((s) => s.name))].filter((n) => !onOrder.has(n.toLowerCase()));
  // an older order with an invoice still to pay stays on the list, however many orders came after it
  const older = await db.purchaseOrder.findMany({ where: { invoices: { some: { paidOn: null } }, id: { notIn: orders.map((o) => o.id) } }, orderBy: { seq: "desc" }, include: { lines: true, invoices: { where: { paidOn: null }, select: { id: true } } } });
  return { orders: [...orders, ...older], low };
}

export async function purchaseOrder(actor: Actor, id: string) {
  authorize(actor, "stock:manage");
  mustBeIds(id);
  const order = await db.purchaseOrder.findUnique({ where: { id }, include: { lines: { orderBy: { id: "asc" } }, invoices: { orderBy: { createdAt: "asc" } } } });
  if (!order) throw notFound("Purchase order not found.");
  return order;
}

export async function createPurchaseOrder(actor: Actor, raw: unknown) {
  authorize(actor, "stock:manage");
  const i = z.object({ supplier: text(2, 120, "Name the supplier"), note: z.string().trim().max(300).optional().transform((v) => v || undefined) }).parse(raw);
  const order = await db.purchaseOrder.create({ data: { ...i, createdById: actor.id, createdByName: actor.name } });
  await audit(actor, { type: "create", action: "purchase.create", resourceType: "PurchaseOrder", resourceId: order.id, detail: i.supplier });
  return order;
}

const lineInput = z.object({
  name: text(3, 120, "Give the medicine, strength and form"),
  quantity: z.coerce.number().int().min(1, "Quantity must be at least 1").max(1_000_000),
  unitPrice: z.preprocess((v) => (v === "" || v == null ? 0 : toPaise(v)), z.number({ error: "Enter a price such as 2 or 2.50" }).int().min(0)),
});

/** Add a line to a draft. The same medicine twice on one order is added to the line already there. */
export async function addOrderLine(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "stock:manage");
  mustBeIds(id);
  const i = lineInput.parse(raw);
  await db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "PurchaseOrder" WHERE id = ${id} FOR UPDATE`;
    if (!locked.length) throw notFound("Purchase order not found.");
    if (locked[0].status !== "DRAFT") throw new AppError("This order has been sent, so its lines can no longer be changed. Start a new order for anything more.", 409);
    // compared letter for letter, not by the database's case-blind match: that reads "%" as a wildcard, and "5%" must not join "50%"
    const same = (await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: id } })).find((l) => l.name.toLowerCase() === i.name.toLowerCase());
    if (same) await tx.purchaseOrderLine.update({ where: { id: same.id }, data: { quantity: { increment: i.quantity }, ...(i.unitPrice ? { unitPricePaise: i.unitPrice } : {}) } });
    else await tx.purchaseOrderLine.create({ data: { purchaseOrderId: id, name: i.name, quantity: i.quantity, unitPricePaise: i.unitPrice } });
  });
  await audit(actor, { type: "update", action: "purchase.line.add", resourceType: "PurchaseOrder", resourceId: id, detail: `${i.name} × ${i.quantity}` });
}

export async function removeOrderLine(actor: Actor, lineId: string) {
  authorize(actor, "stock:manage");
  mustBeIds(lineId);
  await db.$transaction(async (tx) => {
    const line = await tx.purchaseOrderLine.findUnique({ where: { id: lineId }, select: { purchaseOrderId: true } });
    // the order is locked, as it is for adding a line and for sending, so a line cannot leave an order while it is being sent
    const locked = line ? await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "PurchaseOrder" WHERE id = ${line.purchaseOrderId} FOR UPDATE` : [];
    if (locked[0]?.status !== "DRAFT") throw new AppError("Only a line on a draft order can be removed.", 409);
    const { count } = await tx.purchaseOrderLine.deleteMany({ where: { id: lineId } });
    if (!count) throw new AppError("That line has already been removed.", 409);
  });
  await audit(actor, { type: "update", action: "purchase.line.remove", resourceType: "PurchaseOrderLine", resourceId: lineId });
}

/** Mark a draft as sent. From then its lines are fixed and deliveries can be received against it. */
export async function sendPurchaseOrder(actor: Actor, id: string) {
  authorize(actor, "stock:manage");
  // checked here too, not only in the action: in this function an object in the id's place would mean every record
  id = textId.parse(id);
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ${id} FOR UPDATE`;
    const { count } = await tx.purchaseOrder.updateMany({ where: { id, status: "DRAFT", lines: { some: {} } }, data: { status: "SENT", sentAt: new Date() } });
    if (!count) throw new AppError("Add at least one line before sending. An order that was sent cannot be sent again.", 409);
  });
  await audit(actor, { type: "update", action: "purchase.send", resourceType: "PurchaseOrder", resourceId: id });
}

const receiveInput = z.object({
  batchNumber: text(1, 40, "Enter the batch number from the pack"),
  expiresOn: z.coerce.date().refine((d) => d.getTime() > Date.now(), "This batch has already expired and cannot be put on the shelf"),
  quantity: z.coerce.number().int().min(1, "Quantity must be at least 1").max(1_000_000),
  // what the patient is charged and when to reorder: left empty, the shelf keeps what it has for this medicine
  unitPrice: z.preprocess((v) => (v === "" || v == null ? undefined : toPaise(v)), z.number({ error: "Enter a price such as 2 or 2.50" }).int().min(0).optional()),
  reorderLevel: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().int().min(0).max(1_000_000).optional()),
});

/**
 * Receive part or all of one line of a sent order: the batch goes on the shelf and the line's count goes up, together
 * or not at all. No more than was ordered is taken against the order; when every line is complete the order closes.
 */
export async function receiveOrderLine(actor: Actor, lineId: string, raw: unknown) {
  authorize(actor, "stock:manage");
  mustBeIds(lineId);
  const i = receiveInput.parse(raw);
  const r = await db.$transaction(async (tx) => {
    const line = await tx.purchaseOrderLine.findUnique({ where: { id: lineId }, select: { purchaseOrderId: true } });
    if (!line) throw notFound("That order line was not found.");
    await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ${line.purchaseOrderId} FOR UPDATE`; // two people receiving the same order take turns
    const order = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: line.purchaseOrderId }, include: { lines: true } });
    if (order.status !== "SENT") throw new AppError(order.status === "DRAFT" ? "Send the order before receiving against it." : "This order is closed. Receive the delivery on the stock page instead.", 409);
    const now = order.lines.find((l) => l.id === lineId)!, left = now.quantity - now.receivedQuantity;
    if (i.quantity > left) throw new AppError(left ? `Only ${left} more of ${now.name} is expected on this order. Receive any extra on the stock page as its own delivery.` : `All of ${now.name} on this order has been received.`, 400);
    const item = await putOnShelf(tx, actor.name, { name: now.name, batchNumber: i.batchNumber, expiresOn: i.expiresOn, quantity: i.quantity, unitPrice: i.unitPrice, reorderLevel: i.reorderLevel, supplier: order.supplier }); // the order's price is what the clinic pays; the shelf price is what the patient pays
    await tx.purchaseOrderLine.update({ where: { id: lineId }, data: { receivedQuantity: { increment: i.quantity } } });
    const complete = order.lines.every((l) => (l.id === lineId ? left === i.quantity : l.receivedQuantity >= l.quantity));
    if (complete) await tx.purchaseOrder.update({ where: { id: order.id }, data: { status: "RECEIVED", closedAt: new Date() } });
    return { orderId: order.id, itemId: item.id, name: now.name, complete };
  });
  await audit(actor, { type: "create", action: "purchase.receive", resourceType: "PurchaseOrder", resourceId: r.orderId, detail: `${r.name}, batch ${i.batchNumber}: +${i.quantity}${r.complete ? "; order complete" : ""}` });
  return r;
}

/** Close an order that will not be completed: cancelled if nothing arrived, closed short (with the reason) if some did. */
export async function closePurchaseOrder(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "stock:manage");
  mustBeIds(id);
  const { reason } = z.object({ reason: text(5, 300, "Say why the order is being closed") }).parse(raw);
  const status = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ${id} FOR UPDATE`;
    const order = await tx.purchaseOrder.findUnique({ where: { id }, include: { lines: true } });
    if (!order) throw notFound("Purchase order not found.");
    if (order.status !== "DRAFT" && order.status !== "SENT") throw new AppError("This order is already closed.", 409);
    const to = order.lines.some((l) => l.receivedQuantity > 0) ? "RECEIVED" : "CANCELLED";
    await tx.purchaseOrder.update({ where: { id }, data: { status: to, closedAt: new Date(), closeReason: reason } });
    return to;
  });
  await audit(actor, { type: "update", action: "purchase.close", resourceType: "PurchaseOrder", resourceId: id, detail: `${status === "CANCELLED" ? "cancelled" : "closed short"}: ${reason}`.slice(0, 200) });
}

// ─── What suppliers bill and credit ──────────────────────────────────────────
const money = (message: string) => z.preprocess((v) => toPaise(v), z.number({ error: message }).int().min(1, message).max(2_000_000_000, "That amount is too large to record"));
const day = (message: string) => z.coerce.date({ error: message }).refine((d) => d.getTime() <= Date.now() + 86_400_000, "That date is in the future");
const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const taken = (e: unknown, message: string) => { if ((e as { code?: string })?.code === "P2002") throw new AppError(message, 409); throw e; };

/** What is recorded as owed to suppliers, and how many returns still wait for the supplier's credit note. */
export async function supplierAccount(actor: Actor) {
  authorize(actor, "stock:manage");
  const [unpaid, creditsAwaited] = await Promise.all([
    db.supplierInvoice.aggregate({ where: { paidOn: null }, _sum: { amountPaise: true }, _count: true }),
    db.stockMovement.count({ where: { reason: "RETURNED", credit: { is: null } } }),
  ]);
  return { unpaidCount: unpaid._count, unpaidPaise: unpaid._sum.amountPaise ?? 0, creditsAwaited };
}

const squash = (v: string) => v.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Record a supplier's invoice against a sent order. The same invoice number from the same supplier is refused, on any
 * order, whatever the capitals or spacing, so it cannot be entered (and paid) twice. Two people entering it at the same
 * moment take turns.
 */
export async function recordSupplierInvoice(actor: Actor, orderId: string, raw: unknown) {
  authorize(actor, "stock:manage");
  mustBeIds(orderId);
  const i = z.object({ number: text(1, 60, "Enter the number printed on the supplier's invoice"), invoiceDate: day("Enter the date on the invoice"), amount: money("Enter the invoice total, such as 1250 or 1250.50"), note: optional(300) }).parse(raw);
  const inv = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ${orderId} FOR UPDATE`; // closing the order waits, and so does a second entry
    const order = await tx.purchaseOrder.findUnique({ where: { id: orderId }, select: { status: true, supplier: true } });
    if (!order) throw notFound("Purchase order not found.");
    if (order.status === "DRAFT" || order.status === "CANCELLED") throw new AppError("An invoice is recorded against an order that was sent to the supplier.", 409);
    const supplier = squash(order.supplier), number = squash(i.number);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"supplier-invoice:" + supplier}))`; // one entry at a time for a supplier, across its orders
    // compared in code, letter for letter after tidying spaces and capitals, so the database's pattern matching and locale play no part
    // shortcut: reads every recorded invoice's number and supplier to compare; store a comparison key with an index when a clinic has tens of thousands
    const same = (await tx.supplierInvoice.findMany({ select: { number: true, purchaseOrder: { select: { supplier: true } } } })).filter((x) => squash(x.number) === number && squash(x.purchaseOrder.supplier) === supplier);
    if (same.length) throw new AppError(`Invoice ${i.number} from ${order.supplier} is already recorded.`, 409);
    return tx.supplierInvoice.create({ data: { purchaseOrderId: orderId, number: i.number, invoiceDate: i.invoiceDate, amountPaise: i.amount, note: i.note, byName: actor.name } });
  }).catch((e) => taken(e, `Invoice ${i.number} is already recorded on this order.`));
  await audit(actor, { type: "create", action: "purchase.invoice", resourceType: "PurchaseOrder", resourceId: orderId, detail: `${i.number}: ${rupees(i.amount)}` });
  return inv;
}

/** Take back an invoice that was entered by mistake, before it is paid. The audit log keeps its number, its amount and why it went. */
export async function removeSupplierInvoice(actor: Actor, invoiceId: string, raw: unknown) {
  authorize(actor, "stock:manage");
  mustBeIds(invoiceId);
  const { reason } = z.object({ reason: text(5, 200, "Say why the invoice is being removed") }).parse(raw);
  const r = await db.$transaction(async (tx) => {
    const found = await tx.supplierInvoice.findUnique({ where: { id: invoiceId }, select: { purchaseOrderId: true } });
    if (!found) throw notFound("That invoice was not found.");
    await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ${found.purchaseOrderId} FOR UPDATE`; // a payment at the same moment waits its turn
    const inv = await tx.supplierInvoice.findUnique({ where: { id: invoiceId } }); // read again: it may have been paid or removed while this waited
    if (!inv) throw notFound("That invoice was not found.");
    if (inv.paidOn) throw new AppError("This invoice is recorded as paid and cannot be removed.", 409);
    await tx.supplierInvoice.delete({ where: { id: invoiceId } });
    return inv;
  });
  await audit(actor, { type: "delete", action: "purchase.invoice.remove", resourceType: "PurchaseOrder", resourceId: r.purchaseOrderId, detail: `${r.number}: ${rupees(r.amountPaise)} removed: ${reason}` });
  return { orderId: r.purchaseOrderId };
}

/**
 * Record that a supplier's invoice was paid. When the order has been billed for more than arrived, or a received line
 * has no cost to check against, a note saying why it is paid anyway is required.
 */
// shortcut: one person records the invoice and its payment, and nothing is sent to a bank; add a second approver and a payment file when the clinic pays suppliers from this screen
export async function paySupplierInvoice(actor: Actor, invoiceId: string, raw: unknown) {
  authorize(actor, "stock:manage");
  mustBeIds(invoiceId);
  const i = z.object({ paidOn: day("Enter the date it was paid"), reference: text(2, 80, "Enter the payment reference (cheque, UTR or receipt number)"), note: optional(300) }).parse(raw);
  const r = await db.$transaction(async (tx) => {
    const found = await tx.supplierInvoice.findUnique({ where: { id: invoiceId }, select: { purchaseOrderId: true } });
    if (!found) throw notFound("That invoice was not found.");
    await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ${found.purchaseOrderId} FOR UPDATE`; // a delivery or a second payment waits its turn
    const order = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: found.purchaseOrderId }, include: { lines: true, invoices: true } });
    const inv = order.invoices.find((x) => x.id === invoiceId);
    if (!inv) throw notFound("That invoice was not found."); // removed while this waited for its turn
    if (inv.paidOn) throw new AppError("This invoice is already recorded as paid.", 409);
    const m = invoiceMatch(order.lines, order.invoices), mismatch = m.difference > 0 || m.unpriced > 0;
    if (mismatch && (i.note?.length ?? 0) < 5) throw new AppError(m.unpriced ? "A line that arrived has no cost on the order, so the bill cannot be checked. Say in the note why it is being paid." : `The supplier has billed ${rupees(m.difference)} more than what arrived on this order. Say in the note why it is being paid.`, 400);
    await tx.supplierInvoice.update({ where: { id: invoiceId }, data: { paidOn: i.paidOn, paidReference: i.reference, paidNote: i.note, paidByName: actor.name } });
    return { orderId: order.id, number: inv.number, amount: inv.amountPaise, mismatch };
  });
  await audit(actor, { type: "update", action: "purchase.invoice.pay", resourceType: "PurchaseOrder", resourceId: r.orderId, detail: `${r.number}: ${rupees(r.amount)}, ${i.reference}${r.mismatch ? "; paid although it did not match what arrived" : ""}` });
  return r;
}

/** Record the supplier's credit note for one return. One credit note per return. */
export async function recordSupplierCredit(actor: Actor, movementId: string, raw: unknown) {
  authorize(actor, "stock:manage");
  mustBeIds(movementId);
  const i = z.object({ number: text(1, 60, "Enter the number on the supplier's credit note"), amount: money("Enter the amount credited, such as 120 or 120.50"), receivedOn: day("Enter the date on the credit note") }).parse(raw);
  const m = await db.stockMovement.findUnique({ where: { id: movementId }, select: { reason: true, credit: { select: { id: true } } } });
  if (!m || m.reason !== "RETURNED") throw notFound("That return was not found.");
  if (m.credit) throw new AppError("A credit note is already recorded for this return.", 409);
  const c = await db.supplierCredit.create({ data: { stockMovementId: movementId, number: i.number, amountPaise: i.amount, receivedOn: i.receivedOn, byName: actor.name } }).catch((e) => taken(e, "A credit note is already recorded for this return."));
  await audit(actor, { type: "create", action: "stock.return.credit", resourceType: "StockMovement", resourceId: movementId, detail: `${i.number}: ${rupees(i.amount)}` });
  return c;
}
