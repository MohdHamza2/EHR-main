"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Feedback, useFormAction } from "@/components/action-form";
import { Callout } from "@/components/tone";
import type { ActionState } from "@/lib/action";
import type { Triage } from "@/lib/ai/triage";

export function EmergencyBanner({ number }: { number: string }) {
  return (
    <Callout tone="red" title={`This could be an emergency. Call ${number} now or go to the nearest emergency department.`}>
      Do not wait for a reply here. Your message has been marked urgent for the care team.
    </Callout>
  );
}

/** "What does this result mean?" Always answers: with the model when it is available, with fixed wording when not. */
export function ExplainResult({ action, assistant }: { action: () => Promise<ActionState<{ text: string; byAi: boolean }>>; assistant: string }) {
  const [state, run, pending] = useActionState(action, {});
  return (
    <div className="space-y-2">
      {state.data && (
        <Callout tone="blue">
          <p className="whitespace-pre-wrap">{state.data.text}</p>
          <p className="mt-2 text-xs opacity-80">{state.data.byAi ? `Explained by ${assistant}, an AI assistant, and checked so that it uses only the numbers in your result.` : "Standard explanation."} This is general information, not medical advice. Your care team will tell you what it means for you.</p>
        </Callout>
      )}
      <Feedback state={state.error ? state : {}} />
      {!state.data && <form action={run}><Button type="submit" variant="outline" size="sm" disabled={pending}>{pending ? "Preparing an explanation…" : "What does this mean?"}</Button></form>}
    </div>
  );
}

type Send = (prev: ActionState, data: FormData) => Promise<ActionState<Triage | undefined>>;

/** New message or reply from the patient. Shows the emergency banner the moment the rules detect a red flag. */
export function PatientMessageForm({ action, withSubject, emergencyNumber }: { action: Send; withSubject?: boolean; emergencyNumber: string }) {
  const { state, pending, form, onSubmit } = useFormAction(action);
  return (
    <form ref={form} onSubmit={onSubmit} className="space-y-3">
      {state.data?.priority === "EMERGENCY" && <EmergencyBanner number={emergencyNumber} />}
      {withSubject && <div><label className="label" htmlFor="subject">Subject</label><input id="subject" name="subject" required className="field" /></div>}
      <div><label className="label" htmlFor="body">Your message</label><textarea id="body" name="body" rows={4} required className="field" placeholder="You can write in your own language." /></div>
      <Feedback state={state} />
      <Button type="submit" disabled={pending}>{pending ? "Sending…" : "Send message"}</Button>
    </form>
  );
}
