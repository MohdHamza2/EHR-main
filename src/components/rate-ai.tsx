"use client";

import { useState, useTransition } from "react";
import type { ActionState } from "@/lib/action";
import { rateAiAction } from "@/app/actions";

/** Two buttons under an AI draft. The answers feed the AI quality page; nothing about the draft's text is stored. */
export function RateAi({ id, rate = rateAiAction }: { id: string; rate?: (id: string, rating: "useful" | "wrong") => Promise<ActionState> }) {
  const [done, setDone] = useState<string>();
  const [pending, start] = useTransition();
  if (done) return <p role="status" className="hint">{done}</p>;
  const send = (rating: "useful" | "wrong") => start(async () => {
    const r = await rate(id, rating);
    setDone(r.ok ? "Thank you. Your answer is counted on the AI quality page." : r.error ?? "Could not record that.");
  });
  return (
    <p className="no-print flex flex-wrap items-center gap-2 text-xs">
      <span className="hint">Was this draft right?</span>
      <button type="button" disabled={pending} onClick={() => send("useful")} className="rounded border px-2 py-0.5 font-medium hover:bg-muted">It was usable</button>
      <button type="button" disabled={pending} onClick={() => send("wrong")} className="rounded border px-2 py-0.5 font-medium hover:bg-muted">It had errors</button>
    </p>
  );
}

export function PrintButton({ label = "Print" }: { label?: string }) {
  return <button type="button" onClick={() => window.print()} className="no-print rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-muted">{label}</button>;
}
