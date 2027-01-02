// POST /api/imaging/upload: the DICOM files a signed-in member of staff chose in the browser, or the request to join and
// file a large one that came ahead in pieces (see the piece route beside this one). The form puts at most 8 MB of files
// in one request, so nothing arriving here is large. This route is left out of the request gate so that it can ask who
// is sending, whether they may file images and where the request came from before it reads any of the body.
import { revalidatePath } from "next/cache";
import { failure, readCapped, sameOrigin } from "@/lib/api";
import { can, currentUser, type Actor } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { MAX_DICOM_INSTANCES, MAX_FORM_BYTES, PART_BYTES } from "@/lib/scan-limits";
import { filePieces, uploadDicom } from "@/server/imaging";

const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
// A page left open since before 1.45 still sends up to 64 MB in one request: it is told what to do
const tooLarge = () => refuse(413, `One request may carry ${PART_BYTES / 1024 ** 2} MB of DICOM files; a larger file is sent in pieces. Nothing was stored. Reload the page, then upload again.`);

export async function POST(req: Request) {
  const actor = await currentUser();
  if (!actor) return refuse(401, "Your session has ended. Please sign in again.");
  // Also refuses an account that still has a temporary password or has not set up two-step sign-in. The service checks again.
  if (!can(actor, "imaging:write")) return refuse(403, "You do not have permission to do that.");
  if (!sameOrigin(req)) return refuse(403, "This upload did not come from this site's own page, so it was not accepted.");
  const length = Number(req.headers.get("content-length") ?? NaN);
  if (!Number.isInteger(length) || length <= 0 || !req.body) return refuse(411, "The upload did not say how large it is, so it was not accepted.");
  if (length > MAX_FORM_BYTES) return tooLarge();
  const body = await readCapped(req, MAX_FORM_BYTES).catch(() => "cut off" as const);
  if (body === "cut off") return refuse(408, "The upload was cut off before it had all arrived. Nothing was stored. Try again."); // 408, as for a piece: the form sends it again
  if (!body) return tooLarge();
  // Nothing here waits for the turn large files take: joining pieces takes it for itself (filePieces), and a turn must never be asked for inside itself
  return file(actor, body, req.headers.get("content-type") ?? "");
}

async function file(actor: Actor, body: Uint8Array, type: string) {
  // A form cut into a great many tiny pieces would cost far more memory to read than its size: it may have as many
  // pieces as a study has files, and the form's few fields
  const found = /;\s*boundary=(?:"([^"]{1,70})"|([^;\s"]{1,70}))/i.exec(type), boundary = found?.[1] ?? found?.[2], mark = boundary ? Buffer.from(`--${boundary}`) : null;
  const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  let pieces = 0;
  for (let at = mark ? bytes.indexOf(mark) : -1; at >= 0 && pieces <= MAX_DICOM_INSTANCES + 8; at = bytes.indexOf(mark!, at + mark!.length)) pieces++;
  // The form is read with the boundary that was counted, whatever else the content type says
  const form = mark && pieces <= MAX_DICOM_INSTANCES + 8 ? await new Response(bytes as BodyInit, { headers: { "Content-Type": `multipart/form-data; boundary="${boundary}"` } }).formData().catch(() => null) : null;
  if (!form) return refuse(400, "The upload could not be read. Nothing was stored. Try again.");
  try {
    const patientId = form.get("patientId");
    if (typeof patientId !== "string") throw new AppError("That request was not understood.", 400);
    const fields = { confirmed: form.get("confirmed"), after: form.get("after") ?? undefined }, pieces = form.get("pieces");
    // A file too large for one request came ahead in pieces (see the piece route beside this one): this request has them joined and filed
    const r = typeof pieces === "string" ? await filePieces(actor, patientId, { ...fields, upload: pieces, of: form.get("of"), size: form.get("size") })
      : await uploadDicom(actor, patientId, fields, form.getAll("files").filter((f): f is File => typeof f !== "string"));
    revalidatePath(`/patients/${patientId}`, "layout");
    return Response.json({ stored: r.stored, skipped: r.skipped, study: r.studyInstanceUid }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return failure(e);
  }
}
