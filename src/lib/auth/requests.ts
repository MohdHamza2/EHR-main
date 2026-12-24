import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { open } from "@/lib/crypto";

/** How long a request waits for its second person. After this the half-passwords handed out are useless. */
export const REQUEST_HOURS = 72;
export const requestExpired = (requestedAt: Date, now = new Date()) => now.getTime() - requestedAt.getTime() > REQUEST_HOURS * 3_600_000;

/** One half of a one-time password: 48 random bits. The account's password is two halves typed together. */
export const passwordHalf = () => randomBytes(6).toString("base64url");

export const REQUEST_LABEL: Record<string, string> = { CREATE: "New account", PASSWORD: "Password reset", TWO_STEP: "Remove two-step sign-in" };

type Request = { id: string; userId: string; kind: string; requestedById: string; passwordHash: string | null; sealedHalf: string | null };

/**
 * Carry out a confirmed request inside the caller's transaction and close it. Returns the second half of the one-time
 * password where there is one. Used by the confirming person's screen and by the server's command line.
 */
export async function applyAccountRequest(tx: Prisma.TransactionClient, r: Request, by: { id?: string; name: string }): Promise<string | undefined> {
  const now = new Date();
  if (r.kind === "TWO_STEP") {
    await tx.user.update({ where: { id: r.userId }, data: { totpResetById: r.requestedById, totpResetAt: now, totpSecret: null, totpEnabledAt: null, totpLastStep: null, recoveryCodes: null, sessionVersion: { increment: 1 } } });
  } else {
    if (!r.passwordHash) throw new Error("request holds no password");
    await tx.user.update({ where: { id: r.userId }, data: { password: r.passwordHash, mustChangePassword: true, passwordResetById: r.requestedById, passwordResetAt: now, failedLoginCount: 0, lockedUntil: null, sessionVersion: { increment: 1 } } });
  }
  const half = r.sealedHalf ? open(r.sealedHalf, "account-request") : undefined;
  await tx.accountRequest.update({ where: { id: r.id }, data: { outcome: "CONFIRMED", openKey: null, decidedAt: now, decidedById: by.id, decidedByName: by.name, sealedHalf: null, passwordHash: null } });
  return half;
}

/** Did `creatorId` open this account alone, with nobody confirming or vouching for it since? Then the creator may hold its password. */
async function openedAloneBy(tx: Prisma.TransactionClient, userId: string, creatorId: string) {
  const u = await tx.user.findUnique({ where: { id: userId }, select: { createdById: true } });
  return u?.createdById === creatorId && (await tx.accountRequest.count({ where: { userId, kind: "CREATE", outcome: "CONFIRMED" } })) === 0;
}

/**
 * Are these two accounts two independent people? Not when either opened the other alone: one person may then be signed
 * in as both, whichever of the two asks and whichever confirms.
 */
export async function independentOf(tx: Prisma.TransactionClient, approverId: string, requesterId: string) {
  return !(await openedAloneBy(tx, approverId, requesterId)) && !(await openedAloneBy(tx, requesterId, approverId));
}

/** From the server console only: record that an account opened by one person belongs to a real, separate person. */
export async function vouchFor(tx: Prisma.TransactionClient, userId: string, by: string) {
  const u = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { createdById: true } });
  // An account with a request of its own is decided on the Account requests page: vouching must not overrule one that is waiting or was refused
  if (await tx.accountRequest.count({ where: { userId, kind: "CREATE" } })) return false;
  await tx.accountRequest.create({ data: { userId, kind: "CREATE", requestedById: u.createdById ?? "unknown", requestedByName: "opened by one person", decidedByName: by, decidedAt: new Date(), outcome: "CONFIRMED" } });
  return true;
}
