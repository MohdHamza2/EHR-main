// Operating theatre lists: words and rules. No patient data here.
//
// The three pauses are those of the WHO Surgical Safety Checklist (World Health Organization, 2009; WHO Guidelines for
// Safe Surgery 2009): before anaesthesia, before the first cut, and before the patient leaves the theatre. This system
// records that each pause was made, by whom and when, in that order. It does not replace the theatre's own checklist.
import { dayOf } from "./death";

export const STEPS = {
  SIGN_IN: { label: "Sign in", when: "before anaesthesia", confirm: "The patient's identity, the operation, the side and the consent were confirmed with the patient" },
  TIME_OUT: { label: "Time out", when: "before the first cut", confirm: "The whole team paused: the patient, the operation and the side were read aloud and agreed" },
  SIGN_OUT: { label: "Sign out", when: "before the patient leaves the theatre", confirm: "Instrument, swab and needle counts are correct or do not apply, and any specimen is labelled" },
} as const;
export type Step = keyof typeof STEPS;
export const STEP_KEYS = Object.keys(STEPS) as [Step, ...Step[]];

/** The side is always chosen, never assumed: operating on the wrong side is what the pauses exist to prevent. */
export const SIDES = { LEFT: "Left", RIGHT: "Right", BOTH: "Both sides", NONE: "No side (midline or not applicable)" } as const;
export type Side = keyof typeof SIDES;
export const ANAESTHESIA = { GENERAL: "General", SPINAL: "Spinal or epidural", REGIONAL: "Regional block", LOCAL: "Local", SEDATION: "Sedation", NONE: "None" } as const;
export type Anaesthesia = keyof typeof ANAESTHESIA;
/** The operation note is written once the operation has begun: from the time out on. */
export const canNote = (op: { timeOutAt: Date | null }) => !!op.timeOutAt;
/** A note can be signed once it says what was found and what was done. */
export const noteReady = (n: { findings: string; performed: string }) => n.findings.trim().length >= 3 && n.performed.trim().length >= 3;
/** Where the note of an operation stands. */
export const noteState = (op: { timeOutAt: Date | null }, note: { signedAt: Date | null } | null) => (!canNote(op) ? null : note?.signedAt ? "SIGNED" : note ? "DRAFT" : "NONE");
/**
 * ASA physical status, classes I to VI with "E" for an emergency (American Society of Anesthesiologists, Physical Status
 * Classification System). Only the class is recorded here: the Society's definitions are its own and are not reproduced.
 */
export const ASA: Record<number, string> = { 1: "I", 2: "II", 3: "III", 4: "IV", 5: "V", 6: "VI" };
export const asaLabel = (r: { asaClass: number | null; asaEmergency: boolean }) => (r.asaClass ? `ASA ${ASA[r.asaClass] ?? r.asaClass}${r.asaEmergency ? "E" : ""}` : null);
/** The anaesthetic record opens at the sign in (before anaesthesia). It stays open if the operation is then called off: an anaesthetic may already have been given. */
export const canRecord = (op: { signInAt: Date | null }) => !!op.signInAt;
/** The record is signed once the patient has left theatre: after the sign out, or when the operation was called off. */
export const canSignRecord = (op: { signOutAt: Date | null; status: string }) => !!op.signOutAt || op.status === "CANCELLED";
/** A record can be signed once it says what was given. */
export const recordReady = (r: { technique: string; drugs: string }) => !!r.technique && r.drugs.trim().length >= 3;
export const recordState = (op: { signInAt: Date | null }, record: { signedAt: Date | null } | null) => (!canRecord(op) ? null : record?.signedAt ? "SIGNED" : record ? "DRAFT" : "NONE");
/** Anaesthesia an anaesthetist gives, so a record is expected; local infiltration by the surgeon is not. */
export const needsAnaesthetist = (anaesthesia: string | null) => !!anaesthesia && anaesthesia !== "LOCAL" && anaesthesia !== "NONE";

/** How long after the sign out the surgeon stays on the patient's care team by the operation alone. */
export const SURGEON_DAYS = 30;
/** How long after the sign out the anaesthetist stays on the patient's care team by the operation alone. Our choice, for the days after an anaesthetic; a clinic may want another number. */
export const ANAESTHETIST_DAYS = 7;
/** How far ahead a booked operation puts its anaesthetist on the team: the weeks of the assessment before it. Our choice too. */
export const ANAESTHETIST_AHEAD_DAYS = 30;
/** The anaesthetist is named, changed or cleared while the operation is booked or under way. */
export const canNameAnaesthetist = (op: { status: string }) => op.status === "BOOKED" || op.status === "IN_THEATRE";
/** How long an operation left open (signed in, never signed out) keeps the nurses on the patient's care team. */
export const OPEN_DAYS = 2;

// ─── Counts and implants ─────────────────────────────────────────────────────
// Swabs, sharps and instruments are counted by two people at the start and before the wound is closed, the tally is written
// down, and a count that does not agree is told to the surgeon and acted on: WHO Guidelines for Safe Surgery 2009, Objective 7
// ("The team will prevent inadvertent retention of instruments or sponges in surgical wounds"). This system keeps the tally
// and compares it. The counting is the team's, and so is the decision about a count that does not agree.
export const COUNT_KINDS = { FIRST: "First count, before the first cut", ADDED: "Added during the operation", CLOSING: "Closing count, before the wound is closed" } as const;
export type CountKind = keyof typeof COUNT_KINDS;
export const COUNT_KEYS = Object.keys(COUNT_KINDS) as [CountKind, ...CountKind[]];
export const COUNT_ITEMS = { swabs: ["swab", "swabs"], sharps: ["needle or blade", "needles and blades"], instruments: ["instrument", "instruments"] } as const;
export type CountItem = keyof typeof COUNT_ITEMS;
const ITEMS = Object.keys(COUNT_ITEMS) as CountItem[];
export type Tally = Record<CountItem, number>;
type CountRow = Tally & { kind: string; at: Date; voidedAt: Date | null };

/** Counts are taken while the patient is in theatre: from the sign in to the sign out. */
export const canCount = (op: { status: string }) => op.status === "IN_THEATRE";
/** An implant is recorded once the operation has begun, and can still be added after it: the sticker is often entered later. */
export const canImplant = (op: { timeOutAt: Date | null }) => !!op.timeOutAt;

/**
 * Where the counts of an operation stand. Struck-out counts are left out of the sums.
 * NONE: nothing counted, so counts do not apply. OPEN: counting has begun and a closing count is still owed.
 * AGREES / DIFFERS: the latest closing count against the first count plus everything added.
 * A closing count stands only if it was taken after everything it is compared with was settled: after the first count, after
 * the last thing added, and after the last strike-out. So a count that does not agree cannot be made to agree, or to vanish,
 * by striking rows out: the team counts again.
 */
export function countState(rows: CountRow[]) {
  const live = rows.filter((r) => !r.voidedAt).sort((a, b) => a.at.getTime() - b.at.getTime());
  const first = live.find((r) => r.kind === "FIRST");
  // every row struck out: counts do not apply, unless a closing count was ever taken
  // shortcut: counts with a closing count, written on the wrong patient's sheet, are cleared only by counting again (0 and 0 if nothing is counted); upgrade when a second person can confirm that a sheet is void
  if (!live.length) return { state: rows.some((r) => r.kind === "CLOSING") ? ("OPEN" as const) : ("NONE" as const), expected: null, differences: [] };
  if (!first) return { state: "OPEN" as const, expected: null, differences: [] }; // the first count was struck out: it is entered again
  const added = live.filter((r) => r.kind === "ADDED");
  const expected = Object.fromEntries(ITEMS.map((k) => [k, first[k] + added.reduce((n, r) => n + r[k], 0)])) as Tally;
  const closing = live.filter((r) => r.kind === "CLOSING").at(-1);
  if (!closing) return { state: "OPEN" as const, expected, differences: [] };
  // a closing count struck out that this one had already replaced changes nothing this one is compared with
  const strikes = rows.filter((r) => r.voidedAt && (r.kind !== "CLOSING" || r.at > closing.at)).map((r) => r.voidedAt!.getTime());
  const settled = Math.max(first.at.getTime(), ...added.map((r) => r.at.getTime()), ...strikes);
  if (closing.at.getTime() <= settled) return { state: "OPEN" as const, expected, differences: [] };
  const differences = ITEMS.filter((k) => closing[k] !== expected[k]).map((k) => ({ item: k, expected: expected[k], found: closing[k] }));
  return { state: differences.length ? ("DIFFERS" as const) : ("AGREES" as const), expected, differences };
}
export type CountState = ReturnType<typeof countState>["state"];
/** "1 swab missing, 2 instruments more than expected" */
export const countWords = (differences: { item: CountItem; expected: number; found: number }[]) =>
  differences.map((d) => { const n = Math.abs(d.expected - d.found); return `${n} ${COUNT_ITEMS[d.item][n === 1 ? 0 : 1]} ${d.found < d.expected ? "missing" : "more than expected"}`; }).join(", ");
/** What the person signing out says about the counts when the closing count does not agree. */
export const SIGN_OUT_DIFFERS = "The closing count does not agree. The surgeon has been told, and what was done is written with the count. Any specimen is labelled";

/** A day kept as a date (read back as midnight UTC), as a moment that is that same day on any clock. For showing it. */
export const dateOnly = (d: Date) => new Date(`${d.toISOString().slice(0, 10)}T12:00:00`);
/** The moment to stamp a new entry on a count sheet: now, and always after everything already on it, whatever the clock did. */
export const stampAfter = (rows: { at: Date; voidedAt: Date | null }[], now = new Date()) => new Date(Math.max(now.getTime(), ...rows.map((r) => Math.max(r.at.getTime(), r.voidedAt?.getTime() ?? 0) + 1)));
/** An implant past its expiry date on the day it went in. It is still recorded, and shown as such. */
export const implantExpired = (expiresOn: Date | null, placed: Date) => !!expiresOn && expiresOn.toISOString().slice(0, 10) < dayOf(placed);

/** Why an operation was called off when its patient's death was confirmed. If the death is taken back, these are the ones to book again. */
export const DEATH_CANCEL = "The patient's death was confirmed";
export const OP_STATUS: Record<string, string> = { BOOKED: "booked", IN_THEATRE: "in theatre", DONE: "done", CANCELLED: "cancelled" };

type Pauses = { status: string; signInAt?: Date | null; timeOutAt?: Date | null; signOutAt?: Date | null };

/** The pause that comes next, or null once the operation is finished or cancelled. They are made in order; none is skipped. */
export function nextStep(op: Pauses): Step | null {
  if (op.status !== "BOOKED" && op.status !== "IN_THEATRE") return null;
  return !op.signInAt ? "SIGN_IN" : !op.timeOutAt ? "TIME_OUT" : !op.signOutAt ? "SIGN_OUT" : null;
}

/** An operation can be called off until the first cut. After it, the operation is finished with the sign out, and what happened is written in the notes. */
export const canCancel = (op: Pauses) => op.status === "BOOKED" || (op.status === "IN_THEATRE" && !op.timeOutAt);
/** Only an operation that has not started moves to another time or theatre. */
export const canMove = (op: Pauses) => op.status === "BOOKED";
/** What the patient should do before coming is written, changed or cleared while the operation is still to come. */
export const canPrepare = (op: { status: string }) => op.status === "BOOKED";
/** The planned start and theatre of an operation, as one piece of text a form carries back: what its writer was shown. */
export const plannedAs = (op: { start: Date; theatreId: string }) => `${op.start.toISOString()} ${op.theatreId}`;
/** Instructions written for another planned start or theatre than the operation has now: a time or place in them may be wrong, so both sides are told. */
export const preparationStale = (op: { preparation: string | null; preparationFor: Date | null; preparationTheatreId: string | null; start: Date; theatreId: string }) => !!op.preparation && (op.preparationFor?.getTime() !== op.start.getTime() || op.preparationTheatreId !== op.theatreId);
/** A sheet opened for printing does not change with the record: it is out of date once the words were changed or removed after it, or the operation has moved since they were written. */
export const paperOld = (op: { preparation: string | null; preparationAt: Date | null; preparationPrintedAt: Date | null; preparationFor: Date | null; preparationTheatreId: string | null; start: Date; theatreId: string }) =>
  !!op.preparationPrintedAt && (!op.preparation || (op.preparationAt?.getTime() ?? 0) > op.preparationPrintedAt.getTime() || preparationStale(op));
/** How many days ahead the preparation list looks. The clinic's own choice, not a published standard: long enough to hand a sheet over, short enough to work through. */
export const PREP_AHEAD_DAYS = 14;
export const PREP_NEEDS = {
  NONE: "No instructions are written yet.",
  STALE: "The time or the theatre changed after the instructions were written: the theatre team must check them and save them again.",
  PAPER: "A printed sheet may be out of date: see the note on the patient's page.",
  NOT_GIVEN: "The patient has not signed in to the portal since the instructions were written and nobody has said a sheet was handed over: hand over the printed sheet, or go through the instructions with them and record that they have them.",
  UNCONFIRMED: "The patient has signed in to the portal since the instructions were written but has not said that they have read them: ask them and, if they have, record it; or hand over the printed sheet.",
} as const;
export type PrepNeed = keyof typeof PREP_NEEDS;
/** Asked before staff record the patient's word: it stands for the patient's own "I have read this". */
export const saidAsk = (who = "the patient") => `Record that ${who} told you, by phone or in person, that they have these instructions as they are written now? Record it only if they have read them, or you went through them together, and they understood.`;
/**
 * Since when things stand as they do for the patient: the words were last saved, or last stopped standing (removed, or the operation moved to another
 * time or theatre), whichever is later. A call about preparing made before it was about something else, and is not shown as if it were about this.
 */
export const standingSince = (o: { preparationAt: Date | null; preparationUnsetAt: Date | null }) =>
  o.preparationAt && o.preparationUnsetAt ? (o.preparationAt > o.preparationUnsetAt ? o.preparationAt : o.preparationUnsetAt) : o.preparationAt ?? o.preparationUnsetAt;
/** A need a telephone call can help with: there are instructions for the planned time that the patient is not known to have, or a paper they hold is out of date. */
export const callHelps = (needs: readonly PrepNeed[]) => needs.some((n) => n === "PAPER" || n === "NOT_GIVEN" || n === "UNCONFIRMED");
/** A need that the patient's word, given to staff, settles. */
export const saidSettles = (needs: readonly PrepNeed[]) => needs.some((n) => n === "NOT_GIVEN" || n === "UNCONFIRMED");
/**
 * What a booked operation still lacks before its patient is known to have how to prepare; empty when nothing is known to be missing.
 * The patient is reached when they have said on the portal that they read the words as they stand, or are recorded as holding the printed sheet.
 * `signedIn`: they have signed in to the portal since the words were last saved, so the portal has shown them the words, which is not yet reading them.
 */
export const prepNeeds = (op: Parameters<typeof paperOld>[0] & { preparationHanded: boolean; preparationReadAt: Date | null }, signedIn: boolean): PrepNeed[] => {
  const stale = preparationStale(op), open = !!op.preparation && !stale && !op.preparationHanded && !op.preparationReadAt;
  return ([[!op.preparation, "NONE"], [stale, "STALE"], [paperOld(op), "PAPER"], [open && !signedIn, "NOT_GIVEN"], [open && signedIn, "UNCONFIRMED"]] as const).filter(([is]) => is).map(([, need]) => need);
};
/** Now, and always after the other stamp it is compared with, whatever the clock did. */
export const stampPast = (other: Date | null, now = Date.now()) => new Date(Math.max(now, (other?.getTime() ?? 0) + 1));
/**
 * What a screen says of a paper that no longer holds. `handed`: someone said the patient has it. Otherwise a sheet was only opened: it may have been
 * printed and given, or only looked at, so the team is asked rather than told, and can answer that no sheet was handed over.
 */
export const paperNote = (handed: boolean, when: string, calledOff: boolean, todo = "tell the patient", by = "") =>
  (handed ? `The patient was handed a printed sheet on how to prepare (recorded ${when}). ` : `A sheet on how to prepare was opened for printing${by ? ` by ${by}` : ""}, first on ${when}, and nobody has said whether the patient was given it. `) +
  (calledOff ? `${handed ? "Tell them" : "If the patient holds it, tell them"} the operation is called off.` : `The instructions or the time changed after that${handed ? ", so" : ". If the patient holds it,"} that paper is now out of date: ${todo}.`) +
  (handed ? "" : " If no sheet was handed over, say so.");
/** What a page knew of the openings when it offered "No sheet was handed over": how many, and of which opened mark, so that a count reached again after an answer is not taken for the same. */
export const openingsSeen = (o: { preparationOpenedBy: string[]; preparationPrintedAt: Date | null }) => `${o.preparationOpenedBy.length}.${o.preparationPrintedAt?.getTime() ?? 0}`;
/** Who opened a sheet, each name once, from the list that holds one name for every opening. */
export const openedBy = (names: string[]) => [...new Set(names)].join(", ");
/** What "No sheet was handed over" asks before it is recorded: it speaks for everyone who opened the sheet, so it names them. */
export const noneAsk = (by: string) => `Record that nobody handed a printed sheet to the patient?${by ? ` It was opened by ${by}: ask first.` : ""} This cannot be undone.`;
/** The same, of a sheet that still holds. */
export const paperState = (handed: boolean, when: string) => handed ? `The patient has this sheet (recorded ${when}).` : `A sheet was opened for printing on ${when}; nobody has said that the patient was given it.`;

type Slot = { start: Date; minutes: number };
export const endOf = (s: Slot) => new Date(s.start.getTime() + s.minutes * 60_000);
/** Two bookings clash when their times overlap. One ending as the other starts does not. */
export const overlaps = (a: Slot, b: Slot) => a.start < endOf(b) && b.start < endOf(a);

/** A day as the list shows it: midnight to midnight on the clinic's clock (TZ). Anything that is not a date means today. */
export function dayRange(day: string | undefined, now = new Date()) {
  const key = day && /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(new Date(`${day}T00:00:00`).getTime()) ? day : dayOf(now);
  const from = new Date(`${key}T00:00:00`), to = new Date(from);
  to.setDate(to.getDate() + 1);
  const before = new Date(from);
  before.setDate(before.getDate() - 1);
  return { key, from, to, previous: dayOf(before), next: dayOf(to), today: key === dayOf(now), future: key > dayOf(now) };
}
