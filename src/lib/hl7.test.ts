import { describe, expect, it } from "vitest";
import { Hl7Error, hl7Date, hl7Range, parseOru } from "./hl7";

const MESSAGE = [
  "MSH|^~\\&|ANALYSER|CITY LAB|SANATIVA|CLINIC|20261220103000||ORU^R01|MSG00042|P|2.5.1",
  "PID|1||MRN100001^^^CLINIC^MR~9999^^^LAB^PI||Verma^Asha||19680412|F",
  "OBR|1|ORD123|LAB998|24323-8^Comprehensive metabolic panel^LN|||20261220083000",
  "OBX|1|NM|2160-0^Creatinine^LN||1.9|mg/dL|0.6-1.2|H|||F|||20261220083500",
  "OBX|2|NM|2823-3^Potassium^LN||5.8|mmol/L|3.5-5.1|H|||F",
  "OBX|3|ST|5778-6^Urine colour^LN||Yellow||||||F",
  "OBX|4|NM|4548-4^HbA1c^LN||>14|%|<5.7|H|||F",
  "OBX|5|NM|2951-2^Sodium^LN||139|mmol/L|136-145|N|||P",
].join("\r");

describe("HL7 v2 result message", () => {
  it("reads the patient, order and numeric results", () => {
    const r = parseOru(MESSAGE);
    expect(r.controlId).toBe("MSG00042");
    expect(r.facility).toBe("CITY LAB");
    expect(r.patient).toEqual({ mrn: "MRN100001", familyName: "Verma", givenName: "Asha", dateOfBirth: "1968-04-12" });
    expect(r.placerOrder).toBe("ORD123");
    expect(r.observations).toHaveLength(3);
    expect(r.observations[0]).toMatchObject({ code: "2160-0", name: "Creatinine", system: "LN", value: 1.9, unit: "mg/dL", low: 0.6, high: 1.2 });
    expect(r.observations[0].at).toEqual(new Date(2026, 11, 20, 8, 35, 0));
    expect(r.observations[1].at).toEqual(new Date(2026, 11, 20, 8, 30, 0)); // falls back to the order's collection time
  });
  it("lists what it could not import instead of dropping it", () => {
    const r = parseOru(MESSAGE);
    expect(r.skipped).toEqual(['Urine colour: "Yellow" is not a plain number', 'HbA1c: ">14" is not a plain number']);
    expect(r.observations[2]).toMatchObject({ name: "Sodium", value: 139 }); // preliminary results are kept
  });
  it("accepts newline-separated text and the MLLP wrapper characters", () => {
    expect(parseOru("\u000b" + MESSAGE.replace(/\r/g, "\n") + "\u001c\r").observations).toHaveLength(3);
  });
  it("refuses other message types and messages without a patient", () => {
    expect(() => parseOru("hello")).toThrow(Hl7Error);
    expect(() => parseOru(MESSAGE.replace("ORU^R01", "ADT^A01"))).toThrow(/Only result messages/);
    expect(() => parseOru(MESSAGE.split("\r").filter((l) => !l.startsWith("PID")).join("\r"))).toThrow(/no patient/);
  });
  it("skips cancelled and corrected-away results", () => {
    expect(parseOru(MESSAGE.replace("|N|||P", "|N|||X")).skipped).toContain("Sodium: not a final result (status X)");
  });
  it("reads dates with and without a time zone", () => {
    expect(hl7Date("20261220")).toEqual(new Date(2026, 11, 20));
    expect(hl7Date("20261220083000+0530")).toEqual(new Date(Date.UTC(2026, 11, 20, 3, 0, 0)));
    expect(hl7Date("2026")).toBeUndefined();
    expect(hl7Date("20261340")).toBeUndefined();
  });
  it("reads reference ranges", () => {
    expect(hl7Range("3.5 - 5.1")).toEqual({ low: 3.5, high: 5.1 });
    expect(hl7Range("<5.7")).toEqual({ high: 5.7 });
    expect(hl7Range(">=60")).toEqual({ low: 60 });
    expect(hl7Range("negative")).toEqual({});
  });
});

import { sameUnit, MAX_OBSERVATIONS } from "./hl7";

describe("units from an outside laboratory", () => {
  it("accepts another spelling of the same unit and nothing else", () => {
    expect(sameUnit("mg/dl", "mg/dL")).toBe(true);
    expect(sameUnit("10*3/uL", "10^3/uL")).toBe(true);
    expect(sameUnit("mL/min/{1.73_m2}", "mL/min/1.73m2")).toBe(true);
    expect(sameUnit("m[IU]/L", "mIU/L")).toBe(true);
    expect(sameUnit("umol/L", "mg/dL")).toBe(false); // creatinine 88 µmol/L must never be read as 88 mg/dL
    expect(sameUnit("µmol/L", "mg/dL")).toBe(false);
    expect(sameUnit("mmol/mol", "%")).toBe(false); // HbA1c IFCC against NGSP
    expect(sameUnit("", "mmol/L")).toBe(false);
  });
  it("refuses a message with too many results", () => {
    const obx = Array.from({ length: MAX_OBSERVATIONS + 1 }, (_, i) => `OBX|${i + 1}|NM|2823-3^Potassium^LN||4.1|mmol/L|3.5-5.1||||F`).join("\r");
    expect(() => parseOru(`MSH|^~\\&|LIS|LAB|||20261222||ORU^R01|M1|P|2.5.1\rPID|1||SH1^^^^MR||Verma^Asha||19680314|F\rOBR|1|||panel\r${obx}`)).toThrow(/more than/);
  });
});
