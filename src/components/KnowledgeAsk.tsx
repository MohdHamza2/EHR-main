"use client";

import { Button } from "@/components/ui/button";
import { Feedback, useFormAction, type FormAction } from "@/components/action-form";
import type { KnowledgeResult } from "@/server/knowledge";

export function KnowledgeAsk({ action, assistant }: { action: FormAction<KnowledgeResult>; assistant: string }) {
  const { state, pending, form, onSubmit } = useFormAction(action, { keepValues: true });
  const r = state.data;
  return (
    <div className="space-y-4">
      <form ref={form} onSubmit={onSubmit} className="space-y-2">
        <label className="label" htmlFor="question">Your question</label>
        <textarea id="question" name="question" rows={2} required minLength={5} maxLength={500} className="field" placeholder="For example: can a patient on warfarin take ibuprofen?" aria-describedby="question-hint" />
        <p id="question-hint" className="hint">Do not include patient names. {assistant} answers only from the documents below.</p>
        <Button type="submit" disabled={pending}>{pending ? "Searching…" : "Ask"}</Button>
      </form>
      <Feedback state={state} />
      {r && (
        <section aria-live="polite" className="space-y-4">
          {r.passages.length === 0 ? (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">Nothing in the library matches this question. {assistant} does not answer from outside the library.</p>
          ) : (
            <>
              <div>
                <h2 className="mb-2">Answer</h2>
                {r.statements === null ? (
                  <p className="text-sm text-muted-foreground">No AI answer was written (the model is unavailable or your role does not use it). The matching passages are below.</p>
                ) : r.statements.length === 0 ? (
                  <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">The library has related passages but none of them answers this question. Read them below, or check another source.</p>
                ) : (
                  <ol className="space-y-3">
                    {r.statements.map((s, i) => (
                      <li key={i} className="text-sm">
                        <p>{s.text} <a href={`#passage-${s.source}`} className="font-medium text-primary hover:underline">[{s.source}]</a></p>
                        <blockquote className="mt-1 border-l-2 pl-3 text-xs text-muted-foreground">
                          <span className="font-medium text-foreground">{r.passages[s.source - 1]?.heading ?? r.passages[s.source - 1]?.title}:</span> “{s.quote}”
                        </blockquote>
                      </li>
                    ))}
                  </ol>
                )}
                {r.dropped > 0 && <p className="mt-2 text-xs text-amber-800">{r.dropped} statement{r.dropped === 1 ? " was" : "s were"} removed because the quoted words or a number could not be found in the cited passage.</p>}
                {r.statements !== null && <p className="mt-2 text-xs text-muted-foreground">Draft by {r.model}, searched by {r.search}. Each quote was checked to be in its passage; whether it supports the sentence is for you to judge. Not advice about an individual patient.</p>}
              </div>
              <div>
                <h2 className="mb-2">Passages</h2>
                <ol className="space-y-3">
                  {r.passages.map((p) => (
                    <li key={p.n} id={`passage-${p.n}`} className="rounded-md border p-3 text-sm">
                      <p className="font-medium">[{p.n}] {p.title}{p.heading ? `: ${p.heading}` : ""}</p>
                      <p className="mt-1 whitespace-pre-line">{p.text}</p>
                      <p className="mt-1 break-words text-xs text-muted-foreground">Source: {p.source}</p>
                    </li>
                  ))}
                </ol>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
