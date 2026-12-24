/** Words as compared when scoring speech recognition: lower case, punctuation dropped, any script. */
export const words = (s: string) => s.normalize("NFC").toLowerCase().replace(/[\u200c\u200d]/g, "").replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

/** Word error rate: the fewest word substitutions, insertions and deletions that turn the transcript into the reference, over the reference length. 0 is perfect; it can exceed 1. */
export function wordErrorRate(reference: string, transcript: string): number {
  const r = words(reference), h = words(transcript);
  if (!r.length) return h.length ? 1 : 0;
  let row = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const next = [i];
    for (let j = 1; j <= h.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    row = next;
  }
  return row[h.length] / r.length;
}
