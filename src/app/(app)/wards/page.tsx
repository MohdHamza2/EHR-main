import Link from "next/link";
import { authorize, can, requireUser } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Callout, Empty, NEWS_TONE, Pill } from "@/components/tone";
import { addBedsAction, createWardAction, setBedStatusAction } from "@/app/actions";
import { bedBoard, WARD_KINDS, wardSetup } from "@/server/inpatient";
import { roundSummary } from "@/server/nursing";

export const metadata = { title: "Wards" };
const kind = (k: string) => WARD_KINDS[k as keyof typeof WARD_KINDS] ?? k;

export default async function WardsPage() {
  const actor = await requireUser();
  if (!can(actor, "inpatient:read") && !can(actor, "wards:manage")) authorize(actor, "inpatient:read"); // neither job: refuse, not an empty page
  const [board, setup] = await Promise.all([can(actor, "inpatient:read") ? bedBoard(actor) : null, can(actor, "wards:manage") ? wardSetup(actor) : null]);
  const round = board ? await roundSummary(actor) : {};
  const manage = can(actor, "inpatient:manage");
  const stays = board?.flatMap((w) => w.beds.flatMap((b) => (b.stay ? [b.stay] : []))) ?? [];
  const late = stays.filter((s) => s.overdue).length, unwell = stays.filter((s) => s.last && s.last.news2.risk !== "low").length;
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header>
        <h1>Wards</h1>
        <p className="hint">{board ? "Every bed, who is in it, and their latest early-warning score. To admit someone, open their chart and choose Stays and referrals." : "Set up wards and beds. Your role does not see who is in them."}</p>
      </header>

      {board && stays.length > 0 && (late > 0 || unwell > 0) && (
        <Callout tone={unwell ? "red" : "amber"} title={`${stays.length} in-patient${stays.length === 1 ? "" : "s"}: ${unwell} with a raised early-warning score, ${late} with observations overdue`}>
          How often observations are due follows the NEWS2 score (Royal College of Physicians, 2017): every 12 hours at 0, every 4 to 6 hours at 1 to 4, hourly at 5 or more or 3 in one measure, continuous at 7 or more.
        </Callout>
      )}

      {board?.length === 0 && <div className="panel"><Empty>No wards have been set up yet. An administrator can add them on this page.</Empty></div>}
      {board?.map((w) => (
        <section key={w.id} className="panel space-y-3" aria-labelledby={`w-${w.id}`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id={`w-${w.id}`}>{w.name}</h2>
            <p className="hint">{kind(w.kind)} · {w.beds.filter((b) => b.stay).length} of {w.beds.length} beds occupied</p>
          </div>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {w.beds.map((b) => (
              <li key={b.id} className="rounded-md border p-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">Bed {b.label}</span>
                  {b.stay ? <Pill tone="blue">occupied · day {b.stay.day}</Pill> : b.status === "AVAILABLE" ? <Pill tone="green">free</Pill> : <Pill tone="amber">{b.status === "CLEANING" ? "being cleaned" : "out of service"}</Pill>}
                </div>
                {b.stay ? (
                  <div className="mt-2 space-y-1">
                    <p className="font-medium">{b.stay.patient.firstName} {b.stay.patient.lastName} <span className="hint font-normal">· {b.stay.patient.mrn}</span>{b.stay.patient.restricted && <Pill tone="amber" className="ml-1">restricted</Pill>}</p>
                    <p>{b.stay.reason}</p>
                    <p className="hint">{b.stay.attendingName} · since {formatDate(b.stay.admittedAt)}{b.stay.expectedDischarge ? ` · expected home ${formatDate(b.stay.expectedDischarge)}` : ""}</p>
                    <p className="flex flex-wrap gap-1">
                      {b.stay.last ? <Pill tone={NEWS_TONE[b.stay.last.news2.risk]}>NEWS2 {b.stay.last.news2.score}{b.stay.last.news2.missing.length ? " (incomplete)" : ""}</Pill> : <Pill tone="amber">no observations in 24 h</Pill>}
                      {b.stay.overdue && b.stay.last && <Pill tone="red">observations overdue</Pill>}
                      {round[b.stay.id]?.overdue ? <Pill tone="red">{round[b.stay.id].overdue} dose{round[b.stay.id].overdue === 1 ? "" : "s"} overdue</Pill> : round[b.stay.id]?.due ? <Pill tone="amber">{round[b.stay.id].due} dose{round[b.stay.id].due === 1 ? "" : "s"} due</Pill> : null}
                      {round[b.stay.id]?.untimed ? <Pill tone="amber">{round[b.stay.id].untimed} medicine{round[b.stay.id].untimed === 1 ? "" : "s"} with no timing read</Pill> : null}
                    </p>
                    <p className="flex gap-3 pt-1">
                      <Link href={`/wards/stay/${b.stay.id}`} className="font-medium text-primary hover:underline">Open stay</Link>
                      {can(actor, "clinical:read") && <Link href={`/patients/${b.stay.patient.id}?tab=vitals`} className="font-medium text-primary hover:underline">Record observations</Link>}
                    </p>
                  </div>
                ) : manage && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {b.status !== "AVAILABLE" && <ActionButton action={setBedStatusAction.bind(null, b.id, "AVAILABLE")}>Mark ready</ActionButton>}
                    {b.status === "AVAILABLE" && <ActionButton action={setBedStatusAction.bind(null, b.id, "OUT_OF_SERVICE")}>Take out of service</ActionButton>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}

      {setup && (
        <section className="panel space-y-4" aria-labelledby="setup">
          <h2 id="setup">Ward set-up</h2>
          {setup.length === 0 ? <Empty>No wards yet.</Empty> : (
            <ul className="divide-y text-sm">
              {setup.map((w) => (
                <li key={w.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <span><span className="font-medium">{w.name}</span> · {kind(w.kind)} · {w.beds} beds, {w.occupied} occupied{w.outOfService ? `, ${w.outOfService} out of service` : ""}</span>
                  <ActionForm action={addBedsAction.bind(null, w.id)} submit="Add beds" variant="outline" className="flex items-end gap-2 space-y-0">
                    <div><label className="label" htmlFor={`add-${w.id}`}>How many</label><input id={`add-${w.id}`} name="count" type="number" min={1} max={30} defaultValue={1} required className="field w-24" /></div>
                  </ActionForm>
                </li>
              ))}
            </ul>
          )}
          <ActionForm action={createWardAction} submit="Add ward">
            <div className="grid gap-3 sm:grid-cols-3">
              <div><label className="label" htmlFor="ward-name">Ward name</label><input id="ward-name" name="name" required maxLength={60} className="field" placeholder="Medical Ward A" /></div>
              <div><label className="label" htmlFor="ward-kind">Type</label><select id="ward-kind" name="kind" className="field">{Object.entries(WARD_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
              <div><label className="label" htmlFor="ward-beds">Number of beds</label><input id="ward-beds" name="beds" type="number" min={1} max={60} defaultValue={6} required className="field" /></div>
            </div>
          </ActionForm>
        </section>
      )}
    </div>
  );
}
