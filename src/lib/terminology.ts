// Free terminology search from the US National Library of Medicine's Clinical Tables service
// (no key, no sign-up). Only the text the clinician typed is sent, never anything about a patient.
// If the service cannot be reached the picker falls back to a small built-in list.
import { DIAGNOSIS_DB } from "../../prisma/data";

const NLM = "https://clinicaltables.nlm.nih.gov/api";

async function nlm(path: string): Promise<unknown[] | null> {
  try {
    const res = await fetch(`${NLM}${path}`, { signal: AbortSignal.timeout(4000), next: { revalidate: 86_400 } });
    return res.ok ? ((await res.json()) as unknown[]) : null;
  } catch {
    return null;
  }
}

export async function searchIcd10(q: string): Promise<[string, string][]> {
  const data = await nlm(`/icd10cm/v3/search?sf=code,name&maxList=12&terms=${encodeURIComponent(q)}`);
  if (data && Array.isArray(data[3])) return data[3] as [string, string][];
  const term = q.toLowerCase();
  return (DIAGNOSIS_DB as { icd10: string; name: string }[]).filter((d) => d.name.toLowerCase().includes(term) || d.icd10.toLowerCase().startsWith(term)).slice(0, 12).map((d) => [d.icd10, d.name]);
}

/** Drug names with strength and form, e.g. "Amlodipine (Oral Pill) 5 mg Tab". */
export async function searchDrugs(q: string): Promise<string[]> {
  const data = await nlm(`/rxterms/v3/search?ef=STRENGTHS_AND_FORMS&maxList=8&terms=${encodeURIComponent(q)}`);
  if (!data || !Array.isArray(data[1])) return [];
  const names = data[1] as string[];
  const strengths = ((data[2] as { STRENGTHS_AND_FORMS?: string[][] } | null)?.STRENGTHS_AND_FORMS ?? []) as string[][];
  return names.flatMap((name, i) => (strengths[i]?.length ? strengths[i].slice(0, 4).map((s) => `${name} ${s.trim()}`) : [name])).slice(0, 20);
}
