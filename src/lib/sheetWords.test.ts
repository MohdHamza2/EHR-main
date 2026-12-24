import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SHEET_WORDS, sheetWord } from "./sheetWords";

describe("the fixed phrases on printed papers", () => {
  it("has a phrase for every fixed heading the sheets print, and none is left as plain English", () => {
    const sheet = readFileSync("src/components/print/sheet.tsx", "utf8");
    const marked = [...sheet.matchAll(/<Bi lang=\{lang\}>([^<{]+)<\/Bi>/g), ...sheet.matchAll(/\btitle="([^"]+)"/g)].map((m) => m[1]);
    expect(marked.length).toBeGreaterThan(20);
    expect(marked.filter((m) => !Object.hasOwn(SHEET_WORDS, m))).toEqual([]);
    expect([...sheet.matchAll(/<dt className="hint">([A-Za-z][^<]*)<\/dt>/g)].map((m) => m[1]), "a label written without its second language").toEqual([]);
  });
  it("gives every phrase in both languages, each in its own script, so none is put in the wrong column", () => {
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
