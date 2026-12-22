// Evidence-locked AI. A model may only state what it can point to. Each generated statement
// carries a quote from the source (the visit transcript or a chart fact); this module checks,
// deterministically, that the quote really is in the source and that every number in the
// statement appears there too. Statements that fail are flagged for the clinician, never hidden.

export interface Claim {
  text: string;
  evidence?: string;
}
export interface CheckedClaim extends Claim {
  grounded: boolean;
  reason?: string;
}

const tokens = (s: string) => s.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+(?:[./][\p{N}]+)*/gu) ?? [];

/** Numbers as written in clinical text: 130/80, 7.2, 500. A "/" pair counts as two numbers. */
export const numbersIn = (s: string) => (s.match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n)));

/** Is the quote present in the source, allowing for small transcription differences? */
export function quoteInSource(quote: string, source: string): boolean {
  const q = tokens(quote);
  if (q.length < 2) return false; // a single word proves nothing
  const s = tokens(source);
  if (s.join(" ").includes(q.join(" "))) return true;
  const window = Math.ceil(q.length * 1.5);
  const needed = Math.ceil(q.length * 0.85);
  for (let i = 0; i + q.length <= s.length + (window - q.length); i++) {
    const seen = new Set(s.slice(i, i + window));
    if (q.filter((t) => seen.has(t)).length >= needed) return true;
  }
  return false;
}

export function verifyClaims(claims: Claim[], source: string): CheckedClaim[] {
  const sourceNumbers = new Set(numbersIn(source));
  return claims.map((c) => {
    if (!c.evidence?.trim()) return { ...c, grounded: false, reason: "No supporting quote was given." };
    if (!quoteInSource(c.evidence, source)) return { ...c, grounded: false, reason: "The supporting quote was not found in the source." };
    const invented = numbersIn(c.text).filter((n) => !sourceNumbers.has(n));
    if (invented.length) return { ...c, grounded: false, reason: `Number not in the source: ${invented.join(", ")}.` };
    return { ...c, grounded: true };
  });
}

/** The reverse check: numbers that were said but appear nowhere in the output. A cheap prompt to look for omissions. */
export function missedNumbers(output: string, said: string): string[] {
  const kept = new Set(numbersIn(output));
  return [...new Set(numbersIn(said).filter((n) => !kept.has(n)))];
}

/** For free-text output (letters, explanations): numbers that appear nowhere in the source. */
export function inventedNumbers(output: string, source: string): string[] {
  const sourceNumbers = new Set(numbersIn(source));
  return [...new Set(numbersIn(output).filter((n) => !sourceNumbers.has(n)))];
}
