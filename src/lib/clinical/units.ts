// Converting an outside laboratory result into the unit this record uses.
// Only the pairs listed here are converted; any other unit is still refused, because a result read in the wrong unit
// drives kidney-function and drug-dose alerts from a wrong number. The original value and the factor are always kept
// in the result's note so a clinician can check the arithmetic.
//
// Sources:
//  - AMA Manual of Style, 11th ed., "Units of Measure", table of conventional-to-SI conversion factors
//    (creatinine 88.4, glucose 0.0555, cholesterol 0.0259, haemoglobin 10, enzymes 0.0167 µkat/L per U/L).
//  - HbA1c: IFCC-NGSP master equation, NGSP % = 0.09148 x IFCC mmol/mol + 2.152 (Hoelzel W et al., Clin Chem 2004;50:166-74).
//  - Urine albumin-to-creatinine ratio: 1 mg/mmol = 8.84 mg/g (creatinine 113.12 g/mol), as used in KDIGO 2012 CKD guideline, table 7.
import type { LabTest } from "./catalog";

// Same spelling rules as the HL7 reader: case, spaces, brackets, µ/u, * for ^, a leading "x".
export const unitKey = (u: string) => u.toLowerCase().replace(/[\s[\]{}_]/g, "").replace(/[µμ]/g, "u").replace(/²/g, "2").replace(/\*/g, "^").replace(/^x/, "");

interface Rule { from: string[]; convert: (v: number) => number; how: string }
const times = (f: number, how: string, ...from: string[]): Rule => ({ from, convert: (v) => v * f, how });
const same = (...from: string[]): Rule => times(1, "same quantity, another name for the unit", ...from);

// Keyed by LOINC code so a renamed test cannot pick up another test's factor.
const RULES: Record<string, Rule[]> = {
  "2160-0": [times(1 / 88.4, "÷ 88.4", "umol/L")], // creatinine
  "1558-6": [times(1 / 0.0555, "÷ 0.0555", "mmol/L")], // fasting glucose
  "13457-7": [times(1 / 0.0259, "÷ 0.0259", "mmol/L")], // LDL cholesterol
  "2093-3": [times(1 / 0.0259, "÷ 0.0259", "mmol/L")], // total cholesterol
  "718-7": [times(0.1, "÷ 10", "g/L")], // haemoglobin
  "4548-4": [{ from: ["mmol/mol"], convert: (v) => 0.09148 * v + 2.152, how: "× 0.09148 + 2.152 (IFCC to NGSP)" }], // HbA1c
  "9318-7": [times(8.84, "× 8.84", "mg/mmol")], // urine ACR
  "6690-2": [same("10^9/L", "G/L")], // white cells
  "777-3": [same("10^9/L", "G/L")], // platelets
  "3016-3": [same("uIU/mL", "mU/L", "uU/mL")], // TSH
  "1742-6": [same("IU/L"), times(1 / 0.0167, "÷ 0.0167", "ukat/L")], // ALT
  "1920-8": [same("IU/L"), times(1 / 0.0167, "÷ 0.0167", "ukat/L")], // AST
  "2823-3": [same("mEq/L")], // potassium: one charge, so mEq = mmol
  "2951-2": [same("mEq/L")], // sodium
};

const round3 = (v: number) => Number(v.toPrecision(3)); // three significant figures: no more precision than the original had

export interface Converted { value: number; note: string }

/** The value in the catalogue's unit, or null when this pair is not on the list (the caller then refuses the result). */
export function convertToCatalogue(test: Pick<LabTest, "loinc" | "unit" | "name">, value: number, unit: string): Converted | null {
  const key = unitKey(unit);
  const rule = RULES[test.loinc]?.find((r) => r.from.some((f) => unitKey(f) === key));
  if (!rule || !Number.isFinite(value)) return null;
  const raw = rule.convert(value);
  const out = raw === value ? value : round3(raw); // a unit that is only another name keeps every digit: 119.6 must not become 120 and lose its critical flag
  return { value: out, note: `Reported as ${value} ${unit.trim()}; converted to ${out} ${test.unit} (${rule.how}).` };
}
