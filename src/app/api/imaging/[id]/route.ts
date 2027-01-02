import { sentInPieces } from "@/lib/api";
import { currentUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { place } from "@/lib/limit";
import { LARGE_AT_ONCE, LARGE_DICOM_BYTES } from "@/lib/scan-limits";
import { imageBytes } from "@/server/imaging";

/** GET /api/imaging/:imageId: one stored picture, for signed-in staff with imaging access. Every view is audited. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await currentUser();
  if (!actor) return Response.json({ error: "Not signed in" }, { status: 401 });
  try {
    const { mime, bytes } = await imageBytes(actor, (await params).id);
    // The type was established from the file's bytes at upload; nosniff stops a browser second-guessing it.
    const headers = { "Content-Type": mime, "Content-Disposition": "inline", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" };
    if (bytes.length < LARGE_DICOM_BYTES) return new Response(new Uint8Array(bytes), { headers });
    // A large file stays in memory until its reader has taken it, so only so many may be on their way out at once.
    // A reader who left while the file was being read takes no place. The place is given back, and the file let go,
    // when the last piece is handed out, when the reader goes away, or when the reader takes nothing for a minute.
    if (req.signal.aborted) return new Response(null, { status: 499 });
    const back = place("scans-leaving", LARGE_AT_ONCE);
    if (!back) return Response.json({ error: "The server is sending other large clips just now. Try again in a moment." }, { status: 503, headers: { "Retry-After": "10", "Cache-Control": "no-store" } });
    return new Response(sentInPieces(bytes, back, undefined, req.signal), { headers });
  } catch (e) {
    if (e instanceof AppError) return Response.json({ error: e.message }, { status: e.status });
    console.error("image failed:", (e as Error).name);
    return Response.json({ error: "Server error" }, { status: 500 });
  }
}
