import { z } from "zod";
import type { ActionState } from "@/lib/action";
import { AppError } from "@/lib/errors";

/**
 * What a server action is handed besides the form is whatever the browser sent, whatever its TypeScript type says.
 * An id must be text and a switch true or false. An object in an id's place would be read by the database as a filter
 * ("every record" instead of this one), and a missing id is dropped from the filter with the same effect.
 * Every action in `src/app/actions.ts` passes its non-form arguments through here first; a test keeps it so.
 */
/** The same rule for a server function to apply itself: used where one made-up id could change every record, so that the action's check is not the only one. */
export const textId = z.string({ error: "That request was not understood." }).min(1).max(200);

/**
 * For every server function to apply to the ids and switches it is handed, straight after its permission check: the action's check is then not
 * the only one, and a page, an interface or another function that calls it is held to the same rule. A test keeps every function doing so.
 */
export function mustBeIds(...sent: unknown[]): void {
  for (const v of sent) {
    if (typeof v !== "string") throw new AppError("That request was not understood.", 400);
    // text that cannot be an id names no record: a page then answers "not found", as it does for an id nobody has
    if (!v || v.length > 200 || /[\u0000-\u001f]/.test(v)) throw new AppError("That request was not understood.", 404);
  }
}
export function mustBeFlags(...sent: unknown[]): void {
  for (const v of sent) if (typeof v !== "boolean") throw new AppError("That request was not understood.", 400); // a word in a switch's place would count as "yes"
}

/**
 * A page number comes from the address, so it can be 1.3, 1e30 or a word: a whole page from 1, within reach. The page and the list behind it both read it here, so the screen names the page it shows.
 * shortcut: a list stops at page 10,000, page by the last row seen (keyset) when a list, the audit log first, passes some 250,000 rows
 */
export const wholePage = (v: unknown): number => Math.min(Math.max(1, Math.floor(Number(v)) || 1), 10_000);

/** A page's address can repeat a word (`?q=a&q=b`), which then arrives as a list whatever the page's type says. Every page reads its address through here: the first one is kept. */
export async function address<T extends Record<string, string | undefined>>(searchParams: Promise<T>): Promise<T> {
  return Object.fromEntries(Object.entries(await searchParams).map(([k, v]) => [k, Array.isArray(v) ? (typeof v[0] === "string" ? v[0] : undefined) : v])) as T;
}

export function refused(...sent: unknown[]): ActionState<never> | undefined {
  const plain = (v: unknown) => typeof v === "boolean" || (typeof v === "string" && v.length > 0 && v.length <= 200);
  return sent.every(plain) ? undefined : { error: "That request was not understood. Reload the page and try again." };
}
