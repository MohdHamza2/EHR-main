import { beforeEach, describe, expect, it, vi } from "vitest";
import { inTurn, place } from "@/lib/limit";
import { LARGE_AT_ONCE, LARGE_DICOM_BYTES, MAX_UPLOAD_BYTES } from "@/lib/scan-limits";

const mocks = vi.hoisted(() => ({ receiveDicom: vi.fn() }));
const key = "k".repeat(40);
vi.mock("@/lib/env", () => ({ env: () => ({ DICOMWEB_API_KEY: key, INTERFACE_MAX_PER_MINUTE: 1000 }) }));
vi.mock("@/server/imaging", () => ({ receiveDicom: mocks.receiveDicom, DICOM_INTERFACE: { id: "dicom-interface" } }));
import { POST } from "./route";

const part = "--b\r\nContent-Type: application/dicom\r\n\r\nDICM\r\n--b--\r\n";
// Only what the route reads of a request. A real Request would not let a test state the length.
const send = (length: string | null, body: ReadableStream<Uint8Array> = new Blob([part]).stream() as ReadableStream<Uint8Array>) => POST({
  url: "http://localhost:3000/api/dicomweb/studies", body,
  headers: new Headers({ authorization: `Bearer ${key}`, "content-type": 'multipart/related; type="application/dicom"; boundary=b', ...(length === null ? {} : { "content-length": length }) }),
} as unknown as Request);

beforeEach(() => { mocks.receiveDicom.mockReset().mockResolvedValue({ studyInstanceUid: "2.25.1", instances: [] }); });

describe("POST /api/dicomweb/studies", () => {
  it("stores what a keyed sender sends and says where it is, and refuses a request larger than one may be, saying the size", async () => {
    const stored = await send(String(part.length));
    expect(stored.status).toBe(200);
    expect((await stored.json())["00081190"].Value).toEqual(["http://localhost:3000/api/dicomweb/studies/2.25.1"]);
    expect(mocks.receiveDicom).toHaveBeenCalledTimes(1);
    const stated = await send(String(MAX_UPLOAD_BYTES + 1));
    expect(stated.status).toBe(413);
    expect((await stated.json()).error).toContain(`${MAX_UPLOAD_BYTES / 1024 ** 2} MB`);
    const megabyte = new Uint8Array(1024 * 1024);
    let sent = 0;
    const r = await send("100", new ReadableStream<Uint8Array>({ pull(c) { sent++; c.enqueue(megabyte); } })); // it says it is small and is not
    expect(r.status).toBe(413);
    expect(sent).toBeLessThan(MAX_UPLOAD_BYTES / megabyte.length + 40);
    const broken = await send("100", new ReadableStream<Uint8Array>({ pull(c) { c.error(new Error("reset")); } })); // one that breaks off
    expect([broken.status, (await broken.json()).error]).toEqual([400, "The request was cut off before it had all arrived. Nothing was stored."]);
    expect(mocks.receiveDicom).toHaveBeenCalledTimes(1);
  });

  it("files a large request, and one that does not say how large it is, only in its turn; a small one goes ahead", async () => {
    let release!: () => void;
    const held = inTurn("scan-in", () => new Promise<void>((r) => { release = r; }));
    const large = send(String(LARGE_DICOM_BYTES)), unstated = send(null), unclear = send("lots");
    expect((await send(String(LARGE_DICOM_BYTES - 1))).status).toBe(200);
    await new Promise((r) => setTimeout(r, 20)); // long enough for the three to have arrived and been filed, were they not waiting
    expect(mocks.receiveDicom).toHaveBeenCalledTimes(1);
    release();
    await held;
    expect((await Promise.all([large, unstated, unclear])).map((r) => r.status)).toEqual([200, 200, 200]);
    expect(mocks.receiveDicom).toHaveBeenCalledTimes(4);
  });

  it("answers that it is busy when all but one of the places for large uploads are taken: the last is kept for a person at the upload form", async () => {
    const places = Array.from({ length: LARGE_AT_ONCE - 1 }, () => place("scans-arriving", LARGE_AT_ONCE)!);
    const forAPerson = place("scans-arriving", LARGE_AT_ONCE);
    expect(forAPerson).not.toBeNull();
    forAPerson!();
    const busy = await send(null);
    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBe("60");
    expect((await send(String(part.length))).status).toBe(200); // a small one is not turned away
    places[0]();
    expect((await send(null)).status).toBe(200);
    expect((await send(null)).status).toBe(200); // it gave its place back
    places.slice(1).forEach((back) => back());
    expect(mocks.receiveDicom).toHaveBeenCalledTimes(3);
  });
});
