import { describe, expect, it } from "vitest";
import { blocking, checkPrescription, ingredients, type SafetyContext } from "./medSafety";

const ctx = (over: Partial<SafetyContext> = {}): SafetyContext => ({ activeMedications: [], allergies: [], conditionCodes: [], ...over });
const titles = (drug: string, c: Partial<SafetyContext> = {}) => checkPrescription(drug, ctx(c)).map((a) => a.title);

describe("ingredient parsing", () => {
  it("strips form, strength and sig", () => {
    expect(ingredients("Tab. Amoxicillin 500 mg TDS x 5 days")).toEqual(["amoxicillin"]);
    expect(ingredients("Metformin SR 1000mg")).toEqual(["metformin"]);
    expect(ingredients("isosorbide mononitrate 30 mg")).toEqual(["isosorbide mononitrate"]);
  });
  it("resolves brands and combinations, including Indian brands", () => {
    expect(ingredients("Dolo 650")).toEqual(["paracetamol"]);
    expect(ingredients("Combiflam")).toEqual(["ibuprofen", "paracetamol"]);
    expect(ingredients("Augmentin 625")).toEqual(["amoxicillin", "clavulanate"]);
    expect(ingredients("ibuprofen + paracetamol")).toEqual(["ibuprofen", "paracetamol"]);
  });
});

describe("drug-drug interactions", () => {
  it("blocks nitrate with PDE5 inhibitor in either order", () => {
    const a = checkPrescription("sildenafil 50 mg", ctx({ activeMedications: ["Isosorbide mononitrate 30 mg"] }));
    expect(a[0]).toMatchObject({ severity: "contraindicated", kind: "interaction" });
    expect(titles("nitroglycerin", { activeMedications: ["Viagra"] })).toContain("Nitrate with PDE5 inhibitor");
  });
  it("flags warfarin with an NSAID hidden inside a brand combination", () => {
    expect(titles("Combiflam", { activeMedications: ["Warfarin 5 mg"] })).toContain("Warfarin with NSAID");
  });
  it("flags ACE inhibitor with spironolactone and statin with clarithromycin", () => {
    expect(titles("spironolactone 25 mg", { activeMedications: ["Ramipril 5 mg"] })).toContain("ACE inhibitor with potassium-sparing diuretic");
    expect(titles("clarithromycin 500 mg", { activeMedications: ["Simvastatin 40 mg"] })).toContain("Statin with strong CYP3A4 inhibitor");
  });
  it("flags two different QT-prolonging drugs but not one drug against itself", () => {
    expect(titles("ondansetron", { activeMedications: ["azithromycin"] })).toContain("Two QT-prolonging medicines");
    expect(titles("ondansetron", { activeMedications: ["ondansetron"] })).not.toContain("Two QT-prolonging medicines");
  });
  it("detects the triple whammy across three separate orders", () => {
    expect(titles("ibuprofen 400 mg", { activeMedications: ["Telma 40", "Furosemide 40 mg"] })).toContain("Triple whammy: ACE inhibitor/ARB + diuretic + NSAID");
  });
  it("stays silent for an unrelated pair, so alerts keep their meaning", () => {
    expect(checkPrescription("paracetamol 500 mg", ctx({ activeMedications: ["Amlodipine 5 mg", "Metformin 500 mg"] }))).toEqual([]);
  });
});

describe("allergies", () => {
  it("blocks the same drug and the same class", () => {
    expect(checkPrescription("Amoxicillin 500 mg", ctx({ allergies: ["Amoxicillin"] }))[0]).toMatchObject({ kind: "allergy", severity: "contraindicated" });
    expect(checkPrescription("Augmentin 625", ctx({ allergies: ["Penicillin"] }))[0]).toMatchObject({ kind: "allergy", severity: "contraindicated" });
    expect(checkPrescription("ibuprofen", ctx({ allergies: ["Aspirin"] }))[0]).toMatchObject({ kind: "allergy", severity: "contraindicated" });
  });
  it("warns, without blocking, for a cephalosporin in penicillin allergy", () => {
    const a = checkPrescription("cefixime 200 mg", ctx({ allergies: ["Penicillin"] }));
    expect(a).toHaveLength(1);
    expect(blocking(a)).toHaveLength(0);
  });
  it("ignores unrelated allergies", () => {
    expect(checkPrescription("metformin", ctx({ allergies: ["Peanuts", "Latex"] }))).toEqual([]);
  });
});

describe("patient context", () => {
  it("applies the metformin eGFR thresholds", () => {
    expect(checkPrescription("metformin 500 mg", ctx({ egfr: 25 }))[0]).toMatchObject({ kind: "renal", severity: "contraindicated" });
    expect(checkPrescription("metformin 500 mg", ctx({ egfr: 40 }))[0]).toMatchObject({ kind: "renal", severity: "moderate" });
    expect(checkPrescription("metformin 500 mg", ctx({ egfr: 75 }))).toEqual([]);
  });
  it("grades NSAID risk by kidney function", () => {
    expect(checkPrescription("diclofenac", ctx({ egfr: 28 }))[0].severity).toBe("major");
    expect(checkPrescription("diclofenac", ctx({ egfr: 50 }))[0].severity).toBe("moderate");
  });
  it("blocks teratogens in pregnancy by flag or by ICD-10 code", () => {
    expect(titles("ramipril", { pregnant: true })).toContain("Avoid in pregnancy");
    expect(titles("warfarin", { conditionCodes: ["Z34.90"] })).toContain("Avoid in pregnancy");
    expect(titles("paracetamol", { pregnant: true })).toEqual([]);
  });
  it("applies condition rules", () => {
    expect(titles("propranolol", { conditionCodes: ["J45.909"] })).toContain("Non-selective beta-blocker in asthma");
    expect(titles("naproxen", { conditionCodes: ["I50.9"] })).toContain("NSAID in heart failure");
    expect(titles("metoprolol", { conditionCodes: ["J45.909"] })).toEqual([]);
  });
  it("applies age rules at both ends of life", () => {
    expect(titles("aspirin 75 mg", { ageYears: 9 })).toContain("Aspirin under 16");
    expect(titles("tramadol", { ageYears: 10 })).toContain("Codeine or tramadol under 12");
    expect(titles("diazepam 5 mg", { ageYears: 78 })).toContain("Potentially inappropriate in adults 65 and over");
    expect(titles("diazepam 5 mg", { ageYears: 40 })).toEqual([]);
  });
});

describe("duplicates and ordering", () => {
  it("flags the same ingredient under a different name", () => {
    expect(titles("Dolo 650", { activeMedications: ["Paracetamol 500 mg"] })).toContain("Already prescribed");
  });
  it("flags two drugs of one class", () => {
    expect(titles("naproxen", { activeMedications: ["ibuprofen 400 mg"] })).toContain("Two medicines from the same class (nsaid)");
  });
  it("sorts the most dangerous alert first", () => {
    const a = checkPrescription("ibuprofen", ctx({ allergies: ["Aspirin"], egfr: 50 }));
    expect(a.map((x) => x.severity)).toEqual(["contraindicated", "moderate"]);
  });
});
