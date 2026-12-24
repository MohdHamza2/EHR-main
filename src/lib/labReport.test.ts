import { describe, expect, it } from "vitest";
import { findReportTest, isolatesOf, isSusceptibility, kindOf, parseIsolates } from "./labReport";

describe("a laboratory report in words", () => {
  it("reads organisms and sensitivities as the bench types them", () => {
    const r = parseIsolates("Escherichia coli | >100,000 CFU/mL\nampicillin R\nnitrofurantoin: S 16\nco-trimoxazole sdd <=2/38\n\nKlebsiella pneumoniae\nmeropenem S");
    expect(r).toEqual({ isolates: [
      { organism: "Escherichia coli", quantity: ">100,000 CFU/mL", susceptibilities: [{ antibiotic: "ampicillin", result: "R", mic: undefined }, { antibiotic: "nitrofurantoin", result: "S", mic: "16" }, { antibiotic: "co-trimoxazole", result: "SDD", mic: "<=2/38" }] },
      { organism: "Klebsiella pneumoniae", quantity: undefined, susceptibilities: [{ antibiotic: "meropenem", result: "S", mic: undefined }] },
    ] });
    expect(parseIsolates("")).toEqual({ isolates: [] });
  });

  it("refuses a sensitivity with no organism above it, and a name too short to be one", () => {
    expect(parseIsolates("ampicillin R")).toMatchObject({ problem: expect.stringContaining("no organism") });
    expect(parseIsolates("E\nampicillin R")).toMatchObject({ problem: expect.stringContaining("at least two letters") });
    expect(parseIsolates(Array.from({ length: 11 }, (_, i) => `Organism ${i}`).join("\n"))).toHaveProperty("problem");
  });

  it("names the kind of report from the test, and knows a sensitivity flag from an ordinary one", () => {
    expect(kindOf("Urine culture and sensitivity", false)).toBe("CULTURE");
    expect(kindOf("Microbiology", true)).toBe("CULTURE");
    expect(kindOf("Gram stain", false)).toBe("MICROSCOPY");
    expect(kindOf("Sputum AFB smear", false)).toBe("MICROSCOPY");
    expect(kindOf("Histopathology", false)).toBe("NARRATIVE");
    expect(["S", "i", "R", "SDD", "NS"].every(isSusceptibility)).toBe(true);
    expect(["H", "L", "N", "A", "HH", ""].some(isSusceptibility)).toBe(false);
    expect(findReportTest("gram stain")).toBe("Gram stain");
    expect(findReportTest("Potassium")).toBeUndefined();
  });

  it("reads stored organisms back, and anything that is not one as none", () => {
    expect(isolatesOf([{ organism: "Escherichia coli", susceptibilities: [{ antibiotic: "ampicillin", result: "R" }] }])).toHaveLength(1);
    expect(isolatesOf([{ organism: "Escherichia coli", susceptibilities: [{ antibiotic: "ampicillin", result: "resistant" }] }])).toEqual([]);
    expect(isolatesOf("nonsense")).toEqual([]);
  });
});
