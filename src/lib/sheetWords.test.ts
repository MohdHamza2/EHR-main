import { describe, expect, it } from "vitest";
import { SHEET_WORDS, sheetWord } from "./sheetWords";

describe("the fixed phrases on printed papers", () => {
  it("has every phrase in both languages, each in its own script, so one cannot be left out or put in the wrong column", () => {
    for (const [english, [hi, te]] of Object.entries(SHEET_WORDS)) {
      expect(hi, english).toMatch(/[\u0900-\u097F]/);
      expect(hi, english).not.toMatch(/[\u0C00-\u0C7F]/);
      expect(te, english).toMatch(/[\u0C00-\u0C7F]/);
      expect(te, english).not.toMatch(/[\u0900-\u097F]/);
    }
  });
  it("keeps Amount and Total apart, and gives nothing for English or for words that are not fixed phrases", () => {
    for (const lang of ["hi", "te"] as const) expect(sheetWord(lang, "Amount")).not.toBe(sheetWord(lang, "Total"));
    expect(sheetWord(undefined, "Patient")).toBeUndefined();
    expect(sheetWord("te", "Chest pain since morning")).toBeUndefined();
    expect(sheetWord("hi", "Patient")).toBe("मरीज़");
  });
});
