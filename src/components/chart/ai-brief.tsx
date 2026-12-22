"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Feedback } from "@/components/action-form";
import type { ActionState } from "@/lib/action";
import type { BriefOutcome } from "@/app/actions";
import { RateAi } from "@/components/rate-ai";

export function AiBrief({ action, assistant }: { action: () => Promise<ActionState<BriefOutcome>>; assistant: string }) {
  const [state, run, pending] = useActionState(action, {});
  const brief = state.data;
  const fact = (id: string) => brief?.facts.find((f) => f.id === id)?.text ?? id;
  return (
    <div className="space-y-3">
      {brief && (
        <>
          <ul className="space-y-2 text-sm">
            {brief.bullets.map((b, i) => (
              <li key={i}>
                {b.text}{" "}
                {b.facts.map((id) => <abbr key={id} title={fact(id)} className="ml-1 cursor-help rounded border bg-slate-50 px-1 text-xs no-underline">{id}</abbr>)}
              </li>
            ))}
            {brief.bullets.length === 0 && <li className="hint">The model produced nothing that could be verified against the chart.</li>}
          </ul>
          <p className="hint">
            Every statement above was checked against the chart facts it cites{brief.dropped ? `; ${brief.dropped} that could not be verified ${brief.dropped === 1 ? "was" : "were"} removed` : ""}. Drafted by {brief.model}. Decision support only.
          </p>
          <RateAi key={brief.aiId} id={brief.aiId} />
          <details className="text-sm"><summary className="cursor-pointer font-medium">Show the {brief.facts.length} chart facts the model was given</summary>
            <ul className="mt-2 space-y-1">{brief.facts.map((f) => <li key={f.id}><span className="mr-2 font-medium">{f.id}</span>{f.text}</li>)}</ul>
          </details>
        </>
      )}
      <Feedback state={state} />
      <form action={run}><Button type="submit" variant="outline" size="sm" disabled={pending}>{pending ? `${assistant} is reading the chart…` : brief ? "Regenerate" : `Ask ${assistant} for a pre-visit brief`}</Button></form>
    </div>
  );
}
