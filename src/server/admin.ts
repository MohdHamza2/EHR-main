import { randomBytes, randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import QRCode from "qrcode";
import { aiStatus } from "@/lib/ai/gateway";
import { checkChain, type ChainState } from "@/lib/audit";
import { open, seal } from "@/lib/crypto";
import { env } from "@/lib/env";
import { BRAND } from "@/lib/brand";
import { newSecret, otpauthUri, verifyTotp } from "@/lib/auth/totp";
import { countFailure } from "@/lib/auth/failures";
import { newRecoveryCodes } from "@/lib/auth/recovery";
import { applyAccountRequest, passwordHalf, requestExpired, REQUEST_HOURS, independentOf } from "@/lib/auth/requests";
import { mustBeFlags, mustBeIds } from "@/lib/bound";

const ROUNDS = 12;
const tempPassword = () => randomBytes(12).toString("base64url"); // 96 bits, shown to the admin once

export async function listUsers(actor: Actor) {
  authorize(actor, "users:manage");
  const [users, waiting] = await Promise.all([
    db.user.findMany({
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
      select: { id: true, name: true, email: true, role: true, isActive: true, lastLoginAt: true, lockedUntil: true, mustChangePassword: true, totpEnabledAt: true, patient: { select: { mrn: true } } },
    }),
    db.accountRequest.findMany({ where: { OR: [{ decidedAt: null }, { kind: "CREATE" }] }, orderBy: { requestedAt: "asc" }, select: { userId: true, kind: true, outcome: true } }),
  ]);
  return users.map((u) => {
    const mine = waiting.filter((w) => w.userId === u.id);
    const created = mine.filter((w) => w.kind === "CREATE").at(-1); // the latest decides whether the account may sign in
    // An account that can confirm requests, but which no second person confirmed itself (opened while its creator was the only one, or from the server)
    const openedByOne = !created && (u.role === "ADMIN" || u.role === "PHYSICIAN");
    return { ...u, waiting: mine.filter((w) => !w.outcome).map((w) => w.kind), unconfirmed: !!created && created.outcome !== "CONFIRMED", openedByOne };
  });
}

const userInput = z.object({
  name: z.string().trim().min(2, "Enter the person's name").max(120),
  email: z.string().trim().toLowerCase().email("Enter a valid email").max(254),
  role: z.enum(["ADMIN", "PHYSICIAN", "NURSE", "MEDICAL_ASSISTANT", "FRONT_DESK", "PATIENT", "LAB_TECH", "PHARMACIST"]),
  mrn: z.string().trim().max(20).optional().transform((v) => v || undefined),
});

/**
 * Is the caller the only person who could ever confirm an account change? Counted by account, active or not, so
 * deactivating colleagues does not bring the one-person path back. True only for a clinic that has never had a
 * second administrator or a physician: there, one person runs the accounts and the audit log is the only check.
 */
const alone = async (actor: Actor) => (await db.user.count({ where: { id: { not: actor.id }, role: { in: ["ADMIN", "PHYSICIAN"] } } })) === 0;

export type Issued = { email: string; password?: string; half?: string };

/** Open a request for a second person. An account has one open request of a kind; a stale one is closed first. */
async function ask(tx: Prisma.TransactionClient, actor: Actor, userId: string, kind: "CREATE" | "PASSWORD" | "TWO_STEP", secret?: { hash: string; secondHalf: string }) {
  const openKey = `${userId}:${kind}`;
  await tx.accountRequest.updateMany({ where: { openKey, requestedAt: { lt: new Date(Date.now() - REQUEST_HOURS * 3_600_000) } }, data: { openKey: null, outcome: "EXPIRED", decidedAt: new Date(), sealedHalf: null, passwordHash: null } });
  if (await tx.accountRequest.findUnique({ where: { openKey }, select: { id: true } })) throw new AppError("This is already waiting for a second person. They can confirm or refuse it under Account requests.", 409);
  await tx.accountRequest.create({ data: { userId, kind, openKey, requestedById: actor.id, requestedByName: actor.name, passwordHash: secret?.hash, sealedHalf: secret ? seal(secret.secondHalf, "account-request") : undefined } });
}

/** A one-time password in two halves: the first goes to the person who asked, the second to the person who confirms. */
async function twoHalves() {
  const first = passwordHalf(), secondHalf = passwordHalf();
  return { first, secret: { hash: await bcrypt.hash(first + secondHalf, ROUNDS), secondHalf } };
}

/**
 * Create an account. Where a second person exists, the account cannot sign in until a different administrator or
 * a physician confirms it, and the one-time password is split between the two of them, so nobody can create an
 * account and use it alone. The password is never stored in clear.
 */
export async function createUser(actor: Actor, raw: unknown): Promise<Issued> {
  authorize(actor, "users:manage");
  const i = userInput.parse(raw);
  if (await db.user.findUnique({ where: { email: i.email }, select: { id: true } })) throw new AppError("An account with this email already exists.", 409);

  let patientId: string | undefined;
  if (i.role === "PATIENT") {
    const patient = i.mrn ? await db.patient.findFirst({ where: { mrn: i.mrn, deletedAt: null }, select: { id: true, deceasedBoolean: true, portalUser: { select: { id: true } } } }) : null;
    if (!patient) throw new AppError("Enter the MRN of the patient record this portal account belongs to.", 400);
    if (patient.deceasedBoolean) throw new AppError("This patient is recorded as having died, so no portal account is opened.", 409);
    if (patient.portalUser.length) throw new AppError("This patient already has a portal account.", 409);
    patientId = patient.id;
  }
  const solo = await alone(actor);
  const password = tempPassword(); // with a second person this stays unknown to everyone: the request carries the real one
  const halves = solo ? null : await twoHalves();
  const [firstName, ...rest] = i.name.replace(/^dr\.?\s+/i, "").split(/\s+/);
  const user = await db.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: {
        name: i.name, email: i.email, role: i.role, patient: patientId ? { connect: { id: patientId } } : undefined, mustChangePassword: true, password: await bcrypt.hash(password, ROUNDS), createdById: actor.id,
        // Clinicians who see patients need a practitioner record to be bookable.
        practitioner: i.role === "PHYSICIAN" || i.role === "NURSE"
          ? { create: { identifier: `PR${randomInt(100000, 999999)}`, firstName, lastName: rest.join(" ") || firstName, prefix: i.role === "PHYSICIAN" ? "Dr." : undefined, email: i.email } }
          : undefined,
      },
    });
    if (halves) await ask(tx, actor, u.id, "CREATE", halves.secret);
    return u;
  });
  await audit(actor, { type: "create", action: "user.create", resourceType: "User", resourceId: user.id, patientId, detail: `${i.role}; ${solo ? "no second person exists to confirm it" : "waiting for a second person"}` });
  return halves ? { email: i.email, half: halves.first } : { email: i.email, password };
}

export async function setUserActive(actor: Actor, id: string, active: boolean) {
  authorize(actor, "users:manage");
  mustBeIds(id); mustBeFlags(active);
  if (id === actor.id) throw new AppError("You cannot deactivate your own account.", 400);
  // closing the account was part of confirming the death: one administrator must not undo what two people decided
  if (active && (await db.user.count({ where: { id, patient: { deceasedBoolean: true } } }))) throw new AppError("This account belongs to a patient recorded as having died. It reopens if that record is corrected.", 409);
  await db.user.update({ where: { id }, data: { isActive: active, sessionVersion: { increment: 1 } } });
  await audit(actor, { type: "update", action: active ? "user.activate" : "user.deactivate", resourceType: "User", resourceId: id });
}

/**
 * The one-person path, used only where no second person exists (see `alone`). Taking over an account needs both its
 * password and its two-step sign-in; the same administrator may reset one of them, and the other stays closed until
 * the owner has shown they hold the account again. The way past it is the server's command line, which is logged.
 */
async function resetByOne<T>(actor: Actor, id: string, about: "password" | "two-step", change: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const done = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`; // the check and the change are one step
    const u = await tx.user.findUnique({ where: { id }, select: { passwordResetById: true, mustChangePassword: true, totpResetById: true, totpResetAt: true, totpEnabledAt: true } });
    if (!u) throw notFound("User not found.");
    const held = about === "two-step"
      ? u.passwordResetById === actor.id && u.mustChangePassword // they issued the temporary password and it is still the password
      : u.totpResetById === actor.id && !(u.totpEnabledAt && u.totpResetAt && u.totpEnabledAt > u.totpResetAt); // they removed two-step and the owner has not set it up again
    return held ? null : { value: await change(tx) };
  });
  if (done) return done.value;
  await audit(actor, { type: "update", action: "user.takeover.refused", resourceType: "User", resourceId: id, outcome: "failure", detail: `second reset (${about}) by the same administrator` });
  throw new AppError(about === "two-step"
    ? "You issued this person's temporary password and they have not yet changed it. You cannot also remove their two-step sign-in. See the operating notes for the server command that does this."
    : "You removed this person's two-step sign-in and they have not set it up again. You cannot also reset their password. See the operating notes for the server command that does this.", 403);
}

/** Has this account been created but not yet confirmed by a second person? Such an account cannot sign in. */
export async function unconfirmed(userId: string, tx: Prisma.TransactionClient | typeof db = db) {
  mustBeIds(userId);
  const latest = await tx.accountRequest.findFirst({ where: { userId, kind: "CREATE" }, orderBy: { requestedAt: "desc" }, select: { outcome: true } });
  return !!latest && latest.outcome !== "CONFIRMED";
}

/**
 * Ask for a new one-time password for someone. With a second person it changes nothing until they confirm, and each
 * of the two holds half of the password. For an account that was never confirmed this asks for the account again.
 */
export async function resetPassword(actor: Actor, id: string): Promise<Issued> {
  authorize(actor, "users:manage");
  mustBeIds(id);
  if (id === actor.id) throw new AppError("Use Password in the menu to change your own password.", 400);
  if (await alone(actor)) {
    const password = tempPassword(), hash = await bcrypt.hash(password, ROUNDS);
    const user = await resetByOne(actor, id, "password", (tx) => tx.user.update({ where: { id }, data: { password: hash, mustChangePassword: true, passwordResetById: actor.id, passwordResetAt: new Date(), failedLoginCount: 0, lockedUntil: null, sessionVersion: { increment: 1 } } }));
    await audit(actor, { type: "update", action: "user.password.reset", resourceType: "User", resourceId: id, detail: "no second person exists to confirm it" });
    return { email: user.email, password };
  }
  const halves = await twoHalves();
  const user = await db.$transaction(async (tx) => {
    const u = await tx.user.findUnique({ where: { id }, select: { email: true } });
    if (!u) throw notFound("User not found.");
    await ask(tx, actor, id, (await unconfirmed(id, tx)) ? "CREATE" : "PASSWORD", halves.secret);
    return u;
  });
  await audit(actor, { type: "update", action: "user.password.reset.request", resourceType: "User", resourceId: id });
  return { email: user.email, half: halves.first };
}

/** For a lost phone. With a second person it changes nothing until they confirm. Returns whether it is waiting. */
export async function resetTwoFactor(actor: Actor, id: string): Promise<{ waiting: boolean }> {
  authorize(actor, "users:manage");
  mustBeIds(id);
  if (id === actor.id) throw new AppError("Another administrator must reset your two-step sign-in.", 400);
  if (await alone(actor)) {
    await resetByOne(actor, id, "two-step", (tx) => tx.user.update({ where: { id }, data: { totpResetById: actor.id, totpResetAt: new Date(), totpSecret: null, totpEnabledAt: null, totpLastStep: null, recoveryCodes: null, sessionVersion: { increment: 1 } } }));
    await audit(actor, { type: "update", action: "user.2fa.reset", resourceType: "User", resourceId: id, detail: "no second person exists to confirm it" });
    return { waiting: false };
  }
  await db.$transaction(async (tx) => {
    if (!(await tx.user.findUnique({ where: { id }, select: { id: true } }))) throw notFound("User not found.");
    await ask(tx, actor, id, "TWO_STEP");
  });
  await audit(actor, { type: "update", action: "user.2fa.reset.request", resourceType: "User", resourceId: id });
  return { waiting: true };
}

/** Requests waiting for a second person, oldest first, for the people who may confirm them. */
export async function accountRequests(actor: Actor) {
  authorize(actor, "users:approve");
  const rows = await db.accountRequest.findMany({ where: { decidedAt: null }, orderBy: { requestedAt: "asc" }, take: 200, select: { id: true, userId: true, kind: true, requestedById: true, requestedByName: true, requestedAt: true } });
  const people = await db.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, name: true, email: true, role: true, patient: { select: { mrn: true } } } });
  return rows.map((r) => ({ ...r, user: people.find((p) => p.id === r.userId)!, mine: r.requestedById === actor.id, own: r.userId === actor.id, expired: requestExpired(r.requestedAt) })).filter((r) => r.user);
}

/**
 * Confirm or refuse a request as the second person. The person who asked cannot confirm it, and nobody confirms a
 * change to their own account. Confirming returns the second half of the one-time password, once.
 */
export async function decideAccountRequest(actor: Actor, id: string, confirm: boolean): Promise<{ email: string; kind: string; half?: string; outcome: string }> {
  authorize(actor, "users:approve");
  mustBeIds(id); mustBeFlags(confirm);
  const out = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "AccountRequest" WHERE id = ${id} FOR UPDATE`; // two people deciding at once: one wins
    const r = await tx.accountRequest.findUnique({ where: { id } });
    if (!r) throw notFound("Request not found.");
    if (r.decidedAt) throw new AppError("This request has already been dealt with.", 409);
    const user = await tx.user.findUnique({ where: { id: r.userId }, select: { email: true } });
    if (!user) throw notFound("User not found.");
    const close = (outcome: string) => tx.accountRequest.update({ where: { id }, data: { outcome, openKey: null, decidedAt: new Date(), decidedById: actor.id, decidedByName: actor.name, sealedHalf: null, passwordHash: null } });
    const base = { email: user.email, kind: r.kind, userId: r.userId, half: undefined as string | undefined };
    if (!confirm) {
      const outcome = r.requestedById === actor.id ? "WITHDRAWN" : "REFUSED";
      await close(outcome);
      return { ...base, outcome };
    }
    if (r.requestedById === actor.id) return { ...base, outcome: "SAME_PERSON" };
    if (r.userId === actor.id) return { ...base, outcome: "OWN_ACCOUNT" };
    if (!(await independentOf(tx, actor.id, r.requestedById))) return { ...base, outcome: "NOT_INDEPENDENT" };
    if (requestExpired(r.requestedAt)) {
      await close("EXPIRED");
      return { ...base, outcome: "EXPIRED" };
    }
    return { ...base, outcome: "CONFIRMED", half: await applyAccountRequest(tx, r, actor) };
  });
  const ok = out.outcome === "CONFIRMED" || out.outcome === "REFUSED" || out.outcome === "WITHDRAWN";
  await audit(actor, { type: "update", action: `user.request.${out.outcome.toLowerCase().replace("_", "-")}`, resourceType: "User", resourceId: out.userId, outcome: ok ? "success" : "failure", detail: out.kind });
  if (out.outcome === "SAME_PERSON") throw new AppError("You asked for this. A different administrator or a physician must confirm it, so that no one person can open or take over an account.", 403);
  if (out.outcome === "OWN_ACCOUNT") throw new AppError("This is about your own account. Someone else must confirm it.", 403);
  if (out.outcome === "NOT_INDEPENDENT") throw new AppError("One of you opened the other's account alone and nobody else has confirmed it since, so the two of you do not yet count as two people. Another approver can confirm this request, or someone with access to the server can vouch for that account (deployment guide, \"Accounts and recovery\").", 403);
  if (out.outcome === "EXPIRED") throw new AppError(`This request waited more than ${REQUEST_HOURS} hours and has lapsed. Ask the administrator to make it again.`, 410);
  return { email: out.email, kind: out.kind, half: out.half, outcome: out.outcome };
}

const passwordInput = z.object({
  current: z.string().min(1, "Enter your current password"),
  next: z.string().min(12, "Use at least 12 characters").max(128),
}).refine((p) => p.current !== p.next, "Choose a password you have not just used");

/** Anyone can change their own password. Every open session of the account ends, including this one. */
/**
 * Check the signed-in person's own password before a sensitive change. A wrong one counts toward the same lockout
 * as the sign-in page, so an unattended session cannot be used to guess it without limit.
 */
async function confirmPassword(actor: Actor, supplied: string, stored: string | null | undefined, message: string) {
  if (stored && (await bcrypt.compare(supplied, stored))) return;
  if (await countFailure(actor.id, true)) {
    await audit(actor, { type: "update", action: "user.password.lockout", resourceType: "User", resourceId: actor.id, outcome: "failure", detail: "too many wrong passwords inside a session" });
    throw new AppError("Too many wrong passwords. You have been signed out and the account is locked for 15 minutes.", 429);
  }
  throw new AppError(message, 400);
}

export async function changeOwnPassword(actor: Actor, raw: unknown) {
  const i = passwordInput.parse(raw);
  const user = await db.user.findUnique({ where: { id: actor.id } });
  await confirmPassword(actor, i.current, user?.password, "Your current password is not correct.");
  await db.user.update({ where: { id: actor.id }, data: { password: await bcrypt.hash(i.next, ROUNDS), mustChangePassword: false, sessionVersion: { increment: 1 } } });
  await audit(actor, { type: "update", action: "user.password.change", resourceType: "User", resourceId: actor.id });
}

// ─── Two-step sign-in ─────────────────────────────────────────────────────────
// Like changing a password, these act on the caller's own account and need no permission.
const twoFactorRequired = (actor: Actor) => env().REQUIRE_STAFF_2FA && actor.role !== "PATIENT";

/** What the account page shows. A pending secret is shown only to its owner, until the first code confirms it. */
export async function twoFactorState(actor: Actor) {
  const u = await db.user.findUnique({ where: { id: actor.id }, select: { email: true, totpSecret: true, totpEnabledAt: true, recoveryCodes: true } });
  if (!u) throw notFound("Account not found.");
  const codes = u.recoveryCodes ? (JSON.parse(open(u.recoveryCodes, "recovery")) as string[]) : [];
  if (u.totpEnabledAt || !u.totpSecret) return { enabledAt: u.totpEnabledAt, required: twoFactorRequired(actor), pending: null, recoveryLeft: codes.length };
  const secret = open(u.totpSecret, "totp");
  const qr = QRCode.create(otpauthUri(secret, u.email, BRAND.name), { errorCorrectionLevel: "M" }).modules;
  // The recovery codes are shown here, before two-step sign-in is switched on, because switching it on ends the session.
  return { enabledAt: null, required: twoFactorRequired(actor), pending: { secret, size: qr.size, cells: Array.from(qr.data), recoveryCodes: codes }, recoveryLeft: codes.length };
}

export async function beginTwoFactor(actor: Actor) {
  const u = await db.user.findUnique({ where: { id: actor.id }, select: { totpEnabledAt: true } });
  if (u?.totpEnabledAt) throw new AppError("Two-step sign-in is already on.", 400);
  await db.user.update({ where: { id: actor.id }, data: { totpSecret: seal(newSecret(), "totp"), totpLastStep: null, recoveryCodes: seal(JSON.stringify(newRecoveryCodes()), "recovery") } });
}

/** Replace the recovery codes, for example after using several. The new ones are returned once. */
export async function regenerateRecoveryCodes(actor: Actor, raw: unknown) {
  const { current } = z.object({ current: z.string().min(1, "Enter your password") }).parse(raw);
  const u = await db.user.findUnique({ where: { id: actor.id }, select: { password: true, totpEnabledAt: true } });
  if (!u?.totpEnabledAt) throw new AppError("Two-step sign-in is not on.", 400);
  await confirmPassword(actor, current, u.password, "That password is not correct.");
  const codes = newRecoveryCodes();
  await db.user.update({ where: { id: actor.id }, data: { recoveryCodes: seal(JSON.stringify(codes), "recovery") } });
  await audit(actor, { type: "update", action: "user.2fa.recovery-codes", resourceType: "User", resourceId: actor.id });
  return codes;
}

const codeInput = z.object({ code: z.string().trim().regex(/^\d{3}\s?\d{3}$/, "Enter the 6-digit code from your authenticator app") });

export async function confirmTwoFactor(actor: Actor, raw: unknown) {
  const { code, current } = codeInput.extend({ current: z.string().min(1, "Enter your password") }).parse(raw);
  const u = await db.user.findUnique({ where: { id: actor.id }, select: { password: true, totpSecret: true, totpEnabledAt: true } });
  if (!u?.totpSecret || u.totpEnabledAt) throw new AppError("Start the set-up again.", 400);
  // Someone at an unattended screen must not be able to bind their own phone to the account.
  await confirmPassword(actor, current, u.password, "That password is not correct.");
  const step = verifyTotp(open(u.totpSecret, "totp"), code, null);
  if (step === null) throw new AppError("That code is not right. Check that your phone's clock is set automatically and enter the next code.", 400);
  await db.user.update({ where: { id: actor.id }, data: { totpEnabledAt: new Date(), totpLastStep: step, sessionVersion: { increment: 1 } } }); // every session ends, this one too: the next sign-in proves the code works
  await audit(actor, { type: "update", action: "user.2fa.enable", resourceType: "User", resourceId: actor.id });
}

export async function disableTwoFactor(actor: Actor, raw: unknown) {
  const i = codeInput.extend({ current: z.string().min(1, "Enter your password") }).parse(raw);
  if (twoFactorRequired(actor)) throw new AppError("Your clinic requires two-step sign-in. Ask an administrator if you have a new phone.", 403);
  const u = await db.user.findUnique({ where: { id: actor.id } });
  if (!u?.password || !u.totpSecret || !u.totpEnabledAt) throw new AppError("Two-step sign-in is not on.", 400);
  await confirmPassword(actor, i.current, u.password, "The password or the code is not correct.");
  if (verifyTotp(open(u.totpSecret, "totp"), i.code, u.totpLastStep) === null) throw new AppError("The password or the code is not correct.", 400);
  await db.user.update({ where: { id: actor.id }, data: { totpSecret: null, totpEnabledAt: null, totpLastStep: null, recoveryCodes: null } });
  await audit(actor, { type: "update", action: "user.2fa.disable", resourceType: "User", resourceId: actor.id });
}

/** Recompute every fingerprint in order. A changed, removed or inserted entry breaks the chain at that point. */
export async function verifyAuditChain(actor: Actor, receipt?: string) {
  authorize(actor, "audit:read");
  const state: ChainState = { prev: null, started: false, checked: 0, legacy: 0 };
  let after = 0;
  for (;;) {
    const rows = await db.auditEvent.findMany({ where: { seq: { gt: after } }, orderBy: { seq: "asc" }, take: 2000 });
    if (rows.length === 0) break;
    const broken = checkChain(rows, state);
    if (broken !== null) {
      await audit(actor, { type: "read", action: "audit.verify", resourceType: "AuditEvent", outcome: "failure", detail: `chain broken at entry ${broken}` });
      return { intact: false as const, checked: state.checked, legacy: state.legacy, brokenAt: broken, when: rows.find((r) => r.seq === broken)!.occurredAt };
    }
    after = rows[rows.length - 1].seq;
  }
  await audit(actor, { type: "read", action: "audit.verify", resourceType: "AuditEvent", detail: `${state.checked} entries intact` });
  const first = await db.auditEvent.findFirst({ where: { hash: { not: null } }, orderBy: { seq: "asc" }, select: { occurredAt: true } });
  // A receipt is "entry number:fingerprint", noted earlier and kept outside this database. If that entry is gone or reads
  // differently, the newest entries were cut off or the log was rebuilt, which the chain alone cannot show.
  let kept: "ok" | "missing" | "changed" | "unreadable" | undefined;
  if (receipt?.trim()) {
    const m = /^(\d{1,9}):([0-9a-f]{16,64})$/i.exec(receipt.trim());
    const entry = m && await db.auditEvent.findFirst({ where: { seq: Number(m[1]) }, select: { hash: true } });
    kept = !m ? "unreadable" : !entry ? "missing" : entry.hash?.startsWith(m[2].toLowerCase()) ? "ok" : "changed";
    if (kept === "missing" || kept === "changed") await audit(actor, { type: "read", action: "audit.verify", resourceType: "AuditEvent", outcome: "failure", detail: `receipt for entry ${m![1]}: ${kept}` });
  }
  return { intact: true as const, since: first?.occurredAt, checked: state.checked, legacy: state.legacy, head: state.prev, headSeq: after, kept };
}

const AUDIT_PAGE = 50;

export async function auditLog(actor: Actor, q = "", page = 1) {
  authorize(actor, "audit:read");
  const term = q.trim().slice(0, 80);
  const where = term ? { OR: [{ userName: { contains: term, mode: "insensitive" as const } }, { action: { contains: term, mode: "insensitive" as const } }, { resourceType: { contains: term, mode: "insensitive" as const } }] } : {};
  const [rows, total] = await Promise.all([
    db.auditEvent.findMany({ where, orderBy: { occurredAt: "desc" }, skip: (Math.min(Math.max(1, Math.floor(page) || 1), 10_000) - 1) * AUDIT_PAGE, take: AUDIT_PAGE }),
    db.auditEvent.count({ where }),
  ]);
  return { rows, total, pages: Math.max(1, Math.ceil(total / AUDIT_PAGE)) };
}

export async function systemHealth(actor: Actor) {
  authorize(actor, "users:manage");
  const week = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const [ai, patients, users, staffWithoutTwoStep, byTask] = await Promise.all([
    aiStatus(),
    db.patient.count({ where: { deletedAt: null } }),
    db.user.count({ where: { isActive: true } }),
    db.user.count({ where: { isActive: true, role: { not: "PATIENT" }, totpEnabledAt: null } }),
    db.aiInteraction.groupBy({ by: ["task", "outcome"], where: { createdAt: { gte: week } }, _count: true, _avg: { latencyMs: true }, _sum: { ungrounded: true } }),
  ]);
  return { ai, patients, users, byTask, twoStepRequired: env().REQUIRE_STAFF_2FA, careTeamAccess: env().CARE_TEAM_ACCESS, staffWithoutTwoStep };
}
