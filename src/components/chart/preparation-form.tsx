"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Feedback, useFormAction, type FormAction } from "@/components/action-form";

/** What the patient should do before a booked operation: written by the team, read by the patient on the portal exactly as written. */
export function PreparationForm({ save, id, words, seen, planned }: { save: FormAction<string>; id: string; words: string; seen: string; planned: string }) {
  // What this box was filled from: the words, the time and theatre the page showed, and the copy they came from followed by each of this
  // person's own saves (the last is the copy the box holds). Fixed when the page opens. Taken from a later refresh of the page, a save
  // would vouch for a time this box never showed, or put words typed over an older copy on top of a colleague's.
  const [from, setFrom] = useState({ words, planned, seen: [seen] });
  const { state, pending, form, onSubmit } = useFormAction<string>(async (prev, data) => {
    const result = await save(prev, data);
    if (result.ok && typeof result.data === "string") setFrom((f) => ({ ...f, seen: [...f.seen, result.data as string] }));
    return result;
  }, { keepValues: true });
  return (
    <form ref={form} onSubmit={onSubmit} method="post" className="space-y-3">
      <input type="hidden" name="seen" value={from.seen[from.seen.length - 1]} />
      <input type="hidden" name="planned" value={from.planned} />
      <div><label className="label" htmlFor={`prep-${id}`}>When to come and what to do before</label><textarea id={`prep-${id}`} name="preparation" rows={5} maxLength={2000} className="field [unicode-bidi:plaintext]" autoComplete="off" defaultValue={from.words} aria-describedby={`prep-hint-${id}`} /></div>
      <p className="hint" id={`prep-hint-${id}`}>The patient reads this on the portal exactly as written, in whatever language you write it: when to arrive, eating and drinking, which medicines to take or leave out, what to bring. The system adds nothing and does not check what it says. No message is sent, and a patient without a portal sign-in does not see it, so tell the patient too. Empty the box and save to take it off the portal.</p>
      {/* a copy that is neither the one this box opened with nor one of its own saves is a colleague's */}
      {(!from.seen.includes(seen) || from.planned !== planned) && <p role="note" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">The operation or these instructions changed after this box was filled. Copy what you typed, then reload the page before saving.</p>}
      <Feedback state={state} />
      <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save for the patient"}</Button>
    </form>
  );
}
