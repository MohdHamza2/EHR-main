// POST /api/imaging/upload/piece?patient=&upload=&index=&of=&size=: one piece of a scan file that is too large for one
// request from the upload form. The body is the piece itself, 4 MB at most. The pieces are held until the upload route
// beside this one is asked to join and file them. The request gate has already asked for a session and holds the body to
// 16 MB; this route asks again who is sending, whether they may file images and where the request came from, before it
// reads the piece.
import { failure, readCapped, sameOrigin } from "@/lib/api";
import { can, currentUser } from "@/lib/auth/session";
import { place } from "@/lib/limit";
import { PIECE_BYTES } from "@/lib/scan-limits";
import { receivePiece } from "@/server/imaging";

const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  const actor = await currentUser();
  if (!actor) return refuse(401, "Your session has ended. Please sign in again.");
  if (!can(actor, "imaging:write")) return refuse(403, "You do not have permission to do that.");
  if (!sameOrigin(req)) return refuse(403, "This upload did not come from this site's own page, so it was not accepted.");
  // The form sends one piece at a time. This bounds how many of one person's pieces may be waiting for that person's
  // turn to be stored (503: the form sends it again after a pause). It does not bound what is still arriving: the
  // request gate takes a body in before this route runs. Eight, not fewer: tries whose connection died may still hold a place.
  const back = place(`scan-piece:${actor.id}`, 8);
  if (!back) return refuse(503, "Too many pieces are arriving from you at once. Nothing of this one was kept.");
  try {
    const body = await readCapped(req, PIECE_BYTES).catch(() => "cut off" as const);
    if (body === "cut off") return refuse(408, "The piece was cut off before it had all arrived. Nothing of it was kept."); // the form sends it again
    if (!body) return refuse(413, `A piece may be ${PIECE_BYTES / 1024 ** 2} MB. Nothing of it was kept.`);
    const q = new URL(req.url).searchParams;
    await receivePiece(actor, q.get("patient") ?? "", { upload: q.get("upload"), index: q.get("index"), of: q.get("of"), size: q.get("size") }, body);
    return Response.json({ held: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return failure(e);
  } finally {
    back();
  }
}
