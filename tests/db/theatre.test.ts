// Operating theatre lists against a real database: who may set up, book and run a list, what clashes, the three pauses in order, and what a closed record shows.
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";
import { dayOf } from "@/lib/death";
import { dayRange } from "@/lib/theatre";
import { breakGlass, NOT_SHOWN, setRestricted } from "@/server/access";
import * as deaths from "@/server/deaths";
import { fhirEverything } from "@/server/fhir";
import * as theatre from "@/server/theatre";

const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
if (!/_(test|e2e)$/.test(dbName) && process.env.ALLOW_DB_TESTS !== "1") throw new Error(`Refusing to write test data into "${dbName}". Use a database whose name ends in _test.`);

const who: Record<string, Actor> = {};
const status = (code: number) => expect.objectContaining({ status: code });
const HOUR = 3_600_000;
const today = dayRange(undefined).from;
/** A time today (possibly earlier than now: the list takes anything from midnight on) or, with a day offset, on another day. */
const at = (hour: number, days = 0) => new Date(today.getTime() + days * 24 * HOUR + hour * HOUR);
const local = (d: Date) => `${dayOf(d)}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; // as a datetime-local field sends it
let one: string, two: string, a: string, b: string, c: string, d: string, second: Actor, third: Actor;
const hernia = () => ({ theatreId: one, procedure: "Repair of inguinal hernia", side: "RIGHT", anaesthesia: "SPINAL", surgeonId: who["dr.rao"].id, start: local(at(1)), minutes: "60" });
const tick = (step: string) => ({ step, confirmed: "on" });

beforeAll(async () => {
  for (const u of await db.user.findMany()) who[u.email.split("@")[0]] = { id: u.id, name: u.name, role: u.role, patientId: u.patientId };
  const person = (n: number, firstName: string) => db.patient.create({ data: { mrn: `SHTHEATRE${n}`, firstName, lastName: "Theatretest", dateOfBirth: new Date("1970-01-01"), gender: "FEMALE" } });
  [a, b, c, d] = (await Promise.all([person(1, "Anita"), person(2, "Bela"), person(3, "Chitra"), person(4, "Divya")])).map((p) => p.id);
  const doctor = async (n: string) => {
    const u = await db.user.create({ data: { email: `theatre.${n.toLowerCase()}@test.invalid`, name: `Dr. ${n} Surgeon`, role: "PHYSICIAN", password: "x" } });
    return { id: u.id, name: u.name, role: "PHYSICIAN", patientId: null } as Actor;
  };
  [second, third] = [await doctor("Second"), await doctor("Third")];
});

describe("theatre set-up", () => {
  it("is the administrator's, holds no patient data, and refuses a name twice", async () => {
    await expect(theatre.createTheatre(who["nurse.priya"], { name: "Theatre Test 1" })).rejects.toEqual(status(403));
    await expect(theatre.createTheatre(who.admin, { name: "T" })).rejects.toThrow();
    await theatre.createTheatre(who.admin, { name: "Theatre Test 1" });
    await theatre.createTheatre(who.admin, { name: "Theatre Test 2" });
    await expect(theatre.createTheatre(who.admin, { name: "Theatre Test 1" })).rejects.toEqual(status(409));
    const rooms = await theatre.theatres(who.admin);
    [one, two] = ["Theatre Test 1", "Theatre Test 2"].map((n) => rooms.find((r) => r.name === n)!.id);
    expect(rooms.find((r) => r.id === one)).toEqual({ id: one, name: "Theatre Test 1", isActive: true, toCome: 0 });
    for (const actor of [who.frontdesk, who.pharmacy, who["asha.verma"]]) await expect(theatre.theatres(actor)).rejects.toEqual(status(403));
    await expect(theatre.theatreList(who.admin), "the administrator sets theatres up and reads no list").rejects.toEqual(status(403));
  });
});

describe("booking an operation", () => {
  let first: string;
  it("is for the clinical team, needs the side and the anaesthesia chosen, a physician as surgeon and a time from today on", async () => {
    for (const actor of [who.frontdesk, who.admin, who.pharmacy, who["asha.verma"]]) await expect(theatre.bookOperation(actor, a, hernia())).rejects.toEqual(status(403));
    await expect(theatre.bookOperation(who["nurse.priya"], a, { ...hernia(), side: "" }), "the side is never assumed").rejects.toThrow(/Choose the side/);
    await expect(theatre.bookOperation(who["nurse.priya"], a, { ...hernia(), anaesthesia: undefined })).rejects.toThrow(/anaesthesia/);
    await expect(theatre.bookOperation(who["nurse.priya"], a, { ...hernia(), surgeonId: who["nurse.priya"].id })).rejects.toEqual(status(400));
    await expect(theatre.bookOperation(who["nurse.priya"], a, { ...hernia(), start: local(at(1, -1)) })).rejects.toThrow(/before today/);
    await expect(theatre.bookOperation(who["nurse.priya"], a, { ...hernia(), start: local(at(1, 400)) })).rejects.toThrow(/more than a year/);
    await expect(theatre.bookOperation(who["nurse.priya"], a, { ...hernia(), minutes: "5" })).rejects.toThrow();
    await expect(theatre.bookOperation(who["nurse.priya"], "no-such-patient", hernia())).rejects.toEqual(status(404));
    first = (await theatre.bookOperation(who["nurse.priya"], a, hernia())).id;
    expect(await db.operation.findUniqueOrThrow({ where: { id: first } })).toMatchObject({ status: "BOOKED", side: "RIGHT", surgeonName: who["dr.rao"].name, bookedByName: who["nurse.priya"].name, minutes: 60 });
    expect(await db.auditEvent.count({ where: { action: "theatre.operation.book", patientId: a } })).toBe(1);
    expect((await theatre.theatres(who.admin)).find((r) => r.id === one)!.toCome, "the administrator sees a number, no names").toBe(1);
  });

  it("refuses a theatre, a patient or a surgeon in two places at once, and takes a booking that starts as another ends", async () => {
    const other = { ...hernia(), surgeonId: second.id };
    await expect(theatre.bookOperation(who["dr.rao"], b, { ...other, start: local(at(1.5)) })).rejects.toThrow(/Theatre Test 1 is taken/);
    await expect(theatre.bookOperation(who["dr.rao"], a, { ...other, theatreId: two, start: local(at(1.5)) })).rejects.toThrow(/This patient already has an operation/);
    await expect(theatre.bookOperation(who["dr.rao"], b, { ...hernia(), theatreId: two, start: local(at(1.5)) })).rejects.toThrow(/surgeon is in another operation/);
    await theatre.bookOperation(who["dr.rao"], b, { ...other, start: local(at(2)) }); // straight after the first
    // a long operation is still in the way four hours after it starts
    await theatre.bookOperation(who["dr.rao"], c, { ...hernia(), theatreId: two, surgeonId: third.id, start: local(at(13)), minutes: "300" });
    await expect(theatre.bookOperation(who["dr.rao"], b, { ...hernia(), theatreId: two, start: local(at(17)), minutes: "30" })).rejects.toThrow(/Theatre Test 2 is taken/);
    await db.operation.deleteMany({ where: { theatreId: two, start: at(13) } });
    // two people booking the same theatre for the same time in the same moment: one goes through
    const both = await Promise.allSettled([
      theatre.bookOperation(who["dr.rao"], c, { ...hernia(), start: local(at(5)) }),
      theatre.bookOperation(who["nurse.priya"], b, { ...other, start: local(at(5)) }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    await db.operation.deleteMany({ where: { theatreId: one, start: at(5) } });
  });

  it("does not close a theatre with an operation still to come, and takes no booking in one that is out of use", async () => {
    await expect(theatre.setTheatreActive(who["nurse.priya"], two, false)).rejects.toEqual(status(403));
    await expect(theatre.setTheatreActive(who.admin, one, false)).rejects.toThrow(/still to come/);
    await theatre.setTheatreActive(who.admin, two, false);
    await expect(theatre.bookOperation(who["dr.rao"], c, { ...hernia(), theatreId: two, start: local(at(8)) })).rejects.toThrow(/not in use/);
    await theatre.setTheatreActive(who.admin, two, true);
  });

  it("moves only an operation that has not started, to a free time, and a cancelled one frees its time", async () => {
    const third = (await theatre.bookOperation(who["dr.rao"], c, { ...hernia(), surgeonId: second.id, start: local(at(4)) })).id; // the third booking, not the third surgeon
    await expect(theatre.moveOperation(who.frontdesk, third, { theatreId: one, start: local(at(6)), minutes: "30" })).rejects.toEqual(status(403));
    await expect(theatre.moveOperation(who["dr.rao"], third, { theatreId: one, start: local(at(1.5)), minutes: "30" })).rejects.toThrow(/taken/);
    await theatre.moveOperation(who["dr.rao"], third, { theatreId: one, start: local(at(4.5)), minutes: "60" }); // half an hour later: its own old time is not in its way
    await theatre.moveOperation(who["dr.rao"], third, { theatreId: two, start: local(at(4, 1)), minutes: "45" }); // tomorrow, the other theatre
    expect(await db.auditEvent.count({ where: { action: "theatre.operation.move", patientId: c } })).toBe(2);
    expect(await db.operation.findUniqueOrThrow({ where: { id: third } })).toMatchObject({ theatreId: two, start: at(4, 1), minutes: 45, status: "BOOKED" });
    await expect(theatre.recordStep(who["nurse.priya"], third, tick("SIGN_IN")), "not before its day").rejects.toThrow(/booked for/);
    await expect(theatre.cancelOperation(who["dr.rao"], third, { reason: "no" })).rejects.toThrow(/Say why/);
    await theatre.cancelOperation(who["dr.rao"], third, { reason: "Patient has a chest infection" });
    expect(await db.operation.findUniqueOrThrow({ where: { id: third } })).toMatchObject({ status: "CANCELLED", cancelledByName: who["dr.rao"].name, cancelReason: "Patient has a chest infection" });
    expect(await db.auditEvent.count({ where: { action: "theatre.operation.cancel", patientId: c } })).toBe(1);
    await expect(theatre.cancelOperation(who["dr.rao"], third, { reason: "Again, by mistake" })).rejects.toEqual(status(409));
    await expect(theatre.moveOperation(who["dr.rao"], third, { theatreId: two, start: local(at(9, 1)), minutes: "45" })).rejects.toEqual(status(409));
    await theatre.bookOperation(who["dr.rao"], c, { ...hernia(), theatreId: two, surgeonId: second.id, start: local(at(4, 1)), minutes: "45" }); // the freed time
  });
});

describe("the three pauses", () => {
  let op: string;
  it("are made in order, each with its box ticked, by someone on the clinical team", async () => {
    op = (await db.operation.findFirstOrThrow({ where: { patientId: a, status: "BOOKED" } })).id;
    await expect(theatre.recordStep(who.frontdesk, op, tick("SIGN_IN"))).rejects.toEqual(status(403));
    await expect(theatre.recordStep(who["nurse.priya"], op, { step: "SIGN_IN" }), "an unticked box is not a check").rejects.toThrow(/Tick the box/);
    await expect(theatre.recordStep(who["nurse.priya"], op, tick("TIME_OUT"))).rejects.toThrow(/Sign in \(before anaesthesia\) comes first/);
    await expect(theatre.recordStep(who["nurse.priya"], op, tick("SHORTCUT"))).rejects.toThrow();
    await expect(theatre.recordStep(who["nurse.priya"], "no-such-operation", tick("SIGN_IN"))).rejects.toEqual(status(404));
    // two people recording the same pause in the same moment: it is stamped once
    const both = await Promise.allSettled([theatre.recordStep(who["nurse.priya"], op, tick("SIGN_IN")), theatre.recordStep(who["dr.rao"], op, tick("SIGN_IN"))]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await db.operation.findUniqueOrThrow({ where: { id: op } })).toMatchObject({ status: "IN_THEATRE", timeOutAt: null });
    await expect(theatre.moveOperation(who["dr.rao"], op, { theatreId: one, start: local(at(7)), minutes: "60" }), "it has started").rejects.toEqual(status(409));
    await expect(theatre.recordStep(who["nurse.priya"], op, tick("SIGN_OUT"))).rejects.toThrow(/Time out/);
  });

  it("do not sign a patient in for two operations at once, and an operation can be called off until the first cut", async () => {
    const again = (await theatre.bookOperation(who["dr.rao"], a, { ...hernia(), theatreId: two, start: local(at(10)), procedure: "Second look" })).id;
    await expect(theatre.recordStep(who["nurse.priya"], again, tick("SIGN_IN"))).rejects.toThrow(/already signed in/);
    await theatre.cancelOperation(who["nurse.priya"], again, { reason: "Booked twice by mistake" });
    await theatre.recordStep(who["dr.rao"], op, tick("TIME_OUT"));
    await expect(theatre.cancelOperation(who["dr.rao"], op, { reason: "Surgeon called away" }), "after the first cut it is finished, not cancelled").rejects.toThrow(/has started/);
    await theatre.recordStep(who["nurse.priya"], op, tick("SIGN_OUT"));
    const done = await db.operation.findUniqueOrThrow({ where: { id: op } });
    expect(done).toMatchObject({ status: "DONE", timeOutByName: who["dr.rao"].name, signOutByName: who["nurse.priya"].name });
    expect(done.signInAt! <= done.timeOutAt! && done.timeOutAt! <= done.signOutAt!).toBe(true);
    await expect(theatre.recordStep(who["nurse.priya"], op, tick("SIGN_OUT"))).rejects.toEqual(status(409));
    expect(await db.auditEvent.count({ where: { action: "theatre.operation.step", patientId: a } })).toBe(3);
  });

  it("let a patient who is signed in be called off before the first cut, and one whose operation finished early go back to theatre", async () => {
    const off = (await theatre.bookOperation(who["nurse.priya"], d, { ...hernia(), theatreId: two, surgeonId: third.id, start: local(at(11)) })).id;
    await theatre.recordStep(who["nurse.priya"], off, tick("SIGN_IN"));
    await theatre.cancelOperation(who["dr.rao"], off, { reason: "Blood pressure too high after sign in" });
    expect(await db.operation.findUniqueOrThrow({ where: { id: off } })).toMatchObject({ status: "CANCELLED", timeOutAt: null });
    await expect(theatre.recordStep(who["nurse.priya"], off, tick("TIME_OUT"))).rejects.toEqual(status(409));

    // under way since half an hour ago and planned for four hours
    const now = new Date(), began = new Date(now.getTime() - 0.5 * HOUR), soon = { ...hernia(), theatreId: two, surgeonId: third.id, start: local(new Date(now.getTime() + 5 * 60_000)), minutes: "30", procedure: "Return to theatre for bleeding" };
    const long = await db.operation.create({ data: { patientId: d, theatreId: two, procedure: "Laparotomy", side: "NONE", anaesthesia: "GENERAL", surgeonId: third.id, surgeonName: third.name, start: began, minutes: 240, status: "IN_THEATRE", bookedByName: "test", signInAt: began, signInByName: "test", timeOutAt: began, timeOutByName: "test" } });
    await expect(theatre.bookOperation(who["dr.rao"], d, soon), "still on the table").rejects.toThrow(/already has an operation/);
    await theatre.recordStep(who["nurse.priya"], long.id, tick("SIGN_OUT")); // finished hours before its planned end
    await theatre.bookOperation(who["dr.rao"], d, soon); // the patient, the theatre and the surgeon are free again
  });
});

describe("reading the list", () => {
  it("shows a day theatre by theatre in planned order, and for a record that needs a reason who and when but not what", async () => {
    const list = await theatre.theatreList(who["nurse.priya"], dayOf(today));
    const room = list.theatres.find((t) => t.id === one)!;
    expect(room.operations.map((o) => o.patient.firstName)).toEqual(["Anita", "Bela"]);
    expect(room.operations[0]).toMatchObject({ procedure: "Repair of inguinal hernia", side: "RIGHT", status: "DONE", next: null, closed: false });
    expect(room.operations[1]).toMatchObject({ next: "SIGN_IN", canMove: true, canCancel: true });
    expect((await theatre.theatreList(who["nurse.priya"], "not-a-day")).day.key, "anything else means today").toBe(dayOf(today));
    for (const actor of [who.frontdesk, who.pharmacy, who["asha.verma"]]) await expect(theatre.theatreList(actor)).rejects.toEqual(status(403));

    await db.chartAccessGrant.deleteMany({ where: { patientId: b } });
    await setRestricted(who["dr.rao"], b, true);
    try {
      const veiled = (await theatre.theatreList(who["nurse.priya"], dayOf(today))).theatres.find((t) => t.id === one)!.operations[1];
      expect(veiled).toMatchObject({ closed: true, procedure: NOT_SHOWN, side: null, anaesthesia: null, note: null, patient: { firstName: "Bela" } });
      await expect(theatre.recordStep(who["nurse.priya"], veiled.id, tick("SIGN_IN"))).rejects.toEqual(status(423));
      await expect(theatre.cancelOperation(who["nurse.priya"], veiled.id, { reason: "Without opening the chart" })).rejects.toEqual(status(423));
      await expect(theatre.operationsOf(who["nurse.priya"], b)).rejects.toEqual(status(423));
      await expect(theatre.bookOperation(who["nurse.priya"], b, { ...hernia(), start: local(at(12)) })).rejects.toEqual(status(423));
    } finally {
      await breakGlass(who["dr.rao"], b, { reason: "Lifting the restriction after the test" });
      await setRestricted(who["dr.rao"], b, false);
    }
    expect((await theatre.operationsOf(who["dr.rao"], a)).map((o) => o.status)).toEqual(["CANCELLED", "DONE"]);
  });

  it("keeps an operation begun yesterday and not signed out on today's list, and forgets the booking of an archived record", async () => {
    const e = await db.patient.create({ data: { mrn: "SHTHEATRE5", firstName: "Esha", lastName: "Theatretest", dateOfBirth: new Date("1970-01-01"), gender: "FEMALE" } });
    // begun late last night by the second surgeon, planned to run half an hour into today
    const late = await db.operation.create({ data: { patientId: e.id, theatreId: two, procedure: "Emergency laparotomy", side: "NONE", anaesthesia: "GENERAL", surgeonId: second.id, surgeonName: second.name, start: at(23.5, -1), minutes: 60, status: "IN_THEATRE", bookedByName: "test", signInAt: at(23.5, -1), signInByName: "test" } });
    const missed = await db.operation.create({ data: { patientId: e.id, theatreId: two, procedure: "Booked and never started", side: "LEFT", anaesthesia: "LOCAL", surgeonId: third.id, surgeonName: third.name, start: at(9, -1), minutes: 30, bookedByName: "test" } });
    const rows = async (day: Date) => (await theatre.theatreList(who["nurse.priya"], dayOf(day))).theatres.find((t) => t.id === two)!.operations.filter((o) => o.patient.id === e.id).map((o) => ({ id: o.id, carried: o.carried, next: o.next }));
    expect(await rows(today), "what yesterday left open is on today's list, oldest first").toEqual([{ id: missed.id, carried: true, next: "SIGN_IN" }, { id: late.id, carried: true, next: "TIME_OUT" }]);
    expect(await rows(at(0, -1)), "and on its own day").toEqual([{ id: missed.id, carried: false, next: "SIGN_IN" }, { id: late.id, carried: false, next: "TIME_OUT" }]);
    expect(await rows(at(0, 1)), "not on tomorrow's").toEqual([]);
    const early = { ...hernia(), surgeonId: second.id, start: local(at(0.25)), minutes: "30" }; // theatre one, a quarter past midnight
    await expect(theatre.bookOperation(who["dr.rao"], b, early), "the surgeon is still in last night's operation").rejects.toThrow(/surgeon is in another operation/);
    const toCome = async () => (await theatre.theatres(who.admin)).find((r) => r.id === two)!.toCome;
    const before = await toCome();
    await db.patient.update({ where: { id: e.id }, data: { deletedAt: new Date() } });
    expect(await toCome(), "an archived record holds no theatre: both of its open operations are gone").toBe(before - 2);
    expect(await rows(today)).toEqual([]);
    await expect(theatre.operationsOf(who["dr.rao"], e.id)).resolves.toEqual([]);
    await theatre.bookOperation(who["dr.rao"], b, early); // nor a surgeon
  });

  it("exports an operation that took place as a procedure with its side, and not one only booked or called off", async () => {
    const done = (await fhirEverything(who["dr.rao"], a, "Procedure")).entry.map((e) => e.resource as unknown as { status: string; code: { text: string }; bodySite?: { text: string }[]; performedPeriod: { start: string; end?: string }; performer: { actor: { display: string } }[] });
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ status: "completed", code: { text: "Repair of inguinal hernia" }, bodySite: [{ text: "Right" }], performer: [{ actor: { display: who["dr.rao"].name } }] });
    expect(done[0].performedPeriod.end).toBeTruthy();
    expect((await fhirEverything(who["dr.rao"], b, "Procedure")).entry, "only booked").toHaveLength(0);
  });

  it("calls off the operations still to come when a death is confirmed, and books none for someone who has died", async () => {
    const waiting = await db.operation.findFirstOrThrow({ where: { patientId: c, status: "BOOKED" } });
    const reported = await deaths.recordDeath(who.frontdesk, c, { date: dayOf(at(0, -1)), time: "", note: "Son, by telephone", checked: "yes" });
    // a death one person has reported and nobody has confirmed stops nothing, as for a visit
    await theatre.bookOperation(who["dr.rao"], c, { ...hernia(), theatreId: two, surgeonId: second.id, start: local(at(15, 2)) });
    // on the table, signed in and not yet cut, when the death is confirmed
    const table = await db.operation.create({ data: { patientId: c, theatreId: two, procedure: "Under way", side: "NONE", anaesthesia: "GENERAL", surgeonId: second.id, surgeonName: second.name, start: at(18, 3), minutes: 30, status: "IN_THEATRE", bookedByName: "test", signInAt: new Date(), signInByName: "test" } });
    expect((await deaths.decideDeath(who["nurse.priya"], reported.id, "CONFIRMED")).message, "the person confirming is told").toMatch(/2 operations called off/);
    expect(await db.operation.findUniqueOrThrow({ where: { id: waiting.id } })).toMatchObject({ status: "CANCELLED", cancelReason: "The patient's death was confirmed", cancelledByName: who["nurse.priya"].name });
    await expect(theatre.bookOperation(who["dr.rao"], c, { ...hernia(), start: local(at(14)) })).rejects.toThrow(/recorded as having died/);
    // the one under way is left to the team: not cut, and still theirs to cancel
    expect((await db.operation.findUniqueOrThrow({ where: { id: table.id } })).status).toBe("IN_THEATRE");
    await expect(theatre.recordStep(who["dr.rao"], table.id, tick("TIME_OUT"))).rejects.toThrow(/recorded as having died/);
    await theatre.cancelOperation(who["dr.rao"], table.id, { reason: "The patient died before the operation began" });
    // taken back by two people: the operations are not put back, and the person confirming is told how many to book again
    const back = await deaths.requestDeathCorrection(who["nurse.priya"], c, { kind: "RETRACTION", note: "Recorded on the wrong patient" });
    expect((await deaths.decideDeath(who["dr.rao"], back.id, "CONFIRMED")).message).toMatch(/2 operations called off at the death to book again/);
    // and it stays on the list of decided steps, where it can be read after the button has gone
    expect((await deaths.deathSteps(who["dr.rao"])).decided.filter((s) => s.patientId === c).map((s) => s.operations)).toEqual([2, 2]);
    expect(await db.operation.count({ where: { patientId: c, status: "BOOKED" } })).toBe(0);
    await theatre.bookOperation(who["dr.rao"], c, { ...hernia(), theatreId: two, surgeonId: second.id, start: local(at(15, 2)) });
  });
});
