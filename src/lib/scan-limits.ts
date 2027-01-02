// How large a DICOM file, and one upload of them, may be, and how a selection of files is sent. Shared by the server's
// checks and the upload form. Kept apart from the reader (dicom.ts) so the form does not load it.

/**
 * The largest DICOM file kept: room for a clip of a few hundred frames. What sets it is the server's memory: a file is
 * held several times over while it is filed or read back (measured at about four times its size for a 64 MB file).
 */
// shortcut: files live in the database row and pass through memory whole; move them to file or object storage, read as a stream, before allowing longer clips
export const MAX_DICOM_BYTES = 64 * 1024 * 1024;
export const MAX_DICOM_INSTANCES = 200;
/** From this size a file, or a request, is large: large ones are filed one at a time and read from the database one at a time. */
export const LARGE_DICOM_BYTES = 16 * 1024 * 1024;
/** How many large uploads may be arriving or waiting at once, and how many large files may be on their way out at once. Each holds its file in memory. */
export const LARGE_AT_ONCE = 4;
/** One upload request: a file of the largest size, and the form around it. */
export const MAX_UPLOAD_BYTES = MAX_DICOM_BYTES + 8 * 1024 * 1024;

const mb = (bytes: number) => `${Math.ceil(bytes / 1024 ** 2)} MB`;

/**
 * Which of the clips opened so far keep their file in the browser's memory: the newest that fit in `room` bytes
 * together, and the newest always. They are listed oldest first, and the oldest are let go first.
 */
export function keptClips<T extends { size: number }>(clips: T[], room: number): T[] {
  let from = 0, sum = clips.reduce((total, c) => total + c.size, 0);
  while (clips.length - from > 1 && sum > room) sum -= clips[from++].size;
  return clips.slice(from);
}

/**
 * Splits a selection of files into the requests that carry it: in the order chosen, each of at most `room` bytes.
 * A file larger than `room` gets a part to itself.
 */
export function uploadParts(sizes: number[], room = MAX_DICOM_BYTES): number[][] {
  const parts: number[][] = [];
  let sum = 0;
  sizes.forEach((size, i) => {
    const last = parts.at(-1);
    if (!last || sum + size > room) { parts.push([i]); sum = size; } else { last.push(i); sum += size; }
  });
  return parts;
}

/** What the server said to one part: its status, and its answer when that could be read. */
export type PartAnswer = { status: number; answer: { error?: string; stored?: number; skipped?: number; study?: string } | null };
/** What came of an upload, in words for the form, and whether the page should be fetched again to show what was filed. */
export type UploadResult = { ok?: true; message?: string; error?: string; refresh: boolean };

/**
 * Sends the files of one selection, in as many requests as they need, one after another, and says what came of it.
 * `post` sends one part: the files at those places in the selection, and the study the parts before it were filed in,
 * so that the server can refuse a file of another study. Nothing is sent when the selection could not be filed whole
 * anyway: no files, more files than a study holds, or a file that is too large. When a later part is refused, the
 * parts before it have been filed: the message says so, and what to do if they should not have been. When no answer
 * came, or one that cannot be trusted, the part may have been filed all the same, and the message says that it is
 * not known. A refusal that counts the files ("File 3") names the file as it was chosen instead.
 */
export async function sendInParts(files: { name: string; size: number }[], post: (part: number[], after: string) => Promise<PartAnswer>, onPart: (n: number, of: number) => void = () => {}): Promise<UploadResult> {
  if (!files.length) return { error: "Choose the DICOM files of one study.", refresh: false };
  if (files.length > MAX_DICOM_INSTANCES) return { error: `You chose ${files.length} files, and a study can hold ${MAX_DICOM_INSTANCES} here. Nothing was sent. Choose the key series.`, refresh: false };
  const big = files.find((f) => f.size > MAX_DICOM_BYTES);
  if (big) return { error: `${big.name} is ${mb(big.size)}, and a DICOM file may be ${mb(MAX_DICOM_BYTES)} at most. Nothing was sent. If it is a clip, export it in shorter parts and upload those.`, refresh: false };

  const parts = uploadParts(files.map((f) => f.size));
  let stored = 0, skipped = 0, study = "", sent = 0;
  const filed = () => `${stored} image${stored === 1 ? "" : "s"} stored${skipped ? `, ${skipped} already on file` : ""}`;
  const stopped = (why: string, refresh: boolean, known = true): UploadResult => {
    if (!sent) return { error: why, refresh: false };
    const after = parts.length - sent - 1, s = (n: number) => (n === 1 ? "part" : `${n} parts`), were = (n: number) => (n === 1 ? "was" : "were");
    return {
      // the server's "nothing was stored" is about the part it was sent
      error: `${known ? `Part ${sent + 1} of ${parts.length} was not filed` : `It is not known whether part ${sent + 1} of ${parts.length} was filed`}: ${why.replace("Nothing was stored.", "Nothing from this part was stored.")} The ${s(sent)} before it ${were(sent)} filed (${filed()})${after ? `, and the ${s(after)} after it ${were(after)} not sent` : ""}. If the images already filed are not this patient's, ${refresh ? "remove that study from the list above" : "reload this page and remove that study"}.`,
      refresh,
    };
  };
  for (const part of parts) {
    onPart(sent + 1, parts.length);
    let r: PartAnswer;
    try {
      r = await post(part, study);
    } catch {
      // the page is not fetched again: with no connection that would put the browser's own error in its place
      return stopped("The connection was lost before the server answered. Check the connection and send the same files again: images already on file are not stored twice.", false, false);
    }
    if (r.status !== 200 || typeof r.answer?.stored !== "number") {
      const said = r.answer?.error;
      const why = r.status === 401 ? "Your session has ended. Sign in again, then send the files again: images already on file are not stored twice."
        : said && (r.status < 500 || r.status === 503) ? said
        : r.status === 413 ? "An upload of this size was refused on its way to the server. Ask the administrator what size the network in front of the server allows."
        : "Something went wrong on the server. Try again: images already on file are not stored twice.";
      // the server counts the files of the part it was sent; the person knows them by name.
      // Only a refusal (4xx, or the server's own "busy") says that the part was not filed.
      return stopped(why.replace(/^File (\d+)(?=[,:])/, (all, n) => files[part[Number(n) - 1]]?.name ?? all), r.status !== 401, (r.status >= 400 && r.status < 500) || (r.status === 503 && !!said));
    }
    stored += r.answer.stored;
    skipped += r.answer.skipped ?? 0;
    study = r.answer.study ?? study;
    sent++;
  }
  return { ok: true, message: `${filed()}.`, refresh: true };
}
