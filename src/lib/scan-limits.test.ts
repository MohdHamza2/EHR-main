import { describe, expect, it } from "vitest";
import { sameOrigin } from "./api";
import { inTurn } from "./limit";
import { keptClips, MAX_DICOM_BYTES, MAX_UPLOAD_BYTES, uploadParts } from "./scan-limits";

describe("the viewer keeps the files of the clips opened last", () => {
  const clips = (...sizes: number[]) => sizes.map((size, n) => ({ id: `c${n}`, size }));
  const ids = (list: { id: string }[]) => list.map((c) => c.id);
  it("keeps them all while they fit together", () => {
    expect(ids(keptClips(clips(40, 40, 20), 100))).toEqual(["c0", "c1", "c2"]); // exactly full still fits
    expect(keptClips([], 100)).toEqual([]);
  });
  it("lets the oldest go first, and only as many as it must", () => {
    expect(ids(keptClips(clips(40, 40, 21), 100))).toEqual(["c1", "c2"]);
    expect(ids(keptClips(clips(10, 90, 60, 30), 100))).toEqual(["c2", "c3"]);
  });
  it("always keeps the newest, also when it alone is larger than the room", () => {
    expect(ids(keptClips(clips(10, 500), 100))).toEqual(["c1"]);
    expect(ids(keptClips(clips(500), 100))).toEqual(["c0"]);
  });
});

describe("an upload is split into requests that fit", () => {
  it("keeps the order, fills each part and starts a new one when the next file would not fit", () => {
    expect(uploadParts([], 10)).toEqual([]);
    expect(uploadParts([3, 3, 3], 10)).toEqual([[0, 1, 2]]);
    expect(uploadParts([4, 6, 1], 10)).toEqual([[0, 1], [2]]); // exactly full is full, not over
    expect(uploadParts([6, 6, 6], 10)).toEqual([[0], [1], [2]]);
    expect(uploadParts([1, 9, 1, 9], 10)).toEqual([[0, 1], [2, 3]]);
  });
  it("gives a file that is too large a part to itself, so the files around it are not refused with it", () => {
    expect(uploadParts([2, 11, 2], 10)).toEqual([[0], [1], [2]]);
  });
  it("holds a part to the number of files one request may carry", () => {
    expect(uploadParts([1, 1, 1, 1, 1], 10, 2)).toEqual([[0, 1], [2, 3], [4]]);
  });
  it("leaves room in a request for a file of the largest size and the form around it", () => {
    expect(uploadParts([MAX_DICOM_BYTES])).toEqual([[0]]);
    expect(MAX_UPLOAD_BYTES).toBeGreaterThan(MAX_DICOM_BYTES + 1024 * 1024);
  });
});

describe("large files are handled one at a time", () => {
  const later = () => { let go!: () => void; const p = new Promise<void>((r) => { go = r; }); return { p, go }; };
  it("starts the next only when the one before has finished, in the order asked", async () => {
    const a = later(), b = later(), seen: string[] = [];
    const first = inTurn("t1", async () => { seen.push("a starts"); await a.p; seen.push("a ends"); return 1; });
    const second = inTurn("t1", async () => { seen.push("b starts"); await b.p; return 2; });
    const third = inTurn("t1", async () => { seen.push("c starts"); return 3; });
    await Promise.resolve(); await Promise.resolve();
    expect(seen).toEqual(["a starts"]);
    a.go(); await first;
    await Promise.resolve(); await Promise.resolve();
    expect(seen).toEqual(["a starts", "a ends", "b starts"]);
    b.go();
    expect(await Promise.all([first, second, third])).toEqual([1, 2, 3]);
    expect(seen).toEqual(["a starts", "a ends", "b starts", "c starts"]);
  });
  it("lets the next one run after one that failed, and gives the failure to its own caller only", async () => {
    const failed = inTurn("t2", async () => { throw new Error("no"); });
    const next = inTurn("t2", async () => "ran");
    await expect(failed).rejects.toThrow("no");
    expect(await next).toBe("ran");
  });
  it("does not make work of one kind wait for work of another", async () => {
    const a = later(), seen: string[] = [];
    const held = inTurn("t3", async () => { await a.p; });
    await inTurn("t4", async () => { seen.push("other ran"); });
    expect(seen).toEqual(["other ran"]);
    a.go(); await held;
  });
});

describe("a request that changes something must come from this site's own pages", () => {
  const req = (headers: Record<string, string>) => new Request("http://localhost:3000/api/imaging/upload", { method: "POST", headers });
  it("accepts the site's own origin, also behind a reverse proxy that passes the public host on", () => {
    expect(sameOrigin(req({ origin: "http://localhost:3000", host: "localhost:3000" }))).toBe(true);
    expect(sameOrigin(req({ origin: "https://clinic.example", host: "127.0.0.1:3000", "x-forwarded-host": "clinic.example" }))).toBe(true);
    expect(sameOrigin(req({ origin: "https://clinic.example", host: "127.0.0.1:3000", "x-forwarded-host": "clinic.example, inner" }))).toBe(true);
  });
  it("refuses another site, a missing origin and an origin that is not an address", () => {
    expect(sameOrigin(req({ origin: "https://elsewhere.example", host: "localhost:3000" }))).toBe(false);
    expect(sameOrigin(req({ origin: "http://localhost:3001", host: "localhost:3000" }))).toBe(false); // another port is another origin
    expect(sameOrigin(req({ host: "localhost:3000" }))).toBe(false);
    expect(sameOrigin(req({ origin: "null", host: "localhost:3000" }))).toBe(false);
    expect(sameOrigin(req({ origin: "https://clinic.example.evil.example", host: "clinic.example" }))).toBe(false);
  });
});
