"use client";

import { useEffect, useRef, useState } from "react";
import { CT_WINDOWS, defaultWindow, readDicom, windowImage, type DicomMeta, type Pixels } from "@/lib/dicom";

type Slice = { meta: DicomMeta; pixels: Pixels };
type Win = { center: number; width: number };
const button = "rounded border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50";

/**
 * Shows the images of one DICOM study from their original values: scroll through the series, change the window
 * (which range of values is spread from black to white), invert and enlarge. Nothing is sent anywhere: the files
 * are read from this clinic's server and drawn in the browser.
 */
export function DicomViewer({ imageIds, label, ct }: { imageIds: string[]; label: string; ct: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const cache = useRef(new Map<string, Promise<Slice>>());
  const drag = useRef<{ x: number; y: number; win: Win } | null>(null);
  const [index, setIndex] = useState(0);
  const [chosen, setChosen] = useState<Win | null>(null); // null: use the window stored in the file
  const [invert, setInvert] = useState(false);
  const [large, setLarge] = useState(false);
  const [shown, setShown] = useState<{ meta: DicomMeta; win: Win } | null>(null);
  const [error, setError] = useState<string>();
  const id = imageIds[index];

  useEffect(() => {
    let current = true;
    const load = (imageId: string) => {
      if (!cache.current.has(imageId)) {
        cache.current.set(imageId, fetch(`/api/imaging/${imageId}`).then(async (r) => {
          // 409: the stored file does not carry the fingerprint of what was filed, and the server says so in words
          if (!r.ok) throw new Error(r.status === 401 ? "You have been signed out. Sign in again to see this image." : r.status === 409 ? ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "The image could not be loaded." : "The image could not be loaded.");
          return readDicom(new Uint8Array(await r.arrayBuffer()));
        }));
      }
      return cache.current.get(imageId)!;
    };
    load(id).then((s) => {
      if (!current || !canvas.current) return;
      // A colour image is drawn as stored: it has no window. A greyscale one goes through the window first.
      const n = s.meta.rows * s.meta.columns, win = s.meta.colour ? { center: 128, width: 256 } : chosen ?? defaultWindow(s.pixels, s.meta);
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
      if (imageIds[index + 1]) void load(imageIds[index + 1]).catch(() => {}); // the next image is ready before it is asked for
    }).catch((e: Error) => {
      cache.current.delete(id);
      if (!current) return;
      // the picture of another image must not stay on screen under this image's number
      const c = canvas.current;
      c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
      setShown(null);
      setError(e.message);
    });
    return () => { current = false; };
  }, [id, index, imageIds, chosen, invert]);

  const win = shown?.win, m = shown?.meta, colour = !!m?.colour;
  const set = (patch: Partial<Win>) => win && !colour && setChosen({ center: Math.round(patch.center ?? win.center), width: Math.max(1, Math.round(patch.width ?? win.width)) });
  return (
    <div className="space-y-2">
      <div className="overflow-auto rounded border bg-black">
        <canvas
          ref={canvas} role="img" aria-label={`${label}, image ${index + 1} of ${imageIds.length}`} className="mx-auto block touch-none select-none"
          style={{ width: large ? "min(100%, 1024px)" : "min(100%, 512px)", imageRendering: "pixelated", cursor: colour ? "default" : "crosshair" }}
          onPointerDown={(e) => { if (win && !colour) { drag.current = { x: e.clientX, y: e.clientY, win }; e.currentTarget.setPointerCapture(e.pointerId); } }}
          onPointerMove={(e) => { const d = drag.current; if (d) set({ width: d.win.width + (e.clientX - d.x) * Math.max(1, d.win.width / 200), center: d.win.center + (e.clientY - d.y) * Math.max(1, d.win.width / 200) }); }}
          onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
        />
      </div>
      {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      {m?.lossy && <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"><strong>Lossy compression.</strong> This image was stored with lossy compression, so fine detail may differ from what was acquired. It cannot be restored here.</p>}
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2 text-sm">
        {imageIds.length > 1 && (
          <div className="flex items-end gap-2">
            <button type="button" className={button} disabled={index === 0} onClick={() => setIndex(index - 1)}>Previous</button>
            <label className="text-xs">Image {index + 1} of {imageIds.length}
              <input type="range" min={1} max={imageIds.length} value={index + 1} onChange={(e) => setIndex(Number(e.target.value) - 1)} className="block w-44" />
            </label>
            <button type="button" className={button} disabled={index === imageIds.length - 1} onClick={() => setIndex(index + 1)}>Next</button>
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
        {!m ? "" : colour ? "A colour image is shown as stored: window and level do not apply. " : `Drag on the image to change the window: sideways for width, up and down for level${ct ? " (Hounsfield units)" : ""}. `}Shown from the original DICOM values, but this screen is not a certified diagnostic display: report from the diagnostic workstation where there is one.
      </p>
    </div>
  );
}
