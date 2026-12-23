"use client";

import { Feedback, useFormAction, type FormAction } from "@/components/action-form";
import { Button, type ButtonProps } from "@/components/ui/button";

/**
 * One form around the whole list. The answer to a decision (the second half of a one-time password) is shown here,
 * above the list, so it stays on the page after the request it belonged to has left the list.
 */
export function Decisions({ action, children }: { action: FormAction; children: React.ReactNode }) {
  const { state, onSubmit } = useFormAction(action, { keepValues: true });
  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <Feedback state={state} />
      {children}
    </form>
  );
}

/** One decision on one request: `value` is "confirm:<id>" or "refuse:<id>". Asks first. */
export function Decide({ value, ask, children, variant = "outline" }: { value: string; ask: string; children: React.ReactNode; variant?: ButtonProps["variant"] }) {
  return <Button type="submit" size="sm" variant={variant} name="decision" value={value} onClick={(e) => { if (!window.confirm(ask)) e.preventDefault(); }}>{children}</Button>;
}
