// Finding the passages that can answer a question. Two signals are combined:
// keywords (BM25: Robertson & Zaragoza, "The Probabilistic Relevance Framework", 2009) and
// meaning (cosine similarity of embeddings), merged with reciprocal rank fusion
// (Cormack, Clarke & Büttcher, SIGIR 2009, k = 60). All pure functions.

const STOP = new Set("a an and are as at be by can do does for from how i in is it of on or should that the to what when which with".split(" "));
const terms = (s: string) => (s.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !STOP.has(w));
const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

export interface Passage {
  heading: string | null;
  text: string;
}

/**
 * Split a document into passages of about `maxWords`, never across a heading.
 * A heading is a Markdown "#" line, or a short line standing alone between blank lines.
 */
export function chunkText(raw: string, maxWords = 160): Passage[] {
  const out: Passage[] = [];
  let heading: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (buf.length) out.push({ heading, text: buf.join("\n\n") });
    buf = [];
  };
  for (const block of raw.replace(/\r/g, "").split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean)) {
    const single = !block.includes("\n");
    if (single && (/^#{1,6}\s+\S/.test(block) || (block.length <= 80 && !/[.!?:;,]$/.test(block) && wordCount(block) <= 12))) {
      flush();
      heading = block.replace(/^#+\s*/, "");
      continue;
    }
    // A paragraph longer than a passage is split at sentence ends.
    const fits = (t: string) => wordCount(t) <= maxWords && t.length <= maxWords * 12;
    // Text with no sentence ends (a pasted table, one endless line) is cut by length, so no passage can be enormous.
    const cut = (t: string) => { const w = t.split(/\s+/).flatMap((x) => x.match(/.{1,60}/g) ?? []); return Array.from({ length: Math.ceil(w.length / maxWords) }, (_, i) => w.slice(i * maxWords, (i + 1) * maxWords).join(" ")); };
    const pieces = fits(block) ? [block] : (block.match(/[^.!?]+[.!?]*\s*/g) ?? [block]).map((s) => s.trim()).filter(Boolean).flatMap((s) => (fits(s) ? [s] : cut(s)));
    for (const p of pieces) {
      if (buf.length && wordCount(buf.join(" ")) + wordCount(p) > maxWords) flush();
      buf.push(p);
    }
  }
  flush();
  return out;
}

/** BM25 score of each document for the query. 0 means no query word appears in it. */
export function bm25(query: string, docs: string[], k1 = 1.5, b = 0.75): number[] {
  const toks = docs.map(terms);
  const avg = toks.reduce((n, t) => n + t.length, 0) / (toks.length || 1) || 1;
  const df = new Map<string, number>();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  const q = [...new Set(terms(query))];
  return toks.map((t) => {
    const tf = new Map<string, number>();
    for (const w of t) tf.set(w, (tf.get(w) ?? 0) + 1);
    return q.reduce((score, w) => {
      const f = tf.get(w);
      if (!f) return score;
      const n = df.get(w)!;
      return score + Math.log(1 + (toks.length - n + 0.5) / (n + 0.5)) * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * t.length) / avg)));
    }, 0);
  });
}

export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return x && y ? dot / Math.sqrt(x * y) : 0;
}

/**
 * The best passages for a question, best first. Without embeddings this is keyword search alone,
 * and a question that shares no word with the library returns nothing rather than a guess.
 */
export function rank(query: string, passages: { text: string; embedding?: number[] }[], queryEmbedding: number[] | null, take = 6): number[] {
  const lexical = bm25(query, passages.map((p) => p.text));
  const order = (score: number[], keep: (s: number) => boolean) =>
    score.map((s, i) => [s, i] as const).filter(([s]) => keep(s)).sort((a, b) => b[0] - a[0]).slice(0, take * 3).map(([, i]) => i);
  const lists = [order(lexical, (s) => s > 0)];
  if (queryEmbedding) lists.push(order(passages.map((p) => (p.embedding?.length ? cosine(queryEmbedding, p.embedding) : -1)), (s) => s > 0));
  const fused = new Map<number, number>();
  for (const list of lists) list.forEach((i, r) => fused.set(i, (fused.get(i) ?? 0) + 1 / (60 + r + 1)));
  return [...fused].sort((a, b) => b[1] - a[1]).slice(0, take).map(([i]) => i);
}
