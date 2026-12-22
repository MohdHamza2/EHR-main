"use client";

import { useState } from "react";

/** ICD-10 search (NLM Clinical Tables through our server). Picking a result fills the two fields. */
export function ProblemPicker() {
  const [results, setResults] = useState<[string, string][]>([]);
  const [picked, setPicked] = useState({ code: "", display: "" });

  async function search(q: string) {
    if (q.trim().length < 3) return setResults([]);
    const res = await fetch(`/api/terminology/icd10?q=${encodeURIComponent(q.trim())}`).catch(() => null);
    if (res?.ok) setResults(await res.json());
  }

  return (
    <div className="space-y-2">
      <div>
        <label className="label" htmlFor="icd-search">Find a diagnosis</label>
        <input id="icd-search" type="search" className="field" placeholder="Type a condition or an ICD-10 code" autoComplete="off" onChange={(e) => search(e.target.value)} />
      </div>
      {results.length > 0 && (
        <ul className="max-h-44 overflow-auto rounded-md border bg-white text-sm">
          {results.map(([code, display]) => (
            <li key={code}>
              <button type="button" className="w-full px-3 py-1.5 text-left hover:bg-accent" onClick={() => { setPicked({ code, display }); setResults([]); }}>
                <span className="mr-2 font-medium tabular-nums">{code}</span>{display}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-2 sm:grid-cols-[8rem_1fr]">
        <div><label className="label" htmlFor="code">ICD-10 code</label><input id="code" name="code" required className="field" value={picked.code} onChange={(e) => setPicked({ ...picked, code: e.target.value })} /></div>
        <div><label className="label" htmlFor="display">Problem</label><input id="display" name="display" required className="field" value={picked.display} onChange={(e) => setPicked({ ...picked, display: e.target.value })} /></div>
      </div>
    </div>
  );
}
