// The clinic's own medicine list and the question the ward asks of it: does this dose need a second check?
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { can, type Actor } from "@/lib/auth/session";
import { AppError, forbidden } from "@/lib/errors";
import { ingredients, recognised } from "@/lib/clinical/medSafety";
import { alertClass, highAlert } from "@/lib/clinical/nursing";
import { mustBeIds } from "@/lib/bound";

type Client = Prisma.TransactionClient | typeof db;
export interface Prescribed { medicationDisplay: string; dosageInstruction: string | null; route: string | null; genericName: string | null; highAlert: boolean | null }

const keysOf = (m: Prescribed) => [...ingredients(m.medicationDisplay), ...(m.genericName ? ingredients(m.genericName) : [])];

/**
 * For each prescription, why a dose of it needs a second person's check, or null. See `alertClass`: a published
 * class always counts, then the clinic's list and the prescriber's decision, and an unknown name counts too.
 */
export async function alertClasses(client: Client, meds: Prescribed[]): Promise<(string | null)[]> {
  const names = await client.medicineName.findMany({ where: { name: { in: [...new Set(meds.flatMap(keysOf))] } }, select: { name: true, generic: true, highAlert: true } });
  return meds.map((m) => {
    const written = ingredients(m.medicationDisplay), mine = names.filter((n) => keysOf(m).includes(n.name));
    return alertClass({
      drug: m.medicationDisplay, instruction: m.dosageInstruction, route: m.route,
      genericName: [m.genericName, ...mine.map((n) => n.generic)].filter(Boolean).join(" "),
      declared: m.highAlert,
      // Only the rules and the clinic's list as it stands now say a name is known. A stored ingredient is not proof: it may have come from a list entry since corrected.
      recognised: recognised(m.medicationDisplay) || (written.length > 0 && written.every((w) => mine.some((n) => n.name === w))),
      clinicHighAlert: mine.some((n) => n.highAlert),
    });
  });
}

/**
 * What the system can tell about a medicine name at the moment it is prescribed.
 * `needsAnswer`: nothing recognises the name, so the prescriber must say what it is.
 */
export async function identifyMedicine(drug: string, instruction: string | null, route: string | null, stated?: { generic?: string; highAlert?: boolean }, by = "the prescriber") {
  const written = ingredients(drug);
  const names = await db.medicineName.findMany({ where: { name: { in: [...written, ...(stated?.generic ? ingredients(stated.generic) : [])] } } });
  const onList = written.length > 0 && written.every((w) => names.some((n) => n.name === w));
  const generic = stated?.generic ?? (onList ? names.map((n) => n.generic).join(" + ") : recognised(drug) ? written.join(" + ") : undefined);
  const listed = highAlert(`${generic ?? ""} ${names.map((n) => n.generic).join(" ")} ${written.join(" ")} ${drug}`, instruction, route);
  const known = recognised(drug) || onList || (!!stated?.generic && (recognised(stated.generic) || ingredients(stated.generic).every((g) => names.some((n) => n.name === g))));
  if (listed) return { needsAnswer: false, genericName: generic, highAlert: true, basis: `high-alert: ${listed}` };
  // What the clinic's list or the rules say is not stored as anyone's decision: it is read again at the bedside, so correcting the list corrects every prescription
  if (names.some((n) => n.highAlert)) return { needsAnswer: false, genericName: generic, highAlert: null, basis: "on the clinic's high-alert list" };
  // "Not high-alert" about a name nothing knows is accepted only with the ingredient it is said about
  if (stated?.highAlert === false && !stated.generic && !known) return { needsAnswer: true, genericName: generic, highAlert: null, basis: null };
  if (stated?.highAlert !== undefined) return { needsAnswer: false, genericName: generic, highAlert: stated.highAlert, basis: `${stated.highAlert ? "marked high-alert" : "stated not to be high-alert"} by ${by}${stated.generic ? `, who gave the active ingredient as ${stated.generic}` : ""}` };
  if (known) return { needsAnswer: false, genericName: generic, highAlert: null, basis: onList ? "recognised from the clinic's medicine list" : stated?.generic ? `active ingredient given as ${stated.generic} by ${by}` : "recognised by the safety rules" };
  return { needsAnswer: true, genericName: generic, highAlert: null, basis: null };
}

// ─── Keeping the list ─────────────────────────────────────────────────────────
const mayKeep = (actor: Actor) => { if (!can(actor, "stock:manage") && !can(actor, "meds:prescribe")) throw forbidden(); };

export async function medicineNames(actor: Actor, q = "", page = 1) {
  mayKeep(actor);
  const where = q.trim() ? { OR: [{ name: { contains: q.trim().toLowerCase() } }, { generic: { contains: q.trim(), mode: "insensitive" as const } }] } : {};
  const [rows, total] = await Promise.all([db.medicineName.findMany({ where, orderBy: { name: "asc" }, skip: (Math.min(Math.max(1, Math.floor(page) || 1), 10_000) - 1) * 50, take: 50 }), db.medicineName.count({ where })]);
  return { rows, total, pages: Math.max(1, Math.ceil(total / 50)) };
}

const nameInput = z.object({
  name: z.string().trim().min(2, "Enter the name as it is written on prescriptions").max(80),
  generic: z.string().trim().min(2, "Enter the active ingredient").max(120),
  highAlert: z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean()),
});

/** Add or correct a name. The key is the name as `ingredients` reads it, so "Tab. Zerodol 100 mg" and "zerodol" are one entry. */
export async function saveMedicineName(actor: Actor, raw: unknown) {
  mayKeep(actor);
  const i = nameInput.parse(raw);
  const keys = ingredients(i.name);
  if (keys.length !== 1) throw new AppError("Enter one name, without strength or form. For a combination, add the brand name of the combination.", 400);
  const before = await db.medicineName.findUnique({ where: { name: keys[0] } });
  const row = await db.medicineName.upsert({ where: { name: keys[0] }, create: { name: keys[0], generic: i.generic.toLowerCase(), highAlert: i.highAlert, addedByName: actor.name }, update: { generic: i.generic.toLowerCase(), highAlert: i.highAlert, addedByName: actor.name, addedAt: new Date(), source: "clinic" } });
  await audit(actor, { type: "update", action: "formulary.save", resourceType: "MedicineName", resourceId: row.id, detail: `${row.name} = ${row.generic}${row.highAlert ? "; high-alert" : ""}${before ? ` (was ${before.generic}${before.highAlert ? "; high-alert" : "; not high-alert"})` : ""}` });
  return row;
}

export async function removeMedicineName(actor: Actor, id: string) {
  mustBeIds(id);
  mayKeep(actor);
  const row = await db.medicineName.delete({ where: { id } }).catch(() => null);
  if (row) await audit(actor, { type: "delete", action: "formulary.remove", resourceType: "MedicineName", resourceId: id, detail: `${row.name} = ${row.generic}${row.highAlert ? "; high-alert" : ""}` });
}

/**
 * From the server console only (the import scripts): add names from a file the clinic is licensed to use. A name the
 * clinic entered by hand is never overwritten, and high-alert is left to the safety rules, which read the ingredient.
 */
export async function loadMedicineNames(tx: Prisma.TransactionClient | typeof db, rows: { name: string; generic: string }[], source: string) {
  const have = new Map((await tx.medicineName.findMany({ select: { name: true, generic: true, source: true } })).map((m) => [m.name, m]));
  const fresh = rows.filter((x) => !have.has(x.name));
  const changed = rows.filter((x) => { const h = have.get(x.name); return h && h.source !== "clinic" && h.generic !== x.generic; });
  for (let i = 0; i < fresh.length; i += 1000) await tx.medicineName.createMany({ data: fresh.slice(i, i + 1000).map((x) => ({ ...x, source, addedByName: "server operator (script)" })), skipDuplicates: true });
  for (const x of changed) await tx.medicineName.update({ where: { name: x.name }, data: { generic: x.generic, source } });
  // A name this same list gave before and no longer gives (withdrawn, or now sold as two different medicines) is taken out: the prescriber is then asked about it again
  // The list is known by the words before the first comma of its label ("CDCI flat files, March 2027"), so a later release of the same list is recognised
  const now = new Set(rows.map((x) => x.name)), list = (s: string) => s.split(",")[0].trim().toLowerCase();
  const mine = [...have.values()].filter((h) => h.source !== "clinic" && source !== "clinic" && list(h.source) === list(source));
  const gone = mine.filter((h) => !now.has(h.name)).map((h) => h.name), stay = mine.filter((h) => now.has(h.name) && h.source !== source).map((h) => h.name);
  for (let i = 0; i < gone.length; i += 1000) await tx.medicineName.deleteMany({ where: { source: { not: "clinic" }, name: { in: gone.slice(i, i + 1000) } } });
  for (let i = 0; i < stay.length; i += 1000) await tx.medicineName.updateMany({ where: { source: { not: "clinic" }, name: { in: stay.slice(i, i + 1000) } }, data: { source } });
  return { added: fresh.length, updated: changed.length, kept: rows.filter((x) => have.get(x.name)?.source === "clinic").length, removed: gone.length };
}
