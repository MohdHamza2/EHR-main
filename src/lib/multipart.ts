// Splits a multipart/related request body into its parts (RFC 2046 section 5.1, RFC 2387).
// DICOMweb's "store" request (DICOM PS3.18 section 10.5) sends one DICOM file per part.
// Pure: bytes in, parts out. Sizes are bounded by the caller before this runs.

export interface Part { type: string; bytes: Uint8Array }
export class MultipartError extends Error {}

const ascii = (b: Uint8Array) => String.fromCharCode(...b);
const indexOf = (hay: Uint8Array, needle: Uint8Array, from: number) => {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
};

/** The boundary parameter of a multipart content type, or null when it is not multipart/related. */
export function boundaryOf(contentType: string | null): string | null {
  if (!/^\s*multipart\/related\s*;/i.test(contentType ?? "")) return null;
  const m = /;\s*boundary=(?:"([^"]{1,70})"|([^;\s"]{1,70}))/i.exec(contentType!);
  return m ? m[1] ?? m[2] : null;
}

export function splitRelated(body: Uint8Array, boundary: string, maxParts: number): Part[] {
  const delimiter = new TextEncoder().encode(`--${boundary}`), blank = Uint8Array.from([13, 10, 13, 10]);
  const parts: Part[] = [];
  let at = indexOf(body, delimiter, 0);
  if (at < 0) throw new MultipartError("The request body has no parts.");
  for (;;) {
    at += delimiter.length;
    if (body[at] === 45 && body[at + 1] === 45) return parts; // "--" after the boundary: the end
    const head = indexOf(body, blank, at);
    const next = indexOf(body, delimiter, at);
    if (head < 0 || next < 0 || head > next) throw new MultipartError("The request body is cut short or malformed.");
    if (parts.length >= maxParts) throw new MultipartError(`More than ${maxParts} parts in one request.`);
    const headers = ascii(body.subarray(at, Math.min(head, at + 2000)));
    const type = /^content-type:\s*([^;\r\n]+)/im.exec(headers)?.[1].trim().toLowerCase() ?? "";
    // The line break before the next delimiter belongs to the delimiter, not to the part.
    const end = body[next - 2] === 13 && body[next - 1] === 10 ? next - 2 : next;
    parts.push({ type, bytes: body.subarray(head + 4, Math.max(head + 4, end)) });
    at = next;
  }
}

/** A multipart/related body holding the given DICOM files: what a scanner gateway sends. Used by tests and the sample script. */
export function buildRelated(files: Uint8Array[], boundary: string): Uint8Array {
  const enc = new TextEncoder(), chunks: Uint8Array[] = [];
  for (const f of files) chunks.push(enc.encode(`--${boundary}\r\nContent-Type: application/dicom\r\n\r\n`), f, enc.encode("\r\n"));
  chunks.push(enc.encode(`--${boundary}--\r\n`));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
