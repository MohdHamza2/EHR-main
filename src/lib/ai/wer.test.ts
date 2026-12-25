import { describe, expect, it } from "vitest";
import { charErrorRate, wordErrorRate } from "./wer";

describe("word error rate", () => {
  it("ignores case and punctuation, and counts each wrong, missing or extra word", () => {
    expect(wordErrorRate("Start metformin, twice a day.", "start Metformin twice a day")).toBe(0);
    expect(wordErrorRate("start metformin twice a day", "start met forming twice a day")).toBe(2 / 5); // one word heard as two
    expect(wordErrorRate("no fever", "no")).toBe(0.5);
    expect(wordErrorRate("no fever", "")).toBe(1);
    expect(wordErrorRate("", "")).toBe(0);
  });
  it("compares Indian scripts word by word, keeping vowel signs", () => {
    expect(wordErrorRate("रोगी को बुखार है।", "रोगी को बुखार है")).toBe(0);
    expect(wordErrorRate("రోగికి జ్వరం ఉంది", "రోగికి జ్వరం లేదు")).toBeCloseTo(1 / 3);
    expect(wordErrorRate("क्\u200dष नर्\u200cस", "क्ष नर्स"), "an invisible joiner does not split or change a word").toBe(0);
  });
  it("counts characters when asked, so one wrong vowel sign is not a whole wrong word", () => {
    expect(charErrorRate("no fever", "no fever.")).toBe(0);
    expect(charErrorRate("fever", "fevar")).toBe(1 / 5);
    expect(wordErrorRate("జ్వరం ఉంది", "జ్వరము ఉంది")).toBe(1 / 2);
    expect(charErrorRate("జ్వరం ఉంది", "జ్వరము ఉంది"), "ం heard as ము: two edits in nine characters").toBeCloseTo(2 / 9);
    expect(charErrorRate("", "x")).toBe(1);
  });
});
