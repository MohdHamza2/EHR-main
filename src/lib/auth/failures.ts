import { db } from "@/lib/db";
import { open, seal } from "@/lib/crypto";
import { LOCK_MINUTES, MAX_FAILED_LOGINS } from "./lockout";
import { withoutCode } from "./recovery";

/**
 * Count a wrong password or code, wherever it was typed. Atomic, so parallel guesses cannot all read the same
 * count and slip under the limit. Returns true when this failure locked the account.
 * `endSessions` signs the person out as well: used when the guess came from inside an open session.
 */
export async function countFailure(userId: string, endSessions = false): Promise<boolean> {
  const { failedLoginCount } = await db.user.update({ where: { id: userId }, data: { failedLoginCount: { increment: 1 } }, select: { failedLoginCount: true } });
  if (failedLoginCount < MAX_FAILED_LOGINS) return false;
  await db.user.update({ where: { id: userId }, data: { failedLoginCount: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000), ...(endSessions ? { sessionVersion: { increment: 1 } } : {}) } });
  return true;
}

/** Use up one recovery code. The write is conditional on the stored list being unchanged, so a code cannot be used twice even when two requests race. */
export async function consumeRecoveryCode(user: { id: string; recoveryCodes: string | null }, code: string): Promise<boolean> {
  if (!user.recoveryCodes) return false;
  const left = withoutCode(JSON.parse(open(user.recoveryCodes, "recovery")) as string[], code);
  if (!left) return false;
  return (await db.user.updateMany({ where: { id: user.id, recoveryCodes: user.recoveryCodes }, data: { recoveryCodes: seal(JSON.stringify(left), "recovery") } })).count === 1;
}
