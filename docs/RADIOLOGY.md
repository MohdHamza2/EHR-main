# Imaging and radiology

What the imaging module does, what was checked, and where it stops. The AI part is experimental and off by default.

## The workflow

1. **File a study** from the Imaging tab of a chart. Nurses and physicians can file; other roles have no imaging tab.
   - *Pictures*: up to 3 PNG or JPEG files of 5 MB each (an export from a viewer, or a photograph of a film).
   - *DICOM*: the original files of one study, 8 MB a file, up to 200 images a study. A large series is added over several uploads.
2. **Look at it** in the browser. DICOM studies open in a viewer with image-by-image scrolling (buttons, slider, keyboard), window level and width (drag on the image or type the numbers), CT presets (soft tissue, lung, bone, brain), the window stored in the file, invert, and a larger view.
3. **Report it.** A physician writes findings and an impression and signs. A report needs both parts, only a physician can sign, and a signed report is final: nothing can be added to or removed from the study afterwards.
4. **Share it.** The study and its report are part of the FHIR export as `ImagingStudy` and `DiagnosticReport`. A reported study can be billed once from the invoice screen.

## Checks made when DICOM files arrive

- The file must be a real DICOM Part 10 file with single-frame pixel data, greyscale or (since 1.41) colour. It may be uncompressed, packed with RLE Lossless (since 1.6), or packed with JPEG Lossless or lossy JPEG (since 1.41). Anything else is refused with a plain message that names the form: JPEG 2000, JPEG-LS, 12-bit lossy JPEG, palette colour, 16-bit colour, colour RLE, the retired big-endian form, multi-frame, or a bit depth other than 8 or 16.
- JPEG data is walked from start to end before it is decoded: one frame and one scan, tables of the right length, restart markers in order and as many as the picture size calls for, and the end marker where the data ends. The picture size and bit depth in the JPEG data must agree with the DICOM header. A file that fails any of these is refused whole; nothing is stored and nothing is shown half-drawn.
- The patient number inside the files must equal the record number of the chart they are uploaded to. Files for another patient are refused and nothing is stored.
- Files with the patient number removed are accepted only when the person ticks a box saying they checked the files belong to this patient.
- All files in one upload must belong to one study. A study already filed under one patient cannot be filed under another.
- An image already on file is skipped, so uploading the same files twice stores nothing twice.
- Type (CT, MRI, X-ray, ultrasound), body part, date and description are read from the files, not typed.

## How pictures are drawn

Pixel values are converted with the rescale slope and intercept in the file and shown with the DICOM linear window function (PS3.3 C.11.2.1.2). The code is in `src/lib/dicom.ts` with tests in `src/lib/dicom.test.ts`. The viewer says on screen that it is **not a certified diagnostic display**: report from the diagnostic workstation where there is one.

**Colour (1.41).** A colour image is drawn as stored. Window level, width and the CT presets mean nothing for colour and are hidden; Invert still works. Luminance-and-colour files (YBR_FULL) are converted with the equations in PS3.3 C.7.6.3.1.2. Inside JPEG data, the stream's own marker says how its colours are stored; without one, the DICOM header does (PS3.5 8.2.1). When the two contradict each other the file is refused. The screen is not colour-calibrated.

**Lossy images (1.41).** An image packed with lossy JPEG, or marked by its file as having been through a lossy step earlier, carries an amber notice in the viewer: fine detail may differ from what was acquired and cannot be restored.

**JPEG Lossless (1.41)** is decoded by code in `src/lib/dicom.ts` written from ITU-T T.81 Annex H: all seven predictors, 2 to 16 bits, restart markers, greyscale and colour. Lossy JPEG is decoded by jpeg-js (see `THIRD-PARTY-NOTICES.md`).

**What damage is and is not caught.** JPEG has no checksum. A stream that was cut short, lost bytes, or was padded is refused, because the picture no longer ends where the data ends or a value no longer fits the bit depth. A stream in which bits were changed, but which still decodes to a whole picture, cannot be told from the original: in the reviewer's measurements most such changes passed. The uncompressed and RLE forms have the same weakness. Since 1.42 the fingerprint below catches such a change made after the file was filed. A file that was already changed when it arrived is filed as it came.

## The fingerprint of a stored file

Since 1.42 every stored image, scan file or picture, carries a keyed fingerprint taken at the moment it is filed.

- **What it covers.** The file's bytes; the patient and the study it is filed under; for a scan file, which image it is and its place in the series; and the study's label: kind of scan, body part, date and reason. None of these change after filing, so a file moved to another patient or study, or a study relabelled from left to right, no longer matches.
- **When it is checked.** Every time an image is opened, and before an image is sent to the image model. A file that does not match, or that has no fingerprint, is not shown and not sent. The viewer gives the reason; the other images of the study are still shown.
- **What the administrator sees.** Each refusal is an audit entry marked as a failure that names the image ("image ... does not match its fingerprint and was not shown", or "has no fingerprint"). One refused image usually means that file was damaged or changed: upload the study again from the scanner or the archive. **Every** image refused at once means the key changed: see "If DATA_KEY was lost or changed" in [DEPLOYMENT.md](DEPLOYMENT.md).
- **Images filed before 1.42.** They get their fingerprint once, at the first start of the server on 1.42, and the audit trail keeps an entry ("imaging.seal") with the count. After that entry exists, a file without a fingerprint is never given one. If a later start finds such files it says so in the server's log ("... stored image(s) have no fingerprint, although fingerprints were taken at an earlier start"): that means an older copy of the app filed them during an upgrade, or the database was edited. They stay refused.
- **What it does not do.** It does not say a file was right when it arrived, only that it has not changed since. It does not cover the report, an image that was deleted, or a picture copied over another picture of the same study. A file is checked when it is opened; nothing yet checks the whole store in one run. Someone who can write the database, and removes the start-up entry from the audit trail together with every later entry, gets files without a fingerprint accepted at the next start; a receipt of the audit trail kept outside the database shows that.

## Audit

Filing, opening a study, looking at its images (one entry per person per study per 10 minutes), signing a report and removing a study filed by mistake are all written to the audit log, and the patient sees them in "Who has seen my record".

## AI draft reports (experimental)

Off unless `AI_VISION_MODEL` names an image-capable model on the configured endpoint. When on, a physician can ask for a draft: up to three images spread evenly through the study are sent to the model, and the draft appears in the report boxes marked as an AI draft. It is never saved or signed by itself; the physician edits it, signs it, and can mark it usable or wrong, which is counted on the AI quality page. Images go only to a local endpoint unless the clinic has explicitly allowed otherwise.

**This has never been run on a real X-ray, CT or MRI.** It was run on synthetic test pictures only, where the model correctly said there was nothing to report. No accuracy claim is made. Candidate models, their licences and hardware needs are compared in [BENCHMARK.md](BENCHMARK.md) and [AI.md](AI.md). Medical image models such as MedGemma have terms that the clinic must accept itself.

## How it was tested

- 8 unit tests for the DICOM reader and window function, including crafted files (compressed, deflated, colour, truncated), and 6 database tests for upload rules, including two uploads of one study at the same moment.
- A browser test uploads a 5-image synthetic CT study, checks that the wrong patient's files are refused, reads pixel shades off the screen in three windows, scrolls by button and keyboard, re-uploads the same files, and has a physician sign the report (`tests/e2e/03-imaging.spec.ts`).
- **Real scans (1.6).** `scripts/check-dicom-samples.ts` ran the reader over files kept outside the repository: one X-ray, one CT and one MR series (22 images) from the de-identified set of TCIA's Pseudo-PHI-DICOM-Data, all read; and nine pydicom test files, where the same MR slice stored explicit, implicit and RLE-packed gave identical values and five unsupported files were refused with their reason. The RLE reader also has unit tests with damaged frames. Nobody compared the pictures with a diagnostic workstation.
  Data citation: Rutherford, M., Mun, S.K., Levine, B., Bennett, W.C., Smith, K., Farmer, P., Jarosz, Q., Wagner, U., Farahani, K., Prior, F. (2021). *A DICOM dataset for evaluation of medical image de-identification (Pseudo-PHI-DICOM-Data)*. The Cancer Imaging Archive. https://doi.org/10.7937/s17z-r072 (CC BY 4.0). pydicom test files: https://github.com/pydicom/pydicom (MIT).
- **Colour and JPEG (1.41).** 25 more unit tests for the reader (35 in all), built on streams written by the test suite itself: every predictor at 8, 12 and 16 bits, restart markers, hand-written streams with codes of different lengths, and cut, padded, relabelled and crafted streams that must be refused. In 62 switch-off checks on the reader's rules, 58 fail a test and the other four are backed by a second rule. The same streams were decoded by an independent decoder with the same values (apart from that decoder's own known faults). Two database tests and one browser test cover filing and viewing.
- **Real files (1.41).** 18 more pydicom test files (MIT, from https://github.com/pydicom/pydicom and https://github.com/pydicom/pydicom-data), kept outside the repository with their licences. Of the 27 now held, 19 are read and 8 refused with the reason. A JPEG Lossless colour file gives exactly the values of its uncompressed twin. The 8-bit JPEG Lossless ultrasound is byte-for-byte what ffmpeg decodes. A plane-by-plane colour file equals its pixel-by-pixel twin. Lossy files differ from their originals by at most 6 in 255. The one 16-bit JPEG Lossless file (a bone scan) gives a clean picture that matches a lossy copy of the same scan closely (correlation 0.95); there was no exact reference for it.
- **Fingerprints (1.42).** Seven database tests: one changed bit in a scan file and in a picture; a file moved to another study or patient, relabelled, or put elsewhere in its series; a study moved or relabelled; a file with no fingerprint before and after the first start; the recovery run; and the image model never being sent a changed file (the call to the model is replaced, no model runs). 26 rules were each switched off in turn and each fails a test. A browser test changes one stored slice and one stored picture in the database and checks the refusals on screen. Not tested: a file the database cannot read during the start-up step.
- Synthetic test images come from `npx tsx scripts/make-sample-dicom.ts <record number>`. No identifiable patient image was used anywhere.

## Not built

- Multi-frame files such as cine loops, JPEG 2000, JPEG-LS, 12-bit lossy JPEG and palette colour. Export those uncompressed, or see the roadmap.
- A few valid but unusual JPEG layouts are refused: a fill byte before the end marker, a JPEG Lossless stream whose single component carries a sampling factor, a restart interval longer than the picture, progressive and multi-scan JPEG. A JPEG Lossless file whose values do not fit the bit depth it declares is refused as damaged.
- A signed file packed with JPEG Lossless whose DICOM header and JPEG data disagree about the bits stored is refused, because the sign of its values could not be told.
- Query and retrieve (QIDO-RS, WADO-RS) and DICOM network services (C-STORE). Since 1.3 a gateway can send studies in over DICOMweb (see [INTEROPERABILITY.md](INTEROPERABILITY.md)); this was tested with synthetic studies built by the test suite, never with a real scanner, gateway or PACS.
- Measurements, annotations, side-by-side comparison with earlier studies, 3D or multi-plane views.
- Images are stored in the database (`// shortcut` in `src/server/imaging.ts`); move them to object storage before volumes grow.
