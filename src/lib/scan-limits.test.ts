import { describe, expect, it, vi } from "vitest";
import { inTurn, place } from "./limit";
import { keptClips, MAX_DICOM_BYTES, MAX_DICOM_INSTANCES, MAX_UPLOAD_BYTES, sendInParts, uploadParts, type PartAnswer } from "./scan-limits";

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
});

describe("a selection of files is sent part by part, and what came of it is said in words", () => {
  const MB = 1024 * 1024;
  const file = (name: string, mb: number) => ({ name, size: mb * MB });
  const ok = (stored: number, skipped = 0, study = "2.25.1"): PartAnswer => ({ status: 200, answer: { stored, skipped, study } });
  const no = (status: number, error?: string): PartAnswer => ({ status, answer: error === undefined ? null : { error } });
  const three = [file("a.dcm", 30), file("b.dcm", 30), file("c.dcm", 30)]; // two parts: a and b, then c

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
    const four = [...three, file("d.dcm", 60)]; // three parts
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
    expect(await sendInParts(three.slice(0, 1), async () => { throw new TypeError("Failed to fetch"); })).toEqual({ error: lost, refresh: false });
    const later = await sendInParts(three, vi.fn().mockResolvedValueOnce(ok(2)).mockRejectedValueOnce(new TypeError("Failed to fetch")));
    // no answer came: the part may have been filed all the same, and the page, not fetched again, does not show the study
    expect(later).toEqual({ refresh: false, error: `It is not known whether part 2 of 2 was filed: ${lost} The part before it was filed (2 images stored). If the images already filed are not this patient's, reload this page and remove that study.` });
    // signed out: the page would only turn into the sign-in page and take the message with it
    const out = await sendInParts(three, vi.fn().mockResolvedValueOnce(ok(2)).mockResolvedValueOnce(no(401, "Your session has ended. Please sign in again.")));
    expect(out).toMatchObject({ refresh: false, error: expect.stringMatching(/^Part 2 of 2 was not filed: Your session has ended\. Sign in again, then send the files again.* reload this page and remove that study\.$/) });
    expect(await sendInParts(three.slice(0, 1), async () => no(413))).toMatchObject({ refresh: false, error: expect.stringContaining("refused on its way to the server") });
    expect((await sendInParts(three.slice(0, 1), async () => no(413, "One upload may carry 64 MB of DICOM files."))).error).toBe("One upload may carry 64 MB of DICOM files.");
    expect((await sendInParts(three.slice(0, 1), async () => no(503, "The server is taking in other large uploads just now."))).error).toBe("The server is taking in other large uploads just now.");
    const broke = "Something went wrong on the server. Try again: images already on file are not stored twice.";
    expect((await sendInParts(three.slice(0, 1), async () => no(500, "Server error"))).error).toBe(broke);
    expect((await sendInParts(three.slice(0, 1), async () => no(502))).error).toBe(broke);
    expect((await sendInParts(three.slice(0, 1), async () => ({ status: 200, answer: null }))).error).toBe(broke); // an answer that is not the server's
    // after an earlier part: a failure, an answer from something in between, or one that cannot be read leaves it unknown; a refusal does not
    const unknown = /^It is not known whether part 2 of 2 was filed: Something went wrong on the server\..* remove that study from the list above\.$/;
    for (const answer of [no(500, "Server error"), no(502), no(503), no(504, "Gateway Time-out"), { status: 200, answer: null }]) {
      expect(await sendInParts(three, vi.fn().mockResolvedValueOnce(ok(2)).mockResolvedValueOnce(answer))).toEqual({ refresh: true, error: expect.stringMatching(unknown) });
    }
    for (const answer of [no(400, "These files belong to another study."), no(413), no(404), no(503, "The server is taking in other large uploads just now.")]) {
      expect((await sendInParts(three, vi.fn().mockResolvedValueOnce(ok(2)).mockResolvedValueOnce(answer))).error).toMatch(/^Part 2 of 2 was not filed: /);
    }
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
