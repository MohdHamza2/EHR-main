// Restricted records ("break the glass"). A physician can mark a chart restricted, for a staff member,
// a public figure or anyone who asks. It can still be opened by the care team, but only by stating a reason,
// and each opening is recorded and shown to the patient in their access log.
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";

const GRANT_HOURS = 4;
export const RESTRICTED = 423; // the status the chart page looks for

/** Throws unless the record is unrestricted or this person has stated a reason in the last few hours. Call before reading clinical data by patient id. */
export async function assertChartAccess(actor: Actor, patientId: string): Promise<void> {
  const p = await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { restricted: true } });
  if (!p?.restricted) return;
  const grant = await db.chartAccessGrant.findFirst({ where: { patientId, userId: actor.id, expiresAt: { gt: new Date() } }, select: { id: true } });
  if (!grant) throw new AppError("This record is restricted. State why you need to open it.", RESTRICTED);
}

/** New care is not started for a patient whose death two people have confirmed: it is nearly always the wrong record chosen. */
export async function assertNotDied(patientId: string, what: string): Promise<void> {
  if (await db.patient.count({ where: { id: patientId, dateOfDeath: { not: null } } }))
    throw new AppError(`This patient is recorded as having died, so ${what}. If that is wrong, ask for a correction on the patient's record.`, 409);
}

/** Of these patients, those whose record is restricted and that this person has not opened with a reason. Lists show them by name with the safety flag only. */
export async function closedRecords(actor: Actor, patientIds: string[]): Promise<Set<string>> {
  const restricted = patientIds.length ? await db.patient.findMany({ where: { id: { in: patientIds }, restricted: true }, select: { id: true } }) : [];
  if (!restricted.length) return new Set();
  const grants = await db.chartAccessGrant.findMany({ where: { userId: actor.id, patientId: { in: restricted.map((p) => p.id) }, expiresAt: { gt: new Date() } }, select: { patientId: true } });
  const open = new Set(grants.map((g) => g.patientId));
  return new Set(restricted.map((p) => p.id).filter((id) => !open.has(id)));
}

export async function breakGlass(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "clinical:read");
  const { reason } = z.object({ reason: z.string().trim().min(10, "Say why you need this record, in a few words").max(300) }).parse(raw);
  if (!(await db.patient.findFirst({ where: { id: patientId, deletedAt: null, restricted: true }, select: { id: true } }))) throw notFound("Patient not found.");
  await db.chartAccessGrant.create({ data: { patientId, userId: actor.id, reason, expiresAt: new Date(Date.now() + GRANT_HOURS * 3600_000) } });
  await audit(actor, { type: "read", action: "chart.restricted.open", resourceType: "Patient", resourceId: patientId, patientId, detail: `Reason given: ${reason}` });
}

export async function setRestricted(actor: Actor, patientId: string, restricted: boolean) {
  authorize(actor, "patients:restrict");
  if (!restricted) await assertChartAccess(actor, patientId); // lifting it needs a stated reason too, or lifting would be the way round it
  const { count } = await db.patient.updateMany({ where: { id: patientId, deletedAt: null }, data: { restricted } });
  if (!count) throw notFound("Patient not found.");
  if (!restricted) await db.chartAccessGrant.deleteMany({ where: { patientId } });
  await audit(actor, { type: "update", action: restricted ? "chart.restrict" : "chart.unrestrict", resourceType: "Patient", resourceId: patientId, patientId });
}
