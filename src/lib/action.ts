import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { ZodError } from "zod";
import { currentUser, type Actor } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";

/** What every server action returns to the form that called it. */
export interface ActionState<T = unknown> {
  ok?: boolean;
  error?: string;
  message?: string;
  data?: T;
}

/** Run a service call for the signed-in user and turn any failure into a message for the form. */
export async function attempt<T>(fn: (actor: Actor) => Promise<T>, opts: { revalidate?: string; message?: string } = {}): Promise<ActionState<T>> {
  const actor = await currentUser();
  if (!actor) return { error: "Your session has ended. Please sign in again." };
  try {
    const data = await fn(actor);
    if (opts.revalidate) revalidatePath(opts.revalidate, "layout");
    return { ok: true, message: opts.message, data };
  } catch (e) {
    unstable_rethrow(e); // let redirects and not-found through
    if (e instanceof AppError) return { error: e.message };
    if (e instanceof ZodError) return { error: e.issues[0]?.message ?? "Check the form and try again." };
    // Log the kind of failure only: database errors can carry field values, which may be patient data.
    console.error("action failed:", (e as Error).name, (e as { code?: string }).code ?? "");
    return { error: "Something went wrong and nothing was saved. Please try again." };
  }
}
