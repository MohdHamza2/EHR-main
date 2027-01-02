import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { currentUser, type Actor } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";

export const failure = (e: unknown) => {
  if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: e.status });
  if (e instanceof ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  console.error("api failed:", (e as Error).name, (e as { code?: string }).code ?? "");
  return NextResponse.json({ error: "Server error" }, { status: 500 });
};

/** A file download built by a service function, for a signed-in user. Never cached: it holds patient data. */
export async function apiFile(fn: (actor: Actor) => Promise<{ body: string | Uint8Array; filename: string }>, contentType: string) {
  const actor = await currentUser();
  if (!actor) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  try {
    const f = await fn(actor);
    return new NextResponse(f.body as BodyInit, { headers: { "Content-Type": contentType, "Content-Disposition": `attachment; filename="${f.filename.replace(/[^\w.-]/g, "_")}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (e) {
    return failure(e);
  }
}

/** Shared wrapper for route handlers: requires a signed-in user and maps errors to status codes. */
export async function api<T>(fn: (actor: Actor) => Promise<T>, headers: Record<string, string> = {}) {
  const actor = await currentUser();
  if (!actor) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  try {
    return NextResponse.json(await fn(actor), { headers });
  } catch (e) {
    return failure(e);
  }
}

/**
 * Whether a request that changes something came from one of this site's own pages: its Origin names the host it was
 * sent to (the public host, when a reverse proxy passes that on). Server actions have this check built in; a route that
 * takes a signed-in user's cookie and a body needs it said. A page of another site cannot leave the header out or set it.
 */
export function sameOrigin(req: Request): boolean {
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0].trim();
  try {
    return !!host && new URL(req.headers.get("origin") ?? "").host === host;
  } catch {
    return false;
  }
}

/**
 * A response body that hands out a copy of `bytes` a megabyte at a time, as its reader takes them, and calls `done`
 * once, when it is over: when the last piece has been handed out, when the reader goes away (it cancels, or `gone`
 * fires), or when the reader has taken nothing for `within` milliseconds, at which the body ends in an error. For a
 * large file that must not stay in memory for as long as a reader cares to wait: when it is over the file is let go,
 * and a piece still waiting to be sent is a megabyte of its own, not a hold on the whole file.
 */
export function sentInPieces(bytes: Uint8Array, done: () => void, within = 60_000, gone?: AbortSignal): ReadableStream<Uint8Array> {
  let left: Uint8Array | null = bytes, at = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const over = () => { clearTimeout(timer); left = null; done(); };
  const stop = (c: ReadableStreamDefaultController<Uint8Array>, why: string) => { if (left) { c.error(new Error(why)); over(); } };
  const wait = (c: ReadableStreamDefaultController<Uint8Array>) => { clearTimeout(timer); timer = setTimeout(() => stop(c, "the reader took too long"), within); };
  return new ReadableStream<Uint8Array>({
    start(c) {
      wait(c);
      if (gone?.aborted) stop(c, "the reader went away");
      else gone?.addEventListener("abort", () => stop(c, "the reader went away"), { once: true });
    },
    pull(c) {
      if (!left) return;
      c.enqueue(new Uint8Array(left.subarray(at, at += 1024 * 1024))); // a copy: a view would keep the whole file
      if (at >= left.length) { c.close(); over(); } else wait(c); // the clock starts again with each piece taken
    },
    cancel() { if (left) over(); },
  });
}

/** The request body, read only up to `max` bytes: null when it is larger. A body with no stated length cannot fill the server's memory. */
export async function readCapped(req: Request, max: number): Promise<Uint8Array | null> {
  if (Number(req.headers.get("content-length") ?? 0) > max) return null;
  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/** True when the request carries "Authorization: Bearer <key>" for a non-empty key. Compared in constant time. */
export function bearerMatches(req: Request, key: string): boolean {
  const given = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
  const digest = (v: string) => createHash("sha256").update(v).digest();
  return key !== "" && timingSafeEqual(digest(given), digest(key));
}
