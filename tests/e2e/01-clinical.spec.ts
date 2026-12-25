// Workflows 1 and 2: a clinician works a chart and writes a note; AI drafts are approved or rejected.
import { expect, test } from "@playwright/test";
import { as, done, openChart } from "./helpers";

test("clinician signs in, opens a patient, reviews the history, records vitals and signs a note", async ({ browser }) => {
  const page = await as(browser, "doctor");
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/Good (morning|afternoon|evening)/);
  const id = await openChart(page, "Iyer");
  await expect(page.getByRole("heading", { name: /Problems/ })).toBeVisible();
  await expect(page.getByText("Warfarin 5 mg tablet").first()).toBeVisible();
  for (const tab of ["Vitals", "Medications", "Results", "Imaging", "Notes", "Stays and referrals", "Record", "Summary"]) {
    await page.getByRole("link", { name: tab, exact: true }).click();
    await expect(page.getByRole("link", { name: tab, exact: true })).toHaveAttribute("aria-current", "page");
  }

  await page.goto(`/patients/${id}?tab=vitals`);
  for (const [label, value] of [["Heart rate", "91"], ["Respiratory rate", "18"], ["SpO2", "96"], ["Systolic BP", "137"], ["Diastolic BP", "83"], ["Temperature", "37.2"]]) await page.getByLabel(label, { exact: false }).first().fill(value);
  await page.getByRole("button", { name: "Save vitals" }).click();
  await expect(page.getByRole("region", { name: "History" })).toContainText("137");
  await page.reload();
  await expect(page.getByRole("region", { name: "History" })).toContainText("137");
  // an impossible value is refused by the form and by the server
  await page.getByLabel("Heart rate", { exact: false }).first().fill("900");
  await page.getByRole("button", { name: "Save vitals" }).click();
  await expect(page.getByRole("region", { name: "History" })).not.toContainText("900");

  await page.goto(`/patients/${id}?tab=notes`);
  await page.getByLabel("Subjective").fill("Browser test: feels well, no bleeding, no breathlessness.");
  await page.getByLabel("Objective").fill("BP 137/83, pulse 91 irregular.");
  await page.getByLabel("Assessment").fill("Atrial fibrillation, rate controlled.");
  await page.getByLabel("Plan").fill("Continue warfarin and bisoprolol. INR in two weeks.");
  await page.getByRole("button", { name: "Sign note" }).click();
  await done(page, "Note signed.");
  await page.reload();
  await page.locator("summary").first().click(); // notes are folded; the newest is first
  await expect(page.getByText("Browser test: feels well, no bleeding, no breathlessness.")).toBeVisible();
  await expect(page.getByText("INR in two weeks.")).toBeVisible();
  await page.context().close();
});

test("a draft note is rejected by discarding it, and nothing of it remains", async ({ browser }) => {
  const page = await as(browser, "doctor");
  const id = await openChart(page, "Mehta", "notes");
  await page.getByLabel("Subjective").fill("Draft to be thrown away by the browser test.");
  await page.getByRole("button", { name: "Save as draft" }).click();
  await done(page, "Draft saved.");
  await page.locator("summary").filter({ hasText: "draft" }).first().click();
  await page.getByRole("button", { name: "Discard draft" }).click();
  await expect(page.getByText("Draft to be thrown away by the browser test.")).toHaveCount(0);
  await page.goto(`/patients/${id}?tab=notes`);
  await expect(page.getByText("Draft to be thrown away by the browser test.")).toHaveCount(0);
  await page.context().close();
});

test("dictation: a recording goes to the speech service and its text lands in the scribe box", async ({ browser }) => {
  const page = await as(browser, "doctor");
  await openChart(page, "Mehta", "notes");
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(2000)]);
  await page.getByLabel("or choose a recording").setInputFiles({ name: "visit.webm", mimeType: "audio/webm", buffer: webm });
  await expect(page.getByLabel("Visit conversation")).toHaveValue(/Stand-in transcript: the patient reports a dry cough/);
  await expect(page.getByText(/read it and correct it before drafting/)).toBeVisible();
  // what was measured is said where the clinician dictates: choose the language; Hindi needs reading; Telugu is not usable
  await expect(page.getByText(/Choose the language when it is not English/)).toBeVisible();
  await page.getByLabel("Language spoken").selectOption("hi");
  await expect(page.getByText(/Hindi: about 3 words in 10 were wrong.*Read the text before saving/)).toBeVisible();
  await page.getByLabel("Language spoken").selectOption("te");
  await expect(page.getByRole("note").filter({ hasText: /Telugu is poorly recognised.*Expect to retype most of it/ })).toBeVisible();
  await expect(page.getByText(/Choose the language when it is not English/)).toHaveCount(0);
  await page.getByLabel("Language spoken").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/evidence/dictation-telugu-warning.png" });
  // a file that is not a recording is refused
  await page.getByLabel("or choose a recording").setInputFiles({ name: "notes.webm", mimeType: "audio/webm", buffer: Buffer.from("<html>not audio at all, just text pretending</html>") });
  await expect(page.getByRole("alert").filter({ hasText: "not a recording" })).toBeVisible();
  await page.context().close();
});

test("AI note draft: reviewed, edited and signed by the clinician (needs a local model)", async ({ browser }) => {
  test.setTimeout(240_000);
  const page = await as(browser, "doctor");
  await openChart(page, "Khan", "notes");
  await page.getByLabel("Visit conversation").fill("Doctor: How is your breathing? Patient: I have been wheezing at night for one week and I use my salbutamol inhaler four times a day. No fever. Doctor: Your chest has a mild wheeze on both sides. I will add a preventer inhaler and see you in two weeks.");
  await page.getByRole("button", { name: /Draft the note with/ }).click();
  const verdict = page.getByText(/Every statement in this draft was found|could not be verified\. Check or delete/);
  const unavailable = page.getByRole("alert").filter({ hasText: "not available right now" });
  await expect(verdict.or(unavailable).first()).toBeVisible({ timeout: 200_000 });
  test.skip(await unavailable.isVisible(), "No AI model answered on this machine, so the draft could not be produced. The screen fell back correctly.");
  await expect(page.getByLabel("Subjective")).not.toHaveValue("");
  await expect(page.getByText("Was this draft right?")).toBeVisible();
  await page.getByRole("button", { name: "It was usable" }).click();
  await expect(page.getByText("Your answer is counted on the AI quality page.")).toBeVisible();
  await page.getByLabel("Plan").fill("Start a preventer inhaler. Review in two weeks. Edited and approved in the browser test.");
  await page.getByRole("button", { name: "Sign note" }).click();
  await done(page, "Note signed.");
  await page.reload();
  await page.locator("summary").first().click();
  await expect(page.getByText("Edited and approved in the browser test.")).toBeVisible();
  // the verdict reaches the quality page
  await page.goto("/ai");
  await expect(page.getByRole("row", { name: /Visit note draft/ })).toBeVisible();
  await page.context().close();
});
