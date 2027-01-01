// Fail fast at server start if the environment is unsafe or incomplete.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  (await import("@/lib/env")).env();
  await (await import("@/lib/auth/bootstrap")).createFirstAdmin();
  const again = (await import("@/lib/env")).env().SEAL_SCANS_AGAIN === "yes";
  if (again) console.warn("SEAL_SCANS_AGAIN is set: every stored image is accepted as it now is. Remove the setting and restart.");
  // If this fails (the database is away for a moment), the app still starts: a file without a fingerprint stays refused until a later start takes it
  await (await import("@/server/imaging")).sealStoredFiles(again).catch((e: Error) => console.error("Image fingerprints could not be taken at this start:", e.name));
}
