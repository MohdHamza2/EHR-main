// Care-team access, on the second server that scripts/e2e.mjs starts with CARE_TEAM_ACCESS=true (same database, same sign-ins).
import { expect, test, type Browser } from "@playwright/test";
import { as, auth, done, type Role } from "./helpers";

const TEAM = process.env.E2E_TEAM_URL;
test.skip(!TEAM, "needs the second server with care-team access on");

async function on(browser: Browser, role: Role) {
  const page = await (await browser.newContext({ storageState: auth(role), baseURL: TEAM })).newPage();
  page.on("dialog", (d) => void d.accept());
  return page;
}

test("with care-team access on, a clinician outside the team gives a reason, names a colleague, and the colleague opens the chart freely", async ({ browser }) => {
  // a patient registered a moment ago: nobody is on her team
  const desk = await as(browser, "frontdesk");
  await desk.goto("/patients/new");
  await desk.getByLabel("First name").fill("Nila");
  await desk.getByLabel("Last name").fill("Teamcheck");
  await desk.getByLabel("Date of birth").fill("1984-03-12");
  await desk.getByRole("button", { name: "Register patient" }).click();
  await desk.waitForURL(/\/patients\/c[a-z0-9]+/);
  const id = new URL(desk.url()).pathname.split("/")[2];

  // a nurse with no tie to her gives a reason; that opens the record for a few hours and does not let her change the team
  const nurse = await on(browser, "nurse");
  await nurse.goto(`/patients/${id}?tab=record`);
  await expect(nurse.getByRole("heading", { name: "Not on this patient’s care team" })).toBeVisible();
  await expect(nurse.getByText("Teamcheck"), "nothing of the record is shown yet").toHaveCount(0);
  await nurse.screenshot({ path: "test-results/evidence/care-team-reason.png", fullPage: true });
  await nurse.getByLabel("Why do you need this record?").fill("Helping at the front desk with her registration");
  await nurse.getByRole("button", { name: "Open the record" }).click();
  await expect(nurse.getByRole("heading", { level: 1 })).toContainText("Teamcheck");
  const hers = nurse.locator("section", { has: nurse.getByRole("heading", { name: "Care team" }) });
  await expect(hers).toContainText("you opened the record by giving a reason");
  await expect(hers.getByRole("button", { name: "Add to the care team" })).toHaveCount(0);

  // the desk books her a visit with the physician, who is then on the team and opens the chart with no reason asked
  const later = new Date(Date.now() + 6 * 86_400_000).toLocaleDateString("en-CA");
  await desk.goto(`/schedule?day=${later}&patient=Teamcheck`);
  const book = desk.getByRole("region", { name: "Book an appointment" });
  await book.getByLabel("Clinician").selectOption({ label: await book.getByLabel("Clinician").locator("option", { hasText: "Rao" }).innerText() });
  await book.getByLabel("Time").fill("04:20");
  await book.getByLabel("Reason for visit").fill("First visit");
  await book.getByRole("button", { name: "Book appointment" }).click();
  await done(desk, "Appointment booked.");

  const doctor = await on(browser, "doctor");
  await doctor.goto(`/patients/${id}?tab=record`);
  await expect(doctor.getByRole("heading", { level: 1 })).toContainText("Teamcheck");
  const team = doctor.locator("section", { has: doctor.getByRole("heading", { name: "Care team" }) });
  await expect(team).toContainText("because you are the clinician of a visit");
  await expect(team).toContainText("Nobody is named by hand.");
  await team.getByLabel("Person").selectOption({ label: "Priya Nair · Nurse" });
  await team.getByRole("button", { name: "Add to the care team" }).click();
  await done(doctor, "Added to the care team.");
  await expect(team.getByRole("list", { name: "Named on the care team" })).toContainText("Priya Nair · Nurse · added by Dr. Meera Rao");
  await doctor.screenshot({ path: "test-results/evidence/care-team.png", fullPage: true });

  // the nurse is named now, and can take her own name off again
  await nurse.reload();
  await expect(hers).toContainText("because you are named on the care team");
  await hers.getByRole("button", { name: "Take off" }).click();
  await expect(hers).toContainText("Nobody is named by hand.");
  await expect(hers).toContainText("you opened the record by giving a reason");

  // the desk records her own physician; a second patient's visit reason is not read off the schedule by a nurse outside her team
  await desk.goto(`/patients/${id}`);
  await desk.getByLabel("Own physician").selectOption({ label: await desk.getByLabel("Own physician").locator("option", { hasText: "Rao" }).innerText() });
  await desk.getByRole("button", { name: "Save own physician" }).click();
  await done(desk, "Own physician saved.");
  await desk.screenshot({ path: "test-results/evidence/own-physician-desk.png", fullPage: true });
  await desk.goto("/patients/new");
  await desk.getByLabel("First name").fill("Vela");
  await desk.getByLabel("Last name").fill("Teamcheck");
  await desk.getByLabel("Date of birth").fill("1979-08-02");
  await desk.getByRole("button", { name: "Register patient" }).click();
  await desk.waitForURL(/\/patients\/c[a-z0-9]+/);
  const vela = new URL(desk.url()).pathname.split("/")[2];
  const far = new Date(Date.now() + 9 * 86_400_000).toLocaleDateString("en-CA");
  await desk.goto(`/schedule?day=${far}&patient=Vela`);
  const again = desk.getByRole("region", { name: "Book an appointment" });
  await again.getByLabel("Clinician").selectOption({ label: await again.getByLabel("Clinician").locator("option", { hasText: "Rao" }).innerText() }); // not the nurse: the clinician of a visit is on the team
  await again.getByLabel("Time").fill("04:40");
  await again.getByLabel("Reason for visit").fill("A private reason");
  await again.getByRole("button", { name: "Book appointment" }).click();
  await done(desk, "Appointment booked.");
  await expect(desk.getByRole("listitem").filter({ hasText: "Vela Teamcheck" })).toContainText("A private reason");
  await nurse.goto(`/schedule?day=${far}`);
  const veiled = nurse.getByRole("listitem").filter({ hasText: "Vela Teamcheck" });
  await expect(veiled).toContainText("Not shown: open the chart first, with a reason");
  await expect(veiled).not.toContainText("A private reason");
  await nurse.screenshot({ path: "test-results/evidence/schedule-reason-veiled.png", fullPage: true });

  // the administrator sees which way the clinic is set
  const admin = await on(browser, "admin");
  await admin.goto("/admin?tab=system");
  await expect(admin.getByText("Care-team access is on")).toBeVisible();

  // a ward's roster. The physician, on Vela's team by the visit, admits her; the administrator puts another nurse on that ward's roster
  // (the "Test Nurse" account that 05-admin-portal-access makes earlier in the run); the ward's patients then ask this nurse for a reason
  await doctor.goto(`/patients/${vela}?tab=care`);
  const wardName = (await doctor.getByLabel("Bed").locator("option").first().innerText()).split(" · ")[0];
  await doctor.getByLabel("Reason for admission").fill("Observation overnight");
  await doctor.getByRole("button", { name: "Admit to hospital" }).click();
  await doctor.waitForURL(/\/wards\/stay\//);
  const stayPath = new URL(doctor.url()).pathname;
  await nurse.goto("/wards");
  await expect(nurse.locator(`a[href="${stayPath}"]`), "no roster yet: every nurse").toBeVisible();
  await admin.goto("/wards");
  const roster = admin.getByRole("group", { name: `Nurses of ${wardName}` });
  await expect(roster).toContainText("No roster: every nurse counts as this ward’s nurse.");
  await roster.getByLabel("Nurse").selectOption({ label: "Test Nurse" });
  await roster.getByRole("button", { name: "Add to roster" }).click();
  await done(admin, "Added to the ward's roster.");
  await expect(roster.getByRole("list")).toContainText("Test Nurse");
  await admin.screenshot({ path: "test-results/evidence/ward-roster.png", fullPage: true });
  await nurse.reload();
  await expect(nurse.locator(`a[href="/patients/${vela}"]`, { hasText: "Open chart, with a reason" })).toBeVisible();
  await expect(nurse.locator(`a[href="${stayPath}"]`)).toHaveCount(0);
  await nurse.screenshot({ path: "test-results/evidence/ward-roster-closed.png", fullPage: true });
  await nurse.goto(stayPath);
  await expect(nurse.getByText("This stay needs the chart opened first")).toBeVisible();
  await expect(nurse.getByRole("link", { name: "Open the patient’s chart" })).toHaveAttribute("href", `/patients/${vela}`);
  // taken off again, the ward is every nurse's as before
  await roster.getByRole("button", { name: "Take off" }).click();
  await expect(roster).toContainText("No roster: every nurse counts as this ward’s nurse.");
  await nurse.goto("/wards");
  await expect(nurse.locator(`a[href="${stayPath}"]`)).toBeVisible();

  // on the usual server the clinic does not use it: the same nurse opens the same chart, and there is no panel
  const plain = await as(browser, "nurse");
  await plain.goto(`/patients/${id}?tab=record`);
  await expect(plain.getByRole("heading", { level: 1 })).toContainText("Teamcheck");
  await expect(plain.getByRole("heading", { name: "Care team" })).toHaveCount(0);
  for (const p of [desk, doctor, nurse, admin, plain]) await p.context().close();
});
