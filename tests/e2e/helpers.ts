import { expect, type Browser, type Page } from "@playwright/test";

export const USERS = {
  admin: "admin@sanativa.health", doctor: "dr.rao@sanativa.health", nurse: "nurse.priya@sanativa.health", frontdesk: "frontdesk@sanativa.health",
  lab: "lab@sanativa.health", pharmacist: "pharmacy@sanativa.health", asha: "asha.verma@example.com", farhan: "farhan.khan@example.com",
} as const;
export type Role = keyof typeof USERS;
export const auth = (role: Role) => `tests/e2e/.auth/${role}.json`;

/** A page signed in as one of the demo accounts. Close its context when done. */
export async function as(browser: Browser, role: Role): Promise<Page> {
  const page = await (await browser.newContext({ storageState: auth(role) })).newPage();
  page.on("dialog", (d) => void d.accept()); // "Are you sure?" prompts are confirmed
  return page;
}

/** Opens a patient's chart by surname and returns the record's id. */
export async function openChart(page: Page, surname: string, tab?: string): Promise<string> {
  await page.goto(`/patients?q=${surname}`);
  await page.getByRole("link", { name: new RegExp(`^${surname},`) }).click();
  await page.waitForURL(/\/patients\/c[a-z0-9]+/);
  const id = new URL(page.url()).pathname.split("/")[2];
  if (tab) await page.goto(`/patients/${id}?tab=${tab}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(surname);
  return id;
}

export const done = (page: Page, text: string | RegExp) => expect(page.getByRole("status").filter({ hasText: text }).first()).toBeVisible();
