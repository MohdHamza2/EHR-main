// Fail fast at server start if the environment is unsafe or incomplete.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  (await import("@/lib/env")).env();
  await (await import("@/lib/auth/bootstrap")).createFirstAdmin();
}
