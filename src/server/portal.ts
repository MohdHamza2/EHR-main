import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { ownPatientId, type Actor } from "@/lib/auth/session";
import { notFound } from "@/lib/errors";
import { identityOf } from "@/lib/ai/deidentify";
import { explainResult, plainResult } from "@/lib/ai/tasks";

/** Who opened my record: every staff access to this patient's data, newest first. */
export async function accessLog(actor: Actor) {
  const patientId = ownPatientId(actor);
  return db.auditEvent.findMany({
    where: { patientId, userId: { not: actor.id } },
    orderBy: { occurredAt: "desc" },
    take: 100,
    select: { id: true, occurredAt: true, userName: true, userRole: true, action: true, type: true },
  });
}

/** Explain one of the patient's own results in their language. Always returns usable text. */
export async function explainOwnResult(actor: Actor, labId: string) {
  const patientId = ownPatientId(actor);
  const lab = await db.labResult.findFirst({ where: { id: labId, patientId }, include: { patient: { select: { preferredLanguage: true, firstName: true, lastName: true, mrn: true, dateOfBirth: true } } } });
  if (!lab) throw notFound("Result not found.");
  await audit(actor, { type: "ai", action: "portal.result.explain", resourceType: "LabResult", resourceId: labId, patientId });
  const { patient, ...result } = lab;
  const answer = await explainResult({ userId: actor.id, patientId, identity: identityOf(patient) }, result, patient.preferredLanguage);
  return { text: answer?.value ?? plainResult(result), byAi: !!answer };
}
