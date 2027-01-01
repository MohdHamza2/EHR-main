// Closing the loop: results a laboratory sent that could not be filed, the second check for high-alert medicines,
// the two-administrator rule for account resets and the audit receipt. Against a real database.
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";
import { setRestricted, breakGlass } from "@/server/access";
import * as admin from "@/server/admin";
import { workCounts } from "@/server/dashboard";
import * as ward from "@/server/inpatient";
import bcrypt from "bcryptjs";
import { prescribe, unacknowledgedResults } from "@/server/clinical";
import { acknowledgeReport, enterReport, enterResults, importHl7, labQueue, orderLabs, reportsFor, reportsToReview, resolveUnfiled, unfiledHistory, unfiledResults } from "@/server/lab";
import * as formulary from "@/server/formulary";
import * as nursing from "@/server/nursing";
import { independentOf, vouchFor } from "@/lib/auth/requests";
import { ownStays } from "@/server/portal";

const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
if (!/_(test|e2e)$/.test(dbName) && process.env.ALLOW_DB_TESTS !== "1") throw new Error(`Refusing to write test data into "${dbName}". Use a database whose name ends in _test.`);

const who: Record<string, Actor> = {};
const status = (code: number) => expect.objectContaining({ status: code });
let farhan: { id: string; mrn: string; dob: string };

beforeAll(async () => {
  for (const u of await db.user.findMany()) who[u.email.split("@")[0]] = { id: u.id, name: u.name, role: u.role, patientId: u.patientId };
  const p = await db.patient.findFirstOrThrow({ where: { firstName: "Farhan" } });
  farhan = { id: p.id, mrn: p.mrn, dob: p.dateOfBirth.toISOString().slice(0, 10).replace(/-/g, "") };
});

const oru = (id: string, ...obx: string[]) => [
  `MSH|^~\\&|LIS|Safety Test Lab|EHR|SANATIVA|20261223080000||ORU^R01|${id}|P|2.5.1`,
  `PID|1||${farhan.mrn}^^^SH^MR||Khan^Farhan||${farhan.dob}|M`,
  "OBR|1|||MICRO^Microbiology",
  ...obx,
].join("\r");
const mine = async (a: Actor) => (await unfiledResults(a)).rows.filter((u) => u.patientId === farhan.id);

describe("a result the laboratory sent that could not be filed", () => {
  it("is filed where it can be, a result in words becomes a report, and the rest goes on the clinicians' list", async () => {
    const r = await importHl7(who.lab, { message: oru("SAFE1", "OBX|1|NM|718-7^Haemoglobin^LN||13.1|g/dL|13-17||||F", "OBX|2|ST|630-4^Urine culture^LN||E. coli, more than 100000 CFU/mL||||||F", "OBX|3|NM|2823-3^Potassium^LN||4.1|mmol/L|||||I", "OBX|4|NM|4548-4^HbA1c^LN||>14|%|<5.7|H|||F") });
    expect(r).toMatchObject({ imported: 1, reports: 1 });
    const list = await mine(who["dr.rao"]);
    expect(list.map((u) => u.testName).sort()).toEqual(["HbA1c", "Potassium"]);
    expect(list.find((u) => u.testName === "HbA1c")!.reason).toBe('">14" is not a plain number');
    expect((await unfiledResults(who["dr.rao"], farhan.id)).rows).toHaveLength(2); // the chart's own notice
    const [report] = await reportsFor(who["dr.rao"], farhan.id);
    expect(report).toMatchObject({ kind: "CULTURE", testName: "Microbiology", text: "Urine culture: E. coli, more than 100000 CFU/mL", status: "FINAL", acknowledgedAt: null, performingLab: "Safety Test Lab" });
  });

  it("is kept even when nothing in the message could be filed, and a repeat of the message adds nothing", async () => {
    const text = oru("SAFE2", "OBX|1|NM|48065-7^D-dimer^LN||>20|mg/L|||||F");
    await expect(importHl7(who.lab, { message: text })).rejects.toThrow(/clinicians have been told/);
    await expect(importHl7(who.lab, { message: text })).rejects.toEqual(status(400)); // the laboratory tries again
    expect((await mine(who["nurse.priya"])).filter((u) => u.testName === "D-dimer")).toHaveLength(1);
  });

  it("keeps two results with one name, and another patient's message that reuses a number", async () => {
    const two = oru("SAFE3", "OBX|1|NM|10839-9^Troponin: I^LN||<0.01|ng/mL|||||F", "OBX|2|NM|10839-9^Troponin: I^LN||>50|ng/mL|||||F");
    await expect(importHl7(who.lab, { message: two })).rejects.toEqual(status(400));
    const kept = (await mine(who["dr.rao"])).filter((u) => u.testName === "Troponin: I");
    expect(kept.map((u) => u.reason).sort()).toEqual(['"<0.01" is not a plain number', '">50" is not a plain number']);
    const asha = await db.patient.findFirstOrThrow({ where: { firstName: "Asha" } });
    const hers = two.replace(farhan.mrn, asha.mrn).replace(farhan.dob, asha.dateOfBirth.toISOString().slice(0, 10).replace(/-/g, "")); // the same control number, another patient
    await expect(importHl7(who.lab, { message: hers })).rejects.toEqual(status(400));
    expect(await db.unfiledResult.count({ where: { patientId: asha.id, messageId: "SAFE3" } })).toBe(2);
    await db.unfiledResult.deleteMany({ where: { patientId: asha.id } });
    await expect(importHl7(who.lab, { message: oru("SAFE5") }), "nothing to tell anyone about").rejects.not.toThrow(/clinicians have been told/);
  });

  it("counts in the menu; clinicians see it, and a physician closes it by saying what was done", async () => {
    const before = (await workCounts(who["dr.rao"])).unackResults!;
    const abnormal = await db.labResult.count({ where: { isAbnormal: true, acknowledgedAt: null, patient: { deletedAt: null } } });
    expect(before - abnormal).toBeGreaterThanOrEqual(6); // five not filed and one report in words
    for (const a of [who.lab, who.frontdesk, who.pharmacy, who.admin]) await expect(unfiledResults(a)).rejects.toEqual(status(403));
    const dimer = (await mine(who["nurse.priya"])).find((u) => u.testName === "D-dimer")!; // a nurse sees it
    for (const a of [who.lab, who["nurse.priya"]]) await expect(resolveUnfiled(a, dimer.id, { resolution: "Entered by hand" }), "like acknowledging a result, this is a physician's step").rejects.toEqual(status(403));
    await expect(resolveUnfiled(who["dr.rao"], dimer.id, { resolution: "ok" })).rejects.toThrow(); // must say what was done
    await resolveUnfiled(who["dr.rao"], dimer.id, { resolution: "Phoned the laboratory: above their range. Noted in the chart." });
    await expect(resolveUnfiled(who["dr.rao"], dimer.id, { resolution: "Seen again later" })).rejects.toEqual(status(409));
    expect((await workCounts(who["dr.rao"])).unackResults).toBe(before - 1);
    expect(await unfiledHistory(who["nurse.priya"], farhan.id)).toEqual([expect.objectContaining({ testName: "D-dimer", resolvedByName: who["dr.rao"].name, resolution: "Phoned the laboratory: above their range. Noted in the chart." })]); // the note stays readable
  });

  it("shows a long list a page at a time with its true size, so nothing waits out of sight", async () => {
    const at = (n: number) => new Date(Date.UTC(2020, 0, 1, 0, n));
    await db.unfiledResult.createMany({ data: Array.from({ length: 120 }, (_, n) => ({ patientId: farhan.id, testName: `Backlog ${String(n).padStart(3, "0")}`, reason: n >= 60 ? "URGENT: would be critical. Reported as 1" : "unit not converted", messageId: "BACKLOG", facility: "Paging Lab", position: n, receivedAt: at(n) })) });
    const first = await unfiledResults(who["dr.rao"]);
    expect(first.total).toBeGreaterThanOrEqual(124);
    expect(first.pages).toBe(Math.ceil(first.total / 50));
    expect(first.oldest).toEqual(at(0));
    const seen = new Set<string>();
    for (let page = 1; page <= first.pages; page++) for (const u of (await unfiledResults(who["dr.rao"], undefined, page)).rows) seen.add(u.id);
    expect(seen.size, "every row is on exactly one page").toBe(first.total);
    // the sixty that would be critical come first and run on to the second page; the rest follow, oldest first
    expect(first.urgent).toBe(60);
    expect(first.rows.map((u) => u.testName).slice(0, 2)).toEqual(["Backlog 060", "Backlog 061"]);
    expect(first.rows.every((u) => u.urgent)).toBe(true);
    expect((await unfiledResults(who["dr.rao"], undefined, 2)).rows.map((u) => [u.testName, u.urgent]).slice(9, 11)).toEqual([["Backlog 119", true], ["Backlog 000", false]]);
    expect((await unfiledResults(who["dr.rao"], undefined, first.pages + 5)).rows).toEqual([]);
    expect((await unfiledResults(who["dr.rao"], undefined, -3)).rows).toHaveLength(50); // a nonsense page number is the first page
    await db.unfiledResult.deleteMany({ where: { messageId: "BACKLOG" } });
    // the abnormal list pages the same way, critical first
    const more = await db.labResult.createManyAndReturn({ data: Array.from({ length: 60 }, (_, n) => ({ patientId: farhan.id, testName: "Potassium", value: 5.6, unit: "mmol/L", interpretation: "HIGH", isAbnormal: true, isCritical: n === 59, collectedAt: at(n), reportedAt: at(n) })) });
    const abnormal = await unacknowledgedResults(who["dr.rao"]);
    expect(abnormal.total).toBeGreaterThanOrEqual(60);
    expect(abnormal.rows).toHaveLength(50);
    expect(abnormal.rows[0].isCritical).toBe(true);
    expect(abnormal.critical).toBeGreaterThanOrEqual(1);
    const ids = new Set<string>();
    for (let page = 1; page <= abnormal.pages; page++) for (const r of (await unacknowledgedResults(who["dr.rao"], page)).rows) ids.add(r.id);
    expect(ids.size).toBe(abnormal.total);
    await db.labResult.deleteMany({ where: { id: { in: more.map((m) => m.id) } } });
  });

  it("files a culture with its organisms, and only a physician marks it read, once", async () => {
    const msg = [
      "MSH|^~\\&|LIS|Safety Test Lab|EHR|SANATIVA|20261223080000||ORU^R01|CULT1|P|2.5.1", `PID|1||${farhan.mrn}^^^SH^MR||Khan^Farhan||${farhan.dob}|M`,
      "OBR|1|||630-4^Urine culture^LN", "OBX|1|CE|11475-1^Organism identified^LN|1|ECO^Escherichia coli^L|||A|||F",
      "OBR|2|||50545-3^Susceptibility panel^LN||||||||||||||||||||||11475-1&Organism identified&LN^1^Escherichia coli", "OBX|1|NM|18864-9^Ampicillin^LN||32|ug/mL||R|||F", "OBX|2|NM|18955-5^Nitrofurantoin^LN||16|ug/mL||S|||F",
    ].join("\r");
    const before = (await workCounts(who["dr.rao"])).unackResults!;
    expect(await importHl7(who.lab, { message: msg })).toMatchObject({ imported: 0, reports: 1 });
    await expect(importHl7(who.lab, { message: msg }), "a repeat adds nothing").rejects.toEqual(status(409));
    expect(await db.labResult.count({ where: { patientId: farhan.id, testName: { in: ["Ampicillin", "Nitrofurantoin"] } } }), "a sensitivity is never filed as a number").toBe(0);
    expect((await workCounts(who["dr.rao"])).unackResults).toBe(before + 1);
    const list = await reportsToReview(who["nurse.priya"]);
    const culture = list.rows.find((r) => r.patientId === farhan.id && r.testName === "Urine culture")!;
    expect(list.rows[0].flagged, "reports naming an organism come first").toBe(true);
    expect(culture).toMatchObject({ kind: "CULTURE", flagged: true, hidden: false, isolates: [{ organism: "Escherichia coli", susceptibilities: [{ antibiotic: "Ampicillin", result: "R", mic: "32 ug/mL" }, { antibiotic: "Nitrofurantoin", result: "S", mic: "16 ug/mL" }] }] });
    for (const a of [who.lab, who.frontdesk, who.pharmacy, who.admin]) await expect(reportsToReview(a)).rejects.toEqual(status(403));
    for (const a of [who.lab, who["nurse.priya"]]) await expect(acknowledgeReport(a, culture.id), "reading a report is a physician's step").rejects.toEqual(status(403));
    await acknowledgeReport(who["dr.rao"], culture.id, { note: "Changed to nitrofurantoin" });
    await expect(acknowledgeReport(who["dr.rao"], culture.id, { note: "Seen again" })).rejects.toEqual(status(409));
    expect((await reportsFor(who["nurse.priya"], farhan.id)).find((r) => r.id === culture.id)).toMatchObject({ acknowledgedByName: who["dr.rao"].name, acknowledgeNote: "Changed to nitrofurantoin" });
    expect(await db.auditEvent.count({ where: { action: "lab.report.acknowledge", resourceId: culture.id } })).toBe(1);
    expect((await workCounts(who["dr.rao"])).unackResults).toBe(before);
  });

  it("lets the bench write a report against an order; a preliminary report leaves the order open", async () => {
    const order = await orderLabs(who["dr.rao"], farhan.id, { tests: ["Urine culture and sensitivity", "Potassium"], priority: "ROUTINE" });
    await expect(orderLabs(who["dr.rao"], farhan.id, { tests: ["A test nobody lists"] })).rejects.toThrow();
    const report = { testName: "Urine culture and sensitivity", kind: "CULTURE", specimen: "Mid-stream urine", text: "Significant growth." };
    for (const a of [who["dr.rao"], who["nurse.priya"], who.admin]) await expect(enterReport(a, order.id, report), "only the bench").rejects.toEqual(status(403));
    await expect(enterReport(who.lab, order.id, { ...report, testName: "Gram stain" }), "a test the order did not ask for").rejects.toEqual(status(400));
    await expect(enterReport(who.lab, order.id, { ...report, isolates: "ampicillin R" })).rejects.toThrow(/no organism/);
    await expect(enterReport(who.lab, order.id, { ...report, kind: "MICROSCOPY", isolates: "Escherichia coli" })).rejects.toThrow(/culture report/);
    await enterReport(who.lab, order.id, { ...report, status: "PRELIMINARY", text: "Growth seen at 24 hours; identification to follow." });
    expect((await labQueue(who.lab)).find((o) => o.id === order.id)!.pending).toEqual(["Urine culture and sensitivity", "Potassium"]);
    const final = await enterReport(who.lab, order.id, { ...report, isolates: "Escherichia coli | >100,000 CFU/mL\nampicillin R\nnitrofurantoin S 16" });
    expect(final).toMatchObject({ flagged: true, recordedByName: who.lab.name, status: "FINAL" });
    expect((await labQueue(who.lab)).find((o) => o.id === order.id)!.pending).toEqual(["Potassium"]); // the number is still awaited
    await enterResults(who.lab, order.id, { "value:Potassium": "4.2", "value:Urine culture and sensitivity": "7" });
    expect(await db.labResult.count({ where: { orderId: order.id } }), "a culture cannot be answered with a number").toBe(1);
    expect((await db.labOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("RESULTED");
    await expect(enterReport(who.lab, order.id, report)).rejects.toEqual(status(409));
    expect(await db.auditEvent.count({ where: { action: "lab.report.enter", patientId: farhan.id } })).toBe(2);
    await db.labReport.updateMany({ where: { orderId: order.id }, data: { acknowledgedAt: new Date() } });
  });

  it("files each result of one message under its own order, and closes each order on its own results", async () => {
    const msg = (id: string, ...rest: string[]) => [`MSH|^~\\&|LIS|Safety Test Lab|EHR|SANATIVA|20261223080000||ORU^R01|${id}|P|2.5.1`, `PID|1||${farhan.mrn}^^^SH^MR||Khan^Farhan||${farhan.dob}|M`, ...rest].join("\r");
    const na = "OBX|1|NM|2951-2^Sodium^LN||139|mmol/L|135-145||||F", k = "OBX|1|NM|2823-3^Potassium^LN||4.4|mmol/L|3.5-5.1||||F";
    const status = async (id: string) => (await db.labOrder.findUniqueOrThrow({ where: { id } })).status;
    const order = async (test: string) => (await orderLabs(who["dr.rao"], farhan.id, { tests: [test], priority: "ROUTINE" })).id;
    const [a, b] = [await order("Sodium"), await order("Potassium")];
    await importHl7(who.lab, { message: msg("TWO1", `OBR|1|${a}||2951-2^Sodium^LN`, na, `OBR|2|${b}||2823-3^Potassium^LN`, k) });
    const filed = await db.labResult.findMany({ where: { sourceMessageId: "TWO1" }, select: { testName: true, orderId: true } });
    expect(Object.fromEntries(filed.map((r) => [r.testName, r.orderId]))).toEqual({ Sodium: a, Potassium: b });
    expect([await status(a), await status(b)]).toEqual(["RESULTED", "RESULTED"]);

    // one test unfinished: its order stays open, the other closes
    const [c, d] = [await order("Sodium"), await order("Potassium")];
    await importHl7(who.lab, { message: msg("TWO2", `OBR|1|${c}||2951-2^Sodium^LN`, na, `OBR|2|${d}||2823-3^Potassium^LN${"|".repeat(21)}P`, k) });
    expect([await status(c), await status(d)]).toEqual(["RESULTED", "COLLECTED"]);

    // a result sent under no order number, in a message that names two orders, is filed on the chart but closes neither
    const [e, f] = [await order("Sodium"), await order("Potassium")];
    await importHl7(who.lab, { message: msg("TWO3", `OBR|1|${e}||24323-8^Panel^LN`, `OBR|2|${f}||24323-8^Panel^LN`, "OBR|3|||2951-2^Sodium^LN", na) });
    expect((await db.labResult.findFirstOrThrow({ where: { sourceMessageId: "TWO3" } })).orderId).toBeNull();
    expect([await status(e), await status(f)]).toEqual(["COLLECTED", "COLLECTED"]); // the laboratory has them in hand; neither is closed

    // a report in words and a result that cannot be filed as a number go to the order they were sent under, not to the first order in the message
    const [g, h] = [await order("Sodium"), await order("Potassium")];
    await importHl7(who.lab, { message: msg("TWO4", `OBR|1|${g}||2951-2^Sodium^LN`, na, `OBR|2|${h}||630-4^Urine culture^LN`, "OBX|1|ST|630-4^Urine culture^LN||No growth after 48 hours||||||F", "OBX|2|SN|564-5^Colony count^LN||>^100000") });
    expect((await db.labReport.findMany({ where: { orderId: { in: [g, h] } }, select: { orderId: true, testName: true } }))).toEqual([{ orderId: h, testName: "Urine culture" }]);
    expect((await db.unfiledResult.findMany({ where: { orderId: { in: [g, h] } }, select: { orderId: true } }))).toEqual([{ orderId: h }]);
    await db.labOrder.updateMany({ where: { id: { in: [d, e, f, g, h] } }, data: { status: "CANCELLED" } }); // leave the bench queue as it was found
  });
  it("says whose result is waiting on a restricted record, not what it is", async () => {
    await setRestricted(who["dr.rao"], farhan.id, true);
    const seen = (await mine(who["nurse.priya"]))[0];
    expect(seen).toMatchObject({ hidden: true, testName: "", reason: "", facility: "" });
    // that it would be critical is still said, and it still comes first: someone must open the chart today
    const urgent = await db.unfiledResult.create({ data: { patientId: farhan.id, testName: "Platelets", reason: "URGENT: if this is this record's Platelets it is 8 10^3/uL, a critical value. Reported as 8000", messageId: "CLOSEDURGENT" } });
    expect((await mine(who["nurse.priya"]))[0]).toMatchObject({ id: urgent.id, hidden: true, urgent: true, testName: "", reason: "" });
    await db.unfiledResult.delete({ where: { id: urgent.id } });
    const closed = (await reportsToReview(who["nurse.priya"])).rows.find((r) => r.patientId === farhan.id)!; // the report from the first message is still unread
    expect(closed).toMatchObject({ hidden: true, testName: "", text: "", isolates: [] });
    await expect(reportsFor(who["nurse.priya"], farhan.id)).rejects.toEqual(status(423));
    await expect(acknowledgeReport(who["dr.rao"], closed.id)).rejects.toEqual(status(423));
    await expect(unfiledHistory(who["nurse.priya"], farhan.id)).rejects.toEqual(status(423));
    await expect(unfiledResults(who["nurse.priya"], farhan.id)).rejects.toEqual(status(423));
    await expect(resolveUnfiled(who["dr.rao"], seen.id, { resolution: "Entered by hand" }), "even the physician must open the record first").rejects.toEqual(status(423));
    await breakGlass(who["dr.rao"], farhan.id, { reason: "Lifting the restriction after the test" });
    await setRestricted(who["dr.rao"], farhan.id, false);
  });
});

describe("a high-alert medicine", () => {
  let stayId: string, insulin: string;
  const nurse = () => who["nurse.priya"], doctor = () => who["dr.rao"];

  beforeAll(async () => {
    await ward.createWard(who.admin, { name: "Safety Test Ward", kind: "GENERAL", beds: 1 });
    const bed = (await ward.freeBeds(nurse())).find((b) => b.label.startsWith("Safety Test Ward"))!;
    stayId = (await ward.admit(nurse(), farhan.id, { bedId: bed.id, reason: "Second-check test" })).id;
    insulin = (await db.medicationRequest.create({ data: { patientId: farhan.id, medicationCode: "insulin glargine", medicationDisplay: "Insulin glargine 100 units/mL", dosageInstruction: "10 units at night" } })).id;
  });

  it("is marked on the round with how its timing was read", async () => {
    const line = (await nursing.nursingChart(nurse(), stayId)).lines.find((l) => l.id === insulin)!;
    expect(line).toMatchObject({ highAlert: "insulin", readAs: "once a day (every 24 hours)", check: undefined });
  });

  it("cannot be recorded as given without a second person's check, and that person cannot be the one who asked", async () => {
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN" })).rejects.toThrow(/high-alert medicine \(insulin\)/);
    const check = await nursing.requestDoseCheck(nurse(), stayId, insulin);
    expect((await nursing.requestDoseCheck(nurse(), stayId, insulin)).id).toBe(check.id); // asking twice is one request
    await expect(nursing.confirmDoseCheck(nurse(), check.id), "checking your own request").rejects.toEqual(status(403));
    await expect(nursing.confirmDoseCheck(who.pharmacy, check.id)).rejects.toEqual(status(403));
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN" }), "asked but not yet checked").rejects.toEqual(status(409));
    await nursing.confirmDoseCheck(doctor(), check.id);
    await expect(nursing.confirmDoseCheck(doctor(), check.id)).rejects.toEqual(status(409)); // once
    await expect(nursing.recordDose(doctor(), stayId, insulin, { status: "GIVEN" }), "the checker recording it themselves is not independent").rejects.toEqual(status(409));
    expect((await nursing.nursingChart(nurse(), stayId)).lines.find((l) => l.id === insulin)!.check).toMatchObject({ checkedBy: doctor().name, askedByMe: true });
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN", reason: "Any reason written for another question" }), "an ordinary reason does not waive the check").resolves.toMatchObject({ status: "GIVEN", secondCheck: `second check by ${doctor().name}` });
    const dose = await db.medicationAdministration.findFirstOrThrow({ where: { medicationRequestId: insulin }, orderBy: { recordedAt: "desc" } });
    expect((await db.doseCheck.findUniqueOrThrow({ where: { id: check.id } })).usedAt).not.toBeNull();
    expect((await db.auditEvent.findFirstOrThrow({ where: { resourceId: dose.id, action: "mar.given" } })).outcomeDescription).toContain(`second check by ${doctor().name}`);
  });

  it("uses a check once; a reason for something else never waives it; and a dose with no second person says so on the dose", async () => {
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: insulin } }); // so the next dose is not also "early"
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN" }), "the earlier check was used up").rejects.toEqual(status(409));
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN", reason: "Prescriber confirmed the early dose by phone" }), "the reason box is for other questions").rejects.toEqual(status(409));
    // a check that was confirmed is spent when the dose is then held: the patient's state changed
    const spare = await nursing.requestDoseCheck(nurse(), stayId, insulin);
    await nursing.confirmDoseCheck(doctor(), spare.id);
    expect((await nursing.requestDoseCheck(nurse(), stayId, insulin)).id, "no second, spare check while one is ready").toBe(spare.id);
    await nursing.recordDose(nurse(), stayId, insulin, { status: "HELD", reason: "Blood sugar 3.4 mmol/L" });
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN", reason: "Sugar now 9.1 mmol/L, prescriber agrees" })).rejects.toEqual(status(409));
    const dose = await nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN", reason: "Sugar now 9.1 mmol/L, prescriber agrees", soloReason: "Night shift, no second nurse or doctor on the ward" });
    expect(dose.secondCheck).toBe("NO second check: Night shift, no second nurse or doctor on the ward");
    expect((await nursing.nursingChart(nurse(), stayId)).history[0].secondCheck).toContain("NO second check");
    expect((await db.auditEvent.findFirstOrThrow({ where: { resourceId: dose.id, action: "mar.given" } })).outcomeDescription).toContain("NO second check");
    // Two people ask at the same moment: one request, not two. And a spare that did exist is spent by the dose, so it cannot authorise the next one.
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: insulin } });
    const [a, b] = await Promise.all([nursing.requestDoseCheck(nurse(), stayId, insulin), nursing.requestDoseCheck(doctor(), stayId, insulin)]);
    expect(a.id).toBe(b.id);
    const extra = await db.doseCheck.create({ data: { admissionId: stayId, patientId: farhan.id, medicationRequestId: insulin, requestedById: nurse().id, requestedByName: nurse().name, checkedById: doctor().id, checkedByName: doctor().name, checkedAt: new Date() } });
    const asker = a.requestedById === nurse().id ? nurse() : doctor(), other = asker === nurse() ? doctor() : nurse();
    await nursing.confirmDoseCheck(other, a.id);
    await nursing.recordDose(asker, stayId, insulin, { status: "GIVEN" });
    expect((await db.doseCheck.findUniqueOrThrow({ where: { id: extra.id } })).usedAt, "the spare went with the dose").not.toBeNull();
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: insulin } });
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN" }), "nothing is left to authorise another dose").rejects.toEqual(status(409));
    // a dose charted late may not lean on a check made after it was given, and does not use that check up
    const { admittedAt } = await db.admission.findUniqueOrThrow({ where: { id: stayId } });
    await db.admission.update({ where: { id: stayId }, data: { admittedAt: new Date(Date.now() - 30 * 3600_000) } });
    await db.medicationRequest.update({ where: { id: insulin }, data: { authoredOn: new Date(Date.now() - 30 * 3600_000) } });
    const later = await nursing.requestDoseCheck(nurse(), stayId, insulin);
    await nursing.confirmDoseCheck(doctor(), later.id);
    const hourAgo = new Date(Date.now() - 3600_000).toISOString();
    await expect(nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN", at: hourAgo }), "checked now, given an hour ago").rejects.toEqual(status(409));
    expect((await nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN", at: hourAgo, soloReason: "Given alone at the time, charted afterwards" })).secondCheck).toContain("NO second check");
    expect((await db.doseCheck.findUniqueOrThrow({ where: { id: later.id } })).usedAt, "the later check is still there for the next dose").toBeNull();
    // ...while a check confirmed just before the dose was given still counts when the dose is charted late
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: insulin } });
    await db.doseCheck.update({ where: { id: later.id }, data: { requestedAt: new Date(Date.now() - 65 * 60_000), checkedAt: new Date(Date.now() - 62 * 60_000) } });
    expect((await nursing.recordDose(nurse(), stayId, insulin, { status: "GIVEN", at: hourAgo })).secondCheck).toBe(`second check by ${doctor().name}`);
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: insulin } });
    await db.admission.update({ where: { id: stayId }, data: { admittedAt } }); // later tests count from the real admission
    // an ordinary medicine never asks for a check
    const plain = await db.medicationRequest.create({ data: { patientId: farhan.id, medicationCode: "paracetamol", medicationDisplay: "Paracetamol 500 mg tablet", dosageInstruction: "1-0-1" } });
    await expect(nursing.requestDoseCheck(nurse(), stayId, plain.id)).rejects.toEqual(status(400));
    expect((await nursing.recordDose(nurse(), stayId, plain.id, { status: "GIVEN" })).status).toBe("GIVEN");
    expect((await nursing.roundSummary(nurse()))[stayId].untimed).toBeGreaterThanOrEqual(1); // "1-0-1" is not read, and the board says so (his seeded inhaler wording is another)
  });

  it("writes a structured prescription from its fields, and the round follows its times of day", async () => {
    const order = { drug: "Amoxicillin 500 mg capsule", doseAmount: "500", doseUnit: "mg", route: "ORAL", frequency: "TDS", times: "6, 14:00, 22.00", durationDays: "5", instructions: "with food" };
    expect((await prescribe(doctor(), farhan.id, order)).ok).toBe(true);
    const row = await db.medicationRequest.findFirstOrThrow({ where: { patientId: farhan.id, medicationDisplay: order.drug } });
    expect(row).toMatchObject({ dosageInstruction: "500 mg by mouth three times a day at 06:00, 14:00 and 22:00 for 5 days; with food", doseAmount: 500, doseUnit: "mg", route: "ORAL", frequency: "TDS", scheduledTimes: ["06:00", "14:00", "22:00"], durationDays: 5, duration: "5 days", genericName: "amoxicillin", highAlert: null });
    const line = (await nursing.nursingChart(nurse(), stayId)).lines.find((l) => l.id === row.id)!;
    expect(line).toMatchObject({ structured: true, highAlert: null, unrecognised: false, readAs: "500 mg by mouth three times a day at 06:00, 14:00 and 22:00 for 5 days" });
    // fields that disagree are refused, not guessed at
    await expect(prescribe(doctor(), farhan.id, { ...order, times: "08:00" })).rejects.toThrow(/3 time/);
    await expect(prescribe(doctor(), farhan.id, { ...order, times: "morning" })).rejects.toThrow(/hours and minutes/);
    await expect(prescribe(doctor(), farhan.id, { ...order, doseAmount: "" })).rejects.toThrow(/dose/);
    await expect(prescribe(doctor(), farhan.id, { ...order, route: "MOUTH" })).rejects.toThrow(/route/);
    await expect(prescribe(doctor(), farhan.id, { drug: "Amoxicillin 250 mg capsule" })).rejects.toThrow(/how often/);
    // only when needed: an interval, and the round refuses a dose sooner than that
    expect((await prescribe(doctor(), farhan.id, { drug: "Ondansetron 4 mg tablet", doseAmount: "4", doseUnit: "mg", route: "ORAL", asNeeded: "on", minIntervalHours: "8" })).ok).toBe(true);
    const prn = await db.medicationRequest.findFirstOrThrow({ where: { patientId: farhan.id, medicationDisplay: "Ondansetron 4 mg tablet" } });
    expect(prn).toMatchObject({ asNeeded: true, minIntervalHours: 8, dosageInstruction: "4 mg by mouth only when needed, at least 8 hours apart" });
    await nursing.recordDose(nurse(), stayId, prn.id, { status: "GIVEN" });
    await expect(nursing.recordDose(nurse(), stayId, prn.id, { status: "GIVEN" }), "a second dose inside the interval needs a reason").rejects.toEqual(status(409));
    // the route field alone makes an injection high-alert, whatever the words say
    expect((await prescribe(doctor(), farhan.id, { drug: "Potassium chloride 20 mmol", doseAmount: "20", doseUnit: "mmol", route: "IV", frequency: "STAT", overrideReason: "Potassium 2.9 mmol/L, monitored bed" })).ok).toBe(true);
    const kcl = await db.medicationRequest.findFirstOrThrow({ where: { patientId: farhan.id, medicationDisplay: "Potassium chloride 20 mmol" } });
    expect(kcl).toMatchObject({ highAlert: true, highAlertBasis: "high-alert: injected potassium" });
    await expect(nursing.recordDose(nurse(), stayId, kcl.id, { status: "GIVEN" })).rejects.toThrow(/high-alert medicine \(injected potassium\)/);
    await db.medicationRequest.updateMany({ where: { id: { in: [row.id, prn.id, kcl.id] } }, data: { status: "STOPPED" } });
  });

  it("does not let a name it has never seen pass without someone saying what it is", async () => {
    const unknown = { drug: "Zyxomab 10 mg tablet", instructions: "1 tablet once a day" };
    const asked = await prescribe(doctor(), farhan.id, unknown);
    expect(asked).toMatchObject({ ok: false, needsIdentity: true });
    expect(await db.medicationRequest.count({ where: { medicationDisplay: unknown.drug } }), "nothing is written until the question is answered").toBe(0);
    expect(await prescribe(doctor(), farhan.id, { ...unknown, highAlertDeclared: "no" }), '"not high-alert" about a name nothing knows needs the ingredient it is said about').toMatchObject({ ok: false, needsIdentity: true });
    // the prescriber says it is not high-alert: recorded with their name, and the round asks for no check
    expect((await prescribe(doctor(), farhan.id, { ...unknown, generic: "zyxomab", highAlertDeclared: "no" })).ok).toBe(true);
    const plain = await db.medicationRequest.findFirstOrThrow({ where: { medicationDisplay: unknown.drug } });
    expect(plain).toMatchObject({ highAlert: false, genericName: "zyxomab" });
    expect(plain.highAlertBasis).toContain(`stated not to be high-alert by ${doctor().name}`);
    expect((await nursing.recordDose(nurse(), stayId, plain.id, { status: "GIVEN" })).status).toBe("GIVEN");
    // ...or that it is: the round then asks for the check
    expect((await prescribe(doctor(), farhan.id, { drug: "Quorvex 5 mg injection", instructions: "5 mg once a day", generic: "quorvex", highAlertDeclared: "yes" })).ok).toBe(true);
    const marked = await db.medicationRequest.findFirstOrThrow({ where: { medicationDisplay: "Quorvex 5 mg injection" } });
    await expect(nursing.recordDose(nurse(), stayId, marked.id, { status: "GIVEN" })).rejects.toThrow(/high-alert medicine \(marked high-alert by the prescriber\)/);
    // saying a brand holds an opioid cannot be combined with "not high-alert": the published class wins
    expect((await prescribe(doctor(), farhan.id, { drug: "Painex Forte tablet", instructions: "1 tablet twice a day", generic: "tramadol 37.5 mg + paracetamol", highAlertDeclared: "no", overrideReason: "Checking how the brand is classified" })).ok).toBe(true);
    const opioid = await db.medicationRequest.findFirstOrThrow({ where: { medicationDisplay: "Painex Forte tablet" } });
    expect(opioid).toMatchObject({ highAlert: true, highAlertBasis: "high-alert: opioid" });
    await expect(nursing.recordDose(nurse(), stayId, opioid.id, { status: "GIVEN" })).rejects.toThrow(/high-alert medicine \(opioid\)/);
    // a prescription written before this version, or by another route, with a name nothing recognises: handled as high-alert
    const legacy = await db.medicationRequest.create({ data: { patientId: farhan.id, medicationCode: "morcontin", medicationDisplay: "Morcontin 10 mg", dosageInstruction: "1-0-1" } });
    const line = (await nursing.nursingChart(nurse(), stayId)).lines.find((l) => l.id === legacy.id)!;
    expect(line).toMatchObject({ unrecognised: true });
    await expect(nursing.recordDose(nurse(), stayId, legacy.id, { status: "GIVEN" })).rejects.toThrow(/needs a second check: its name is not one this system recognises/);
    const check = await nursing.requestDoseCheck(nurse(), stayId, legacy.id);
    await nursing.confirmDoseCheck(doctor(), check.id);
    expect((await nursing.recordDose(nurse(), stayId, legacy.id, { status: "GIVEN" })).status).toBe("GIVEN");
    await db.medicationRequest.updateMany({ where: { id: { in: [plain.id, marked.id, opioid.id] } }, data: { status: "STOPPED" } });

    // The clinic's own list settles it for everyone: the pharmacist says what the brand contains
    for (const a of [nurse(), who.lab, who.frontdesk, who.admin]) await expect(formulary.saveMedicineName(a, { name: "Morcontin", generic: "morphine", highAlert: "on" })).rejects.toEqual(status(403));
    await expect(formulary.saveMedicineName(who.pharmacy, { name: "Morcontin + Zerodol", generic: "morphine" }), "one name at a time").rejects.toEqual(status(400));
    await formulary.saveMedicineName(who.pharmacy, { name: "Tab. Morcontin 10 mg", generic: "Morphine" });
    await formulary.saveMedicineName(who.pharmacy, { name: "Zerodol", generic: "aceclofenac" });
    expect((await formulary.medicineNames(who.pharmacy, "morc")).rows).toEqual([expect.objectContaining({ name: "morcontin", generic: "morphine", highAlert: false, addedByName: who.pharmacy.name })]);
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: legacy.id } });
    await expect(nursing.recordDose(nurse(), stayId, legacy.id, { status: "GIVEN" }), "the list says morphine, and morphine is an opioid even though nobody ticked high-alert").rejects.toThrow(/high-alert medicine \(opioid\)/);
    const zerodol = { drug: "Zerodol 100 mg tablet", instructions: "1 tablet twice a day after food" };
    const checked = await prescribe(doctor(), farhan.id, zerodol); // no question about the name this time; the brand is checked as aceclofenac against his record
    expect(checked.ok ? undefined : checked.needsIdentity).toBeUndefined();
    expect(JSON.stringify(checked.alerts), "the alerts are about the ingredient the list gave").toMatch(/aceclofenac/i);
    expect(await prescribe(doctor(), farhan.id, { ...zerodol, overrideReason: "Short course, kidney function checked this week" })).toMatchObject({ ok: true });
    const listed = await db.medicationRequest.findFirstOrThrow({ where: { medicationDisplay: "Zerodol 100 mg tablet" } });
    expect(listed, "what the list says is not stored as anyone's decision: it is read again at the bedside").toMatchObject({ genericName: "aceclofenac", highAlert: null, highAlertBasis: "recognised from the clinic's medicine list" });
    // At the bedside the brand is checked as what it contains: his aspirin allergy covers aceclofenac, the prescriber overrode it, so the nurse gives a reason
    const confirmed = { status: "GIVEN", reason: "Confirmed with the prescriber" };
    await expect(nursing.recordDose(nurse(), stayId, listed.id, { status: "GIVEN" })).rejects.toThrow(/Same class as documented allergy.*overrode this alert/);
    expect((await nursing.recordDose(nurse(), stayId, listed.id, confirmed)).status).toBe("GIVEN");
    expect(await db.auditEvent.count({ where: { action: "formulary.save" } })).toBe(2);
    // A wrong entry on the list is corrected by removing it: the prescriptions written meanwhile stop being trusted
    const entry = (await formulary.medicineNames(who.pharmacy, "zerodol")).rows[0];
    await formulary.removeMedicineName(who.pharmacy, entry.id);
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: listed.id } });
    await expect(nursing.recordDose(nurse(), stayId, listed.id, confirmed), "the name is unknown again, so it is handled as high-alert").rejects.toThrow(/needs a second check: its name is not one this system recognises/);
    // What the brand contains counts at the bedside: an allergy recorded after prescribing still stops the dose
    await formulary.saveMedicineName(who.pharmacy, { name: "Zerodol", generic: "aceclofenac" });
    const allergy = await db.allergyIntolerance.create({ data: { patientId: farhan.id, code: "aceclofenac", codeDisplay: "Aceclofenac" } });
    await expect(nursing.recordDose(nurse(), stayId, listed.id, confirmed), "the override was of the aspirin alert, not this one").rejects.toThrow(/allergy to aceclofenac.*Do not give it/i);
    await db.allergyIntolerance.delete({ where: { id: allergy.id } });
    // A course written for a number of days is not due after them
    const course = await db.medicationRequest.create({ data: { patientId: farhan.id, medicationCode: "amoxicillin", medicationDisplay: "Amoxicillin 500 mg capsule", dosageInstruction: "500 mg by mouth three times a day at 06:00, 14:00 and 22:00 for 2 days", doseAmount: 500, doseUnit: "mg", route: "ORAL", frequency: "TDS", scheduledTimes: ["06:00", "14:00", "22:00"], durationDays: 2, authoredOn: new Date(Date.now() - 3 * 86_400_000) } });
    expect((await nursing.nursingChart(nurse(), stayId)).lines.find((l) => l.id === course.id)).toMatchObject({ state: "done", ended: expect.any(Date) });
    await expect(nursing.recordDose(nurse(), stayId, course.id, { status: "GIVEN" })).rejects.toThrow(/course of 2 day\(s\) ended/);
    await db.medicationRequest.update({ where: { id: course.id }, data: { status: "STOPPED" } });
    await db.medicationRequest.updateMany({ where: { id: { in: [legacy.id, listed.id] } }, data: { status: "STOPPED" } });
  });
  it("keeps a time of day nobody recorded on the round after the next dose falls due, until someone says what happened to it", async () => {
    const minute = (ms: number) => { const d = new Date(Date.now() - ms); d.setSeconds(0, 0); return d; };
    const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    const [earlier, now] = [minute(6 * 3600_000), minute(0)]; // one time six hours ago, one right now
    const admitted = (await db.admission.findUniqueOrThrow({ where: { id: stayId } })).admittedAt;
    await db.admission.update({ where: { id: stayId }, data: { admittedAt: new Date(Date.now() - 8 * 3600_000) } }); // on the ward since before the earlier time
    const med = await db.medicationRequest.create({ data: { patientId: farhan.id, medicationCode: "pantoprazole", medicationDisplay: "Pantoprazole 40 mg tablet", dosageInstruction: `40 mg by mouth twice a day at ${hhmm(earlier)} and ${hhmm(now)}`, doseAmount: 40, doseUnit: "mg", route: "ORAL", frequency: "BD", scheduledTimes: [hhmm(earlier), hhmm(now)].sort(), authoredOn: new Date(Date.now() - 8 * 3600_000) } });
    const line = async () => (await nursing.nursingChart(nurse(), stayId)).lines.find((l) => l.id === med.id)!;
    const overdueBefore = (await nursing.roundSummary(nurse()))[stayId].overdue;
    expect(await line()).toMatchObject({ state: "due", dueAt: now, missed: [earlier] });
    expect(overdueBefore).toBeGreaterThanOrEqual(1); // the board counts it as overdue although the dose showing is only due

    // the dose due now is given: the earlier time is still there, now as the overdue dose
    await expect(nursing.recordDose(nurse(), stayId, med.id, { status: "GIVEN" }), "a record that names no time, while a time waits, comes from a page loaded before it fell due").rejects.toThrow(/Reload the page and say which dose/);
    expect((await nursing.recordDose(nurse(), stayId, med.id, { status: "GIVEN", slot: now.toISOString() })).dueAt).toEqual(now);
    expect(await line()).toMatchObject({ state: "overdue", dueAt: earlier, missed: [] });
    await db.medicationAdministration.deleteMany({ where: { medicationRequestId: med.id } });

    // answering the earlier time needs a reason, closes only that time, and cannot be done twice
    await expect(nursing.recordDose(nurse(), stayId, med.id, { status: "GIVEN", slot: earlier.toISOString() })).rejects.toThrow(/Say what happened to the .* dose/);
    const held = await nursing.recordDose(nurse(), stayId, med.id, { status: "HELD", slot: earlier.toISOString(), reason: "Patient was in theatre; prescriber told" });
    expect(held.dueAt).toEqual(earlier);
    expect(await line()).toMatchObject({ state: "due", dueAt: now, missed: [] });
    await expect(nursing.recordDose(nurse(), stayId, med.id, { status: "HELD", slot: earlier.toISOString(), reason: "again" })).rejects.toThrow(/already has a record/);
    // the screen names the time it is showing, and a plain record answers that time
    expect((await line()).slot).toEqual(now);
    const given = await nursing.recordDose(nurse(), stayId, med.id, { status: "GIVEN", slot: now.toISOString() });
    expect((await line()).state).toBe("not-due");
    // a page left open by a second nurse cannot record the same time again, and the database itself allows one record for one time
    await expect(nursing.recordDose(nurse(), stayId, med.id, { status: "HELD", slot: now.toISOString(), reason: "stale page" })).rejects.toThrow(/already has a record/);
    await expect(db.medicationAdministration.create({ data: { admissionId: stayId, patientId: farhan.id, medicationRequestId: med.id, drug: given.drug, status: "HELD", dueAt: now, recordedById: who["nurse.priya"].id, recordedByName: "x" } })).rejects.toMatchObject({ code: "P2002" });
    expect((await nursing.roundSummary(nurse()))[stayId].overdue).toBe(overdueBefore - 1);
    await db.medicationRequest.update({ where: { id: med.id }, data: { status: "STOPPED" } });

    // a course that has ended still shows a time inside it that nobody recorded, and that time can still be answered
    const last = minute(3 * 3600_000);
    const over = await db.medicationRequest.create({ data: { patientId: farhan.id, medicationCode: "azithromycin", medicationDisplay: "Azithromycin 500 mg tablet", dosageInstruction: `500 mg by mouth once a day at ${hhmm(last)} for 2 days`, doseAmount: 500, doseUnit: "mg", route: "ORAL", frequency: "OD", scheduledTimes: [hhmm(last)], durationDays: 2, authoredOn: new Date(Date.now() - 50 * 3600_000) } });
    const ended = async () => (await nursing.nursingChart(nurse(), stayId)).lines.find((l) => l.id === over.id)!;
    expect(await ended()).toMatchObject({ state: "overdue", dueAt: last, slot: last, ended: expect.any(Date) });
    await expect(nursing.recordDose(nurse(), stayId, over.id, { status: "GIVEN", slot: last.toISOString() }), "whatever is recorded after the course ended is recorded late").rejects.toThrow(/Say what happened to the .* dose/);
    expect((await nursing.recordDose(nurse(), stayId, over.id, { status: "GIVEN", slot: last.toISOString(), reason: "Given at the time; charted late after the ward round" })).dueAt).toEqual(last);
    expect(await ended()).toMatchObject({ state: "done" });
    await db.medicationRequest.update({ where: { id: over.id }, data: { status: "STOPPED" } });

    // yesterday evening's dose has no record, this morning's was given, tonight's is 70 minutes away (its window opens an hour before): tonight's dose is offered beside yesterday's and filed under its own time
    const [lastNight, morning, tonight] = [minute(1370 * 60_000), minute(650 * 60_000), minute(-70 * 60_000)];
    await db.admission.update({ where: { id: stayId }, data: { admittedAt: new Date(Date.now() - 30 * 3600_000) } });
    const bd = await db.medicationRequest.create({ data: { patientId: farhan.id, medicationCode: "metoprolol", medicationDisplay: "Metoprolol 25 mg tablet", dosageInstruction: `25 mg by mouth twice a day at ${hhmm(morning)} and ${hhmm(tonight)}`, doseAmount: 25, doseUnit: "mg", route: "ORAL", frequency: "BD", scheduledTimes: [hhmm(morning), hhmm(tonight)].sort(), authoredOn: new Date(Date.now() - 30 * 3600_000) } });
    await db.medicationAdministration.create({ data: { admissionId: stayId, patientId: farhan.id, medicationRequestId: bd.id, drug: bd.medicationDisplay, status: "GIVEN", dueAt: morning, recordedAt: new Date(morning.getTime() - 30 * 60_000), recordedById: who["nurse.priya"].id, recordedByName: "Priya Nair" } });
    const evening = async () => (await nursing.nursingChart(nurse(), stayId)).lines.find((l) => l.id === bd.id)!;
    expect(await evening()).toMatchObject({ state: "overdue", dueAt: lastNight, slot: lastNight, ahead: tonight });
    await expect(nursing.recordDose(nurse(), stayId, bd.id, { status: "GIVEN", slot: lastNight.toISOString() }), "last night's time needs its own explanation").rejects.toThrow(/Say what happened to the .* dose/);
    await expect(nursing.recordDose(nurse(), stayId, bd.id, { status: "GIVEN", slot: tonight.toISOString(), at: new Date(Date.now() - 6 * 3600_000).toISOString() }), "a time written in by hand must fit the dose it is filed under").rejects.toThrow(/too early to be the/);
    expect((await nursing.recordDose(nurse(), stayId, bd.id, { status: "GIVEN", slot: tonight.toISOString() })).dueAt, "tonight's dose is filed as tonight's, with no reason asked").toEqual(tonight);
    expect(await evening(), "last night's time still waits; tonight's will not come due again").toMatchObject({ state: "overdue", dueAt: lastNight, ahead: undefined });
    await db.medicationRequest.update({ where: { id: bd.id }, data: { status: "STOPPED" } });

    // a course whose end fell inside its last dose's window: that dose is on time, so no reason is asked
    const lastDose = minute(3600_000);
    const short = await db.medicationRequest.create({ data: { patientId: farhan.id, medicationCode: "ondansetron", medicationDisplay: "Ondansetron 4 mg tablet", dosageInstruction: `4 mg by mouth once a day at ${hhmm(lastDose)} for 1 day`, doseAmount: 4, doseUnit: "mg", route: "ORAL", frequency: "OD", scheduledTimes: [hhmm(lastDose)], durationDays: 1, authoredOn: new Date(Date.now() - 24.5 * 3600_000) } });
    expect((await nursing.recordDose(nurse(), stayId, short.id, { status: "GIVEN", slot: lastDose.toISOString() })).dueAt).toEqual(lastDose);
    await expect(nursing.recordDose(nurse(), stayId, short.id, { status: "GIVEN", at: new Date(Date.now() - 45 * 60_000).toISOString() }), "a hand-entered time does not add a dose to an ended course with fixed times").rejects.toThrow(/ended on/);
    await db.medicationRequest.update({ where: { id: short.id }, data: { status: "STOPPED" } });

    // both doses of a two-day course have their record and the course ends in an hour: one more dose needs a reason
    const second = minute(22.5 * 3600_000);
    const full = await db.medicationRequest.create({ data: { patientId: farhan.id, medicationCode: "prednisolone", medicationDisplay: "Prednisolone 5 mg tablet", dosageInstruction: `5 mg by mouth once a day at ${hhmm(second)} for 2 days`, doseAmount: 5, doseUnit: "mg", route: "ORAL", frequency: "OD", scheduledTimes: [hhmm(second)], durationDays: 2, authoredOn: new Date(Date.now() - 47 * 3600_000) } });
    await db.medicationAdministration.create({ data: { admissionId: stayId, patientId: farhan.id, medicationRequestId: full.id, drug: full.medicationDisplay, status: "GIVEN", dueAt: second, recordedAt: new Date(second.getTime() + 5 * 60_000), recordedById: who["nurse.priya"].id, recordedByName: "Priya Nair" } });
    expect((await nursing.nursingChart(nurse(), stayId)).lines.find((l) => l.id === full.id)).toMatchObject({ state: "not-due", slot: undefined });
    await expect(nursing.recordDose(nurse(), stayId, full.id, { status: "GIVEN" })).rejects.toThrow(/Every dose of this course/);
    await db.medicationRequest.update({ where: { id: full.id }, data: { status: "STOPPED" } });
    await db.admission.update({ where: { id: stayId }, data: { admittedAt: admitted } });
  });
});

describe("checking an ABHA number in practice mode", () => {
  it("records the check as practice, refuses a code asked for another number, and forgets the check when the number changes", async () => {
    const abdm = await import("@/server/abdm");
    const p = await db.patient.findFirstOrThrow({ where: { abhaId: null, deletedAt: null }, include: { telecoms: true } });
    await expect(abdm.startAbhaCheck(who.frontdesk, p.id)).rejects.toThrow(/Save the patient's ABHA number first/);
    await db.patient.update({ where: { id: p.id }, data: { abhaId: "91000000000017" } });
    await expect(abdm.startAbhaCheck(who.admin, p.id)).rejects.toThrow(/permission/);
    const { txnId, hint } = await abdm.startAbhaCheck(who.frontdesk, p.id);
    expect(hint).toContain("Practice mode");
    await expect(abdm.finishAbhaCheck(who.frontdesk, p.id, { txnId, otp: "000000" })).rejects.toThrow(/not right/);
    await expect(abdm.finishAbhaCheck(who.frontdesk, p.id, { txnId: "practice.91000000000025", otp: "123456" })).rejects.toThrow(/different ABHA number/);
    expect((await db.patient.findUniqueOrThrow({ where: { id: p.id } })).abhaVerifiedAt).toBeNull();
    expect(await abdm.finishAbhaCheck(who.frontdesk, p.id, { txnId, otp: "123456" })).toEqual({ differences: [], practice: true });
    expect(await db.patient.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ abhaVerifiedVia: "practice", abhaVerifiedAt: expect.any(Date) });
    expect(await db.auditEvent.count({ where: { action: "abha.checked", patientId: p.id } })).toBe(1);
    expect(await db.auditEvent.count({ where: { action: "abha.check_failed", patientId: p.id } }), "a wrong code and an answer for another number are each on the audit log").toBe(2);
    expect((await db.patient.findUniqueOrThrow({ where: { id: p.id } })).abhaCheckNote, "the practice answer sends no name, so nothing differed").toBeNull();
    // a new number has not been checked
    await db.patient.update({ where: { id: p.id }, data: { abhaVerifiedAt: new Date(), abhaVerifiedVia: "ABDM sandbox" } });
    const { updatePatient } = await import("@/server/patients");
    const same = { firstName: p.firstName, lastName: p.lastName, dateOfBirth: p.dateOfBirth.toISOString().slice(0, 10), gender: p.gender, preferredLanguage: p.preferredLanguage };
    await updatePatient(who.frontdesk, p.id, { ...same, abhaId: "91-0000-0000-0017" });
    expect((await db.patient.findUniqueOrThrow({ where: { id: p.id } })).abhaVerifiedVia).toBe("ABDM sandbox"); // same number, written with hyphens
    await updatePatient(who.frontdesk, p.id, { ...same, abhaId: "91000000000033" });
    expect(await db.patient.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ abhaVerifiedAt: null, abhaVerifiedVia: null });
    await db.patient.update({ where: { id: p.id }, data: { abhaId: null } });
  });
});

describe("names loaded from a licensed medicine list", () => {
  it("are added and updated, never over a name the clinic entered, and then recognised when prescribing", async () => {
    await formulary.saveMedicineName(who.pharmacy, { name: "Handmade", generic: "metformin" });
    const rows = [{ name: "glartest", generic: "insulin glargine" }, { name: "handmade", generic: "something else" }];
    expect(await formulary.loadMedicineNames(db, rows, "synthetic list")).toEqual({ added: 1, updated: 0, kept: 1, removed: 0 });
    expect(await formulary.loadMedicineNames(db, [{ name: "glartest", generic: "insulin glargine + lixisenatide" }], "synthetic list 2")).toEqual({ added: 0, updated: 1, kept: 0, removed: 0 });
    // a later release of the same list that no longer gives a name takes it out; the clinic's own entry stays
    expect(await formulary.loadMedicineNames(db, [{ name: "oldtest", generic: "paracetamol" }], "synthetic list 3")).toMatchObject({ added: 1 });
    expect(await formulary.loadMedicineNames(db, [], "synthetic list 3")).toMatchObject({ removed: 1 });
    // a later release of the same list (the words before the comma) takes out what it no longer has and relabels what it keeps
    await formulary.loadMedicineNames(db, [{ name: "keptest", generic: "ibuprofen" }, { name: "gonetest", generic: "nimesulide" }], "Test list, release 1");
    expect(await formulary.loadMedicineNames(db, [{ name: "keptest", generic: "ibuprofen" }], "Test list, release 2")).toMatchObject({ added: 0, removed: 1 });
    expect(await db.medicineName.findMany({ where: { name: { in: ["keptest", "gonetest"] } }, select: { name: true, source: true } })).toEqual([{ name: "keptest", source: "Test list, release 2" }]);
    await db.medicineName.deleteMany({ where: { name: "keptest" } });
    expect(await db.medicineName.count({ where: { name: { in: ["oldtest", "handmade", "glartest"] } } })).toBe(2);
    const list = await db.medicineName.findMany({ where: { name: { in: ["glartest", "handmade"] } }, orderBy: { name: "asc" }, select: { name: true, generic: true, source: true, highAlert: true } });
    expect(list).toEqual([{ name: "glartest", generic: "insulin glargine + lixisenatide", source: "synthetic list 2", highAlert: false }, { name: "handmade", generic: "metformin", source: "clinic", highAlert: false }]);
    // the loaded brand is now known for what it contains: insulin, so high-alert by the rules, not by a flag in the file
    expect(await formulary.identifyMedicine("Glartest 100 units/mL", null, "SUBCUT")).toMatchObject({ needsAnswer: false, genericName: "insulin glargine + lixisenatide", highAlert: true, basis: expect.stringContaining("insulin") });
    await db.medicineName.deleteMany({ where: { name: { in: ["glartest", "handmade"] } } });
  });
});

describe("what a patient sees of a hospital stay", () => {
  it("shows the discharge summary and follow-up to that patient only, once the stay has ended", async () => {
    expect(await ownStays(who["farhan.khan"])).toHaveLength(0); // still admitted
    const stay = await db.admission.findFirstOrThrow({ where: { patientId: farhan.id, status: "ADMITTED" } });
    await ward.discharge(who["dr.rao"], stay.id, { disposition: "HOME", dischargeSummary: "Admitted for the second-check test. Well on discharge.", followUp: "Clinic in two weeks" });
    const mine = await ownStays(who["farhan.khan"]);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ followUp: "Clinic in two weeks", dischargedByName: who["dr.rao"].name });
    expect((await ownStays(who["asha.verma"])).some((s) => s.id === stay.id)).toBe(false);
    await expect(ownStays(who["dr.rao"])).rejects.toEqual(status(403));
  });
});

describe("account resets and the audit log", () => {
  it("does not count an approver the requester opened alone as a second person until the server vouches for it", async () => {
    // What a lone administrator could do before a second person existed: open a physician account and keep its password
    const puppet = await db.user.create({ data: { name: "Dr. Second Hat", email: "second.hat@sanativa.health", role: "PHYSICIAN", password: "x", createdById: who.admin.id } });
    const actor: Actor = { id: puppet.id, name: puppet.name!, role: "PHYSICIAN" };
    const made = await admin.createUser(who.admin, { name: "Puppet Target", email: "puppet.target@sanativa.health", role: "NURSE" });
    const target = await db.user.findUniqueOrThrow({ where: { email: made.email } });
    const request = (await db.accountRequest.findFirstOrThrow({ where: { userId: target.id, decidedAt: null } })).id;
    await expect(admin.decideAccountRequest(actor, request, true)).rejects.toThrow(/opened the other's account alone/);
    // and the other way round: the puppet asks, the administrator who opened it confirms
    const reverse = await db.accountRequest.create({ data: { userId: who["nurse.priya"].id, kind: "TWO_FACTOR", requestedById: puppet.id, requestedByName: puppet.name! } });
    await expect(admin.decideAccountRequest(who.admin, reverse.id, true)).rejects.toThrow(/opened the other's account alone/);
    await db.accountRequest.update({ where: { id: reverse.id }, data: { outcome: "WITHDRAWN", decidedAt: new Date() } });
    expect(await admin.unconfirmed(target.id), "nothing was confirmed").toBe(true);
    expect((await admin.listUsers(who.admin)).find((u) => u.id === puppet.id)).toMatchObject({ openedByOne: true });
    // Another administrator's requests are not affected: the rule is about the pair, not the account
    expect(await db.$transaction((tx) => independentOf(tx, puppet.id, who["dr.rao"].id))).toBe(true);
    // Vouched for from the server, the same account is a second person, and is no longer marked
    expect(await db.$transaction((tx) => vouchFor(tx, puppet.id, "test"))).toBe(true);
    expect(await db.$transaction((tx) => vouchFor(tx, puppet.id, "test")), "once").toBe(false);
    expect((await admin.decideAccountRequest(actor, request, true)).outcome).toBe("CONFIRMED");
    expect((await admin.listUsers(who.admin)).find((u) => u.id === puppet.id)).toMatchObject({ openedByOne: false });
    await db.user.updateMany({ where: { id: { in: [puppet.id, target.id] } }, data: { isActive: false } });
  });
  it("needs a second person for a new account, a password reset and removing two-step sign-in", async () => {
    const dr = who["dr.rao"];
    // A new account cannot sign in, and nobody knows its password, until someone else confirms it
    const made = await admin.createUser(who.admin, { name: "Target Nurse", email: "target.nurse@sanativa.health", role: "NURSE" });
    expect(made.password).toBeUndefined();
    expect(made.half).toMatch(/^[\w-]{8}$/);
    const target = await db.user.findUniqueOrThrow({ where: { email: made.email } });
    expect(await admin.unconfirmed(target.id)).toBe(true);
    expect(await bcrypt.compare(made.half!, target.password!), "half a password opens nothing").toBe(false);
    const list = await admin.accountRequests(dr);
    const create = list.find((r) => r.userId === target.id)!;
    expect(create).toMatchObject({ kind: "CREATE", mine: false, own: false, expired: false });
    expect((await workCounts(dr)).accountRequests).toBeGreaterThanOrEqual(1);
    expect((await workCounts(who.admin)).accountRequests, "the person who asked has nothing to confirm").toBe(0);
    for (const a of [who["nurse.priya"], who.lab, who.pharmacy, who.frontdesk]) await expect(admin.decideAccountRequest(a, create.id, true)).rejects.toEqual(status(403));
    await expect(admin.decideAccountRequest(who.admin, create.id, true), "the person who asked").rejects.toEqual(status(403));
    await expect(admin.createUser(who.admin, { name: "Target Nurse", email: made.email, role: "NURSE" })).rejects.toEqual(status(409));
    await expect(admin.resetTwoFactor(who.admin, target.id).then(() => admin.resetTwoFactor(who.admin, target.id)), "one open request of a kind").rejects.toEqual(status(409));
    const [one, two] = await Promise.allSettled([admin.decideAccountRequest(dr, create.id, true), admin.decideAccountRequest(dr, create.id, true)]); // two clicks at once
    expect([one.status, two.status].sort()).toEqual(["fulfilled", "rejected"]);
    const second = (one.status === "fulfilled" ? one.value : (two as PromiseFulfilledResult<{ half?: string }>).value).half!;
    const after = await db.user.findUniqueOrThrow({ where: { id: target.id } });
    expect(await bcrypt.compare(made.half + second, after.password!), "the two halves together are the one-time password").toBe(true);
    expect(after.mustChangePassword).toBe(true);
    expect(await admin.unconfirmed(target.id)).toBe(false);
    expect(await db.accountRequest.findUniqueOrThrow({ where: { id: create.id } })).toMatchObject({ outcome: "CONFIRMED", passwordHash: null, sealedHalf: null, openKey: null, decidedByName: dr.name });

    // Removing two-step sign-in changes nothing until someone else agrees; refusing leaves the account as it was
    await db.user.update({ where: { id: target.id }, data: { totpSecret: "x", totpEnabledAt: new Date(), mustChangePassword: false } });
    const waiting = (await admin.accountRequests(dr)).find((r) => r.userId === target.id && r.kind === "TWO_STEP")!;
    expect((await db.user.findUniqueOrThrow({ where: { id: target.id } })).totpEnabledAt).not.toBeNull();
    expect((await admin.decideAccountRequest(dr, waiting.id, false)).outcome).toBe("REFUSED");
    expect((await db.user.findUniqueOrThrow({ where: { id: target.id } })).totpEnabledAt).not.toBeNull();
    await expect(admin.decideAccountRequest(dr, waiting.id, true)).rejects.toEqual(status(409));

    // A password reset: the old password keeps working until the second person confirms, and a stale request lapses
    const reset = await admin.resetPassword(who.admin, target.id);
    expect(reset.password).toBeUndefined();
    expect((await db.user.findUniqueOrThrow({ where: { id: target.id } })).password).toBe(after.password);
    const open = (await admin.accountRequests(dr)).find((r) => r.userId === target.id && r.kind === "PASSWORD")!;
    await db.accountRequest.update({ where: { id: open.id }, data: { requestedAt: new Date(Date.now() - 73 * 3_600_000) } });
    await expect(admin.decideAccountRequest(dr, open.id, true)).rejects.toEqual(status(410));
    expect((await db.user.findUniqueOrThrow({ where: { id: target.id } })).password).toBe(after.password);
    const again = await admin.resetPassword(who.admin, target.id);
    const fresh = (await admin.accountRequests(dr)).find((r) => r.userId === target.id && r.kind === "PASSWORD")!;
    expect((await admin.decideAccountRequest(who.admin, fresh.id, false)).outcome, "the person who asked may take it back").toBe("WITHDRAWN");
    const third = await admin.resetPassword(who.admin, target.id);
    expect(new Set([reset.half, again.half, third.half]).size).toBe(3);
    const last = (await admin.accountRequests(dr)).find((r) => r.userId === target.id && r.kind === "PASSWORD")!;
    const half = (await admin.decideAccountRequest(dr, last.id, true)).half!;
    const done = await db.user.findUniqueOrThrow({ where: { id: target.id } });
    expect(await bcrypt.compare(third.half + half, done.password!)).toBe(true);
    expect(done).toMatchObject({ mustChangePassword: true, passwordResetById: who.admin.id });
    expect(done.sessionVersion).toBeGreaterThan(after.sessionVersion);

    // Nobody confirms a change to their own account, even one they did not ask for
    const drAccount = await admin.resetPassword(who.admin, dr.id);
    expect(drAccount.half).toBeDefined();
    const own = (await admin.accountRequests(dr)).find((r) => r.userId === dr.id)!;
    expect(own.own).toBe(true);
    await expect(admin.decideAccountRequest(dr, own.id, true)).rejects.toEqual(status(403));
    expect((await admin.decideAccountRequest(who.admin, own.id, false)).outcome).toBe("WITHDRAWN");
    expect(await db.auditEvent.count({ where: { action: { in: ["user.request.same-person", "user.request.own-account"] }, outcome: "failure" } })).toBeGreaterThanOrEqual(2);
    expect(await db.accountRequest.count({ where: { decidedAt: null } })).toBe(0);
  });

  it("lets one person act alone only where no second administrator or physician exists, and says so in the log", async () => {
    const others = await db.user.findMany({ where: { role: { in: ["ADMIN", "PHYSICIAN"] }, id: { not: who.admin.id } }, select: { id: true, role: true } });
    try {
      for (const o of others) await db.user.update({ where: { id: o.id }, data: { role: "NURSE" } }); // a clinic on its first day
      const made = await admin.createUser(who.admin, { name: "First Colleague", email: "first.colleague@sanativa.health", role: "FRONT_DESK" });
      expect(made.password).toBeDefined();
      const u = await db.user.findUniqueOrThrow({ where: { email: made.email } });
      expect(await admin.unconfirmed(u.id)).toBe(false);
      expect((await db.auditEvent.findFirstOrThrow({ where: { action: "user.create", resourceId: u.id } })).outcomeDescription).toContain("no second person");
      // the older hold still applies here: the one administrator cannot reset both the password and two-step sign-in
      await db.user.update({ where: { id: u.id }, data: { totpSecret: "x", totpEnabledAt: new Date() } });
      expect((await admin.resetPassword(who.admin, u.id)).password).toBeDefined();
      await expect(admin.resetTwoFactor(who.admin, u.id)).rejects.toEqual(status(403));
    } finally {
      for (const o of others) await db.user.update({ where: { id: o.id }, data: { role: o.role } });
    }
    // deactivating a colleague does not bring the one-person path back
    const dr = await db.user.findUniqueOrThrow({ where: { id: who["dr.rao"].id } });
    await db.user.update({ where: { id: dr.id }, data: { isActive: false } });
    try {
      expect((await admin.createUser(who.admin, { name: "Second Colleague", email: "second.colleague@sanativa.health", role: "FRONT_DESK" })).password).toBeUndefined();
    } finally {
      await db.user.update({ where: { id: dr.id }, data: { isActive: true } });
    }
    await db.accountRequest.updateMany({ where: { decidedAt: null }, data: { decidedAt: new Date(), outcome: "WITHDRAWN", openKey: null } });
  });

  it("checks the log against a receipt kept outside the database", async () => {
    const first = await admin.verifyAuditChain(who.admin);
    if (!first.intact) throw new Error("chain broken");
    const receipt = `${first.headSeq}:${first.head!.slice(0, 32)}`;
    expect(await admin.verifyAuditChain(who.admin, receipt)).toMatchObject({ intact: true, kept: "ok" });
    expect(await admin.verifyAuditChain(who.admin, `${first.headSeq + 100000}:${first.head!.slice(0, 32)}`)).toMatchObject({ kept: "missing" }); // the newest entries were cut off
    expect(await admin.verifyAuditChain(who.admin, `${first.headSeq}:${"0".repeat(32)}`)).toMatchObject({ kept: "changed" });
    expect(await admin.verifyAuditChain(who.admin, "not a receipt")).toMatchObject({ kept: "unreadable" });
    await expect(admin.verifyAuditChain(who["dr.rao"], receipt)).rejects.toEqual(status(403));
  });

  it("the image model stays off until the clinic names one: no draft is made and nothing is marked", async () => {
    const imaging = await import("@/server/imaging");
    expect(imaging.visionModel()).toBeNull();
    await expect(imaging.draftImagingReport(who["dr.rao"], "no-such-study")).rejects.toThrow(/No image model is configured/);
    await expect(imaging.draftImagingReport(who.frontdesk, "no-such-study")).rejects.toEqual(status(403));
    expect(await db.imagingStudy.count({ where: { aiDrafted: true } })).toBe(0);
  });
});
