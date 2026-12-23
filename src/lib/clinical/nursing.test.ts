import { describe, expect, it } from "vitest";
import { doseStatus, fluidBalance, frequencyOf, graceHours, tooEarly, urineOutput } from "./nursing";

const at = (h: number) => new Date(Date.UTC(2026, 0, 10, 0, 0) + h * 3600_000);

describe("reading the timing of a prescription", () => {
  it.each([
    ["500 mg twice daily with food", 12], ["1 tab BD", 12], ["10 mg once daily at night", 24], ["OD", 24], ["nocte", 24],
    ["1 g every 8 hours", 8], ["q6h", 6], ["TDS", 8], ["four times a day", 6], ["once a week", 168], ["alternate days", 48],
  ])("%s -> every %s h", (text, hours) => expect(frequencyOf(text)).toEqual({ kind: "scheduled", everyHours: hours }));

  it("treats as-needed and single doses as not scheduled", () => {
    expect(frequencyOf("1 g every 6 hours as needed for pain")).toEqual({ kind: "as-needed" });
    expect(frequencyOf("PRN")).toEqual({ kind: "as-needed" });
    expect(frequencyOf("stat")).toEqual({ kind: "once" });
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
