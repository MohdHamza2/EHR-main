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
/**
 * What the upload form puts in one request: files that together are no larger than this, or one piece of a larger file.
 * Small enough to arrive within the five minutes the server allows on a slow line: 8 MB needs about 224 kbit/s, and one
 * piece about 112.
 */
export const PART_BYTES = 8 * 1024 * 1024;
/** One request from the upload form: the files of a part, and the form around them. */
export const MAX_FORM_BYTES = PART_BYTES + 1024 * 1024;
/** One piece of a file that is larger than a part. */
export const PIECE_BYTES = 4 * 1024 * 1024;
export const pieceCount = (size: number) => Math.max(1, Math.ceil(size / PIECE_BYTES));
/** How long to wait before a piece that got no answer is sent again: three more times, then it is given up. */
export const PIECE_RETRY_MS = [1000, 3000, 8000];
/** One request from the imaging interface: a file of the largest size, and the message around it. */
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
export function uploadParts(sizes: number[], room = PART_BYTES): number[][] {
  const parts: number[][] = [];
  let sum = 0;
  sizes.forEach((size, i) => {
    const last = parts.at(-1);
    if (!last || sum + size > room) { parts.push([i]); sum = size; } else { last.push(i); sum += size; }
  });
  return parts;
}

/** A piece of a large file did not arrive, after every try. The file was therefore never asked to be filed. */
export class PieceLost extends Error {}
/** A piece of a large file did not arrive, after the file had once been asked to be filed: it may be on file all the same. */
export class NotKnown extends Error {}
/** The server went on saying that it is still filing a file of this person's, which may be this one. Its words are the message. */
export class StillFiling extends Error {}
/** How long to wait before asking again for a file to be joined, when the server says one of this person's is still being filed. */
export const JOIN_RETRY_MS = [5000, 15000, 30000];

/**
 * Sends the pieces of one file that have not been sent yet, in order, and notes each that arrived in `sent`, so that a
 * later call carries on where this one stopped. A piece that gets no answer, that did not arrive in time (408), or
 * whose answer says something went wrong on the way (5xx), is sent again after a pause: sending a piece twice does no
 * harm. `onPiece` is told which piece is on its way, and again, with `again`, when it has to be tried once more.
 * Answers null when every piece has arrived, or the refusal that stopped it. Throws PieceLost when a piece has still
 * not arrived after the last try.
 */
export async function sendPieces(size: number, sent: Set<number>, post: (index: number, from: number, to: number) => Promise<PartAnswer>, onPiece: (n: number, of: number, again: boolean) => void = () => {}, pause: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<PartAnswer | null> {
  const of = pieceCount(size);
  for (let index = 0; index < of; index++) {
    if (sent.has(index)) continue;
    onPiece(index + 1, of, false);
    for (let tries = 0; ; tries++) {
      const r = await post(index, index * PIECE_BYTES, Math.min(size, (index + 1) * PIECE_BYTES)).catch(() => null);
      if (r?.status === 200) break;
      if (r && r.status < 500 && r.status !== 408) return r; // a refusal: sending it again would be refused again
      if (tries >= PIECE_RETRY_MS.length) throw new PieceLost();
      onPiece(index + 1, of, true);
      await pause(PIECE_RETRY_MS[tries]);
    }
    sent.add(index);
  }
  return null;
}

/**
 * Sends one large file: its pieces, then the request that has the server join and file them, whose answer is the
 * answer for the file. If the server says it no longer holds every piece (410: it keeps them six hours, and two files
 * a person), they are all sent again, once. Any other refusal is the answer: sending the file again would not help.
 * When the server says a file of this person's is still being filed (503), that may be this very file, asked for again
 * after its answer was lost: the request is made again after a pause, and StillFiling is thrown if it goes on.
 * `state` is what the form remembers of the file between presses of the button: once the file has been asked to be
 * filed, a piece lost later no longer shows that it was not filed, so NotKnown is thrown in place of PieceLost.
 */
export async function sendFileInPieces(size: number, sent: Set<number>, piece: (index: number, from: number, to: number) => Promise<PartAnswer>, finish: () => Promise<PartAnswer>, onPiece?: (n: number, of: number, again: boolean) => void, pause: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms)), state: { asked?: boolean } = {}): Promise<PartAnswer> {
  for (let round = 0; ; round++) {
    const stopped = await sendPieces(size, sent, piece, onPiece, pause).catch((e) => {
      // The file may already be on file: its answer was lost, and the server has since forgotten it and says "pieces gone"
      throw state.asked && e instanceof PieceLost ? new NotKnown("not known") : e;
    });
    if (stopped) return stopped;
    state.asked = true;
    let r = await finish();
    for (let i = 0; r.status === 503 && i < JOIN_RETRY_MS.length; i++) {
      await pause(JOIN_RETRY_MS[i]);
      r = await finish();
    }
    if (r.status === 503) throw new StillFiling(r.answer?.error ?? "The server is busy or restarting, and did not say whether this file was filed.");
    if (r.status !== 410 || round > 0) return r;
    sent.clear();
  }
}

/** What the server said to one part: its status, and its answer when that could be read. */
export type PartAnswer = { status: number; answer: { error?: string; stored?: number; skipped?: number; study?: string } | null };
/** What came of an upload, in words for the form, and whether the page should be fetched again to show what was filed. */
export type UploadResult = { ok?: true; message?: string; error?: string; refresh: boolean };

/**
 * Sends the files of one selection, in as many requests as they need, one after another, and says what came of it.
 * `post` sends one part: the files at those places in the selection, and the study the parts before it were filed in,
 * so that the server can refuse a file of another study. A file larger than a part is a part by itself, which `post`
 * sends in pieces (sendFileInPieces). Nothing is sent when the selection could not be filed whole
 * anyway: no files, more files than a study holds, or a file that is too large. When a later part is refused, the
 * parts before it have been filed: the message says so, and what to do if they should not have been. When no answer
 * came, or one that cannot be trusted, the part may have been filed all the same, and the message says that it is
 * not known. A refusal that counts the files ("File 3") names the file as it was chosen instead.
 * A part that gets no answer, a late one (408) or trouble on the way (5xx) is sent again after a pause, three more
 * times, as a piece is: a study of many small files goes in many requests, and sending a part twice stores nothing
 * twice. `onPart` is told with `again` before that pause. After a sending that may have been filed, a refusal of the
 * next is not reported as "was not filed". A refusal is not sent again, and neither is a large
 * file whose own pieces and filing were already tried again (PieceLost, NotKnown, StillFiling).
 */
export async function sendInParts(files: { name: string; size: number }[], post: (part: number[], after: string) => Promise<PartAnswer>, onPart: (n: number, of: number, again: boolean) => void = () => {}, pause: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<UploadResult> {
  if (!files.length) return { error: "Choose the DICOM files of one study.", refresh: false };
  if (files.length > MAX_DICOM_INSTANCES) return { error: `You chose ${files.length} files, and a study can hold ${MAX_DICOM_INSTANCES} here. Nothing was sent. Choose the key series.`, refresh: false };
  const big = files.find((f) => f.size > MAX_DICOM_BYTES);
  if (big) return { error: `${big.name} is ${mb(big.size)}, and a DICOM file may be ${mb(MAX_DICOM_BYTES)} at most. Nothing was sent. If it is a clip, export it in shorter parts and upload those.`, refresh: false };

  const parts = uploadParts(files.map((f) => f.size));
  let stored = 0, skipped = 0, study = "", sent = 0, resent = false;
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
    // unsure: an earlier sending of this part may have been filed, though no trustworthy answer came of it
    let r: PartAnswer | undefined, e: unknown, unsure = false;
    onPart(sent + 1, parts.length, false);
    for (let tries = 0; ; tries++) {
      try {
        [r, e] = [await post(part, study), undefined];
      } catch (failed) {
        [r, e] = [undefined, failed];
      }
      const retry = r ? r.status === 408 || r.status >= 500 : !(e instanceof PieceLost || e instanceof NotKnown || e instanceof StillFiling);
      if (!retry || tries >= PIECE_RETRY_MS.length) break;
      // Known not to have been filed: a part that did not reach the server in time (408), and the server's own "busy"
      unsure ||= !r || (r.status !== 408 && !(r.status === 503 && !!r.answer?.error));
      onPart(sent + 1, parts.length, true);
      await pause(PIECE_RETRY_MS[tries]);
    }
    if (!r) {
      // A piece of a large file never arrived, so the file was never asked to be filed: that much is known. What did arrive is held.
      if (e instanceof PieceLost) return stopped(`${files[part[0]].name} could not be sent: the connection was lost, or the server did not answer. It was not filed. Check the connection, leave the files chosen and press the upload button again: the pieces that have arrived are not sent again.`, false);
      // The file may be the one the server is still filing, so it is not known whether it was filed
      if (e instanceof StillFiling) return stopped(`${e.message} Wait a minute, leave the files chosen and press the upload button again: images already on file are not stored twice.`, false, false);
      // the page is not fetched again: with no connection that would put the browser's own error in its place
      return stopped("The connection was lost before the server answered. Check the connection and send the same files again: images already on file are not stored twice.", false, false);
    }
    if (r.status !== 200 || typeof r.answer?.stored !== "number") {
      const said = r.answer?.error;
      const why = r.status === 401 ? "Your session has ended. Sign in again, then send the files again: images already on file are not stored twice."
        : said && (r.status < 500 || r.status === 503) ? said
        : r.status === 408 ? "The upload did not reach the server in time. Check the connection and send the same files again: images already on file are not stored twice."
        : r.status === 413 ? "An upload of this size was refused on its way to the server. Ask the administrator what size the network in front of the server allows."
        : "Something went wrong on the server. Try again: images already on file are not stored twice.";
      // the server counts the files of the part it was sent; the person knows them by name
      const named = why.replace(/^File (\d+)(?=[,:])/, (all, n) => files[part[Number(n) - 1]]?.name ?? all);
      // After a sending that may have been filed, this refusal does not show that nothing was: the server's "nothing was stored" is about this sending only
      // a refusal (4xx, or the server's own "busy") says that this sending was not filed
      const refused = (r.status >= 400 && r.status < 500) || (r.status === 503 && !!said);
      const told = unsure && refused ? `${named.replace(/ ?Nothing was stored\.|, so it was not filed/, "")} An earlier sending of ${sent ? "this part" : "these files"} did not go through and may have been filed all the same: reload the page to see what is on file.` : named;
      return stopped(told, r.status !== 401, refused && !unsure);
    }
    stored += r.answer.stored;
    skipped += r.answer.skipped ?? 0;
    study = r.answer.study ?? study;
    // An answer that was lost may have been the answer to a filing: what that stored is then counted as "already on file"
    if (unsure && r.answer.skipped) resent = true;
    sent++;
  }
  return { ok: true, message: `${filed()}.${resent ? " A part did not go through the first time and was sent again, so images counted as already on file may have been stored by that first sending." : ""}`, refresh: true };
}
