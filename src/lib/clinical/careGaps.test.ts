import { describe, expect, it } from "vitest";
import { careGaps, type GapInput } from "./careGaps";

const now = new Date("2026-12-01");
const ago = (months: number) => new Date(now.getTime() - months * 30.44 * 24 * 3600 * 1000);
const upToDate = { "blood pressure": ago(1), "influenza vaccine": ago(2), "tetanus vaccine": ago(24), ldl: ago(12), hba1c: ago(2), egfr: ago(3), "urine acr": ago(3) };
const base = (over: Partial<GapInput> = {}): GapInput => ({ ageYears: 50, sex: "male", conditionCodes: [], activeMedications: [], lastDone: upToDate, now, ...over });
const ids = (i: GapInput) => careGaps(i).map((g) => g.id);

describe("care gaps", () => {
  it("reports nothing for a healthy adult who is up to date", () => {
    expect(careGaps(base())).toEqual([]);
  });

  it("finds overdue diabetes monitoring and a missing statin", () => {
    const g = ids(base({ conditionCodes: ["E11.9"], lastDone: { ...upToDate, hba1c: ago(8), egfr: undefined, "urine acr": undefined } }));
    expect(g).toEqual(expect.arrayContaining(["dm-hba1c", "dm-kidney", "dm-acr", "dm-statin"]));
  });

  it("does not ask for a statin the patient already takes, even by brand name", () => {
    expect(ids(base({ conditionCodes: ["E11.9"], activeMedications: ["Atorva 20"] }))).not.toContain("dm-statin");
  });

  it("screens for diabetes only when age and BMI qualify", () => {
    const noGlucose = { ...upToDate, hba1c: undefined };
    expect(ids(base({ bmi: 29, lastDone: noGlucose }))).toContain("dm-screen");
    expect(ids(base({ bmi: 22, lastDone: noGlucose }))).not.toContain("dm-screen");
    expect(ids(base({ bmi: 29, ageYears: 30, lastDone: noGlucose }))).not.toContain("dm-screen");
  });

  it("uses a tighter blood-pressure interval in hypertension", () => {
    const eightMonths = { ...upToDate, "blood pressure": ago(8) };
    expect(ids(base({ lastDone: eightMonths }))).not.toContain("bp");
    expect(ids(base({ conditionCodes: ["I10"], lastDone: eightMonths }))).toContain("bp");
  });

  it("recommends anticoagulation in AF from the CHA2DS2-VASc score", () => {
    // 72-year-old man with hypertension: age 65-74 (1) + hypertension (1) = 2 -> recommended
    const af = base({ ageYears: 72, conditionCodes: ["I48.91", "I10"], lastDone: { ...upToDate, "pneumococcal vaccine": ago(12) } });
    expect(ids(af)).toContain("af-anticoag");
    expect(ids({ ...af, activeMedications: ["Apixaban 5 mg"] })).not.toContain("af-anticoag");
    // 50-year-old man with lone AF scores 0 -> no gap
    expect(ids(base({ conditionCodes: ["I48.91"] }))).not.toContain("af-anticoag");
  });

  it("flags vaccines by age and lists high-priority gaps first", () => {
    const g = careGaps(base({ ageYears: 70, lastDone: { ...upToDate, "influenza vaccine": undefined, "tetanus vaccine": undefined } }));
    expect(g.map((x) => x.id)).toEqual(expect.arrayContaining(["flu", "pneumo", "tetanus"]));
    expect(g[0].priority).toBe("high");
  });
});
