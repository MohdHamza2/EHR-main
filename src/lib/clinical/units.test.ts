import { describe, expect, it } from "vitest";
import { findLabTest, interpretLab } from "./catalog";
import { convertToCatalogue } from "./units";

const t = (name: string) => findLabTest(name)!;

it("keeps every digit when only the unit's name changes, so a critical value stays critical", () => {
  expect(convertToCatalogue({ loinc: "2951-2", unit: "mmol/L", name: "Sodium" }, 119.6, "mEq/L")?.value).toBe(119.6);
  expect(convertToCatalogue({ loinc: "2823-3", unit: "mmol/L", name: "Potassium" }, 6.05, "mEq/L")?.value).toBe(6.05);
});

it("keeps every digit when only the decimal point moves, so a critical value stays critical", () => {
  // rounded to three figures these would read 20.0 and 7.00, on the safe side of the limit
  const platelets = convertToCatalogue(t("Platelets"), 19960, "/cumm")!.value;
  expect(platelets).toBe(19.96);
  expect(interpretLab(platelets, t("Platelets"))).toBe("critical");
  expect(convertToCatalogue(t("Platelets"), 0.1996, "lakhs/cumm")?.value).toBe(19.96);
  const hb = convertToCatalogue(t("Hemoglobin"), 69.96, "g/L")!.value;
  expect(hb).toBe(6.996);
  expect(interpretLab(hb, t("Hemoglobin"))).toBe("critical");
  expect(convertToCatalogue(t("Fasting glucose"), 4.004, "g/L")?.value).toBe(400.4);
  // and no binary noise: 1.1 x 100 and 2.55 x 100 are not whole numbers in floating point
  expect(convertToCatalogue(t("Fasting glucose"), 1.1, "g/L")?.value).toBe(110);
  expect(convertToCatalogue(t("Platelets"), 2.55, "lakh/cumm")?.value).toBe(255);
});

it("writes a note that reads well when the test has no unit of its own", () => {
  expect(convertToCatalogue(t("INR"), 2.5, "{INR}")).toEqual({ value: 2.5, renamed: true, note: "Reported as 2.5 {INR}; converted to 2.5 (same quantity, another name for the unit)." });
});

it("says when the unit was only renamed, so the callers know the sender's range still fits", () => {
  expect(convertToCatalogue(t("Platelets"), 420, "10^9/L")?.renamed).toBe(true);
  expect(convertToCatalogue(t("Platelets"), 420000, "/uL")?.renamed).toBe(false);
  expect(convertToCatalogue(t("Creatinine"), 168, "umol/L")?.renamed).toBe(false);
});

describe("converting outside results", () => {
  // Worked values from the AMA table and the NGSP conversion table (48 mmol/mol = 6.5 %, 53 = 7.0 %).
  it.each([
    ["Creatinine", 88.4, "µmol/L", 1],
    ["Creatinine", 168, "umol/l", 1.9],
    ["Fasting glucose", 5.55, "mmol/L", 100],
    ["Total cholesterol", 5.18, "mmol/L", 200],
    ["LDL cholesterol", 2.59, "mmol/L", 100],
    ["Hemoglobin", 135, "g/L", 13.5],
    ["HbA1c", 48, "mmol/mol", 6.54],
    ["HbA1c", 53, "mmol/mol", 7],
    ["Urine ACR", 3.4, "mg/mmol", 30.1],
    ["Platelets", 250, "x10^9/L", 250],
    ["Potassium", 4.2, "mEq/L", 4.2],
    ["ALT", 0.67, "µkat/L", 40.1],
    // 1.40: decimal shifts, other names from the UCUM tables, and the counts Indian laboratories print
    ["Fasting glucose", 0.95, "g/L", 95],
    ["Total cholesterol", 2, "g/L", 200],
    ["LDL cholesterol", 1.3, "g/L", 130],
    ["Creatinine", 12, "mg/L", 1.2],
    ["Hemoglobin", 13.5, "g%", 13.5],
    ["HbA1c", 6.5, "%{Hb}", 6.5],
    ["WBC", 7500, "cells/cumm", 7.5],
    ["WBC", 11450, "/µL", 11.45],
    ["WBC", 7500, "{cells}/uL", 7.5],
    ["WBC", 7.5, "10³/µL", 7.5],
    ["WBC", 7.5, "x10^3/cumm", 7.5],
    ["Platelets", 250000, "/mm³", 250],
    ["Platelets", 2.5, "lakhs/cumm", 250],
    ["Platelets", 1.5, "Lakh / cu mm", 150],
    ["INR", 2.5, "ratio", 2.5],
    ["Urine ACR", 30, "mg/g{creat}", 30],
    ["Urine ACR", 30, "µg/mg", 30],
    ["Urine ACR", 3.4, "mg/mmol{creat}", 30.1],
    ["eGFR", 58, "mL/min/1.73 m^2", 58],
    ["INR", 2.5, "1", 2.5],
    ["WBC", 7500, "10^6/L", 7.5],
    ["HbA1c", 6.5, "%{Hemoglobin}", 6.5],
    ["Urine ACR", 30, "ug/mg{creat}", 30],
    ["Platelets", 2.5, "lakh/uL", 250],
    ["Platelets", 2.5, "Lakhs/mm3", 250],
    ["Platelets", 2.5, "lakh/mm3", 250],
    ["Platelets", 2.5, "lakhs/uL", 250],
    ["Platelets", 250, "10⁹/L", 250],
    ["Platelets", 250, "G/L", 250],
    ["WBC", 7.5, "10^3/mm3", 7.5],
    ["WBC", 7.5, "10³/mm³", 7.5],
    ["WBC", 7500, "/mm3", 7.5],
    ["WBC", 7500, "/cumm", 7.5],
    ["WBC", 7500, "cells/uL", 7.5],
    ["WBC", 7500, "cells/mm3", 7.5],
    ["WBC", 7500, "cells/mm³", 7.5],
  ])("%s %s %s -> %s", (name, value, unit, expected) => {
    const r = convertToCatalogue(t(name), value, unit);
    expect(r?.value).toBeCloseTo(expected, 1);
    expect(r?.note).toContain(`Reported as ${value} ${unit}`);
  });

  it("refuses a pair that is not on the list", () => {
    expect(convertToCatalogue(t("Creatinine"), 1.2, "g/L")).toBeNull();
    expect(convertToCatalogue(t("Potassium"), 4.2, "mg/dL")).toBeNull();
    expect(convertToCatalogue(t("Fasting glucose"), 5.5, "")).toBeNull();
    expect(convertToCatalogue(t("INR"), 14, "s")).toBeNull(); // seconds are a prothrombin time, not an INR
    expect(convertToCatalogue({ loinc: "0000-0", unit: "mg/dL", name: "Unlisted" }, 2.5, "mmol/L")).toBeNull(); // no rule for this test at all
  });

  it("refuses a unit that could mean two things, or is another quantity", () => {
    expect(convertToCatalogue(t("Hemoglobin"), 8.4, "mmol/L")).toBeNull(); // single chain or whole molecule: a factor of four apart
    expect(convertToCatalogue(t("eGFR"), 58, "mL/min")).toBeNull(); // not adjusted to body surface
    expect(convertToCatalogue(t("WBC"), 0.075, "lakhs/cumm")).toBeNull(); // white cells are not printed in lakhs
  });

  it("converts a laboratory message's result only when its code confirms the test", () => {
    // the name "WBC" matched, but the code is not this record's blood count: per microlitre is how other fluids are counted too
    expect(convertToCatalogue(t("WBC"), 8000, "/uL", "26465-5")).toBeNull();
    expect(convertToCatalogue(t("WBC"), 8000, "/uL", "6690-2")?.value).toBe(8);
    expect(convertToCatalogue(t("WBC"), 8000, "/uL")?.value).toBe(8); // typed by a person reading the report
    // a result in moles has its own code, and only for that unit
    expect(convertToCatalogue(t("Creatinine"), 168, "umol/L", "14682-9")?.value).toBe(1.9);
    expect(convertToCatalogue(t("Creatinine"), 168, "umol/L", "2160-0")?.value).toBe(1.9);
    expect(convertToCatalogue(t("Creatinine"), 12, "mg/L", "14682-9")).toBeNull();
    expect(convertToCatalogue(t("Fasting glucose"), 5.55, "mmol/L", "14771-0")?.value).toBe(100);
    expect(convertToCatalogue(t("Total cholesterol"), 5.18, "mmol/L", "14647-2")?.value).toBe(200);
    expect(convertToCatalogue(t("LDL cholesterol"), 2.59, "mmol/L", "39469-2")?.value).toBe(100);
    expect(convertToCatalogue(t("LDL cholesterol"), 2.59, "mmol/L", "14647-2")).toBeNull(); // total cholesterol's code
    expect(convertToCatalogue(t("Creatinine"), 168, "umol/L", "")).toBeNull(); // no code confirms nothing
    expect(convertToCatalogue(t("Platelets"), 2.5, "lakhs/cumm", "")).toBeNull();
    expect(convertToCatalogue(t("HbA1c"), 48, "mmol/mol", "")).toBeNull();
    expect(convertToCatalogue(t("ALT"), 0.67, "ukat/L", "")).toBeNull();
    // a unit that is only another name is the unit itself: a critical potassium must not wait on a list for want of a code
    expect(convertToCatalogue(t("Potassium"), 6.8, "mEq/L", "")?.value).toBe(6.8);
    expect(convertToCatalogue(t("Potassium"), 6.8, "mEq/L", "6298-4")?.value).toBe(6.8);
  });

  it("never applies one test's factor to another", () => {
    // mmol/L means glucose ÷ 0.0555 for glucose, and nothing at all for creatinine.
    expect(convertToCatalogue(t("Creatinine"), 5.5, "mmol/L")).toBeNull();
  });
});
