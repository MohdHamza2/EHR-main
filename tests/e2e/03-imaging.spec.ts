// Workflow 5: a DICOM study is filed, viewed, reported and signed. Synthetic phantom images only.
// Then: a colour picture stored as lossy JPEG and a slice packed with JPEG Lossless are filed and shown.
// Then: clips (several frames in one file) are filed, stepped through and played.
import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { flatJpeg, phantomSlice, phantomStudy, writeDicom } from "../../src/lib/dicom-fixture";
import { greyPng } from "../../src/lib/png";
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

  // The connection drops on the first sending: the part is sent again by itself, and the study is filed once
  let sendings = 0;
  await nurse.route("**/api/imaging/upload", (route) => (sendings++ ? route.continue() : route.abort("connectionreset")));
  await nurse.getByLabel("DICOM files of one study").setInputFiles(files(mrn, 32));
  await nurse.getByRole("button", { name: "Upload DICOM study" }).click();
  await expect(nurse.getByRole("button", { name: "Did not go through. Sending it again…" })).toBeDisabled();
  await done(nurse, "5 images stored.");
  expect(sendings).toBe(2);
  await nurse.unroute("**/api/imaging/upload");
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
  await expect(nurse.getByRole("alert").filter({ hasText: "image-1.dcm: This DICOM file is compressed with JPEG 2000, which this viewer does not read." })).toBeVisible();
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

test("a clip is filed as one image, stepped through frame by frame and played, and the screen says only what is true of the picture on it", async ({ browser }) => {
  const nurse = await as(browser, "nurse");
  await openChart(nurse, "Sharma", "imaging");
  const mrn = (await nurse.getByText(/MRN SH\d+/).first().innerText()).match(/SH\d+/)![0];
  const uid = "2.25.9000005700", study = { patientId: mrn, studyUid: uid, modality: "US", bodyPart: "HEART", description: "Synthetic moving stripes, not a patient", rows: 32, columns: 32 };
  // frame k is black with one white stripe, 8 pixels wide, that stands k places from the left
  const stripes = (n: number, white: number) => Array.from({ length: n * 32 * 32 }, (_, i) => (Math.floor((i % 32) / 8) === Math.floor(i / 1024) ? white : 0));
  const grey = writeDicom({ ...study, sopUid: `${uid}.1.1`, instanceNumber: 1, frames: 4, pixels: Uint16Array.from(stripes(4, 1000)), windowCenter: 500, windowWidth: 1000, frameTime: 500 });
  const colour = writeDicom({ ...study, sopUid: `${uid}.1.2`, instanceNumber: 2, frames: 3, pixels: Uint8Array.from(stripes(3, 255).flatMap((v) => [v, 0, 0])), samplesPerPixel: 3, photometric: "RGB", transferSyntax: "1.2.840.10008.1.2.5", cineRate: 25 });
  const fast = writeDicom({ ...study, sopUid: `${uid}.1.3`, instanceNumber: 3, frames: 4, pixels: Uint16Array.from(stripes(4, 1000)), windowCenter: 500, windowWidth: 1000, frameTime: 1, transferSyntax: "1.2.840.10008.1.2.4.70", splitFrames: true });
  // no window in the file, and a first frame that is all black: the second is grey on the left and brighter on the right
  const dark = writeDicom({ ...study, sopUid: `${uid}.1.4`, instanceNumber: 4, frames: 2, pixels: Uint8Array.from({ length: 2 * 1024 }, (_, i) => (i < 1024 ? 0 : i % 32 < 16 ? 100 : 200)) });
  const upload = async (list: Uint8Array[]) => {
    await nurse.getByLabel("DICOM files of one study").setInputFiles(list.map((b, i) => ({ name: `clip-${i + 1}.dcm`, mimeType: "application/dicom", buffer: Buffer.from(b) })));
    await nurse.getByRole("button", { name: "Upload DICOM study" }).click();
  };

  // a clip whose last frame is damaged is refused whole, with the frame named
  const packed = flatJpeg([[0], [255], [100], [201]], 2);
  await upload([writeDicom({ ...study, sopUid: `${uid}.1.9`, rows: 16, columns: 16, pixels: new Uint8Array(0), transferSyntax: "1.2.840.10008.1.2.4.50", frames: 2, packedFrames: [packed, packed.slice(0, -4)] })]);
  await expect(nurse.getByRole("alert").filter({ hasText: "clip-1.dcm, frame 2: The JPEG data in this DICOM file is damaged" })).toBeVisible();
  await expect(nurse.getByRole("img", { name: /Ultrasound of HEART/ })).toHaveCount(0);

  await upload([grey, colour, fast, dark]);
  await done(nurse, "4 images stored.");
  const canvas = nurse.getByRole("img", { name: /^Ultrasound of HEART, image \d of 4, frame \d of \d$/ });
  // the page shows another study of this patient too: every control is looked for inside this study's viewer
  const viewer = canvas.locator("xpath=ancestor::div[contains(@class,'space-y-2')][1]");
  const at = (x: number) => canvas.evaluate((c: HTMLCanvasElement, px) => [...c.getContext("2d")!.getImageData(px, 16, 1, 1).data.slice(0, 3)], x);
  const stripe = async () => { const lit: number[] = []; for (const k of [0, 1, 2, 3]) if ((await at(k * 8 + 4))[0] === 255) lit.push(k); return lit; };
  const play = viewer.getByRole("button", { name: "Play", exact: true }), pause = viewer.getByRole("button", { name: "Pause", exact: true });
  const frames = viewer.getByRole("slider", { name: /^Frame \d of \d$/ }), images = viewer.getByRole("slider", { name: /^Image \d of 4/ });
  const slower = viewer.getByText("Playing slower than recorded.");
  // While a clip plays, the frame on screen is asked for many times a second: a slower question could keep missing the frame it waits for
  const frameShown = (want: RegExp) => expect.poll(() => canvas.getAttribute("aria-label"), { intervals: [40], timeout: 15_000 }).toMatch(want);

  // the first clip opens on its first frame, and says how many frames it has and how fast the file says they go
  await expect(canvas).toHaveAccessibleName("Ultrasound of HEART, image 1 of 4, frame 1 of 4");
  await expect(viewer.getByText(/A clip of 4 frames: Play shows them at the speed stored in the file \(2 a second\)\./)).toBeVisible();
  await expect(viewer.getByText(/The file stores no window/)).toHaveCount(0);
  expect(await stripe()).toEqual([0]);
  // the arrow keys on the frame slider step through it
  await frames.focus();
  await nurse.keyboard.press("ArrowRight");
  await nurse.keyboard.press("ArrowRight");
  await expect(canvas).toHaveAccessibleName("Ultrasound of HEART, image 1 of 4, frame 3 of 4");
  expect(await stripe()).toEqual([2]);
  await expect(viewer.getByLabel("Level")).toHaveValue("500"); // a greyscale clip keeps its window controls

  // Play moves through the frames and comes round to the first again
  await play.click();
  await frameShown(/frame 4 of 4$/);
  await frameShown(/frame 1 of 4$/);
  await frameShown(/frame 2 of 4$/);
  // Pause holds the frame it is on, and the picture on screen is the frame the label names
  await pause.click();
  const held = await canvas.getAttribute("aria-label");
  expect(await stripe()).toEqual([Number(held!.match(/frame (\d)/)![1]) - 1]);
  await nurse.waitForTimeout(1200);
  await expect(canvas).toHaveAccessibleName(held!);
  await expect(slower).toHaveCount(0);
  await nurse.screenshot({ path: "test-results/evidence/dicom-clip.png", fullPage: true });

  // Moving to the next image while this one plays leaves the playing behind. It is a colour clip packed with RLE; a rate
  // for display is all the file gives, and that is not called its recorded speed.
  await play.click();
  await frameShown(/frame [^1] of 4$/);
  await viewer.getByRole("button", { name: "Next" }).click();
  await expect(canvas).toHaveAccessibleName("Ultrasound of HEART, image 2 of 4, frame 1 of 3");
  await expect(play).toBeVisible();
  await expect(pause).toHaveCount(0);
  // and coming back to the first finds it at its first frame, standing still, with no notice: it does not take up where it was left
  await viewer.getByRole("button", { name: "Previous" }).click();
  await expect(canvas).toHaveAccessibleName("Ultrasound of HEART, image 1 of 4, frame 1 of 4");
  await expect(play).toBeVisible();
  await nurse.waitForTimeout(1200);
  await expect(canvas).toHaveAccessibleName("Ultrasound of HEART, image 1 of 4, frame 1 of 4");
  await expect(pause).toHaveCount(0);
  await expect(slower).toHaveCount(0);
  await viewer.getByRole("button", { name: "Next" }).click();
  await expect(canvas).toHaveAccessibleName("Ultrasound of HEART, image 2 of 4, frame 1 of 3");
  await expect(viewer.getByText(/3 frames in one file\. The file does not state one speed for them: Play shows 10 a second, which is not a recorded speed\./)).toBeVisible();
  expect([await at(4), await at(12)]).toEqual([[255, 0, 0], [0, 0, 0]]);
  await nurse.waitForTimeout(700);
  await expect(canvas).toHaveAccessibleName("Ultrasound of HEART, image 2 of 4, frame 1 of 3"); // it really is standing still
  // played, it moves, and is never said to be slower than a recording it has no speed for
  await play.click();
  await frameShown(/frame 3 of 3$/);
  await frameShown(/frame 1 of 3$/);
  await pause.click();
  await expect(slower).toHaveCount(0);
  await frames.focus();
  await nurse.keyboard.press("End");
  await expect(canvas).toHaveAccessibleName("Ultrasound of HEART, image 2 of 4, frame 3 of 3");
  expect([await at(4), await at(20)]).toEqual([[0, 0, 0], [255, 0, 0]]);
  await expect(viewer.getByLabel("Level")).toHaveCount(0);

  // While another image is on its way, what is written still describes the picture on screen, and its frames cannot be moved
  let arrive = () => {};
  const held4 = new Promise<void>((go) => { arrive = go; });
  await nurse.route("**/api/imaging/*", async (route) => { await held4; await route.continue(); });
  await images.focus();
  await nurse.keyboard.press("End"); // the fourth image: it was not fetched ahead, as the third was
  await expect(viewer.getByText("Image 2 of 4, loading image 4…")).toBeVisible();
  await expect(canvas).toHaveAccessibleName("Ultrasound of HEART, image 2 of 4, frame 3 of 3");
  expect([await at(4), await at(20)]).toEqual([[0, 0, 0], [255, 0, 0]]);
  await expect(frames).toBeDisabled();
  await expect(play).toBeDisabled();
  await expect(viewer.getByRole("button", { name: "Invert" })).toBeDisabled();
  arrive();
  await expect(canvas).toHaveAccessibleName("Ultrasound of HEART, image 4 of 4, frame 1 of 2");
  await nurse.unroute("**/api/imaging/*");
  await expect(viewer.getByText("Image 4 of 4", { exact: true })).toBeVisible();

  // The fourth stores no window and opens on a black frame. Its second frame is not washed out to white: both greys can be told apart.
  await expect(viewer.getByText(/2 frames in one file\./)).toBeVisible();
  await expect(viewer.getByText(/The file stores no window: brightness is set from the range of the frames shown so far/)).toBeVisible();
  await frames.focus();
  await nurse.keyboard.press("ArrowRight");
  await expect(canvas).toHaveAccessibleName("Ultrasound of HEART, image 4 of 4, frame 2 of 2");
  const [left, right] = [(await at(4))[0], (await at(28))[0]];
  expect(left).toBeGreaterThan(100);
  expect(left).toBeLessThan(160);
  expect(right).toBe(255);

  // the third says a thousand frames a second, which no screen draws: it plays, and says it is slower than recorded
  await viewer.getByRole("button", { name: "Previous" }).click();
  await expect(canvas).toHaveAccessibleName("Ultrasound of HEART, image 3 of 4, frame 1 of 4");
  expect(await stripe()).toEqual([0]);
  await play.click();
  await expect(viewer.getByRole("status").filter({ hasText: "Playing slower than recorded." })).toBeVisible();
  await pause.click();
  // going to another image leaves the notice behind
  await viewer.getByRole("button", { name: "Previous" }).click();
  await expect(canvas).toHaveAccessibleName("Ultrasound of HEART, image 2 of 4, frame 1 of 3");
  await expect(slower).toHaveCount(0);
  await nurse.context().close();
});

test("an image that changed in storage is refused with the reason, in the viewer and as a picture, and the others are still shown", async ({ browser }) => {
  // this test changes stored files directly, as a fault in storage would: only ever in the browser tests' own database
  if (!/_e2e$/.test(new URL(process.env.DATABASE_URL!).pathname)) throw new Error("Refusing to change stored files outside the browser tests' database.");
  const db = new PrismaClient();
  try {
    // the servers under test took the fingerprints of earlier files when they started: without that step an upgraded clinic would be refused every old image
    expect(await db.auditEvent.count({ where: { action: "imaging.seal", userName: "server start-up (image fingerprints)" } })).toBeGreaterThanOrEqual(1);
    const nurse = await as(browser, "nurse");
    await openChart(nurse, "Sharma", "imaging");
    const mrn = (await nurse.getByText(/MRN SH\d+/).first().innerText()).match(/SH\d+/)![0];
    const uid = "2.25.9000004057";
    const slices = [1, 2].map((n) => writeDicom({ patientId: mrn, studyUid: uid, sopUid: `${uid}.1.${n}`, instanceNumber: n, modality: "MR", bodyPart: "KNEE", description: "Synthetic phantom, not a patient", rows: 64, columns: 64, pixels: phantomSlice(64, n, 5), signed: true, windowCenter: 40, windowWidth: 400 }));
    await nurse.getByLabel("DICOM files of one study").setInputFiles(slices.map((b, i) => ({ name: `knee-${i + 1}.dcm`, mimeType: "application/dicom", buffer: Buffer.from(b) })));
    await nurse.getByRole("button", { name: "Upload DICOM study" }).click();
    await done(nurse, "2 images stored.");
    await nurse.getByLabel("Body part").fill("Left wrist");
    await nurse.getByLabel("Pictures").setInputFiles([1, 2].map((n) => ({ name: `wrist-${n}.png`, mimeType: "image/png", buffer: greyPng(Uint8Array.from({ length: 64 * 64 }, (_, i) => (i * n) % 256), 64, 64) })));
    await nurse.getByRole("button", { name: "File study" }).click();

    // as filed, everything is shown and nothing is refused
    const knee = nurse.getByRole("article").filter({ has: nurse.getByRole("heading", { name: "MRI: KNEE" }) });
    const wrist = nurse.getByRole("article").filter({ has: nurse.getByRole("heading", { name: "X-ray: Left wrist" }) });
    const refusal = /This image could not be matched to the fingerprint taken when it was filed, so it is not shown\. Tell the administrator: the file may have changed in storage\./;
    await knee.scrollIntoViewIfNeeded(); // a study is fetched when it comes near the screen
    await expect(knee.getByRole("img", { name: "MRI of KNEE, image 1 of 2" })).toBeVisible();
    await expect(knee.getByText(/64 × 64 pixels/)).toBeVisible();
    await expect(wrist.getByRole("img")).toHaveCount(2);
    for (const picture of await wrist.getByRole("img").all()) await expect.poll(() => picture.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(64); // loaded, not merely present
    await expect(nurse.getByRole("alert").filter({ hasText: refusal })).toHaveCount(0);

    // one bit changes in the second slice and in the first picture
    const flip = async (where: object) => {
      const im = await db.imagingImage.findFirstOrThrow({ where, select: { id: true, bytes: true } });
      const changed = Buffer.from(im.bytes); changed[changed.length - 1] ^= 1;
      await db.imagingImage.update({ where: { id: im.id }, data: { bytes: changed } });
    };
    await flip({ sopInstanceUid: `${uid}.1.2` });
    const first = await db.imagingImage.findFirstOrThrow({ where: { study: { bodyPart: "Left wrist", source: "PICTURE" } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true } });
    await flip({ id: first.id });
    await nurse.reload();

    // the first slice is shown; the second is refused in words, with nothing drawn; going back shows the first again
    await knee.scrollIntoViewIfNeeded(); // a study is fetched when it comes near the screen
    await expect(knee.getByRole("img", { name: "MRI of KNEE, image 1 of 2" })).toBeVisible();
    await expect(knee.getByText(/64 × 64 pixels/)).toBeVisible();
    await expect(knee.getByRole("alert")).toHaveCount(0);
    await knee.getByRole("button", { name: "Next" }).click();
    await expect(knee.getByRole("alert")).toHaveText(refusal);
    // "Try again" asks the server again, which refuses again: nothing is remembered from the first answer
    const asked = nurse.waitForResponse((r) => /\/api\/imaging\/[^/]+$/.test(r.url()) && r.status() === 409);
    await knee.getByRole("button", { name: "Try again" }).click();
    await asked;
    await expect(knee.getByRole("alert")).toHaveText(refusal);
    await expect(knee.getByText(/64 × 64 pixels/)).toHaveCount(0);
    expect(await knee.getByRole("img", { name: "MRI of KNEE, image 2 of 2" }).evaluate((c: HTMLCanvasElement) => { const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data; return d.every((v) => v === 0); })).toBe(true);
    // the changed picture gives its reason in the picture's place, and the other picture is still there
    await expect(wrist.getByRole("alert")).toHaveText(refusal);
    await expect(wrist.getByRole("alert")).toContainText("X-ray of Left wrist, picture 1 of 2:"); // it says which picture
    await expect(wrist.getByRole("img")).toHaveCount(1);
    await expect(wrist.getByRole("img", { name: "X-ray of Left wrist, picture 2 of 2" })).toBeVisible();
    await nurse.screenshot({ path: "test-results/evidence/image-changed-in-storage.png", fullPage: true });
    await knee.getByRole("button", { name: "Previous" }).click();
    await expect(knee.getByRole("alert")).toHaveCount(0);
    await expect(knee.getByText(/64 × 64 pixels/)).toBeVisible();
    await nurse.context().close();
  } finally {
    await db.$disconnect();
  }
});

test("a clip larger than one request is sent in pieces, carries on after a broken connection, and is filed and played to its last frame; the upload answers only this site's signed-in staff", async ({ browser }) => {
  test.setTimeout(180_000); // two uploads of 21 MB, and a view of it
  const nurse = await as(browser, "nurse");
  await openChart(nurse, "Sharma", "imaging");
  const mrn = (await nurse.getByText(/MRN SH\d+/).first().innerText()).match(/SH\d+/)![0];
  const uid = "2.25.9000005810", frames = 80, side = 512, study = { patientId: mrn, studyUid: uid, modality: "US", bodyPart: "LIVER", description: "Synthetic grey steps, not a patient" };
  const pixels = new Uint8Array(frames * side * side);
  for (let k = 0; k < frames; k++) pixels.fill(k * 3, k * side * side, (k + 1) * side * side); // frame k is one grey, three steps brighter than the one before
  const clip = Buffer.from(writeDicom({ ...study, sopUid: `${uid}.1`, instanceNumber: 1, rows: side, columns: side, frames, pixels, windowCenter: 128, windowWidth: 256, frameTime: 40 }));
  expect(clip.length).toBeGreaterThan(20 * 1024 * 1024); // more than the 16 MB at which a form, or the proxy, would cut it short

  // The clip is larger than one part, so it goes in pieces of 4 MB: six of them. The connection breaks at the fourth piece,
  // every time it is tried. The form gives that piece up and says so; the file stays chosen.
  const pieces: number[] = [], fourth = /\/api\/imaging\/upload\/piece\?.*index=3/;
  nurse.on("request", (r) => { const piece = /\/api\/imaging\/upload\/piece\?.*index=(\d+)/.exec(r.url()); if (piece) pieces.push(Number(piece[1])); });
  await nurse.route(fourth, (route) => route.abort("connectionreset"));
  await nurse.getByLabel("DICOM files of one study").setInputFiles([{ name: "liver-clip.dcm", mimeType: "application/dicom", buffer: clip }]);
  await nurse.getByRole("button", { name: "Upload DICOM study" }).click();
  await expect(nurse.getByRole("button", { name: /^(Sending piece \d of 6…|Did not go through\. Trying piece 4 of 6 again…)$/ })).toBeDisabled();
  await expect(nurse.getByRole("button", { name: "Did not go through. Trying piece 4 of 6 again…" })).toBeDisabled({ timeout: 30_000 });
  await expect(nurse.getByRole("alert").filter({ hasText: "liver-clip.dcm" })).toHaveText("liver-clip.dcm could not be sent: the connection was lost, or the server did not answer. It was not filed. Check the connection, leave the files chosen and press the upload button again: the pieces that have arrived are not sent again.", { timeout: 60_000 });
  expect(pieces).toEqual([0, 1, 2, 3, 3, 3, 3]); // the piece was tried four times, and nothing after it was sent
  // The connection is back. Pressing the button again sends only what had not arrived, and the file is joined and filed.
  await nurse.unroute(fourth);
  const joined = nurse.waitForRequest((r) => r.url().endsWith("/api/imaging/upload") && r.method() === "POST");
  await nurse.getByRole("button", { name: "Upload DICOM study" }).click();
  expect(Number((await (await joined).allHeaders())["content-length"])).toBeLessThan(2000); // the request that has them joined carries no file
  await expect(nurse.getByRole("status").filter({ hasText: "stored" })).toHaveText("1 image stored.", { timeout: 60_000 });
  expect(pieces.slice(7)).toEqual([3, 4, 5]);

  // A study is fetched when it comes near the screen. The upload form is at the foot of the page and the new study at its head:
  // until someone scrolls up to it, it has not been fetched.
  await expect(nurse.getByRole("img", { name: "Ultrasound of LIVER, image 1 of 1, not loaded yet" })).toBeVisible();
  await nurse.waitForTimeout(1500);
  await expect(nurse.getByRole("img", { name: "Ultrasound of LIVER, image 1 of 1, not loaded yet" })).toBeVisible();
  await nurse.getByRole("heading", { name: "Ultrasound: LIVER" }).scrollIntoViewIfNeeded();
  const canvas = nurse.getByRole("img", { name: /^Ultrasound of LIVER, image 1 of 1, frame 1 of 80$/ });
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  const viewer = canvas.locator("xpath=ancestor::div[contains(@class,'space-y-2')][1]");
  await expect(viewer.getByText(/A clip of 80 frames: Play shows them at the speed stored in the file \(25 a second\)/)).toBeVisible();
  const grey = () => nurse.getByRole("img", { name: /^Ultrasound of LIVER/ }).evaluate((c: HTMLCanvasElement) => c.getContext("2d")!.getImageData(c.width / 2, c.height / 2, 1, 1).data[0]);
  expect(await grey()).toBeLessThan(3);
  await viewer.getByLabel(/^Frame \d+ of 80$/).focus();
  await nurse.keyboard.press("End");
  await expect(nurse.getByRole("img", { name: "Ultrasound of LIVER, image 1 of 1, frame 80 of 80" })).toBeVisible();
  expect(Math.abs((await grey()) - 79 * 3)).toBeLessThan(3); // the last frame's own grey: the whole file arrived
  await nurse.screenshot({ path: "test-results/evidence/large-clip.png", fullPage: true });

  // the same upload again stores nothing twice
  await nurse.getByLabel("DICOM files of one study").setInputFiles([{ name: "liver-clip.dcm", mimeType: "application/dicom", buffer: clip }]);
  await nurse.getByRole("button", { name: "Upload DICOM study" }).click();
  await expect(nurse.getByRole("status").filter({ hasText: "stored" })).toHaveText("0 images stored, 1 already on file.", { timeout: 60_000 });

  // The route is not behind the proxy, so it answers for itself: nothing from another site, nothing without a session, nothing for a role that may not file images
  const origin = new URL(nurse.url()).origin, id = nurse.url().match(/patients\/([^/?]+)/)![1];
  const post = (who: { request: typeof nurse.request }, from?: string) => who.request.post("/api/imaging/upload", { headers: from ? { origin: from } : {}, multipart: { patientId: id, files: { name: "x.dcm", mimeType: "application/dicom", buffer: Buffer.from("not a scan") } } });
  expect((await post(nurse, "https://elsewhere.example")).status()).toBe(403);
  expect((await post(nurse)).status()).toBe(403); // no origin stated
  const own = await post(nurse, origin);
  expect(own.status()).toBe(400);
  expect((await own.json()).error).toContain("File 1: This is not a DICOM file");
  const desk = await as(browser, "frontdesk");
  expect((await post(desk, origin)).status()).toBe(403);
  const nobody = await browser.newContext({ baseURL: origin });
  expect((await nobody.request.post("/api/imaging/upload", { headers: { origin }, multipart: { patientId: id } })).status()).toBe(401);
  await nobody.close();
  await desk.context().close();
  await nurse.context().close();
});
