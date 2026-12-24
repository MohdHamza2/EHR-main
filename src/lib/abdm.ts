// Checking an ABHA number with ABDM (India's health-data exchange): a code goes to the phone linked to the ABHA,
// the patient reads it out, and ABDM answers with the name, date of birth and sex it holds.
// ABDM_MODE decides what answers: "off" (nothing), "mock" (practice, no network) or "sandbox" (ABDM's test system).
//
// shortcut: the sandbox requests below follow third-party descriptions of the v3 APIs (the official pages for the
// login calls could not be read) and have never been run against ABDM. Confirm each with the organisation's own
// sandbox credentials before relying on it; the paths and field names are all in WIRE and the two bodies below.
import { constants, publicEncrypt, randomUUID } from "node:crypto";

export interface AbhaProfile { abhaNumber: string; abhaAddress?: string; name?: string; gender?: string; dateOfBirth?: string }
export interface AbdmClient {
  mode: "mock" | "sandbox";
  /** Ask ABDM to send a code. `hint` is what to tell the person at the desk. */
  requestOtp(abhaNumber: string): Promise<{ txnId: string; hint: string }>;
  verifyOtp(txnId: string, otp: string): Promise<AbhaProfile>;
}
/** ABDM refused, or could not be reached. The message is safe to show to staff. */
export class AbdmError extends Error {}

export const MOCK_OTP = "123456";
const digits = (s: string) => s.replace(/\D/g, "");
const hyphenated = (abha: string) => digits(abha).replace(/^(\d{2})(\d{4})(\d{4})(\d{4})$/, "$1-$2-$3-$4");

/** Practice mode: no network and no real check. The code is always the same and is shown on the screen. */
export const mockAbdm = (): AbdmClient => ({
  mode: "mock",
  requestOtp: async (abha) => ({ txnId: `practice.${digits(abha)}`, hint: `Practice mode: nothing was sent. The code is ${MOCK_OTP}.` }),
  verifyOtp: async (txnId, otp) => {
    if (!txnId.startsWith("practice.")) throw new AbdmError("That code request is not known. Send a new code.");
    if (otp !== MOCK_OTP) throw new AbdmError("That code is not right.");
    return { abhaNumber: txnId.slice(9) };
  },
});

const WIRE = { session: "/sessions", certificate: "/v3/profile/public/certificate", requestOtp: "/v3/profile/login/request/otp", verify: "/v3/profile/login/verify", account: "/v3/profile/account" };
const SCOPE = ["abha-login", "mobile-verify"];

export interface AbdmSettings { clientId: string; clientSecret: string; gatewayUrl: string; abhaUrl: string }

export function sandboxAbdm(s: AbdmSettings, fetchImpl: typeof fetch = fetch): AbdmClient {
  let token: { value: string; until: number } | undefined, key: string | undefined;
  const call = async (url: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: init.method ?? "POST", signal: AbortSignal.timeout(15_000),
        headers: { "Content-Type": "application/json", "REQUEST-ID": randomUUID(), TIMESTAMP: new Date().toISOString(), "X-CM-ID": "sbx", ...init.headers },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    } catch { throw new AbdmError("ABDM could not be reached. Try again shortly."); }
    const text = await res.text();
    let json: unknown;
    try { json = JSON.parse(text); } catch { json = text; }
    if (!res.ok) {
      const j = json as { message?: string; error?: { message?: string } };
      // ABDM's own words, cut short: they say what was wrong (wrong code, too many attempts) and hold no secret of ours
      throw new AbdmError(`ABDM refused (${res.status}): ${String(j?.error?.message ?? j?.message ?? "no reason given").slice(0, 200)}`);
    }
    return json;
  };
  const bearer = async () => {
    if (!token || token.until < Date.now()) {
      const r = (await call(s.gatewayUrl + WIRE.session, { body: { clientId: s.clientId, clientSecret: s.clientSecret, grantType: "client_credentials" } })) as { accessToken?: string; expiresIn?: number };
      if (!r?.accessToken) throw new AbdmError("ABDM did not give a session. Check the client id and secret.");
      token = { value: r.accessToken, until: Date.now() + Math.max(30, (r.expiresIn ?? 600) - 60) * 1000 };
    }
    return { Authorization: `Bearer ${token.value}` };
  };
  const encrypt = async (value: string) => {
    if (!key) {
      const r = await call(s.abhaUrl + WIRE.certificate, { method: "GET", headers: await bearer() });
      const raw = typeof r === "string" ? r : String((r as { publicKey?: string })?.publicKey ?? "");
      if (raw.length < 100) throw new AbdmError("ABDM did not give its encryption key.");
      key = raw.includes("BEGIN") ? raw : `-----BEGIN PUBLIC KEY-----\n${raw.replace(/\s/g, "").match(/.{1,64}/g)!.join("\n")}\n-----END PUBLIC KEY-----`;
    }
    return publicEncrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha1" }, Buffer.from(value)).toString("base64");
  };
  return {
    mode: "sandbox",
    async requestOtp(abha) {
      const r = (await call(s.abhaUrl + WIRE.requestOtp, { headers: await bearer(), body: { scope: SCOPE, loginHint: "abha-number", loginId: await encrypt(hyphenated(abha)), otpSystem: "abdm" } })) as { txnId?: string; message?: string };
      if (!r?.txnId) throw new AbdmError("ABDM did not start a check for this number.");
      return { txnId: r.txnId, hint: String(r.message ?? "ABDM sent a code to the phone linked to this ABHA number.").slice(0, 200) };
    },
    async verifyOtp(txnId, otp) {
      const r = (await call(s.abhaUrl + WIRE.verify, { headers: await bearer(), body: { scope: SCOPE, authData: { authMethods: ["otp"], otp: { txnId, otpValue: await encrypt(otp) } } } })) as { token?: string; authResult?: string; message?: string };
      if (!r?.token || /fail/i.test(r.authResult ?? "")) throw new AbdmError(String(r?.message ?? "That code is not right.").slice(0, 200));
      const a = (await call(s.abhaUrl + WIRE.account, { method: "GET", headers: { ...(await bearer()), "X-token": `Bearer ${r.token}` } })) as Record<string, string | undefined>;
      const two = (n?: string) => String(n ?? "").padStart(2, "0");
      return {
        abhaNumber: digits(a?.ABHANumber ?? ""),
        abhaAddress: a?.preferredAbhaAddress,
        name: a?.name ?? ([a?.firstName, a?.middleName, a?.lastName].filter(Boolean).join(" ") || undefined),
        gender: a?.gender,
        dateOfBirth: a?.yearOfBirth ? `${a.yearOfBirth}-${two(a.monthOfBirth)}-${two(a.dayOfBirth)}` : undefined,
      };
    },
  };
}

const GENDER: Record<string, string> = { M: "MALE", F: "FEMALE", O: "OTHER", MALE: "MALE", FEMALE: "FEMALE", OTHER: "OTHER" };
// any script: a name in Devanagari or Telugu is compared letter for letter, not emptied
const words = (s: string) => s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\s]/gu, " ").split(/\s+/).filter(Boolean).sort().join(" "); // initials count: "K Ramesh" is not "S Ramesh"

/** What ABDM holds that differs from the registration, in plain words. Only what ABDM actually sent is compared. */
export function compareAbha(patient: { firstName: string; lastName: string; dateOfBirth: Date; gender: string }, p: AbhaProfile): string[] {
  const out: string[] = [];
  if (p.name && words(p.name) !== words(`${patient.firstName} ${patient.lastName}`)) out.push(`ABDM has the name as "${p.name.slice(0, 80)}".`);
  const dob = patient.dateOfBirth.toISOString().slice(0, 10);
  // ABDM may hold only the year of birth: then only the year is compared
  if (p.dateOfBirth && (/-00-00$/.test(p.dateOfBirth) ? p.dateOfBirth.slice(0, 4) !== dob.slice(0, 4) : p.dateOfBirth !== dob)) out.push(`ABDM has the date of birth as ${p.dateOfBirth.replace(/-00-00$/, " (year only)")}.`);
  const g = p.gender && GENDER[p.gender.toUpperCase()];
  if (g && patient.gender !== "UNKNOWN" && g !== patient.gender) out.push(`ABDM has the sex as ${g.toLowerCase()}.`);
  return out;
}
