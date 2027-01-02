"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Feedback } from "@/components/action-form";
import { Button } from "@/components/ui/button";
import type { ActionState } from "@/lib/action";
import { PART_BYTES, pieceCount, sendFileInPieces, sendInParts, type PartAnswer } from "@/lib/scan-limits";

const answerOf = async (res: Response): Promise<PartAnswer> => ({ status: res.status, answer: await res.json().catch(() => null) });
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * The form that uploads the DICOM files of one study. The files go to their own route, not through a server action,
 * because a clip can be larger than any form in the app may be. A selection too large for one request is sent in parts,
 * one after another (see sendInParts). A file larger than a part is sent in pieces, which the server holds until the
 * last has come. The pieces that arrived are remembered for as long as the file stays chosen, so pressing the button
 * again after a broken connection carries on where it stopped.
 */
export function DicomUpload({ patientId, children }: { patientId: string; children: React.ReactNode }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [state, setState] = useState<ActionState>({});
  const [busy, setBusy] = useState("");
  const pieces = useRef(new Map<File, { upload: string; sent: Set<number>; asked?: boolean }>()); // kept until the upload succeeds or the chart is left
  const progress = () => window.dispatchEvent(new Event("sanativa:activity")); // each sending, a repeat included, counts as use of the page; IdleLogout allows that for two hours after the last key or touch

  const send = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    const files = data.getAll("files").filter((f): f is File => typeof f !== "string" && f.size > 0);
    setState({});
    try {
      let where = "";
      const { refresh, ...result } = await sendInParts(files, async (part, after) => {
        const body = new FormData();
        body.set("patientId", patientId);
        if (data.get("confirmed")) body.set("confirmed", "on");
        if (after) body.set("after", after);
        const big = part.length === 1 && files[part[0]].size > PART_BYTES ? files[part[0]] : null;
        if (!big) {
          for (const i of part) body.append("files", files[i]);
          return answerOf(await fetch("/api/imaging/upload", { method: "POST", body, signal: AbortSignal.timeout(600_000) })); // a connection gone quiet is given up; twice a piece's time, since a part is twice the size and is checked and filed before the answer comes
        }
        const held = pieces.current.get(big) ?? { upload: newId(), sent: new Set<number>() }, of = pieceCount(big.size);
        pieces.current.set(big, held);
        body.set("pieces", held.upload);
        body.set("of", String(of));
        body.set("size", String(big.size));
        return sendFileInPieces(big.size, held.sent,
          // a connection that has gone quiet is given up after the five minutes the server itself allows a request
          async (index, from, to) => answerOf(await fetch(`/api/imaging/upload/piece?patient=${patientId}&upload=${held.upload}&index=${index}&of=${of}&size=${big.size}`, { method: "POST", body: big.slice(from, to), signal: AbortSignal.timeout(300_000) })),
          async () => { setBusy("All of it has arrived. Checking and filing…"); return answerOf(await fetch("/api/imaging/upload", { method: "POST", body })); },
          (n, total, again) => { progress(); setBusy(`${again ? "Did not go through. Trying" : "Sending"} ${where ? `${where}, ` : ""}piece ${n} of ${total}${again ? " again" : ""}…`); },
          undefined, held);
      }, (n, of, again) => {
        progress();
        where = of > 1 ? `part ${n} of ${of}` : "";
        setBusy(again ? `Did not go through. Sending ${where || "it"} again…` : where ? `Sending ${where}…` : "Sending…");
      });
      if (result.ok) { form.current?.reset(); pieces.current.clear(); }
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
