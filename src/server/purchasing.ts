// Pharmacy purchasing: an order to a supplier, and deliveries received against it. Receiving puts the batch on the
// shelf through the same code as a delivery with no order, so the shelf count and its movements stay one story.
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { toPaise } from "@/lib/money";
import { putOnShelf, stockList } from "./pharmacy";

export const ORDER_STATUS = { DRAFT: "draft", SENT: "sent to the supplier", RECEIVED: "closed", CANCELLED: "cancelled" } as const;
const text = (min: number, max: number, message: string) => z.string().trim().min(min, message).max(max);

/** Orders, newest first, and the medicines at or below their reorder level that are on no open order. */
export async function purchaseOrders(actor: Actor) {
  authorize(actor, "stock:manage");
  const [orders, open, stock] = await Promise.all([
    db.purchaseOrder.findMany({ orderBy: { seq: "desc" }, take: 100, include: { lines: true } }),
    db.purchaseOrderLine.findMany({ where: { purchaseOrder: { status: { in: ["DRAFT", "SENT"] } } }, select: { name: true, quantity: true, receivedQuantity: true } }), // every open order, however old
    stockList(actor),
  ]);
  const onOrder = new Set(open.filter((l) => l.receivedQuantity < l.quantity).map((l) => l.name.toLowerCase()));
  const low = [...new Set(stock.filter((s) => s.low).map((s) => s.name))].filter((n) => !onOrder.has(n.toLowerCase()));
  return { orders, low };
}

export async function purchaseOrder(actor: Actor, id: string) {
  authorize(actor, "stock:manage");
  const order = await db.purchaseOrder.findUnique({ where: { id }, include: { lines: { orderBy: { id: "asc" } } } });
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
