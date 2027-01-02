"use client";

import { useEffect, useRef, useState } from "react";
import { CT_WINDOWS, defaultWindow, openDicom, widerWindow, windowImage, type DicomMeta, type Pixels } from "@/lib/dicom";
import { keptClips } from "@/lib/scan-limits";

type Win = { center: number; width: number };
/**
 * A file as loaded: its header, its first picture, and each later frame when asked for. For a clip that stores no
 * window, `range` gathers the range of the frames shown so far.
 */
type Loaded = { meta: DicomMeta; first: Pixels; frame: (n: number) => Pixels; range?: Win };
/** The pace of Play when the file states no one speed. The screen says that this is not a recorded speed. */
const UNSTATED_FRAME_MS = 100;
/**
 * A clip keeps its whole file in memory (up to 64 MB) so that a later frame can be unpacked. The files kept are counted
 * for the whole page, not for each study on it, since a chart can show thirty studies: the ones on screen and the ones
 * opened last stay, up to this much, and the newest always does.
 */
const KEPT_CLIP_BYTES = 160 * 1024 * 1024;
type KeptClip = { id: string; size: number; owner: object; drop: () => void; onScreen: () => boolean };
let pageClips: KeptClip[] = [];
const button = "rounded border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50";

/**
 * Shows the images of one DICOM study from their original values: scroll through the series, step through or play the
 * frames of a clip, change the window (which range of values is spread from black to white), invert and enlarge.
 * Everything written beside the picture describes the picture that is on screen, not the one that was asked for and
 * is still on its way. Nothing is sent anywhere: the files are read from this clinic's server and drawn in the browser.
 */
export function DicomViewer({ imageIds, label, ct }: { imageIds: string[]; label: string; ct: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const cache = useRef(new Map<string, Promise<Loaded>>());
  const box = useRef<HTMLDivElement>(null);
  const onScreen = useRef(""); // the image whose picture is on screen
  const [seen, setSeen] = useState(false); // nothing is fetched for a study that has not been scrolled to
  const [tries, setTries] = useState(0); // "Try again" after an image could not be loaded
  const gone = useRef<AbortController | null>(null); // stops what is still being fetched when the chart is left
  // One later frame of a clip is kept unpacked at a time: a hundred colour frames would otherwise hold a hundred megabytes
  const held = useRef<{ key: string; pixels: Pixels } | null>(null);
  const due = useRef(0); // while playing: when the frame now on screen was due
  const drawn = useRef(""); // the image and frame last put on screen
  const drag = useRef<{ x: number; y: number; win: Win } | null>(null);
  const [index, setIndex] = useState(0);
  // The frame asked for, and whether it is playing, belong to one image: for any other image they read as its first frame, standing still
  const [clip, setClip] = useState({ id: "", frame: 0, playing: false, slow: false });
  const [chosen, setChosen] = useState<Win | null>(null); // null: use the window stored in the file
  const [invert, setInvert] = useState(false);
  const [large, setLarge] = useState(false);
  const [shown, setShown] = useState<{ id: string; at: number; meta: DicomMeta; win: Win } | null>(null);
  const [error, setError] = useState<string>();
  const id = imageIds[Math.min(index, imageIds.length - 1)];
  const mine = clip.id === id ? clip : { id, frame: 0, playing: false, slow: false };
  const { frame, playing } = mine;
  const change = (patch: Partial<typeof clip>) => setClip({ ...mine, ...patch });
  // Going to an image, also back to one seen before, starts it afresh: first frame, standing still, with no notice or error left from before
  const go = (to: number) => { setIndex(to); setClip({ id: "", frame: 0, playing: false, slow: false }); setError(undefined); };

  // A clip does not go on playing in a tab nobody is looking at: the browser slows its timers there, which is not this computer being slow
  useEffect(() => {
    const hidden = () => { if (document.hidden) setClip((c) => ({ ...c, playing: false })); };
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  }, []);

  useEffect(() => {
    let current = true, timer: ReturnType<typeof setTimeout> | undefined;
    if (!seen) return;
    const files = cache.current;
    const load = (imageId: string) => {
      if (!files.has(imageId)) {
        files.set(imageId, fetch(`/api/imaging/${imageId}`, { signal: gone.current?.signal }).then(async (r) => {
          // 409: the stored file does not carry the fingerprint of what was filed. 503: the server is busy with other large clips. It says so in words.
          if (!r.ok) throw new Error(r.status === 401 ? "You have been signed out. Sign in again to see this image." : r.status === 409 || r.status === 503 ? ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "The image could not be loaded." : "The image could not be loaded.");
          const bytes = new Uint8Array(await r.arrayBuffer()), file = openDicom(bytes), first = file.frame(0);
          if (file.meta.frames === 1) return { meta: file.meta, first, frame: () => first }; // the file itself is let go
          // those not on screen are let go first, oldest first; this one, just fetched, is kept
          const mine: KeptClip = { id: imageId, size: bytes.length, owner: files, drop: () => files.delete(imageId), onScreen: () => onScreen.current === imageId };
          const kept = keptClips([...pageClips.filter((c) => !c.onScreen()), ...pageClips.filter((c) => c.onScreen()), mine], KEPT_CLIP_BYTES);
          for (const c of pageClips) if (!kept.includes(c)) c.drop();
          pageClips = kept;
          return { meta: file.meta, first, frame: file.frame };
        }));
      }
      return files.get(imageId)!;
    };
    load(id).then((l) => {
      if (!current || !canvas.current) return;
      const { meta } = l, at = Math.min(frame, meta.frames - 1), key = `${id}:${at}`;
      if (at > 0 && held.current?.key !== key) held.current = { key, pixels: l.frame(at) };
      const pixels = at > 0 ? held.current!.pixels : l.first;
      // A colour image is drawn as stored: it has no window. A greyscale one goes through the window first. A clip that
      // stores no window is shown in the range of all its frames seen so far: set from one frame alone, a brighter or
      // darker frame would be cut off at white or black.
      const own = meta.colour ? { center: 128, width: 256 } : defaultWindow(pixels, meta);
      const win = meta.colour ? own : chosen ?? (meta.frames > 1 && meta.windowWidth === undefined ? (l.range = widerWindow(l.range, own)) : own);
      const n = meta.rows * meta.columns, from = meta.colour ? pixels : windowImage(pixels, meta, win.center, win.width, invert), step = meta.colour ? 3 : 1, flip = meta.colour && invert;
      const rgba = new Uint8ClampedArray(n * 4);
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < 3; c++) { const v = from[i * step + (step === 3 ? c : 0)]; rgba[i * 4 + c] = flip ? 255 - v : v; }
        rgba[i * 4 + 3] = 255;
      }
      canvas.current.width = meta.columns;
      canvas.current.height = meta.rows;
      canvas.current.getContext("2d")!.putImageData(new ImageData(rgba, meta.columns, meta.rows), 0, 0);
      setShown({ id, at, meta, win });
      onScreen.current = id;
      setError(undefined);
      const fresh = drawn.current !== key; // drawing the frame already on screen again (a new window, invert) is not a late frame
      drawn.current = key;
      if (playing && meta.frames > 1) {
        const pace = meta.frameTime ?? UNSTATED_FRAME_MS, now = performance.now();
        // A new frame more than a whole frame late: this computer cannot keep the speed the file states, and the screen says so
        if (fresh && now - due.current > pace) {
          due.current = now;
          if (meta.frameTime) setClip((c) => (c.id === id ? { ...c, slow: true } : c));
        }
        const next = due.current + pace;
        timer = setTimeout(() => { due.current = next; setClip((c) => (c.id === id && c.playing ? { ...c, frame: (at + 1) % meta.frames } : c)); }, Math.max(0, next - now));
      }
      const after = imageIds[imageIds.indexOf(id) + 1];
      // The next image is ready before it is asked for. Not from a clip: fetching the next file could push a clip that is
      // on screen out of memory. One that could not be fetched is asked for again when it is opened.
      if (after && meta.frames === 1) void load(after).catch(() => { files.delete(after); });
    }).catch((e: Error) => {
      files.delete(id);
      pageClips = pageClips.filter((c) => !(c.owner === files && c.id === id));
      if (!current) return;
      // the picture of another image must not stay on screen under this image's error
      const c = canvas.current;
      c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
      drawn.current = "";
      onScreen.current = "";
      setShown(null);
      setClip((c) => (c.id === id ? { ...c, playing: false } : c));
      setError(e.message);
    });
    return () => { current = false; clearTimeout(timer); };
  }, [seen, tries, id, imageIds, frame, playing, chosen, invert]);

  // A study is fetched when it comes near the screen, and what it kept is let go when it leaves the page
  useEffect(() => {
    const files = cache.current, stop = (gone.current = new AbortController()), io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); } }, { rootMargin: "400px" });
    if (box.current) io.observe(box.current);
    return () => { io.disconnect(); stop.abort(); pageClips = pageClips.filter((c) => c.owner !== files); };
  }, []);

  // What is on screen: the image last drawn, which is the one asked for except while that one is still loading
  const on = shown ? imageIds.indexOf(shown.id) : -1, loading = !!shown && shown.id !== id;
  const win = shown?.win, m = shown?.meta, colour = !!m?.colour, frames = m?.frames ?? 1, at = shown?.at ?? 0;
  const set = (patch: Partial<Win>) => win && !colour && setChosen({ center: Math.round(patch.center ?? win.center), width: Math.max(1, Math.round(patch.width ?? win.width)) });
  const speed = !m?.frameTime ? "" : m.frameTime > 1000 ? `one every ${Math.round(m.frameTime / 100) / 10} seconds` : `${Math.round(10000 / m.frameTime) / 10} a second`;
  return (
    <div ref={box} className="space-y-2">
      <div className="overflow-auto rounded border bg-black">
        <canvas
          ref={canvas} role="img" aria-label={on < 0 ? `${label}, image ${index + 1} of ${imageIds.length}${error ? "" : seen ? ", loading" : ", not loaded yet"}` : `${label}, image ${on + 1} of ${imageIds.length}${frames > 1 ? `, frame ${at + 1} of ${frames}` : ""}`} className="mx-auto block touch-none select-none"
          style={{ width: large ? "min(100%, 1024px)" : "min(100%, 512px)", imageRendering: "pixelated", cursor: colour ? "default" : "crosshair" }}
          onPointerDown={(e) => { if (win && !colour && !loading) { drag.current = { x: e.clientX, y: e.clientY, win }; e.currentTarget.setPointerCapture(e.pointerId); } }}
          onPointerMove={(e) => { const d = drag.current; if (d) set({ width: d.win.width + (e.clientX - d.x) * Math.max(1, d.win.width / 200), center: d.win.center + (e.clientY - d.y) * Math.max(1, d.win.width / 200) }); }}
          onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
        />
      </div>
      {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      {error && <button type="button" className={button} onClick={() => { setError(undefined); setTries((n) => n + 1); }}>Try again</button>}
      {m?.lossy && <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"><strong>Lossy compression.</strong> This image was stored with lossy compression, so fine detail may differ from what was acquired. It cannot be restored here.</p>}
      {mine.slow && !loading && <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"><strong>Playing slower than recorded.</strong> This computer cannot draw the frames as fast as they were recorded. Do not judge timing from this clip here.</p>}
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2 text-sm">
        {imageIds.length > 1 && (
          <div className="flex items-end gap-2">
            <button type="button" className={button} disabled={index === 0} onClick={() => go(index - 1)}>Previous</button>
            <label className="text-xs">{on < 0 || !loading ? `Image ${index + 1} of ${imageIds.length}` : `Image ${on + 1} of ${imageIds.length}, loading image ${index + 1}…`}
              <input type="range" min={1} max={imageIds.length} value={index + 1} onChange={(e) => go(Number(e.target.value) - 1)} className="block w-44" />
            </label>
            <button type="button" className={button} disabled={index >= imageIds.length - 1} onClick={() => go(index + 1)}>Next</button>
          </div>
        )}
        {frames > 1 && (
          <div className="flex items-end gap-2">
            <button type="button" className={button} disabled={loading} onClick={() => { if (!playing) due.current = performance.now(); change({ playing: !playing, slow: false }); }}>{playing ? "Pause" : "Play"}</button>
            <label className="text-xs">Frame {at + 1} of {frames}
              <input type="range" min={1} max={frames} value={at + 1} disabled={loading} onChange={(e) => change({ frame: Number(e.target.value) - 1, playing: false })} className="block w-44" />
            </label>
          </div>
        )}
        {!colour && m && <><label className="text-xs">Level<input type="number" disabled={loading} value={win ? Math.round(win.center) : ""} onChange={(e) => set({ center: Number(e.target.value) })} className="field block w-24 py-1" /></label>
        <label className="text-xs">Width<input type="number" min={1} disabled={loading} value={win ? Math.round(win.width) : ""} onChange={(e) => set({ width: Number(e.target.value) })} className="field block w-24 py-1" /></label></>}
        <div className="flex flex-wrap gap-1">
          {ct && !colour && CT_WINDOWS.map((w) => <button key={w.name} type="button" className={button} disabled={loading} aria-pressed={chosen?.center === w.center && chosen?.width === w.width} onClick={() => setChosen({ center: w.center, width: w.width })}>{w.name}</button>)}
          {!colour && <button type="button" className={button} disabled={!chosen || loading} onClick={() => setChosen(null)}>Window from file</button>}
          <button type="button" className={button} disabled={loading} aria-pressed={invert} onClick={() => setInvert(!invert)}>Invert</button>
          <button type="button" className={button} aria-pressed={large} onClick={() => setLarge(!large)}>{large ? "Smaller" : "Larger"}</button>
        </div>
      </div>
      <p className="hint">
        {m ? `${m.columns} × ${m.rows} pixels${m.pixelSpacing ? `, ${m.pixelSpacing[0]} mm per pixel` : ""}${m.sliceThickness ? `, ${m.sliceThickness} mm slices` : ""}. ` : error ? "" : seen ? "Loading the image… " : "Not loaded yet: it is fetched when you scroll to it. "}
        {frames > 1 && (speed ? `A clip of ${frames} frames: Play shows them at the speed stored in the file (${speed}). ` : `${frames} frames in one file. The file does not state one speed for them: Play shows 10 a second, which is not a recorded speed. `)}
        {frames > 1 && !colour && m?.windowWidth === undefined && !chosen && "The file stores no window: brightness is set from the range of the frames shown so far, so it can change the first time through. "}
        {!m ? "" : colour ? "A colour image is shown as stored: window and level do not apply. " : `Drag on the image to change the window: sideways for width, up and down for level${ct ? " (Hounsfield units)" : ""}. `}Shown from the original DICOM values, but this screen is not a certified diagnostic display: report from the diagnostic workstation where there is one.
      </p>
    </div>
  );
}
