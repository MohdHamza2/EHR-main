import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { ownPatientId, type Actor } from "@/lib/auth/session";
import { notFound } from "@/lib/errors";
import { identityOf } from "@/lib/ai/deidentify";
import { explainResult, plainResult } from "@/lib/ai/tasks";
import { prescriptionData } from "./clinical";
import { mustBeIds } from "@/lib/bound";

/** Who opened my record: every staff access to this patient's data, newest first. */
export async function accessLog(actor: Actor) {
  const patientId = ownPatientId(actor);
  const events = await db.auditEvent.findMany({
    where: { patientId, userId: { not: actor.id } },
    orderBy: { occurredAt: "desc" },
    take: 100,
    select: { id: true, occurredAt: true, userName: true, userRole: true, action: true, type: true, outcomeDescription: true },
  });
  // Only the reason a member of staff typed to open a restricted record, or one they are not on the care team of, who was added to or taken off the care team, and that an operation was cancelled because it was booked by mistake (fixed words, nothing typed), is shown; other audit details are internal.
  return events.map(({ outcomeDescription, ...e }) => ({ ...e, reason: ["chart.restricted.open", "chart.outside-team.open", "careteam.add", "careteam.remove", "patient.own-physician.set", "inpatient.attending.change", "theatre.operation.cancel"].includes(e.action) ? outcomeDescription : null }));
}

/** Explain one of the patient's own results in their language. Always returns usable text. */
export async function explainOwnResult(actor: Actor, labId: string) {
  mustBeIds(labId);
  const patientId = ownPatientId(actor);
  const lab = await db.labResult.findFirst({ where: { id: labId, patientId }, include: { patient: { select: { preferredLanguage: true, firstName: true, lastName: true, mrn: true, dateOfBirth: true } } } });
  if (!lab) throw notFound("Result not found.");
  await audit(actor, { type: "ai", action: "portal.result.explain", resourceType: "LabResult", resourceId: labId, patientId });
  const { patient, ...result } = lab;
  const answer = await explainResult({ userId: actor.id, patientId, identity: identityOf(patient) }, result, patient.preferredLanguage);
  return { text: answer?.value ?? plainResult(result), byAi: !!answer };
}

/** The patient's own current prescription, to print or show at a pharmacy. */
export async function ownPrescription(actor: Actor) {
  const patientId = ownPatientId(actor);
  const sheet = await prescriptionData(patientId);
  await audit(actor, { type: "read", action: "portal.prescription.view", resourceType: "Patient", resourceId: patientId, patientId });
  return sheet;
}

/** My hospital stays that have ended, newest first: what I was told when I left and what follow-up was arranged. */
export async function ownStays(actor: Actor) {
  const patientId = ownPatientId(actor);
  const stays = await db.admission.findMany({
    where: { patientId, status: "DISCHARGED" }, orderBy: { dischargedAt: "desc" }, take: 20,
    select: { id: true, reason: true, diagnosis: true, admittedAt: true, dischargedAt: true, dischargedByName: true, dischargeSummary: true, followUp: true },
  });
  if (stays.length) await audit(actor, { type: "read", action: "portal.stays.view", resourceType: "Admission", patientId });
  return stays;
}
