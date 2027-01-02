# Changelog

## 1.45.4 (2 January 2027): a theatre pause, an operation called off and a withdrawn stay always have their audit entry

The steps left over from 1.45.3. Their audit entry was written after the change was saved; if that write failed, the change stayed without its entry, and these steps cannot be repeated to write it again.

### Changed

- **A theatre pause and its audit entry are saved together or not at all:** the sign in, the time out and the sign out.
- **Calling an operation off the same.**
- **An addition to a signed operation note or anaesthetic record the same.**
- **Withdrawing a stay entered for the wrong patient the same.**

### Limits

- These steps now hold the operation, the patient (at the sign in) or the stay while they wait their turn for the audit trail: milliseconds as a rule, 30 seconds at most. Not measured under load.
- A dose, a second check, a fluid entry or a handover charted while a stay's withdrawal waits for the trail lands on the withdrawn stay, and a bill line can be added then. This could already happen in the instant of the write; the wait is now longer. The care plan is not affected. It is in the roadmap as the next step.
- A time out checks whether the patient has died without holding the patient's record, so a death confirmed while the time out waits for the trail does not stop it. Older; the wait is now longer.
- Elsewhere (prescribing, orders, results, bills, stock, bookings, counts and implants in theatre, account administration and every read) the entry is still written just after the change.
- No database table changed and no screen changed.

## 1.45.3 (2 January 2027): a signed note, a medicine handed over and a death record always have their audit entry

The audit entry that says who signed a note, handed over a medicine or decided a step on a death record was written after the change was saved. If that write failed, the change stayed. These steps cannot be repeated, so the entry could never be written afterwards.

### Changed

- **A visit note and its audit entry are saved together or not at all:** saved as a draft, signed straight away, signed later, or discarded.
- **A medicine handed over the same**, together with the units taken off the shelf.
- **Each step on a death record the same:** recording a death, asking for a correction, and confirming, refusing or withdrawing a step, with everything a confirmation closes or reopens.
- **Ending a hospital stay the same**, with the death it records when the patient died on the ward.
- **The operation note and the anaesthetic record the same**, as a draft and when signed.
- **Two presses of "Sign" in the same instant sign a visit note once** and leave one entry. Before, both could go through and the trail showed two signatures.
- **A draft signed in the same instant as its discard stays.** The check and the discard were two steps; a signed note could be deleted between them.
- A fault in the audit trail itself is reported as it is at the pharmacy counter, where it could have read "already handed over".

### Limits

- These steps now wait their turn for the audit trail inside their own transaction, for up to 30 seconds, while holding the rows they changed. Not measured under load.
- Elsewhere (prescribing, orders, results, bills, stock, bookings, additions to a signed theatre note, account administration and every read) the entry is still written just after the change.
- No database table changed and no screen changed.

## 1.45.2 (2 January 2027): a stored scan always has its audit entry

The audit entry that says who filed a scan was written after the images were saved. If that write failed, the images stayed on the chart, the upload was sent again, and the trail said "already on file" without saying who stored them.

### Changed

- **A scan and its audit entry are saved together or not at all.** This holds for scan files from the upload form, for large files joined from pieces, for studies sent by the imaging interface, and for pictures. If the entry cannot be written, nothing is stored and the upload can be sent again.
- **A report and its audit entry the same**, for a draft and for a signing. A signing cannot be repeated, so its entry could otherwise never be written.
- **Removing a study filed by mistake and its audit entry the same.** A removal cannot be repeated either.
- **A study signed in the same instant as its removal stays.** The check and the removal were two steps; a signed report could be removed between them.
- A fault in the audit trail itself is reported as it is, where it could have read "being filed by another upload".
- When images are being added to a study that is removed in the same instant, the refusal says "reported or removed".

### Limits

- The audit trail has one writer at a time. A filing now holds that place until its images are committed, so other audit entries wait a moment longer behind a large file. Not measured with a 64 MB file.
- Everywhere else in the application the audit entry is still written just after the change it records.
- No database table changed.

## 1.45.1 (2 January 2027): a study of many small files is sent again by itself

Since 1.45.0 one request carries at most 8 MB of files, so a CT of 200 slices goes in about 14 requests. A large file's pieces were tried again when the connection dropped; these ordinary requests were not, so the commonest study had more chances to fail than before.

### Added

- **A part that did not go through is sent again**, after 1, 3 and 8 seconds: when no answer came, when the upload did not reach the server in time, or when something went wrong on the way. The button says "Did not go through. Sending part 2 of 14 again…". A refusal is not sent again.
- **A connection that has gone quiet is given up after ten minutes** for a part, and the part is then sent again.

### Changed

- **When a sending meets its own first sending, both are filed.** If the answer was lost while the server was still filing a new study, the repeat was refused with "being filed by another upload". It now adds to the study the first sending made, and the images are stored once. The imaging interface gains the same.
- **Each image is counted as stored once**, in the answer and the audit trail, when two uploads of the same images meet.
- **The limit of 200 images a study holds when uploads meet**: what is on file is looked for again once the study is locked.
- **What the form says after a repeat is true.** If an earlier sending may have been filed and the next is refused, the form says it is not known whether the part was filed and points to reloading the page, where it used to say "was not filed". If a repeated part comes back as "already on file", the message says the first sending may have stored those images.
- **Every sending of an upload, a repeat included, holds the idle sign-out off** (still for at most two hours after the last key or touch). A sending may take ten minutes and is tried four times, which did not fit in 15 minutes.
- A cut-off upload is answered 408, as a cut-off piece is. The words on the button for a repeated piece changed to match ("Did not go through. Trying piece 4 of 6 again…").

### Limits

- On a dead connection one press of the button can run for about 40 minutes before it gives up (four sendings of ten minutes).
- If the audit entry cannot be written after the images are stored, the first sending fails and the repeat succeeds: the images are on the chart and the audit entry says "already on file", not who stored them. (Closed in 1.45.2.)
- A study removed between two sendings is made again by the repeat, with only that part's images.
- No database table changed.

## 1.45.0 (2 January 2027): a large scan file is sent in small pieces

Since 1.44 a scan file may be 64 MB, but it went to the server in one request. On a slow line that request did not finish in the five minutes the server allows, and when the connection broke the whole file started again.

### Added

- **A file over 8 MB is sent in pieces of 4 MB.** The button says which piece is on its way. A piece that gets no answer is tried three more times (after 1, 3 and 8 seconds), and the button says so.
- **A broken upload carries on.** If the connection is lost, leave the file chosen, stay on the page and press "Upload DICOM study" again: only the pieces that had not arrived are sent. The message says this, and says that the file was not filed.
- **The server holds the pieces until the last has come**, then joins them and files the result exactly as it files any scan file: the same checks on the patient number, the study, the frames and the fingerprint.
- **A slow upload is not signed out.** Each part or piece that starts counts as use of the page, for at most two hours after the last key or touch. Without this, the 15-minute idle sign-out ended any upload that took longer.
- **When the answer to "file it" is lost**, pressing the button again gets the same answer from the server and sends nothing twice. If the server is still at work on the file, the form waits and asks again (after 5, 15 and 30 seconds).
- **The patient's own access history** lists "Began sending a scan to your record".

### Changed

- **One request from the upload form now carries at most 8 MB of files** (64 MB before). A selection of many small files is therefore sent in more parts than in 1.44. A page left open since 1.44 is told to reload.
- **"The pieces are gone" has its own answer (410)**, so the form sends a file again only then, not after any other refusal.
- **The imaging interface is unchanged**: it still takes a file of up to 64 MB in one request, and now has all four places for large requests to itself.
- **Backups leave out pieces that are still on their way** (`scripts/backup.sh` and the documented Docker command).

### For whoever runs the server

- **After upgrading, check the reverse proxy.** Pieces go to a new address, `/api/imaging/upload/piece`. If the proxy's size rule names `/api/imaging/upload` exactly, add the new address (5 MB is enough); nginx otherwise refuses every piece at its default of 1 MB. `/api/imaging/upload` itself now needs 10 MB, and `/api/dicomweb/studies` still 72 MB. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- One new table, `ScanUploadPiece`. It holds patient images that are not yet filed: for six hours at most, removed within the hour after that, and at every start.

### Limits

- Carrying on works while the page stays open and the file stays chosen. After a reload, a sign-out or choosing the file again, the whole file is sent again.
- Only a file over 8 MB is sent in pieces. A part of several smaller files is still one request, and is sent again whole.
- A person can have two files on their way. Beginning a third lets go of the one that has waited longest.
- A file that was refused for good (not a scan, another patient's) is sent whole again if the button is pressed again without changing anything, and refused again.
- With two tabs of the app open, the idle tab still signs out after 15 minutes and ends the upload in the other.
- What a person has on their way, and whose join is running, is counted in one server process.

## 1.44.0 (2 January 2027): scan files up to 64 MB

A real angiography run or a long heart clip is often 20 to 60 MB. Until now one scan file could be 8 MB, so most of them did not fit.

### Added

- **A DICOM file may be 64 MB**, in the chart's upload form and through the imaging interface. A study may still hold 200 images.
- **A selection larger than one request is sent in parts**, one after another, and the button says which part is on its way. The server refuses a part that belongs to another study than the parts before it.
- **The upload form checks the selection before anything is sent.** More than 200 files, or a file over 64 MB, is refused at once, with the file's name and size.
- **When a later part is refused, the message says what happened to each part**: which part was refused and why, that the parts before it were filed and how many images that was, that the parts after it were not sent, and what to do if the images already filed are not this patient's. When the connection was lost or the server failed, it says that it is not known whether that part was filed, instead of saying it was not.
- **A refusal names the file as you chose it** ("clip-3.dcm, frame 2: ...") where it used to count ("File 3, frame 2: ...").
- **"Try again" in the viewer** when an image could not be loaded.

### Changed

- **Scan files go to their own address** (`POST /api/imaging/upload`), not through the form mechanism every other screen uses, because that one is held to 16 MB for every form. The address checks for itself, in this order and before it reads any of the upload: that you are signed in, that your role may file images, that the request comes from this site's own page, and how large it says it is.
- **The server handles one large file at a time.** Filing a 64 MB file needs about four times its size in memory for a moment (measured), so files of 16 MB or more are filed one after another and read from the database one after another. At most four large uploads may be arriving or waiting, and at most four large files may be on their way out to viewers; beyond that the server answers that it is busy and says when to try again. The imaging interface may use three of the four places for uploads, so one is always left for a person.
- **A large file is sent to the viewer in pieces** and let go when the last piece has been handed out, when the reader goes away, or when the reader takes nothing for a minute.
- **The viewer fetches a study when you scroll to it**, not when the chart opens: a chart can list thirty studies. Until then the picture's place says "Not loaded yet".
- **The viewer keeps at most 160 MB of clip files for the whole page**, not for each study. Clips on screen are the last to be let go.
- Smaller uploads work as before. The limits for pictures (5 MB) and for every other form (16 MB) are unchanged.

### For whoever runs the server

- A reverse proxy in front of the app must allow request bodies of 72 MB on `/api/imaging/upload` and `/api/dicomweb/studies` (nginx allows 1 MB unless told otherwise). See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- Plan for about 1.3 GB of memory above the usual when several large files arrive and leave at once.

### Limits

- Files still live in the database row and pass through the server's memory whole. That is what holds the limit at 64 MB; longer clips need file or object storage read as a stream (roadmap).
- Without a buffering reverse proxy, the server gives up on an upload that has not fully arrived in five minutes: a 64 MB file then needs an upstream of about 2 Mbit/s.
- A study that is not on screen is not printed with the page.

## 1.43.0 (2 January 2027): clips are read and played

An ultrasound or angiography clip is one DICOM file that holds many frames. Until now such a file was refused whole.

### Added

- **Clips are read.** A file of several frames, greyscale or colour, uncompressed or packed with RLE, JPEG or JPEG Lossless, is filed as one image of its study and kept as it came.
- **Every frame is read before a clip is filed.** If one cannot be read the upload is refused, and the message names the file and the frame: "File 1, frame 3: ...".
- **The viewer steps through the frames and plays them**: a frame slider that the arrow keys move, and Play and Pause. Play starts only when pressed. It stops when another image is opened or the tab is hidden.
- **The screen says what it knows about speed.** A clip is played at its recorded speed only when the file states one speed for all its frames, and the screen then says so. Otherwise it shows 10 frames a second and says that this is not a recorded speed. When this computer cannot draw the frames as fast as they were recorded, it says "Playing slower than recorded. ... Do not judge timing from this clip here."
- **Colour images packed with RLE are read**, as single pictures and as clips. Many ultrasound machines store colour this way.
- **The image model's draft says when it was shown only the first frame of a clip**, so nobody reads the draft as a description of movement.

### Changed

- **Everything written beside a picture describes the picture on screen**: image number, frame number, size and speed. While another image is on its way the label reads "Image 2 of 4, loading image 4…" and the picture's controls are held still. Before, the new image's number stood over the old picture until the new one arrived.
- A clip that stores no window is shown in the range of all its frames seen so far, so a dark first frame does not wash the others out. The screen says that the brightness can change the first time through.
- **Refused by name, with what to do:** enhanced files (whose values are described frame by frame), video (MPEG-2, H.264, H.265), a file that holds more pictures than it says, a clip of more than 2,000 frames, and more than 2 GB of image data, counted unpacked, in one upload.
- Pixel data stored in fragments under a syntax that says it is not packed is refused. Before, the fragment headers would have been drawn as pixels.
- The upload hint on the chart names clips, and what is still not read.

### Found on the way

By the independent reviews, before anything was merged:

- **A small crafted file could have kept the server busy for minutes to hours.** Each frame was read by parsing the whole file again, and one lookup was repeated for every frame. A file is now opened once, its frames are found in one pass, and the limits are applied from the header before a picture is unpacked.
- **The frame number could be wrong.** The label followed the frame asked for, not the frame drawn, so a slow frame or a move between clips could leave "Frame 4 of 2" or a number ahead of the picture.
- **A speed was claimed that the file did not state**: from a rate meant for display, and for clips that give each frame a time of its own.
- **A clip that opened on a black frame played as solid white**, because the brightness was set from the first frame alone.
- **A clip left playing started again by itself when returned to**, and then said it was playing slowly.
- **A single picture with padding after its data was refused** by a new check meant for clips. It is read again, as before.

### Limits

- A file may be 8 MB, as before, so only short or well-compressed clips fit. Longer ones must be exported in parts.
- Not read: enhanced multi-frame files (the newer form some CT and MRI scanners write), video, JPEG 2000, JPEG-LS, 12-bit lossy JPEG, palette colour.
- One speed is taken only from Frame Time. A clip with a time for each frame is shown at 10 a second and says so.
- Frames recorded faster than the screen refreshes are not all seen, and nothing says so when the timers keep up.
- The slower-than-recorded notice stays until Play or Pause is pressed, also after a single late frame.
- No measuring on a clip (distance, time, heart rate), no loop range, no speed control.
- The image model, where one is configured, is shown the first frame only.

## 1.42.0 (2 January 2027): a stored image that has changed is refused, not shown

A scan file carries no checksum of its own. Until now a file changed in storage (a disk fault, a bad restore, or someone editing the database) would have been drawn as if it were the original.

### Added

- **A keyed fingerprint of every stored image**, scan file or picture, taken when it is filed. It covers the file's bytes, the patient and study it is filed under, its place in the series, and the study's label (kind, body part, date and reason). The key is derived from `DATA_KEY`, so someone who can change the database but does not hold the key cannot make a changed file pass.
- **Checked every time an image is opened**, and before an image is sent to the optional image model. A file that does not match, or has no fingerprint, is refused: the viewer says "This image could not be matched to the fingerprint taken when it was filed, so it is not shown. Tell the administrator: the file may have changed in storage." The other images of the study are still shown.
- **Each refusal is written to the audit trail**, naming the image, and appears in the patient's "Who has seen my record".
- **Images filed before this version get their fingerprint once, when the server first starts on 1.42.** The audit trail keeps an entry with the count. After that a file without a fingerprint is never given one: it is refused, and every later start says so in the server's log.
- **A way back after a lost or changed `DATA_KEY`:** `SEAL_SCANS_AGAIN=yes` for one start takes every fingerprint again, accepting each file as it now is, and records how many did not match. See docs/DEPLOYMENT.md.
- **A filed picture that is refused gives its reason in the picture's place**, where before a picture that failed to load showed only its description.

### Changed

- A study and its images are now stored in one step with a 30-second limit, in every upload path.
- Images of one study that were filed in the same moment are always listed in the same order.

### Found on the way

- The browser test showed that a refused picture's reason did not appear when the picture failed before the page became interactive. Fixed.
- The first review showed that taking a missing fingerprint when a file is first opened would let someone who can edit the database get a changed file accepted. Fingerprints for earlier files are now taken at server start only.
- The second review showed that a database hiccup, or one unreadable file, during that start-up step would have stopped the whole app from starting, and that the recovery setting never reached the Docker container. Both fixed: the app starts regardless, an unreadable file is counted and stays refused.

### Checked

- 157 database tests (7 new), 53 browser tests (1 new), the upgrade test, the access check: see README.
- 26 rules of the fingerprint code were each switched off in turn; every one makes a test fail.
- On the development database, the first start on this version fingerprinted the two images filed earlier and wrote one audit entry.

### Limits

- **The fingerprint says a file has not changed since it was filed.** A file that was already damaged when it arrived is filed as it came.
- **It does not cover** the report, an image that was deleted, or a picture copied over another picture of the same study.
- **Someone who can write the database, and removes the start-up entry from the audit trail together with every entry after it,** gets files without a fingerprint accepted at the next start. A receipt of the audit trail kept outside the database shows that; take one right after upgrading.
- **A file is checked when it is opened.** Nothing yet checks every stored image in one run, for example after a restore.
- **The first start after upgrading waits** until every earlier image is fingerprinted: seconds for a small clinic, many minutes for tens of thousands of large files.
- **Not tested:** a file the database itself cannot read (it is counted and left refused, by code that no test exercises), and a failure of the start-up step as a whole.

## 1.41.0 (1 January 2027): colour scans and JPEG-compressed scans are read

Until now the viewer read greyscale files only, uncompressed or RLE-packed. Most ultrasound stills are colour, and many scanners send JPEG-compressed files, so those uploads were refused.

### Added

- **Colour images.** Red-green-blue and luminance-and-colour (YBR_FULL) files are read, stored pixel by pixel or plane by plane. A colour image is shown as stored: window level, width and the CT presets do not apply and are hidden. Invert still works.
- **JPEG Lossless files** (transfer syntaxes 1.2.840.10008.1.2.4.57 and .4.70), 8 to 16 bits, greyscale or colour, all seven prediction modes, with or without restart markers. The values are exactly those the scanner stored. The decoder is written in this project from the standard (ITU-T T.81 Annex H); see "Changed course" below.
- **Lossy JPEG files** (baseline and extended, 8 bits; transfer syntaxes .4.50 and .4.51), greyscale or colour, decoded by the free library jpeg-js (BSD-3-Clause; its notice is in the new `THIRD-PARTY-NOTICES.md`).
- **A notice on every lossy image:** "Lossy compression. This image was stored with lossy compression, so fine detail may differ from what was acquired. It cannot be restored here." It also shows for a file that says an earlier step was lossy.
- **Refusals by name.** JPEG 2000, JPEG-LS, 12-bit lossy JPEG, palette colour, 16-bit colour and colour RLE are refused with a sentence that names the form and says to export the study uncompressed.
- **Strict reading of JPEG data.** Before anything is decoded the whole stream is walked: one frame, one scan, tables of the right length, restart markers in order and as many as the picture size calls for, and the end marker where the data ends. A cut or padded stream, one with bytes lost, or one built to make the decoder skip part of the picture is refused; nothing is shown half-drawn.
- **The image-model draft** (still off by default) is sent colour images in colour.

### Changed

- The server reads the files of an upload one at a time and lets other requests have a turn between two, so a large upload of packed files does not hold the server up.
- The upload hint on the chart lists the forms that are read and the ones that are not.

### Changed course during the work

- A free JPEG Lossless decoder (jpeg-lossless-decoder-js) was used first. The second review measured that it dropped the last value of some valid files, gave wrong values for one prediction mode at 16 bits, did not start prediction afresh at restart markers, and read past the end of a cut file. It was removed and replaced by about sixty lines written here, which a third reviewer checked against the standard with about 37,000 round trips, including streams from an encoder that reviewer wrote separately.

### Checked

- 509 unit tests (25 new), 150 database tests (2 new), browser tests (1 new), the access check and the dependency audit: see README.
- 62 switch-off checks on the reader's rules: 58 make a test fail. The other four are backed by a second rule that refuses the same files, as the third reviewer confirmed.
- Real files, kept outside the repository: all 22 de-identified scans still read, and 19 of 27 library test files read and 8 refused with the reason (two big-endian, 12-bit lossy JPEG, two JPEG 2000, one JPEG-LS, one with 1 bit a value, one with 32). A JPEG Lossless colour file decodes to exactly the values of its uncompressed twin; the 8-bit lossless ultrasound is byte-for-byte what ffmpeg decodes; a plane-by-plane colour file equals its pixel-by-pixel twin; lossy files differ from their originals by at most 6 in 255.

### Limits

- **JPEG carries no checksum.** A stream whose bits were changed, but which still decodes to a whole picture of the right size, cannot be told from the original. Cut streams and lost bytes are caught; changed bits mostly are not. A fingerprint stored at upload and checked before display is on the roadmap.
- Not read: JPEG 2000, JPEG-LS, 12-bit lossy JPEG, palette colour, multi-frame clips (cine loops), and a few unusual but valid JPEG layouts (listed in docs/RADIOLOGY.md).
- One real 16-bit JPEG Lossless file was available. Its picture is right to the eye and matches a lossy copy of the same scan closely, but there was no exact reference for it.
- No radiologist has looked at any of this, nothing was compared with a diagnostic workstation, and no scanner or PACS has sent a file. Colour on an uncalibrated screen is not a diagnostic display.

## 1.40.1 (1 January 2027): an unfiled result that would be critical comes first

A browser test was added for what 1.40.0 left unseen: the clinicians' list with a result a laboratory sent that was not filed. Looking at that screen showed the warning for a would-be critical value sat below older items, in plain text, and that neither the page's banner nor the chart's notice mentioned it.

### Changed

- **A result left unfiled that would be critical comes before the others** on "Sent but not filed", on every page of the list, with its warning in red.
- **A red banner at the top of Results to review counts such results** and links to them, beside the banner for critical results already in the record.
- **The chart's notice turns red and names the test** ("Would be critical if it is this patient's: Platelets").
- **On a restricted record the row still says it would be critical,** without saying what the result is.
- The warning sentence is followed by a capital letter ("… a critical value. Reported as 8000 …").

### From the review

- A row written by 1.40.0 would have shown its warning with a dangling "Reported as"; both spellings are now read.
- The banner said the unit could not be converted; the true reason is that nothing confirmed which test and sample it is.

### Not done, and limits

- Urgency is read from how the stored reason starts, not from a column of its own. Marked as a shortcut.
- No message or alarm is sent for such a result; it is seen when someone opens Results to review or the chart.
- No database change.

## 1.40.0 (1 January 2027): more units are converted for results from outside laboratories

### Added

- **Cell counts as Indian laboratories print them.** White cells and platelets per microlitre or cubic millimetre ("/cumm", "cells/cumm", "/µL") and platelets in lakh ("2.5 lakhs/cumm") are converted to this record's 10^3/µL.
- **Decimal-point units.** Glucose and cholesterol in g/L, creatinine in mg/L.
- **Other names for the same unit,** from the international unit-code tables: INR sent with "INR" or "ratio" as its unit, urine ACR as "mg/g creat" or "µg/mg", haemoglobin as "g%", HbA1c as "%{Hb}", and written-out forms of the cell-count units.
- **A laboratory message in moles is converted under its own standard code** (creatinine 14682-9, fasting glucose 14771-0, cholesterol 14647-2, LDL 39469-2), as well as under this record's code.
- **A result filed under another standard code carries a note naming it,** so a clinician can check it is the same test and sample.

### Changed

- **Moving the decimal point keeps every digit.** A platelet count of 19,960 per cubic millimetre is stored as 19.96 and stays critical; haemoglobin 69.96 g/L is 6.996 g/dL. Before, haemoglobin in g/L was rounded to three figures.
- **A unit that is only another name keeps the range the laboratory sent.** Before, the range was dropped for any unit but this record's own.
- **A laboratory message's result in a unit that needs arithmetic is converted only when its standard (LOINC) code confirms the test.** The test is matched by name, and a name does not say which sample was measured: white cells in spinal fluid arrive per microlitre too. With another code, a laboratory's own code or none, the result is left on the clinicians' list, with its value, its unit and advice to check the sample with the laboratory. **This also applies to the units converted by name since 1.3**: a laboratory that sends creatinine in µmol/L with no LOINC code is no longer converted automatically.
- **A result left on that list that would be critical says so first** ("URGENT: if this is this record's Platelets it is 8 10^3/uL, a critical value").
- **A coding system written "ln" is read as LOINC,** as "LN" is.
- A result typed by a clinician is converted as before.

### Refused on purpose

- **Haemoglobin in mmol/L.** Two conventions are in use, a factor of four apart, and the unit does not say which.
- **eGFR in plain mL/min:** not adjusted to body surface.
- **Spellings with no source to cite:** "gm%", "gm/dL", "lac", "K/uL".

### From the reviews

- First: a result named like one of this record's tests but under another test's code could have been converted and filed as the blood test. Fixed.
- Second: that fix caught a foreign code only when it was labelled one exact way. The rule now asks the code to confirm the test.
- Third: the stricter rule left a potassium of 6.8 mEq/L under a local code unfiled and unflagged. A renamed unit now follows the path of the unit itself.
- Fourth: approved; a critical value left on the list now says so, and one note gained a test.

### Not done, and limits

- A result under another code that arrives in this record's own unit (or a renamed one) is still filed as this record's test, now with a note. Marked as a shortcut; a laboratory lead should list which codes to trust.
- The codes for HbA1c in mmol/mol and urine ACR in mg/mmol were not confirmed, so a message converts those only under this record's own code.
- "cumm" and "lakh" are in no standard; the source is how Indian laboratories print them. A laboratory lead should confirm.
- A factor conversion still rounds to three figures, so a value within rounding of a limit can land on it.
- No database change.

## 1.39.0 (31 December 2026): calls about preparing stay on the patient's page

### Added

- **The chart shows the telephone calls about preparing** under each operation's "How to prepare" section: the last five, the newest first, with what happened, who rang and the note.
- **The front desk's patient page shows them too,** under the same operation.
- **They stay in view after the operation has left the preparation list,** which is where 1.38 left them on no screen.
- **A call made before the instructions or the plan last changed is marked as such,** so it is not read as being about how things stand now.

No database change.

### From the review

- The mark first read "before the instructions last changed", which was untrue after a move; it now names the plan too.
- The preparation list says the note is read on the patient's page as well.

### Not done, and limits

- An operation whose instructions were removed and which is no longer booked shows its calls on the chart to nobody; the desk still sees them on a called-off row with a paper out.
- Only the last five calls of an operation are shown; the cap has no test.
- A call cannot be corrected or struck out.

## 1.38.0 (31 December 2026): a telephone call about preparing is recorded on the preparation list

### Added

- **A call to a patient about how to prepare is recorded on the preparation list:** what happened (spoke to the patient or family, left a message, no answer), a short note, who rang and when. A physician, nurse or front-desk clerk records it.
- **Each row shows the number to ring and the last three calls,** so nobody rings twice and a patient who was not reached is seen.
- **A call is offered only where it can help:** instructions stand for the planned time and the patient is not known to have them, or a printed sheet they may hold is out of date.
- **A patient who asked not to be telephoned is not rung,** and the row says so. A row with no telephone number says that.
- One table, `PreparationCall`, and one column, `Operation.preparationUnsetAt`.

### Not offered, on purpose

- **No SMS or WhatsApp.** The wording patients agreed to for messages covers a reminder before an appointment and a note that a visit is due. It does not cover an operation, and a message on a phone can be read by someone else.

### Safety, from the three reviews

- **A call is shown only against the state it was about.** The operation keeps when its instructions last stopped standing (removed, or moved to another time or theatre); the list shows calls made after that or after the instructions were last saved. Earlier calls are kept, not shown.
- **A call is recorded as about what the page showed:** from a page loaded before the instructions changed or the operation moved, it is refused.
- The page tells staff to say to a relative or an answering machine only that the clinic asks the patient to ring back, not that an operation is planned; and that the note is read by everyone who sees the list, the front desk included.
- A record closed to the reader gives no number and takes no call. Nothing is recorded for a patient recorded as having died or an operation no longer to come.
- On upgrade, an operation whose instructions were removed while a sheet was out counts from when that sheet was opened.

### Not done, and limits

- Calls show on the preparation list only: once the patient is known to have the instructions the row leaves the list, and its calls remain in the database and the audit trail but on no screen.
- The note is free text. The page asks for no clinical detail; nothing enforces it.
- "Asked not to be telephoned about appointments" is read as covering this call too.
- A double press can store the same call twice.
- If the server's clock were stepped back between a call and a later change, that call could still show (marked as a shortcut).

## 1.37.0 (31 December 2026): the front desk sees its record of the patient's word and takes back its own

### Added

- **The record shows on the front desk's patient page.** Under each coming operation: who recorded that the patient has the instructions and when ("You recorded on …" for one's own), or that the patient said so on the portal.
- **The desk records the patient's word there too,** with the same button as on the preparation list.
- **"Recorded by mistake" for the desk,** for a record it made itself. A colleague's record is taken back by a nurse or physician on the chart; the patient's own press on the portal by nobody on staff.
- One database column, `Operation.preparationReadById`: the account that made the record.

### Changed

- The preparation list says that whoever recorded the patient's word takes it back on that patient's page, as can a nurse or physician.
- The desk's page does not offer the record for a patient recorded as having died.

### Safety, from the two reviews

- The desk's take-back is tied to its own account and to the exact record its page showed, once.
- A restricted record still tells the desk nothing and refuses both the record and the take-back.
- The account id stays on the server: the page is told only whether the record is the reader's own.

### Not done, and limits

- A record made in 1.36 has no account stored, so only a nurse or physician takes it back.
- Front-desk staff who share one sign-in are one account: each can take back the other's record.
- A booked operation whose day has passed leaves the desk's page, so the desk can no longer take back its record there; a nurse or physician can on the chart.
- The chart's button for nurses and physicians is still offered for a patient recorded as having died; the server refuses and says why.

## 1.36.0 (31 December 2026): staff record that the patient said they have how to prepare

### Added

- **"The patient says they have the instructions"** on each row of the preparation list that it settles, and on the chart. Staff press it when the patient says so by phone or in person, having read the instructions or gone through them together.
- **It counts as the patient's own "I have read this"** and takes the patient off the list. The chart names who recorded it and when.
- **"Recorded by mistake"** on the chart, for a nurse or physician. What the patient pressed on the portal is not staff's to take back.
- One database column, `Operation.preparationReadByName`.

### Changed

- The patient's portal says "The clinic recorded on … that you told them you have these instructions. If that is not right, send the clinic a message or call." when staff recorded it. It never names the staff member.
- The notes on the preparation list now say what staff can do: hand over the sheet, or ask the patient and record it.

### Safety, from the two reviews

- The list's question names the patient, their record number and the day, so a press on the wrong row is noticed before it is recorded. The page says where a wrong record is taken back.
- The record is for the words as the page showed them. Saving the instructions again, or a new time or theatre, clears it.
- Nothing is recorded for an operation whose day has passed, for a patient recorded as having died, or for instructions written for another time.
- Taking a record back needs the chart's permission and the record the page showed, once.
- The front desk can record the patient's word but cannot open a restricted record to do so.

### Not done, and limits

- The front desk cannot take back its own wrong record: it asks a nurse or physician, and no desk screen shows the record afterwards.
- The system cannot know that the patient really said it; the audit trail, the chart and the patient's portal each show that it was recorded.
- No reminder is sent to a patient who has not confirmed.

## 1.35.0 (31 December 2026): the patient says on the portal that they have read how to prepare

### Added

- **"I have read this" on the portal,** under the clinic's instructions for a coming operation. The patient presses it once; the page then says when they told the clinic.
- **The team sees it on the chart:** "The patient said on the portal on … that they have read these instructions."
- One database column, `Operation.preparationReadAt`.

### Changed

- **The preparation list waits for it.** A patient who has signed in to the portal since the instructions were written, but has not said they read them, stays on the list with a note to ask them to press the button or to hand over the sheet. They leave it when they say so or a sheet is handed over.
- **On upgrade,** patients who had left the list only by signing in come back onto it until they confirm.

### Safety

- The confirmation is for the words as they stand on the page it was pressed on. Saving the instructions again clears it, and so does a new time or theatre. A change of the operation's length alone does not.
- Instructions written for another time cannot be confirmed.
- A patient confirms only their own operation; staff cannot say it for them. Another patient's operation and an unknown one answer alike.
- The mark is not on the printed sheet, in the front desk's lists or in the export, and is blank for a record closed to the reader.

### Fixed

- An older test searched the audit trail for clock times, which the trail's own timestamps can contain, so it could fail by the time of day. It now searches for the instruction's words.

### Not done, and limits

- Staff cannot record that a patient confirmed by phone; the list sends them to the button or the sheet.
- No reminder is sent to a patient who has not confirmed.
- The server would accept a confirmation for an operation of a past day that was never started; the page never offers it.

## 1.34.0 (31 December 2026): a list of coming operations whose patient still needs how to prepare

### Added

- **A preparation list** at Theatre, "Preparation list", also linked from the schedule. It shows operations booked for the next 14 days whose patient is not yet known to have how to prepare, the soonest first.
- **What it names as missing,** each in a sentence:
  - no instructions are written;
  - the instructions were written for another time or theatre;
  - a printed sheet may be out of date;
  - the patient has not signed in to the portal since the instructions were written, and nobody has said a sheet was handed over.
- **When an operation leaves the list:** its instructions are written for the planned time, no printed sheet is out of date, and the patient has signed in to the portal since or is recorded as holding the sheet.
- **Who sees what.** Physicians and nurses see every such operation and its name. The front desk sees only those with instructions or a paper, as on its patient page, and not what the operation is.

### Safety, from the two reviews

- A restricted record, or one outside the reader's care team, was at first left off every list, so nobody would have seen it. The theatre team now sees who, when and that something is missing, with a link to open the chart with a reason. The front desk is still told nothing of such a record.
- A portal account counted as reaching the patient as soon as it existed. It now counts only if the patient signed in with their own password (not the temporary one) since the instructions were last saved.
- A patient recorded as having died is not listed, before anyone confirms the record.

### Not done, and limits

- Nothing says the patient read the instructions on the portal, and no message is sent when they are written.
- The 14 days are the clinic's choice in code, not a published standard.
- A view of the list leaves one entry in the audit trail, not one in each listed patient's access history.
- With care-team access on, a nurse outside a patient's team must open the chart with a reason to learn what is missing.
- The first 500 booked operations of the period are read (marked as a shortcut in the code).
- An operation earlier today that never started still says to print the sheet.

## 1.33.0 (31 December 2026): openings kept on the operation; a hand-over said by mistake can be taken back

### Added

- **"Recorded by mistake" takes back "The patient has this sheet".** It is on the sheet page; "Hand-over recorded by mistake" is on the chart's note, the front desk's row and the theatre list's called-off row.
- **Taking back puts back what that answer replaced.** A sheet that was only opened reads as opened again, from when it was first opened. An earlier paper that the patient holds and that is out of date is flagged again.

### Changed

- **Each opening of the sheet is written onto the operation,** with the opener's name, in the same guarded step that marks it as opened. Who opened a sheet no longer depends on the audit trail.
- **Every answer about a paper is refused if the sheet was opened in the same instant,** and "No sheet was handed over" carries how many openings its page knew of, tied to the opened mark. Both limits listed under 1.32.0 are closed by this.
- "This cannot be undone" is gone from "The patient has this sheet", since it now can be.
- Three database columns on `Operation`: `preparationOpenedBy`, `preparationPriorAt`, `preparationPriorHanded`. The upgrade writes the openers the audit trail knows of onto each operation.

### Safety, from the two reviews

- The first version of "taken back" only cleared the flag. Where the mistaken answer had replaced an out-of-date paper the patient really holds, the note about that paper did not come back. It does now.
- Taking back names the answer it takes back. Pressed again from a page loaded before the first press, it is refused, so a true hand-over that the first press put back stands.

### Not done, and limits

- A hand-over said before this version has nothing stored to put back: taking it back reads as opened, and an older paper behind it is not flagged.
- One name is kept for every opening, with no cap, and a page that renders again after an answer counts as an opening. Marked as a shortcut in the code.
- If a death is later taken back, a hand-over that was said is not restored.

## 1.32.0 (31 December 2026): a sheet counts as handed over only when staff say so

### Changed

- **Opening the sheet on how to prepare no longer says the patient has it.** The opening is still remembered, as "opened". If the instructions or the time change afterwards, or the operation is called off, the team is asked whether the patient was given that sheet, instead of being told that they were.
- **"The patient has this sheet" is offered on every sheet until it is said,** once for the words as they are. Only then do the chart, the theatre list and the front desk say plainly that the patient holds a paper that is out of date.

### Added

- **A truthful answer for a sheet that was only looked at: "No sheet was handed over".** Before, the only answers to the note were "the patient has the new sheet" and "the patient was told", both untrue when nobody had handed anything over. It is on the chart, the theatre list and the front desk's page.
- **The note names everyone who opened the sheet,** from the audit trail, so that whoever answers knows whom to ask. The confirmation names them again.
- A database column, `Operation.preparationHanded`. The upgrade keeps a hand-over that was said before this version.

### Safety, from the two reviews

- **"No sheet was handed over" speaks for everyone who opened the sheet.** It is refused if the sheet has been opened again since the page was loaded, also by someone already named, until the page is read again.
- It is accepted only where a screen asks: a sheet that is out of date, or an operation called off. Once someone has said the patient has a sheet, the only answer is that the patient was told.
- The "opened" mark is kept on purpose. Dropping it would hide an out-of-date paper whenever staff hand a sheet over and forget to say so.

### Not done, and limits

- A mistaken "The patient has this sheet" cannot be taken back while that sheet is current.
- Who opened a sheet is read from the audit trail, and an opening made in the same instant as "No sheet was handed over" is not seen. Both are marked as shortcuts in the code.
- If a death is later taken back, a hand-over that was said is not restored.

## 1.31.0 (31 December 2026): the front desk hands over the sheet on how to prepare

### Added

- **The front desk can hand the sheet over.** On a patient's page the desk sees "Sheets on how to prepare for an operation": each coming operation that has instructions, with its planned start and theatre, and a link to print the sheet. The desk still does not open the clinical chart, the theatre list or the instructions' editor.
- **What the desk reads, said plainly.** The desk's list does not name the operation. The sheet does: it is the patient's own paper, with the operation, the surgeon and the instructions. Opening it is recorded, the patient can see who opened it, and the clinic then counts a paper as being with the patient. The page says so.
- **The desk can answer a paper that is out of date:** "The patient has this sheet" on the new sheet, or "The patient was told".
- **A called-off operation's reminder can be ticked off.** "The patient was told" on the chart, the theatre list and the desk's page answers the reminder that a printed sheet may be with the patient. It is listed at the desk for a month after the planned day.
- A new permission, `theatre:paper`, held by physicians, nurses and the front desk, for exactly this: the sheet, the desk's list and the two answers.

### Safety and privacy, from the two reviews

- **A restricted record shows the desk nothing**, not even whether an operation is planned: its care team hands over any sheet. The sheet's address answers the desk as it does for an operation that does not exist.
- **After a death is confirmed, nobody is asked to tell the patient about a paper.** The confirmation clears the mark on all of the patient's operations.
- **No sheet is made for an operation whose day has passed** without it starting, and the desk's list does not show it.
- The first version's comments and a test said the desk never sees what is being done. That was untrue of the sheet, and is corrected in the code, the page and the tests.

### Not done, and limits

- The front desk now reads the name of a coming operation and its instructions on the sheet, for records that are not restricted. Before this it saw an operation's name only on a bill, after the operation.
- Opening a sheet counts as a paper being out, also when someone only looked. That errs towards a later "out of date" note.
- If a death is later taken back, the mark that a paper was out is not restored; whoever confirms the correction is told so in words.

## 1.30.0 (31 December 2026): how to prepare for an operation, on a sheet to print

### Added

- **A printed sheet for a patient who does not use the portal.** Under each booked operation on the chart, a nurse or physician opens "Print for a patient without the portal". The sheet carries the clinic's name and telephone, the patient, the operation, its planned start, theatre and surgeon, and the clinic's own words exactly as written. Nothing is added to the words and nothing is translated; the fixed headings and three standing lines at the foot can be printed with Hindi or Telugu beside the English.
- **No sheet of words written for another time.** After an operation is moved, a sheet is refused until the instructions are saved again for the new time, and the page says why.
- **Paper does not change, so the system remembers that one is out.** If the words are changed or removed, or the operation is moved, after a sheet was made, the chart and the theatre list say that a printed sheet is out of date. Opening a sheet again does not clear this. It is cleared only when someone says "The patient has this sheet" on the new sheet, or "The patient was told" on the chart.
- **Calling off an operation reminds whoever does it** that a printed sheet may be with the patient.
- **The patient's access history** names each time a sheet was opened and each time staff said the patient had the new sheet or was told.
- One database change: a column for when a sheet was made.

### Safety, from the three reviews

- **Looking is not handing over.** In the first version any opening of the sheet, even to switch language, cleared the out-of-date note for everyone while the patient still held the old paper. A paper that is out now keeps its mark on every opening.
- **"The patient has this sheet" is said of one sheet.** The button is on the sheet and carries the words and the plan that sheet shows. If a colleague has changed either since, it is refused: the patient holds something else.
- **Two people at once.** A sheet made while a colleague saves new words is refused, and so is a save under which a sheet of the old words was just made. Each has a test that holds one of the two open.
- **Handed over after "told".** If a colleague says the patient was told while a nurse has the new sheet open, her "has this sheet" is accepted and that paper is tracked from then on.
- The foot of the sheet says the time on it is the planned start, not when to arrive, and to call the clinic when no time to arrive is written.

### Fixed

- The implant register listed the implants of one operation in no fixed order; a test showed it. They are now in the order entered.

### Not done, and limits

- No message is sent when a sheet goes out of date; the note is on the chart and the theatre list.
- The system knows a sheet was opened, not that it was printed or handed over. It errs towards saying a paper may be out.
- The reminder on a called-off operation stays on that day's list and cannot be ticked off.
- The Hindi and Telugu phrases were written for this project and have not been checked by a native speaker; the sheet says so.
- Front-desk staff cannot open the sheet: it needs the theatre permission that nurses and physicians hold.

## 1.29.0 (31 December 2026): how to prepare for an operation, in the clinic's own words

### Added

- **The team writes how the patient should prepare.** On the chart, under each operation that is still booked, a nurse or physician writes when to come and what to do before: eating and drinking, medicines, what to bring. It can be changed, or emptied to take it off the portal. It is written in any language. The system adds nothing to it and does not check what it says, and no model drafts it.
- **The patient reads it on the portal**, under the operation on the Appointments page, exactly as written, with the day it was written. Where nothing is written the page says so and tells the patient to ask. Once an operation is called off the instructions are no longer shown; the chart keeps what the patient had been told.
- **After a move, both sides are told.** The instructions stay, and the patient sees above them when they were written for (the earlier time, another theatre, or both), that a time or place in them may now be wrong, and to ask the clinic. The chart and the theatre list say the same to the team. Saving the instructions again from a page that shows the new time, also unchanged, says they hold.
- **The patient's access history** names each time the instructions were written, changed or removed. The audit entry says what was done, never the words.

### Safety, from the two reviews

- **A page opened before a move cannot vouch for the new time.** The form carries the time and theatre it showed, and the save is refused when the operation has moved since; what was typed stays in the box. Before this fix a nurse could save "come at 14:00" for an operation a colleague had just moved to the morning, and nobody was warned. A test proves the refusal and fails with the fix removed.
- **A save that meets a colleague's change in the same instant is refused.** A test holds a colleague's change of theatre open while a save waits behind it; it fails with the guard removed.
- **A box filled from an older copy does not overwrite a colleague's words**, also after the page has refreshed underneath it: the box, the copy it came from and the time it showed are fixed together when the page opens.
- **Marks nobody can see are dropped** (control characters, zero-width spaces, marks that force an order on screen, so a time cannot be made to read backwards). The joiners Indian scripts need are kept. Text with no letter or digit is refused.
- **A record this person may not open** shows nothing of the instructions on the theatre list, not even that they exist.

### Limits

- **No message is sent** when instructions are written or changed, and a patient without a portal sign-in does not see them. The form tells the team to tell the patient too.
- **The words are the clinic's.** Nothing checks that a fasting time or an arrival time is sensible.
- **The earlier theatre is not named** to the patient, only that it was another one. A change of the planned length alone is not flagged.
- **Not printed, and not in the patient's downloaded record**: it is a plan, like the booking.
- **Right-to-left text** (Urdu, Arabic) is set to keep its own order; this was not looked at in a browser.

### Checked

- Lint and types clean; 438 unit tests (one new); 144 of 144 database tests on a fresh database (one new, about fifty steps).
- A fresh production build of the final code; 48 browser tests passing and 1 skipped on it (none new: the theatre test now writes the instructions twice, moves the operation from a second tab, is refused from the first, and reads the patient's page).
- Access check 142 of 142 across the eight roles (none new: no new address); dependency audit 0 known vulnerabilities.
- Two database changes (five columns on the operation). Upgrade test on a copy of the previous version's data (3,967 rows, none lost); Docker on an empty database (40 changes, healthy, removed afterwards); encrypted backup restored cleanly.

## 1.28.2 (30 December 2026): every server function checks what it is handed

### Fixed

- **Each server function now checks its own ids and switches.** In 1.28.1 the check sat in the server actions, and most of the functions behind them trusted their caller. All 134 remaining functions that take an id or a true/false switch now refuse anything else, straight after their permission check. A page, a machine interface or another function that calls one is held to the same rule.
- **A word in a switch's place counted as "yes".** A function that was handed the word "no" where true or false belongs would have signed a note or closed an account. No caller could send one after 1.28.1; the functions now refuse it themselves.
- **An address that repeats a word opens its page.** `?q=a&q=b` reached the page as a list, and three pages answered with an error page: the patient list, billing and the medicine names. Tried against the 1.28.1 build first, all three failed. Every page now reads its address through one helper that keeps the first word.
- **A page number that is not a whole number.** `?page=1.3` or `?page=1e30` gave an error page on the patient list, the audit log and the results list. One helper now reads the page number for the page and for the list behind it, so the screen names the page it shows.
- **An address with text that cannot be an id** (over 200 characters, or holding a control character) answers "not found" on a page and on the image interface, as an id nobody has does. One page, an invoice, showed the error page for it since 1.28.1.

### Added

- **A test that reads every server function** and fails when one takes an id or a switch without checking it as a statement of its own straight after the permission check. A check in a comment, on a different value, or after another statement does not count. Every other export of a server module must be one of 15 named helpers or a plain value.
- **A test that reads every page** and fails when one reads its address any other way than through the helper.
- **22 lines in the access check:** twelve addresses that repeat a word, which of two words the page used, four over-long addresses, and four page numbers.

### Limits

- **Named ids only.** The function test asks about arguments named `id` or ending in `Id`, and true/false switches. Other text arguments (a day, a status, a price code, a billing handle) are read by each function's own rules, which the reviewers read by hand and found sound. A new one would not be caught by the test.
- **A list stops at page 10,000.** Past that the same rows are shown again. Only the audit log could grow that long (about 500,000 entries); it is marked in the code as a shortcut and listed in the roadmap.
- **Billing and six older functions keep their 1.28.1 check**, which answers a made-up id as a refused request. The others answer text that cannot be an id as "not found". The message a person sees is the same.
- **Whether the weakness closed in 1.28.1 was ever used** still cannot be told from the audit trail.

### Checked

- Lint and types clean; 437 unit tests (9 new); 143 of 143 database tests on a fresh database (one new).
- A fresh production build of the final code; 49 of 49 browser tests on it (none new).
- Access check 142 of 142 across the eight roles (22 new); dependency audit 0 known vulnerabilities.
- The two new tests were each shown to fail: with one function's check removed, hidden in a comment, placed after another statement, or with a function hidden in a wrapper; and with one page reading its address directly.
- No database table or deployment file changed, so the upgrade test, Docker and the backup were not run again.
- One independent security read of the whole change, then a second reader on the fixes ([docs/SECURITY.md](docs/SECURITY.md), thirty-third review). Codex was asked; its answer is recorded on the pull request.

## 1.28.1 (30 December 2026): a made-up request is refused everywhere

### Fixed

- **A hand-altered request could act on every record instead of one.** A button's request carries the id of the record it is for. The server took that id as the browser sent it. A signed-in member of staff who altered the request by hand could put a database filter in the id's place, and the action then applied to every record the filter matched. The audit entry failed afterwards, so nothing was recorded and the page said "nothing was saved". 1.28.0 closed this in billing; this release closes it everywhere.
- **Shown against the running app before the fix:** a nurse's altered "Take out of service" request took all six free beds out of service.
- **How far it went.** A read of every server module found 21 of 105 functions outside billing affected (by reading the code; only the bed case was tried). The worst: a physician could have filed one report on every scan awaiting a report and signed them all, restricted or unrestricted every patient record, or withdrawn every stay with nothing charted; the front desk could have set or cleared every patient's own physician; a pharmacist could have sent every draft order; a patient could have cancelled all of their own visits at once. Each needed a signed-in account with that role's permission. Nobody without an account could do any of it.
- **The fix.** Every server action now checks what it is handed besides the form, before anything else happens: an id must be text and a switch true or false. This covers all 119 actions that take either (the other 22 take only a form, whose fields were already checked). The six functions in which a made-up id meant every record also check it themselves.

### Added

- **A test that keeps it so.** A unit test reads the file of server actions and fails when an action takes an id or a switch without checking it first, when a second file of server actions appears, or when the check is replaced by a local stand-in.
- **A browser test** sends the altered request for a bed and finds no bed changed.
- **A theatre browser test no longer reloads too early.** It waited for the word "done" after recording the sign out, which the count sheet's own wording also contains, so on a slow run the page was reloaded before the sign out was saved. GitHub's check failed on this once for this release. The test now waits for the sign out itself; no application code is involved.

### Limits

- **The other server functions still trust the id they are given** (closed in 1.28.2). Their only callers are pages (whose ids come from the address, as text), the machine interfaces (which read no JSON) and the checked actions. A new kind of caller would have to check too.
- **An address that repeats a search word** (`?q=a&q=b`) shows an error page to the person who typed it (fixed in 1.28.2). Nothing is read or changed.
- **Whether any of this was ever used** cannot be told from the audit trail, because the audit entry is what failed. The demo holds fictional data only.

### Checked

- Lint and types clean; 428 unit tests (7 new); 142 of 142 database tests on a fresh database (one new).
- A fresh production build; 49 of 49 browser tests on it (one new). The theatre test's one-line change after that was run by GitHub's check, not here.
- Access check 120 of 120 across the eight roles; dependency audit 0 known vulnerabilities.
- No database table or deployment file changed, so the upgrade test, Docker and the backup were not run again.
- One independent read of every server module to find what was affected, then one independent security read of the fix: no way past the check found, nothing above low ([docs/SECURITY.md](docs/SECURITY.md), thirty-second review). Codex was asked; its answer is recorded on the pull request.

## 1.28.0 (30 December 2026): not to be billed

### Added

- **A service can be marked as not to be billed, with the reason.** On a patient's draft bill, each service under "Not yet billed" has a "Not to be billed" link. The billing desk types why (a free review visit, a test repeated at the clinic's cost, or one already charged by a typed line) and the service leaves the list. It can no longer be added to a bill until the mark is taken back.
- **It leaves both lists.** A marked service is not offered on the bill and is not counted on the list of patients not yet billed, which until now kept every such service for six months.
- **Shown, and reversible.** The bill lists marked services under their own heading with the reason, who marked each and when, and a button "Offer it for billing again".
- **Everything marked can be looked over.** The "Not yet billed" page has a second list: each service of the last six months the desk decided not to bill, with the patient, the amount at today's prices, the reason, who decided and when, the newest first. Like the first list, it never says what the service was.
- **The audit trail** records each mark with the bill it was marked from, what the service would have cost and the reason, and each taking back with the reason it had; both entries name the same record. Neither says what the service was. The patient sees both steps in their own access history.
- **A restricted record's** marked services are worded as generally as its offered ones.

### Fixed

- **A made-up request could act on every invoice at once.** The billing functions took the id a page handed back without checking that it was text. A signed-in billing clerk who hand-crafted a request could have passed a database filter in its place, and so cancelled or issued every invoice, or (an administrator) retired every price, in one step that then failed to write its audit entry. This was so before this release. Every billing function now refuses an id that is not text, before anything is read or changed.
- **A service can no longer be added to a bill and marked at the same instant.** Adding a line from the record and marking take turns for one patient.

### Limits

- **A mark is made from a draft bill only,** and taken back there. A patient with no draft needs one started first.
- **A service that is "not offered yet"** (an anaesthetic awaiting its record, an implant whose withdrawn twin is still on a bill) cannot be marked.
- **The reason is free text** that the administrator reads in the audit trail. The form asks the desk to say why and not which test or treatment; nothing enforces that.
- **The amount on the list is at today's prices;** the audit entry keeps the amount on the day it was marked. A service with no price shows no amount in either.
- **Taking a mark back deletes it;** the two audit entries are what remains.
- **A marked service older than six months,** or one whose implant was withdrawn, is in neither list. The audit entries remain.
- **Only the billing module's ids are checked.** The other server modules have not been read for the same weakness ([docs/SECURITY.md](docs/SECURITY.md), known limits).
- **No test was run with the lock removed** to prove that the two-desks test fails without it.

### Checked

- Lint and types clean; 421 unit tests; 141 of 141 database tests on a fresh database (one new, and one more check in the theatre test).
- A fresh production build; 47 browser tests passed and 1 skipped on it (the AI note draft skips itself when the local model does not answer in time; all 48 passed on the build before the last fixes).
- Access check 120 of 120 across the eight roles; dependency audit 0 known vulnerabilities.
- Upgrade test on a copy of the 1.27 data (3,385 rows, none lost or changed); encrypted backup restored cleanly with 38 migrations; Docker with 38 migrations and the new table on an empty database.
- Two independent reads ([docs/SECURITY.md](docs/SECURITY.md), thirty-first review). Codex was asked; its answer is recorded on the pull request.

## 1.27.0 (30 December 2026): who is owed a bill

### Added

- **A list of patients with finished services not yet billed.** From Billing, "Patients with services not yet billed" lists each patient who had a visit, a test, a scan, a hospital stay, a medicine from stock or an operation in the last six months that has not been added to a bill from that bill's "Not yet billed" list. Each row gives how many services, what they come to at the clinic's prices, how many have no price set or are not offered yet, and the date of the oldest. The longest waiting is first, 100 patients to a page.
- **It never says what the services were,** for any patient, restricted records included: the bill does.
- **From a row** the desk starts an invoice, or opens the patient's newest draft when there is one.
- **One patient's invoices.** Each row links to that patient's invoices on the Billing page, to look at before a service is charged again. The page says plainly that a service billed by a typed line, or by one chosen from the price list, still shows on the list, because such a line does not say which service it was for.

### Changed

- **A hospital stay is offered for billing from the day the patient left.** It was counted from the day of admission, so a stay that began over six months ago was never offered, on the list or on the bill.
- **A stay with no discharge time** is left out instead of breaking the bill's page.
- **The audit trail** records each view of the list with how many patients were shown, and a view of one patient's invoices with that patient.

### Fixed

- **A unit test that failed about once in 900 runs.** The test that an encrypted secret rejects tampering changed the last characters of the stored text, which now and then left the stored bytes as they were, so nothing was detected and GitHub's check on `main` failed after the 1.26.1 merge. It now flips one bit of the stored bytes. No application code changed. (Merged on its own before this release.)

### Limits

- **A service billed by hand still shows.** A line typed, or chosen from the price list, carries no link to the service, so the list cannot know it was billed. The page says so and links to the patient's invoices.
- **A service never to be billed** (a free review visit, say) cannot be taken off the list; it leaves when it is six months old.
- **The list reads every finished service of six months on each view** (a shortcut in `server/billing.ts`); a clinic with tens of thousands of services in that time needs a stored table instead.
- **The amount** leaves out services with no price and those not offered yet, and counts medicines at the stock's unit price.
- **No totals, no filter by ward or doctor, no export.**

### Checked

- Lint and types clean; 421 unit tests.
- Database tests: 140 of 140 on a fresh database (one new: who is listed and in what order, the counts and the amount, the quantity, a service with no price, a restricted record, a draft, the parts of the list, the audit entry, one patient's invoices, a long stay, an archived patient; and one more check in the theatre test for a service not offered yet).
- Production build, then the browser tests: 47 passed and 1 skipped. The skipped one is the AI note draft, which skips itself when the local model does not answer in time, as it did in these runs; it passed earlier the same day for 1.26.1. The hospital test now finds the patient on the list, opens her invoices, and starts the invoice from her row; the list is in the phone, tablet, desktop and accessibility checks.
- Access check for every role: 120 of 120 (three new: the list, who cannot open it, one patient's invoices). Dependency audit: 0 known vulnerabilities.
- Not run again: the upgrade test, Docker and the backup (no database table or deployment file changed).
- Not proven by a test: that a page stops at 100 patients (the test data has too few).
- Review: one independent security read (nothing critical or high; two medium points) and a second reader on the fixes (two more points), all fixed; see `docs/SECURITY.md`, thirtieth review.

## 1.26.1 (30 December 2026): a restricted record's bill says no more than the desk may know

### Changed

- **Of a restricted record the billing desk is told that there was a laboratory test, a scan, a hospital stay or a medicine, not which.** Under "Not yet billed", and on the lines added from it, these read "Laboratory test (date)", "Imaging (date)", "Hospital stay: dates" and "Medicine (date)", as an operation, its anaesthesia and its implants already did in 1.26.0. The ward's name is not given either. A hint on the page says so.
- **The price is still the right one.** A test with its own price is charged at that price. The line keeps the general price code (`LAB`, `IMG`, `BED`), and for a restricted record the code is no longer shown beside the price, where the general code next to a specific price would only confuse.
- **The page does not carry the test's name where it is not shown.** A test's stored reference holds its name, so the page is now handed the test's place in its order, for every record. The stored reference is unchanged, so a test billed before this version cannot be billed again.
- **The printed bill's data** holds only what is printed (description, quantity, amounts), not a line's stored reference.
- **An unpriced service of a restricted record** tells the desk to ask the patient's doctor what to charge, since the page does not say which service it is.

### Not changed, and limits

- **Lines already on a bill keep their wording,** also when the record is restricted afterwards. On a draft the desk can remove such a line and add it again from the list.
- **A line the desk types or chooses from the price list** is printed as entered.
- **The amount can still hint at the service** to someone who knows the price list.
- **The patient's own bill** carries the same general wording, because it is the same line.
- **A restricted record's line keeps the general price code** beside the specific price, so a report of income by price code would file it under the general code (a shortcut in `server/billing.ts`).
- **The date on a medicine line** is the clinic's day; laboratory and imaging lines still use the UTC day, as before.

### Checked

- Lint and types clean; 421 unit tests.
- Database tests: 139 of 139 on a fresh database (one new: the general wording, the handle, the prices, no second bill, nothing the desk is given names the service; and the printed bill's lines).
- Production build, then 48 of 48 browser tests: the laboratory test now restricts the record, starts its bill and checks the wording, the test's own price and that the page does not hold the test's name.
- Access check for every role: 117 of 117. Dependency audit: 0 known vulnerabilities.
- Not run again: the upgrade test, Docker and the backup (no database table or deployment file changed).
- Review: one independent security read (nothing critical or high; one medium point, the printed bill's data) and a second reader on the fixes; see `docs/SECURITY.md`, twenty-ninth review. The medicine line's local date has no test.

## 1.26.0 (30 December 2026): an operation on the patient's bill

### Added

- **A finished operation is offered on the patient's draft bill,** under "Not yet billed" with the visits, tests, scans, ward days and medicines already offered there: the operation, its anaesthesia, and each implant that was not withdrawn. Each can be added once. An operation still to come, under way or called off is not offered.
- **Prices come from the clinic's price list.** `OT` for an operation, or `OT-<THE NAME AS BOOKED>` for one operation; `ANAES` or `ANAES-<GENERAL, SPINAL, REGIONAL, LOCAL, SEDATION>` for its anaesthesia; `IMP-<the 14-digit device identifier>` for an implant product. The price code used is shown beside each suggestion.
- **Anaesthesia is billed as given.** The signed anaesthetic record decides the kind. Until it is signed, anaesthesia an anaesthetist gives is not offered, and the bill says why; a local given by the surgeon is billed as planned.
- **A service with no price** can be added by typing its price: what it is and how many come from the record, and it is still billed only once. This holds for every kind of service, not only implants. The audit trail says the price was typed.
- **A corrected implant is not charged twice.** Correcting an implant means withdrawing it and recording it again. A withdrawn implant on a bill is flagged in red there, a draft cannot be issued with it, and the operation's other implants are not offered until that line is dealt with; the reason names the bill.
- **Of a restricted record** the billing desk is told that there was an operation, anaesthesia and an implant, not which.

### Changed

- **A price code may be 80 characters long** (it was 30), so that an operation's name fits.
- **The unpriced services on a draft bill** are now a list with a price box each, in place of one line of text.
- **The demonstration data** has three more prices (operation, anaesthesia, local anaesthesia). An existing installation adds its own on the price list.

### Not in this change

- **No price is invented.** A clinic that sets no `OT` price sees the operation as unpriced and types it.
- **An operation called off after the anaesthetic was given** is not offered; the desk types a line if it is due.
- **After a credit note for a withdrawn implant** the corrected implant stays "not offered" and is typed by hand (a shortcut in `server/billing.ts`).
- **A restricted record's laboratory tests, scans and medicines** are still named on its bill, as before. Lines added before a record was restricted keep their names.
- **No tax lines, no insurance tariff, no package prices,** and no surgeon's or assistant's fee apart from the operation's price.

## 1.25.0 (30 December 2026): the patient sees their coming operation

### Added

- **"My operation" on the portal's Appointments page.** A patient sees each operation booked for them from today on: the planned start in theatre, the operation and its side, the theatre, the surgeon, the anaesthetist when one is named, and the planned anaesthesia. Each look is written in the audit trail.
- **It says what it is not.** Above the list: the time is the planned start in theatre, not when to arrive, and the clinic tells the patient when to come and how to prepare. An operation cannot be changed or cancelled from the portal.
- **Called off before theatre:** the operation stays on the list as "Was planned for ... called off" until its planned day has passed, without the reason, with a line to message the clinic if nobody has explained.
- **A booking made by mistake** (wrong patient, wrong details) is cancelled on the Theatre page with a new tick that says so. It is then not shown to the patient, who would otherwise read someone else's operation, or their own with the wrong side, as "called off". Staff see "booked by mistake, not shown to the patient" on the theatre list and the chart, and the patient's own access history says the cancelled booking was a mistake (fixed words; nothing staff typed).
- **Staff are told what the patient reads:** beside the operation's name in the booking form, and in the cancel form.

### Not shown to the patient

The note for the theatre, why an operation was called off, who booked or cancelled it, an operation that has begun or is finished (its implants are on the implant card; its papers are in the downloaded record), and one called off after the sign in, when the patient was there.

### Changed

- **The database** gains one column on an operation (booked by mistake, off for every existing row).

### Not in this change

- **No message or reminder** is sent when an operation is booked, moved or called off; the patient sees it when they open the portal.
- **No instructions** on fasting, medicines or arrival time: the clinic gives those, and the page says so.
- **The "booked by mistake" tick cannot be changed** after the cancellation (a shortcut in `server/theatre.ts`).
- **An operation booked for a past day and never begun or called off** disappears from the patient's list at midnight with no notice.
- **English only.**

## 1.24.0 (30 December 2026): an implant's barcode is read, not typed

### Added

- **A barcode box in the implant form.** A nurse scans the pack's barcode (or pastes the numbers printed beside it) and presses Enter. The device identifier, the lot, the serial number and the expiry date are filled in for her to check against the sticker. Nothing is saved until she presses Record implant. What the implant is and who made it are still typed: the barcode does not say.
- **It reads the GS1 kind,** the one whose numbers start (01), following the GS1 General Specifications: the device identifier with its check digit, the lot, the serial number, the expiry date (also when given with a time), and the rule for the century of a two-digit year. An HIBC or ICCBBA barcode is named as such and the nurse is told to copy from the sticker.
- **It does not guess.** A scanner that does not pass on the separator between the parts of a barcode leaves no way to tell where the lot ends. Then a lot or serial number that may have another part run together with it is left empty, to be typed; one that merely ends the barcode is filled in with a line saying to check where it ends. A device identifier with a wrong digit, two different lots, or a character no barcode holds is refused with the reason.
- **A label with two barcodes** is read one after the other: each fills what it holds. A different device identifier is another pack, and nothing of the last one stays.
- **The device identifier is kept** with the implant (a new column) and shown on the chart, the printed operation sheet, the patient's implant card, the register and the record export. The register is searched by it too. Of a record closed to the reader it is not shown, and it does not find one: it says what the implant is.
- **The same pack twice** is refused by device identifier and serial number, whatever the spelling of the maker.

### Changed

- **In the implant form, Enter in a box no longer saves;** only the Record implant button does. A scanner ends with Enter, and one aimed at the wrong box would otherwise record its barcode as a lot.
- **A lot or serial number that is a whole barcode** (it begins with a device identifier that checks) is refused by the server.

### Before a clinic relies on a scanner

Nobody here had a scanner. The reader was tested on barcode text, and in a browser with a scanner's keystrokes imitated. On the clinic's own scanner and computer, check once:

- Scan a pack that has both a lot and a serial number, and see that the two boxes hold what the sticker says. If they come out empty with a line about "no separator", switch on the scanner's setting that sends control characters (the separator arrives as Ctrl+]).
- Keyboard layout as the scanner expects (usually US), Caps Lock off, and Enter as the only suffix.
- A square (2D) barcode needs a scanner that reads images.

### Not in this change

- **No camera scanning** from a phone or webcam, and no barcode printed on the implant card.
- **No lookup of the device identifier** in a public device database (GUDID, EUDAMED), so the maker, model and MRI conditions are not filled in.
- **HIBC and ICCBBA barcodes are not read.**
- **With a scanner that drops separators,** about one numeric lot in twenty is left to be typed although nothing was wrong with it. That is the price of not guessing.

## 1.23.0 (29 December 2026): the patient's implant card

### Added

- **An implant card for each patient.** Every implant recorded as placed in a patient, and not withdrawn, goes on one card: what it is, the maker, the lot, the serial number, where in the body and on which day it was placed, the operation and the surgeon, with the patient's name, record number and date of birth. What it carries follows the items an implant card gives under Regulation (EU) 2017/745, Article 18(1)(a); no conformity with that regulation is claimed.
- **The clinic prints it.** A nurse or physician opens "Print the implant card" in the Operations block of the chart, for the patient to take home. A record closed to the reader stays closed, and answers the same whether or not it holds an implant.
- **The patient opens their own.** The portal home page shows "My implants" with a link to the same card, to print or to keep on a phone. It shows an implant once its operation is signed out, like the rest of the portal. A patient with no implant is told so.
- **What the card does not say is written on it.** It lists only implants placed and recorded at this clinic, and it does not say whether a scan such as MRI is safe with an implant.
- **Audited.** The clinic's printing is written to the audit trail and named in the patient's own access history; the patient's own reading is audited too.

### Not in this change

- **No barcode or UDI on the card:** the sticker is still typed in, so the card has no device identifier to scan.
- **English only.** The card is not offered with Hindi or Telugu headings.
- **Implants placed elsewhere, or before the clinic used this system,** cannot be added to the card.
- **No maker's information** (model, material, MRI conditions, expected lifetime): the clinic records only what is on the sticker.
- **The expiry date is not on the card.** It is on the chart, the printed operation sheet and the downloaded record.
- **An operation never signed out** keeps its implant off the patient's portal card (the clinic's own card lists it); the theatre list reminds staff of operations left open.

## 1.22.0 (29 December 2026): the theatre count sheet and the implant register

### Added

- **A count sheet for each operation.** While the patient is in theatre, two people write down the first count of swabs, needles and blades, and instruments, then anything added, then the closing count. The sheet shows what is expected at closing. This follows the WHO Guidelines for Safe Surgery 2009, Objective 7; the counting itself, and the decision about a count that does not agree, stay with the team.
- **The sign out waits for the closing count.** Once counting has begun, the sign out is refused until a closing count is written down. An operation with no counts signs out as before.
- **A closing count that does not agree** is saved only with what was done about it. The person signing out is then shown, and ticks, a sentence that says the count does not agree and the surgeon knows. The audit trail says so.
- **Counts are kept as written.** One entered wrongly is struck out with a reason and stays on the sheet. After a strike-out or an addition the earlier closing count no longer stands: the team counts again. A sheet on which a closing count was ever taken cannot be emptied.
- **Implants, from the sticker.** From the first cut on, and afterwards, a nurse or physician records each implant: what it is, the maker, the lot, the serial number, the expiry date and where it was placed. One past its expiry date on the day is still recorded and shown in red. One entered in error is withdrawn with a reason and kept.
- **A serial number is accepted once.** The same maker, lot and serial number on a second implant is refused, on this patient or another.
- **The implant register.** A new page, reached from the Theatre page, finds who received an implant by lot, serial number, maker or kind, for a recall or a safety notice. Matches in archived patient records are counted, not listed.
- **Shown** on the chart, on the printed operation sheet (struck-out counts marked) and in the record export (FHIR `Procedure.focalDevice`). The patient's access history names each of these actions.

### Changed

- **The sign out of an operation on which counting has begun** now needs a closing count. Nothing changes for an operation with no counts.

### Not in this change

- **No barcode or UDI scanning:** the sticker is typed in.
- **No product catalogue of implants** and no link to stock or to the bill.
- **No notice to a regulator or a maker;** the register answers "who received it", nothing more.
- **The second counter is typed as a name,** not chosen from the accounts, so the system cannot check who they are. It refuses the name of the person signed in.
- **Counts written on the wrong patient's sheet, once a closing count is among them, are cleared only by counting again** (marked as a shortcut).
- **A record the reader may not open** is found in the register only by its whole lot or serial number of four characters or more, and shows who and when, not what or by which maker.
- **The patient sees implants in the downloaded copy of the record,** not on a portal page.
- **Counts are not in the record export.** They are on the chart and the printed sheet.

## 1.21.0 (29 December 2026): the anaesthetist of an operation

### Added

- **The anaesthetist is named.** When an operation is booked on the chart a physician can be named as its anaesthetist. A nurse or physician can also name, change or clear the anaesthetist from the theatre list, while the operation is booked or under way.
- **Nobody is in two operations at once.** A person cannot be the surgeon of one operation and the anaesthetist of another at the same time, or the anaesthetist of two. One person may be both in the same operation (a local case). For an operation already under way the question asked is who is in theatre now, not the planned hour.
- **A reminder of records owed.** The Theatre page lists, for the anaesthetist who was named, their finished operations with no signed anaesthetic record, oldest first, and any called off with a draft left. A local case owes none unless one was begun.
- **Shown where the surgeon is shown:** on the chart, on each row of the theatre list, on the printed sheet and in the record export (FHIR `Procedure` performer).
- **In the audit trail.** A naming says who was named and who was named before; a booking says whom it named. The patient sees it in their access history.

### Changed

- **Care-team access (only where the clinic has turned it on).** The anaesthetist named on an operation is on the patient's care team from 30 days before the planned day until 7 days after the sign out, or after the operation is called off following the sign in. Someone who named themself is not on the team by that; a colleague saving the same name makes it count. Both numbers are our choice, not a standard.
- **A move is refused when the operation's anaesthetist is in another operation at the new time,** as it already was for the surgeon.

### Not in this change

- **No anaesthetist's own list or rota:** the name is on the operation, nothing more.
- **Any physician can be named;** the system holds no record of who is trained to give an anaesthetic.
- **The name cannot be changed once the operation has finished or been called off.** A record written by someone else still carries its author's name.
- **Two namings of the same person made in the same instant can both pass** (marked as a shortcut, as for the surgeon).
- **An operation left signed in and never signed out** keeps its people from being named on another operation that is under way, until it is signed out.
- **At the sign in the people are not checked, only the patient.** Someone named on an operation under way who is booked into another that starts before it ends is not refused (marked as a shortcut).

## 1.20.0 (29 December 2026): the anaesthetic record, and the signed papers of an operation on one printed sheet

### Added

- **The anaesthetic record.** From the sign in, a physician writes on the patient's chart the assessment before the operation, the ASA physical status class, the anaesthesia given, the airway, the drugs and fluids given, any events, when the anaesthetic started and ended, and the care in recovery.
- **A draft until the patient has left theatre.** It is saved as often as needed, any physician who may open the chart can carry it on, and a form filled from an older copy is refused. It is signed once, after the sign out, when it says which anaesthesia and which drugs were given; after that it is only added to.
- **Kept when an operation is called off.** An operation can be called off after the sign in, when a spinal or an induction may already have been given. The record stays on the chart, can be finished and signed, is printed with why the operation was called off, and goes into the record export as an operation not done.
- **What was given is chosen, not copied.** The form shows the anaesthesia that was booked and leaves "Anaesthesia given" to be chosen. "Emergency" needs a class. A time in the future, or more than a day before the sign in, is refused.
- **The signed papers of an operation on one printed sheet.** A "Print" link on the chart opens the operation as it ran (operation, side, surgeon, theatre, the three pauses), the signed operation note and the signed anaesthetic record, each with what was added to it. A draft is never printed. Each opening of the sheet is audited and shows in the patient's access history.
- **On the theatre list.** Each row says whether the anaesthetic record is signed or in draft, and a finished operation under general, spinal or regional anaesthesia or sedation says when it has none.
- **In the record export.** A signed anaesthetic record travels with its operation (FHIR `Procedure` note), with its start and end and what was added to it. A draft is not exported.

### Changed

- **An operation called off after the sign in is in the record export when its anaesthetic record is signed** (status "not done", with the reason). Before, no called-off operation was exported.
- **Care-team access (only where the clinic has turned it on).** An operation called off after the sign in now counts like one that finished: its surgeon stays on the patient's team for 30 days and the nurses for the rest of that day. One called off before the sign in still puts nobody on a team.

### Not in this change

- **A summary, not a minute-by-minute anaesthetic chart.** No vital signs over time, no gas or infusion rates, no connection to a monitor.
- **The ASA class is recorded as a class only.** The Society's definitions are not reproduced in the app.
- **No anaesthetist on the booking.** So nobody is reminded of a record still owed, and with care-team access on the anaesthetist gives a reason to open the chart.
- **The printed sheet is in English only;** it is a paper for clinicians.
- **No implant register or count sheet.**
- **The patient does not see these papers on a portal page;** they are in the copy of the record they download.
- **Free text:** no coded drugs, no checks on the doses written here, and no AI draft.

## 1.19.0 (27 December 2026): the operation note, and the theatre team on the care team

### Added

- **The operation note.** Once an operation has begun (from the time out), a physician writes on the patient's chart what was found, what was done, any complications, the blood loss, specimens sent, who assisted, and the care to follow.
- **A draft until signed.** It is saved as often as needed, and any physician who may open the chart can carry it on. A form filled from an older copy is refused rather than wiping what a colleague saved since.
- **Signed once, after the sign out.** Signing needs the findings and what was done, asks for confirmation, and makes the note permanent under the signer's name. Pressing Enter in a field saves a draft; it never signs.
- **Added to, never changed.** After signing, a physician adds a correction, a late finding or a result, each under their own name and time.
- **Who reads it.** Nurses and physicians who may open the chart read a signed note. A draft's text is shown only to those who can write one; others are told a draft exists and whose it is.
- **A reminder for the surgeon.** The Theatre page lists the surgeon's own finished operations with no signed note, oldest first, and each row of the list says whether its note is signed, in draft or missing.
- **In the record export.** A signed note travels with its operation (FHIR `Procedure`: note, complication, follow-up), with what was added to it. A draft is not exported.

### Changed

- **Care-team access (only where the clinic has turned it on).** An operation now puts its surgeon on the patient's care team, from the booking until 30 days after the sign out, and the nurses on the day of the operation, until the end of the day it finishes on. Nobody is put on a team by an operation they booked themself. An operation booked and never started, or signed in and never signed out, stops counting (after 30 days for the surgeon, 2 days for the nurses).

- Every form now submits by POST, so a click before a page has finished loading cannot put what was typed into the address bar.

### Not in this change

- **No anaesthetic record, implant register or count sheet,** and no printed operation note.
- **The patient does not see the note on a portal page;** it is in the copy of the record they download.
- **The note is free text:** no coded procedure, and no AI draft.
- **Every nurse is on the team on the day of an operation;** there is no theatre roster (marked as a shortcut). An operation carried over from an earlier day does not put the nurses on the team, so they give a reason for that patient.
- **A physician named as surgeon is on the team.** Whoever books can name any physician; the booking is audited and the patient sees it.
- **Operations finished before this version have no note** and all appear in their surgeon's reminder.

## 1.18.0 (27 December 2026): operating theatre lists

### Added

- **Theatres.** The administrator names the operating theatres on a new Theatre page, and takes one out of use when nothing is still to come in it. The administrator sees how many operations are to come, never who.
- **Booking an operation, from the patient's chart.** A physician or nurse enters the operation, the side, the anaesthesia, the surgeon, the theatre, the planned start and the minutes. The side and the anaesthesia are chosen each time; nothing is filled in.
- **No two places at once.** A booking is refused when the theatre, the patient or the surgeon is already in an operation at that time, and says until when. An operation that finished early gives its time back, so a patient can return to theatre.
- **The day's list.** Each theatre's operations in planned order, with the patient's ward and bed, and links to the day before and after. An operation begun on an earlier day and not signed out stays on today's list.
- **The three safety pauses, in order.** Sign in (before anaesthesia), time out (before the first cut) and sign out (before the patient leaves) are each recorded with a ticked confirmation, by name and time, after the three pauses of the WHO Surgical Safety Checklist (2009). None can be skipped, and the pause box repeats the patient, the operation and the side. This records that the theatre's own checklist was completed; it does not replace it.
- **Moving and calling off.** An operation that has not started moves to another time or theatre. One can be called off, with the reason, until the first cut.
- **In the record export.** An operation that took place is a FHIR `Procedure` with its side, surgeon and times. One only booked or called off is not exported as done.

### Changed

- Confirming a patient's death also calls off their operations still to come. The list of decided death records shows how many, and after a death is taken back that they are to be booked again; they are not put back automatically.
- Today's theatre list also carries what an earlier day left open: an operation not signed out, and one booked that never started.
- The patient's "Who has seen my record" has plain words for an operation booked, moved, cancelled or checked.

### Not in this change

- **No anaesthetic record, operation note, implant or count sheet.** The list says who, what, where and when, and that each pause was made. (The operation note came in 1.19.0.)
- **A record that needs a reason shows who and when on the list, not what.** With care-team access on, the surgeon and the theatre team are not on a patient's team by the operation alone, so they give a reason for each patient.
- **The surgeon is not held across theatres:** two bookings for one surgeon made in the same instant in two theatres can both pass (marked as a shortcut).
- **No charge is added to a bill, no message goes to the patient, and the patient does not see a coming operation on the portal.**
- **Planned times only:** an operation that overruns does not push the next one, and nothing stops a second patient being signed in to the same theatre.

## 1.17.0 (27 December 2026): nursing care plans

### Added

- **A nursing care plan on every hospital stay.** On the stay page a nurse, a physician or a medical assistant adds each thing the patient needs from nursing: the need, the aim, what is to be done, and how often to look again (every shift, twice a day, once a day, every three days). Everyday needs are suggested as you type; the words are the nurse's own.
- **Reviews.** Each need is looked at again and marked improving, no change or worse, or closed because the aim is met or it is no longer needed. "Worse" and "no longer needed" ask for a few words. The last three reviews show under the need, earlier ones one click away, each with who and when.
- **Overdue reviews are visible.** The need whose review is due soonest is on top with the time it is due; once that time has passed it turns red, and the bed board shows "1 care plan review due" on the patient's bed.
- **The handover draft knows the plan.** The assistant's draft for the next shift is given the open needs, their aim, the last review and any review that is overdue. It is still a draft the nurse reads and saves.
- **In the record export.** Each need is a FHIR `CarePlan` tied to the stay. A need whose aim was met is "completed"; one dropped, or still open when the stay ended, is "revoked", never left "active" on a finished stay.

### Changed

- A stay entered for the wrong patient can no longer be withdrawn once a care plan need has been written in it, the same rule as for a dose, a fluid entry or a handover.
- In the handover draft, the facts about the medicines round and the fluid balance carry their own labels. They shared labels with the chart's medicine list and one liver score, so a sentence of the draft could be checked against the wrong fact.
- The patient's "Who has seen my record" has plain words for a need added to, or reviewed on, the care plan.

### Not in this change

- **No coded nursing diagnoses and no library of ready-made plans.** The common coded lists are licensed; the plan is plain words.
- **A need cannot be edited or reopened.** A need written wrongly is closed as "no longer needed" with the reason and written again.
- **Closing a need has no "are you sure".** The choice itself says "close".
- **An overdue review raises no message.** It shows on the bed board and the stay page.
- **The patient sees the plan only in the downloaded copy of the record**, not on a portal page.
- **Operating theatre lists** came in 1.18.0.

## 1.16.0 (27 December 2026): ward rosters; a change of attending physician

### Added

- **Ward rosters.** The administrator's ward set-up lists, for each ward, the nurses who work there, with a choice to add a nurse and a button to take one off. Where the clinic uses care-team access, a ward with a roster opens its patients' charts to those nurses without a reason and asks any other nurse for one; a ward with no roster keeps every nurse, so nothing changes until a clinic fills one in. A nurse cannot put herself on a ward.
- **A change of attending physician during a stay.** On the stay page, someone already looking after the patient hands the patient over to another physician. With care-team access on, a stated reason alone is not enough and nobody names themself. The patient sees the change, and who made it.
- **A stay that needs a reason says so.** On the bed board, a patient whose chart the reader may not open without a reason links to the chart ("Open chart, with a reason"); the stay page, opened directly, explains and links to the chart instead of failing.

### Changed

- In the patient's "Who has seen my record", being sent from a message or a hospital stay to the chart to give a reason has its own plain line.

### Not in this change

- **A roster says who works on a ward, not who is on shift.**
- **A nurse who opened a chart with a reason can move the patient to another ward**, also her own, and is then on that ward's team for the stay. It is audited and the patient sees both steps.
- **Medical assistants are not put on rosters**; they are on the team on the day of a visit, as before.

## 1.15.0 (26 December 2026): the shared lists follow the chart rule; own physician; attending by account

### Added

- **The patient's own physician can be recorded.** The front desk's patient page and the chart's Record tab have an "Own physician" choice. Where the clinic uses care-team access, that clinician opens the chart without giving a reason; only a clinician on the team (or the desk) changes it, and nobody names themself. The patient sees each change, and by whom.
- **The attending physician is chosen by account when a patient is admitted.** The admit form lists the physicians with an account. With care-team access on, that physician is on the team for the stay; a namesake is not. When nobody is chosen, whoever admits is stored, as before.

### Changed

- **What a message says needs the chart.** In the inbox and on the Today page, a message from a patient whose chart the reader may not open without a reason (a restricted record, or a patient outside the reader's care teams) is listed with its urgency, so none is missed; the subject and text are not shown until the chart is opened with a reason. Reading, answering and closing the conversation follow the same rule. A possible emergency says so, and says to phone the patient.
- **The reason for a visit needs the chart, for clinicians.** On the schedule and in the list of portal requests, a clinician who may not open the chart without a reason sees "Not shown" in place of the reason and of the notes on reminder calls. The front desk, which books the visit, sees them as before.
- Both changes apply to a restricted record in every clinic, also one that does not use care-team access.
- The record of an admission names the attending physician.

### Not in this change

- **The deteriorating-patients list stays open to every clinician.** It shows a name and an early-warning score and nothing else; its purpose is that a sick patient is not missed.
- **No ward rosters.** During a hospital stay every nurse is on the patient's care team.
- **The attending physician cannot be changed during a stay.** A physician who takes over is named on the care team by hand.

## 1.14.0 (26 December 2026): care-team access

### Added

- **Care-team access, as a clinic setting.** With `CARE_TEAM_ACCESS=true` on the server, a physician, nurse or medical assistant opens a chart freely only when on the patient's care team. Anyone else is asked why, as for a restricted record: the reason opens the record for four hours, is recorded, and is shown to the patient in "Who has seen my record". The setting is off unless the clinic turns it on, and then nothing changes: every clinician opens every chart, as before.
- **The team is worked out from the record, so nobody keeps a list for it to work.** On the team: the clinician of a visit in the last 12 months or coming up; nurses and medical assistants on the day of a visit; while the patient is in hospital, the nurses and the physician who admitted them or is attending; the patient's own physician where one is recorded; and anyone named by hand. A visit a clinician booked, confirmed or put back themself does not count, and nobody names themself.
- **Names added by hand.** On the chart's Record tab a physician or nurse who is on the team names a colleague, or takes a name off. The patient sees who was added, by whom, and who was taken off.
- **Lists follow the rule.** Results to review, reports, the bed board and the recall list show a patient outside the reader's teams by name only; the detail needs the chart to be opened.
- **The administrator sees which way the clinic is set**, on the System tab.

### Changed

- A row a reader may not see in a list now reads "Not shown: open the chart first, with a reason" (it said "Restricted record").
- A stated reason is now written to the audit log before the record opens, so a record never opens without its trace.

### Not in this change

- **The shared lists stay shared.** The schedule (with each visit's reason), the patient inbox, the deteriorating-patients list and the patient search show every patient to every clinician, as they do for a restricted record.
- **No ward rosters.** During a hospital stay every nurse is on the team, and the attending physician is matched by the name written on the stay.
- **No screen sets "the patient's own physician" yet**, so that rule applies only where the field was filled by an import.
- The front desk, the laboratory bench, the pharmacy counter and the administrator are untouched: they never open a chart.

## 1.13.1 (26 December 2026): two timing gaps around a death

### Added

- **The bench says when a sample was taken.** An order whose sample was never ticked as collected now has a "Sample taken at" field on the result form and the report form. Left blank it is this moment, as before. A time in the future, or more than a week before the test was ordered, is refused.
- **No sample is dated after a death.** For a patient with a confirmed death the field must be filled, and a time after the death is refused: to the minute when the time of death is known, otherwise by the day. Before, the result was stamped as collected at the moment it was entered, which could be after the death. The same check applies to a result typed into the chart by hand.

### Changed

- **A visit on a day after the death is not marked as attended.** "Arrived" and "Visit done" are refused, and not shown, for a visit dated after the day of a confirmed death; it can still be cancelled or marked as a no-show. A visit on the day of death itself can be marked as it went. Before, a visit booked between a death and its confirmation could be marked as attended.
- **A first report keeps the sample's time on the order.** Filing a preliminary report on an order not ticked as collected now marks the sample as collected at the time given, so a second report of the same order is not asked again.

### Not in this change

- A result arriving as an HL7 message is filed with the time the outside laboratory gives, whatever the record says about a death; refusing it would lose a result.
- A "sample collected" tick already on an order is trusted, even if it was made between a death and its confirmation, and changing a date of death does not recheck sample times already filed.
- The week before the order is my choice of limit, not a published rule.

## 1.13.0 (26 December 2026): what the review of the death record left open

### Added

- **A stay entered for the wrong patient can be withdrawn.** On the stay's page, a nurse or physician says what happened and withdraws it. The stay is kept on the record, marked "entered in error", and counts for nothing: the bed is free at once for the patient who is really in it, nothing is billed for it, and it no longer says the patient was alive that day (which could block the true date of a death). Possible only while no dose, fluid or handover has been charted in it and it is not on a bill. A stay that has already ended is withdrawn by a physician, and its signed summary stays readable. Other systems are told with an HL7 cancelled-admission message (A11); the FHIR export marks it `entered-in-error`.
- **A wrong click on the schedule can be put right.** "Not arrived" undoes "Arrived", "Undo no-show" undoes "No-show", and "Book again" puts back a cancelled visit, after checking the clinician is still free at that time.
- **After a confirmed death, nothing new is started.** The pharmacy's list no longer shows the patient's prescriptions and a hand-over is refused; no new sample is taken (the bench is told the patient has died); a medicine, a test, a referral or an admission is refused with a pointer to the correction on the patient's record. A sample drawn before the death is still reported. A death that one person has reported and nobody has confirmed changes none of this.

### Changed

- **A visit can take only sensible steps.** Booked to arrived, no-show or cancelled; arrived to done, back to booked, or cancelled; nothing after done. Before, any status could be set from any other by a direct call, so a visit the patient attended could be turned into a no-show. A second click on the same button changes nothing.
- **A request that was never given a time is not "booked again".** A cancelled portal request has no clinician and no real time; the desk books a new visit instead.

### Not in this change

- **What was charted is not moved.** A stay with a dose, fluid or handover charted in it cannot be withdrawn; the entries stay on the record they were made on.
- **A prescription or order is not stopped by a death.** It stays on the record as written; it is the hand-over, the new sample and anything new that are refused. Imaging, notes and vaccines can still be added, and unpaid bills are untouched.
- **"Arrived" can be undone**, so it proves a patient was alive that day only until someone undoes it; each step is in the audit trail. A visit marked done cannot be changed.

## 1.12.0 (26 December 2026): a proper record of a death

### Added

- **A death is recorded as a deliberate step.** On the patient's page, staff who keep registration details (front desk, nurse, physician) record the date of death, the time if known, and who told the clinic and how, and tick that they checked it is the right patient. A date in the future, before the date of birth, or before a visit the patient attended is refused.
- **Reminders stop at once; the rest waits for a second person.** As soon as one person records it, reminder calls and messages and the recall list stop for that patient, and staff cannot start a portal message. The portal account and booked visits are left as they are until a different person confirms.
- **Two people, one of them clinical.** The person who confirms or refuses is never the person who recorded it, and at least one of the two is a physician or a nurse. A death a physician or a nurse recorded can be refused only by a physician or a nurse. The person who recorded a step can withdraw it.
- **Confirming closes the portal and cancels visits.** The patient's portal account is closed and its open sessions end, visits requested or booked for the future are cancelled, and new visits are refused: booking, giving a portal request a time, and putting a cancelled visit back. An administrator cannot reopen the account or open a new one, and staff cannot write to the patient through the portal, while the record shows the death.
- **Correcting needs two people too.** "The patient has not died" and "the date or time is wrong" are asked for by one person and confirmed by a different one, under the same rule. Taking a death back clears it, reopens exactly the accounts the death closed and shows the desk which visits were cancelled, so they can be booked again. Nothing is rewritten: every step stays on the record with who recorded it and who decided it.
- **Ending a hospital stay as died opens the same step.** The physician can give the time of death (otherwise it is taken as now). Reminders stop at once and a second person confirms on the patient's record. A stay cannot be ended as died while another step on the same record is waiting, so no report is passed over in silence.
- **A list of steps waiting.** "Death records" appears in the menu, with a count, while a step waits that the signed-in person may decide. The page lists steps waiting and those decided in the last 30 days, with the visits a death cancelled. For a restricted record it shows the name and the step only.
- **The exported record says so.** A confirmed death is in the FHIR export as `deceasedDateTime`: the time when it is known, the day alone when only the day is. A report nobody has confirmed is not exported.

### Changed

- **Ending a stay as died no longer sets the date of death by itself.** In 1.11.0 one person's choice of "Died" at discharge marked the patient with that moment as the date. It now opens the step above.
- **The upgrade brings older records into line.** A patient whose stay ended as died before 1.11.0 is marked as having died with the time the stay ended. Every death already on the record gets a step that says so, its portal account is closed and visits still booked are cancelled, exactly as a confirmed death now does; taking it back reopens them. Where the record contradicts itself (a stay ended as died, yet the patient was admitted or seen on a later day), the upgrade decides nothing: reminders stop and a step waits for a physician or a nurse to confirm or refuse.
- **The recall list reads the patient's own record only**, not old hospital stays, so a patient whose death was taken back is listed again when a visit is due.

### Not in this change

- **A single-clinician clinic still needs a second member of staff** to confirm. Until then reminders have stopped but the portal stays open and visits stay booked.
- **Open prescriptions, laboratory orders and unpaid bills are left as they are** when a death is confirmed. The pharmacy can still hand over a medicine prescribed before the death.
- **Cancelled visits are not booked again by themselves** when a death is taken back, and their list is shown for 30 days.
- **No death certificate, cause of death or notification to an authority.** This is the clinic's own record that a patient has died.
- **The family's access to the record** after a death is by asking staff, who can print or export it; there is no account for a relative.
- **A wrongly reported death can be recorded again straight after it is refused**; each attempt is in the audit trail.
- **Two staff accounts held by one person would count as two people.** Staff accounts are opened by an administrator under the two-person rule of 1.5.0; nothing here checks further.

## 1.11.0 (26 December 2026): the recall list, for patients due a visit with none booked

### Added

- **A list of patients to bring in.** From the schedule, "Recall list" shows patients who are due a visit and have none coming: none waiting as a portal request from the last 30 days, none booked in the next 30 days, and none held in the last 14 days.
- **Two things put a patient on it.** A continuing medicine about to run out: a supply of 28 days or more, from 7 days before it ends until 90 days after, counted from the day the pharmacy handed it over (or from the prescription when it was bought elsewhere). An order written and given during a hospital stay does not count. And an overdue check a visit settles: HbA1c in diabetes, or blood pressure in hypertension, as the chart's existing care rules already work them out.
- **The desk learns only that a visit is due.** Staff who may not read the chart see the name, the number and "A visit is due". Which medicine, which check and since when are shown only to people who may read the chart.
- **Calls are recorded.** Spoke to the patient, left a message or no answer, with an optional note. An unanswered call leaves the patient to contact; someone reached or messaged moves to "Contacted in the last 14 days" and returns to the list after that if still no visit is booked. Booking a visit takes them off.
- **A message that a visit is due needs its own yes.** The words said to a patient before they agree now cover both appointment reminders and a note that a visit is due. A yes recorded before this version covers appointment reminders only: the record says so, the desk can ask again, and the patient can add it with one button in the portal.
- **The message says very little.** The clinic's name, that a visit is due, how to book and how to stop the messages. No medicine, no test, no condition, no date.
- **A death recorded at discharge now marks the patient as having died.** Until now a stay could end as "died" while the patient's record stayed as before, so reminders and this list could still have reached the family. Reminders, messages and the recall list all stop for that patient.

### Not in this change

- **Nothing is sent by the system**, as before: a person rings or sends each message and records it.
- **Other overdue care does not bring a patient in**: vaccines, and medicines the chart suggests but the clinician has not prescribed, stay on the chart for the next visit.
- **A prescription with no length recorded** is not seen as running out; prescriptions written in words only are not on the list.
- **Restricted records are left off the list**; their clinician sees what is due in the chart.
- **Overdue checks are worked out for at most 200 patients** with a long-term condition, and kept for five minutes, so a result filed a moment ago can take that long to remove someone.
- **Recording a death is still thin.** It happens only by ending a hospital stay as "died"; the portal account stays open and booked visits are not cancelled; one recorded in error needs a change in the database. (Done properly in 1.12.0.)
- **A walk-in is not known to have been seen**: only an appointment counts as a visit.

## 1.10.0 (26 December 2026): reminders by SMS and WhatsApp, only with the patient's agreement

### Added

- **A patient's answer about reminders by message is recorded.** On the registration details (and the chart's Record tab) the desk records, for SMS and for WhatsApp separately, whether the patient agrees, how the answer was given (in person or by telephone) and, when someone else answered, who. The words to say to the patient are on the screen, and each answer keeps the version of those words. Nothing is preselected.
- **Every answer is kept.** A new answer never overwrites the old one: the old one is stamped as replaced and stays under "Earlier answers" with who recorded it and when.
- **An agreement is for one mobile number.** It needs a mobile number on the record (a landline is refused), and it ends by itself when that number changes; the screen then says "ask again".
- **A child's reminders need a parent.** For a patient under 18 the desk must enter the parent or guardian who agreed, and the portal cannot turn reminders on. Stopping them never needs anyone's name.
- **The patient can change the answer alone.** The portal's Appointments page shows what the clinic will send, whether SMS and WhatsApp reminders are on, and one button to turn each on or off. An answer the desk records appears in the patient's list of who has touched the record.
- **The schedule offers a message only where the patient agreed.** For a booked visit, the desk sees "open WhatsApp (or SMS) with the reminder": a link that opens the clinic's own phone or WhatsApp with the number and the text filled in. After sending, the desk records it, and the record points at the answer it relied on. The server refuses the record when there is no current agreement on that channel for the number on the record.
- **The reminder says very little.** The clinic's name, the day and time, and how to change the visit or stop the messages. No name, no reason for the visit, no clinician, nothing clinical.
- **A patient who asked not to be telephoned but agreed to messages** stays on tomorrow's list and can be messaged, not called.

### Not in this change

- **Nothing is sent by the system.** A person sends each message from the clinic's own phone. Sending automatically needs a messaging provider registered in the clinic's name (docs/OWNER-DECISIONS.md, item 7).
- **The words said to the patient were written by the developers**, in English only, and have not been read by a lawyer. No compliance with the DPDP Act is claimed.
- **The answers are not in the FHIR export** of the patient's record yet.


## 1.9.0 (26 December 2026): supplier invoices checked against what arrived, and credit notes for returns

### Added

- **A supplier's invoice is checked against what arrived.** On a sent purchase order the pharmacist records the supplier's invoice (number, date, amount). The page compares everything billed on the order with what actually arrived at the order's costs and says which it is: matches, billed for more than arrived, part not billed yet, or cannot be checked because a line that arrived has no cost. An invoice is then recorded as paid with a date and a payment reference. When the order is billed for more than arrived, or cannot be checked, it is paid only with a note saying why, and the audit log marks that payment. "Paid" is a record: nothing is sent to a bank, and one person records and pays (a listed shortcut).
- **The same invoice cannot be entered twice.** The same number from the same supplier is refused on any of that supplier's orders, whatever the capitals or spacing, and when two people enter it at the same moment only one gets in (database test with four at once).
- **An invoice entered by mistake is removed, with a reason, before it is paid.** The audit log keeps its number, amount and the reason. A paid invoice cannot be removed or paid again.
- **The supplier's credit note is recorded against a return.** Each return on the stock page shows "credit awaited" until the credit note (number, amount, date) is recorded, once. Every return still waiting stays on the list however old it is.
- **What is owed at a glance.** The purchase orders page shows how many supplier invoices are unpaid and their total, how many returns still wait for a credit note, and marks each order that has an invoice to pay (older orders with an unpaid invoice stay on the list).
- **A return's supplier has its own field.** It was kept at the end of the note in the previous change; the upgrade moves it out of the notes of existing returns (tested on notes with brackets of their own).

### Found by review and fixed before release

Two independent reviewers read this change. The first found six faults and the second, reading the fixes, four more; all are fixed, and each has a test except one wording fix. A third reviewer found no fault in the final code but found that three of those fixes had no test that would fail without them; those tests were added (51 newer returns in front of one still waiting; an invoice on a cancelled order, in the browser; a payment that waits while its invoice is removed). The ones that mattered: an invoice disappeared from view when its order was cancelled; two people could enter the same invoice at the same moment; a pasted name with an unusual space character slipped past the duplicate check; a mistyped invoice could never be corrected; a return waiting for credit dropped off the list after 50 newer returns; removing and paying the same invoice at the same moment showed a crash message. My own tests found one more before the reviews: a bill that could not be checked was refused with the wrong reason.

### Not built

A second person to approve a payment, sending payments to a bank, tax (GST) lines on a supplier's invoice, a statement per supplier that nets invoices against credit notes. Units returned after receipt do not reduce what an invoice is checked against; the credit note is the record of that.

### Also in this release (merged from `feat/supplier-returns`)

- **Stock returned to a supplier.** On a batch, the count form has a third reason, "Returned to the supplier". It takes the units off the shelf (a return must be a minus number and cannot take the shelf below zero) and the stock page lists the last 50 returns with batch, note, who and when. Each return keeps the supplier it went to: the form has a "Returned to" field, prefilled with the batch's supplier and required when the batch has none, because one batch can have come from two suppliers and a later delivery changes the batch's supplier. Two independent reviewers found the two halves of that (the list read the batch's current supplier; then the saved name was still a guess when a batch had two suppliers); both fixed, with a database test of a batch delivered by two suppliers. The supplier's credit for a return is not tracked. Database and browser tests; no database change.
- **Hindi and Telugu dictation measured, and the result shown where the clinician dictates.** Ten Hindi and ten Telugu public recordings (Google FLEURS, CC BY 4.0, kept outside the repository) went through the local Whisper model. With the language chosen: Hindi 30% of words wrong (14% of characters), Telugu 90% (68%). Left to guess, the model wrote 2 of 10 Hindi clips in Urdu script and all 10 Telugu clips in Tamil script. The dictation control now says to choose the language, warns that Telugu is poorly recognised, and says Hindi needs reading before saving. The measuring script prints a character error rate beside the word error rate (unit test). Twenty read-aloud recordings is a small sample and none is clinical speech.

## 1.8.0 (24 December 2026): reminder calls for tomorrow's appointments

### Added

- **Reminder calls for appointments.** The schedule shows, for each booked visit that has not started, the patient's mobile number and language, and a small form: what happened (spoke to the patient or family, left a message, no answer; nothing is preselected) and an optional note. Each attempt is kept with who made it and when; once the patient is reached the visit needs no more calls. Today's page links to the calls still to make for tomorrow. A patient who asked not to be telephoned is marked on their details and is never listed for a call. Nothing is sent by SMS or WhatsApp: that needs a messaging provider and the patient's consent to it.

### Review

One independent reviewer read the change and found four small faults, all fixed: tomorrow's count included patients with no mobile number, who cannot be called; two desks could both record the same call; the patient's own access log had no wording for a reminder call; the note on a call could not be typed in. A second reviewer then read those fixes, confirmed all four, and found one fault in the new form: "spoke to the patient" was preselected, so a hurried click could record an unanswered call as answered and take the patient off the list. The outcome is now a required choice with nothing preselected (browser test). Nobody independent has read that last one-line fix. The first reviewer found no new exposure of contact details: every role that sees the schedule already sees the patient list with numbers.

### Database

One migration (21): `noReminders` on a patient and the `AppointmentReminder` table.

### Checked

Lint and types clean; 367 unit tests; 70 of 70 database tests on a fresh database; a fresh production build; 40 of 40 browser tests; 105 of 105 access checks; the migration applied to a copy of the 1.7 data (1,436 rows, none lost or changed); `npm audit` 0. Looked at: the schedule with a call recorded.

### Not verified

Docker and the encrypted backup were run after the pull request was opened (21 migrations on an empty database, healthy; backup restored cleanly), but nobody signed in to the containerised app. Codex could not review: its usage limit was reached. No front-desk staff have tried the call list.

## 1.7.0 (24 December 2026): the time a dose was really given, credit notes and refunds, pharmacy purchase orders

### Added

- **Credit notes and refunds on bills.** A credit note takes an amount off an issued or paid invoice (a service not given, a wrong charge); the lines stay as issued. What was then overpaid can be refunded, never more than the clinic holds. Both are numbered (CN-, RF-), need a reason, are on the audit log, and show on the invoice, the printed bill and the patient's own bills. An invoice with nothing paid is still cancelled, not credited.

- **Pharmacy purchase orders.** The pharmacist writes an order to a supplier, prints it, marks it sent, and receives each delivery against it: the batch goes on the shelf and the order's "arrived" count goes up together. No more than was ordered is taken against an order; an order closes itself when everything has arrived, or is closed short with a reason. The orders page lists medicines at or below their reorder level that are on no open order.

### Review

An independent reviewer read the whole change before it was pushed and found eight faults, all fixed with a test each. A second reviewer then read those fixes and found five more (the round never offered the late-charting form for an ended course; the same fix let an extra dose into an ended course with fixed times; an order line in another letter case started a second spelling on the shelf; the minute a medicine was prescribed in was refused; two people removing one order line), all fixed. A third reader then read that round and found three more, one of them serious (a medicine name with "%" in it, such as "Dextrose 5%", was filed under "Dextrose 50%"), all fixed; nobody independent has read those last three fixes.

- **A late-charted high-alert dose could lean on a second check made after it was given,** and used up a check meant for the next dose. A check now counts only if it was confirmed shortly before the time the dose was given.
- **A time written in by hand could be filed under the wrong dose** (an 08:05 time under the 14:00 dose). The time must now fit the dose it is filed under.
- **The supplier's price on a purchase order became the price charged to patients.** The order's cost no longer touches the shelf price; a new batch keeps the medicine's selling price and reorder level unless told otherwise.
- A dose could be dated before the medicine was prescribed; a dose given just before a course ended could not be charted afterwards; two credit notes could turn an unpaid bill into a "receipt"; the reason for a credit note or refund was copied into the audit log that administrators read; a line could leave a purchase order while it was being sent.

### Database

Four migrations (17 to 20): `chartedAt` on a dose record; credit and refund totals on an invoice and the `InvoiceAdjustment` table; the dose-time index renamed; `PurchaseOrder` and `PurchaseOrderLine`. No existing row is changed except that `chartedAt` is filled from `recordedAt`.

### Checked

Lint and types clean; 367 unit tests; 69 of 69 database tests on a fresh database; a fresh production build; 39 of 39 browser tests; 105 of 105 access checks; the four migrations applied together to a copy of the 1.6 data (1,387 rows, none lost or changed); `npm audit` 0. Looked at: the invoice with a credit note and refund, a purchase order part received, the medicines round with the late-charting field.

### Not verified

The encrypted backup was not run again for this version (Docker was, after the pull request was opened: 20 migrations on an empty database, healthy). Codex could not review: its usage limit was reached. No nurse, pharmacist or accountant has reviewed the late-charting, purchasing or refund rules. A refund is a record only: nothing is sent to a bank.

### Fixed

- **The one-record-per-dose-time index of 1.6 has the name Prisma expects.** PostgreSQL had cut the name short; it worked, but the schema check reported a difference.
- **A dose charted late carries the time it was given.** The dose form has a "Charting it late?" time (within the last 12 hours, during the stay, never in the future). The next dose is counted from the time given, and the history shows both times. This closes the limit left open in 1.6.

## 1.6.0 (24 December 2026): results under the right order, missed doses stay visible, ABHA check, local speech, real scans read

Branch `feat/safer-results-speech-abdm`, on top of 1.5.0. Nothing from 1.5.0 was removed.

### Fixed

- **A laboratory message that carries several orders files each result under its own order.** Before, every result in the message could be attached to the first order named. Orders the message names are marked collected; a result for an order the app does not know is kept as unfiled and shown to clinicians, not dropped.
- **A missed fixed-time dose stays on the medicines round as overdue.** A dose due at 08:00 that nobody recorded used to disappear once the 14:00 dose came due. Each fixed time is now its own slot: it stays, marked overdue, until it is given, held or refused, and one slot cannot be recorded twice (the database refuses it).

### Added

- **An approver account that one administrator opened alone is not that administrator's second person** until someone else vouches for it (another approver, or `scripts/confirm-account-request.ts <email> --vouch` on the server). Closes the last way one person could approve their own account changes.
- **A per-minute limit on the machine interfaces** (laboratory HL7 and imaging DICOMweb): `INTERFACE_MAX_PER_MINUTE`, default 120, then 429.
- **Checking an ABHA number by a code** sent to the patient's phone, from the registration details. The answer is compared with the registration and differences are listed; the check is recorded and audited, and cleared when the number changes. `ABDM_MODE` is `off` (default), `mock` (practice: the record says no real verification was made) or `sandbox`. The sandbox client is tested against a stand-in only (see "Not verified").
- **Dictation with a local Whisper model.** The browser sends plain 16 kHz WAV, so `whisper.cpp` needs no converter; a "Language spoken" choice; a five-minute time limit of its own; and `scripts/eval-speech.ts`, which scores a folder of recordings by word error rate through the same code dictation uses.
- **RLE-packed DICOM files are read** (exact, nothing lost), and a file in the retired big-endian form is refused with its own message. `scripts/check-dicom-samples.ts` says, file by file, whether the viewer can read a folder of scans.
- **Hindi and Telugu beside the fixed headings** of the visit summary, discharge summary, prescription and bill, chosen on the sheet. What a clinician typed is printed as typed. The sheet says the phrases have not been checked by a native speaker.
- **An importer for the Common Drug Codes for India files** (`scripts/import-cdci.ts`): dry run by default, never overwrites names the clinic entered, leaves the high-alert decision to the rules. Tested on made-up files only.
- **Tests for the image-draft adapter** against a stand-in model, and that it stays off when no model is named. No medical image model was downloaded or used.

### Found by two independent reviews of this version, and fixed in it

- **The two-person rule held in one direction only.** The account an administrator opened alone could not confirm that administrator's requests, but the administrator could confirm the other account's. Now neither counts as the other's second person until someone else has confirmed the account. Vouching never overrules a request that is waiting or was refused.
- **A sensitivity panel is filed under the culture its parent field names**, not under the order that happened to come before it in the message.
- **One record per dose time, enforced by the database.** The round shows the day of a missed dose; the form always sends the time it showed, so a page left open cannot answer a different dose; a dose given a little ahead closes the next time; a course that has ended still shows a time nobody recorded.
- **The ABHA check**: the result is written only if the number has not changed meanwhile; wrong codes are audited and limited to ten a minute for each user; names in Indian scripts and initials are compared; what differed is kept with the check and shown.
- **The medicine-list importer** never shortens an ingredient list, leaves out a name when any of its brands cannot be read, and removes names a later list no longer gives.
- **A packed scan may unpack to at most 8 MB**, so a small file cannot fill the server's memory.
- **Refused calls no longer count against the interface limit**, so a machine that is being refused recovers after a minute.
- **A long recording** falls back to the original file when the plain WAV would be over the 12 MB limit, and a failed upload shows an error.
- **Found by a third reviewer, who read the fixes above**, and fixed:
  - A course of a set number of days could show one dose too many: a time of day that falls just after the course ends was called due in the hour or two before the end. Times at or after the end are no longer doses.
  - While last night's dose still had no record, tonight's dose given a little early could only be filed as last night's. Tonight's time is now offered beside it, with the day shown, and the overdue label shows the day.
  - A record sent from a page loaded before a dose fell due is refused with "reload the page", not filed against whichever time is waiting.
  - A time left unrecorded when a course ended needs a reason when it is finally recorded.
  - A sensitivity panel's words go into its own culture's report, and its parent number is read when it carries a namespace (`ORD-A&HIS`).
  - A later release of the same medicine list (same words before the comma in its label) now really takes out the names it no longer has, and relabels the ones it keeps.
- **Found by a fourth reviewer, who read those fixes**, and fixed:
  - With two cultures under one order number, a sensitivity panel's words go to the culture that grew the organism the panel names.
  - The last dose of a course, recorded on time just after the course's end, no longer asks for a reason.
  - When every dose of a course has its record and the course has not quite ended, one more dose needs a reason.
- Smaller: the sheet-language choice reads only known languages; "On leaving" is printed in both languages; the speech measure ignores joiner characters and does not score a failed clip.

### Database

Three migrations: a due time on each dose record, the ABHA check fields on the patient, and one record per dose time with the note of what differed. `bash scripts/test-upgrade.sh 3` applies all three together to a copy of the 1.5 data.

### Checked

Lint and types clean; 365 unit tests; 65 database tests on a fresh database; 39 browser tests on the production build; 103 access checks; the upgrade (1,338 rows, none lost); Docker (16 migrations on an empty database, healthy); encrypted backup and restore; `npm audit` 0. One real recording sent from Chrome through the app to the local Whisper server gave the right words in 11 seconds.

### Known limit added

- A dose charted late is timed at the moment it is recorded; there is no "time actually given" field yet ([docs/ROADMAP.md](docs/ROADMAP.md)).

### Downloaded for testing (kept outside the repository)

- `whisper.cpp` release b5907 for Windows (9.2 MB) and `ggml-large-v3-turbo-q5_0.bin` (574 MB), both MIT.
- 22 de-identified scans from TCIA's Pseudo-PHI-DICOM-Data (CC BY 4.0) and 9 pydicom test files (MIT). Citations in [docs/RADIOLOGY.md](docs/RADIOLOGY.md).

### Measured

- Whisper large-v3-turbo q5_0 on six English clinical sentences spoken by Windows' built-in voices: every word recognised; raw word error rate 23%, all from numbers written as digits and "mg". About 14 seconds a clip on a 20-core laptop without its graphics card.
- All 22 real scans are read. The same MR slice stored explicit, implicit and RLE-packed gives identical values.

### Not verified

- **Hindi and Telugu speech were not measured**: no recordings with known words were available. English was measured on synthetic voices only.
- **The ABDM sandbox client has never been run against ABDM.** Its requests follow third-party descriptions of the version 3 interface.
- **The Hindi and Telugu headings** were not checked by a native speaker.
- **The medicine-list importer** has not read the real package; its column headings are not published.
- The real scans were not looked at by a radiologist or compared with a diagnostic workstation.

## 1.5.0 (24 December 2026): two people for every account change, prescriptions written as fields, laboratory reports in words, printed papers

Branch `feat/safe-accounts-structured-care`, on top of 1.4.0. Nothing from 1.4.0 was removed; every earlier test still passes, some with new wording.

### Added

- **Two people for every account change.** A new account, a password reset and removing two-step sign-in are asked for by an administrator and confirmed, on the new *Account requests* page, by a different administrator or a physician. The one-time password is made in two halves: one for the person who asked, one for the person who confirmed. A new account cannot sign in until it is confirmed; a request lapses after 72 hours; refusing and withdrawing are recorded. A clinic with a single administrator and no physician can still start: that person acts alone and the audit log says so.
- **A written recovery process** for a forgotten password and a lost phone ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), "Accounts and recovery"): own recovery codes first, then a two-person reset, then a script on the server when nobody can be reached.
- **Prescriptions written as fields.** Dose, unit, route, how often, times of day, "only when needed" with a least interval, and number of days. The prescriber reads the sentence it becomes before saving; fields that disagree are refused. On a ward the round follows the times of day, and a course stops being due when its days are over. A prescription can still be written in words.
- **An unknown medicine name is questioned, not waved through.** A name the safety rules and the clinic's list do not know makes the prescriber say what it contains and whether it is high-alert. On a ward, a name nobody has classified is handled as high-alert. The published high-alert classes always count and cannot be answered away. The allergy and interaction checks read a brand as its ingredients.
- **The clinic's own medicine list** (Pharmacy, Medicine names): brand and local names, what each contains, and whether this clinic treats it as high-alert. Kept by pharmacists and physicians, every change audited. `scripts/import-medicine-names.ts` loads a licensed list from a CSV file. No brand list ships with the product.
- **Laboratory reports in words.** A culture, a microscopy report or any result that is not a number is filed whole (up to 8,000 characters), one report for each test requested, with each organism and the sensitivities the laboratory reported for it, exactly as sent. A physician marks each report read, once, with what was done. The bench can type a report against an order. Ten report tests can be ordered.
- **Results lists with no ceiling.** Abnormal results, reports and unfiled results are shown 50 at a time with their true totals and the age of the oldest; the limit of 100 is gone.
- **Printed papers on one layout**: visit summary, discharge summary, bill or receipt, and the prescription, for staff from the record and for the patient from the portal. Clinic address, phone and registration number are optional settings. The visit summary carries only the text written for the patient.
- **A Hindi or Telugu dosing line** on the printed prescription, for prescriptions written as fields, built from fixed phrases and printed beside the English. The sheet says the phrases have not been reviewed by a native-speaking clinician. Free text is never translated.
- **An upgrade test** (`scripts/test-upgrade.sh`): the new migration applied to a copy of the previous version's data, with a check that no row was lost or changed.

### Changed

- **Two-step sign-in is required for staff unless switched off** (`REQUIRE_STAFF_2FA=false`). It was opt-in.
- The high-alert list gained epidural and intrathecal routes, chemotherapy, anaesthetics, injected sedatives, aminoglycosides and calcium, hypertonic sodium chloride, more brand names and five more opioids. A medicine that is high-alert when injected is handled as injected when nobody wrote how it is given.
- A preliminary number from a laboratory is marked preliminary and never closes the order. A number the laboratory did not give as one (">14") still waits on the unfiled list.
- At the bedside every allergy alert is looked at, not the first; a dose given in an earlier stay counts.

### Security

- A sixth independent review read the 1.5.0 code: no critical findings, 4 high, 4 medium, 8 low; 13 fixed, 1 partly, 2 open and documented. It found no way for one administrator to open or take over an account alone once a second person exists. Details in [docs/SECURITY.md](docs/SECURITY.md).
- The browser tests found that the second half of a one-time password vanished from the page with the request it belonged to. Fixed before release.
- Review of the pull request: when one laboratory message reported two tests, the second was filed with the first one's specimen. Each specimen now stays with the test it was sent under, and one sent under a sensitivity panel goes to that panel's culture (found by an independent review of the first fix). Fixed before release.
- The automated checks now start the app as installed and confirm that staff without two-step sign-in are held at their account page, before checking every role's access with the requirement off (the demo accounts have no authenticator).

### Needs the owner

- A licensed list of Indian medicine names (NRCeS Common Drug Codes for India) needs a registration and a licence in your name: [docs/OWNER-DECISIONS.md](docs/OWNER-DECISIONS.md), item 5. Nothing waits on it.

## 1.4.0 (23 December 2026): closing the loop on results, high-alert medicines and account resets

Branch `feat/closed-loop-safety`, on top of 1.3.0. Nothing from 1.3.0 was removed; every earlier test still passes.

### Added

- **A result a laboratory sent that could not be filed is no longer silent.** A result in words (a culture report), in a unit this record does not use, or not yet final cannot be filed as a number. It is now kept, shown under "Results to review" and on the patient's chart, and counted in the menu, until a physician records what was done about it. That note stays readable on the chart. A message in which nothing could be filed is still refused to the laboratory, and still reaches the clinicians. This follows the test-result follow-up practice in the ONC SAFER guide "Test Results Reporting and Follow-Up".
- **Second check for high-alert medicines.** On the medicines round, insulin, anticoagulants, opioids, methotrexate and injected potassium, magnesium and digoxin (classes from the ISMP list of high-alert medications in acute care) are marked. A dose cannot be recorded as given until a different person, signed in as themselves, has confirmed an independent check within the last 30 minutes. A check is used once. If nobody else can be reached, the nurse says why in its own box, and the dose is recorded and shown as given with no second check.
- **How the round reads a prescription, in plain words.** The prescriber sees it while typing the instructions ("twice a day (every 12 hours)", or "no timing could be read"), and the nurse sees it on every line of the round. The bed board counts medicines whose timing could not be read instead of saying nothing about them.
- **A table of 66 prescription wordings and how each is read** (`src/lib/clinical/nursing.test.ts`), written so a clinician can review it line by line. Any change to the reader that alters one reading fails the tests.
- **Two administrators to take over an account.** The administrator who reset a password cannot also remove that account's two-step sign-in, and the other way round, until the account's owner has taken the account back (set their own password, or set up two-step again). Waiting does not lift it. Refusals are written to the audit log.
- **Audit receipt.** The audit check gives a short receipt (entry number and fingerprint) to keep outside the system, and takes an earlier receipt back: if that entry is gone or reads differently, the log was cut or rewritten. `scripts/backup.sh` saves a receipt beside every backup.
- **Patients can read their own discharge summary and follow-up** in the portal once a stay has ended. The discharge form tells the physician so.

### Changed

- `scripts/backup.sh` gives the database password to the PostgreSQL tools through the environment, not on the command line.
- A laboratory result in words is kept up to 240 characters (it was cut at 40) and marked where it is cut.

### Security

- A fifth independent review read the 1.4.0 code: no critical findings, 4 high, 3 medium, 6 low; 11 fixed, 2 partly. All four high findings were in the new work and were fixed before this version was offered (and one more, a spare second check left over when two people asked at once, was found by the automated reviewer on the pull request and fixed): unfiled results could be dropped when two had the same name, an ordinary "reason" could waive the second check, the high-alert list missed common wording ("Inj. potassium chloride", "sulfate", brand names), and the two-administrator rule could be passed by waiting a day or by two requests at the same moment. See [docs/SECURITY.md](docs/SECURITY.md).

## 1.3.0 (23 December 2026): nursing round, fluid chart, handover, prescriptions on paper, imaging and analyser interfaces

Branch `feat/care-continuity`, on top of 1.2.0. Nothing from 1.2.0 was removed; every earlier test still passes.

### Added

- **Medicines round (medication administration record).** On a hospital stay, each active prescription shows whether a dose is due, overdue or not due yet, worked out from the prescription text ("twice daily", "BD", "every 8 hours", "at night", "as needed", "stat") with the ISMP timing window. A nurse or physician records each dose as given, held or refused. A dose is refused as "given" when the drug matches an allergy on file, a second dose inside the interval needs a stated reason, a single dose cannot be given twice, and two people recording the same dose at the same moment are taken one after the other. The bed board shows doses due and overdue per patient.
- **Fluid balance chart.** Intake and output by route, 24-hour totals and balance, and a flag when urine output is below 0.5 mL/kg/h over 6 hours (the KDIGO urine criterion for acute kidney injury), using the patient's recorded weight. It says nothing until urine has been charted for 6 hours.
- **Shift handover.** A nurse's handover note on the stay, with an optional AI first draft in SBAR form built only from the stay, the latest observations, the medicines round, the fluid chart and the chart facts, with the same evidence check as letters. The nurse edits and saves it.
- **Prescription on paper.** A print layout of the current medicines with allergies, prescriber and date, from the chart and from the patient's own portal.
- **Outside results in another unit are converted, not refused**, for a published list of pairs (creatinine µmol/L, glucose and cholesterol mmol/L, haemoglobin g/L, HbA1c mmol/mol, urine ACR mg/mmol and others). The original value and the factor are kept in the result's note. Any other unit is still refused.
- **Imaging interface (DICOMweb STOW-RS).** A scanner gateway or PACS can send a study to `POST /api/dicomweb/studies` with a key. It is filed only when the record number and the date of birth in the images both match one patient. Off unless `DICOMWEB_API_KEY` is set.
- **Analyser bridge** (`scripts/mllp-listener.mjs`) for laboratory analysers that only speak HL7 over a raw socket (MLLP): it forwards each message to the existing HL7 address and returns the acknowledgement.
- **Encrypted backups.** With `BACKUP_PASSPHRASE` set, `scripts/backup.sh` encrypts the file (GnuPG, AES-256), deletes the unencrypted dump and proves the encrypted file restores. `BACKUP_KEEP_DAYS` removes old backups.
- **FHIR**: MedicationAdministration joins the export (given = completed; held or refused = not-done with the reason).
- **A guide to the four decisions only the owner can make** ([docs/OWNER-DECISIONS.md](docs/OWNER-DECISIONS.md)): speech model, sample scans, medical model licence, ABDM registration.

### Fixed

- The checks on `main` failed after the 1.2.0 merge because a new advisory was published for a dependency of the charting library (`es-toolkit`, GHSA-mc5p-3gj7-h877, high). Updated; the audit is clean again.
- A machine interface could be sent a body with no stated length and have all of it read into memory before the size check. Both interfaces now stop reading at their limit.

### Security

- A fourth independent review read the 1.3.0 code: no critical findings, 2 high, 6 medium, 3 low; 9 fixed, 1 partly, 1 accepted. The two high findings were in the new dose-timing rules (a weekly medicine could be read as daily; an as-needed medicine could be charted twice without warning) and were fixed before release. Writing an imaging report now asks for access to a restricted record. Table in [docs/SECURITY.md](docs/SECURITY.md).

## 1.2.0 (23 December 2026): hospital workflows, DICOM, dictation and browser tests

Branch `feat/hospital-platform`, on top of 1.1.0. Nothing from 1.1.0 was removed; every earlier screen still works and is covered by the new browser tests.

### Added

- **Wards and hospital stays.** Wards and beds set up by an administrator; a bed board with who is in each bed, the day of stay, the latest NEWS2 and whether observations are overdue (interval from the Royal College of Physicians' NEWS2 guidance); admission, transfer and discharge; a vacated bed goes to "being cleaned" until marked ready. One patient per bed and one open stay per patient are enforced by the database.
- **Discharge summaries and referral letters**, written by the physician or drafted by the AI from the chart with the same evidence check, edited and signed. Referrals stay on a list until the specialist's answer is recorded.
- **Restricted records ("break the glass").** A physician can mark a record restricted. Anyone opening it, including that physician, must type a reason; access lasts 4 hours, is audited, and the patient sees who opened it and the reason given. The restriction covers the chart, exports, AI drafts and downloads.
- **Billing.** A price list, invoices built from what was actually done (visits, tests, imaging, bed-days, dispensed medicines, each billable once), issue, part payments by cash, card, UPI or insurance, never more than is owed, void only before payment. Patients see their issued and paid bills in the portal. Amounts are whole paise, never fractions.
- **Pharmacy stock.** Batches with expiry dates and reorder levels; hand-over can take units from a batch, refusing expired, insufficient or the wrong medicine; deliveries and corrections with a reason; expiring and low stock listed first.
- **DICOM.** Upload the original files of a study, with the patient number in the files checked against the chart; an in-browser viewer with scrolling, window level and width, CT presets, invert and zoom. See [docs/RADIOLOGY.md](docs/RADIOLOGY.md).
- **Dictation.** Record the visit in the browser or choose a recording; any OpenAI-compatible speech service turns it into text for the scribe. Off until `AI_STT_URL` is set. No speech model ships with the product.
- **A verdict on every AI draft.** "It was usable" or "It was wrong" under each draft, counted per feature and model on a new AI quality page for physicians and administrators.
- **HL7 v2 out and in.** Admission, transfer and discharge messages (ADT A01, A02, A03) and laboratory orders (OML O21) as downloads; an authenticated address where a laboratory system can post results and receives a proper acknowledgement. See [docs/INTEROPERABILITY.md](docs/INTEROPERABILITY.md).
- **FHIR**: Encounter, ServiceRequest, ImagingStudy, DiagnosticReport and MedicationDispense join the export.
- **Recovery codes** for two-step sign-in: ten single-use codes for a lost phone.
- **First administrator for a new installation** (`FIRST_ADMIN_EMAIL`): created once at start-up with a one-time password in the server log. Before this, a production install had no way to get its first account.
- **Backup script with a tested restore** (`scripts/backup.sh`).
- **Browser tests** (Playwright, 27 tests) for the seven everyday workflows, every role, three screen sizes, accessibility and keyboard use; **database tests** (21) for the hospital workflows. Both run in CI. See [docs/TESTING.md](docs/TESTING.md).

### Fixed

- A creatinine result in the wrong unit could produce a wrong kidney score; units are now checked against the catalogue wherever a result enters.
- The same HL7 message arriving twice at the same moment could be imported twice; a database rule now allows it once.
- Wrong passwords typed on the account page did not count toward lockout.
- `DATA_KEY` silently fell back to another secret in production; it is now required there.
- After turning on two-step sign-in the person was sent to the sign-in page with no explanation.
- The schedule page scrolled sideways on a phone; the portal's measurements list was invalid for screen readers; `/wards` showed an empty page instead of a refusal to roles with no ward permission. All three were found by the new browser tests.
- The patient's "Who has seen my record" list showed raw internal names for newer actions; they are now in plain words.

### Security

- A third independent review of the 1.2.0 code found no critical issues, 5 high, 5 medium and 13 low. Twenty are fixed, one is partly fixed and two are left open with the reason; the table is in [docs/SECURITY.md](docs/SECURITY.md). Two more were found on the pull request (stay, referral, lab-order and note writes did not ask for access to a restricted record; simultaneous image requests each wrote a log entry) and are fixed. The most serious: an HL7 message for several patients was filed under the first; a restriction could be lifted without a reason; a crafted DICOM file could exhaust memory; a stock batch was matched by the first word of the medicine's name.

### Changed

- Microphone use is allowed for the app's own pages (for dictation); it was blocked entirely before.
- The demo data now includes two wards, a price list and pharmacy stock; `npm run db:seed` adds them to an existing demo database.

## 1.1.0 (22 December 2026): clinical and AI expansion

Branch `feat/clinical-ai-expansion`, on top of 1.0.0. Nothing from 1.0.0 was removed.

### Added

- **Two-step sign-in (TOTP, RFC 6238)** with any authenticator app. The secret is stored encrypted, a code cannot be reused, wrong codes count toward lockout, and an administrator can reset it. `REQUIRE_STAFF_2FA=true` makes it mandatory for staff.
- **Tamper-evident audit log.** Every entry carries a keyed fingerprint chained to the previous entry; administrators can verify the whole chain from the audit tab.
- **Reference library**: load the clinic's own documents, ask questions, get answers where every sentence quotes its passage. Keyword and meaning-based search combined. Ships with the 30 built-in drug-interaction rules as a first document.
- **Trajectory and risk on the chart**: NEWS2 direction since the previous vitals, eGFR slope per year with the KDIGO rapid-progression flag, 4-variable Kidney Failure Risk Equation (2 and 5 years), FIB-4 liver fibrosis index. AST added to the test catalogue.
- **Laboratory**: test orders from the chart, a bench queue, sample collection, result entry, and import of HL7 v2.5 result messages (ORU^R01) with two-identifier patient matching and duplicate refusal. New role: laboratory technician.
- **Pharmacy**: a hand-over list with a repeat safety check at the counter and a recorded confirmation for serious alerts. New role: pharmacist.
- **Imaging**: pictures of studies filed against a patient, an authorized and audited image route, physician reports that are final once signed, and an optional AI draft (off unless `AI_VISION_MODEL` is set).
- `docs/BENCHMARK.md` (other record systems and open models) and `docs/STATUS.md` (what is done, tested and open).
- Tests: 91 → 126 unit tests; access check 37 → 58 checks across eight roles; `scripts/eval-ai.ts library`.

### Fixed after the security review of this version

- **Dates were checked against the moment the server started.** After a day of uptime, a result, a study or a vaccination dated today was refused as "in the future", and a baby born after start-up could not be registered. The limit is now checked on every request. This also affected 1.0.0.
- **An outside result in another unit was filed as if it were ours** (creatinine 88 µmol/L as 88 mg/dL), which would have driven kidney function, risk and dose alerts from a wrong number. Such results are now refused with a plain message; nothing is converted.
- **An outside result could be matched on record number and surname** when the message had no date of birth. A valid date of birth is now required.
- **A partial outside message closed the whole order.** The order now stays on the bench queue until every test is in. Messages are limited to 100 results.
- **Two saves at once could file a test twice, and a double click could record two hand-overs.** The order is locked while saving; one hand-over per prescription is enforced by the database.
- **Two-step set-up did not ask for the password**, so someone at an unattended screen could bind their own phone. It now does, and turning it on ends every session of the account.
- The sign-in page refuses posts; a passage in the reference library can no longer be enormous; only physicians can change what the library quotes; the audit check reports when fingerprinting began; `scripts/reset-two-factor.ts` resets two-step from the command line when no administrator can sign in.

### Changed

- Results typed on the chart, entered at the bench and imported from HL7 share one code path, so flags and the review list behave the same.
- Laboratory and pharmacy staff land on their own queue and have no "Today" page.
- Server actions accept request bodies up to 16 MB so study pictures can be uploaded.

### Upgrade notes

- Run `npm run db:deploy` (four new migrations). Existing audit entries stay valid and are reported as "written before chaining".
- New optional settings in `.env.example`: `DATA_KEY`, `REQUIRE_STAFF_2FA`, `AI_EMBED_MODEL`, `AI_VISION_MODEL`. If `DATA_KEY` is not set the key is derived from `NEXTAUTH_SECRET`; changing either afterwards invalidates stored two-step secrets and the audit chain check, so set `DATA_KEY` once and keep it.
- `ollama pull nomic-embed-text` enables meaning-based search in the library; without it search uses keywords only.
- `npm run db:seed` now creates eight demo accounts.

## 1.0.0 (22 December 2026): rebuilt as Sanativa Health

The original project ("Metapharsic Life Sciences EHR") looked complete but almost nothing behind the screens was real. An audit found hard-coded patient lists, timers standing in for processing, no real AI calls, plaintext built-in accounts including an administrator, 17 API handlers with no permission check, and Next.js 14.0.0 with a known authentication-bypass vulnerability. The original is preserved at git tag `legacy-mock-ui`.

This release replaces it with a smaller product in which every screen works on the database and every claim was run.

### Renamed

- Metapharsic Life Sciences → **Sanativa Health**; assistant → **Sana**. New database name `sanativa_ehr`.

### Removed (mock, and what replaced it)

| Removed | Why | Replacement |
| --- | --- | --- |
| Dashboard with fixed numbers | hard-coded | **Today** worklist from live data |
| Patient list and chart backed by an in-code array | fake fallback data | real registration, search and chart |
| "Med-Gemini" prescribing, `/api/prescriptions`, `/api/medications` | canned responses | prescribing with a tested safety engine and audited overrides |
| Voice, transcript and "auto-document" pages; `/api/scribe` | timers and fixed text | AI scribe with evidence check (text input; dictation is on the roadmap) |
| Symptom mapper, alerts page | fixed content | rule-based message triage, deterioration and unacknowledged-result worklists |
| Digital twin, genomics, predictive timeline, agent "swarm", WhatsApp sync | invented numbers, no data source | none; listed in the roadmap |
| Admin pages and `/api/admin/*` without permission checks | anyone signed in could call them | administration with least-privilege roles and audit log |
| Hard-coded demo accounts and passwords shown on the login page | anyone could sign in as admin | database-only accounts, one-time temporary passwords |
| SSN and Aadhaar fields | unnecessary identity data | ABHA number only |
| 16 one-off repair scripts in the repository root | leftovers | deleted |

### Added

- Service layer with permission check, validation and audit on every operation (`src/server/`).
- Clinical logic with sources and tests: NEWS2, qSOFA, CHA₂DS₂-VASc, eGFR (CKD-EPI 2021), Cockcroft-Gault, BMI (Asia-Pacific); drug interaction, allergy, pregnancy, renal and age checks; 12 care-gap rules; lab reference ranges.
- Free local AI through Ollama with an evidence check, de-identification for non-local endpoints, and a measurement script.
- Patient portal: record in plain words, result explanations in seven languages, messages with emergency detection, appointment requests, access log, FHIR download.
- FHIR R4 `$everything` export and capability statement; ICD-10 and medicine search through the NLM Clinical Tables service.
- Security: lockout, rate limit, nonce CSP and security headers, idle sign-out, immediate session revocation, forced password change.
- Demo data: six fictional patients and six accounts (`npm run db:seed`).
- Tests (91), all-roles access check (`scripts/smoke.mjs`), AI evaluation (`scripts/eval-ai.ts`), CI workflow, Dockerfile and compose file, documentation.

### Changed

- Next.js 14.0.0 → 16.5, React 18 → 19, zod 3 → 4; `npm audit` reports 0 vulnerabilities.
- Symptom parsing in the diagnosis aid no longer counts a denied symptom ("no fever").
- Default country for addresses is India.

### Fixed after review on the pull request

- The deteriorating-patient list read at most 3,000 recent vital signs, so on a very busy day a patient could be missing or scored from a partial set. It now finds each patient's latest set first.
- A slower AI second opinion, or two patient messages arriving together, could overwrite a newer and higher triage priority. Raising a thread is now a conditional write that can never lower it.
- The FHIR capability statement advertised read and search interactions that do not exist. It now lists only the patient `$everything` operation and the per-type patient routes.
- The access smoke test passed locally only because of leftover data; it now creates the access-log entry it checks, and also checks the Today list.

### Upgrade notes

This is a new database. Nothing is migrated from `metapharsic_ehr`, which is left untouched.
