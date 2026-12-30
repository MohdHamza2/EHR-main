import { describe, expect, it } from "vitest";

process.env.DATABASE_URL ??= "postgresql://test";
process.env.NEXTAUTH_SECRET ??= "test-secret-test-secret-test-secret-1234";

import { auditDigest, checkChain, type Chained } from "./audit";
import { open, seal } from "./crypto";
import { base32Decode, base32Encode, otpauthUri, totp, verifyTotp } from "./auth/totp";

// RFC 6238 Appendix B, SHA-1 secret "12345678901234567890"; the 6-digit code is the last six digits of the 8-digit vector.
const SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("TOTP (RFC 6238)", () => {
  it("matches the published test vectors", () => {
    expect(SECRET).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode(SECRET).toString()).toBe("12345678901234567890");
    expect(totp(SECRET, Math.floor(59 / 30))).toBe("287082");
    expect(totp(SECRET, Math.floor(1111111109 / 30))).toBe("081804");
    expect(totp(SECRET, Math.floor(1234567890 / 30))).toBe("005924");
    expect(totp(SECRET, Math.floor(2000000000 / 30))).toBe("279037");
  });
  it("accepts the current code and one step of clock drift, nothing else", () => {
    const now = 1234567890_000, step = Math.floor(now / 30_000);
    expect(verifyTotp(SECRET, "005924", null, now)).toBe(step);
    expect(verifyTotp(SECRET, "005 924", null, now)).toBe(step);
    expect(verifyTotp(SECRET, totp(SECRET, step - 1), null, now)).toBe(step - 1);
    expect(verifyTotp(SECRET, totp(SECRET, step + 1), null, now)).toBe(step + 1);
    expect(verifyTotp(SECRET, totp(SECRET, step - 2), null, now)).toBeNull();
    expect(verifyTotp(SECRET, "000000", null, now)).toBeNull();
    expect(verifyTotp(SECRET, "12345", null, now)).toBeNull();
  });
  it("refuses a code that was already used", () => {
    const now = 1234567890_000, step = Math.floor(now / 30_000);
    expect(verifyTotp(SECRET, "005924", step, now)).toBeNull();
    expect(verifyTotp(SECRET, totp(SECRET, step - 1), step, now)).toBeNull();
    expect(verifyTotp(SECRET, totp(SECRET, step + 1), step, now)).toBe(step + 1);
  });
  it("builds a URI authenticator apps accept", () => {
    expect(otpauthUri("ABC", "a@b.co", "Sanativa Health")).toBe("otpauth://totp/Sanativa%20Health:a%40b.co?secret=ABC&issuer=Sanativa%20Health&algorithm=SHA1&digits=6&period=30");
  });
});

describe("sealed secrets", () => {
  it("round-trips, never stores the plain text, and rejects tampering or the wrong purpose", () => {
    const sealed = seal("JBSWY3DPEHPK3PXP", "totp");
    expect(sealed).not.toContain("JBSWY3DP");
    expect(seal("JBSWY3DPEHPK3PXP", "totp")).not.toBe(sealed); // random nonce
    expect(open(sealed, "totp")).toBe("JBSWY3DPEHPK3PXP");
    expect(() => open(sealed, "other")).toThrow();
    // one bit of the stored bytes flipped: changing the text's last characters could leave the bytes as they were, about once in a thousand runs
    const raw = Buffer.from(sealed, "base64url");
    raw[raw.length - 1] ^= 1;
    expect(() => open(raw.toString("base64url"), "totp")).toThrow();
  });
});

describe("audit chain", () => {
  const entry = (n: number): Chained => ({ id: `e${n}`, type: "read", action: "chart.view", userId: "u1", userName: "Dr. A", userRole: "PHYSICIAN", resourceType: "Patient", resourceId: "p1", patientId: "p1", occurredAt: new Date(1_700_000_000_000 + n), outcome: "success" });
  const chain = (n: number) => {
    let prev: string | null = null;
    return Array.from({ length: n }, (_, i) => {
      const e = entry(i), hash = auditDigest(prev, e), row = { ...e, seq: i + 1, prevHash: prev, hash };
      prev = hash;
      return row;
    });
  };
  const fresh = () => ({ prev: null, started: false, checked: 0, legacy: 0 });

  it("accepts an untouched chain, across batches", () => {
    const rows = chain(5), s = fresh();
    expect(checkChain(rows.slice(0, 2), s)).toBeNull();
    expect(checkChain(rows.slice(2), s)).toBeNull();
    expect(s.checked).toBe(5);
  });
  it("detects an edited entry", () => {
    const rows = chain(5);
    rows[2] = { ...rows[2], patientId: "someone-else" };
    expect(checkChain(rows, fresh())).toBe(3);
  });
  it("detects a removed entry and an inserted one", () => {
    const rows = chain(5);
    expect(checkChain([rows[0], rows[1], rows[3], rows[4]], fresh())).toBe(4);
    const forged = { ...entry(99), seq: 3, prevHash: null, hash: null };
    expect(checkChain([rows[0], rows[1], forged, rows[2]], fresh())).toBe(3);
  });
  it("counts entries from before chaining as legacy, but only at the start", () => {
    const legacy = { ...entry(50), seq: 0, prevHash: null, hash: null }, rows = chain(3), s = fresh();
    expect(checkChain([legacy, ...rows], s)).toBeNull();
    expect(s).toMatchObject({ legacy: 1, checked: 3 });
    // wiping the fingerprints of the oldest entries does not turn them into "legacy"
    expect(checkChain([{ ...rows[0], hash: null, prevHash: null }, rows[1], rows[2]], fresh())).toBe(2);
  });
});

import { imageType } from "./image";

describe("uploaded picture type", () => {
  it("is decided by the file's first bytes, not its name", () => {
    expect(imageType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]))).toBe("image/png");
    expect(imageType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe("image/jpeg");
    expect(imageType(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"))).toBeNull();
    expect(imageType(new TextEncoder().encode("<html><script>alert(1)</script></html>"))).toBeNull();
    expect(imageType(Uint8Array.from([0x25, 0x50, 0x44, 0x46]))).toBeNull(); // PDF
    expect(imageType(new Uint8Array(0))).toBeNull();
  });
});

import { looksLikeRecoveryCode, newRecoveryCodes, RECOVERY_CODES, withoutCode } from "@/lib/auth/recovery";

describe("recovery codes", () => {
  it("makes distinct codes in the printed format", () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(RECOVERY_CODES);
    expect(new Set(codes).size).toBe(RECOVERY_CODES);
    for (const c of codes) expect(c).toMatch(/^[a-z2-7]{5}-[a-z2-7]{5}$/);
  });
  it("accepts a code however it is typed, and removes only that one", () => {
    const codes = ["abcde-fghij", "klmno-pqrst"];
    expect(withoutCode(codes, "ABCDE FGHIJ")).toEqual(["klmno-pqrst"]);
    expect(withoutCode(codes, "klmnopqrst")).toEqual(["abcde-fghij"]);
  });
  it("refuses a wrong, short or empty code", () => {
    const codes = ["abcde-fghij"];
    expect(withoutCode(codes, "abcde-fghik")).toBeNull();
    expect(withoutCode(codes, "abcde")).toBeNull();
    expect(withoutCode(codes, "")).toBeNull();
    expect(withoutCode([], "abcde-fghij")).toBeNull();
  });
  it("tells a recovery code from a 6-digit authenticator code", () => {
    expect(looksLikeRecoveryCode("123 456")).toBe(false);
    expect(looksLikeRecoveryCode("abcde-fghij")).toBe(true);
  });
});

import { readSettings } from "./env";
describe("two-step sign-in for staff", () => {
  const base = { DATABASE_URL: "postgresql://localhost/x", NEXTAUTH_SECRET: "x".repeat(32) };
  it("is required unless it is switched off by name, and a mistyped value is refused, not read as off", () => {
    expect(readSettings(base)).toMatchObject({ success: true, data: { REQUIRE_STAFF_2FA: true } });
    expect(readSettings({ ...base, REQUIRE_STAFF_2FA: "true" })).toMatchObject({ data: { REQUIRE_STAFF_2FA: true } });
    expect(readSettings({ ...base, REQUIRE_STAFF_2FA: "false" })).toMatchObject({ data: { REQUIRE_STAFF_2FA: false } });
    expect(readSettings({ ...base, REQUIRE_STAFF_2FA: "no" }).success).toBe(false);
  });
});

import { overLimit } from "./limit";
describe("the limit on a machine interface", () => {
  it("lets the stated number through in a minute, refuses the next, and recovers when the minute has passed", () => {
    const t = 1_000_000;
    expect([1, 2, 3].map((k) => overLimit("test-a", 3, t + k))).toEqual([false, false, false]);
    expect(overLimit("test-a", 3, t + 4)).toBe(true);
    expect(overLimit("test-b", 3, t + 4), "each interface is counted apart").toBe(false);
    // a sender that keeps retrying is not locked out by its own refused messages: it is let through as soon as the oldest one is a minute old
    expect([5, 6, 7].map((k) => overLimit("test-a", 3, t + k))).toEqual([true, true, true]);
    expect(overLimit("test-a", 3, t + 60_002)).toBe(false);
    expect(overLimit("test-a", 3, t + 61_000)).toBe(false);
  });
});
