"use client";

import { Button } from "@/components/ui/button";
import { Feedback, useFormAction, type FormAction } from "@/components/action-form";

/** Check the saved ABHA number with ABDM: send a code to the patient's phone, then enter the code they read out. */
export function AbhaCheck({ start, finish, status, practice }: { start: FormAction<{ txnId: string; hint: string }>; finish: FormAction<{ differences: string[]; practice: boolean }>; status: string; practice: boolean }) {
  const sent = useFormAction(start, { keepValues: true }), done = useFormAction(finish);
  const result = done.state.ok ? done.state.data : undefined;
  return (
    <section aria-labelledby="abha-check" className="mt-4 space-y-2 border-t pt-3 text-sm">
      <h3 id="abha-check" className="text-sm font-semibold">ABHA number check</h3>
      <p>{status}</p>
      {practice && <p className="hint">Practice mode: no message is sent and nothing is really checked with ABDM.</p>}
      <form onSubmit={sent.onSubmit}>
        <Button type="submit" size="sm" variant="outline" disabled={sent.pending}>{sent.pending ? "Asking…" : sent.state.ok ? "Send another code" : "Send a code to the patient's phone"}</Button>
      </form>
      <Feedback state={sent.state} />
      {sent.state.ok && sent.state.data && !result && (
        <form ref={done.form} onSubmit={done.onSubmit} className="space-y-2">
          <p role="status">{sent.state.data.hint}</p>
          <input type="hidden" name="txnId" value={sent.state.data.txnId} />
          <label className="block max-w-xs">Code the patient received
            <input name="otp" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required className="field mt-1" />
          </label>
          <Feedback state={done.state} />
          <Button type="submit" size="sm" disabled={done.pending}>{done.pending ? "Checking…" : "Check the code"}</Button>
        </form>
      )}
      {result && (
        <div role="status" className="rounded-md border px-3 py-2">
          <p className="font-medium">{result.practice ? "Practice check finished. This is not a real verification." : "The code was right: this ABHA number belongs to the person holding that phone."}</p>
          {result.differences.length > 0
            ? <><p className="mt-1">ABDM&apos;s record differs from the registration. Check with the patient which is right:</p><ul className="list-disc pl-5">{result.differences.map((d) => <li key={d}>{d}</li>)}</ul></>
            : !result.practice && <p className="mt-1">The name, date of birth and sex ABDM sent agree with the registration.</p>}
        </div>
      )}
    </section>
  );
}
