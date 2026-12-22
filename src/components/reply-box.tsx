"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Feedback } from "@/components/action-form";
import { Callout } from "@/components/tone";
import type { ActionState } from "@/lib/action";

type Draft = ActionState<{ text: string; unverifiedNumbers: string[] }>;
type Suggest = () => Promise<Draft>;
const none: Suggest = async () => ({});

/** Reply form for staff. The optional AI draft only fills the box; a person always sends. */
export function ReplyBox({ send, suggest, assistant }: { send: (prev: ActionState, data: FormData) => Promise<ActionState>; suggest?: Suggest; assistant: string }) {
  const [body, setBody] = useState("");
  const [sent, run, sending] = useActionState(async (prev: ActionState, data: FormData) => {
    const result = await send(prev, data);
    if (result.ok) setBody("");
    return result;
  }, {});
  const [draft, ask, asking] = useActionState<Draft>(async () => {
    const result = await (suggest ?? none)();
    if (result.data) setBody(result.data.text);
    return result;
  }, {});
  return (
    <div className="space-y-2">
      <form action={run} className="space-y-2">
        <label className="label" htmlFor="body">Reply</label>
        <textarea id="body" name="body" rows={5} required className="field" value={body} onChange={(e) => setBody(e.target.value)} />
        {draft.data && <Callout tone={draft.data.unverifiedNumbers.length ? "amber" : "blue"} title={`Drafted by ${assistant}. Read and edit it before sending.`}>{draft.data.unverifiedNumbers.length > 0 && <p>These numbers are not in the conversation or the chart, check them: {draft.data.unverifiedNumbers.join(", ")}</p>}</Callout>}
        <Feedback state={sent} />
        <Feedback state={draft.error ? draft : {}} />
        <Button type="submit" disabled={sending}>{sending ? "Sending…" : "Send reply"}</Button>
      </form>
      {suggest && <form action={ask}><Button type="submit" variant="outline" size="sm" disabled={asking}>{asking ? `${assistant} is drafting…` : `Draft a reply with ${assistant}`}</Button></form>}
    </div>
  );
}
