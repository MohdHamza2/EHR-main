#!/usr/bin/env node
// A small bridge for laboratory analysers that can only speak HL7 over a raw TCP socket (MLLP), not HTTPS.
// It accepts MLLP frames (HL7 v2 "Minimal Lower Layer Protocol": 0x0B, message, 0x1C 0x0D), posts each message to
// the application's /api/hl7 with the interface key, and sends the application's acknowledgement back in a frame.
// It stores nothing and decides nothing: authorization, patient matching and filing all happen in the application.
//
//   HL7_API_KEY=... APP_URL=http://localhost:3000 MLLP_PORT=2575 node scripts/mllp-listener.mjs
//   node scripts/mllp-listener.mjs --self-test      (no application needed)
//
// MLLP has no encryption or sign-in of its own. MLLP_HOST defaults to 127.0.0.1; to accept an analyser on the
// network, set MLLP_HOST to this machine's address on a private laboratory network, never a public one.
import http from "node:http";
import net from "node:net";

const VT = 0x0b, FS = 0x1c, CR = 0x0d, MAX = 200_000;
const frame = (text) => Buffer.concat([Buffer.from([VT]), Buffer.from(text, "utf8"), Buffer.from([FS, CR])]);

export function listen({ port, host, appUrl, key }) {
  const server = net.createServer((socket) => {
    let pending = Buffer.alloc(0);
    socket.setTimeout(60_000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("data", async (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      if (pending.length > MAX + 3) return socket.destroy(); // a frame that never ends
      for (;;) {
        const start = pending.indexOf(VT), end = pending.indexOf(Buffer.from([FS, CR]));
        if (start < 0 || end < 0) return;
        const message = pending.subarray(start + 1, end).toString("utf8");
        pending = pending.subarray(end + 2);
        socket.pause(); // one message at a time, in the order sent
        try {
          const res = await fetch(new URL("/api/hl7", appUrl), { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/hl7-v2" }, body: message, signal: AbortSignal.timeout(30_000) });
          const body = await res.text();
          // The application answers results with an HL7 acknowledgement. Anything else (wrong key, interface off) gets no frame, so the analyser retries and its own log shows the failure.
          if (body.startsWith("MSH|")) socket.write(frame(body));
          else console.error(`mllp: application answered ${res.status} without an acknowledgement`);
        } catch (e) {
          console.error("mllp: could not reach the application:", e.name);
        }
        socket.resume();
      }
    });
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}

async function selfTest() {
  const assert = (ok, what) => { if (!ok) { console.error("FAILED:", what); process.exit(1); } console.log("ok:", what); };
  const seen = [];
  const app = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ auth: req.headers.authorization, body });
      if (body.includes("NOACK")) return res.writeHead(401).end("Unauthorized");
      res.writeHead(200, { "Content-Type": "application/hl7-v2" }).end(`MSH|^~\\&|EHR|X|LIS|Y|2026||ACK|1|P|2.5.1\rMSA|AA|${body.split("|")[9]}`);
    });
  });
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  const bridge = await listen({ port: 0, host: "127.0.0.1", appUrl: `http://127.0.0.1:${app.address().port}`, key: "k".repeat(32) });
  const client = net.connect(bridge.address().port, "127.0.0.1");
  const replies = [];
  client.on("data", (d) => replies.push(d));
  const msg = (id) => `MSH|^~\\&|LIS|LAB|EHR|S|2026||ORU^R01|${id}|P|2.5.1\rPID|1||X`;
  const two = Buffer.concat([frame(msg("A1")), frame(msg("A2"))]);
  client.write(two.subarray(0, 20)); // a frame split across packets, then the rest with a second frame
  await new Promise((r) => setTimeout(r, 50));
  client.write(two.subarray(20));
  client.write(frame(msg("NOACK")));
  await new Promise((r) => setTimeout(r, 500));
  const all = Buffer.concat(replies);
  assert(seen.length === 3 && seen[0].body === msg("A1") && seen[1].body === msg("A2"), "each framed message reaches the application whole and in order");
  assert(seen.every((s) => s.auth === `Bearer ${"k".repeat(32)}`), "the interface key is sent with every message");
  assert(all[0] === VT && all[all.length - 2] === FS && all[all.length - 1] === CR, "acknowledgements come back framed");
  assert(all.toString().includes("MSA|AA|A1") && all.toString().includes("MSA|AA|A2"), "each message gets its own acknowledgement");
  assert(all.filter((b) => b === VT).length === 2, "a refused message gets no acknowledgement frame");
  client.destroy(); bridge.close(); app.close();
}

if (process.argv.includes("--self-test")) await selfTest();
else if (process.argv[1]?.endsWith("mllp-listener.mjs")) {
  const key = process.env.HL7_API_KEY ?? "";
  if (key.length < 32) { console.error("Set HL7_API_KEY to the same value the application uses."); process.exit(1); }
  const port = Number(process.env.MLLP_PORT ?? 2575), host = process.env.MLLP_HOST ?? "127.0.0.1", appUrl = process.env.APP_URL ?? "http://localhost:3000";
  await listen({ port, host, appUrl, key });
  console.log(`MLLP listener on ${host}:${port}, forwarding to ${appUrl}/api/hl7`);
}
