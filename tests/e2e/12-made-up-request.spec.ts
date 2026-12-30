// A request made up by hand: the browser's own request for one button, with the id it carries swapped for a
// database filter that means "every record". The server must refuse it before anything is read or changed.
import { expect, test } from "@playwright/test";
import { as } from "./helpers";

test("a made-up request that names every bed instead of one is refused and changes nothing", async ({ browser }) => {
  const nurse = await as(browser, "nurse");
  await nurse.goto("/wards");
  const free = nurse.getByRole("button", { name: "Take out of service" }), out = nurse.getByRole("button", { name: "Mark ready" });
  const before = await free.count(), outBefore = await out.count(); // beds left for cleaning by earlier tests are already out
  expect(before, "several beds are free to begin with").toBeGreaterThan(1);
  let sent = "";
  await nurse.route("**/wards", async (route) => {
    const req = route.request(), body = req.postData();
    if (req.method() !== "POST" || !req.headers()["next-action"] || !body) return route.continue();
    sent = body.replace(/\["[^"]+","OUT_OF_SERVICE"/, '[{"not":""},"OUT_OF_SERVICE"');
    if (sent === body) console.log("request body not recognised:", body.slice(0, 400));
    await route.continue({ postData: sent });
  });
  await free.first().click();
  await expect.poll(() => sent, "the request went out with a filter in the id's place").toContain('[{"not":""},"OUT_OF_SERVICE"');
  const answer = nurse.locator("main").getByRole("alert");
  await expect(answer).toBeVisible();
  const said = await answer.textContent();
  await nurse.unroute("**/wards");
  await nurse.reload();
  await expect(free, "every free bed is still in service").toHaveCount(before);
  await expect(out, "and none was taken out of service").toHaveCount(outBefore);
  expect(said, "and the nurse is told the request was refused, not that something went wrong").toContain("was not understood");
});
