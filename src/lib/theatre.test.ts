import { describe, expect, it } from "vitest";
import { canCount, canImplant, countState, countWords, implantExpired, stampAfter, standingSince } from "./theatre";
import { asaLabel, prepNeeds, canCancel, canMove, canPrepare, noneAsk, openedBy, openingsSeen, paperNote, paperOld, plannedAs, stampPast, preparationStale, canNameAnaesthetist, canNote, canRecord, canSignRecord, dayRange, needsAnaesthetist, nextStep, noteReady, noteState, overlaps, recordReady, recordState } from "./theatre";

const at = (h: number, m = 0) => new Date(2027, 0, 10, h, m);

describe("the three pauses of an operation", () => {
  it("come in order, and none is offered once the operation is finished or cancelled", () => {
    expect(nextStep({ status: "BOOKED" })).toBe("SIGN_IN");
    expect(nextStep({ status: "IN_THEATRE", signInAt: at(9) })).toBe("TIME_OUT");
    expect(nextStep({ status: "IN_THEATRE", signInAt: at(9), timeOutAt: at(9, 20) })).toBe("SIGN_OUT");
    expect(nextStep({ status: "DONE", signInAt: at(9), timeOutAt: at(9, 20), signOutAt: at(10) })).toBeNull();
    expect(nextStep({ status: "CANCELLED" })).toBeNull();
  });
  it("lets the patient be told how to prepare while the operation is to come, and knows words written for another time", () => {
    expect(["BOOKED", "IN_THEATRE", "DONE", "CANCELLED"].filter((status) => canPrepare({ status }))).toEqual(["BOOKED"]);
    const words = { preparation: "Come at 7", preparationFor: at(9), preparationTheatreId: "t1", start: at(9), theatreId: "t1" };
    expect(preparationStale(words)).toBe(false);
    expect(preparationStale({ ...words, start: at(9, 1) }), "moved by a minute").toBe(true);
    expect(preparationStale({ ...words, theatreId: "t2" }), "another theatre at the same time").toBe(true);
    expect(preparationStale({ ...words, preparationFor: null }), "no record of the time they were written for: not vouched for").toBe(true);
    expect(preparationStale({ ...words, preparationTheatreId: null }), "nor of the theatre").toBe(true);
    expect(preparationStale({ ...words, preparation: null, start: at(10), theatreId: "t2" }), "nothing written is not out of date").toBe(false);
    const shown = plannedAs({ start: at(9), theatreId: "t1" });
    expect([plannedAs({ start: at(9, 1), theatreId: "t1" }), plannedAs({ start: at(9), theatreId: "t2" })].includes(shown), "another time or another theatre is another plan").toBe(false);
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

  it("lets the anaesthetist be named while an operation is booked or under way, and not once it has ended", () => {
    expect(["BOOKED", "IN_THEATRE", "DONE", "CANCELLED"].map((status) => canNameAnaesthetist({ status }))).toEqual([true, true, false, false]);
  });
  it("opens the anaesthetic record at the sign in, keeps it for an operation then called off, and lets it be signed once the patient has left theatre and it says what was given", () => {
    expect(canRecord({ signInAt: null })).toBe(false);
    expect(canRecord({ signInAt: at(8) })).toBe(true);
    // signed after the sign out, or when the operation was called off (an anaesthetic may have been given before that)
    expect([canSignRecord({ signOutAt: null, status: "IN_THEATRE" }), canSignRecord({ signOutAt: at(10), status: "DONE" }), canSignRecord({ signOutAt: null, status: "CANCELLED" })]).toEqual([false, true, true]);
    expect(recordState({ signInAt: null }, null)).toBeNull();
    expect(recordState({ signInAt: at(8) }, null)).toBe("NONE");
    expect(recordState({ signInAt: at(8) }, { signedAt: null })).toBe("DRAFT");
    expect(recordState({ signInAt: at(8) }, { signedAt: at(11) })).toBe("SIGNED");
    expect(recordReady({ technique: "SPINAL", drugs: "Bupivacaine 12 mg" })).toBe(true);
    expect(recordReady({ technique: "", drugs: "Bupivacaine 12 mg" })).toBe(false);
    expect(recordReady({ technique: "SPINAL", drugs: " " })).toBe(false);
    expect([asaLabel({ asaClass: 2, asaEmergency: false }), asaLabel({ asaClass: 3, asaEmergency: true }), asaLabel({ asaClass: null, asaEmergency: true })]).toEqual(["ASA II", "ASA IIIE", null]);
    expect(["GENERAL", "SPINAL", "REGIONAL", "SEDATION", "LOCAL", "NONE", null].map(needsAnaesthetist)).toEqual([true, true, true, true, false, false, false]);
  });
});

describe("the counts and implants of an operation", () => {
  const row = (kind: string, h: number, swabs: number, sharps: number, instruments: number, voided = false) => ({ kind, at: at(h), swabs, sharps, instruments, voidedAt: voided ? at(h, 30) : null });

  it("counts do not apply when nothing was counted, and stay open until a closing count follows the last thing added", () => {
    expect(countState([]).state).toBe("NONE");
    expect(countState([row("FIRST", 9, 10, 4, 20, true)]).state).toBe("NONE");
    expect(countState([row("FIRST", 9, 10, 4, 20, true), row("CLOSING", 10, 5, 2, 20)]).state).toBe("OPEN");
    expect(countState([row("FIRST", 9, 10, 4, 20)])).toMatchObject({ state: "OPEN", expected: { swabs: 10, sharps: 4, instruments: 20 } });
    expect(countState([row("FIRST", 9, 10, 4, 20), row("CLOSING", 11, 10, 4, 20), row("ADDED", 12, 5, 0, 0)]).state).toBe("OPEN");
  });

  it("the latest closing count is compared with the first count plus everything added, and struck-out counts are left out", () => {
    const rows = [row("FIRST", 9, 10, 4, 20), row("ADDED", 10, 5, 1, 0), row("CLOSING", 11, 14, 5, 21)];
    const off = countState(rows);
    expect(off).toMatchObject({ state: "DIFFERS", expected: { swabs: 15, sharps: 5, instruments: 20 } });
    expect(countWords(off.differences)).toBe("1 swab missing, 1 instrument more than expected");
    expect(countState([...rows, row("CLOSING", 12, 15, 5, 20)]).state).toBe("AGREES");
    // the order they were entered in does not matter, only when each was counted
    expect(countState([row("CLOSING", 12, 15, 5, 20), ...rows]).state).toBe("AGREES");
    expect(countState([row("FIRST", 9, 99, 4, 20, true), row("FIRST", 9, 10, 4, 20), row("CLOSING", 11, 10, 4, 20)]).state).toBe("AGREES");
    expect(countState([row("FIRST", 9, 10, 4, 20), row("CLOSING", 11, 10, 4, 20, true)]).state).toBe("OPEN");
    // striking a row out after the closing count does not change the verdict: the team counts again
    const struck = (r: ReturnType<typeof row>, h: number) => ({ ...r, voidedAt: at(h) });
    expect(countState([row("FIRST", 9, 10, 0, 0), struck(row("ADDED", 10, 1, 0, 0), 12), row("CLOSING", 11, 10, 0, 0)]).state, "an addition struck out to make it agree").toBe("OPEN");
    expect(countState([struck(row("FIRST", 9, 10, 0, 0), 12), row("FIRST", 13, 9, 0, 0), row("CLOSING", 11, 9, 0, 0)]).state, "the first count entered again to match").toBe("OPEN");
    expect(countState([struck(row("FIRST", 9, 10, 0, 0), 12), struck(row("CLOSING", 11, 9, 0, 0), 12)]).state, "everything struck out after a closing count").toBe("OPEN");
    expect(countState([struck(row("FIRST", 9, 10, 0, 0), 12), struck(row("ADDED", 10, 1, 0, 0), 12)]).state, "struck out before any closing count: counts do not apply").toBe("NONE");
    expect(countState([row("FIRST", 9, 10, 0, 0), struck(row("CLOSING", 11, 9, 0, 0), 12), row("CLOSING", 13, 10, 0, 0)]).state).toBe("AGREES");
    expect(countState([row("FIRST", 9, 10, 0, 0), row("CLOSING", 11, 9, 0, 0), struck(row("CLOSING", 12, 10, 0, 0), 13)]).state, "the earlier closing count does not come back").toBe("OPEN");
    // a mistyped closing count, already replaced by one that agrees, is struck out: the one that agrees still stands
    expect(countState([row("FIRST", 9, 10, 0, 0), struck(row("CLOSING", 11, 9, 0, 0), 13), row("CLOSING", 12, 10, 0, 0)]).state).toBe("AGREES");
    // a closing count stamped at the very moment of a strike-out or an addition does not stand
    expect(countState([row("FIRST", 9, 10, 0, 0), struck(row("ADDED", 10, 1, 0, 0), 11), row("CLOSING", 11, 10, 0, 0)]).state).toBe("OPEN");
    expect(countState([row("FIRST", 9, 10, 0, 0), row("ADDED", 11, 0, 0, 0), row("CLOSING", 11, 10, 0, 0)]).state).toBe("OPEN");
    // an entry is stamped after everything on the sheet, even if the clock stepped back
    expect(stampAfter([row("FIRST", 9, 1, 1, 1), struck(row("CLOSING", 10, 1, 1, 1), 12)], at(8)).getTime()).toBe(at(12).getTime() + 1);
    expect(stampAfter([row("FIRST", 9, 1, 1, 1)], at(10))).toEqual(at(10));
    expect(countWords([{ item: "sharps", expected: 5, found: 3 }, { item: "sharps", expected: 5, found: 4 }])).toBe("2 needles and blades missing, 1 needle or blade missing");
  });

  it("counts are taken in theatre, implants from the first cut on, and an implant past its date is said to be", () => {
    expect(["BOOKED", "IN_THEATRE", "DONE", "CANCELLED"].map((status) => canCount({ status }))).toEqual([false, true, false, false]);
    expect([canImplant({ timeOutAt: null }), canImplant({ timeOutAt: at(9) })]).toEqual([false, true]);
    const day = (d: string) => new Date(`${d}T00:00:00.000Z`); // a date column comes back as midnight UTC
    expect([implantExpired(null, at(9)), implantExpired(day("2027-01-09"), at(9)), implantExpired(day("2027-01-10"), at(9)), implantExpired(day("2027-01-11"), at(9))]).toEqual([false, true, false, false]);
  });
});

describe("a printed sheet of the instructions", () => {
  const t = (minute: number) => new Date(2027, 0, 10, 9, minute);
  const op = { preparation: "Come at 7", preparationAt: t(0), preparationPrintedAt: t(5), preparationFor: t(30), preparationTheatreId: "t1", start: t(30), theatreId: "t1" };
  it("is out of date once the words changed or went, or the operation moved; never when none was opened", () => {
    expect(paperOld(op)).toBe(false);
    expect(paperOld({ ...op, preparationPrintedAt: null, start: t(45) }), "no sheet was opened").toBe(false);
    expect(paperOld({ ...op, preparationAt: t(6) }), "the words were saved after the sheet").toBe(true);
    expect(paperOld({ ...op, preparation: null, preparationAt: null, preparationFor: null, preparationTheatreId: null }), "the words were removed").toBe(true);
    expect(paperOld({ ...op, start: t(45) }), "moved in time").toBe(true);
    expect(paperOld({ ...op, theatreId: "t2" }), "moved to another theatre").toBe(true);
    expect(paperOld({ ...op, preparationAt: t(6), preparationPrintedAt: t(7) }), "printed again after the change").toBe(false);
    expect(paperOld({ ...op, preparationAt: t(5) }), "the same instant is not after: the two stamps are never equal, see below").toBe(false);
  });
  it("speaks of a paper as handed over only when someone said so, and otherwise asks", () => {
    expect(paperNote(true, "1 Jan", false)).toBe("The patient was handed a printed sheet on how to prepare (recorded 1 Jan). The instructions or the time changed after that, so that paper is now out of date: tell the patient.");
    expect(openingsSeen({ preparationOpenedBy: ["Asha"], preparationPrintedAt: t(1) }), "one opening again, after an answer: not the same").not.toBe(openingsSeen({ preparationOpenedBy: ["Ravi"], preparationPrintedAt: t(2) }));
    expect(openedBy(["Asha", "Ravi", "Asha"]), "one name for each opening, each shown once").toBe("Asha, Ravi");
    expect(paperNote(false, "1 Jan", false, "see the chart", "Asha, Ravi")).toBe("A sheet on how to prepare was opened for printing by Asha, Ravi, first on 1 Jan, and nobody has said whether the patient was given it. The instructions or the time changed after that. If the patient holds it, that paper is now out of date: see the chart. If no sheet was handed over, say so.");
    expect(paperNote(false, "1 Jan", false)).toContain("opened for printing, first on 1 Jan,");
    expect(noneAsk("Asha, Ravi")).toBe("Record that nobody handed a printed sheet to the patient? It was opened by Asha, Ravi: ask first. This cannot be undone.");
    expect(noneAsk("")).toBe("Record that nobody handed a printed sheet to the patient? This cannot be undone.");
    expect(paperNote(true, "1 Jan", true)).toMatch(/\(recorded 1 Jan\)\. Tell them the operation is called off\.$/);
    expect(paperNote(false, "1 Jan", true)).toMatch(/If the patient holds it, tell them the operation is called off\. If no sheet was handed over, say so\.$/);
  });
  it("stamps one after the other whatever the clock does, so the later of the two is never in doubt", () => {
    const now = t(5).getTime();
    expect(stampPast(null, now).getTime()).toBe(now);
    expect(stampPast(t(1), now).getTime()).toBe(now);
    expect(stampPast(t(5), now).getTime(), "the same millisecond").toBe(now + 1);
    expect(stampPast(t(9), now).getTime(), "a clock that went back, or another machine's that is ahead").toBe(t(9).getTime() + 1);
    expect(stampPast(t(2), stampPast(t(9), now).getTime()).getTime(), "after both of two stamps").toBe(t(9).getTime() + 1);
    expect(stampPast(t(9), stampPast(t(9), now).getTime()).getTime()).toBe(t(9).getTime() + 1);
  });
});

describe("what a coming operation still needs before its patient knows how to prepare", () => {
  const t = (minute: number) => new Date(2027, 0, 10, 9, minute), start = new Date(2027, 0, 20, 8, 0);
  const op = (over: object = {}) => ({ preparation: "Come at 7", preparationAt: t(1), preparationFor: start, preparationTheatreId: "one", preparationPrintedAt: null as Date | null, preparationHanded: false, preparationReadAt: null as Date | null, start, theatreId: "one", ...over });
  it("names each thing missing, and nothing once the words have a way to the patient", () => {
    expect(prepNeeds(op({ preparation: null, preparationAt: null, preparationFor: null, preparationTheatreId: null }), true)).toEqual(["NONE"]);
    expect(prepNeeds(op(), true), "shown by the portal is not read").toEqual(["UNCONFIRMED"]);
    expect(prepNeeds(op({ preparationReadAt: t(2) }), true), "the patient said they have read them").toEqual([]);
    expect(prepNeeds(op({ preparationReadAt: t(2), start: new Date(2027, 0, 21, 8, 0) }), true), "read, for another time").toEqual(["STALE"]);
    expect(prepNeeds(op({ preparationReadAt: t(2) }), false)).toEqual([]);
    expect(prepNeeds(op({ preparationReadAt: t(2), preparationPrintedAt: t(0) }), true), "read on the portal, with an older sheet that may be in hand").toEqual(["PAPER"]);
    expect(prepNeeds(op(), false), "no portal, and no sheet said to be handed over").toEqual(["NOT_GIVEN"]);
    expect(prepNeeds(op({ preparationPrintedAt: t(2) }), false), "opened is not handed over").toEqual(["NOT_GIVEN"]);
    expect(prepNeeds(op({ preparationPrintedAt: t(2), preparationHanded: true }), false)).toEqual([]);
    expect(prepNeeds(op({ preparationPrintedAt: t(0), preparationHanded: true }), true), "the words changed after the sheet, portal or not").toEqual(["PAPER"]);
    expect(prepNeeds(op({ preparationPrintedAt: t(0) }), false)).toEqual(["PAPER", "NOT_GIVEN"]);
    // moved: the words are for another time, so there is no sheet to hand over until they are checked
    expect(prepNeeds(op({ start: new Date(2027, 0, 21, 8, 0) }), false)).toEqual(["STALE"]);
    expect(prepNeeds(op({ theatreId: "two", preparationPrintedAt: t(2), preparationHanded: true }), true)).toEqual(["STALE", "PAPER"]);
    // the words were taken away after a sheet went out
    expect(prepNeeds(op({ preparation: null, preparationPrintedAt: t(2), preparationHanded: true }), true)).toEqual(["NONE", "PAPER"]);
  });
});

describe("since when things stand as they do for the patient", () => {
  it("is the later of the words being saved and their last ceasing to stand", () => {
    const a = new Date(1000), b = new Date(2000);
    expect(standingSince({ preparationAt: null, preparationUnsetAt: null })).toBeNull();
    expect(standingSince({ preparationAt: a, preparationUnsetAt: null })).toBe(a);
    expect(standingSince({ preparationAt: null, preparationUnsetAt: b })).toBe(b);
    expect(standingSince({ preparationAt: a, preparationUnsetAt: b }), "moved or removed after the words were saved").toBe(b);
    expect(standingSince({ preparationAt: b, preparationUnsetAt: a }), "saved again after that").toBe(b);
  });
});
