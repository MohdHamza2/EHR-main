import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/auth/session", () => ({ currentUser: async () => null }));
import { sameOrigin, sentInPieces } from "./api";

describe("a request that changes something must come from this site's own pages", () => {
  const req = (headers: Record<string, string>) => ({ headers: new Headers(headers) }) as Request;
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
    expect(sameOrigin(req({ origin: "https://clinic.example" }))).toBe(false); // no host to compare with
  });
});

describe("a large file is handed to its reader a piece at a time", () => {
  const bytes = Uint8Array.from({ length: 2.5 * 1024 * 1024 }, (_, i) => i % 251);
  it("gives the reader the whole file, in pieces, and says it is over when the last piece is taken", async () => {
    const done = vi.fn(), reader = sentInPieces(bytes, done).getReader(), got: Uint8Array[] = [];
    const first = await reader.read();
    got.push(first.value!);
    expect(first.value!.length).toBe(1024 * 1024);
    expect(done).not.toHaveBeenCalled(); // the reader has not taken it all yet
    for (let r = await reader.read(); !r.done; r = await reader.read()) got.push(r.value);
    expect(Buffer.compare(Buffer.concat(got), Buffer.from(bytes))).toBe(0);
    expect(done).toHaveBeenCalledTimes(1);
  });
  it("says it is over when the reader goes away", async () => {
    const done = vi.fn(), reader = sentInPieces(bytes, done).getReader();
    await reader.read();
    await reader.cancel();
    expect(done).toHaveBeenCalledTimes(1);
  });
  it("does not wait for a reader for ever: after the time allowed the body ends in an error", async () => {
    vi.useFakeTimers();
    try {
      const done = vi.fn(), reader = sentInPieces(bytes, done, 1000).getReader();
      await reader.read();
      vi.advanceTimersByTime(999);
      expect(done).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(done).toHaveBeenCalledTimes(1);
      await expect(reader.read()).rejects.toThrow("too long");
      // and a file that was read in time is not ended by the clock afterwards
      const quick = vi.fn(), all = sentInPieces(bytes.subarray(0, 10), quick, 1000).getReader();
      await all.read();
      vi.advanceTimersByTime(5000);
      expect(quick).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
