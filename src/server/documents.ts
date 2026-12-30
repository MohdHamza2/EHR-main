// Papers a patient takes home: the visit summary, the discharge summary and the bill. Each is read from signed or
// issued records only, by staff who may open the chart or by the patient for their own record, and each print is logged.
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, ownPatientId, type Actor } from "@/lib/auth/session";
import { notFound } from "@/lib/errors";
import { assertChartAccess } from "./access";
import { prescriptionData } from "./clinical";
import { mustBeIds } from "@/lib/bound";

async function visit(noteId: string, patientId?: string) {
  const note = await db.clinicalNote.findFirst({
    where: { id: noteId, patientId, status: "SIGNED", patient: { deletedAt: null } },
    select: { id: true, patientId: true, authorName: true, signedAt: true, patientSummary: true, encounter: { select: { identifier: true, periodStart: true, reasonDisplay: true } } },
  });
  if (!note) throw notFound("No signed note for this visit.");
  const now = new Date();
  const [sheet, appointments, tests] = await Promise.all([
    prescriptionData(note.patientId),
    db.appointment.findMany({ where: { patientId: note.patientId, start: { gte: now }, status: { in: ["BOOKED", "REQUESTED"] } }, orderBy: { start: "asc" }, take: 3, select: { id: true, start: true, reason: true, status: true, practitioner: { select: { prefix: true, firstName: true, lastName: true } } } }),
    db.labOrder.findMany({ where: { patientId: note.patientId, status: { in: ["ORDERED", "COLLECTED"] } }, orderBy: { orderedAt: "asc" }, take: 10, select: { id: true, tests: true, orderedAt: true, status: true } }),
  ]);
  return { note, sheet, appointments, tests };
}

/** The summary a clinician wrote for the patient at one visit, with current medicines, tests still awaited and what is booked next. */
export async function visitSheet(actor: Actor, patientId: string, noteId: string) {
  authorize(actor, "clinical:read");
  mustBeIds(patientId, noteId);
  await assertChartAccess(actor, patientId);
  const data = await visit(noteId, patientId);
  await audit(actor, { type: "read", action: "visit.summary.print", resourceType: "ClinicalNote", resourceId: noteId, patientId });
  return data;
}

export async function ownVisitSheet(actor: Actor, noteId: string) {
  mustBeIds(noteId);
  const patientId = ownPatientId(actor);
  const data = await visit(noteId, patientId);
  await audit(actor, { type: "read", action: "portal.visit.print", resourceType: "ClinicalNote", resourceId: noteId, patientId });
  return data;
}

async function stay(id: string, patientId?: string) {
  const row = await db.admission.findFirst({
    where: { id, patientId, status: "DISCHARGED", patient: { deletedAt: null } },
    select: { id: true, patientId: true, reason: true, diagnosis: true, attendingName: true, admittedAt: true, dischargedAt: true, dischargedByName: true, disposition: true, dischargeSummary: true, summaryAiDrafted: true, followUp: true, bed: { select: { label: true, ward: { select: { name: true } } } } },
  });
  if (!row) throw notFound("This stay has no signed discharge summary.");
  return { stay: row, sheet: await prescriptionData(row.patientId) };
}

/** The signed discharge summary of a finished stay, with the medicines current now. */
export async function dischargeSheet(actor: Actor, id: string) {
  authorize(actor, "inpatient:read");
  mustBeIds(id);
  const data = await stay(id);
  await assertChartAccess(actor, data.stay.patientId);
  await audit(actor, { type: "read", action: "inpatient.summary.print", resourceType: "Admission", resourceId: id, patientId: data.stay.patientId });
  return data;
}

export async function ownDischargeSheet(actor: Actor, id: string) {
  mustBeIds(id);
  const patientId = ownPatientId(actor);
  const data = await stay(id, patientId);
  await audit(actor, { type: "read", action: "portal.stay.print", resourceType: "Admission", resourceId: id, patientId });
  return data;
}

async function bill(id: string, patientId?: string) {
  const inv = await db.invoice.findFirst({
    where: { id, patientId, status: { in: patientId ? ["ISSUED", "PAID"] : ["ISSUED", "PAID", "VOID"] }, patient: { deletedAt: null } },
    include: { patient: { select: { firstName: true, lastName: true, mrn: true, dateOfBirth: true, gender: true } }, lines: { orderBy: { id: "asc" }, select: { id: true, description: true, quantity: true, unitPaise: true, amountPaise: true } }, payments: { orderBy: { receivedAt: "asc" } }, adjustments: { orderBy: { seq: "asc" } } }, // what is printed, and no more: a line's stored reference can name a test
  });
  if (!inv) throw notFound("No issued bill with this number. A draft is not a bill until it is issued.");
  return inv;
}

/** An issued bill with what has been paid against it. A draft is not printable; a cancelled one prints marked as cancelled, for staff only. */
export async function billSheet(actor: Actor, id: string) {
  authorize(actor, "billing:manage");
  mustBeIds(id);
  const inv = await bill(id);
  await audit(actor, { type: "read", action: "billing.invoice.print", resourceType: "Invoice", resourceId: id, patientId: inv.patientId });
  return inv;
}

export async function ownBillSheet(actor: Actor, id: string) {
  mustBeIds(id);
  const patientId = ownPatientId(actor);
  const inv = await bill(id, patientId);
  await audit(actor, { type: "read", action: "portal.bill.print", resourceType: "Invoice", resourceId: id, patientId });
  return inv;
}
