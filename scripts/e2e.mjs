// Runs the browser tests against a throwaway database and a production build:
//   node scripts/e2e.mjs [playwright arguments]     (npm run test:e2e)
// It creates the database sanativa_e2e, migrates and seeds it, starts the built app on port 3187 with a stand-in
// speech service, and a second copy on port 3189 with care-team access on (same database, for the one test of it),
// runs Playwright, then stops the servers and drops the database. Set E2E_KEEP=1 to keep them.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { PrismaClient } from "@prisma/client";

if (existsSync(".env")) process.loadEnvFile(".env");
const PORT = Number(process.env.E2E_PORT ?? 3187), STT_PORT = PORT + 1, TEAM_PORT = PORT + 2, NAME = "sanativa_e2e"; // set E2E_PORT if 3187 is taken
const base = new URL(process.env.DATABASE_URL);
const withDb = (name) => Object.assign(new URL(base), { pathname: `/${name}` }).toString();
const env = {
  ...process.env, PORT: String(PORT), DATABASE_URL: withDb(NAME), NEXTAUTH_URL: `http://localhost:${PORT}`,
  DATA_KEY: process.env.DATA_KEY || randomBytes(32).toString("base64"), HL7_API_KEY: randomBytes(32).toString("hex"), DICOMWEB_API_KEY: randomBytes(32).toString("hex"),
  AI_STT_URL: `http://127.0.0.1:${STT_PORT}/v1`, AI_STT_MODEL: "stand-in-speech-model", REQUIRE_STAFF_2FA: "false", CARE_TEAM_ACCESS: "false", ABDM_MODE: "mock",
  E2E_BASE_URL: `http://localhost:${PORT}`, E2E_TEAM_URL: `http://localhost:${TEAM_PORT}`,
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

let server, teamServer, code = 1;
const up = async (port) => {
  for (let i = 0; ; i++) {
    if ((await fetch(`http://localhost:${port}/api/health`).catch(() => null))?.ok) return;
    if (i > 60) throw new Error(`The app did not start on port ${port} within a minute.`);
    await new Promise((r) => setTimeout(r, 1000));
  }
};
try {
  await drop();
  await admin.$executeRawUnsafe(`CREATE DATABASE "${NAME}"`);
  run("npx prisma migrate deploy");
  run("npx prisma db seed");
  if (!existsSync(".next/BUILD_ID")) run("npm run build");
  server = spawn(`npx next start -p ${PORT}`, { env: { ...env, NODE_ENV: "production" }, stdio: ["ignore", "ignore", "inherit"], shell: true });
  teamServer = spawn(`npx next start -p ${TEAM_PORT}`, { env: { ...env, PORT: String(TEAM_PORT), NEXTAUTH_URL: env.E2E_TEAM_URL, CARE_TEAM_ACCESS: "true", NODE_ENV: "production" }, stdio: ["ignore", "ignore", "inherit"], shell: true });
  await up(PORT);
  await up(TEAM_PORT);
  // not spawnSync: the stand-in speech service lives in this process and must keep answering while the tests run
  code = await new Promise((done) => spawn("npx playwright test", { env, stdio: "inherit", shell: true }).on("exit", (c) => done(c ?? 1)));
} finally {
  if (!process.env.E2E_KEEP) {
    for (const s of [server, teamServer]) {
      if (s?.pid && process.platform === "win32") spawnSync("taskkill", ["/pid", String(s.pid), "/T", "/F"], { stdio: "ignore" });
      else if (s?.pid) process.kill(s.pid);
    }
    await new Promise((r) => setTimeout(r, 1500));
    await drop().catch((e) => console.error("Could not drop the test database:", e.message));
  }
  speech.close();
  await admin.$disconnect();
}
process.exit(code);
