// Fail fast at server start if the environment is unsafe or incomplete.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  (await import("@/lib/env")).env();
  await (await import("@/lib/auth/bootstrap")).createFirstAdmin();
  const again = (await import("@/lib/env")).env().SEAL_SCANS_AGAIN === "yes";
  if (again) console.warn("SEAL_SCANS_AGAIN is set: every stored image is accepted as it now is. Remove the setting and restart.");
  // If this fails (the database is away for a moment), the app still starts: a file without a fingerprint stays refused until a later start takes it
  const imaging = await import("@/server/imaging");
  await imaging.sealStoredFiles(again).catch((e: Error) => console.error("Image fingerprints could not be taken at this start:", e.name));
  // Pieces of scan uploads that were never finished are removed once they are six hours old: now, and every hour, whether or not anyone uploads
  const sweep = () => imaging.dropOldPieces().catch((e: Error) => console.error("Old pieces of scan uploads could not be removed:", e.name));
  await sweep();
  setInterval(sweep, 60 * 60_000).unref();
}
