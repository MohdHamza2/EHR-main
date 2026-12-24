import { describe, expect, it } from "vitest";
import { DOSE_UNITS, FREQUENCIES, ROUTES, parseTimes, sigFrequency, sigOf, sigProblem, sigText, sigTextIn, type Sig } from "./sig";
import { alertClass, highAlert, ROUTE_NOT_WRITTEN, slotStatus, UNRECOGNISED } from "./nursing";
import { checkPrescription, COMMON_GENERICS, ingredients, membersOf, nameForChecks, recognised } from "./medSafety";

const sig = (over: Partial<Sig> = {}): Sig => ({ doseAmount: 500, doseUnit: "mg", route: "ORAL", frequency: "TDS", scheduledTimes: ["06:00", "14:00", "22:00"], asNeeded: false, ...over });

describe("structured instruction", () => {
  it("reads times of day however they are typed, and refuses what is not a time", () => {
    expect(parseTimes("8, 20:00")).toEqual(["08:00", "20:00"]);
    expect(parseTimes("14.30 6")).toEqual(["06:00", "14:30"]);
    expect(parseTimes("25:00")).toBeNull();
    expect(parseTimes("08:00, 08:00")).toBeNull();
    expect(parseTimes("morning")).toBeNull();
  });

  it("is complete only when the fields agree with each other", () => {
    expect(sigProblem(sig())).toBeNull();
    expect(sigProblem(sig({ doseAmount: 0 }))).toMatch(/dose/);
    expect(sigProblem(sig({ doseUnit: "spoon" }))).toMatch(/unit/);
    expect(sigProblem(sig({ route: "MOUTH" }))).toMatch(/route/);
    expect(sigProblem(sig({ frequency: "XYZ" }))).toMatch(/how often/);
    expect(sigProblem(sig({ scheduledTimes: ["08:00"] }))).toMatch(/3 time/);
    expect(sigProblem(sig({ frequency: "WEEKLY", scheduledTimes: ["08:00"] }))).toMatch(/no fixed times/);
    expect(sigProblem(sig({ frequency: "WEEKLY", scheduledTimes: [] }))).toBeNull();
    expect(sigProblem(sig({ durationDays: 0 }))).toMatch(/days/);
    // as needed: an interval is required, fixed times are refused, and a single dose cannot be "when needed"
    expect(sigProblem(sig({ frequency: null, asNeeded: true, scheduledTimes: [] }))).toMatch(/least number of hours/);
    expect(sigProblem(sig({ frequency: null, asNeeded: true, scheduledTimes: [], minIntervalHours: 6 }))).toBeNull();
    expect(sigProblem(sig({ frequency: "Q6H", asNeeded: true, scheduledTimes: [] }))).toBeNull();
    expect(sigProblem(sig({ frequency: "Q6H", asNeeded: true }))).toMatch(/no fixed times/);
    expect(sigProblem(sig({ frequency: "STAT", asNeeded: true, scheduledTimes: [] }))).toMatch(/single dose/);
    expect(sigProblem(sig({ frequency: null, scheduledTimes: [] }))).toMatch(/how often/);
  });

  it("every frequency with times lists as many times as its interval implies", () => {
    for (const [code, f] of Object.entries(FREQUENCIES)) if (f.times) expect(f.times.length, code).toBe(24 / f.everyHours!);
  });

  it("gives the round the same schedule the words would", () => {
    expect(sigFrequency(sig())).toEqual({ kind: "scheduled", everyHours: 8 });
    expect(sigFrequency(sig({ frequency: "STAT" }))).toEqual({ kind: "once" });
    expect(sigFrequency(sig({ frequency: "Q6H", asNeeded: true }))).toEqual({ kind: "as-needed", minHours: 6 });
    expect(sigFrequency(sig({ frequency: null, asNeeded: true, minIntervalHours: 4 }))).toEqual({ kind: "as-needed", minHours: 4 });
  });

  it("writes the instruction in English from the fields", () => {
    expect(sigText(sig({ durationDays: 5 }))).toBe("500 mg by mouth three times a day at 06:00, 14:00 and 22:00 for 5 days");
    expect(sigText(sig({ doseAmount: 0.125, frequency: "OD", scheduledTimes: ["08:00"] }))).toBe("0.125 mg by mouth once a day at 08:00");
    expect(sigText(sig({ doseAmount: 1, doseUnit: "tablet", frequency: "WEEKLY", scheduledTimes: [], durationDays: 1 }))).toBe("1 tablet by mouth once a week for 1 day");
    expect(sigText(sig({ frequency: null, asNeeded: true, scheduledTimes: [], minIntervalHours: 6 }))).toBe("500 mg by mouth only when needed, at least 6 hours apart");
  });

  it("keeps every number and time in the Hindi and Telugu lines", () => {
    const s = sig({ doseAmount: 2.5, durationDays: 7 });
    for (const lang of ["hi", "te"] as const) {
      const t = sigTextIn(s, lang);
      for (const part of ["2.5", "mg", "06:00", "14:00", "22:00", "7"]) expect(t, `${lang}: ${part}`).toContain(part);
    }
    const prn = sig({ frequency: null, asNeeded: true, scheduledTimes: [], minIntervalHours: 6 });
    expect(sigTextIn(prn, "hi")).toContain("6 घंटे");
    expect(sigTextIn(prn, "te")).toContain("6 గంటలు");
    expect(sigTextIn(sig({ doseAmount: 1, doseUnit: "tablet", frequency: "BD", scheduledTimes: ["08:00", "20:00"] }), "hi")).toBe("1 गोली, मुँह से, दिन में दो बार (समय: 08:00, 20:00)");
  });

  it("has a Hindi and a Telugu phrase for every route, frequency and unit it can be asked for", () => {
    for (const lang of ["hi", "te"] as const) for (const route of Object.keys(ROUTES)) for (const [code, f] of Object.entries(FREQUENCIES)) for (const doseUnit of DOSE_UNITS) {
      const t = sigTextIn(sig({ route, frequency: code, doseUnit, scheduledTimes: [...(f.times ?? [])], durationDays: 3 }), lang);
      expect(t, `${lang} ${route} ${code} ${doseUnit}`).not.toMatch(/undefined|null|NaN/);
    }
  });

  it("treats a prescription without the fields as written in words", () => {
    const row = { doseAmount: null, doseUnit: null, route: null, frequency: null, scheduledTimes: [], asNeeded: false, minIntervalHours: null, durationDays: null };
    expect(sigOf(row)).toBeNull();
    expect(sigOf({ ...row, doseAmount: 5, doseUnit: "mg", route: "ORAL", frequency: "OD", scheduledTimes: ["08:00"] })).toMatchObject({ doseAmount: 5, frequency: "OD" });
  });
});

describe("fixed times of day on the round", () => {
  const day = (h: number, m = 0) => new Date(2026, 11, 20, h, m);
  const start = new Date(2026, 11, 20, 6, 0); // admitted that morning: since 1.6 a time of the day before with no record would show as missed
  const bd = ["08:00", "20:00"];

  it("is due inside the window around a time, overdue after it, and not due between times", () => {
    expect(slotStatus(bd, 12, start, undefined, undefined, day(7, 30)).state).toBe("due"); // 30 minutes before, inside the 1-hour grace
    expect(slotStatus(bd, 12, start, undefined, undefined, day(8, 59)).state).toBe("due");
    expect(slotStatus(bd, 12, start, undefined, undefined, day(9, 1)).state).toBe("overdue");
    const given = day(8, 10);
    const after = slotStatus(bd, 12, start, given, given, day(12));
    expect(after.state).toBe("not-due");
    expect(after.dueAt).toEqual(day(20));
  });

  it("does not call a time before the prescription was written a missed dose", () => {
    const written = day(9, 30);
    const s = slotStatus(bd, 12, written, undefined, undefined, day(10));
    expect(s.state).toBe("not-due");
    expect(s.dueAt).toEqual(day(20));
  });

  it("a dose handled for one time does not close the next", () => {
    const morning = day(8);
    expect(slotStatus(bd, 12, start, morning, morning, day(20, 30)).state).toBe("due");
    expect(slotStatus(bd, 12, start, morning, morning, day(21, 30)).state).toBe("overdue");
  });

  it("a held dose closes its time without counting as given", () => {
    const held = day(8, 5);
    const s = slotStatus(bd, 12, start, held, undefined, day(8, 30));
    expect(s.state).toBe("not-due");
    expect(s.earliest).toBeUndefined();
  });

  it("guards against a second dose sooner than the shortest gap between two times", () => {
    const qid = ["06:00", "12:00", "18:00", "22:00"]; // shortest gap 4 hours, grace 1 hour
    const given = day(18);
    expect(slotStatus(qid, 6, start, given, given, day(20)).earliest).toEqual(day(21));
    const od = slotStatus(["08:00"], 24, start, day(8), day(8), day(12));
    expect(od.earliest).toEqual(new Date(2026, 11, 21, 6, 0)); // 24 hours less the 2-hour grace for a daily medicine
  });
  it("never calls a time at or after the end of the course due: a two-day course has two doses", () => {
    const written = new Date(2026, 11, 21, 10, 0), end = new Date(2026, 11, 23, 10, 0); // written Monday 10:00 for 2 days, once a day at 10:30
    const given = [{ at: new Date(2026, 11, 22, 10, 35), slot: new Date(2026, 11, 22, 10, 30) }, { at: new Date(2026, 11, 21, 10, 35), slot: new Date(2026, 11, 21, 10, 30) }];
    const wednesday = new Date(2026, 11, 23, 8, 30); // inside what would be the window of a third dose
    expect(slotStatus(["10:30"], 24, written, given, given[0].at, wednesday).state, "without an end the third time opens").toBe("due");
    expect(slotStatus(["10:30"], 24, written, given, given[0].at, wednesday, end)).toMatchObject({ state: "not-due", dueAt: undefined, next: undefined });
    // a time inside the course that nobody recorded is still shown
    expect(slotStatus(["10:30"], 24, written, given.slice(1), given[1].at, wednesday, end)).toMatchObject({ state: "overdue", dueAt: new Date(2026, 11, 22, 10, 30) });
  });
  it("names the next time while an older one still waits, so tonight's dose need not be filed as yesterday's", () => {
    const start = new Date(2026, 11, 20, 6, 0), morning = { at: new Date(2026, 11, 22, 8, 5), slot: new Date(2026, 11, 22, 8, 0) };
    const s = slotStatus(["08:00", "20:00"], 12, start, [morning, { at: new Date(2026, 11, 21, 8, 5), slot: new Date(2026, 11, 21, 8, 0) }], morning.at, new Date(2026, 11, 22, 18, 30));
    expect(s).toMatchObject({ state: "overdue", dueAt: new Date(2026, 11, 21, 20, 0), next: new Date(2026, 11, 22, 20, 0) });
  });
  it("keeps a time of day nobody recorded showing as missed after the next one opens, until someone says what happened", () => {
    const bd = ["08:00", "20:00"], start = new Date(2026, 11, 20, 6, 0), day = (h: number, m = 0) => new Date(2026, 11, 22, h, m);
    const yesterdayEvening = { at: new Date(2026, 11, 21, 20, 10), slot: new Date(2026, 11, 21, 20, 0) }, yesterdayMorning = { at: new Date(2026, 11, 21, 8, 5), slot: new Date(2026, 11, 21, 8, 0) };
    const before = [yesterdayEvening, yesterdayMorning];
    // the morning dose was never recorded: at noon it is overdue, and it is still there once the evening window opens
    expect(slotStatus(bd, 12, start, before, undefined, day(12))).toMatchObject({ state: "overdue", dueAt: day(8) });
    expect(slotStatus(bd, 12, start, before, undefined, day(19, 30))).toMatchObject({ state: "due", dueAt: day(20), missed: [day(8)] });
    // the evening dose is given; the morning one stays overdue in its own right
    const evening = { at: day(19, 40), slot: day(20) };
    expect(slotStatus(bd, 12, start, [evening, ...before], evening.at, day(21))).toMatchObject({ state: "overdue", dueAt: day(8) });
    // saying what happened to it closes it, and only it
    const accounted = { at: day(21, 5), slot: day(8) };
    expect(slotStatus(bd, 12, start, [accounted, evening, ...before], evening.at, day(21, 10))).toEqual(expect.objectContaining({ state: "not-due" }));
    expect(slotStatus(bd, 12, start, [accounted, evening, ...before], evening.at, day(21, 10)).missed).toBeUndefined();
    expect(slotStatus(bd, 12, start, [accounted, ...before], undefined, day(19, 30))).toMatchObject({ state: "due", dueAt: day(20), earliest: undefined, missed: undefined });
    // after a day it is history, not something to act on; and a time before the stay began was never missed
    expect(slotStatus(["08:00", "14:00", "20:00"], 8, start, [{ at: day(14, 5), slot: day(14) }, ...before], undefined, new Date(2026, 11, 23, 8, 30)).missed).toEqual([day(20)]);
    expect(slotStatus(bd, 12, day(9), [], undefined, day(19, 30))).toMatchObject({ state: "due", dueAt: day(20), earliest: undefined, missed: undefined });
    // an older record that names no time closes the time whose window had opened when it was written
    expect(slotStatus(bd, 12, start, [{ at: day(8, 30) }, ...before], undefined, day(19, 30)).missed).toBeUndefined();
  });

  it("yesterday's last time still counts until today's first window opens", () => {
    expect(slotStatus(bd, 12, new Date(2026, 11, 19, 9, 0), undefined, undefined, day(2)).state).toBe("overdue"); // admitted the day before; 20:00 yesterday was never handled
  });
});

describe("which doses need a second check", () => {
  it("knows the published classes by generic name, brand, route field and route words", () => {
    expect(highAlert("Insulin glargine 100 units/mL")).toBe("insulin");
    expect(highAlert("Propofol 1% 20 mL")).toBe("anaesthetic");
    expect(highAlert("Vincristine 2 mg")).toMatch(/chemotherapy/);
    expect(highAlert("Amphotericin B 50 mg")).toBe("amphotericin");
    expect(highAlert("Gentamicin 80 mg", "", "IV")).toBe("injected aminoglycoside");
    expect(highAlert("Gentamicin eye drops", "1 drop", "EYE")).toBeNull();
    expect(highAlert("Midazolam 5 mg", "", "IM")).toBe("injected sedative");
    expect(highAlert("Diazepam 5 mg tablet", "at night", "ORAL")).toBeNull();
    expect(highAlert("Calcium gluconate 10%", "10 mL slow IV")).toBe("injected calcium");
    expect(highAlert("Sodium chloride 3% infusion")).toBe("hypertonic sodium chloride");
    expect(highAlert("Sodium chloride 0.9% infusion")).toBeNull();
    expect(highAlert("Potassium chloride 600 mg tablet", "twice daily", "ORAL")).toBeNull();
    expect(highAlert("Potassium chloride 20 mmol", "", "IV")).toBe("injected potassium");
    expect(highAlert("Bupivacaine 0.5%", "", "EPIDURAL")).toBe("epidural medicine");
    expect(highAlert("Paracetamol 500 mg", "", "INTRATHECAL")).toBe("intrathecal medicine");
  });

  it("recognises the names the safety rules know and nothing else", () => {
    expect(recognised("Amoxicillin 500 mg capsule")).toBe(true);
    expect(recognised("Tab. Dolo 650 mg")).toBe(true); // a brand the rules map to paracetamol
    expect(recognised("Zyxomab 10 mg")).toBe(false);
    expect(recognised("Amoxicillin + Zyxomab")).toBe(false);
    expect(recognised("")).toBe(false);
  });

  it("knows the everyday generics, none of which is in a high-alert class, and leaves narrow-margin medicines to a person", () => {
    for (const name of COMMON_GENERICS) {
      expect(recognised(`${name} 10 mg tablet`), name).toBe(true);
      expect(highAlert(name, "", "ORAL"), name).toBeNull();
    }
    expect(recognised("Amoxicillin + clavulanic acid 625 mg")).toBe(true);
    for (const name of ["digoxin", "lithium", "phenytoin", "carbamazepine", "theophylline", "colchicine", "oxytocin"]) expect(recognised(name), name).toBe(false);
  });

  it("checks a brand as what it contains once someone has said so", () => {
    expect(nameForChecks("Zerodol 100 mg tablet")).toBe("Zerodol 100 mg tablet");
    expect(nameForChecks("Zerodol 100 mg tablet", "aceclofenac")).toBe("aceclofenac + zerodol");
    expect(nameForChecks("Painex Forte tablet", "Tramadol 37.5 mg + Paracetamol 325 mg")).toBe("tramadol + paracetamol + painex forte");
    const onWarfarin = { ageYears: 60, pregnant: false, activeMedications: ["Warfarin 5 mg tablet"], allergies: [], conditionCodes: [] };
    expect(checkPrescription("Zerodol 100 mg tablet", onWarfarin)).toEqual([]);
    expect(checkPrescription(nameForChecks("Zerodol 100 mg tablet", "aceclofenac"), onWarfarin).length).toBeGreaterThan(0); // an anti-inflammatory with warfarin
    const onBrand = { ...onWarfarin, activeMedications: [nameForChecks("Zerodol 100 mg tablet", "aceclofenac")] };
    expect(checkPrescription("Warfarin 5 mg tablet", onBrand).length).toBeGreaterThan(0); // and the other way round
  });

  it("fails closed: an unknown name needs the check until someone classifies it", () => {
    const unknown = { drug: "Zyxomab 10 mg", recognised: false };
    expect(alertClass(unknown)).toBe(UNRECOGNISED);
    expect(alertClass({ ...unknown, declared: false })).toBeNull();
    expect(alertClass({ ...unknown, declared: true })).toMatch(/prescriber/);
    expect(alertClass({ ...unknown, recognised: true })).toBeNull();
    expect(alertClass({ ...unknown, recognised: true, clinicHighAlert: true })).toMatch(/clinic/);
  });

  it("a published class cannot be declared away, and an ingredient given for a brand is checked too", () => {
    expect(alertClass({ drug: "Morphine 10 mg", recognised: true, declared: false })).toBe("opioid");
    expect(alertClass({ drug: "Painex Forte", genericName: "tramadol + paracetamol", recognised: true, declared: false })).toBe("opioid");
    expect(alertClass({ drug: "Painex Forte", genericName: "aceclofenac", recognised: true })).toBeNull();
  });
});

describe("what the independent review of 1.5 found, kept fixed", () => {
  it("reads every medicine in a combination, and a strength per dose is not a second medicine", () => {
    expect(ingredients("Paracetamol 500mg + Phenytoin 100mg")).toEqual(["paracetamol", "phenytoin"]);
    expect(recognised("Paracetamol 500mg + Phenytoin 100mg"), "one part nothing knows makes the whole name unknown").toBe(false);
    expect(ingredients("Paracetamol 325 + Ibuprofen 400")).toEqual(["paracetamol", "ibuprofen"]);
    expect(ingredients("Amoxicillin 500 mg/Clavulanate 125 mg")).toEqual(["amoxicillin", "clavulanate"]);
    expect(ingredients("Salbutamol 100 mcg/dose inhaler")).toEqual(["salbutamol"]);
    expect(ingredients("Paracetamol 120 mg/5 mL syrup")).toEqual(["paracetamol"]);
    expect(ingredients("Insulin 30/70")).toEqual(["insulin"]);
  });
  it("knows a high-alert medicine by a brand name the rules map, and every opioid and anticoagulant they know", () => {
    expect(highAlert("Coumadin 5 mg tablet")).toBe("anticoagulant");
    expect(highAlert("Hydrocodone 5 mg tablet")).toBe("opioid");
    for (const name of [...membersOf("opioid"), ...membersOf("anticoagulant")]) expect(highAlert(`${name} 5 mg tablet`), name).not.toBeNull();
    expect(alertClass({ drug: "Coumadin 5 mg tablet", genericName: "paracetamol", recognised: true, declared: false }), "not declared away by a wrong ingredient").toBe("anticoagulant");
  });
  it("handles a medicine that is dangerous by injection as injected when nobody wrote how it is given", () => {
    expect(highAlert("Potassium chloride", "20 mmol twice a day")).toBe(`injected potassium: ${ROUTE_NOT_WRITTEN}`);
    expect(highAlert("Digoxin 250 micrograms", "once a day")).toBe(`injected digoxin: ${ROUTE_NOT_WRITTEN}`);
    expect(highAlert("Potassium chloride", "20 mmol twice a day", "ORAL")).toBeNull();
    expect(highAlert("Potassium chloride 600 mg tablet", "twice a day")).toBeNull();
    expect(highAlert("Potassium chloride", "20 mmol", "IV")).toBe("injected potassium");
  });
  it("refuses two times of day closer than an hour, across midnight too", () => {
    expect(sigProblem(sig({ frequency: "BD", scheduledTimes: ["08:00", "08:01"] }))).toMatch(/hour apart/);
    expect(sigProblem(sig({ frequency: "BD", scheduledTimes: ["23:30", "00:15"] }))).toMatch(/hour apart/);
    expect(sigProblem(sig({ frequency: "BD", scheduledTimes: ["08:00", "20:00"] }))).toBeNull();
    expect(sigProblem(sig({ frequency: "OD", scheduledTimes: ["08:00"] }))).toBeNull();
  });
});
