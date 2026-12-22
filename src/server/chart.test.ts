import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ authorize: vi.fn(), ownPatientId: vi.fn() }));

import { ageOn, chartFacts, derive, toVitalSets, type Chart } from "./chart";
import { findLabTest, interpretLab } from "@/lib/clinical/catalog";

const now = new Date("2026-06-15T10:00:00Z");
const at = (hoursAgo: number) => new Date(now.getTime() - hoursAgo * 3600_000);
const obs = (code: string, value: number | string, hoursAgo: number) => ({ code, effectiveDateTime: at(hoursAgo), valueQuantity: typeof value === "number" ? value : null, valueString: typeof value === "string" ? value : null });

const chart = (over: Partial<Chart> = {}): Chart =>
  ({
    id: "p1", dateOfBirth: new Date("1960-06-16"), gender: "MALE", bloodGroup: "O+",
    conditions: [{ code: "E11.9", codeDisplay: "Type 2 diabetes mellitus", clinicalStatus: "ACTIVE", onsetDate: null }],
    allergies: [{ codeDisplay: "Penicillin", reactionManifestation: "rash", reactionSeverity: "MODERATE" }],
    medications: [{ medicationDisplay: "Metformin 500 mg", dosageInstruction: "1 tablet twice daily", authoredOn: at(24 * 30) }],
    labResults: [
      { testName: "Creatinine", value: 1.4, unit: "mg/dL", interpretation: "high", isAbnormal: true, acknowledgedAt: null, collectedAt: at(48) },
      { testName: "HbA1c", value: 8.2, unit: "%", interpretation: "high", isAbnormal: true, acknowledgedAt: at(1), collectedAt: at(24 * 400) },
    ],
    immunizations: [], vitals: [], ...over,
  }) as unknown as Chart;

describe("ageOn", () => {
  it("does not count a birthday that has not happened yet", () => {
    expect(ageOn(new Date("1960-06-16"), new Date("2026-06-15"))).toBe(65);
    expect(ageOn(new Date("1960-06-15"), new Date("2026-06-15"))).toBe(66);
  });
});

describe("toVitalSets", () => {
  it("groups readings taken together and orders newest first", () => {
    const sets = toVitalSets([obs("8867-4", 80, 5), obs("8480-6", 120, 5), obs("8867-4", 118, 1), obs("59408-5", 91, 1), obs("on-oxygen", "true", 1), obs("acvpu", "Voice", 1)]);
    expect(sets).toHaveLength(2);
    expect(sets[0]).toMatchObject({ values: { heartRate: 118, spo2: 91 }, onOxygen: true, consciousness: "Voice" });
    expect(sets[1].values).toEqual({ heartRate: 80, systolicBp: 120 });
  });
});

describe("derive", () => {
  it("scores only vitals from the last 24 hours", () => {
    const sick = toVitalSets([obs("9279-1", 26, 2), obs("59408-5", 90, 2), obs("8867-4", 125, 2), obs("8480-6", 95, 2), obs("8310-5", 39.2, 2), obs("acvpu", "Alert", 2)]);
    expect(derive(chart({ vitals: sick } as never), now).news2?.risk).toBe("high");
    const stale = toVitalSets([obs("9279-1", 26, 30)]);
    expect(derive(chart({ vitals: stale } as never), now).news2).toBeUndefined();
  });

  it("computes eGFR from creatinine when the lab did not report one", () => {
    const d = derive(chart(), now);
    expect(d.egfr).toMatchObject({ computed: true });
    expect(d.egfr!.value).toBeGreaterThan(40);
    expect(d.egfr!.value).toBeLessThan(70);
  });

  it("raises the overdue HbA1c gap for a diabetic whose last test is over a year old", () => {
    expect(derive(chart(), now).gaps.map((g) => g.id)).toContain("dm-hba1c");
  });
});

describe("chartFacts", () => {
  it("gives every fact a unique id and never includes the patient's name or MRN", () => {
    const facts = chartFacts(chart({ firstName: "Asha", lastName: "Verma", mrn: "SH1234567890" } as never), now);
    expect(new Set(facts.map((f) => f.id)).size).toBe(facts.length);
    const text = facts.map((f) => f.text).join(" ");
    expect(text).not.toMatch(/Asha|Verma|SH1234567890/);
    expect(text).toContain("Creatinine 1.4 mg/dL (high), not yet acknowledged");
    expect(text).toContain("Penicillin, reaction rash (moderate)");
  });
});

describe("interpretLab", () => {
  it("separates out-of-range from critical", () => {
    const k = findLabTest("potassium")!;
    expect(interpretLab(4.2, k)).toBe("normal");
    expect(interpretLab(k.high! + 0.2, k)).toBe("high");
    expect(interpretLab(k.criticalHigh! + 0.1, k)).toBe("critical");
    expect(interpretLab(k.criticalLow! - 0.1, k)).toBe("critical");
  });
  it("is normal when no range is known", () => expect(interpretLab(5, {})).toBe("normal"));
});

describe("results in another unit", () => {
  const umol = { testName: "Creatinine", value: 124, unit: "µmol/L", interpretation: "high", isAbnormal: true, acknowledgedAt: null };
  it("never reads a creatinine in µmol/L as mg/dL", () => {
    const d = derive(chart({ labResults: [{ ...umol, collectedAt: at(24) }] as unknown as Chart["labResults"] }), now);
    expect(d.egfr).toBeUndefined();
    expect(d.kidneyTrend).toBeFalsy();
  });
  it("falls back to the newest result in the expected unit", () => {
    const d = derive(chart({ labResults: [{ ...umol, collectedAt: at(24) }, { testName: "Creatinine", value: 1.4, unit: "mg/dL", interpretation: "high", isAbnormal: true, acknowledgedAt: null, collectedAt: at(48) }] as unknown as Chart["labResults"] }), now);
    expect(d.egfr).toMatchObject({ computed: true });
    expect(d.egfr!.value).toBeGreaterThan(40);
  });
});
