// Checking a patient's ABHA number with ABDM. Two steps, both started by staff at the desk with the patient present:
// ask ABDM to send a code to the phone linked to the ABHA, then give ABDM the code the patient reads out.
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { env } from "@/lib/env";
import { overLimit } from "@/lib/limit";
import { AbdmError, compareAbha, mockAbdm, sandboxAbdm, type AbdmClient } from "@/lib/abdm";
import { mustBeIds } from "@/lib/bound";

let sandbox: AbdmClient | undefined; // kept, so its session and key are reused
function client(): AbdmClient {
  const e = env();
  if (e.ABDM_MODE === "mock") return mockAbdm();
  if (e.ABDM_MODE === "sandbox") return (sandbox ??= sandboxAbdm({ clientId: e.ABDM_CLIENT_ID, clientSecret: e.ABDM_CLIENT_SECRET, gatewayUrl: e.ABDM_GATEWAY_URL, abhaUrl: e.ABDM_ABHA_URL }));
  throw new AppError("ABHA checks are switched off on this installation.", 404);
}
const asked = async <T>(run: () => Promise<T>) => run().catch((e) => { throw e instanceof AbdmError ? new AppError(e.message, 502) : e; });
const subject = async (id: string) => {
  const p = await db.patient.findFirst({ where: { id, deletedAt: null }, select: { id: true, abhaId: true, firstName: true, lastName: true, dateOfBirth: true, gender: true } });
  if (!p) throw notFound("Patient not found.");
  if (!p.abhaId) throw new AppError("Save the patient's ABHA number first.", 400);
  return { ...p, abhaId: p.abhaId };
};

export async function startAbhaCheck(actor: Actor, patientId: string) {
  authorize(actor, "patients:write");
  mustBeIds(patientId);
  const c = client(), p = await subject(patientId);
  // each request may send a text message to a patient's phone
  if (overLimit(`abha:${actor.id}`, 5)) throw new AppError("Too many codes requested in a minute. Wait a moment.", 429);
  const r = await asked(() => c.requestOtp(p.abhaId));
  await audit(actor, { type: "read", action: "abha.code_requested", resourceType: "Patient", resourceId: p.id, patientId: p.id, detail: c.mode === "mock" ? "practice mode, nothing sent" : "ABDM sandbox" });
  return { txnId: r.txnId, hint: r.hint };
}

const finishInput = z.object({ txnId: z.string().min(1).max(300), otp: z.string().trim().regex(/^\d{6}$/, "The code has 6 digits") });

export async function finishAbhaCheck(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "patients:write");
  mustBeIds(patientId);
  const i = finishInput.parse(raw), c = client(), p = await subject(patientId);
  if (overLimit(`abha-code:${actor.id}`, 10)) throw new AppError("Too many codes tried in a minute. Wait a moment.", 429);
  const failed = (detail: string) => audit(actor, { type: "update", action: "abha.check_failed", resourceType: "Patient", resourceId: p.id, patientId: p.id, outcome: "failure", detail });
  const profile = await asked(() => c.verifyOtp(i.txnId, i.otp)).catch(async (e) => { await failed("the code was not accepted"); throw e; });
  // the code request is held by the browser: only ABDM's own answer says which number it was for
  if (profile.abhaNumber !== p.abhaId) {
    await failed("the answer was for a different ABHA number");
    throw new AppError("ABDM answered for a different ABHA number than the one on this record. Nothing was changed.", 409);
  }
  const differences = compareAbha(p, profile), practice = c.mode === "mock";
  // Only if the number is still the one that was checked: it may have been edited while ABDM was answering
  const { count } = await db.patient.updateMany({ where: { id: p.id, abhaId: p.abhaId, deletedAt: null }, data: { abhaVerifiedAt: new Date(), abhaVerifiedVia: practice ? "practice" : "ABDM sandbox", abhaCheckNote: differences.join(" ").slice(0, 500) || null } });
  if (!count) throw new AppError("The ABHA number on this record was changed while it was being checked. Check the new number.", 409);
  await audit(actor, { type: "update", action: "abha.checked", resourceType: "Patient", resourceId: p.id, patientId: p.id, detail: `${practice ? "practice mode, not a real check" : "ABDM sandbox"}; ${differences.length} difference(s) from the registration` });
  return { differences, practice };
}
