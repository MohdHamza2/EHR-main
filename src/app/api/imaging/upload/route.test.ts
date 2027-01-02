import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/errors";
import { inTurn } from "@/lib/limit";
import { LARGE_DICOM_BYTES, MAX_UPLOAD_BYTES } from "@/lib/scan-limits";

const mocks = vi.hoisted(() => ({ user: null as Record<string, unknown> | null, uploadDicom: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ currentUser: async () => mocks.user }));
vi.mock("@/server/imaging", () => ({ uploadDicom: mocks.uploadDicom }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
import { POST } from "./route";

const nurse = { id: "u1", name: "Nurse", role: "NURSE" };
const here = { origin: "http://localhost:3000", host: "localhost:3000" };
// Only what the route reads of a request: its headers and its body. A real Request would set the length itself.
const request = (headers: Record<string, string>, body: ReadableStream<Uint8Array> | null) => ({ headers: new Headers(headers), body }) as unknown as Request;
const form = async (fields: Record<string, string>, files: string[] = ["a.dcm"]) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  for (const name of files) fd.append("files", new File([new Uint8Array([1, 2, 3])], name));
  const packed = new Response(fd), bytes = new Uint8Array(await packed.arrayBuffer());
  return { type: packed.headers.get("content-type")!, bytes, stream: () => new Blob([bytes]).stream() as ReadableStream<Uint8Array> };
};
const good = async (over: Record<string, string> = {}, fields: Record<string, string> = { patientId: "p1" }) => {
  const f = await form(fields);
  return request({ ...here, "content-type": f.type, "content-length": String(f.bytes.length), ...over }, f.stream());
};
const said = async (r: Response) => ({ status: r.status, ...(await r.json() as { error?: string }) });

beforeEach(() => {
  mocks.user = nurse;
  mocks.uploadDicom.mockReset().mockResolvedValue({ id: "s1", stored: 2, skipped: 1, studyInstanceUid: "2.25.1" });
  mocks.revalidatePath.mockReset();
});

describe("POST /api/imaging/upload", () => {
  it("answers someone who is not signed in, or has not finished setting up the account, without reading the upload", async () => {
    mocks.user = null;
    const req = await good();
    expect(await said(await POST(req))).toMatchObject({ status: 401, error: expect.stringContaining("sign in") });
    expect(req.body!.locked).toBe(false);
    for (const held of [{ mustChangePassword: true }, { mustEnrolTwoFactor: true }]) {
      mocks.user = { ...nurse, ...held };
      expect((await POST(await good())).status).toBe(403);
    }
    expect(mocks.uploadDicom).not.toHaveBeenCalled();
  });

  it("refuses an upload that another site's page sent, or that names no origin", async () => {
    for (const over of [{ origin: "https://elsewhere.example" }, { origin: "" }]) {
      const req = await good(over);
      expect(await said(await POST(req))).toMatchObject({ status: 403, error: expect.stringContaining("this site's own page") });
      expect(req.body!.locked).toBe(false);
    }
    const f = await form({ patientId: "p1" });
    expect((await POST(request({ host: "localhost:3000", "content-type": f.type, "content-length": "10" }, f.stream()))).status).toBe(403);
    expect(mocks.uploadDicom).not.toHaveBeenCalled();
  });

  it("refuses an upload that does not say how large it is, and one that says it is too large, before reading it", async () => {
    for (const length of ["", "0", "-5", "12.5", "lots"]) expect((await POST(await good({ "content-length": length }))).status).toBe(411);
    const f = await form({ patientId: "p1" });
    expect((await POST(request({ ...here, "content-type": f.type }, f.stream()))).status).toBe(411);
    expect((await POST(request({ ...here, "content-type": f.type, "content-length": "10" }, null))).status).toBe(411);
    const req = await good({ "content-length": String(MAX_UPLOAD_BYTES + 1) });
    expect(await said(await POST(req))).toMatchObject({ status: 413, error: expect.stringContaining("64 MB") });
    expect(req.body!.locked).toBe(false);
    expect((await POST(await good({ "content-length": String(MAX_UPLOAD_BYTES) }))).status).toBe(200); // the limit itself is allowed
    expect(mocks.uploadDicom).toHaveBeenCalledTimes(1);
  });

  it("stops reading an upload that sends more than it said, and files nothing", async () => {
    let sent = 0;
    const megabyte = new Uint8Array(1024 * 1024);
    const endless = new ReadableStream<Uint8Array>({ pull(c) { sent++; c.enqueue(megabyte); } });
    const r = await POST(request({ ...here, "content-type": "multipart/form-data; boundary=x", "content-length": "1000" }, endless));
    expect(r.status).toBe(413);
    expect(sent).toBeLessThan(MAX_UPLOAD_BYTES / megabyte.length + 40); // it did not go on reading
    expect(mocks.uploadDicom).not.toHaveBeenCalled();
  });

  it("says so when the upload cannot be read as a form", async () => {
    const junk = new Blob([new Uint8Array(200)]).stream() as ReadableStream<Uint8Array>;
    expect(await said(await POST(request({ ...here, "content-type": "multipart/form-data; boundary=x", "content-length": "200" }, junk)))).toMatchObject({ status: 400, error: expect.stringContaining("could not be read") });
    expect(mocks.uploadDicom).not.toHaveBeenCalled();
  });

  it("hands the files to the service as the signed-in person, and answers with what was filed", async () => {
    const r = await POST(await good({}, { patientId: "p1", confirmed: "on", after: "2.25.1" }));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ stored: 2, skipped: 1, study: "2.25.1" });
    const [actor, patientId, fields, files] = mocks.uploadDicom.mock.calls[0];
    expect([actor, patientId, fields]).toEqual([nurse, "p1", { confirmed: "on", after: "2.25.1" }]);
    expect(files.map((f: File) => [f.name, f.size])).toEqual([["a.dcm", 3]]);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/patients/p1", "layout");
    await POST(await good()); // no tick and no earlier part
    expect(mocks.uploadDicom.mock.calls[1][2]).toEqual({ confirmed: null, after: undefined });
  });

  it("refuses a form that names no patient in words, and passes on the service's own refusal, but not the text of an unexpected failure", async () => {
    expect((await POST(await good({}, {}))).status).toBe(400);
    expect(mocks.uploadDicom).not.toHaveBeenCalled();
    mocks.uploadDicom.mockRejectedValueOnce(new AppError("These files carry a different patient number.", 400));
    expect(await said(await POST(await good()))).toEqual({ status: 400, error: "These files carry a different patient number." });
    mocks.uploadDicom.mockRejectedValueOnce(new Error("relation Patient: name=Asha"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await said(await POST(await good()))).toEqual({ status: 500, error: "Server error" });
    log.mockRestore();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("makes a large upload wait its turn before its body is read, and lets a small one through meanwhile", async () => {
    let release!: () => void;
    const held = inTurn("scan-in", () => new Promise<void>((r) => { release = r; }));
    const large = await good({ "content-length": String(LARGE_DICOM_BYTES) });
    const waiting = POST(large);
    expect((await POST(await good({ "content-length": String(LARGE_DICOM_BYTES - 1) }))).status).toBe(200);
    expect(mocks.uploadDicom).toHaveBeenCalledTimes(1);
    expect(large.body!.locked).toBe(false);
    release();
    await held;
    expect((await waiting).status).toBe(200);
    expect(mocks.uploadDicom).toHaveBeenCalledTimes(2);
  });
});
