import { requireUser } from "@/lib/auth/session";
import { findLabTest } from "@/lib/clinical/catalog";
import { formatDate, formatDateTime } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Empty, Pill } from "@/components/tone";
import { enterLabResultsAction, enterReportAction, importHl7Action, markCollectedAction } from "@/app/actions";
import { findReportTest, kindOf, REPORT_KINDS } from "@/lib/labReport";
import { labQueue } from "@/server/lab";

export const metadata = { title: "Laboratory" };

/** For an order not ticked as collected: when its sample was taken. A patient who has died makes it required. */
const Taken = ({ id, died }: { id: string; died: boolean }) => (
  <div className="max-w-xs">
    <label className="label" htmlFor={id}>Sample taken at</label>
    <input id={id} name="collectedAt" type="datetime-local" required={died} aria-describedby={`${id}-hint`} className="field" />
    <p id={`${id}-hint`} className="hint">{died ? "Needed: a result is filed only for a sample taken before the death." : "Leave blank if it was taken just now."}</p>
  </div>
);

export default async function LabPage() {
  const orders = await labQueue(await requireUser());
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <h1>Laboratory</h1>
        <p className="hint">Open orders, urgent first. Check the name and date of birth against the sample label before entering a value. Abnormal results go straight to the physician&apos;s review list.</p>
      </header>
      <section className="space-y-3" aria-label="Open orders">
        {orders.length === 0 ? <div className="panel"><Empty>No open orders.</Empty></div> : orders.map((o) => (
          <article key={o.id} className="panel space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2>{o.patient.firstName} {o.patient.lastName}</h2>
                <p className="hint">{o.patient.mrn} · born {formatDate(o.patient.dateOfBirth)} · {o.patient.gender.toLowerCase()}</p>
                <p className="hint">Ordered by {o.orderedByName}, {formatDateTime(o.orderedAt)}{o.reason ? ` · ${o.reason}` : ""}</p>
              </div>
              <div className="flex items-center gap-2">
                {o.priority === "URGENT" && <Pill tone="red">urgent</Pill>}
                <Pill tone={o.status === "COLLECTED" ? "blue" : "slate"}>{o.status === "COLLECTED" ? `sample collected ${formatDateTime(o.collectedAt)}` : "awaiting sample"}</Pill>
                {o.died && <Pill tone="amber">patient has died{o.status === "ORDERED" ? ": take no new sample" : ""}</Pill>}
                {o.status === "ORDERED" && !o.died && <ActionButton action={markCollectedAction.bind(null, o.id)}>Sample collected</ActionButton>}
              </div>
            </div>
            <p className="hint">Order number for the outside lab: <code className="font-mono text-foreground">{o.id}</code> · <a href={`/api/hl7/order/${o.id}`} download className="font-medium text-primary hover:underline">Download as an HL7 order message</a></p>
            {o.pending.some((t) => !findReportTest(t)) && <ActionForm action={enterLabResultsAction.bind(null, o.id)} submit="Save results">
              <div className="grid gap-3 sm:grid-cols-3">
                {o.pending.filter((t) => !findReportTest(t)).map((t) => (
                  <div key={t}>
                    <label className="label" htmlFor={`${o.id}-${t}`}>{t} <span className="hint">({findLabTest(t)?.unit})</span></label>
                    <input id={`${o.id}-${t}`} name={`value:${t}`} type="number" step="any" className="field" />
                  </div>
                ))}
              </div>
              {o.status === "ORDERED" && <Taken id={`${o.id}-taken`} died={o.died} />}
              <p className="hint">Leave a test blank if it is not ready; the order stays open until every test has a value.</p>
            </ActionForm>}
            {o.pending.filter((t) => findReportTest(t)).map((t) => (
              <details key={t} className="rounded-md border p-3">
                <summary className="cursor-pointer font-medium">{t}: write the report</summary>
                <ActionForm action={enterReportAction.bind(null, o.id)} submit="File report" className="mt-3 space-y-3">
                  <input type="hidden" name="testName" value={t} />
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div><label className="label" htmlFor={`${o.id}-${t}-kind`}>Kind</label><select id={`${o.id}-${t}-kind`} name="kind" className="field" defaultValue={kindOf(t, false)}>{Object.entries(REPORT_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
                    <div><label className="label" htmlFor={`${o.id}-${t}-spec`}>Specimen</label><input id={`${o.id}-${t}-spec`} name="specimen" maxLength={120} className="field" placeholder="mid-stream urine" /></div>
                    <div><label className="label" htmlFor={`${o.id}-${t}-status`}>Status</label><select id={`${o.id}-${t}-status`} name="status" className="field" defaultValue="FINAL"><option value="PRELIMINARY">Preliminary (the order stays open)</option><option value="FINAL">Final</option><option value="CORRECTED">Corrected</option></select></div>
                  </div>
                  {o.status === "ORDERED" && <Taken id={`${o.id}-${t}-taken`} died={o.died} />}
                  <div><label className="label" htmlFor={`${o.id}-${t}-text`}>Report</label><textarea id={`${o.id}-${t}-text`} name="text" rows={3} required maxLength={8000} className="field" placeholder="As read at the bench: growth, cell counts, appearance" /></div>
                  <div>
                    <label className="label" htmlFor={`${o.id}-${t}-iso`}>Organisms and sensitivities <span className="hint">(cultures only)</span></label>
                    <textarea id={`${o.id}-${t}-iso`} name="isolates" rows={4} maxLength={6000} className="field font-mono text-xs" spellCheck={false} placeholder={"Escherichia coli | >100,000 CFU/mL\nampicillin R\nnitrofurantoin S 16"} />
                    <p className="hint">One line for each organism (its quantity after a |), then one line for each antibiotic ending in S, I or R, with the MIC after it if measured.</p>
                  </div>
                </ActionForm>
              </details>
            ))}
          </article>
        ))}
      </section>
      <section className="panel" aria-labelledby="hl7">
        <h2 id="hl7" className="mb-1">Import results from an outside laboratory</h2>
        <p className="hint mb-3">Paste one HL7 version 2 result message (ORU^R01). It is filed only when the record number and the date of birth both match a patient, and a message is never imported twice. Cultures, microscopy and other results in words are filed whole for a physician to read. A number in a unit this record does not use is converted only for the pairs on the published list; otherwise it goes on the physicians&apos; list and is not filed.</p>
        <ActionForm action={importHl7Action} submit="Import results">
          <label className="label" htmlFor="message">HL7 message</label>
          <textarea id="message" name="message" rows={7} required className="field font-mono text-xs" spellCheck={false} placeholder="MSH|^~\&|..." />
        </ActionForm>
      </section>
    </div>
  );
}
