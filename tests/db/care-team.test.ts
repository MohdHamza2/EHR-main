// Care-team access against a real database: who is on a patient's team, and what everyone else must do to open the chart.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import type { Actor } from "@/lib/auth/session";
import * as access from "@/server/access";
import { loadChart } from "@/server/chart";
import * as ward from "@/server/inpatient";
import { accessLog } from "@/server/portal";
import { unacknowledgedResults } from "@/server/clinical";
import { recallList } from "@/server/recall";
import { confirmRequest, setAppointmentStatus } from "@/server/appointments";

const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
if (!/_(test|e2e)$/.test(dbName) && process.env.ALLOW_DB_TESTS !== "1") throw new Error(`Refusing to write test data into "${dbName}". Use a database whose name ends in _test.`);

const who: Record<string, Actor> = {};
const status = (code: number) => expect.objectContaining({ status: code });
const DAY = 86_400_000;
const setting = env() as { CARE_TEAM_ACCESS: boolean }, before = setting.CARE_TEAM_ACCESS;
let n = 0;
const patient = () => db.patient.create({ data: { mrn: `SHTEAM${String(++n).padStart(4, "0")}`, firstName: "Team", lastName: `Check${n}`, dateOfBirth: new Date("1970-01-01"), gender: "FEMALE" } });
const visit = (patientId: string, practitionerId: string, start: Date, status: "BOOKED" | "CANCELLED" | "FULFILLED" | "REQUESTED" = "BOOKED", createdById: string | null = who.frontdesk.id) => db.appointment.create({ data: { patientId, practitionerId, start, reason: "Review", status, createdById } });
const why = async (actor: Actor, patientId: string) => (await access.onTeams(actor, [patientId])).get(patientId) ?? null;
// a physician with an account but no tie to any patient, and a medical assistant
const stranger: Actor = { id: "team-test-stranger", name: "Dr. Passing By", role: "PHYSICIAN", practitionerId: null };
const assistant: Actor = { id: "team-test-assistant", name: "Assistant", role: "MEDICAL_ASSISTANT", practitionerId: null };

beforeAll(async () => {
  for (const u of await db.user.findMany()) who[u.email.split("@")[0]] = { id: u.id, name: u.name, role: u.role, patientId: u.patientId, practitionerId: u.practitionerId };
  setting.CARE_TEAM_ACCESS = true;
});
afterAll(() => { setting.CARE_TEAM_ACCESS = before; });

describe("care-team access", () => {
  it("closes a chart to a clinician with no tie to the patient until a reason is given; the patient sees who, when and why", async () => {
    const p = await patient(), doctor = who["dr.rao"];
    await expect(access.assertChartAccess(doctor, p.id)).rejects.toMatchObject({ status: access.RESTRICTED, message: access.NOT_ON_TEAM });
    await expect(loadChart(doctor, p.id)).rejects.toEqual(status(access.RESTRICTED));
    expect(await access.closedRecords(doctor, [p.id])).toEqual(new Set([p.id]));
    // the desk, the bench and the counter never open a chart: nothing changes for them
    for (const other of [who.frontdesk, who.pharmacy, who.admin]) expect(await access.closedRecords(other, [p.id])).toEqual(new Set());
    await expect(access.assertChartAccess(who.frontdesk, p.id)).resolves.toBeUndefined();

    await expect(access.breakGlass(doctor, p.id, { reason: "short" })).rejects.toThrow();
    await access.breakGlass(doctor, p.id, { reason: "Covering the evening clinic for a colleague" });
    await expect(access.assertChartAccess(doctor, p.id)).resolves.toBeUndefined();
    expect(await access.closedRecords(doctor, [p.id])).toEqual(new Set());
    expect((await access.careTeam(doctor, p.id))?.mine, "opened with a reason is not the same as being on the team").toBeNull();
    const seen = await accessLog({ id: "the-patient", name: "Team Check", role: "PATIENT", patientId: p.id });
    expect(seen.find((e) => e.action === "chart.outside-team.open")).toMatchObject({ userName: doctor.name, reason: "Reason given: Covering the evening clinic for a colleague" });
    // the reason lasts a few hours, not for good
    await db.chartAccessGrant.updateMany({ where: { patientId: p.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(access.assertChartAccess(doctor, p.id)).rejects.toEqual(status(access.RESTRICTED));
  });

  it("puts on the team the clinician of a visit in the last year or coming up, and the patient's own physician", async () => {
    const p = await patient(), doctor = who["dr.rao"], mine = doctor.practitionerId!;
    const old = await visit(p.id, mine, new Date(Date.now() - 400 * DAY), "FULFILLED");
    expect(await why(doctor, p.id), "a visit more than a year ago").toBeNull();
    await db.appointment.update({ where: { id: old.id }, data: { start: new Date(Date.now() - 300 * DAY) } });
    expect(await why(doctor, p.id)).toBe("VISIT");
    await db.appointment.delete({ where: { id: old.id } });
    const next = await visit(p.id, mine, new Date(Date.now() + 5 * DAY));
    expect(await why(doctor, p.id)).toBe("VISIT");
    await expect(access.assertChartAccess(doctor, p.id)).resolves.toBeUndefined();
    await expect(access.breakGlass(doctor, p.id, { reason: "No reason is needed here" }), "nothing to open with a reason").rejects.toEqual(status(404));
    expect(await why(stranger, p.id), "another physician").toBeNull();
    for (const off of ["CANCELLED", "REQUESTED"] as const) {
      await db.appointment.update({ where: { id: next.id }, data: { status: off } });
      expect(await why(doctor, p.id), `a visit that is ${off.toLowerCase()} is no tie`).toBeNull();
    }
    // a visit the clinician booked themself is no tie, or booking one would be the way onto any team; an older record with no booker counts
    await db.appointment.update({ where: { id: next.id }, data: { status: "BOOKED", createdById: doctor.id } });
    expect(await why(doctor, p.id), "booked by the clinician").toBeNull();
    await db.appointment.update({ where: { id: next.id }, data: { createdById: null } });
    expect(await why(doctor, p.id)).toBe("VISIT");
    await db.appointment.delete({ where: { id: next.id } });
    // the same for a visit the patient asked for through the portal, and for a cancelled visit put back: who confirms it or puts it back has booked it
    const asked = (day: number) => db.appointment.create({ data: { patientId: p.id, start: new Date(Date.now() + day * DAY), reason: "Review", status: "REQUESTED", createdById: "the-patient" } });
    const on = (day: number) => ({ date: new Date(Date.now() + day * DAY).toLocaleDateString("en-CA"), time: "03:10", practitionerId: mine });
    await confirmRequest(doctor, (await asked(8)).id, on(8));
    expect(await why(doctor, p.id), "confirmed to herself").toBeNull();
    const byDesk = await asked(9);
    await confirmRequest(who.frontdesk, byDesk.id, on(9));
    expect(await why(doctor, p.id), "confirmed by the desk").toBe("VISIT");
    await setAppointmentStatus(who.frontdesk, byDesk.id, "CANCELLED");
    await setAppointmentStatus(doctor, byDesk.id, "BOOKED");
    expect(await why(doctor, p.id), "cancelled, and put back by herself").toBeNull();
    await db.appointment.deleteMany({ where: { patientId: p.id } });
    await db.patient.update({ where: { id: p.id }, data: { primaryPhysicianId: mine } });
    expect(await why(doctor, p.id)).toBe("PRIMARY");
  });

  it("puts nurses and medical assistants on the team on the day of a visit, and nurses and the attending physician during a hospital stay", async () => {
    const p = await patient(), nurse = who["nurse.priya"], doctor = who["dr.rao"];
    const other = await db.practitioner.findFirstOrThrow({ where: { id: { notIn: [nurse.practitionerId!, doctor.practitionerId!] } } }).catch(() => db.practitioner.create({ data: { identifier: "TEAM-TEST-1", firstName: "Other", lastName: "Clinician" } }));
    const noon = new Date(); noon.setHours(12, 0, 0, 0);
    expect([await why(nurse, p.id), await why(assistant, p.id)]).toEqual([null, null]);
    const today = await visit(p.id, other.id, noon);
    expect([await why(nurse, p.id), await why(assistant, p.id), await why(doctor, p.id)], "the day's clinic staff, not every physician").toEqual(["TODAY", "TODAY", null]);
    await db.appointment.update({ where: { id: today.id }, data: { start: new Date(noon.getTime() + DAY) } });
    expect(await why(nurse, p.id), "tomorrow's visit").toBeNull();
    await db.appointment.update({ where: { id: today.id }, data: { start: noon, createdById: nurse.id } });
    expect([await why(nurse, p.id), await why(assistant, p.id)], "a nurse who booked today's visit herself gives a reason; her colleague does not").toEqual([null, "TODAY"]);
    await db.appointment.delete({ where: { id: today.id } });

    // admitting a patient opens the chart, so a nurse outside the team says why first
    await ward.createWard(who.admin, { name: "Team Test Ward", kind: "GENERAL", beds: 1 });
    const bed = (await ward.freeBeds(nurse)).find((b) => b.label.startsWith("Team Test Ward"))!;
    await expect(ward.admit(nurse, p.id, { bedId: bed.id, reason: "Chest pain, for observation" })).rejects.toEqual(status(access.RESTRICTED));
    await access.breakGlass(nurse, p.id, { reason: "Admitting from the emergency room" });
    const stay = await ward.admit(nurse, p.id, { bedId: bed.id, reason: "Chest pain, for observation", attendingName: doctor.name });
    await db.chartAccessGrant.deleteMany({ where: { patientId: p.id } });
    expect([await why(nurse, p.id), await why(doctor, p.id), await why(stranger, p.id), await why(assistant, p.id)]).toEqual(["WARD", "WARD", null, null]);
    const board = async (actor: Actor) => (await ward.bedBoard(actor)).flatMap((w) => w.beds).find((b) => b.stay?.id === stay.id)?.stay?.reason;
    expect([await board(nurse), await board(stranger)]).toEqual(["Chest pain, for observation", "Not shown: open the chart first, with a reason"]);
    await ward.discharge(doctor, stay.id, { disposition: "HOME", dischargeSummary: "Observed overnight. No cause found. Sent home." });
    expect([await why(nurse, p.id), await why(doctor, p.id)], "the stay has ended").toEqual([null, null]);
  });

  it("lets a physician or nurse on the team name a person on it, and take the name off; a reason alone does not hand out the team; the patient sees who", async () => {
    const p = await patient(), doctor = who["dr.rao"], nurse = who["nurse.priya"];
    await expect(access.addToCareTeam(doctor, p.id, { userId: nurse.id }), "not without opening the chart").rejects.toEqual(status(access.RESTRICTED));
    await access.breakGlass(doctor, p.id, { reason: "Covering the evening clinic for a colleague" });
    await expect(access.addToCareTeam(doctor, p.id, { userId: doctor.id }), "a reason opens the record for a few hours, not the team for good").rejects.toEqual(status(403));
    await expect(access.addToCareTeam(doctor, p.id, { userId: nurse.id })).rejects.toEqual(status(403));
    expect((await access.careTeam(doctor, p.id))!).toMatchObject({ mine: null, manage: false, staff: [] });
    // the desk books her a visit with this patient: now she is on the team
    await visit(p.id, doctor.practitionerId!, new Date(Date.now() + 2 * DAY));
    await expect(access.addToCareTeam(assistant, p.id, { userId: nurse.id })).rejects.toEqual(status(403));
    await expect(access.addToCareTeam(doctor, p.id, { userId: who.frontdesk.id }), "only people who read charts").rejects.toEqual(status(400));
    await expect(access.addToCareTeam(doctor, p.id, { userId: "nobody" })).rejects.toEqual(status(400));
    await expect(access.addToCareTeam(doctor, p.id, { userId: doctor.id }), "a tie that may pass is not made lasting by one's own hand").rejects.toEqual(status(400));
    await access.addToCareTeam(doctor, p.id, { userId: nurse.id });
    await expect(access.addToCareTeam(doctor, p.id, { userId: nurse.id })).rejects.toEqual(status(409));
    await db.chartAccessGrant.deleteMany({ where: { patientId: p.id } });
    expect([await why(nurse, p.id), await why(doctor, p.id), await why(stranger, p.id)]).toEqual(["NAMED", "VISIT", null]);
    const team = (await access.careTeam(nurse, p.id))!;
    expect(team).toMatchObject({ mine: "NAMED", manage: true });
    expect(team.members.map((m) => [m.user.name, m.addedByName])).toEqual([[nurse.name, doctor.name]]);
    expect(team.staff.map((u) => u.id), "those already named are not offered again").not.toContain(nurse.id);
    // an outsider who gave a reason cannot strike the team either
    await db.chartAccessGrant.create({ data: { patientId: p.id, userId: stranger.id, reason: "Looking in", expiresAt: new Date(Date.now() + 3600_000) } });
    await expect(access.removeFromCareTeam(stranger, p.id, team.members[0].id)).rejects.toEqual(status(403));
    await expect(access.removeFromCareTeam(doctor, p.id, { not: "" } as unknown as string), "one name at a time, by its id").rejects.toThrow();
    expect(await db.careTeamMember.count({ where: { patientId: p.id } })).toBe(1);
    await access.removeFromCareTeam(doctor, p.id, team.members[0].id);
    await expect(access.removeFromCareTeam(doctor, p.id, team.members[0].id)).rejects.toEqual(status(404));
    expect(await why(nurse, p.id)).toBeNull();
    const seen = await accessLog({ id: "the-patient", name: "Team Check", role: "PATIENT", patientId: p.id });
    expect(seen.map((e) => e.action)).toEqual(expect.arrayContaining(["careteam.add", "careteam.remove", "chart.outside-team.open"]));
    expect(seen.find((e) => e.action === "careteam.add")?.reason, "by name").toContain(nurse.name);
  });

  it("still asks everyone for a reason on a restricted record, and hides results of patients outside the team in lists", async () => {
    const p = await patient(), doctor = who["dr.rao"];
    await db.careTeamMember.create({ data: { patientId: p.id, userId: doctor.id, addedById: doctor.id, addedByName: doctor.name } });
    await db.patient.update({ where: { id: p.id }, data: { restricted: true } });
    await expect(access.assertChartAccess(doctor, p.id), "on the team, and still asked").rejects.toMatchObject({ status: access.RESTRICTED, message: expect.stringContaining("restricted") });
    await db.patient.update({ where: { id: p.id }, data: { restricted: false } });
    await db.labResult.create({ data: { patientId: p.id, testName: "Potassium", value: 6.9, unit: "mmol/L", interpretation: "critical", isAbnormal: true, isCritical: true, collectedAt: new Date(), recordedById: doctor.id } });
    const row = async (actor: Actor) => (await unacknowledgedResults(actor)).rows.find((r) => r.patientId === p.id);
    expect(await row(doctor)).toMatchObject({ hidden: false, testName: "Potassium" });
    expect(await row(stranger), "listed, so a critical result is not missed, but not shown").toMatchObject({ hidden: true, testName: "", value: 0 });
    // the recall list: a medicine running out is named only to the team; anyone else sees, as the desk does, that a visit is due
    await db.patientTelecom.create({ data: { patientId: p.id, system: "PHONE", value: "+91 90000 55555", isPrimary: true } });
    await db.medicationRequest.create({ data: { patientId: p.id, medicationCode: "amlodipine 5 mg tablet", medicationDisplay: "Amlodipine 5 mg tablet", authoredOn: new Date(Date.now() - 29 * DAY), durationDays: 30 } });
    const due = async (actor: Actor) => { const l = await recallList(actor); return [...l.toContact, ...l.contacted].find((r) => r.patient.id === p.id); };
    expect((await due(doctor))?.detail?.join(), "her own patient").toContain("Amlodipine");
    expect(await due(stranger)).toMatchObject({ reasons: undefined, runsOut: undefined, detail: undefined });
  });

  it("changes nothing while the clinic does not use it", async () => {
    setting.CARE_TEAM_ACCESS = false;
    try {
      const p = await patient();
      await expect(access.assertChartAccess(stranger, p.id)).resolves.toBeUndefined();
      expect(await access.closedRecords(stranger, [p.id])).toEqual(new Set());
      expect(await access.careTeam(stranger, p.id)).toBeNull();
      await expect(access.breakGlass(stranger, p.id, { reason: "There is nothing to open here" })).rejects.toEqual(status(404));
      await expect(access.addToCareTeam(who["dr.rao"], p.id, { userId: who["nurse.priya"].id })).rejects.toEqual(status(404));
    } finally { setting.CARE_TEAM_ACCESS = true; }
  });
});
