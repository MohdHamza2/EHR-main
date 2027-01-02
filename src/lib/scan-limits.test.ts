import { describe, expect, it, vi } from "vitest";
import { inTurn, place } from "./limit";
import { keptClips, MAX_DICOM_BYTES, MAX_DICOM_INSTANCES, MAX_UPLOAD_BYTES, PART_BYTES, PIECE_BYTES, JOIN_RETRY_MS, NotKnown, PIECE_RETRY_MS, PieceLost, StillFiling, pieceCount, sendFileInPieces, sendInParts, sendPieces, uploadParts, type PartAnswer } from "./scan-limits";

describe("the viewer keeps the files of the clips opened last", () => {
  const clips = (...sizes: number[]) => sizes.map((size, n) => ({ id: `c${n}`, size }));
  const ids = (list: { id: string }[]) => list.map((c) => c.id);
  it("keeps them all while they fit together", () => {
    expect(ids(keptClips(clips(40, 40, 20), 100))).toEqual(["c0", "c1", "c2"]); // exactly full still fits
    expect(keptClips([], 100)).toEqual([]);
  });
  it("lets the oldest go first, and only as many as it must", () => {
    expect(ids(keptClips(clips(40, 40, 21), 100))).toEqual(["c1", "c2"]);
    expect(ids(keptClips(clips(10, 90, 60, 30), 100))).toEqual(["c2", "c3"]);
  });
  it("always keeps the newest, also when it alone is larger than the room", () => {
    expect(ids(keptClips(clips(10, 500), 100))).toEqual(["c1"]);
    expect(ids(keptClips(clips(500), 100))).toEqual(["c0"]);
  });
});

describe("an upload is split into requests that fit", () => {
  it("keeps the order, fills each part and starts a new one when the next file would not fit", () => {
    expect(uploadParts([], 10)).toEqual([]);
    expect(uploadParts([3, 3, 3], 10)).toEqual([[0, 1, 2]]);
    expect(uploadParts([4, 6, 1], 10)).toEqual([[0, 1], [2]]); // exactly full is full, not over
    expect(uploadParts([6, 6, 6], 10)).toEqual([[0], [1], [2]]);
    expect(uploadParts([1, 9, 1, 9], 10)).toEqual([[0, 1], [2, 3]]);
  });
  it("gives a file that is too large a part to itself, so the files around it are not refused with it", () => {
    expect(uploadParts([2, 11, 2], 10)).toEqual([[0], [1], [2]]);
  });
  it("leaves room in a request for a file of the largest size and the form around it", () => {
    expect(uploadParts([MAX_DICOM_BYTES])).toEqual([[0]]);
    expect(MAX_UPLOAD_BYTES).toBeGreaterThan(MAX_DICOM_BYTES + 1024 * 1024);
  });
  it("puts no more in one request than a slow line carries in time, unless told otherwise", () => {
    const MB = 1024 * 1024;
    expect(PART_BYTES).toBe(8 * MB);
    expect(uploadParts([4 * MB, 4 * MB, 1])).toEqual([[0, 1], [2]]);
    expect(uploadParts([5 * MB, 5 * MB])).toEqual([[0], [1]]);
    expect(uploadParts([MB, 9 * MB, MB])).toEqual([[0], [1], [2]]); // a file larger than a part is a part by itself: it goes in pieces
  });
});

describe("a selection of files is sent part by part, and what came of it is said in words", () => {
  const MB = 1024 * 1024;
  const file = (name: string, mb: number) => ({ name, size: mb * MB });
  const ok = (stored: number, skipped = 0, study = "2.25.1"): PartAnswer => ({ status: 200, answer: { stored, skipped, study } });
  const no = (status: number, error?: string): PartAnswer => ({ status, answer: error === undefined ? null : { error } });
  const three = [file("a.dcm", 3), file("b.dcm", 3), file("c.dcm", 3)]; // two parts: a and b, then c

  it("sends nothing for an empty selection, more files than a study holds, or a file that is too large, and says which", async () => {
    const post = vi.fn();
    expect(await sendInParts([], post)).toEqual({ error: "Choose the DICOM files of one study.", refresh: false });
    const many = Array.from({ length: MAX_DICOM_INSTANCES + 1 }, (_, n) => file(`${n}.dcm`, 1));
    expect(await sendInParts(many, post)).toEqual({ error: "You chose 201 files, and a study can hold 200 here. Nothing was sent. Choose the key series.", refresh: false });
    expect(await sendInParts([file("a.dcm", 1), { name: "long-clip.dcm", size: 70 * MB }], post)).toEqual({ error: "long-clip.dcm is 70 MB, and a DICOM file may be 64 MB at most. Nothing was sent. If it is a clip, export it in shorter parts and upload those.", refresh: false });
    expect(post).not.toHaveBeenCalled();
    expect((await sendInParts(many.slice(1), vi.fn(async () => ok(200)))).ok).toBe(true); // 200 files are allowed
    expect((await sendInParts([{ name: "at-the-limit.dcm", size: MAX_DICOM_BYTES }], vi.fn(async () => ok(1)))).ok).toBe(true);
  });

  it("sends one part as it is, with no study named before it, and repeats the server's own words", async () => {
    const post = vi.fn(async () => ok(2, 1)), parts: string[] = [];
    expect(await sendInParts(three.slice(0, 2), post, (n, of) => parts.push(`${n}/${of}`))).toEqual({ ok: true, message: "2 images stored, 1 already on file.", refresh: true });
    expect(post.mock.calls).toEqual([[[0, 1], ""]]);
    expect(parts).toEqual(["1/1"]);
    expect(await sendInParts([file("a.dcm", 1)], async () => ok(1))).toMatchObject({ message: "1 image stored." });
    // refused: the server's reason, with the file it counted named as it was chosen, and the page is left alone
    expect(await sendInParts(three.slice(0, 2), async () => no(400, "File 2: This is not a DICOM file. Nothing was stored."))).toEqual({ error: "b.dcm: This is not a DICOM file. Nothing was stored.", refresh: false });
    expect((await sendInParts(three.slice(0, 2), async () => no(400, "File 9: This is not a DICOM file."))).error).toBe("File 9: This is not a DICOM file."); // a number it cannot place is left as it is
    expect((await sendInParts(three.slice(0, 2), async () => no(400, "Files 2 and 3 differ."))).error).toBe("Files 2 and 3 differ.");
  });

  it("sends the parts in order, adds up what was stored, and tells each later part which study the earlier ones were filed in", async () => {
    const post = vi.fn().mockResolvedValueOnce(ok(0, 2, "2.25.7")).mockResolvedValueOnce(ok(1, 0, "2.25.7")), parts: string[] = [];
    expect(await sendInParts(three, post, (n, of) => parts.push(`${n}/${of}`))).toEqual({ ok: true, message: "1 image stored, 2 already on file.", refresh: true });
    expect(post.mock.calls).toEqual([[[0, 1], ""], [[2], "2.25.7"]]); // the study is carried on also when the first part stored nothing new
    expect(parts).toEqual(["1/2", "2/2"]);
  });

  it("stops at a part that is refused, names the file as the person chose it, and says what was already filed and what was not sent", async () => {
    const four = [...three, file("d.dcm", 6)]; // three parts
    const post = vi.fn().mockResolvedValueOnce(ok(2)).mockResolvedValueOnce(no(400, "File 1, frame 3: The picture is cut short. Nothing was stored."));
    expect(await sendInParts(four, post)).toEqual({
      error: "Part 2 of 3 was not filed: c.dcm, frame 3: The picture is cut short. Nothing from this part was stored. The part before it was filed (2 images stored), and the part after it was not sent. If the images already filed are not this patient's, remove that study from the list above.",
      refresh: true,
    });
    expect(post).toHaveBeenCalledTimes(2);
    const last = vi.fn().mockResolvedValueOnce(ok(2)).mockResolvedValueOnce(ok(1)).mockResolvedValueOnce(no(400, "These files carry a different patient number from this record (SH1). Nothing was stored. Check you have the right patient."));
    expect((await sendInParts(four, last)).error).toBe("Part 3 of 3 was not filed: These files carry a different patient number from this record (SH1). Nothing from this part was stored. Check you have the right patient. The 2 parts before it were filed (3 images stored). If the images already filed are not this patient's, remove that study from the list above.");
  });

  it("says in its own words what a lost connection, an ended session, a refusal on the way and a failure on the server mean, says so when it is not known whether a part was filed, and fetches the page again only when that can help", async () => {
    const lost = "The connection was lost before the server answered. Check the connection and send the same files again: images already on file are not stored twice.";
    const quick = async () => {}; // a part with no answer or a failure on the way is sent again after a pause: here without the wait
    expect(await sendInParts(three.slice(0, 1), async () => { throw new TypeError("Failed to fetch"); }, undefined, quick)).toEqual({ error: lost, refresh: false });
    const later = await sendInParts(three, vi.fn().mockResolvedValueOnce(ok(2)).mockRejectedValue(new TypeError("Failed to fetch")), undefined, quick);
    // no answer came: the part may have been filed all the same, and the page, not fetched again, does not show the study
    expect(later).toEqual({ refresh: false, error: `It is not known whether part 2 of 2 was filed: ${lost} The part before it was filed (2 images stored). If the images already filed are not this patient's, reload this page and remove that study.` });
    // signed out: the page would only turn into the sign-in page and take the message with it
    const out = await sendInParts(three, vi.fn().mockResolvedValueOnce(ok(2)).mockResolvedValueOnce(no(401, "Your session has ended. Please sign in again.")));
    expect(out).toMatchObject({ refresh: false, error: expect.stringMatching(/^Part 2 of 2 was not filed: Your session has ended\. Sign in again, then send the files again.* reload this page and remove that study\.$/) });
    expect(await sendInParts(three.slice(0, 1), async () => no(413))).toMatchObject({ refresh: false, error: expect.stringContaining("refused on its way to the server") });
    expect((await sendInParts(three.slice(0, 1), async () => no(413, "One upload may carry 64 MB of DICOM files."))).error).toBe("One upload may carry 64 MB of DICOM files.");
    expect((await sendInParts(three.slice(0, 1), async () => no(503, "The server is taking in other large uploads just now."), undefined, quick)).error).toBe("The server is taking in other large uploads just now.");
    const broke = "Something went wrong on the server. Try again: images already on file are not stored twice.";
    expect((await sendInParts(three.slice(0, 1), async () => no(500, "Server error"), undefined, quick)).error).toBe(broke);
    expect((await sendInParts(three.slice(0, 1), async () => no(502), undefined, quick)).error).toBe(broke);
    expect((await sendInParts(three.slice(0, 1), async () => ({ status: 200, answer: null }))).error).toBe(broke); // an answer that is not the server's
    // after an earlier part: a failure, an answer from something in between, or one that cannot be read leaves it unknown; a refusal does not
    const unknown = /^It is not known whether part 2 of 2 was filed: Something went wrong on the server\..* remove that study from the list above\.$/;
    for (const answer of [no(500, "Server error"), no(502), no(503), no(504, "Gateway Time-out"), { status: 200, answer: null }]) {
      expect(await sendInParts(three, vi.fn().mockResolvedValueOnce(ok(2)).mockResolvedValue(answer), undefined, quick)).toEqual({ refresh: true, error: expect.stringMatching(unknown) });
    }
    for (const answer of [no(400, "These files belong to another study."), no(413), no(404), no(503, "The server is taking in other large uploads just now.")]) {
      expect((await sendInParts(three, vi.fn().mockResolvedValueOnce(ok(2)).mockResolvedValue(answer), undefined, quick)).error).toMatch(/^Part 2 of 2 was not filed: /);
    }
  });

  it("sends a part again when no answer came, it came late or something went wrong on the way, says so, and does not send a refusal or a large file's own failure again", async () => {
    const noWait = () => { const waits: number[] = []; return { waits, pause: async (ms: number) => { waits.push(ms); } }; };
    // the second part of a study of many small files meets a broken connection twice, then goes through
    const log: string[] = [];
    const post = vi.fn().mockResolvedValueOnce(ok(2)).mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(no(502)).mockResolvedValueOnce(ok(1));
    expect(await sendInParts(three, post, (n, of, again) => log.push(`${n}/${of}${again ? " again" : ""}`), async (ms) => { log.push(`wait ${ms}`); })).toEqual({ ok: true, message: "3 images stored.", refresh: true });
    expect(post.mock.calls).toEqual([[[0, 1], ""], [[2], "2.25.1"], [[2], "2.25.1"], [[2], "2.25.1"]]); // the same part, naming the same study
    expect(log).toEqual(["1/2", "2/2", "2/2 again", `wait ${PIECE_RETRY_MS[0]}`, "2/2 again", `wait ${PIECE_RETRY_MS[1]}`]); // said before the wait, so the button says so during it
    // every kind of trouble on the way is tried three more times, and a late answer (408) too
    for (const answer of [no(500, "Server error"), no(502), no(503), no(503, "The server is busy."), no(504, "Gateway Time-out"), no(408)]) {
      const each = noWait(), failing = vi.fn(async () => answer);
      await sendInParts(three.slice(0, 1), failing, undefined, each.pause);
      expect([failing.mock.calls.length, each.waits]).toEqual([4, PIECE_RETRY_MS]);
    }
    const slow = "The upload did not reach the server in time. Check the connection and send the same files again: images already on file are not stored twice.";
    expect((await sendInParts(three.slice(0, 1), async () => no(408), undefined, noWait().pause)).error).toBe(slow);
    // when the lost answer may have been the answer to a filing, the count says what it cannot know; not otherwise
    const twice = "2 already on file. A part did not go through the first time and was sent again, so images counted as already on file may have been stored by that first sending.";
    expect(await sendInParts(three.slice(0, 2), vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(ok(0, 2)), undefined, noWait().pause)).toEqual({ ok: true, refresh: true, message: `0 images stored, ${twice}` });
    expect((await sendInParts(three.slice(0, 2), vi.fn().mockResolvedValueOnce(no(408)).mockResolvedValueOnce(ok(0, 2)), undefined, noWait().pause)).message).toBe("0 images stored, 2 already on file."); // it never arrived the first time
    expect((await sendInParts(three, vi.fn().mockResolvedValueOnce(ok(0, 2)).mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(ok(1)), undefined, noWait().pause)).message).toBe("1 image stored, 2 already on file."); // the part that was sent again had nothing on file
    // a refusal that follows a sending that may have been filed is not "was not filed", and the server's "nothing was stored" is not repeated
    const reported = no(409, "This study has been reported, so no images can be added to it. Nothing was stored.");
    const after = await sendInParts(three, vi.fn().mockResolvedValueOnce(ok(2)).mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue(reported), undefined, noWait().pause);
    expect(after.error).toBe("It is not known whether part 2 of 2 was filed: This study has been reported, so no images can be added to it. An earlier sending of this part did not go through and may have been filed all the same: reload the page to see what is on file. The part before it was filed (2 images stored). If the images already filed are not this patient's, remove that study from the list above.");
    expect((await sendInParts(three.slice(0, 1), vi.fn().mockResolvedValueOnce(no(502)).mockResolvedValue(reported), undefined, noWait().pause)).error).toBe("This study has been reported, so no images can be added to it. An earlier sending of these files did not go through and may have been filed all the same: reload the page to see what is on file.");
    // the same when the refusal is an ended session or a late upload; and a first part of several is "these files", with no part named
    const unsureThen = (answer: PartAnswer, files = three) => sendInParts(files, vi.fn().mockResolvedValueOnce(ok(2)).mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue(answer), undefined, noWait().pause);
    expect(await unsureThen(no(401))).toMatchObject({ refresh: false, error: expect.stringMatching(/^It is not known whether part 2 of 2 was filed: Your session has ended\. Sign in again.* An earlier sending of this part did not go through and may have been filed all the same/) });
    expect((await unsureThen(no(408, "The upload was cut off before it had all arrived. Nothing was stored. Try again."))).error).toMatch(/^It is not known whether part 2 of 2 was filed: The upload was cut off before it had all arrived\. Try again\. An earlier sending/);
    expect((await sendInParts(three, vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue(reported), undefined, noWait().pause)).error).toBe("This study has been reported, so no images can be added to it. An earlier sending of these files did not go through and may have been filed all the same: reload the page to see what is on file.");
    // a large file whose pieces the server no longer holds: its "so it was not filed" is not repeated either
    expect((await unsureThen(no(410, "Some pieces of this file are no longer held, so it was not filed. Send the file again."), [three[0], { name: "long-clip.dcm", size: 20 * MB }])).error).toMatch(/: Some pieces of this file are no longer held\. Send the file again\. An earlier sending of this part/);
    // known not to have been filed before: a late sending, and the server's own "busy"
    for (const first of [no(408), no(503, "The server is busy.")]) {
      expect((await sendInParts(three, vi.fn().mockResolvedValueOnce(ok(2)).mockResolvedValueOnce(first).mockResolvedValue(reported), undefined, noWait().pause)).error).toMatch(/^Part 2 of 2 was not filed: This study has been reported, so no images can be added to it\. Nothing from this part was stored\. The part before/);
    }
    // four sendings, then it is given up and said as before
    const dead = noWait(), never = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    expect((await sendInParts(three.slice(0, 1), never, undefined, dead.pause)).error).toMatch(/^The connection was lost before the server answered/);
    expect([never.mock.calls.length, dead.waits]).toEqual([4, PIECE_RETRY_MS]);
    // not sent again: a refusal, an answer that is not the server's, and a large file whose pieces or filing were already tried again
    for (const answer of [no(400, "This is not a DICOM file."), no(401), no(409, "This study has been reported."), no(413), { status: 200, answer: null }]) {
      const once = noWait(), refused = vi.fn(async () => answer);
      expect((await sendInParts(three.slice(0, 1), refused, undefined, once.pause)).error).toBeTruthy();
      expect([refused.mock.calls.length, once.waits]).toEqual([1, []]);
    }
    for (const failure of [new PieceLost(), new NotKnown("not known"), new StillFiling("A file of yours is still being checked and filed, which may be this one.")]) {
      const once = noWait(), failing = vi.fn(async () => { throw failure; });
      expect((await sendInParts([{ name: "long-clip.dcm", size: 20 * MB }], failing, undefined, once.pause)).error).toBeTruthy();
      expect([failing.mock.calls.length, once.waits]).toEqual([1, []]);
    }
    // NotKnown is said as not known, like a lost connection
    expect((await sendInParts([three[0], { name: "long-clip.dcm", size: 20 * MB }], vi.fn().mockResolvedValueOnce(ok(1)).mockRejectedValueOnce(new NotKnown("not known")), undefined, noWait().pause)).error).toMatch(/^It is not known whether part 2 of 2 was filed: The connection was lost/);
  });
});

describe("large files are handled one at a time", () => {
  const later = () => { let go!: () => void; const p = new Promise<void>((r) => { go = r; }); return { p, go }; };
  it("starts the next only when the one before has finished, in the order asked", async () => {
    const a = later(), b = later(), seen: string[] = [];
    const first = inTurn("t1", async () => { seen.push("a starts"); await a.p; seen.push("a ends"); return 1; });
    const second = inTurn("t1", async () => { seen.push("b starts"); await b.p; return 2; });
    const third = inTurn("t1", async () => { seen.push("c starts"); return 3; });
    await Promise.resolve(); await Promise.resolve();
    expect(seen).toEqual(["a starts"]);
    a.go(); await first;
    await Promise.resolve(); await Promise.resolve();
    expect(seen).toEqual(["a starts", "a ends", "b starts"]);
    b.go();
    expect(await Promise.all([first, second, third])).toEqual([1, 2, 3]);
    expect(seen).toEqual(["a starts", "a ends", "b starts", "c starts"]);
  });
  it("lets the next one run after one that failed, and gives the failure to its own caller only", async () => {
    const failed = inTurn("t2", async () => { throw new Error("no"); });
    const next = inTurn("t2", async () => "ran");
    await expect(failed).rejects.toThrow("no");
    expect(await next).toBe("ran");
  });
  it("does not make work of one kind wait for work of another", async () => {
    const a = later(), seen: string[] = [];
    const held = inTurn("t3", async () => { await a.p; });
    await inTurn("t4", async () => { seen.push("other ran"); });
    expect(seen).toEqual(["other ran"]);
    a.go(); await held;
  });
});

describe("only so many large files are held at once", () => {
  it("gives out as many places as there are, then none, and one again when one is given back", () => {
    const a = place("p1", 2), b = place("p1", 2);
    expect(a && b).toBeTruthy();
    expect(place("p1", 2)).toBeNull();
    expect(place("p2", 1)).not.toBeNull(); // another kind has its own places
    a!();
    const c = place("p1", 2);
    expect(c).not.toBeNull();
    expect(place("p1", 2)).toBeNull();
    b!(); c!();
  });
  it("counts a place given back twice as given back once", () => {
    const a = place("p3", 1);
    a!(); a!();
    const b = place("p3", 1);
    expect(b).not.toBeNull();
    expect(place("p3", 1)).toBeNull(); // the second call did not free a place that was never taken
    b!();
  });
});

describe("a large file is sent in pieces", () => {
  const MB = 1024 * 1024, size = 9.5 * MB; // three pieces: 4, 4 and 1.5 MB
  const ok: PartAnswer = { status: 200, answer: null };
  const no = (status: number, error = "no"): PartAnswer => ({ status, answer: { error } });
  const noWait = () => { const waits: number[] = []; return { waits, pause: async (ms: number) => { waits.push(ms); } }; };

  it("cuts a file into pieces of four megabytes, the last one what is left", () => {
    expect([pieceCount(1), pieceCount(4 * MB), pieceCount(4 * MB + 1), pieceCount(MAX_DICOM_BYTES)]).toEqual([1, 1, 2, 16]);
    expect(PIECE_BYTES).toBe(4 * MB);
  });

  it("sends every piece in order, says which is on its way, and notes each that arrived", async () => {
    const post = vi.fn(async () => ok), sent = new Set<number>(), said: string[] = [];
    expect(await sendPieces(size, sent, post, (n, of) => said.push(`${n}/${of}`))).toBeNull();
    expect(post.mock.calls).toEqual([[0, 0, 4 * MB], [1, 4 * MB, 8 * MB], [2, 8 * MB, size]]);
    expect(said).toEqual(["1/3", "2/3", "3/3"]);
    expect([...sent]).toEqual([0, 1, 2]);
  });

  it("carries on where it stopped: a piece that arrived is not sent again", async () => {
    const post = vi.fn(async () => ok), sent = new Set([0, 2]);
    expect(await sendPieces(size, sent, post)).toBeNull();
    expect((post.mock.calls as unknown[][]).map((c) => c[0])).toEqual([1]);
    expect(await sendPieces(size, sent, post)).toBeNull(); // nothing left to send
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("sends a piece again after a pause when no answer came, it did not arrive in time or something went wrong on the way, says so, and gives up after the last try", async () => {
    const { waits, pause } = noWait(), sent = new Set<number>(), said: string[] = [];
    const post = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(no(502)).mockResolvedValueOnce(no(408)).mockResolvedValue(ok);
    expect(await sendPieces(size, sent, post, (n, of, again) => said.push(`${n}/${of}${again ? " again" : ""}`), pause)).toBeNull();
    expect(post.mock.calls.map((c) => c[0])).toEqual([0, 0, 0, 0, 1, 2]);
    expect(waits).toEqual(PIECE_RETRY_MS);
    expect(said).toEqual(["1/3", "1/3 again", "1/3 again", "1/3 again", "2/3", "3/3"]);
    // no answer four times over: the piece is given up, and the pieces before it stay noted
    const lost = noWait(), some = new Set<number>(), dead = vi.fn().mockResolvedValueOnce(ok).mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(sendPieces(size, some, dead, undefined, lost.pause)).rejects.toBeInstanceOf(PieceLost);
    expect(dead.mock.calls.map((c) => c[0])).toEqual([0, 1, 1, 1, 1]);
    expect(lost.waits).toEqual(PIECE_RETRY_MS);
    expect([...some]).toEqual([0]);
    // a server that keeps failing is given up the same way: either way the piece did not arrive
    const failing = noWait(), always = vi.fn(async () => no(500, "Server error"));
    await expect(sendPieces(size, new Set(), always, undefined, failing.pause)).rejects.toBeInstanceOf(PieceLost);
    expect([always.mock.calls.length, failing.waits]).toEqual([4, PIECE_RETRY_MS]);
  });

  it("stops at a refusal without trying again, and does not note the refused piece", async () => {
    const { waits, pause } = noWait(), sent = new Set<number>();
    const post = vi.fn().mockResolvedValueOnce(ok).mockResolvedValueOnce(no(403, "You do not have permission to do that."));
    expect(await sendPieces(size, sent, post, undefined, pause)).toEqual(no(403, "You do not have permission to do that."));
    expect(post).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([]);
    expect([...sent]).toEqual([0]);
    for (const status of [400, 401, 410, 413]) expect((await sendPieces(size, new Set(), async () => no(status), undefined, pause))?.status).toBe(status);
  });

  it("asks for the file to be joined and filed once every piece has arrived, and answers with what came of that", async () => {
    const filed: PartAnswer = { status: 200, answer: { stored: 1, skipped: 0, study: "2.25.1" } };
    const piece = vi.fn(async () => ok), finish = vi.fn(async () => filed);
    expect(await sendFileInPieces(size, new Set(), piece, finish)).toBe(filed);
    expect([piece.mock.calls.length, finish.mock.calls.length]).toEqual([3, 1]);
    // a refused piece is the answer, and nothing is asked to be joined
    const never = vi.fn(async () => filed);
    expect((await sendFileInPieces(size, new Set(), async () => no(403), never)).status).toBe(403);
    expect(never).not.toHaveBeenCalled();
    // a refusal of the file itself leaves the pieces noted: the tick for files with no patient number can be given without sending it again
    const sent = new Set<number>();
    expect((await sendFileInPieces(size, sent, piece, async () => no(400, "These files carry no patient number."))).status).toBe(400);
    expect(sent.size).toBe(3);
    const again = vi.fn(async () => ok);
    expect(await sendFileInPieces(size, sent, again, finish)).toBe(filed);
    expect(again).not.toHaveBeenCalled();
  });

  it("asks again when the server is still filing a file of this person's, and says it is not known when that goes on", async () => {
    const busy = no(503, "A file of yours is still being checked and filed, which may be this one."), filed: PartAnswer = { status: 200, answer: { stored: 1 } };
    // the answer to the first request was lost, and the second press found the first still at work: its answer comes in the end
    const { waits, pause } = noWait(), finish = vi.fn().mockResolvedValueOnce(busy).mockResolvedValueOnce(busy).mockResolvedValueOnce(filed);
    expect(await sendFileInPieces(size, new Set([0, 1, 2]), vi.fn(async () => ok), finish, undefined, pause)).toBe(filed);
    expect([finish.mock.calls.length, waits]).toEqual([3, JOIN_RETRY_MS.slice(0, 2)]);
    const still = noWait(), always = vi.fn(async () => busy);
    await expect(sendFileInPieces(size, new Set([0, 1, 2]), vi.fn(async () => ok), always, undefined, still.pause)).rejects.toBeInstanceOf(StillFiling);
    expect([always.mock.calls.length, still.waits]).toEqual([4, JOIN_RETRY_MS]);
    // in words: not "was not filed", since the file may be the one being filed
    const MBs = 1024 * 1024, small = { name: "a.dcm", size: 3 * MBs }, big = { name: "long-clip.dcm", size: 20 * MBs };
    const why = "A file of yours is still being checked and filed, which may be this one. Wait a minute, leave the files chosen and press the upload button again: images already on file are not stored twice.";
    expect(await sendInParts([big], async () => { throw new StillFiling(busy.answer!.error); })).toEqual({ error: why, refresh: false });
    const post = vi.fn().mockResolvedValueOnce({ status: 200, answer: { stored: 1, skipped: 0, study: "2.25.1" } }).mockRejectedValueOnce(new StillFiling(busy.answer!.error));
    expect((await sendInParts([small, big], post)).error).toMatch(/^It is not known whether part 2 of 2 was filed: A file of yours is still being checked and filed/);
  });

  it("does not say 'was not filed' of a piece lost after the server said the pieces were gone: the file may be on file by then", async () => {
    const { pause } = noWait(), gone = vi.fn(async () => no(410, "Some pieces of this file are no longer held."));
    // the first round finds every piece noted; the second sends them again, and the connection is gone
    const lost = sendFileInPieces(size, new Set([0, 1, 2]), vi.fn(async () => { throw new TypeError("Failed to fetch"); }), gone, undefined, pause);
    await expect(lost).rejects.not.toBeInstanceOf(PieceLost);
    await expect(lost).rejects.toBeInstanceOf(NotKnown);
    // on a later press too, once the file has been asked to be filed: the form remembers that of the file
    const state: { asked?: boolean } = {};
    await expect(sendFileInPieces(size, new Set([0, 1, 2]), vi.fn(async () => ok), async () => { throw new TypeError("Failed to fetch"); }, undefined, pause, state)).rejects.toThrow("Failed to fetch");
    expect(state).toEqual({ asked: true });
    await expect(sendFileInPieces(size, new Set(), vi.fn(async () => { throw new TypeError("Failed to fetch"); }), gone, undefined, pause, state)).rejects.toThrow("not known");
    // a file never asked for is known not to be filed when a piece is lost
    await expect(sendFileInPieces(size, new Set(), vi.fn(async () => { throw new TypeError("Failed to fetch"); }), gone, undefined, pause)).rejects.toBeInstanceOf(PieceLost);
  });

  it("says of a large file whose piece never arrived that it was not filed, and how to carry on", async () => {
    const MBs = 1024 * 1024, small = { name: "a.dcm", size: 3 * MBs }, big = { name: "long-clip.dcm", size: 20 * MBs };
    const why = "long-clip.dcm could not be sent: the connection was lost, or the server did not answer. It was not filed. Check the connection, leave the files chosen and press the upload button again: the pieces that have arrived are not sent again.";
    expect(await sendInParts([big], async () => { throw new PieceLost(); })).toEqual({ error: why, refresh: false });
    // as a later part: known not to be filed, unlike a request for filing that got no answer
    const post = vi.fn().mockResolvedValueOnce({ status: 200, answer: { stored: 1, skipped: 0, study: "2.25.1" } }).mockRejectedValueOnce(new PieceLost());
    expect(await sendInParts([small, big], post)).toEqual({ refresh: false, error: `Part 2 of 2 was not filed: ${why} The part before it was filed (1 image stored). If the images already filed are not this patient's, reload this page and remove that study.` });
  });

  it("sends every piece again, once, when the server no longer holds them all, and not after any other refusal", async () => {
    // "this study has been reported" is also a 409, as is a study being filed by another upload: sending 60 MB again would only be refused again
    const reported = vi.fn(async () => no(409, "This study has been reported.")), held = new Set([0, 1, 2]), unsent = vi.fn(async () => ok);
    expect(await sendFileInPieces(size, held, unsent, reported)).toEqual(no(409, "This study has been reported."));
    expect([unsent.mock.calls.length, reported.mock.calls.length, held.size]).toEqual([0, 1, 3]);
    const filed: PartAnswer = { status: 200, answer: { stored: 1 } }, sent = new Set([0, 1, 2]);
    const piece = vi.fn(async () => ok), finish = vi.fn().mockResolvedValueOnce(no(410, "Some pieces of this file are no longer held.")).mockResolvedValueOnce(filed);
    expect(await sendFileInPieces(size, sent, piece, finish)).toBe(filed);
    expect((piece.mock.calls as unknown[][]).map((c) => c[0])).toEqual([0, 1, 2]);
    expect(finish).toHaveBeenCalledTimes(2);
    // still not held after that: the answer is given, not a third round
    const gone = vi.fn(async () => no(410, "Some pieces of this file are no longer held."));
    expect((await sendFileInPieces(size, new Set(), vi.fn(async () => ok), gone)).status).toBe(410);
    expect(gone).toHaveBeenCalledTimes(2);
  });
});
