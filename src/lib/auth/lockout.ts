// Brute-force protection. Pure so the policy is unit-tested without a database.
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;

export interface LockState {
  failedLoginCount: number;
  lockedUntil: Date | null;
}

export const isLocked = (s: LockState, now = new Date()) => !!s.lockedUntil && s.lockedUntil > now;

/** State after a wrong password: the fifth consecutive failure locks the account for 15 minutes. */
export function afterFailure(s: LockState, now = new Date()): LockState {
  const count = s.failedLoginCount + 1;
  return count >= MAX_FAILED_LOGINS
    ? { failedLoginCount: 0, lockedUntil: new Date(now.getTime() + LOCK_MINUTES * 60_000) }
    : { failedLoginCount: count, lockedUntil: null };
}

export const afterSuccess = (): LockState => ({ failedLoginCount: 0, lockedUntil: null });

/** Only same-site relative paths are allowed as a post-login destination. */
// Printable ASCII only: browsers strip tabs and newlines from URLs, which would turn "/\t/evil.example" into "//evil.example".
export const safeCallbackUrl = (url: string | null | undefined) => (url && /^\/(?![/\\])[\x21-\x7e]*$/.test(url) ? url : "/");
