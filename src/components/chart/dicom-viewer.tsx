"use client";

import { useEffect, useRef, useState } from "react";
import { CT_WINDOWS, defaultWindow, readDicom, windowImage, type DicomMeta, type Pixels } from "@/lib/dicom";

type Slice = { meta: DicomMeta; pixels: Pixels };
/** A file as loaded: its first picture and, for a clip, the file itself, so that a later frame can be unpacked when it is shown. */
type Loaded = { first: Slice; bytes?: Uint8Array };
type Win = { center: number; width: number };
/** The pace of Play when the file states no speed. The screen says that this is not the recorded speed. */
const UNSTATED_FRAME_MS = 100;
const button = "rounded border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50";

/**
 * Shows the images of one DICOM study from their original values: scroll through the series, step through or play the
 * frames of a clip, change the window (which range of values is spread from black to white), invert and enlarge.
 * Nothing is sent anywhere: the files are read from this clinic's server and drawn in the browser.
 */
export function DicomViewer({ imageIds, label, ct }: { imageIds: string[]; label: string; ct: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const cache = useRef(new Map<string, Promise<Loaded>>());
  // One later frame of a clip is kept unpacked at a time: a hundred colour frames would otherwise hold a hundred megabytes
  const held = useRef<{ key: string; slice: Slice } | null>(null);
  const due = useRef(0); // while playing: when the frame now on screen was due
  const drag = useRef<{ x: number; y: number; win: Win } | null>(null);
  const [index, setIndex] = useState(0);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [slow, setSlow] = useState(false);
  const [chosen, setChosen] = useState<Win | null>(null); // null: use the window stored in the file
  const [invert, setInvert] = useState(false);
  const [large, setLarge] = useState(false);
  const [shown, setShown] = useState<{ meta: DicomMeta; win: Win } | null>(null);
  const [error, setError] = useState<string>();
  const id = imageIds[index];
  const go = (to: number) => { setIndex(to); setFrame(0); setPlaying(false); setSlow(false); };

  useEffect(() => {
    let current = true, timer: ReturnType<typeof setTimeout> | undefined;
    const load = (imageId: string) => {
      if (!cache.current.has(imageId)) {
        cache.current.set(imageId, fetch(`/api/imaging/${imageId}`).then(async (r) => {
          // 409: the stored file does not carry the fingerprint of what was filed, and the server says so in words
          if (!r.ok) throw new Error(r.status === 401 ? "You have been signed out. Sign in again to see this image." : r.status === 409 ? ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "The image could not be loaded." : "The image could not be loaded.");
          const bytes = new Uint8Array(await r.arrayBuffer()), first = readDicom(bytes);
          return first.meta.frames > 1 ? { first, bytes } : { first };
        }));
      }
      return cache.current.get(imageId)!;
    };
    load(id).then((l) => {
      if (!current || !canvas.current) return;
      const frames = l.first.meta.frames, at = Math.min(frame, frames - 1), key = `${id}:${at}`;
      if (at > 0 && held.current?.key !== key) held.current = { key, slice: readDicom(l.bytes!, at) };
      const s = at > 0 ? held.current!.slice : l.first;
      // A colour image is drawn as stored: it has no window. A greyscale one goes through the window first. A clip with
      // no window of its own keeps the one worked out from its first frame, so its brightness does not jump between frames.
      const n = s.meta.rows * s.meta.columns, win = s.meta.colour ? { center: 128, width: 256 } : chosen ?? defaultWindow(l.first.pixels, l.first.meta);
      const from = s.meta.colour ? s.pixels : windowImage(s.pixels, s.meta, win.center, win.width, invert), step = s.meta.colour ? 3 : 1, flip = s.meta.colour && invert;
      const rgba = new Uint8ClampedArray(n * 4);
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < 3; c++) { const v = from[i * step + (step === 3 ? c : 0)]; rgba[i * 4 + c] = flip ? 255 - v : v; }
        rgba[i * 4 + 3] = 255;
      }
      canvas.current.width = s.meta.columns;
      canvas.current.height = s.meta.rows;
      canvas.current.getContext("2d")!.putImageData(new ImageData(rgba, s.meta.columns, s.meta.rows), 0, 0);
      setShown({ meta: s.meta, win });
      setError(undefined);
      if (playing && frames > 1) {
        const pace = s.meta.frameTime ?? UNSTATED_FRAME_MS, now = performance.now();
        // More than a whole frame late: this computer cannot keep the recorded speed, and the screen says so
        if (now - due.current > pace) { due.current = now; setSlow(true); }
        const next = due.current + pace;
        timer = setTimeout(() => { due.current = next; setFrame((at + 1) % frames); }, Math.max(0, next - now));
      }
      if (imageIds[index + 1]) void load(imageIds[index + 1]).catch(() => {}); // the next image is ready before it is asked for
    }).catch((e: Error) => {
      cache.current.delete(id);
      if (!current) return;
      // the picture of another image must not stay on screen under this image's number
      const c = canvas.current;
      c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
      setShown(null);
      setPlaying(false);
      setError(e.message);
    });
    return () => { current = false; clearTimeout(timer); };
  }, [id, index, imageIds, frame, playing, chosen, invert]);

  const win = shown?.win, m = shown?.meta, colour = !!m?.colour, frames = m?.frames ?? 1;
  const set = (patch: Partial<Win>) => win && !colour && setChosen({ center: Math.round(patch.center ?? win.center), width: Math.max(1, Math.round(patch.width ?? win.width)) });
  return (
    <div className="space-y-2">
      <div className="overflow-auto rounded border bg-black">
        <canvas
          ref={canvas} role="img" aria-label={`${label}, image ${index + 1} of ${imageIds.length}${frames > 1 ? `, frame ${frame + 1} of ${frames}` : ""}`} className="mx-auto block touch-none select-none"
          style={{ width: large ? "min(100%, 1024px)" : "min(100%, 512px)", imageRendering: "pixelated", cursor: colour ? "default" : "crosshair" }}
          onPointerDown={(e) => { if (win && !colour) { drag.current = { x: e.clientX, y: e.clientY, win }; e.currentTarget.setPointerCapture(e.pointerId); } }}
          onPointerMove={(e) => { const d = drag.current; if (d) set({ width: d.win.width + (e.clientX - d.x) * Math.max(1, d.win.width / 200), center: d.win.center + (e.clientY - d.y) * Math.max(1, d.win.width / 200) }); }}
          onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
        />
      </div>
      {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      {m?.lossy && <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"><strong>Lossy compression.</strong> This image was stored with lossy compression, so fine detail may differ from what was acquired. It cannot be restored here.</p>}
      {slow && <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"><strong>Playing slower than recorded.</strong> This computer cannot draw the frames as fast as they were recorded. Do not judge timing from this clip here.</p>}
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2 text-sm">
        {imageIds.length > 1 && (
          <div className="flex items-end gap-2">
            <button type="button" className={button} disabled={index === 0} onClick={() => go(index - 1)}>Previous</button>
            <label className="text-xs">Image {index + 1} of {imageIds.length}
              <input type="range" min={1} max={imageIds.length} value={index + 1} onChange={(e) => go(Number(e.target.value) - 1)} className="block w-44" />
            </label>
            <button type="button" className={button} disabled={index === imageIds.length - 1} onClick={() => go(index + 1)}>Next</button>
          </div>
        )}
        {frames > 1 && (
          <div className="flex items-end gap-2">
            <button type="button" className={button} onClick={() => { if (!playing) { due.current = performance.now(); setSlow(false); } setPlaying(!playing); }}>{playing ? "Pause" : "Play"}</button>
            <label className="text-xs">Frame {frame + 1} of {frames}
              <input type="range" min={1} max={frames} value={frame + 1} onChange={(e) => { setPlaying(false); setFrame(Number(e.target.value) - 1); }} className="block w-44" />
            </label>
          </div>
        )}
        {!colour && m && <><label className="text-xs">Level<input type="number" value={win ? Math.round(win.center) : ""} onChange={(e) => set({ center: Number(e.target.value) })} className="field block w-24 py-1" /></label>
        <label className="text-xs">Width<input type="number" min={1} value={win ? Math.round(win.width) : ""} onChange={(e) => set({ width: Number(e.target.value) })} className="field block w-24 py-1" /></label></>}
        <div className="flex flex-wrap gap-1">
          {ct && !colour && CT_WINDOWS.map((w) => <button key={w.name} type="button" className={button} aria-pressed={chosen?.center === w.center && chosen?.width === w.width} onClick={() => setChosen({ center: w.center, width: w.width })}>{w.name}</button>)}
          {!colour && <button type="button" className={button} disabled={!chosen} onClick={() => setChosen(null)}>Window from file</button>}
          <button type="button" className={button} aria-pressed={invert} onClick={() => setInvert(!invert)}>Invert</button>
          <button type="button" className={button} aria-pressed={large} onClick={() => setLarge(!large)}>{large ? "Smaller" : "Larger"}</button>
        </div>
      </div>
      <p className="hint">
        {m ? `${m.columns} × ${m.rows} pixels${m.pixelSpacing ? `, ${m.pixelSpacing[0]} mm per pixel` : ""}${m.sliceThickness ? `, ${m.sliceThickness} mm slices` : ""}. ` : error ? "" : "Loading the image… "}
        {frames > 1 && (m?.frameTime ? `A clip of ${frames} frames: Play shows them at the speed stored in the file (${Math.round(10000 / m.frameTime) / 10} a second). ` : `A clip of ${frames} frames. The file does not state its speed: Play shows 10 a second, which is not the recorded speed. `)}
        {!m ? "" : colour ? "A colour image is shown as stored: window and level do not apply. " : `Drag on the image to change the window: sideways for width, up and down for level${ct ? " (Hounsfield units)" : ""}. `}Shown from the original DICOM values, but this screen is not a certified diagnostic display: report from the diagnostic workstation where there is one.
      </p>
    </div>
  );
}
