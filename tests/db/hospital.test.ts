// The hospital workflows end to end against a real database: the same service functions the screens call,
// with the same accounts the demo data creates. Run with `npm run test:db`.
import { beforeAll, describe, expect, it } from "vitest";
import { together, withoutAudit } from "./audit-fault";
import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";
import { breakGlass, RESTRICTED, setOwnPhysician, setRestricted } from "@/server/access";
import * as billing from "@/server/billing";
import { loadChart } from "@/server/chart";
import { addLabResult, checkMedication, prescribe, unacknowledgedResults } from "@/server/clinical";
import { suggestReply } from "@/server/messages";
import * as ward from "@/server/inpatient";
import * as pharmacy from "@/server/pharmacy";
import * as referrals from "@/server/referrals";
import { orderLabs } from "@/server/lab";
import { saveNote } from "@/server/notes";
import { saveImagingReport } from "@/server/imaging";
import { sendPurchaseOrder } from "@/server/purchasing";

const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
if (!/_(test|e2e)$/.test(dbName) && process.env.ALLOW_DB_TESTS !== "1") throw new Error(`Refusing to write test data into "${dbName}". Use a database whose name ends in _test.`);

const who: Record<string, Actor> = {};
const pt: Record<string, string> = {};
const status = (code: number) => expect.objectContaining({ status: code });

beforeAll(async () => {
  for (const u of await db.user.findMany()) who[u.email.split("@")[0]] = { id: u.id, name: u.name, role: u.role, patientId: u.patientId };
  for (const p of await db.patient.findMany()) pt[p.firstName.toLowerCase()] = p.id;
});

describe("wards and stays", () => {
  let stayId: string, firstBed: string, secondBed: string;

  it("lets only an administrator set up wards, and never shows them who is in a bed", async () => {
    await expect(ward.createWard(who["dr.rao"], { name: "X", kind: "GENERAL", beds: 2 })).rejects.toEqual(status(403));
    await ward.createWard(who.admin, { name: "Test Ward", kind: "GENERAL", beds: 2 });
    await expect(ward.createWard(who.admin, { name: "Test Ward", kind: "GENERAL", beds: 2 })).rejects.toEqual(status(409));
    await expect(ward.bedBoard(who.admin)).rejects.toEqual(status(403));
    expect((await ward.wardSetup(who.admin)).find((w) => w.name === "Test Ward")?.beds).toBe(2);
  });

  it("admits to a free bed, and refuses a second admission or a taken bed", async () => {
    const beds = (await ward.freeBeds(who["nurse.priya"])).filter((b) => b.label.startsWith("Test Ward"));
    [firstBed, secondBed] = beds.map((b) => b.id);
    stayId = (await ward.admit(who["nurse.priya"], pt.arjun, { bedId: firstBed, reason: "Observation after a fall" })).id;
    await expect(ward.admit(who["nurse.priya"], pt.arjun, { bedId: secondBed, reason: "Again" })).rejects.toEqual(status(409));
    await expect(ward.admit(who["nurse.priya"], pt.sunita, { bedId: firstBed, reason: "Same bed" })).rejects.toEqual(status(409));
    await expect(ward.setBedStatus(who["nurse.priya"], firstBed, "OUT_OF_SERVICE")).rejects.toEqual(status(409));
    const board = await ward.bedBoard(who["nurse.priya"]);
    expect(board.flatMap((w) => w.beds).find((b) => b.id === firstBed)?.stay?.patient.id).toBe(pt.arjun);
    expect((await loadChart(who["dr.rao"], pt.arjun)).admissions[0].id).toBe(stayId);
  });

  it("races two admissions for the last bed and lets exactly one win", async () => {
    const results = await Promise.allSettled([pt.sunita, pt.lakshmi].map((p) => ward.admit(who["nurse.priya"], p, { bedId: secondBed, reason: "Race for the bed" })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const winner = results.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ id: string }>;
    await ward.discharge(who["dr.rao"], winner.value.id, { disposition: "HOME", dischargeSummary: "Admitted in error during a test; no treatment given." });
    await ward.setBedStatus(who["nurse.priya"], secondBed, "AVAILABLE");
  });

  it("moves the patient and marks the old bed for cleaning", async () => {
    await ward.transfer(who["nurse.priya"], stayId, { bedId: secondBed, reason: "Nearer the nurses' station" });
    const stay = await ward.getStay(who["nurse.priya"], stayId);
    expect(stay.bed.id).toBe(secondBed);
    expect(stay.transfers).toHaveLength(1);
    expect((await db.bed.findUniqueOrThrow({ where: { id: firstBed } })).status).toBe("CLEANING");
  });

  it("lets only a physician discharge, needs a real summary, and frees the bed", async () => {
    const summary = { disposition: "HOME", dischargeSummary: "Observed for 24 hours after a fall. No injury found. Walking unaided.", followUp: "Clinic in one week" };
    await expect(ward.discharge(who["nurse.priya"], stayId, summary)).rejects.toEqual(status(403));
    await expect(ward.discharge(who["dr.rao"], stayId, { ...summary, dischargeSummary: "ok" })).rejects.toThrow();
    await ward.discharge(who["dr.rao"], stayId, summary);
    await expect(ward.discharge(who["dr.rao"], stayId, summary)).rejects.toEqual(status(409));
    expect((await ward.getStay(who["dr.rao"], stayId)).status).toBe("DISCHARGED");
    expect((await db.bed.findUniqueOrThrow({ where: { id: secondBed } })).status).toBe("CLEANING");
    expect((await ward.staysOf(who["dr.rao"], pt.arjun))[0].dischargedByName).toBe(who["dr.rao"].name);
  });
});

describe("restricted records", () => {
  it("asks for a reason, records it where the patient can see it, and lets the clinician in", async () => {
    await expect(setRestricted(who["nurse.priya"], pt.lakshmi, true)).rejects.toEqual(status(403));
    await setRestricted(who["dr.rao"], pt.lakshmi, true);
    await expect(loadChart(who["nurse.priya"], pt.lakshmi)).rejects.toEqual(status(RESTRICTED));
    await expect(breakGlass(who["nurse.priya"], pt.lakshmi, { reason: "curious" })).rejects.toThrow();
    await breakGlass(who["nurse.priya"], pt.lakshmi, { reason: "Giving her insulin on the ward round" });
    expect((await loadChart(who["nurse.priya"], pt.lakshmi)).id).toBe(pt.lakshmi);
    const row = await db.auditEvent.findFirst({ where: { action: "chart.restricted.open", patientId: pt.lakshmi }, orderBy: { occurredAt: "desc" } });
    expect(row?.outcomeDescription ?? "").toContain("insulin");
    await expect(loadChart(who.frontdesk, pt.lakshmi)).rejects.toEqual(status(403));
  });

  it("stays closed through every side door until a reason is given, including for the physician who restricted it", async () => {
    const dr = who["dr.rao"]; // restricted the record above, has given no reason yet
    await expect(checkMedication(dr, pt.lakshmi, "Ibuprofen 400 mg tablet")).rejects.toEqual(status(RESTRICTED));
    await expect(prescribe(dr, pt.lakshmi, { drug: "Ibuprofen 400 mg tablet", instructions: "1 tablet three times a day" })).rejects.toEqual(status(RESTRICTED));
    await expect(ward.staysOf(dr, pt.lakshmi)).rejects.toEqual(status(RESTRICTED));
    await expect(referrals.referralsOf(dr, pt.lakshmi)).rejects.toEqual(status(RESTRICTED));
    await expect(setRestricted(dr, pt.lakshmi, false), "lifting the restriction is not a way round it").rejects.toEqual(status(RESTRICTED));
    // nothing is written to the record either: no stay, referral, test order or note
    await expect(ward.admit(dr, pt.lakshmi, {})).rejects.toEqual(status(RESTRICTED));
    await expect(referrals.createReferral(dr, pt.lakshmi, {})).rejects.toEqual(status(RESTRICTED));
    await expect(orderLabs(dr, pt.lakshmi, {})).rejects.toEqual(status(RESTRICTED));
    await expect(saveNote(dr, pt.lakshmi, {}, false)).rejects.toEqual(status(RESTRICTED));
    const scan = await db.imagingStudy.create({ data: { patientId: pt.lakshmi, modality: "XR", bodyPart: "Chest", performedAt: new Date(), uploadedById: dr.id } });
    await expect(saveImagingReport(dr, scan.id, { findings: "Clear lung fields on both sides.", impression: "Normal" }, true), "a study id is not a way round it").rejects.toEqual(status(RESTRICTED));
    await db.imagingStudy.delete({ where: { id: scan.id } });

    // on the ward board the patient and the early-warning score stay visible, the reason for admission does not
    const bed = (await ward.freeBeds(who["nurse.priya"]))[0].id;
    const stay = await ward.admit(who["nurse.priya"], pt.lakshmi, { bedId: bed, reason: "Diabetic ketoacidosis" });
    const seen = (await ward.bedBoard(dr)).flatMap((w) => w.beds).find((b) => b.id === bed)?.stay;
    expect([seen?.patient.id, seen?.reason]).toEqual([pt.lakshmi, "Not shown: open the chart first, with a reason"]);
    const summary = { disposition: "HOME", dischargeSummary: "Ketoacidosis treated with fluids and insulin. Eating and drinking. Sugars stable.", followUp: "Diabetes clinic in one week" };
    const spare = (await ward.freeBeds(who["nurse.priya"]))[0].id;
    await expect(ward.transfer(dr, stay.id, { bedId: spare })).rejects.toEqual(status(RESTRICTED));
    await expect(ward.discharge(dr, stay.id, summary)).rejects.toEqual(status(RESTRICTED));
    expect((await ward.bedBoard(who["nurse.priya"])).flatMap((w) => w.beds).find((b) => b.id === bed)?.stay?.reason).toBe("Diabetic ketoacidosis");

    // waiting results: whose and how serious, not what
    await db.labResult.create({ data: { patientId: pt.lakshmi, testName: "Potassium", value: 6.4, unit: "mmol/L", interpretation: "CRITICAL", isAbnormal: true, isCritical: true, collectedAt: new Date(), reportedAt: new Date() } });
    const waiting = (await unacknowledgedResults(dr)).rows.filter((r) => r.patientId === pt.lakshmi);
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.every((r) => r.hidden && r.testName === "" && r.value === 0 && r.isCritical !== undefined)).toBe(true);
    expect((await unacknowledgedResults(who["nurse.priya"])).rows.some((r) => r.patientId === pt.lakshmi && r.testName === "Potassium" && !r.hidden)).toBe(true);

    await breakGlass(dr, pt.lakshmi, { reason: "Discharging her and lifting the restriction" });
    await ward.discharge(dr, stay.id, summary);
    await setRestricted(dr, pt.lakshmi, false);
    expect((await ward.staysOf(dr, pt.lakshmi)).some((s) => s.id === stay.id)).toBe(true); // not a count: she may also hold the stay from the race for a bed above
  });

  it("does not draft a reply from a restricted chart", async () => {
    const thread = await db.messageThread.findFirstOrThrow({ select: { id: true, patientId: true } });
    await setRestricted(who["dr.rao"], thread.patientId, true);
    await expect(suggestReply(who["dr.rao"], thread.id)).rejects.toEqual(status(RESTRICTED));
    await breakGlass(who["dr.rao"], thread.patientId, { reason: "Lifting the restriction after the test" });
    await setRestricted(who["dr.rao"], thread.patientId, false);
  });
});

describe("referrals", () => {
  it("is written by a physician, listed as unanswered, then closed with the specialist's advice", async () => {
    const input = { specialty: "Nephrology", reason: "Falling kidney function despite treatment", letter: "Dear colleague, please see this patient with falling eGFR over six months.", urgency: "URGENT" };
    await expect(referrals.createReferral(who["nurse.priya"], pt.asha, input)).rejects.toEqual(status(403));
    const r = await referrals.createReferral(who["dr.rao"], pt.asha, input);
    expect((await referrals.unansweredReferrals(who["dr.rao"], 0)).some((x) => x.id === r.id)).toBe(true);
    await referrals.closeReferral(who["dr.rao"], r.id, { outcome: "Start an SGLT2 inhibitor; review in three months." });
    const saved = await referrals.getReferral(who["nurse.priya"], r.id);
    expect(saved.status).toBe("COMPLETED");
    await expect(referrals.closeReferral(who["dr.rao"], r.id, { outcome: "Again" })).rejects.toEqual(status(409));
  });
});

describe("billing", () => {
  let id: string;

  it("keeps the price list to administrators and invoices to the billing desk", async () => {
    await expect(billing.savePrice(who.frontdesk, { code: "TEST-FEE", name: "Test fee", category: "OTHER", price: "100" })).rejects.toEqual(status(403));
    await billing.savePrice(who.admin, { code: "test-fee", name: "Test fee", category: "OTHER", price: "99.50" });
    expect((await billing.priceList(who.frontdesk)).find((c) => c.code === "TEST-FEE")?.pricePaise).toBe(9950);
    await expect(billing.listInvoices(who.admin)).rejects.toEqual(status(403));
    await expect(billing.listInvoices(who["dr.rao"])).rejects.toEqual(status(403));
  });

  it("suggests the discharged stay once, at the ward's daily price", async () => {
    id = (await billing.createInvoice(who.frontdesk, pt.arjun)).id;
    const bed = (await billing.getInvoice(who.frontdesk, id)).suggestions.ready.find((s) => s.sourceRef.startsWith("bed:"))!;
    expect(bed.unitPaise).toBe(180_000);
    await billing.addLine(who.frontdesk, id, {}, bed.sourceRef);
    await expect(billing.addLine(who.frontdesk, id, {}, bed.sourceRef)).rejects.toEqual(status(409));
    await expect(billing.addLine(who.frontdesk, id, {}, "bed:made-up")).rejects.toEqual(status(409));
    await billing.addLine(who.frontdesk, id, { chargeCode: "TEST-FEE", quantity: 2 });
    await billing.addLine(who.frontdesk, id, { description: "Crutches", price: "350", quantity: 1 });
    await expect(billing.addLine(who.frontdesk, id, { description: "Free text", price: "-5" })).rejects.toThrow();
    const inv = await billing.getInvoice(who.frontdesk, id);
    expect(inv.totalPaise).toBe(bed.unitPaise * bed.quantity + 2 * 9950 + 35_000);
    expect(inv.totalPaise).toBe(inv.lines.reduce((n, l) => n + l.amountPaise, 0));
    expect(inv.suggestions.ready.some((s) => s.sourceRef === bed.sourceRef)).toBe(false);
  });

  it("takes no payment before issue, never more than is owed, and marks it paid at zero", async () => {
    await expect(billing.recordPayment(who.frontdesk, id, { amount: "100", method: "CASH" })).rejects.toEqual(status(409));
    expect(await billing.ownInvoices(who["arjun.mehta"] ?? { ...who["asha.verma"], patientId: pt.arjun })).toHaveLength(0); // a draft is not shown to the patient
    await billing.issueInvoice(who.frontdesk, id);
    await expect(billing.addLine(who.frontdesk, id, { chargeCode: "TEST-FEE" })).rejects.toEqual(status(409));
    const total = (await billing.getInvoice(who.frontdesk, id)).totalPaise;
    await expect(billing.recordPayment(who.frontdesk, id, { amount: String(total / 100 + 1), method: "CASH" })).rejects.toEqual(status(400));
    await billing.recordPayment(who.frontdesk, id, { amount: "1000", method: "UPI", reference: "TEST-UPI-1" });
    await expect(billing.voidInvoice(who.frontdesk, id, { reason: "Wrong patient" })).rejects.toEqual(status(409));
    // Two tills take the remaining balance at the same moment: one succeeds, the other is told nothing is owed
    const rest = ((total - 100_000) / 100).toFixed(2);
    const tills = await Promise.allSettled([1, 2].map(() => billing.recordPayment(who.frontdesk, id, { amount: rest, method: "CARD" })));
    expect(tills.filter((t) => t.status === "fulfilled")).toHaveLength(1);
    const paid = await billing.getInvoice(who.frontdesk, id);
    expect([paid.status, paid.paidPaise]).toEqual(["PAID", total]);
    expect(await billing.ownInvoices({ ...who["asha.verma"], patientId: pt.arjun })).toHaveLength(1);
  });

  it("credits part of a paid invoice, refunds no more than was overpaid, and shows both on the patient's bill", async () => {
    const before = await billing.getInvoice(who.frontdesk, id), total = before.totalPaise;
    for (const actor of [who.admin, who["dr.rao"], who["asha.verma"]]) await expect(billing.creditInvoice(actor, id, { amount: "100", reason: "Not allowed" })).rejects.toEqual(status(403));
    await expect(billing.refundInvoice(who.frontdesk, id, { amount: "1", reason: "Nothing overpaid", method: "CASH" }), "a refund needs a credit note first").rejects.toEqual(status(400));
    await expect(billing.creditInvoice(who.frontdesk, id, { amount: String(total / 100 + 1), reason: "More than the bill" })).rejects.toEqual(status(400));
    await expect(billing.creditInvoice(who.frontdesk, id, { amount: "350", reason: "x" })).rejects.toThrow();
    const credit = await billing.creditInvoice(who.frontdesk, id, { amount: "350", reason: "Procedure fee charged twice" });
    expect(credit.refundable).toBe(35_000);
    await expect(billing.refundInvoice(who.frontdesk, id, { amount: "350.01", reason: "Too much", method: "CASH" })).rejects.toEqual(status(400));
    // two desks refund the same money at the same moment: one goes through
    const desks = await Promise.allSettled([1, 2].map(() => billing.refundInvoice(who.frontdesk, id, { amount: "350", reason: "Procedure fee charged twice", method: "UPI", reference: "TEST-RF-1" })));
    expect(desks.filter((d) => d.status === "fulfilled")).toHaveLength(1);
    const after = await billing.getInvoice(who.frontdesk, id);
    expect(after).toMatchObject({ status: "PAID", totalPaise: total, paidPaise: total, creditedPaise: 35_000, refundedPaise: 35_000 });
    expect(after.lines.length, "the lines stay as issued").toBe(before.lines.length);
    expect(after.adjustments.map((a) => a.kind)).toEqual(["CREDIT", "REFUND"]);
    const mine = (await billing.ownInvoices({ ...who["asha.verma"], patientId: pt.arjun })).find((i) => i.id === id)!;
    expect([mine.creditedPaise, mine.refundedPaise]).toEqual([35_000, 35_000]);
    expect(await db.auditEvent.count({ where: { action: { in: ["billing.credit", "billing.refund"] }, resourceId: id } })).toBe(2);
    await expect(billing.voidInvoice(who.frontdesk, id, { reason: "Cannot cancel a paid bill" })).rejects.toEqual(status(409));
  });

  it("lets a credit note pay off what is left of an issued invoice, and sends an unpaid one to be cancelled instead", async () => {
    const inv = await billing.createInvoice(who.frontdesk, pt.arjun);
    await billing.addLine(who.frontdesk, inv.id, { description: "Dressing", price: "500" });
    await billing.addLine(who.frontdesk, inv.id, { description: "Injection", price: "300" });
    await expect(billing.creditInvoice(who.frontdesk, inv.id, { amount: "100", reason: "Still a draft" })).rejects.toEqual(status(409));
    await billing.issueInvoice(who.frontdesk, inv.id);
    await expect(billing.creditInvoice(who.frontdesk, inv.id, { amount: "800", reason: "Whole bill was a mistake" }), "nothing paid: cancel instead").rejects.toEqual(status(409));
    await billing.recordPayment(who.frontdesk, inv.id, { amount: "500", method: "CASH" });
    expect((await billing.listInvoices(who.frontdesk, "ISSUED")).invoices.find((i) => i.id === inv.id)).toMatchObject({ totalPaise: 80_000, paidPaise: 50_000 });
    await expect(billing.recordPayment(who.frontdesk, inv.id, { amount: "300.01", method: "CASH" })).rejects.toEqual(status(400));
    expect((await billing.creditInvoice(who.frontdesk, inv.id, { amount: "300", reason: "Injection was not given" })).refundable).toBe(0);
    expect(await billing.getInvoice(who.frontdesk, inv.id)).toMatchObject({ status: "PAID", creditedPaise: 30_000, paidPaise: 50_000 });
    await expect(billing.recordPayment(who.frontdesk, inv.id, { amount: "1", method: "CASH" })).rejects.toEqual(status(409));
    // with nothing paid, credit notes can never take the whole bill between them, and it can still be cancelled
    const unpaid = await billing.createInvoice(who.frontdesk, pt.arjun);
    await billing.addLine(who.frontdesk, unpaid.id, { description: "Dressing", price: "800" });
    await billing.issueInvoice(who.frontdesk, unpaid.id);
    await billing.creditInvoice(who.frontdesk, unpaid.id, { amount: "100", reason: "Smaller dressing used" });
    await expect(billing.creditInvoice(who.frontdesk, unpaid.id, { amount: "700", reason: "Rest of the bill as well" })).rejects.toEqual(status(409));
    expect((await db.auditEvent.findFirstOrThrow({ where: { action: "billing.credit", resourceId: unpaid.id } })).outcomeDescription, "the reason is not copied where administrators read").not.toContain("dressing");
    await billing.voidInvoice(who.frontdesk, unpaid.id, { reason: "Billed to the wrong patient" });
    expect((await billing.getInvoice(who.frontdesk, unpaid.id)).status).toBe("VOID");
  });

  it("makes a cancelled invoice's services billable again", async () => {
    const draft = (await billing.createInvoice(who.frontdesk, pt.asha)).id;
    await billing.addLine(who.frontdesk, draft, { chargeCode: "CONSULT" });
    await billing.voidInvoice(who.frontdesk, draft, { reason: "Raised against the wrong visit" });
    expect((await billing.getInvoice(who.frontdesk, draft)).status).toBe("VOID");
    await expect(billing.issueInvoice(who.frontdesk, draft)).rejects.toEqual(status(409));
  });
});

describe("pharmacy stock", () => {
  it("receives a delivery, refuses an expired one, and keeps the count from going below zero", async () => {
    const delivery = { name: "Cetirizine 10 mg tablet", batchNumber: "CT-TEST", expiresOn: new Date(Date.now() + 200 * 86_400_000).toISOString(), quantity: 30, reorderLevel: 50, unitPrice: "1.50" };
    await expect(pharmacy.receiveStock(who.lab, delivery)).rejects.toEqual(status(403));
    await expect(pharmacy.receiveStock(who.pharmacy, { ...delivery, expiresOn: "2020-01-01" })).rejects.toThrow();
    await pharmacy.receiveStock(who.pharmacy, delivery);
    await pharmacy.receiveStock(who.pharmacy, delivery); // the same batch again adds to it
    // one batch number has one expiry date: a mismatch is a typing mistake or another batch, never silently merged
    await expect(pharmacy.receiveStock(who.pharmacy, { ...delivery, expiresOn: new Date(Date.now() + 500 * 86_400_000).toISOString() })).rejects.toEqual(status(409));
    const item = (await pharmacy.stockList(who.pharmacy)).find((s) => s.batchNumber === "CT-TEST")!;
    expect([item.quantity, item.low, item.unitPricePaise]).toEqual([60, false, 150]);
    await expect(pharmacy.adjustStock(who.pharmacy, item.id, { change: -61, reason: "ADJUSTED", note: "Stock-take" })).rejects.toEqual(status(409));
    await pharmacy.adjustStock(who.pharmacy, item.id, { change: -20, reason: "ADJUSTED", note: "Damaged strip" });
    expect((await pharmacy.stockList(who.pharmacy)).find((s) => s.id === item.id)).toMatchObject({ quantity: 40, low: true });
    expect(await db.stockMovement.count({ where: { stockItemId: item.id } })).toBe(3);
    // units sent back to the supplier leave the shelf and are listed; a return cannot add units, and only stock managers see the list
    await expect(pharmacy.adjustStock(who.pharmacy, item.id, { change: 5, reason: "RETURNED", note: "Wrong sign" })).rejects.toThrow(/minus number/);
    await expect(pharmacy.adjustStock(who.pharmacy, item.id, { change: -5, reason: "RETURNED", note: "Nobody named" }), "the batch has no supplier and none was given").rejects.toThrow(/which supplier/);
    await pharmacy.adjustStock(who.pharmacy, item.id, { change: -5, reason: "RETURNED", note: "Short-dated, return note RN-1", returnedTo: "Gamma Medical" });
    expect((await pharmacy.stockList(who.pharmacy)).find((s) => s.id === item.id)!.quantity).toBe(35);
    expect((await pharmacy.supplierReturns(who.pharmacy))[0]).toMatchObject({ change: -5, note: "Short-dated, return note RN-1", returnedTo: "Gamma Medical", stockItem: { batchNumber: "CT-TEST" } });
    await expect(pharmacy.supplierReturns(who["dr.rao"])).rejects.toEqual(status(403));
    // The same batch arrives from two suppliers. A return says which one it went back to, the batch's own supplier is
    // only the default, and a return already recorded is not relabelled by a later delivery.
    await pharmacy.receiveStock(who.pharmacy, { ...delivery, quantity: 5, supplier: "Alpha Pharma" });
    await pharmacy.adjustStock(who.pharmacy, item.id, { change: -5, reason: "RETURNED", note: "Recall RN-2" });
    await pharmacy.receiveStock(who.pharmacy, { ...delivery, quantity: 5, supplier: "Beta Distributors" });
    await pharmacy.adjustStock(who.pharmacy, item.id, { change: -5, reason: "RETURNED", note: "Recall RN-3", returnedTo: "Alpha Pharma" });
    expect((await pharmacy.supplierReturns(who.pharmacy)).slice(0, 2).map((r) => `${r.note} → ${r.returnedTo}`)).toEqual(["Recall RN-3 → Alpha Pharma", "Recall RN-2 → Alpha Pharma"]);
    await pharmacy.adjustStock(who.pharmacy, item.id, { change: -1, reason: "EXPIRED", note: "Not a return", returnedTo: "Alpha Pharma" });
    expect((await db.stockMovement.findFirstOrThrow({ where: { stockItemId: item.id }, orderBy: { at: "desc" } })), "the supplier is kept for returns only").toMatchObject({ note: "Not a return", returnedTo: null });
    await db.stockItem.update({ where: { id: item.id }, data: { supplier: null } });
    await pharmacy.adjustStock(who.pharmacy, item.id, { change: 6, reason: "ADJUSTED", note: "Test: back to 40" });
  });

  it("orders from a supplier, receives part then the rest onto the shelf, and never more than was ordered", async () => {
    const purchasing = await import("@/server/purchasing");
    const next = new Date(Date.now() + 400 * 86_400_000).toISOString().slice(0, 10), shelf = async (batch: string) => (await db.stockItem.findUnique({ where: { name_batchNumber: { name: "Testolol 50 mg tablet", batchNumber: batch } } }))?.quantity;
    for (const actor of [who.frontdesk, who.admin, who["dr.rao"]]) await expect(purchasing.createPurchaseOrder(actor, { supplier: "Test Pharma Distributors" })).rejects.toEqual(status(403));
    const order = await purchasing.createPurchaseOrder(who.pharmacy, { supplier: "Test Pharma Distributors" });
    await expect(purchasing.sendPurchaseOrder(who.pharmacy, order.id), "an order with no lines is not sent").rejects.toEqual(status(409));
    await purchasing.addOrderLine(who.pharmacy, order.id, { name: "Testolol 50 mg tablet", quantity: 60, unitPrice: "2.50" });
    await purchasing.addOrderLine(who.pharmacy, order.id, { name: "testolol 50 mg tablet", quantity: 40 }); // the same medicine again adds to its line
    await purchasing.addOrderLine(who.pharmacy, order.id, { name: "Samplicillin 250 mg capsule", quantity: 30 });
    let o = await purchasing.purchaseOrder(who.pharmacy, order.id);
    expect(o.lines.map((l) => [l.name, l.quantity, l.unitPricePaise])).toEqual([["Testolol 50 mg tablet", 100, 250], ["Samplicillin 250 mg capsule", 30, 0]]);
    const [tablets, capsules] = o.lines;
    await expect(purchasing.receiveOrderLine(who.pharmacy, tablets.id, { batchNumber: "T1", expiresOn: next, quantity: 10 }), "not before it is sent").rejects.toEqual(status(409));
    await purchasing.sendPurchaseOrder(who.pharmacy, order.id);
    await expect(purchasing.addOrderLine(who.pharmacy, order.id, { name: "Late addition 5 mg", quantity: 1 })).rejects.toEqual(status(409));
    await expect(purchasing.removeOrderLine(who.pharmacy, capsules.id)).rejects.toEqual(status(409));
    expect((await purchasing.purchaseOrders(who.pharmacy)).orders.find((x) => x.id === order.id)?.status).toBe("SENT");
    await expect(purchasing.receiveOrderLine(who.pharmacy, tablets.id, { batchNumber: "T1", expiresOn: next, quantity: 101 })).rejects.toEqual(status(400));
    await expect(purchasing.receiveOrderLine(who.pharmacy, tablets.id, { batchNumber: "T1", expiresOn: "2020-01-01", quantity: 10 }), "an expired batch is not put on the shelf").rejects.toThrow();
    // the first batch is given its selling price and reorder level; what the supplier charges (2.50) never becomes what the patient pays
    await purchasing.receiveOrderLine(who.pharmacy, tablets.id, { batchNumber: "T1", expiresOn: next, quantity: 40, unitPrice: "4", reorderLevel: 20 });
    // two people receive at the same moment, with 60 still expected: both fit; a further lot of 60 does not
    await Promise.all(["T2", "T3"].map((b) => purchasing.receiveOrderLine(who.pharmacy, tablets.id, { batchNumber: b, expiresOn: next, quantity: 20 })));
    await expect(purchasing.receiveOrderLine(who.pharmacy, tablets.id, { batchNumber: "T4", expiresOn: next, quantity: 60 })).rejects.toThrow(/Only 20 more/);
    expect([await shelf("T1"), await shelf("T2"), await shelf("T3"), await shelf("T4")]).toEqual([40, 20, 20, undefined]);
    expect((await purchasing.receiveOrderLine(who.pharmacy, tablets.id, { batchNumber: "T2", expiresOn: next, quantity: 20 })).complete).toBe(false);
    expect(await shelf("T2")).toBe(40);
    // a new batch of a medicine already kept takes that medicine's selling price and reorder level
    expect(await db.stockItem.findUnique({ where: { name_batchNumber: { name: "Testolol 50 mg tablet", batchNumber: "T2" } } })).toMatchObject({ unitPricePaise: 400, reorderLevel: 20, supplier: "Test Pharma Distributors" });
    // the capsules never come: the order is closed short, and nothing more can be received against it
    await purchasing.closePurchaseOrder(who.pharmacy, order.id, { reason: "Supplier has stopped the capsules" });
    o = await purchasing.purchaseOrder(who.pharmacy, order.id);
    expect([o.status, o.closeReason]).toEqual(["RECEIVED", "Supplier has stopped the capsules"]);
    await expect(purchasing.receiveOrderLine(who.pharmacy, capsules.id, { batchNumber: "C1", expiresOn: next, quantity: 30 })).rejects.toEqual(status(409));
    // an order received in full closes itself; one with nothing received is cancelled
    const small = await purchasing.createPurchaseOrder(who.pharmacy, { supplier: "Test Pharma Distributors" });
    await purchasing.addOrderLine(who.pharmacy, small.id, { name: "TESTOLOL 50 mg tablet", quantity: 5 }); // another case: it joins the shelf's spelling
    await purchasing.sendPurchaseOrder(who.pharmacy, small.id);
    const line = (await purchasing.purchaseOrder(who.pharmacy, small.id)).lines[0];
    expect((await purchasing.receiveOrderLine(who.pharmacy, line.id, { batchNumber: "T1", expiresOn: next, quantity: 5 })).complete).toBe(true);
    expect((await purchasing.purchaseOrder(who.pharmacy, small.id)).status).toBe("RECEIVED");
    const never = await purchasing.createPurchaseOrder(who.pharmacy, { supplier: "Test Pharma Distributors" });
    await purchasing.closePurchaseOrder(who.pharmacy, never.id, { reason: "Ordered by mistake" });
    expect((await purchasing.purchaseOrder(who.pharmacy, never.id)).status).toBe("CANCELLED");
    expect(await db.stockMovement.count({ where: { stockItem: { name: "Testolol 50 mg tablet" }, reason: "RECEIVED" } })).toBe(5);
    expect(await db.stockItem.count({ where: { name: { equals: "testolol 50 mg tablet", mode: "insensitive" }, NOT: { name: "Testolol 50 mg tablet" } } }), "no second spelling on the shelf").toBe(0);
    expect((await db.stockItem.findUnique({ where: { name_batchNumber: { name: "Testolol 50 mg tablet", batchNumber: "T1" } } }))?.unitPricePaise, "a later receipt with no price keeps the batch's").toBe(400);
    // "%" and "_" in a name are letters, not wildcards: the 5% bags are not filed with the 50% ones, on the shelf or on an order
    for (const [name, batch] of [["Testrose 50% 500 mL", "D50"], ["Testrose 5% 500 mL", "D5"]]) await pharmacy.receiveStock(who.pharmacy, { name, batchNumber: batch, expiresOn: next, quantity: 10 });
    expect((await db.stockItem.findMany({ where: { name: { startsWith: "Testrose" } }, orderBy: { batchNumber: "asc" } })).map((x) => [x.name, x.quantity])).toEqual([["Testrose 5% 500 mL", 10], ["Testrose 50% 500 mL", 10]]);
    const fluids = await purchasing.createPurchaseOrder(who.pharmacy, { supplier: "Test Pharma Distributors" });
    for (const name of ["Testrose 50% 500 mL", "Testrose 5% 500 mL"]) await purchasing.addOrderLine(who.pharmacy, fluids.id, { name, quantity: 10 });
    expect((await purchasing.purchaseOrder(who.pharmacy, fluids.id)).lines.map((l) => [l.name, l.quantity])).toEqual([["Testrose 50% 500 mL", 10], ["Testrose 5% 500 mL", 10]]);
    await purchasing.closePurchaseOrder(who.pharmacy, fluids.id, { reason: "Test order, not needed" });
    await db.stockMovement.deleteMany({ where: { stockItem: { name: { startsWith: "Testrose" } } } });
    await db.stockItem.deleteMany({ where: { name: { startsWith: "Testrose" } } });
    await db.stockMovement.deleteMany({ where: { stockItem: { name: "Testolol 50 mg tablet" } } });
    await db.stockItem.deleteMany({ where: { name: "Testolol 50 mg tablet" } }); // later tests count the shelf
  });

  it("takes a handed-over prescription off the right batch, and never an expired or wrong one", async () => {
    expect((await prescribe(who["dr.rao"], pt.arjun, { drug: "Cetirizine 10 mg tablet", instructions: "1 tablet at night", duration: "10 days" })).ok).toBe(true);
    const order = (await pharmacy.dispenseQueue(who.pharmacy)).find((o) => o.patientId === pt.arjun && o.medicationDisplay.startsWith("Cetirizine"))!;
    expect(order.batches.map((b) => b.batchNumber)).toEqual(["CT-TEST"]);
    const wrong = await db.stockItem.findFirstOrThrow({ where: { name: { startsWith: "Paracetamol" } } });
    await expect(pharmacy.dispense(who.pharmacy, order.id, { quantity: "10 tablets", reviewed: true, stockItemId: wrong.id, units: 10 })).rejects.toEqual(status(400));
    await expect(pharmacy.dispense(who.pharmacy, order.id, { quantity: "10 tablets", reviewed: true, stockItemId: order.batches[0].id, units: 500 })).rejects.toEqual(status(409));
    await db.stockItem.update({ where: { id: order.batches[0].id }, data: { expiresOn: new Date(Date.now() - 86_400_000) } });
    await expect(pharmacy.dispense(who.pharmacy, order.id, { quantity: "10 tablets", reviewed: true, stockItemId: order.batches[0].id, units: 10 })).rejects.toEqual(status(409));
    await db.stockItem.update({ where: { id: order.batches[0].id }, data: { expiresOn: new Date(Date.now() + 86_400_000 * 90) } });
    // Two counters hand the same prescription over at once: one succeeds and the shelf falls by 10, not 20
    const both = await Promise.allSettled([1, 2].map(() => pharmacy.dispense(who.pharmacy, order.id, { quantity: "10 tablets", reviewed: true, stockItemId: order.batches[0].id, units: 10 })));
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await db.stockItem.findUniqueOrThrow({ where: { id: order.batches[0].id } })).quantity).toBe(30);
    const draft = (await billing.createInvoice(who.frontdesk, pt.arjun)).id;
    expect((await billing.getInvoice(who.frontdesk, draft)).suggestions.ready.find((s) => s.sourceRef.startsWith("rx:"))).toMatchObject({ quantity: 10, unitPaise: 150 });
  });

  it("names a restricted record's tests, scans, stays and medicines generally, on the list and on the bill", async () => {
    const desk = who.frontdesk, at = new Date(Date.now() - 86_400_000), day = at.toISOString().slice(0, 10);
    await billing.savePrice(who.admin, { code: "LAB-SYPHILIS-SEROLOGY", name: "Syphilis serology", category: "LAB", price: "640" });
    const order = await db.labOrder.create({ data: { patientId: pt.arjun, tests: ["Syphilis serology", "Rare marker"], status: "RESULTED", orderedByName: "Dr Rao", orderedAt: at } });
    const scan = await db.imagingStudy.create({ data: { patientId: pt.arjun, modality: "MR", bodyPart: "Pelvis", performedAt: at } });
    const bedLine = await db.invoiceLine.findFirstOrThrow({ where: { sourceRef: { startsWith: "bed:" }, invoice: { patientId: pt.arjun } } });
    await db.invoiceLine.update({ where: { id: bedLine.id }, data: { sourceRef: null } }); // the stay is offered again, to see how it is worded
    const inv = await billing.createInvoice(desk, pt.arjun);
    const mine = async () => { const s = (await billing.getInvoice(desk, inv.id)).suggestions; return { ...s, all: [...s.ready, ...s.unpriced].filter((x) => /^(lab|img|bed|rx):/.test(x.sourceRef)) }; };
    try {
      const open = await mine();
      expect(open.general).toBe(false);
      expect(open.all.map((x) => x.description)).toEqual(expect.arrayContaining([`Laboratory: Syphilis serology (${day})`, `Laboratory: Rare marker (${day})`, `Imaging: MR Pelvis (${day})`, expect.stringMatching(/^Medicine: Cetirizine/)]));
      expect(open.ready.find((x) => x.sourceRef === `lab:${order.id}:0`), "a test is handed over by its place in the order").toMatchObject({ unitPaise: 64_000, chargeCode: "LAB-SYPHILIS-SEROLOGY" });

      await db.patient.update({ where: { id: pt.arjun }, data: { restricted: true } });
      const shut = await mine();
      expect(shut.general).toBe(true);
      expect(shut.all.map((x) => x.description.replace(/\d{4}-\d\d-\d\d/g, "D")).sort()).toEqual(["Hospital stay: D to D", "Imaging (D)", "Laboratory test (D)", "Laboratory test (D)", "Medicine (D)"]);
      expect(shut.ready.filter((x) => /^(lab|img|bed):/.test(x.sourceRef)).map((x) => [x.unitPaise, x.chargeCode]).sort(), "the price is still the named one; its code is not shown").toEqual([[180_000, "BED"], [64_000, "LAB"], [30_000, "LAB"], [750_000, "IMG"]].sort());
      // added while restricted: the line says no more than the list did, and the same test is not billed twice
      await billing.addLine(desk, inv.id, {}, `lab:${order.id}:0`);
      await billing.addLine(desk, inv.id, {}, `lab:${order.id}:1`);
      await billing.addLine(desk, inv.id, {}, `img:${scan.id}`);
      for (const x of shut.ready.filter((r) => /^(bed|rx):/.test(r.sourceRef))) await billing.addLine(desk, inv.id, {}, x.sourceRef);
      await expect(billing.addLine(desk, inv.id, {}, `lab:${order.id}:0`)).rejects.toEqual(status(409));
      await expect(billing.addLine(desk, inv.id, {}, `lab:${order.id}:SYPHILIS-SEROLOGY`), "the stored reference is not a way in").rejects.toEqual(status(409));
      const seen = await billing.getInvoice(desk, inv.id);
      expect(seen.lines.map((l) => [l.description.replace(/\d{4}-\d\d-\d\d/g, "D"), l.chargeCode, l.amountPaise]).sort()).toEqual([["Hospital stay: D to D", "BED", bedLine.amountPaise], ["Imaging (D)", "IMG", 750_000], ["Laboratory test (D)", "LAB", 64_000], ["Laboratory test (D)", "LAB", 30_000], ["Medicine (D)", "PHARMACY", 1500]].sort());
      expect(JSON.stringify([seen.lines, seen.suggestions, seen.withdrawn]).replace(/\bc[a-z0-9]{24}\b/g, ""), "nothing the desk is given names the test, the scan, the ward or the medicine").not.toMatch(/syphilis|rare|marker|pelvis|"MR"|IMG-MR|cetirizine|ward/i);
      expect(await db.invoiceLine.count({ where: { sourceRef: `lab:${order.id}:SYPHILIS-SEROLOGY` } }), "what is stored still names the test, so it cannot be billed again").toBe(1);
      // the restriction lifted: nothing is offered a second time, and the lines keep the wording they were given
      await db.patient.update({ where: { id: pt.arjun }, data: { restricted: false } });
      expect((await mine()).all).toEqual([]);
      expect((await billing.getInvoice(desk, inv.id)).lines.every((l) => !/Syphilis|Pelvis|Cetirizine/.test(l.description))).toBe(true);
    } finally {
      // later tests use this patient: what was made here goes and the price is retired, also when a step above fails
      await db.patient.update({ where: { id: pt.arjun }, data: { restricted: false } });
      await db.invoiceLine.deleteMany({ where: { invoiceId: inv.id } });
      await db.invoice.delete({ where: { id: inv.id } });
      await db.invoiceLine.update({ where: { id: bedLine.id }, data: { sourceRef: bedLine.sourceRef } });
      await db.labOrder.delete({ where: { id: order.id } });
      await db.imagingStudy.delete({ where: { id: scan.id } });
      await billing.retirePrice(who.admin, "LAB-SYPHILIS-SEROLOGY");
    }
  });

  it("lists who has services on no invoice, the longest waiting first, and never what they were", async () => {
    const desk = who.frontdesk, row = async () => (await billing.unbilledPatients(desk)).patients.find((r) => r.patient.id === pt.arjun);
    for (const a of [who.admin, who["dr.rao"], who["nurse.priya"], who.pharmacy]) await expect(billing.unbilledPatients(a)).rejects.toEqual(status(403));
    const before = await billing.unbilledPatients(desk), was = before.patients.find((r) => r.patient.id === pt.arjun) ?? { count: 0, paise: 0, unpriced: 0, waiting: 0 };
    const long = new Date(Date.now() - 179 * 86_400_000), far = new Date(Date.now() - 181 * 86_400_000);
    const scan = await db.imagingStudy.create({ data: { patientId: pt.arjun, modality: "MR", bodyPart: "Pelvis", performedAt: long } });
    const other = await db.imagingStudy.create({ data: { patientId: pt.arjun, modality: "OTHER", bodyPart: "Bone density", performedAt: new Date() } });
    const order = await db.labOrder.create({ data: { patientId: pt.arjun, tests: ["Rare marker"], status: "RESULTED", orderedByName: "Dr Rao", orderedAt: new Date() } });
    const old = await db.imagingStudy.create({ data: { patientId: pt.arjun, modality: "CT", bodyPart: "Chest", performedAt: far } }); // over six months ago: not listed
    const inv = await billing.createInvoice(desk, pt.arjun);
    try {
      const all = await billing.unbilledPatients(desk), mine = all.patients[0];
      expect(mine.patient.id, "the longest waiting is first").toBe(pt.arjun);
      expect(mine).toMatchObject({ count: was.count + 3, paise: was.paise + 750_000 + 150_000 + 30_000, unpriced: was.unpriced, oldest: long, draft: { id: inv.id }, patient: { mrn: expect.any(String), lastName: expect.any(String) } });
      expect(all.total).toBe(before.total + ("patient" in was ? 0 : 1));
      // the list in parts: further down it starts after the first, and past its end it is empty
      const rest = await billing.unbilledPatients(desk, "1");
      expect([rest.from, rest.total, rest.patients.length, rest.patients.some((r) => r.patient.id === pt.arjun)]).toEqual([1, all.total, all.total - 1, false]);
      expect((await billing.unbilledPatients(desk, "9999")).patients).toEqual([]);
      expect((await billing.unbilledPatients(desk, "-5")).from, "a made-up place starts at the top").toBe(0);
      expect((await db.auditEvent.findFirstOrThrow({ where: { action: "billing.unbilled.view" }, orderBy: { seq: "desc" } })).outcomeDescription, "the audit trail says how much of the list was read, and names nobody").toMatch(/^\d+ of \d+ patients, from 1$/);
      // one patient's invoices, to look at before a service is charged again
      const theirs = await billing.listInvoices(desk, undefined, pt.arjun);
      expect([theirs.of?.id, theirs.invoices.some((i) => i.id === inv.id), theirs.invoices.every((i) => i.patientId === pt.arjun)]).toEqual([pt.arjun, true, true]);
      expect((await billing.listInvoices(desk)).of).toBeNull();
      await expect(billing.listInvoices(desk, undefined, "nobody")).rejects.toEqual(status(404));
      // a stay counts from the day the patient left: one that began over six months ago and ended lately is still owed
      const bedLine = await db.invoiceLine.findFirstOrThrow({ where: { sourceRef: { startsWith: "bed:" }, invoice: { patientId: pt.arjun } } }), stayId = bedLine.sourceRef!.slice(4);
      const stay = await db.admission.findUniqueOrThrow({ where: { id: stayId } });
      await db.invoiceLine.update({ where: { id: bedLine.id }, data: { sourceRef: null } });
      await db.admission.update({ where: { id: stayId }, data: { admittedAt: far } });
      try { expect((await row())!.count, "the stay is counted").toBe(was.count + 4); }
      finally { await db.admission.update({ where: { id: stayId }, data: { admittedAt: stay.admittedAt } }); await db.invoiceLine.update({ where: { id: bedLine.id }, data: { sourceRef: bedLine.sourceRef } }); }
      expect((await row())!.count).toBe(was.count + 3);
      expect(JSON.stringify(all), "who and how much, never what").not.toMatch(/pelvis|bone density|rare marker|cetirizine|"MR"|restricted/i);
      // a service with no price is counted apart, and adds nothing to the amount
      await billing.retirePrice(who.admin, "IMG");
      expect(await row()).toMatchObject({ count: was.count + 3, paise: was.paise + 750_000 + 30_000, unpriced: was.unpriced + 1 });
      await billing.savePrice(who.admin, { code: "IMG", name: "Imaging study", category: "IMAGING", price: "1500" });
      // a restricted record is on the list like any other: the list gives out no wording
      await db.patient.update({ where: { id: pt.arjun }, data: { restricted: true } });
      expect(await row()).toMatchObject({ count: was.count + 3, paise: was.paise + 930_000 });
      await db.patient.update({ where: { id: pt.arjun }, data: { restricted: false } });
      // once on a bill it leaves the count, also while that bill is a draft
      await billing.addLine(desk, inv.id, {}, `img:${scan.id}`);
      expect(await row()).toMatchObject({ count: was.count + 2, paise: was.paise + 180_000 });
      expect((await row())!.oldest > long).toBe(true);
      // the amount is the price times how many: ten tablets handed over, not one
      const tablets = (await billing.getInvoice(desk, inv.id)).suggestions.ready.find((x) => x.sourceRef.startsWith("rx:"))!;
      expect([tablets.quantity, tablets.unitPaise]).toEqual([10, 150]);
      await billing.addLine(desk, inv.id, {}, tablets.sourceRef);
      expect(await row() ?? { count: 0, paise: 0 }).toMatchObject({ count: was.count + 1, paise: was.paise + 180_000 - 1500 });
      // an archived patient is not listed
      await db.patient.update({ where: { id: pt.arjun }, data: { deletedAt: new Date() } });
      expect(await row()).toBeUndefined();
    } finally {
      await db.patient.update({ where: { id: pt.arjun }, data: { deletedAt: null, restricted: false } });
      await billing.savePrice(who.admin, { code: "IMG", name: "Imaging study", category: "IMAGING", price: "1500" });
      await db.invoiceLine.deleteMany({ where: { invoiceId: inv.id } });
      await db.invoice.delete({ where: { id: inv.id } });
      await db.labOrder.delete({ where: { id: order.id } });
      await db.imagingStudy.deleteMany({ where: { id: { in: [scan.id, other.id, old.id] } } });
    }
  });

  it("marks a service as not to be billed with a reason, takes it off both lists, and puts it back", async () => {
    const desk = who.frontdesk, row = async () => (await billing.unbilledPatients(desk)).patients.find((r) => r.patient.id === pt.arjun);
    const order = await db.labOrder.create({ data: { patientId: pt.arjun, tests: ["Rare marker"], status: "RESULTED", orderedByName: "Dr Rao", orderedAt: new Date() } });
    const scan = await db.imagingStudy.create({ data: { patientId: pt.arjun, modality: "OTHER", bodyPart: "Bone density", performedAt: new Date() } });
    const inv = await billing.createInvoice(desk, pt.arjun), paid = await billing.createInvoice(desk, pt.arjun);
    const offer = async () => (await billing.getInvoice(desk, inv.id)).suggestions, lab = `lab:${order.id}:0`, img = `img:${scan.id}`, why = "The clinic repeats this at its own cost";
    const last = async (action: string) => db.auditEvent.findFirstOrThrow({ where: { action }, orderBy: { seq: "desc" } }), number = `INV-${String(inv.seq).padStart(6, "0")}`;
    const theirs = await db.labOrder.create({ data: { patientId: pt.lakshmi, tests: ["Rare marker"], status: "RESULTED", orderedByName: "Dr Rao", orderedAt: new Date() } });
    try {
      const was = (await row())!, test = (await offer()).ready.find((s) => s.sourceRef === lab)!;
      expect(test.unitPaise).toBe(30_000);
      // the billing desk only, with a reason, and only what a draft bill offers
      for (const a of [who.admin, who["dr.rao"], who["nurse.priya"], who.pharmacy]) await expect(billing.waiveService(a, inv.id, lab, { reason: why })).rejects.toEqual(status(403));
      await expect(billing.waiveService(desk, inv.id, lab, { reason: " no " })).rejects.toThrow(/why it is not to be billed/);
      await expect(billing.waiveService(desk, inv.id, "lab:nothing:0", { reason: why })).rejects.toEqual(status(409));
      await expect(billing.waiveService(desk, inv.id, `lab:${order.id}:RARE-MARKER`, { reason: why }), "only the reference the page was handed").rejects.toEqual(status(409));
      await expect(billing.waiveService(desk, inv.id, `lab:${theirs.id}:0`, { reason: why }), "another patient's test, from this patient's bill").rejects.toEqual(status(409));
      // a made-up request whose id is not text is refused before anything is saved: it could otherwise save a mark and fail its audit entry
      const odd = { name: "ZodError" }, voided = await db.invoice.count({ where: { status: "VOID" } }), drafts = await db.invoice.count({ where: { status: "DRAFT" } });
      await expect(billing.waiveService(desk, { equals: inv.id } as never, lab, { reason: why })).rejects.toMatchObject(odd);
      await expect(billing.waiveService(desk, inv.id, { equals: lab } as never, { reason: why })).rejects.toMatchObject(odd);
      // the same for what was there before: "every invoice" is not an invoice to cancel, issue, open, add to or take a payment for
      await expect(billing.voidInvoice(desk, { not: "" } as never, { reason: "Cancelled by a made-up request" })).rejects.toMatchObject(odd);
      await expect(billing.issueInvoice(desk, { not: "" } as never)).rejects.toMatchObject(odd);
      for (const f of [billing.getInvoice, billing.createInvoice, billing.removeLine]) await expect(f(desk, { not: "" } as never)).rejects.toMatchObject(odd);
      for (const f of [billing.recordPayment, billing.creditInvoice, billing.refundInvoice]) await expect(f(desk, { not: "" } as never, { amount: "1", method: "CASH", reason: "A made-up request" })).rejects.toMatchObject(odd);
      await expect(billing.addLine(desk, { not: "" } as never, { description: "Dressing", price: "50" })).rejects.toMatchObject(odd);
      await expect(billing.addLine(desk, inv.id, {}, { not: "" } as never)).rejects.toMatchObject(odd);
      await expect(billing.retirePrice(who.admin, { not: "" } as never)).rejects.toMatchObject(odd);
      expect([await db.invoice.count({ where: { status: "VOID" } }), await db.invoice.count({ where: { status: "DRAFT" } }), await db.chargeItem.count({ where: { code: "LAB", isActive: true } })], "nothing was cancelled, issued or retired").toEqual([voided, drafts, 1]);
      // an archived patient's bill is not a place to mark from
      await db.patient.update({ where: { id: pt.arjun }, data: { deletedAt: new Date() } });
      await expect(billing.waiveService(desk, inv.id, lab, { reason: why })).rejects.toEqual(status(409));
      await db.patient.update({ where: { id: pt.arjun }, data: { deletedAt: null } });
      expect(await db.billingWaiver.count({ where: { patientId: pt.arjun } })).toBe(0);

      await billing.waiveService(desk, inv.id, lab, { reason: `  ${why} ` });
      const mark = await db.billingWaiver.findFirstOrThrow({ where: { patientId: pt.arjun } });
      expect([mark.sourceRef, mark.reason, mark.byName], "kept under the reference a line would carry").toEqual([`lab:${order.id}:RARE-MARKER`, why, desk.name]);
      let now = await offer();
      expect(now.ready.some((s) => s.sourceRef === lab)).toBe(false);
      expect(now.waived).toEqual([{ id: mark.id, reason: why, byName: desk.name, createdAt: mark.createdAt, description: test.description, quantity: 1 }]);
      expect(await row(), "off the list of patients not yet billed").toMatchObject({ count: was.count - 1, paise: was.paise - 30_000 });
      const ev = await last("billing.service.waive");
      expect([ev.outcomeDescription, ev.patientId, ev.resourceType, ev.resourceId], "the bill, what it would have cost and why, not what it was").toEqual([`${number}: ₹300.00 not billed: ${why}`, pt.arjun, "BillingWaiver", mark.id]);
      expect(await db.auditEvent.count({ where: { action: "billing.service.waive", resourceId: mark.id } }), "one audit entry for the one mark").toBe(1);
      // the list of everything marked: who, how much, why and who decided, never what
      const { marked } = await billing.unbilledPatients(desk), mine = marked.recent.filter((m) => m.patient.id === pt.arjun);
      expect(mine).toEqual([expect.objectContaining({ id: mark.id, paise: 30_000, reason: why, byName: desk.name, patient: expect.objectContaining({ mrn: expect.any(String) }) })]);
      expect([marked.count >= 1, marked.paise >= 30_000, marked.recent[0].id]).toEqual([true, true, mark.id]);
      expect(JSON.stringify(marked)).not.toMatch(/rare|marker|lab:|sourceRef|description/i);
      await expect(billing.unwaiveService(desk, { not: "" } as never), "a made-up request does not take every mark back").rejects.toMatchObject({ name: "ZodError" });
      expect(await db.billingWaiver.count({ where: { id: mark.id } })).toBe(1);
      // not twice, and not onto a bill while it is marked
      await expect(billing.waiveService(desk, inv.id, lab, { reason: why })).rejects.toEqual(status(409));
      await expect(billing.addLine(desk, inv.id, {}, lab)).rejects.toEqual(status(409));
      await expect(billing.addLine(desk, inv.id, {}, `lab:${order.id}:RARE-MARKER`)).rejects.toEqual(status(409));

      // a restricted record: the marked service is worded as generally as the offered ones
      await db.patient.update({ where: { id: pt.arjun }, data: { restricted: true } });
      expect((await offer()).waived[0].description).toMatch(/^Laboratory test \(/);
      expect(JSON.stringify((await offer()).waived)).not.toMatch(/rare|marker/i);
      await db.patient.update({ where: { id: pt.arjun }, data: { restricted: false } });

      // a service with no price can be marked too, and the audit trail says there was none
      await billing.retirePrice(who.admin, "IMG");
      expect((await offer()).unpriced.some((s) => s.sourceRef === img)).toBe(true);
      await billing.waiveService(desk, inv.id, img, { reason: "Done as a favour to a colleague" });
      expect((await last("billing.service.waive")).outcomeDescription).toBe(`${number}: no price set not billed: Done as a favour to a colleague`);
      expect((await billing.unbilledPatients(desk)).marked.recent[0], "one with no price adds nothing to the amount").toMatchObject({ paise: 0, reason: "Done as a favour to a colleague" });
      await billing.savePrice(who.admin, { code: "IMG", name: "Imaging study", category: "IMAGING", price: "1500" });
      expect((await row())?.count ?? 0).toBe(was.count - 2);

      // taken back by the desk, once: it is offered again
      for (const a of [who.admin, who["dr.rao"], who["nurse.priya"], who.pharmacy]) await expect(billing.unwaiveService(a, mark.id)).rejects.toEqual(status(403));
      await billing.unwaiveService(desk, mark.id);
      await expect(billing.unwaiveService(desk, mark.id)).rejects.toEqual(status(409));
      await expect(billing.unwaiveService(desk, "nothing")).rejects.toEqual(status(409));
      now = await offer();
      expect([now.ready.some((s) => s.sourceRef === lab), now.waived.length]).toEqual([true, 1]);
      expect(await row()).toMatchObject({ count: was.count - 1, paise: was.paise - 150_000 });
      const back = await last("billing.service.unwaive");
      expect([back.outcomeDescription, back.patientId, back.resourceType, back.resourceId], "the same record as the entry that marked it").toEqual([`to be billed after all; the reason had been: ${why}`, pt.arjun, "BillingWaiver", mark.id]);

      // two desks at the same instant, one adding the service to the bill and one marking it: one of them is refused, and it is never both
      for (let n = 0; n < 6; n++) {
        const done = await Promise.allSettled([billing.addLine(desk, inv.id, {}, lab), billing.waiveService(desk, inv.id, lab, { reason: why })]);
        const stored = `lab:${order.id}:RARE-MARKER`, line = await db.invoiceLine.findUnique({ where: { sourceRef: stored } }), both = await db.billingWaiver.findUnique({ where: { sourceRef: stored } });
        expect([done.filter((d) => d.status === "fulfilled").length, !!line, !!both].join(), `round ${n}`).toMatch(/^1,(true,false|false,true)$/);
        if (line) await billing.removeLine(desk, line.id);
        if (both) await billing.unwaiveService(desk, both.id);
      }
      // on a bill, a service cannot be marked; and only a draft bill is a place to mark from
      await billing.addLine(desk, inv.id, {}, lab);
      await expect(billing.waiveService(desk, inv.id, lab, { reason: why })).rejects.toEqual(status(409));
      await billing.addLine(desk, paid.id, { description: "Dressing", price: "50" });
      await billing.issueInvoice(desk, paid.id);
      await billing.unwaiveService(desk, (await offer()).waived[0].id);
      await expect(billing.waiveService(desk, paid.id, img, { reason: why })).rejects.toEqual(status(409));
      expect(await db.billingWaiver.count({ where: { patientId: pt.arjun } })).toBe(0);
    } finally {
      await db.patient.update({ where: { id: pt.arjun }, data: { restricted: false, deletedAt: null } });
      await billing.savePrice(who.admin, { code: "IMG", name: "Imaging study", category: "IMAGING", price: "1500" });
      await db.billingWaiver.deleteMany({ where: { patientId: pt.arjun } });
      await db.invoiceLine.deleteMany({ where: { invoiceId: { in: [inv.id, paid.id] } } });
      await db.invoice.deleteMany({ where: { id: { in: [inv.id, paid.id] } } });
      await db.labOrder.deleteMany({ where: { id: { in: [order.id, theirs.id] } } });
      await db.imagingStudy.delete({ where: { id: scan.id } });
    }
  });
});

describe("a made-up id", () => {
  it("is refused by the functions in which it would have meant every record", async () => {
    const tally = async () => [await db.bed.count({ where: { status: "AVAILABLE" } }), await db.patient.count({ where: { restricted: true } }), await db.patient.count({ where: { primaryPhysicianId: null } }), await db.admission.groupBy({ by: ["status"], _count: true, orderBy: { status: "asc" } }), await db.purchaseOrder.count({ where: { status: "DRAFT" } }), await db.imagingStudy.count({ where: { status: "AWAITING_REPORT" } })];
    const before = await tally(), odd = { name: "ZodError" }, nurse = who["nurse.priya"], doctor = who["dr.rao"];
    // every record, this one by another route, and none named at all (which the database would also read as every record)
    for (const id of [{ not: "" }, { equals: pt.arjun }, undefined] as never[]) {
      await expect(ward.setBedStatus(nurse, id, "OUT_OF_SERVICE")).rejects.toMatchObject(odd);
      await expect(ward.withdrawStay(nurse, id, { reason: "Entered for the wrong patient" })).rejects.toMatchObject(odd);
      await expect(setRestricted(doctor, id, true)).rejects.toMatchObject(odd);
      await expect(setOwnPhysician(who.frontdesk, id, { practitionerId: "" })).rejects.toMatchObject(odd);
      await expect(sendPurchaseOrder(who.pharmacy, id)).rejects.toMatchObject(odd);
      await expect(saveImagingReport(doctor, id, { findings: "Normal study.", impression: "Normal." }, true)).rejects.toMatchObject(odd);
    }
    await expect(setRestricted(doctor, pt.arjun, { set: true } as never), "a switch is true or false").rejects.toMatchObject(odd);
    await expect(saveImagingReport(doctor, "nothing", { findings: "Normal study.", impression: "Normal." }, "yes" as never)).rejects.toMatchObject(odd);
    expect(await tally(), "nothing changed").toEqual(before);
  });

  it("is refused by the other functions too, before any record is looked up", async () => {
    const appts = await import("@/server/appointments"), nursing = await import("@/server/nursing"), ai = await import("@/server/ai"), admin = await import("@/server/admin");
    const nurse = who["nurse.priya"], doctor = who["dr.rao"], patient = { ...who["asha.verma"], patientId: pt.arjun }, said = /not understood/;
    const tally = async () => [await db.admission.groupBy({ by: ["status"], _count: true, orderBy: { status: "asc" } }), await db.appointment.groupBy({ by: ["status"], _count: true, orderBy: { status: "asc" } }), await db.user.count({ where: { isActive: true } }), await db.dispense.count(), await db.clinicalNote.count()];
    const before = await tally();
    for (const id of [{ not: "" }, { equals: pt.arjun }, undefined, ["a"], 7] as never[]) {
      await expect(ward.discharge(doctor, id, {}), "discharge").rejects.toThrow(said);
      await expect(ward.setAttending(doctor, id, {}), "attending").rejects.toThrow(said);
      await expect(ward.getStay(nurse, id), "stay").rejects.toThrow(said);
      await expect(ward.removeFromRoster(who.admin, id, "x"), "roster ward").rejects.toThrow(said);
      await expect(ward.removeFromRoster(who.admin, "x", id), "roster entry").rejects.toThrow(said);
      await expect(nursing.recordFluid(nurse, id, {}), "fluid").rejects.toThrow(said);
      await expect(nursing.recordDose(nurse, "x", id, {}), "dose").rejects.toThrow(said);
      await expect(appts.setAppointmentStatus(who.frontdesk, id, {}), "visit status").rejects.toThrow(said);
      await expect(appts.cancelOwnAppointment(patient, id), "own visit").rejects.toThrow(said);
      await expect(ai.rateDraft(doctor, id, {}), "draft").rejects.toThrow(said);
      await expect(admin.setUserActive(who.admin, id, false), "account").rejects.toThrow(said);
      await expect(pharmacy.dispense(who.pharmacy, id, {}), "hand-over").rejects.toThrow(said);
      await expect(loadChart(doctor, id), "chart").rejects.toThrow(said);
      await expect(saveNote(doctor, id, {}, false), "note").rejects.toThrow(said);
    }
    for (const sign of ["yes", 1, { set: true }, undefined] as never[]) {
      await expect(saveNote(doctor, pt.arjun, {}, sign), "a word in a switch's place would have signed the note").rejects.toThrow(said);
      await expect(admin.setUserActive(who.admin, "x", sign), "account switch").rejects.toThrow(said);
    }
    expect(await tally(), "nothing changed").toEqual(before);
  });
});

describe("appointment reminders", () => {
  it("counts tomorrow's calls, records each attempt, stops once the patient was reached, and never calls one who asked not to be", async () => {
    const appts = await import("@/server/appointments");
    const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString("en-CA");
    const [dr] = await appts.listPractitioners(who.frontdesk);
    const book = (time: string) => appts.bookAppointment(who.frontdesk, { patientId: pt.arjun, practitionerId: dr.id, date: tomorrow, time, reason: "Review" });
    const due = async () => (await appts.remindersDue(who.frontdesk)).count, before = await due();
    const a = await book("03:10");
    expect(await appts.remindersDue(who.frontdesk)).toEqual({ day: tomorrow, count: before + 1 });
    for (const actor of [who.admin, who.pharmacy, who["asha.verma"]]) await expect(appts.recordReminder(actor, a.id, { outcome: "REACHED" })).rejects.toEqual(status(403));
    await expect(appts.recordReminder(who.frontdesk, a.id, { outcome: "TEXTED" })).rejects.toThrow();
    await appts.recordReminder(who.frontdesk, a.id, { outcome: "NO_ANSWER" });
    expect(await due(), "no answer: still to be called").toBe(before + 1);
    await appts.recordReminder(who.frontdesk, a.id, { outcome: "REACHED", note: "Will come with his mother" });
    expect(await due()).toBe(before);
    await expect(appts.recordReminder(who.frontdesk, a.id, { outcome: "REACHED" }), "already reminded").rejects.toEqual(status(409));
    expect((await appts.listAppointments(who.frontdesk, tomorrow)).find((x) => x.id === a.id)!.reminders.map((r) => r.outcome)).toEqual(["NO_ANSWER", "REACHED"]);
    const logged = await db.auditEvent.findMany({ where: { action: "appointment.reminder", resourceId: a.id } });
    expect(logged.map((e) => e.outcomeDescription).sort(), "the outcome, not the note, is on the audit log").toEqual(["no answer", "reached"]);
    // two desks record the same call at the same moment: one record
    const twice = await book("05:10");
    const both = await Promise.allSettled([1, 2].map(() => appts.recordReminder(who.frontdesk, twice.id, { outcome: "REACHED" })));
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    // a patient with no number on the record is not counted as a call to make
    const none = await book("05:40"), phones = await db.patientTelecom.findMany({ where: { patientId: pt.arjun, system: "PHONE" } });
    expect(await due()).toBe(before + 1);
    await db.patientTelecom.updateMany({ where: { id: { in: phones.map((p) => p.id) } }, data: { system: "EMAIL" } });
    expect(await due(), "nobody to telephone").toBe(before);
    await db.patientTelecom.updateMany({ where: { id: { in: phones.map((p) => p.id) } }, data: { system: "PHONE" } });
    await db.appointment.deleteMany({ where: { id: { in: [twice.id, none.id] } } });
    // a cancelled appointment gets no reminder, and one that has started gets none
    const b = await book("03:40");
    await appts.setAppointmentStatus(who.frontdesk, b.id, "CANCELLED");
    await expect(appts.recordReminder(who.frontdesk, b.id, { outcome: "REACHED" })).rejects.toEqual(status(409));
    const c = await book("04:10");
    await db.appointment.update({ where: { id: c.id }, data: { start: new Date(Date.now() - 60_000) } });
    await expect(appts.recordReminder(who.frontdesk, c.id, { outcome: "REACHED" })).rejects.toEqual(status(409));
    // a patient who asked not to be telephoned is not on the list and cannot be recorded as called
    const d = await book("04:40");
    expect(await due()).toBe(before + 1);
    await db.patient.update({ where: { id: pt.arjun }, data: { noReminders: true } });
    expect(await due()).toBe(before);
    await expect(appts.recordReminder(who.frontdesk, d.id, { outcome: "REACHED" })).rejects.toThrow(/asked not to be telephoned/);
    await db.patient.update({ where: { id: pt.arjun }, data: { noReminders: false } });
    await db.appointment.deleteMany({ where: { id: { in: [a.id, b.id, c.id, d.id] } } });
  });
});

describe("supplier invoices and credits", () => {
  const today = new Date().toISOString().slice(0, 10), next = new Date(Date.now() + 300 * 86_400_000).toISOString();
  const sentOrder = async (supplier: string, line: { name: string; quantity: number; unitPrice?: string }, received: number) => {
    const purchasing = await import("@/server/purchasing");
    const order = await purchasing.createPurchaseOrder(who.pharmacy, { supplier });
    await purchasing.addOrderLine(who.pharmacy, order.id, line);
    await purchasing.sendPurchaseOrder(who.pharmacy, order.id);
    const [l] = (await purchasing.purchaseOrder(who.pharmacy, order.id)).lines;
    if (received) await purchasing.receiveOrderLine(who.pharmacy, l.id, { batchNumber: `B-${order.seq}`, expiresOn: next, quantity: received });
    return order.id;
  };

  it("an invoice is matched to what arrived, cannot be entered twice, and is paid once; a bill for more than arrived needs a reason", async () => {
    const purchasing = await import("@/server/purchasing"), { invoiceMatch } = await import("@/lib/money");
    const before = await purchasing.supplierAccount(who.pharmacy);
    const draft = await purchasing.createPurchaseOrder(who.pharmacy, { supplier: "Ledger Pharma" });
    await expect(purchasing.recordSupplierInvoice(who.pharmacy, draft.id, { number: "LP-1", invoiceDate: today, amount: "10" }), "not before the order is sent").rejects.toEqual(status(409));
    const o1 = await sentOrder("Ledger Pharma", { name: "Billotol 10 mg tablet", quantity: 10, unitPrice: "20" }, 6); // 6 of 10 arrived: 120.00 expected
    for (const actor of [who.frontdesk, who.admin, who["dr.rao"]]) {
      await expect(purchasing.recordSupplierInvoice(actor, o1, { number: "LP-100", invoiceDate: today, amount: "120" })).rejects.toEqual(status(403));
      await expect(purchasing.supplierAccount(actor)).rejects.toEqual(status(403));
    }
    await expect(purchasing.recordSupplierInvoice(who.pharmacy, o1, { number: "LP-100", invoiceDate: today, amount: "about 120" })).rejects.toThrow(/invoice total/);
    await expect(purchasing.recordSupplierInvoice(who.pharmacy, o1, { number: "LP-100", invoiceDate: "2099-01-01", amount: "120" })).rejects.toThrow(/future/);
    const inv = await purchasing.recordSupplierInvoice(who.pharmacy, o1, { number: "LP-100", invoiceDate: today, amount: "120" });
    await expect(purchasing.recordSupplierInvoice(who.pharmacy, o1, { number: "lp-100", invoiceDate: today, amount: "120" }), "the same number in other letters").rejects.toEqual(status(409));
    const o2 = await sentOrder("LEDGER PHARMA", { name: "Billotol 10 mg tablet", quantity: 5, unitPrice: "20" }, 0);
    await expect(purchasing.recordSupplierInvoice(who.pharmacy, o2, { number: "LP-100", invoiceDate: today, amount: "100" }), "the same supplier's invoice on another order").rejects.toEqual(status(409));
    await purchasing.recordSupplierInvoice(who.pharmacy, o2, { number: "LP_100", invoiceDate: today, amount: "1" }); // "_" is a letter here, not a wildcard
    const other = await sentOrder("Other Traders", { name: "Billotol 10 mg tablet", quantity: 5, unitPrice: "20" }, 0);
    await purchasing.recordSupplierInvoice(who.pharmacy, other, { number: "LP-100", invoiceDate: today, amount: "1" }); // another supplier may use the same number
    let o = await purchasing.purchaseOrder(who.pharmacy, o1);
    expect(invoiceMatch(o.lines, o.invoices)).toEqual({ expected: 12_000, billed: 12_000, difference: 0, unpriced: 0 });
    expect(await purchasing.supplierAccount(who.pharmacy)).toMatchObject({ unpaidCount: before.unpaidCount + 3, unpaidPaise: before.unpaidPaise + 12_200 });

    await expect(purchasing.paySupplierInvoice(who["dr.rao"], inv.id, { paidOn: today, reference: "UTR-1" })).rejects.toEqual(status(403));
    await expect(purchasing.paySupplierInvoice(who.pharmacy, inv.id, { paidOn: today, reference: "" })).rejects.toThrow(/payment reference/);
    const both = await Promise.allSettled([1, 2].map((n) => purchasing.paySupplierInvoice(who.pharmacy, inv.id, { paidOn: today, reference: `UTR-${n}` })));
    expect(both.filter((x) => x.status === "fulfilled"), "two people paying at once: one payment").toHaveLength(1);
    await expect(purchasing.paySupplierInvoice(who.pharmacy, inv.id, { paidOn: today, reference: "UTR-3" })).rejects.toEqual(status(409));

    // a second invoice takes the order past what arrived: paying it needs a note
    const extra = await purchasing.recordSupplierInvoice(who.pharmacy, o1, { number: "LP-101", invoiceDate: today, amount: "50" });
    await expect(purchasing.paySupplierInvoice(who.pharmacy, extra.id, { paidOn: today, reference: "UTR-4" })).rejects.toThrow(/₹50.00 more than what arrived/);
    await purchasing.paySupplierInvoice(who.pharmacy, extra.id, { paidOn: today, reference: "UTR-4", note: "Advance for the four still to come" });
    o = await purchasing.purchaseOrder(who.pharmacy, o1);
    expect(o.invoices.map((x) => [x.number, !!x.paidOn, x.paidNote])).toEqual([["LP-100", true, null], ["LP-101", true, "Advance for the four still to come"]]);
    const logged = (await db.auditEvent.findMany({ where: { resourceId: o1, action: { startsWith: "purchase.invoice" } }, orderBy: { id: "asc" } })).map((e) => `${e.action} ${e.outcomeDescription}`);
    expect(logged.filter((l) => l.startsWith("purchase.invoice "))).toHaveLength(2);
    expect(logged.some((l) => /purchase\.invoice\.pay LP-101: ₹50\.00, UTR-4; paid although it did not match/.test(l))).toBe(true);

    // a line that arrived with no cost on the order cannot be checked: the same rule
    const blind = await sentOrder("Ledger Pharma", { name: "Nocostamol 5 mg tablet", quantity: 3 }, 1);
    const b = await purchasing.recordSupplierInvoice(who.pharmacy, blind, { number: "LP-200", invoiceDate: today, amount: "9" });
    await expect(purchasing.paySupplierInvoice(who.pharmacy, b.id, { paidOn: today, reference: "UTR-5" })).rejects.toThrow(/no cost on the order/);
  });

  it("the same invoice cannot get in twice by timing, spacing or odd characters; a mistyped one is removed before it is paid", async () => {
    const purchasing = await import("@/server/purchasing");
    const a = await sentOrder("Race Traders", { name: "Racetamol 5 mg tablet", quantity: 10, unitPrice: "1" }, 10);
    const b = await sentOrder("Race  Traders ", { name: "Racetamol 5 mg tablet", quantity: 10, unitPrice: "1" }, 10); // the same supplier, typed with other spacing
    const inv = (id: string, number: string) => purchasing.recordSupplierInvoice(who.pharmacy, id, { number, invoiceDate: today, amount: "10" });
    const one = await Promise.allSettled([inv(a, "RT-1"), inv(a, "rt-1"), inv(b, "RT-1"), inv(b, " rt-1 ")]);
    expect(one.filter((x) => x.status === "fulfilled"), "four people at the same moment, two orders: one invoice").toHaveLength(1);
    for (const x of one.filter((x) => x.status === "rejected")) expect((x as PromiseRejectedResult).reason).toEqual(status(409));
    // an odd space from a pasted name or number (a non-breaking space) is still a space
    const n = await sentOrder("Race\u00a0Traders", { name: "Racetamol 5 mg tablet", quantity: 10, unitPrice: "1" }, 10);
    await expect(inv(n, "RT-1")).rejects.toEqual(status(409));
    await inv(n, "RT 77");
    await expect(inv(b, "rt\u00a0 77")).rejects.toEqual(status(409));
    await inv(a, "RT\\12%"); // a backslash and a percent sign are ordinary letters
    await expect(inv(b, "rt\\12%")).rejects.toEqual(status(409));
    await inv(b, "RT\\129"); // and are not patterns that match something else
    await expect(purchasing.recordSupplierInvoice(who.pharmacy, a, { number: "RT-BIG", invoiceDate: today, amount: "99999999.99" })).rejects.toThrow(/too large/);

    // a typo: 12500 entered for 125. It is removed with a reason, and the number can be entered again.
    const wrong = await purchasing.recordSupplierInvoice(who.pharmacy, a, { number: "RT-2", invoiceDate: today, amount: "12500" });
    expect((await purchasing.purchaseOrders(who.pharmacy)).orders.find((o) => o.id === a)!.invoices.length, "the list shows what is still to pay").toBeGreaterThan(0);
    await expect(purchasing.removeSupplierInvoice(who["dr.rao"], wrong.id, { reason: "Typed wrongly" })).rejects.toEqual(status(403));
    await expect(purchasing.removeSupplierInvoice(who.pharmacy, wrong.id, { reason: "x" })).rejects.toThrow(/why/);
    await purchasing.removeSupplierInvoice(who.pharmacy, wrong.id, { reason: "Typed 12500 for 125" });
    await expect(purchasing.removeSupplierInvoice(who.pharmacy, wrong.id, { reason: "Typed wrongly" })).rejects.toEqual(status(404));
    expect((await db.auditEvent.findMany({ where: { action: "purchase.invoice.remove", resourceId: a } })).map((e) => e.outcomeDescription), "the log says which invoice went").toEqual(["RT-2: ₹12,500.00 removed: Typed 12500 for 125"]);
    const right = await purchasing.recordSupplierInvoice(who.pharmacy, a, { number: "RT-2", invoiceDate: today, amount: "125" });
    // removing and paying at the same moment: exactly one happens, and a paid invoice stays
    const both = await Promise.allSettled([purchasing.paySupplierInvoice(who.pharmacy, right.id, { paidOn: today, reference: "UTR-R1", note: "More than arrived: advance" }), purchasing.removeSupplierInvoice(who.pharmacy, right.id, { reason: "Entered twice" })]);
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect([404, 409], "the one that lost is told plainly, not with a crash").toContain((both.find((x) => x.status === "rejected") as PromiseRejectedResult).reason.status);
    const gone = await purchasing.recordSupplierInvoice(who.pharmacy, b, { number: "RT-4", invoiceDate: today, amount: "1" });
    const twice = await Promise.allSettled([1, 2].map(() => purchasing.removeSupplierInvoice(who.pharmacy, gone.id, { reason: "Entered twice" })));
    expect(twice.map((x) => (x.status === "rejected" ? x.reason.status : 200)).sort(), "two people removing it: the second is told it is gone, not that it is paid").toEqual([200, 404]);
    const paid = await purchasing.recordSupplierInvoice(who.pharmacy, b, { number: "RT-3", invoiceDate: today, amount: "1" });
    await purchasing.paySupplierInvoice(who.pharmacy, paid.id, { paidOn: today, reference: "UTR-R2", note: "Part of the order" });
    await expect(purchasing.removeSupplierInvoice(who.pharmacy, paid.id, { reason: "Entered twice" }), "a paid invoice is not removed").rejects.toEqual(status(409));
    // an invoice stays on an order that is closed afterwards, and no new one is added to a cancelled order
    const c = await sentOrder("Race Traders", { name: "Racetamol 5 mg tablet", quantity: 10, unitPrice: "1" }, 0);
    await inv(c, "RT-9");
    await purchasing.closePurchaseOrder(who.pharmacy, c, { reason: "Supplier closed down" });
    const closed = await purchasing.purchaseOrder(who.pharmacy, c);
    expect([closed.status, closed.invoices.map((x) => x.number)]).toEqual(["CANCELLED", ["RT-9"]]);
    await expect(inv(c, "RT-10")).rejects.toEqual(status(409));
  });

  it("a return waits for the supplier's credit note, which is recorded once", async () => {
    const purchasing = await import("@/server/purchasing"), pharmacy = await import("@/server/pharmacy");
    const [ret] = await pharmacy.supplierReturns(who.pharmacy), before = await purchasing.supplierAccount(who.pharmacy);
    expect(ret.credit).toBeNull();
    const delivered = await db.stockMovement.findFirstOrThrow({ where: { reason: "RECEIVED" } });
    await expect(purchasing.recordSupplierCredit(who.pharmacy, delivered.id, { number: "CN-9", amount: "12.50", receivedOn: today }), "a delivery is not a return").rejects.toEqual(status(404));
    await expect(purchasing.recordSupplierCredit(who.frontdesk, ret.id, { number: "CN-9", amount: "12.50", receivedOn: today })).rejects.toEqual(status(403));
    await expect(purchasing.recordSupplierCredit(who.pharmacy, ret.id, { number: "CN-9", amount: "0", receivedOn: today })).rejects.toThrow(/amount credited/);
    const twice = await Promise.allSettled([1, 2].map(() => purchasing.recordSupplierCredit(who.pharmacy, ret.id, { number: "CN-9", amount: "12.50", receivedOn: today })));
    expect(twice.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((await pharmacy.supplierReturns(who.pharmacy)).find((r) => r.id === ret.id)!.credit).toMatchObject({ number: "CN-9", amountPaise: 1250 });
    expect((await purchasing.supplierAccount(who.pharmacy)).creditsAwaited).toBe(before.creditsAwaited - 1);
    expect(await db.auditEvent.count({ where: { action: "stock.return.credit", resourceId: ret.id } })).toBe(1);
  });

  it("a return still waiting stays on the list behind any number of newer ones; a payment that finds its invoice removed says so", async () => {
    const purchasing = await import("@/server/purchasing"), pharmacy = await import("@/server/pharmacy");
    const item = await db.stockItem.findFirstOrThrow();
    const move = (at: Date) => db.stockMovement.create({ data: { stockItemId: item.id, change: -1, reason: "RETURNED", note: "List test", returnedTo: "List Traders", byName: "List test", at } });
    const old = await move(new Date("2020-01-01")), newer = await Promise.all(Array.from({ length: 51 }, () => move(new Date())));
    await db.supplierCredit.createMany({ data: newer.map((m, n) => ({ stockMovementId: m.id, number: `LT-${n}`, amountPaise: 100, receivedOn: new Date(), byName: "List test" })) });
    const list = await pharmacy.supplierReturns(who.pharmacy);
    expect(list.some((r) => r.id === old.id), "the old return with no credit is still listed").toBe(true);
    expect(list.filter((r) => r.credit).length, "credited ones stop at the latest 50").toBe(50);
    await db.supplierCredit.deleteMany({ where: { stockMovementId: { in: newer.map((m) => m.id) } } });
    await db.stockMovement.deleteMany({ where: { id: { in: [old.id, ...newer.map((m) => m.id)] } } });

    // the payment waits for the order while someone else removes the invoice: it is told the invoice is gone
    const order = await sentOrder("Wait Traders", { name: "Waitamol 5 mg tablet", quantity: 5, unitPrice: "1" }, 5);
    const inv = await purchasing.recordSupplierInvoice(who.pharmacy, order, { number: "WT-1", invoiceDate: today, amount: "5" });
    let pay!: Promise<unknown>;
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ${order} FOR UPDATE`;
      pay = purchasing.paySupplierInvoice(who.pharmacy, inv.id, { paidOn: today, reference: "UTR-W1" }).then(() => "paid", (e) => e.status);
      await new Promise((r) => setTimeout(r, 400)); // the payment has read the invoice and is waiting for the order
      await tx.supplierInvoice.delete({ where: { id: inv.id } });
    });
    expect(await pay).toBe(404);
  });

  it("the upgrade moves the supplier of an older return out of its note", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync("prisma/migrations/20270105090000_supplier_invoices_credits/migration.sql", "utf8").match(/UPDATE "StockMovement"[\s\S]*?;/)![0];
    const item = await db.stockItem.findFirstOrThrow();
    const row = (reason: string, note: string) => db.stockMovement.create({ data: { stockItemId: item.id, change: -1, reason, note, byName: "Upgrade test" } });
    const rows = [await row("RETURNED", "Damaged carton (to Alpha Pharma)"), await row("RETURNED", "Sent back (to check) (to Beta (India))"), await row("RETURNED", "No supplier was kept"), await row("ADJUSTED", "Moved (to the back shelf)")];
    await db.$executeRawUnsafe(sql);
    const found = await db.stockMovement.findMany({ where: { id: { in: rows.map((r) => r.id) } } }), after = rows.map((r) => found.find((f) => f.id === r.id)!);
    expect(after.map((r) => [r.note, r.returnedTo])).toEqual([["Damaged carton", "Alpha Pharma"], ["Sent back (to check)", "Beta (India)"], ["No supplier was kept", null], ["Moved (to the back shelf)", null]]);
    await db.stockMovement.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
  });
});

describe("reminders by SMS and WhatsApp", () => {
  const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString("en-CA");
  const yes = { channel: "WHATSAPP", answer: "yes", method: "IN_PERSON" }, stop = { channel: "WHATSAPP", answer: "no", method: "PHONE" };
  const current = (patientId: string, channel?: string) => db.messageConsent.findMany({ where: { patientId, replacedAt: null, ...(channel ? { channel } : {}) } });
  const load = async () => ({ consent: await import("@/server/consent"), appts: await import("@/server/appointments"), patients: await import("@/server/patients") });

  it("records each answer, keeps one current answer per channel, and lets a message be recorded only on the channel the patient agreed to", async () => {
    const { consent, appts } = await load();
    const [dr] = await appts.listPractitioners(who.frontdesk);
    const book = (time: string) => appts.bookAppointment(who.frontdesk, { patientId: pt.sunita, practitionerId: dr.id, date: tomorrow, time, reason: "Review" });
    for (const actor of [who.admin, who.pharmacy, who["asha.verma"]]) await expect(consent.recordMessageConsent(actor, pt.sunita, yes)).rejects.toEqual(status(403));
    await expect(consent.recordMessageConsent(who.frontdesk, pt.sunita, { ...yes, channel: "EMAIL" })).rejects.toThrow();
    await expect(consent.recordMessageConsent(who.frontdesk, pt.sunita, { ...yes, method: "PORTAL" }), "the desk cannot say it happened in the portal").rejects.toThrow();
    await expect(consent.recordMessageConsent(who.frontdesk, "nobody", yes)).rejects.toEqual(status(404));

    const a = await book("02:10");
    await expect(appts.recordReminder(who.frontdesk, a.id, { outcome: "WHATSAPP" })).rejects.toThrow(/has not agreed to WhatsApp reminders/);
    const first = await consent.recordMessageConsent(who.frontdesk, pt.sunita, yes);
    expect(first).toMatchObject({ granted: true, number: "919000010005", method: "IN_PERSON", notice: "2027-01", replacedAt: null, byName: who.frontdesk.name });
    await expect(consent.recordMessageConsent(who.frontdesk, pt.sunita, yes), "the same answer twice").rejects.toEqual(status(409));
    expect((await appts.listAppointments(who.frontdesk, tomorrow)).find((x) => x.id === a.id)!.patient.messageConsents).toEqual([{ channel: "WHATSAPP", granted: true, number: "919000010005" }]);
    await expect(appts.recordReminder(who.frontdesk, a.id, { outcome: "SMS" }), "agreed to WhatsApp, not SMS").rejects.toEqual(status(409));
    expect((await appts.recordReminder(who.frontdesk, a.id, { outcome: "WHATSAPP" })).consentId, "the message points at the answer it relied on").toBe(first.id);
    await expect(appts.recordReminder(who.frontdesk, a.id, { outcome: "REACHED" }), "already reminded").rejects.toEqual(status(409));
    const logged = await db.auditEvent.findMany({ where: { action: "patient.message-consent", patientId: pt.sunita } });
    expect(logged.map((e) => e.outcomeDescription), "the answer, not the number, is on the audit log").toEqual(["WhatsApp: agreed, in person"]);

    // asked not to be telephoned, but agreed to messages: still on tomorrow's list, can be messaged, cannot be called
    await db.patient.update({ where: { id: pt.sunita }, data: { noReminders: true } });
    const due = async () => (await appts.remindersDue(who.frontdesk)).count, before = await due();
    const b = await book("02:40");
    expect(await due()).toBe(before + 1);
    await expect(appts.recordReminder(who.frontdesk, b.id, { outcome: "REACHED" })).rejects.toThrow(/asked not to be telephoned/);
    // the patient withdraws: off the list, no message, and the earlier yes is kept as history
    const no = await consent.recordMessageConsent(who.frontdesk, pt.sunita, stop);
    expect(no).toMatchObject({ granted: false, number: null, method: "PHONE" });
    expect(await due()).toBe(before);
    await expect(appts.recordReminder(who.frontdesk, b.id, { outcome: "WHATSAPP" })).rejects.toEqual(status(409));
    expect((await current(pt.sunita, "WHATSAPP")).map((c) => c.id)).toEqual([no.id]);
    expect((await db.messageConsent.findUniqueOrThrow({ where: { id: first.id } })).replacedAt).not.toBeNull();
    await db.patient.update({ where: { id: pt.sunita }, data: { noReminders: false } });
    await db.appointment.deleteMany({ where: { id: { in: [a.id, b.id] } } });
  });

  it("ends an agreement when the mobile number changes, refuses a landline, and gives two desks at once a single answer", async () => {
    const { consent, appts, patients } = await load();
    const [dr] = await appts.listPractitioners(who.frontdesk);
    const details = (phone: string) => ({ firstName: "Sunita", lastName: "Sharma", dateOfBirth: "1994-09-09", gender: "FEMALE", phone });
    const a = await appts.bookAppointment(who.frontdesk, { patientId: pt.sunita, practitionerId: dr.id, date: tomorrow, time: "01:40", reason: "Review" });
    await consent.recordMessageConsent(who.frontdesk, pt.sunita, yes);
    await patients.updatePatient(who.frontdesk, pt.sunita, details("+91 90000-10005"));
    expect(await current(pt.sunita, "WHATSAPP"), "the same number typed another way keeps the agreement").toMatchObject([{ granted: true }]);
    await patients.updatePatient(who.frontdesk, pt.sunita, details("98765 43210"));
    expect(await current(pt.sunita, "WHATSAPP"), "a new number: no current answer, so the patient is asked again").toEqual([]);
    expect((await db.auditEvent.findFirst({ where: { action: "patient.update", patientId: pt.sunita }, orderBy: { occurredAt: "desc" } }))?.outcomeDescription).toMatch(/ended: the mobile number or date of birth changed/);
    await expect(appts.recordReminder(who.frontdesk, a.id, { outcome: "WHATSAPP" })).rejects.toEqual(status(409));
    expect(await consent.recordMessageConsent(who.frontdesk, pt.sunita, yes)).toMatchObject({ number: "919876543210" });
    // an old agreement for another number left current by any path still sends nothing
    await db.patientTelecom.updateMany({ where: { patientId: pt.sunita, system: "PHONE" }, data: { value: "+91 91111 22222" } });
    await expect(appts.recordReminder(who.frontdesk, a.id, { outcome: "WHATSAPP" }), "the agreement is for one number").rejects.toEqual(status(409));
    await patients.updatePatient(who.frontdesk, pt.sunita, details("040 2345 6789"));
    expect(await current(pt.sunita, "WHATSAPP")).toEqual([]);
    await expect(consent.recordMessageConsent(who.frontdesk, pt.sunita, yes)).rejects.toThrow(/need a mobile number/);
    await patients.updatePatient(who.frontdesk, pt.sunita, details("+91 90000 10005"));
    const sms = { channel: "SMS", answer: "yes", method: "IN_PERSON" };
    const all = await Promise.allSettled([1, 2, 3, 4].map(() => consent.recordMessageConsent(who.frontdesk, pt.sunita, sms)));
    expect(all.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await current(pt.sunita, "SMS")).toHaveLength(1);
    // many later answers on the other channel never push the current answer off the screen
    const later = (n: number) => new Date(Date.now() + n * 1000);
    await db.messageConsent.createMany({ data: Array.from({ length: 25 }, (_, n) => ({ patientId: pt.sunita, channel: "WHATSAPP", granted: n % 2 === 0, number: n % 2 === 0 ? "919000010005" : null, method: "PORTAL", notice: "2026-12", byName: "Sunita Sharma", at: later(n + 1), replacedAt: later(n + 2) })) });
    const { consentState } = await import("@/lib/patient-messages"), shown = (await patients.getPatient(who.frontdesk, pt.sunita)).messageConsents;
    expect(shown).toHaveLength(20);
    expect(consentState(shown, "SMS").state, "the current SMS answer is older than 25 WhatsApp answers").toBe("agreed");
    await db.messageConsent.deleteMany({ where: { patientId: pt.sunita, channel: "WHATSAPP" } });
    // the same yes is refused as a repeat, but taken again once the wording the patient is told has changed
    await db.messageConsent.updateMany({ where: { patientId: pt.sunita, channel: "SMS", replacedAt: null }, data: { notice: "2025-01" } });
    expect(await consent.recordMessageConsent(who.frontdesk, pt.sunita, sms)).toMatchObject({ notice: "2027-01" });
    // a corrected date of birth makes the patient a child: a yes nobody answered for ends, a parent's yes stays
    const child = { ...details("+91 90000 10005"), dateOfBirth: new Date(Date.now() - 10 * 365 * 86_400_000).toISOString().slice(0, 10) };
    await patients.updatePatient(who.frontdesk, pt.sunita, child);
    expect(await current(pt.sunita, "SMS")).toEqual([]);
    await expect(appts.recordReminder(who.frontdesk, a.id, { outcome: "SMS" })).rejects.toEqual(status(409));
    await consent.recordMessageConsent(who.frontdesk, pt.sunita, { ...sms, givenBy: "Anita Sharma, mother" });
    await patients.updatePatient(who.frontdesk, pt.sunita, child);
    expect(await current(pt.sunita, "SMS"), "a parent's yes is not ended by saving the details again").toMatchObject([{ givenBy: "Anita Sharma, mother" }]);
    await patients.updatePatient(who.frontdesk, pt.sunita, details("+91 90000 10005"));
    // a patient who has died: off tomorrow's list, no new yes, no reminder of any kind
    const due = (await appts.remindersDue(who.frontdesk)).count;
    await db.patient.update({ where: { id: pt.sunita }, data: { deceasedBoolean: true } });
    expect((await appts.remindersDue(who.frontdesk)).count).toBe(due - 1);
    await expect(consent.recordMessageConsent(who.frontdesk, pt.sunita, yes)).rejects.toThrow(/has died/);
    for (const outcome of ["SMS", "REACHED"]) await expect(appts.recordReminder(who.frontdesk, a.id, { outcome })).rejects.toThrow(/has died/);
    await db.patient.update({ where: { id: pt.sunita }, data: { deceasedBoolean: false } });
    await db.appointment.delete({ where: { id: a.id } });
    await db.messageConsent.deleteMany({ where: { patientId: pt.sunita } });
  });

  it("needs a parent's name for a child, and lets patients turn their own reminders on and off in the portal and nobody else's", async () => {
    const { consent } = await load();
    await expect(consent.recordMessageConsent(who.frontdesk, pt.arjun, yes)).rejects.toThrow(/parent or guardian who agreed/);
    expect(await consent.recordMessageConsent(who.frontdesk, pt.arjun, { ...yes, givenBy: "Neha Mehta, mother" })).toMatchObject({ granted: true, givenBy: "Neha Mehta, mother" });
    expect(await consent.recordMessageConsent(who.frontdesk, pt.arjun, stop), "stopping needs no name").toMatchObject({ granted: false });

    const asha = who["asha.verma"], on = { channel: "SMS", answer: "yes" }, off = { channel: "SMS", answer: "no" };
    for (const actor of [who.frontdesk, who["dr.rao"], who.admin]) await expect(consent.setOwnMessageConsent(actor, on)).rejects.toEqual(status(403));
    await db.patientTelecom.deleteMany({ where: { patientId: pt.asha, system: "PHONE" } }); // other tests save her details without a number
    await expect(consent.setOwnMessageConsent(asha, on), "no mobile on the record").rejects.toThrow(/need a mobile number/);
    await db.patientTelecom.create({ data: { patientId: pt.asha, system: "PHONE", value: "+91 90000 10001", isPrimary: true } });
    expect(await consent.setOwnMessageConsent(asha, on)).toMatchObject({ patientId: pt.asha, granted: true, number: "919000010001", method: "PORTAL", byName: asha.name });
    expect(await current(pt.farhan), "another patient's answers are untouched").toEqual([]);
    await expect(consent.setOwnMessageConsent(asha, { ...on, patientId: pt.farhan } as never), "a patient id in the request is ignored").rejects.toEqual(status(409));
    // a portal account of someone under 18 cannot turn reminders on, but can always turn them off
    await db.patient.update({ where: { id: pt.asha }, data: { dateOfBirth: new Date(Date.now() - 10 * 365 * 86_400_000) } });
    await expect(consent.setOwnMessageConsent(asha, { channel: "WHATSAPP", answer: "yes" })).rejects.toEqual(status(403));
    expect(await consent.setOwnMessageConsent(asha, off)).toMatchObject({ granted: false, method: "PORTAL" });
    await db.patient.update({ where: { id: pt.asha }, data: { dateOfBirth: new Date("1968-03-14") } });
    await db.messageConsent.deleteMany({ where: { patientId: { in: [pt.arjun, pt.asha] } } });
  });
});

describe("the recall list", () => {
  const DAY = 86_400_000, ago = (days: number) => new Date(Date.now() - days * DAY), tomorrow = new Date(Date.now() + DAY).toLocaleDateString("en-CA");
  const yes = { channel: "WHATSAPP", answer: "yes", method: "IN_PERSON" };

  it("lists a patient whose medicine is running out or whose care is overdue, tells the desk only that a visit is due, and records calls and agreed messages", async () => {
    const recall = await import("@/server/recall"), consent = await import("@/server/consent"), appts = await import("@/server/appointments");
    const p = await db.patient.create({ data: { mrn: "SHRECALL0001", firstName: "Meera", lastName: "Nair", dateOfBirth: new Date("1970-02-02"), gender: "FEMALE", telecoms: { create: { system: "PHONE", value: "+91 90000 10077", isPrimary: true } } } });
    const rx = (drug: string, daysAgo: number, durationDays: number | null, extra: object = {}) => db.medicationRequest.create({ data: { patientId: p.id, medicationCode: drug.toLowerCase(), medicationDisplay: drug, authoredOn: ago(daysAgo), durationDays, ...extra } });
    const find = async (actor = who.frontdesk, now?: Date) => { const l = await recall.recallList(actor, now); return [...l.toContact, ...l.contacted].find((r) => r.patient.id === p.id); };
    const outsiders = [who.admin, who.pharmacy, who["asha.verma"]];

    for (const actor of outsiders) await expect(recall.recallList(actor)).rejects.toEqual(status(403));
    expect(await find(), "nothing is due yet").toBeUndefined();
    await rx("Amoxicillin 500 mg capsule", 7, 7); // a course that simply ends
    await rx("Paracetamol 500 mg tablet", 40, 30, { asNeeded: true });
    await rx("Atorvastatin 10 mg tablet", 40, null); // no length recorded
    expect(await find(), "a short course, a when-needed medicine and one with no length do not bring a patient in").toBeUndefined();
    const metformin = await rx("Metformin 500 mg tablet", 29, 30);
    const desk = await find();
    expect(desk).toMatchObject({ phone: "+91 90000 10077", call: true, messages: [], done: false });
    expect([desk!.reasons, desk!.runsOut, desk!.detail], "the desk is told that a visit is due, not why or since when").toEqual([undefined, undefined, undefined]);
    expect(JSON.stringify(desk)).not.toMatch(/Metformin|REFILL/);
    const clinical = () => find(who["nurse.priya"]);
    expect(await clinical()).toMatchObject({ reasons: ["REFILL"], detail: ["Metformin 500 mg tablet"] });
    expect((await clinical())!.runsOut!.getTime()).toBeCloseTo(Date.now() + DAY, -5);
    // a short course of the same medicine does not hide it; a brand of it prescribed today is a renewal
    await rx("Metformin 850 mg tablet", 1, 5);
    expect(await find(), "a five-day course of it").toBeDefined();
    const brand = await rx("Glycomet 500 mg tablet", 0, 30, { genericName: "metformin" });
    expect(await find(), "renewed today under a brand name").toBeUndefined();
    await db.medicationRequest.delete({ where: { id: brand.id } });
    // handed over late: the supply is counted from the hand-over
    const handed = await db.dispense.create({ data: { medicationRequestId: metformin.id, patientId: p.id, quantity: "30 tablets", dispensedByName: "Test", dispensedAt: ago(10) } });
    expect(await find(), "twenty days of tablets left").toBeUndefined();
    await db.dispense.delete({ where: { id: handed.id } });
    // overdue care marked high priority
    await db.condition.create({ data: { patientId: p.id, code: "E11.9", codeDisplay: "Type 2 diabetes mellitus without complications", category: "problem-list-item", onsetDate: ago(900), recordedById: who["dr.rao"].id } });
    expect(await clinical(), "the flu vaccine she is also due does not bring her in").toMatchObject({ reasons: ["REFILL", "CHECK"], detail: ["Metformin 500 mg tablet", "HbA1c is due"] });
    expect(JSON.stringify(await find())).not.toMatch(/HbA1c|diabetes|CHECK/i);

    // the desk's list is in name order, so its order says nothing about why; people who may read the chart get the soonest first
    const other = await db.patient.create({ data: { mrn: "SHRECALL0002", firstName: "Anil", lastName: "Aab", dateOfBirth: new Date("1960-01-01"), gender: "MALE", telecoms: { create: { system: "PHONE", value: "+91 90000 10078", isPrimary: true } } } });
    await db.medicationRequest.create({ data: { patientId: other.id, medicationCode: "amlodipine 5 mg tablet", medicationDisplay: "Amlodipine 5 mg tablet", authoredOn: ago(25), durationDays: 30 } }); // runs out after hers
    const order = async (actor: Actor) => (await recall.recallList(actor)).toContact.map((r) => r.patient.id).filter((id) => id === p.id || id === other.id);
    expect([await order(who.frontdesk), await order(who["nurse.priya"])]).toEqual([[other.id, p.id], [p.id, other.id]]);
    await db.patient.update({ where: { id: other.id }, data: { deletedAt: new Date() } });
    // who may record, and what
    for (const actor of outsiders) await expect(recall.recordRecall(actor, p.id, { outcome: "REACHED" })).rejects.toEqual(status(403));
    await expect(recall.recordRecall(who.frontdesk, p.id, { outcome: "EMAIL" })).rejects.toThrow();
    await expect(recall.recordRecall(who.frontdesk, pt.asha, { outcome: "REACHED" }), "a patient who is not on the list").rejects.toThrow(/not on the recall list/);
    await expect(recall.recordRecall(who.frontdesk, "nobody", { outcome: "REACHED" })).rejects.toEqual(status(404));
    // a message needs an agreement, and one given before these messages were explained does not cover them
    await expect(recall.recordRecall(who.frontdesk, p.id, { outcome: "WHATSAPP" })).rejects.toThrow(/has not agreed to WhatsApp messages about a visit/);
    await consent.recordMessageConsent(who.frontdesk, p.id, yes);
    await db.messageConsent.updateMany({ where: { patientId: p.id, replacedAt: null }, data: { notice: "2026-12" } });
    expect((await find())!.messages, "agreed to appointment reminders only").toEqual([]);
    await expect(recall.recordRecall(who.frontdesk, p.id, { outcome: "WHATSAPP" })).rejects.toThrow(/has not agreed to WhatsApp messages about a visit/);
    const agreed = await consent.recordMessageConsent(who.frontdesk, p.id, yes); // asked again with today's wording
    expect((await find())!.messages).toEqual(["WHATSAPP"]);
    await expect(recall.recordRecall(who.frontdesk, p.id, { outcome: "SMS" }), "the other channel").rejects.toThrow(/has not agreed to SMS messages about a visit/);

    // an unanswered call keeps the patient on the list; a message sent takes them off it for 14 days
    expect(JSON.stringify(await recall.recordRecall(who.frontdesk, p.id, { outcome: "NO_ANSWER", note: "rang twice" })), "the reply to the desk's browser carries no reason").not.toMatch(/REFILL|CHECK|reasons/);
    expect(await find()).toMatchObject({ done: false, contacts: [{ outcome: "NO_ANSWER", note: "rang twice", byName: who.frontdesk.name }] });
    const both = await Promise.allSettled([1, 2].map(() => recall.recordRecall(who.frontdesk, p.id, { outcome: "WHATSAPP" })));
    expect(both.filter((x) => x.status === "fulfilled"), "two desks at once record one message").toHaveLength(1);
    expect(await db.recallContact.findMany({ where: { patientId: p.id, outcome: "WHATSAPP" } })).toMatchObject([{ reasons: ["REFILL", "CHECK"], consentId: agreed.id, byName: who.frontdesk.name }]);
    expect(await find()).toMatchObject({ done: true });
    await expect(recall.recordRecall(who.frontdesk, p.id, { outcome: "REACHED" })).rejects.toThrow(/already been contacted/);
    expect(await find(who.frontdesk, new Date(Date.now() + 15 * DAY)), "no visit after 14 days: to contact again").toMatchObject({ done: false });
    const log = await db.auditEvent.findMany({ where: { action: "recall.contact", patientId: p.id }, orderBy: { occurredAt: "asc" } });
    expect(log.map((l) => l.outcomeDescription), "the outcome only, never the note").toEqual(["no answer", "whatsapp"]);
    expect(await db.auditEvent.count({ where: { action: "recall.list.view", userId: who.frontdesk.id } })).toBeGreaterThan(0);

    // asked not to be telephoned: a message is still allowed; with neither, the patient is left alone
    const soon = new Date(Date.now() + 15 * DAY);
    await db.patient.update({ where: { id: p.id }, data: { noReminders: true } });
    expect(await find()).toMatchObject({ call: false, messages: ["WHATSAPP"] });
    await expect(recall.recordRecall(who.frontdesk, p.id, { outcome: "REACHED" }, soon)).rejects.toThrow(/asked not to be telephoned/);
    await consent.recordMessageConsent(who.frontdesk, p.id, { ...yes, answer: "no", method: "PHONE" });
    expect(await find(), "nobody rings or messages them").toBeUndefined();
    await db.patient.update({ where: { id: p.id }, data: { noReminders: false } });
    // no number at all: stays on the list so one can be added, but no call can be recorded
    await db.patientTelecom.deleteMany({ where: { patientId: p.id } });
    expect(await find()).toMatchObject({ call: false, phone: undefined });
    await expect(recall.recordRecall(who.frontdesk, p.id, { outcome: "REACHED" }, soon)).rejects.toThrow(/no telephone number/);
    await db.patientTelecom.create({ data: { patientId: p.id, system: "PHONE", value: "+91 90000 10077", isPrimary: true } });

    // a booked visit takes the patient off the list; cancelling it puts them back
    const [dr] = await appts.listPractitioners(who.frontdesk);
    const visit = await appts.bookAppointment(who.frontdesk, { patientId: p.id, practitionerId: dr.id, date: tomorrow, time: "06:10", reason: "Review" });
    expect(await find()).toBeUndefined();
    await expect(recall.recordRecall(who.frontdesk, p.id, { outcome: "REACHED" })).rejects.toThrow(/not on the recall list/);
    await appts.setAppointmentStatus(who.frontdesk, visit.id, "CANCELLED");
    expect(await find()).toBeDefined();
    // which visits count: one waiting for a slot, one within 30 days, one held in the last 14 days
    const withVisit = async (status: "REQUESTED" | "BOOKED" | "ARRIVED" | "FULFILLED" | "NOSHOW", days: number, askedDaysAgo = 0) => {
      const a = await db.appointment.create({ data: { patientId: p.id, practitionerId: dr.id, start: new Date(Date.now() + days * DAY), durationMin: 20, reason: "Review", status, type: "IN_PERSON", createdAt: ago(askedDaysAgo) } });
      const listed = !!(await find());
      await db.appointment.delete({ where: { id: a.id } });
      return listed;
    };
    expect([await withVisit("BOOKED", 29), await withVisit("BOOKED", 60), await withVisit("BOOKED", -3), await withVisit("NOSHOW", -1)], "booked in 29 days, in 60 days, three days ago and never marked, a no-show yesterday").toEqual([false, true, true, true]);
    expect([await withVisit("REQUESTED", -5), await withVisit("REQUESTED", 90), await withVisit("REQUESTED", 5, 40)], "a portal request still waiting, whatever day was asked for; one left unanswered for forty days").toEqual([false, false, true]);
    expect([await withVisit("FULFILLED", -10), await withVisit("FULFILLED", -20), await withVisit("ARRIVED", 0)], "seen ten days ago, seen twenty days ago, in the clinic now").toEqual([false, true, false]);
    // an order written during a stay and given on the ward is not a supply that runs out at home; a home medicine the ward charted a dose of still is
    const bed = await db.bed.findFirstOrThrow({ where: { status: "AVAILABLE", admissions: { none: { openBedKey: { not: null } } } } });
    const summary = { disposition: "HOME", dischargeSummary: "Admitted during a test; no treatment given." };
    const first = await ward.admit(who["nurse.priya"], p.id, { bedId: bed.id, reason: "Observation" });
    expect(await find(), "in a bed").toBeUndefined();
    await db.admission.update({ where: { id: first.id }, data: { admittedAt: ago(27) } }); // after the tablets were prescribed, before the injection was
    const wardOrder = await rx("Ceftriaxone 1 g injection", 25, 30);
    for (const o of [metformin, wardOrder]) await db.medicationAdministration.create({ data: { admissionId: first.id, patientId: p.id, medicationRequestId: o.id, drug: o.medicationDisplay, status: "HELD", recordedByName: "Test" } });
    await ward.discharge(who["dr.rao"], first.id, summary);
    await db.bed.update({ where: { id: bed.id }, data: { status: "AVAILABLE" } });
    expect((await clinical())!.detail, "the home tablets still count, the ward injection does not").toEqual(["Metformin 500 mg tablet", "HbA1c is due"]);
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: wardOrder.id } });
    expect((await clinical())!.detail, "with no ward record it would have counted as bought elsewhere").toContain("Ceftriaxone 1 g injection");
    await db.medicationAdministration.deleteMany({ where: { patientId: p.id } });
    await db.medicationRequest.delete({ where: { id: wardOrder.id } });
    // left off the list (asked not to be rung, no agreed message): recording answers as for someone who is not due
    await db.patient.update({ where: { id: p.id }, data: { noReminders: true } });
    await expect(recall.recordRecall(who.frontdesk, p.id, { outcome: "REACHED" }, soon)).rejects.toThrow(/not on the recall list/);
    await db.patient.update({ where: { id: p.id }, data: { noReminders: false } });
    // the same medicine prescribed again at another strength is a renewal
    await db.condition.deleteMany({ where: { patientId: p.id } });
    const renewed = await rx("Metformin 1000 mg tablet", 0, 30);
    expect(await find(), "renewed today").toBeUndefined();
    await db.medicationRequest.delete({ where: { id: renewed.id } });
    // a death recorded at discharge marks the patient as having died: no list, no contact, no reminder
    expect(await find()).toBeDefined();
    const last = await ward.admit(who["nurse.priya"], p.id, { bedId: bed.id, reason: "Observation" });
    await ward.discharge(who["dr.rao"], last.id, { ...summary, disposition: "DIED" });
    expect(await db.patient.findUniqueOrThrow({ where: { id: p.id } }), "at once, before anyone confirms").toMatchObject({ deceasedBoolean: true, dateOfDeath: null });
    expect(await find(), "died in hospital").toBeUndefined();
    await expect(recall.recordRecall(who.frontdesk, p.id, { outcome: "REACHED" }, soon)).rejects.toThrow(/has died/);
    // confirmed by a second person, then taken back by two: she is on the list again, whatever the old stay says
    const deaths = await import("@/server/deaths"), reported = await db.deathRecord.findFirstOrThrow({ where: { patientId: p.id, openKey: { not: null } } });
    await deaths.decideDeath(who["nurse.priya"], reported.id, "CONFIRMED");
    expect(await find(), "confirmed").toBeUndefined();
    const back = await deaths.requestDeathCorrection(who["nurse.priya"], p.id, { kind: "RETRACTION", note: "The wrong stay was ended as died" });
    expect(await find(), "a correction nobody confirmed changes nothing").toBeUndefined();
    await deaths.decideDeath(who["dr.rao"], back.id, "CONFIRMED");
    expect(await find(), "the death was taken back").toBeDefined();
    await db.admission.update({ where: { id: last.id }, data: { disposition: "HOME" } });
    await db.bed.update({ where: { id: bed.id }, data: { status: "AVAILABLE" } });
    // restricted, died, no longer registered, removed: not on the list
    for (const off of [{ restricted: true }, { deceasedBoolean: true }, { dateOfDeath: new Date() }, { status: "INACTIVE" as const }, { deletedAt: new Date() }]) {
      await db.patient.update({ where: { id: p.id }, data: off });
      expect(await find(), JSON.stringify(off)).toBeUndefined();
      await db.patient.update({ where: { id: p.id }, data: { restricted: false, deceasedBoolean: false, dateOfDeath: null, status: "ACTIVE", deletedAt: null } });
    }
    expect(await clinical()).toMatchObject({ reasons: ["REFILL"] });
    await db.patient.update({ where: { id: p.id }, data: { deletedAt: new Date() } }); // the other tests' patient lists stay as they were
  });
});


describe("a death on the record", () => {
  const DAY = 86_400_000, day = (offset: number) => new Date(Date.now() + offset * DAY).toLocaleDateString("en-CA");
  const said = { date: day(-1), time: "", note: "Daughter, by telephone", checked: "yes" };
  const outsiders = () => [who.admin, who.pharmacy, who["asha.verma"]];

  it("is recorded by one person and confirmed by another; only then is the portal closed and are visits cancelled; changing or taking it back needs two people too", async () => {
    const deaths = await import("@/server/deaths"), appts = await import("@/server/appointments"), admin = await import("@/server/admin"), { fhirEverything } = await import("@/server/fhir");
    const { messagePatient, reply } = await import("@/server/messages"), { getPatient } = await import("@/server/patients"), { loadOwnChart } = await import("@/server/chart"), { workCounts } = await import("@/server/dashboard");
    const p = await db.patient.create({ data: { mrn: "SHDEATH0001", firstName: "Gopal", lastName: "Menon", dateOfBirth: new Date("1948-06-01"), gender: "MALE" } });
    const portal = await db.user.create({ data: { email: "gopal.menon@test.invalid", name: "Gopal Menon", role: "PATIENT", patientId: p.id, password: "not-a-hash" } });
    const visit = (offset: number, status: "BOOKED" | "REQUESTED" | "FULFILLED") => db.appointment.create({ data: { patientId: p.id, start: new Date(Date.now() + offset * DAY), reason: "Review", status } });
    const seen = await visit(-10, "FULFILLED"), missed = await visit(-3, "BOOKED"), booked = await visit(5, "BOOKED"), asked = await visit(9, "REQUESTED");
    const state = () => db.patient.findUniqueOrThrow({ where: { id: p.id }, select: { deceasedBoolean: true, dateOfDeath: true } });
    const account = () => db.user.findUniqueOrThrow({ where: { id: portal.id }, select: { isActive: true, sessionVersion: true } });
    const visits = async () => Object.fromEntries((await db.appointment.findMany({ where: { patientId: p.id } })).map((a) => [a.id, a.status]));
    const exported = async () => (await fhirEverything(who["dr.rao"], p.id)).entry.map((e) => e.resource as Record<string, unknown>).find((r) => r.resourceType === "Patient")!;
    const otherDesk: Actor = { ...who.frontdesk, id: "another-desk-person", name: "Another Desk" };
    const self: Actor = { id: portal.id, name: portal.name, role: "PATIENT", patientId: p.id };
    const waitingFor = async (...actors: Actor[]) => Promise.all(actors.map(async (a) => (await workCounts(a)).deathSteps));

    // who may record, and what may be typed
    for (const actor of outsiders()) await expect(deaths.recordDeath(actor, p.id, said)).rejects.toEqual(status(403));
    await expect(deaths.recordDeath(who.frontdesk, p.id, { ...said, checked: undefined })).rejects.toThrow(/right patient/);
    await expect(deaths.recordDeath(who.frontdesk, p.id, { ...said, date: day(1) })).rejects.toThrow(/future/);
    await expect(deaths.recordDeath(who.frontdesk, p.id, { ...said, date: day(-20) })).rejects.toThrow(/attended a visit/);
    await expect(deaths.recordDeath(who.frontdesk, p.id, { ...said, date: "1948-05-31" })).rejects.toThrow(/before the date of birth/);
    await expect(deaths.recordDeath(who.frontdesk, p.id, { ...said, date: "2026-02-30" })).rejects.toThrow(/does not exist/);
    expect(await state()).toEqual({ deceasedBoolean: false, dateOfDeath: null });

    // one person records: reminders stop at once, and nothing else changes
    const { id } = await deaths.recordDeath(who.frontdesk, p.id, said);
    expect(await state()).toEqual({ deceasedBoolean: true, dateOfDeath: null });
    expect(await account()).toEqual({ isActive: true, sessionVersion: 0 });
    expect((await visits())[booked.id]).toBe("BOOKED");
    await expect(appts.recordReminder(who.frontdesk, booked.id, { outcome: "REACHED" })).rejects.toThrow(/has died/);
    expect(await exported(), "a report is not yet a fact for other systems").not.toHaveProperty("deceasedDateTime");
    await expect(deaths.recordDeath(who["nurse.priya"], p.id, said)).rejects.toEqual(status(409));
    await expect(deaths.requestDeathCorrection(who["nurse.priya"], p.id, { kind: "RETRACTION", note: "The wrong patient" })).rejects.toEqual(status(409));
    await expect(messagePatient(who["dr.rao"], p.id, { subject: "Your result", body: "Your result is ready." }), "the family may be reading the portal").rejects.toThrow(/having died/);
    const thread = await db.messageThread.create({ data: { patientId: p.id, subject: "An earlier question" } });
    await expect(reply(who["dr.rao"], thread.id, "Your result is ready."), "nor an answer on a conversation already open").rejects.toThrow(/having died/);
    await db.messageThread.delete({ where: { id: thread.id } });
    await expect(deaths.decideDeath(who["nurse.priya"], { startsWith: "" }, "CONFIRMED"), "an id is a string and nothing else").rejects.toThrow();
    expect((await loadOwnChart(self)).deathRecords, "none of the death record travels to the portal").toEqual([]);
    expect(await waitingFor(who["nurse.priya"], who.frontdesk, otherDesk), "the menu counts only steps this person may decide: not their own, and not one that needs a clinician").toEqual([1, 0, 0]);
    expect(await state()).toEqual({ deceasedBoolean: true, dateOfDeath: null });

    // the second person is a different one, and a physician or a nurse when the desk recorded it
    await expect(deaths.decideDeath(who.frontdesk, id, "CONFIRMED")).rejects.toThrow(/different person/);
    await expect(deaths.decideDeath(otherDesk, id, "CONFIRMED")).rejects.toThrow(/physician or a nurse/);
    await expect(deaths.decideDeath(otherDesk, id, "REFUSED")).rejects.toThrow(/physician or a nurse/);
    await expect(deaths.decideDeath(who["nurse.priya"], id, "WITHDRAWN")).rejects.toThrow(/Only the person who recorded/);
    for (const actor of outsiders()) await expect(deaths.decideDeath(actor, id, "CONFIRMED")).rejects.toEqual(status(403));
    expect(await state(), "nobody above changed anything").toEqual({ deceasedBoolean: true, dateOfDeath: null });
    // two people confirm at the same moment: it is confirmed once
    const both = await Promise.allSettled([who["nurse.priya"], who["dr.rao"]].map((a) => deaths.decideDeath(a, id, "CONFIRMED")));
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(both.find((r) => r.status === "rejected")).toMatchObject({ reason: { status: 409 } });

    // confirmed: the day alone is kept, the portal is closed with its sessions ended, and visits still to come are cancelled
    const noon = new Date(`${said.date}T12:00:00`);
    expect(await state()).toEqual({ deceasedBoolean: true, dateOfDeath: noon });
    expect(await account()).toEqual({ isActive: false, sessionVersion: 1 });
    expect(await visits()).toEqual({ [seen.id]: "FULFILLED", [missed.id]: "BOOKED", [booked.id]: "CANCELLED", [asked.id]: "CANCELLED" });
    const row = await db.deathRecord.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ outcome: "CONFIRMED", openKey: null, closedUserIds: [portal.id], timeKnown: false, requestedByClinical: false, source: "REPORTED" });
    expect([...row.cancelledVisitIds].sort()).toEqual([booked.id, asked.id].sort());
    expect((await exported()).deceasedDateTime, "a day, not a time nobody recorded").toBe(said.date);
    const doctor = await db.practitioner.findFirstOrThrow();
    await db.appointment.update({ where: { id: booked.id }, data: { practitionerId: doctor.id } }); // as every visit booked at the desk has
    await expect(appts.bookAppointment(who.frontdesk, { patientId: p.id, practitionerId: doctor.id, date: day(3), time: "10:00", reason: "Review" })).rejects.toThrow(/having died/);
    await expect(admin.setUserActive(who.admin, portal.id, true), "one administrator does not undo what two people decided").rejects.toEqual(status(409));
    await expect(admin.createUser(who.admin, { name: "Gopal Menon", email: "gopal.second@test.invalid", role: "PATIENT", mrn: "SHDEATH0001" })).rejects.toThrow(/having died/);
    // a cancelled visit is not put back, a request is not given a time, and a visit held before the death can still be marked as it went
    await expect(appts.setAppointmentStatus(who.frontdesk, booked.id, "BOOKED")).rejects.toThrow(/having died/);
    await expect(appts.setAppointmentStatus(who.frontdesk, booked.id, "ARRIVED"), "nor marked as attended").rejects.toThrow(/cannot be changed/);
    await expect(appts.setAppointmentStatus(who.frontdesk, seen.id, "NOSHOW"), "and the visit she attended stays attended").rejects.toThrow(/cannot be changed/);
    await expect(appts.setAppointmentStatus(who.frontdesk, "no-such-visit", "ARRIVED")).rejects.toEqual(status(404));
    await expect(appts.requestAppointment(self, { date: day(3), reason: "Review" }), "nor asked for, were a session still open").rejects.toThrow(/cannot be requested/);
    const late = await visit(12, "REQUESTED");
    await expect(appts.confirmRequest(who.frontdesk, late.id, { date: day(12), time: "10:00", practitionerId: doctor.id })).rejects.toThrow(/having died/);
    await db.appointment.delete({ where: { id: late.id } });
    await appts.setAppointmentStatus(who.frontdesk, missed.id, "NOSHOW");
    const trail = await db.auditEvent.findFirstOrThrow({ where: { patientId: p.id, action: "death.confirm" } });
    expect(trail.outcomeDescription, "which account and which visits, in the audit trail").toContain(portal.id);
    expect(trail.outcomeDescription).toContain(booked.id);
    // who told the clinic is for the people who keep the record: an administrator sees the step without it
    expect((await getPatient(who.frontdesk, p.id)).deathRecords[0].note).toBe(said.note);
    expect((await getPatient(who.admin, p.id)).deathRecords.map((r) => r.note)).toEqual([""]);
    await expect(deaths.recordDeath(who["dr.rao"], p.id, said)).rejects.toThrow(/already recorded/);

    // the date was wrong: a nurse asks, and the desk may confirm because the nurse is clinical
    const change = await deaths.requestDeathCorrection(who["nurse.priya"], p.id, { kind: "DATE_CHANGE", date: day(-2), time: "23:40", note: "The family gave the time" });
    await expect(deaths.requestDeathCorrection(who["nurse.priya"], p.id, { kind: "DATE_CHANGE", date: day(-25), note: "Before a visit" })).rejects.toEqual(status(409)); // one step at a time
    expect(await state(), "nothing changes until it is confirmed").toMatchObject({ dateOfDeath: noon });
    await expect(deaths.decideDeath(who["nurse.priya"], change.id, "CONFIRMED")).rejects.toEqual(status(403));
    await deaths.decideDeath(who.frontdesk, change.id, "CONFIRMED");
    const at = new Date(`${day(-2)}T23:40:00`);
    expect(await state()).toEqual({ deceasedBoolean: true, dateOfDeath: at });
    expect((await exported()).deceasedDateTime).toBe(at.toISOString());
    await expect(deaths.requestDeathCorrection(who.frontdesk, p.id, { kind: "DATE_CHANGE", date: day(-25), note: "Before a visit" })).rejects.toThrow(/attended a visit/);

    // taking it back: withdrawn by the one who asked, refused by a second person, then confirmed
    const take = () => deaths.requestDeathCorrection(who.frontdesk, p.id, { kind: "RETRACTION", note: "The wrong Gopal Menon was chosen" });
    await deaths.decideDeath(who.frontdesk, (await take()).id, "WITHDRAWN");
    await deaths.decideDeath(who["dr.rao"], (await take()).id, "REFUSED");
    expect(await state()).toEqual({ deceasedBoolean: true, dateOfDeath: at });
    expect(await account()).toMatchObject({ isActive: false });
    await deaths.decideDeath(who["nurse.priya"], (await take()).id, "CONFIRMED");
    expect(await state()).toEqual({ deceasedBoolean: false, dateOfDeath: null });
    expect(await account(), "the account the death closed is reopened").toMatchObject({ isActive: true });
    expect((await visits())[booked.id], "a cancelled visit is not booked again by itself").toBe("CANCELLED");
    expect(await exported()).not.toHaveProperty("deceasedDateTime");
    const list = await deaths.deathSteps(who.frontdesk);
    expect(list.decided.find((s) => s.id === id)?.cancelled.map((v) => v.id).sort(), "the desk is shown what to book again").toEqual([booked.id, asked.id].sort());
    expect(list.waiting.some((s) => s.patientId === p.id)).toBe(false);
    const taken = list.decided.find((s) => s.patientId === p.id && s.kind === "RETRACTION" && s.outcome === "CONFIRMED");
    expect(taken?.cancelled.map((v) => v.id).sort(), "and the taking back carries them, however old the death").toEqual([booked.id, asked.id].sort());
    // a restricted record the desk has not opened: the step and the name, not the note or the visits
    await db.patient.update({ where: { id: p.id }, data: { restricted: true } });
    const veiled = (await deaths.deathSteps(who.frontdesk)).decided.filter((s) => s.patientId === p.id);
    expect(veiled.length).toBeGreaterThan(3);
    expect(veiled.every((s) => s.note === "" && s.cancelled.length === 0)).toBe(true);
    expect((await getPatient(who.frontdesk, p.id)).deathRecords.map((r) => r.note).join(""), "nor one click away, on the patient's page").toBe("");
    await db.patient.update({ where: { id: p.id }, data: { restricted: false } });
    // a visit the desk has booked again is no longer on its list of visits to book again
    await expect(appts.setAppointmentStatus(who.frontdesk, asked.id, "BOOKED"), "a request never had a clinician or a time: it is booked as a new visit, not put back").rejects.toThrow(/never given a clinician/);
    await appts.setAppointmentStatus(who.frontdesk, booked.id, "BOOKED");
    expect((await deaths.deathSteps(who.frontdesk)).decided.find((s) => s.id === taken?.id)?.cancelled.map((v) => v.id)).toEqual([asked.id]);
    for (const actor of outsiders()) await expect(deaths.deathSteps(actor)).rejects.toEqual(status(403));

    // a report the second person refuses lets reminders start again and closes nothing
    const again = await deaths.recordDeath(who["dr.rao"], p.id, { ...said, time: "08:15" });
    expect((await deaths.deathSteps(who.frontdesk)).waiting.find((s) => s.id === again.id), "a physician recorded it, so the desk may confirm it but not refuse it").toMatchObject({ mine: false, blocked: null, noRefuse: expect.stringMatching(/only a physician or a nurse/), timeKnown: true });
    expect((await deaths.deathSteps(who["dr.rao"])).waiting.find((s) => s.id === again.id)).toMatchObject({ mine: true });
    expect(await waitingFor(who.frontdesk, who["dr.rao"])).toEqual([1, 0]);
    await expect(deaths.decideDeath(who.frontdesk, again.id, "REFUSED")).rejects.toThrow(/only a physician or a nurse/);
    expect(await state()).toEqual({ deceasedBoolean: true, dateOfDeath: null });
    await deaths.decideDeath(who["nurse.priya"], again.id, "REFUSED");
    expect(await state()).toEqual({ deceasedBoolean: false, dateOfDeath: null });
    expect(await account()).toMatchObject({ isActive: true });
    await expect(deaths.decideDeath(who.frontdesk, again.id, "CONFIRMED"), "a decided step stays decided").rejects.toEqual(status(409));
    // a mark with no date and no step behind it (an imported record): adding the date closes the portal as a confirmed death does
    const addDate = async () => {
      await db.patient.update({ where: { id: p.id }, data: { deceasedBoolean: true } });
      const s = await deaths.requestDeathCorrection(who["nurse.priya"], p.id, { kind: "DATE_CHANGE", date: day(-1), note: "The date was never entered" });
      await deaths.decideDeath(who["dr.rao"], s.id, "CONFIRMED");
      return (await db.deathRecord.findUniqueOrThrow({ where: { id: s.id } })).closedUserIds;
    };
    const takeBack = async () => deaths.decideDeath(who["nurse.priya"], (await take()).id, "CONFIRMED");
    expect(await addDate()).toEqual([portal.id]);
    expect(await account()).toMatchObject({ isActive: false });
    await takeBack();
    expect(await account(), "reopened, though the step that closed it was not the first death").toMatchObject({ isActive: true });
    // an account an administrator closed in between is not the death's to reopen
    await admin.setUserActive(who.admin, portal.id, false);
    expect(await addDate()).toEqual([]);
    await takeBack();
    expect(await account(), "only what was closed since the last time a death was taken back").toMatchObject({ isActive: false });

    const actions = (await db.auditEvent.findMany({ where: { patientId: p.id, action: { startsWith: "death." } }, select: { action: true } })).map((a) => a.action);
    expect(new Set(actions)).toEqual(new Set(["death.record", "death.confirm", "death.correct.request", "death.withdraw", "death.refuse"]));
    await db.user.delete({ where: { id: portal.id } });
    await db.patient.update({ where: { id: p.id }, data: { deletedAt: new Date() } }); // the other tests' patient lists stay as they were
  });

  it("a hospital stay that ends as died opens the same step with the time the physician gave, and never a second one", async () => {
    const deaths = await import("@/server/deaths");
    const local = (d: Date) => `${d.toLocaleDateString("en-CA")}T${d.toTimeString().slice(0, 5)}`;
    const p = await db.patient.create({ data: { mrn: "SHDEATH0002", firstName: "Leela", lastName: "Pillai", dateOfBirth: new Date("1939-09-09"), gender: "FEMALE" } });
    const bed = (await ward.freeBeds(who["nurse.priya"]))[0];
    const stay = await ward.admit(who["nurse.priya"], p.id, { bedId: bed.id, reason: "End of life care" });
    await db.admission.update({ where: { id: stay.id }, data: { admittedAt: new Date(Date.now() - 2 * DAY) } });
    const end = { disposition: "DIED", dischargeSummary: "Admitted for comfort care. Died peacefully with family present." };
    const died = new Date(Math.floor((Date.now() - 3 * 3_600_000) / 60_000) * 60_000); // three hours ago, to the minute
    await expect(ward.discharge(who["dr.rao"], stay.id, { ...end, diedAt: local(new Date(Date.now() + 3_600_000)) })).rejects.toThrow(/during this stay/);
    await expect(ward.discharge(who["dr.rao"], stay.id, { ...end, diedAt: local(new Date(Date.now() - 3 * DAY)) })).rejects.toThrow(/during this stay/);
    await db.admission.update({ where: { id: stay.id }, data: { admittedAt: new Date(died.getTime() + 30_000) } }); // admitted half a minute into the minute the physician types
    await ward.discharge(who["dr.rao"], stay.id, { ...end, diedAt: local(died) });
    const step = await db.deathRecord.findFirstOrThrow({ where: { patientId: p.id } });
    expect(step).toMatchObject({ kind: "DEATH", source: "WARD", diedAt: died, timeKnown: true, requestedById: who["dr.rao"].id, requestedByClinical: true, openKey: p.id });
    expect(await db.patient.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ deceasedBoolean: true, dateOfDeath: null });
    await expect(deaths.decideDeath(who["dr.rao"], step.id, "CONFIRMED")).rejects.toThrow(/different person/);
    await deaths.decideDeath(who.frontdesk, step.id, "CONFIRMED"); // a physician recorded it, so any second person on the staff may confirm
    expect(await db.patient.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ deceasedBoolean: true, dateOfDeath: died });
    // a stay ended as died for a patient the record already shows as died opens nothing new
    await db.bed.update({ where: { id: bed.id }, data: { status: "AVAILABLE" } });
    await expect(ward.admit(who["nurse.priya"], p.id, { bedId: bed.id, reason: "Entered twice by mistake" }), "a patient whose death is confirmed is not admitted").rejects.toThrow(/cannot be admitted/);
    const second = await db.admission.create({ data: { patientId: p.id, bedId: bed.id, reason: "Open since before the death was confirmed", attendingName: "Dr Test", admittedByName: "Test", openPatientKey: p.id, openBedKey: bed.id } });
    await ward.discharge(who["dr.rao"], second.id, end);
    expect(await db.deathRecord.count({ where: { patientId: p.id } })).toBe(1);
    expect(await db.patient.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ dateOfDeath: died });
    await db.bed.update({ where: { id: bed.id }, data: { status: "AVAILABLE" } });
    await db.patient.update({ where: { id: p.id }, data: { deletedAt: new Date() } });
  });

  it("a stay cannot end as died while another step waits, and the desk cannot refuse a death a physician recorded", async () => {
    const deaths = await import("@/server/deaths");
    const p = await db.patient.create({ data: { mrn: "SHDEATH0003", firstName: "Ravi", lastName: "Kurup", dateOfBirth: new Date("1944-04-04"), gender: "MALE" } });
    const bed = (await ward.freeBeds(who["nurse.priya"]))[0];
    const stay = await ward.admit(who["nurse.priya"], p.id, { bedId: bed.id, reason: "Pneumonia" });
    const end = { disposition: "DIED", dischargeSummary: "Admitted with pneumonia. Died despite treatment, family present." };
    const flag = async () => (await db.patient.findUniqueOrThrow({ where: { id: p.id } })).deceasedBoolean;
    // the desk is told first and records it; the physician's discharge must not pass over that step in silence
    await expect(deaths.recordDeath(who.frontdesk, p.id, said), "not on a day before the patient was last admitted").rejects.toThrow(/admitted to a ward/);
    const told = await deaths.recordDeath(who.frontdesk, p.id, { ...said, date: day(0) });
    await expect(ward.discharge(who["dr.rao"], stay.id, end)).rejects.toThrow(/waiting for a second person/);
    expect((await db.admission.findUniqueOrThrow({ where: { id: stay.id } })).status, "the stay is still open").toBe("ADMITTED");
    await deaths.decideDeath(who["nurse.priya"], told.id, "REFUSED"); // the day was wrong: he died today, on the ward
    expect(await flag()).toBe(false);
    await ward.discharge(who["dr.rao"], stay.id, end);
    const step = await db.deathRecord.findFirstOrThrow({ where: { patientId: p.id, openKey: { not: null } } });
    expect(step).toMatchObject({ source: "WARD", requestedByClinical: true });
    expect(await db.auditEvent.count({ where: { patientId: p.id, action: "death.record" } }), "the ward's step is in the audit trail like the desk's").toBe(2);
    // one desk person cannot put a patient who died on the ward back on the reminder and recall lists
    await expect(deaths.decideDeath(who.frontdesk, step.id, "REFUSED")).rejects.toThrow(/only a physician or a nurse/);
    expect(await flag()).toBe(true);
    await deaths.decideDeath(who.frontdesk, step.id, "CONFIRMED");
    expect((await db.patient.findUniqueOrThrow({ where: { id: p.id } })).dateOfDeath).toEqual(step.diedAt);
    await db.bed.update({ where: { id: bed.id }, data: { status: "AVAILABLE" } });
    await db.patient.update({ where: { id: p.id }, data: { deletedAt: new Date() } });
  });

  it("the upgrade marks a patient whose stay ended as died, closes the portal and cancels visits for deaths already on the record, and leaves a step for a clinician where the record contradicts itself", async () => {
    const { readFileSync } = await import("node:fs"), deaths = await import("@/server/deaths");
    const file = readFileSync("prisma/migrations/20270122090000_death_record/migration.sql", "utf8");
    const statements = [/UPDATE "Patient" p\r?\nSET[\s\S]*?;/, /WITH dead AS[\s\S]*?FROM dead;/, /WITH odd AS[\s\S]*?= odd\."id";/].map((r) => file.match(r)![0]);
    const upgrade = async () => { for (const sql of statements) await db.$executeRawUnsafe(sql); };
    const bed = await db.bed.findFirstOrThrow(), at = (iso: string) => new Date(`${iso}T05:06:00Z`), ended = at("2026-03-04"), known = new Date("2026-03-03T22:00:00Z"), later = at("2026-03-10");
    const stay = (patientId: string, admittedAt: Date, dischargedAt: Date, disposition: string) => db.admission.create({ data: { patientId, bedId: bed.id, reason: "Before the upgrade", attendingName: "Dr Test", admittedByName: "Test", admittedAt, status: "DISCHARGED", dischargedAt, disposition } });
    const attended = (patientId: string, start: Date) => db.appointment.create({ data: { patientId, start, reason: "Seen after the stay", status: "FULFILLED" } });
    const make = async (n: number, disposition: string, data: object = {}) => {
      const p = await db.patient.create({ data: { mrn: `SHDEATH010${n}`, firstName: "Upgrade", lastName: `Test ${n}`, dateOfBirth: new Date("1950-01-01"), gender: "UNKNOWN", ...data } });
      await stay(p.id, at("2026-03-01"), ended, disposition);
      const portal = await db.user.create({ data: { email: `upgrade${n}@test.invalid`, name: `Upgrade Test ${n}`, role: "PATIENT", patientId: p.id, password: "not-a-hash" } });
      const visit = (start: Date, status: "BOOKED" | "REQUESTED" | "FULFILLED") => db.appointment.create({ data: { patientId: p.id, start, reason: "Review", status } });
      return { id: p.id, portal: portal.id, before: (await visit(at("2026-02-01"), "FULFILLED")).id, booked: (await visit(new Date(Date.now() + 5 * DAY), "BOOKED")).id, asked: (await visit(new Date(Date.now() + 9 * DAY), "REQUESTED")).id };
    };
    const died = await make(1, "DIED"), home = await make(2, "HOME"), dated = await make(3, "DIED", { deceasedBoolean: true, dateOfDeath: known }), twice = await make(5, "DIED");
    await stay(twice.id, at("2026-03-08"), later, "DIED"); // ended as died twice: the later one counts
    // the record contradicts itself, six ways
    const seen = await make(4, "DIED"), back = await make(6, "DIED"), wrong = await make(7, "DIED", { deceasedBoolean: true, dateOfDeath: ended }), dateless = await make(8, "DIED", { deceasedBoolean: true }), sameDay = await make(9, "DIED");
    const d0 = at("2026-02-20"), early = await make(10, "DIED", { deceasedBoolean: true, dateOfDeath: d0 }); // a date of death, and then a stay that ended as died
    await attended(seen.id, at("2026-06-01"));
    await stay(back.id, at("2026-04-01"), at("2026-04-02"), "HOME"); // admitted again and sent home
    await attended(wrong.id, at("2026-06-01")); // version 1.11 gave the date of death on one person's word, and the patient was seen since
    await stay(dateless.id, at("2026-04-01"), at("2026-04-02"), "HOME");
    await attended(sameDay.id, new Date(ended.getTime() + 60_000)); // booked for a minute after the stay ended, and marked as attended
    const all = [died, home, dated, twice, seen, back, wrong, dateless, sameDay, early];
    const look = async (x: typeof died) => ({
      ...(await db.patient.findUniqueOrThrow({ where: { id: x.id }, select: { deceasedBoolean: true, dateOfDeath: true } })),
      portalOpen: (await db.user.findUniqueOrThrow({ where: { id: x.portal } })).isActive,
      visits: (await db.appointment.findMany({ where: { id: { in: [x.before, x.booked, x.asked] } }, orderBy: { start: "asc" } })).map((v) => v.status),
      row: await db.deathRecord.findFirst({ where: { patientId: x.id }, select: { kind: true, outcome: true, openKey: true, diedAt: true, requestedById: true, requestedByClinical: true, closedUserIds: true, cancelledVisitIds: true } }),
    });
    await upgrade();
    await upgrade(); // a second run adds nothing
    const untouched = ["FULFILLED", "BOOKED", "REQUESTED"];
    const closed = (x: typeof died, when: Date) => ({ deceasedBoolean: true, dateOfDeath: when, portalOpen: false, visits: ["FULFILLED", "CANCELLED", "CANCELLED"], row: { kind: "DEATH", outcome: "CONFIRMED", openKey: null, diedAt: when, requestedById: "upgrade", requestedByClinical: true, closedUserIds: [x.portal], cancelledVisitIds: expect.arrayContaining([x.booked, x.asked]) } });
    // reminders stop, nothing is closed, the date is on the step and not on the patient, and a physician or a nurse decides
    const waiting = (x: typeof died) => ({ deceasedBoolean: true, dateOfDeath: null, portalOpen: true, visits: untouched, row: { kind: "DEATH", outcome: null, openKey: x.id, diedAt: ended, requestedById: "upgrade", requestedByClinical: false, closedUserIds: [], cancelledVisitIds: [] } });
    expect(await look(died)).toEqual(closed(died, ended));
    expect(await look(home)).toEqual({ deceasedBoolean: false, dateOfDeath: null, portalOpen: true, visits: untouched, row: null });
    expect(await look(dated), "a date already on the record is kept").toEqual(closed(dated, known));
    expect(await look(twice), "two stays ended as died do not cancel each other").toEqual(closed(twice, later));
    expect(await look(seen), "seen at a visit afterwards").toEqual(waiting(seen));
    expect(await look(back), "admitted again afterwards").toEqual(waiting(back));
    expect(await look(wrong), "given a date of death by version 1.11, and seen since").toEqual(waiting(wrong));
    expect(await look(dateless), "marked with no date, and admitted since").toEqual(waiting(dateless));
    expect(await look(sameDay), "seen later the same day").toEqual(waiting(sameDay));
    expect(await look(early), "the second run does not put a date back on a record that is waiting").toEqual({ ...waiting(early), row: { ...waiting(early).row, diedAt: d0 } });
    expect(await db.deathRecord.count({ where: { patientId: { in: all.map((x) => x.id) } } })).toBe(9);
    expect((await db.user.findUniqueOrThrow({ where: { id: died.portal } })).sessionVersion, "open sessions ended, once").toBe(1);
    // the clinician who looks: a patient seen or admitted on a later day cannot be confirmed by anyone, only refused
    const step = (x: typeof died) => `upgrade-${x.id}`;
    await expect(deaths.decideDeath(who.frontdesk, step(seen), "REFUSED")).rejects.toThrow(/physician or a nurse/);
    await expect(deaths.decideDeath(who["nurse.priya"], step(seen), "CONFIRMED")).rejects.toThrow(/attended a visit/);
    await expect(deaths.decideDeath(who["dr.rao"], step(back), "CONFIRMED")).rejects.toThrow(/admitted to a ward/);
    await deaths.decideDeath(who["nurse.priya"], step(seen), "REFUSED");
    expect(await look(seen)).toMatchObject({ deceasedBoolean: false, dateOfDeath: null, portalOpen: true, visits: untouched });
    // a visit that day proves nothing either way: confirmed like any death
    await deaths.decideDeath(who["dr.rao"], step(sameDay), "CONFIRMED");
    expect(await look(sameDay)).toMatchObject({ deceasedBoolean: true, dateOfDeath: ended, portalOpen: false, visits: ["FULFILLED", "CANCELLED", "CANCELLED"] });
    // what the upgrade closed is reopened when two people take the death back
    const undo = await deaths.requestDeathCorrection(who["nurse.priya"], died.id, { kind: "RETRACTION", note: "The stay was ended as died by mistake" });
    await deaths.decideDeath(who["dr.rao"], undo.id, "CONFIRMED");
    expect(await look(died)).toMatchObject({ deceasedBoolean: false, dateOfDeath: null, portalOpen: true });
    await db.deathRecord.deleteMany({ where: { patientId: { in: all.map((x) => x.id) } } });
    await db.user.deleteMany({ where: { id: { in: all.map((x) => x.portal) } } });
    await db.admission.deleteMany({ where: { patientId: { in: all.map((x) => x.id) } } });
    await db.patient.updateMany({ where: { id: { in: all.map((x) => x.id) } }, data: { deletedAt: new Date(), deceasedBoolean: false, dateOfDeath: null } });
  });
});

describe("what the review of the death record left open", () => {
  const DAY = 86_400_000, day = (offset: number) => new Date(Date.now() + offset * DAY).toLocaleDateString("en-CA");

  it("lets a visit take only the steps the schedule offers: a wrong click is put right, a visit that was held stays held", async () => {
    const appts = await import("@/server/appointments");
    const doctor = await db.practitioner.findFirstOrThrow(), start = new Date(Date.now() + 40 * DAY);
    start.setHours(10, 0, 0, 0);
    const v = await db.appointment.create({ data: { patientId: pt.arjun, practitionerId: doctor.id, start, reason: "Review", status: "BOOKED" } });
    const now = async () => (await db.appointment.findUniqueOrThrow({ where: { id: v.id } })).status;
    const step = (to: string) => appts.setAppointmentStatus(who.frontdesk, v.id, to);
    await expect(step("FULFILLED"), "not done without having arrived").rejects.toThrow(/cannot be changed/);
    await step("ARRIVED");
    await step("ARRIVED"); // a second click changes nothing
    await step("BOOKED"); // "Arrived" was clicked on the wrong row
    await step("NOSHOW");
    const taken = await db.appointment.create({ data: { patientId: pt.sunita, practitionerId: doctor.id, start, reason: "Review", status: "BOOKED" } });
    await expect(step("BOOKED"), "the slot of a no-show may have been given away too").rejects.toEqual(status(409));
    await db.appointment.delete({ where: { id: taken.id } });
    await step("BOOKED"); // and so was "No-show"
    await step("ARRIVED");
    await step("CANCELLED"); // arrived by a wrong click, and not coming: cancelled without going back to booked
    await step("BOOKED");
    await step("CANCELLED");
    await expect(step("ARRIVED")).rejects.toThrow(/cancelled, so it cannot be changed/);
    // the slot was given to someone else while this visit was cancelled
    const other = await db.appointment.create({ data: { patientId: pt.sunita, practitionerId: doctor.id, start, reason: "Review", status: "BOOKED" } });
    await expect(step("BOOKED")).rejects.toEqual(status(409));
    expect(await now()).toBe("CANCELLED");
    await db.appointment.delete({ where: { id: other.id } });
    await step("BOOKED");
    await step("ARRIVED");
    await step("FULFILLED");
    for (const to of ["NOSHOW", "CANCELLED", "BOOKED", "ARRIVED"]) await expect(step(to), `done, then ${to}`).rejects.toThrow(/done, so it cannot be changed/);
    expect(await now()).toBe("FULFILLED");
    await db.appointment.delete({ where: { id: v.id } });
  });

  it("withdraws a stay entered for the wrong patient, only while nothing is charted in it; the stay then counts for nothing", async () => {
    const deaths = await import("@/server/deaths"), nursing = await import("@/server/nursing"), { fhirEverything } = await import("@/server/fhir");
    const p = await db.patient.create({ data: { mrn: "SHGAP0001", firstName: "Meena", lastName: "Joseph", dateOfBirth: new Date("1939-09-09"), gender: "FEMALE" } });
    const bed = (await ward.freeBeds(who["nurse.priya"]))[0], why = { reason: "Wrong patient chosen: meant for the other Meena Joseph" };
    const stay = await ward.admit(who["nurse.priya"], p.id, { bedId: bed.id, reason: "Fall at home" });
    const said = { date: day(-1), time: "", note: "Son, by telephone", checked: "yes" };
    await expect(deaths.recordDeath(who.frontdesk, p.id, said), "she died yesterday, and today's wrong admission says otherwise").rejects.toThrow(/admitted to a ward/);
    for (const actor of [who.frontdesk, who.admin, who.pharmacy, who["asha.verma"]]) await expect(ward.withdrawStay(actor, stay.id, why)).rejects.toEqual(status(403));
    await expect(ward.withdrawStay(who["nurse.priya"], stay.id, { reason: "" })).rejects.toThrow(/Say why/);
    // once something is charted it belongs to someone: the stay is not withdrawn
    const fluid = await nursing.recordFluid(who["nurse.priya"], stay.id, { route: "ORAL", volumeMl: "200" });
    await expect(ward.withdrawStay(who["nurse.priya"], stay.id, why)).rejects.toThrow(/charted/);
    await db.fluidEntry.delete({ where: { id: fluid.id } });
    const need = await nursing.addCareNeed(who["nurse.priya"], stay.id, { problem: "Confusion", goal: "Knows where she is", interventions: "Reorient at each round", reviewHours: "8" });
    await expect(ward.withdrawStay(who["nurse.priya"], stay.id, why), "a care plan need is charting too").rejects.toThrow(/charted/);
    await db.carePlanItem.delete({ where: { id: need.id } });
    expect(await withoutAudit(async () => ward.withdrawStay(who["nurse.priya"], stay.id, why)), "no audit entry, so no withdrawal").toMatchObject({ code: "P2002" });
    expect(await db.admission.findUniqueOrThrow({ where: { id: stay.id } })).toMatchObject({ status: "ADMITTED", withdrawnAt: null });
    await ward.withdrawStay(who["nurse.priya"], stay.id, why);
    await together("Admission", "id", stay.id, "inpatient.stay.withdraw");
    expect(await db.admission.findUniqueOrThrow({ where: { id: stay.id } })).toMatchObject({ status: "WITHDRAWN", openPatientKey: null, openBedKey: null, withdrawnByName: who["nurse.priya"].name, withdrawnReason: why.reason, dischargedAt: null });
    await expect(ward.withdrawStay(who["nurse.priya"], stay.id, why)).rejects.toEqual(status(409));
    await expect(nursing.recordFluid(who["nurse.priya"], stay.id, { route: "ORAL", volumeMl: "200" }), "nothing more is charted in it").rejects.toEqual(status(409));
    await expect(ward.discharge(who["dr.rao"], stay.id, { disposition: "HOME", dischargeSummary: "Recovered and well. Sent home with advice on fluids." })).rejects.toThrow();
    expect((await ward.freeBeds(who["nurse.priya"])).some((b) => b.id === bed.id), "the bed is free at once, for the patient who is really in it").toBe(true);
    expect((await ward.staysOf(who["dr.rao"], p.id)).map((s) => s.status), "kept on the record, marked").toEqual(["WITHDRAWN"]);
    // exported as a mistake, and told to other systems as a cancelled admission
    const exported = (await fhirEverything(who["dr.rao"], p.id)).entry.map((e) => e.resource as Record<string, unknown>).find((r) => r.id === stay.id);
    expect(exported?.status).toBe("entered-in-error");
    expect((await ward.adtMessage(who["nurse.priya"], stay.id)).body).toContain("ADT^A11^ADT_A09");
    expect((await db.auditEvent.findFirstOrThrow({ where: { action: "inpatient.stay.withdraw", patientId: p.id } })).outcomeDescription).toContain("Wrong patient chosen");
    // a stay that has ended carries a physician's signed summary: a physician withdraws it, and the summary stays readable
    const ended = await ward.admit(who["nurse.priya"], p.id, { bedId: bed.id, reason: "Fall at home" });
    await ward.discharge(who["dr.rao"], ended.id, { disposition: "HOME", dischargeSummary: "Observed overnight after a fall. No injury found. Sent home." });
    await expect(ward.withdrawStay(who["nurse.priya"], ended.id, why)).rejects.toEqual(status(403));
    await db.patient.update({ where: { id: p.id }, data: { restricted: true } });
    const colleague: Actor = { ...who["dr.rao"], id: "another-physician", name: "Dr. Another" };
    await expect(ward.withdrawStay(colleague, ended.id, why), "a restricted record is opened with a reason first").rejects.toEqual(status(RESTRICTED));
    await db.patient.update({ where: { id: p.id }, data: { restricted: false } });
    await ward.withdrawStay(who["dr.rao"], ended.id, why);
    expect(await ward.getStay(who["dr.rao"], ended.id)).toMatchObject({ status: "WITHDRAWN", dischargeSummary: expect.stringContaining("Observed overnight"), dischargedByName: who["dr.rao"].name });
    await db.bed.update({ where: { id: bed.id }, data: { status: "AVAILABLE" } });
    // and neither stay says any longer that the patient was alive today
    const step = await deaths.recordDeath(who.frontdesk, p.id, said);
    await deaths.decideDeath(who["dr.rao"], step.id, "CONFIRMED");
    // a stay that ended with a death still on the record is not withdrawn from under it
    const died = await db.admission.create({ data: { patientId: p.id, bedId: bed.id, reason: "Earlier stay", attendingName: "Dr Test", admittedByName: "Test", admittedAt: new Date(Date.now() - 30 * DAY), status: "DISCHARGED", dischargedAt: new Date(Date.now() - 29 * DAY), disposition: "DIED" } });
    await expect(ward.withdrawStay(who["dr.rao"], died.id, why)).rejects.toThrow(/death record/);
    await db.admission.delete({ where: { id: died.id } });
    await db.patient.update({ where: { id: p.id }, data: { deletedAt: new Date() } });
  });

  it("starts nothing new once a death is confirmed: no hand-over, no sample, no prescription, no test, no admission; a sample already taken is still reported", async () => {
    const deaths = await import("@/server/deaths"), lab = await import("@/server/lab"), appts = await import("@/server/appointments");
    const bench = Object.values(who).find((a) => a.role === "LAB_TECH")!, doctor = await db.practitioner.findFirstOrThrow();
    const p = await db.patient.create({ data: { mrn: "SHGAP0002", firstName: "Thomas", lastName: "Kurian", dateOfBirth: new Date("1941-01-01"), gender: "MALE" } });
    expect((await prescribe(who["dr.rao"], p.id, { drug: "Cetirizine 10 mg tablet", instructions: "1 tablet at night", duration: "10 days" })).ok).toBe(true);
    const toTake = await orderLabs(who["dr.rao"], p.id, { tests: ["Potassium"], priority: "ROUTINE" }), taken = await orderLabs(who["dr.rao"], p.id, { tests: ["Urine culture and sensitivity"], priority: "ROUTINE" });
    await lab.markCollected(bench, taken.id);
    const came = await db.appointment.create({ data: { patientId: p.id, practitionerId: doctor.id, start: new Date(Date.now() - 60_000), reason: "Review", status: "ARRIVED" } }); // "Arrived" clicked on the wrong row this morning
    const rx = async () => (await pharmacy.dispenseQueue(who.pharmacy)).find((o) => o.patientId === p.id);
    const onBench = async () => (await lab.labQueue(bench)).filter((o) => o.patientId === p.id).map((o) => o.id).sort();
    const order = (await rx())!, both = [toTake.id, taken.id].sort();
    expect(order).toBeTruthy();
    expect(await onBench()).toEqual(both);
    // reported by one person: care goes on until a second person confirms
    const step = await deaths.recordDeath(who.frontdesk, p.id, { date: day(0), time: "", note: "Wife, at the front desk", checked: "yes" });
    expect(await rx()).toBeTruthy();
    expect(await onBench()).toEqual(both);
    await deaths.decideDeath(who["dr.rao"], step.id, "CONFIRMED");
    expect(await rx(), "off the pharmacy's list").toBeUndefined();
    expect(await onBench(), "both stay on the bench: a sample drawn before the death is still reported").toEqual(both);
    expect((await lab.labQueue(bench)).filter((o) => o.patientId === p.id).every((o) => o.died), "and the bench is told").toBe(true);
    await expect(pharmacy.dispense(who.pharmacy, order.id, { quantity: "10 tablets" })).rejects.toThrow(/having died, so this medicine is not handed over/);
    await expect(lab.markCollected(bench, toTake.id)).rejects.toThrow(/having died/);
    await expect(prescribe(who["dr.rao"], p.id, { drug: "Paracetamol 500 mg tablet", instructions: "1 tablet when needed", duration: "3 days" })).rejects.toThrow(/having died/);
    await expect(orderLabs(who["dr.rao"], p.id, { tests: ["Potassium"], priority: "ROUTINE" })).rejects.toThrow(/having died/);
    const bed = (await ward.freeBeds(who["nurse.priya"]))[0];
    await expect(ward.admit(who["nurse.priya"], p.id, { bedId: bed.id, reason: "Chest pain" })).rejects.toThrow(/having died, so they cannot be admitted/);
    await expect(referrals.createReferral(who["dr.rao"], p.id, { specialty: "Cardiology", reason: "Chest pain on exertion, for assessment", urgency: "ROUTINE", letter: "Dear colleague, please assess this patient for chest pain on exertion." })).rejects.toThrow(/having died/);
    // the wrong "Arrived" cannot go back to booked now, and is cancelled instead
    await expect(appts.setAppointmentStatus(who.frontdesk, came.id, "BOOKED")).rejects.toThrow(/having died/);
    await appts.setAppointmentStatus(who.frontdesk, came.id, "CANCELLED");
    // blood drawn before the death and never ticked as collected: its result is still entered, from the same row
    await expect(lab.enterResults(bench, toTake.id, { "value:Potassium": "4.2" }), "the bench says when it was taken").rejects.toThrow(/Say when the sample was taken/);
    await lab.enterResults(bench, toTake.id, { "value:Potassium": "4.2", collectedAt: new Date(Date.now() - 3_600_000).toISOString() });
    expect(await onBench()).toEqual([taken.id]);
    // taken back by two people: everything is as it was
    const back = await deaths.requestDeathCorrection(who["nurse.priya"], p.id, { kind: "RETRACTION", note: "The wrong Thomas Kurian was chosen" });
    await deaths.decideDeath(who["dr.rao"], back.id, "CONFIRMED");
    expect(await rx()).toBeTruthy();
    expect((await lab.labQueue(bench)).filter((o) => o.patientId === p.id).some((o) => o.died)).toBe(false);
    await db.patient.update({ where: { id: p.id }, data: { deletedAt: new Date() } });
  });

  it("does not mark a visit on a day after the death as attended; the bench says when a sample not ticked as collected was taken, and never after the death", async () => {
    const deaths = await import("@/server/deaths"), lab = await import("@/server/lab"), appts = await import("@/server/appointments");
    const bench = Object.values(who).find((a) => a.role === "LAB_TECH")!, doctor = await db.practitioner.findFirstOrThrow(), HOUR = 3_600_000;
    const p = await db.patient.create({ data: { mrn: "SHGAP0003", firstName: "Leela", lastName: "Menon", dateOfBirth: new Date("1938-06-01"), gender: "FEMALE" } });
    const tests = (...t: string[]) => orderLabs(who["dr.rao"], p.id, { tests: t, priority: "ROUTINE" });
    const two = await tests("Potassium", "Sodium"), afterwards = await tests("Potassium"), culture = await tests("Urine culture and sensitivity"), timed = await tests("Sodium");
    const filed = async (orderId: string, testName: string) => (await db.labResult.findFirstOrThrow({ where: { orderId, testName } })).collectedAt;

    // a living patient: the time given is kept, for every later value of the same order too; a mistyped one is refused
    await expect(lab.enterResults(bench, two.id, { "value:Potassium": "4.2", collectedAt: new Date(Date.now() + HOUR).toISOString() })).rejects.toThrow(/in the future/);
    await expect(lab.enterResults(bench, two.id, { "value:Potassium": "4.2", collectedAt: new Date(Date.now() - 9 * 24 * HOUR).toISOString() })).rejects.toThrow(/more than a week before/);
    await expect(lab.enterResults(bench, two.id, { "value:Potassium": "4.2", collectedAt: "yesterday" })).rejects.toThrow();
    const drawn = new Date(Date.now() - 3 * HOUR);
    await lab.enterResults(bench, two.id, { "value:Potassium": "4.2", collectedAt: drawn.toISOString() });
    expect(await db.labOrder.findUniqueOrThrow({ where: { id: two.id } })).toMatchObject({ status: "COLLECTED", collectedAt: drawn });
    await lab.enterResults(bench, two.id, { "value:Sodium": "140", collectedAt: new Date().toISOString() });
    expect([await filed(two.id, "Potassium"), await filed(two.id, "Sodium")], "one sample, one time").toEqual([drawn, drawn]);

    // died two days ago (the day is known, not the time), confirmed today
    const ago = (days: number, hours = 0) => new Date(Date.now() - days * 24 * HOUR - hours * HOUR);
    const visit = (start: Date, status: "BOOKED" | "ARRIVED") => db.appointment.create({ data: { patientId: p.id, practitionerId: doctor.id, start, reason: "Review", status } });
    const onTheDay = await visit(ago(2), "BOOKED"), later = await visit(ago(1), "BOOKED");
    const step = await deaths.recordDeath(who.frontdesk, p.id, { date: day(-2), time: "", note: "Daughter, by phone", checked: "yes" });
    await deaths.decideDeath(who["dr.rao"], step.id, "CONFIRMED");
    const wrong = await visit(new Date(ago(1).getTime() + 60_000), "ARRIVED"); // as an older record may hold: a death is not recorded while a later visit reads as attended
    await appts.setAppointmentStatus(who.frontdesk, onTheDay.id, "ARRIVED"); // seen that morning
    await appts.setAppointmentStatus(who.frontdesk, onTheDay.id, "FULFILLED");
    await expect(appts.setAppointmentStatus(who.frontdesk, later.id, "ARRIVED")).rejects.toThrow(/died before the day of this visit/);
    await expect(appts.setAppointmentStatus(who.frontdesk, wrong.id, "FULFILLED"), "a wrong “Arrived” is not finished off either").rejects.toThrow(/died before the day of this visit/);
    await appts.setAppointmentStatus(who.frontdesk, later.id, "NOSHOW");
    await appts.setAppointmentStatus(who.frontdesk, wrong.id, "CANCELLED");

    // the bench: no time, no result; a time after the death, no result
    await expect(lab.enterResults(bench, afterwards.id, { "value:Potassium": "4.2" })).rejects.toThrow(/Say when the sample was taken/);
    await expect(lab.enterResults(bench, afterwards.id, { "value:Potassium": "4.2", collectedAt: ago(1).toISOString() })).rejects.toThrow(/after the patient's death/);
    const before = ago(2);
    await lab.enterResults(bench, afterwards.id, { "value:Potassium": "4.2", collectedAt: before.toISOString() });
    expect(await filed(afterwards.id, "Potassium")).toEqual(before);
    // a report in words follows the same rule, and the time it gives stays with the order
    const report = { testName: "Urine culture and sensitivity", kind: "CULTURE", text: "No growth at 24 hours." };
    await expect(lab.enterReport(bench, culture.id, { ...report, status: "PRELIMINARY" })).rejects.toThrow(/Say when the sample was taken/);
    await expect(lab.enterReport(bench, culture.id, { ...report, status: "PRELIMINARY", collectedAt: ago(1).toISOString() })).rejects.toThrow(/after the patient's death/);
    await lab.enterReport(bench, culture.id, { ...report, status: "PRELIMINARY", collectedAt: before.toISOString() });
    expect(await db.labOrder.findUniqueOrThrow({ where: { id: culture.id } })).toMatchObject({ status: "COLLECTED", collectedAt: before, collectedByName: bench.name });
    // and a result typed into the chart by hand, where the form takes a day
    await expect(addLabResult(who["dr.rao"], p.id, { testName: "Creatinine", value: "1.1", collectedAt: day(0) })).rejects.toThrow(/after the patient's death/);
    expect((await addLabResult(who["dr.rao"], p.id, { testName: "Creatinine", value: "1.1", collectedAt: day(-2) })).testName).toBe("Creatinine");
    await lab.enterReport(bench, culture.id, { ...report, status: "FINAL", text: "No growth at 48 hours." });
    expect(await db.labOrder.findUniqueOrThrow({ where: { id: culture.id } })).toMatchObject({ status: "RESULTED" });

    // the time of death becomes known: 10:00 that day. A sample at 15:00 that day is now after it
    const change = await deaths.requestDeathCorrection(who["nurse.priya"], p.id, { kind: "DATE_CHANGE", date: day(-2), time: "10:00", note: "The hospital's letter gives the time" });
    await deaths.decideDeath(who["dr.rao"], change.id, "CONFIRMED");
    const at = (time: string) => new Date(`${day(-2)}T${time}:00`).toISOString();
    await expect(lab.enterResults(bench, timed.id, { "value:Sodium": "139", collectedAt: at("15:00") })).rejects.toThrow(/after the patient's death/);
    await lab.enterResults(bench, timed.id, { "value:Sodium": "139", collectedAt: at("09:00") });
    await db.patient.update({ where: { id: p.id }, data: { deletedAt: new Date() } });
  });
});
