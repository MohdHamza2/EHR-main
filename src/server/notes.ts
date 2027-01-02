import { randomInt } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/db";
import { audit, WITH_AUDIT } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { LANGUAGES } from "@/lib/ai/languages";
import { chartBrief, dictation, draftSoapNote } from "@/lib/ai/tasks";
import { identityOf } from "@/lib/ai/deidentify";
import { audioType, MAX_AUDIO_BYTES, speechReady } from "@/lib/ai/speech";
import { assertChartAccess } from "./access";
import { chartFacts, chartForTask } from "./chart";
import { mustBeFlags, mustBeIds } from "@/lib/bound";

const section = z.string().trim().max(8000).default("");
const noteInput = z.object({
  subjective: section, objective: section, assessment: section, plan: section, patientSummary: section,
  transcript: z.string().max(30000).optional().transform((v) => v?.trim() || undefined),
  aiModel: z.string().max(80).optional().transform((v) => v || undefined),
  ungrounded: z.coerce.number().int().min(0).max(999).default(0),
}).refine((n) => n.subjective || n.objective || n.assessment || n.plan, "The note is empty");


/** Draft a SOAP note from a visit transcript. Returns the draft for review; nothing is saved. */
export async function draftNote(actor: Actor, patientId: string, rawTranscript: unknown) {
  authorize(actor, "notes:write");
  mustBeIds(patientId);
  authorize(actor, "ai:use");
  const transcript = z.string().trim().min(40, "The transcript is too short to draft a note from").max(30000).parse(rawTranscript);
  await assertChartAccess(actor, patientId);
  const chart = await chartForTask(patientId);
  await audit(actor, { type: "ai", action: "note.draft", resourceType: "Patient", resourceId: patientId, patientId });
  return draftSoapNote({ userId: actor.id, patientId, identity: identityOf(chart) }, transcript, chartFacts(chart));
}

/** Turn a recording of the visit into text for the scribe. Nothing is stored: the text goes back to the clinician's screen to be read and corrected. */
export async function transcribeDictation(actor: Actor, patientId: string, file: { size: number; arrayBuffer(): Promise<ArrayBuffer> } | null, spoken?: unknown) {
  authorize(actor, "notes:write");
  mustBeIds(patientId);
  authorize(actor, "ai:use");
  if (!speechReady()) throw new AppError("Dictation is not set up for this clinic (AI_STT_URL).", 400);
  if (!file || file.size < 1) throw new AppError("No recording was received.", 400);
  if (file.size > MAX_AUDIO_BYTES) throw new AppError("The recording is too long. Keep it under 12 MB (about 6 minutes), or record in parts.", 400);
  await assertChartAccess(actor, patientId);
  const audio = new Uint8Array(await file.arrayBuffer()), kind = audioType(audio);
  if (!kind) throw new AppError("That file is not a recording this clinic can read (WebM, Ogg, WAV, M4A or MP3).", 400);
  if (!(await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { id: true } }))) throw notFound("Patient not found.");
  const language = typeof spoken === "string" && Object.hasOwn(LANGUAGES, spoken) ? spoken : undefined; // anything else means "let the model tell"
  const r = await dictation({ userId: actor.id, patientId }, audio, kind, language);
  await audit(actor, { type: "ai", action: "note.dictation", resourceType: "Patient", resourceId: patientId, patientId, outcome: r ? "success" : "failure", detail: `${Math.round(file.size / 1024)} KB of audio` });
  return r;
}

/** Evidence-linked pre-visit brief. Null when no model is available. */
export async function briefChart(actor: Actor, patientId: string) {
  authorize(actor, "clinical:read");
  mustBeIds(patientId);
  authorize(actor, "ai:use");
  await assertChartAccess(actor, patientId);
  const chart = await chartForTask(patientId);
  const facts = chartFacts(chart);
  await audit(actor, { type: "ai", action: "chart.brief", resourceType: "Patient", resourceId: patientId, patientId });
  const answer = await chartBrief({ userId: actor.id, patientId, identity: identityOf(chart) }, facts);
  return answer && { ...answer, facts };
}

/** Save a new note as a draft, or sign it straight away. Each note gets its own encounter. */
export async function saveNote(actor: Actor, patientId: string, raw: unknown, sign: boolean) {
  authorize(actor, "notes:write");
  mustBeIds(patientId); mustBeFlags(sign);
  await assertChartAccess(actor, patientId); // a restricted record needs a stated reason before anything is written to it
  if (sign) authorize(actor, "notes:sign");
  const n = noteInput.parse(raw);
  // Whether the note began as an AI draft is taken from our own log, not from the form the browser sent.
  const drafted = await db.aiInteraction.findFirst({ where: { task: "scribe", userId: actor.id, patientId, outcome: "ok", createdAt: { gte: new Date(Date.now() - 12 * 3_600_000) } }, orderBy: { createdAt: "desc" } });
  n.aiModel = drafted?.model;
  n.ungrounded = drafted?.ungrounded ?? 0;
  if (!(await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { id: true } }))) throw notFound("Patient not found.");
  const now = new Date();
  // the note and the entry that says who wrote it are saved together or not at all: a signed note cannot be signed again to write the entry later
  return db.$transaction(async (tx) => {
    const note = await tx.clinicalNote.create({
      data: {
        ...n, authorId: actor.id, authorName: actor.name, status: sign ? "SIGNED" : "DRAFT", signedAt: sign ? now : null,
        patient: { connect: { id: patientId } },
        encounter: {
          create: {
            identifier: `V${now.getTime().toString(36).toUpperCase()}${randomInt(1000, 9999)}`, status: sign ? "FINISHED" : "IN_PROGRESS",
            patientId, practitionerId: actor.practitionerId ?? undefined, periodStart: now, periodEnd: sign ? now : null, type: "Clinic visit",
          },
        },
      },
    });
    await audit(actor, { type: "create", action: sign ? "note.sign" : "note.save", resourceType: "ClinicalNote", resourceId: note.id, patientId, detail: n.aiModel ? `AI-drafted (${n.aiModel}), ${n.ungrounded} unverified at draft time` : undefined }, tx);
    return note.id;
  }, WITH_AUDIT);
}

/** Signing makes a note permanent and releases its patient summary to the portal. */
export async function signNote(actor: Actor, id: string) {
  authorize(actor, "notes:sign");
  mustBeIds(id);
  const note = await db.clinicalNote.findUnique({ where: { id } });
  if (!note) throw notFound("Note not found.");
  if (note.status === "SIGNED") throw new AppError("This note is already signed.", 409);
  if (note.authorId !== actor.id) throw new AppError("Only the author can sign this note.", 403);
  const now = new Date();
  await db.$transaction(async (tx) => {
    // only a draft is signed: a second press, or a discard, that landed since the check above is seen here
    const { count } = await tx.clinicalNote.updateMany({ where: { id, status: "DRAFT" }, data: { status: "SIGNED", signedAt: now } });
    if (!count) throw new AppError("This note has just been signed or discarded, so it was not signed now. Reload the page to see where it stands.", 409);
    if (note.encounterId) await tx.encounter.update({ where: { id: note.encounterId }, data: { status: "FINISHED", periodEnd: now } });
    await audit(actor, { type: "update", action: "note.sign", resourceType: "ClinicalNote", resourceId: id, patientId: note.patientId }, tx);
  }, WITH_AUDIT);
}

/** Drafts can be discarded by their author; signed notes are part of the legal record and cannot. */
export async function discardDraft(actor: Actor, id: string) {
  authorize(actor, "notes:write");
  mustBeIds(id);
  const note = await db.clinicalNote.findUnique({ where: { id } });
  if (!note || note.status !== "DRAFT" || note.authorId !== actor.id) throw notFound("Draft not found.");
  await db.$transaction(async (tx) => {
    // only a draft is discarded: one signed since the check above is part of the record and stays
    const { count } = await tx.clinicalNote.deleteMany({ where: { id, status: "DRAFT" } });
    if (!count) throw new AppError("This note has just been signed or discarded, so it was not discarded now. Reload the page to see where it stands.", 409);
    if (note.encounterId) await tx.encounter.delete({ where: { id: note.encounterId } });
    await audit(actor, { type: "delete", action: "note.draft.discard", resourceType: "ClinicalNote", resourceId: id, patientId: note.patientId }, tx);
  }, WITH_AUDIT);
}
