import { z } from "zod";
import type { ActionState } from "@/lib/action";

/**
 * What a server action is handed besides the form is whatever the browser sent, whatever its TypeScript type says.
 * An id must be text and a switch true or false. An object in an id's place would be read by the database as a filter
 * ("every record" instead of this one), and a missing id is dropped from the filter with the same effect.
 * Every action in `src/app/actions.ts` passes its non-form arguments through here first; a test keeps it so.
 */
/** The same rule for a server function to apply itself: used where one made-up id could change every record, so that the action's check is not the only one. */
export const textId = z.string({ error: "That request was not understood." }).min(1).max(200);

export function refused(...sent: unknown[]): ActionState<never> | undefined {
  const plain = (v: unknown) => typeof v === "boolean" || (typeof v === "string" && v.length > 0 && v.length <= 200);
  return sent.every(plain) ? undefined : { error: "That request was not understood. Reload the page and try again." };
}
