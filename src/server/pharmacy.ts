// Pharmacy counter: prescriptions waiting to be handed over. The pharmacist sees the order, the patient's
// allergies and current medicines (what a safe hand-over needs) and nothing else of the chart.
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { blocking, checkPrescription } from "@/lib/clinical/medSafety";
import { safetyContext } from "./clinical";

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
    where: { status: "ACTIVE", authoredOn: { gte: new Date(Date.now() - WAITING_DAYS * 86_400_000) }, dispenses: { none: {} }, patient: { deletedAt: null } },
    orderBy: { authoredOn: "asc" },
    take: 100,
    select: { id: true, patientId: true, medicationDisplay: true, dosageInstruction: true, duration: true, authoredOn: true, note: true, patient: { select: { firstName: true, lastName: true, mrn: true, dateOfBirth: true } } },
  });
  return Promise.all(orders.map(async (o) => ({ ...o, ...(await alertsFor(o)) })));
}

const dispenseInput = z.object({
  quantity: z.string().trim().min(1, "Enter the quantity handed over").max(60),
  batchNumber: z.string().trim().max(40).optional().transform((v) => v || undefined),
  note: z.string().trim().max(300).optional().transform((v) => v || undefined),
  reviewed: z.preprocess((v) => v === "on" || v === true, z.boolean()),
});

export async function dispense(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "pharmacy:dispense");
  const i = dispenseInput.parse(raw);
  const order = await db.medicationRequest.findFirst({ where: { id, patient: { deletedAt: null } }, select: { id: true, patientId: true, medicationDisplay: true, status: true } });
  if (!order) throw notFound("Prescription not found.");
  if (order.status !== "ACTIVE") throw new AppError("This prescription has been stopped. Do not hand it over; check with the prescriber.", 409);
  const hard = blocking((await alertsFor(order)).alerts);
  if (hard.length && !i.reviewed) throw new AppError("This medicine has safety alerts. Tick the box to confirm you have reviewed them, or contact the prescriber.", 400);
  const row = await db.dispense.create({ data: { medicationRequestId: id, patientId: order.patientId, quantity: i.quantity, batchNumber: i.batchNumber, note: i.note, dispensedById: actor.id, dispensedByName: actor.name } }).catch((e: { code?: string }) => {
    if (e.code === "P2002") throw new AppError("This prescription has already been handed over.", 409);
    throw e;
  });
  await audit(actor, { type: "create", action: "pharmacy.dispense", resourceType: "Dispense", resourceId: row.id, patientId: order.patientId, detail: hard.length ? `${hard.length} safety alert(s) reviewed at the counter` : undefined });
}
