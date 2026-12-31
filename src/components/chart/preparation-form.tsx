"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Feedback, useFormAction, type FormAction } from "@/components/action-form";

/** What the patient should do before a booked operation: written by the team, read by the patient on the portal exactly as written. */
export function PreparationForm({ save, id, words, seen, planned }: { save: FormAction<string>; id: string; words: string; seen: string; planned: string }) {
  // What this box was filled from: the words, the copy they came from, and the time and theatre the page showed. Fixed when the page opens,
  // then moved on only by this person's own saves. Taken from a later refresh of the page, a save would vouch for a time this box never
  // showed, or put words typed over an older copy on top of a colleague's.
  const [from, setFrom] = useState({ words, seen, planned });
  const { state, pending, form, onSubmit } = useFormAction<string>(async (prev, data) => {
    const result = await save(prev, data);
    if (result.ok && typeof result.data === "string") setFrom((f) => ({ ...f, seen: result.data as string }));
    return result;
  }, { keepValues: true });
  return (
    <form ref={form} onSubmit={onSubmit} method="post" className="space-y-3">
      <input type="hidden" name="seen" value={from.seen} />
      <input type="hidden" name="planned" value={from.planned} />
      <div><label className="label" htmlFor={`prep-${id}`}>When to come and what to do before</label><textarea id={`prep-${id}`} name="preparation" rows={5} maxLength={2000} className="field" defaultValue={from.words} aria-describedby={`prep-hint-${id}`} /></div>
      <p className="hint" id={`prep-hint-${id}`}>The patient reads this on the portal exactly as written, in whatever language you write it: when to arrive, eating and drinking, which medicines to take or leave out, what to bring. The system checks and adds nothing. No message is sent, and a patient without a portal sign-in does not see it, so tell the patient too. Empty the box and save to take it off the portal.</p>
      {(from.seen !== seen || from.planned !== planned) && <p role="note" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">The operation or these instructions changed after this box was filled. Copy what you typed, then reload the page before saving.</p>}
      <Feedback state={state} />
      <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save for the patient"}</Button>
    </form>
  );
}
