import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { BRAND } from "@/lib/brand";
import { formatDate } from "@/lib/utils";
import { Empty, Pill, RESULT_TONE } from "@/components/tone";
import { ExplainResult } from "@/components/portal-widgets";
import { ActionForm } from "@/components/action-form";
import { explainResultAction, startThreadAction } from "@/app/actions";
import { loadOwnChart } from "@/server/chart";
import { ownStays } from "@/server/portal";
import { ownImplantCard } from "@/server/theatre";

export const metadata = { title: "My record" };

const range = (low: number | null, high: number | null) =>
  low !== null && high !== null ? ` · usual range ${low} to ${high}` : high !== null ? ` · usually up to ${high}` : low !== null ? ` · usually ${low} or more` : "";

export default async function PortalHome() {
  const actor = await requireUser();
  const [chart, stays, { implants }] = await Promise.all([loadOwnChart(actor), ownStays(actor), ownImplantCard(actor)]);
  const latest = chart.vitals[0];
  const active = chart.conditions.filter((c) => c.clinicalStatus !== "RESOLVED" && c.clinicalStatus !== "INACTIVE");
  return (
    <div className="space-y-4">
      <h1>Hello, {chart.firstName}</h1>

      <section className="panel space-y-2" aria-labelledby="meds">
        <div className="flex items-center justify-between gap-2"><h2 id="meds">My medicines</h2>{chart.medications.length > 0 && <Link href="/portal/prescription" className="text-sm font-medium text-primary hover:underline">Print my prescription</Link>}</div>
        {chart.medications.length === 0 ? <Empty>No current medicines.</Empty> : (
          <ul className="divide-y text-sm">
            {chart.medications.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <span><span className="font-medium">{m.medicationDisplay}</span>{m.dosageInstruction ? ` · ${m.dosageInstruction}` : ""}</span>
                <ActionForm action={startThreadAction} submit="Ask for a refill" variant="outline" className="space-y-1">
                  <input type="hidden" name="subject" value="Refill request" />
                  <input type="hidden" name="body" value={`Please send a refill prescription for ${m.medicationDisplay}.`} />
                </ActionForm>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel space-y-2" aria-labelledby="results">
        <h2 id="results">My test results</h2>
        {chart.labResults.length === 0 ? <Empty>No results yet.</Empty> : (
          <ul className="divide-y text-sm">
            {chart.labResults.slice(0, 12).map((r) => (
              <li key={r.id} className="space-y-2 py-3">
                <p><span className="font-medium">{r.testName}</span> · <strong>{r.value} {r.unit}</strong> <Pill tone={RESULT_TONE[r.interpretation]}>{r.interpretation === "normal" ? "in the usual range" : r.interpretation === "critical" ? "needs prompt attention" : `${r.interpretation}er than usual`}</Pill> <span className="hint">· {formatDate(r.collectedAt)}{range(r.referenceLow, r.referenceHigh)}</span></p>
                <ExplainResult action={explainResultAction.bind(null, r.id)} assistant={BRAND.assistant} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel space-y-2" aria-labelledby="visits">
        <h2 id="visits">After my visits</h2>
        {chart.notes.filter((n) => n.patientSummary).length === 0 ? <Empty>Visit summaries from your doctor will appear here.</Empty> : (
          <ul className="divide-y text-sm">{chart.notes.filter((n) => n.patientSummary).map((n) => <li key={n.id} className="py-2"><p className="hint">{formatDate(n.signedAt)} · {n.authorName} · <Link href={`/portal/visit/${n.id}`} className="font-medium text-primary hover:underline">Open to print</Link></p><p className="whitespace-pre-wrap">{n.patientSummary}</p></li>)}</ul>
        )}
      </section>

      <div className="grid gap-4 sm:grid-cols-2">
        <section className="panel space-y-2" aria-labelledby="conditions">
          <h2 id="conditions">My health conditions</h2>
          {active.length === 0 ? <Empty>None recorded.</Empty> : <ul className="space-y-1 text-sm">{active.map((c) => <li key={c.id}>{c.codeDisplay}</li>)}</ul>}
          <h2 className="pt-2">My allergies</h2>
          {chart.allergies.length === 0 ? <Empty>None recorded. Tell your care team if this is wrong.</Empty> : <ul className="space-y-1 text-sm">{chart.allergies.map((a) => <li key={a.id}>{a.codeDisplay}{a.reactionManifestation ? ` (${a.reactionManifestation})` : ""}</li>)}</ul>}
        </section>
        <section className="panel space-y-2" aria-labelledby="last-vitals">
          <h2 id="last-vitals">My last measurements</h2>
          {!latest ? <Empty>None recorded.</Empty> : (
            <dl className="grid grid-cols-2 gap-2 text-sm">
              {latest.values.systolicBp && <div><dt className="hint">Blood pressure</dt><dd>{latest.values.systolicBp}/{latest.values.diastolicBp}</dd></div>}
              {latest.values.heartRate && <div><dt className="hint">Heart rate</dt><dd>{latest.values.heartRate} per minute</dd></div>}
              {latest.values.weightKg && <div><dt className="hint">Weight</dt><dd>{latest.values.weightKg} kg</dd></div>}
              {latest.values.temperatureC && <div><dt className="hint">Temperature</dt><dd>{latest.values.temperatureC} °C</dd></div>}
              <div className="col-span-2"><dt className="sr-only">When</dt><dd className="hint">Taken on {formatDate(latest.at)}</dd></div>
            </dl>
          )}
          <h2 className="pt-2">My vaccines</h2>
          {chart.immunizations.length === 0 ? <Empty>None recorded.</Empty> : <ul className="space-y-1 text-sm">{chart.immunizations.map((i) => <li key={i.id}>{i.vaccine} · {formatDate(i.occurredAt)}</li>)}</ul>}
        </section>
      </div>

      {stays.length > 0 && (
        <section className="panel space-y-3" aria-labelledby="stays">
          <h2 id="stays">My hospital stays</h2>
          <ul className="divide-y">
            {stays.map((s) => (
              <li key={s.id} className="space-y-1 py-3 first:pt-0 last:pb-0">
                <p className="font-medium">{formatDate(s.admittedAt)} to {s.dischargedAt ? formatDate(s.dischargedAt) : ""} · {s.diagnosis || s.reason}</p>
                {s.followUp && <p className="text-sm"><span className="font-medium">Follow-up:</span> {s.followUp}</p>}
                <details className="text-sm">
                  <summary className="cursor-pointer font-medium text-primary">Read the discharge summary{s.dischargedByName ? ` written by ${s.dischargedByName}` : ""}</summary>
                  <p className="mt-2 whitespace-pre-wrap">{s.dischargeSummary}</p>
                  <p className="hint mt-2">This was written for you and your own doctor. If any of it is unclear, send a message from this page and ask. <Link href={`/portal/stay/${s.id}`} className="font-medium text-primary hover:underline">Open to print</Link></p>
                </details>
              </li>
            ))}
          </ul>
        </section>
      )}

      {implants.length > 0 && (
        <section className="panel space-y-2" aria-labelledby="implants">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="implants">My implants</h2><Link href="/portal/implants" className="text-sm font-medium text-primary hover:underline">Open my implant card</Link></div>
          <ul className="space-y-1 text-sm">{implants.map((m) => <li key={m.id} className="break-words">{m.description}{m.site ? ` (${m.site})` : ""} · placed on {formatDate(m.placedOn)}</li>)}</ul>
          <p className="hint">The card lists the maker, lot and serial number of each one. Print it or keep it on your phone, and show it before a scan or an operation. Only implants placed and recorded at this clinic are listed.</p>
        </section>
      )}

      <section className="panel space-y-2" aria-labelledby="download">
        <h2 id="download">Take my record with me</h2>
        <p className="hint">Your record belongs to you. Download it in the standard FHIR format that other hospitals and health apps can read.</p>
        <a href="/portal/export" download="my-health-record.json" className="text-sm font-medium text-primary hover:underline">Download my health record</a>
      </section>
    </div>
  );
}
