// Workflow 5: a DICOM study is filed, viewed, reported and signed. Synthetic phantom images only.
// Then: a colour picture stored as lossy JPEG and a slice packed with JPEG Lossless are filed and shown.
import { expect, test } from "@playwright/test";
import { flatJpeg, phantomSlice, phantomStudy, writeDicom } from "../../src/lib/dicom-fixture";
import { as, done, openChart } from "./helpers";

const files = (mrn: string, seed: number, n = 5) => phantomStudy(mrn, n, 128, seed).map((b, i) => ({ name: `slice-${i + 1}.dcm`, mimeType: "application/dicom", buffer: Buffer.from(b) }));

test("a DICOM study is uploaded and checked, scrolled and windowed in the viewer, then reported and signed", async ({ browser }) => {
  const nurse = await as(browser, "nurse");
  const id = await openChart(nurse, "Iyer", "imaging");
  const mrn = (await nurse.getByText(/MRN SH\d+/).first().innerText()).match(/SH\d+/)![0];

  // images that carry another patient's number are refused, and nothing is stored
  await nurse.getByLabel("DICOM files of one study").setInputFiles(files("SH0000000099", 31));
  await nurse.getByRole("button", { name: "Upload DICOM study" }).click();
  await expect(nurse.getByRole("alert").filter({ hasText: "different patient number" })).toBeVisible();
  await expect(nurse.getByRole("img", { name: /CT of CHEST/ })).toHaveCount(0);

  await nurse.getByLabel("DICOM files of one study").setInputFiles(files(mrn, 32));
  await nurse.getByRole("button", { name: "Upload DICOM study" }).click();
  await done(nurse, "5 images stored.");
  const canvas = nurse.getByRole("img", { name: "CT of CHEST, image 1 of 5" });
  await expect(canvas).toBeVisible();
  await expect(nurse.getByText(/128 × 128 pixels, 0\.7 mm per pixel/)).toBeVisible();
  // what is drawn is the phantom: black air in the corner, grey tissue in the middle, in the soft-tissue window stored in the file
  const shade = (x: number, y: number) => canvas.evaluate((c: HTMLCanvasElement, p) => c.getContext("2d")!.getImageData(p.x, p.y, 1, 1).data[0], { x, y });
  expect(await shade(2, 2)).toBe(0);
  const tissue = await shade(64, 30);
  expect(tissue).toBeGreaterThan(100);
  expect(tissue).toBeLessThan(160);
  expect(await shade(64, 89)).toBe(255); // the dense "spine"
  await expect(nurse.getByLabel("Level")).toHaveValue("40");
  await expect(nurse.getByLabel("Width", { exact: true })).toHaveValue("400");

  await nurse.getByRole("button", { name: "Next" }).click();
  await expect(nurse.getByRole("img", { name: "CT of CHEST, image 2 of 5" })).toBeVisible();
  await nurse.getByLabel(/Image 2 of 5/).press("ArrowRight"); // the slider works from the keyboard
  await expect(nurse.getByRole("img", { name: "CT of CHEST, image 3 of 5" })).toBeVisible();
  await nurse.getByRole("button", { name: "Lung" }).click();
  await expect(nurse.getByLabel("Level")).toHaveValue("-600");
  const lungWindow = await nurse.getByRole("img", { name: /image 3 of 5/ }).evaluate((c: HTMLCanvasElement) => c.getContext("2d")!.getImageData(64, 30, 1, 1).data[0]);
  expect(lungWindow).toBeGreaterThan(tissue); // soft tissue is brighter in a lung window
  const corner = () => nurse.getByRole("img", { name: /image 3 of 5/ }).evaluate((c: HTMLCanvasElement) => c.getContext("2d")!.getImageData(2, 2, 1, 1).data[0]);
  const air = await corner(); // air is dark grey, not black, in a lung window
  await nurse.getByRole("button", { name: "Invert" }).click();
  expect(Math.abs((await corner()) - (255 - air))).toBeLessThanOrEqual(1);
  await nurse.getByRole("button", { name: "Window from file" }).click();
  await expect(nurse.getByLabel("Level")).toHaveValue("40");
  await nurse.getByRole("button", { name: "Invert" }).click(); // back to the usual display for the picture kept as evidence
  await nurse.screenshot({ path: "test-results/evidence/dicom-viewer.png", fullPage: true });

  // uploading the same files again stores nothing twice; a nurse cannot sign a report
  await nurse.getByLabel("DICOM files of one study").setInputFiles(files(mrn, 32));
  await nurse.getByRole("button", { name: "Upload DICOM study" }).click();
  await done(nurse, "0 images stored, 5 already on file.");
  await expect(nurse.getByRole("button", { name: "Sign report" })).toHaveCount(0);
  await expect(nurse.getByText("Waiting for a physician's report.")).toBeVisible();

  const doctor = await as(browser, "doctor");
  await doctor.goto(`/patients/${id}?tab=imaging`);
  await doctor.getByLabel("Findings").fill("Synthetic phantom. Two symmetrical lucent regions and one dense posterior structure. No patient anatomy.");
  await doctor.getByRole("button", { name: "Sign report" }).click();
  await expect(doctor.getByRole("alert").filter({ hasText: "needs findings and an impression" })).toBeVisible(); // an incomplete report cannot be signed
  await doctor.getByLabel("Impression").fill("Test object for the viewer. Not a clinical study.");
  await doctor.getByRole("button", { name: "Sign report" }).click();
  await expect(doctor.getByText(/Reported and signed by Dr\. Meera Rao/)).toBeVisible();
  await doctor.reload();
  await expect(doctor.getByText("Test object for the viewer. Not a clinical study.")).toBeVisible();
  await expect(doctor.getByRole("button", { name: "Sign report" })).toHaveCount(0); // a signed report is final
  const bundle = await (await doctor.request.get(`/api/fhir/Patient/${id}/DiagnosticReport`)).json();
  expect(bundle.entry.map((e: { resource: { conclusion: string } }) => e.resource.conclusion)).toContain("Test object for the viewer. Not a clinical study.");
  await nurse.context().close();
  await doctor.context().close();
});

test("a colour picture stored as lossy JPEG and a slice packed with JPEG Lossless are filed and shown as they are", async ({ browser }) => {
  const nurse = await as(browser, "nurse");
  await openChart(nurse, "Sharma", "imaging");
  const mrn = (await nurse.getByText(/MRN SH\d+/).first().innerText()).match(/SH\d+/)![0];
  const uid = "2.25.9000004055", study = { patientId: mrn, studyUid: uid, modality: "US", bodyPart: "ABDOMEN", description: "Synthetic colour blocks, not a patient" };
  const upload = async (list: Uint8Array[]) => {
    await nurse.getByLabel("DICOM files of one study").setInputFiles(list.map((b, i) => ({ name: `image-${i + 1}.dcm`, mimeType: "application/dicom", buffer: Buffer.from(b) })));
    await nurse.getByRole("button", { name: "Upload DICOM study" }).click();
  };

  // a form that is still not read is refused by name, and nothing is stored
  await upload([writeDicom({ ...study, sopUid: `${uid}.1.9`, rows: 2, columns: 2, pixels: new Uint16Array(4), transferSyntax: "1.2.840.10008.1.2.4.90" })]);
  await expect(nurse.getByRole("alert").filter({ hasText: "File 1: This DICOM file is compressed with JPEG 2000, which this viewer does not read." })).toBeVisible();
  await expect(nurse.getByRole("img", { name: /Ultrasound of ABDOMEN/ })).toHaveCount(0);

  // 32 pixels square in four stripes of 8: red, green, blue, white, stored the way ultrasound machines store colour (luminance and two colour differences)
  const red = [76, 85, 255], green = [150, 44, 21], blue = [29, 255, 107], white = [255, 128, 128];
  const colour = writeDicom({ ...study, sopUid: `${uid}.1.1`, instanceNumber: 1, rows: 32, columns: 32, pixels: new Uint8Array(0), samplesPerPixel: 3, photometric: "YBR_FULL", transferSyntax: "1.2.840.10008.1.2.4.50", frame: flatJpeg(Array.from({ length: 16 }, (_, i) => [red, green, blue, white][i % 4]), 4), lossy: true });
  const slice = writeDicom({ ...study, sopUid: `${uid}.1.2`, instanceNumber: 2, rows: 64, columns: 64, pixels: phantomSlice(64, 2, 5), signed: true, windowCenter: 40, windowWidth: 400, transferSyntax: "1.2.840.10008.1.2.4.70" });
  await upload([colour, slice]);
  await done(nurse, "2 images stored.");

  const first = nurse.getByRole("img", { name: "Ultrasound of ABDOMEN, image 1 of 2" });
  await expect(first).toBeVisible();
  const at = (canvas: typeof first, x: number, y: number) => canvas.evaluate((c: HTMLCanvasElement, p) => [...c.getContext("2d")!.getImageData(p.x, p.y, 1, 1).data.slice(0, 3)], { x, y });
  const near = (got: number[], want: number[]) => got.forEach((v, i) => expect(Math.abs(v - want[i])).toBeLessThanOrEqual(3));
  await expect(nurse.getByText(/32 × 32 pixels/)).toBeVisible();
  near(await at(first, 4, 20), [255, 0, 0]);
  near(await at(first, 12, 20), [0, 255, 0]);
  near(await at(first, 20, 20), [0, 0, 255]);
  near(await at(first, 28, 20), [255, 255, 255]);
  // it says the picture is lossy, and offers no window for a colour picture
  await expect(nurse.getByText("Lossy compression.")).toBeVisible();
  await expect(nurse.getByText(/A colour image is shown as stored: window and level do not apply\./)).toBeVisible();
  await expect(nurse.getByLabel("Level")).toHaveCount(0);
  await expect(nurse.getByRole("button", { name: "Window from file" })).toHaveCount(0);
  await nurse.getByRole("button", { name: "Invert" }).click();
  near(await at(first, 4, 20), [0, 255, 255]);
  await nurse.getByRole("button", { name: "Invert" }).click();
  near(await at(first, 4, 20), [255, 0, 0]);
  await nurse.screenshot({ path: "test-results/evidence/dicom-colour-jpeg.png", fullPage: true });

  // the second image is greyscale, packed without loss: the same phantom values as an unpacked file, with its window, and no lossy notice
  await nurse.getByRole("button", { name: "Next" }).click();
  const second = nurse.getByRole("img", { name: "Ultrasound of ABDOMEN, image 2 of 2" });
  await expect(second).toBeVisible();
  await expect(nurse.getByText(/64 × 64 pixels/)).toBeVisible();
  await expect(nurse.getByLabel("Level")).toHaveValue("40");
  await expect(nurse.getByText("Lossy compression.")).toHaveCount(0);
  expect((await at(second, 1, 1))[0]).toBe(0); // air
  const tissue = (await at(second, 32, 15))[0];
  expect(tissue).toBeGreaterThan(100);
  expect(tissue).toBeLessThan(160);
  expect((await at(second, 32, 44))[0]).toBe(255); // the dense "spine"
  await nurse.screenshot({ path: "test-results/evidence/dicom-jpeg-lossless.png", fullPage: true });
  await nurse.context().close();
});
