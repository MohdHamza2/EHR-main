import { beforeEach, describe, expect, it, vi } from "vitest";
import { inTurn } from "@/lib/limit";
import { LARGE_DICOM_BYTES, MAX_UPLOAD_BYTES } from "@/lib/scan-limits";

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
  it("stores what a keyed sender sends, and refuses a request larger than one may be, saying the size", async () => {
    expect((await send(String(part.length))).status).toBe(200);
    expect(mocks.receiveDicom).toHaveBeenCalledTimes(1);
    const stated = await send(String(MAX_UPLOAD_BYTES + 1));
    expect(stated.status).toBe(413);
    expect((await stated.json()).error).toContain(`${MAX_UPLOAD_BYTES / 1024 ** 2} MB`);
    const megabyte = new Uint8Array(1024 * 1024);
    let sent = 0;
    const r = await send("100", new ReadableStream<Uint8Array>({ pull(c) { sent++; c.enqueue(megabyte); } })); // it says it is small and is not
    expect(r.status).toBe(413);
    expect(sent).toBeLessThan(MAX_UPLOAD_BYTES / megabyte.length + 40);
    expect(mocks.receiveDicom).toHaveBeenCalledTimes(1);
  });

  it("makes a large request, and one that does not say how large it is, wait its turn before its body is read; a small one goes ahead", async () => {
    let release!: () => void;
    const held = inTurn("scan-in", () => new Promise<void>((r) => { release = r; }));
    const large = send(String(LARGE_DICOM_BYTES)), unstated = send(null), unclear = send("lots");
    expect((await send(String(LARGE_DICOM_BYTES - 1))).status).toBe(200);
    expect(mocks.receiveDicom).toHaveBeenCalledTimes(1);
    release();
    await held;
    expect((await Promise.all([large, unstated, unclear])).map((r) => r.status)).toEqual([200, 200, 200]);
    expect(mocks.receiveDicom).toHaveBeenCalledTimes(4);
  });
});
