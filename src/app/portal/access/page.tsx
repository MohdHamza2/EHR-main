import { requireUser } from "@/lib/auth/session";
import { ROLE_LABEL } from "@/lib/auth/roles";
import { formatDateTime } from "@/lib/utils";
import { Empty } from "@/components/tone";
import { accessLog } from "@/server/portal";

export const metadata = { title: "Who has seen my record" };

// Plain-language names for the audit actions a patient is most likely to see.
const WHAT: Record<string, string> = {
  "chart.view": "Opened your chart", "patient.view": "Viewed your registration details", "patient.update": "Updated your registration details", "vitals.record": "Recorded your measurements",
  "medication.prescribe": "Prescribed a medicine", "medication.prescribe.override": "Prescribed a medicine after reviewing a safety alert", "medication.stop": "Stopped a medicine",
  "lab.add": "Added a test result", "lab.acknowledge": "Reviewed a test result", "note.save": "Wrote a visit note", "note.sign": "Signed a visit note", "note.draft": "Used the AI assistant to draft a visit note",
  "chart.brief": "Used the AI assistant to summarise your chart", "message.thread.view": "Read your message", "message.reply": "Replied to your message", "message.send": "Sent you a message",
  "message.reply.draft": "Used the AI assistant to draft a reply", "appointment.book": "Booked an appointment", "appointment.confirm": "Confirmed your appointment request", "fhir.export": "Downloaded a copy of your record",
  "condition.add": "Added a health condition", "condition.resolve": "Marked a condition as resolved", "allergy.add": "Added an allergy", "allergy.remove": "Corrected an allergy", "immunization.add": "Recorded a vaccine", "user.create": "Created your portal account",
};

export default async function AccessLogPage() {
  const events = await accessLog(await requireUser());
  return (
    <div className="space-y-4">
      <header>
        <h1>Who has seen my record</h1>
        <p className="hint">Every time a member of staff opens or changes your record, it is written down. This is the list for your record, newest first.</p>
      </header>
      <div className="panel">
        {events.length === 0 ? <Empty>Nobody has opened your record yet.</Empty> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left"><th className="py-2 font-medium">When</th><th className="font-medium">Who</th><th className="font-medium">What they did</th></tr></thead>
            <tbody className="divide-y">
              {events.map((e) => (
                <tr key={e.id}><td className="whitespace-nowrap py-2 tabular-nums">{formatDateTime(e.occurredAt)}</td><td>{e.userName}<span className="hint"> · {ROLE_LABEL[e.userRole as keyof typeof ROLE_LABEL] ?? e.userRole}</span></td><td>{WHAT[e.action] ?? e.action.replace(/[._]/g, " ")}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="hint">If something here looks wrong, tell the clinic. You have the right to ask why your record was opened.</p>
    </div>
  );
}
