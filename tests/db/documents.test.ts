// Papers a patient takes home: who may print a visit summary, a discharge summary and a bill, and what is on them.
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";
import { setRestricted, breakGlass } from "@/server/access";
import * as docs from "@/server/documents";
import { prescribe } from "@/server/clinical";

const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
if (!/_(test|e2e)$/.test(dbName) && process.env.ALLOW_DB_TESTS !== "1") throw new Error(`Refusing to write test data into "${dbName}". Use a database whose name ends in _test.`);

const who: Record<string, Actor> = {};
const status = (code: number) => expect.objectContaining({ status: code });
let mine: Actor, other: Actor, patientId: string, signed: string, draft: string, stayId: string, openStay: string, issued: string, unissued: string, cancelled: string;

beforeAll(async () => {
  for (const u of await db.user.findMany()) who[u.email.split("@")[0]] = { id: u.id, name: u.name, role: u.role, patientId: u.patientId };
  // A patient of this file's own, so nothing here changes what the other files count
  const p = await db.patient.create({ data: { mrn: "SHPAPER0001", firstName: "Paper", lastName: "Test", dateOfBirth: new Date("1980-01-01"), gender: "FEMALE" } });
  const u = await db.user.create({ data: { email: "paper.test@example.com", name: "Paper Test", role: "PATIENT", password: "x", patientId: p.id } });
  mine = { id: u.id, name: u.name, role: "PATIENT", patientId: p.id };
  other = who["farhan.khan"];
  patientId = p.id;
  const dr = who["dr.rao"];
  signed = (await db.clinicalNote.create({ data: { patientId, authorId: dr.id, authorName: dr.name, status: "SIGNED", signedAt: new Date(), assessment: "Clinician's working diagnosis, not for the handout", plan: "Clinician's plan", patientSummary: "Your blood pressure is better. Keep taking the tablets and come back in a month." } })).id;
  draft = (await db.clinicalNote.create({ data: { patientId, authorId: dr.id, authorName: dr.name, patientSummary: "Not signed yet" } })).id;
  const wardRow = await db.ward.create({ data: { name: "Paper Test Ward", kind: "GENERAL", beds: { create: [{ label: "P1" }, { label: "P2" }] } }, include: { beds: true } });
  const stay = { patientId, reason: "Chest pain", attendingName: dr.name, admittedByName: who["nurse.priya"].name };
  stayId = (await db.admission.create({ data: { ...stay, bedId: wardRow.beds[0].id, diagnosis: "Unstable angina", status: "DISCHARGED", dischargedAt: new Date(), dischargedByName: dr.name, disposition: "HOME", dischargeSummary: "Admitted with chest pain. Treated and settled.", followUp: "Cardiology clinic in two weeks" } })).id;
  openStay = (await db.admission.create({ data: { ...stay, bedId: wardRow.beds[1].id } })).id;
  const invoice = (state: object) => db.invoice.create({ data: { patientId, createdByName: who.frontdesk.name, totalPaise: 50_000, lines: { create: [{ description: "Consultation", quantity: 1, unitPaise: 50_000, amountPaise: 50_000 }] }, ...state } });
  issued = (await invoice({ status: "ISSUED", issuedAt: new Date(), paidPaise: 20_000, payments: { create: [{ amountPaise: 20_000, method: "UPI", reference: "UPI123", receivedByName: who.frontdesk.name }] } })).id;
  unissued = (await invoice({})).id;
  cancelled = (await invoice({ status: "VOID", issuedAt: new Date(), voidedAt: new Date(), voidReason: "Raised twice" })).id;
});

describe("the visit summary", () => {
  it("carries what was written for the patient and never the clinician's own note", async () => {
    await prescribe(who["dr.rao"], patientId, { drug: "Cetirizine 10 mg tablet", doseAmount: "1", doseUnit: "tablet", route: "ORAL", frequency: "NOCTE", durationDays: "7" });
    const sheet = await docs.visitSheet(who["nurse.priya"], patientId, signed);
    expect(sheet.note.patientSummary).toContain("Keep taking the tablets");
    expect(JSON.stringify(sheet), "assessment and plan stay in the chart").not.toMatch(/working diagnosis|Clinician's plan/);
    expect(sheet.sheet.medicines.find((m) => m.medicationDisplay === "Cetirizine 10 mg tablet")).toMatchObject({ doseAmount: 1, doseUnit: "tablet", route: "ORAL", frequency: "NOCTE", scheduledTimes: ["22:00"], durationDays: 7 });
    expect(await db.auditEvent.count({ where: { action: "visit.summary.print", resourceId: signed } })).toBe(1);
  });

  it("is not made from an unsigned note, another patient's note, or by someone without the chart", async () => {
    await expect(docs.visitSheet(who["dr.rao"], patientId, draft)).rejects.toEqual(status(404));
    await expect(docs.visitSheet(who["dr.rao"], other.patientId!, signed), "the note is not this patient's").rejects.toEqual(status(404));
    for (const a of [who.admin, who.frontdesk, who.lab, mine]) await expect(docs.visitSheet(a, patientId, signed)).rejects.toEqual(status(403));
    expect((await docs.ownVisitSheet(mine, signed)).note.id).toBe(signed);
    await expect(docs.ownVisitSheet(other, signed), "another patient").rejects.toEqual(status(404));
    await expect(docs.ownVisitSheet(mine, draft)).rejects.toEqual(status(404));
    await expect(docs.ownVisitSheet(who["dr.rao"], signed), "staff have no portal record").rejects.toThrow();
  });
});

describe("the discharge summary", () => {
  it("prints only for a finished stay, to ward staff and to the patient it belongs to", async () => {
    const sheet = await docs.dischargeSheet(who["nurse.priya"], stayId);
    expect(sheet.stay).toMatchObject({ diagnosis: "Unstable angina", followUp: "Cardiology clinic in two weeks", disposition: "HOME", bed: { ward: { name: "Paper Test Ward" } } });
    await expect(docs.dischargeSheet(who["dr.rao"], openStay), "nothing is signed while the stay is open").rejects.toEqual(status(404));
    for (const a of [who.admin, who.frontdesk, mine]) await expect(docs.dischargeSheet(a, stayId)).rejects.toEqual(status(403));
    expect((await docs.ownDischargeSheet(mine, stayId)).stay.dischargeSummary).toContain("Treated and settled");
    await expect(docs.ownDischargeSheet(other, stayId)).rejects.toEqual(status(404));
    await expect(docs.ownDischargeSheet(mine, openStay)).rejects.toEqual(status(404));
  });

  it("stays closed on a restricted record until the reader gives a reason", async () => {
    await setRestricted(who["dr.rao"], patientId, true);
    try {
      await expect(docs.dischargeSheet(who["nurse.priya"], stayId)).rejects.toEqual(status(423));
      await expect(docs.visitSheet(who["nurse.priya"], patientId, signed)).rejects.toEqual(status(423));
      expect((await docs.ownDischargeSheet(mine, stayId)).stay.id, "it is still the patient's own").toBe(stayId);
    } finally {
      await breakGlass(who["dr.rao"], patientId, { reason: "Lifting the restriction after the test" });
      await setRestricted(who["dr.rao"], patientId, false);
    }
  });
});

describe("the bill", () => {
  it("prints once issued, with what was paid; a draft is not a bill, and a cancelled one is for staff only", async () => {
    const bill = await docs.billSheet(who.frontdesk, issued);
    expect(bill).toMatchObject({ status: "ISSUED", totalPaise: 50_000, paidPaise: 20_000, lines: [{ description: "Consultation" }], payments: [{ method: "UPI", reference: "UPI123" }] });
    expect(Object.keys(bill.lines[0]).sort(), "a line carries what is printed and no more: its stored reference can name a test").toEqual(["amountPaise", "description", "id", "quantity", "unitPaise"]);
    await expect(docs.billSheet(who.frontdesk, unissued)).rejects.toEqual(status(404));
    expect((await docs.billSheet(who.frontdesk, cancelled)).status).toBe("VOID");
    for (const a of [who["nurse.priya"], who.lab, who.pharmacy, mine]) await expect(docs.billSheet(a, issued)).rejects.toEqual(status(403));
    expect((await docs.ownBillSheet(mine, issued)).id).toBe(issued);
    await expect(docs.ownBillSheet(other, issued)).rejects.toEqual(status(404));
    for (const id of [unissued, cancelled]) await expect(docs.ownBillSheet(mine, id)).rejects.toEqual(status(404));
    expect(await db.auditEvent.count({ where: { action: { in: ["billing.invoice.print", "portal.bill.print"] }, resourceId: issued } })).toBe(2);
  });
});
