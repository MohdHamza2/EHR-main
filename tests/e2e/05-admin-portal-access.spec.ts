// Workflows 6 and 7, and the access rules between roles.
import { expect, test } from "@playwright/test";
import { as, auth, done, openChart, USERS } from "./helpers";

test("administrator adds a person, sets up a ward and a price, and checks the audit log", async ({ browser }) => {
  const admin = await as(browser, "admin");
  await admin.goto("/admin");
  await admin.getByLabel("Full name").fill("Test Nurse");
  const email = `test.nurse.${Date.now()}@sanativa.health`;
  await admin.getByLabel("Email").fill(email);
  await admin.getByLabel("Role").selectOption("NURSE");
  await admin.getByRole("button", { name: "Create account" }).click();
  await expect(admin.getByRole("status").filter({ hasText: /First half of the one-time password/ })).toBeVisible(); // only half: nobody can open the account alone
  const row = admin.getByRole("row").filter({ hasText: email });
  await expect(row).toContainText("not confirmed: cannot sign in");
  await admin.goto("/approvals"); // the person who asked can only withdraw
  const mine = admin.getByRole("listitem").filter({ hasText: email });
  await expect(mine).toContainText("You asked for this");
  await expect(mine.getByRole("button", { name: "Confirm" })).toHaveCount(0);

  const doctor = await as(browser, "doctor"); // a physician is the second person
  await doctor.goto("/approvals");
  const request = doctor.getByRole("listitem").filter({ hasText: email });
  await expect(request).toContainText("New account");
  await doctor.screenshot({ path: "test-results/evidence/account-requests.png", fullPage: true });
  await request.getByRole("button", { name: "Confirm" }).click();
  await done(doctor, /Confirmed\. Second half of the one-time password/);
  await expect(doctor.getByRole("listitem").filter({ hasText: email })).toHaveCount(0);
  await admin.goto("/admin");
  await expect(admin.getByRole("row").filter({ hasText: email })).not.toContainText("not confirmed");
  const nurse = await as(browser, "nurse"); // nobody else decides who gets an account
  await nurse.goto("/approvals");
  await expect(nurse.getByRole("heading", { name: "Account requests" })).toHaveCount(0);
  for (const p of [doctor, nurse]) await p.context().close();

  await admin.goto("/admin?tab=audit");
  await expect(admin.getByRole("heading", { name: /Audit log/ })).toBeVisible();
  await expect(admin.getByRole("row").nth(3)).toBeVisible();
  await admin.getByRole("button", { name: "Check the log has not been altered" }).click();
  await done(admin, /Intact: \d+ entries verified/);
  await admin.screenshot({ path: "test-results/evidence/audit-log.png", fullPage: true });

  await admin.goto("/wards");
  await admin.getByLabel("Ward name").fill("Maternity Ward");
  await admin.getByLabel("Type").selectOption("MATERNITY");
  await admin.getByLabel("Number of beds").fill("3");
  await admin.getByRole("button", { name: "Add ward" }).click();
  await done(admin, "Ward added.");
  await expect(admin.getByText("Maternity Ward · Maternity · 3 beds, 0 occupied")).toBeVisible();
  await expect(admin.getByText("Asha Verma")).toHaveCount(0); // set-up only: no patient names

  await admin.goto("/billing");
  await admin.getByLabel("Code").fill("ecg");
  await admin.getByLabel("Service").fill("ECG, 12 lead");
  await admin.getByLabel("Type").selectOption("PROCEDURE");
  await admin.getByLabel("Price (₹)").fill("350");
  await admin.getByRole("button", { name: "Save price" }).click();
  await expect(admin.getByRole("row", { name: /ECG, 12 lead/ })).toContainText("₹350.00");
  await expect(admin.getByRole("heading", { name: "Invoices" })).toHaveCount(0);

  // no clinical access at all
  const anyPatient = (await (await as(browser, "doctor")).request.get("/api/terminology/icd10?q=asthma")).ok();
  expect(anyPatient).toBe(true);
  for (const path of ["/lab", "/pharmacy", "/inbox"]) {
    await admin.goto(path);
    await expect(admin.getByRole("heading", { level: 1 })).not.toHaveText(/^(Patients|Laboratory|Pharmacy|Messages)$/);
  }
  await admin.goto("/ai");
  await expect(admin.getByRole("heading", { name: "AI quality" })).toBeVisible();
  await expect(admin.getByText("Dictation (speech to text)").first()).toBeVisible();
  await admin.context().close();
});

test("patient sees their own record, results, bills and access log, and nothing of anyone else", async ({ browser }) => {
  const patient = await as(browser, "asha");
  await patient.goto("/portal");
  await expect(patient.getByRole("heading", { level: 1 })).toContainText("Hello, Asha");
  await expect(patient.getByRole("region", { name: "My medicines" })).toContainText("Metformin 500 mg tablet");
  await expect(patient.getByRole("region", { name: "My test results" })).toBeVisible();
  for (const [link, heading] of [["Messages", /Messages/], ["Appointments", /appointments/i], ["Bills", "My bills"], ["Who has seen my record", "Who has seen my record"]] as const) {
    await patient.getByRole("link", { name: link, exact: true }).click();
    await expect(patient.getByRole("heading", { level: 1 })).toContainText(heading);
  }
  await expect(patient.getByText(/Physician|Nurse/).first()).toBeVisible(); // staff who opened the chart are named

  // staff pages send a patient back to the portal; another patient's data is refused by the server
  await patient.goto("/patients");
  await patient.waitForURL(/\/portal$/);
  const doctor = await as(browser, "doctor");
  const other = await openChart(doctor, "Iyer");
  expect((await patient.request.get(`/api/fhir/Patient/${other}/$everything`)).status()).toBe(403);
  expect((await patient.request.get(`/api/hl7/order/anything`)).status()).toBe(403);
  await patient.context().close();
  await doctor.context().close();
});

test("each role reaches its own work and is refused everyone else's", async ({ browser, request }) => {
  test.setTimeout(150_000); // eight sign-ins and every menu entry for each
  // not signed in: pages go to sign-in, APIs answer 401
  const anon = await (await browser.newContext()).newPage();
  await anon.goto("/patients");
  await anon.waitForURL(/\/login\?callbackUrl=%2Fpatients/);
  expect((await request.get("/api/fhir/Patient/x/$everything")).status()).toBe(401);
  expect((await request.get("/api/imaging/x")).status()).toBe(401);
  expect((await request.get("/api/hl7/adt/x")).status()).toBe(401);
  expect((await request.post("/api/hl7", { data: "MSH|" })).status()).toBe(401);
  expect((await request.get("/api/health")).ok()).toBe(true);
  expect((await request.get("/api/fhir/metadata")).ok()).toBe(true);

  // a wrong password says nothing about whether the account exists
  await anon.goto("/login");
  await anon.getByLabel("Email").fill(USERS.doctor);
  await anon.getByLabel("Password").fill("definitely-not-the-password");
  await anon.getByRole("button", { name: "Sign in" }).click();
  await expect(anon.getByRole("alert")).toBeVisible();
  expect(new URL(anon.url()).pathname).toBe("/login");
  await anon.context().close();

  const reach: Record<string, { ok: string[]; no: string[] }> = {
    doctor: { ok: ["/patients", "/wards", "/results", "/inbox", "/knowledge", "/ai"], no: ["/lab", "/pharmacy", "/admin"] },
    nurse: { ok: ["/patients", "/wards", "/inbox"], no: ["/lab", "/pharmacy", "/pharmacy/orders", "/admin", "/ai", "/billing"] },
    frontdesk: { ok: ["/patients", "/schedule", "/billing"], no: ["/wards", "/lab", "/pharmacy", "/admin", "/results"] },
    lab: { ok: ["/lab"], no: ["/patients", "/wards", "/pharmacy", "/billing", "/admin"] },
    pharmacist: { ok: ["/pharmacy", "/pharmacy/stock", "/pharmacy/orders"], no: ["/patients", "/wards", "/lab", "/billing", "/admin"] },
  };
  for (const [role, { ok, no }] of Object.entries(reach)) {
    const ctx = await browser.newContext({ storageState: auth(role as keyof typeof USERS) });
    const page = await ctx.newPage();
    for (const path of ok) {
      const res = await page.goto(path);
      expect(res!.status(), `${role} should open ${path}`).toBe(200);
      await expect(page.getByRole("navigation").first().locator('a[aria-current="page"]').first(), `${role}: ${path} is in the menu`).toBeVisible();
    }
    for (const path of no) {
      const res = await page.goto(path);
      const body = await page.locator("main").innerText();
      expect(res!.status() !== 200 || /not allowed|do not have|permission|Something went wrong|not found/i.test(body), `${role} must not see ${path}`).toBe(true);
      await expect(page.getByRole("navigation").first().locator(`a[href="${path}"]`), `${role}: ${path} is not in the menu`).toHaveCount(0);
    }
    await ctx.close();
  }
});
