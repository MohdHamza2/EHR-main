import { expect, test as setup } from "@playwright/test";
import { auth, USERS, type Role } from "./helpers";

// One sign-in per demo account, through the real sign-in page; every other test reuses the session.
for (const role of Object.keys(USERS) as Role[]) {
  setup(`sign in: ${role}`, async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(USERS[role]);
    await page.getByLabel("Password").fill(process.env.SEED_PASSWORD!);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((u) => u.pathname !== "/login"); // each role lands on its own first screen
    expect(new URL(page.url()).pathname).toBe(({ asha: "/portal", farhan: "/portal", admin: "/admin", lab: "/lab", pharmacist: "/pharmacy" } as Record<string, string>)[role] ?? "/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.context().storageState({ path: auth(role) });
  });
}
