import { randomBytes, randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { aiStatus } from "@/lib/ai/gateway";

const ROUNDS = 12;
const tempPassword = () => randomBytes(12).toString("base64url"); // 96 bits, shown to the admin once

export async function listUsers(actor: Actor) {
  authorize(actor, "users:manage");
  return db.user.findMany({
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
    select: { id: true, name: true, email: true, role: true, isActive: true, lastLoginAt: true, lockedUntil: true, mustChangePassword: true, patient: { select: { mrn: true } } },
  });
}

const userInput = z.object({
  name: z.string().trim().min(2, "Enter the person's name").max(120),
  email: z.string().trim().toLowerCase().email("Enter a valid email").max(254),
  role: z.enum(["ADMIN", "PHYSICIAN", "NURSE", "MEDICAL_ASSISTANT", "FRONT_DESK", "PATIENT"]),
  mrn: z.string().trim().max(20).optional().transform((v) => v || undefined),
});

/** Create an account with a one-time temporary password, which is returned once and never stored in clear. */
export async function createUser(actor: Actor, raw: unknown): Promise<{ email: string; password: string }> {
  authorize(actor, "users:manage");
  const i = userInput.parse(raw);
  if (await db.user.findUnique({ where: { email: i.email }, select: { id: true } })) throw new AppError("An account with this email already exists.", 409);

  let patientId: string | undefined;
  if (i.role === "PATIENT") {
    const patient = i.mrn ? await db.patient.findFirst({ where: { mrn: i.mrn, deletedAt: null }, select: { id: true, portalUser: { select: { id: true } } } }) : null;
    if (!patient) throw new AppError("Enter the MRN of the patient record this portal account belongs to.", 400);
    if (patient.portalUser.length) throw new AppError("This patient already has a portal account.", 409);
    patientId = patient.id;
  }
  const password = tempPassword();
  const [firstName, ...rest] = i.name.replace(/^dr\.?\s+/i, "").split(/\s+/);
  const user = await db.user.create({
    data: {
      name: i.name, email: i.email, role: i.role, patient: patientId ? { connect: { id: patientId } } : undefined, mustChangePassword: true, password: await bcrypt.hash(password, ROUNDS), createdById: actor.id,
      // Clinicians who see patients need a practitioner record to be bookable.
      practitioner: i.role === "PHYSICIAN" || i.role === "NURSE"
        ? { create: { identifier: `PR${randomInt(100000, 999999)}`, firstName, lastName: rest.join(" ") || firstName, prefix: i.role === "PHYSICIAN" ? "Dr." : undefined, email: i.email } }
        : undefined,
    },
  });
  await audit(actor, { type: "create", action: "user.create", resourceType: "User", resourceId: user.id, patientId, detail: i.role });
  return { email: i.email, password };
}

export async function setUserActive(actor: Actor, id: string, active: boolean) {
  authorize(actor, "users:manage");
  if (id === actor.id) throw new AppError("You cannot deactivate your own account.", 400);
  await db.user.update({ where: { id }, data: { isActive: active, sessionVersion: { increment: 1 } } });
  await audit(actor, { type: "update", action: active ? "user.activate" : "user.deactivate", resourceType: "User", resourceId: id });
}

export async function resetPassword(actor: Actor, id: string): Promise<{ email: string; password: string }> {
  authorize(actor, "users:manage");
  if (id === actor.id) throw new AppError("Use Password in the menu to change your own password.", 400);
  const password = tempPassword();
  const user = await db.user.update({ where: { id }, data: { password: await bcrypt.hash(password, ROUNDS), mustChangePassword: true, failedLoginCount: 0, lockedUntil: null, sessionVersion: { increment: 1 } } }).catch(() => null);
  if (!user) throw notFound("User not found.");
  await audit(actor, { type: "update", action: "user.password.reset", resourceType: "User", resourceId: id });
  return { email: user.email, password };
}

const passwordInput = z.object({
  current: z.string().min(1, "Enter your current password"),
  next: z.string().min(12, "Use at least 12 characters").max(128),
}).refine((p) => p.current !== p.next, "Choose a password you have not just used");

/** Anyone can change their own password. Every open session of the account ends, including this one. */
export async function changeOwnPassword(actor: Actor, raw: unknown) {
  const i = passwordInput.parse(raw);
  const user = await db.user.findUnique({ where: { id: actor.id } });
  if (!user?.password || !(await bcrypt.compare(i.current, user.password))) throw new AppError("Your current password is not correct.", 400);
  await db.user.update({ where: { id: actor.id }, data: { password: await bcrypt.hash(i.next, ROUNDS), mustChangePassword: false, sessionVersion: { increment: 1 } } });
  await audit(actor, { type: "update", action: "user.password.change", resourceType: "User", resourceId: actor.id });
}

const AUDIT_PAGE = 50;

export async function auditLog(actor: Actor, q = "", page = 1) {
  authorize(actor, "audit:read");
  const term = q.trim().slice(0, 80);
  const where = term ? { OR: [{ userName: { contains: term, mode: "insensitive" as const } }, { action: { contains: term, mode: "insensitive" as const } }, { resourceType: { contains: term, mode: "insensitive" as const } }] } : {};
  const [rows, total] = await Promise.all([
    db.auditEvent.findMany({ where, orderBy: { occurredAt: "desc" }, skip: (Math.max(1, page) - 1) * AUDIT_PAGE, take: AUDIT_PAGE }),
    db.auditEvent.count({ where }),
  ]);
  return { rows, total, pages: Math.max(1, Math.ceil(total / AUDIT_PAGE)) };
}

export async function systemHealth(actor: Actor) {
  authorize(actor, "users:manage");
  const week = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const [ai, patients, users, byTask] = await Promise.all([
    aiStatus(),
    db.patient.count({ where: { deletedAt: null } }),
    db.user.count({ where: { isActive: true } }),
    db.aiInteraction.groupBy({ by: ["task", "outcome"], where: { createdAt: { gte: week } }, _count: true, _avg: { latencyMs: true }, _sum: { ungrounded: true } }),
  ]);
  return { ai, patients, users, byTask };
}
