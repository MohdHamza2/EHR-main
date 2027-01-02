// POST /api/dicomweb/studies: where a scanner gateway or PACS stores a study (DICOMweb STOW-RS, DICOM PS3.18 section 10.5).
// Off unless DICOMWEB_API_KEY is set. The caller sends "Authorization: Bearer <key>" and a multipart/related body with
// one application/dicom part per image. The answer is the standard DICOM JSON listing what was stored.
import { inTurn, overLimit, place } from "@/lib/limit";
import { LARGE_AT_ONCE, LARGE_DICOM_BYTES, MAX_DICOM_INSTANCES, MAX_UPLOAD_BYTES } from "@/lib/scan-limits";
import { ZodError } from "zod";
import { bearerMatches, readCapped } from "@/lib/api";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { boundaryOf, MultipartError, splitRelated } from "@/lib/multipart";
import { DICOM_INTERFACE, receiveDicom } from "@/server/imaging";

const MAX_BYTES = MAX_UPLOAD_BYTES; // one request, with room for one file of the largest size; a larger study is sent in several requests and joins the same study
const refuse = (status: number, text: string) => new Response(JSON.stringify({ error: text }), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  const key = env().DICOMWEB_API_KEY;
  if (!key) return new Response(null, { status: 404 });
  if (!bearerMatches(req, key)) return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  if (overLimit("dicomweb", env().INTERFACE_MAX_PER_MINUTE)) return new Response("Too many messages in a minute. Send again shortly.", { status: 429, headers: { "Retry-After": "60" } });
  const boundary = boundaryOf(req.headers.get("content-type"));
  if (!boundary) return refuse(415, 'Send multipart/related; type="application/dicom".');
  // A request that does not say it is small holds a large study in memory from here on, so only so many may be arriving or
  // waiting at once. Its body is taken in first, and then it waits its turn to be filed: filing holds it several times over.
  const stated = Number(req.headers.get("content-length") ?? NaN);
  const large = !(Number.isFinite(stated) && stated < LARGE_DICOM_BYTES), back = large ? place("scans-arriving", LARGE_AT_ONCE - 1) : () => {}; // one place is always left for a person at the upload form
  if (!back) return new Response("Busy with other large studies. Send again shortly.", { status: 503, headers: { "Retry-After": "60" } });
  try {
    const body = await readCapped(req, MAX_BYTES).catch(() => "cut off" as const);
    if (body === "cut off") return refuse(400, "The request was cut off before it had all arrived. Nothing was stored.");
    if (!body) return refuse(413, `Request too large. Send the study in several requests of at most ${MAX_BYTES / 1024 ** 2} MB.`);
    const origin = new URL(req.url).origin;
    return await (large ? inTurn("scan-in", () => store(origin, boundary, body)) : store(origin, boundary, body));
  } finally {
    back();
  }
}

async function store(origin: string, boundary: string, body: Uint8Array) {
  try {
    const parts = splitRelated(body, boundary, MAX_DICOM_INSTANCES);
    if (parts.some((p) => p.type !== "application/dicom")) return refuse(415, "Every part must be application/dicom.");
    const r = await receiveDicom(DICOM_INTERFACE, parts.map((p) => p.bytes));
    const base = `${origin}/api/dicomweb/studies/${r.studyInstanceUid}`;
    return new Response(JSON.stringify({
      "00081190": { vr: "UR", Value: [base] },
      "00081199": { vr: "SQ", Value: r.instances.map((i) => ({ "00081150": { vr: "UI", Value: [i.sopClassUid] }, "00081155": { vr: "UI", Value: [i.sopInstanceUid] } })) },
    }), { status: 200, headers: { "Content-Type": "application/dicom+json", "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof MultipartError) return refuse(400, e.message);
    if (e instanceof AppError) return refuse(e.status, e.message);
    if (e instanceof ZodError) return refuse(400, e.issues[0]?.message ?? "Invalid request");
    console.error("dicomweb store failed:", (e as Error).name, (e as { code?: string }).code ?? "");
    return refuse(500, "The study could not be stored. Send it again later.");
  }
}
