// POST /api/hl7: where an outside laboratory system delivers result messages (ORU^R01), one message per request.
// Off unless HL7_API_KEY is set. The caller sends "Authorization: Bearer <key>" and gets an HL7 acknowledgement back.
import { createHash, timingSafeEqual } from "node:crypto";
import { ZodError } from "zod";
import { BRAND } from "@/lib/brand";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { buildAck, hl7Segments } from "@/lib/hl7";
import { HL7_INTERFACE, importHl7 } from "@/server/lab";

const MAX_BYTES = 200_000;
const digest = (s: string) => createHash("sha256").update(s).digest();

export async function POST(req: Request) {
  const key = env().HL7_API_KEY;
  if (!key) return new Response(null, { status: 404 });
  const given = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
  if (!timingSafeEqual(digest(given), digest(key))) return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BYTES) return new Response("Message too large", { status: 413 });
  const message = (await req.text()).slice(0, MAX_BYTES + 1);

  const reply = (code: "AA" | "AE" | "AR", text: string, status: number) => {
    const msh = hl7Segments(message)[0] ?? [];
    const body = buildAck({ sender: { app: BRAND.short, facility: BRAND.name }, controlId: `K${Date.now().toString(36)}`, at: new Date(), inResponseTo: msh[0] === "MSH" ? msh[9] ?? "" : "", code, text });
    return new Response(body, { status, headers: { "Content-Type": "application/hl7-v2; charset=utf-8", "Cache-Control": "no-store" } });
  };
  try {
    const r = await importHl7(HL7_INTERFACE, { message });
    return reply("AA", `${r.imported} result${r.imported === 1 ? "" : "s"} imported${r.critical ? `, ${r.critical} critical` : ""}${r.skipped.length ? `, ${r.skipped.length} skipped` : ""}`, 200);
  } catch (e) {
    // A repeat of a message we already hold is acknowledged, so the sender stops retrying; nothing is added twice.
    if (e instanceof AppError && e.status === 409) return reply("AA", e.message, 200);
    if (e instanceof AppError) return reply("AR", e.message, 400);
    if (e instanceof ZodError) return reply("AR", e.issues[0]?.message ?? "Invalid message", 400);
    console.error("hl7 inbound failed:", (e as Error).name, (e as { code?: string }).code ?? "");
    return reply("AE", "The message could not be processed. Send it again later.", 500);
  }
}
