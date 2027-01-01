import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { env } from "@/lib/env";

// One stable secret protects stored two-step secrets and the audit chain.
// Changing it makes existing two-step secrets unreadable and earlier audit entries unverifiable, and every stored
// image is refused until its fingerprint is taken again (SEAL_SCANS_AGAIN).
const key = (purpose: string) => Buffer.from(hkdfSync("sha256", env().DATA_KEY ?? env().NEXTAUTH_SECRET, "", `sanativa:${purpose}`, 32));

/** Encrypt a short secret for storage (AES-256-GCM, random nonce). */
export function seal(plain: string, purpose: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(purpose), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
}

export function open(sealed: string, purpose: string): string {
  const raw = Buffer.from(sealed, "base64url");
  const d = createDecipheriv("aes-256-gcm", key(purpose), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}

/** Keyed fingerprint: cannot be recomputed by someone who can edit the database but does not hold the key. */
export const mac = (purpose: string, data: string) => createHmac("sha256", key(purpose)).update(data).digest("hex");
