// Care-gap engine: preventive and chronic-disease care that is due or overdue.
// Deterministic rules over data already in the chart, each citing its guideline.
import { cha2ds2Vasc, type Sex } from "./scores";
import { ingredients } from "./medSafety";

export interface CareGap {
  id: string;
  title: string;
  why: string;
  source: string;
  priority: "high" | "routine";
}

export interface GapInput {
  ageYears: number;
  sex: Sex;
  bmi?: number;
  conditionCodes: string[]; // active ICD-10 codes
  activeMedications: string[];
  /** Most recent date per item; keys are lower-case test/vital/vaccine names. */
  lastDone: Record<string, Date | undefined>;
  now?: Date;
}

const MONTH = 30.44 * 24 * 3600 * 1000;
const has = (codes: string[], ...prefixes: string[]) => codes.some((c) => prefixes.some((p) => c.toUpperCase().startsWith(p)));

export function careGaps(i: GapInput): CareGap[] {
  const now = i.now ?? new Date();
  const gaps: CareGap[] = [];
  const last = (...keys: string[]) => keys.map((k) => i.lastDone[k]).filter(Boolean).sort((a, b) => b!.getTime() - a!.getTime())[0];
  const overdue = (months: number, ...keys: string[]) => {
    const d = last(...keys);
    return !d || now.getTime() - d.getTime() > months * MONTH;
  };
  const since = (...keys: string[]) => {
    const d = last(...keys);
    return d ? `last recorded ${d.toISOString().slice(0, 10)}` : "none on record";
  };
  const meds = i.activeMedications.flatMap(ingredients);
  const onAny = (...names: string[]) => meds.some((m) => names.includes(m));
  const adult = i.ageYears >= 18;

  const diabetes = has(i.conditionCodes, "E10", "E11", "E13");
  const hypertension = has(i.conditionCodes, "I10", "I11", "I12", "I13", "I15");
  const af = has(i.conditionCodes, "I48");
  const ascvd = has(i.conditionCodes, "I20", "I21", "I22", "I25", "I63", "I70", "I73.9");

  if (diabetes) {
    if (overdue(6, "hba1c")) gaps.push({ id: "dm-hba1c", title: "HbA1c is due", why: `Diabetes on the problem list; HbA1c ${since("hba1c")}.`, source: "ADA Standards of Care 2025, sec. 6 (at least twice a year)", priority: "high" });
    if (overdue(12, "egfr", "creatinine")) gaps.push({ id: "dm-kidney", title: "Annual kidney function check is due", why: `Diabetes; creatinine/eGFR ${since("egfr", "creatinine")}.`, source: "ADA Standards of Care 2025, sec. 11", priority: "routine" });
    if (overdue(12, "urine acr")) gaps.push({ id: "dm-acr", title: "Annual urine albumin-creatinine ratio is due", why: `Diabetes; urine ACR ${since("urine acr")}.`, source: "ADA Standards of Care 2025, sec. 11", priority: "routine" });
    if (i.ageYears >= 40 && i.ageYears <= 75 && !onAny("atorvastatin", "rosuvastatin", "simvastatin", "pravastatin", "lovastatin"))
      gaps.push({ id: "dm-statin", title: "Consider statin therapy", why: "Diabetes, age 40-75, and no statin on the active medication list.", source: "ADA Standards of Care 2025, sec. 10; ACC/AHA 2018", priority: "routine" });
  } else if (i.ageYears >= 35 && i.ageYears <= 70 && (i.bmi ?? 0) >= 25 && overdue(36, "hba1c", "fasting glucose")) {
    gaps.push({ id: "dm-screen", title: "Diabetes screening is due", why: `Age 35-70 with BMI ${i.bmi}; glucose/HbA1c ${since("hba1c", "fasting glucose")}.`, source: "USPSTF 2021 (Grade B)", priority: "routine" });
  }

  if (adult && overdue(hypertension ? 6 : 12, "blood pressure"))
    gaps.push({ id: "bp", title: "Blood pressure check is due", why: `${hypertension ? "Hypertension on the problem list" : "Adult"}; blood pressure ${since("blood pressure")}.`, source: hypertension ? "ACC/AHA 2017 hypertension guideline" : "USPSTF 2021 (Grade A)", priority: hypertension ? "high" : "routine" });

  if (i.ageYears >= 40 && i.ageYears <= 75 && overdue(60, "ldl", "lipid panel", "total cholesterol"))
    gaps.push({ id: "lipids", title: "Lipid panel is due", why: `Age 40-75; lipids ${since("ldl", "lipid panel", "total cholesterol")}.`, source: "ACC/AHA 2019 primary prevention guideline", priority: "routine" });

  if (ascvd && !onAny("atorvastatin", "rosuvastatin", "simvastatin", "pravastatin", "lovastatin"))
    gaps.push({ id: "ascvd-statin", title: "Statin not prescribed in cardiovascular disease", why: "Established atherosclerotic cardiovascular disease and no statin on the active medication list.", source: "ACC/AHA 2018 cholesterol guideline", priority: "high" });

  if (af) {
    const score = cha2ds2Vasc({
      age: i.ageYears, sex: i.sex, hypertension, diabetes,
      heartFailure: has(i.conditionCodes, "I50"),
      strokeTiaThromboembolism: has(i.conditionCodes, "I63", "G45", "I26", "I74"),
      vascularDisease: has(i.conditionCodes, "I21", "I25", "I70", "I73.9"),
    });
    const threshold = i.sex === "female" ? 3 : 2;
    if (score >= threshold && !onAny("warfarin", "apixaban", "rivaroxaban", "dabigatran", "edoxaban"))
      gaps.push({ id: "af-anticoag", title: "Anticoagulation not prescribed in atrial fibrillation", why: `CHA2DS2-VASc is ${score} (anticoagulation recommended at ${threshold} or more) and no anticoagulant is on the active medication list.`, source: "ACC/AHA/ACCP/HRS 2023 atrial fibrillation guideline", priority: "high" });
  }

  if (i.ageYears >= 0.5 && overdue(12, "influenza vaccine"))
    gaps.push({ id: "flu", title: "Annual influenza vaccine is due", why: `Influenza vaccine ${since("influenza vaccine")}.`, source: "WHO / CDC ACIP annual recommendation", priority: i.ageYears >= 65 || diabetes || has(i.conditionCodes, "J44", "J45", "I50") ? "high" : "routine" });
  if (i.ageYears >= 65 && !last("pneumococcal vaccine"))
    gaps.push({ id: "pneumo", title: "Pneumococcal vaccine not recorded", why: "Age 65 or over with no pneumococcal vaccine on record.", source: "CDC ACIP adult schedule", priority: "routine" });
  if (adult && overdue(120, "tetanus vaccine"))
    gaps.push({ id: "tetanus", title: "Tetanus booster is due", why: `Tetanus-containing vaccine ${since("tetanus vaccine")}.`, source: "CDC ACIP adult schedule (every 10 years)", priority: "routine" });

  return gaps.sort((a, b) => (a.priority === b.priority ? 0 : a.priority === "high" ? -1 : 1));
}
