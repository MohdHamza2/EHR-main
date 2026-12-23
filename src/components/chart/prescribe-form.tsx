"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Feedback, useFormAction } from "@/components/action-form";
import { Callout } from "@/components/tone";
import { describeFrequency, frequencyOf } from "@/lib/clinical/nursing";
import type { ActionState } from "@/lib/action";
import type { PrescribeOutcome } from "@/app/actions";

type Action = (prev: ActionState, data: FormData) => Promise<ActionState<PrescribeOutcome>>; // a blocked order keeps its fields so the prescriber can add a reason
const TONE = { contraindicated: "red", major: "red", moderate: "amber" } as const;

export function PrescribeForm({ action }: { action: Action }) {
  const { state, pending, form, onSubmit } = useFormAction(action);
  const [options, setOptions] = useState<string[]>([]);
  const [instructions, setInstructions] = useState("");
  const blocked = state.data?.saved === false;

  // Drug-name suggestions from RxTerms through our own server; only the typed text is sent.
  async function suggest(q: string) {
    if (q.trim().length < 3) return;
    const res = await fetch(`/api/terminology/drugs?q=${encodeURIComponent(q.trim())}`).catch(() => null);
    if (res?.ok) setOptions(await res.json());
  }

  return (
    <form ref={form} onSubmit={onSubmit} onReset={() => setInstructions("")} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="drug">Medicine and strength</label>
          <input id="drug" name="drug" list="drug-options" required className="field" placeholder="e.g. Amlodipine 5 mg tablet" autoComplete="off" onChange={(e) => suggest(e.target.value)} />
          <datalist id="drug-options">{options.map((o) => <option key={o} value={o} />)}</datalist>
        </div>
        <div><label className="label" htmlFor="instructions">Instructions</label><input id="instructions" name="instructions" required className="field" placeholder="1 tablet once daily" onChange={(e) => setInstructions(e.target.value)} aria-describedby="read-as" />
          <p id="read-as" className="hint" aria-live="polite">{instructions.trim() ? <>On a ward, the medicines round reads this as: <strong>{describeFrequency(frequencyOf(instructions))}</strong>.{frequencyOf(instructions) ? "" : " Nurses will not be told when it is due. Write the timing plainly, for example “twice daily” or “every 8 hours”."}</> : "Write how often, for example “twice daily”."}</p></div>
        <div><label className="label" htmlFor="duration">Duration (optional)</label><input id="duration" name="duration" className="field" placeholder="30 days" /></div>
      </div>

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
      <Button type="submit" disabled={pending} variant={blocked ? "destructive" : "default"}>{pending ? "Checking…" : blocked ? "Override and prescribe" : "Check and prescribe"}</Button>
    </form>
  );
}
