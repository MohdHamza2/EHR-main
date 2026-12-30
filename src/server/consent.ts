import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, ownPatientId, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { CONSENT_METHODS, MESSAGE_CHANNELS, MESSAGE_NOTICE, mobileDigits, type MessageChannel } from "@/lib/patient-messages";
import { ageOn } from "@/server/chart";
import { mustBeIds } from "@/lib/bound";

const channel = z.enum(["SMS", "WHATSAPP"]), answer = z.enum(["yes", "no"], { message: "Choose the patient's answer" });
const staffInput = z.object({ channel, answer, method: z.enum(["IN_PERSON", "PHONE"]), givenBy: z.string().trim().max(120).optional().transform((v) => v || undefined) });
const ownInput = z.object({ channel, answer });

type Decision = { channel: MessageChannel; granted: boolean; method: keyof typeof CONSENT_METHODS; givenBy?: string };

/** Add one answer and stamp the one it replaces. Agreement is for the mobile number on the record at that moment. */
async function decide(actor: Actor, patientId: string, d: Decision) {
  const row = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${patientId} FOR UPDATE`; // answers for one patient take turns, so one row per channel is current
    const p = await tx.patient.findFirst({
      where: { id: patientId, deletedAt: null },
      select: {
        dateOfBirth: true, deceasedBoolean: true,
        telecoms: { where: { system: "PHONE" }, orderBy: { isPrimary: "desc" }, take: 1, select: { value: true } },
        messageConsents: { where: { channel: d.channel, replacedAt: null }, select: { granted: true, number: true, notice: true, givenBy: true } },
      },
    });
    if (!p) throw notFound("Patient not found.");
    const number = d.granted ? mobileDigits(p.telecoms[0]?.value) : null;
    if (d.granted) {
      if (p.deceasedBoolean) throw new AppError(d.method === "PORTAL" ? "Reminders cannot be turned on for this account at the moment. Please contact the clinic." : "This patient has died, so no reminders are sent.", 409); // a report may be wrong, and the patient may be the one reading
      if (!number) throw new AppError("Reminders need a mobile number on the record. Add or correct it first.", 409);
      if (ageOn(p.dateOfBirth) < 18 && d.method === "PORTAL") throw new AppError("For a patient under 18, a parent or guardian agrees at the clinic's desk.", 403);
      if (ageOn(p.dateOfBirth) < 18 && !d.givenBy) throw new AppError("For a patient under 18, enter the name of the parent or guardian who agreed.", 400);
    }
    const now = p.messageConsents[0];
    // the same answer again is refused, unless the wording or the person answering has changed since: then it is a new answer worth keeping
    if (now && now.granted === d.granted && now.number === number && now.notice === MESSAGE_NOTICE.version && (now.givenBy ?? undefined) === d.givenBy) throw new AppError("That is already the recorded answer.", 409);
    await tx.messageConsent.updateMany({ where: { patientId, channel: d.channel, replacedAt: null }, data: { replacedAt: new Date() } });
    return tx.messageConsent.create({ data: { patientId, channel: d.channel, granted: d.granted, number, method: d.method, givenBy: d.givenBy, notice: MESSAGE_NOTICE.version, byId: actor.id, byName: actor.name } });
  });
  // the number stays out of the audit trail: it is on the answer itself
  await audit(actor, { type: "update", action: "patient.message-consent", resourceType: "Patient", resourceId: patientId, patientId, detail: `${MESSAGE_CHANNELS[d.channel]}: ${d.granted ? "agreed" : "does not agree"}, ${CONSENT_METHODS[d.method]}` });
  return row;
}

/** The desk records what the patient, or the parent of a child, said about reminders on one channel. */
export async function recordMessageConsent(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "patients:write");
  mustBeIds(patientId);
  const i = staffInput.parse(raw);
  return decide(actor, patientId, { channel: i.channel, granted: i.answer === "yes", method: i.method, givenBy: i.givenBy });
}

/** A patient turns reminders on or off for themself in the portal. Turning off is always allowed. */
export async function setOwnMessageConsent(actor: Actor, raw: unknown) {
  const patientId = ownPatientId(actor);
  const i = ownInput.parse(raw);
  return decide(actor, patientId, { channel: i.channel, granted: i.answer === "yes", method: "PORTAL" });
}
