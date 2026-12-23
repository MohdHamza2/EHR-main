"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Feedback, useFormAction, type FormAction } from "@/components/action-form";
import type { ActionState } from "@/lib/action";
import { RateAi } from "@/components/rate-ai";

export interface ImagingDraft { findings: string; impression: string; cautions: string[]; model: string; aiId: string }

export function ImagingReport({ save, draft, initial, assistant }: { save: FormAction; draft?: () => Promise<ActionState<ImagingDraft>>; initial: { findings: string; impression: string }; assistant: string }) {
  const { state, pending, form, onSubmit } = useFormAction(save, { keepValues: true });
  const [findings, setFindings] = useState(initial.findings);
  const [impression, setImpression] = useState(initial.impression);
  const [ai, setAi] = useState<ActionState<ImagingDraft>>({});
  const [drafting, startDraft] = useTransition();
  const askAi = () => {
    if ((findings || impression) && !window.confirm("Replace what is written with a new AI draft?")) return;
    startDraft(async () => {
      const r = await draft!();
      setAi(r);
      if (r.data) { setFindings(r.data.findings); setImpression(r.data.impression); }
    });
  };
  return (
    <form ref={form} onSubmit={onSubmit} className="space-y-3">
      {ai.data && (
        <div role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p className="font-medium">AI draft by {ai.data.model}. It has not been validated for diagnosis and can describe things that are not there.</p>
          <p>Check every sentence against the image, correct it, and sign only what you have seen yourself.</p>
          {ai.data.cautions.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs">{ai.data.cautions.map((c, i) => <li key={i}>{c}</li>)}</ul>}
          <RateAi key={ai.data.aiId} id={ai.data.aiId} />
        </div>
      )}
      {ai.error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{ai.error}</p>}
      <div><label className="label" htmlFor="findings">Findings</label><textarea id="findings" name="findings" rows={6} maxLength={6000} className="field" value={findings} onChange={(e) => setFindings(e.target.value)} /></div>
      <div><label className="label" htmlFor="impression">Impression</label><textarea id="impression" name="impression" rows={3} maxLength={2000} className="field" value={impression} onChange={(e) => setImpression(e.target.value)} /></div>
      <Feedback state={state} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="intent" value="sign" disabled={pending || drafting}>{pending ? "Saving…" : "Sign report"}</Button>
        <Button type="submit" name="intent" value="draft" variant="outline" disabled={pending || drafting}>Save draft</Button>
        {draft && <Button type="button" variant="outline" disabled={pending || drafting} onClick={askAi}>{drafting ? `${assistant} is looking… this can take a few minutes` : `Draft with ${assistant}`}</Button>}
      </div>
    </form>
  );
}
