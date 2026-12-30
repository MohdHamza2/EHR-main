// Billing: a price list, invoices and payments. The billing desk sees who was charged for what; it does not open charts.
// An invoice is editable while it is a draft, final once issued, and every amount is whole paise.
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, can, ownPatientId, type Actor } from "@/lib/auth/session";
import { AppError, forbidden, notFound } from "@/lib/errors";
import { stayDays } from "@/lib/clinical/scores";
import { invoiceBalance, invoiceNumber, rupees, toPaise } from "@/lib/money";
import { ANAESTHESIA, needsAnaesthetist, type Anaesthesia } from "@/lib/theatre";
import { dayOf } from "@/lib/death";
import { mustBeIds } from "@/lib/bound";

export const CATEGORIES = { CONSULTATION: "Consultation", LAB: "Laboratory", IMAGING: "Imaging", BED: "Bed and ward", PHARMACY: "Pharmacy", PROCEDURE: "Procedure", OTHER: "Other" } as const;
export const METHODS = { CASH: "Cash", CARD: "Card", UPI: "UPI", INSURANCE: "Insurance", OTHER: "Other" } as const;
const amount = z.preprocess(toPaise, z.number({ error: "Enter an amount such as 250 or 250.50" }).int().positive("The amount must be more than zero"));
const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const keys = <T extends object>(o: T) => Object.keys(o) as [keyof T & string];
// An id the page hands back is text and nothing else. A made-up request could otherwise pass an object, which the database reads as a filter: every invoice instead of one, saved, and then no audit entry.
const fromPage = z.string({ error: "That request was not understood." }).min(1).max(200);

// ─── Price list ───────────────────────────────────────────────────────────────
export async function priceList(actor: Actor) {
  if (!can(actor, "billing:manage") && !can(actor, "billing:prices")) throw forbidden();
  return db.chargeItem.findMany({ orderBy: [{ category: "asc" }, { name: "asc" }] });
}

const priceInput = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,79}$/, "Use letters, digits and dashes for the code (80 at most), for example LAB-HBA1C"),
  name: z.string().trim().min(2, "Name the service").max(100),
  category: z.enum(keys(CATEGORIES)),
  price: amount,
});

export async function savePrice(actor: Actor, raw: unknown) {
  authorize(actor, "billing:prices");
  const i = priceInput.parse(raw);
  const data = { name: i.name, category: i.category, pricePaise: i.price, isActive: true };
  await db.chargeItem.upsert({ where: { code: i.code }, create: { code: i.code, ...data }, update: data });
  await audit(actor, { type: "update", action: "billing.price.save", resourceType: "ChargeItem", resourceId: i.code, detail: `${i.name}: ${rupees(i.price)}` });
}

export async function retirePrice(actor: Actor, code: string) {
  authorize(actor, "billing:prices");
  code = fromPage.parse(code);
  const { count } = await db.chargeItem.updateMany({ where: { code }, data: { isActive: false } });
  if (!count) throw notFound("Price not found.");
  await audit(actor, { type: "update", action: "billing.price.retire", resourceType: "ChargeItem", resourceId: code });
}

// ─── Invoices ─────────────────────────────────────────────────────────────────
const patientCard = { select: { id: true, firstName: true, lastName: true, mrn: true } } as const;

/** The newest invoices, of every patient or of one: the desk looks at one patient's bills before charging a service again. */
export async function listInvoices(actor: Actor, status?: string, patient?: unknown) {
  authorize(actor, "billing:manage");
  const wanted = z.enum(["DRAFT", "ISSUED", "PAID", "VOID"]).optional().catch(undefined).parse(status);
  const patientId = z.string().min(1).max(40).optional().catch(undefined).parse(patient);
  const of = patientId ? await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, ...patientCard }) : null;
  if (patientId && !of) throw notFound("Patient not found.");
  await audit(actor, { type: "read", action: "billing.list.view", resourceType: "Invoice", patientId });
  const [invoices, owed] = await Promise.all([
    db.invoice.findMany({ where: { status: wanted, patientId, patient: { deletedAt: null } }, orderBy: { seq: "desc" }, take: 100, include: { patient: patientCard } }),
    db.invoice.aggregate({ where: { status: "ISSUED" }, _sum: { totalPaise: true, paidPaise: true, creditedPaise: true, refundedPaise: true }, _count: true }),
  ]);
  // An issued invoice never holds more than is due (a credit that pays it off marks it paid), so the sums can be netted
  return { of, invoices, owedPaise: (owed._sum.totalPaise ?? 0) - (owed._sum.creditedPaise ?? 0) - (owed._sum.paidPaise ?? 0) + (owed._sum.refundedPaise ?? 0), unpaid: owed._count };
}

export async function createInvoice(actor: Actor, patientId: string) {
  authorize(actor, "billing:manage");
  patientId = fromPage.parse(patientId);
  if (!(await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { id: true } }))) throw notFound("Patient not found.");
  const inv = await db.invoice.create({ data: { patientId, createdById: actor.id, createdByName: actor.name } });
  await audit(actor, { type: "create", action: "billing.invoice.create", resourceType: "Invoice", resourceId: inv.id, patientId });
  return inv;
}

type Unbilled = { patientId: string; at: Date; sourceRef: string; handle?: string; description: string; quantity: number; charge?: { code: string; pricePaise: number }; as?: string; wanted?: string; hold?: string };

const priced = (i: Unbilled) => !!i.charge && i.charge.pricePaise > 0;

/**
 * The finished services of one patient, or of every patient when none is named, that are on no invoice yet. Each carries a reference so it can only ever be billed once.
 * Of a restricted record the desk is told that there was a test, a scan, a stay, a medicine or an operation, not which: clinicians outside the team are not told either.
 */
async function services(patientId?: string) {
  const since = new Date(Date.now() - 180 * 86_400_000);
  const who = patientId ? { patientId } : { patient: { deletedAt: null } };
  const [prices, visits, orders, studies, stays, dispenses, operations] = await Promise.all([
    db.chargeItem.findMany({ where: { isActive: true } }),
    db.appointment.findMany({ where: { ...who, status: "FULFILLED", start: { gte: since } }, select: { id: true, patientId: true, start: true } }),
    db.labOrder.findMany({ where: { ...who, status: "RESULTED", orderedAt: { gte: since } }, select: { id: true, patientId: true, tests: true, orderedAt: true } }),
    db.imagingStudy.findMany({ where: { ...who, performedAt: { gte: since } }, select: { id: true, patientId: true, modality: true, bodyPart: true, performedAt: true } }),
    db.admission.findMany({ where: { ...who, status: "DISCHARGED", dischargedAt: { gte: since } }, select: { id: true, patientId: true, admittedAt: true, dischargedAt: true, bed: { select: { ward: { select: { name: true, kind: true } } } } } }),
    db.dispense.findMany({ where: { ...(patientId ? { patientId } : { medicationRequest: { patient: { deletedAt: null } } }), dispensedAt: { gte: since }, stockItemId: { not: null }, units: { not: null } }, select: { id: true, patientId: true, units: true, stockItemId: true, dispensedAt: true, medicationRequest: { select: { medicationDisplay: true } } } }),
    // a finished operation: signed out, so the counts are closed and its implants are on the record. One called off is not charged here.
    db.operation.findMany({ where: { ...who, status: "DONE", start: { gte: since } }, select: { id: true, patientId: true, procedure: true, anaesthesia: true, start: true, signOutAt: true, anaesthetic: { select: { technique: true, signedAt: true } }, implants: { select: { id: true, description: true, manufacturer: true, deviceId: true, voidedAt: true } } } }),
  ]);
  // the wording is for one patient's bill; the list of every patient gives out no wording at all
  const closed = !!patientId && !!(await db.patient.findUnique({ where: { id: patientId }, select: { restricted: true } }))?.restricted;
  const voided = operations.flatMap((o) => o.implants.filter((m) => m.voidedAt).map((m) => `imp:${m.id}`));
  const stillBilled = new Map((voided.length ? await db.invoiceLine.findMany({ where: { sourceRef: { in: voided } }, select: { sourceRef: true, invoice: { select: { status: true, seq: true } } } }) : []).map((l) => [l.sourceRef!, l.invoice]));
  const byCode = new Map(prices.map((p) => [p.code, p])), price = (...codes: string[]) => codes.map((c) => byCode.get(c)).find(Boolean);
  const slug = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "");
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const stock = await db.stockItem.findMany({ where: { id: { in: [...new Set(dispenses.map((d) => d.stockItemId!))] } }, select: { id: true, unitPricePaise: true } });
  const cost = new Map(stock.map((s) => [s.id, s.unitPricePaise]));
  const items: Unbilled[] = [
    ...visits.map((v) => ({ patientId: v.patientId, at: v.start, sourceRef: `visit:${v.id}`, description: `Consultation on ${day(v.start)}`, quantity: 1, charge: price("CONSULT") })),
    // the stored reference of a test holds its name, so the page is handed the test's place in its order instead
    ...orders.flatMap((o) => o.tests.map((t, n) => ({ patientId: o.patientId, at: o.orderedAt, sourceRef: `lab:${o.id}:${slug(t)}`, handle: `lab:${o.id}:${n}`, description: closed ? `Laboratory test (${day(o.orderedAt)})` : `Laboratory: ${t} (${day(o.orderedAt)})`, quantity: 1, charge: price(`LAB-${slug(t)}`, "LAB"), as: closed ? "LAB" : undefined }))),
    ...studies.map((s) => ({ patientId: s.patientId, at: s.performedAt, sourceRef: `img:${s.id}`, description: closed ? `Imaging (${day(s.performedAt)})` : `Imaging: ${s.modality} ${s.bodyPart} (${day(s.performedAt)})`, quantity: 1, charge: price(`IMG-${s.modality}`, "IMG"), as: closed ? "IMG" : undefined })),
    ...stays.map((s) => ({ patientId: s.patientId, at: s.dischargedAt!, sourceRef: `bed:${s.id}`, description: `${closed ? "Hospital stay" : s.bed.ward.name}: ${day(s.admittedAt)} to ${day(s.dischargedAt!)}`, quantity: stayDays(s.admittedAt, s.dischargedAt!), charge: price(`BED-${s.bed.ward.kind}`, "BED"), as: closed ? "BED" : undefined })),
    ...dispenses.map((d) => ({ patientId: d.patientId, at: d.dispensedAt, sourceRef: `rx:${d.id}`, description: closed ? `Medicine (${dayOf(d.dispensedAt)})` : `Medicine: ${d.medicationRequest.medicationDisplay}`, quantity: d.units!, charge: { code: "PHARMACY", pricePaise: cost.get(d.stockItemId!) ?? 0 } })),
    ...operations.flatMap((o) => {
      const own = { patientId: o.patientId, at: o.signOutAt ?? o.start }, on = dayOf(own.at), named = slug(o.procedure);
      const signed = o.anaesthetic?.signedAt ? o.anaesthetic.technique : null;
      const given = signed || o.anaesthesia; // what the signed anaesthetic record says was given, else what was planned
      // an anaesthetist's record is expected and not signed yet: what was given is not known, and a bill made now could charge the wrong kind
      const awaited = !signed && (needsAnaesthetist(o.anaesthesia) || !!o.anaesthetic) ? "the anaesthetic record is not signed yet, so what was given is not known. Ask the anaesthetist to sign it: this is offered once it is signed" : undefined;
      // correcting an implant means withdrawing it and recording it again: while the withdrawn one is on a bill, the new one would charge the patient twice
      // shortcut: after a credit note the withdrawn line stays on its issued bill, so the hold stays and the desk types the corrected implant by hand; link a withdrawn implant to the one that replaces it if this happens often
      const on_ = o.implants.flatMap((m) => (m.voidedAt ? [stillBilled.get(`imp:${m.id}`)] : [])).find(Boolean);
      const twice = !on_ ? undefined : on_.status === "DRAFT" ? `an implant of this operation was withdrawn and is still on the draft ${invoiceNumber(on_.seq)}. Remove that line there, and this one is offered` : `an implant of this operation was withdrawn after it was billed on ${invoiceNumber(on_.seq)}. Give a credit note for it there; then, if this one is due and is not the same implant charged again, type it as a line below`;
      return [
        { ...own, sourceRef: `op:${o.id}`, description: closed ? `Operation (${on})` : `Operation: ${o.procedure} (${on})`, quantity: 1, charge: price(...(named ? [`OT-${named}`] : []), "OT"), as: closed ? "OT" : undefined },
        ...(given === "NONE" ? [] : [{ ...own, sourceRef: `an:${o.id}`, description: closed ? `Anaesthesia (${on})` : `Anaesthesia: ${(ANAESTHESIA[given as Anaesthesia] ?? given).toLowerCase()} (${on})`, quantity: 1, charge: price(`ANAES-${given}`, "ANAES"), as: closed ? "ANAES" : undefined, hold: awaited }]),
        // an implant is priced by its device identifier, which names the product; one with no price is typed by the desk, once
        ...o.implants.filter((m) => !m.voidedAt).map((m) => ({ ...own, sourceRef: `imp:${m.id}`, description: closed ? "Implant" : `Implant: ${m.description} (${m.manufacturer})`, quantity: 1, charge: m.deviceId ? price(`IMP-${m.deviceId}`) : undefined, as: closed ? "IMP" : undefined, wanted: !closed && m.deviceId ? `IMP-${m.deviceId}` : undefined, hold: twice })),
      ];
    }),
  ];
  const billed = new Set<string | null>(), marks = new Map<string, { id: string; reason: string; byName: string; createdAt: Date }>();
  for (let n = 0; n < items.length; n += 10_000) { // in parts: a database takes only so many values in one question
    const refs = items.slice(n, n + 10_000).map((i) => i.sourceRef);
    for (const l of await db.invoiceLine.findMany({ where: { sourceRef: { in: refs } }, select: { sourceRef: true } })) billed.add(l.sourceRef);
    for (const { sourceRef, ...w } of await db.billingWaiver.findMany({ where: { sourceRef: { in: refs } }, select: { id: true, sourceRef: true, reason: true, byName: true, createdAt: true } })) marks.set(sourceRef, w);
  }
  const left = items.filter((i) => !billed.has(i.sourceRef));
  return { closed, open: left.filter((i) => !marks.has(i.sourceRef)), waived: left.flatMap((i) => (marks.has(i.sourceRef) ? [{ ...i, mark: marks.get(i.sourceRef)! }] : [])) };
}

/** Those services as one patient's draft bill offers them. */
async function unbilled(patientId: string) {
  if (!patientId) throw notFound("Patient not found."); // no patient named would mean every patient's services
  const { closed, open, waived } = await services(patientId), free = open.filter((i) => !i.hold);
  const ref = (i: Unbilled) => i.handle ?? i.sourceRef; // what the page hands back to add the line
  // shortcut: a restricted record's line keeps the general code (LAB, IMG, BED, OT, ANAES, IMP) beside the specific service's price, so income by price code would file it under the general code; keep the specific code where the desk cannot read it if such a report is built
  return {
    general: closed,
    stored: new Map(free.map((i) => [ref(i), i.sourceRef])), // the reference kept on the line: it is what stops a second bill
    ready: free.filter(priced).map((i) => ({ sourceRef: ref(i), description: i.description, quantity: i.quantity, unitPaise: i.charge!.pricePaise, chargeCode: i.as ?? i.charge!.code })),
    unpriced: free.filter((i) => !priced(i)).map((i) => ({ sourceRef: ref(i), description: i.description, quantity: i.quantity, wanted: i.wanted })), // no price on the list: the desk types one, and it is still billed once
    held: open.filter((i) => i.hold).map((i) => `${i.description}: ${i.hold}`),
    waived: waived.map((i) => ({ ...i.mark, description: i.description, quantity: i.quantity })), // marked as not to be billed: worded as the list above words them today
  };
}

export const UNBILLED_PAGE = 100;

/**
 * Who has had something in the last six months that is on no invoice: the patient, how many services, and what they come to at the clinic's prices.
 * Never what the services were: this is a list across every record, restricted ones too. The same holds for `marked`, the services of that time the desk decided not to bill.
 * A service is known to be billed only when its line was added from the record: one billed by a typed line, or one chosen from the price list, still counts here.
 */
export async function unbilledPatients(actor: Actor, from?: unknown) {
  authorize(actor, "billing:manage");
  const skip = z.coerce.number().int().min(0).max(1_000_000).catch(0).parse(from ?? 0);
  // shortcut: reads every finished service of six months on each view, keep a nightly table of what is unbilled when a clinic has tens of thousands of services in that time
  const { open, waived } = await services();
  const by = new Map<string, { count: number; paise: number; unpriced: number; waiting: number; oldest: Date }>();
  for (const i of open) {
    const g = by.get(i.patientId) ?? { count: 0, paise: 0, unpriced: 0, waiting: 0, oldest: i.at };
    g.count++;
    if (i.hold) g.waiting++; else if (priced(i)) g.paise += i.charge!.pricePaise * i.quantity; else g.unpriced++;
    if (i.at < g.oldest) g.oldest = i.at;
    by.set(i.patientId, g);
  }
  const rows = [...by].sort((a, b) => +a[1].oldest - +b[1].oldest), shown = rows.slice(skip, skip + UNBILLED_PAGE), ids = shown.map(([id]) => id); // the longest forgotten first
  const marked = waived.sort((a, b) => +b.mark.createdAt - +a.mark.createdAt), recent = marked.slice(0, UNBILLED_PAGE), worth = (i: Unbilled) => (priced(i) ? i.charge!.pricePaise * i.quantity : 0);
  await audit(actor, { type: "read", action: "billing.unbilled.view", resourceType: "Invoice", detail: `${shown.length} of ${rows.length} patients, from ${skip + 1}` });
  const [patients, drafts] = await Promise.all([
    db.patient.findMany({ where: { id: { in: [...ids, ...recent.map((i) => i.patientId)] } }, ...patientCard }),
    db.invoice.findMany({ where: { status: "DRAFT", patientId: { in: ids } }, orderBy: { seq: "desc" }, select: { id: true, seq: true, patientId: true } }),
  ]);
  return {
    total: rows.length, from: skip, patients: shown.map(([id, g]) => ({ patient: patients.find((p) => p.id === id)!, ...g, draft: drafts.find((d) => d.patientId === id) })),
    // what the desk decided not to bill in that time, the newest first: who, how much, why and who decided, so that it can be looked over
    marked: { count: marked.length, paise: marked.reduce((n, i) => n + worth(i), 0), recent: recent.map((i) => ({ ...i.mark, patient: patients.find((p) => p.id === i.patientId)!, paise: worth(i) })) },
  };
}

/** Lines for an implant since withdrawn from the operation's record: the patient must not pay for one that was never placed. */
async function withdrawnLines(lines: { description: string; sourceRef: string | null }[]) {
  const billed = lines.filter((l) => l.sourceRef?.startsWith("imp:"));
  if (!billed.length) return [];
  const gone = new Set((await db.operationImplant.findMany({ where: { id: { in: billed.map((l) => l.sourceRef!.slice(4)) }, voidedAt: { not: null } }, select: { id: true } })).map((m) => m.id));
  return billed.filter((l) => gone.has(l.sourceRef!.slice(4))).map((l) => l.description);
}

export async function getInvoice(actor: Actor, id: string) {
  authorize(actor, "billing:manage");
  if (typeof id === "string") mustBeIds(id); // text that cannot be an id: the page answers "not found"
  id = fromPage.parse(id);
  const inv = await db.invoice.findFirst({ where: { id, patient: { deletedAt: null } }, include: { patient: { select: { ...patientCard.select, dateOfBirth: true } }, lines: { orderBy: { id: "asc" } }, payments: { orderBy: { receivedAt: "asc" } }, adjustments: { orderBy: { seq: "asc" } } } });
  if (!inv) throw notFound("Invoice not found.");
  await audit(actor, { type: "read", action: "billing.invoice.view", resourceType: "Invoice", resourceId: id, patientId: inv.patientId });
  const offer = inv.status === "DRAFT" ? await unbilled(inv.patientId) : undefined;
  // a test's stored reference holds its name: the desk gets the order only, so a line worded generally stays general
  const lines = inv.lines.map((l) => (l.sourceRef?.startsWith("lab:") ? { ...l, sourceRef: l.sourceRef.split(":", 2).join(":") } : l));
  return { ...inv, lines, withdrawn: inv.status === "VOID" ? [] : await withdrawnLines(inv.lines), suggestions: { general: !!offer?.general, ready: offer?.ready ?? [], unpriced: offer?.unpriced ?? [], held: offer?.held ?? [], waived: offer?.waived ?? [] } };
}

const lineInput = z.object({ chargeCode: optional(80), description: optional(160), price: z.preprocess((v) => (v === "" || v == null ? undefined : toPaise(v)), z.number({ error: "Enter an amount such as 250 or 250.50" }).int().positive("The price must be more than zero").optional()), quantity: z.coerce.number().int().min(1, "Quantity must be at least 1").max(999).default(1) });

/** Add one line to a draft, from the price list or typed. `sourceRef` (from the unbilled list) makes the same service unbillable twice. */
export async function addLine(actor: Actor, id: string, raw: unknown, sourceRef?: string) {
  authorize(actor, "billing:manage");
  [id, sourceRef] = [fromPage.parse(id), fromPage.optional().parse(sourceRef)];
  const i = lineInput.parse(raw);
  const inv = await db.invoice.findFirst({ where: { id, status: "DRAFT" }, select: { patientId: true } });
  if (!inv) throw new AppError("Only a draft invoice can be changed.", 409);
  let line: { description: string; unitPaise: number; chargeCode?: string; quantity: number; sourceRef?: string };
  if (sourceRef) {
    const offered = await unbilled(inv.patientId), s = offered.ready.find((x) => x.sourceRef === sourceRef), open = offered.unpriced.find((x) => x.sourceRef === sourceRef);
    if (s) line = { ...s, sourceRef: offered.stored.get(s.sourceRef)! }; // the amount comes from the record of what was done, never from the request
    else if (open && i.price) line = { sourceRef: offered.stored.get(open.sourceRef)!, description: open.description, quantity: open.quantity, unitPaise: i.price }; // no price on the list: what and how many come from the record, the price from the desk
    else throw new AppError(open ? "Type the price for this line." : "That service is already on an invoice, is held back, or has no price.", 409);
  } else if (i.chargeCode) {
    const c = await db.chargeItem.findFirst({ where: { code: i.chargeCode, isActive: true } });
    if (!c) throw new AppError("Choose a service from the price list.", 400);
    line = { description: c.name, unitPaise: c.pricePaise, chargeCode: c.code, quantity: i.quantity };
  } else {
    if (!i.description || !i.price) throw new AppError("Choose a service, or type a description and an amount.", 400);
    line = { description: i.description, unitPaise: i.price, quantity: i.quantity };
  }
  const amountPaise = line.unitPaise * line.quantity;
  if (amountPaise > 2_000_000_000) throw new AppError("That amount is too large for one line.", 400);
  const typed = !!sourceRef && !line.chargeCode; // offered from the record, priced by the desk
  await db.$transaction(async (tx) => {
    if (line.sourceRef) {
      await tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${inv.patientId} FOR NO KEY UPDATE`; // billing and marking one patient's services take turns, so a service is never both on a bill and marked
      if (await tx.billingWaiver.findUnique({ where: { sourceRef: line.sourceRef }, select: { id: true } })) throw new AppError("That service was just marked as not to be billed.", 409);
    }
    await tx.invoiceLine.create({ data: { invoiceId: id, ...line, amountPaise } });
    await tx.invoice.update({ where: { id, status: "DRAFT" }, data: { totalPaise: { increment: amountPaise } } });
  }).catch((e) => {
    if (e.code === "P2002") throw new AppError("That service is already on an invoice.", 409);
    if (e.code === "P2025") throw new AppError("Only a draft invoice can be changed.", 409);
    throw e;
  });
  await audit(actor, { type: "update", action: "billing.line.add", resourceType: "Invoice", resourceId: id, patientId: inv.patientId, detail: `${rupees(amountPaise)}${typed ? " (price typed)" : ""}` }); // not what the line is for: administrators read these details
}

/**
 * Mark one service the draft bill offers as not to be billed: a free review visit, a test repeated at the clinic's cost, or one already charged by a typed line.
 * It leaves this bill's list and the list of patients not yet billed. The audit trail keeps what it would have cost, why, and who decided.
 */
export async function waiveService(actor: Actor, id: string, sourceRef: string, raw: unknown) {
  authorize(actor, "billing:manage");
  [id, sourceRef] = [fromPage.parse(id), fromPage.parse(sourceRef)];
  const { reason } = z.object({ reason: z.string().trim().min(5, "Say why it is not to be billed, in a few words").max(200) }).parse(raw);
  const inv = await db.invoice.findFirst({ where: { id, status: "DRAFT", patient: { deletedAt: null } }, select: { patientId: true, seq: true } });
  if (!inv) throw new AppError("Only a draft invoice can be changed.", 409);
  const offered = await unbilled(inv.patientId), stored = offered.stored.get(sourceRef), s = offered.ready.find((x) => x.sourceRef === sourceRef);
  if (!stored) throw new AppError("That service is already on an invoice, is held back, or is already marked as not to be billed.", 409);
  const mark = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${inv.patientId} FOR NO KEY UPDATE`; // takes turns with adding a line: see addLine
    if (await tx.invoiceLine.findUnique({ where: { sourceRef: stored }, select: { id: true } })) throw new AppError("That service was just added to an invoice.", 409);
    return tx.billingWaiver.create({ data: { patientId: inv.patientId, sourceRef: stored, reason, byName: actor.name } });
  }).catch((e) => {
    if (e.code === "P2002") throw new AppError("That service is already marked as not to be billed.", 409);
    throw e;
  });
  // the bill it was marked from, the amount and the reason, not what the service was: administrators read these details. The record is the mark, so taking it back pairs with this
  await audit(actor, { type: "create", action: "billing.service.waive", resourceType: "BillingWaiver", resourceId: mark.id, patientId: inv.patientId, detail: `${invoiceNumber(inv.seq)}: ${s ? rupees(s.unitPaise * s.quantity) : "no price set"} not billed: ${reason}` });
}

/** Take that mark back: the service is offered for billing again. */
export async function unwaiveService(actor: Actor, waiverId: string) {
  authorize(actor, "billing:manage");
  waiverId = fromPage.parse(waiverId);
  const w = await db.billingWaiver.findUnique({ where: { id: waiverId } });
  if (!w || !(await db.billingWaiver.deleteMany({ where: { id: waiverId } })).count) throw new AppError("That mark was already taken back.", 409);
  await audit(actor, { type: "delete", action: "billing.service.unwaive", resourceType: "BillingWaiver", resourceId: w.id, patientId: w.patientId, detail: `to be billed after all; the reason had been: ${w.reason}` });
}

export async function removeLine(actor: Actor, lineId: string) {
  authorize(actor, "billing:manage");
  lineId = fromPage.parse(lineId);
  const line = await db.invoiceLine.findFirst({ where: { id: lineId, invoice: { status: "DRAFT" } }, include: { invoice: { select: { patientId: true } } } });
  if (!line) throw new AppError("Only a draft invoice can be changed.", 409);
  await db.$transaction([
    db.invoice.update({ where: { id: line.invoiceId, status: "DRAFT" }, data: { totalPaise: { decrement: line.amountPaise } } }),
    db.invoiceLine.delete({ where: { id: lineId } }),
  ]);
  await audit(actor, { type: "update", action: "billing.line.remove", resourceType: "Invoice", resourceId: line.invoiceId, patientId: line.invoice.patientId });
}

export async function issueInvoice(actor: Actor, id: string) {
  authorize(actor, "billing:manage");
  id = fromPage.parse(id);
  if ((await withdrawnLines(await db.invoiceLine.findMany({ where: { invoiceId: id, invoice: { status: "DRAFT" } }, select: { description: true, sourceRef: true } }))).length) throw new AppError("A line on this bill is for an implant that was withdrawn from the operation's record. Remove that line before issuing.", 409);
  const { count } = await db.invoice.updateMany({ where: { id, status: "DRAFT", totalPaise: { gt: 0 } }, data: { status: "ISSUED", issuedAt: new Date() } });
  if (!count) throw new AppError("Add at least one line before issuing. An issued invoice cannot be issued again.", 409);
  const inv = await db.invoice.findUniqueOrThrow({ where: { id }, select: { patientId: true, totalPaise: true } });
  await audit(actor, { type: "update", action: "billing.invoice.issue", resourceType: "Invoice", resourceId: id, patientId: inv.patientId, detail: rupees(inv.totalPaise) });
}

const paymentInput = z.object({ amount, method: z.enum(keys(METHODS)), reference: optional(80) });

/** Take a payment against an issued invoice. Never more than is owed; the invoice is marked paid when nothing is left. */
export async function recordPayment(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "billing:manage");
  id = fromPage.parse(id);
  const i = paymentInput.parse(raw);
  const r = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${id} FOR UPDATE`; // two tills taking money for the same invoice take turns
    const inv = await tx.invoice.findUnique({ where: { id } });
    if (!inv) throw notFound("Invoice not found.");
    if (inv.status !== "ISSUED") throw new AppError(inv.status === "PAID" ? "This invoice is already paid in full." : "Payments can only be taken against an issued invoice.", 409);
    const { owed } = invoiceBalance(inv);
    if (i.amount > owed) throw new AppError(`Only ${rupees(owed)} is owed on this invoice.`, 400);
    await tx.payment.create({ data: { invoiceId: id, amountPaise: i.amount, method: i.method, reference: i.reference, receivedByName: actor.name } });
    await tx.invoice.update({ where: { id }, data: { paidPaise: { increment: i.amount }, ...(i.amount === owed ? { status: "PAID" } : {}) } });
    return { patientId: inv.patientId, left: owed - i.amount };
  });
  await audit(actor, { type: "create", action: "billing.payment", resourceType: "Invoice", resourceId: id, patientId: r.patientId, detail: `${rupees(i.amount)} by ${i.method.toLowerCase()}` });
  return r;
}

export async function voidInvoice(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "billing:manage");
  id = fromPage.parse(id);
  const { reason } = z.object({ reason: z.string().trim().min(5, "Say why the invoice is being cancelled").max(300) }).parse(raw);
  // One step: the invoice is cancelled and its services become billable again together, or neither happens
  const count = await db.$transaction(async (tx) => {
    const done = await tx.invoice.updateMany({ where: { id, status: { in: ["DRAFT", "ISSUED"] }, paidPaise: 0 }, data: { status: "VOID", voidedAt: new Date(), voidReason: reason } });
    if (done.count) await tx.invoiceLine.updateMany({ where: { invoiceId: id }, data: { sourceRef: null } });
    return done.count;
  });
  if (!count) throw new AppError("An invoice with a payment against it cannot be cancelled. Write a credit note for what should not have been charged, then refund what was overpaid.", 409);
  const inv = await db.invoice.findUniqueOrThrow({ where: { id }, select: { patientId: true } });
  await audit(actor, { type: "update", action: "billing.invoice.void", resourceType: "Invoice", resourceId: id, patientId: inv.patientId, detail: reason });
}

const creditInput = z.object({ amount, reason: z.string().trim().min(5, "Say why, in a few words").max(300) });
const refundInput = creditInput.extend({ method: z.enum(keys(METHODS)), reference: optional(80) });

/** The invoice, locked so that two desks changing its money take turns, and checked to be one that money can still move on. */
async function lockedInvoice(tx: Prisma.TransactionClient, id: string, what: string) {
  await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${id} FOR UPDATE`;
  const inv = await tx.invoice.findUnique({ where: { id } });
  if (!inv) throw notFound("Invoice not found.");
  if (inv.status !== "ISSUED" && inv.status !== "PAID") throw new AppError(`${what} can only be written against an issued invoice. A draft is changed or cancelled instead.`, 409);
  return inv;
}

/**
 * A credit note: takes an amount off an issued invoice, for a service not given or charged wrongly. The lines stay as
 * issued. If more has been paid than is then due, the difference becomes refundable.
 */
// shortcut: one person at the billing desk can credit and refund alone, and it is on the audit log; add a second person's approval above an amount once a clinic has more than one clerk
export async function creditInvoice(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "billing:manage");
  id = fromPage.parse(id);
  const i = creditInput.parse(raw);
  const r = await db.$transaction(async (tx) => {
    const inv = await lockedInvoice(tx, id, "A credit note");
    const b = invoiceBalance(inv);
    if (i.amount > b.net) throw new AppError(b.net ? `Only ${rupees(b.net)} of this invoice is left to credit.` : "This invoice has already been credited in full.", 400);
    // With nothing paid, a credit never takes the whole of what is left: that would turn an unpaid bill into a receipt and leave its services unbillable
    if (i.amount === b.net && inv.paidPaise === 0) throw new AppError("Nothing has been paid on this invoice, so cancel it instead: that also makes its services billable again.", 409);
    const note = await tx.invoiceAdjustment.create({ data: { invoiceId: id, kind: "CREDIT", amountPaise: i.amount, reason: i.reason, createdById: actor.id, createdByName: actor.name } });
    const after = invoiceBalance({ ...inv, creditedPaise: inv.creditedPaise + i.amount });
    await tx.invoice.update({ where: { id }, data: { creditedPaise: { increment: i.amount }, ...(after.owed === 0 ? { status: "PAID" } : {}) } });
    return { patientId: inv.patientId, seq: note.seq, refundable: after.refundable };
  });
  await audit(actor, { type: "create", action: "billing.credit", resourceType: "Invoice", resourceId: id, patientId: r.patientId, detail: rupees(i.amount) }); // the reason stays on the invoice: administrators read these details
  return r;
}

/** A refund: hands back money the clinic holds beyond what is due. So a credit note comes first, and no more can go back than was paid. */
export async function refundInvoice(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "billing:manage");
  id = fromPage.parse(id);
  const i = refundInput.parse(raw);
  const r = await db.$transaction(async (tx) => {
    const inv = await lockedInvoice(tx, id, "A refund");
    const { refundable } = invoiceBalance(inv);
    if (i.amount > refundable) throw new AppError(refundable ? `Only ${rupees(refundable)} can be refunded on this invoice.` : "Nothing can be refunded on this invoice: no more has been paid than is due. Write a credit note first.", 400);
    const note = await tx.invoiceAdjustment.create({ data: { invoiceId: id, kind: "REFUND", amountPaise: i.amount, reason: i.reason, method: i.method, reference: i.reference, createdById: actor.id, createdByName: actor.name } });
    await tx.invoice.update({ where: { id }, data: { refundedPaise: { increment: i.amount } } });
    return { patientId: inv.patientId, seq: note.seq, left: refundable - i.amount };
  });
  await audit(actor, { type: "create", action: "billing.refund", resourceType: "Invoice", resourceId: id, patientId: r.patientId, detail: `${rupees(i.amount)} by ${i.method.toLowerCase()}` });
  return r;
}

/** A patient's own bills: issued and paid ones only, never drafts. */
export async function ownInvoices(actor: Actor) {
  const patientId = ownPatientId(actor);
  await audit(actor, { type: "read", action: "portal.bills.view", resourceType: "Invoice", patientId });
  return db.invoice.findMany({ where: { patientId, status: { in: ["ISSUED", "PAID"] } }, orderBy: { seq: "desc" }, take: 50, include: { lines: { orderBy: { id: "asc" } }, payments: { orderBy: { receivedAt: "asc" } }, adjustments: { orderBy: { seq: "asc" } } } });
}
