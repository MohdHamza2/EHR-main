import { describe, expect, it } from "vitest";
import { refillsDue, type Supply } from "./recall";

const now = new Date("2027-03-01T06:00:00Z"), daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const rx = (start: Date, durationDays: number | null, over: Partial<Supply> = {}): Supply => ({ patientId: "p1", medicine: "Metformin 500 mg tablet", key: "metformin", durationDays, start, ...over });
const due = (...s: Supply[]) => [...refillsDue(s, now)].map(([id, r]) => [id, r.map((x) => `${x.medicine} ${x.runsOut.toISOString().slice(0, 10)}`)]);

describe("refillsDue", () => {
  it("lists a continuing medicine from a week before it runs out until ninety days after", () => {
    expect(due(rx(daysAgo(25), 30))).toEqual([["p1", ["Metformin 500 mg tablet 2027-03-06"]]]);
    expect(due(rx(daysAgo(22), 30)), "eight days left").toEqual([]);
    expect(due(rx(daysAgo(119), 30)), "ran out 89 days ago").toHaveLength(1);
    expect(due(rx(daysAgo(121), 30)), "ran out 91 days ago: taken as no longer in use").toEqual([]);
  });
  it("leaves out a short course and a prescription with no length", () => {
    expect(due(rx(daysAgo(7), 7), rx(daysAgo(40), null, { key: "amlodipine" }))).toEqual([]);
    expect(due(rx(daysAgo(27), 28))).toHaveLength(1);
  });
  it("a newer prescription for the same medicine replaces the older one", () => {
    expect(due(rx(daysAgo(60), 30), rx(daysAgo(2), 30, { medicine: "Metformin 1000 mg tablet" })), "renewed two days ago").toEqual([]);
    expect(due(rx(daysAgo(60), 30), rx(daysAgo(2), null)), "renewed with no length: not known").toEqual([]);
    expect(due(rx(daysAgo(29), 30), rx(daysAgo(200), 365)), "the older supply still lasts").toEqual([]);
  });
  it("includes the seventh day before and the ninetieth day after, to the millisecond", () => {
    const at = (ms: number) => rx(new Date(now.getTime() + ms - 30 * 86_400_000), 30); // a 30-day supply ending ms from now
    expect(due(at(7 * 86_400_000))).toHaveLength(1);
    expect(due(at(7 * 86_400_000 + 1))).toEqual([]);
    expect(due(at(-90 * 86_400_000))).toHaveLength(1);
    expect(due(at(-90 * 86_400_000 - 1))).toEqual([]);
  });
  it("a newer short course of the same medicine does not hide a continuing supply that is ending", () => {
    const pred = { key: "prednisolone", medicine: "Prednisolone 5 mg tablet" };
    expect(due(rx(daysAgo(88), 90, pred), rx(daysAgo(3), 5, { ...pred, medicine: "Prednisolone 30 mg tablet" }))).toEqual([["p1", ["Prednisolone 5 mg tablet 2027-03-03"]]]);
    expect(due(rx(daysAgo(3), 5, pred)), "a short course alone").toEqual([]);
  });
  it("keeps patients and medicines apart", () => {
    expect(due(rx(daysAgo(30), 30), rx(daysAgo(30), 30, { key: "telmisartan", medicine: "Telmisartan 40 mg tablet" }), rx(daysAgo(2), 30, { patientId: "p2" }), rx(daysAgo(88), 90, { patientId: "p3" })))
      .toEqual([["p1", ["Metformin 500 mg tablet 2027-03-01", "Telmisartan 40 mg tablet 2027-03-01"]], ["p3", ["Metformin 500 mg tablet 2027-03-03"]]]);
  });
});
