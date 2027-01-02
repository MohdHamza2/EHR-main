import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/errors";
import { LARGE_AT_ONCE, LARGE_DICOM_BYTES } from "@/lib/scan-limits";

const mocks = vi.hoisted(() => ({ user: { id: "u1" } as unknown, imageBytes: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ currentUser: async () => mocks.user }));
vi.mock("@/server/imaging", () => ({ imageBytes: mocks.imageBytes }));
import { GET } from "./route";

const get = (signal?: AbortSignal) => GET(new Request("http://localhost:3000/api/imaging/i1", { signal }), { params: Promise.resolve({ id: "i1" }) });
const clip = Buffer.alloc(LARGE_DICOM_BYTES, 7), still = Buffer.from([1, 2, 3]);

beforeEach(() => { mocks.user = { id: "u1" }; mocks.imageBytes.mockReset().mockResolvedValue({ mime: "application/dicom", bytes: still }); });

describe("GET /api/imaging/:id", () => {
  it("serves a stored file to the signed-in person with headers that keep a browser from treating it as a page, and passes on the service's refusal", async () => {
    const r = await get();
    expect([r.status, r.headers.get("content-type"), r.headers.get("x-content-type-options"), r.headers.get("cache-control")]).toEqual([200, "application/dicom", "nosniff", "private, no-store"]);
    expect(Array.from(new Uint8Array(await r.arrayBuffer()))).toEqual([1, 2, 3]);
    expect(mocks.imageBytes).toHaveBeenCalledWith({ id: "u1" }, "i1");
    mocks.imageBytes.mockRejectedValueOnce(new AppError("This record is restricted.", 403));
    expect((await get()).status).toBe(403);
    mocks.user = null;
    expect((await get()).status).toBe(401);
    expect(mocks.imageBytes).toHaveBeenCalledTimes(2);
  });

  it("sends a large file whole, with the same headers", async () => {
    mocks.imageBytes.mockResolvedValue({ mime: "application/dicom", bytes: clip });
    const r = await get();
    expect([r.status, r.headers.get("content-type"), r.headers.get("x-content-type-options")]).toEqual([200, "application/dicom", "nosniff"]);
    expect(Buffer.compare(Buffer.from(await r.arrayBuffer()), clip)).toBe(0);
  });

  it("holds only so many large files on their way out at once: the next reader is told to try again, and is served once one has been taken or given up", async () => {
    mocks.imageBytes.mockResolvedValue({ mime: "application/dicom", bytes: clip });
    const unread = await Promise.all(Array.from({ length: LARGE_AT_ONCE }, () => get()));
    expect(unread.every((r) => r.status === 200)).toBe(true);
    const busy = await get();
    expect(busy.status).toBe(503);
    expect((await busy.json()).error).toContain("Try again in a moment");
    expect(busy.headers.get("retry-after")).toBe("10");
    mocks.imageBytes.mockResolvedValueOnce({ mime: "application/dicom", bytes: still });
    expect((await get()).status).toBe(200); // a small file is not turned away
    await unread[0].arrayBuffer(); // one reader takes its file
    const next = await get();
    expect(next.status).toBe(200);
    expect((await get()).status).toBe(503);
    await unread[1].body!.cancel(); // one reader goes away
    const after = await get();
    expect(after.status).toBe(200);
    for (const r of [...unread.slice(2), next, after]) await r.body!.cancel();
    const last = await get();
    expect(last.status).toBe(200);
    await last.body!.cancel();
  });

  it("gives no place to a reader who left while the file was being read, and takes the place back from one who leaves before reading", async () => {
    mocks.imageBytes.mockResolvedValue({ mime: "application/dicom", bytes: clip });
    const left = new AbortController();
    left.abort();
    for (let n = 0; n < LARGE_AT_ONCE + 1; n++) expect((await get(left.signal)).status).toBe(499); // none of them took a place
    const leaving = Array.from({ length: LARGE_AT_ONCE }, () => new AbortController());
    for (const c of leaving) expect((await get(c.signal)).status).toBe(200); // every place is taken, and nobody reads
    expect((await get()).status).toBe(503);
    leaving.forEach((c) => c.abort()); // the tabs are closed
    const served = await get();
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer()).length).toBe(clip.length);
  });
});
