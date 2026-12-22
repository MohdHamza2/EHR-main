// End-to-end access check against a running server with the demo data loaded.
//   node --env-file=.env scripts/smoke.mjs [http://localhost:3000]
// Signs in as every demo role and asserts what each may and may not reach. Exits non-zero on any failure.
// The last check deliberately trips the sign-in rate limit, so restart the server before running it again.
const base = process.argv[2] ?? "http://localhost:3000";
const password = process.env.SEED_PASSWORD;
if (!password) throw new Error("SEED_PASSWORD is not set. Run with: node --env-file=.env scripts/smoke.mjs");

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `  (${detail})`}`);
};

function session() {
  const jar = new Map();
  const call = async (path, init = {}) => {
    const res = await fetch(base + path, { redirect: "manual", ...init, headers: { ...init.headers, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  };
  const signIn = async (email, pw = password) => {
    const { csrfToken } = await (await call("/api/auth/csrf")).json();
    await call("/api/auth/callback/credentials", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ csrfToken, email, password: pw, json: "true", callbackUrl: base }) });
    return [...jar.keys()].some((k) => k.includes("session-token"));
  };
  const text = async (path) => { const r = await call(path); return { status: r.status, location: r.headers.get("location") ?? "", body: r.status < 300 ? await r.text() : "" }; };
  return { call, signIn, text };
}

// Nobody signed in
const anon = session();
check("health is public", (await anon.text("/api/health")).status === 200);
check("FHIR capability statement is public", (await anon.text("/api/fhir/metadata")).body.includes("CapabilityStatement"));
check("home redirects to sign-in", (await anon.text("/")).location.includes("/login"));
check("FHIR export needs a session", (await anon.text("/api/fhir/Patient/x/$everything")).status === 401);
check("terminology needs a session", (await anon.text("/api/terminology/icd10?q=asthma")).status === 401);
check("wrong password gives no session", !(await session().signIn("nobody@sanativa.health", "not-the-password")));
const login = await anon.call("/login");
const csp = login.headers.get("content-security-policy") ?? "";
check("login page sends a nonce-based CSP", /script-src 'self' 'nonce-[^']+' 'strict-dynamic'/.test(csp) && !csp.includes("unsafe-eval"));
check("login page forbids framing and caching", login.headers.get("x-frame-options") === "DENY" && login.headers.get("cache-control")?.includes("no-store"));

// Physician
const doc = session();
check("physician signs in", await doc.signIn("dr.rao@sanativa.health"));
const list = await doc.text("/patients?q=iyer");
const ramesh = list.body.match(/\/patients\/(c[a-z0-9]{20,})/)?.[1];
const asha = (await doc.text("/patients?q=verma")).body.match(/\/patients\/(c[a-z0-9]{20,})/)?.[1];
check("physician finds patients", !!ramesh && !!asha);
const chart = await doc.text(`/patients/${ramesh}`);
check("physician sees the clinical chart with NEWS2", chart.body.includes("NEWS2") && chart.body.includes("Warfarin"));
const bundle = await (await doc.call(`/api/fhir/Patient/${ramesh}/$everything`)).json();
check("physician exports a FHIR bundle", bundle.resourceType === "Bundle" && bundle.entry?.length > 5);
check("physician's Today list shows the deteriorating patient", (await doc.text("/")).body.includes("Iyer"));
await doc.text(`/patients/${asha}`); // gives the patient's access log an entry on a freshly seeded database
check("physician cannot open administration", !(await doc.text("/admin")).body.includes("People and access"));
check("physician is kept out of the patient portal", (await doc.text("/portal")).status === 307);
check("unknown patient is a 404", (await doc.call("/api/fhir/Patient/nope/$everything")).status === 404);

// Nurse
const nurse = session();
check("nurse signs in", await nurse.signIn("nurse.priya@sanativa.health"));
const nurseChart = await nurse.text(`/patients/${ramesh}?tab=medications`);
check("nurse sees medicines but has no prescribing form", nurseChart.body.includes("Warfarin") && !nurseChart.body.includes("Medicine and strength"));

// Front desk
const desk = session();
check("front desk signs in", await desk.signIn("frontdesk@sanativa.health"));
const deskChart = await desk.text(`/patients/${ramesh}`);
check("front desk sees registration details only", deskChart.body.includes("Iyer") && !deskChart.body.includes("Warfarin") && !deskChart.body.includes("NEWS2"));
check("front desk cannot export clinical data", (await desk.call(`/api/fhir/Patient/${ramesh}/$everything`)).status === 403);
check("front desk cannot read the clinical inbox", !(await desk.text("/inbox")).body.includes("Chest tightness"));

// Administrator: manages accounts, has no clinical access
const admin = session();
check("administrator signs in", await admin.signIn("admin@sanativa.health"));
check("administrator opens administration", (await admin.text("/admin")).body.includes("People and access"));
check("administrator reads the audit log", (await admin.text("/admin?tab=audit")).body.includes("chart.view"));
check("administrator cannot export clinical data", (await admin.call(`/api/fhir/Patient/${ramesh}/$everything`)).status === 403);
check("administrator sees no clinical chart", !(await admin.text(`/patients/${ramesh}`)).body.includes("Warfarin"));
check("administrator cannot read the schedule", !(await admin.text("/schedule")).body.includes("Asthma review"));

// Patient
const pt = session();
check("patient signs in", await pt.signIn("asha.verma@example.com"));
check("patient is sent to the portal", (await pt.text("/")).location.endsWith("/portal"));
check("patient cannot open staff pages", (await pt.text(`/patients/${ramesh}`)).status === 307 && (await pt.text("/admin")).status === 307);
check("patient cannot export another patient", (await pt.call(`/api/fhir/Patient/${ramesh}/$everything`)).status === 403);
check("patient cannot use the staff export for their own id", (await pt.call(`/api/fhir/Patient/${asha}/$everything`)).status === 403);
const own = await (await pt.call("/portal/export")).json();
const people = own.entry.filter((e) => e.resource.resourceType === "Patient");
check("patient downloads only their own record", people.length === 1 && people[0].resource.name[0].family === "Verma");
const portal = await pt.text("/portal");
check("portal shows own data and nobody else's", portal.body.includes("Telmisartan") && !portal.body.includes("Warfarin"));
check("patient sees who opened their record", (await pt.text("/portal/access")).body.includes("Dr. Meera Rao"));

// Sign-in rate limit, including with the header that used to skip the request gate
let limited = false;
for (let i = 0; i < 25 && !limited; i++) {
  const r = await fetch(base + "/api/auth/callback/credentials", { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", "next-router-prefetch": "1" }, body: "email=nobody%40sanativa.health&password=x" });
  limited = r.status === 429;
}
check("sign-in attempts are rate limited even with a prefetch header", limited);

console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
