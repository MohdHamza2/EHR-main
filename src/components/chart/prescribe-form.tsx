"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Feedback, useFormAction } from "@/components/action-form";
import { Callout } from "@/components/tone";
import { describeFrequency, frequencyOf } from "@/lib/clinical/nursing";
import { DOSE_UNITS, FREQUENCIES, ROUTES, parseTimes, sigProblem, sigText, type Sig } from "@/lib/clinical/sig";
import type { ActionState } from "@/lib/action";
import type { PrescribeOutcome } from "@/app/actions";

type Action = (prev: ActionState, data: FormData) => Promise<ActionState<PrescribeOutcome>>; // a blocked order keeps its fields so the prescriber can add a reason
const TONE = { contraindicated: "red", major: "red", moderate: "amber" } as const;
const BLANK = { doseAmount: "", doseUnit: "mg", route: "ORAL", frequency: "", times: "", asNeeded: false, minIntervalHours: "", durationDays: "", instructions: "" };

export function PrescribeForm({ action }: { action: Action }) {
  const { state, pending, form, onSubmit } = useFormAction(action);
  const [options, setOptions] = useState<string[]>([]);
  const [f, setF] = useState(BLANK);
  const set = (patch: Partial<typeof BLANK>) => setF((v) => ({ ...v, ...patch }));
  const blocked = state.data?.saved === false && !state.data.needsIdentity;
  const structured = !!f.frequency || f.asNeeded;
  const fixedTimes = !f.asNeeded && !!FREQUENCIES[f.frequency]?.times;

  // What will be stored, shown before it is saved so the prescriber can compare it with what they meant
  const times = fixedTimes ? parseTimes(f.times) : [];
  const sig: Sig = { doseAmount: Number(f.doseAmount), doseUnit: f.doseUnit, route: f.route, frequency: f.frequency || null, scheduledTimes: times ?? [], asNeeded: f.asNeeded, minIntervalHours: f.minIntervalHours ? Number(f.minIntervalHours) : null, durationDays: f.durationDays ? Number(f.durationDays) : null };
  const problem = structured ? (times ? sigProblem(sig) : "Write the times of day as hours and minutes, for example 08:00, 20:00.") : null;

  // Drug-name suggestions from RxTerms through our own server; only the typed text is sent.
  async function suggest(q: string) {
    if (q.trim().length < 3) return;
    const res = await fetch(`/api/terminology/drugs?q=${encodeURIComponent(q.trim())}`).catch(() => null);
    if (res?.ok) setOptions(await res.json());
  }

  return (
    <form ref={form} onSubmit={onSubmit} onReset={() => setF(BLANK)} className="space-y-3">
      <div>
        <label className="label" htmlFor="drug">Medicine and strength</label>
        <input id="drug" name="drug" list="drug-options" required className="field" placeholder="e.g. Amlodipine 5 mg tablet" autoComplete="off" onChange={(e) => suggest(e.target.value)} />
        <datalist id="drug-options">{options.map((o) => <option key={o} value={o} />)}</datalist>
      </div>
      <fieldset className="grid gap-3 sm:grid-cols-6">
        <legend className="label mb-1">Dose and timing</legend>
        <div><label className="label" htmlFor="doseAmount">Dose</label><input id="doseAmount" name="doseAmount" inputMode="decimal" className="field" placeholder="5" value={f.doseAmount} onChange={(e) => set({ doseAmount: e.target.value })} /></div>
        <div><label className="label" htmlFor="doseUnit">Unit</label><select id="doseUnit" name="doseUnit" className="field" value={f.doseUnit} onChange={(e) => set({ doseUnit: e.target.value })}>{DOSE_UNITS.map((u) => <option key={u}>{u}</option>)}</select></div>
        <div><label className="label" htmlFor="route">Route</label><select id="route" name="route" className="field" value={f.route} onChange={(e) => set({ route: e.target.value })}>{Object.entries(ROUTES).map(([k, r]) => <option key={k} value={k}>{r.label}</option>)}</select></div>
        <div>
          <label className="label" htmlFor="frequency">How often</label>
          <select id="frequency" name="frequency" className="field" value={f.frequency} onChange={(e) => set({ frequency: e.target.value, times: (FREQUENCIES[e.target.value]?.times ?? []).join(", ") })}>
            <option value="">Written in words below</option>
            {Object.entries(FREQUENCIES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
        </div>
        <div><label className="label" htmlFor="times">Times of day</label><input id="times" name="times" className="field" placeholder="08:00, 20:00" disabled={!fixedTimes} value={fixedTimes ? f.times : ""} onChange={(e) => set({ times: e.target.value })} /></div>
        <div><label className="label" htmlFor="durationDays">Days <span className="hint">(optional)</span></label><input id="durationDays" name="durationDays" inputMode="numeric" className="field" value={f.durationDays} onChange={(e) => set({ durationDays: e.target.value })} /></div>
        <div className="flex items-center gap-2 sm:col-span-3"><input id="asNeeded" name="asNeeded" type="checkbox" checked={f.asNeeded} onChange={(e) => set({ asNeeded: e.target.checked })} /><label htmlFor="asNeeded" className="text-sm">Only when needed</label></div>
        {f.asNeeded && <div className="sm:col-span-3"><label className="label" htmlFor="minIntervalHours">Least hours between two doses</label><input id="minIntervalHours" name="minIntervalHours" inputMode="numeric" className="field" placeholder={String(FREQUENCIES[f.frequency]?.everyHours ?? 6)} value={f.minIntervalHours} onChange={(e) => set({ minIntervalHours: e.target.value })} /></div>}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label className="label" htmlFor="instructions">{structured ? <>Anything else <span className="hint">(optional, for example: after food)</span></> : "Instructions in words"}</label>
          <input id="instructions" name="instructions" required={!structured} className="field" placeholder={structured ? "after food" : "1 tablet once daily"} value={f.instructions} onChange={(e) => set({ instructions: e.target.value })} aria-describedby="read-as" />
        </div>
        {!structured && <div><label className="label" htmlFor="duration">Duration (optional)</label><input id="duration" name="duration" className="field" placeholder="30 days" /></div>}
      </div>
      <p id="read-as" className="hint" aria-live="polite">
        {structured
          ? problem ? <span className="text-amber-800">{problem}</span> : <>This will be stored and printed as: <strong>{sigText(sig)}{f.instructions.trim() ? `; ${f.instructions.trim()}` : ""}</strong>. On a ward the round uses these fields{fixedTimes ? " and these times" : ""}.</>
          : f.instructions.trim() ? <>On a ward, the medicines round reads this as: <strong>{describeFrequency(frequencyOf(f.instructions))}</strong>.{frequencyOf(f.instructions) ? "" : " Nurses will not be told when it is due. Choose “How often” above, or write the timing plainly, for example “twice daily” or “every 8 hours”."}</> : "Choose “How often” so the ward works from fixed fields and times. Writing the instruction in words still works, and the round then reads the words as best it can."}
      </p>

      {state.data?.needsIdentity && (
        <Callout tone="amber" title="This name is not recognised">
          <p className="text-sm">Say what it contains and whether it is high-alert. To answer &quot;No&quot;, the active ingredient is needed.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label className="label" htmlFor="generic">Active ingredient</label><input id="generic" name="generic" className="field" placeholder="e.g. aceclofenac + paracetamol" autoComplete="off" /></div>
            <div><label className="label" htmlFor="highAlertDeclared">Is it a high-alert medicine?</label><select id="highAlertDeclared" name="highAlertDeclared" className="field" defaultValue="" required><option value="" disabled>Choose</option><option value="no">No</option><option value="yes">Yes: a second person checks each dose on a ward</option></select></div>
          </div>
          <p className="mt-2 text-xs">Your answer is stored with your name and shown to the ward. <Link href="/pharmacy/medicines" className="font-medium underline">Add the name to the clinic&apos;s medicine list</Link> so nobody is asked again.</p>
        </Callout>
      )}

      {state.data?.alerts.map((a, i) => (
        <Callout key={i} tone={TONE[a.severity]} title={`${a.severity === "moderate" ? "Caution" : a.severity === "major" ? "Major alert" : "Contraindicated"}: ${a.title}`}>
          <p>{a.detail}</p>
          <p className="mt-1 text-xs opacity-80">Basis: {a.basis}</p>
        </Callout>
      ))}

      {blocked && (
        <div>
          <label className="label" htmlFor="overrideReason">Clinical reason for prescribing despite the alert</label>
          <textarea id="overrideReason" name="overrideReason" required minLength={10} rows={2} className="field" placeholder="Recorded in the chart and the audit log with your name" />
        </div>
      )}
      <Feedback state={state} />
      <Button type="submit" disabled={pending || !!problem} variant={blocked ? "destructive" : "default"}>{pending ? "Checking…" : blocked ? "Override and prescribe" : "Check and prescribe"}</Button>
    </form>
  );
}
