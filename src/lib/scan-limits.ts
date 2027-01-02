// How large a DICOM file, and one upload of them, may be. Shared by the server's checks and the upload form, which
// splits a large selection into requests that fit. Kept apart from the reader (dicom.ts) so the form does not load it.

/**
 * The largest DICOM file kept: room for a clip of a few hundred frames. What sets it is the server's memory: a file is
 * held several times over while it is filed or served (measured at about four times its size for a 64 MB file).
 */
// shortcut: files live in the database row and pass through memory whole; move them to file or object storage, read as a stream, before allowing longer clips
export const MAX_DICOM_BYTES = 64 * 1024 * 1024;
export const MAX_DICOM_INSTANCES = 200;
/** From this size a file, or a request, waits its turn on the server: one is filed and one is served at a time. */
export const LARGE_DICOM_BYTES = 16 * 1024 * 1024;
/** One upload request: a file of the largest size, and the form around it. */
export const MAX_UPLOAD_BYTES = MAX_DICOM_BYTES + 8 * 1024 * 1024;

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
 * Splits a selection of files into the requests that carry it: in the order chosen, each of at most `room` bytes and
 * `most` files. A file larger than `room` gets a part to itself, for the server to refuse.
 */
export function uploadParts(sizes: number[], room = MAX_DICOM_BYTES, most = MAX_DICOM_INSTANCES): number[][] {
  const parts: number[][] = [];
  let sum = 0;
  sizes.forEach((size, i) => {
    const last = parts.at(-1);
    if (!last || sum + size > room || last.length >= most) { parts.push([i]); sum = size; } else { last.push(i); sum += size; }
  });
  return parts;
}
