"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Feedback } from "@/components/action-form";
import { Callout } from "@/components/tone";
import type { ActionState } from "@/lib/action";
import type { DraftOutcome } from "@/app/actions";
import { RateAi } from "@/components/rate-ai";
import { Dictate } from "./dictate";

type DraftAction = (prev: ActionState, data: FormData) => Promise<ActionState<DraftOutcome>>;
type SaveAction = (prev: ActionState, data: FormData) => Promise<ActionState>;
const SECTIONS = [["subjective", "Subjective"], ["objective", "Objective"], ["assessment", "Assessment"], ["plan", "Plan"]] as const;
const EMPTY = { subjective: "", objective: "", assessment: "", plan: "", patientSummary: "" };

export function ScribePanel({ draftAction, saveAction, transcribe, canDraft, canSign, assistant }: { draftAction: DraftAction; saveAction: SaveAction; transcribe?: (fd: FormData) => Promise<ActionState<{ text: string; model: string }>>; canDraft: boolean; canSign: boolean; assistant: string }) {
  const [transcript, setTranscript] = useState("");
  const [note, setNote] = useState(EMPTY);
  const [ai, setAi] = useState<DraftOutcome | null>(null);
  // The editable note follows each action result, so it is set where the result arrives.
  const [drafted, draft, drafting] = useActionState(async (prev: ActionState<DraftOutcome>, data: FormData) => {
    const result = await draftAction(prev, data);
    const n = result.data?.draft;
    if (result.data) setAi(result.data);
    if (n) setNote({ subjective: n.subjective, objective: n.objective, assessment: n.assessment, plan: n.plan, patientSummary: n.patientSummary });
    return result;
  }, {});
  const [saved, save, saving] = useActionState(async (prev: ActionState, data: FormData) => {
    const result = await saveAction(prev, data);
    if (result.ok) { setNote(EMPTY); setTranscript(""); setAi(null); }
    return result;
  }, {});
  const d = ai; // the AI draft the current note came from; cleared once the note is saved

  return (
    <div className="space-y-4">
      {canDraft && (
        <form action={draft} className="space-y-2">
          <label className="label" htmlFor="transcript">Visit conversation</label>
          <textarea id="transcript" name="transcript" rows={6} className="field" value={transcript} onChange={(e) => setTranscript(e.target.value)}
            placeholder={"Paste or type what was said in the visit, in any language.\nDoctor: What brings you in today?\nPatient: I have had a cough and fever for three days…"} />
          {transcribe && <Dictate transcribe={transcribe} onText={(t) => setTranscript((prev) => (prev.trim() ? `${prev.trim()}\n${t}` : t))} />}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="outline" disabled={drafting || transcript.trim().length < 40}>{drafting ? `${assistant} is drafting… (up to a minute)` : `Draft the note with ${assistant}`}</Button>
            <span className="hint">The draft is checked line by line against this text and the chart. Nothing is saved until you save it.</span>
          </div>
          <Feedback state={drafted} />
        </form>
      )}

      {d && (
        d.draft.flags.length === 0
          ? <Callout tone="green" title="Every statement in this draft was found in the conversation or the chart.">Drafted by {d.model}. The check finds statements that were made up; it cannot tell you that everything said was written down. Read the note before you sign.</Callout>
          : <Callout tone="amber" title={`${d.draft.flags.length} statement${d.draft.flags.length === 1 ? "" : "s"} could not be verified. Check or delete before signing:`}>
              <ul className="mt-1 list-disc space-y-1 pl-5">{d.draft.flags.map((f, i) => <li key={i}><span className="font-medium capitalize">{f.section}:</span> “{f.text}” <span className="opacity-80">({f.reason})</span></li>)}</ul>
            </Callout>
      )}

      {d && <RateAi key={d.aiId} id={d.aiId} />}

      {d && d.draft.missed.length > 0 && (
        <Callout tone="amber" title="Check that nothing was left out">These numbers were said in the visit but are not in the draft: {d.draft.missed.join(", ")}.</Callout>
      )}

      <form action={save} className="space-y-3">
        {SECTIONS.map(([key, label]) => (
          <div key={key}>
            <label className="label" htmlFor={key}>{label}</label>
            <textarea id={key} name={key} rows={3} className="field" value={note[key]} onChange={(e) => setNote({ ...note, [key]: e.target.value })} />
          </div>
        ))}
        <div>
          <label className="label" htmlFor="patientSummary">Summary for the patient (shown in their portal once the note is signed)</label>
          <textarea id="patientSummary" name="patientSummary" rows={3} className="field" value={note.patientSummary} onChange={(e) => setNote({ ...note, patientSummary: e.target.value })} />
        </div>
        <input type="hidden" name="transcript" value={d ? transcript : ""} />
        <input type="hidden" name="aiModel" value={d?.model ?? ""} />
        <input type="hidden" name="ungrounded" value={d?.draft.flags.length ?? 0} />
        <Feedback state={saved} />
        <div className="flex gap-2">
          <Button type="submit" name="intent" value="draft" variant="outline" disabled={saving}>Save as draft</Button>
          {canSign && <Button type="submit" name="intent" value="sign" disabled={saving}>Sign note</Button>}
        </div>
      </form>
    </div>
  );
}
