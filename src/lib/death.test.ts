import { describe, expect, it } from "vitest";
import { afterDeath, correctionInput, dayOf, deathInput, diedAtOf, impossible, whyNotDecide, whyNotRefuse } from "./death";

const born = new Date("1950-03-04"), now = new Date("2027-01-20T10:00:00");
const why = (date: string, time?: string, lastSeen?: Date) => impossible(diedAtOf(date, time), date, born, now, lastSeen);

describe("the date of death", () => {
  it("keeps a day alone as that calendar day, and a time as that instant", () => {
    expect(diedAtOf("2027-01-18")).toMatchObject({ timeKnown: false });
    expect(dayOf(diedAtOf("2027-01-18").diedAt)).toBe("2027-01-18");
    expect(diedAtOf("2027-01-18", "23:50")).toEqual({ diedAt: new Date("2027-01-18T23:50:00"), timeKnown: true });
  });
  it("accepts today, and earlier today by the clock", () => {
    expect(why("2027-01-20")).toBeNull(); // noon is later than 10:00, yet the day alone is not in the future
    expect(why("2027-01-20", "09:59")).toBeNull();
    expect(why("1950-03-04")).toBeNull(); // died on the day of birth
  });
  it("refuses a day that does not exist, the future, and a day before birth", () => {
    expect(why("2027-02-31")).toMatch(/does not exist/);
    expect(why("2027-13-01")).toMatch(/does not exist/);
    expect(why("2027-01-21")).toMatch(/future/);
    expect(why("2027-01-20", "10:01")).toMatch(/future/);
    expect(why("1950-03-03")).toMatch(/before the date of birth/);
  });
  it("refuses a day before a visit the patient attended, by day and not by the minute", () => {
    expect(why("2027-01-10", undefined, new Date("2027-01-12T09:00:00"))).toMatch(/attended a visit/);
    const admitted = (at: string) => impossible(diedAtOf("2027-01-10"), "2027-01-10", born, now, null, new Date(at));
    expect(admitted("2027-01-11T00:10:00")).toMatch(/admitted to a ward/);
    expect(admitted("2027-01-10T23:50:00"), "admitted on the day of death: the stay the patient died in").toBeNull();
    expect(why("2027-01-12", "08:00", new Date("2027-01-12T09:00:00"))).toBeNull(); // booked for 09:00, came early
    expect(why("2027-01-12", undefined, new Date("2027-01-12T09:00:00"))).toBeNull();
  });
});

describe("after the death", () => {
  it("is judged by the day when only the day is known, and to the minute when the time is", () => {
    const day = diedAtOf("2027-01-18"), timed = diedAtOf("2027-01-18", "10:00");
    expect(afterDeath(new Date("2027-01-18T23:30:00"), day.diedAt, day.timeKnown), "the evening of the day of death").toBe(false);
    expect(afterDeath(new Date("2027-01-19T00:05:00"), day.diedAt, day.timeKnown)).toBe(true);
    expect(afterDeath(new Date("2027-01-18T09:59:00"), timed.diedAt, timed.timeKnown)).toBe(false);
    expect(afterDeath(new Date("2027-01-18T10:01:00"), timed.diedAt, timed.timeKnown)).toBe(true);
  });
});

describe("what may be typed", () => {
  it("needs the right-patient box and who told the clinic", () => {
    const ok = { date: "2027-01-18", time: "", note: "Daughter, by telephone", checked: "yes" };
    expect(deathInput.parse(ok)).toMatchObject({ time: undefined });
    expect(deathInput.safeParse({ ...ok, checked: undefined }).success).toBe(false);
    expect(deathInput.safeParse({ ...ok, note: "x" }).success).toBe(false);
    expect(deathInput.safeParse({ ...ok, time: "25:00" }).success).toBe(false);
  });
  it("a correction says what is wrong; only a change of date needs a date", () => {
    expect(correctionInput.parse({ kind: "RETRACTION", date: "", time: "", note: "Wrong patient chosen" })).toEqual({ kind: "RETRACTION", note: "Wrong patient chosen" });
    expect(correctionInput.safeParse({ kind: "DATE_CHANGE", date: "", note: "Family gave the right day" }).success).toBe(false);
    expect(correctionInput.safeParse({ kind: "", note: "Wrong patient chosen" }).success).toBe(false);
  });
});

describe("the second person", () => {
  const desk = { requestedById: "kavya", requestedByClinical: false }, doctor = { requestedById: "rao", requestedByClinical: true };
  it("is never the person who recorded it", () => expect(whyNotDecide(doctor, { id: "rao", clinical: true })).toMatch(/different person/));
  it("is a physician or a nurse when the desk recorded it", () => {
    expect(whyNotDecide(desk, { id: "meena", clinical: false })).toMatch(/physician or a nurse/);
    expect(whyNotDecide(desk, { id: "priya", clinical: true })).toBeNull();
  });
  it("may be the desk when a physician or a nurse recorded it", () => expect(whyNotDecide(doctor, { id: "kavya", clinical: false })).toBeNull());
  it("the desk may confirm a death a physician recorded but not refuse it; a correction it may refuse", () => {
    expect(whyNotRefuse({ kind: "DEATH", requestedByClinical: true }, { clinical: false })).toMatch(/only a physician or a nurse/);
    expect(whyNotRefuse({ kind: "DEATH", requestedByClinical: true }, { clinical: true })).toBeNull();
    expect(whyNotRefuse({ kind: "DEATH", requestedByClinical: false }, { clinical: true })).toBeNull();
    expect(whyNotRefuse({ kind: "RETRACTION", requestedByClinical: true }, { clinical: false })).toBeNull();
  });
});
