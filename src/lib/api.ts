import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { currentUser, type Actor } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";

const failure = (e: unknown) => {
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
