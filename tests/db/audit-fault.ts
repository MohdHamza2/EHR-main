// Checks shared by the database tests of steps that are saved with their audit entry.
import type { Prisma } from "@prisma/client";
import { expect } from "vitest";
import { appendAudit } from "@/lib/audit";
import { db } from "@/lib/db";

const counter = `pg_get_serial_sequence('"AuditEvent"', 'seq')`;

/** Runs a step while the audit trail cannot take an entry (its counter is set back to a number already taken), and gives the step's fault, or null if it went through. */
export async function withoutAudit(step: () => Promise<unknown>): Promise<{ code?: string; status?: number; message?: string } | null> {
  if (!(await db.auditEvent.count())) await appendAudit({ type: "read", action: "test.first", resourceType: "Test", outcome: "success" }); // a trail with nothing in it has no number to clash with
  await db.$executeRawUnsafe(`SELECT setval(${counter}, (SELECT min(seq) FROM "AuditEvent"), false)`);
  return step().then(() => null, (e: { code?: string; status?: number; message?: string }) => e)
    .finally(() => db.$executeRawUnsafe(`SELECT setval(${counter}, (SELECT max(seq) FROM "AuditEvent"))`));
}

/** The row and the newest audit entry of that action were written by one and the same transaction. */
export async function together(table: string, column: string, value: string, action: string, resourceId = value) {
  const [row] = await db.$queryRawUnsafe<{ tx: string }[]>(`SELECT xmin::text AS tx FROM "${table}" WHERE "${column}" = $1`, value);
  const [entry] = await db.$queryRawUnsafe<{ tx: string }[]>(`SELECT xmin::text AS tx FROM "AuditEvent" WHERE "resourceId" = $1 AND action = $2 ORDER BY seq DESC LIMIT 1`, resourceId, action);
  expect(row?.tx, `${action}: the change is there`).toBeDefined();
  expect(entry?.tx, `${action}: the entry was written by the transaction that made the change`).toBe(row.tx);
}

/**
 * Holds rows inside a colleague's uncommitted change until `mine` is waiting for one of them, then lets the change commit,
 * and gives what `mine` came to: null, or its refusal. Nothing here depends on how fast the machine is.
 */
export async function behind(change: (tx: Prisma.TransactionClient) => Promise<unknown>, mine: () => Promise<unknown>): Promise<{ status?: number; message?: string } | null> {
  let commit!: () => void, begun!: () => void;
  const held = new Promise<void>((r) => (commit = r)), locked = new Promise<void>((r) => (begun = r));
  const colleague = db.$transaction(async (tx) => { await change(tx); begun(); await held; }, { timeout: 30_000 });
  await Promise.race([locked, colleague]); // a change that fails is reported, not waited for
  const late = mine().then(() => null, (e: { status?: number; message?: string }) => ({ status: e.status, message: e.message }));
  let ended = false; // `mine` was refused before it waited for anything: its own refusal is what the caller is shown
  void late.then(() => { ended = true; });
  try {
    for (let i = 0; ; i++) {
      // a wait in this database only: another database on the same server may be busy with its own tests
      const [{ n }] = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE NOT l.granted AND a.datname = current_database()`;
      if (Number(n) > 0 || ended) break;
      if (i > 400) throw new Error("the second writer never reached its write");
      await new Promise((r) => setTimeout(r, 25));
    }
  } finally { commit(); await colleague.catch(() => {}); }
  await colleague;
  return late;
}
