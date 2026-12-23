import { describe, expect, it } from "vitest";
import { findLabTest } from "./catalog";
import { convertToCatalogue } from "./units";

const t = (name: string) => findLabTest(name)!;

it("keeps every digit when only the unit's name changes, so a critical value stays critical", () => {
  expect(convertToCatalogue({ loinc: "2951-2", unit: "mmol/L", name: "Sodium" }, 119.6, "mEq/L")?.value).toBe(119.6);
  expect(convertToCatalogue({ loinc: "2823-3", unit: "mmol/L", name: "Potassium" }, 6.05, "mEq/L")?.value).toBe(6.05);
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
  ])("%s %s %s -> %s", (name, value, unit, expected) => {
    const r = convertToCatalogue(t(name), value, unit);
    expect(r?.value).toBeCloseTo(expected, 1);
    expect(r?.note).toContain(`Reported as ${value} ${unit}`);
  });

  it("refuses a pair that is not on the list", () => {
    expect(convertToCatalogue(t("Creatinine"), 1.2, "mg/L")).toBeNull();
    expect(convertToCatalogue(t("Potassium"), 4.2, "mg/dL")).toBeNull();
    expect(convertToCatalogue(t("Fasting glucose"), 5.5, "")).toBeNull();
    expect(convertToCatalogue(t("INR"), 2.5, "ratio")).toBeNull(); // no rule for this test at all
  });

  it("never applies one test's factor to another", () => {
    // mmol/L means glucose ÷ 0.0555 for glucose, and nothing at all for creatinine.
    expect(convertToCatalogue(t("Creatinine"), 5.5, "mmol/L")).toBeNull();
  });
});
