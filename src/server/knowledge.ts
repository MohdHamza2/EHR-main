// The clinic's own reference library and the assistant that answers from it.
// It holds guidelines and protocols, never patient data. An answer is built only from passages
// found in the library; every statement carries a quote that is checked against its passage.
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, can, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { embed } from "@/lib/ai/gateway";
import { chunkText, rank } from "@/lib/ai/retrieval";
import { knowledgeAnswer } from "@/lib/ai/tasks";
import { PAIRS } from "@/lib/clinical/medSafety";
import { mustBeIds } from "@/lib/bound";

// shortcut: every passage is scored in memory on each question, fine to 2,000 passages; move to pgvector and a full-text index beyond that
export const LIBRARY_LIMIT = 2000;

const docInput = z.object({
  title: z.string().trim().min(3, "Give the document a title").max(200),
  source: z.string().trim().min(3, "Say where this text comes from: publisher, year and link").max(500),
  text: z.string().trim().min(200, "Paste at least a paragraph of text").max(400_000, "That is too long to add in one go; split it into parts"),
});

async function embedAll(texts: string[], kind: "document" | "query"): Promise<number[][] | null> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 32) {
    const batch = await embed(texts.slice(i, i + 32), kind);
    if (!batch) return null; // no embedding model: the library still works on keywords
    out.push(...batch);
  }
  return out;
}

const passageText = (heading: string | null, text: string) => (heading ? `${heading}\n${text}` : text);

async function store(actor: Actor, d: z.infer<typeof docInput>, builtIn: boolean) {
  const passages = chunkText(d.text);
  const others = await db.knowledgeChunk.count({ where: builtIn ? { document: { NOT: { title: d.title } } } : {} });
  if (others + passages.length > LIBRARY_LIMIT) throw new AppError(`The library holds at most ${LIBRARY_LIMIT} passages. Remove a document first.`, 400);
  if (!builtIn && (await db.knowledgeDocument.count({ where: { title: d.title } }))) throw new AppError("A document with this title is already in the library.", 400);
  const vectors = await embedAll(passages.map((p) => passageText(p.heading, p.text)), "document");
  const doc = await db.$transaction(async (tx) => {
    if (builtIn) await tx.knowledgeDocument.deleteMany({ where: { title: d.title } });
    return tx.knowledgeDocument.create({
      data: { title: d.title, source: d.source, builtIn, embedded: !!vectors, createdById: actor.id, chunks: { create: passages.map((p, i) => ({ ordinal: i, heading: p.heading, text: p.text, embedding: vectors?.[i] ?? [] })) } },
    });
  });
  await audit(actor, { type: "create", action: "knowledge.add", resourceType: "KnowledgeDocument", resourceId: doc.id, detail: `${passages.length} passages${vectors ? "" : ", keyword search only"}` });
  return { passages: passages.length, embedded: !!vectors };
}

export async function listDocuments(actor: Actor) {
  authorize(actor, "knowledge:read");
  return db.knowledgeDocument.findMany({ orderBy: { title: "asc" }, select: { id: true, title: true, source: true, builtIn: true, embedded: true, createdAt: true, _count: { select: { chunks: true } } } });
}

export async function addDocument(actor: Actor, raw: unknown) {
  authorize(actor, "knowledge:manage");
  return store(actor, docInput.parse(raw), false);
}

export async function removeDocument(actor: Actor, id: string) {
  authorize(actor, "knowledge:manage");
  mustBeIds(id);
  const doc = await db.knowledgeDocument.delete({ where: { id } }).catch(() => null);
  if (!doc) throw notFound("Document not found.");
  await audit(actor, { type: "delete", action: "knowledge.remove", resourceType: "KnowledgeDocument", resourceId: id, detail: doc.title.slice(0, 200) });
}

/** The drug interaction rules this system enforces at prescribing, as a searchable document. Loading it again replaces it. */
export async function loadBuiltIn(actor: Actor) {
  authorize(actor, "knowledge:manage");
  const text = PAIRS.map((r) => `## ${r.title}\n\nSeverity: ${r.severity}. ${r.detail} Source: ${r.basis}.`).join("\n\n");
  return store(actor, { title: "Drug interaction rules checked by this system", source: "Built in. Each rule names its own published source.", text }, true);
}

const askInput = z.object({ question: z.string().trim().min(5, "Ask a full question").max(500) });

export interface KnowledgeResult {
  /** The passages the answer may draw on, numbered as they are cited. */
  passages: { n: number; title: string; source: string; heading: string | null; text: string }[];
  /** null when no AI answer was produced: the passages are still shown. */
  statements: { text: string; source: number; quote: string }[] | null;
  dropped: number;
  model: string | null;
  search: "meaning and keywords" | "keywords";
}

export async function ask(actor: Actor, raw: unknown): Promise<KnowledgeResult> {
  authorize(actor, "knowledge:read");
  const { question } = askInput.parse(raw);
  const chunks = await db.knowledgeChunk.findMany({ take: LIBRARY_LIMIT, select: { heading: true, text: true, embedding: true, document: { select: { title: true, source: true } } } });
  const queryVector = chunks.some((c) => c.embedding.length) ? ((await embedAll([question], "query"))?.[0] ?? null) : null;
  const top = rank(question, chunks.map((c) => ({ text: `${c.document.title}\n${passageText(c.heading, c.text)}`, embedding: c.embedding })), queryVector).map((i) => chunks[i]);
  const answer = top.length && can(actor, "ai:use") ? await knowledgeAnswer({ userId: actor.id }, question, top.map((c) => passageText(c.heading, c.text))) : null;
  // The question is not stored: it may describe a patient.
  await audit(actor, { type: "search", action: "knowledge.ask", resourceType: "KnowledgeDocument", detail: `${top.length} passages found; ${answer ? `${answer.value.statements.length} cited statements, ${answer.value.dropped} removed` : "no AI answer"}` });
  return {
    passages: top.map((c, i) => ({ n: i + 1, title: c.document.title, source: c.document.source, heading: c.heading, text: c.text })),
    statements: answer?.value.statements ?? null,
    dropped: answer?.value.dropped ?? 0,
    model: answer?.model ?? null,
    search: queryVector ? "meaning and keywords" : "keywords",
  };
}
