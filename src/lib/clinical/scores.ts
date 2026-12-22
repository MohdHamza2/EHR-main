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

/**
 * How often observations are due after a NEWS2 result, in hours; 0 means continuous monitoring.
 * Source: Royal College of Physicians, NEWS2 (2017), "Clinical response to the NEWS trigger thresholds":
 * score 0 at least 12-hourly; 1 to 4 at least 4 to 6-hourly; 3 in one parameter or 5 to 6 at least hourly; 7 or more continuous.
 */
export const news2IntervalHours = (r: Pick<News2Result, "score" | "risk">) => (r.risk === "high" ? 0 : r.risk === "medium" || r.risk === "low-medium" ? 1 : r.score === 0 ? 12 : 6);

/** True when the next set of observations is late. With no score (no vitals in the last day) an in-patient is always overdue. */
export function observationsOverdue(last: { at: Date; news2: Pick<News2Result, "score" | "risk"> } | undefined, now = new Date()): boolean {
  if (!last) return true;
  return now.getTime() - last.at.getTime() > (news2IntervalHours(last.news2) || 1) * 3600_000;
}

/** Nights to bill for a stay: part of a day counts as a day, and the shortest stay is one day. */
export const stayDays = (admittedAt: Date, until = new Date()) => Math.max(1, Math.ceil((until.getTime() - admittedAt.getTime()) / 86_400_000));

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

// ─── Prediction and trends ────────────────────────────────────────────────────

/**
 * Kidney Failure Risk Equation, 4 variables: chance (%) of needing dialysis or a transplant within 2 and 5 years.
 * Tangri et al., JAMA 2011; baseline recalibrated for populations outside North America in Tangri et al., JAMA 2016.
 * For adults with eGFR below 60. ACR in mg/g.
 */
export function kfre(age: number, sex: Sex, egfr: number, acrMgG: number): { twoYear: number; fiveYear: number } {
  if (!(age >= 18) || !(egfr > 0 && egfr < 60) || !(acrMgG > 0)) throw new RangeError("KFRE applies to adults with eGFR below 60 and a measured ACR");
  const x = -0.2201 * (age / 10 - 7.036) + 0.2467 * ((sex === "male" ? 1 : 0) - 0.5642) - 0.5567 * (egfr / 5 - 7.222) + 0.451 * (Math.log(acrMgG) - 5.137);
  const risk = (baselineSurvival: number) => Math.round((1 - baselineSurvival ** Math.exp(x)) * 1000) / 10;
  return { twoYear: risk(0.9832), fiveYear: risk(0.9365) };
}

/**
 * Yearly change in eGFR, by least squares over all results. KDIGO 2012 CKD guideline: a sustained fall of
 * more than 5 mL/min/1.73 m² per year is rapid progression. Returns null with fewer than 3 results or less
 * than 90 days between first and last (our minimum for calling a fall "sustained").
 */
export function egfrTrend(points: { at: Date; value: number }[]): { perYear: number; rapid: boolean; results: number; days: number } | null {
  if (points.length < 3) return null;
  const t = points.map((p) => p.at.getTime() / 86_400_000);
  const days = Math.max(...t) - Math.min(...t);
  if (days < 90) return null;
  const mt = t.reduce((a, b) => a + b, 0) / t.length;
  const mv = points.reduce((a, p) => a + p.value, 0) / points.length;
  const slope = t.reduce((a, ti, i) => a + (ti - mt) * (points[i].value - mv), 0) / t.reduce((a, ti) => a + (ti - mt) ** 2, 0);
  const perYear = Math.round(slope * 365.25 * 10) / 10;
  return { perYear, rapid: perYear < -5, results: points.length, days: Math.round(days) };
}

/**
 * FIB-4 index for advanced liver fibrosis: age × AST / (platelets × √ALT). Sterling et al., Hepatology 2006.
 * Cut-offs 1.3 and 2.67 as used for fatty liver disease (AASLD practice guidance, 2023). Not validated under 35 years;
 * above 65 a result over 1.3 is less specific. Platelets in 10^9/L, enzymes in U/L.
 */
export function fib4(age: number, astUL: number, altUL: number, plateletsE9L: number): { value: number; band: "low" | "indeterminate" | "high" } {
  if (!(age >= 35) || !(astUL > 0) || !(altUL > 0) || !(plateletsE9L > 0)) throw new RangeError("FIB-4 needs age 35 or over and positive AST, ALT and platelets");
  const value = Math.round(((age * astUL) / (plateletsE9L * Math.sqrt(altUL))) * 100) / 100;
  return { value, band: value < 1.3 ? "low" : value > 2.67 ? "high" : "indeterminate" };
}
