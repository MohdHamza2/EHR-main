import { describe, expect, it } from "vitest";
import { bmi, cha2ds2Vasc, ckdStage, creatinineClearance, egfrCkdEpi2021, meanArterialPressure, news2, qsofa } from "./scores";

describe("NEWS2 (RCP 2017)", () => {
  it("scores a normal adult as 0 / low", () => {
    const r = news2({ respiratoryRate: 16, spo2: 98, onOxygen: false, systolicBp: 120, heartRate: 70, temperatureC: 36.8, alert: true });
    expect(r).toMatchObject({ score: 0, risk: "low", missing: [] });
  });

  it("scores a septic-looking patient as high", () => {
    // RR 26 (3) + SpO2 90 (3) + O2 (2) + SBP 88 (3) + HR 124 (2) + T 39.4 (2) + confused (3) = 18
    const r = news2({ respiratoryRate: 26, spo2: 90, onOxygen: true, systolicBp: 88, heartRate: 124, temperatureC: 39.4, alert: false });
    expect(r.score).toBe(18);
    expect(r.risk).toBe("high");
  });

  it("flags a single red parameter as low-medium even when the total is under 5", () => {
    const r = news2({ respiratoryRate: 16, spo2: 98, onOxygen: false, systolicBp: 120, heartRate: 70, temperatureC: 36.8, alert: false });
    expect(r).toMatchObject({ score: 3, risk: "low-medium" });
  });

  it("uses the band edges exactly as published", () => {
    const base = { spo2: 98, onOxygen: false, systolicBp: 120, heartRate: 70, temperatureC: 37, alert: true };
    expect(news2({ ...base, respiratoryRate: 8 }).parts.respiratoryRate).toBe(3);
    expect(news2({ ...base, respiratoryRate: 9 }).parts.respiratoryRate).toBe(1);
    expect(news2({ ...base, respiratoryRate: 21 }).parts.respiratoryRate).toBe(2);
    expect(news2({ ...base, respiratoryRate: 25 }).parts.respiratoryRate).toBe(3);
    expect(news2({ ...base, respiratoryRate: 16, systolicBp: 220 }).parts.systolicBp).toBe(3);
    expect(news2({ ...base, respiratoryRate: 16, temperatureC: 35.0 }).parts.temperatureC).toBe(3);
    expect(news2({ ...base, respiratoryRate: 16, temperatureC: 39.1 }).parts.temperatureC).toBe(2);
    expect(news2({ ...base, respiratoryRate: 16, heartRate: 131 }).parts.heartRate).toBe(3);
  });

  it("applies SpO2 scale 2 for hypercapnic patients", () => {
    const base = { respiratoryRate: 16, systolicBp: 120, heartRate: 70, temperatureC: 37, alert: true, hypercapnic: true };
    expect(news2({ ...base, spo2: 90, onOxygen: true }).parts.spo2).toBe(0); // in the 88-92 target
    expect(news2({ ...base, spo2: 97, onOxygen: true }).parts.spo2).toBe(3); // over-oxygenated
    expect(news2({ ...base, spo2: 97, onOxygen: false }).parts.spo2).toBe(0); // on air
    expect(news2({ ...base, spo2: 84, onOxygen: true }).parts.spo2).toBe(2);
  });

  it("reports missing vitals instead of assuming they are normal", () => {
    const r = news2({ heartRate: 135 });
    expect(r.missing).toEqual(expect.arrayContaining(["respiratoryRate", "spo2", "systolicBp", "temperatureC", "consciousness"]));
    expect(r.score).toBe(3);
  });
});

describe("qSOFA", () => {
  it("is positive at two criteria", () => {
    expect(qsofa({ respiratoryRate: 24, systolicBp: 95, alert: true })).toMatchObject({ score: 2, positive: true });
    expect(qsofa({ respiratoryRate: 18, systolicBp: 120, alert: true })).toMatchObject({ score: 0, positive: false });
  });
  it("does not count an unmeasured blood pressure as low", () => {
    expect(qsofa({ respiratoryRate: 24 }).score).toBe(1);
  });
});

describe("CHA2DS2-VASc", () => {
  it("matches worked examples", () => {
    expect(cha2ds2Vasc({ age: 50, sex: "male" })).toBe(0);
    expect(cha2ds2Vasc({ age: 68, sex: "female", hypertension: true })).toBe(3);
    expect(cha2ds2Vasc({ age: 80, sex: "female", heartFailure: true, hypertension: true, diabetes: true, strokeTiaThromboembolism: true, vascularDisease: true })).toBe(9);
  });
});

describe("renal function", () => {
  it("computes CKD-EPI 2021 eGFR", () => {
    expect(egfrCkdEpi2021(1.0, 50, "male")).toBe(92);
    expect(egfrCkdEpi2021(0.7, 60, "female")).toBe(99);
    expect(egfrCkdEpi2021(2.5, 70, "male")).toBe(27);
  });
  it("stages by KDIGO category", () => {
    expect([95, 60, 59, 44, 29, 14].map(ckdStage)).toEqual(["G1", "G2", "G3a", "G3b", "G4", "G5"]);
  });
  it("computes Cockcroft-Gault clearance", () => {
    expect(creatinineClearance(1.0, 40, 72, "male")).toBe(100);
    expect(creatinineClearance(1.0, 40, 72, "female")).toBe(85);
  });
  it("rejects impossible inputs", () => {
    expect(() => egfrCkdEpi2021(0, 50, "male")).toThrow(RangeError);
    expect(() => creatinineClearance(1, 50, 0, "male")).toThrow(RangeError);
  });
});

describe("anthropometrics", () => {
  it("computes BMI with WHO and Asia-Pacific cut-offs", () => {
    expect(bmi(70, 175)).toEqual({ value: 22.9, category: "normal" });
    expect(bmi(72, 170)).toEqual({ value: 24.9, category: "normal" });
    expect(bmi(72, 170, true)).toEqual({ value: 24.9, category: "overweight" });
    expect(bmi(95, 170).category).toBe("obese");
  });
  it("computes MAP", () => expect(meanArterialPressure(120, 80)).toBe(93));
});

import { egfrTrend, fib4, kfre } from "./scores";

describe("kidney failure risk (KFRE, 4-variable, non-North America)", () => {
  // Hand-calculated at the equation's centring values (age 70.36, eGFR 36.11, ACR e^5.137 mg/g), where only the sex term remains.
  const acr = Math.exp(5.137);
  it("matches hand-calculated values", () => {
    expect(kfre(70.36, "male", 36.11, acr)).toEqual({ twoYear: 1.9, fiveYear: 7.0 });
    expect(kfre(70.36, "female", 36.11, acr)).toEqual({ twoYear: 1.5, fiveYear: 5.5 });
  });
  it("rises with lower eGFR, more albumin in urine and younger age", () => {
    const base = kfre(60, "male", 30, 300).fiveYear;
    expect(kfre(60, "male", 20, 300).fiveYear).toBeGreaterThan(base);
    expect(kfre(60, "male", 30, 1500).fiveYear).toBeGreaterThan(base);
    expect(kfre(40, "male", 30, 300).fiveYear).toBeGreaterThan(base);
    expect(kfre(60, "male", 30, 300).twoYear).toBeLessThan(base);
  });
  it("refuses inputs outside the population it was built for", () => {
    expect(() => kfre(60, "male", 75, 300)).toThrow(RangeError);
    expect(() => kfre(16, "male", 30, 300)).toThrow(RangeError);
    expect(() => kfre(60, "male", 30, 0)).toThrow(RangeError);
  });
});

describe("eGFR trend (KDIGO 2012)", () => {
  const day = (n: number) => new Date(Date.UTC(2025, 0, 1) + n * 86_400_000);
  it("flags a sustained fall of more than 5 a year", () => {
    expect(egfrTrend([{ at: day(0), value: 60 }, { at: day(180), value: 55 }, { at: day(360), value: 50 }])).toEqual({ perYear: -10.1, rapid: true, results: 3, days: 360 });
  });
  it("does not flag a slow fall or a rise", () => {
    expect(egfrTrend([{ at: day(0), value: 60 }, { at: day(365), value: 58 }, { at: day(730), value: 56 }])?.rapid).toBe(false);
    expect(egfrTrend([{ at: day(0), value: 40 }, { at: day(200), value: 48 }, { at: day(400), value: 55 }])?.rapid).toBe(false);
  });
  it("says nothing from too few results or too short a period", () => {
    expect(egfrTrend([{ at: day(0), value: 60 }, { at: day(200), value: 40 }])).toBeNull();
    expect(egfrTrend([{ at: day(0), value: 60 }, { at: day(20), value: 50 }, { at: day(40), value: 40 }])).toBeNull();
  });
});

describe("FIB-4 (Sterling 2006)", () => {
  it("calculates and bands the index", () => {
    expect(fib4(50, 40, 25, 200)).toEqual({ value: 2, band: "indeterminate" });
    expect(fib4(40, 20, 25, 250)).toEqual({ value: 0.64, band: "low" });
    expect(fib4(60, 80, 36, 100)).toEqual({ value: 8, band: "high" });
  });
  it("is not calculated under 35 or with missing values", () => {
    expect(() => fib4(30, 40, 25, 200)).toThrow(RangeError);
    expect(() => fib4(50, 40, 0, 200)).toThrow(RangeError);
  });
});

import { news2IntervalHours, observationsOverdue, stayDays } from "./scores";

describe("NEWS2 monitoring frequency (RCP 2017)", () => {
  const t0 = new Date("2026-06-15T10:00:00Z");
  const after = (h: number) => new Date(t0.getTime() + h * 3600_000);
  it("sets the interval from the score", () => {
    expect(news2IntervalHours({ score: 0, risk: "low" })).toBe(12);
    expect(news2IntervalHours({ score: 3, risk: "low" })).toBe(6);
    expect(news2IntervalHours({ score: 3, risk: "low-medium" })).toBe(1);
    expect(news2IntervalHours({ score: 5, risk: "medium" })).toBe(1);
    expect(news2IntervalHours({ score: 8, risk: "high" })).toBe(0);
  });
  it("flags late observations", () => {
    expect(observationsOverdue(undefined, t0)).toBe(true);
    expect(observationsOverdue({ at: t0, news2: { score: 0, risk: "low" } }, after(11))).toBe(false);
    expect(observationsOverdue({ at: t0, news2: { score: 0, risk: "low" } }, after(13))).toBe(true);
    expect(observationsOverdue({ at: t0, news2: { score: 5, risk: "medium" } }, after(1.5))).toBe(true);
    expect(observationsOverdue({ at: t0, news2: { score: 9, risk: "high" } }, after(0.5))).toBe(false);
    expect(observationsOverdue({ at: t0, news2: { score: 9, risk: "high" } }, after(1.1))).toBe(true);
  });
  it("counts a part day as a day of stay", () => {
    expect(stayDays(t0, after(2))).toBe(1);
    expect(stayDays(t0, after(24))).toBe(1);
    expect(stayDays(t0, after(25))).toBe(2);
    expect(stayDays(t0, after(71))).toBe(3);
  });
});
