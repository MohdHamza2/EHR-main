import { ActionForm } from "@/components/action-form";
import { Pill } from "@/components/tone";
import { formatDate } from "@/lib/utils";
import { recordMessageConsentAction } from "@/app/actions";
import { ageOn } from "@/server/chart";
import { CONSENT_METHODS, MESSAGE_CHANNELS, MESSAGE_NOTICE, consentState, coversRecall, mobileDigits, type MessageChannel } from "@/lib/patient-messages";

type Answer = { id: string; channel: string; granted: boolean; number: string | null; notice: string; method: string; givenBy: string | null; byName: string; at: Date; replacedAt: Date | null };
export const CHANNELS = Object.keys(MESSAGE_CHANNELS) as MessageChannel[];
const how = (a: Answer) => `${CONSENT_METHODS[a.method as keyof typeof CONSENT_METHODS] ?? a.method}${a.givenBy ? `, answered by ${a.givenBy}` : ""} · recorded by ${a.byName} on ${formatDate(a.at)}`;

/** What the patient said about reminders by message, and the form the desk records an answer with. */
export function MessageConsent({ patientId, phone, dateOfBirth, answers, className }: { patientId: string; phone?: string; dateOfBirth: Date; answers: Answer[]; className: string }) {
  const child = ageOn(dateOfBirth) < 18, earlier = answers.filter((a) => a.replacedAt);
  return (
    <section id="reminders-by-message" className={className} aria-labelledby="msg-consent">
      <h2 id="msg-consent">Reminders by SMS and WhatsApp</h2>
      <ul className="space-y-1 text-sm">
        {CHANNELS.map((ch) => {
          const { state, current } = consentState(answers, ch);
          return (
            <li key={ch}>
              <span className="font-medium">{MESSAGE_CHANNELS[ch]}</span>{" "}
              {state === "agreed" ? <><Pill tone="green">agreed</Pill> to +{current!.number} · {how(current!)}{coversRecall(current!.notice) ? "" : " · appointment reminders only: ask again to include a message when a visit is due"}</>
                : state === "refused" ? <><Pill tone="slate">does not agree</Pill> {how(current!)}</>
                : state === "ask-again" ? <><Pill tone="amber">ask again</Pill> An earlier yes ended when the mobile number or date of birth on the record changed.</>
                : <Pill tone="slate">not asked</Pill>}
            </li>
          );
        })}
      </ul>
      {!mobileDigits(phone) && <p className="hint">{phone ? "The number on the record does not read as a mobile number" : "There is no mobile number on the record"}, so a yes cannot be recorded yet.</p>}
      <p className="hint">Say this before recording a yes: “{MESSAGE_NOTICE.text}”</p>
      <ActionForm action={recordMessageConsentAction.bind(null, patientId)} submit="Record answer" className="grid items-end gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div><label className="label" htmlFor="consent-channel">Reminders by</label><select id="consent-channel" name="channel" required defaultValue="" className="field"><option value="" disabled>Choose</option>{CHANNELS.map((ch) => <option key={ch} value={ch}>{MESSAGE_CHANNELS[ch]}</option>)}</select></div>
        <div><label className="label" htmlFor="consent-answer">Answer</label><select id="consent-answer" name="answer" required defaultValue="" className="field"><option value="" disabled>Choose</option><option value="yes">Agrees</option><option value="no">Does not agree, or wants them stopped</option></select></div>
        <div><label className="label" htmlFor="consent-method">How the answer was given</label><select id="consent-method" name="method" required defaultValue="" className="field"><option value="" disabled>Choose</option><option value="IN_PERSON">In person</option><option value="PHONE">By telephone</option></select></div>
        <div><label className="label" htmlFor="consent-givenBy">{child ? "Parent or guardian who answered" : "Answered by someone else (optional)"}</label><input id="consent-givenBy" name="givenBy" maxLength={120} placeholder="Name and relationship" className="field" /></div>
      </ActionForm>
      {earlier.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm font-medium text-primary">Earlier answers</summary>
          <ul className="mt-1 space-y-1 text-sm">{earlier.map((a) => <li key={a.id}>{MESSAGE_CHANNELS[a.channel as MessageChannel] ?? a.channel}: {a.granted ? `agreed to +${a.number}` : "did not agree"}, {how(a)}; replaced on {formatDate(a.replacedAt!)}</li>)}</ul>
        </details>
      )}
    </section>
  );
}
