import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { mac } from "@/lib/crypto";
import type { Actor } from "@/lib/auth/session";

export interface AuditEntry {
  type: "read" | "create" | "update" | "delete" | "search" | "ai" | "export";
  action: string; // e.g. "chart.view", "medication.prescribe"
  resourceType: string;
  resourceId?: string;
  patientId?: string;
  outcome?: "success" | "failure";
  detail?: string;
}

/** The fields a fingerprint covers: everything that says who did what to whose record, when and from where. */
export interface Chained {
  id: string;
  type: string;
  action: string;
  userId?: string | null;
  userName?: string | null;
  userRole?: string | null;
  resourceType: string;
  resourceId?: string | null;
  patientId?: string | null;
  occurredAt: Date;
  ipAddress?: string | null;
  userAgent?: string | null;
  outcome: string;
  outcomeDescription?: string | null;
}

/** Keyed fingerprint of an entry together with the fingerprint before it: editing or removing an entry breaks every later one. */
export const auditDigest = (prev: string | null, e: Chained) =>
  mac("audit", JSON.stringify([prev, e.id, e.type, e.action, e.userId ?? null, e.userName ?? null, e.userRole ?? null, e.resourceType, e.resourceId ?? null, e.patientId ?? null, e.occurredAt.toISOString(), e.ipAddress ?? null, e.userAgent ?? null, e.outcome, e.outcomeDescription ?? null]));

export interface ChainState { prev: string | null; started: boolean; checked: number; legacy: number }

/**
 * Check a batch of entries in sequence order. Returns the sequence number of the first entry that does not
 * fit the chain, or null. Entries written before chaining existed (no fingerprint, at the very start) are counted as legacy.
 */
export function checkChain(rows: (Chained & { seq: number; hash: string | null; prevHash: string | null })[], s: ChainState): number | null {
  for (const r of rows) {
    if (!r.hash && !s.started) { s.legacy++; continue; }
    s.started = true;
    if (!r.hash || r.prevHash !== s.prev || auditDigest(s.prev, r) !== r.hash) return r.seq;
    s.prev = r.hash;
    s.checked++;
  }
  return null;
}

/**
 * A transaction that ends with its own audit entry may wait its turn for the trail: longer than the 5 seconds a transaction gets by default.
 * shortcut: it holds the rows it changed while it waits, and work waiting for those rows still gives up after 5 seconds; measure under load before a busy clinic relies on it.
 */
export const WITH_AUDIT = { timeout: 30_000 };

/**
 * Append one entry to the chain. One writer at a time, so the chain stays a single line.
 * Given `within`, the entry is written in that transaction: it and the change it records are saved together or not at
 * all. Call it last there, with nothing slow after it: the lock is held until that transaction ends, and every other
 * audit write waits for it. A second entry in the same transaction is fine (a hospital stay that ends as died writes two):
 * it is given `within` too. Never follow it with a plain audit() in the same transaction: that one would wait for this
 * one's lock. The transaction must be READ COMMITTED (the default): under a stricter level the last entry would be read
 * from before the wait for the lock, and the chain could fork.
 */
export async function appendAudit(data: Omit<Chained, "id" | "occurredAt">, within?: Prisma.TransactionClient): Promise<void> {
  const row = { ...data, id: randomUUID(), occurredAt: new Date() };
  const write = async (tx: Prisma.TransactionClient) => {
    // shortcut: a database-wide lock serialises audit writes, fine for one clinic; partition the chain if writes queue up
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7203)`;
    const last = await tx.auditEvent.findFirst({ orderBy: { seq: "desc" }, select: { hash: true } });
    await tx.auditEvent.create({ data: { ...row, prevHash: last?.hash ?? null, hash: auditDigest(last?.hash ?? null, row) } });
  };
  await (within ? write(within) : db.$transaction(write));
}

async function requestMeta() {
  try {
    const h = await (await import("next/headers")).headers();
    return { ipAddress: h.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? null /* the entry our own proxy appended; earlier ones are whatever the client sent */, userAgent: h.get("user-agent")?.slice(0, 300) ?? null };
  } catch {
    return {}; // outside a request (tests, scripts)
  }
}

/**
 * Append to the audit trail. Awaited and allowed to throw: if we cannot record an access to
 * patient data, the access itself must fail (HIPAA 164.312(b) audit controls).
 * `within`: write it in the caller's transaction, as its last step (see appendAudit).
 */
export async function audit(actor: Actor, e: AuditEntry, within?: Prisma.TransactionClient): Promise<void> {
  await appendAudit({
    type: e.type,
    action: e.action,
    resourceType: e.resourceType,
    resourceId: e.resourceId,
    patientId: e.patientId,
    userId: actor.id,
    userName: actor.name,
    userRole: actor.role,
    outcome: e.outcome ?? "success",
    outcomeDescription: e.detail?.slice(0, 500),
    ...(await requestMeta()),
  }, within);
}
