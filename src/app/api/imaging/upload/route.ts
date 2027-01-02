// POST /api/imaging/upload: the DICOM files a signed-in member of staff chose in the browser.
// A server action cannot carry them: every form in the app is held to 16 MB, and a clip may be 64 MB. This route is left
// out of the proxy for the same reason as the imaging interface (the proxy would cut the body at 16 MB), so it checks
// the session, where the request came from and its size itself, in that order, before it reads any of the body.
import { revalidatePath } from "next/cache";
import { failure, sameOrigin } from "@/lib/api";
import { currentUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { inTurn } from "@/lib/limit";
import { LARGE_DICOM_BYTES, MAX_DICOM_BYTES, MAX_UPLOAD_BYTES } from "@/lib/scan-limits";
import { uploadDicom } from "@/server/imaging";

const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
const tooLarge = () => refuse(413, `One upload may carry ${MAX_DICOM_BYTES / 1024 ** 2} MB of DICOM files. Nothing was stored. Send the study in smaller parts.`);

export async function POST(req: Request) {
  const actor = await currentUser();
  if (!actor) return refuse(401, "Your session has ended. Please sign in again.");
  if (actor.mustChangePassword || actor.mustEnrolTwoFactor) return refuse(403, "Finish setting up your account before uploading.");
  if (!sameOrigin(req)) return refuse(403, "This upload did not come from this site's own page, so it was not accepted.");
  const length = Number(req.headers.get("content-length") ?? NaN);
  if (!Number.isInteger(length) || length <= 0 || !req.body) return refuse(411, "The upload did not say how large it is, so it was not accepted.");
  if (length > MAX_UPLOAD_BYTES) return tooLarge();

  const file = async () => {
    // The stated length was checked above; this holds the body to it whatever is actually sent
    let seen = 0, over = false;
    const held = req.body!.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, c) { seen += chunk.length; if (seen > MAX_UPLOAD_BYTES) { over = true; c.error(new Error("too large")); } else c.enqueue(chunk); },
    }));
    const form = await new Response(held, { headers: { "Content-Type": req.headers.get("content-type") ?? "" } }).formData().catch(() => null);
    if (over) return tooLarge();
    if (!form) return refuse(400, "The upload could not be read. Nothing was stored. Try again.");
    try {
      const patientId = form.get("patientId");
      if (typeof patientId !== "string") throw new AppError("That request was not understood.", 400);
      const r = await uploadDicom(actor, patientId, { confirmed: form.get("confirmed"), after: form.get("after") ?? undefined }, form.getAll("files").filter((f): f is File => typeof f !== "string"));
      revalidatePath(`/patients/${patientId}`, "layout");
      return Response.json({ stored: r.stored, skipped: r.skipped, study: r.studyInstanceUid }, { headers: { "Cache-Control": "no-store" } });
    } catch (e) {
      return failure(e);
    }
  };
  return length >= LARGE_DICOM_BYTES ? inTurn("scan-in", file) : file();
}
