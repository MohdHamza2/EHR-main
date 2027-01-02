"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Feedback } from "@/components/action-form";
import { Button } from "@/components/ui/button";
import type { ActionState } from "@/lib/action";
import { MAX_DICOM_BYTES, uploadParts } from "@/lib/scan-limits";

const mb = (bytes: number) => `${Math.ceil(bytes / 1024 ** 2)} MB`;

/**
 * The form that uploads the DICOM files of one study. The files go to their own route, not through a server action,
 * because a clip can be larger than any form in the app may be. A selection too large for one request is sent in parts,
 * one after another; each part is checked and filed on its own, and the server is told which study the parts before it
 * belonged to, so a file of another study among them is still refused.
 */
export function DicomUpload({ patientId, children }: { patientId: string; children: React.ReactNode }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [state, setState] = useState<ActionState>({});
  const [busy, setBusy] = useState("");

  const send = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const files = data.getAll("files").filter((f): f is File => typeof f !== "string" && f.size > 0);
    if (!files.length) return setState({ error: "Choose the DICOM files of one study." });
    const big = files.find((f) => f.size > MAX_DICOM_BYTES);
    if (big) return setState({ error: `${big.name} is ${mb(big.size)}, and a DICOM file may be ${mb(MAX_DICOM_BYTES)} at most. Nothing was sent. Export the clip in shorter parts and upload those.` });
    const parts = uploadParts(files.map((f) => f.size));
    let stored = 0, skipped = 0, study = "", sent = 0;
    const kept = () => `${stored} image${stored === 1 ? "" : "s"} stored${skipped ? `, ${skipped} already on file` : ""}.`;
    // when an earlier part was filed, a refusal says so: those images are on the record
    const stopped = (why: string) => setState({ error: sent ? `Part ${sent + 1} of ${parts.length}: ${why} The ${sent === 1 ? "part" : `${sent} parts`} before it ${sent === 1 ? "was" : "were"} kept: ${kept()}` : why });
    setState({});
    try {
      for (const part of parts) {
        setBusy(parts.length > 1 ? `Sending part ${sent + 1} of ${parts.length}…` : "Saving…");
        const body = new FormData();
        body.set("patientId", patientId);
        if (data.get("confirmed")) body.set("confirmed", "on");
        if (study) body.set("after", study);
        for (const i of part) body.append("files", files[i]);
        const res = await fetch("/api/imaging/upload", { method: "POST", body });
        const answer = (await res.json().catch(() => null)) as { error?: string; stored?: number; skipped?: number; study?: string } | null;
        if (!res.ok || typeof answer?.stored !== "number") return stopped(answer?.error ?? (res.status === 413 ? "An upload of this size was refused on its way to the server. Ask the administrator what size the network in front of the server allows." : "The upload did not go through. Try again."));
        stored += answer.stored;
        skipped += answer.skipped ?? 0;
        study = answer.study ?? study;
        sent++;
      }
      form.current?.reset();
      setState({ ok: true, message: kept() });
    } catch {
      stopped("The upload did not reach the server. Check the connection and try again.");
    } finally {
      setBusy("");
      router.refresh(); // what was filed is shown, also after a part was refused
    }
  };

  return (
    <form ref={form} onSubmit={send} method="post" className="space-y-3">
      {children}
      <Feedback state={state} />
      <Button type="submit" disabled={!!busy} variant="outline">{busy || "Upload DICOM study"}</Button>
    </form>
  );
}
