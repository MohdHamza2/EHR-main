"use client";

import { Button } from "@/components/ui/button";
import { Feedback, useFormAction, type FormAction } from "@/components/action-form";

/** Check the saved ABHA number with ABDM: send a code to the patient's phone, then enter the code they read out. */
export function AbhaCheck({ start, finish, status, practice }: { start: FormAction<{ txnId: string; hint: string }>; finish: FormAction<{ differences: string[]; practice: boolean }>; status: string; practice: boolean }) {
  const { state: sentState, pending: asking, onSubmit: ask } = useFormAction(start, { keepValues: true });
  const { state: doneState, pending: checking, form, onSubmit: check } = useFormAction(finish);
  const result = doneState.ok ? doneState.data : undefined;
  return (
    <section aria-labelledby="abha-check" className="mt-4 space-y-2 border-t pt-3 text-sm">
      <h3 id="abha-check" className="text-sm font-semibold">ABHA number check</h3>
      <p>{status}</p>
      {practice && <p className="hint">Practice mode: no message is sent and nothing is really checked with ABDM.</p>}
      <form onSubmit={ask}>
        <Button type="submit" size="sm" variant="outline" disabled={asking}>{asking ? "Asking…" : sentState.ok ? "Send another code" : "Send a code to the patient's phone"}</Button>
      </form>
      <Feedback state={sentState} />
      {sentState.ok && sentState.data && !result && (
        <form ref={form} onSubmit={check} className="space-y-2">
          <p role="status">{sentState.data.hint}</p>
          <input type="hidden" name="txnId" value={sentState.data.txnId} />
          <label className="block max-w-xs">Code the patient received
            <input name="otp" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required className="field mt-1" />
          </label>
          <Feedback state={doneState} />
          <Button type="submit" size="sm" disabled={checking}>{checking ? "Checking…" : "Check the code"}</Button>
        </form>
      )}
      {result && (
        <div role="status" className="rounded-md border px-3 py-2">
          <p className="font-medium">{result.practice ? "Practice check finished. This is not a real verification." : "The code was right: this ABHA number belongs to the person holding that phone."}</p>
          {result.differences.length > 0
            ? <><p className="mt-1">ABDM&apos;s record differs from the registration. Check with the patient which is right:</p><ul className="list-disc pl-5">{result.differences.map((d) => <li key={d}>{d}</li>)}</ul></>
            : !result.practice && <p className="mt-1">Nothing ABDM sent with its answer differs from the registration. It does not always send a name, date of birth and sex.</p>}
        </div>
      )}
    </section>
  );
}
