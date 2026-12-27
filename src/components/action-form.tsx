"use client";

import { startTransition, useActionState, useRef } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import type { ActionState } from "@/lib/action";
import { cn } from "@/lib/utils";

export type FormAction<T = unknown> = (prev: ActionState, data: FormData) => Promise<ActionState<T>>;

export function Feedback({ state }: { state: ActionState }) {
  if (state.error) return <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{state.error}</p>;
  if (state.message) return <p role="status" className="break-words rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{state.message}</p>;
  return null;
}

/**
 * Run a server action from a form. Submitting through onSubmit (rather than the form's `action`)
 * keeps what the user typed when the server answers with an error; React would otherwise clear it.
 * The form is cleared only on success, unless `keepValues` is set.
 */
export function useFormAction<T>(action: FormAction<T>, opts: { keepValues?: boolean; confirm?: string } = {}) {
  const [state, run, pending] = useActionState<ActionState<T>, FormData>(async (prev, data) => {
    const result = await action(prev, data);
    if (result.ok && !opts.keepValues) form.current?.reset();
    return result;
  }, {});
  const form = useRef<HTMLFormElement>(null);
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (opts.confirm && !window.confirm(opts.confirm)) return;
    const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter); // includes the clicked button's name and value
    startTransition(() => run(data));
  };
  return { state, pending, form, onSubmit };
}

/** A form bound to a server action: shows its error or success message and disables itself while saving. */
export function ActionForm({ action, children, submit, className, variant, keepValues }: { action: FormAction; children?: React.ReactNode; submit: string; className?: string; variant?: ButtonProps["variant"]; keepValues?: boolean }) {
  const { state, pending, form, onSubmit } = useFormAction(action, { keepValues });
  return (
    <form ref={form} onSubmit={onSubmit} method="post" className={cn("space-y-3", className)}>{/* post: a click before the page is ready must not put what was typed in the address bar */}
      {children}
      <Feedback state={state} />
      <Button type="submit" disabled={pending} variant={variant}>{pending ? "Saving…" : submit}</Button>
    </form>
  );
}

/** A single button that runs a server action, for one-click operations such as Acknowledge or Stop. */
export function ActionButton({ action, children, variant = "outline", confirm }: { action: FormAction; children: React.ReactNode; variant?: ButtonProps["variant"]; confirm?: string }) {
  const { state, pending, onSubmit } = useFormAction(action, { confirm, keepValues: true });
  return (
    <form onSubmit={onSubmit} className="inline-flex flex-col items-end gap-1">
      <Button type="submit" size="sm" variant={variant} disabled={pending}>{pending ? "…" : children}</Button>
      {state.error && <span role="alert" className="max-w-xs text-right text-xs text-red-700">{state.error}</span>}
      {state.message && <span role="status" className="max-w-md break-words text-right text-xs text-emerald-800">{state.message}</span>}
    </form>
  );
}
