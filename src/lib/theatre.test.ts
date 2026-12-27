import { describe, expect, it } from "vitest";
import { canCancel, canMove, canNote, dayRange, nextStep, noteReady, noteState, overlaps } from "./theatre";

const at = (h: number, m = 0) => new Date(2027, 0, 10, h, m);

describe("the three pauses of an operation", () => {
  it("come in order, and none is offered once the operation is finished or cancelled", () => {
    expect(nextStep({ status: "BOOKED" })).toBe("SIGN_IN");
    expect(nextStep({ status: "IN_THEATRE", signInAt: at(9) })).toBe("TIME_OUT");
    expect(nextStep({ status: "IN_THEATRE", signInAt: at(9), timeOutAt: at(9, 20) })).toBe("SIGN_OUT");
    expect(nextStep({ status: "DONE", signInAt: at(9), timeOutAt: at(9, 20), signOutAt: at(10) })).toBeNull();
    expect(nextStep({ status: "CANCELLED" })).toBeNull();
  });
  it("lets an operation be called off until the first cut, and moved only before it starts", () => {
    expect(canCancel({ status: "BOOKED" })).toBe(true);
    expect(canCancel({ status: "IN_THEATRE", signInAt: at(9) }), "anaesthetised but not cut").toBe(true);
    expect(canCancel({ status: "IN_THEATRE", signInAt: at(9), timeOutAt: at(9, 20) })).toBe(false);
    expect(canCancel({ status: "DONE" })).toBe(false);
    expect(canMove({ status: "BOOKED" })).toBe(true);
    expect(canMove({ status: "IN_THEATRE", signInAt: at(9) })).toBe(false);
  });
});

describe("theatre times", () => {
  it("clash when they overlap, and not when one ends as the other starts", () => {
    const first = { start: at(9), minutes: 60 };
    expect(overlaps(first, { start: at(9, 30), minutes: 30 })).toBe(true);
    expect(overlaps(first, { start: at(8), minutes: 180 }), "one inside the other").toBe(true);
    expect(overlaps(first, { start: at(10), minutes: 30 })).toBe(false);
    expect(overlaps(first, { start: at(8), minutes: 60 })).toBe(false);
  });
  it("reads a day from the address, and anything else as today", () => {
    const d = dayRange("2027-01-10", at(12));
    expect([d.key, d.previous, d.next, d.today]).toEqual(["2027-01-10", "2027-01-09", "2027-01-11", true]);
    expect(d.to.getTime() - d.from.getTime()).toBe(24 * 3_600_000);
    expect(dayRange("2027-01-31", at(12))).toMatchObject({ next: "2027-02-01", today: false, future: true });
    expect(dayRange("2027-01-09", at(12)).future).toBe(false);
    expect(d.future).toBe(false);
    for (const bad of [undefined, "", "tomorrow", "2027-13-45", "2027-01-10; drop"]) expect(dayRange(bad, at(12)).key).toBe("2027-01-10");
  });

  it("opens the operation note at the time out, and lets it be signed once it says what was found and done", () => {
    expect(canNote({ timeOutAt: null })).toBe(false);
    expect(canNote({ timeOutAt: at(9) })).toBe(true);
    expect(noteState({ timeOutAt: null }, null)).toBeNull();
    expect(noteState({ timeOutAt: at(9) }, null)).toBe("NONE");
    expect(noteState({ timeOutAt: at(9) }, { signedAt: null })).toBe("DRAFT");
    expect(noteState({ timeOutAt: at(9) }, { signedAt: at(11) })).toBe("SIGNED");
    expect(noteReady({ findings: "Indirect sac", performed: "Mesh repair" })).toBe(true);
    expect(noteReady({ findings: "  ", performed: "Mesh repair" })).toBe(false);
    expect(noteReady({ findings: "Indirect sac", performed: "ok" })).toBe(false);
  });
});
