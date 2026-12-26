// A death on the record: what may be typed, which dates cannot be right, and who may be the second person.
import { z } from "zod";
import { formatDate } from "@/lib/utils";

export const DEATH_KINDS = { DEATH: "Death recorded", RETRACTION: "Taken back: the patient has not died", DATE_CHANGE: "Date of death changed" } as const;
export type DeathKind = keyof typeof DEATH_KINDS;
export const DEATH_OUTCOMES: Record<string, string> = { CONFIRMED: "confirmed", REFUSED: "refused", WITHDRAWN: "withdrawn" };

const pad = (n: number) => String(n).padStart(2, "0");
/** The calendar day in the clinic's own time zone (the server's), as YYYY-MM-DD. */
export const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Give the date of death");
const time = z.preprocess((v) => (v === "" || v == null ? undefined : v), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Give the time as hours and minutes").optional());
const note = (missing: string) => z.string().trim().min(5, missing).max(300);

export const deathInput = z.object({
  date: day, time,
  note: note("Say who told the clinic, and how"),
  checked: z.literal("yes", { error: "Tick the box to say you have checked this is the right patient" }),
});
export const correctionInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("RETRACTION"), note: note("Say why the record is wrong") }),
  z.object({ kind: z.literal("DATE_CHANGE"), date: day, time, note: note("Say why the record is wrong") }),
], { error: "Choose what is wrong" });

export type Died = { diedAt: Date; timeKnown: boolean };
/** A known time is that instant. A day alone is kept as noon on that day, which is the same calendar day in every nearby time zone. */
export const diedAtOf = (date: string, time?: string): Died => ({ diedAt: new Date(`${date}T${time ?? "12:00"}:00`), timeKnown: !!time });
export const diedOn = (d: Died) => (d.timeKnown ? formatDate(d.diedAt, "MMM dd, yyyy 'at' HH:mm") : formatDate(d.diedAt));

/** Whether something timed `at` came after the death: to the minute when the time of death is known, otherwise by the calendar day. */
export const afterDeath = (at: Date, died: Date, timeKnown: boolean) => (timeKnown ? at > died : dayOf(at) > dayOf(died));

/** Why this cannot be the date of death, or null. `typed` is the day as entered; `lastSeen` is the latest visit the patient attended. */
export function impossible(d: Died, typed: string, born: Date, now: Date, lastSeen?: Date | null, lastAdmitted?: Date | null): string | null {
  if (Number.isNaN(d.diedAt.getTime()) || dayOf(d.diedAt) !== typed) return "That date does not exist.";
  if (d.timeKnown ? d.diedAt > now : typed > dayOf(now)) return "The date of death cannot be in the future.";
  if (typed < born.toISOString().slice(0, 10)) return "The date of death is before the date of birth."; // a date of birth is stored as the day typed, at midnight UTC
  // by day, not by the minute: a visit's time is when it was booked for, not when the patient came
  if (lastSeen && dayOf(lastSeen) > typed) return `This patient attended a visit on ${formatDate(lastSeen)}, after that date. Check that this is the right patient and the right date.`;
  if (lastAdmitted && dayOf(lastAdmitted) > typed) return `This patient was admitted to a ward on ${formatDate(lastAdmitted)}, after that date. Check that this is the right patient and the right date.`;
  return null;
}

/** Why this person may not decide a step, or null. Two different people, and at least one of them a physician or a nurse. */
export function whyNotDecide(step: { requestedById: string; requestedByClinical: boolean }, me: { id: string; clinical: boolean }): string | null {
  if (step.requestedById === me.id) return "You recorded this, so a different person has to decide it.";
  if (!step.requestedByClinical && !me.clinical) return "A physician or a nurse has to decide this: neither you nor the person who recorded it is one.";
  return null;
}

/** Why this person, who may otherwise decide the step, may not refuse it, or null: a death a physician or a nurse recorded is not undone by the desk. */
export const whyNotRefuse = (step: { kind: string; requestedByClinical: boolean }, me: { clinical: boolean }): string | null =>
  step.kind === "DEATH" && step.requestedByClinical && !me.clinical ? "A physician or a nurse recorded this death, so only a physician or a nurse can refuse it." : null;
