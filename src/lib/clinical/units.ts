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
//  - Other names for the same unit: Unified Code for Units of Measure (ucum-essence.xml: "g%", gram percent, = 1 g/dL) and the
//    HL7 FHIR R4 value set "Common UCUM units", which lists {INR}, {ratio}, mg/g{creat}, ug/mg{creat}, mg/mmol{creat}, /uL, /mm3,
//    {cells}/uL, 10*6/L, %{Hb} and %{Hemoglobin}. A note in curly braces says what was counted; it does not change the unit.
//    The spellings without braces (INR, ratio, cells/uL) are not in that list: they match because unitKey drops the braces.
//    "ug/mg" is mg/g by SI prefixes; "1" is UCUM's unit for a plain number; "G/L" is giga (10^9) per litre.
//  - The code a result in moles properly arrives under: LOINC gives a substance concentration its own code. 14682-9 creatinine,
//    14771-0 fasting glucose, 14647-2 cholesterol and 39469-2 LDL cholesterol by calculation, each "[Moles/volume] in Serum or
//    Plasma" (names as listed in the CH LAB-Order value set "Top 2000 lab observations (SI)"). The codes for HbA1c in mmol/mol
//    and urine ACR in mg/mmol were not confirmed, so a message converts those only under this record's own code.
//  - Moving the decimal point (g/L, mg/L, cells per microlitre): SI prefixes, and 1 L = 1 dm³ so 1 µL = 1 mm³
//    (BIPM, The International System of Units, 9th ed.).
//  - "cumm" (cubic millimetre) and platelets in lakh: not in any standard. 1 lakh = 100,000, so 1.5 lakh/cumm = 150 x 10^3/µL.
//    The only source is how Indian laboratories print it: a range of "1.5 - 4.5 lakh/cumm" for 150,000 - 450,000 per microlitre
//    (a laboratory's own page: Redcliffe Labs, "Platelet count: normal range"). A laboratory lead should confirm these spellings.
//
// Refused on purpose:
//  - Haemoglobin in mmol/L. Two conventions are in use, one counting the single chain (factor 0.6206, range about 7 - 11) and one
//    the whole molecule (about 2 - 3): Lodemann P et al., Ann Hematol 2010;89:209, doi:10.1007/s00277-009-0791-x. The unit alone
//    does not say which, and the wrong one is out by a factor of four.
//  - eGFR in plain mL/min: not adjusted to body surface, so not the same quantity.
import type { LabTest } from "./catalog";

// Same spelling rules as the HL7 reader: case, spaces, brackets, µ/u, * for ^, a leading "x".
export const unitKey = (u: string) => u.toLowerCase().replace(/[\s[\]{}_]/g, "").replace(/[µμ]/g, "u").replace(/²/g, "2").replace(/\*/g, "^").replace(/^x/, "");

interface Rule { from: string[]; convert: (v: number) => number; how: string; renamed?: true; code?: string }
const round3 = (v: number) => Number(v.toPrecision(3)); // three significant figures: a factor adds no precision the original did not have
const times = (f: number, how: string, ...from: string[]): Rule => ({ from, convert: (v) => round3(v * f), how });
// A power of ten only moves the decimal point, so every digit is kept: 19,960 /µL must stay 19.96 and critical, not become 20.0.
// toPrecision(12) takes off binary noise only (1.1 x 100 is 110.00000000000001).
const shift = (pow: number, how: string, ...from: string[]): Rule => ({ from, convert: (v) => Number((v * 10 ** pow).toPrecision(12)), how });
// A unit that is only another name keeps every digit: 119.6 must not become 120 and lose its critical flag.
const same = (...from: string[]): Rule => ({ from, convert: (v) => v, how: "same quantity, another name for the unit", renamed: true });

const under = (code: string, rule: Rule): Rule => ({ ...rule, code }); // the other LOINC code this unit properly arrives under

const THOUSANDS = ["10^9/L", "10⁹/L", "G/L", "10³/uL", "10^3/mm3", "10³/mm³", "10^3/cumm"]; // all 10^3 per microlitre
const PER_UL = ["/uL", "/mm3", "/mm³", "/cumm", "cells/uL", "cells/mm3", "cells/mm³", "cells/cumm", "10^6/L"]; // single cells per microlitre
const LAKH = ["lakh/cumm", "lakhs/cumm", "lakh/mm3", "lakhs/mm3", "lakh/uL", "lakhs/uL"];

// Keyed by LOINC code so a renamed test cannot pick up another test's factor.
const RULES: Record<string, Rule[]> = {
  "2160-0": [under("14682-9", times(1 / 88.4, "÷ 88.4", "umol/L")), shift(-1, "÷ 10", "mg/L")], // creatinine
  "1558-6": [under("14771-0", times(1 / 0.0555, "÷ 0.0555", "mmol/L")), shift(2, "× 100", "g/L")], // fasting glucose
  "13457-7": [under("39469-2", times(1 / 0.0259, "÷ 0.0259", "mmol/L")), shift(2, "× 100", "g/L")], // LDL cholesterol
  "2093-3": [under("14647-2", times(1 / 0.0259, "÷ 0.0259", "mmol/L")), shift(2, "× 100", "g/L")], // total cholesterol
  "718-7": [shift(-1, "÷ 10", "g/L"), same("g%")], // haemoglobin; mmol/L is refused, see above
  "4548-4": [{ from: ["mmol/mol"], convert: (v) => round3(0.09148 * v + 2.152), how: "× 0.09148 + 2.152 (IFCC to NGSP)" }, same("%{Hb}", "%{Hemoglobin}")], // HbA1c
  "9318-7": [times(8.84, "× 8.84", "mg/mmol", "mg/mmol{creat}"), same("mg/g{creat}", "ug/mg", "ug/mg{creat}")], // urine ACR
  "6690-2": [same(...THOUSANDS), shift(-3, "÷ 1000", ...PER_UL)], // white cells
  "777-3": [same(...THOUSANDS), shift(-3, "÷ 1000", ...PER_UL), shift(2, "× 100", ...LAKH)], // platelets
  "6301-6": [same("INR", "ratio", "1")], // INR is a plain number; laboratories send it with one of these as its unit
  "98979-8": [same("mL/min/1.73m^2")], // eGFR; plain mL/min is refused, see above
  "3016-3": [same("uIU/mL", "mU/L", "uU/mL")], // TSH
  "1742-6": [same("IU/L"), times(1 / 0.0167, "÷ 0.0167", "ukat/L")], // ALT
  "1920-8": [same("IU/L"), times(1 / 0.0167, "÷ 0.0167", "ukat/L")], // AST
  "2823-3": [same("mEq/L")], // potassium: one charge, so mEq = mmol
  "2951-2": [same("mEq/L")], // sodium
};

/** `renamed`: the unit was only another name, so a reference range sent with the result is still in the right unit. */
export interface Converted { value: number; note: string; renamed: boolean }

/**
 * The value in the catalogue's unit, or null when this pair is not on the list (the caller then refuses the result).
 * `sentAs` is the LOINC code a laboratory's message gave, "" when it gave none. The test was matched by its name, and a name does
 * not say which sample was measured (white cells in spinal fluid, creatinine in urine). So a unit that needs arithmetic is then
 * converted only when the code is this test's own or the one this unit properly arrives under. A unit that is only another name
 * is treated as the unit itself, whatever the code: a critical potassium in mEq/L must not wait on a list for want of a code.
 */
export function convertToCatalogue(test: Pick<LabTest, "loinc" | "unit" | "name">, value: number, unit: string, sentAs?: string): Converted | null {
  const key = unitKey(unit);
  const rule = RULES[test.loinc]?.find((r) => r.from.some((f) => unitKey(f) === key));
  if (!rule || !Number.isFinite(value)) return null;
  if (sentAs !== undefined && !rule.renamed && sentAs !== test.loinc && sentAs !== rule.code) return null;
  const out = rule.convert(value);
  return { value: out, renamed: !!rule.renamed, note: `Reported as ${value} ${unit.trim()}; converted to ${out}${test.unit && ` ${test.unit}`} (${rule.how}).` };
}
