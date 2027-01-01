"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** One filed picture. If the server refuses it (the stored file is no longer the one that was filed), its reason is shown in the picture's place. */
export function StoredPicture({ id, alt }: { id: string; alt: string }) {
  const [refused, setRefused] = useState<string>();
  const img = useRef<HTMLImageElement>(null), asked = useRef(false);
  // The picture itself cannot say why it did not load: the address is asked once more for the reason
  const why = useCallback(() => {
    if (asked.current) return; // once: each request is written to the audit trail
    asked.current = true;
    fetch(`/api/imaging/${id}`)
      .then(async (r) => setRefused(r.ok ? "This picture could not be shown." : ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "This picture could not be loaded."))
      .catch(() => setRefused("This picture could not be loaded."));
  }, [id]);
  // A picture that failed before this page became interactive raised its error with nobody listening
  useEffect(() => { if (img.current?.complete && img.current.naturalWidth === 0) why(); }, [why]);
  if (refused) return <p role="alert" className="max-w-xs rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">{alt}: {refused}</p>;
  return (
    <a href={`/api/imaging/${id}`} target="_blank" rel="noreferrer" className="block rounded border bg-black">
      {/* eslint-disable-next-line @next/next/no-img-element -- patient images are served by an authorized, audited route, not the public image pipeline */}
      <img ref={img} src={`/api/imaging/${id}`} alt={alt} className="max-h-80 w-auto" onError={why} />
    </a>
  );
}
