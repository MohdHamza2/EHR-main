# Imaging and radiology

What the imaging module does, what was checked, and where it stops. The AI part is experimental and off by default.

## The workflow

1. **File a study** from the Imaging tab of a chart. Nurses and physicians can file; other roles have no imaging tab.
   - *Pictures*: up to 3 PNG or JPEG files of 5 MB each (an export from a viewer, or a photograph of a film).
   - *DICOM*: the original files of one study, 64 MB a file, up to 200 images a study. A selection larger than one request is sent in parts, one after another.
2. **Look at it** in the browser. DICOM studies open in a viewer with image-by-image scrolling (buttons, slider, keyboard), window level and width (drag on the image or type the numbers), CT presets (soft tissue, lung, bone, brain), the window stored in the file, invert, and a larger view.
3. **Report it.** A physician writes findings and an impression and signs. A report needs both parts, only a physician can sign, and a signed report is final: nothing can be added to or removed from the study afterwards.
4. **Share it.** The study and its report are part of the FHIR export as `ImagingStudy` and `DiagnosticReport`. A reported study can be billed once from the invoice screen.

## Checks made when DICOM files arrive

- The file must be a real DICOM Part 10 file, greyscale or (since 1.41) colour, holding one picture or (since 1.43) a clip of up to 2,000 frames. It may be uncompressed, packed with RLE Lossless (since 1.6; colour since 1.43), or packed with JPEG Lossless or lossy JPEG (since 1.41). Anything else is refused with a plain message that names the form: JPEG 2000, JPEG-LS, 12-bit lossy JPEG, video, palette colour, 16-bit colour, the retired big-endian form, an enhanced file, or a bit depth other than 8 or 16.
- Every frame of a clip is read before the file is kept, so a clip that is filed can be played to its end. A refusal names the file and the frame. One upload may carry 2 GB of image data, counted unpacked from what the headers say, before a picture is unpacked.
- A file must hold the pictures it says it holds: fewer, or more, is refused. A single picture may carry some padding after its data, short of a whole further picture.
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

## Clips: files of several frames

An ultrasound or angiography clip is one file with many frames. Since 1.43 such a file is read.

- **One image of the study.** A clip is filed as one image and kept as it came. The viewer shows "Image 2 of 4" and, for a clip, "Frame 7 of 60", with a slider for the frames (the arrow keys move it) and Play and Pause.
- **One frame at a time.** The file is opened once and each frame is unpacked when it is shown. A clip of a hundred colour frames would otherwise hold a hundred megabytes unpacked.
- **Speed.** A clip is played at its recorded speed only when the file states one speed for all its frames: Frame Time (0018,1063), with no Frame Time Vector (a time for each frame), and with a frame increment pointer that names Frame Time or is absent (PS3.3 C.7.6.5 and C.7.6.6). The screen then says "at the speed stored in the file". A rate meant for display (Cine Rate, Recommended Display Frame Rate) is not taken for a recorded speed. Without a stated speed, Play shows 10 frames a second and the screen says this is not a recorded speed.
- **When the computer cannot keep up** with a stated speed, the screen says "Playing slower than recorded" and asks the reader not to judge timing there. The notice stays until Play or Pause is pressed.
- **The label describes the picture.** Image number, frame number, size and speed are those of the picture on screen. While another image loads, the label says which image is shown and which is loading, and the controls of the picture are held still.
- **Brightness.** A clip with a window in the file uses it for every frame. One without is shown in the range of all its frames seen so far, so the brightness can change the first time through; the screen says so.
- **How frames are found in a packed clip (PS3.5 A.4).** With as many fragments as frames, each fragment is a frame; RLE always stores them so. Otherwise the offset table says at which fragment each frame starts. With an empty table, a JPEG frame ends at the fragment that ends on the end-of-image marker. A table that points into a fragment, out of order, or past the first fragment for the first frame is refused: the frames "could not be told apart".
- **Enhanced files are refused.** The newer multi-frame form that some CT and MRI scanners write gives its rescale, window and position frame by frame, in sequences this reader does not walk. Read by the top-level values alone, such a file would show wrong numbers, so it is refused, by its content or by its storage class.
- **Play stops** when another image is opened and when the tab is hidden. It never starts by itself.
- **The image model**, where one is configured, is shown the first frame of a clip, and its draft says so.

## Large files

A DICOM file may be 64 MB since 1.44, which fits most angiography runs and heart clips. Files are still kept in the database and pass through the server's memory whole, so a large file costs the server far more than its size for a moment: measured through the database, about four times (a 64 MB file took the process to about 890 MB; 256 MB ended it). These rules keep that bounded.

- **The chart's upload form sends scan files to their own address**, `POST /api/imaging/upload`. Every other form goes through a mechanism held to 16 MB. Before it reads any of an upload the address checks, in this order: the session, that the role may file images (which also turns away an account that has not finished setting up), that the request came from this site's own page, and the stated size (72 MB at most: one file of the largest size and the form around it).
- **A selection is sent in parts of at most 64 MB**, one after another. Each part names the study the parts before it were filed in, and the server refuses a part of another study. More than 200 files, or a file over 64 MB, is refused in the browser before anything is sent. When a later part is refused, the message says which, why, what was already filed and what was not sent. When no trustworthy answer came, it says that it is not known whether the part was filed; sending the same files again stores nothing twice.
- **Large means 16 MB or more.** Large uploads are filed one at a time, whether they come from the form or the imaging interface; their bodies are taken in first, so a slow sender does not hold the turn. At most four may be arriving or waiting, three of them from the interface, so one place is always left for a person; beyond that the answer is "busy", with when to try again. Large files are read from the database one at a time.
- **A large file goes out in pieces of a megabyte**, each a copy, and is let go when the last has been handed out, when the reader goes away, or when the reader takes nothing for a minute. At most four large files may be on their way out; the next reader is told to try again, and the viewer has a "Try again" button.
- **The viewer fetches a study when it comes near the screen.** It keeps the files of clips (needed to unpack later frames) up to 160 MB for the whole page; clips on screen go last. From a clip it does not fetch the next image ahead of time.

What this does not do: resume a broken upload, check a selection against what the study already holds before sending, or print a study that is not on screen.

## How it was tested

- 8 unit tests for the DICOM reader and window function, including crafted files (compressed, deflated, colour, truncated), and 6 database tests for upload rules, including two uploads of one study at the same moment.
- A browser test uploads a 5-image synthetic CT study, checks that the wrong patient's files are refused, reads pixel shades off the screen in three windows, scrolls by button and keyboard, re-uploads the same files, and has a physician sign the report (`tests/e2e/03-imaging.spec.ts`).
- **Real scans (1.6).** `scripts/check-dicom-samples.ts` ran the reader over files kept outside the repository: one X-ray, one CT and one MR series (22 images) from the de-identified set of TCIA's Pseudo-PHI-DICOM-Data, all read; and nine pydicom test files, where the same MR slice stored explicit, implicit and RLE-packed gave identical values and five unsupported files were refused with their reason. The RLE reader also has unit tests with damaged frames. Nobody compared the pictures with a diagnostic workstation.
  Data citation: Rutherford, M., Mun, S.K., Levine, B., Bennett, W.C., Smith, K., Farmer, P., Jarosz, Q., Wagner, U., Farahani, K., Prior, F. (2021). *A DICOM dataset for evaluation of medical image de-identification (Pseudo-PHI-DICOM-Data)*. The Cancer Imaging Archive. https://doi.org/10.7937/s17z-r072 (CC BY 4.0). pydicom test files: https://github.com/pydicom/pydicom (MIT).
- **Colour and JPEG (1.41).** 25 more unit tests for the reader (35 in all), built on streams written by the test suite itself: every predictor at 8, 12 and 16 bits, restart markers, hand-written streams with codes of different lengths, and cut, padded, relabelled and crafted streams that must be refused. In 62 switch-off checks on the reader's rules, 58 fail a test and the other four are backed by a second rule. The same streams were decoded by an independent decoder with the same values (apart from that decoder's own known faults). Two database tests and one browser test cover filing and viewing.
- **Real files (1.41).** 18 more pydicom test files (MIT, from https://github.com/pydicom/pydicom and https://github.com/pydicom/pydicom-data), kept outside the repository with their licences. Of the 27 now held, 19 are read and 8 refused with the reason. A JPEG Lossless colour file gives exactly the values of its uncompressed twin. The 8-bit JPEG Lossless ultrasound is byte-for-byte what ffmpeg decodes. A plane-by-plane colour file equals its pixel-by-pixel twin. Lossy files differ from their originals by at most 6 in 255. The one 16-bit JPEG Lossless file (a bone scan) gives a clean picture that matches a lossy copy of the same scan closely (correlation 0.95); there was no exact reference for it.
- **Fingerprints (1.42).** Seven database tests: one changed bit in a scan file and in a picture; a file moved to another study or patient, relabelled, or put elsewhere in its series; a study moved or relabelled; a file with no fingerprint before and after the first start; the recovery run; and the image model never being sent a changed file (the call to the model is replaced, no model runs). 26 rules were each switched off in turn and each fails a test. A browser test changes one stored slice and one stored picture in the database and checks the refusals on screen. Not tested: a file the database cannot read during the start-up step.
- **Clips (1.43).** 12 more unit tests for the reader (47 in all): each frame of uncompressed, RLE, JPEG Lossless and lossy JPEG clips against the unpacked values; frames split over fragments and found by the table or by the end-of-image marker; tables that lie; counts that lie; speed claimed or not; enhanced classes; colour RLE. Three database tests: a clip is filed only when every frame reads; the limit on image data in one upload is applied before a picture is unpacked; the image model's note. 50 rules of the reader and the upload check were each switched off in turn: 48 fail a test, and two are backed by a second rule. A browser test uploads four synthetic clips and checks the picture against the frame label while stepping and after pausing, the speed notes, the slower-than-recorded notice on a clip that claims a thousand frames a second, the label while an image is held back on the network, and a clip that opens on a black frame. Not tested: playing stopping in a hidden tab; the letting go of files after eight clips; the rule that a frame drawn again is not a late frame.
- **Real files (1.43).** 17 more pydicom test files (MIT; same two sources), kept outside the repository with their licences. Seven are read and ten refused with the reason. A real ultrasound clip of 120 colour frames (640 × 480, lossy JPEG, 33.3 ms a frame) is read to its last frame in under 2 seconds; frames 1, 60 and 120 differ from ffmpeg's decoding of the same data by at most 3 in 255. A second clip of 30 frames is read. A 2-frame colour clip packed with RLE gives exactly the values of its uncompressed twin in both frames. Before the rule that refuses enhanced storage classes was added, a 10-frame 16-bit clip and its RLE twin gave identical values in all ten frames; both are now refused as enhanced. The real clips were read by a script, not played in the viewer.
- Synthetic test images come from `npx tsx scripts/make-sample-dicom.ts <record number>`. No identifiable patient image was used anywhere.

## Not built

- Enhanced multi-frame files, video, JPEG 2000, JPEG-LS, 12-bit lossy JPEG and palette colour. Export those in a form that is read, or see the roadmap.
- Files over 64 MB (8 MB until 1.44): a longer clip is exported in parts. Clips of more than 2,000 frames.
- A clip whose frames each have a time of their own is not played by those times. There is no measuring on a clip, no loop range and no speed control. Frames recorded faster than the screen refreshes are not all seen, and nothing says so.
- A few layouts a careless writer produces are refused although the pictures are there: one RLE picture split over several fragments, and a JPEG clip with no count of frames.
- A few valid but unusual JPEG layouts are refused: a fill byte before the end marker, a JPEG Lossless stream whose single component carries a sampling factor, a restart interval longer than the picture, progressive and multi-scan JPEG. A JPEG Lossless file whose values do not fit the bit depth it declares is refused as damaged.
- A signed file packed with JPEG Lossless whose DICOM header and JPEG data disagree about the bits stored is refused, because the sign of its values could not be told.
- Query and retrieve (QIDO-RS, WADO-RS) and DICOM network services (C-STORE). Since 1.3 a gateway can send studies in over DICOMweb (see [INTEROPERABILITY.md](INTEROPERABILITY.md)); this was tested with synthetic studies built by the test suite, never with a real scanner, gateway or PACS.
- Measurements, annotations, side-by-side comparison with earlier studies, 3D or multi-plane views.
- Images are stored in the database (`// shortcut` in `src/server/imaging.ts`); move them to object storage before volumes grow.
