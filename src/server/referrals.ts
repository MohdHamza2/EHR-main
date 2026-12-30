// Referrals to a specialist: the letter, whether an answer has come back, and what it said.
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { identityOf } from "@/lib/ai/deidentify";
import { draftLetter } from "@/lib/ai/tasks";
import { assertChartAccess, assertNotDied } from "./access";
import { chartFacts, chartForTask } from "./chart";
import { mustBeIds } from "@/lib/bound";

const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const ask = z.object({ specialty: z.string().trim().min(2, "Name the specialty").max(80), reason: z.string().trim().min(10, "Say what you are asking the specialist").max(600) });
const referralInput = ask.extend({
  toName: optional(120),
  urgency: z.enum(["ROUTINE", "URGENT"]).default("ROUTINE"),
  letter: z.string().trim().min(20, "Write the letter").max(8000),
  aiDrafted: z.preprocess((v) => v === "true" || v === true, z.boolean()),
});

export async function createReferral(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "referrals:write");
  mustBeIds(patientId);
  await assertChartAccess(actor, patientId); // a restricted record needs a stated reason before anything is written to it
  const i = referralInput.parse(raw);
  if (!(await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { id: true } }))) throw notFound("Patient not found.");
  await assertNotDied(patientId, "they cannot be referred");
  const r = await db.referral.create({ data: { patientId, ...i, referredById: actor.id, referredByName: actor.name } });
  await audit(actor, { type: "create", action: "referral.create", resourceType: "Referral", resourceId: r.id, patientId, detail: `${i.urgency.toLowerCase()}${i.aiDrafted ? ", letter started from an AI draft" : ""}` });
  return r;
}

/** Record the specialist's answer, or cancel. Either closes the referral once. */
export async function closeReferral(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "referrals:write");
  mustBeIds(id);
  const i = z.object({ outcome: optional(2000), cancel: z.preprocess((v) => v === "true", z.boolean()) }).parse(raw);
  if (!i.cancel && !i.outcome) throw new AppError("Write what the specialist advised.", 400);
  const before = await db.referral.findUnique({ where: { id }, select: { patientId: true } });
  if (!before) throw notFound("Referral not found.");
  await assertChartAccess(actor, before.patientId);
  const { count } = await db.referral.updateMany({ where: { id, status: "SENT" }, data: { status: i.cancel ? "CANCELLED" : "COMPLETED", outcome: i.outcome, completedAt: new Date() } });
  if (!count) throw new AppError("This referral is already closed.", 409);
  const r = await db.referral.findUniqueOrThrow({ where: { id }, select: { patientId: true } });
  await audit(actor, { type: "update", action: i.cancel ? "referral.cancel" : "referral.complete", resourceType: "Referral", resourceId: id, patientId: r.patientId });
}

export async function referralsOf(actor: Actor, patientId: string) {
  authorize(actor, "clinical:read");
  mustBeIds(patientId);
  await assertChartAccess(actor, patientId);
  return db.referral.findMany({ where: { patientId }, orderBy: { createdAt: "desc" }, take: 30 });
}

export async function getReferral(actor: Actor, id: string) {
  authorize(actor, "clinical:read");
  mustBeIds(id);
  const r = await db.referral.findFirst({ where: { id, patient: { deletedAt: null } }, include: { patient: { select: { id: true, firstName: true, lastName: true, mrn: true, dateOfBirth: true, gender: true } } } });
  if (!r) throw notFound("Referral not found.");
  await assertChartAccess(actor, r.patientId);
  await audit(actor, { type: "read", action: "referral.view", resourceType: "Referral", resourceId: id, patientId: r.patientId });
  return r;
}

/** Referrals sent more than `days` ago with no answer recorded: the ones that get lost. */
export async function unansweredReferrals(actor: Actor, days = 30) {
  authorize(actor, "clinical:read");
  return db.referral.findMany({ where: { status: "SENT", createdAt: { lt: new Date(Date.now() - days * 86_400_000) }, patient: { deletedAt: null } }, orderBy: { createdAt: "asc" }, take: 50, include: { patient: { select: { id: true, firstName: true, lastName: true, mrn: true } } } });
}

export async function draftReferralLetter(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "referrals:write");
  mustBeIds(patientId);
  authorize(actor, "ai:use");
  const i = ask.parse(raw);
  await assertChartAccess(actor, patientId);
  const chart = await chartForTask(patientId);
  await audit(actor, { type: "ai", action: "referral.ai-draft", resourceType: "Patient", resourceId: patientId, patientId });
  const facts = [{ id: "R1", text: `Referral to ${i.specialty}. The referring clinician's question, in their words: ${i.reason}` }, ...chartFacts(chart)];
  return draftLetter({ userId: actor.id, patientId, identity: identityOf(chart) }, "referral", facts);
}
