import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cdciFile, readCdci } from "./cdci";

// Synthetic files written from the published description of the package; see the README beside them.
const dir = join(__dirname, "fixtures", "cdci-synthetic");
const files = Object.fromEntries(readdirSync(dir).flatMap((f) => { const k = cdciFile(f); return k ? [[k, readFileSync(join(dir, f), "utf8")]] : []; }));

describe("reading the Common Drug Codes for India flat files", () => {
  it("tells the package's files apart by name", () => {
    expect(["Brand Master.txt", "brand_master_20260831.TXT", "Product Name Master.txt", "Supplier Master.txt", "README.txt"].map(cdciFile)).toEqual(["brand", "brand", "productname", undefined, undefined]);
  });
  it("gives each marketed name the ingredients of its generic medicine, one line or several", () => {
    const r = readCdci(files);
    expect(r.problems).toEqual([]);
    expect(r.rows).toEqual([
      { name: "testocal", generic: "paracetamol" }, // two strengths, one name, the same ingredient
      { name: "acetest-p", generic: "aceclofenac + paracetamol" }, // substances on a line each
      { name: "glartest", generic: "insulin glargine" },
      { name: "clavtest", generic: "amoxicillin + clavulanic acid" }, // substances together on one line
    ]);
  });
  it("leaves out a name used for two different medicines, and a brand whose ingredients it cannot find, and counts them", () => {
    expect(readCdci(files).counts).toEqual({ brands: 8, names: 4, noGeneric: 1, noName: 0, ambiguous: 1 });
  });
  it("says which heading it took for what, so the reading can be checked before anything is written", () => {
    expect(readCdci(files).columns["Brand Master"]).toEqual({ code: "Brand Code", generic: "Generic Code", product: "Product Name Code", name: "Brand Name" });
  });
  it("refuses a file whose columns it cannot tell apart, and a package with a file missing", () => {
    const odd = readCdci({ ...files, generic: "A\tB\tC\n1\t2\t3" });
    expect(odd.rows).toEqual([]);
    expect(odd.problems.join(" ")).toMatch(/Generic Master: no column could be taken as the code.*A \| B \| C/);
    expect(readCdci({ ...files, brand: undefined }).problems).toEqual(['The package\'s "Brand Master" file was not found.']);
  });
  it("uses the brand's own description when the package has no product-name file", () => {
    expect(readCdci({ ...files, productname: undefined }).rows.map((x) => x.name)).toContain("glartest");
  });
});
