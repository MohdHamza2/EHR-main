// Coded vocabulary for vitals and common labs, with reference and critical ranges.

export const LOCAL_SYSTEM = "https://sanativa.health/fhir/CodeSystem/observation";

/** key -> LOINC code (or a local code where no single LOINC term fits), label and unit. */
export const VITALS = {
  heartRate: { code: "8867-4", label: "Heart rate", unit: "/min", min: 20, max: 300 },
  respiratoryRate: { code: "9279-1", label: "Respiratory rate", unit: "/min", min: 4, max: 80 },
  spo2: { code: "59408-5", label: "SpO2", unit: "%", min: 50, max: 100 },
  systolicBp: { code: "8480-6", label: "Systolic BP", unit: "mmHg", min: 40, max: 300 },
  diastolicBp: { code: "8462-4", label: "Diastolic BP", unit: "mmHg", min: 20, max: 200 },
  temperatureC: { code: "8310-5", label: "Temperature", unit: "Cel", min: 30, max: 45 },
  weightKg: { code: "29463-7", label: "Weight", unit: "kg", min: 0.5, max: 400 },
  heightCm: { code: "8302-2", label: "Height", unit: "cm", min: 30, max: 250 },
} as const;
export type VitalKey = keyof typeof VITALS;
export const ON_OXYGEN = "on-oxygen"; // local code, valueString "true" | "false"
export const CONSCIOUSNESS = "acvpu"; // local code, valueString one of ACVPU
export const ACVPU = ["Alert", "New confusion", "Voice", "Pain", "Unresponsive"] as const;

export interface LabTest {
  name: string;
  loinc: string;
  unit: string;
  low?: number;
  high?: number;
  criticalLow?: number;
  criticalHigh?: number;
}

export const LAB_TESTS: LabTest[] = [
  { name: "HbA1c", loinc: "4548-4", unit: "%", high: 5.6 },
  { name: "Fasting glucose", loinc: "1558-6", unit: "mg/dL", low: 70, high: 99, criticalLow: 50, criticalHigh: 400 },
  { name: "Creatinine", loinc: "2160-0", unit: "mg/dL", low: 0.6, high: 1.3 },
  { name: "eGFR", loinc: "98979-8", unit: "mL/min/1.73m2", low: 60, criticalLow: 15 },
  { name: "Potassium", loinc: "2823-3", unit: "mmol/L", low: 3.5, high: 5.1, criticalLow: 2.5, criticalHigh: 6.5 },
  { name: "Sodium", loinc: "2951-2", unit: "mmol/L", low: 135, high: 145, criticalLow: 120, criticalHigh: 160 },
  { name: "Hemoglobin", loinc: "718-7", unit: "g/dL", low: 12, high: 17.5, criticalLow: 7 },
  { name: "WBC", loinc: "6690-2", unit: "10^3/uL", low: 4, high: 11 },
  { name: "Platelets", loinc: "777-3", unit: "10^3/uL", low: 150, high: 450, criticalLow: 20 },
  { name: "LDL cholesterol", loinc: "13457-7", unit: "mg/dL", high: 129 },
  { name: "Total cholesterol", loinc: "2093-3", unit: "mg/dL", high: 199 },
  { name: "TSH", loinc: "3016-3", unit: "mIU/L", low: 0.4, high: 4.0 },
  { name: "ALT", loinc: "1742-6", unit: "U/L", low: 7, high: 56 },
  { name: "AST", loinc: "1920-8", unit: "U/L", low: 8, high: 40 },
  { name: "INR", loinc: "6301-6", unit: "", low: 0.8, high: 1.2, criticalHigh: 5 },
  { name: "Urine ACR", loinc: "9318-7", unit: "mg/g", high: 29 },
];

export const findLabTest = (name: string) => LAB_TESTS.find((t) => t.name.toLowerCase() === name.trim().toLowerCase());

export type Interpretation = "normal" | "low" | "high" | "critical";

export function interpretLab(value: number, r: Pick<LabTest, "low" | "high" | "criticalLow" | "criticalHigh">): Interpretation {
  if ((r.criticalLow !== undefined && value < r.criticalLow) || (r.criticalHigh !== undefined && value > r.criticalHigh)) return "critical";
  if (r.low !== undefined && value < r.low) return "low";
  if (r.high !== undefined && value > r.high) return "high";
  return "normal";
}
