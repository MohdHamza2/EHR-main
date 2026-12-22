import { currentUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { imageBytes } from "@/server/imaging";

/** GET /api/imaging/:imageId: one stored picture, for signed-in staff with imaging access. Every view is audited. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await currentUser();
  if (!actor) return Response.json({ error: "Not signed in" }, { status: 401 });
  try {
    const { mime, bytes } = await imageBytes(actor, (await params).id);
    // The type was established from the file's bytes at upload; nosniff stops a browser second-guessing it.
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": mime, "Content-Disposition": "inline", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" } });
  } catch (e) {
    if (e instanceof AppError) return Response.json({ error: e.message }, { status: e.status });
    console.error("image failed:", (e as Error).name);
    return Response.json({ error: "Server error" }, { status: 500 });
  }
}
