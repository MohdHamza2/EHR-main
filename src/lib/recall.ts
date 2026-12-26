// Who is due a visit because a continuing medicine is about to run out. Arithmetic on what was prescribed and handed over:
// it decides whom the desk telephones, never what is prescribed.
const DAY = 86_400_000;
export const LONG_TERM_DAYS = 28; // a supply this long is taken as a continuing medicine; a shorter one is a course that simply ends
export const REFILL_SOON_DAYS = 7; // listed this many days before the supply ends
export const REFILL_STALE_DAYS = 90; // a supply that ended longer ago than this is taken as a medicine no longer in use
export const RECONTACT_DAYS = 14; // once reached or messaged, the patient leaves the list for this long

export type Supply = { patientId: string; medicine: string; key: string; durationDays: number | null; start: Date };
export type Refill = { medicine: string; runsOut: Date };

/** Per patient, the medicines whose supply ends within REFILL_SOON_DAYS or ended up to REFILL_STALE_DAYS ago. `key` names the medicine, so a newer prescription for it replaces an older one. */
export function refillsDue(supplies: Supply[], now = new Date()): Map<string, Refill[]> {
  const groups = new Map<string, Supply[]>();
  for (const s of supplies) groups.set(`${s.patientId}\n${s.key}`, [...(groups.get(`${s.patientId}\n${s.key}`) ?? []), s]);
  const due = new Map<string, Refill[]>();
  for (const group of groups.values()) {
    const long = group.filter((s) => !s.durationDays || s.durationDays >= LONG_TERM_DAYS); // a short course of the same medicine neither renews nor hides a continuing supply
    if (!long.length) continue;
    const newest = long.reduce((a, b) => (b.start > a.start ? b : a));
    if (!newest.durationDays) continue; // no length on the newest prescription: when it runs out is not known
    const ends = Math.max(...long.filter((s) => s.durationDays).map((s) => s.start.getTime() + s.durationDays! * DAY));
    if (ends > now.getTime() + REFILL_SOON_DAYS * DAY || ends < now.getTime() - REFILL_STALE_DAYS * DAY) continue;
    due.set(newest.patientId, [...(due.get(newest.patientId) ?? []), { medicine: newest.medicine, runsOut: new Date(ends) }]);
  }
  return due;
}
