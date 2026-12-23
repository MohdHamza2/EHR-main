import { describe, expect, it } from "vitest";
import { doseStatus, fluidBalance, frequencyOf, graceHours, tooEarly, urineOutput, describeFrequency, highAlert } from "./nursing";

const at = (h: number) => new Date(Date.UTC(2026, 0, 10, 0, 0) + h * 3600_000);

describe("reading the timing of a prescription", () => {
  it.each([
    ["500 mg twice daily with food", 12], ["1 tab BD", 12], ["10 mg once daily at night", 24], ["OD", 24], ["nocte", 24],
    ["1 g every 8 hours", 8], ["q6h", 6], ["TDS", 8], ["four times a day", 6], ["once a week", 168], ["alternate days", 48],
  ])("%s -> every %s h", (text, hours) => expect(frequencyOf(text)).toEqual({ kind: "scheduled", everyHours: hours }));

  it("treats as-needed and single doses as not scheduled", () => {
    expect(frequencyOf("1 g every 6 hours as needed for pain")).toEqual({ kind: "as-needed", minHours: 6 }); // still not a schedule: 6 hours is only the least gap
    expect(frequencyOf("PRN")).toEqual({ kind: "as-needed" });
    expect(frequencyOf("stat")).toEqual({ kind: "once" });
  });

  it("never reads a weekly, monthly or changing schedule as a daily one", () => {
    for (const t of ["Methotrexate 10 mg once weekly", "2.5 mg once a week", "once per week", "every week", "weekly"]) expect(frequencyOf(t), t).toEqual({ kind: "scheduled", everyHours: 168 });
    for (const t of ["twice weekly", "three times a week", "2 times a week", "every 2 weeks", "once a month", "monthly injection", "stat then 250 mg daily", "500 mg daily followed by 250 mg daily"]) expect(frequencyOf(t), t).toBeNull();
  });
  it("reads two or three times of day as that many doses, not one", () => {
    for (const t of ["1 tablet every morning and evening", "every morning and night", "one in the morning and one at bedtime"]) expect(frequencyOf(t), t).toEqual({ kind: "scheduled", everyHours: 12 });
    expect(frequencyOf("morning, afternoon and night")).toEqual({ kind: "scheduled", everyHours: 8 });
    expect(frequencyOf("three times daily, morning and night")).toEqual({ kind: "scheduled", everyHours: 8 }); // a stated count wins
    expect(frequencyOf("once daily, morning or night")).toBeNull(); // contradicts itself: not guessed
    for (const t of ["every morning on an empty stomach", "at night", "every evening at bedtime"]) expect(frequencyOf(t), t).toEqual({ kind: "scheduled", everyHours: 24 });
  });
  it("does not mistake the length of a course for how often", () => {
    expect(frequencyOf("1 capsule three times daily for 1 week")).toEqual({ kind: "scheduled", everyHours: 8 });
    expect(frequencyOf("once daily for 1 month")).toEqual({ kind: "scheduled", everyHours: 24 });
    expect(frequencyOf("twice daily x 5 days")).toEqual({ kind: "scheduled", everyHours: 12 });
  });
  it("keeps the interval the prescriber wrote on an as-needed medicine, and guards a repeat entry when there is none", () => {
    expect(frequencyOf("1 g every 6 hours as needed")).toEqual({ kind: "as-needed", minHours: 6 });
    expect(frequencyOf("every 4-6 hours prn")).toEqual({ kind: "as-needed", minHours: 4 });
    const given = new Date("2026-12-23T08:00:00Z"), later = (h: number) => new Date(given.getTime() + h * 3600_000);
    expect(tooEarly(doseStatus({ kind: "as-needed", minHours: 6 }, given, given, later(5)), later(5))).toBe(true);
    expect(tooEarly(doseStatus({ kind: "as-needed", minHours: 6 }, given, given, later(6.1)), later(6.1))).toBe(false);
    expect(tooEarly(doseStatus({ kind: "as-needed" }, given, given, later(0.2)), later(0.2))).toBe(true); // charted twice within minutes
    expect(tooEarly(doseStatus(null, given, given, later(0.2)), later(0.2))).toBe(true); // timing this file cannot read, such as "1-0-1"
    expect(tooEarly(doseStatus(null, given, given, later(1.5)), later(1.5))).toBe(false);
  });
  it("says nothing when the text has no timing", () => {
    expect(frequencyOf("")).toBeNull();
    expect(frequencyOf(null)).toBeNull();
    expect(frequencyOf("apply to the rash")).toBeNull();
    expect(frequencyOf("body weight dosing")).toBeNull(); // "bd" inside a word is not twice daily
  });
});

describe("where a dose stands on the round", () => {
  const bd = frequencyOf("twice daily"), od = frequencyOf("once daily");
  it("uses the ISMP window: 1 hour for more than daily, 2 hours for daily", () => {
    expect(graceHours(12)).toBe(1);
    expect(graceHours(24)).toBe(2);
  });
  it("first dose is due, never overdue", () => expect(doseStatus(bd, undefined, undefined, at(50)).state).toBe("due"));
  it("moves from not due, to due, to overdue", () => {
    expect(doseStatus(bd, at(0), at(0), at(10)).state).toBe("not-due");
    expect(doseStatus(bd, at(0), at(0), at(11)).state).toBe("due"); // window opens 1 h before
    expect(doseStatus(bd, at(0), at(0), at(13)).state).toBe("due");
    expect(doseStatus(bd, at(0), at(0), at(13.1)).state).toBe("overdue");
    expect(doseStatus(od, at(0), at(0), at(26)).state).toBe("due");
    expect(doseStatus(od, at(0), at(0), at(26.1)).state).toBe("overdue");
  });
  it("a held or refused dose closes its slot but does not start the early-dose clock", () => {
    const s = doseStatus(bd, at(12), at(0), at(13)); // given at 0, held at 12
    expect(s.state).toBe("not-due");
    expect(tooEarly(s, at(13))).toBe(false); // 13 h after the last dose given
  });
  it("flags a second dose inside the interval as early", () => {
    expect(tooEarly(doseStatus(bd, at(0), at(0), at(5)), at(5))).toBe(true);
    expect(tooEarly(doseStatus(bd, at(0), at(0), at(11)), at(11))).toBe(false);
  });
  it("a single dose is done once given, and as-needed has no schedule", () => {
    expect(doseStatus(frequencyOf("stat"), at(0), at(0), at(1)).state).toBe("done");
    expect(doseStatus(frequencyOf("prn"), at(0), at(0), at(1)).state).toBe("as-needed");
    expect(doseStatus(null, undefined, undefined).state).toBe("unscheduled");
  });
});

describe("fluid balance and urine output", () => {
  const rows = [
    { route: "ORAL", volumeMl: 600, at: at(20) }, { route: "IV", volumeMl: 1000, at: at(10) }, { route: "URINE", volumeMl: 400, at: at(12) },
    { route: "VOMIT", volumeMl: 150, at: at(22) }, { route: "ORAL", volumeMl: 999, at: at(-30) }, // outside 24 h
  ];
  it("adds intake and output over 24 hours", () => expect(fluidBalance(rows, at(24))).toEqual({ intake: 1600, output: 550, balance: 1050, hours: 24 }));

  it("flags urine below 0.5 mL/kg/h over 6 hours (KDIGO stage 1)", () => {
    const urine = [{ route: "URINE", volumeMl: 300, at: at(0) }, { route: "URINE", volumeMl: 100, at: at(8) }, { route: "URINE", volumeMl: 80, at: at(11) }];
    expect(urineOutput(urine, 70, at(12))).toEqual({ mlPerKgHour: 0.43, low: true }); // 180 mL / 70 kg / 6 h
    expect(urineOutput([...urine, { route: "URINE", volumeMl: 100, at: at(11.5) }], 70, at(12))).toEqual({ mlPerKgHour: 0.67, low: false });
  });
  it("does not judge without a weight or without 6 hours of charting", () => {
    const urine = [{ route: "URINE", volumeMl: 50, at: at(10) }];
    expect(urineOutput(urine, undefined, at(12))).toBeNull();
    expect(urineOutput(urine, 70, at(12))).toBeNull(); // charting began 2 hours ago
    expect(urineOutput([], 70, at(12))).toBeNull(); // nothing charted is not "no urine"
  });
});

// What the round reads from common wordings, in one table: a clinician can review it line by line, and any change to the
// reader that alters a reading fails here. "null" means no timing is read, so the medicine is never called due or overdue.
describe("the prescription wordings the round reads, and how", () => {
  const READS: [string, number | "prn" | "once" | null][] = [
    ["1 tablet once daily", 24], ["OD", 24], ["1 tab daily", 24], ["every day", 24], ["qd", 24], ["at night", 24], ["nocte", 24], ["mane", 24], ["every morning on an empty stomach", 24], ["at bedtime", 24], ["hs", 24],
    ["1 tablet twice daily with food", 12], ["BD", 12], ["bid", 12], ["two times a day", 12], ["12 hourly", 12], ["every 12 hours", 12], ["q12h", 12], ["every morning and evening", 12], ["morning and night", 12],
    ["three times daily", 8], ["TDS", 8], ["tid", 8], ["thrice daily", 8], ["8 hourly", 8], ["every 8 hours", 8], ["q8h", 8], ["morning, afternoon and night", 8],
    ["four times a day", 6], ["QDS", 6], ["qid", 6], ["6 hourly", 6], ["every 6 hours", 6], ["q6h", 6], ["every 4 hours", 4], ["every 4-6 hours", 4],
    ["alternate days", 48], ["every other day", 48], ["once weekly", 168], ["once a week", 168], ["weekly", 168], ["every 72 hours", 72],
    ["as needed", "prn"], ["PRN", "prn"], ["sos", "prn"], ["2 tablets every 6 hours as needed for pain", "prn"], ["when required", "prn"],
    ["stat", "once"], ["single dose", "once"], ["once only", "once"],
    ["twice weekly", null], ["three times a week", null], ["every 2 weeks", null], ["once a month", null], ["monthly", null], ["fortnightly", null],
    ["stat then 250 mg daily", null], ["500 mg daily followed by 250 mg daily", null], ["once daily, morning or night", null],
    ["1-0-1", null], ["1-1-1", null], ["as directed", null], ["with meals", null], ["after breakfast and dinner", null], ["", null], ["10 units", null],
  ];
  it.each(READS)("%j", (text, expected) => {
    const f = frequencyOf(text);
    expect(f === null ? null : f.kind === "scheduled" ? f.everyHours : f.kind === "as-needed" ? "prn" : "once").toBe(expected);
  });
  it("says each reading in plain words", () => {
    expect(describeFrequency(frequencyOf("BD"))).toBe("twice a day (every 12 hours)");
    expect(describeFrequency(frequencyOf("every 4 hours"))).toBe("every 4 hours");
    expect(describeFrequency(frequencyOf("every 6 hours as needed"))).toBe("only when needed, at least 6 hours apart");
    expect(describeFrequency(frequencyOf("stat"))).toBe("a single dose");
    expect(describeFrequency(frequencyOf("1-0-1"))).toBe("no timing could be read");
  });
});

describe("high-alert medicines (ISMP classes)", () => {
  it.each([["Insulin glargine 100 units/mL", "insulin"], ["Human Insulin (regular) injection", "insulin"], ["Lantus SoloStar", "insulin"], ["Warfarin 5 mg tablet", "anticoagulant"], ["Enoxaparin 40 mg injection", "anticoagulant"], ["Clexane 40 mg", "anticoagulant"], ["Acitrom 2 mg tablet", "anticoagulant"],
    ["Morphine 10 mg injection", "opioid"], ["Tramadol 50 mg capsule", "opioid"], ["Methotrexate 2.5 mg tablet", "methotrexate"], ["Potassium chloride 15% injection", "injected potassium"], ["Inj. potassium chloride 20 mmol", "injected potassium"], ["KCl 20 mmol IV", "injected potassium"],
    ["Magnesium sulphate 50% injection", "injected magnesium"], ["IV magnesium sulfate 2 g", "injected magnesium"], ["Magnesium sulfate 2 g i.v.", "injected magnesium"], ["Digoxin 0.5 mg injection", "injected digoxin"]])("%s needs a second check", (drug, klass) => expect(highAlert(drug)).toBe(klass));
  it("reads the route from the instructions when the name does not say it", () => {
    expect(highAlert("Potassium chloride 15%", "20 mmol in 1 litre saline by infusion over 8 hours")).toBe("injected potassium");
    expect(highAlert("Potassium chloride 600 mg tablet", "1 tablet twice daily")).toBeNull();
  });
  it.each(["Paracetamol 500 mg tablet", "Metformin 500 mg tablet", "Potassium chloride 600 mg tablet", "Digoxin 0.25 mg tablet", "Amoxicillin 500 mg capsule", "Magnesium hydroxide suspension"])("%s does not", (drug) => expect(highAlert(drug)).toBeNull());
});
