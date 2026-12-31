import Link from "next/link";
import { authorize, can, requireUser } from "@/lib/auth/session";
import { formatDate, formatDateTime, formatTime } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Callout, Empty, Pill, type Tone } from "@/components/tone";
import { cancelOperationAction, paperMistakeOnListAction, paperNoneOnListAction, paperToldOnListAction, createTheatreAction, moveOperationAction, operationStepAction, setAnaesthetistAction, setTheatreActiveAction } from "@/app/actions";
import { ANAESTHESIA, OP_STATUS, SIDES, SIGN_OUT_DIFFERS, STEPS, type Anaesthesia, type Side, needsAnaesthetist, noneAsk, paperNote } from "@/lib/theatre";
import { CountSheet, ImplantList } from "@/components/chart/theatre-sheet";
import { surgeonChoices, theatreList, theatres } from "@/server/theatre";
import { address } from "@/lib/bound";

export const metadata = { title: "Theatre" };
const TONE: Record<string, Tone> = { BOOKED: "slate", IN_THEATRE: "blue", DONE: "green", CANCELLED: "amber" };
const link = "font-medium text-primary hover:underline";

export default async function TheatrePage({ searchParams }: { searchParams: Promise<{ day?: string }> }) {
  const actor = await requireUser();
  if (!can(actor, "theatre:read") && !can(actor, "wards:manage")) authorize(actor, "theatre:read"); // neither job: refuse, not an empty page
  const { day } = await address(searchParams);
  const [list, setup] = await Promise.all([can(actor, "theatre:read") ? theatreList(actor, day) : null, can(actor, "wards:manage") ? theatres(actor) : null]);
  const manage = can(actor, "theatre:manage");
  const physicians = manage && list ? await surgeonChoices(actor) : [];
  const rooms = list?.theatres.filter((t) => t.isActive) ?? [];

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <header>
        <h1>Theatre</h1>
        <p className="hint">{list ? "Each theatre's operations for the day, in the order they are planned. To book one, open the patient's chart and choose Stays and referrals." : "Set up the operating theatres here. The lists themselves are for the clinical team."}</p>
        {list && <p className="no-print text-sm"><Link href="/theatre/implants" className={link}>Implant register</Link> <span className="hint">· who received an implant of a lot, for a recall</span> · <Link href="/theatre/preparation" className={link}>Preparation list</Link> <span className="hint">· coming operations whose patient still needs how to prepare</span></p>}
      </header>

      {list && list.awaiting.length > 0 && (
        <section className="panel space-y-2" aria-labelledby="owed">
          <h2 id="owed">Operation notes awaiting you ({list.owed})</h2>
          <p className="hint">Operations you were the surgeon of that are finished and have no signed note, oldest first.{list.owed > list.awaiting.length ? ` The ${list.awaiting.length} oldest are shown.` : ""}</p>
          <ul className="divide-y text-sm">
            {list.awaiting.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 break-words"><span className="font-medium">{o.patient.firstName} {o.patient.lastName}</span> <span className="hint">· {o.patient.mrn}</span> · {o.procedure} · {formatDate(o.start)}</span>
                <Link href={`/patients/${o.patientId}?tab=care#ops`} className={link}>{o.drafted ? "Continue the draft" : "Write the note"}<span className="sr-only"> for {o.patient.firstName} {o.patient.lastName}</span></Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {list && list.recordsAwaiting.length > 0 && (
        <section className="panel space-y-2" aria-labelledby="owed-records">
          <h2 id="owed-records">Anaesthetic records awaiting you ({list.recordsOwed})</h2>
          <p className="hint">Operations you were named the anaesthetist of that are finished, or were called off with a draft left, and have no signed record, oldest first.{list.recordsOwed > list.recordsAwaiting.length ? ` The ${list.recordsAwaiting.length} oldest are shown.` : ""}</p>
          <ul className="divide-y text-sm">
            {list.recordsAwaiting.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 break-words"><span className="font-medium">{o.patient.firstName} {o.patient.lastName}</span> <span className="hint">· {o.patient.mrn}</span> · {o.procedure} · {formatDate(o.start)}</span>
                <Link href={`/patients/${o.patientId}?tab=care#ops`} className={link}>{o.drafted ? "Continue the draft" : "Write the record"}<span className="sr-only"> for {o.patient.firstName} {o.patient.lastName}</span></Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {list && (
        <>
          <nav className="no-print flex flex-wrap items-center gap-4 text-sm" aria-label="Day">
            <Link href={`/theatre?day=${list.day.previous}`} className={link}>← Previous</Link>
            <span className="font-medium">{formatDate(list.day.from, "EEEE d MMMM yyyy")}{list.day.today ? " (today)" : ""}</span>
            <Link href={`/theatre?day=${list.day.next}`} className={link}>Next →</Link>
            {!list.day.today && <Link href="/theatre" className={link}>Today</Link>}
          </nav>
          {manage && <Callout tone="slate">Recording a pause here says your theatre’s own safety checklist was completed at that point. It does not replace the checklist.</Callout>}
          {list.theatres.length === 0 && <Empty>No theatre is set up yet. An administrator adds theatres on this page.</Empty>}
          {list.theatres.map((t) => (
            <section key={t.id} className="panel space-y-3" aria-label={t.name}>
              <h2>{t.name}{t.isActive ? "" : " (out of use)"}</h2>
              {t.operations.length === 0 ? <p className="hint">Nothing booked for this day.</p> : (
                <ol className="divide-y">
                  {t.operations.map((o) => (
                    <li key={o.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span><span className="font-medium">{o.carried ? `${o.status === "BOOKED" ? "Planned for" : "Since"} ${formatDateTime(o.start)}${o.status === "BOOKED" ? ", not started" : ""}` : `${formatTime(o.start)} to ${formatTime(o.end)}`}</span> · <Link href={`/patients/${o.patient.id}`} className={link}>{o.patient.firstName} {o.patient.lastName}</Link> <span className="hint">· {o.patient.mrn}{o.bed ? ` · ${o.bed}` : ""}</span></span>
                        <span className="flex flex-wrap items-center gap-2">
                          {o.noteState === "SIGNED" ? <Pill tone="green">note signed</Pill> : o.noteState === "DRAFT" ? <Pill tone="amber">note in draft</Pill> : o.noteState === "NONE" && o.status === "DONE" ? <Pill tone="amber">no note yet</Pill> : null}
                          {o.recordState === "SIGNED" ? <Pill tone="green">anaesthetic record signed</Pill> : o.recordState === "DRAFT" ? <Pill tone="amber">anaesthetic record in draft</Pill> : o.recordState === "NONE" && o.status === "DONE" && needsAnaesthetist(o.anaesthesia) ? <Pill tone="amber">no anaesthetic record yet</Pill> : null}
                          <Pill tone={TONE[o.status] ?? "slate"}>{OP_STATUS[o.status] ?? o.status}</Pill>
                        </span>
                      </div>
                      <p className="break-words text-sm"><span className="font-medium">{o.procedure}</span>{o.side ? ` · side: ${SIDES[o.side as Side] ?? o.side}` : ""}{o.anaesthesia ? ` · anaesthesia: ${ANAESTHESIA[o.anaesthesia as Anaesthesia] ?? o.anaesthesia}` : ""} · surgeon {o.surgeonName}{o.anaesthetistName ? ` · anaesthetist ${o.anaesthetistName}` : ""}</p>
                      {o.note && <p className="hint whitespace-pre-wrap break-words">{o.note}</p>}
                      {o.signInAt && <p className="hint">Sign in {formatTime(o.signInAt)} by {o.signInByName}{o.timeOutAt ? ` · time out ${formatTime(o.timeOutAt)} by ${o.timeOutByName}` : ""}{o.signOutAt ? ` · sign out ${formatTime(o.signOutAt)} by ${o.signOutByName}` : ""}</p>}
                      {o.status === "CANCELLED" && <p className="hint break-words">Cancelled {formatDateTime(o.cancelledAt)} by {o.cancelledByName}{o.cancelReason ? `: ${o.cancelReason}` : ""}{o.bookedInError ? " · booked by mistake, not shown to the patient" : ""}{o.preparationPrintedAt ? ` · ${paperNote(o.preparationHanded, formatDateTime(o.preparationPrintedAt), true, undefined, o.paperOpeners)}` : ""}</p>}
                      {o.status === "CANCELLED" && o.preparationPrintedAt && manage && <ActionButton action={paperToldOnListAction.bind(null, o.id)} confirm="Record that the patient was told? This cannot be undone.">The patient was told<span className="sr-only">: {o.patient.firstName} {o.patient.lastName}, the operation is called off</span></ActionButton>}
                      {o.status === "CANCELLED" && o.preparationPrintedAt && !o.preparationHanded && manage && <ActionButton action={paperNoneOnListAction.bind(null, o.id, o.paperToken)} confirm={noneAsk(o.paperOpeners)}>No sheet was handed over<span className="sr-only">: {o.patient.firstName} {o.patient.lastName}</span></ActionButton>}
                      {o.status === "CANCELLED" && o.preparationHanded && manage && <ActionButton action={paperMistakeOnListAction.bind(null, o.id, String(o.preparationPrintedAt?.getTime() ?? 0))} confirm="Record that 'The patient has this sheet' was pressed by mistake? What that answer replaced is put back as it was.">Hand-over recorded by mistake<span className="sr-only">: {o.patient.firstName} {o.patient.lastName}</span></ActionButton>}
                      {!o.closed && <><CountSheet op={o} who={`${o.patient.firstName} ${o.patient.lastName}`} manage={manage} /><ImplantList op={o} who={`${o.patient.firstName} ${o.patient.lastName}`} manage={manage} /></>}
                      {o.closed ? (o.next && <p className="text-sm"><Link href={`/patients/${o.patient.id}`} className={link}>Open chart, with a reason</Link></p>) : manage && (
                        <div className="no-print space-y-2">
                          {o.next === "SIGN_IN" && list.day.future && <p className="hint">The sign in is recorded on the day of the operation.</p>}
                          {o.next === "SIGN_OUT" && o.count.state === "OPEN" && <p className="hint">Write down the closing count before the sign out. {o.counts.some((c) => c.kind === "CLOSING") ? "After a count is struck out or something is added, the team counts again." : "If the counts were started by mistake, strike them out."}</p>}
                          {o.next && !(o.next === "SIGN_IN" && list.day.future) && !(o.next === "SIGN_OUT" && o.count.state === "OPEN") && (
                            // keyed by the pause: the "Recorded." of one pause must not stay on screen under the next
                            <ActionForm key={`${o.next}-${o.count.state}`} action={operationStepAction.bind(null, o.id, o.next)} submit={`Record ${STEPS[o.next].label.toLowerCase()}`} variant="outline" className="space-y-2 rounded-md border p-3">
                              <p className="text-sm font-medium">{STEPS[o.next].label}, {STEPS[o.next].when}</p>
                              <p className="break-words font-semibold">{o.patient.firstName} {o.patient.lastName} · {o.procedure} · side: {SIDES[o.side as Side] ?? o.side}</p>
                              <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="confirmed" required className="mt-1" /><span>{o.next === "SIGN_OUT" && o.count.state === "DIFFERS" ? SIGN_OUT_DIFFERS : STEPS[o.next].confirm}<span className="sr-only"> ({o.patient.firstName} {o.patient.lastName})</span></span></label>
                              <input type="hidden" name="counts" value={o.count.state} />
                            </ActionForm>
                          )}
                          {o.canName && (
                            <details>
                              <summary className="cursor-pointer text-sm font-medium text-primary">{o.anaesthetistName ? "Change" : "Name"} the anaesthetist of {o.patient.firstName} {o.patient.lastName}</summary>
                              <ActionForm action={setAnaesthetistAction.bind(null, o.id)} submit="Save anaesthetist" variant="outline" className="mt-2 flex flex-wrap items-end gap-2 space-y-0">
                                <div><label className="label" htmlFor={`gas-${o.id}`}>Anaesthetist</label><select key={o.anaesthetistId ?? ""} id={`gas-${o.id}`} name="anaesthetistId" defaultValue={o.anaesthetistId ?? ""} className="field"><option value="">Not named</option>{/* an account closed since: still shown, so saving does not clear the name by accident */}{o.anaesthetistId && !physicians.some((u) => u.id === o.anaesthetistId) && <option value={o.anaesthetistId}>{o.anaesthetistName} (account closed)</option>}{physicians.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
                              </ActionForm>
                            </details>
                          )}
                          {(o.prepStale || o.prepPaperOld) && <p className="text-sm text-amber-900">{o.prepStale && "The instructions on how to prepare were written before this operation was moved, and the patient sees them with a warning. "}{o.prepPaperOld && `${paperNote(o.preparationHanded, formatDateTime(o.preparationPrintedAt), false, undefined, o.paperOpeners)} `}<Link href={`/patients/${o.patient.id}?tab=care#ops`} className="font-medium text-primary hover:underline">Read them again on the chart<span className="sr-only"> of {o.patient.firstName} {o.patient.lastName}</span></Link>.</p>}
                          {o.canMove && rooms.length > 0 && (
                            <details>
                              <summary className="cursor-pointer text-sm font-medium text-primary">Move {o.patient.firstName} {o.patient.lastName}</summary>
                              <ActionForm action={moveOperationAction.bind(null, o.id)} submit="Move operation" variant="outline" className="mt-2 flex flex-wrap items-end gap-2 space-y-0">
                                <div><label className="label" htmlFor={`mv-t-${o.id}`}>Theatre</label><select id={`mv-t-${o.id}`} name="theatreId" defaultValue={t.id} className="field">{rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>
                                <div><label className="label" htmlFor={`mv-s-${o.id}`}>New start</label><input id={`mv-s-${o.id}`} name="start" type="datetime-local" required defaultValue={formatDate(o.start, "yyyy-MM-dd'T'HH:mm")} className="field" /></div>
                                <div><label className="label" htmlFor={`mv-m-${o.id}`}>Minutes</label><input id={`mv-m-${o.id}`} name="minutes" type="number" min={10} max={720} required defaultValue={o.minutes} className="field w-24" /></div>
                              </ActionForm>
                            </details>
                          )}
                          {o.canCancel && (
                            <details>
                              <summary className="cursor-pointer text-sm font-medium text-primary">Cancel the operation of {o.patient.firstName} {o.patient.lastName}</summary>
                              <ActionForm action={cancelOperationAction.bind(null, o.id)} submit="Cancel operation" variant="outline" className="mt-2 flex flex-wrap items-end gap-2 space-y-0">
                                {o.preparationPrintedAt && <p className="w-full text-sm text-amber-900">{paperNote(o.preparationHanded, formatDateTime(o.preparationPrintedAt), true, undefined, o.paperOpeners).replace("say so.", "say so on the chart once it is called off.")}</p>}<div className="min-w-0 flex-1"><label className="label" htmlFor={`cx-${o.id}`}>Why it is called off</label><input id={`cx-${o.id}`} name="reason" required minLength={5} maxLength={300} className="field" /></div>
                                {!o.signInAt && <>
                                  <label className="flex w-full items-start gap-2 text-sm"><input type="checkbox" name="inError" className="mt-1" /><span>It was booked by mistake (wrong patient or wrong details)</span></label>
                                  <p className="hint w-full">The patient sees on the portal that an operation was called off, without the reason. One booked by mistake is not shown to them. The tick cannot be changed afterwards.</p>
                                </>}
                              </ActionForm>
                            </details>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </section>
          ))}
        </>
      )}

      {setup && (
        <section className="panel space-y-4" aria-labelledby="theatre-setup">
          <h2 id="theatre-setup">Theatre set-up</h2>
          {setup.length === 0 ? <Empty>No theatres yet.</Empty> : (
            <ul className="divide-y text-sm">
              {setup.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <span><span className="font-medium">{t.name}</span> · {t.isActive ? "in use" : "out of use"} · {t.toCome} operation{t.toCome === 1 ? "" : "s"} still to come</span>
                  <ActionButton action={setTheatreActiveAction.bind(null, t.id, !t.isActive)}>{t.isActive ? `Take ${t.name} out of use` : `Bring ${t.name} back into use`}</ActionButton>
                </li>
              ))}
            </ul>
          )}
          <ActionForm action={createTheatreAction} submit="Add theatre" variant="outline" className="flex flex-wrap items-end gap-2 space-y-0">
            <div><label className="label" htmlFor="theatre-name">Name</label><input id="theatre-name" name="name" required minLength={2} maxLength={60} className="field" placeholder="Theatre 1" /></div>
          </ActionForm>
        </section>
      )}
    </div>
  );
}
