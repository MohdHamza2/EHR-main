// Workflows 3 and 4: the laboratory processes an order; the pharmacy hands over a prescription.
import { expect, test } from "@playwright/test";
import { as, done, openChart } from "./helpers";

test("a test is ordered, collected and resulted at the bench, and the doctor sees the result", async ({ browser, request }) => {
  const doctor = await as(browser, "doctor");
  const id = await openChart(doctor, "Sharma", "results");
  await doctor.getByLabel("HbA1c", { exact: true }).check();
  await doctor.getByLabel("Priority").selectOption("URGENT");
  await doctor.getByRole("button", { name: "Order tests" }).click();
  await done(doctor, /Tests ordered/);

  const lab = await as(browser, "lab");
  await lab.goto("/lab");
  const order = lab.getByRole("article").filter({ hasText: "Sharma" });
  await expect(order).toContainText("HbA1c");
  const orderId = (await order.locator("code").innerText()).trim();
  // the order as an HL7 message carries its number where the outside laboratory will echo it
  const oml = await (await lab.request.get(`/api/hl7/order/${orderId}`)).text();
  expect(oml).toContain("OML^O21^OML_O21");
  expect(oml).toContain(`OBR|1|${orderId}||4548-4^HbA1c^LN`);
  await order.getByRole("button", { name: "Sample collected" }).click();
  await expect(order.getByRole("button", { name: "Sample collected" })).toHaveCount(0);
  await order.getByLabel(/HbA1c/).fill("9.4");
  await order.getByRole("button", { name: "Save results" }).click();
  await expect(lab.getByRole("article").filter({ hasText: "Sharma" })).toHaveCount(0);
  // the bench cannot open the chart
  expect((await lab.request.get(`/api/fhir/Patient/${id}/$everything`)).status()).toBe(403);

  await doctor.goto(`/patients/${id}?tab=results`);
  await expect(doctor.getByRole("row", { name: /HbA1c.*9\.4/ }).first()).toBeVisible();

  // An outside laboratory system delivers a result by HL7: wrong key refused, right key acknowledged, a repeat adds nothing
  const mrn = (await doctor.getByText(/MRN SH\d+/).first().innerText()).match(/SH\d+/)![0];
  const dob = (await (await doctor.request.get(`/api/fhir/Patient/${id}/$everything`)).json()).entry[0].resource.birthDate.replace(/-/g, "");
  const message = [`MSH|^~\\&|LIS|CITY LAB|||20261222120000||ORU^R01|E2E${Date.now()}|P|2.5.1`, `PID|1||${mrn}^^^CLINIC^MR||Sharma^Sunita||${dob}|F`, "OBR|1|||2160-0^Creatinine^LN", "OBX|1|NM|2160-0^Creatinine^LN||0.9|mg/dL|0.6-1.2|N|||F"].join("\r");
  expect((await request.post("/api/hl7", { data: message, headers: { Authorization: "Bearer wrong-key" } })).status()).toBe(401);
  const sent = await request.post("/api/hl7", { data: message, headers: { Authorization: `Bearer ${process.env.HL7_API_KEY}` } });
  expect(sent.status()).toBe(200);
  expect(await sent.text()).toMatch(/MSA\|AA\|E2E\d+\|1 result imported/);
  expect(await (await request.post("/api/hl7", { data: message, headers: { Authorization: `Bearer ${process.env.HL7_API_KEY}` } })).text()).toMatch(/MSA\|AA\|E2E\d+\|.*already imported/);
  const wrong = await request.post("/api/hl7", { data: message.replace(mrn, "SH9999999999").replace(/E2E/, "E2X"), headers: { Authorization: `Bearer ${process.env.HL7_API_KEY}` } });
  expect([wrong.status(), (await wrong.text()).includes("MSA|AR|")]).toEqual([400, true]);
  await doctor.reload();
  await expect(doctor.getByRole("row", { name: /Creatinine.*0\.9/ })).toHaveCount(1);
  await doctor.context().close();
  await lab.context().close();
});

test("a prescription is checked, handed over from stock, and the shelf count falls", async ({ browser }) => {
  const doctor = await as(browser, "doctor");
  await openChart(doctor, "Mehta", "medications");
  await doctor.getByLabel("Medicine", { exact: false }).first().fill("Paracetamol 500 mg tablet");
  await doctor.getByLabel("Instructions", { exact: false }).fill("1 tablet up to four times a day when needed");
  await doctor.getByLabel("Duration", { exact: false }).fill("5 days");
  await doctor.getByRole("button", { name: "Check and prescribe" }).click();
  await expect(doctor.getByRole("region", { name: /Current medicines/ }).first()).toContainText("Paracetamol 500 mg tablet");

  const pharmacy = await as(browser, "pharmacist");
  await pharmacy.goto("/pharmacy");
  const order = pharmacy.getByRole("article").filter({ hasText: "Mehta" }).filter({ hasText: "Paracetamol" });
  await expect(order.getByLabel(/Take from stock/)).toContainText("batch PC1120");
  await order.getByLabel(/Quantity/).fill("20 tablets");
  await order.getByLabel("Units taken").fill("20");
  if (await order.getByRole("checkbox").count()) await order.getByRole("checkbox").check();
  await order.getByRole("button", { name: "Record as handed over" }).click();
  await expect(pharmacy.getByRole("article").filter({ hasText: "Mehta" }).filter({ hasText: "Paracetamol" })).toHaveCount(0);
  await pharmacy.goto("/pharmacy/stock");
  await expect(pharmacy.getByRole("listitem").filter({ hasText: "PC1120" })).toContainText("980 left");
  // the short-dated metformin batch is flagged before it is handed to anyone
  await expect(pharmacy.getByText(/Expiring within 60 days/)).toBeVisible();

  // a delivery is received and an impossible correction refused
  await pharmacy.getByLabel("Medicine, strength and form").fill("Amoxicillin 500 mg capsule");
  await pharmacy.getByLabel("Batch number").fill("AMX-E2E");
  await pharmacy.getByLabel("Expiry date").fill("2029-06-30");
  await pharmacy.getByLabel("Units received").fill("100");
  await pharmacy.getByLabel(/^Supplier/).fill("Medline Traders");
  await pharmacy.getByRole("button", { name: "Add to the shelf" }).click();
  await done(pharmacy, "Stock added to the shelf.");
  const batch = pharmacy.getByRole("listitem").filter({ hasText: "AMX-E2E" });
  await batch.getByText("Correct the count, write off or return to the supplier").click();
  await batch.getByLabel(/Change/).fill("-500");
  await batch.getByLabel("Note").fill("Typing mistake in the test");
  await batch.getByRole("button", { name: "Update count" }).click();
  await expect(batch.getByRole("alert")).toContainText("below zero");
  // ten units go back to the supplier: off the shelf, and on the list of returns
  await batch.getByLabel(/Change/).fill("-10");
  await batch.getByLabel("Why").selectOption("RETURNED");
  await batch.getByLabel("Note").fill("Damaged carton, return note RN-7");
  await batch.getByRole("button", { name: "Update count" }).click();
  await expect(pharmacy.getByRole("region", { name: "Returned to suppliers" }).getByText(/10 × Amoxicillin.*batch AMX-E2E.*Damaged carton, return note RN-7 \(to Medline Traders\)/)).toBeVisible();
  await expect(pharmacy.getByRole("listitem").filter({ hasText: "AMX-E2E" }).first()).toContainText("90 left");
  await pharmacy.getByRole("region", { name: "Returned to suppliers" }).scrollIntoViewIfNeeded();
  await pharmacy.screenshot({ path: "test-results/evidence/supplier-return.png" });

  // a purchase order: written, sent, part received onto the shelf, the rest closed as not coming
  await pharmacy.getByRole("link", { name: "Purchase orders" }).click();
  await expect(pharmacy.getByRole("heading", { name: "Start an order" })).toBeVisible(); // the stock page has a "Supplier" field too
  await pharmacy.getByLabel("Supplier").fill("E2E Pharma Distributors");
  await pharmacy.getByRole("button", { name: "Start order" }).click();
  await expect(pharmacy.getByRole("heading", { name: /Purchase order PO-/ })).toBeVisible();
  await pharmacy.getByLabel("Medicine, strength and form").fill("Cetirizine 10 mg tablet");
  await pharmacy.getByLabel("Units to order").fill("200");
  await pharmacy.getByLabel(/Cost per unit/).fill("1.50");
  await pharmacy.getByRole("button", { name: "Add line" }).click();
  await expect(pharmacy.getByRole("row", { name: /Order value/ })).toContainText("₹300.00");
  await pharmacy.getByRole("button", { name: "Mark as sent" }).click();
  await expect(pharmacy.getByText("sent to the supplier")).toBeVisible();
  await pharmacy.getByLabel(/Batch number of/).fill("CTZ-E2E");
  await pharmacy.getByLabel(/Expiry date of/).fill("2029-06-30");
  await pharmacy.getByLabel(/Units of .* received/).fill("999");
  // more than was ordered is stopped in the field itself (the server refuses it too: database test)
  expect(await pharmacy.getByLabel(/Units of .* received/).evaluate((e: HTMLInputElement) => e.checkValidity())).toBe(false);
  await pharmacy.getByLabel(/Units of .* received/).fill("120");
  await pharmacy.getByRole("button", { name: "Put on the shelf" }).click();
  await expect(pharmacy.getByText("80 still expected")).toBeVisible();
  await pharmacy.screenshot({ path: "test-results/evidence/purchase-order.png", fullPage: true });
  await pharmacy.getByText("Close this order: the rest will not arrive").click();
  await pharmacy.getByLabel("Reason").fill("Supplier is out of stock");
  await pharmacy.getByRole("button", { name: "Close order" }).click();
  await expect(pharmacy.getByText("closed", { exact: true })).toBeVisible();
  await pharmacy.goto("/pharmacy/stock");
  await expect(pharmacy.getByRole("listitem").filter({ hasText: "CTZ-E2E" })).toContainText("120 left");
  await doctor.context().close();
  await pharmacy.context().close();
});
