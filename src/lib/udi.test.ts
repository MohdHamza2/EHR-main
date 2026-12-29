import { describe, expect, it } from "vitest";
import { gtinValid, GS_SHOWN, parseUdi, udiWords } from "./udi";

const GS = "\u001d", G = "09506000134352"; // a sample GTIN from GS1's own demonstration range
const today = new Date("2026-12-30T10:00:00");
const read = (s: string) => parseUdi(s, today);

describe("the barcode on an implant's pack (GS1)", () => {
  it("checks the device identifier by its last digit", () => {
    expect(gtinValid(G)).toBe(true);
    expect(gtinValid("09506000134353")).toBe(false);
    expect(gtinValid("09506000134325"), "two digits swapped").toBe(false);
    expect(gtinValid("9506000134352"), "13 digits are not a device identifier here").toBe(false);
    expect(gtinValid("0950600013435x")).toBe(false);
  });

  it("reads the device identifier, expiry, lot and serial number, as printed and as a scanner sends them", () => {
    const whole = { ok: true, deviceId: G, lot: "LOT-7781", serial: "SN-001", expiresOn: "2027-12-31", note: null };
    expect(read(`(01)${G}(17)271231(10)LOT-7781(21)SN-001`)).toEqual(whole);
    expect(read(` (01) ${G} (17) 271231 (10) LOT-7781 (21) SN-001 `), "with spaces, as on a label").toEqual(whole);
    expect(read(`01${G}17271231` + `10LOT-7781${GS}21SN-001`)).toEqual(whole);
    expect(read(`]d201${G}17271231` + `10LOT-7781${GS_SHOWN}21SN-001`), "a symbology prefix, and the separator as the box shows it").toEqual(whole);
    expect(read(`01${G}` + `10LOT-7781<gs>21SN-001${GS}17271231`), "in any order").toEqual(whole);
    expect(read(`${GS}01${G}21SN-001${GS}11260101` + `17271231` + `10LOT-7781`), "a production date is passed over").toEqual(whole);
    expect(read(`(01)${G}(10)A1`)).toEqual({ ok: true, deviceId: G, lot: "A1", serial: null, expiresOn: null, note: null });
    expect(udiWords(read(`(01)${G}(10)A1`) as never)).toBe(`Read from the barcode: device identifier ${G}, lot A1. Not in it: serial number, expiry date.`);
  });

  it("reads the expiry date by GS1's rules: the nearest century, and day 00 as the last day of the month", () => {
    const expiry = (v: string) => { const r = read(`(17)${v}`); return r.ok ? r.expiresOn : r.error; };
    expect(expiry("270200")).toBe("2027-02-28");
    expect(expiry("280200"), "a leap year").toBe("2028-02-29");
    expect(expiry("761231"), "50 years ahead is this century").toBe("2076-12-31");
    expect(expiry("770101"), "51 years ahead is the last one").toBe("1977-01-01");
    expect(expiry("270231")).toMatch(/not a day in the calendar/);
    expect(expiry("271301")).toMatch(/not a day in the calendar/);
  });

  it("does not guess: with no separator from the scanner, a lot that may hide the serial number is left to be typed", () => {
    const run = read(`01${G}17271231` + "10LOT778121SN001"); // the scanner dropped the separator before (21)
    expect(run).toEqual({ ok: true, deviceId: G, lot: null, serial: null, expiresOn: "2027-12-31", note: expect.stringContaining("type those two from the sticker") });
    expect(read(`01${G}` + "10LOT778117271231"), "nor an expiry date at the end of a lot").toMatchObject({ lot: null, expiresOn: null });
    expect(read(`01${G}17271231` + "10LOT7781"), "nothing can hide in this one").toMatchObject({ lot: "LOT7781", note: null });
    expect(read(`01${G}17271231` + "21SN210" + GS + "10LOT21X"), "a separator was sent, so the parts are as sent").toMatchObject({ lot: "LOT21X", serial: "SN210" });
    expect(read(`01${G}` + "21SN-001" + GS + "10A2101"), "the serial number is already read, so 21 in the lot is only a lot").toMatchObject({ lot: "A2101", serial: "SN-001" });
    expect(read(`01${G}` + "10" + "A".repeat(21))).toEqual({ ok: false, error: expect.stringContaining("did not send the separators") });
  });

  it("says why when it cannot read one, and never returns a device identifier that does not check", () => {
    const error = (s: string) => { const r = read(s); return r.ok ? "read" : r.error; };
    expect(error("  ")).toMatch(/Scan or paste/);
    expect(error("0109506000134353" + "10A1")).toMatch(/does not check/);
    expect(error("(01)09506000134353")).toMatch(/does not check/);
    expect(error(`01${G.slice(0, 9)}`)).toMatch(/cut short/);
    expect(error("+H123ABC01234567890")).toMatch(/HIBC barcode/);
    expect(error("=W12345678901234")).toMatch(/ICCBBA barcode/);
    expect(error("Polypropylene mesh")).toMatch(/does not read as a GS1 barcode/);
    expect(error("(01)" + G + " and some words (")).toMatch(/does not read as a barcode/);
    expect(error("(240)REF-9")).toMatch(/carries no device identifier/);
    expect(read(`01${G}` + "10A1" + GS + "8200example.org")).toMatchObject({ ok: true, lot: "A1", note: expect.stringContaining("left out") });
  });
});
