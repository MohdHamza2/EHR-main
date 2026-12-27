"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Feedback, useFormAction, type FormAction } from "@/components/action-form";

export interface OperationNoteDraft { findings: string; performed: string; complications: string; bloodLossMl: number | null; specimens: string; team: string; plan: string; seen: string }

/** The operation note while it is a draft: saved as often as needed, then signed once (`canSign`: after the sign out). */
export function OperationNoteForm({ save, id, initial, canSign }: { save: FormAction<string>; id: string; initial?: OperationNoteDraft; canSign: boolean }) {
  // Which saved copy these fields hold: the one the page was opened with, then each of this person's own saves.
  // Not taken from later re-renders of the page: those would bring a colleague's newer copy in under text typed over the older one.
  const [seen, setSeen] = useState(initial?.seen ?? "");
  const { state, pending, form, onSubmit } = useFormAction<string>(async (prev, data) => {
    const result = await save(prev, data);
    if (result.ok && result.data) setSeen(result.data);
    return result;
  }, { keepValues: true });
  const f = (k: string) => `on-${id}-${k}`;
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    const button = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    if (button?.value === "sign" && !window.confirm("Sign this note? A signed note cannot be changed, only added to.")) return e.preventDefault();
    onSubmit(e);
  };
  return (
    <form ref={form} onSubmit={submit} method="post" className="space-y-3">
      <input type="hidden" name="seen" value={seen} />
      <div><label className="label" htmlFor={f("findings")}>Findings</label><textarea id={f("findings")} name="findings" rows={3} maxLength={4000} className="field" defaultValue={initial?.findings} /></div>
      <div><label className="label" htmlFor={f("performed")}>What was done</label><textarea id={f("performed")} name="performed" rows={4} maxLength={4000} className="field" defaultValue={initial?.performed} /></div>
      <div><label className="label" htmlFor={f("complications")}>Complications</label><textarea id={f("complications")} name="complications" rows={2} maxLength={2000} className="field" defaultValue={initial?.complications} placeholder="Leave empty if there were none" /></div>
      <div className="grid items-end gap-3 sm:grid-cols-3">
        <div><label className="label" htmlFor={f("blood")}>Blood loss (ml)</label><input id={f("blood")} name="bloodLossMl" type="number" min={0} max={20000} className="field" defaultValue={initial?.bloodLossMl ?? ""} /></div>
        <div><label className="label" htmlFor={f("specimens")}>Specimens sent</label><input id={f("specimens")} name="specimens" maxLength={500} className="field" defaultValue={initial?.specimens} /></div>
        <div><label className="label" htmlFor={f("team")}>Assistants and anaesthetist</label><input id={f("team")} name="team" maxLength={500} className="field" defaultValue={initial?.team} /></div>
      </div>
      <div><label className="label" htmlFor={f("plan")}>Care after the operation</label><textarea id={f("plan")} name="plan" rows={3} maxLength={4000} className="field" defaultValue={initial?.plan} /></div>
      <Feedback state={state} />
      <div className="flex flex-wrap gap-2">
        {/* the draft button comes first: Enter in a field then saves a draft, and never signs */}
        <Button type="submit" name="intent" value="draft" variant="outline" disabled={pending}>Save draft</Button>
        {canSign && <Button type="submit" name="intent" value="sign" disabled={pending}>Sign note</Button>}
      </div>
    </form>
  );
}
