import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, can, ownPatientId, type Actor } from "@/lib/auth/session";
import { AppError, forbidden, notFound } from "@/lib/errors";
import { identityOf } from "@/lib/ai/deidentify";
import { aiTriage, draftReply } from "@/lib/ai/tasks";
import { mergeTriage, prioritiesBelow, triageByRules, type Triage } from "@/lib/ai/triage";
import { chartFacts, chartForTask } from "./chart";
import { assertChartAccess, closedRecords } from "./access";
import { mustBeIds } from "@/lib/bound";

const threadInput = z.object({ subject: z.string().trim().min(2, "Add a subject").max(120), body: z.string().trim().min(2, "Write your message").max(4000) });
const bodyInput = z.string().trim().min(1, "Write a message").max(4000);


/**
 * Open threads for staff, most urgent first, oldest first within a priority. A message from a patient whose chart the reader may not
 * open without a reason is listed with its urgency, so none is missed; what it says needs the chart to be opened first.
 */
export async function inbox(actor: Actor, status: "OPEN" | "CLOSED" = "OPEN") {
  authorize(actor, "messages:staff");
  await audit(actor, { type: "read", action: "inbox.view", resourceType: "MessageThread" });
  const threads = await db.messageThread.findMany({
    where: { status, patient: { deletedAt: null } },
    orderBy: [{ priority: "desc" }, { updatedAt: "asc" }],
    take: 100,
    include: {
      patient: { select: { id: true, firstName: true, lastName: true, mrn: true } },
      messages: { orderBy: { createdAt: "desc" }, take: 1 },
      _count: { select: { messages: { where: { fromPatient: true, readAt: null } } } },
    },
  });
  const closed = await closedRecords(actor, threads.map((t) => t.patientId));
  return threads.map((t) => (closed.has(t.patientId) ? { ...t, hidden: true, subject: "", triageReason: null, category: "GENERAL" as const, messages: [] as typeof t.messages } : { ...t, hidden: false }));
}

export async function ownThreads(actor: Actor) {
  const patientId = ownPatientId(actor);
  return db.messageThread.findMany({
    where: { patientId },
    orderBy: { updatedAt: "desc" },
    take: 50,
    include: { messages: { orderBy: { createdAt: "desc" }, take: 1 }, _count: { select: { messages: { where: { fromPatient: false, readAt: null } } } } },
  });
}

/** Whose conversation this is, so the page can send a reader who must first give a reason to the right chart. */
export async function threadPatient(actor: Actor, id: string) {
  authorize(actor, "messages:staff");
  mustBeIds(id);
  const t = await db.messageThread.findFirst({ where: { id, patient: { deletedAt: null } }, select: { patientId: true } });
  if (!t) throw notFound("Conversation not found.");
  await audit(actor, { type: "read", action: "message.thread.locate", resourceType: "MessageThread", resourceId: id, patientId: t.patientId });
  return t.patientId;
}

/** A thread with its messages. Staff need messages:staff; a patient can only open their own. */
export async function getThread(actor: Actor, id: string) {
  mustBeIds(id);
  const staff = can(actor, "messages:staff");
  const patientId = staff ? undefined : ownPatientId(actor);
  const thread = await db.messageThread.findFirst({
    where: { id, patientId },
    include: { messages: { orderBy: { createdAt: "asc" } }, patient: { select: { id: true, firstName: true, lastName: true, mrn: true } } },
  });
  if (!thread) throw notFound("Conversation not found.");
  if (staff) await assertChartAccess(actor, thread.patientId); // a conversation is part of the record
  await db.message.updateMany({ where: { threadId: id, fromPatient: staff, readAt: null }, data: { readAt: new Date() } });
  await audit(actor, { type: "read", action: staff ? "message.thread.view" : "portal.message.view", resourceType: "MessageThread", resourceId: id, patientId: thread.patientId });
  return thread;
}

/**
 * A patient starts a conversation. Rules triage it before it is saved, so an emergency is
 * flagged even if the model is down. Returns the triage so the portal can show the
 * "call emergency services" banner immediately.
 */
export async function startThread(actor: Actor, raw: unknown): Promise<{ id: string; triage: Triage }> {
  const patientId = ownPatientId(actor);
  const i = threadInput.parse(raw);
  const triage = triageByRules(`${i.subject}. ${i.body}`);
  const thread = await db.messageThread.create({
    data: {
      patientId, subject: i.subject, category: triage.category, priority: triage.priority, triageReason: triage.reason, triagedBy: "rules",
      messages: { create: { senderId: actor.id, senderName: actor.name, fromPatient: true, body: i.body } },
    },
  });
  await audit(actor, { type: "create", action: "portal.message.send", resourceType: "MessageThread", resourceId: thread.id, patientId, detail: triage.priority });
  return { id: thread.id, triage };
}

/**
 * Second opinion from the model, run after the response has been sent. It can raise the
 * priority the rules assigned and never lower it. Safe to skip: failures leave the rules result.
 */
export async function escalateWithAi(threadId: string, userId: string) {
  mustBeIds(threadId, userId);
  const thread = await db.messageThread.findUnique({ where: { id: threadId }, include: { patient: true, messages: { orderBy: { createdAt: "desc" }, take: 1 } } });
  if (!thread?.messages[0]) return;
  const rules: Triage = { priority: thread.priority, category: thread.category, reason: thread.triageReason ?? "" };
  const ai = await aiTriage({ userId, patientId: thread.patientId, identity: identityOf(thread.patient) }, `${thread.subject}. ${thread.messages[0].body}`);
  const merged = mergeTriage(rules, ai?.value ?? null);
  // The thread may have been raised by a newer message while the model was thinking: write only if still lower.
  if (merged.by === "ai") await db.messageThread.updateMany({ where: { id: threadId, priority: { in: prioritiesBelow(merged.priority) } }, data: { priority: merged.priority, category: merged.category, triageReason: merged.reason, triagedBy: "ai" } });
}

export async function reply(actor: Actor, threadId: string, raw: unknown): Promise<{ triage?: Triage }> {
  mustBeIds(threadId);
  const body = bodyInput.parse(raw);
  const staff = can(actor, "messages:staff");
  const patientId = staff ? undefined : ownPatientId(actor);
  const thread = await db.messageThread.findFirst({ where: { id: threadId, patientId } });
  if (!thread) throw notFound("Conversation not found.");
  if (staff) await assertChartAccess(actor, thread.patientId);
  if (staff && (await db.patient.count({ where: { id: thread.patientId, deceasedBoolean: true } }))) throw new AppError("This patient is recorded as having died, so no message is sent to the portal.", 409);

  // A new patient message can make a quiet thread urgent; a reply never lowers the priority.
  const triage = staff ? undefined : triageByRules(body);
  // The raise is a conditional write in the same transaction, so two messages arriving together cannot lower each other.
  await db.$transaction([
    db.messageThread.update({
      where: { id: threadId },
      data: { status: staff ? thread.status : "OPEN", messages: { create: { senderId: actor.id, senderName: actor.name, fromPatient: !staff, body } } },
    }),
    ...(triage ? [db.messageThread.updateMany({ where: { id: threadId, priority: { in: prioritiesBelow(triage.priority) } }, data: { priority: triage.priority, triageReason: triage.reason, triagedBy: "rules" } })] : []),
  ]);
  await audit(actor, { type: "create", action: staff ? "message.reply" : "portal.message.reply", resourceType: "MessageThread", resourceId: threadId, patientId: thread.patientId });
  return { triage };
}

/** Staff write to a patient first, for example to share a result. */
export async function messagePatient(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "messages:staff");
  mustBeIds(patientId);
  const i = threadInput.parse(raw);
  const p = await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { deceasedBoolean: true } });
  if (!p) throw notFound("Patient not found.");
  await assertChartAccess(actor, patientId);
  if (p.deceasedBoolean) throw new AppError("This patient is recorded as having died, so no message is sent to the portal.", 409); // the family may be the ones reading it
  const thread = await db.messageThread.create({
    data: { patientId, subject: i.subject, triagedBy: "staff", messages: { create: { senderId: actor.id, senderName: actor.name, fromPatient: false, body: i.body } } },
  });
  await audit(actor, { type: "create", action: "message.send", resourceType: "MessageThread", resourceId: thread.id, patientId });
  return thread.id;
}

export async function setThreadStatus(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "messages:staff");
  mustBeIds(id);
  const status = z.enum(["OPEN", "CLOSED"]).parse(raw);
  const t = await db.messageThread.findUnique({ where: { id }, select: { patientId: true } });
  if (!t) throw notFound("Conversation not found.");
  await assertChartAccess(actor, t.patientId);
  await db.messageThread.update({ where: { id }, data: { status } });
  await audit(actor, { type: "update", action: `message.thread.${status.toLowerCase()}`, resourceType: "MessageThread", resourceId: id, patientId: t.patientId });
}

/** AI-drafted reply for a clinician to edit. Nothing is sent by this function. */
export async function suggestReply(actor: Actor, threadId: string) {
  authorize(actor, "messages:staff");
  mustBeIds(threadId);
  authorize(actor, "ai:use");
  if (!can(actor, "clinical:read")) throw forbidden();
  const thread = await db.messageThread.findUnique({ where: { id: threadId }, include: { messages: { orderBy: { createdAt: "asc" }, take: 20 }, patient: true } });
  if (!thread) throw notFound("Conversation not found.");
  await assertChartAccess(actor, thread.patientId); // the draft is written from the chart
  const chart = await chartForTask(thread.patientId);
  const conversation = thread.messages.map((m) => `${m.fromPatient ? "Patient" : "Clinic"}: ${m.body}`).join("\n");
  await audit(actor, { type: "ai", action: "message.reply.draft", resourceType: "MessageThread", resourceId: threadId, patientId: thread.patientId });
  return draftReply({ userId: actor.id, patientId: thread.patientId, identity: identityOf(chart) }, `Subject: ${thread.subject}\n${conversation}`, chartFacts(chart));
}
