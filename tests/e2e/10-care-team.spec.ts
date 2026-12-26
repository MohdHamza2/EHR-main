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

  // the administrator sees which way the clinic is set
  const admin = await on(browser, "admin");
  await admin.goto("/admin?tab=system");
  await expect(admin.getByText("Care-team access is on")).toBeVisible();

  // on the usual server the clinic does not use it: the same nurse opens the same chart, and there is no panel
  const plain = await as(browser, "nurse");
  await plain.goto(`/patients/${id}?tab=record`);
  await expect(plain.getByRole("heading", { level: 1 })).toContainText("Teamcheck");
  await expect(plain.getByRole("heading", { name: "Care team" })).toHaveCount(0);
  for (const p of [desk, doctor, nurse, admin, plain]) await p.context().close();
});
