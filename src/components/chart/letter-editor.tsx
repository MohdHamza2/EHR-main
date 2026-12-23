"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Feedback, useFormAction, type FormAction } from "@/components/action-form";
import { RateAi } from "@/components/rate-ai";
import type { ActionState } from "@/lib/action";

export interface LetterOutcome { text: string; dropped: number; model: string; aiId: string }

/**
 * A letter the physician writes and signs, with an optional AI first draft. The draft is built only from chart
 * facts and anything it could not tie to a fact was removed, so it can be incomplete but should not be invented.
 */
export function LetterEditor({ save, draft, rate, name, label, submit, assistant, rows = 10, children }: {
  save: FormAction; draft?: (fd: FormData) => Promise<ActionState<LetterOutcome>>; rate: (id: string, rating: "useful" | "wrong") => Promise<ActionState>;
  name: string; label: string; submit: string; assistant: string; rows?: number; children?: React.ReactNode;
}) {
  const { state, pending, form, onSubmit } = useFormAction(save);
  const [text, setText] = useState("");
  const [ai, setAi] = useState<ActionState<LetterOutcome>>({});
  const [drafting, start] = useTransition();
  const askAi = () => {
    if (text && !window.confirm("Replace what is written with a new AI draft?")) return;
    const fd = new FormData(form.current!);
    start(async () => {
      const r = await draft!(fd);
      setAi(r);
      if (r.data) setText(r.data.text);
    });
  };
  return (
    <form ref={form} onSubmit={(e) => { onSubmit(e); }} className="space-y-3">
      {children}
      {ai.data && (
        <div role="status" className="space-y-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p className="font-medium">AI draft by {ai.data.model}. Read every line, correct it and add what is missing before you sign.</p>
          <p>{ai.data.text ? "It uses only facts from this chart." : "Nothing in the draft could be tied to a chart fact, so it is empty. Write the letter directly."}{ai.data.dropped ? ` ${ai.data.dropped} statement${ai.data.dropped === 1 ? " was" : "s were"} removed because they could not be checked against the chart.` : ""}</p>
          <RateAi id={ai.data.aiId} rate={rate} />
        </div>
      )}
      {ai.error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{ai.error}</p>}
      <div><label className="label" htmlFor={name}>{label}</label><textarea id={name} name={name} rows={rows} maxLength={8000} required className="field" value={text} onChange={(e) => setText(e.target.value)} /></div>
      <input type="hidden" name="aiDrafted" value={ai.data ? "true" : "false"} />
      <Feedback state={state} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || drafting}>{pending ? "Saving…" : submit}</Button>
        {draft && <Button type="button" variant="outline" disabled={pending || drafting} onClick={askAi}>{drafting ? `${assistant} is reading the chart…` : `Draft with ${assistant}`}</Button>}
      </div>
    </form>
  );
}
