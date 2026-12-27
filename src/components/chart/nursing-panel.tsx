import { formatDate, formatDateTime, formatTime } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Callout, Pill, type Tone } from "@/components/tone";
import { LetterEditor } from "@/components/chart/letter-editor";
import { BRAND } from "@/lib/brand";
import { addCareNeedAction, reviewCareNeedAction, draftHandoverAction, rateAiAction, recordDoseAction, recordFluidAction, removeFluidAction, saveHandoverAction, confirmDoseCheckAction, requestDoseCheckAction } from "@/app/actions";
import { FLUID_IN, FLUID_OUT, FLUID_ROUTES, isIntake, URINE_LOW_ML_KG_H, URINE_WINDOW_HOURS, type DoseState } from "@/lib/clinical/nursing";
import { COMMON_NEEDS, PROGRESS, PROGRESS_SHORT, REVIEW_EVERY, type Progress } from "@/lib/care-plan";
import { DOSE_STATUS, type nursingChart } from "@/server/nursing";

/** A dose time that may be yesterday's: always with its day, so two "8:00 AM" doses cannot be confused. */
const slotTime = (d: Date | string) => formatDate(d, "EEE d MMM, h:mm a");

const STATE: Record<DoseState, [Tone, string]> = {
  due: ["amber", "due now"], overdue: ["red", "overdue"], "not-due": ["slate", "not due yet"],
  "as-needed": ["blue", "as needed"], done: ["green", "given"], unscheduled: ["slate", "no timing on the prescription"],
};
const DOSE_TONE: Record<string, Tone> = { GIVEN: "green", HELD: "amber", REFUSED: "red" };

type Review = Awaited<ReturnType<typeof nursingChart>>["plan"][number]["reviews"][number];
const ReviewLine = ({ r }: { r: Review }) => (
  <p className="text-sm"><Pill tone={r.progress === "WORSE" ? "red" : r.progress === "BETTER" ? "green" : "slate"}>{PROGRESS_SHORT[r.progress as Progress] ?? r.progress}</Pill> {r.note ? `${r.note} · ` : ""}<span className="hint">{formatDateTime(r.at)} · {r.byName}</span></p>
);

/** The medicines round and the fluid balance chart of one stay. Forms appear only for people who may record. */
export function NursingPanel({ stayId, chart, canGive, canChart, canHandover, canDraft }: { stayId: string; chart: Awaited<ReturnType<typeof nursingChart>>; canGive: boolean; canChart: boolean; canHandover: boolean; canDraft: boolean }) {
  const { lines, history, fluids, balance, urine, plan } = chart;
  const needs = plan.filter((n) => n.status === "ACTIVE"), closed = plan.filter((n) => n.status !== "ACTIVE");
  return (
    <>
      <section className="panel space-y-3" aria-labelledby="round">
        <h2 id="round">Medicines round</h2>
        {lines.length === 0 ? <p className="hint">No active prescriptions. A physician prescribes from the chart.</p> : (
          <ul className="divide-y">
            {lines.map((l) => (
              <li key={l.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="font-medium">{l.drug}{l.instruction && <span className="font-normal"> · {l.instruction}</span>}</p>
                  <Pill tone={l.ended ? "slate" : STATE[l.state][0]}>{l.ended ? "course ended" : `${STATE[l.state][1]}${l.dueAt && l.state !== "done" ? ` · ${l.state === "overdue" ? slotTime(l.dueAt) : formatTime(l.dueAt)}` : ""}`}</Pill>
                  {(l.missed.length > 0 || (l.ended && l.dueAt)) && <Pill tone="red">no record for {[...l.missed, ...(l.ended && l.dueAt ? [l.dueAt] : [])].map((m) => slotTime(m)).join("; ")}</Pill>}
                </div>
                <p className="hint">{l.lastGiven ? `Last given ${formatDateTime(l.lastGiven.at)} by ${l.lastGiven.by}` : "Not given yet during this stay"}{l.givenIn24h > 0 ? ` · ${l.givenIn24h} dose${l.givenIn24h === 1 ? "" : "s"} in the last 24 hours` : ""}</p>
                <p className="hint">{l.structured ? "Prescribed as: " : "The round reads this as: "}<strong className={l.state === "unscheduled" ? "text-amber-800" : undefined}>{l.readAs}</strong>{l.state === "unscheduled" ? ". It will not be called due or overdue: follow the prescription, and ask the prescriber to write the timing plainly." : ". If that is not what was prescribed, ask the prescriber to rewrite it."}</p>
                {l.highAlert && (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Pill tone="red">{l.unrecognised ? "second check · name not recognised" : `high-alert · ${l.highAlert}`}</Pill>
                    {l.unrecognised && <span className="hint basis-full">Nothing in this system recognises this name, so it is handled as high-alert. A prescriber or pharmacist can add it to the clinic&apos;s medicine list.</span>}
                    {l.check?.checkedAt ? <span>Second check by {l.check.checkedBy} at {formatTime(l.check.checkedAt)}{l.check.checkedByMe ? ". Someone else must record the dose." : "."}</span>
                      : l.check ? (l.check.askedByMe || !canGive ? <span>Waiting for a second person to check (asked by {l.check.askedBy} at {formatTime(l.check.askedAt)}).</span>
                        : <ActionButton action={confirmDoseCheckAction.bind(null, l.check.id)} confirm={`Confirm that you yourself checked ${l.drug}: the right patient, medicine, dose, route and time.`}>I have checked it independently</ActionButton>)
                      : chart.open && canGive ? <ActionButton action={requestDoseCheckAction.bind(null, stayId, l.id)}>Ask for a second check</ActionButton> : <span className="hint">Needs a second person&apos;s check before it is given.</span>}
                  </div>
                )}
                {l.allergy && <Callout tone="red" title={l.allergy}>Do not give. Ask the prescriber to review this prescription and record the dose as held.</Callout>}
                {chart.open && canGive && (l.state !== "done" || l.lateOnly) && (
                  <ActionForm action={recordDoseAction.bind(null, stayId, l.id)} submit="Record dose" variant="outline" className="space-y-2">
                    {l.missed.length === 0 && !l.ahead && l.slot && <input type="hidden" name="slot" value={new Date(l.slot).toISOString()} />}
                    {(l.missed.length > 0 || l.ahead) && (
                      <div>
                        <label className="label" htmlFor={`slot-${l.id}`}>Which dose is this record for?</label>
                        <select id={`slot-${l.id}`} name="slot" className="field" defaultValue={l.slot ? new Date(l.slot).toISOString() : new Date(l.missed[0]).toISOString()}>
                          {l.slot && <option value={new Date(l.slot).toISOString()}>The {slotTime(l.slot)} dose ({l.ended ? "no record: say what happened" : l.state === "due" ? "due now" : l.state === "overdue" ? "overdue" : "next"})</option>}
                          {l.missed.map((m) => <option key={String(m)} value={new Date(m).toISOString()}>The {slotTime(m)} dose (no record: say what happened)</option>)}
                          {l.ahead && <option value={new Date(l.ahead).toISOString()}>The {slotTime(l.ahead)} dose (next, a little ahead of its time)</option>}
                        </select>
                      </div>
                    )}
                    <div className="grid gap-2 sm:grid-cols-[10rem_1fr]">
                      <select name="status" aria-label={`What happened with ${l.drug}`} className="field" defaultValue={l.allergy ? "HELD" : "GIVEN"}>
                        {Object.entries(DOSE_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </select>
                      <input name="reason" maxLength={300} aria-label={`Reason for ${l.drug}`} className="field" placeholder={l.early ? "This dose is early: give the reason" : "Reason (needed if held or refused)"} />
                    </div>
                    <div><label className="label" htmlFor={`at-${l.id}`}>Charting {l.drug} late? <span className="font-normal">The time it was given, held or refused (empty means now).</span></label><input id={`at-${l.id}`} name="at" type="datetime-local" required={l.lateOnly} className="field sm:max-w-xs" />{l.lateOnly && <p className="hint">This course has ended. A dose given before it ended can still be charted: enter the time it was given.</p>}</div>
                    {l.highAlert && !(l.check?.checkedAt && !l.check.checkedByMe) && (
                      <div><label className="label" htmlFor={`solo-${l.id}`}>No second person available? <span className="font-normal">Only then: say why. It is recorded on the dose.</span></label><input id={`solo-${l.id}`} name="soloReason" maxLength={300} className="field" placeholder="Leave empty and ask for a second check whenever anyone can be reached" /></div>
                    )}
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        )}
        {history.length > 0 && (
          <details>
            <summary className="cursor-pointer text-sm font-medium text-primary">Doses recorded during this stay ({history.length}{history.length === 25 ? ", newest" : ""})</summary>
            <ul className="mt-2 space-y-1 text-sm">
              {history.map((d) => (
                <li key={d.id}>{formatDateTime(d.recordedAt)}{new Date(d.chartedAt).getTime() - new Date(d.recordedAt).getTime() > 10 * 60_000 ? ` (charted ${formatDateTime(d.chartedAt)})` : ""} · {d.drug} · <Pill tone={DOSE_TONE[d.status] ?? "slate"}>{DOSE_STATUS[d.status as keyof typeof DOSE_STATUS] ?? d.status}</Pill> · {d.recordedByName}{d.reason ? ` · ${d.reason}` : ""}{d.secondCheck ? <> · <span className={d.secondCheck.startsWith("NO ") ? "font-medium text-red-800" : undefined}>{d.secondCheck}</span></> : null}</li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <section className="panel space-y-3" aria-labelledby="fluids">
        <h2 id="fluids">Fluid balance, last 24 hours</h2>
        <dl className="grid grid-cols-3 gap-3 text-sm">
          <div><dt className="hint">In</dt><dd className="text-lg font-semibold">{balance.intake} mL</dd></div>
          <div><dt className="hint">Out</dt><dd className="text-lg font-semibold">{balance.output} mL</dd></div>
          <div><dt className="hint">Balance</dt><dd className="text-lg font-semibold">{balance.balance > 0 ? "+" : ""}{balance.balance} mL</dd></div>
        </dl>
        {urine?.low && <Callout tone="red" title={`Low urine output: ${urine.mlPerKgHour} mL/kg/h over the last ${URINE_WINDOW_HOURS} hours`}>Below {URINE_LOW_ML_KG_H} mL/kg/h for {URINE_WINDOW_HOURS} hours meets the KDIGO urine criterion for acute kidney injury. Tell the physician and check that all urine has been charted.</Callout>}
        {urine && !urine.low && <p className="hint">Urine output {urine.mlPerKgHour} mL/kg/h over the last {URINE_WINDOW_HOURS} hours (weight {chart.weightKg} kg).</p>}
        {!urine && <p className="hint">{chart.weightKg ? `Urine output is judged once urine has been charted for ${URINE_WINDOW_HOURS} hours.` : "Record the patient's weight with the observations to have urine output checked against the kidney-injury limit."}</p>}
        {chart.open && canChart && (
          <ActionForm action={recordFluidAction.bind(null, stayId)} submit="Add to chart" variant="outline">
            <div className="grid gap-3 sm:grid-cols-3">
              <div><label className="label" htmlFor="fluid-route">What</label>
                <select id="fluid-route" name="route" required className="field">
                  <optgroup label="In">{Object.entries(FLUID_IN).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</optgroup>
                  <optgroup label="Out">{Object.entries(FLUID_OUT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</optgroup>
                </select></div>
              <div><label className="label" htmlFor="fluid-volume">Volume (mL)</label><input id="fluid-volume" name="volumeMl" type="number" min={1} max={5000} step={1} required inputMode="numeric" className="field" /></div>
              <div><label className="label" htmlFor="fluid-at">Time <span className="hint">(empty means now)</span></label><input id="fluid-at" name="at" type="datetime-local" className="field" /></div>
            </div>
          </ActionForm>
        )}
        {fluids.length > 0 && (
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left"><th className="py-2 font-medium">Time</th><th className="font-medium">What</th><th className="font-medium">Volume</th><th className="font-medium">Charted by</th><th><span className="sr-only">Remove</span></th></tr></thead>
            <tbody className="divide-y">
              {fluids.map((f) => (
                <tr key={f.id}>
                  <td className="py-2">{formatDateTime(f.at)}</td>
                  <td>{isIntake(f.route) ? "In" : "Out"} · {FLUID_ROUTES[f.route as keyof typeof FLUID_ROUTES] ?? f.route}</td>
                  <td>{f.volumeMl} mL</td><td>{f.by}</td>
                  <td className="text-right">{chart.open && f.mine && <ActionButton action={removeFluidAction.bind(null, f.id)} confirm="Remove this entry from the fluid chart?">Remove</ActionButton>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {(plan.length > 0 || (chart.open && canChart)) && (
        <section className="panel space-y-3" aria-labelledby="careplan">
          <h2 id="careplan">Nursing care plan</h2>
          {!chart.open && needs.length > 0 && <p className="hint">These needs were still open when the stay ended.</p>}
          {needs.length === 0 ? <p className="hint">{closed.length ? "Every need on the plan is closed." : "Nothing on the plan yet. Add what this patient needs from nursing, in your own words."}</p> : (
            <ul className="divide-y" aria-label="Open needs">
              {needs.map((n) => (
                <li key={n.id} className="space-y-1 py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-medium">{n.problem}</span>
                    {n.due && <Pill tone={n.due.overdue ? "red" : "slate"}>{n.due.overdue ? `review due since ${slotTime(n.due.dueAt)}` : `next review by ${slotTime(n.due.dueAt)}`}</Pill>}
                  </div>
                  <p className="text-sm"><span className="font-medium">Aim:</span> {n.goal}</p>
                  <p className="whitespace-pre-wrap text-sm"><span className="font-medium">To do:</span> {n.interventions}</p>
                  <p className="hint">Review: {REVIEW_EVERY[n.reviewHours as keyof typeof REVIEW_EVERY] ?? `every ${n.reviewHours} hours`} · added {formatDateTime(n.createdAt)} by {n.createdByName}</p>
                  {n.reviews.slice(0, 3).map((r) => <ReviewLine key={r.id} r={r} />)}
                  {n.reviews.length > 3 && (
                    <details>
                      <summary className="cursor-pointer text-sm font-medium text-primary">Earlier reviews of {n.problem} ({n.reviews.length - 3})</summary>
                      <div className="mt-1 space-y-1">{n.reviews.slice(3).map((r) => <ReviewLine key={r.id} r={r} />)}</div>
                    </details>
                  )}
                  {chart.open && canChart && (
                    <ActionForm action={reviewCareNeedAction.bind(null, n.id)} submit="Record review" variant="outline" className="flex flex-wrap items-end gap-2 space-y-0 pt-1">
                      <div><label className="label" htmlFor={`progress-${n.id}`}>How is it now: {n.problem}</label><select id={`progress-${n.id}`} name="progress" required defaultValue="" className="field"><option value="" disabled>Choose</option>{Object.entries(PROGRESS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
                      <div className="min-w-0 flex-1"><label className="label" htmlFor={`note-${n.id}`}>Note<span className="sr-only"> for {n.problem}</span> <span className="hint">(needed when worse or closed early)</span></label><input id={`note-${n.id}`} name="note" maxLength={500} className="field" /></div>
                    </ActionForm>
                  )}
                </li>
              ))}
            </ul>
          )}
          {closed.length > 0 && (
            <details>
              <summary className="cursor-pointer text-sm font-medium text-primary">Closed needs ({closed.length})</summary>
              <ul className="mt-2 space-y-1 text-sm" aria-label="Closed needs">
                {closed.map((n) => <li key={n.id}><span className="font-medium">{n.problem}</span> · {PROGRESS_SHORT[n.reviews[0]?.progress as Progress] ?? "closed"}{n.reviews[0]?.note ? `: ${n.reviews[0].note}` : ""} <span className="hint">· {n.resolvedAt ? formatDateTime(n.resolvedAt) : ""} · {n.resolvedByName}</span></li>)}
              </ul>
            </details>
          )}
          {chart.open && canChart && (
            <ActionForm action={addCareNeedAction.bind(null, stayId)} submit="Add to care plan">
              <h3 className="font-medium">Add a need</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div><label className="label" htmlFor="need-problem">Need</label><input id="need-problem" name="problem" required maxLength={120} list="common-needs" className="field" placeholder="Risk of falling" /><datalist id="common-needs">{COMMON_NEEDS.map((c) => <option key={c} value={c} />)}</datalist></div>
                <div><label className="label" htmlFor="need-review">Look again</label><select id="need-review" name="reviewHours" defaultValue="8" className="field">{Object.entries(REVIEW_EVERY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
              </div>
              <div><label className="label" htmlFor="need-goal">Aim</label><input id="need-goal" name="goal" required maxLength={300} className="field" placeholder="No fall during this stay" /></div>
              <div><label className="label" htmlFor="need-todo">What is to be done</label><textarea id="need-todo" name="interventions" required maxLength={1000} rows={2} className="field" placeholder="Call bell within reach, bed at lowest height, help to the toilet" /><p className="hint">The patient can read the care plan in the copy of their record.</p></div>
            </ActionForm>
          )}
        </section>
      )}

      {(chart.handovers.length > 0 || (chart.open && canHandover)) && (
        <section className="panel space-y-3" aria-labelledby="handover-title">
          <h2 id="handover-title">Shift handover</h2>
          {chart.handovers.map((h) => (
            <article key={h.id} className="rounded-md border p-3 text-sm">
              <p className="hint">{formatDateTime(h.writtenAt)} · {h.writtenByName}{h.aiDrafted ? " · started from an AI draft, then reviewed" : ""}</p>
              <p className="mt-1 whitespace-pre-wrap">{h.text}</p>
            </article>
          ))}
          {chart.open && canHandover && (
            <LetterEditor save={saveHandoverAction.bind(null, stayId)} draft={canDraft ? draftHandoverAction.bind(null, stayId) : undefined} rate={rateAiAction} name="handover" label="Handover for the next shift (situation, background, assessment, recommendation)" submit="Save handover" assistant={BRAND.assistant} rows={7} />
          )}
        </section>
      )}
    </>
  );
}
