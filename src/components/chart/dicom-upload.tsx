"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Feedback } from "@/components/action-form";
import { Button } from "@/components/ui/button";
import type { ActionState } from "@/lib/action";
import { sendInParts } from "@/lib/scan-limits";

/**
 * The form that uploads the DICOM files of one study. The files go to their own route, not through a server action,
 * because a clip can be larger than any form in the app may be. A selection too large for one request is sent in parts,
 * one after another (see sendInParts).
 */
export function DicomUpload({ patientId, children }: { patientId: string; children: React.ReactNode }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [state, setState] = useState<ActionState>({});
  const [busy, setBusy] = useState("");

  const send = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    const files = data.getAll("files").filter((f): f is File => typeof f !== "string" && f.size > 0);
    setState({});
    try {
      const { refresh, ...result } = await sendInParts(files, async (part, after) => {
        const body = new FormData();
        body.set("patientId", patientId);
        if (data.get("confirmed")) body.set("confirmed", "on");
        if (after) body.set("after", after);
        for (const i of part) body.append("files", files[i]);
        const res = await fetch("/api/imaging/upload", { method: "POST", body });
        return { status: res.status, answer: await res.json().catch(() => null) };
      }, (n, of) => setBusy(of > 1 ? `Sending part ${n} of ${of}…` : "Sending…"));
      if (result.ok) form.current?.reset();
      setState(result);
      if (refresh) router.refresh(); // what was filed is shown, also when a later part was refused
    } finally {
      setBusy("");
    }
  };

  return (
    <form ref={form} onSubmit={send} method="post" className="space-y-3">
      {children}
      <Feedback state={state} />
      <Button type="submit" disabled={!!busy} variant="outline">{busy || "Upload DICOM study"}</Button>
      <span className="sr-only" aria-live="polite">{busy}</span>{/* a disabled button's label is not read out; a large file can take minutes */}
    </form>
  );
}
