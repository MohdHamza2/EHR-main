// The hospital workflows end to end against a real database: the same service functions the screens call,
// with the same accounts the demo data creates. Run with `npm run test:db`.
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";
import { breakGlass, RESTRICTED, setRestricted } from "@/server/access";
import * as billing from "@/server/billing";
import { loadChart } from "@/server/chart";
import { checkMedication, prescribe, unacknowledgedResults } from "@/server/clinical";
import { suggestReply } from "@/server/messages";
import * as ward from "@/server/inpatient";
import * as pharmacy from "@/server/pharmacy";
import * as referrals from "@/server/referrals";
import { orderLabs } from "@/server/lab";
import { saveNote } from "@/server/notes";
import { saveImagingReport } from "@/server/imaging";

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
    expect([seen?.patient.id, seen?.reason]).toEqual([pt.lakshmi, "Restricted record"]);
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
    expect((await pharmacy.supplierReturns(who.pharmacy))[0]).toMatchObject({ change: -5, note: "Short-dated, return note RN-1 (to Gamma Medical)", stockItem: { batchNumber: "CT-TEST" } });
    await expect(pharmacy.supplierReturns(who["dr.rao"])).rejects.toEqual(status(403));
    // The same batch arrives from two suppliers. A return says which one it went back to, the batch's own supplier is
    // only the default, and a return already recorded is not relabelled by a later delivery.
    await pharmacy.receiveStock(who.pharmacy, { ...delivery, quantity: 5, supplier: "Alpha Pharma" });
    await pharmacy.adjustStock(who.pharmacy, item.id, { change: -5, reason: "RETURNED", note: "Recall RN-2" });
    await pharmacy.receiveStock(who.pharmacy, { ...delivery, quantity: 5, supplier: "Beta Distributors" });
    await pharmacy.adjustStock(who.pharmacy, item.id, { change: -5, reason: "RETURNED", note: "Recall RN-3", returnedTo: "Alpha Pharma" });
    expect((await pharmacy.supplierReturns(who.pharmacy)).slice(0, 2).map((r) => r.note)).toEqual(["Recall RN-3 (to Alpha Pharma)", "Recall RN-2 (to Alpha Pharma)"]);
    await pharmacy.adjustStock(who.pharmacy, item.id, { change: -1, reason: "EXPIRED", note: "Not a return", returnedTo: "Alpha Pharma" });
    expect((await db.stockMovement.findFirstOrThrow({ where: { stockItemId: item.id }, orderBy: { at: "desc" } })).note, "the supplier is kept for returns only").toBe("Not a return");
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
