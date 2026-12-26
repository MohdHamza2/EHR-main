import { describe, expect, it } from "vitest";
import { canStep, VISIT_STEPS, VISIT_WORDS } from "./visit-status";

describe("the steps a visit can take", () => {
  it("lets a wrong click be put right, and keeps a visit that was held as held", () => {
    expect(canStep("BOOKED", "ARRIVED") && canStep("ARRIVED", "FULFILLED")).toBe(true);
    expect(canStep("ARRIVED", "BOOKED") && canStep("NOSHOW", "BOOKED") && canStep("CANCELLED", "BOOKED")).toBe(true);
    expect(canStep("ARRIVED", "CANCELLED"), "the way out when the visit cannot go back to booked").toBe(true);
    expect(Object.keys(VISIT_WORDS).filter((to) => canStep("FULFILLED", to)), "nothing follows a visit that was done").toEqual([]);
    expect(canStep("BOOKED", "FULFILLED"), "not done without having arrived").toBe(false);
    expect(canStep("CANCELLED", "ARRIVED") || canStep("NOSHOW", "FULFILLED") || canStep("REQUESTED", "BOOKED") || canStep("BOOKED", "BOOKED")).toBe(false);
    expect(canStep("NOT_A_STATUS", "BOOKED")).toBe(false);
  });
  it("names every status it mentions", () => {
    for (const [from, steps] of Object.entries(VISIT_STEPS)) for (const [to] of steps) expect(VISIT_WORDS[from] && VISIT_WORDS[to], `${from} to ${to}`).toBeTruthy();
  });
});
