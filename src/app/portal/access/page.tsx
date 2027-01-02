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
  "message.reply.draft": "Used the AI assistant to draft a reply", "appointment.book": "Booked an appointment", "appointment.confirm": "Confirmed your appointment request", "death.record": "Recorded a death on this record", "death.confirm": "Confirmed a step on the death record", "death.refuse": "Refused a step on the death record", "death.withdraw": "Withdrew a step on the death record", "death.correct.request": "Asked for the death record to be corrected", "recall.contact": "Contacted you because a visit is due", "appointment.reminder": "Recorded a reminder about your appointment", "patient.message-consent": "Recorded your answer about reminders by SMS or WhatsApp", "fhir.export": "Downloaded a copy of your record",
  "condition.add": "Added a health condition", "condition.resolve": "Marked a condition as resolved", "allergy.add": "Added an allergy", "allergy.remove": "Corrected an allergy", "immunization.add": "Recorded a vaccine", "user.create": "Created your portal account",
  "chart.restricted.open": "Opened your restricted record", "chart.outside-team.open": "Opened your record with a stated reason, without being on your care team", "careteam.add": "Added a person to your care team", "patient.own-physician.set": "Changed who is recorded as your own physician", "inpatient.attending.change": "Changed your attending physician in hospital", "theatre.operation.book": "Booked an operation for you", "theatre.operation.move": "Moved your operation to another time or theatre", "theatre.operation.anaesthetist": "Named or changed the anaesthetist of your operation", "theatre.operation.cancel": "Cancelled your operation", "theatre.papers.view": "Looked up which sheets on how to prepare can be handed to you", "theatre.preparation.paper": "Recorded that you have the new sheet on how to prepare, or were told the old one no longer holds", "theatre.preparation.call": "Recorded a telephone call to you about how to prepare for your operation", "theatre.preparation.said": "Recorded that you said you have the instructions on how to prepare, or took that record back", "theatre.preparation.print": "Opened the sheet on how to prepare for your operation, to print it", "theatre.operation.preparation": "Wrote, changed or removed the instructions on how to prepare for your operation", "theatre.operation.step": "Recorded a safety check of your operation", "theatre.count.record": "Wrote down a count of swabs and instruments at your operation", "theatre.count.void": "Struck out a count at your operation", "theatre.implant.record": "Recorded an implant placed at your operation", "theatre.implant.void": "Withdrew an implant recorded in error at your operation", "theatre.implants.found": "Found your name in the implant register by a lot or serial number, without opening your record", "theatre.implants.card": "Opened your implant card to print", "theatre.anaesthetic.save": "Worked on the anaesthetic record of your operation", "theatre.anaesthetic.sign": "Signed the anaesthetic record of your operation", "theatre.anaesthetic.addendum": "Added to the anaesthetic record of your operation", "theatre.note.print": "Opened the signed papers of your operation to print", "theatre.note.save": "Worked on the note of your operation", "theatre.note.sign": "Signed the note of your operation", "theatre.note.addendum": "Added to the note of your operation", "theatre.operations.view": "Looked at your operations",
  "nursing.careplan.add": "Added a need to your nursing care plan", "nursing.careplan.review": "Reviewed a need on your nursing care plan", "inpatient.stay.locate": "Was sent to your record from a hospital stay, to give a reason first", "message.thread.locate": "Was sent to your record from a message, to give a reason first", "careteam.remove": "Took a person off your care team", "inpatient.admit": "Admitted you to hospital", "inpatient.transfer": "Moved you to another bed", "inpatient.stay.withdraw": "Withdrew a hospital stay entered on your record by mistake", "inpatient.discharge": "Discharged you and signed the summary", "inpatient.stay.view": "Opened your hospital stay",
  "referral.create": "Wrote a referral letter", "referral.view": "Opened a referral letter", "lab.order": "Ordered tests", "lab.order.collect": "Collected a sample", "lab.order.result": "Entered a test result", "lab.order.cancel": "Cancelled a test order", "lab.hl7.import": "Received a result from an outside laboratory",
  "pharmacy.dispense": "Handed over a medicine", "imaging.upload": "Filed an image", "imaging.dicom.upload": "Filed a scan", "imaging.dicom.pieces": "Began sending a scan to your record", "imaging.view": "Opened your images", "imaging.image.view": "Looked at a scan", "imaging.image.mismatch": "Was refused an image that did not pass its storage check", "imaging.remove": "Removed an image filed by mistake",
  "billing.invoice.create": "Started a bill", "billing.invoice.view": "Opened a bill", "billing.invoice.issue": "Issued a bill", "billing.invoice.void": "Cancelled a bill", "billing.payment": "Recorded a payment", "billing.line.add": "Added a charge to a bill", "billing.line.remove": "Removed a charge from a bill", "billing.service.waive": "Marked a service as not to be billed", "billing.service.unwaive": "Put a service back to be billed",
  "note.dictation": "Dictated a visit note", "note.draft.discard": "Discarded a draft note", "hl7.adt.export": "Sent your admission details to another hospital system", "hl7.order.export": "Sent a test order to the laboratory",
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
                <tr key={e.id}><td className="whitespace-nowrap py-2 tabular-nums">{formatDateTime(e.occurredAt)}</td><td>{e.userName}<span className="hint"> · {ROLE_LABEL[e.userRole as keyof typeof ROLE_LABEL] ?? e.userRole}</span></td><td>{WHAT[e.action] ?? e.action.replace(/[._]/g, " ")}{e.reason && <span className="hint block">{e.reason}</span>}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="hint">If something here looks wrong, tell the clinic. You have the right to ask why your record was opened.</p>
    </div>
  );
}
