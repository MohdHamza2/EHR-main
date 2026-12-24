import { constants, generateKeyPairSync, privateDecrypt } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AbdmError, compareAbha, MOCK_OTP, mockAbdm, sandboxAbdm } from "./abdm";

describe("practice mode", () => {
  it("answers for the number that was asked about, only with the practice code", async () => {
    const c = mockAbdm(), { txnId, hint } = await c.requestOtp("91-1234-5678-9012");
    expect(hint).toContain("Practice mode");
    await expect(c.verifyOtp(txnId, "000000")).rejects.toThrow(AbdmError);
    await expect(c.verifyOtp("something-else", MOCK_OTP)).rejects.toThrow(/not known/);
    expect(await c.verifyOtp(txnId, MOCK_OTP)).toEqual({ abhaNumber: "91123456789012" });
  });
});

describe("the sandbox client, against a stand-in for ABDM", () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const open = (b64: string) => privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha1" }, Buffer.from(b64, "base64")).toString();
  const settings = { clientId: "id", clientSecret: "secret", gatewayUrl: "https://gw.test/v3", abhaUrl: "https://abha.test/api" };
  const standIn = (over: Record<string, () => Response> = {}) => {
    const seen: { url: string; headers: Record<string, string>; body?: Record<string, unknown> }[] = [];
    const reply = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const path = new URL(url).pathname;
      if (over[path]) return over[path]();
      if (path.endsWith("/sessions")) return reply({ accessToken: "tok", expiresIn: 600 });
      if (path.endsWith("/certificate")) return reply({ publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") });
      if (path.endsWith("/request/otp")) return reply({ txnId: "txn-1", message: "OTP sent to mobile ending ******1234" });
      if (path.endsWith("/login/verify")) return reply({ token: "x-tok", authResult: "success" });
      return reply({ ABHANumber: "91-1234-5678-9012", name: "Asha Verma", gender: "F", dayOfBirth: "5", monthOfBirth: "3", yearOfBirth: "1980", preferredAbhaAddress: "asha@sbx" });
    }) as unknown as typeof fetch;
    return { seen, fetchImpl };
  };

  it("signs in once, sends the number and the code encrypted, and reads the profile back", async () => {
    const { seen, fetchImpl } = standIn(), c = sandboxAbdm(settings, fetchImpl);
    const { txnId, hint } = await c.requestOtp("91123456789012");
    expect(hint).toContain("1234");
    const profile = await c.verifyOtp(txnId, "654321");
    expect(profile).toEqual({ abhaNumber: "91123456789012", abhaAddress: "asha@sbx", name: "Asha Verma", gender: "F", dateOfBirth: "1980-03-05" });
    expect(seen.filter((s) => s.url.endsWith("/sessions"))).toHaveLength(1); // the session and the key are kept, not fetched for each call
    expect(seen.filter((s) => s.url.endsWith("/certificate"))).toHaveLength(1);
    const asked = seen.find((s) => s.url.endsWith("/request/otp"))!, checked = seen.find((s) => s.url.endsWith("/login/verify"))!;
    expect(open(asked.body!.loginId as string)).toBe("91-1234-5678-9012");
    expect(JSON.stringify(asked.body)).not.toContain("91123456789012");
    expect(open((checked.body!.authData as { otp: { otpValue: string } }).otp.otpValue)).toBe("654321");
    expect(asked.headers).toMatchObject({ Authorization: "Bearer tok", "X-CM-ID": "sbx" });
    expect(seen.at(-1)!.headers["X-token"]).toBe("Bearer x-tok");
    expect(new Set(seen.map((s) => s.headers["REQUEST-ID"])).size).toBe(seen.length); // a new request id each time
  });

  it("reports a refusal in ABDM's words without the secret, and a wrong code as a wrong code", async () => {
    const refused = standIn({ "/v3/sessions": () => new Response(JSON.stringify({ error: { message: "Invalid client" } }), { status: 401 }) });
    const e = await sandboxAbdm(settings, refused.fetchImpl).requestOtp("91123456789012").catch((x) => x);
    expect(e).toBeInstanceOf(AbdmError);
    expect(e.message).toBe("ABDM refused (401): Invalid client");
    const wrong = standIn({ "/api/v3/profile/login/verify": () => new Response(JSON.stringify({ authResult: "failed", message: "Invalid OTP" })) });
    await expect(sandboxAbdm(settings, wrong.fetchImpl).verifyOtp("txn-1", "111111")).rejects.toThrow("Invalid OTP");
    const down = (async () => { throw new Error("ECONNREFUSED 10.0.0.1"); }) as unknown as typeof fetch;
    await expect(sandboxAbdm(settings, down).requestOtp("91123456789012")).rejects.toThrow("ABDM could not be reached. Try again shortly.");
  });
});

describe("comparing ABDM's answer with the registration", () => {
  const patient = { firstName: "Asha", lastName: "Verma", dateOfBirth: new Date("1980-03-05T00:00:00Z"), gender: "FEMALE" };
  it("finds nothing when they agree, whatever the order or case of the name, and when ABDM holds only the year", () => {
    expect(compareAbha(patient, { abhaNumber: "x", name: "VERMA  asha", gender: "F", dateOfBirth: "1980-03-05" })).toEqual([]);
    expect(compareAbha(patient, { abhaNumber: "x", dateOfBirth: "1980-00-00" })).toEqual([]);
    expect(compareAbha(patient, { abhaNumber: "x" })).toEqual([]);
    // an initial counts, and names in Indian scripts are compared letter for letter, never emptied into agreement
    expect(compareAbha({ ...patient, firstName: "K", lastName: "Ramesh" }, { abhaNumber: "x", name: "S Ramesh" })).toHaveLength(1);
    expect(compareAbha({ ...patient, firstName: "आशा", lastName: "वर्मा" }, { abhaNumber: "x", name: "वर्मा आशा" })).toEqual([]);
    expect(compareAbha({ ...patient, firstName: "ఆశా", lastName: "వర్మ" }, { abhaNumber: "x", name: "రమేష్ కుమార్" })).toHaveLength(1);
  });
  it("says each thing that differs", () => {
    expect(compareAbha(patient, { abhaNumber: "x", name: "Asha Sharma", gender: "M", dateOfBirth: "1981-03-05" })).toEqual(['ABDM has the name as "Asha Sharma".', "ABDM has the date of birth as 1981-03-05.", "ABDM has the sex as male."]);
    expect(compareAbha(patient, { abhaNumber: "x", dateOfBirth: "1979-00-00" })).toEqual(["ABDM has the date of birth as 1979 (year only)."]);
  });
});
