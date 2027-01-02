import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/errors";
import { place } from "@/lib/limit";
import { PIECE_BYTES } from "@/lib/scan-limits";

const mocks = vi.hoisted(() => ({ user: null as Record<string, unknown> | null, receivePiece: vi.fn() }));
vi.mock("@/lib/auth/session", async () => {
  const { hasPermission } = await import("@/lib/auth/roles");
  return { currentUser: async () => mocks.user, can: (a: { role: never; mustChangePassword?: boolean; mustEnrolTwoFactor?: boolean }, p: never) => !a.mustChangePassword && !a.mustEnrolTwoFactor && hasPermission(a.role, p) };
});
vi.mock("@/server/imaging", () => ({ receivePiece: mocks.receivePiece }));
import { POST } from "./route";

const nurse = { id: "u1", name: "Nurse", role: "NURSE" };
const where = "http://localhost:3000/api/imaging/upload/piece?patient=p1&upload=0123456789abcdef01234567&index=2&of=3&size=9961472";
const piece = Uint8Array.from({ length: 1000 }, (_, i) => i % 256);
// Only what the route reads of a request: its address, its headers and its body
const send = (over: Record<string, string> = {}, body: ReadableStream<Uint8Array> | null = new Blob([piece]).stream() as ReadableStream<Uint8Array>, url = where) =>
  ({ url, headers: new Headers({ origin: "http://localhost:3000", host: "localhost:3000", "content-length": String(piece.length), ...over }), body }) as unknown as Request;
const said = async (r: Response) => ({ status: r.status, ...(await r.json() as { error?: string }) });

beforeEach(() => { mocks.user = nurse; mocks.receivePiece.mockReset().mockResolvedValue({ index: 2 }); });

describe("POST /api/imaging/upload/piece", () => {
  it("takes in only a few of one person's pieces at once, without reading the next, and gives the place back whatever the answer", async () => {
    const places = Array.from({ length: 8 }, () => place("scan-piece:u1", 8)!);
    const req = send();
    expect(await said(await POST(req))).toMatchObject({ status: 503, error: expect.stringContaining("Too many pieces") });
    expect([req.body!.locked, mocks.receivePiece.mock.calls.length]).toEqual([false, 0]);
    mocks.user = { ...nurse, id: "u2" };
    expect((await POST(send())).status).toBe(200); // a colleague's piece is not held up
    mocks.user = nurse;
    places[0](); // one place is free: each answer must give it back for the next piece to be taken in
    expect((await POST(send({ "content-length": String(PIECE_BYTES + 1) }))).status).toBe(413);
    expect((await POST(send({}, new ReadableStream<Uint8Array>({ pull(c) { c.error(new Error("reset")); } })))).status).toBe(408);
    mocks.receivePiece.mockRejectedValueOnce(new AppError("Patient not found.", 404));
    expect((await POST(send())).status).toBe(404);
    expect((await POST(send())).status).toBe(200); // the place came back after a refusal too
    places.slice(1).forEach((back) => back());
  });

  it("hands the piece to the service as the signed-in person, with what the address says of it", async () => {
    const r = await POST(send());
    expect([r.status, r.headers.get("cache-control"), await r.json()]).toEqual([200, "no-store", { held: true }]);
    const [actor, patientId, about, bytes] = mocks.receivePiece.mock.calls[0];
    expect([actor, patientId, about]).toEqual([nurse, "p1", { upload: "0123456789abcdef01234567", index: "2", of: "3", size: "9961472" }]);
    expect(Buffer.compare(Buffer.from(bytes), Buffer.from(piece))).toBe(0);
    await POST(send({}, undefined, "http://localhost:3000/api/imaging/upload/piece")); // an address that says nothing: the service refuses what it is handed
    expect(mocks.receivePiece.mock.calls[1].slice(1, 3)).toEqual(["", { upload: null, index: null, of: null, size: null }]);
  });

  it("answers someone who is not signed in, a role that may not file images, an account not yet set up and another site without reading the piece", async () => {
    const unread = async (status: number) => { const req = send(); expect((await POST(req)).status).toBe(status); expect(req.body!.locked).toBe(false); };
    mocks.user = null;
    await unread(401);
    for (const who of [{ ...nurse, role: "PATIENT" }, { ...nurse, role: "FRONT_DESK" }, { ...nurse, role: "LAB_TECH" }, { ...nurse, mustChangePassword: true }, { ...nurse, mustEnrolTwoFactor: true }]) { mocks.user = who; await unread(403); }
    mocks.user = nurse;
    for (const origin of ["https://elsewhere.example", ""]) { const req = send({ origin }); expect(await said(await POST(req))).toMatchObject({ status: 403, error: expect.stringContaining("this site's own page") }); expect(req.body!.locked).toBe(false); }
    expect(mocks.receivePiece).not.toHaveBeenCalled();
    mocks.user = { ...nurse, role: "PHYSICIAN" };
    expect((await POST(send())).status).toBe(200);
  });

  it("refuses a piece larger than a piece may be, before and while reading it, and one that breaks off", async () => {
    const stated = send({ "content-length": String(PIECE_BYTES + 1) });
    expect(await said(await POST(stated))).toMatchObject({ status: 413, error: expect.stringContaining("4 MB") });
    expect(stated.body!.locked).toBe(false);
    let pulled = 0;
    const megabyte = new Uint8Array(1024 * 1024), endless = new ReadableStream<Uint8Array>({ pull(c) { pulled++; c.enqueue(megabyte); } });
    expect((await POST(send({ "content-length": "100" }, endless))).status).toBe(413); // it says it is small and is not
    expect(pulled).toBeLessThan(40);
    const broken = new ReadableStream<Uint8Array>({ pull(c) { c.error(new Error("reset")); } });
    expect(await said(await POST(send({}, broken)))).toMatchObject({ status: 408, error: expect.stringContaining("cut off") }); // 408: the form sends it again
    expect((await POST(send({ "content-length": String(PIECE_BYTES) }))).status).toBe(200); // the limit itself is allowed
    expect(mocks.receivePiece).toHaveBeenCalledTimes(1);
  });

  it("passes on the service's own refusal, but not the text of an unexpected failure", async () => {
    mocks.receivePiece.mockRejectedValueOnce(new AppError("This piece is not the size its place in the file says.", 400));
    expect(await said(await POST(send()))).toEqual({ status: 400, error: "This piece is not the size its place in the file says." });
    mocks.receivePiece.mockRejectedValueOnce(new Error("relation Patient: name=Asha"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await said(await POST(send()))).toEqual({ status: 500, error: "Server error" });
    log.mockRestore();
  });
});
