import { describe, expect, it } from "vitest";
import { gtinValid, GS_SHOWN, looksLikeBarcode, parseUdi, udiWords } from "./udi";

const GS = "\u001d", G = "09506000134352"; // a sample GTIN from GS1's own demonstration range
const today = new Date("2026-12-30T10:00:00");
const read = (s: string, now = today) => parseUdi(s, now);
const error = (s: string) => { const r = read(s); return r.ok ? "read" : r.error; };

describe("the barcode on an implant's pack (GS1)", () => {
  it("checks the device identifier by its last digit", () => {
    expect(gtinValid(G)).toBe(true);
    expect(gtinValid("09506000134353")).toBe(false);
    expect(gtinValid("09506000134325"), "two digits swapped").toBe(false);
    expect(gtinValid("9506000134352"), "13 digits are not a device identifier here").toBe(false);
    expect(gtinValid("0950600013435x")).toBe(false);
    expect(gtinValid("00000000000000"), "all zeros check, and are nothing").toBe(false);
    expect([`01${G}10LOT5`, `(01)${G}(10)LOT5`, `]d201${G}`, ` (01) ${G}`].map(looksLikeBarcode)).toEqual([true, true, true, true]);
    expect(["0109506000134353", "LOT-01", "0112345", G].map(looksLikeBarcode), "a lot that only starts with 01 is a lot").toEqual([false, false, false, false]);
  });

  it("reads the device identifier, expiry, lot and serial number, as printed and as a scanner sends them", () => {
    const whole = { ok: true, deviceId: G, lot: "LOT-7781", serial: "SN-001", expiresOn: "2027-12-31", note: null, partial: false };
    expect(read(`(01)${G}(17)271231(10)LOT-7781(21)SN-001`)).toEqual(whole);
    expect(read(` (01) ${G} (17) 271231 (10) LOT-7781 (21) SN-001 `), "with spaces, as on a label").toEqual(whole);
    expect(read(`01${G}17271231` + `10LOT-7781${GS}21SN-001`)).toEqual(whole);
    expect(read(`]d201${G}17271231` + `10LOT-7781${GS_SHOWN}21SN-001`), "a symbology prefix, and the separator as the box shows it").toEqual(whole);
    for (const prefix of ["]C1", "]Q3", "]e0", "]J1"]) expect(read(`${prefix}01${G}17271231` + `10LOT-7781\u219421SN-001`), "other prefixes, and the separator as some scanners type it").toEqual(whole);
    expect(read(`01${G}` + `10LOT-7781<gs>21SN-001${GS}17271231`), "in any order").toEqual(whole);
    expect(read(`${GS}01${G}21SN-001${GS}11260101` + `17271231` + `10LOT-7781`), "a production date is passed over").toEqual(whole);
    expect(read(`01${G}3103001250` + `7003271231` + `1200` + `21SN-001${GS}240REF-9${GS}10LOT-7781`), "a weight and a reference are passed over, and an expiry given with its time is read").toEqual(whole);
    expect(read(`(01)${G}(10)A1`)).toEqual({ ok: true, deviceId: G, lot: "A1", serial: null, expiresOn: null, note: null, partial: false });
    expect(udiWords(read(`(01)${G}(10)A1`) as never)).toBe(`Read from the barcode: device identifier ${G}, lot A1. Not in it: serial number, expiry date.`);
    expect(read(`(01)${G}(15)271231`)).toMatchObject({ expiresOn: null, note: expect.stringContaining("best-before date, not an expiry") });
  });

  it("reads the expiry date by GS1's rules: the nearest century, and day 00 as the last day of the month", () => {
    const expiry = (v: string, now = today) => { const r = read(`(17)${v}`, now); return r.ok ? r.expiresOn : r.error; };
    expect(expiry("270200")).toBe("2027-02-28");
    expect(expiry("280200"), "a leap year").toBe("2028-02-29");
    expect(expiry("761231"), "50 years ahead is this century").toBe("2076-12-31");
    expect(expiry("770101"), "51 years ahead is the last one").toBe("1977-01-01");
    expect(expiry("200101", new Date("2076-06-01T10:00:00")), "and late in a century, a low year is the next one").toBe("2120-01-01");
    expect(expiry("270231")).toMatch(/not a day in the calendar/);
    expect(expiry("271301")).toMatch(/not a day in the calendar/);
    expect(expiry("270001")).toMatch(/not a day in the calendar/);
  });

  it("does not guess: with no separator from the scanner, what may be run together is left to be typed, or flagged", () => {
    const run = read(`01${G}17271231` + "10LOT778121SN001"); // the scanner dropped the separator before (21)
    expect(run).toEqual({ ok: true, deviceId: G, lot: null, serial: null, expiresOn: "2027-12-31", note: expect.stringContaining("type those two from the sticker"), partial: true });
    expect(udiWords(run as never), "not read is not the same as not in it").toContain("Not read: lot, serial number.");
    expect(read(`01${G}` + "10LOT778117271231"), "nor an expiry date at the end of a lot").toMatchObject({ lot: null, expiresOn: null });
    expect(read(`01${G}` + "10LOT517271231240REF1"), "or in the middle of one").toMatchObject({ lot: null, partial: true });
    // what cannot be recognised inside a lot is still said: every lot read to the end without a separator carries the warning
    for (const [code, field] of [["1727123110LOT5240REF9", "lot"], ["1727123110LOT591XYZ", "lot"], ["21SN73012", "serial"], ["17271231" + "10LOT7781", "lot"]]) {
      const r = read(`01${G}${code}`);
      expect(r, code).toMatchObject({ ok: true, partial: false, note: expect.stringContaining("check that it ends where the sticker's does") });
      expect(r.ok && r[field as "lot" | "serial"], code).toBeTruthy();
    }
    expect(read(`01${G}17271231` + "21SN210" + GS + "10LOT21X"), "a separator was sent, so the parts are as sent").toMatchObject({ lot: "LOT21X", serial: "SN210", note: null });
    expect(read(`01${G}` + "21SN-001" + GS + "10A2101"), "the serial number is already read, so 21 in the lot is only a lot").toMatchObject({ lot: "A2101", serial: "SN-001", note: null });
    expect(read(`01${G}` + "10" + "A".repeat(21))).toEqual({ ok: false, error: expect.stringContaining("did not send the separators") });
    // a separator at the very start or end says nothing about those between the parts
    expect(read(GS + `01${G}` + "10LOT778121SN001" + GS)).toMatchObject({ lot: null, serial: null, partial: true });
    // with separators the parts are given as sent, and what may still be joined to the last one is pointed out
    expect(read(`01${G}` + "10LOT521SN1" + GS + "240REF9")).toMatchObject({ lot: "LOT521SN1", note: null }); // ended by a separator: it is the lot
    expect(read(`01${G}` + "240REF9" + GS + "10LOT521SN1")).toMatchObject({ lot: "LOT521SN1", partial: false, note: expect.stringContaining("another part may be joined to the last one") });
    // another part read to the end without a separator may have swallowed the lot
    expect(udiWords(read(`01${G}` + "240REF910LOT5") as never)).toContain("Not read: lot, serial number, expiry date.");
  });

  it("passes over a part it does not know when separators say where it ends, and says what it could not read", () => {
    expect(read(`01${G}` + "10A1" + GS + "7140IN" + GS + "21S1")).toMatchObject({ ok: true, lot: "A1", serial: "S1", partial: true, note: expect.stringContaining("left out") });
    const lost = read(`01${G}` + "7140IN10A1"); // no separator after it: the lot cannot be found
    expect(lost).toMatchObject({ ok: true, deviceId: G, lot: null, partial: true });
    expect(udiWords(lost as never)).toContain("Not read: lot, serial number, expiry date.");
  });

  it("says why when it cannot read one, and never returns a device identifier that does not check", () => {
    expect(error("  ")).toMatch(/Scan or paste/);
    expect(error("0109506000134353" + "10A1")).toMatch(/has a wrong digit/);
    expect(error("(01)09506000134353")).toMatch(/has a wrong digit/);
    expect(error(`01${G.slice(0, 9)}`)).toMatch(/cut short/);
    expect(error("010950600013A352")).toMatch(/letter where a digit belongs/);
    expect(error(`01${G}` + GS + "0100614141999996"), "two packs in one scan").toMatch(/two different device identifiers/);
    expect(error(`(01)${G}(10)A1(10)B2`)).toMatch(/two different lots/);
    expect(error(`(01)${G}(17)271231(17)281231`)).toMatch(/two different expiry dates/);
    expect(error(`01${G}17271231` + "7003281231" + "1200")).toMatch(/two different expiry dates/);
    expect(read(`01${G}17271231` + "7003271231" + "1200"), "the same day twice is one day").toMatchObject({ expiresOn: "2027-12-31" });
    expect(error(`(01)${G}(10)`), "an empty lot is not a lot").toMatch(/does not read as a barcode/);
    expect(error(`01${G}` + "10LOT 5" + GS + "21S1"), "a character no barcode holds: the scanner's settings are wrong").toMatch(/scanner's settings/);
    expect(error("+H123ABC01234567890")).toMatch(/an HIBC barcode/);
    expect(error("=W12345678901234")).toMatch(/an ICCBBA barcode/);
    expect(error("Polypropylene mesh")).toMatch(/does not read as a GS1 barcode/);
    expect(error("(01)" + G + " and some words (")).toMatch(/does not read as a barcode/);
    expect(error("(240)REF-9")).toMatch(/carries no device identifier/);
  });
});
