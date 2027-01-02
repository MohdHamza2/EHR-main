// Pharmacy counter: prescriptions waiting to be handed over. The pharmacist sees the order, the patient's
// allergies and current medicines (what a safe hand-over needs) and nothing else of the chart.
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { audit, WITH_AUDIT } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { blocking, checkPrescription } from "@/lib/clinical/medSafety";
import { toPaise } from "@/lib/money";
import { sameMedicine } from "@/lib/medicine";
import { safetyContext } from "./clinical";
import { assertNotDied } from "./access";
import { mustBeIds } from "@/lib/bound";

const WAITING_DAYS = 30; // an order not collected within a month drops off the counter list; it stays on the chart

async function alertsFor(order: { id: string; patientId: string; medicationDisplay: string }) {
  const ctx = await safetyContext(order.patientId);
  const others = [...ctx.activeMedications];
  others.splice(others.indexOf(order.medicationDisplay), 1); // the order itself is on the list: do not flag it as its own duplicate
  return { alerts: checkPrescription(order.medicationDisplay, { ...ctx, activeMedications: others }), allergies: ctx.allergies, otherMedicines: others };
}

export async function dispenseQueue(actor: Actor) {
  authorize(actor, "pharmacy:dispense");
  await audit(actor, { type: "read", action: "pharmacy.queue.view", resourceType: "MedicationRequest" });
  const orders = await db.medicationRequest.findMany({
    where: { status: "ACTIVE", authoredOn: { gte: new Date(Date.now() - WAITING_DAYS * 86_400_000) }, dispenses: { none: {} }, patient: { deletedAt: null, dateOfDeath: null } }, // nothing is handed over for a patient whose death is confirmed
    orderBy: { authoredOn: "asc" },
    take: 100,
    select: { id: true, patientId: true, medicationDisplay: true, dosageInstruction: true, duration: true, authoredOn: true, note: true, patient: { select: { firstName: true, lastName: true, mrn: true, dateOfBirth: true } } },
  });
  const shelf = await db.stockItem.findMany({ where: { quantity: { gt: 0 }, expiresOn: { gt: new Date() } }, orderBy: { expiresOn: "asc" }, select: { id: true, name: true, batchNumber: true, expiresOn: true, quantity: true } });
  // Batches of the same medicine, earliest expiry first, so the oldest stock goes out first
  return Promise.all(orders.map(async (o) => ({ ...o, ...(await alertsFor(o)), batches: shelf.filter((s) => sameMedicine(s.name, o.medicationDisplay)) })));
}


const dispenseInput = z.object({
  quantity: z.string().trim().min(1, "Enter the quantity handed over").max(60),
  batchNumber: z.string().trim().max(40).optional().transform((v) => v || undefined),
  note: z.string().trim().max(300).optional().transform((v) => v || undefined),
  reviewed: z.preprocess((v) => v === "on" || v === true, z.boolean()),
  // When the medicine is taken from tracked stock: which batch, and how many units leave the shelf
  stockItemId: z.string().optional().transform((v) => v || undefined),
  units: z.preprocess((v) => (v === "" || v == null ? undefined : Number(v)), z.number().int().min(1, "Units must be at least 1").max(10_000).optional()),
}).refine((i) => !i.stockItemId || i.units, "Enter how many units are taken from the batch");

export async function dispense(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "pharmacy:dispense");
  mustBeIds(id);
  const i = dispenseInput.parse(raw);
  const order = await db.medicationRequest.findFirst({ where: { id, patient: { deletedAt: null } }, select: { id: true, patientId: true, medicationDisplay: true, status: true } });
  if (!order) throw notFound("Prescription not found.");
  await assertNotDied(order.patientId, "this medicine is not handed over");
  if (order.status !== "ACTIVE") throw new AppError("This prescription has been stopped. Do not hand it over; check with the prescriber.", 409);
  const hard = blocking((await alertsFor(order)).alerts);
  if (hard.length && !i.reviewed) throw new AppError("This medicine has safety alerts. Tick the box to confirm you have reviewed them, or contact the prescriber.", 400);
  await db.$transaction(async (tx) => {
    // Takes the prescription's row lock: a "stop" arriving now waits for this hand-over, and one that already landed is seen here
    const live = await tx.medicationRequest.updateMany({ where: { id, status: "ACTIVE" }, data: { status: "ACTIVE" } });
    if (!live.count) throw new AppError("This prescription has been stopped. Do not hand it over; check with the prescriber.", 409);
    let batch = i.batchNumber;
    if (i.stockItemId) {
      const item = await tx.stockItem.findUnique({ where: { id: i.stockItemId } });
      if (!item || !sameMedicine(item.name, order.medicationDisplay)) throw new AppError("That batch is not this medicine.", 400);
      // Conditional: the shelf can never go below zero and an expired batch can never leave it, even with two counters open
      const taken = await tx.stockItem.updateMany({ where: { id: item.id, quantity: { gte: i.units! }, expiresOn: { gt: new Date() } }, data: { quantity: { decrement: i.units! } } });
      if (!taken.count) throw new AppError(item.expiresOn <= new Date() ? "That batch has expired. Do not hand it over." : `Only ${item.quantity} left in that batch.`, 409);
      await tx.stockMovement.create({ data: { stockItemId: item.id, change: -i.units!, reason: "DISPENSED", byName: actor.name } });
      batch = item.batchNumber;
    }
    const row = await tx.dispense.create({ data: { medicationRequestId: id, patientId: order.patientId, quantity: i.quantity, batchNumber: batch, note: i.note, stockItemId: i.stockItemId, units: i.stockItemId ? i.units : undefined, dispensedById: actor.id, dispensedByName: actor.name } });
    // the hand-over, the shelf and the entry that says who handed it over are saved together or not at all: a hand-over cannot be repeated to write the entry later
    await audit(actor, { type: "create", action: "pharmacy.dispense", resourceType: "Dispense", resourceId: row.id, patientId: order.patientId, detail: hard.length ? `${hard.length} safety alert(s) reviewed at the counter` : undefined }, tx);
  }, WITH_AUDIT).catch((e: { code?: string; meta?: { target?: unknown } }) => {
    // only a second hand-over of this prescription (the stock change is rolled back with it); a fault of the audit trail is passed on as it is
    if (e.code === "P2002" && String(e.meta?.target ?? "").includes("medicationRequestId")) throw new AppError("This prescription has already been handed over.", 409);
    throw e;
  });
}

// ─── Stock ────────────────────────────────────────────────────────────────────
export const EXPIRY_WARNING_DAYS = 60;

/** Every batch, with what needs attention first: expired, expiring soon, and medicines at or below their reorder level. */
export async function stockList(actor: Actor) {
  authorize(actor, "pharmacy:dispense");
  const items = await db.stockItem.findMany({ orderBy: [{ name: "asc" }, { expiresOn: "asc" }] });
  const now = Date.now();
  const usable = new Map<string, number>();
  for (const s of items) if (s.expiresOn.getTime() > now) usable.set(s.name, (usable.get(s.name) ?? 0) + s.quantity);
  return items.map((s) => ({
    ...s,
    expired: s.expiresOn.getTime() <= now,
    expiringSoon: s.expiresOn.getTime() > now && s.expiresOn.getTime() - now < EXPIRY_WARNING_DAYS * 86_400_000,
    low: s.reorderLevel > 0 && (usable.get(s.name) ?? 0) <= s.reorderLevel,
  }));
}

const receiveInput = z.object({
  name: z.string().trim().min(3, "Give the medicine, strength and form").max(120),
  batchNumber: z.string().trim().min(1, "Enter the batch number from the pack").max(40),
  expiresOn: z.coerce.date().refine((d) => d.getTime() > Date.now(), "This batch has already expired and cannot be put on the shelf"),
  quantity: z.coerce.number().int().min(1, "Quantity must be at least 1").max(1_000_000),
  reorderLevel: z.coerce.number().int().min(0).max(1_000_000).default(0),
  unitPrice: z.preprocess((v) => (v === "" || v == null ? 0 : toPaise(v)), z.number({ error: "Enter a price such as 2 or 2.50" }).int().min(0)),
  supplier: z.string().trim().max(120).optional().transform((v) => v || undefined),
});

/**
 * One batch onto the shelf, inside the caller's transaction: a second delivery of the same batch adds to it. A reorder
 * level or price left out keeps what the shelf already has for that batch, or for that medicine when the batch is new. Used by a plain delivery and by one received against an order.
 */
export async function putOnShelf(tx: Prisma.TransactionClient, byName: string, i: { name: string; batchNumber: string; expiresOn: Date; quantity: number; reorderLevel?: number; unitPrice?: number; supplier?: string }) {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  // One spelling per medicine on the shelf: a name typed in another case joins the batches already kept under it
  // The database's case-blind match reads "%" and "_" as wildcards ("5%" would match "50%"), so the names are compared again here, letter for letter
  const same = (await tx.stockItem.findMany({ where: { name: { equals: i.name, mode: "insensitive" } }, orderBy: { expiresOn: "desc" }, select: { name: true, reorderLevel: true, unitPricePaise: true } })).filter((s) => s.name.toLowerCase() === i.name.toLowerCase());
  const kept = same.find((s) => s.name === i.name) ?? same[0], name = kept?.name ?? i.name;
  const on = await tx.stockItem.findUnique({ where: { name_batchNumber: { name, batchNumber: i.batchNumber } }, select: { expiresOn: true } });
  if (on && day(on.expiresOn) !== day(i.expiresOn)) throw new AppError(`This batch is already on the shelf with expiry ${day(on.expiresOn)}. Check the pack: one batch number has one expiry date.`, 409);
  // a new batch of a medicine already kept starts with that medicine's selling price and reorder level, unless told otherwise
  const row = await tx.stockItem.upsert({
    where: { name_batchNumber: { name, batchNumber: i.batchNumber } },
    create: { name, batchNumber: i.batchNumber, expiresOn: i.expiresOn, quantity: i.quantity, reorderLevel: i.reorderLevel ?? kept?.reorderLevel ?? 0, unitPricePaise: i.unitPrice ?? kept?.unitPricePaise ?? 0, supplier: i.supplier },
    update: { quantity: { increment: i.quantity }, ...(i.reorderLevel === undefined ? {} : { reorderLevel: i.reorderLevel }), ...(i.unitPrice === undefined ? {} : { unitPricePaise: i.unitPrice }), supplier: i.supplier },
  });
  await tx.stockMovement.create({ data: { stockItemId: row.id, change: i.quantity, reason: "RECEIVED", note: i.supplier, byName } });
  return row;
}

/** Put a delivery on the shelf. A second delivery of the same batch adds to it. */
export async function receiveStock(actor: Actor, raw: unknown) {
  authorize(actor, "stock:manage");
  const i = receiveInput.parse(raw);
  const item = await db.$transaction((tx) => putOnShelf(tx, actor.name, i));
  await audit(actor, { type: "create", action: "stock.receive", resourceType: "StockItem", resourceId: item.id, detail: `${i.name}, batch ${i.batchNumber}: +${i.quantity}` });
}

const adjustInput = z.object({ change: z.coerce.number().int().refine((n) => n !== 0, "Enter how many units to add or remove"), reason: z.enum(["ADJUSTED", "EXPIRED", "RETURNED"]), note: z.string().trim().min(3, "Say why the count is being changed").max(200), returnedTo: z.string().trim().max(120).optional() })
  .refine((i) => i.reason !== "RETURNED" || i.change < 0, { path: ["change"], message: "A return to the supplier takes units off the shelf: enter a minus number such as -10" });

/** What went back to suppliers, newest first, each with the supplier's credit note once it has arrived. */
export async function supplierReturns(actor: Actor) {
  authorize(actor, "stock:manage");
  const include = { stockItem: { select: { name: true, batchNumber: true } }, credit: true };
  const [waiting, credited] = await Promise.all([
    db.stockMovement.findMany({ where: { reason: "RETURNED", credit: { is: null } }, orderBy: { at: "desc" }, include }), // every one still waiting, however old
    db.stockMovement.findMany({ where: { reason: "RETURNED", credit: { isNot: null } }, orderBy: { at: "desc" }, take: 50, include }),
  ]);
  return [...waiting, ...credited].sort((a, b) => b.at.getTime() - a.at.getTime());
}

/** Correct a count after a stock-take, write off damaged or expired units, or send units back to the supplier. The shelf cannot go below zero. */
export async function adjustStock(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "stock:manage");
  mustBeIds(id);
  const i = adjustInput.parse(raw);
  await db.$transaction(async (tx) => {
    const { count } = await tx.stockItem.updateMany({ where: { id, quantity: { gte: -i.change } }, data: { quantity: { increment: i.change } } });
    if (!count) throw new AppError("That would take the count below zero, or the batch no longer exists.", 409);
    // A return keeps the supplier it went to. The person returning it says who: one batch can have come from two
    // suppliers, and a later delivery changes the batch's supplier. Left blank, the batch's supplier is used.
    const to = i.reason === "RETURNED" ? i.returnedTo || (await tx.stockItem.findUnique({ where: { id }, select: { supplier: true } }))?.supplier : null;
    if (i.reason === "RETURNED" && !to) throw new AppError("Say which supplier the units went back to.", 400);
    await tx.stockMovement.create({ data: { stockItemId: id, change: i.change, reason: i.reason, note: i.note, returnedTo: to || null, byName: actor.name } });
  });
  await audit(actor, { type: "update", action: "stock.adjust", resourceType: "StockItem", resourceId: id, detail: `${i.change > 0 ? "+" : ""}${i.change} (${i.reason.toLowerCase()}): ${i.note}` });
}
