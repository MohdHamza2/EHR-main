// Operating theatre lists against a real database: who may set up, book and run a list, what clashes, the three pauses in order, and what a closed record shows.
import { beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { readFileSync } from "node:fs";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";
import { dayOf } from "@/lib/death";
import { env } from "@/lib/env";
import { dayRange, standingSince } from "@/lib/theatre";
import { breakGlass, NOT_SHOWN, onTeams, setRestricted } from "@/server/access";
import * as deaths from "@/server/deaths";
import { fhirEverything } from "@/server/fhir";
import * as portal from "@/server/portal";
import * as billing from "@/server/billing";
import * as theatre from "@/server/theatre";
import { together, withoutAudit } from "./audit-fault";

const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
if (!/_(test|e2e)$/.test(dbName) && process.env.ALLOW_DB_TESTS !== "1") throw new Error(`Refusing to write test data into "${dbName}". Use a database whose name ends in _test.`);

const who: Record<string, Actor> = {};
const status = (code: number) => expect.objectContaining({ status: code });
const HOUR = 3_600_000;
const today = dayRange(undefined).from;
/** A time today (possibly earlier than now: the list takes anything from midnight on) or, with a day offset, on another day. */
const at = (hour: number, days = 0) => new Date(today.getTime() + days * 24 * HOUR + hour * HOUR);
const local = (d: Date) => `${dayOf(d)}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; // as a datetime-local field sends it
let one: string, two: string, a: string, b: string, c: string, d: string, second: Actor, third: Actor, fourth: Actor;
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
  [second, third, fourth] = [await doctor("Second"), await doctor("Third"), await doctor("Fourth")];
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
    expect(await withoutAudit(async () => theatre.recordStep(who["dr.rao"], op, tick("TIME_OUT"))), "no audit entry, so no time out").toMatchObject({ code: "P2002" });
    expect(await db.operation.findUniqueOrThrow({ where: { id: op } })).toMatchObject({ status: "IN_THEATRE", timeOutAt: null });
    await theatre.recordStep(who["dr.rao"], op, tick("TIME_OUT"));
    await together("Operation", "id", op, "theatre.operation.step");
    await expect(theatre.cancelOperation(who["dr.rao"], op, { reason: "Surgeon called away" }), "after the first cut it is finished, not cancelled").rejects.toThrow(/has started/);
    expect(await withoutAudit(async () => theatre.recordStep(who["nurse.priya"], op, tick("SIGN_OUT"))), "no audit entry, so no sign out").toMatchObject({ code: "P2002" });
    expect(await db.operation.findUniqueOrThrow({ where: { id: op } })).toMatchObject({ status: "IN_THEATRE", signOutAt: null });
    await theatre.recordStep(who["nurse.priya"], op, tick("SIGN_OUT"));
    await together("Operation", "id", op, "theatre.operation.step");
    const done = await db.operation.findUniqueOrThrow({ where: { id: op } });
    expect(done).toMatchObject({ status: "DONE", timeOutByName: who["dr.rao"].name, signOutByName: who["nurse.priya"].name });
    expect(done.signInAt! <= done.timeOutAt! && done.timeOutAt! <= done.signOutAt!).toBe(true);
    await expect(theatre.recordStep(who["nurse.priya"], op, tick("SIGN_OUT"))).rejects.toEqual(status(409));
    expect(await db.auditEvent.count({ where: { action: "theatre.operation.step", patientId: a } })).toBe(3);
  });

  it("let a patient who is signed in be called off before the first cut, and one whose operation finished early go back to theatre", async () => {
    const off = (await theatre.bookOperation(who["nurse.priya"], d, { ...hernia(), theatreId: two, surgeonId: third.id, start: local(at(11)) })).id;
    expect(await withoutAudit(async () => theatre.recordStep(who["nurse.priya"], off, tick("SIGN_IN"))), "no audit entry, so no sign in").toMatchObject({ code: "P2002" });
    expect(await db.operation.findUniqueOrThrow({ where: { id: off } })).toMatchObject({ status: "BOOKED", signInAt: null });
    await theatre.recordStep(who["nurse.priya"], off, tick("SIGN_IN"));
    await together("Operation", "id", off, "theatre.operation.step");
    expect(await withoutAudit(async () => theatre.cancelOperation(who["dr.rao"], off, { reason: "Blood pressure too high after sign in" })), "no audit entry, so no cancellation").toMatchObject({ code: "P2002" });
    expect(await db.operation.findUniqueOrThrow({ where: { id: off } })).toMatchObject({ status: "IN_THEATRE", cancelledAt: null });
    await theatre.cancelOperation(who["dr.rao"], off, { reason: "Blood pressure too high after sign in" });
    await together("Operation", "id", off, "theatre.operation.cancel");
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
    // a printed sheet on how to prepare is out for the one waiting; nothing about a paper is answered for one already in theatre
    await db.operation.updateMany({ where: { id: { in: [waiting.id, table.id] } }, data: { preparationPrintedAt: new Date() } });
    for (const how of ["told", "sheet", "none"]) await expect(theatre.settlePaper(who["nurse.priya"], table.id, { how }), how).rejects.toEqual(status(409));
    await db.operation.update({ where: { id: table.id }, data: { preparationHanded: true } });
    await expect(theatre.settlePaper(who["nurse.priya"], table.id, { how: "mistake" }), "in theatre: nothing about a paper is answered").rejects.toEqual(status(409));
    await db.operation.update({ where: { id: waiting.id }, data: { preparationHanded: true, preparationOpenedBy: ["Someone"] } });
    expect((await deaths.decideDeath(who["nurse.priya"], reported.id, "CONFIRMED")).message, "the person confirming is told").toMatch(/2 operations called off/);
    // and nobody is asked to tell the patient about that paper
    expect(await db.operation.count({ where: { patientId: c, OR: [{ preparationPrintedAt: { not: null } }, { preparationHanded: true }, { preparationOpenedBy: { isEmpty: false } }] } })).toBe(0);
    expect(await theatre.papersOf(who.frontdesk, c)).toEqual({ closed: false, rows: [] });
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

describe("the patient's own coming operations", () => {
  it("shows the patient how to prepare, in the clinic's own words, and says when they were written for another time", async () => {
    const person = await db.patient.create({ data: { mrn: "SHTHEATRE61", firstName: "Mina", lastName: "Preptest", dateOfBirth: new Date("1980-01-01"), gender: "FEMALE" } });
    const u = await db.user.create({ data: { email: "mina.portal@test.invalid", name: "Mina Preptest", role: "PATIENT", password: "x", patientId: person.id } });
    const mina: Actor = { id: u.id, name: u.name, role: "PATIENT", patientId: person.id }, nurse = who["nurse.priya"], doctor = who["dr.rao"];
    const op = await theatre.bookOperation(nurse, person.id, { ...hernia(), surgeonId: fourth.id, start: local(at(11, 5)) });
    const mine = async () => (await theatre.ownComingOperations(mina)).find((o) => o.id === op.id)!;
    const row = () => db.operation.findUniqueOrThrow({ where: { id: op.id }, select: { preparation: true, preparationAt: true, preparationByName: true, start: true, theatreId: true } });
    // what a page opened now holds: the copy it shows, and the time and theatre it shows
    const page = async () => { const r = await row(); return { seen: r.preparationAt?.toISOString() ?? "", planned: `${r.start.toISOString()} ${r.theatreId}` }; };
    const write = async (actor: Actor, preparation: unknown, from?: { seen: string; planned: string }) => theatre.setPreparation(actor, op.id, { preparation, ...(from ?? await page()) });
    const trail = async () => (await db.auditEvent.findMany({ where: { action: "theatre.operation.preparation", patientId: person.id } })).map((e) => e.outcomeDescription).sort();
    const onChart = async () => (await theatre.operationsOf(nurse, person.id)).find((o) => o.id === op.id)!;
    expect(await mine()).toMatchObject({ preparation: null, preparationAt: null, preparationFor: null, preparationMoved: false });
    // written by those who run the theatre list: not the desk, the administrator, this patient or another
    for (const actor of [who.frontdesk, who.admin, mina, who["asha.verma"]]) await expect(write(actor, "Come at 7"), actor.role).rejects.toEqual(status(403));
    expect(await trail()).toEqual([]);

    const words = "Come to the ward at 7:00.\nNothing to eat after midnight; water until 5:00.\nदवाइयाँ साथ लाएँ।";
    const saved = await write(nurse, `  ${words.replace(/\n/g, "\r\n")}  `);
    expect(saved, "the form is told which copy it now holds").toBe((await page()).seen);
    expect(await mine(), "as written, in any language, with the line breaks").toMatchObject({ preparation: words, preparationMoved: false, preparationFor: null, preparationAt: (await row()).preparationAt });
    expect(await onChart()).toMatchObject({ preparation: words, preparationByName: nurse.name, prepStale: false, canPrepare: true });
    expect(JSON.stringify(await theatre.ownComingOperations(who["asha.verma"])), "another patient reads none of it").not.toContain("Come to the ward");
    // a form filled from an older copy does not wipe what a colleague wrote since
    await expect(write(doctor, "Come at 8", { ...(await page()), seen: "" })).rejects.toThrow(new RegExp(`${nurse.name} changed these instructions`));
    expect((await row()).preparation).toBe(words);
    // the same words again change nothing and leave no entry; other words do
    const first = (await page()).seen;
    expect(await write(doctor, words)).toBe(first);
    expect([(await page()).seen, (await row()).preparationByName]).toEqual([first, nurse.name]);
    const more = `${words}\nBring your reports.`;
    await write(doctor, more);
    expect((await row()).preparationByName).toBe(doctor.name);
    // refused: too long, nothing a person can read, the words left out, something that is not text, a form that does not say what it was filled from
    await expect(write(nurse, "x".repeat(2001))).rejects.toThrow(/under 2,000/);
    await expect(write(nurse, "\u200B\u200D \u202E")).rejects.toThrow(/in words/);
    for (const bad of [undefined, ["Come at 7"], { not: "" }, 7]) await expect(write(nurse, bad), String(bad)).rejects.toBeInstanceOf(ZodError);
    await expect(theatre.setPreparation(nurse, op.id, { preparation: "Come at 7" })).rejects.toBeInstanceOf(ZodError);
    await expect(theatre.setPreparation(nurse, op.id, { preparation: "Come at 7", seen: (await page()).seen })).rejects.toBeInstanceOf(ZodError);
    await expect(theatre.setPreparation(nurse, op.id, await page()), "words left out are not a request to remove them").rejects.toBeInstanceOf(ZodError);
    expect((await row()).preparation).toBe(more);
    // marks that hide in text or reorder it on screen are dropped; the joiner an Indian script needs stays
    await write(nurse, "Come at \u202E7:00\u200B\u0000. क्\u200Dष");
    expect((await row()).preparation).toBe("Come at 7:00. क्\u200Dष");
    // two people saving in the same instant: one is saved and the other is told
    const both = await page();
    const outcome = await Promise.allSettled([write(nurse, `${more}\nA`, both), write(doctor, `${more}\nB`, both)]);
    expect(outcome.map((o) => o.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((outcome.find((o) => o.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
    const told = (await row()).preparation!;

    // moved: the words stay, and the patient and the team are told they were written for the earlier time
    const old = await page(), was = (await row()).start;
    await theatre.moveOperation(nurse, op.id, { theatreId: one, start: local(at(15, 6)), minutes: "60" });
    expect(await mine()).toMatchObject({ preparation: told, preparationMoved: true, preparationFor: was, preparationElsewhere: false });
    expect(await onChart()).toMatchObject({ prepStale: true, preparationFor: was });
    // a page still showing the old time cannot save new words, nor say the old ones hold: its writer never saw the new time
    await expect(write(doctor, "Come at 14:00", old)).rejects.toThrow(/was moved after you opened this page/);
    await expect(write(doctor, told, old)).rejects.toEqual(status(409));
    expect(await mine()).toMatchObject({ preparation: told, preparationMoved: true });
    // from a page that shows the new time, the same words say they hold
    await write(nurse, told);
    expect(await mine()).toMatchObject({ preparation: told, preparationMoved: false, preparationFor: null });
    expect(await onChart()).toMatchObject({ prepStale: false, preparationByName: nurse.name });
    // a colleague's change of theatre commits between this save's reading of the operation and its write:
    // the save is refused, not written for a place its writer was never shown
    const here = await page(), second = (await row()).start;
    let commit!: () => void, begun!: () => void;
    const held = new Promise<void>((r) => (commit = r)), locked = new Promise<void>((r) => (begun = r));
    const colleague = db.$transaction(async (tx) => { await tx.operation.update({ where: { id: op.id }, data: { theatreId: two } }); begun(); await held; }, { timeout: 30_000 });
    await locked;
    const late = write(doctor, `${told}\nC`, here).then(() => "saved", (e: Error) => e.message);
    for (let i = 0; ; i++) { // until the save is waiting for the row the colleague holds
      const [{ n }] = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_locks WHERE NOT granted`;
      if (Number(n) > 0) break;
      if (i > 400) { commit(); throw new Error("the save never reached its write"); }
      await new Promise((r) => setTimeout(r, 25));
    }
    commit();
    await colleague;
    expect(await late).toMatch(/changed while you were working/);
    // another theatre at the same time is a move too: the patient is told, without naming a time that did not change
    expect(await mine()).toMatchObject({ preparation: told, preparationMoved: true, preparationFor: null, preparationElsewhere: true });
    expect(await onChart()).toMatchObject({ prepStale: true });
    await expect(write(doctor, told, here)).rejects.toThrow(/was moved after you opened this page/);
    // back in the theatre and at the time they were written for: they hold again
    await theatre.moveOperation(nurse, op.id, { theatreId: one, start: local(second), minutes: "60" });
    expect(await mine()).toMatchObject({ preparationMoved: false, preparationFor: null, preparationElsewhere: false });
    // another time and another theatre
    await theatre.moveOperation(nurse, op.id, { theatreId: two, start: local(at(16, 6)), minutes: "60" });
    expect(await mine()).toMatchObject({ preparationMoved: true, preparationFor: second, preparationElsewhere: true });

    // a restricted record: nothing of the instructions is on the day's list, not even that they are out of date, and changing them asks for a reason first
    await db.patient.update({ where: { id: person.id }, data: { restricted: true } });
    try {
      await expect(write(nurse, "Come at 9")).rejects.toEqual(status(423));
      const day = await theatre.theatreList(nurse, dayOf(at(16, 6)));
      expect(day.theatres.flatMap((t) => t.operations).find((o) => o.id === op.id)).toMatchObject({ closed: true, preparation: null, preparationAt: null, preparationByName: null, preparationFor: null, preparationTheatreId: null, prepStale: false });
      expect(JSON.stringify(day)).not.toContain("Come to the ward");
      expect(await mine(), "the patient still reads their own, with the warning").toMatchObject({ preparation: told, preparationMoved: true });
    } finally { await db.patient.update({ where: { id: person.id }, data: { restricted: false } }); }
    expect(await onChart(), "open again: it was hidden, not cleared").toMatchObject({ preparation: told, prepStale: true });
    // emptied: off the portal
    await write(nurse, "   ");
    expect(await mine()).toMatchObject({ preparation: null, preparationAt: null, preparationMoved: false });
    expect(await trail()).toEqual(["changed", "changed", "changed", "kept for the new time", "removed", "written"]);
    expect(JSON.stringify(await db.auditEvent.findMany({ where: { patientId: person.id } })), "the trail says what was done, never the words").not.toMatch(/midnight|reports/);

    // a made-up id reaches nothing
    for (const bad of [{ not: "" }, undefined, 7]) await expect(theatre.setPreparation(nurse, bad as never, { preparation: "Come at 7", ...(await page()) })).rejects.toThrow(/not understood/);
    // called off: the patient is no longer told how to prepare, nothing more is written, and the chart keeps what they had been told
    await write(nurse, "Come at 6:30");
    await theatre.cancelOperation(nurse, op.id, { reason: "Patient unwell" });
    expect(await mine()).toMatchObject({ status: "CANCELLED", preparation: null, preparationAt: null, preparationMoved: false });
    await expect(write(nurse, "Come at 8")).rejects.toEqual(status(409));
    expect(await onChart()).toMatchObject({ preparation: "Come at 6:30", canPrepare: false });
  });

  it("prints how to prepare for a patient without the portal, only while the words are for the planned time, and says when a printed sheet is out of date", async () => {
    const person = await db.patient.create({ data: { mrn: "SHTHEATRE62", firstName: "Nila", lastName: "Papertest", dateOfBirth: new Date("1975-01-01"), gender: "FEMALE" } });
    const nurse = who["nurse.priya"], doctor = who["dr.rao"];
    const op = await theatre.bookOperation(nurse, person.id, { ...hernia(), surgeonId: fourth.id, start: local(at(11, 7)), note: "Staff remark: latex" });
    const row = () => db.operation.findUniqueOrThrow({ where: { id: op.id }, select: { preparationAt: true, preparationPrintedAt: true, preparationHanded: true, start: true, theatreId: true } });
    const write = async (preparation: string) => { const r = await row(); return theatre.setPreparation(nurse, op.id, { preparation, seen: r.preparationAt?.toISOString() ?? "", planned: `${r.start.toISOString()} ${r.theatreId}` }); };
    const onChart = async () => (await theatre.operationsOf(nurse, person.id)).find((o) => o.id === op.id)!;
    const onList = async (d: Date) => (await theatre.theatreList(nurse, dayOf(d))).theatres.flatMap((t) => t.operations).find((o) => o.id === op.id)!;
    const count = (action: string) => db.auditEvent.count({ where: { action, patientId: person.id } });
    /** What a sheet shows of the words and the plan, as its "the patient has this sheet" button carries it. */
    const of = (s: { preparationAt: Date | null; start: Date; theatreId: string }) => ({ seen: s.preparationAt!.toISOString(), planned: `${s.start.toISOString()} ${s.theatreId}` });
    const prints = () => count("theatre.preparation.print");
    /** Holds the row inside a colleague's uncommitted change until `mine` is waiting for it, then lets the change commit. */
    const behind = async (change: Record<string, unknown>, mine: () => Promise<unknown>) => {
      let commit!: () => void, begun!: () => void;
      const held = new Promise<void>((r) => (commit = r)), locked = new Promise<void>((r) => (begun = r));
      const colleague = db.$transaction(async (tx) => { await tx.operation.update({ where: { id: op.id }, data: change }); begun(); await held; }, { timeout: 30_000 });
      await locked;
      const late = mine().then(() => "done", (e: Error) => e.message);
      for (let i = 0; ; i++) {
        const [{ n }] = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_locks WHERE NOT granted`;
        if (Number(n) > 0) break;
        if (i > 400) { commit(); throw new Error("the second writer never reached its write"); }
        await new Promise((r) => setTimeout(r, 25));
      }
      commit();
      await colleague;
      return late;
    };
    expect((await onChart()).note).toBe("Staff remark: latex");
    // nothing written: there is no sheet
    await expect(theatre.preparationSheet(nurse, op.id)).rejects.toEqual(status(404));
    const words = "Come to the ward at 7:00.\nNothing to eat after midnight.";
    await write(words);
    // those who hand papers over may print it: not the administrator or a patient (the desk has its own test below)
    for (const actor of [who.admin, who["asha.verma"]]) {
      await expect(theatre.preparationSheet(actor, op.id), actor.role).rejects.toEqual(status(403));
      await expect(theatre.settlePaper(actor, op.id, { how: "told" }), actor.role).rejects.toEqual(status(403));
    }
    expect(await prints()).toBe(0);
    expect(await row()).toMatchObject({ preparationPrintedAt: null });
    await expect(theatre.settlePaper(nurse, op.id, { how: "told" }), "no paper is out").rejects.toEqual(status(409));

    const sheet = await theatre.preparationSheet(doctor, op.id);
    expect(sheet).toMatchObject({ preparation: words, paperOut: false, procedure: "Repair of inguinal hernia", side: "RIGHT", surgeonName: fourth.name, patient: { mrn: "SHTHEATRE62", firstName: "Nila" } });
    expect(sheet.theatre.name).toBeTruthy();
    expect(JSON.stringify(sheet), "what the team wrote for itself is not on a paper for the patient").not.toContain("latex");
    expect((await row()).preparationPrintedAt?.getTime()).toBe(sheet.stampedAt.getTime());
    expect(sheet.stampedAt.getTime()).toBeGreaterThan((await row()).preparationAt!.getTime());
    expect(await prints()).toBe(1);
    expect(await onChart()).toMatchObject({ prepStale: false, prepPaperOld: false });
    expect(await row(), "opened, which is not handed over").toMatchObject({ preparationHanded: false });
    expect(sheet.preparationHanded).toBe(false);
    // opened again while nothing changed, also by two people at once: the same paper keeps its stamp
    for (const again of await Promise.all([theatre.preparationSheet(nurse, op.id), theatre.preparationSheet(doctor, op.id)])) expect(again.stampedAt.getTime()).toBe(sheet.stampedAt.getTime());
    const out = (await row()).preparationPrintedAt!;

    // the words change after the paper was made: it is out of date, and looking at the new sheet does not say the patient has it
    await write("Come to the ward at 6:30.");
    expect((await row()).preparationAt!.getTime(), "stamped after the sheet").toBeGreaterThan(out.getTime());
    expect(await onChart()).toMatchObject({ prepPaperOld: true });
    expect(await onList(at(11, 7))).toMatchObject({ prepPaperOld: true, prepStale: false });
    const second = await theatre.preparationSheet(nurse, op.id);
    for (const reader of [doctor, nurse]) expect(await theatre.preparationSheet(reader, op.id)).toMatchObject({ preparation: "Come to the ward at 6:30.", paperOut: true });
    expect((await row()).preparationPrintedAt?.getTime(), "the stamp of the paper that is out is kept").toBe(out.getTime());
    expect(await onChart(), "still said, however often the sheet is opened").toMatchObject({ prepPaperOld: true });
    // only saying so clears it: the patient has the new sheet, which is a paper out from now on
    for (const bad of [{}, { how: "" }, { how: "yes" }, { how: ["sheet"] }, { how: "sheet", seen: 7 }]) await expect(theatre.settlePaper(nurse, op.id, bad)).rejects.toBeInstanceOf(ZodError);
    // and it is said of one sheet: not of a sheet nobody names, nor of one whose words a colleague has changed since it was opened
    await expect(theatre.settlePaper(nurse, op.id, { how: "sheet" }), "which sheet?").rejects.toEqual(status(409));
    await write("Come to the ward at 6:15.");
    await expect(theatre.settlePaper(nurse, op.id, { how: "sheet", ...of(second) }), "the patient holds 6:30, the record says 6:15").rejects.toEqual(status(409));
    await expect(theatre.settlePaper(nurse, op.id, { how: "sheet", ...of(await row()), planned: "elsewhere" }), "the words it showed, but not the plan").rejects.toEqual(status(409));
    expect(await onChart(), "still said").toMatchObject({ prepPaperOld: true });
    const counted = (await onChart()).paperToken;
    expect(await behind({ preparationOpenedBy: { push: "A Colleague" } }, () => theatre.settlePaper(nurse, op.id, { how: "none", seen: counted })), "a colleague opened the sheet in the same instant").toMatch(/changed while you were working/);
    expect((await onChart()).paperOpeners, "and is named from then on").toContain("A Colleague");
    expect(await behind({ preparationHanded: true }, () => theatre.settlePaper(nurse, op.id, { how: "told" })), "a colleague said the patient has it, in the same instant").toMatch(/changed while you were working/);
    await theatre.settlePaper(nurse, op.id, { how: "sheet", ...of(await theatre.preparationSheet(nurse, op.id)) });
    // said once: now the patient counts as holding this sheet, and nobody can say that none was handed over
    expect(await row()).toMatchObject({ preparationHanded: true });
    expect(await onChart()).toMatchObject({ preparationHanded: true });
    await expect(theatre.settlePaper(nurse, op.id, { how: "sheet", ...of(await row()) }), "already said").rejects.toEqual(status(409));
    await expect(theatre.settlePaper(nurse, op.id, { how: "none", seen: "0" }), "someone said the patient has it").rejects.toEqual(status(409));
    // said by mistake of a sheet that replaced an out-of-date one: taking it back puts the earlier paper back, still the patient's and still out of date
    const held = (await row()).preparationPrintedAt!;
    await write("Come to the ward at 6:45.");
    expect(await onChart()).toMatchObject({ prepPaperOld: true, preparationHanded: true });
    await theatre.settlePaper(nurse, op.id, { how: "sheet", ...of(await theatre.preparationSheet(nurse, op.id)) });
    expect(await onChart()).toMatchObject({ prepPaperOld: false, preparationHanded: true });
    const pressed = String((await row()).preparationPrintedAt!.getTime());
    await expect(theatre.settlePaper(nurse, op.id, { how: "mistake" }), "which answer?").rejects.toThrow(/already taken back or answered/);
    await theatre.settlePaper(nurse, op.id, { how: "mistake", seen: pressed });
    expect(await onChart(), "the patient still holds the earlier sheet, and the chart says so again").toMatchObject({ prepPaperOld: true, preparationHanded: true });
    // pressed again from a page loaded before the first press: refused, so the earlier hand-over, which was true, stands
    await expect(theatre.settlePaper(nurse, op.id, { how: "mistake", seen: pressed }), "a second press").rejects.toThrow(/already taken back or answered/);
    expect(await onChart()).toMatchObject({ prepPaperOld: true, preparationHanded: true });
    expect((await row()).preparationPrintedAt!.getTime()).toBe(held.getTime());
    await expect(theatre.settlePaper(nurse, op.id, { how: "none", seen: (await onChart()).paperToken }), "someone said the patient has that one").rejects.toEqual(status(409));
    await theatre.settlePaper(nurse, op.id, { how: "sheet", ...of(await theatre.preparationSheet(nurse, op.id)) });
    expect(await onChart()).toMatchObject({ prepPaperOld: false, preparationHanded: true });
    expect(await onChart()).toMatchObject({ prepPaperOld: false });
    expect((await row()).preparationPrintedAt!.getTime()).toBeGreaterThan((await row()).preparationAt!.getTime());

    // moved: no sheet is made of words written for another time, the paper handed over is out of date, and there is no new sheet to hand over
    await theatre.moveOperation(nurse, op.id, { theatreId: one, start: local(at(9, 7)), minutes: "60" });
    await expect(theatre.preparationSheet(nurse, op.id)).rejects.toEqual(status(409));
    expect(await prints(), "a refusal is not a print").toBe(9);
    expect(await onChart()).toMatchObject({ prepStale: true, prepPaperOld: true });
    expect(await onList(at(9, 7))).toMatchObject({ prepStale: true, prepPaperOld: true });
    await expect(theatre.settlePaper(nurse, op.id, { how: "sheet", ...of({ ...(await row()) }) })).rejects.toEqual(status(409));
    // moved back: the paper is right again
    await theatre.moveOperation(nurse, op.id, { theatreId: one, start: local(at(11, 7)), minutes: "60" });
    expect(await onChart()).toMatchObject({ prepStale: false, prepPaperOld: false });
    // moved, and the words kept for the new time: they hold on the portal, but the paper still names the old time
    await theatre.moveOperation(nurse, op.id, { theatreId: one, start: local(at(9, 7)), minutes: "60" });
    await write("Come to the ward at 6:15.");
    expect(await onChart()).toMatchObject({ prepStale: false, prepPaperOld: true });
    // a nurse opens the new sheet; meanwhile a colleague says the patient was told, so no paper counts any more
    const third = await theatre.preparationSheet(nurse, op.id);
    await theatre.settlePaper(doctor, op.id, { how: "told" });
    expect(await row()).toMatchObject({ preparationPrintedAt: null });
    // she hands her sheet over and says so: it is a paper out from now on, although nothing was flagged any more
    await theatre.settlePaper(nurse, op.id, { how: "sheet", ...of(third) });
    expect((await row()).preparationPrintedAt).toBeInstanceOf(Date);
    await write("Come to the ward at 6:45.");
    expect(await onChart(), "so a later change is said").toMatchObject({ prepPaperOld: true });
    // told: no paper counts any more, so a later change raises nothing
    await theatre.settlePaper(doctor, op.id, { how: "told" });
    expect(await row()).toMatchObject({ preparationPrintedAt: null });
    const sixFifty = await write("Come to the ward at 6:50.");
    expect(await onChart()).toMatchObject({ prepPaperOld: false });
    // every save has its own stamp, also when the clock stands still: a sheet of earlier words can never pass for the latest
    expect(new Date(await write("Come to the ward at 6:45.")).getTime()).toBeGreaterThan(new Date(sixFifty).getTime());

    // a colleague's change of the words commits between this sheet's reading of the operation and its stamp: no sheet of the old words is made
    expect(await behind({ preparation: "Come at 5:00.", preparationAt: new Date(Date.now() + 5) }, () => theatre.preparationSheet(doctor, op.id))).toMatch(/changed while the sheet was being made/);
    expect(await row()).toMatchObject({ preparationPrintedAt: null });
    // and the other way round: a sheet of the old words is made between a save's reading and its write, so the save is refused, not written unflagged under that paper
    const here = await row();
    expect(await behind({ preparationPrintedAt: new Date(Date.now() + 60_000) }, () => theatre.setPreparation(nurse, op.id, { preparation: "Come at 4:00.", seen: here.preparationAt!.toISOString(), planned: `${here.start.toISOString()} ${here.theatreId}` }))).toMatch(/changed while you were working/);
    expect(await onChart()).toMatchObject({ preparation: "Come at 5:00.", prepPaperOld: false });
    // tried again, it is written, and stamped after that paper although the paper's stamp is ahead of the clock
    await write("Come at 4:00.");
    expect(await onChart()).toMatchObject({ preparation: "Come at 4:00.", prepPaperOld: true });

    // removed after a sheet was made: the paper is all the patient has, and it is out of date
    await write("");
    expect(await onChart()).toMatchObject({ preparation: null, prepPaperOld: true });
    await expect(theatre.preparationSheet(nurse, op.id)).rejects.toEqual(status(404));
    await expect(theatre.settlePaper(nurse, op.id, { how: "sheet", seen: "", planned: `${(await row()).start.toISOString()} ${(await row()).theatreId}` }), "nothing to hand over").rejects.toEqual(status(409));

    // a restricted record: no sheet and no word about a paper without a reason, and the day's list says nothing of one
    await write("Come at 7.");
    await db.patient.update({ where: { id: person.id }, data: { restricted: true } });
    try {
      await expect(theatre.preparationSheet(nurse, op.id)).rejects.toEqual(status(423));
      await expect(theatre.settlePaper(nurse, op.id, { how: "told" })).rejects.toEqual(status(423));
      // a nurse opened the sheet before; who did is not shown on a closed row either
      await db.operation.update({ where: { id: op.id }, data: { preparationOpenedBy: [nurse.name] } });
      expect(await onList(at(9, 7))).toMatchObject({ closed: true, preparationPrintedAt: null, prepPaperOld: false, paperOpeners: "", paperToken: "0", preparationOpenedBy: [] });
      await db.operation.update({ where: { id: op.id }, data: { preparationHanded: true } });
      expect(await onList(at(9, 7))).toMatchObject({ closed: true, preparationHanded: false });
      await db.operation.update({ where: { id: op.id }, data: { preparationHanded: false } });
    } finally { await db.patient.update({ where: { id: person.id }, data: { restricted: false } }); }
    expect(await onChart(), "open again: it was hidden, not cleared").toMatchObject({ prepPaperOld: true, paperOpeners: nurse.name });

    // a made-up id reaches nothing, and the trail says what was done, never the words
    await expect(theatre.preparationSheet(nurse, "none")).rejects.toEqual(status(404));
    for (const bad of [{ not: "" }, undefined, 7]) {
      await expect(theatre.preparationSheet(nurse, bad as never)).rejects.toThrow(/not understood/);
      await expect(theatre.settlePaper(nurse, bad as never, { how: "told" })).rejects.toThrow(/not understood/);
    }
    expect((await db.auditEvent.findMany({ where: { action: "theatre.preparation.paper", patientId: person.id } })).map((e) => e.outcomeDescription).sort()).toEqual(["hand-over taken back", "patient told", "patient told", "sheet handed over", "sheet handed over", "sheet handed over", "sheet handed over"]);
    expect(JSON.stringify(await db.auditEvent.findMany({ where: { patientId: person.id } }))).not.toMatch(/midnight|Come to the ward|Come at/); // the words, not their clock times: the trail's own timestamps hold times too
    // called off: nothing is to come, so there is no sheet; the day's list still knows a paper was out, to remind whoever tells the patient
    const before = await prints();
    await theatre.cancelOperation(nurse, op.id, { reason: "Patient unwell" });
    await expect(theatre.preparationSheet(nurse, op.id)).rejects.toEqual(status(404));
    expect(await onChart()).toMatchObject({ prepPaperOld: false });
    expect((await onList(at(9, 7))).preparationPrintedAt).toBeInstanceOf(Date);
    expect(await prints()).toBe(before);
    // and that reminder is answered once: the patient was told it is called off
    await expect(theatre.settlePaper(nurse, op.id, { how: "sheet", ...of(await row()) }), "nothing to hand over for an operation called off").rejects.toEqual(status(409));
    await db.operation.update({ where: { id: op.id }, data: { preparationHanded: true } });
    await expect(theatre.settlePaper(nurse, op.id, { how: "none", seen: "0" }), "someone said the patient has it").rejects.toEqual(status(409));
    // that was said by mistake: taken back for a called-off operation too, and then the truthful answers are open again
    await theatre.settlePaper(nurse, op.id, { how: "mistake", seen: String((await row()).preparationPrintedAt!.getTime()) });
    expect(await row()).toMatchObject({ preparationHanded: false, preparationPrintedAt: expect.any(Date) });
    await theatre.settlePaper(nurse, op.id, { how: "told" });
    expect((await onList(at(9, 7))).preparationPrintedAt).toBeNull();
    await expect(theatre.settlePaper(nurse, op.id, { how: "told" }), "once").rejects.toEqual(status(409));
    expect((await db.auditEvent.findMany({ where: { action: "theatre.preparation.paper", patientId: person.id } })).map((e) => e.outcomeDescription)).toContain("patient told it is called off");
  });

  it("lets the front desk hand the sheet over without opening the chart: its list says when and where, the sheet is the patient's paper", async () => {
    const person = await db.patient.create({ data: { mrn: "SHTHEATRE63", firstName: "Oma", lastName: "Desktest", dateOfBirth: new Date("1982-01-01"), gender: "FEMALE" } });
    const nurse = who["nurse.priya"], desk = who.frontdesk;
    const op = await theatre.bookOperation(nurse, person.id, { ...hernia(), surgeonId: fourth.id, start: local(at(11, 8)), note: "Staff remark: latex" });
    const row = () => db.operation.findUniqueOrThrow({ where: { id: op.id }, select: { preparationAt: true, preparationPrintedAt: true, preparationHanded: true, start: true, theatreId: true } });
    const of = (s: { preparationAt: Date | null; start: Date; theatreId: string }) => ({ seen: s.preparationAt!.toISOString(), planned: `${s.start.toISOString()} ${s.theatreId}` });
    const write = async (preparation: string) => { const r = await row(); return theatre.setPreparation(nurse, op.id, { preparation, seen: r.preparationAt?.toISOString() ?? "", planned: `${r.start.toISOString()} ${r.theatreId}` }); };
    const papers = async () => (await theatre.papersOf(desk, person.id)).rows;
    const looked = () => db.auditEvent.count({ where: { action: "theatre.papers.view", patientId: person.id } });
    // nothing written: nothing to hand over, and nothing looked at
    expect(await theatre.papersOf(desk, person.id)).toEqual({ closed: false, rows: [] });
    expect(await looked()).toBe(0);
    for (const actor of [who.admin, who["asha.verma"]]) await expect(theatre.papersOf(actor, person.id), actor.role).rejects.toEqual(status(403));
    await write("Come to the ward at 7:00.");
    // the desk is told when and where, and what to do about the paper: not the operation, the words or the team's remark
    const first = await papers();
    expect(first).toEqual([{ id: op.id, start: at(11, 8), theatre: expect.any(String), calledOff: false, printable: true, paperOld: false, paperAt: null, handed: false, openers: "", token: expect.any(String), seen: expect.any(String), sayable: true, calls: [], said: null }]);
    expect(JSON.stringify(first)).not.toMatch(/hernia|ward at 7|latex/i);
    expect(await looked()).toBe(1);
    // the sheet itself is what the patient is given, so the desk may open it, operation and words included, and that is in the trail; the chart, the list and writing stay with the theatre team
    expect(await theatre.preparationSheet(desk, op.id)).toMatchObject({ preparation: "Come to the ward at 7:00.", procedure: "Repair of inguinal hernia", paperOut: false });
    expect(await db.auditEvent.count({ where: { action: "theatre.preparation.print", patientId: person.id, userId: desk.id } })).toBe(1);
    // care-team access is about clinicians: with it on, the desk's list and sheet are as before
    const setting = env() as { CARE_TEAM_ACCESS: boolean }, was = setting.CARE_TEAM_ACCESS;
    setting.CARE_TEAM_ACCESS = true;
    try { expect(await papers()).toMatchObject([{ printable: true }]); await theatre.preparationSheet(desk, op.id); } finally { setting.CARE_TEAM_ACCESS = was; }
    await expect(theatre.operationsOf(desk, person.id)).rejects.toEqual(status(403));
    await expect(theatre.theatreList(desk, dayOf(at(11, 8)))).rejects.toEqual(status(403));
    await expect(theatre.setPreparation(desk, op.id, { preparation: "Come at 9", ...of(await row()) })).rejects.toEqual(status(403));
    await expect(theatre.moveOperation(desk, op.id, { theatreId: one, start: local(at(9, 8)), minutes: "60" })).rejects.toEqual(status(403));
    expect(await papers(), "opened, which is not handed over").toMatchObject([{ printable: true, paperOld: false, paperAt: expect.any(Date), handed: false, openers: desk.name, token: expect.any(String) }]);

    // the words change: the desk is asked about the sheet that was opened before; nobody handed it over, and the desk says so, once
    await write("Come to the ward at 6:30.");
    expect(await papers()).toMatchObject([{ printable: true, paperOld: true, handed: false, openers: desk.name, token: expect.any(String) }]);
    // "none" speaks for everyone who opened it: a nurse opens it too, and the desk's answer, made for the names it was shown, is refused until it has both
    const token = async () => (await papers())[0].token, shownFirst = await token();
    await expect(theatre.settlePaper(desk, op.id, { how: "none" }), "no page was read").rejects.toThrow(/has been opened again/);
    await theatre.preparationSheet(nurse, op.id);
    await expect(theatre.settlePaper(desk, op.id, { how: "none", seen: shownFirst }), "the nurse was not asked").rejects.toThrow(/has been opened again/);
    expect(await papers()).toMatchObject([{ paperOld: true, openers: `${desk.name}, ${nurse.name}` }]);
    // also when it is opened again by someone already named: she may have handed it over this time
    const both = await token();
    await theatre.preparationSheet(nurse, op.id);
    expect(await papers()).toMatchObject([{ openers: `${desk.name}, ${nurse.name}` }]);
    await expect(theatre.settlePaper(desk, op.id, { how: "none", seen: both }), "opened again by someone already named").rejects.toThrow(/has been opened again/);
    await theatre.settlePaper(desk, op.id, { how: "none", seen: await token() });
    expect(await papers()).toMatchObject([{ printable: true, paperOld: false, paperAt: null, handed: false, openers: "", token: expect.any(String) }]);
    await expect(theatre.settlePaper(desk, op.id, { how: "none", seen: "0" }), "once").rejects.toEqual(status(409));
    // it opens the new sheet, hands it over and says so: only now does the clinic count the patient as holding a paper
    const second = await theatre.preparationSheet(desk, op.id);
    expect(second).toMatchObject({ preparation: "Come to the ward at 6:30.", paperOut: false, preparationHanded: false });
    expect(await papers()).toMatchObject([{ paperOld: false, paperAt: expect.any(Date), handed: false, openers: desk.name, token: expect.any(String) }]);
    await expect(theatre.settlePaper(desk, op.id, { how: "none", seen: await token() }), "nothing is out of date: no screen asks").rejects.toEqual(status(409));
    await theatre.settlePaper(desk, op.id, { how: "sheet", ...of(second) });
    expect(await papers(), "a sheet in hand settles it: nothing more to record").toMatchObject([{ printable: true, paperOld: false, handed: true, sayable: false }]);
    expect(await theatre.preparationSheet(desk, op.id)).toMatchObject({ paperOut: false, preparationHanded: true });
    // it was pressed by mistake: taken back once, the sheet reads as opened again from when it was first opened, with its opener still named, and it is said again when it is true
    const saidAt = (await papers())[0].paperAt;
    await theatre.settlePaper(desk, op.id, { how: "mistake", seen: String(saidAt!.getTime()) });
    expect(await papers()).toMatchObject([{ printable: true, paperOld: false, handed: false, openers: desk.name }]);
    expect((await papers())[0].paperAt!.getTime(), "the opened mark it replaced").toBeLessThan(saidAt!.getTime());
    await expect(theatre.settlePaper(desk, op.id, { how: "mistake" }), "nothing to take back").rejects.toEqual(status(409));
    await theatre.settlePaper(desk, op.id, { how: "sheet", ...of(second) });
    expect(await papers()).toMatchObject([{ handed: true }]);
    await expect(theatre.settlePaper(desk, op.id, { how: "sheet", ...of(second) }), "already said").rejects.toEqual(status(409));
    await expect(theatre.settlePaper(desk, op.id, { how: "none", seen: "0" }), "someone said the patient has it").rejects.toEqual(status(409));
    // moved: no sheet can be printed, and the desk says the patient was told
    await theatre.moveOperation(nurse, op.id, { theatreId: one, start: local(at(9, 8)), minutes: "60" });
    expect(await papers()).toMatchObject([{ printable: false, paperOld: true }]);
    await expect(theatre.preparationSheet(desk, op.id)).rejects.toEqual(status(409));
    await theatre.settlePaper(desk, op.id, { how: "told" });
    expect(await papers()).toEqual([{ id: op.id, start: at(9, 8), theatre: expect.any(String), calledOff: false, printable: false, paperOld: false, paperAt: null, handed: false, openers: "", token: expect.any(String), seen: expect.any(String), sayable: false, calls: [], said: null }]);

    // a restricted record: the desk cannot state a reason, so its care team hands the sheet over; not even whether an operation is planned
    await write("Come to the ward at 6:30.");
    await db.patient.update({ where: { id: person.id }, data: { restricted: true } });
    try {
      expect(await theatre.papersOf(desk, person.id)).toEqual({ closed: true, rows: [] });
      await expect(theatre.preparationSheet(desk, op.id)).rejects.toEqual(status(423));
      for (const how of ["told", "none", "mistake"]) await expect(theatre.settlePaper(desk, op.id, { how, seen: "0" }), how).rejects.toEqual(status(423));
    } finally { await db.patient.update({ where: { id: person.id }, data: { restricted: false } }); }

    // called off with a paper out: the desk is reminded, says the patient was told, and the row is gone
    await theatre.preparationSheet(desk, op.id);
    await theatre.cancelOperation(nurse, op.id, { reason: "Patient unwell" });
    expect(await papers()).toEqual([{ id: op.id, start: at(9, 8), theatre: expect.any(String), calledOff: true, printable: false, paperOld: false, paperAt: expect.any(Date), handed: false, openers: desk.name, token: expect.any(String), seen: expect.any(String), sayable: false, calls: [], said: null }]);
    await expect(theatre.preparationSheet(desk, op.id)).rejects.toEqual(status(404));
    // that sheet was only opened: the desk can say truthfully that none was handed over, and is not made to say the patient was told
    await expect(theatre.settlePaper(desk, op.id, { how: "sheet", ...of(await row()) }), "nothing to hand over").rejects.toEqual(status(409));
    await theatre.settlePaper(desk, op.id, { how: "none", seen: await token() });
    expect(await papers()).toEqual([]);

    // a paper of long ago is not chased for ever, and a sheet is not printed for a day that has passed
    const old = await db.operation.create({ data: { patientId: person.id, theatreId: one, procedure: "Old", side: "NONE", anaesthesia: "LOCAL", surgeonId: fourth.id, surgeonName: fourth.name, start: at(9, -40), minutes: 30, status: "BOOKED", bookedByName: "test", preparation: "Come at 7", preparationAt: at(9, -45), preparationFor: at(9, -40), preparationTheatreId: one, preparationPrintedAt: at(10, -45) } });
    expect(await papers()).toEqual([]);
    // nor is one whose day passed without it starting: there is nothing to print or to say, and no sheet is made of it for anyone
    await db.operation.update({ where: { id: old.id }, data: { start: at(9, -3), preparationFor: at(9, -3) } });
    expect(await papers()).toEqual([]);
    for (const actor of [desk, nurse]) await expect(theatre.preparationSheet(actor, old.id), actor.role).rejects.toEqual(status(404));
    // called off three days ago with that paper out: the desk is still reminded; forty days ago, no longer
    await db.operation.update({ where: { id: old.id }, data: { status: "CANCELLED" } });
    expect(await papers()).toMatchObject([{ id: old.id, calledOff: true, printable: false, paperOld: false }]);
    await db.operation.update({ where: { id: old.id }, data: { start: at(9, -40) } });
    expect(await papers()).toEqual([]);
    await db.operation.delete({ where: { id: old.id } });
    // a made-up id reaches nothing, and the trail never holds the words
    expect(await theatre.papersOf(desk, "none")).toEqual({ closed: false, rows: [] });
    for (const bad of [{ not: "" }, undefined, 7]) await expect(theatre.papersOf(desk, bad as never)).rejects.toThrow(/not understood/);
    expect((await db.auditEvent.findMany({ where: { action: "theatre.preparation.paper", patientId: person.id } })).map((e) => e.outcomeDescription).sort()).toEqual(["hand-over taken back", "no sheet was handed over", "no sheet was handed over", "patient told", "sheet handed over", "sheet handed over"]);
    expect(JSON.stringify(await db.auditEvent.findMany({ where: { patientId: person.id } }))).not.toMatch(/ward at|latex/);

    // the upgrade to 1.32, by the statement in its migration: where "the patient has the new sheet" was the last thing said, it stays said; anything else reads as opened
    const backfill = readFileSync("prisma/migrations/20270207090000_operation_preparation_handed/migration.sql", "utf8").split("-- Backfill")[1].replace(/^.*\n/, "");
    const said = (detail: string) => audit(desk, { type: "update", action: "theatre.preparation.paper", resourceType: "Operation", resourceId: op.id, patientId: person.id, detail });
    await db.operation.update({ where: { id: op.id }, data: { preparationPrintedAt: new Date() } });
    await db.$executeRawUnsafe(backfill);
    expect(await row(), "the last thing said was that none was handed over").toMatchObject({ preparationHanded: false });
    await said("new sheet handed over");
    expect(await db.$executeRawUnsafe(backfill)).toBe(1);
    expect(await row()).toMatchObject({ preparationHanded: true });
    await db.operation.update({ where: { id: op.id }, data: { preparationHanded: false } });
    await said("patient told");
    expect(await db.$executeRawUnsafe(backfill)).toBe(0);
    expect(await row()).toMatchObject({ preparationHanded: false });

    // the upgrade to 1.33, by the statement in its migration: who opened a sheet since its note was last answered, as the audit trail has it, is written onto the operation
    const openings = readFileSync("prisma/migrations/20270208090000_operation_preparation_opened_by/migration.sql", "utf8").split("-- Backfill")[1].replace(/^.*\n/, "");
    const opened = async () => (await db.operation.findUniqueOrThrow({ where: { id: op.id } })).preparationOpenedBy;
    for (const actor of [nurse, desk, nurse]) await audit(actor, { type: "read", action: "theatre.preparation.print", resourceType: "Operation", resourceId: op.id, patientId: person.id });
    await db.operation.update({ where: { id: op.id }, data: { preparationOpenedBy: [] } });
    await db.$executeRawUnsafe(openings);
    expect(await opened(), "the openings after the last answer only, one name each, in order").toEqual([nurse.name, desk.name, nurse.name]);
    await db.operation.update({ where: { id: op.id }, data: { preparationPrintedAt: null, preparationOpenedBy: [] } });
    await db.$executeRawUnsafe(openings);
    expect(await opened(), "no sheet is marked as opened: nobody to ask").toEqual([]);
  });

  it("shows the patient what is booked and what was called off before theatre, and nothing the team wrote for itself", async () => {
    const person = await db.patient.create({ data: { mrn: "SHTHEATRE31", firstName: "Lata", lastName: "Theatretest", dateOfBirth: new Date("1975-01-01"), gender: "FEMALE" } });
    const u = await db.user.create({ data: { email: "lata.portal@test.invalid", name: "Lata Theatretest", role: "PATIENT", password: "x", patientId: person.id } });
    const lata: Actor = { id: u.id, name: u.name, role: "PATIENT", patientId: person.id }, nurse = who["nurse.priya"];
    const views = () => db.auditEvent.count({ where: { action: "portal.operations.view", patientId: person.id } });
    expect(await theatre.ownComingOperations(lata), "nothing booked: nothing shown, nothing in the trail").toEqual([]);
    expect(await views()).toBe(0);
    for (const actor of [nurse, who["dr.rao"], who.admin, who.frontdesk]) await expect(theatre.ownComingOperations(actor), "staff have none of their own").rejects.toEqual(status(403));

    const book = (days: number, more: object = {}) => theatre.bookOperation(nurse, person.id, { ...hernia(), surgeonId: fourth.id, start: local(at(9, days)), note: "Latex allergy", ...more });
    const soon = await book(3), later = await book(10, { procedure: "Removal of a skin lesion", side: "NONE", anaesthesia: "LOCAL" });
    const mine = await theatre.ownComingOperations(lata);
    expect(mine.map((o) => [o.id, o.status, o.procedure, o.side, o.anaesthesia, o.surgeonName, o.theatre]), "the soonest first").toEqual([
      [soon.id, "BOOKED", "Repair of inguinal hernia", "RIGHT", "SPINAL", fourth.name, "Theatre Test 1"],
      [later.id, "BOOKED", "Removal of a skin lesion", "NONE", "LOCAL", fourth.name, "Theatre Test 1"],
    ]);
    expect(Object.keys(mine[0]).sort(), "no booking remark, no reason, nobody's name but the surgeon's and anaesthetist's").toEqual(["anaesthesia", "anaesthetistName", "cancelledAt", "id", "preparation", "preparationAt", "preparationElsewhere", "preparationFor", "preparationMoved", "preparationReadAt", "preparationReadByStaff", "procedure", "side", "start", "status", "surgeonName", "theatre"]);
    expect(await views()).toBe(1);
    expect((await theatre.ownComingOperations(who["asha.verma"])).map((o) => o.id), "another patient sees none of them").not.toContain(soon.id);

    // called off before theatre: still shown, as called off, without the reason
    await theatre.cancelOperation(nurse, later.id, { reason: "Surgeon unwell" });
    const after = await theatre.ownComingOperations(lata);
    expect(after.map((o) => [o.id, o.status, !!o.cancelledAt])).toEqual([[soon.id, "BOOKED", false], [later.id, "CANCELLED", true]]);
    expect(JSON.stringify(after)).not.toMatch(/Surgeon unwell|Latex allergy/);
    // a booking that was itself a mistake is cancelled as such, and is not shown: it was never this patient's plan
    const wrong = await book(12, { procedure: "Removal of a metal plate", side: "LEFT" });
    expect((await theatre.ownComingOperations(lata)).map((o) => o.id)).toContain(wrong.id);
    await theatre.cancelOperation(nurse, wrong.id, { reason: "Booked on the wrong chart", inError: "on" });
    expect((await theatre.ownComingOperations(lata)).map((o) => o.id)).toEqual([soon.id, later.id]);
    expect((await db.auditEvent.findMany({ where: { action: "theatre.operation.cancel", patientId: person.id } })).map((e) => e.outcomeDescription).sort()).toEqual(["booked by mistake", null].sort());
    // the patient's own access history says why a booking they never saw was cancelled; staff see the tick on the list
    expect((await portal.accessLog(lata)).filter((e) => e.action === "theatre.operation.cancel").map((e) => e.reason).sort()).toEqual(["booked by mistake", null].sort());
    const listed = (await theatre.theatreList(nurse, dayOf(at(9, 12)))).theatres.flatMap((t) => t.operations).find((o) => o.id === wrong.id);
    expect(listed?.bookedInError).toBe(true);
    // the tick means nothing once the patient has been signed in: it is not stored
    const begun = await book(14);
    await db.operation.update({ where: { id: begun.id }, data: { status: "IN_THEATRE", signInAt: new Date() } });
    await theatre.cancelOperation(nurse, begun.id, { reason: "Pressure fell after induction", inError: "on" });
    expect((await db.operation.findUniqueOrThrow({ where: { id: begun.id } })).bookedInError).toBe(false);
    await db.operation.update({ where: { id: begun.id }, data: { start: at(9, -5) } });
    // an archived record shows nothing
    await db.patient.update({ where: { id: person.id }, data: { deletedAt: new Date() } });
    try { expect(await theatre.ownComingOperations(lata)).toEqual([]); } finally { await db.patient.update({ where: { id: person.id }, data: { deletedAt: null } }); }

    // one that has begun, one called off after the sign in, and one whose day has passed are no longer plans
    const set = (id: string, data: object) => db.operation.update({ where: { id }, data });
    await set(soon.id, { status: "IN_THEATRE", signInAt: new Date() });
    expect((await theatre.ownComingOperations(lata)).map((o) => o.id)).toEqual([later.id]);
    await set(soon.id, { status: "CANCELLED", cancelledAt: new Date() }); // called off on the table: the patient was there
    expect((await theatre.ownComingOperations(lata)).map((o) => o.id)).toEqual([later.id]);
    await set(soon.id, { status: "BOOKED", signInAt: null, cancelledAt: null, start: at(9, -1) }); // booked for yesterday and never begun
    expect((await theatre.ownComingOperations(lata)).map((o) => o.id)).toEqual([later.id]);
    await set(soon.id, { start: at(0) }); // from midnight today it is today's
    expect((await theatre.ownComingOperations(lata)).map((o) => o.id)).toEqual([soon.id, later.id]);
    await set(later.id, { start: at(9, -2) });
    expect((await theatre.ownComingOperations(lata)).map((o) => o.id), "a called-off one is dropped once its day has passed").toEqual([soon.id]);
    await db.operation.updateMany({ where: { id: { in: [soon.id, later.id] } }, data: { status: "CANCELLED", start: at(9, -5) } }); // out of the way of the tests below
  });
});

describe("the operation note", () => {
  let f: string, op: string;
  const full = { findings: "Indirect inguinal sac, no bowel in it", performed: "Sac reduced, mesh repair, skin closed in layers", complications: "", bloodLossMl: "40", specimens: "", team: "Dr. Second Surgeon assisting", plan: "Home tomorrow if comfortable" };
  /** An operation of the fourth surgeon, booked by the nurse, at the stage given. */
  const operation = (patientId: string, stage: "BOOKED" | "CUT" | "DONE", more: object = {}) => db.operation.create({ data: {
    patientId, theatreId: two, procedure: "Repair of inguinal hernia", side: "LEFT", anaesthesia: "SPINAL", surgeonId: fourth.id, surgeonName: fourth.name, start: at(6, 9), minutes: 60, bookedById: who["nurse.priya"].id, bookedByName: "test",
    ...(stage === "BOOKED" ? {} : { status: stage === "DONE" ? "DONE" : "IN_THEATRE", signInAt: new Date(), signInByName: "test", timeOutAt: new Date(), timeOutByName: "test", ...(stage === "DONE" ? { signOutAt: new Date(), signOutByName: "test" } : {}) }), ...more,
  } });
  const noteOf = async (actor: Actor, id: string) => (await theatre.operationsOf(actor, f)).find((o) => o.id === id)!;
  /** What a form opened now would send back as the copy it was filled from. */
  const seen = async (id: string) => (await db.operationNote.findUnique({ where: { operationId: id }, select: { updatedAt: true } }))?.updatedAt.toISOString() ?? "";

  it("is a physician's, begins at the time out, and stays a draft that any physician can carry on until one signs it", async () => {
    f = (await db.patient.create({ data: { mrn: "SHTHEATRE6", firstName: "Farah", lastName: "Theatretest", dateOfBirth: new Date("1970-01-01"), gender: "FEMALE" } })).id;
    const booked = await operation(f, "BOOKED");
    await expect(theatre.saveOperationNote(who["dr.rao"], booked.id, full, false), "nothing has been done yet").rejects.toThrow(/after the time out/);
    expect((await noteOf(who["dr.rao"], booked.id)).noteState).toBeNull();
    await db.operation.delete({ where: { id: booked.id } });
    op = (await operation(f, "CUT")).id;
    await expect(theatre.saveOperationNote(who["nurse.priya"], op, full, false)).rejects.toEqual(status(403));
    expect((await noteOf(who["nurse.priya"], op)).noteState).toBe("NONE");
    await theatre.saveOperationNote(who["dr.rao"], op, { findings: "Indirect sac" }, false); // a first line, saved during the operation
    await expect(theatre.saveOperationNote(who["dr.rao"], op, { ...full, seen: await seen(op) }, true), "the patient is still on the table").rejects.toThrow(/after the sign out/);
    await db.operation.update({ where: { id: op }, data: { status: "DONE", signOutAt: new Date(), signOutByName: "test" } });
    await expect(theatre.saveOperationNote(who["dr.rao"], op, { findings: "Indirect sac", seen: await seen(op) }, true), "it does not yet say what was done").rejects.toThrow(/what was done/);
    await expect(theatre.saveOperationNote(who["dr.rao"], op, { ...full, bloodLossMl: "-5" }, false)).rejects.toThrow();
    // a form opened before a colleague saved does not wipe what they wrote, as a draft or by signing
    const first = await seen(op);
    expect(await theatre.saveOperationNote(who["dr.rao"], op, { findings: "Indirect sac", seen: first }, false), "a save tells the form which copy it now holds").toBe(await seen(op));
    await expect(theatre.saveOperationNote(who["dr.rao"], op, { ...full, seen: first }, false), "an older copy, not only an empty one").rejects.toEqual(status(409));
    for (const sign of [false, true]) await expect(theatre.saveOperationNote(fourth, op, { ...full, findings: "Typed into an old copy of the form" }, sign)).rejects.toThrow(new RegExp(`${who["dr.rao"].name} saved this draft after you opened`));
    expect((await noteOf(fourth, op)).opNote).toMatchObject({ findings: "Indirect sac", authorName: who["dr.rao"].name });
    // those who cannot write a note are told a draft exists, not what it says
    expect(await noteOf(who["nurse.priya"], op)).toMatchObject({ noteState: "DRAFT", opNote: { authorName: who["dr.rao"].name, signedAt: null } });
    expect((await noteOf(who["nurse.priya"], op)).opNote).not.toHaveProperty("findings");
    expect((await noteOf(fourth, op)).opNote).toMatchObject({ findings: "Indirect sac", bloodLossMl: null });
    // the surgeon carries the draft on and signs it: the signer is its author
    // no audit entry, no signature: what is signed cannot be signed again to write the entry later
    expect(await withoutAudit(async () => theatre.saveOperationNote(fourth, op, { ...full, seen: await seen(op) }, true))).toMatchObject({ code: "P2002" });
    expect(await noteOf(who["nurse.priya"], op)).toMatchObject({ noteState: "DRAFT", opNote: { authorName: who["dr.rao"].name } });
    await theatre.saveOperationNote(fourth, op, { ...full, seen: await seen(op) }, true);
    await together("OperationNote", "operationId", op, "theatre.note.sign");
    expect(await noteOf(who["nurse.priya"], op)).toMatchObject({ noteState: "SIGNED", opNote: { ...full, bloodLossMl: 40, authorName: fourth.name } });
    expect((await db.auditEvent.findFirstOrThrow({ where: { action: "theatre.note.sign", resourceId: op } })).outcomeDescription).toBe(`draft begun by ${who["dr.rao"].name}`);
    await expect(theatre.saveOperationNote(fourth, op, { ...full, findings: "Something else" }, false), "signed is permanent").rejects.toEqual(status(409));
    await expect(theatre.saveOperationNote(fourth, op, { ...full, findings: "Something else" }, true)).rejects.toEqual(status(409));
    expect((await noteOf(fourth, op)).opNote).toMatchObject({ findings: full.findings });
  });

  it("is signed once when two people sign at the same moment", async () => {
    const twice = (await operation(f, "DONE", { start: at(6, 10) })).id;
    const results = await Promise.allSettled([theatre.saveOperationNote(fourth, twice, full, true), theatre.saveOperationNote(who["dr.rao"], twice, { ...full, findings: "A different reading" }, true)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason, "told it is signed, not a database error").toMatchObject({ status: 409 });
    expect(await db.operationNote.count({ where: { operationId: twice } })).toBe(1);
  });

  it("is added to after signing, never changed, and not before", async () => {
    const draft = (await operation(f, "DONE", { start: at(6, 11) })).id;
    await theatre.saveOperationNote(fourth, draft, full, false);
    await expect(theatre.addToOperationNote(fourth, draft, { text: "Histology: benign" }), "a draft is changed, not added to").rejects.toThrow(/not signed yet/);
    await expect(theatre.addToOperationNote(who["nurse.priya"], op, { text: "Histology: benign" })).rejects.toEqual(status(403));
    await expect(theatre.addToOperationNote(fourth, op, { text: "ok" })).rejects.toThrow();
    const noteId = (await db.operationNote.findUniqueOrThrow({ where: { operationId: op } })).id;
    expect(await withoutAudit(async () => theatre.addToOperationNote(fourth, op, { text: "Histology: benign lipoma of the cord" })), "no audit entry, so no addition").toMatchObject({ code: "P2002" });
    expect(await db.operationNoteAddendum.count({ where: { noteId } })).toBe(0);
    await theatre.addToOperationNote(fourth, op, { text: "Histology: benign lipoma of the cord" });
    await together("OperationNoteAddendum", "noteId", noteId, "theatre.note.addendum", op);
    await theatre.addToOperationNote(who["dr.rao"], op, { text: "Seen on day 3, wound dry" });
    const n = (await noteOf(who["nurse.priya"], op)).opNote as { findings: string; addenda: { text: string; byName: string }[] };
    expect(n.addenda.map((x) => [x.byName, x.text])).toEqual([[fourth.name, "Histology: benign lipoma of the cord"], [who["dr.rao"].name, "Seen on day 3, wound dry"]]);
    expect(n.findings).toBe(full.findings);
    expect(await db.auditEvent.count({ where: { action: "theatre.note.addendum", patientId: f } })).toBe(2);
  });

  it("is listed for its surgeon until signed, and shown on the theatre list as signed, in draft or missing", async () => {
    const awaiting = async (actor: Actor) => (await theatre.theatreList(actor)).awaiting.filter((o) => o.patientId === f).map((o) => o.drafted);
    expect(await awaiting(fourth), "one finished with a draft; the signed ones are not owed").toEqual([true]);
    const bare = await operation(f, "DONE", { start: at(6, 12), signOutAt: new Date(Date.now() - 40 * 24 * HOUR) });
    expect(await awaiting(fourth), "oldest first").toEqual([false, true]);
    expect(await awaiting(who["dr.rao"]), "another surgeon's are not theirs").toEqual([]);
    expect((await theatre.theatreList(who["nurse.priya"])).awaiting).toEqual([]);
    const states = (await theatre.theatreList(who["nurse.priya"], dayOf(at(6, 9)))).theatres.find((t) => t.id === two)!.operations.filter((o) => o.patient.id === f).map((o) => o.noteState);
    expect(states).toEqual(["SIGNED"]);
    await theatre.saveOperationNote(fourth, bare.id, full, true);
    expect(await awaiting(fourth)).toEqual([true]);
  });

  it("is exported with its procedure once signed, with what was added, and not while a draft", async () => {
    const procedures = (await fhirEverything(who["dr.rao"], f)).entry.map((e: { resource: { resourceType: string; id: string; note?: { text: string; authorString: string }[]; followUp?: { text: string }[]; complication?: unknown } }) => e.resource).filter((r: { resourceType: string }) => r.resourceType === "Procedure");
    const signed = procedures.find((r: { id: string }) => r.id === op)!;
    expect(signed.note!.map((x: { text: string }) => x.text)).toEqual([expect.stringContaining("What was done: Sac reduced"), "Added: Histology: benign lipoma of the cord", "Added: Seen on day 3, wound dry"]);
    expect(signed.note![0]).toMatchObject({ authorString: fourth.name, text: expect.stringContaining("Blood loss: 40 ml") });
    expect(signed.followUp).toEqual([{ text: full.plan }]);
    expect(signed.complication, "none was written").toBeUndefined();
    expect(procedures.filter((r: { note?: unknown }) => !r.note).length, "the one still in draft carries no note").toBe(1);
  });

  it("with care-team access on, an operation puts its surgeon on the team until some weeks after it, and the nurses on its day; never the person who booked it", async () => {
    const setting = env() as { CARE_TEAM_ACCESS: boolean }, before = setting.CARE_TEAM_ACCESS;
    const g = (await db.patient.create({ data: { mrn: "SHTHEATRE7", firstName: "Gita", lastName: "Theatretest", dateOfBirth: new Date("1970-01-01"), gender: "FEMALE" } })).id;
    const why = async (actor: Actor) => (await onTeams(actor, [g])).get(g) ?? null;
    const assistant: Actor = { id: "theatre-test-assistant", name: "Assistant", role: "MEDICAL_ASSISTANT", patientId: null };
    setting.CARE_TEAM_ACCESS = true;
    try {
      expect(await why(fourth)).toBeNull();
      const o = await operation(g, "BOOKED", { start: at(6, 3), bookedById: who["dr.rao"].id }); // in three days, booked by another physician
      expect(await why(fourth), "the surgeon, from the booking on").toBe("SURGEON");
      expect(await why(third), "another surgeon").toBeNull();
      expect(await why(who["dr.rao"])).toBeNull();
      expect(await why(who["nurse.priya"]), "not the nurses, three days before").toBeNull();
      // the surgeon reads the list and writes; a passing physician sees who and when only
      const row = async (actor: Actor) => (await theatre.theatreList(actor, dayOf(at(6, 3)))).theatres.flatMap((t) => t.operations).find((x) => x.id === o.id)!;
      expect(await row(fourth)).toMatchObject({ closed: false, procedure: "Repair of inguinal hernia" });
      expect(await row(third)).toMatchObject({ closed: true, procedure: NOT_SHOWN, side: null });
      await expect(theatre.saveOperationNote(third, o.id, full, false)).rejects.toEqual(status(423));
      // booked by the surgeon themself: no tie, or booking would be a way onto any team
      await db.operation.update({ where: { id: o.id }, data: { bookedById: fourth.id } });
      expect(await why(fourth)).toBeNull();
      // on the day: the nurses, except the one who booked it
      await db.operation.update({ where: { id: o.id }, data: { bookedById: who["dr.rao"].id, start: at(23) } });
      expect(await why(who["nurse.priya"])).toBe("THEATRE");
      expect(await why(third), "a physician who is not the surgeon, also on the day").toBeNull();
      expect(await why(assistant), "a medical assistant has no theatre list").toBeNull();
      // signed in and still open: the nurses for two days, the surgeon for some weeks, neither for good
      const open = (days: number) => db.operation.update({ where: { id: o.id }, data: { status: "IN_THEATRE", start: new Date(Date.now() - days * 24 * HOUR), signInAt: new Date(Date.now() - days * 24 * HOUR) } });
      await open(1); expect([await why(who["nurse.priya"]), await why(fourth)]).toEqual(["THEATRE", "SURGEON"]);
      await open(3); expect([await why(who["nurse.priya"]), await why(fourth)]).toEqual([null, "SURGEON"]);
      await open(31); expect(await why(fourth)).toBeNull();
      // booked long ago and only now signed in: it is the sign in that counts
      await db.operation.update({ where: { id: o.id }, data: { start: new Date(Date.now() - 40 * 24 * HOUR), signInAt: new Date() } });
      expect([await why(who["nurse.priya"]), await why(fourth)]).toEqual(["THEATRE", "SURGEON"]);
      await db.operation.update({ where: { id: o.id }, data: { status: "BOOKED", signInAt: null, start: new Date(Date.now() - 31 * 24 * HOUR) } });
      expect(await why(fourth), "booked a month ago and never started").toBeNull();
      await db.operation.update({ where: { id: o.id }, data: { start: at(23) } });
      await db.operation.update({ where: { id: o.id }, data: { bookedById: who["nurse.priya"].id } });
      expect(await why(who["nurse.priya"])).toBeNull();
      expect(await why(fourth)).toBe("SURGEON");
      // afterwards: the surgeon for some weeks, the nurses no longer; a cancelled operation ties nobody
      const done = { status: "DONE", bookedById: who["dr.rao"].id, signInAt: new Date(), timeOutAt: new Date() };
      await db.operation.update({ where: { id: o.id }, data: { ...done, signOutAt: new Date() } });
      expect([await why(fourth), await why(who["nurse.priya"])], "the nurses for the rest of the day it ends on").toEqual(["SURGEON", "THEATRE"]);
      await db.operation.update({ where: { id: o.id }, data: { signOutAt: new Date(Date.now() - 5 * 24 * HOUR) } });
      expect([await why(fourth), await why(who["nurse.priya"])]).toEqual(["SURGEON", null]);
      await db.operation.update({ where: { id: o.id }, data: { signOutAt: new Date(Date.now() - 31 * 24 * HOUR) } });
      expect(await why(fourth), "a month on, a reason is asked again").toBeNull();
      // the note is still owed, and the reminder names the patient and the day but not the operation
      expect((await theatre.theatreList(fourth)).awaiting.find((x) => x.id === o.id)).toMatchObject({ procedure: NOT_SHOWN, drafted: false });
      // called off after the sign in (an anaesthetic may have been given): as one that finished; called off before it: nobody
      await db.operation.update({ where: { id: o.id }, data: { status: "CANCELLED", signInAt: new Date(), timeOutAt: null, signOutAt: null, cancelledAt: new Date() } });
      expect([await why(fourth), await why(who["nurse.priya"])]).toEqual(["SURGEON", "THEATRE"]);
      await db.operation.update({ where: { id: o.id }, data: { cancelledAt: new Date(Date.now() - 31 * 24 * HOUR) } });
      expect([await why(fourth), await why(who["nurse.priya"])]).toEqual([null, null]);
      await db.operation.update({ where: { id: o.id }, data: { signInAt: null, cancelledAt: new Date(), start: at(23) } });
      expect([await why(fourth), await why(who["nurse.priya"])]).toEqual([null, null]);
    } finally { setting.CARE_TEAM_ACCESS = before; }
  });
});

describe("the anaesthetic record and the printed operation note", () => {
  let h: string, op: string;
  const given = { asaClass: "2", asaEmergency: "", assessment: "Mallampati 2, fasted 8 hours", technique: "SPINAL", airway: "Face mask, spontaneous", drugs: "Bupivacaine heavy 12 mg; Ringer lactate 1 litre", events: "", recovery: "Flat for 6 hours", startedAt: "", endedAt: "" };
  const operation = (stage: "BOOKED" | "IN" | "DONE", start: Date) => db.operation.create({ data: {
    patientId: h, theatreId: two, procedure: "Repair of umbilical hernia", side: "NONE", anaesthesia: "SPINAL", surgeonId: fourth.id, surgeonName: fourth.name, start, minutes: 60, bookedById: who["nurse.priya"].id, bookedByName: "test",
    ...(stage === "BOOKED" ? {} : { status: stage === "DONE" ? "DONE" : "IN_THEATRE", signInAt: new Date(), signInByName: "test", ...(stage === "DONE" ? { timeOutAt: new Date(), timeOutByName: "test", signOutAt: new Date(), signOutByName: "test" } : {}) }),
  } });
  const of = async (actor: Actor, id: string) => (await theatre.operationsOf(actor, h)).find((o) => o.id === id)!;
  const seen = async (id: string) => (await db.anaestheticRecord.findUnique({ where: { operationId: id }, select: { updatedAt: true } }))?.updatedAt.toISOString() ?? "";
  type Proc = { resourceType: string; id: string; status?: string; statusReason?: { text: string }; note?: { text: string; authorString: string }[] };
  const procedures = async () => ((await fhirEverything(who["dr.rao"], h)).entry.map((e: { resource: Proc }) => e.resource) as Proc[]).filter((r) => r.resourceType === "Procedure");

  it("opens at the sign in, is a physician's draft until the patient leaves theatre, and stays on the record of an operation that is called off", async () => {
    h = (await db.patient.create({ data: { mrn: "SHTHEATRE8", firstName: "Hema", lastName: "Theatretest", dateOfBirth: new Date("1970-01-01"), gender: "FEMALE" } })).id;
    const booked = await operation("BOOKED", at(7, 20));
    await expect(theatre.saveAnaestheticRecord(who["dr.rao"], booked.id, given, false), "not before the sign in").rejects.toThrow(/from the sign in on/);
    await db.operation.delete({ where: { id: booked.id } });
    const open = (await operation("IN", at(7, 21))).id; // signed in, before the first cut
    await expect(theatre.saveAnaestheticRecord(who["nurse.priya"], open, given, false)).rejects.toEqual(status(403));
    await theatre.saveAnaestheticRecord(who["dr.rao"], open, { assessment: "Mallampati 2", asaClass: "2" }, false); // the assessment, before anything is given
    expect(await of(who["nurse.priya"], open)).toMatchObject({ recordState: "DRAFT", noteState: null, anaesthetic: { authorName: who["dr.rao"].name, signedAt: null } });
    expect((await of(who["nurse.priya"], open)).anaesthetic, "a draft's text is for those who can write one").not.toHaveProperty("assessment");
    expect((await of(fourth, open)).anaesthetic).toMatchObject({ assessment: "Mallampati 2", asaClass: 2, asaEmergency: false, technique: "" });
    const now = Date.now(), again = async (more: object) => theatre.saveAnaestheticRecord(who["dr.rao"], open, { ...given, seen: await seen(open), ...more }, false);
    await expect(again({ startedAt: local(new Date(now - HOUR)), endedAt: local(new Date(now - 2 * HOUR)) })).rejects.toThrow(/ends after it starts/);
    await expect(again({ startedAt: local(new Date(now + 3 * HOUR)) })).rejects.toThrow(/in the future/);
    await expect(again({ startedAt: local(new Date(now - 48 * HOUR)) }), "a wrong day").rejects.toThrow(/more than a day before the sign in/);
    await expect(again({ asaClass: "", asaEmergency: "on" }), "E means nothing without a class").rejects.toThrow(/ASA class/);
    await expect(again({ asaClass: "7" })).rejects.toMatchObject({ name: "ZodError" });
    await expect(again({ technique: "ETHER" })).rejects.toMatchObject({ name: "ZodError" });
    await again({}); // and what is rightly filled in is saved
    await expect(theatre.saveAnaestheticRecord(who["dr.rao"], open, { ...given, seen: await seen(open) }, true), "the patient is still in theatre").rejects.toThrow(/after the sign out/);
    // called off before the first cut, after the spinal was given: what the patient had stays on the record, and is signed, printed and exported
    await theatre.cancelOperation(who["dr.rao"], open, { reason: "Blood pressure too high after the spinal" });
    await again({ events: "Pressure fell to 70 systolic after the spinal" });
    expect((await of(who["nurse.priya"], open)).recordState).toBe("DRAFT");
    expect((await procedures()).find((r) => r.id === open), "called off with only a draft: nothing is exported").toBeUndefined();
    expect(await withoutAudit(async () => theatre.saveAnaestheticRecord(fourth, open, { ...given, events: "Pressure fell to 70 systolic after the spinal", seen: await seen(open) }, true)), "no audit entry, no signature").toMatchObject({ code: "P2002" });
    expect(await of(who["nurse.priya"], open)).toMatchObject({ recordState: "DRAFT", anaesthetic: { authorName: who["dr.rao"].name } });
    await theatre.saveAnaestheticRecord(fourth, open, { ...given, events: "Pressure fell to 70 systolic after the spinal", seen: await seen(open) }, true);
    await together("AnaestheticRecord", "operationId", open, "theatre.anaesthetic.sign");
    expect(await theatre.operationSheet(who["nurse.priya"], open)).toMatchObject({ status: "CANCELLED", cancelReason: "Blood pressure too high after the spinal", opNote: null, anaesthetic: { drugs: given.drugs, authorName: fourth.name } });
    const gone = (await procedures()).find((r) => r.id === open)!;
    expect(gone).toMatchObject({ status: "not-done", statusReason: { text: "Blood pressure too high after the spinal" }, performedPeriod: { start: expect.any(String), end: expect.any(String) } });
    expect(gone.note![0].text).toContain("Bupivacaine heavy 12 mg");
  });

  it("is not wiped by an older copy of the form, is signed once it says what was given, and is then only added to", async () => {
    op = (await operation("DONE", at(7, 22))).id;
    const first = await theatre.saveAnaestheticRecord(who["dr.rao"], op, { assessment: "Mallampati 2" }, false);
    expect(first, "a save tells the form which copy it now holds").toBe(await seen(op));
    for (const sign of [false, true]) await expect(theatre.saveAnaestheticRecord(fourth, op, given, sign), "a form opened before that save").rejects.toThrow(new RegExp(`${who["dr.rao"].name} saved this draft after you opened`));
    await expect(theatre.saveAnaestheticRecord(fourth, op, { assessment: "Mallampati 2", technique: "SPINAL", seen: first }, true), "it does not say what was given").rejects.toThrow(/drugs given/);
    await expect(theatre.addToAnaestheticRecord(fourth, op, { text: "Headache on day 2" }), "a draft is changed, not added to").rejects.toThrow(/not signed yet/);
    const began = new Date(Date.now() - 2 * HOUR), ended = new Date(Date.now() - HOUR);
    await theatre.saveAnaestheticRecord(fourth, op, { ...given, asaEmergency: "on", startedAt: local(began), endedAt: local(ended), seen: first }, true);
    expect(await of(who["nurse.priya"], op)).toMatchObject({ recordState: "SIGNED", anaesthetic: { asaClass: 2, asaEmergency: true, technique: "SPINAL", drugs: given.drugs, authorName: fourth.name } });
    expect((await db.auditEvent.findFirstOrThrow({ where: { action: "theatre.anaesthetic.sign", resourceId: op } })).outcomeDescription).toBe(`draft begun by ${who["dr.rao"].name}`);
    await expect(theatre.saveAnaestheticRecord(fourth, op, { ...given, drugs: "Something else", seen: await seen(op) }, false), "signed is permanent").rejects.toEqual(status(409));
    await expect(theatre.addToAnaestheticRecord(who["nurse.priya"], op, { text: "Headache on day 2" })).rejects.toEqual(status(403));
    const recordId = (await db.anaestheticRecord.findUniqueOrThrow({ where: { operationId: op } })).id;
    expect(await withoutAudit(async () => theatre.addToAnaestheticRecord(who["dr.rao"], op, { text: "Headache on day 2, settled with fluids" })), "no audit entry, so no addition").toMatchObject({ code: "P2002" });
    expect(await db.anaestheticAddendum.count({ where: { recordId } })).toBe(0);
    await theatre.addToAnaestheticRecord(who["dr.rao"], op, { text: "Headache on day 2, settled with fluids" });
    await together("AnaestheticAddendum", "recordId", recordId, "theatre.anaesthetic.addendum", op);
    const r = (await of(fourth, op)).anaesthetic as { drugs: string; addenda: { byName: string; text: string }[] };
    expect([r.drugs, r.addenda.map((x) => [x.byName, x.text])]).toEqual([given.drugs, [[who["dr.rao"].name, "Headache on day 2, settled with fluids"]]]);
    const row = (await theatre.theatreList(who["nurse.priya"], dayOf(at(7, 22)))).theatres.flatMap((t) => t.operations).find((o) => o.id === op)!;
    expect(row).toMatchObject({ recordState: "SIGNED", noteState: "NONE" });
  });

  it("is printed with the operation note, each only once signed, for those who may open the chart", async () => {
    const sheet = await theatre.operationSheet(who["nurse.priya"], op);
    expect(sheet).toMatchObject({ procedure: "Repair of umbilical hernia", opNote: null, anaesthetic: { drugs: given.drugs, addenda: [{ text: "Headache on day 2, settled with fluids" }] }, patient: { mrn: "SHTHEATRE8" } });
    await theatre.saveOperationNote(fourth, op, { findings: "Small umbilical defect", performed: "Sutured repair" }, false);
    expect((await theatre.operationSheet(fourth, op)).opNote, "a draft is not printed, even for its author").toBeNull();
    await theatre.saveOperationNote(fourth, op, { findings: "Small umbilical defect", performed: "Sutured repair", seen: (await db.operationNote.findUniqueOrThrow({ where: { operationId: op } })).updatedAt.toISOString() }, true);
    expect((await theatre.operationSheet(fourth, op)).opNote).toMatchObject({ performed: "Sutured repair" });
    expect(await db.auditEvent.count({ where: { action: "theatre.note.print", resourceId: op } })).toBe(3);
    const unsigned = (await operation("DONE", at(7, 23))).id;
    await theatre.saveAnaestheticRecord(fourth, unsigned, given, false);
    await expect(theatre.operationSheet(fourth, unsigned), "nothing signed, nothing to print").rejects.toEqual(status(404));
    await expect(theatre.operationSheet(fourth, "no-such-operation")).rejects.toEqual(status(404));
    await expect(theatre.operationSheet(who.frontdesk, op)).rejects.toEqual(status(403));
    await setRestricted(who["dr.rao"], h, true);
    try { await expect(theatre.operationSheet(who["nurse.priya"], op), "a restricted record asks for a reason first").rejects.toEqual(status(423)); } finally { await db.patient.update({ where: { id: h }, data: { restricted: false } }); }
  });

  it("is exported with its procedure once signed, beside the operation note", async () => {
    const procedure = await procedures();
    const texts = procedure.find((r) => r.id === op)!.note!.map((x) => x.text);
    expect(texts[1]).toMatch(/\nAnaesthetic started: \d{4}-[^\n]+\nAnaesthetic ended: \d{4}-/);
    expect(texts).toEqual([expect.stringContaining("What was done: Sutured repair"), expect.stringMatching(/^Anaesthetic record\nASA IIE\nAssessment: Mallampati 2, fasted 8 hours\nAnaesthesia given: Spinal/), "Added to the anaesthetic record: Headache on day 2, settled with fluids"]);
    expect(procedure.filter((r) => !r.note).length, "the one whose record is still a draft carries nothing").toBe(1);
  });
});

describe("the anaesthetist of an operation", () => {
  let p: string, q: string, first: string, other: string;
  const day = () => dayOf(at(9, 30));
  const book = (patientId: string, more: object) => theatre.bookOperation(who["nurse.priya"], patientId, { ...hernia(), start: local(at(9, 30)), ...more });
  const row = async (patientId: string, id: string) => (await theatre.operationsOf(who["nurse.priya"], patientId)).find((o) => o.id === id)!;
  const finished = { status: "DONE", signInAt: new Date(), signInByName: "test", timeOutAt: new Date(), timeOutByName: "test", signOutAt: new Date(), signOutByName: "test" };
  const given = { technique: "GENERAL", drugs: "Propofol 150 mg; fentanyl 100 micrograms" };

  it("is a physician named at the booking or from the list, changed or cleared until the operation ends, and never in two operations at once", async () => {
    const person = (n: number, firstName: string) => db.patient.create({ data: { mrn: `SHTHEATRE${n}`, firstName, lastName: "Theatretest", dateOfBirth: new Date("1970-01-01"), gender: "FEMALE" } });
    [p, q] = (await Promise.all([person(11, "Kavya"), person(12, "Lata")])).map((x) => x.id);
    await expect(book(p, { anaesthetistId: who["nurse.priya"].id }), "a nurse's account").rejects.toThrow(/physician with an open account as the anaesthetist/);
    first = (await book(p, { anaesthetistId: third.id })).id; // theatre one, the surgeon is Dr. Rao
    expect(await row(p, first)).toMatchObject({ anaesthetistName: third.name, canName: true });
    expect((await db.operation.findUniqueOrThrow({ where: { id: first } })).anaesthetistById, "who named them is kept").toBe(who["nurse.priya"].id);
    // the same hour in the other theatre: nobody is in both, as surgeon or as anaesthetist
    const there = { theatreId: two, surgeonId: second.id };
    await expect(book(q, { ...there, anaesthetistId: third.id })).rejects.toThrow(/The anaesthetist is in another operation/);
    await expect(book(q, { ...there, anaesthetistId: who["dr.rao"].id }), "the surgeon of the first").rejects.toThrow(/The anaesthetist is in another operation/);
    await expect(book(q, { ...there, surgeonId: third.id }), "the anaesthetist of the first").rejects.toThrow(/The surgeon is in another operation/);
    other = (await book(q, there)).id;
    expect((await row(q, other)).anaesthetistName).toBeNull();
    // named later, from the list
    await expect(theatre.setAnaesthetist(who.frontdesk, other, { anaesthetistId: fourth.id })).rejects.toEqual(status(403));
    await expect(theatre.setAnaesthetist(who["nurse.priya"], other, { anaesthetistId: third.id })).rejects.toThrow(new RegExp(`${third.name} is in another operation`));
    await expect(theatre.setAnaesthetist(who["nurse.priya"], other, { anaesthetistId: who["nurse.priya"].id })).rejects.toThrow(/physician with an open account/);
    await theatre.setAnaesthetist(who["nurse.priya"], other, { anaesthetistId: fourth.id });
    expect((await row(q, other)).anaesthetistName).toBe(fourth.name);
    expect((await db.auditEvent.findFirstOrThrow({ where: { action: "theatre.operation.anaesthetist", resourceId: other } })).outcomeDescription, "who is named, and who was").toBe(`${fourth.name} (was not named)`);
    expect((await db.auditEvent.findFirstOrThrow({ where: { action: "theatre.operation.book", resourceId: first } })).outcomeDescription).toContain(`anaesthetist ${third.name}`);
    // the same name again changes nothing, and who named them stays
    await theatre.setAnaesthetist(fourth, other, { anaesthetistId: fourth.id });
    expect((await db.operation.findUniqueOrThrow({ where: { id: other } })).anaesthetistById).toBe(who["nurse.priya"].id);
    await expect(theatre.moveOperation(who["nurse.priya"], first, { theatreId: one, start: local(at(9.5, 30)), minutes: "60" }), "moved within its own time: it does not clash with itself").resolves.toBeUndefined();
    // a move is refused when the anaesthetist is elsewhere at the new time
    const r = (await person(14, "Mala")).id;
    const late = (await book(r, { ...there, start: local(at(12, 30)), anaesthetistId: third.id })).id;
    await expect(theatre.moveOperation(who["nurse.priya"], late, { theatreId: two, start: local(at(10, 30)), minutes: "60" })).rejects.toThrow(/The anaesthetist is in another operation/);
    // someone who names themself is recorded as having done so; a colleague saving the same name makes it a colleague's naming
    const own = (await theatre.bookOperation(fourth, r, { ...hernia(), theatreId: one, start: local(at(15, 30)), anaesthetistId: fourth.id })).id;
    const by = async (id: string) => (await db.operation.findUniqueOrThrow({ where: { id } })).anaesthetistById;
    expect(await by(own)).toBe(fourth.id);
    await theatre.setAnaesthetist(who["nurse.priya"], own, { anaesthetistId: fourth.id });
    expect(await by(own)).toBe(who["nurse.priya"].id);
    expect((await db.auditEvent.findFirstOrThrow({ where: { action: "theatre.operation.anaesthetist", resourceId: own } })).outcomeDescription, "the trail says it was a confirmation").toBe(`${fourth.name} (confirmed by a colleague; had named themself)`);
    // an account closed since: saving the same name again changes nothing and clears nothing; a self-naming of a closed account is not confirmed
    const leaver = await db.user.create({ data: { email: "theatre.leaver@test.invalid", name: "Dr. Leaver Gas", role: "PHYSICIAN", password: "x" } });
    await theatre.setAnaesthetist(who["nurse.priya"], own, { anaesthetistId: leaver.id });
    await db.user.update({ where: { id: leaver.id }, data: { isActive: false } });
    await theatre.setAnaesthetist(who["nurse.priya"], own, { anaesthetistId: leaver.id });
    expect((await row(r, own)).anaesthetistName).toBe(leaver.name);
    await db.operation.update({ where: { id: own }, data: { anaesthetistById: leaver.id } });
    await expect(theatre.setAnaesthetist(who["nurse.priya"], own, { anaesthetistId: leaver.id })).rejects.toThrow(/physician with an open account/);
    await theatre.setAnaesthetist(who["nurse.priya"], other, { anaesthetistId: "" });
    expect((await db.auditEvent.findFirstOrThrow({ where: { action: "theatre.operation.anaesthetist", resourceId: other, outcomeDescription: { startsWith: "name cleared" } } })).outcomeDescription).toBe(`name cleared (was ${fourth.name})`);
    expect(await db.operation.findUniqueOrThrow({ where: { id: other }, select: { anaesthetistId: true, anaesthetistName: true, anaesthetistById: true } })).toEqual({ anaesthetistId: null, anaesthetistName: null, anaesthetistById: null });
    // a surgeon who gives the anaesthetic too (a local case) is one person in one operation
    await theatre.setAnaesthetist(who["nurse.priya"], other, { anaesthetistId: second.id });
    const list = (await theatre.theatreList(who["nurse.priya"], day())).theatres.flatMap((t) => t.operations);
    expect(list.find((o) => o.id === other)).toMatchObject({ anaesthetistName: second.name, anaesthetistId: second.id, canName: true });
    // under way, the plan no longer says where people are: someone free now is named, someone in another theatre now is not
    const busy = await db.user.create({ data: { email: "theatre.busy@test.invalid", name: "Dr. Busy Gas", role: "PHYSICIAN", password: "x" } }); // of this test alone
    const under = async (n: number, theatreId: string, surgeonId: string) => (await db.operation.create({ data: { patientId: (await person(n, "Nila")).id, theatreId, procedure: "Excision of a lipoma", side: "LEFT", anaesthesia: "GENERAL", surgeonId, surgeonName: "test", start: at(9, 30), minutes: 60, bookedByName: "test", status: "IN_THEATRE", signInAt: new Date(), signInByName: "test" } })).id;
    const x = await under(15, one, who["dr.rao"].id);
    try {
      await theatre.setAnaesthetist(who["nurse.priya"], x, { anaesthetistId: third.id }); // planned into the first at this hour, but not in theatre now
      await theatre.setAnaesthetist(who["nurse.priya"], x, { anaesthetistId: busy.id }); // free too
      await theatre.setAnaesthetist(who["nurse.priya"], x, { anaesthetistId: third.id });
      const w = await under(16, two, busy.id);
      try { await expect(theatre.setAnaesthetist(who["nurse.priya"], x, { anaesthetistId: busy.id }), "operating next door now").rejects.toThrow(/is in another operation that is under way/); }
      finally { await db.operation.delete({ where: { id: w } }); }
    } finally { await db.operation.delete({ where: { id: x } }); }
    // once it has ended, the name stands
    await db.operation.update({ where: { id: other }, data: finished });
    await expect(theatre.setAnaesthetist(who["nurse.priya"], other, { anaesthetistId: fourth.id })).rejects.toEqual(status(409));
    expect((await row(q, other)).canName).toBe(false);
  });

  it("is reminded of an anaesthetic record still owed: for a finished operation, and for one called off with a draft left", async () => {
    const mine = async (actor: Actor) => { const l = await theatre.theatreList(actor); return { owed: l.recordsOwed, ids: l.recordsAwaiting.map((o) => o.id) }; };
    expect((await mine(third)).ids, "not while it is only booked").not.toContain(first);
    await db.operation.update({ where: { id: first }, data: finished });
    const before = await mine(third);
    expect(before.ids).toContain(first);
    expect(before.owed).toBeGreaterThanOrEqual(1);
    expect((await theatre.theatreList(third)).recordsAwaiting.find((o) => o.id === first)).toMatchObject({ drafted: false, procedure: "Repair of inguinal hernia", patient: { mrn: "SHTHEATRE11" } });
    for (const actor of [fourth, who["dr.rao"]]) expect((await mine(actor)).ids, "only the one named").not.toContain(first);
    expect((await theatre.theatreList(who["nurse.priya"])).recordsAwaiting, "a nurse writes no record").toEqual([]);
    const seen = await theatre.saveAnaestheticRecord(third, first, given, false);
    expect((await theatre.theatreList(third)).recordsAwaiting.find((o) => o.id === first)?.drafted).toBe(true);
    await theatre.saveAnaestheticRecord(third, first, { ...given, seen }, true);
    expect((await mine(third)).ids, "signed: no longer owed").not.toContain(first);
    // a local case with someone named owes no record unless one was begun
    await db.operation.update({ where: { id: other }, data: { anaesthesia: "LOCAL" } }); // finished in the first test, with the second doctor named
    expect((await mine(second)).ids).not.toContain(other);
    const begun = await theatre.saveAnaestheticRecord(second, other, { assessment: "Anxious; sedation discussed" }, false);
    expect((await mine(second)).ids).toContain(other);
    await theatre.saveAnaestheticRecord(second, other, { technique: "LOCAL", drugs: "Lidocaine 1% 10 ml", seen: begun }, true);
    // called off after the sign in: owed only once something was written
    const off = (await db.operation.create({ data: { patientId: q, theatreId: one, procedure: "Excision of a lipoma", side: "LEFT", anaesthesia: "GENERAL", surgeonId: who["dr.rao"].id, surgeonName: "test", anaesthetistId: third.id, anaesthetistName: third.name, anaesthetistById: who["nurse.priya"].id, start: at(13, 30), minutes: 30, bookedByName: "test", status: "CANCELLED", signInAt: new Date(), signInByName: "test", cancelledAt: new Date(), cancelledByName: "test", cancelReason: "Pressure fell after induction" } })).id;
    expect((await mine(third)).ids).not.toContain(off);
    const draft = await theatre.saveAnaestheticRecord(third, off, given, false);
    expect((await mine(third)).ids).toContain(off);
    await theatre.saveAnaestheticRecord(third, off, { ...given, seen: draft }, true);
    expect((await mine(third)).ids).not.toContain(off);
  });

  it("with care-team access on, is on the patient's team for some days, unless they named themself; and travels with the export and the printed sheet", async () => {
    const texts = (await fhirEverything(who["dr.rao"], p)).entry.map((e: { resource: { id: string; performer?: { function?: { text: string }; actor: { display: string } }[] } }) => e.resource).find((r: { id: string }) => r.id === first)!.performer;
    expect(texts).toEqual([{ actor: { display: who["dr.rao"].name } }, { function: { text: "Anaesthetist" }, actor: { display: third.name } }]);
    expect((await theatre.operationSheet(who["nurse.priya"], first)).anaesthetistName).toBe(third.name);
    const setting = env() as { CARE_TEAM_ACCESS: boolean }, was = setting.CARE_TEAM_ACCESS;
    const g = (await db.patient.create({ data: { mrn: "SHTHEATRE13", firstName: "Meena", lastName: "Theatretest", dateOfBirth: new Date("1970-01-01"), gender: "FEMALE" } })).id;
    const why = async (actor: Actor) => (await onTeams(actor, [g])).get(g) ?? null;
    // people of this test alone, so nothing an earlier test left at this hour is in the way
    const fresh = async (n: string) => { const u = await db.user.create({ data: { email: `theatre.gas.${n.toLowerCase()}@test.invalid`, name: `Dr. ${n} Gas`, role: "PHYSICIAN", password: "x" } }); return { id: u.id, name: u.name, role: "PHYSICIAN", patientId: null } as Actor; };
    const [cutter, ann, ben] = [await fresh("Cutter"), await fresh("Ann"), await fresh("Ben")];
    setting.CARE_TEAM_ACCESS = true;
    try {
      const o = await db.operation.create({ data: { patientId: g, theatreId: two, procedure: "Excision of a lipoma", side: "LEFT", anaesthesia: "GENERAL", surgeonId: cutter.id, surgeonName: cutter.name, start: at(22), minutes: 30, bookedById: who["dr.rao"].id, bookedByName: "test" } });
      const set = (data: object) => db.operation.update({ where: { id: o.id }, data });
      expect([await why(ann), await why(ben)]).toEqual([null, null]);
      await expect(theatre.setAnaesthetist(ann, o.id, { anaesthetistId: ann.id }), "someone outside the team cannot reach the operation to name themself").rejects.toEqual(status(423));
      await theatre.setAnaesthetist(who["nurse.priya"], o.id, { anaesthetistId: ann.id }); // the theatre nurse, on the team on the day
      expect([await why(ann), await why(ben)]).toEqual(["ANAESTHETIST", null]);
      await theatre.setAnaesthetist(ann, o.id, { anaesthetistId: ann.id }); // saving their own name again changes nothing
      expect(await why(ann)).toBe("ANAESTHETIST");
      // the surgeon, already on the team, names themself: that alone does not keep them there
      await theatre.setAnaesthetist(cutter, o.id, { anaesthetistId: cutter.id });
      expect(await why(ann), "no longer named").toBeNull();
      await set({ surgeonId: ben.id }); // so that only the anaesthetist's tie is in question
      expect(await why(cutter), "named by their own hand").toBeNull();
      await theatre.setAnaesthetist(who["nurse.priya"], o.id, { anaesthetistId: cutter.id }); // a colleague confirms it
      expect(await why(cutter)).toBe("ANAESTHETIST");
      await set({ anaesthetistById: null });
      expect(await why(cutter), "nobody on record as having named them").toBeNull();
      await set({ anaesthetistById: who["nurse.priya"].id });
      // a booking far ahead does not open the chart yet
      await set({ start: at(10, 60) });
      expect(await why(cutter)).toBeNull();
      await set({ start: at(10, 20) });
      expect(await why(cutter)).toBe("ANAESTHETIST");
      // afterwards: for some days, then a reason is asked again; an operation called off before the sign in ties nobody
      await set({ ...finished, signOutAt: new Date(Date.now() - 6 * 24 * HOUR) });
      expect(await why(cutter)).toBe("ANAESTHETIST");
      await set({ signOutAt: new Date(Date.now() - 8 * 24 * HOUR) });
      expect(await why(cutter)).toBeNull();
      await set({ status: "CANCELLED", signInAt: new Date(), signOutAt: null, timeOutAt: null, cancelledAt: new Date() });
      expect(await why(cutter), "called off after the sign in: as one that finished").toBe("ANAESTHETIST");
      await set({ signInAt: null });
      expect(await why(cutter)).toBeNull();
    } finally { setting.CARE_TEAM_ACCESS = was; }
  });
});

describe("the count sheet and the implants of an operation", () => {
  let p: string, q: string, op: string, other: string, cutter: Actor;
  const nurse = () => who["nurse.priya"];
  const row = async (patientId: string, id: string) => (await theatre.operationsOf(nurse(), patientId)).find((o) => o.id === id)!;
  const count = (kind: string, swabs: number, sharps: number, instruments: number, more: object = {}) => ({ kind, swabs: String(swabs), sharps: String(sharps), instruments: String(instruments), withName: "Sister Mary", ...more }); // as the form sends it
  const mesh = { description: "Polypropylene mesh 15 x 10 cm", manufacturer: "Meshco", lot: "LOT-7781", serial: "SN-001", site: "Right groin" };
  const detail = async (action: string, patientId: string) => (await db.auditEvent.findMany({ where: { action, patientId } })).map((e) => e.outcomeDescription);

  it("is kept in theatre by two people: a first count, what was added, and a closing count that the sign out waits for", async () => {
    const person = (n: number, firstName: string) => db.patient.create({ data: { mrn: `SHTHEATRE${n}`, firstName, lastName: "Theatretest", dateOfBirth: new Date("1970-01-01"), gender: "FEMALE" } });
    [p, q] = (await Promise.all([person(21, "Meena"), person(22, "Nisha")])).map((x) => x.id);
    const u = await db.user.create({ data: { email: "theatre.count@test.invalid", name: "Dr. Count Surgeon", role: "PHYSICIAN", password: "x" } });
    cutter = { id: u.id, name: u.name, role: "PHYSICIAN", patientId: null };
    await theatre.createTheatre(who.admin, { name: "Theatre Test 3" });
    const room = (await theatre.theatres(who.admin)).find((r) => r.name === "Theatre Test 3")!.id;
    const book = (patientId: string, hour: number) => theatre.bookOperation(nurse(), patientId, { ...hernia(), theatreId: room, surgeonId: cutter.id, start: local(at(hour)) });
    op = (await book(p, 13)).id;
    other = (await book(q, 15)).id;

    for (const actor of [who.frontdesk, who.admin, who.pharmacy, who["asha.verma"]]) await expect(theatre.recordCount(actor, op, count("FIRST", 10, 4, 20))).rejects.toEqual(status(403));
    await expect(theatre.recordCount(nurse(), op, count("FIRST", 10, 4, 20)), "not in theatre yet").rejects.toThrow(/while the patient is in theatre/);
    await theatre.recordStep(nurse(), op, tick("SIGN_IN"));
    expect(await row(p, op)).toMatchObject({ canCount: true, count: { state: "NONE" }, counts: [] });
    await expect(theatre.recordCount(nurse(), op, count("ADDED", 5, 0, 0))).rejects.toThrow(/first count before anything else/);
    await expect(theatre.recordCount(nurse(), op, count("FIRST", 10, 4, 20, { withName: "" })), "two people count").rejects.toThrow(/who counted with you/);
    await expect(theatre.recordCount(nurse(), op, count("FIRST", -1, 4, 20))).rejects.toThrow();
    for (const blank of ["", " ", "1e2", "ten"]) await expect(theatre.recordCount(nurse(), op, { ...count("FIRST", 10, 4, 20), swabs: blank }), "a blank box is not a zero").rejects.toThrow(/as a number/);
    await expect(theatre.recordCount(nurse(), op, count("FIRST", 10, 4, 20, { withName: nurse().name.toUpperCase() })), "the second person is someone else").rejects.toThrow(/two people/);
    await theatre.recordCount(nurse(), op, count("FIRST", 10, 4, 20));
    await expect(theatre.recordCount(nurse(), op, count("FIRST", 10, 4, 20))).rejects.toThrow(/already written down/);
    await theatre.recordStep(nurse(), op, tick("TIME_OUT"));
    await expect(theatre.recordStep(nurse(), op, tick("SIGN_OUT")), "counting has begun: the sign out waits for the closing count").rejects.toThrow(/closing count before the sign out/);
    await expect(theatre.recordCount(nurse(), op, count("ADDED", 0, 0, 0))).rejects.toThrow(/what was added/);
    await theatre.recordCount(nurse(), op, count("ADDED", 5, 1, 0));
    expect((await row(p, op)).count).toMatchObject({ state: "OPEN", expected: { swabs: 15, sharps: 5, instruments: 20 } });

    // a closing count that does not agree is written down only with what was done about it
    await expect(theatre.recordCount(nurse(), op, count("CLOSING", 14, 5, 20))).rejects.toThrow(/does not agree: 1 swab missing/);
    expect((await row(p, op)).counts, "nothing was saved").toHaveLength(2);
    await theatre.recordCount(nurse(), op, count("CLOSING", 14, 5, 20, { note: "Surgeon told; wound searched; X-ray asked for" }));
    expect((await row(p, op)).count).toMatchObject({ state: "DIFFERS", differences: [{ item: "swabs", expected: 15, found: 14 }] });
    expect(await detail("theatre.count.record", p)).toContain("Closing count, before the wound is closed: does not agree, 1 swab missing");
    await expect(theatre.recordStep(nurse(), op, tick("SIGN_OUT")), "the form that was ticked said the counts are correct").rejects.toThrow(/counts changed since/);

    // the swab is found: a new closing count agrees, and the sign out seen before it is stale too
    await theatre.recordCount(nurse(), op, count("CLOSING", 15, 5, 20));
    expect((await row(p, op)).count.state).toBe("AGREES");
    await expect(theatre.recordStep(nurse(), op, { ...tick("SIGN_OUT"), counts: "DIFFERS" })).rejects.toThrow(/counts changed since/);
    // that count was entered wrongly: struck out, it stays on the sheet and no longer counts
    const last = (await row(p, op)).counts.at(-1)!;
    await expect(theatre.voidCount(nurse(), last.id, { reason: "no" })).rejects.toThrow(/Say why/);
    await expect(theatre.voidCount(who.frontdesk, last.id, { reason: "Entered on the wrong sheet" })).rejects.toEqual(status(403));
    await expect(theatre.voidCount(nurse(), "none", { reason: "Entered on the wrong sheet" })).rejects.toEqual(status(404));
    await theatre.voidCount(nurse(), last.id, { reason: "Entered on the wrong sheet" });
    await expect(theatre.voidCount(nurse(), last.id, { reason: "Entered on the wrong sheet" })).rejects.toThrow(/already struck out/);
    const sheet = await row(p, op);
    expect(sheet.count.state, "the earlier closing count does not come back: the team counts again").toBe("OPEN");
    expect(sheet.counts.at(-1)).toMatchObject({ voidedByName: nurse().name, voidReason: "Entered on the wrong sheet", byName: nurse().name, withName: "Sister Mary" });
    await expect(theatre.recordStep(nurse(), op, { ...tick("SIGN_OUT"), counts: "DIFFERS" })).rejects.toThrow(/closing count before the sign out/);
    await theatre.recordCount(nurse(), op, count("CLOSING", 14, 5, 20, { note: "Counted again: one swab still missing; X-ray clear" }));
    expect((await row(p, op)).count.state).toBe("DIFFERS");

    // signed out knowing it, and the trail says so
    await theatre.recordStep(nurse(), op, { ...tick("SIGN_OUT"), counts: "DIFFERS" });
    expect(await detail("theatre.operation.step", p)).toContain("Sign out (closing count does not agree: 1 swab missing)");
    await expect(theatre.recordCount(nurse(), op, count("CLOSING", 15, 5, 20)), "the sheet closes with the sign out").rejects.toThrow(/while the patient is in theatre/);
    await expect(theatre.voidCount(nurse(), sheet.counts[0].id, { reason: "Entered on the wrong sheet" })).rejects.toThrow(/closed with the sign out/);
    expect((await row(p, op)).canCount).toBe(false);
  });

  it("does not hold up an operation whose counts were started by mistake and struck out", async () => {
    await theatre.recordStep(nurse(), other, tick("SIGN_IN"));
    await expect(theatre.recordImplant(nurse(), other, mesh), "nothing has been done yet").rejects.toThrow(/after the time out/);
    await theatre.recordCount(nurse(), other, count("FIRST", 5, 2, 10));
    await theatre.recordCount(nurse(), other, count("ADDED", 5, 0, 0));
    await theatre.recordStep(nurse(), other, tick("TIME_OUT"));
    const [first, added] = (await row(q, other)).counts;
    await theatre.voidCount(nurse(), first.id, { reason: "This operation needs no count" });
    expect((await row(q, other)).count.state, "something is still counted: the first count is entered again").toBe("OPEN");
    await expect(theatre.recordStep(nurse(), other, tick("SIGN_OUT"))).rejects.toThrow(/closing count before the sign out/);
    await theatre.voidCount(nurse(), added.id, { reason: "This operation needs no count" });
    expect((await row(q, other)).count.state).toBe("NONE");
  });

  it("does not let a count that disagrees be made to agree, or to vanish, by striking rows out", async () => {
    const state = async () => (await row(q, other)).count.state;
    const strike = async (pick: (c: { kind: string; voidedAt: Date | null }) => boolean) => { for (const c of (await row(q, other)).counts.filter((c) => !c.voidedAt && pick(c))) await theatre.voidCount(nurse(), c.id, { reason: "Entered wrongly" }); };
    await theatre.recordCount(nurse(), other, count("FIRST", 5, 2, 10));
    await theatre.recordCount(nurse(), other, count("ADDED", 1, 0, 0));
    await theatre.recordCount(nurse(), other, count("CLOSING", 5, 2, 10, { note: "Surgeon told; searching" }));
    expect(await state()).toBe("DIFFERS");
    // the addition is struck out: the sums now match, but that closing count was taken before the sheet changed
    await strike((c) => c.kind === "ADDED");
    expect(await state()).toBe("OPEN");
    // the first count is struck out and entered again to match
    await strike((c) => c.kind === "FIRST");
    await theatre.recordCount(nurse(), other, count("FIRST", 5, 2, 10));
    expect(await state()).toBe("OPEN");
    await expect(theatre.recordStep(nurse(), other, tick("SIGN_OUT"))).rejects.toThrow(/closing count before the sign out/);
    // everything is struck out: a closing count was taken, so counts no longer "do not apply"
    await strike(() => true);
    expect(await state()).toBe("OPEN");
    await expect(theatre.recordStep(nurse(), other, tick("SIGN_OUT"))).rejects.toThrow(/closing count before the sign out/);
    // counted again, properly
    await theatre.recordCount(nurse(), other, count("FIRST", 5, 2, 10));
    await theatre.recordCount(nurse(), other, count("CLOSING", 5, 2, 10));
    expect(await state()).toBe("AGREES");
  });

  it("records each implant from its sticker, says when one was past its date, and refuses a serial number twice", async () => {
    for (const actor of [who.frontdesk, who.admin, who.pharmacy, who["asha.verma"]]) await expect(theatre.recordImplant(actor, op, mesh)).rejects.toEqual(status(403));
    await expect(theatre.recordImplant(nurse(), op, { ...mesh, lot: "" })).rejects.toThrow(/lot or batch number/);
    await expect(theatre.recordImplant(nurse(), op, { ...mesh, expiresOn: "2027-13-45" })).rejects.toEqual(status(400));
    await expect(theatre.recordImplant(nurse(), op, { ...mesh, expiresOn: "2027-02-31" }), "not read as 3 March").rejects.toThrow(/not a day in the calendar/);
    await expect(theatre.recordImplant(nurse(), op, { ...mesh, expiresOn: "next year" })).rejects.toThrow(/expiry date/);
    const yesterday = dayOf(at(0, -1));
    await theatre.recordImplant(nurse(), op, { ...mesh, expiresOn: yesterday }); // after the sign out: the sticker is often entered later
    await theatre.recordImplant(nurse(), op, { description: "Titanium tack", manufacturer: "Meshco", lot: "LOT-0042", expiresOn: dayOf(at(0, 400)) });
    await theatre.recordImplant(nurse(), op, { description: "Titanium tack", manufacturer: "Meshco", lot: "LOT-0042" }); // no serial number: a lot holds many
    const got = (await row(p, op)).implants;
    expect(got.map((m) => [m.lot, m.serial, m.expired])).toEqual([["LOT-7781", "SN-001", true], ["LOT-0042", null, false], ["LOT-0042", null, false]]);
    expect(got[0]).toMatchObject({ site: "Right groin", byName: nurse().name, expiresOn: new Date(`${yesterday}T00:00:00.000Z`) });
    expect(await detail("theatre.implant.record", p)).toContain("lot LOT-7781, past its expiry date");
    await expect(theatre.recordImplant(nurse(), other, { ...mesh, manufacturer: "MESHCO", lot: "lot-7781", serial: "sn-001" }), "the same sticker on another patient").rejects.toThrow(/serial number belongs to one implant/);

    // on paper and in the patient's own copy of the record: what is in them, and by which numbers
    await theatre.saveOperationNote(cutter, op, { findings: "Indirect sac", performed: "Mesh repair" }, true);
    const paper = await theatre.operationSheet(cutter, op);
    expect([paper.implants.length, paper.counts.length, paper.counts.filter((c) => c.voidedAt).length], "struck-out counts stay on paper").toEqual([3, 5, 1]);
    const [procedure] = (await fhirEverything(cutter, p, "Procedure")).entry.map((e) => e.resource as unknown as { focalDevice?: { manipulated: { display: string } }[] });
    expect(procedure.focalDevice?.map((f) => f.manipulated.display)).toEqual([`Polypropylene mesh 15 x 10 cm (Right groin); Meshco; lot LOT-7781; serial SN-001; expiry ${yesterday}`, expect.stringContaining("Titanium tack; Meshco; lot LOT-0042"), "Titanium tack; Meshco; lot LOT-0042"]);
    // in a serial number, _ and % are only characters
    const screw = { description: "Bone screw", manufacturer: "Screwco", lot: "S_1", serial: "A_1" };
    await theatre.recordImplant(nurse(), op, { ...screw, lot: "S-1", serial: "A-1" });
    await theatre.recordImplant(nurse(), op, screw); // read as a wildcard, _ would match the - above and this would be refused
    await expect(theatre.recordImplant(nurse(), op, { ...screw, serial: "a_1" }), "and an underscore still matches itself").rejects.toThrow(/serial number belongs to one implant/);
    // the same sticker saved twice at once: one goes in
    const twice = await Promise.allSettled([1, 2].map(() => theatre.recordImplant(nurse(), op, { ...screw, lot: "S-2", serial: "B-2" })));
    expect(twice.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("is searched by lot for a recall, and a record that is closed is found by its numbers only", async () => {
    for (const actor of [who.frontdesk, who.admin, who.pharmacy, who["asha.verma"]]) await expect(theatre.implantRegister(actor, "LOT")).rejects.toEqual(status(403));
    expect(await theatre.implantRegister(nurse(), "L")).toEqual({ q: "L", rows: [], more: false, archived: 0 });
    expect((await theatre.implantRegister(nurse(), undefined)).rows).toEqual([]);
    const byLot = await theatre.implantRegister(nurse(), " lot-7781 ");
    expect(byLot.rows).toEqual([expect.objectContaining({ lot: "LOT-7781", description: mesh.description, closed: false, expired: true, patientId: p, operationId: op, patient: expect.objectContaining({ firstName: "Meena" }) })]);
    expect((await theatre.implantRegister(nurse(), "titanium")).rows.map((m) => m.lot)).toEqual(["LOT-0042", "LOT-0042"]);
    expect((await theatre.implantRegister(nurse(), "meshco")).rows).toHaveLength(3);
    expect((await theatre.implantRegister(nurse(), "%%")).rows, "a wildcard is only a character").toEqual([]);
    expect((await theatre.implantRegister(nurse(), "LOT_7781")).rows).toEqual([]);
    expect((await theatre.implantRegister(nurse(), "S_1")).rows.map((m) => m.lot), "and an underscore finds itself").toEqual(["S_1"]);
    expect((await db.auditEvent.findMany({ where: { action: "theatre.implants.search", userId: nurse().id } })).map((e) => e.outcomeDescription)).toContain('"lot-7781": 1 found');

    await db.patient.update({ where: { id: p }, data: { restricted: true } });
    try {
      expect((await theatre.implantRegister(cutter, "mesh")).rows, "what the implant is does not find a closed record").toEqual([]);
      expect((await theatre.implantRegister(cutter, "7781")).rows, "nor does a part of a number: two letters would list every closed record").toEqual([]);
      expect(await theatre.implantRegister(cutter, "meshco"), "nor is it counted").toMatchObject({ rows: [], more: false });
      expect(await detail("theatre.implants.found", p), "a search that found nothing leaves nothing in the patient's trail").toEqual([]);
      for (const whole of ["lot-7781", "SN-001"]) expect((await theatre.implantRegister(cutter, whole)).rows, "the whole number, as a recall notice gives it").toEqual([expect.objectContaining({ lot: "LOT-7781", serial: "SN-001", closed: true, description: NOT_SHOWN, manufacturer: NOT_SHOWN, site: null, expiresOn: null, expired: false, patientId: p })]);
      expect(await detail("theatre.implants.found", p), "and it is in the patient's own trail").toContain('by lot or serial number "lot-7781"');
      // the list shows who and when, and nothing of the sheet; nothing is written to a record that is closed
      const listed = (await theatre.theatreList(cutter)).theatres.flatMap((t) => t.operations).find((o) => o.id === op)!;
      expect(listed).toMatchObject({ closed: true, procedure: NOT_SHOWN, counts: [], implants: [], count: { state: "NONE" } });
      const sheet = await db.operation.findUniqueOrThrow({ where: { id: op }, select: { counts: { select: { id: true } }, implants: { select: { id: true } } } });
      await expect(theatre.recordCount(cutter, op, count("CLOSING", 15, 5, 20))).rejects.toEqual(status(423));
      await expect(theatre.voidCount(cutter, sheet.counts[0].id, { reason: "Entered wrongly" })).rejects.toEqual(status(423));
      await expect(theatre.recordImplant(cutter, op, { ...mesh, serial: "SN-009" })).rejects.toEqual(status(423));
      await expect(theatre.voidImplant(cutter, sheet.implants[0].id, { reason: "Entered wrongly" })).rejects.toEqual(status(423));
    } finally { await db.patient.update({ where: { id: p }, data: { restricted: false } }); }

    // one entered in error is withdrawn: kept on the operation, gone from the register and from the export
    const first = (await row(p, op)).implants[0];
    await expect(theatre.voidImplant(who.frontdesk, first.id, { reason: "Sticker of another pack" })).rejects.toEqual(status(403));
    await expect(theatre.voidImplant(nurse(), "none", { reason: "Sticker of another pack" })).rejects.toEqual(status(404));
    await theatre.voidImplant(nurse(), first.id, { reason: "Sticker of another pack" });
    await expect(theatre.voidImplant(nurse(), first.id, { reason: "Sticker of another pack" })).rejects.toThrow(/already withdrawn/);
    expect((await row(p, op)).implants[0]).toMatchObject({ voidedByName: nurse().name, voidReason: "Sticker of another pack" });
    expect((await theatre.implantRegister(nurse(), "LOT-7781")).rows).toEqual([]);
    expect((await fhirEverything(cutter, p, "Procedure")).entry.map((e) => (e.resource as unknown as { focalDevice: unknown[] }).focalDevice.length)).toEqual([5]);
    // and its serial number is free again for the pack it belongs to
    await theatre.recordStep(nurse(), other, tick("SIGN_OUT"));
    await theatre.recordImplant(nurse(), other, mesh);
    expect((await theatre.implantRegister(nurse(), "SN-001")).rows.map((m) => m.patientId)).toEqual([q]);
    // a patient in an archived record is counted, not listed, and no longer blocks the serial number
    await db.patient.update({ where: { id: q }, data: { deletedAt: new Date() } });
    try {
      expect(await theatre.implantRegister(nurse(), "SN-001")).toMatchObject({ rows: [], archived: 1 });
      await theatre.recordImplant(nurse(), op, mesh);
    } finally { await db.patient.update({ where: { id: q }, data: { deletedAt: null } }); }
  });

  it("goes on a card for the patient: the clinic prints it, the patient opens their own, and one withdrawn is not on it", async () => {
    for (const actor of [who.frontdesk, who.admin, who.pharmacy, who["asha.verma"]]) await expect(theatre.implantCard(actor, p)).rejects.toEqual(status(403));
    const live = await db.operationImplant.findMany({ where: { operationId: op, voidedAt: null }, select: { id: true } });
    const { timeOutAt } = await db.operation.findUniqueOrThrow({ where: { id: op } });
    const card = await theatre.implantCard(nurse(), p);
    expect(card).toMatchObject({ patientId: p, patient: { firstName: "Meena", mrn: "SHTHEATRE21" } });
    expect(card.implants.map((m) => m.id).sort(), "every implant in the patient, and none that was withdrawn").toEqual(live.map((m) => m.id).sort());
    expect(card.implants.filter((m) => m.serial === "SN-001"), "the withdrawn mesh is not on it, the one recorded after it is").toEqual([expect.objectContaining({ description: mesh.description, manufacturer: "Meshco", lot: "LOT-7781", site: "Right groin", placedOn: timeOutAt, procedure: hernia().procedure, surgeonName: cutter.name })]);
    expect(await db.auditEvent.count({ where: { action: "theatre.implants.card", patientId: p, userId: nurse().id } })).toBe(1);
    expect((await theatre.implantCard(cutter, q)).implants.map((m) => m.serial), "another patient's card holds only theirs").toEqual(["SN-001"]);

    // nobody without an implant has a card, and a closed record is not opened by printing one
    const none = await db.patient.create({ data: { mrn: "SHTHEATRE23", firstName: "Kavya", lastName: "Theatretest", dateOfBirth: new Date("1980-01-01"), gender: "FEMALE" } });
    await expect(theatre.implantCard(nurse(), none.id)).rejects.toEqual(status(404));
    expect(await db.auditEvent.count({ where: { action: "theatre.implants.card", patientId: none.id } })).toBe(0);
    await db.patient.update({ where: { id: q }, data: { deletedAt: new Date() } });
    try { await expect(theatre.implantCard(nurse(), q), "an archived record").rejects.toEqual(status(404)); } finally { await db.patient.update({ where: { id: q }, data: { deletedAt: null } }); }
    await db.patient.update({ where: { id: p }, data: { restricted: true } });
    try {
      await expect(theatre.implantCard(cutter, p)).rejects.toEqual(status(423));
      await db.patient.update({ where: { id: none.id }, data: { restricted: true } });
      await expect(theatre.implantCard(cutter, none.id), "closed is closed: the answer does not say whether there is an implant").rejects.toEqual(status(423));

      // the patient's own card: theirs only, also when the record is restricted, and staff have none
      const u = await db.user.create({ data: { email: "meena.card@test.invalid", name: "Meena Theatretest", role: "PATIENT", password: "x", patientId: p } });
      const meena: Actor = { id: u.id, name: u.name, role: "PATIENT", patientId: p };
      const own = await theatre.ownImplantCard(meena);
      expect(own.implants.map((m) => m.id)).toEqual(card.implants.map((m) => m.id));
      expect(own.implants[0], "nothing of who entered it, or of its expiry").not.toHaveProperty("byName");
      expect(await db.auditEvent.count({ where: { action: "portal.implants.view", patientId: p, userId: u.id } })).toBe(1);
      await expect(theatre.implantCard(meena, p), "the clinic's page is not the patient's").rejects.toEqual(status(403));
      for (const actor of [nurse(), cutter, who.admin]) await expect(theatre.ownImplantCard(actor)).rejects.toEqual(status(403));

      // one withdrawn later leaves the card
      await db.patient.update({ where: { id: p }, data: { restricted: false } });
      // the portal shows what is finished: nothing of an operation still under way, which the clinic's own card does show
      await db.operation.update({ where: { id: op }, data: { status: "IN_THEATRE" } });
      try {
        expect((await theatre.ownImplantCard(meena)).implants).toEqual([]);
        expect((await theatre.implantCard(nurse(), p)).implants).toHaveLength(card.implants.length);
      } finally { await db.operation.update({ where: { id: op }, data: { status: "DONE" } }); }

      const mesh2 = card.implants.find((m) => m.serial === "SN-001")!.id;
      await theatre.voidImplant(nurse(), mesh2, { reason: "Sticker of another pack" });
      expect((await theatre.ownImplantCard(meena)).implants.map((m) => m.id), "the others stay").toEqual(card.implants.map((m) => m.id).filter((id) => id !== mesh2));
    } finally { await db.patient.update({ where: { id: p }, data: { restricted: false } }); }

    // most people have no implant: an empty card, and nothing in their trail
    const asha = who["asha.verma"];
    expect((await theatre.ownImplantCard(asha)).implants).toEqual([]);
    expect(await db.auditEvent.count({ where: { action: "portal.implants.view", patientId: asha.patientId! } })).toBe(0);
  });

  it("keeps the device identifier of a scanned pack: checked, searched, on the card and in the export, and never shown of a closed record", async () => {
    const G = "09506000134352"; // a sample number from GS1's demonstration range
    const plate = { description: "Locking plate", manufacturer: "Plateco", lot: "PL-90", serial: "PX-1" };
    await expect(theatre.recordImplant(nurse(), op, { ...plate, deviceId: "09506000134353" }), "one digit wrong").rejects.toThrow(/has a wrong digit/);
    await expect(theatre.recordImplant(nurse(), op, { ...plate, deviceId: "9506000134352" })).rejects.toThrow(/14 digits/);
    // a scanner aimed at the lot box types the whole barcode and presses Enter
    await expect(theatre.recordImplant(nurse(), op, { ...plate, lot: `01${G}17301231` + "10PL-90" })).rejects.toThrow(/whole barcode, not the lot/);
    await expect(theatre.recordImplant(nurse(), op, { ...plate, serial: `(01)${G}(21)PX-1` })).rejects.toThrow(/whole barcode, not the serial number/);
    await expect(theatre.recordImplant(nurse(), op, { ...plate, deviceId: "(01)09506000134352" })).rejects.toThrow(/14 digits/);
    expect(await db.operationImplant.count({ where: { lot: "PL-90" } }), "nothing was saved").toBe(0);
    await theatre.recordImplant(nurse(), op, { ...plate, deviceId: ` ${G} ` });
    await theatre.recordImplant(nurse(), op, { ...plate, serial: "PX-2", deviceId: "" }); // a pack with no barcode: typed from the sticker as before
    expect((await row(p, op)).implants.filter((m) => m.lot === "PL-90").map((m) => [m.serial, m.deviceId])).toEqual([["PX-1", G], ["PX-2", null]]);
    // the same pack under a maker spelt another way is still the same pack
    await expect(theatre.recordImplant(nurse(), other, { ...plate, manufacturer: "Plateco Ltd", lot: "PL-91", deviceId: G })).rejects.toThrow(/device identifier and serial number is already recorded/);
    await theatre.recordImplant(nurse(), other, { ...plate, manufacturer: "Plateco Ltd", lot: "PL-91", serial: "PX-3", deviceId: G }); // another serial number of the same model

    expect((await theatre.implantRegister(nurse(), G)).rows.map((m) => [m.serial, m.deviceId]).sort(), "a recall by model").toEqual([["PX-1", G], ["PX-3", G]]);
    expect((await theatre.implantCard(nurse(), p)).implants.filter((m) => m.lot === "PL-90").map((m) => m.deviceId).sort()).toEqual([G, null].sort());
    const [procedure] = (await fhirEverything(cutter, p, "Procedure")).entry.map((e) => e.resource as unknown as { focalDevice: { manipulated: { display: string } }[] });
    expect(procedure.focalDevice.map((f) => f.manipulated.display).filter((d) => d.includes("PL-90"))).toEqual([`Locking plate; Plateco; device identifier (GTIN) ${G}; lot PL-90; serial PX-1`, "Locking plate; Plateco; lot PL-90; serial PX-2"]);

    // a device identifier says what the implant is: it does not find a closed record, and is not shown of one found by its lot
    await db.patient.update({ where: { id: p }, data: { restricted: true } });
    try {
      expect((await theatre.implantRegister(cutter, G)).rows.map((m) => m.patientId), "only the record that is open").toEqual([q]);
      const byLot = (await theatre.implantRegister(cutter, "pl-90")).rows;
      expect(byLot.map((m) => [m.closed, m.serial, m.deviceId, m.description])).toEqual([[true, "PX-1", null, NOT_SHOWN], [true, "PX-2", null, NOT_SHOWN]]);
    } finally { await db.patient.update({ where: { id: p }, data: { restricted: false } }); }
  });
});

describe("an operation on the patient's bill", () => {
  it("offers a finished operation, its anaesthesia as given and each implant once, and never charges a corrected implant twice", async () => {
    const person = await db.patient.create({ data: { mrn: "SHTHEATRE41", firstName: "Bina", lastName: "Theatretest", dateOfBirth: new Date("1980-01-01"), gender: "FEMALE" } });
    const desk = who.frontdesk, nurse = who["nurse.priya"], G = "00614141999996";
    const make = (more: object) => db.operation.create({ data: { patientId: person.id, theatreId: two, procedure: "Repair of inguinal hernia", side: "LEFT", anaesthesia: "SPINAL", surgeonId: fourth.id, surgeonName: fourth.name, start: at(7, -2), minutes: 60, bookedById: nurse.id, bookedByName: "test", ...more } });
    const begun = { signInAt: new Date(), signInByName: "test", timeOutAt: new Date(), timeOutByName: "test" }, signedOut = { status: "DONE", signOutAt: new Date(), signOutByName: "test" };
    const sign = (operationId: string, technique: string, signedAt: Date | null = new Date()) => db.anaestheticRecord.create({ data: { operationId, patientId: person.id, technique, authorId: fourth.id, authorName: fourth.name, signedAt } });
    for (const [code, name, price] of [["OT", "Operation", "15000"], ["ANAES", "Anaesthesia", "4000"], ["ANAES-LOCAL", "Local anaesthesia", "800"]]) await billing.savePrice(who.admin, { code, name, category: "PROCEDURE", price });
    const o = await make({ status: "IN_THEATRE", ...begun });
    await make({ start: at(7, 20) }); // booked, still to come
    await make({ status: "CANCELLED", start: at(9, -3), ...begun, timeOutAt: null, timeOutByName: null, cancelledAt: new Date(), cancelledByName: "test", cancelReason: "Pressure fell after induction" });
    const implant = (lot: string, more: object = {}) => theatre.recordImplant(nurse, o.id, { description: "Cortical screw", manufacturer: "Plateco", lot, serial: `S-${lot}`, ...more });
    await implant("BL-1", { description: "Locking plate", deviceId: G });
    await implant("BL-2");
    await implant("BL-3", { description: "Washer" });
    const [plate, screw, washer] = await db.operationImplant.findMany({ where: { operationId: o.id }, orderBy: { lot: "asc" } });
    const inv = await billing.createInvoice(desk, person.id);
    const offered = async () => { const s = (await billing.getInvoice(desk, inv.id)).suggestions; return { ready: s.ready.filter((x) => /^(op|an|imp):/.test(x.sourceRef)), unpriced: s.unpriced.map((x) => x.description), held: s.held }; };
    expect(await offered(), "nothing is charged for an operation under way, still to come or called off").toEqual({ ready: [], unpriced: [], held: [] });
    for (const actor of [nurse, who["dr.rao"], who.admin]) await expect(billing.getInvoice(actor, inv.id)).rejects.toEqual(status(403));

    // signed out, the anaesthetic record not yet signed: the operation is offered, the anaesthesia waits for what was given
    await db.operation.update({ where: { id: o.id }, data: signedOut });
    let s = await offered();
    expect(s.ready.map((x) => [x.sourceRef, x.unitPaise, x.quantity, x.chargeCode])).toEqual([[`op:${o.id}`, 1_500_000, 1, "OT"]]);
    expect(s.ready[0].description).toMatch(/^Operation: Repair of inguinal hernia \(\d{4}-\d{2}-\d{2}\)$/);
    expect(s.held).toEqual([expect.stringMatching(/^Anaesthesia: spinal or epidural \(.*\): the anaesthetic record is not signed yet.*Ask the anaesthetist to sign/)]);
    expect(s.unpriced, "an implant has no price until the clinic sets one for its device identifier").toEqual(["Implant: Locking plate (Plateco)", "Implant: Cortical screw (Plateco)", "Implant: Washer (Plateco)"]);
    expect((await billing.getInvoice(desk, inv.id)).suggestions.unpriced.map((x) => x.wanted), "the price code that would price it").toEqual([`IMP-${G}`, undefined, undefined]);
    await expect(billing.addLine(desk, inv.id, {}, `an:${o.id}`), "what is held back cannot be added").rejects.toEqual(status(409));

    // the clinic prices this operation by name (a code longer than the old 30) and this product by its device identifier; a local was given instead
    await billing.savePrice(who.admin, { code: "OT-REPAIR-OF-INGUINAL-HERNIA", name: "Hernia repair", category: "PROCEDURE", price: "22000" });
    await billing.savePrice(who.admin, { code: "OT-LAPAROSCOPIC-REPAIR-OF-BILATERAL-INGUINAL-HERNIA", name: "Bilateral repair", category: "PROCEDURE", price: "40000" });
    await billing.savePrice(who.admin, { code: `IMP-${G}`, name: "Locking plate", category: "PROCEDURE", price: "9500" });
    const record = await sign(o.id, "LOCAL", null);
    expect((await offered()).held, "a draft record is not yet what was given").toHaveLength(1);
    await db.anaestheticRecord.update({ where: { id: record.id }, data: { signedAt: new Date() } });
    s = await offered();
    expect(s.ready.map((x) => [x.sourceRef, x.unitPaise, x.chargeCode])).toEqual([[`op:${o.id}`, 2_200_000, "OT-REPAIR-OF-INGUINAL-HERNIA"], [`an:${o.id}`, 80_000, "ANAES-LOCAL"], [`imp:${plate.id}`, 950_000, `IMP-${G}`]]);
    expect(s.ready[1].description).toMatch(/^Anaesthesia: local /);
    expect([s.unpriced, s.held]).toEqual([["Implant: Cortical screw (Plateco)", "Implant: Washer (Plateco)"], []]);

    // of a restricted record the desk learns that there was an operation, not which
    await db.patient.update({ where: { id: person.id }, data: { restricted: true } });
    try {
      s = await offered();
      expect(s.ready.map((x) => [x.description.replace(/ \(.*/, ""), x.unitPaise, x.chargeCode])).toEqual([["Operation", 2_200_000, "OT"], ["Anaesthesia", 80_000, "ANAES"], ["Implant", 950_000, "IMP"]]);
      expect(s.unpriced).toEqual(["Implant", "Implant"]);
      expect(JSON.stringify(await billing.getInvoice(desk, inv.id))).not.toMatch(/hernia|Locking|Plateco|local|0061414/i);
    } finally { await db.patient.update({ where: { id: person.id }, data: { restricted: false } }); }

    for (const x of s.ready) await billing.addLine(desk, inv.id, { price: "1" }, x.sourceRef); // a typed price does not replace the list's
    await expect(billing.addLine(desk, inv.id, {}, `op:${o.id}`), "the same operation is not billed twice").rejects.toEqual(status(409));
    // an implant with no price: the desk types the price, what it is comes from the record, and it is billed once
    await expect(billing.addLine(desk, inv.id, {}, `imp:${screw.id}`)).rejects.toThrow(/Type the price/);
    await billing.addLine(desk, inv.id, { price: "350" }, `imp:${screw.id}`);
    await expect(billing.addLine(desk, inv.id, { price: "350" }, `imp:${screw.id}`)).rejects.toEqual(status(409));
    const drafted = await billing.getInvoice(desk, inv.id);
    expect(drafted.totalPaise).toBe(2_200_000 + 80_000 + 950_000 + 35_000);
    expect(drafted.lines.find((l) => l.sourceRef === `imp:${screw.id}`)).toMatchObject({ description: "Implant: Cortical screw (Plateco)", quantity: 1, unitPaise: 35_000 });
    expect(await offered()).toEqual({ ready: [], unpriced: ["Implant: Washer (Plateco)"], held: [] });
    const other = await billing.createInvoice(desk, person.id);
    await expect(billing.addLine(desk, other.id, {}, `an:${o.id}`), "nor on another bill").rejects.toEqual(status(409));

    // no anaesthesia, planned or signed as given: no anaesthesia line, and nothing waits; an implant withdrawn before billing is not offered
    const minor = await make({ ...begun, ...signedOut, anaesthesia: "NONE", procedure: "Removal of a skin lesion", start: at(9, -1) });
    const awake = await make({ ...begun, ...signedOut, anaesthesia: "GENERAL", procedure: "Change of dressing", start: at(11, -1) });
    await sign(awake.id, "NONE");
    await theatre.voidImplant(nurse, washer.id, { reason: "Recorded on the wrong patient" });
    s = await offered();
    expect([s.ready.map((x) => x.sourceRef).sort(), s.unpriced, s.held]).toEqual([[`op:${awake.id}`, `op:${minor.id}`].sort(), [], []]);

    // an implant withdrawn after it was put on a bill: the desk is told, the draft cannot be issued with it,
    // and the same implant recorded again with the right lot is not offered while the withdrawn one is on the bill
    expect((await billing.getInvoice(desk, inv.id)).withdrawn).toEqual([]);
    await theatre.voidImplant(nurse, plate.id, { reason: "Lot mistyped" });
    await implant("BL-1A", { description: "Locking plate", deviceId: G });
    const flagged = await billing.getInvoice(desk, inv.id);
    expect(flagged.withdrawn).toEqual(["Implant: Locking plate (Plateco)"]);
    expect(flagged.suggestions.ready.filter((x) => x.sourceRef.startsWith("imp:")), "not charged a second time").toEqual([]);
    expect(flagged.suggestions.held).toEqual([expect.stringMatching(/^Implant: Locking plate \(Plateco\): an implant of this operation was withdrawn and is still on the draft INV-\d{6}\. Remove that line/)]);
    await expect(billing.issueInvoice(desk, inv.id)).rejects.toThrow(/withdrawn from the operation's record/);
    await billing.removeLine(desk, flagged.lines.find((l) => l.sourceRef === `imp:${plate.id}`)!.id);
    expect((await offered()).ready.map((x) => [x.unitPaise, x.chargeCode]), "the wrong line is off the bill: the corrected implant is offered").toContainEqual([950_000, `IMP-${G}`]);
    await billing.issueInvoice(desk, inv.id);
    let issued = await billing.getInvoice(desk, inv.id);
    expect([issued.status, issued.totalPaise, issued.withdrawn]).toEqual(["ISSUED", 2_200_000 + 80_000 + 35_000, []]);
    expect((await billing.ownInvoices({ id: "x", name: "Bina", role: "PATIENT", patientId: person.id }))[0].lines.map((l) => l.description.replace(/ \(.*/, ""))).toEqual(["Operation: Repair of inguinal hernia", "Anaesthesia: local", "Implant: Cortical screw"]);
    // withdrawn after the bill was issued: flagged there for a credit note
    await theatre.voidImplant(nurse, screw.id, { reason: "Not placed: opened and discarded" });
    issued = await billing.getInvoice(desk, inv.id);
    expect(issued.withdrawn).toEqual(["Implant: Cortical screw (Plateco)"]);
    // on an issued bill the line stays: the operation's other implants are named with that bill's number and what to do
    expect((await billing.getInvoice(desk, other.id)).suggestions.held).toEqual([expect.stringMatching(new RegExp(`^Implant: Locking plate \\(Plateco\\): an implant of this operation was withdrawn after it was billed on INV-0*${issued.seq}\\. Give a credit note`))]);
    expect((await db.auditEvent.findMany({ where: { action: "billing.line.add", resourceId: inv.id } })).map((e) => e.outcomeDescription).filter((d) => d?.includes("typed")), "the trail says which price the desk typed").toEqual(["₹350.00 (price typed)"]);
  });

  it("offers nothing older than six months", async () => {
    const person = await db.patient.create({ data: { mrn: "SHTHEATRE42", firstName: "Chitra", lastName: "Theatretest", dateOfBirth: new Date("1980-01-01"), gender: "FEMALE" } });
    await db.operation.create({ data: { patientId: person.id, theatreId: two, procedure: "Repair of inguinal hernia", side: "LEFT", anaesthesia: "LOCAL", surgeonId: fourth.id, surgeonName: fourth.name, start: at(7, -200), minutes: 60, bookedById: who["nurse.priya"].id, bookedByName: "test", status: "DONE", signInAt: at(7, -200), timeOutAt: at(7, -200), signOutAt: at(8, -200) } });
    const recent = await db.operation.create({ data: { patientId: person.id, theatreId: two, procedure: "Removal of sutures", side: "NONE", anaesthesia: "LOCAL", surgeonId: fourth.id, surgeonName: fourth.name, start: at(7, -100), minutes: 30, bookedById: who["nurse.priya"].id, bookedByName: "test", status: "DONE", signInAt: at(7, -100), timeOutAt: at(7, -100), signOutAt: at(8, -100) } });
    for (const [code, price] of [["OT", "15000"], ["ANAES-LOCAL", "800"]]) await billing.savePrice(who.admin, { code, name: code, category: "PROCEDURE", price });
    const inv = await billing.createInvoice(who.frontdesk, person.id);
    expect((await billing.getInvoice(who.frontdesk, inv.id)).suggestions.ready.map((x) => [x.sourceRef, x.chargeCode])).toEqual([[`op:${recent.id}`, "OT"], [`an:${recent.id}`, "ANAES-LOCAL"]]);
    // a local planned, and an anaesthetist has begun a record: what was given waits for the signature
    await db.anaestheticRecord.create({ data: { operationId: recent.id, patientId: person.id, technique: "GENERAL", authorId: fourth.id, authorName: fourth.name } });
    const waiting = (await billing.getInvoice(who.frontdesk, inv.id)).suggestions;
    expect([waiting.ready.map((x) => x.sourceRef), waiting.held.length]).toEqual([[`op:${recent.id}`], 1]);
    expect((await billing.unbilledPatients(who.frontdesk)).patients.find((r) => r.patient.id === person.id), "the list of who is not yet billed counts what waits apart, and leaves it out of the amount").toMatchObject({ count: 2, paise: 1_500_000, waiting: 1 });
    await expect(billing.waiveService(who.frontdesk, inv.id, `an:${recent.id}`, { reason: "Held back, so not to be marked" }), "a service that is not offered yet cannot be marked as not to be billed").rejects.toEqual(status(409));
    // a ward stay or a medicine with no price is typed per unit: the amount is the typed price times the record's quantity
    await expect(billing.addLine(who.frontdesk, inv.id, { price: "0" }, `an:${recent.id}`)).rejects.toThrow();
    await expect(billing.addLine(who.frontdesk, inv.id, { description: "Too much", price: "9999999", quantity: 999 })).rejects.toThrow(/too large/);
  });
});

describe("the list of coming operations whose patient still needs how to prepare", () => {
  it("names what is missing for each, drops one that is ready, and shows the front desk only what it may hand over", async () => {
    const mk = (n: number, firstName: string) => db.patient.create({ data: { mrn: `SHTHEATRE${n}`, firstName, lastName: "Worklist", dateOfBirth: new Date("1975-01-01"), gender: "FEMALE" } });
    const plain = await mk(71, "Pia"), online = await mk(72, "Ona"), sealed = await mk(73, "Sia"), far = await mk(74, "Fay");
    const account = await db.user.create({ data: { email: "ona.worklist@test.invalid", name: "Ona Worklist", role: "PATIENT", password: "x", patientId: online.id } });
    const signIn = (data: { isActive?: boolean; lastLoginAt?: Date; mustChangePassword?: boolean }) => db.user.update({ where: { id: account.id }, data });
    const nurse = who["nurse.priya"], desk = who.frontdesk;
    const book = (p: { id: string }, hour: number, days = 4) => theatre.bookOperation(nurse, p.id, { ...hernia(), surgeonId: fourth.id, start: local(at(hour, days)) });
    const a1 = await book(plain, 13), a2 = await book(online, 15), a3 = await book(sealed, 17), a4 = await book(far, 13, 15);
    const mine = new Set([a1.id, a2.id, a3.id, a4.id]);
    const list = async (actor: Actor) => (await theatre.preparationWorklist(actor)).rows.filter((r) => mine.has(r.id));
    const row = (id: string) => db.operation.findUniqueOrThrow({ where: { id }, select: { preparationAt: true, start: true, theatreId: true } });
    const of = (r: { preparationAt: Date | null; start: Date; theatreId: string }) => ({ seen: r.preparationAt?.toISOString() ?? "", planned: `${r.start.toISOString()} ${r.theatreId}` });
    const write = async (id: string, preparation: string) => theatre.setPreparation(nurse, id, { preparation, ...of(await row(id)) });
    // nothing written: the team sees the three of the coming fortnight, the soonest first, and not the one after it; the desk, which hands over words, sees none
    expect((await list(nurse)).map((r) => [r.id, r.needs])).toEqual([[a1.id, ["NONE"]], [a2.id, ["NONE"]], [a3.id, ["NONE"]]]);
    expect(await list(desk)).toEqual([]);
    for (const actor of [who.admin, who["asha.verma"]]) await expect(theatre.preparationWorklist(actor), actor.role).rejects.toEqual(status(403));
    for (const [id, words] of [[a1.id, "Nothing to eat after midnight."], [a2.id, "Come at 7:00."], [a3.id, "Come at 8:00."]]) await write(id, words);
    // an account never signed in to has shown the patient nothing; nor has one signed in to before the words were written, one still on its temporary password, or one that is closed
    expect((await list(nurse)).map((r) => r.id)).toEqual([a1.id, a2.id, a3.id]);
    await signIn({ lastLoginAt: new Date(Date.now() - 24 * HOUR) });
    expect((await list(nurse)).map((r) => r.id), "signed in yesterday, written today").toEqual([a1.id, a2.id, a3.id]);
    await signIn({ lastLoginAt: new Date() });
    expect((await list(nurse)).find((r) => r.id === a2.id)?.needs, "shown by the portal, which is not read").toEqual(["UNCONFIRMED"]);
    for (const off of [{ mustChangePassword: true }, { isActive: false }]) {
      await signIn(off);
      expect((await list(nurse)).find((r) => r.id === a2.id)?.needs, JSON.stringify(off)).toEqual(["NOT_GIVEN"]);
      await signIn({ mustChangePassword: false, isActive: true });
    }
    // the patient says on the portal that she has read them: of the words she was shown, of her own operation, and nobody says it for her
    const ona: Actor = { id: account.id, name: account.name, role: "PATIENT", patientId: online.id };
    const shown = async (id: string) => ({ seen: (await row(id)).preparationAt!.toISOString() });
    const said = (actor: Actor, id: string, how: string, seen: string) => theatre.recordPreparationSaid(actor, id, { how, seen });
    const mark = async (id: string) => { const o = await db.operation.findUniqueOrThrow({ where: { id } }); return { at: o.preparationReadAt, by: o.preparationReadByName, id: o.preparationReadById, token: String(o.preparationReadAt?.getTime()) }; };
    const onDesk = async (actor: Actor) => (await theatre.papersOf(actor, plain.id)).rows.find((r) => r.id === a1.id);
    await expect(theatre.confirmPreparationRead(ona, a1.id, await shown(a1.id)), "another patient's").rejects.toEqual(status(404));
    await expect(theatre.confirmPreparationRead(ona, "no-such-operation", await shown(a1.id)), "and an unknown one answers the same").rejects.toEqual(status(404));
    await expect(theatre.confirmPreparationRead(nurse, a2.id, await shown(a2.id)), "staff").rejects.toEqual(status(403));
    await expect(theatre.confirmPreparationRead(ona, a2.id, { seen: new Date(0).toISOString() }), "words she was not shown").rejects.toEqual(status(409));
    expect((await list(nurse)).find((r) => r.id === a2.id)?.needs).toEqual(["UNCONFIRMED"]);
    await theatre.confirmPreparationRead(ona, a2.id, await shown(a2.id));
    await theatre.confirmPreparationRead(ona, a2.id, await shown(a2.id)); // said twice is said once
    expect(await db.auditEvent.count({ where: { action: "portal.preparation.read", patientId: online.id } })).toBe(1);
    expect((await list(nurse)).map((r) => r.id)).toEqual([a1.id, a3.id]);
    expect((await theatre.ownComingOperations(ona)).find((o) => o.id === a2.id)?.preparationReadAt).toBeInstanceOf(Date);
    expect((await theatre.operationsOf(nurse, online.id)).find((o) => o.id === a2.id)?.preparationReadAt, "the team sees it on the chart").toBeInstanceOf(Date);
    // the words are saved again: what she read is not these, and she has not been shown them yet
    await write(a2.id, "Come at 7:30.");
    expect((await theatre.ownComingOperations(ona)).find((o) => o.id === a2.id)?.preparationReadAt).toBeNull();
    expect((await list(nurse)).find((r) => r.id === a2.id)?.needs).toEqual(["NOT_GIVEN"]);
    // staff record her word instead: her portal says the clinic recorded it, not that she pressed it, and not who
    await said(nurse, a2.id, "said", (await shown(a2.id)).seen);
    expect((await theatre.ownComingOperations(ona)).find((o) => o.id === a2.id)).toMatchObject({ preparationReadAt: expect.any(Date), preparationReadByStaff: true });
    expect(JSON.stringify(await theatre.ownComingOperations(ona))).not.toContain(nurse.name);
    await said(nurse, a2.id, "mistake", (await mark(a2.id)).token);
    await signIn({ lastLoginAt: new Date() });
    await theatre.confirmPreparationRead(ona, a2.id, await shown(a2.id));
    expect((await theatre.ownComingOperations(ona)).find((o) => o.id === a2.id)).toMatchObject({ preparationReadByStaff: false });
    expect((await list(nurse)).map((r) => r.id)).toEqual([a1.id, a3.id]);
    // a change of length alone is not a new plan for the patient: what she said stands
    await theatre.moveOperation(nurse, a2.id, { theatreId: one, start: local(at(15, 4)), minutes: "90" });
    expect((await db.operation.findUniqueOrThrow({ where: { id: a2.id } })).preparationReadAt).toBeInstanceOf(Date);
    expect((await list(nurse)).map((r) => r.id)).toEqual([a1.id, a3.id]);
    // a telephone call about preparing: recorded where there is something to tell and the patient may be rung; never a message
    const sinceOf = async (id: string) => standingSince(await db.operation.findUniqueOrThrow({ where: { id }, select: { preparationAt: true, preparationUnsetAt: true } }))?.toISOString() ?? "";
    const rang = async (actor: Actor, id: string, outcome = "NO_ANSWER", note?: string, seen?: string) => theatre.recordPreparationCall(actor, id, { outcome, note, seen: seen ?? (await sinceOf(id)) });
    const rowOf = async (actor: Actor, id: string) => (await list(actor)).find((r) => r.id === id);
    expect(await rowOf(desk, a1.id)).toMatchObject({ call: { phone: null, allowed: false, noCalls: false }, calls: [] });
    await expect(rang(nurse, a1.id), "no number on the record").rejects.toThrow(/no telephone number/);
    await db.patientTelecom.create({ data: { patientId: plain.id, value: "+91 98765 43210", isPrimary: true } });
    for (const actor of [who.admin, ona]) await expect(rang(actor, a1.id), actor.role).rejects.toEqual(status(403));
    await expect(rang(nurse, a1.id, "SMS"), "a call only: no message about an operation was agreed to").rejects.toBeInstanceOf(ZodError);
    for (const actor of [nurse, desk]) await expect(rang(actor, a4.id), "no instructions yet: nothing to tell").rejects.toThrow(/nothing to tell/);
    await db.patient.update({ where: { id: plain.id }, data: { noReminders: true } });
    await expect(rang(desk, a1.id), "asked not to be telephoned").rejects.toThrow(/asked not to be telephoned/);
    expect(await rowOf(desk, a1.id)).toMatchObject({ call: { allowed: false, noCalls: true } });
    await db.patient.update({ where: { id: plain.id }, data: { noReminders: false } });
    const pause = () => new Promise((done) => setTimeout(done, 5));
    await rang(desk, a1.id, "NO_ANSWER"); await pause();
    await rang(nurse, a1.id, "REACHED"); await pause();
    await rang(desk, a1.id, "MESSAGE_LEFT", "rang twice"); await pause();
    await rang(nurse, a1.id, "NO_ANSWER");
    const told = (await rowOf(desk, a1.id))!;
    expect(told.call).toEqual({ phone: "+91 98765 43210", allowed: true, noCalls: false });
    expect(told.since, "what the form sends back").toBe(await sinceOf(a1.id));
    // the patient's page keeps the calls in view, for the desk and for the team, the newest first
    const pageOf = async (actor: Actor) => (await theatre.papersOf(actor, plain.id)).rows.find((r) => r.id === a1.id)?.calls.map((c) => `${c.outcome}${c.note ? ` ${c.note}` : ""} ${c.byName}${c.earlier ? " earlier" : ""}`);
    const chartOf = async () => (await theatre.operationsOf(nurse, plain.id)).find((o) => o.id === a1.id)?.calls.map((c) => `${c.outcome}${c.earlier ? " earlier" : ""}`);
    expect(await pageOf(desk)).toEqual([`NO_ANSWER ${nurse.name}`, `MESSAGE_LEFT rang twice ${desk.name}`, `REACHED ${nurse.name}`, `NO_ANSWER ${desk.name}`]);
    expect(await chartOf()).toEqual(["NO_ANSWER", "MESSAGE_LEFT", "REACHED", "NO_ANSWER"]);
    await expect(rang(desk, a1.id, "REACHED", undefined, new Date(0).toISOString()), "from a page that showed other words").rejects.toThrow(/changed after this page was loaded/);
    expect(told.calls, "the last three, the newest first").toEqual([{ outcome: "NO_ANSWER", note: null, byName: nurse.name, at: expect.any(Date) }, { outcome: "MESSAGE_LEFT", note: "rang twice", byName: desk.name, at: expect.any(Date) }, { outcome: "REACHED", note: null, byName: nurse.name, at: expect.any(Date) }]);
    expect((await db.auditEvent.findMany({ where: { action: "theatre.preparation.call", patientId: plain.id }, orderBy: { seq: "asc" } })).map((e) => e.outcomeDescription), "the outcome only: the note stays on the list").toEqual(["no answer", "reached", "message left", "no answer"]);
    // by phone or in person: staff record that the patient said they have the instructions as the page showed them, and who recorded it
    for (const actor of [who.admin, ona]) await expect(said(actor, a1.id, "said", (await shown(a1.id)).seen), actor.role).rejects.toEqual(status(403));
    await expect(said(desk, a1.id, "said", new Date(0).toISOString()), "words the page did not show").rejects.toEqual(status(409));
    expect(await onDesk(desk), "the desk's own page offers it").toMatchObject({ sayable: true, said: null, seen: (await shown(a1.id)).seen });
    // but not for a patient recorded as having died, whose word the server would refuse
    await db.patient.update({ where: { id: plain.id }, data: { deceasedBoolean: true } });
    expect(await onDesk(desk)).toMatchObject({ sayable: false });
    await db.patient.update({ where: { id: plain.id }, data: { deceasedBoolean: false } });
    await said(desk, a1.id, "said", (await shown(a1.id)).seen);
    expect(await mark(a1.id)).toMatchObject({ at: expect.any(Date), by: desk.name, id: desk.id });
    // the desk's own page shows the record, and that it is this person's own; a colleague reads whose it is
    expect(await onDesk(desk)).toMatchObject({ sayable: false, said: { at: expect.any(Date), byName: desk.name, mine: true } });
    expect(await onDesk(nurse)).toMatchObject({ said: { byName: desk.name, mine: false } });
    await expect(rang(nurse, a1.id), "she has them: nothing more to tell").rejects.toThrow(/nothing to tell/);
    expect(await rowOf(desk, a1.id), "off the list").toBeUndefined();
    expect((await pageOf(desk))?.length, "and the calls are still on her page").toBe(4);
    expect((await list(nurse)).map((r) => r.id)).toEqual([a3.id]);
    expect((await theatre.operationsOf(nurse, plain.id)).find((o) => o.id === a1.id)).toMatchObject({ preparationReadByName: desk.name });
    await expect(said(nurse, a1.id, "said", (await shown(a1.id)).seen), "recorded already").rejects.toEqual(status(409));
    // recorded by mistake: taken back once, of the record the page showed; what the patient pressed herself is not staff's to take back
    const recorded = (await mark(a1.id)).token;
    await expect(said(nurse, a1.id, "mistake", "0"), "not the record the page showed").rejects.toEqual(status(409));
    await expect(said(nurse, a1.id, "mistake", "abc")).rejects.toEqual(status(409));
    await expect(said(nurse, a1.id, "undo", recorded), "an answer the form does not have").rejects.toBeInstanceOf(ZodError);
    // the front desk takes back what it recorded itself, once; not what a colleague recorded, nor the patient's own press
    await expect(said(desk, a1.id, "mistake", "0"), "not the record its page showed").rejects.toEqual(status(409));
    await expect(said({ ...desk, id: who.admin.id }, a1.id, "mistake", recorded), "another account at the desk").rejects.toEqual(status(409));
    await said(desk, a1.id, "mistake", recorded);
    await expect(said(desk, a1.id, "mistake", recorded), "a second press").rejects.toEqual(status(409));
    expect(await mark(a1.id)).toMatchObject({ at: null, by: null, id: null });
    expect(await onDesk(desk)).toMatchObject({ sayable: true, said: null });
    // a record made before the account was stored is nobody's own: only the theatre team takes it back
    await said(desk, a1.id, "said", (await shown(a1.id)).seen);
    await db.operation.update({ where: { id: a1.id }, data: { preparationReadById: null } });
    const unowned = (await mark(a1.id)).token;
    expect(await onDesk(desk)).toMatchObject({ said: { byName: desk.name, mine: false } });
    await expect(said(desk, a1.id, "mistake", unowned)).rejects.toThrow(/nothing here that you recorded yourself/);
    await said(nurse, a1.id, "mistake", unowned);
    await said(nurse, a1.id, "said", (await shown(a1.id)).seen);
    const byNurse = (await mark(a1.id)).token;
    expect(await onDesk(desk)).toMatchObject({ said: { byName: nurse.name, mine: false } });
    await expect(said(desk, a1.id, "mistake", byNurse), "a colleague's record").rejects.toEqual(status(409));
    await expect(said(desk, a2.id, "mistake", (await mark(a2.id)).token), "the patient's own press").rejects.toEqual(status(409));
    expect(await mark(a1.id)).toMatchObject({ by: nurse.name, id: nurse.id });
    await expect(said(nurse, a2.id, "mistake", (await mark(a2.id)).token), "the patient's own press").rejects.toEqual(status(409));
    expect((await mark(a2.id)).at).toBeInstanceOf(Date);
    await said(nurse, a1.id, "mistake", byNurse);
    await expect(said(nurse, a1.id, "mistake", byNurse), "a second press").rejects.toEqual(status(409));
    expect(await mark(a1.id)).toMatchObject({ at: null, by: null });
    expect((await list(nurse)).map((r) => r.id)).toEqual([a1.id, a3.id]);
    // recorded again, and then the words are saved again: it was said of the words before
    await said(nurse, a1.id, "said", (await shown(a1.id)).seen);
    await write(a1.id, "Nothing to eat or drink after midnight.");
    expect(await mark(a1.id)).toMatchObject({ at: null, by: null });
    expect((await rowOf(nurse, a1.id))?.calls, "a call about the words before says nothing of these").toEqual([]);
    expect(await db.preparationCall.count({ where: { operationId: a1.id } }), "but it is kept").toBe(4);
    expect(await chartOf(), "and her page marks each as made before the instructions last changed").toEqual(["NO_ANSWER earlier", "MESSAGE_LEFT earlier", "REACHED earlier", "NO_ANSWER earlier"]);
    expect((await pageOf(desk))?.filter((c) => c.endsWith(" earlier")).length, "all four, each marked").toBe(4);
    expect((await list(nurse)).map((r) => r.id)).toEqual([a1.id, a3.id]);
    expect((await db.auditEvent.findMany({ where: { action: "theatre.preparation.said", patientId: plain.id }, orderBy: { seq: "asc" } })).map((e) => e.outcomeDescription)).toEqual(["the patient said they have the instructions", "taken back", "the patient said they have the instructions", "taken back", "the patient said they have the instructions", "taken back", "the patient said they have the instructions"]);
    // written: a patient who has signed in to the portal is reached; one without is not until a sheet is handed over
    expect((await list(nurse)).map((r) => [r.id, r.needs, r.printable, r.procedure])).toEqual([[a1.id, ["NOT_GIVEN"], true, "Repair of inguinal hernia"], [a3.id, ["NOT_GIVEN"], true, "Repair of inguinal hernia"]]);
    // the desk is told who, when, where and what is missing: not the operation or the words
    const views = () => db.auditEvent.count({ where: { action: "theatre.preparation.worklist", userId: desk.id } }), before = await views();
    const forDesk = await list(desk);
    expect(forDesk).toEqual([a1, a3].map((o) => ({ id: o.id, patientId: expect.any(String), patient: { firstName: expect.any(String), lastName: "Worklist", mrn: expect.any(String) }, start: expect.any(Date), theatre: expect.any(String), procedure: null, needs: ["NOT_GIVEN"], printable: true, seen: expect.any(String), since: expect.any(String), call: { phone: o.id === a1.id ? "+91 98765 43210" : null, allowed: o.id === a1.id, noCalls: false }, calls: [], closed: false })));
    expect(JSON.stringify(forDesk)).not.toMatch(/hernia|midnight|Come at/i);
    expect(await views() - before, "each view of the list leaves one audit entry").toBe(1);
    // care-team access on: a nurse outside the team is told who, when and that something is missing, not what; the desk's list is as before
    const setting = env() as { CARE_TEAM_ACCESS: boolean }, was = setting.CARE_TEAM_ACCESS;
    setting.CARE_TEAM_ACCESS = true;
    try {
      expect((await list(nurse)).map((r) => [r.id, r.closed, r.procedure, r.needs, r.printable])).toEqual([a1, a3].map((o) => [o.id, true, NOT_SHOWN, [], false]));
      expect((await list(desk)).map((r) => [r.id, r.closed, r.needs])).toEqual([a1, a3].map((o) => [o.id, false, ["NOT_GIVEN"]]));
      await expect(said(nurse, a1.id, "said", (await shown(a1.id)).seen), "a nurse outside the team gives a reason first").rejects.toEqual(status(423));
      await expect(rang(nurse, a1.id), "nor rings without one").rejects.toEqual(status(423));
      expect(await rowOf(nurse, a1.id), "and her row gives no number").toMatchObject({ closed: true, call: null, calls: [], since: "" });
    } finally { setting.CARE_TEAM_ACCESS = was; }
    // a restricted record: not on the desk's list at all; a nurse who has not opened it sees that something is missing, and what it is once she gives a reason
    const total = (await theatre.preparationWorklist(desk)).rows.length;
    await db.patient.update({ where: { id: sealed.id }, data: { restricted: true } });
    expect((await list(desk)).map((r) => r.id)).toEqual([a1.id]);
    await expect(said(desk, a3.id, "said", (await shown(a3.id)).seen), "the desk cannot open a restricted record").rejects.toEqual(status(423));
    await expect(said(desk, a3.id, "mistake", "1"), "nor take anything back there").rejects.toEqual(status(423));
    await expect(rang(desk, a3.id), "nor record a call").rejects.toEqual(status(423));
    expect((await list(nurse)).map((r) => [r.id, r.closed, r.procedure, r.needs, r.printable])).toEqual([[a1.id, false, "Repair of inguinal hernia", ["NOT_GIVEN"], true], [a3.id, true, NOT_SHOWN, [], false]]);
    await db.auditEvent.findFirstOrThrow({ where: { action: "theatre.preparation.worklist", userId: desk.id, outcomeDescription: `${total - 1} listed` } }); // nor is it in the count the trail keeps
    await breakGlass(nurse, sealed.id, { reason: "Preparing her for theatre" });
    expect((await list(nurse)).find((r) => r.id === a3.id)).toMatchObject({ closed: false, needs: ["NOT_GIVEN"], printable: true });
    await db.chartAccessGrant.deleteMany({ where: { userId: nurse.id, patientId: sealed.id } });
    // opened is not handed over; once someone says the patient has the sheet, nothing more is missing
    await theatre.preparationSheet(desk, a1.id);
    expect((await list(desk)).map((r) => r.needs)).toEqual([["NOT_GIVEN"]]);
    await theatre.settlePaper(desk, a1.id, { how: "sheet", ...of(await row(a1.id)) });
    expect(await list(desk)).toEqual([]);
    // the words change after that: the paper is out of date, for the desk and the team alike
    await write(a1.id, "Nothing to eat after 6:00.");
    expect((await list(desk)).map((r) => [r.id, r.needs])).toEqual([[a1.id, ["PAPER"]]]);
    expect((await list(nurse)).map((r) => [r.id, r.needs])).toEqual([[a1.id, ["PAPER"]], [a3.id, []]]);
    // moved: the words were written for another time, portal or not, and there is no sheet to print until they are checked
    await theatre.moveOperation(nurse, a2.id, { theatreId: one, start: local(at(16, 4)), minutes: "60" });
    expect((await list(nurse)).find((r) => r.id === a2.id)).toMatchObject({ needs: ["STALE"], printable: false });
    expect((await db.operation.findUniqueOrThrow({ where: { id: a2.id } })).preparationReadAt, "read for the plan before the move, also if it is moved back").toBeNull();
    await expect(theatre.confirmPreparationRead(ona, a2.id, await shown(a2.id)), "words for another time cannot be confirmed").rejects.toEqual(status(409));
    // recorded as having died: nobody is chased, before anyone confirms
    await db.patient.update({ where: { id: plain.id }, data: { deceasedBoolean: true } });
    expect((await list(desk)).map((r) => r.id), "the moved one has words, so the desk sees it too").toEqual([a2.id]);
    await expect(said(desk, a1.id, "said", (await shown(a1.id)).seen), "nor is her word recorded").rejects.toEqual(status(409));
    await expect(rang(desk, a1.id), "nor a call").rejects.toThrow(/has died/);
    expect((await mark(a1.id)).at).toBeNull();
    // called off: gone from this list
    await theatre.cancelOperation(nurse, a2.id, { reason: "Patient unwell" });
    await expect(said(nurse, a2.id, "said", (await shown(a2.id)).seen), "called off").rejects.toEqual(status(409));
    await expect(rang(nurse, a2.id), "called off").rejects.toThrow(/no longer to come/);
    expect((await list(nurse)).map((r) => [r.id, r.closed])).toEqual([[a3.id, true]]);
    expect(await list(desk)).toEqual([]);
    // the fourteenth day is on the list and the fifteenth is not
    expect((await theatre.preparationWorklist(nurse)).rows.some((r) => r.id === a4.id)).toBe(false);
    await theatre.moveOperation(nurse, a4.id, { theatreId: one, start: local(at(13, 14)), minutes: "60" });
    expect((await list(nurse)).find((r) => r.id === a4.id)?.needs).toEqual(["NONE"]);
    // a sheet was opened and the words were then removed: the paper may be out there, a call about it is recorded, and it shows with no words to date it from
    const lone = await mk(75, "Lia"), a5 = await book(lone, 11, 5);
    mine.add(a5.id);
    await db.patientTelecom.create({ data: { patientId: lone.id, value: "040 2345 6789", isPrimary: true } });
    await write(a5.id, "Come at 7:00.");
    await theatre.preparationSheet(nurse, a5.id);
    await rang(nurse, a5.id, "REACHED");
    expect((await rowOf(desk, a5.id))?.calls.map((c) => c.outcome)).toEqual(["REACHED"]);
    await write(a5.id, "");
    expect(await rowOf(nurse, a5.id), "she was told of words that no longer stand: not shown, or nobody would ring about the paper").toMatchObject({ needs: ["NONE", "PAPER"], calls: [] });
    await rang(nurse, a5.id, "NO_ANSWER");
    expect((await rowOf(desk, a5.id))?.calls.map((c) => c.outcome), "or a colleague would ring again").toEqual(["NO_ANSWER"]);
    // moved to another time: a call from before the move says nothing of the new plan
    await theatre.moveOperation(nurse, a5.id, { theatreId: one, start: local(at(12, 5)), minutes: "60" });
    expect((await rowOf(nurse, a5.id))?.calls).toEqual([]);
    // and with words standing: written again, rung, then moved again: the later of the two stamps counts
    await write(a5.id, "Come at 8:00.");
    await rang(nurse, a5.id, "REACHED");
    expect((await rowOf(nurse, a5.id))?.calls.map((c) => c.outcome)).toEqual(["REACHED"]);
    await theatre.moveOperation(nurse, a5.id, { theatreId: one, start: local(at(14, 5)), minutes: "60" });
    expect((await rowOf(nurse, a5.id))?.calls).toEqual([]);
    expect(await db.preparationCall.count({ where: { operationId: a5.id } }), "all of them are kept").toBe(3);
    // the upgrade: words removed with a sheet out before the stamp existed count from when that sheet was opened
    const opened = new Date(Date.now() - 3_600_000);
    await db.operation.update({ where: { id: a5.id }, data: { preparation: null, preparationAt: null, preparationUnsetAt: null, preparationPrintedAt: opened } });
    await db.$executeRawUnsafe(readFileSync("prisma/migrations/20270214090000_operation_preparation_unset_backfill/migration.sql", "utf8").split("-- Backfill")[1].replace(/^.*\n/, ""));
    expect((await db.operation.findUniqueOrThrow({ where: { id: a5.id } })).preparationUnsetAt).toEqual(opened);
    expect((await db.operation.findUniqueOrThrow({ where: { id: a1.id } })).preparationUnsetAt, "one with words standing is left alone").toBeNull();
    // booked for a day that has passed and never started: nothing is recorded about preparing for it
    await write(a4.id, "Come at 9:00.");
    const yesterday = at(13, -1);
    await db.operation.update({ where: { id: a4.id }, data: { start: yesterday, preparationFor: yesterday } });
    await expect(said(nurse, a4.id, "said", (await shown(a4.id)).seen)).rejects.toThrow(/a day that has passed/);
    await expect(rang(nurse, a4.id)).rejects.toThrow(/no longer to come/);
  });
});
