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
import { confirmRequest, listAppointments, pendingRequests, setAppointmentStatus } from "@/server/appointments";
import { getThread, inbox, messagePatient, reply, setThreadStatus } from "@/server/messages";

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

  it("matches the attending physician of a stay by the account chosen at admission, and by name only for a stay with no account stored", async () => {
    const p = await patient(), q = await patient(), doctor = who["dr.rao"], nurse = who["nurse.priya"];
    await ward.createWard(who.admin, { name: "Roster Test Ward", kind: "GENERAL", beds: 2 });
    const beds = (await ward.freeBeds(nurse)).filter((b) => b.label.startsWith("Roster Test Ward"));
    expect((await ward.attendingChoices(nurse)).map((u) => u.id)).toEqual(expect.arrayContaining([doctor.id]));
    expect((await ward.attendingChoices(nurse)).map((u) => u.id)).not.toContain(nurse.id);
    await expect(ward.attendingChoices(who.frontdesk)).rejects.toEqual(status(403));
    await access.breakGlass(nurse, p.id, { reason: "Admitting from the emergency room" });
    await expect(ward.admit(nurse, p.id, { bedId: beds[0].id, reason: "Pneumonia, for IV antibiotics", attendingId: nurse.id }), "a physician's account").rejects.toEqual(status(400));
    const stay = await ward.admit(nurse, p.id, { bedId: beds[0].id, reason: "Pneumonia, for IV antibiotics", attendingId: doctor.id });
    const stored = (id: string) => db.admission.findUnique({ where: { id }, select: { attendingId: true, attendingName: true } });
    expect(await stored(stay.id)).toEqual({ attendingId: doctor.id, attendingName: doctor.name });
    expect(await why(doctor, p.id)).toBe("WARD");
    // a namesake is not the attending once the account is stored; a stay from before it was stored is still matched by the name on it
    const namesake: Actor = { ...stranger, id: "team-test-namesake", name: doctor.name };
    expect(await why(namesake, p.id)).toBeNull();
    await db.admission.update({ where: { id: stay.id }, data: { attendingId: null } });
    expect(await why(namesake, p.id)).toBe("WARD");
    // whoever admits is stored as the attending when nobody is chosen, so a stay made here is never matched by name; the trace names the attending
    await access.breakGlass(nurse, q.id, { reason: "Admitting from the outpatient clinic" });
    const second = await ward.admit(nurse, q.id, { bedId: beds[1].id, reason: "Cellulitis, for IV antibiotics" });
    expect(await stored(second.id)).toEqual({ attendingId: nurse.id, attendingName: nurse.name });
    expect(await why({ ...stranger, id: "team-test-namesake-2", name: nurse.name }, q.id), "a physician who shares the nurse's name").toBeNull();
    expect((await db.auditEvent.findFirst({ where: { action: "inpatient.admit", resourceId: stay.id }, select: { outcomeDescription: true } }))?.outcomeDescription).toContain(`attending ${doctor.name}`);
  });

  it("puts only a ward's own nurses on the team once the ward has a roster; a ward with none keeps every nurse; the roster is kept by whoever sets up wards", async () => {
    const p = await patient(), nurse = who["nurse.priya"], doctor = who["dr.rao"];
    const second = await db.user.create({ data: { email: "roster.nurse@test.invalid", name: "Roster Nurse", role: "NURSE", password: "not-a-hash" } });
    const other: Actor = { id: second.id, name: second.name, role: "NURSE", practitionerId: null };
    try {
      for (const name of ["Alpha Roster Ward", "Beta Roster Ward"]) await ward.createWard(who.admin, { name, kind: "GENERAL", beds: 1 });
      const setup = async (name: string) => (await ward.wardSetup(who.admin)).find((w) => w.name === name)!;
      const bedOf = async (name: string) => (await ward.freeBeds(nurse)).find((x) => x.label.startsWith(name))!;
      const alpha = await setup("Alpha Roster Ward"), beta = await setup("Beta Roster Ward");
      await access.breakGlass(nurse, p.id, { reason: "Admitting from the emergency room" });
      const stay = await ward.admit(nurse, p.id, { bedId: (await bedOf("Alpha Roster Ward")).id, reason: "Asthma, for nebulisers", attendingId: doctor.id });
      await db.chartAccessGrant.deleteMany({ where: { patientId: p.id } });
      expect([await why(nurse, p.id), await why(other, p.id)], "no roster yet: every nurse").toEqual(["WARD", "WARD"]);

      // whoever sets up wards keeps the roster, and only nurses go on it
      await expect(ward.addToRoster(nurse, alpha.id, { userId: nurse.id }), "a nurse does not put herself on a ward").rejects.toEqual(status(403));
      await expect(ward.rosterChoices(nurse)).rejects.toEqual(status(403));
      await expect(ward.addToRoster(who.admin, alpha.id, { userId: doctor.id }), "nurses only").rejects.toEqual(status(400));
      await expect(ward.addToRoster(who.admin, "no-such-ward", { userId: other.id })).rejects.toEqual(status(404));
      expect((await ward.rosterChoices(who.admin)).map((u) => u.id)).toEqual(expect.arrayContaining([nurse.id, other.id]));
      await ward.addToRoster(who.admin, alpha.id, { userId: other.id });
      await expect(ward.addToRoster(who.admin, alpha.id, { userId: other.id })).rejects.toEqual(status(409));
      expect((await setup("Alpha Roster Ward")).staff.map((r) => r.user.name)).toEqual(["Roster Nurse"]);

      // now the ward's own nurse and the attending are on the team; another nurse is shown the name and gives a reason for the rest
      expect([await why(nurse, p.id), await why(other, p.id), await why(doctor, p.id)]).toEqual([null, "WARD", "WARD"]);
      await expect(ward.getStay(nurse, stay.id)).rejects.toEqual(status(access.RESTRICTED));
      expect(await ward.stayPatient(nurse, stay.id), "the page can still point to the chart").toBe(p.id);
      const row = async (actor: Actor) => (await ward.bedBoard(actor)).flatMap((w) => w.beds).find((b) => b.stay?.id === stay.id)?.stay;
      expect([(await row(nurse))?.closed, (await row(nurse))?.reason, (await row(other))?.closed, (await row(other))?.reason]).toEqual([true, access.NOT_SHOWN, false, "Asthma, for nebulisers"]);

      // a move to a ward with another roster changes whose patient she is; a nurse who is not the ward's does not move the patient without a reason
      await ward.addToRoster(who.admin, beta.id, { userId: nurse.id });
      await expect(ward.transfer(nurse, stay.id, { bedId: (await bedOf("Beta Roster Ward")).id })).rejects.toEqual(status(access.RESTRICTED));
      await ward.transfer(other, stay.id, { bedId: (await bedOf("Beta Roster Ward")).id });
      expect([await why(nurse, p.id), await why(other, p.id)]).toEqual(["WARD", null]);

      // taking the last name off gives the ward back to every nurse
      const entry = (await setup("Beta Roster Ward")).staff[0];
      await expect(ward.removeFromRoster(nurse, beta.id, entry.id)).rejects.toEqual(status(403));
      await expect(ward.removeFromRoster(who.admin, alpha.id, entry.id), "the entry of another ward").rejects.toEqual(status(404));
      await ward.removeFromRoster(who.admin, beta.id, entry.id);
      await expect(ward.removeFromRoster(who.admin, beta.id, entry.id)).rejects.toEqual(status(404));
      expect([await why(nurse, p.id), await why(other, p.id)]).toEqual(["WARD", "WARD"]);

      // a clinic that does not use care-team access: a roster closes nothing
      await ward.addToRoster(who.admin, beta.id, { userId: nurse.id });
      setting.CARE_TEAM_ACCESS = false;
      try { await expect(ward.getStay(other, stay.id)).resolves.toMatchObject({ id: stay.id }); expect((await row(other))?.closed).toBe(false); } finally { setting.CARE_TEAM_ACCESS = true; }
      // an account that is closed stays on the roster until it is taken off, and the ward stays its roster's: it does not fall open to every nurse
      const mine = (await setup("Beta Roster Ward")).staff[0];
      await ward.removeFromRoster(who.admin, beta.id, mine.id);
      await ward.addToRoster(who.admin, beta.id, { userId: other.id });
      await db.user.update({ where: { id: second.id }, data: { isActive: false } });
      setting.CARE_TEAM_ACCESS = true;
      expect(await why(nurse, p.id), "a roster of one closed account").toBeNull();
      expect((await setup("Beta Roster Ward")).staff.map((r) => r.user.isActive), "and the administrator sees why").toEqual([false]);
    } finally { await db.user.delete({ where: { id: second.id } }); }
  });

  it("hands a patient in hospital over to another physician: by someone on the team, never by the newcomer for themself; the patient sees it", async () => {
    const p = await patient(), nurse = who["nurse.priya"], doctor = who["dr.rao"];
    const second = await db.user.create({ data: { email: "roster.doctor@test.invalid", name: "Dr. Taking Over", role: "PHYSICIAN", password: "not-a-hash" } });
    const next: Actor = { id: second.id, name: second.name, role: "PHYSICIAN", practitionerId: null };
    try {
      await ward.createWard(who.admin, { name: "Handover Ward", kind: "GENERAL", beds: 1 });
      const bed = (await ward.freeBeds(nurse)).find((b) => b.label.startsWith("Handover Ward"))!;
      await access.breakGlass(nurse, p.id, { reason: "Admitting from the emergency room" });
      const stay = await ward.admit(nurse, p.id, { bedId: bed.id, reason: "Heart failure, for diuresis", attendingId: doctor.id });
      await db.chartAccessGrant.deleteMany({ where: { patientId: p.id } });
      const stored = () => db.admission.findUnique({ where: { id: stay.id }, select: { attendingId: true, attendingName: true } });
      expect(await why(next, p.id)).toBeNull();
      await expect(ward.setAttending(next, stay.id, { attendingId: next.id }), "not without opening the chart").rejects.toEqual(status(access.RESTRICTED));
      await access.breakGlass(next, p.id, { reason: "Asked to see her on the round" });
      await expect(ward.setAttending(next, stay.id, { attendingId: next.id }), "a reason is not the team").rejects.toEqual(status(403));
      await expect(ward.setAttending(doctor, stay.id, { attendingId: doctor.id }), "not oneself").rejects.toEqual(status(400));
      await expect(ward.setAttending(nurse, stay.id, { attendingId: who.frontdesk.id }), "a physician's account").rejects.toEqual(status(400));
      await expect(ward.setAttending(nurse, stay.id, { attendingId: doctor.id }), "already the attending").rejects.toEqual(status(409));
      await expect(ward.setAttending(who.frontdesk, stay.id, { attendingId: next.id })).rejects.toEqual(status(403));
      expect(await stored()).toEqual({ attendingId: doctor.id, attendingName: doctor.name });

      expect(await ward.setAttending(doctor, stay.id, { attendingId: next.id }), "she was on the team only as the attending, so the stay no longer opens to her").toEqual({ open: false });
      await db.chartAccessGrant.deleteMany({ where: { patientId: p.id } });
      expect(await stored()).toEqual({ attendingId: next.id, attendingName: next.name });
      expect([await why(next, p.id), await why(doctor, p.id)], "the newcomer is on the team; the physician who handed over no longer is").toEqual(["WARD", null]);
      const seen = await accessLog({ id: "the-patient", name: "Team Check", role: "PATIENT", patientId: p.id });
      expect(seen.find((e) => e.action === "inpatient.attending.change")?.reason).toBe(`Attending physician: ${next.name} (was ${doctor.name})`);

      // a clinic that does not use care-team access: a physician takes a patient over by their own hand
      setting.CARE_TEAM_ACCESS = false;
      try { await ward.setAttending(doctor, stay.id, { attendingId: doctor.id }); } finally { setting.CARE_TEAM_ACCESS = true; }
      expect(await stored()).toEqual({ attendingId: doctor.id, attendingName: doctor.name });
      await ward.discharge(doctor, stay.id, { disposition: "HOME", dischargeSummary: "Diuresed. Weight down 3 kg. Sent home on furosemide." });
      await expect(ward.setAttending(nurse, stay.id, { attendingId: next.id }), "the stay has ended").rejects.toEqual(status(409));
    } finally { await db.user.delete({ where: { id: second.id } }); }
  });

  it("lets the desk, or a clinician on the team for a colleague, record the patient's own physician; nobody names themself; the patient sees it", async () => {
    const p = await patient(), doctor = who["dr.rao"], nurse = who["nurse.priya"], mine = doctor.practitionerId!;
    const own = async () => (await db.patient.findUniqueOrThrow({ where: { id: p.id }, select: { primaryPhysicianId: true } })).primaryPhysicianId;
    await expect(access.setOwnPhysician(doctor, p.id, { practitionerId: mine }), "not without opening the chart").rejects.toEqual(status(access.RESTRICTED));
    await access.breakGlass(doctor, p.id, { reason: "Reviewing a referral letter" });
    await expect(access.setOwnPhysician(doctor, p.id, { practitionerId: mine }), "a reason is not the team").rejects.toEqual(status(403));
    await expect(access.setOwnPhysician(who.pharmacy, p.id, { practitionerId: mine })).rejects.toEqual(status(403));
    await expect(access.setOwnPhysician(who.frontdesk, p.id, { practitionerId: "nobody" })).rejects.toEqual(status(400));
    expect(await own()).toBeNull();
    await access.setOwnPhysician(who.frontdesk, p.id, { practitionerId: mine });
    await db.chartAccessGrant.deleteMany({ where: { patientId: p.id } });
    expect([await own(), await why(doctor, p.id)]).toEqual([mine, "PRIMARY"]);
    // a nurse on the team for today's visit may change it; the physician, still on the team by that visit, may not name herself
    const noon = new Date(); noon.setHours(12, 0, 0, 0);
    await visit(p.id, mine, noon);
    await access.setOwnPhysician(nurse, p.id, { practitionerId: "" });
    expect([await own(), await why(doctor, p.id)]).toEqual([null, "VISIT"]);
    await expect(access.setOwnPhysician(doctor, p.id, { practitionerId: mine }), "not herself").rejects.toEqual(status(400));
    expect(await own()).toBeNull();
    const seen = await accessLog({ id: "the-patient", name: "Team Check", role: "PATIENT", patientId: p.id });
    expect(seen.some((e) => e.action === "patient.own-physician.set" && e.reason?.includes("Rao")), "by name").toBe(true);
    // a restricted record: a clinician needs a stated reason first; the desk, which cannot give one, still keeps this registration detail
    await db.chartAccessGrant.deleteMany({ where: { patientId: p.id } });
    await db.patient.update({ where: { id: p.id }, data: { restricted: true } });
    await expect(access.setOwnPhysician(nurse, p.id, { practitionerId: mine })).rejects.toEqual(status(access.RESTRICTED));
    await access.setOwnPhysician(who.frontdesk, p.id, { practitionerId: mine });
    expect(await own()).toBe(mine);
    await expect(access.assertChartAccess(doctor, p.id), "being her own physician does not open a restricted record").rejects.toEqual(status(access.RESTRICTED));
    await db.patient.update({ where: { id: p.id }, data: { restricted: false, primaryPhysicianId: null } });
    // a clinic that does not use care-team access: a physician records herself
    setting.CARE_TEAM_ACCESS = false;
    try { await access.setOwnPhysician(doctor, p.id, { practitionerId: mine }); expect(await own()).toBe(mine); } finally { setting.CARE_TEAM_ACCESS = true; }
  });

  it("hides the reason for a visit and what a message says from a clinician outside the team; the desk and the urgency are untouched", async () => {
    const p = await patient(), doctor = who["dr.rao"], nurse = who["nurse.priya"];
    const day = new Date(Date.now() + 40 * DAY); day.setHours(3, 30, 0, 0);
    const booked = await db.appointment.create({ data: { patientId: p.id, start: day, reason: "Lump in the breast", status: "BOOKED", createdById: who.frontdesk.id } });
    const asked = await db.appointment.create({ data: { patientId: p.id, start: new Date(day.getTime() + DAY), reason: "A private matter", status: "REQUESTED", createdById: "the-patient" } });
    await db.appointmentReminder.create({ data: { appointmentId: booked.id, outcome: "REACHED", note: "Says the lump is growing", byId: who.frontdesk.id, byName: who.frontdesk.name } });
    const row0 = async (actor: Actor) => (await listAppointments(actor, day.toLocaleDateString("en-CA"))).find((a) => a.id === booked.id);
    const onSchedule = async (actor: Actor) => (await row0(actor))?.reason;
    const request = async (actor: Actor) => (await pendingRequests(actor)).find((a) => a.id === asked.id)?.reason;
    expect([await onSchedule(who.frontdesk), await onSchedule(doctor)]).toEqual(["Lump in the breast", access.NOT_SHOWN]);
    expect([(await row0(who.frontdesk))?.reminders[0].note, (await row0(doctor))?.reminders[0]], "the note on a reminder call").toEqual(["Says the lump is growing", expect.objectContaining({ note: null, outcome: "REACHED" })]);
    expect([await request(who.frontdesk), await request(nurse)]).toEqual(["A private matter", access.NOT_SHOWN]);

    const t = await db.messageThread.create({ data: { patientId: p.id, subject: "Chest pain since morning", priority: "URGENT", category: "SYMPTOM", triageReason: "Mentions chest pain", triagedBy: "rules", messages: { create: { senderId: "the-patient", senderName: "Team Check", fromPatient: true, body: "It hurts when I breathe in" } } } });
    const row = async (actor: Actor) => (await inbox(actor)).find((x) => x.id === t.id);
    expect(await row(doctor), "listed with its urgency, so it is not missed").toMatchObject({ hidden: true, priority: "URGENT", subject: "", triageReason: null, category: "GENERAL", messages: [] });
    expect(JSON.stringify(await row(doctor))).not.toMatch(/chest|breathe/i);
    await expect(getThread(doctor, t.id)).rejects.toEqual(status(access.RESTRICTED));
    expect(await db.message.count({ where: { threadId: t.id, readAt: null } }), "a refused reader does not mark it as read").toBe(1);
    expect(await (await import("@/server/messages")).threadPatient(doctor, t.id), "the page can still point to the chart").toBe(p.id);
    await expect(reply(doctor, t.id, "Please come in today")).rejects.toEqual(status(access.RESTRICTED));
    await expect(setThreadStatus(doctor, t.id, "CLOSED")).rejects.toEqual(status(access.RESTRICTED));
    await expect(messagePatient(doctor, p.id, { subject: "Your result", body: "All normal" })).rejects.toEqual(status(access.RESTRICTED));
    // the patient reads and answers her own conversation as before
    const her: Actor = { id: "the-patient", name: "Team Check", role: "PATIENT", patientId: p.id };
    expect((await getThread(her, t.id)).messages).toHaveLength(1);
    await reply(her, t.id, "It is getting worse");
    expect(await row(doctor)).toMatchObject({ hidden: true, messages: [] });

    await access.breakGlass(doctor, p.id, { reason: "Answering her urgent message" });
    expect(await row(doctor)).toMatchObject({ hidden: false, subject: "Chest pain since morning", category: "SYMPTOM", triageReason: "Mentions chest pain" });
    expect((await getThread(doctor, t.id)).messages).toHaveLength(2);
    await reply(doctor, t.id, "Please come in today");
    await setThreadStatus(doctor, t.id, "CLOSED");
    expect([await onSchedule(doctor), await request(nurse)]).toEqual(["Lump in the breast", access.NOT_SHOWN]);
  });

  it("changes nothing while the clinic does not use it", async () => {
    setting.CARE_TEAM_ACCESS = false;
    try {
      const p = await patient();
      const day = new Date(Date.now() + 41 * DAY); day.setHours(3, 30, 0, 0);
      const booked = await db.appointment.create({ data: { patientId: p.id, start: day, reason: "Knee pain", status: "BOOKED", createdById: who.frontdesk.id } });
      const onSchedule = async (actor: Actor) => (await listAppointments(actor, day.toLocaleDateString("en-CA"))).find((a) => a.id === booked.id)?.reason;
      expect(await onSchedule(stranger)).toBe("Knee pain");
      // a restricted record is the one case that does change: its visit reason needs a stated reason from a clinician, as the chart does
      await db.patient.update({ where: { id: p.id }, data: { restricted: true } });
      expect([await onSchedule(stranger), await onSchedule(who.frontdesk)]).toEqual([access.NOT_SHOWN, "Knee pain"]);
      const t = await db.messageThread.create({ data: { patientId: p.id, subject: "About my knee", triagedBy: "rules", messages: { create: { senderId: "the-patient", senderName: "Team Check", fromPatient: true, body: "Still swollen" } } } });
      expect((await inbox(who["dr.rao"])).find((x) => x.id === t.id), "and so does what its messages say").toMatchObject({ hidden: true, subject: "", messages: [] });
      await db.patient.update({ where: { id: p.id }, data: { restricted: false } });
      await expect(access.assertChartAccess(stranger, p.id)).resolves.toBeUndefined();
      expect(await access.closedRecords(stranger, [p.id])).toEqual(new Set());
      expect(await access.careTeam(stranger, p.id)).toBeNull();
      await expect(access.breakGlass(stranger, p.id, { reason: "There is nothing to open here" })).rejects.toEqual(status(404));
      await expect(access.addToCareTeam(who["dr.rao"], p.id, { userId: who["nurse.priya"].id })).rejects.toEqual(status(404));
    } finally { setting.CARE_TEAM_ACCESS = true; }
  });
});
