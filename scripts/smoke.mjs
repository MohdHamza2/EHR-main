// End-to-end access check against a running server with the demo data loaded.
//   node --env-file=.env scripts/smoke.mjs [http://localhost:3000]
// Signs in as every demo role and asserts what each may and may not reach. Exits non-zero on any failure.
// The last check deliberately trips the sign-in rate limit, so restart the server before running it again.
//   node --env-file=.env scripts/smoke.mjs --two-step-required   (server started without REQUIRE_STAFF_2FA=false)
// checks only that staff who have not set up two-step sign-in are held at their account page, then stops.
const base = process.argv.slice(2).find((a) => a.startsWith("http")) ?? "http://localhost:3000";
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

if (process.argv.includes("--two-step-required")) {
  const staff = session();
  check("staff sign in with a password", await staff.signIn("dr.rao@sanativa.health"));
  check("staff without two-step sign-in are sent to set it up", (await staff.text("/patients")).location.endsWith("/account"));
  check("and can still open the page where they set it up", (await staff.text("/account")).status === 200);
  check("and get no patient data from the interface", (await staff.text("/api/terminology/icd10?q=diabetes")).status !== 200);
  const pt = session();
  await pt.signIn("asha.verma@example.com");
  check("patients are not held (two-step is their choice)", (await pt.text("/portal")).status === 200);
  console.log(failed ? `${failed} check(s) failed` : "Two-step checks passed");
  process.exit(failed ? 1 : 0);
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
check("physician sees the clinical chart with NEWS2", (chart.body.includes("NEWS2") || chart.body.includes("no early-warning score")) && chart.body.includes("Warfarin")); // demo vitals older than a day show the "no score" line instead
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

// Laboratory bench: its own queue, no charts
const tech = session();
check("lab technician signs in", await tech.signIn("lab@sanativa.health"));
check("lab technician lands on the bench queue", (await tech.text("/")).location.endsWith("/lab"));
check("lab technician sees the queue and the HL7 import", (await tech.text("/lab")).body.includes("Import results from an outside laboratory"));
check("lab technician has no death records", !(await tech.text("/patients/deaths")).body.includes("Waiting for a second person ("));
check("front desk and nurse open the death records", (await desk.text("/patients/deaths")).body.includes("Waiting for a second person (") && (await nurse.text("/patients/deaths")).body.includes("Waiting for a second person ("));
check("lab technician has no recall list", !(await tech.text("/schedule/recalls")).body.includes("To contact ("));
const deskRecalls = (await desk.text("/schedule/recalls")).body;
const nurseRecalls = (await nurse.text("/schedule/recalls")).body, listed = nurseRecalls.includes("Arjun"); // on the list for 90 days after the demo data is loaded
check("front desk opens the recall list and is told neither the medicine nor the reason", deskRecalls.includes("To contact (") && !deskRecalls.includes("Montelukast") && !/running out|runs out|ran out/.test(deskRecalls) && deskRecalls.includes("Arjun") === listed);
check("nurse opens the recall list and sees which medicine", nurseRecalls.includes("To contact (") && nurseRecalls.includes("Montelukast") === listed);
check("lab technician cannot open the clinicians' results list", !(await tech.text("/results")).body.includes("Nothing leaves these lists until a physician acknowledges it"));
const techChart = await tech.text(`/patients/${ramesh}`);
check("lab technician cannot read a chart", !techChart.body.includes("Warfarin") && !techChart.body.includes("NEWS2"));
check("lab technician cannot export clinical data", (await tech.call(`/api/fhir/Patient/${ramesh}/$everything`)).status === 403);
check("lab technician cannot fetch imaging", (await tech.call("/api/imaging/none")).status === 403);
// Version 1.44: scan files go to their own route, which the proxy does not guard, so it must guard itself
const sendScan = (s, origin = base) => { const f = new FormData(); f.set("patientId", ramesh); f.append("files", new Blob(["not a scan"]), "x.dcm"); return s.call("/api/imaging/upload", { method: "POST", headers: { origin }, body: f }); };
check("lab technician cannot upload scan files", (await sendScan(tech)).status === 403);
// Version 1.45: a large file comes in pieces, to an address of its own. The piece here is not the size it says, so nothing of it is ever kept.
const sendPiece = (s, origin = base) => s.call(`/api/imaging/upload/piece?patient=${ramesh}&upload=${"0".repeat(24)}&index=0&of=1&size=11`, { method: "POST", headers: { origin }, body: "not a scan" });
check("lab technician cannot send a piece of a scan file", (await sendPiece(tech)).status === 403);
check("lab technician cannot open the pharmacy list", !(await tech.text("/pharmacy")).body.includes("have not been handed over"));

// Pharmacy counter: prescriptions to hand over, no charts
const pharm = session();
check("pharmacist signs in", await pharm.signIn("pharmacy@sanativa.health"));
check("pharmacist lands on the pharmacy list", (await pharm.text("/")).location.endsWith("/pharmacy"));
check("pharmacist sees the hand-over list", (await pharm.text("/pharmacy")).body.includes("have not been handed over"));
check("pharmacist cannot read a chart or the bench queue", !(await pharm.text(`/patients/${ramesh}`)).body.includes("NEWS2") && !(await pharm.text("/lab")).body.includes("Import results"));

// New modules, by role
check("imaging needs a session", (await anon.call("/api/imaging/none")).status === 401);
check("uploading scan files needs a session", (await sendScan(anon)).status === 401);
const strangerPiece = await sendPiece(anon);
check("a piece of a scan file needs a session, and the request gate says so before the route is reached", strangerPiece.status === 401 && (await strangerPiece.json()).error === "Not signed in.");
check("a piece that another site's page sent in a physician's name is refused", (await sendPiece(doc, "https://elsewhere.example")).status === 403);
const badPiece = await sendPiece(doc);
check("a piece that is not the size it says is refused with the reason", badPiece.status === 400 && /not the size/.test((await badPiece.json()).error));
check("the piece address answers nothing but a piece", (await doc.call(`/api/imaging/upload/piece?patient=${ramesh}`)).status === 405);
check("an upload that another site's page sent in a physician's name is refused", (await sendScan(doc, "https://elsewhere.example")).status === 403);
const notScan = await sendScan(doc);
check("a physician's upload of something that is not a scan file is refused with the reason", notScan.status === 400 && (await notScan.json()).error.includes("not a DICOM file"));
check("the upload route answers nothing but an upload", (await doc.call("/api/imaging/upload")).status === 405);
// Only that exact path is left out of the proxy. A path that begins the same way is still met by the proxy, whose answer to a stranger ends in a full stop.
const beside = await anon.call("/api/imaging/upload-x");
check("a path that only begins like the upload route is still guarded by the proxy", beside.status === 401 && (await beside.json()).error === "Not signed in.");
check("physician gets 404 for an unknown image", (await doc.call("/api/imaging/none")).status === 404);
check("physician can file and report imaging", (await doc.text(`/patients/${asha}?tab=imaging`)).body.includes("File a study"));
check("front desk has no imaging tab", !(await desk.text(`/patients/${asha}?tab=imaging`)).body.includes("File a study"));
check("nurse sees the results list, where results a laboratory sent but could not file wait", (await nurse.text("/results")).body.includes("Nothing leaves these lists until a physician acknowledges it"));
check("nurse can order tests", (await nurse.text(`/patients/${asha}?tab=results`)).body.includes("Order tests"));
check("physician opens the reference library and can add documents", (await doc.text("/knowledge")).body.includes("Add a document"));
check("nurse can ask the library but not change it", ((b) => b.includes("Your question") && !b.includes("Add a document"))((await nurse.text("/knowledge")).body));
check("front desk cannot open the reference library", !(await desk.text("/knowledge")).body.includes("Your question"));
{
  const page = (await admin.text("/admin?tab=audit")).body;
  check("administrator can verify the audit log, with a receipt kept outside the system", page.includes("Check the log has not been altered") && page.includes("Receipt from an earlier check"));
}
check("account page offers two-step sign-in", (await doc.text("/account")).body.includes("Two-step sign-in"));

// Hospital, billing, stock and interface routes, by role
const inboundHl7 = (await fetch(base + "/api/hl7", { method: "POST", body: "MSH|^~\\&|X", headers: { authorization: "Bearer not-the-key" } })).status;
check("HL7 inbound endpoint refuses a wrong key (or is switched off)", inboundHl7 === 401 || inboundHl7 === 404);
check("HL7 downloads need a session", (await anon.call("/api/hl7/adt/none")).status === 401 && (await anon.call("/api/hl7/order/none")).status === 401);
check("patient cannot download HL7 messages", (await pt.call("/api/hl7/adt/none")).status === 403 && (await pt.call("/api/hl7/order/none")).status === 403);
check("front desk cannot download an admission message", (await desk.call("/api/hl7/adt/none")).status === 403);
check("physician and nurse see the bed board", (await doc.text("/wards")).body.includes("Medical Ward A") && (await nurse.text("/wards")).body.includes("Medical Ward A"));
check("administrator sets up wards without seeing who is in them", ((b) => b.includes("Ward set-up") && !b.includes("Open stay"))((await admin.text("/wards")).body));
check("front desk, laboratory and pharmacy cannot open the bed board", !(await desk.text("/wards")).body.includes("Medical Ward A") && !(await tech.text("/wards")).body.includes("Medical Ward A") && !(await pharm.text("/wards")).body.includes("Medical Ward A"));
check("physician can admit and refer from the chart", ((b) => b.includes("New referral") && (b.includes("Admit to hospital") || b.includes("in hospital")))((await doc.text(`/patients/${asha}?tab=care`)).body));
check("front desk has no stays or referrals", !(await desk.text(`/patients/${asha}?tab=care`)).body.includes("New referral"));
check("front desk runs billing", (await desk.text("/billing")).body.includes("Invoices"));
check("administrator sees prices but no invoices", ((b) => b.includes("Price list") && !b.includes('id="inv"'))((await admin.text("/billing")).body));
check("nurse and pharmacist cannot open billing", !(await nurse.text("/billing")).body.includes('id="inv"') && !(await pharm.text("/billing")).body.includes('id="inv"'));
check("front desk sees one patient's invoices, and an unknown patient is not found", (await desk.text(`/billing?patient=${asha}`)).body.includes("Invoices of ") && (await desk.text("/billing?patient=none")).status === 404);
check("front desk opens the list of patients not yet billed", (await desk.text("/billing/unbilled")).body.includes('id="owed"'));
check("administrator, nurse, pharmacist and physician cannot open that list, nor a patient", !(await admin.text("/billing/unbilled")).body.includes('id="owed"') && !(await nurse.text("/billing/unbilled")).body.includes('id="owed"') && !(await pharm.text("/billing/unbilled")).body.includes('id="owed"') && !(await doc.text("/billing/unbilled")).body.includes('id="owed"') && (await pt.text("/billing/unbilled")).status === 307);
check("pharmacist manages stock", (await pharm.text("/pharmacy/stock")).body.includes("PC1120"));
check("pharmacist opens purchase orders", (await pharm.text("/pharmacy/orders")).body.includes("Start an order"));
check("nurse, physician and front desk cannot open purchase orders", !(await nurse.text("/pharmacy/orders")).body.includes("Start an order") && !(await doc.text("/pharmacy/orders")).body.includes("Start an order") && !(await desk.text("/pharmacy/orders")).body.includes("Start an order"));
check("nurse and laboratory cannot open pharmacy stock", !(await nurse.text("/pharmacy/stock")).body.includes("PC1120") && !(await tech.text("/pharmacy/stock")).body.includes("PC1120"));
check("physician and administrator read AI quality", (await doc.text("/ai")).body.includes("AI quality") && (await admin.text("/ai")).body.includes("AI quality"));
check("nurse cannot read AI quality", !(await nurse.text("/ai")).body.includes("Dictation (speech to text)"));
check("patient sees their own bills page", (await pt.text("/portal/bills")).body.includes("My bills"));
check("patient cannot open billing or wards", (await pt.text("/billing")).status === 307 && (await pt.text("/wards")).status === 307);
const LIST = "in the order they are planned", theatreOf = async (who) => (await who.text("/theatre")).body;
check("physician and nurse see the theatre list", (await theatreOf(doc)).includes(LIST) && (await theatreOf(nurse)).includes(LIST));
check("administrator sets up theatres without seeing a list", ((b) => b.includes("Theatre set-up") && !b.includes(LIST))(await theatreOf(admin)));
check("front desk, laboratory and pharmacy have no theatre list or set-up", (await Promise.all([desk, tech, pharm].map(theatreOf))).every((b) => !b.includes(LIST) && !b.includes("Theatre set-up")));
check("patient cannot open the theatre list", (await pt.text("/theatre")).status === 307);
const REGISTER = "Every implant recorded at an operation", registerOf = async (who) => (await who.text("/theatre/implants?q=lot")).body;
check("physician and nurse search the implant register, and nobody else does", (await registerOf(doc)).includes(REGISTER) && (await registerOf(nurse)).includes(REGISTER) && (await Promise.all([admin, desk, tech, pharm].map(registerOf))).every((b) => !b.includes(REGISTER)) && (await pt.text("/theatre/implants?q=lot")).status === 307);
check("the implant card: a patient with no implant is told so, staff are kept out of the portal one, a patient out of the clinic's, and with no implant there is no card for anyone", (await pt.text("/portal/implants")).body.includes("No implant is recorded for you") && (await doc.text("/portal/implants")).status === 307 && (await pt.text(`/patients/${asha}/implant-card`)).status === 307 && (await Promise.all([doc, desk, pharm].map((w) => w.text(`/patients/${asha}/implant-card`)))).every((r) => r.status === 404));

// Version 1.3: prescription sheet, the imaging interface
const dicomweb = (await fetch(base + "/api/dicomweb/studies", { method: "POST", body: "x", headers: { authorization: "Bearer not-the-key", "content-type": "multipart/related; boundary=b" } })).status;
check("DICOMweb store refuses a wrong key (or is switched off)", dicomweb === 401 || dicomweb === 404);
check("physician prints a prescription", ((b) => b.includes("Prescription") && b.includes("Telmisartan") && b.includes("Penicillin"))((await doc.text(`/patients/${asha}/prescription`)).body));
check("front desk and pharmacist cannot open a prescription sheet", !(await desk.text(`/patients/${asha}/prescription`)).body.includes("Telmisartan") && !(await pharm.text(`/patients/${asha}/prescription`)).body.includes("Telmisartan"));
check("patient prints only their own prescription", ((b) => b.includes("Telmisartan") && !b.includes("Warfarin"))((await pt.text("/portal/prescription")).body) && (await pt.text(`/patients/${ramesh}/prescription`)).status === 307);
check("staff are kept out of the portal prescription", (await doc.text("/portal/prescription")).status === 307);

// Version 1.5: account requests, the clinic's medicine list, laboratory reports in words, printed documents
const TWO = "each need two people", NAMES = "The clinic&#x27;s own list of brand and local names", REPORTS = "Filed in the chart exactly as the laboratory reported them";
check("administrator and physician open account requests", (await admin.text("/approvals")).body.includes(TWO) && (await doc.text("/approvals")).body.includes(TWO));
for (const [name, s] of [["nurse", nurse], ["front desk", desk], ["lab technician", tech], ["pharmacist", pharm], ["patient", pt]]) check(`${name} cannot open account requests`, !(await s.text("/approvals")).body.includes(TWO));
check("pharmacist and physician keep the clinic's medicine list", (await pharm.text("/pharmacy/medicines")).body.includes(NAMES) && (await doc.text("/pharmacy/medicines")).body.includes(NAMES));
for (const [name, s] of [["nurse", nurse], ["front desk", desk], ["lab technician", tech], ["administrator", admin], ["patient", pt]]) check(`${name} cannot open the clinic's medicine list`, !(await s.text("/pharmacy/medicines")).body.includes(NAMES));
check("nurse and physician see laboratory reports in words", (await nurse.text("/results?list=reports")).body.includes(REPORTS) && (await doc.text("/results?list=reports")).body.includes(REPORTS));
check("lab technician, front desk and administrator cannot", !(await tech.text("/results?list=reports")).body.includes(REPORTS) && !(await desk.text("/results?list=reports")).body.includes(REPORTS) && !(await admin.text("/results?list=reports")).body.includes(REPORTS));
check("a page past the end of a results list is empty, not an error", (await doc.text("/results?list=unfiled&page=9999")).status === 200);
check("an unknown visit, stay or bill is not found", (await doc.text(`/patients/${asha}/visit/none`)).status === 404 && (await doc.text("/wards/stay/none/summary")).status === 404 && (await desk.text("/billing/none/print")).status === 404);
check("a patient's own papers: unknown ones are not found", (await pt.text("/portal/visit/none")).status === 404 && (await pt.text("/portal/stay/none")).status === 404 && (await pt.text("/portal/bills/none")).status === 404);
check("a patient cannot open the staff print pages", (await pt.text(`/patients/${asha}/visit/none`)).status === 307 && (await pt.text("/wards/stay/none/summary")).status === 307 && (await pt.text("/billing/none/print")).status === 307);
check("sheets on how to prepare are listed for the front desk on the patient's page, and not for the administrator", (await desk.text(`/patients/${asha}`)).body.includes("Sheets on how to prepare for an operation") && !(await admin.text(`/patients/${asha}`)).body.includes("Sheets on how to prepare"));
const PREP = "whose patient is not yet known to have how to prepare", prepOf = async (who) => (await who.text("/theatre/preparation")).body;
check("physician, nurse and front desk open the preparation list, and nobody else does", (await Promise.all([doc, nurse, desk].map(prepOf))).every((b) => b.includes(PREP)) && (await Promise.all([admin, tech, pharm].map(prepOf))).every((b) => !b.includes(PREP)) && (await pt.text("/theatre/preparation")).status === 307);
check("the sheet on how to prepare: an unknown operation has none for staff or the desk, and a patient cannot open it", (await Promise.all([doc, nurse, desk].map((w) => w.text("/theatre/operation/none/preparation")))).every((r) => r.status === 404) && (await pt.text("/theatre/operation/none/preparation")).status === 307);
check("an unknown operation has no printed note, and a patient cannot open that page", (await doc.text("/theatre/operation/none")).status === 404 && (await nurse.text("/theatre/operation/none")).status === 404 && (await pt.text("/theatre/operation/none")).status === 307);
check("staff are kept out of the portal's papers", (await doc.text("/portal/visit/none")).status === 307 && (await desk.text("/portal/bills/none")).status === 307);
check("the printed prescription offers a Telugu line and says it is unreviewed", ((b) => b.includes("lang=te") && b.includes("native speaker"))((await doc.text(`/patients/${asha}/prescription?lang=te`)).body));

// A page address that repeats a word (?q=a&q=b) reaches the page as a list, whatever the page expects: each page still opens, reading the first
for (const [who, s, paths] of [
  ["physician", doc, ["/patients?q=a&q=b&page=1&page=2", "/results?list=unfiled&list=x&page=1&page=2", "/inbox?show=closed&show=x", "/theatre?day=2026-01-01&day=x", "/theatre/implants?q=ab&q=cd", `/patients/${asha}?tab=care&tab=x`, `/patients/${asha}/prescription?lang=te&lang=hi`]],
  ["front desk", desk, ["/schedule?day=2026-01-01&day=x", "/billing?status=DRAFT&status=PAID&q=a&q=b", "/billing/unbilled?from=0&from=5"]],
  ["administrator", admin, ["/admin?tab=audit&tab=x&q=a&q=b&page=1&page=2"]],
  ["pharmacist", pharm, ["/pharmacy/medicines?q=a&q=b&page=1&page=2"]],
]) for (const p of paths) {
  const r = await s.text(p);
  check(`${who}: ${p.split("?")[0].replace(asha, "…")} opens when its address repeats a word`, r.status === 200, `status ${r.status}`);
}
// the address itself is echoed in the page's data, so look at the search box and at the list's links
check("of a repeated word the first is the one searched for", ((b) => b.includes('name="q" value="zzqqzz"') && !b.includes(">Verma<"))((await doc.text("/patients?q=zzqqzz&q=Verma")).body));
check("and the second is not", ((b) => b.includes('name="q" value="Verma"') && b.includes(">Verma<"))((await doc.text("/patients?q=Verma&q=zzqqzz")).body));
const long = "x".repeat(201); // text that cannot be an id names no record: "not found", not an error page
for (const [who, s, p] of [["physician", doc, `/patients/${long}`], ["physician", doc, `/api/imaging/${long}`], ["front desk", desk, `/billing/${long}`], ["front desk", desk, `/billing/${long}/print`]]) {
  const r = await s.text(p);
  check(`${who}: ${p.replace(long, "<201 characters>")} answers "not found"`, r.status === 404, `status ${r.status}`);
}
check("a page number that is not whole is never shown as typed", !(await doc.text("/patients?page=1.3")).body.includes("1.3<!-- --> of"));
for (const [s, p] of [[doc, "/patients?page=1.3"], [doc, "/results?page=1e30"], [admin, "/admin?tab=audit&page=1.3"]]) {
  const r = await s.text(p);
  check(`${p.split("?")[0]} opens when its page number is not a whole number within reach`, r.status === 200, `status ${r.status}`);
}

// Sign-in rate limit, including with the header that used to skip the request gate
let limited = false;
for (let i = 0; i < 25 && !limited; i++) {
  const r = await fetch(base + "/api/auth/callback/credentials", { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", "next-router-prefetch": "1" }, body: "email=nobody%40sanativa.health&password=x" });
  limited = r.status === 429;
}
check("sign-in attempts are rate limited even with a prefetch header", limited);

console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
