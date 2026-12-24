// Runs the browser tests against a throwaway database and a production build:
//   node scripts/e2e.mjs [playwright arguments]     (npm run test:e2e)
// It creates the database sanativa_e2e, migrates and seeds it, starts the built app on port 3187 with a stand-in
// speech service, runs Playwright, then stops the server and drops the database. Set E2E_KEEP=1 to keep both.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { PrismaClient } from "@prisma/client";

if (existsSync(".env")) process.loadEnvFile(".env");
const PORT = Number(process.env.E2E_PORT ?? 3187), STT_PORT = PORT + 1, NAME = "sanativa_e2e"; // set E2E_PORT if 3187 is taken
const base = new URL(process.env.DATABASE_URL);
const withDb = (name) => Object.assign(new URL(base), { pathname: `/${name}` }).toString();
const env = {
  ...process.env, PORT: String(PORT), DATABASE_URL: withDb(NAME), NEXTAUTH_URL: `http://localhost:${PORT}`,
  DATA_KEY: process.env.DATA_KEY || randomBytes(32).toString("base64"), HL7_API_KEY: randomBytes(32).toString("hex"), DICOMWEB_API_KEY: randomBytes(32).toString("hex"),
  AI_STT_URL: `http://127.0.0.1:${STT_PORT}/v1`, AI_STT_MODEL: "stand-in-speech-model", REQUIRE_STAFF_2FA: "false", ABDM_MODE: "mock",
  E2E_BASE_URL: `http://localhost:${PORT}`,
};
// Commands are fixed strings, never built from input. The demo seed refuses to run in production mode, so only the server gets NODE_ENV=production.
const run = (command) => {
  if (spawnSync(command, { env, stdio: ["ignore", "ignore", "inherit"], shell: true }).status !== 0) throw new Error(`${command} failed`);
};
const admin = new PrismaClient({ datasourceUrl: withDb("postgres") });
const drop = () => admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${NAME}" WITH (FORCE)`);

// A stand-in for a speech model: it answers every recording with the same sentence, so the test can prove the recording reached it and the text came back.
const speech = createServer((req, res) => {
  req.resume();
  req.on("end", () => res.writeHead(req.url === "/v1/audio/transcriptions" ? 200 : 404, { "Content-Type": "application/json" }).end(JSON.stringify({ text: "Stand-in transcript: the patient reports a dry cough for three days and no fever." })));
}).listen(STT_PORT, "127.0.0.1");

let server, code = 1;
try {
  await drop();
  await admin.$executeRawUnsafe(`CREATE DATABASE "${NAME}"`);
  run("npx prisma migrate deploy");
  run("npx prisma db seed");
  if (!existsSync(".next/BUILD_ID")) run("npm run build");
  server = spawn(`npx next start -p ${PORT}`, { env: { ...env, NODE_ENV: "production" }, stdio: ["ignore", "ignore", "inherit"], shell: true });
  for (let i = 0; ; i++) {
    if ((await fetch(`http://localhost:${PORT}/api/health`).catch(() => null))?.ok) break;
    if (i > 60) throw new Error("The app did not start within a minute.");
    await new Promise((r) => setTimeout(r, 1000));
  }
  // not spawnSync: the stand-in speech service lives in this process and must keep answering while the tests run
  code = await new Promise((done) => spawn("npx playwright test", { env, stdio: "inherit", shell: true }).on("exit", (c) => done(c ?? 1)));
} finally {
  if (!process.env.E2E_KEEP) {
    if (server?.pid && process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
    else if (server?.pid) process.kill(server.pid);
    await new Promise((r) => setTimeout(r, 1500));
    await drop().catch((e) => console.error("Could not drop the test database:", e.message));
  }
  speech.close();
  await admin.$disconnect();
}
process.exit(code);
