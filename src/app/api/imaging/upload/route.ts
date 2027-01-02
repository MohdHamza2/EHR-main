// POST /api/imaging/upload: the DICOM files a signed-in member of staff chose in the browser.
// A server action cannot carry them: every form in the app is held to 16 MB, and a clip may be 64 MB. This route is left
// out of the proxy for the same reason as the imaging interface (the proxy would cut the body at 16 MB), so it checks
// for itself who is asking, whether they may file images, where the request came from and how large it is, in that
// order, before it reads any of the body.
import { revalidatePath } from "next/cache";
import { failure, readCapped, sameOrigin } from "@/lib/api";
import { can, currentUser, type Actor } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { inTurn, place } from "@/lib/limit";
import { LARGE_AT_ONCE, LARGE_DICOM_BYTES, MAX_DICOM_BYTES, MAX_DICOM_INSTANCES, MAX_UPLOAD_BYTES } from "@/lib/scan-limits";
import { filePieces, uploadDicom } from "@/server/imaging";

const refuse = (status: number, error: string, headers: Record<string, string> = {}) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store", ...headers } });
const tooLarge = () => refuse(413, `One upload may carry ${MAX_DICOM_BYTES / 1024 ** 2} MB of DICOM files. Nothing was stored. Send the study in smaller parts.`);

export async function POST(req: Request) {
  const actor = await currentUser();
  if (!actor) return refuse(401, "Your session has ended. Please sign in again.");
  // Also refuses an account that still has a temporary password or has not set up two-step sign-in. The service checks again.
  if (!can(actor, "imaging:write")) return refuse(403, "You do not have permission to do that.");
  if (!sameOrigin(req)) return refuse(403, "This upload did not come from this site's own page, so it was not accepted.");
  const length = Number(req.headers.get("content-length") ?? NaN);
  if (!Number.isInteger(length) || length <= 0 || !req.body) return refuse(411, "The upload did not say how large it is, so it was not accepted.");
  if (length > MAX_UPLOAD_BYTES) return tooLarge();

  // A large upload holds its file in memory from here on, so only so many may be arriving or waiting at once
  const large = length >= LARGE_DICOM_BYTES, back = large ? place("scans-arriving", LARGE_AT_ONCE) : () => {};
  if (!back) return refuse(503, "The server is taking in other large uploads just now. Nothing was stored. Try again in a minute.", { "Retry-After": "60" });
  try {
    // The body is taken in before the turn is waited for: a slow sender would otherwise hold the turn, and the server
    // gives up on a request whose body it has not finished receiving after five minutes
    const body = await readCapped(req, MAX_UPLOAD_BYTES).catch(() => "cut off" as const);
    if (body === "cut off") return refuse(400, "The upload was cut off before it had all arrived. Nothing was stored. Try again.");
    if (!body) return tooLarge();
    const type = req.headers.get("content-type") ?? "";
    return await (large ? inTurn("scan-in", () => file(actor, body, type)) : file(actor, body, type));
  } finally {
    back();
  }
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
