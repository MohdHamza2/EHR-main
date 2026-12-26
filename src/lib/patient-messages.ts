// Reminders a member of staff sends from the clinic's own phone: who may be messaged, what the patient is told, and the text.
// shortcut: nothing is sent by this system; a link opens SMS or WhatsApp on the staff member's device. Upgrade to a messaging provider when the clinic has an account (ROADMAP).

export const MESSAGE_CHANNELS = { SMS: "SMS", WHATSAPP: "WhatsApp" } as const;
export type MessageChannel = keyof typeof MESSAGE_CHANNELS;
export const CONSENT_METHODS = { IN_PERSON: "in person", PHONE: "by telephone", PORTAL: "in the patient portal" } as const;

// shortcut: wording written by the developers and not reviewed by a lawyer. Change the version with the text, so every answer shows what the patient was told.
export const MESSAGE_NOTICE = {
  version: "2027-01",
  text: "If you agree, the clinic will send short messages to your mobile number: a reminder before an appointment, and a note when our records show you are due a visit. A message gives the clinic's name and, for an appointment, the date and time. It never contains test results, diagnoses or medicines. Staff send it from the clinic's phone; SMS is carried by your mobile operator and WhatsApp by Meta. You can say no, and you can change your mind at any time, at the desk or in the patient portal. Your care is the same either way.",
} as const;

const indianMobile = (d: string) => /^[6-9]\d{9}$/.test(d); // ten digits starting 6 to 9

/**
 * A mobile number as digits with its country code, or null when it does not read as one. Ten digits are taken as Indian.
 * The rule above all: never return a number other than the one typed. Whatever could be read two ways is refused,
 * because a refusal costs a retyped number and a wrong guess messages a stranger.
 * shortcut: a foreign number of ten digits or fewer with its country code (Singapore, +65 8123 4567) is refused, since ten digits after a + are far more often an Indian mobile with the 91 forgotten.
 * shortcut: a landline typed with no gap after its area code (08023456789), or as three digits, a gap and seven (866 234 5678), cannot be told from a mobile.
 */
export function mobileDigits(value: string | null | undefined): string | null {
  let t = (value ?? "").trim();
  if (!/^[+\d\s()-]+$/.test(t)) return null; // a word, an extension, a pasted invisible character: not guessed at
  t = t.replace(/^00/, "+") // 00 is how + is dialled
    .replace(/^(\(?\+\d{1,3}\)?[\s-]*)\(0\)/, "$1") // +44 (0)7700 900123: that 0 is not dialled from abroad
    .replace(/[()]/g, " ").trim(); // a bracket separates, as in (080)23456789
  const d = t.replace(/\D/g, ""), plus = t.startsWith("+");
  if (plus && !d.startsWith("91")) return /^[1-9]\d{10,14}$/.test(d) ? d : null; // a foreign number, as typed
  const rest = plus ? t.replace(/^\+\s*91[\s-]*/, "") : d.length === 12 && d.startsWith("91") ? t.replace(/^91[\s-]*/, "") : t;
  if (/^(0\d{2,4}|(0[\s-]+)?\d{2})[\s-]+\d/.test(rest)) return null; // an area code, a gap, then the number (080 2345 6789, +91 80 2345 6789): a landline
  const national = rest.replace(/\D/g, "").replace(/^0/, "");
  return indianMobile(national) ? "91" + national : null;
}

/** The reminder itself. No name, reason, clinician or anything clinical: a phone can be read by someone else. */
export function reminderText(start: Date, clinic: { name: string; phone?: string }) {
  const when = start.toLocaleString("en-IN", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", hour12: true });
  return `${clinic.name}: a reminder of your appointment on ${when}. To change it, ${clinic.phone ? `call ${clinic.phone}` : "please contact the clinic"}. To stop these messages, tell us at any time.`;
}

/** An answer recorded before this version was told about appointment reminders only, so it does not cover a message that a visit is due. */
export const coversRecall = (notice: string) => notice >= "2027-01";

/** The message that a visit is due. It names no medicine, test or condition: a phone is read by other people. */
export const recallText = (clinic: { name: string; phone?: string }) =>
  `${clinic.name}: our records show you are due a visit. To book one, ${clinic.phone ? `call ${clinic.phone}` : "please contact the clinic"}. To stop these messages, tell us at any time.`;

/** A link that opens the channel on the staff member's device with the number and text filled in. */
export const messageLink = (channel: MessageChannel, digits: string, text: string) =>
  channel === "WHATSAPP" ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : `sms:+${digits}?&body=${encodeURIComponent(text)}`;

type Answer = { channel: string; granted: boolean; replacedAt: Date | null };
/** Where one channel stands, from a patient's answers, current first then newest. "ask-again" is a yes that ended when the mobile number or date of birth changed. */
export function consentState<T extends Answer>(answers: T[], channel: MessageChannel): { state: "agreed" | "refused" | "ask-again" | "not-asked"; current?: T } {
  const mine = answers.filter((a) => a.channel === channel), current = mine.find((a) => !a.replacedAt);
  return current ? { state: current.granted ? "agreed" : "refused", current } : { state: mine[0]?.granted ? "ask-again" : "not-asked" };
}
