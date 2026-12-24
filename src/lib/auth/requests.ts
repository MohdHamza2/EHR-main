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
