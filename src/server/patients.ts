import { randomInt } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, can, type Actor } from "@/lib/auth/session";
import { notFound } from "@/lib/errors";
import { closedRecords } from "./access";
import { mobileDigits } from "@/lib/patient-messages";
import { ageOn } from "@/server/chart";
import { mustBeIds } from "@/lib/bound";

const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);

export const patientInput = z.object({
  firstName: z.string().trim().min(1, "First name is required").max(80),
  lastName: z.string().trim().min(1, "Last name is required").max(80),
  dateOfBirth: z.coerce.date().min(new Date("1900-01-01")).refine((d) => d.getTime() <= Date.now(), "Date of birth cannot be in the future"),
  gender: z.enum(["MALE", "FEMALE", "OTHER", "UNKNOWN"]),
  phone: optional(20).refine((v) => !v || /^[+\d][\d\s()-]{6,19}$/.test(v), "Enter a valid phone number"),
  email: optional(254).refine((v) => !v || z.string().email().safeParse(v).success, "Enter a valid email"),
  bloodGroup: z.enum(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]).optional().or(z.literal("").transform(() => undefined)),
  abhaId: optional(17).refine((v) => !v || /^\d{14}$/.test(v.replace(/-/g, "")), "ABHA number has 14 digits"),
  preferredLanguage: z.enum(["en", "hi", "te", "ur", "ta", "bn", "mr"]).default("en"),
  noReminders: z.preprocess((v) => v === "on" || v === true, z.boolean()), // a ticked box; absent means the patient may be reminded
  addressLine: optional(200),
  city: optional(80),
  state: optional(80),
  postalCode: optional(12),
});
export type PatientInput = z.infer<typeof patientInput>;

const PAGE = 25;

export async function listPatients(actor: Actor, q = "", page = 1) {
  authorize(actor, "patients:read");
  const term = q.trim().slice(0, 100);
  const words = term.split(/\s+/).filter(Boolean);
  const where = {
    deletedAt: null,
    AND: words.map((w) => ({
      OR: [
        { firstName: { contains: w, mode: "insensitive" as const } },
        { lastName: { contains: w, mode: "insensitive" as const } },
        { mrn: { contains: w, mode: "insensitive" as const } },
        { telecoms: { some: { value: { contains: w } } } },
      ],
    })),
  };
  const [total, patients] = await Promise.all([
    db.patient.count({ where }),
    db.patient.findMany({
      where,
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
      skip: (Math.min(Math.max(1, Math.floor(page) || 1), 10_000) - 1) * PAGE, // a page number comes from the address: 1.3 or 1e30 is read as a whole page within reach
      take: PAGE,
      select: { id: true, mrn: true, firstName: true, lastName: true, dateOfBirth: true, gender: true, status: true, telecoms: { where: { system: "PHONE" }, take: 1, select: { value: true } } },
    }),
  ]);
  await audit(actor, { type: "search", action: term ? "patient.search" : "patient.list", resourceType: "Patient", detail: `${total} results, page ${Math.max(1, page)}` });
  return { patients, total, pages: Math.max(1, Math.ceil(total / PAGE)) };
}

export async function getPatient(actor: Actor, id: string) {
  authorize(actor, "patients:read");
  mustBeIds(id);
  const patient = await db.patient.findFirst({
    where: { id, deletedAt: null },
    include: { telecoms: true, addresses: { where: { isPrimary: true }, take: 1 }, primaryPhysician: { select: { firstName: true, lastName: true } }, deathRecords: { orderBy: { requestedAt: "desc" }, take: 50 }, messageConsents: { orderBy: [{ replacedAt: { sort: "desc", nulls: "first" } }, { at: "desc" }], take: 20 } }, // the current answers first, so they are never cut off
  });
  if (!patient) throw notFound("Patient not found.");
  await audit(actor, { type: "read", action: "patient.view", resourceType: "Patient", resourceId: id, patientId: id });
  // who told the clinic, and why a record was changed, are for the people who keep the record: an administrator sees the steps without them
  // and on a restricted record, for those who have opened it with a reason, as in the list of steps
  const veiled = !can(actor, "patients:write") || (await closedRecords(actor, [id])).has(id);
  return veiled ? { ...patient, deathRecords: patient.deathRecords.map((r) => ({ ...r, note: "" })) } : patient;
}

const telecoms = (i: PatientInput) => [
  ...(i.phone ? [{ system: "PHONE" as const, value: i.phone, use: "MOBILE" as const, isPrimary: true }] : []),
  ...(i.email ? [{ system: "EMAIL" as const, value: i.email, use: "HOME" as const, isPrimary: !i.phone }] : []),
];
const address = (i: PatientInput) =>
  i.addressLine ? [{ line1: i.addressLine, city: i.city ?? "", state: i.state ?? "", postalCode: i.postalCode ?? "", country: "IN", isPrimary: true }] : [];

export async function createPatient(actor: Actor, raw: unknown) {
  authorize(actor, "patients:write");
  const i = patientInput.parse(raw);
  // Random 10-digit MRN; the unique index is the arbiter, so retry on the rare collision.
  for (let attempt = 0; ; attempt++) {
    try {
      const patient = await db.patient.create({
        data: {
          mrn: `SH${randomInt(1_000_000_000, 9_999_999_999)}`,
          firstName: i.firstName, lastName: i.lastName, dateOfBirth: i.dateOfBirth, gender: i.gender,
          bloodGroup: i.bloodGroup, abhaId: i.abhaId?.replace(/-/g, ""), preferredLanguage: i.preferredLanguage, noReminders: i.noReminders,
          createdById: actor.id,
          telecoms: { create: telecoms(i) },
          addresses: { create: address(i) },
        },
      });
      await audit(actor, { type: "create", action: "patient.create", resourceType: "Patient", resourceId: patient.id, patientId: patient.id });
      return patient;
    } catch (e) {
      const target = String((e as { meta?: { target?: unknown } }).meta?.target ?? "");
      if ((e as { code?: string }).code !== "P2002" || !target.includes("mrn") || attempt >= 3) throw e;
    }
  }
}

export async function updatePatient(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "patients:write");
  mustBeIds(id);
  const i = patientInput.parse(raw);
  const existing = await db.patient.findFirst({ where: { id, deletedAt: null }, select: { id: true, abhaId: true } });
  if (!existing) throw notFound("Patient not found.");
  const abhaId = i.abhaId?.replace(/-/g, "") ?? null, mobile = mobileDigits(i.phone);
  // a yes to messages is for one number, and a child's yes is a parent's: it ends when the number changes or a corrected date of birth makes an unnamed yes a child's
  const ended = [...(mobile ? [{ number: { not: mobile } }] : []), ...(ageOn(i.dateOfBirth) < 18 ? [{ givenBy: null }] : [])];
  const done = await db.$transaction([
    db.$queryRaw`SELECT id FROM "Patient" WHERE id = ${id} FOR UPDATE`, // two saves, or a save and a new answer about messages, take turns
    db.patientTelecom.deleteMany({ where: { patientId: id } }),
    db.patientAddress.deleteMany({ where: { patientId: id } }),
    db.patient.update({
      where: { id },
      data: {
        firstName: i.firstName, lastName: i.lastName, dateOfBirth: i.dateOfBirth, gender: i.gender,
        bloodGroup: i.bloodGroup ?? null, abhaId, preferredLanguage: i.preferredLanguage, noReminders: i.noReminders,
        ...(abhaId !== existing.abhaId ? { abhaVerifiedAt: null, abhaVerifiedVia: null, abhaCheckNote: null } : {}), // a check belongs to the number it was made for
        updatedById: actor.id,
        telecoms: { create: telecoms(i) },
        addresses: { create: address(i) },
      },
    }),
    db.messageConsent.updateMany({ where: { patientId: id, replacedAt: null, granted: true, ...(mobile ? { OR: ended } : {}) }, data: { replacedAt: new Date() } }),
  ]);
  await audit(actor, { type: "update", action: "patient.update", resourceType: "Patient", resourceId: id, patientId: id, ...(done[4].count ? { detail: "agreement to reminders by message ended: the mobile number or date of birth changed" } : {}) });
}

/** Soft delete. The clinical record is retained; the patient disappears from lists and search, and their portal sign-in is closed. */
export async function archivePatient(actor: Actor, id: string) {
  authorize(actor, "users:manage");
  mustBeIds(id);
  await db.$transaction([
    db.patient.update({ where: { id }, data: { deletedAt: new Date(), status: "INACTIVE", updatedById: actor.id } }),
    db.user.updateMany({ where: { patientId: id }, data: { isActive: false, sessionVersion: { increment: 1 } } }),
  ]);
  await audit(actor, { type: "delete", action: "patient.archive", resourceType: "Patient", resourceId: id, patientId: id });
}
