import { describe, expect, it } from "vitest";
import { sameMedicine } from "./medicine";

describe("matching a shelf pack to a prescription", () => {
  it("accepts the same drug and strength however it is spaced or abbreviated", () => {
    expect(sameMedicine("Paracetamol 500 mg tablet", "paracetamol 500mg tab")).toBe(true);
    expect(sameMedicine("Salbutamol 100 mcg inhaler", "Salbutamol 100 mcg inhaler")).toBe(true);
    expect(sameMedicine("Amoxicillin 250 mg/5 ml suspension", "Amoxicillin 250mg/5ml syrup")).toBe(true);
    expect(sameMedicine("Levothyroxine 12.50 mcg tablet", "Levothyroxine 12.5 mcg tablet")).toBe(true);
  });
  it("refuses another strength of the same drug", () => {
    expect(sameMedicine("Metformin 1000 mg tablet", "Metformin 500 mg tablet")).toBe(false);
    expect(sameMedicine("Warfarin 5 mg tablet", "Warfarin 1 mg tablet")).toBe(false);
    expect(sameMedicine("Morphine 10 mg tablet", "Morphine 10 mcg tablet")).toBe(false);
  });
  it("refuses a different drug that starts with the same word", () => {
    expect(sameMedicine("Insulin lispro 100 units/ml", "Insulin glargine 100 units/ml")).toBe(false);
    expect(sameMedicine("Metoprolol tartrate 50 mg tablet", "Metoprolol succinate 50 mg tablet")).toBe(false);
  });
  it("offers nothing when the prescription or the pack has no strength", () => {
    expect(sameMedicine("Amoxicillin 500 mg capsule", "Amoxicillin")).toBe(false);
    expect(sameMedicine("Paracetamol tablet", "Paracetamol tablet")).toBe(false);
  });
});
