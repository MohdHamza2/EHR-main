// Validated bedside scores. Every function is pure and unit-tested against
// the published definition (see scores.test.ts). Sources are cited per function.
// These support, and never replace, clinical judgement.

export type Sex = "male" | "female";

export interface Vitals {
  respiratoryRate?: number; // breaths/min
  spo2?: number; // %
  onOxygen?: boolean;
  hypercapnic?: boolean; // use NEWS2 SpO2 scale 2 (target 88-92%)
  systolicBp?: number; // mmHg
  diastolicBp?: number; // mmHg
  heartRate?: number; // beats/min
  temperatureC?: number;
  alert?: boolean; // false = new confusion / V / P / U
}

const band = (v: number, bands: [number, number][]): number => {
  // bands: [inclusive upper bound, points], ascending; last bound = Infinity
  for (const [max, pts] of bands) if (v <= max) return pts;
  return 0;
};

export interface News2Result {
  score: number;
  risk: "low" | "low-medium" | "medium" | "high";
  action: string;
  parts: Record<string, number>;
  missing: string[];
}

/** NEWS2 — Royal College of Physicians, 2017. Missing vitals are reported, not guessed. */
export function news2(v: Vitals): News2Result {
  const parts: Record<string, number> = {};
  const missing: string[] = [];
  const add = (k: string, val: number | undefined, f: (x: number) => number) =>
    val === undefined || Number.isNaN(val) ? missing.push(k) : (parts[k] = f(val));

  add("respiratoryRate", v.respiratoryRate, (x) =>
    band(x, [[8, 3], [11, 1], [20, 0], [24, 2], [Infinity, 3]]));
  add("spo2", v.spo2, (x) =>
    !v.hypercapnic
      ? band(x, [[91, 3], [93, 2], [95, 1], [Infinity, 0]])
      : x <= 92 || !v.onOxygen
        ? band(x, [[83, 3], [85, 2], [87, 1], [Infinity, 0]])
        : band(x, [[94, 1], [96, 2], [Infinity, 3]]));
  parts.oxygen = v.onOxygen ? 2 : 0;
  add("systolicBp", v.systolicBp, (x) =>
    band(x, [[90, 3], [100, 2], [110, 1], [219, 0], [Infinity, 3]]));
  add("heartRate", v.heartRate, (x) =>
    band(x, [[40, 3], [50, 1], [90, 0], [110, 1], [130, 2], [Infinity, 3]]));
  add("temperatureC", v.temperatureC, (x) =>
    band(x, [[35.0, 3], [36.0, 1], [38.0, 0], [39.0, 1], [Infinity, 2]]));
  if (v.alert === undefined) missing.push("consciousness");
  else parts.consciousness = v.alert ? 0 : 3;

  const score = Object.values(parts).reduce((a, b) => a + b, 0);
  const anyThree = Object.entries(parts).some(([k, p]) => k !== "oxygen" && p === 3);
  const risk = score >= 7 ? "high" : score >= 5 ? "medium" : anyThree ? "low-medium" : "low";
  const action = {
    high: "Emergency assessment by a team with critical-care competencies; continuous monitoring.",
    medium: "Urgent review by a clinician competent in acute illness; monitor at least hourly.",
    "low-medium": "Urgent ward-based review; a single vital sign is in the red range.",
    low: "Continue routine monitoring.",
  }[risk];
  return { score, risk, action, parts, missing };
}

/** qSOFA — Sepsis-3 (Singer et al., JAMA 2016). >=2 suggests higher risk of poor outcome. */
export function qsofa(v: Vitals) {
  const criteria = {
    respiratoryRate22: (v.respiratoryRate ?? 0) >= 22,
    alteredMentation: v.alert === false,
    systolic100: v.systolicBp !== undefined && v.systolicBp <= 100,
  };
  const score = Object.values(criteria).filter(Boolean).length;
  return { score, positive: score >= 2, criteria };
}

export interface ChadsInput {
  age: number;
  sex: Sex;
  heartFailure?: boolean;
  hypertension?: boolean;
  diabetes?: boolean;
  strokeTiaThromboembolism?: boolean;
  vascularDisease?: boolean;
}

/** CHA2DS2-VASc — Lip et al., Chest 2010. Stroke risk in non-valvular atrial fibrillation. */
export function cha2ds2Vasc(i: ChadsInput): number {
  return (
    (i.heartFailure ? 1 : 0) +
    (i.hypertension ? 1 : 0) +
    (i.age >= 75 ? 2 : i.age >= 65 ? 1 : 0) +
    (i.diabetes ? 1 : 0) +
    (i.strokeTiaThromboembolism ? 2 : 0) +
    (i.vascularDisease ? 1 : 0) +
    (i.sex === "female" ? 1 : 0)
  );
}

/** eGFR, CKD-EPI 2021 creatinine equation (race-free; Inker et al., NEJM 2021). Scr in mg/dL. */
export function egfrCkdEpi2021(scrMgDl: number, age: number, sex: Sex): number {
  if (!(scrMgDl > 0) || !(age > 0)) throw new RangeError("creatinine and age must be positive");
  const k = sex === "female" ? 0.7 : 0.9;
  const a = sex === "female" ? -0.241 : -0.302;
  const r = scrMgDl / k;
  const egfr =
    142 * Math.min(r, 1) ** a * Math.max(r, 1) ** -1.2 * 0.9938 ** age * (sex === "female" ? 1.012 : 1);
  return Math.round(egfr);
}

/** KDIGO 2012 GFR category. */
export function ckdStage(egfr: number): "G1" | "G2" | "G3a" | "G3b" | "G4" | "G5" {
  return egfr >= 90 ? "G1" : egfr >= 60 ? "G2" : egfr >= 45 ? "G3a" : egfr >= 30 ? "G3b" : egfr >= 15 ? "G4" : "G5";
}

/** Creatinine clearance, Cockcroft-Gault 1976 (mL/min). Used for renal drug dosing. */
export function creatinineClearance(scrMgDl: number, age: number, weightKg: number, sex: Sex): number {
  if (!(scrMgDl > 0) || !(weightKg > 0)) throw new RangeError("creatinine and weight must be positive");
  return Math.round((((140 - age) * weightKg) / (72 * scrMgDl)) * (sex === "female" ? 0.85 : 1));
}

/** BMI with WHO categories; `asian` applies the WHO Asia-Pacific action points (23 / 27.5). */
export function bmi(weightKg: number, heightCm: number, asian = false) {
  if (!(weightKg > 0) || !(heightCm > 0)) throw new RangeError("weight and height must be positive");
  const value = Math.round((weightKg / (heightCm / 100) ** 2) * 10) / 10;
  const [over, obese] = asian ? [23, 27.5] : [25, 30];
  const category = value < 18.5 ? "underweight" : value < over ? "normal" : value < obese ? "overweight" : "obese";
  return { value, category };
}

/** Mean arterial pressure (mmHg). */
export const meanArterialPressure = (sbp: number, dbp: number) => Math.round((sbp + 2 * dbp) / 3);
