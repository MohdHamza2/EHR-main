// One-time recovery codes for a lost phone. Pure, so the format and matching are unit-tested without a database.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { base32Encode } from "./totp";

export const RECOVERY_CODES = 8;

/** Ten letters and digits shown as xxxxx-xxxxx: 50 bits each, and each works once. */
export const newRecoveryCodes = () => Array.from({ length: RECOVERY_CODES }, () => base32Encode(randomBytes(7)).slice(0, 10).toLowerCase().replace(/^(.{5})/, "$1-"));

const plain = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A 6-digit entry is an authenticator code; anything of recovery-code length is tried as a recovery code. */
export const looksLikeRecoveryCode = (code: string) => plain(code).length === 10;

/** The list without the matching code, or null when nothing matches. Every code is compared, so timing does not reveal a near miss. */
export function withoutCode(codes: string[], input: string): string[] | null {
  const want = Buffer.from(plain(input).padEnd(10).slice(0, 10));
  let hit = -1;
  codes.forEach((c, i) => {
    if (timingSafeEqual(Buffer.from(plain(c).padEnd(10).slice(0, 10)), want) && plain(input).length === 10) hit = i;
  });
  return hit < 0 ? null : codes.filter((_, i) => i !== hit);
}
