import { describe, expect, it } from "vitest";
import { buildAck, buildAdt, buildOml, Hl7Error, hl7Date, hl7Escape, hl7Range, hl7Segments, hl7Stamp, parseOru } from "./hl7";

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

describe("HL7 v2 messages we send", () => {
  const sender = { app: "SANATIVA", facility: "CLINIC" };
  const patient = { mrn: "SH0000000001", familyName: "Verma", givenName: "Asha", dateOfBirth: new Date("1968-04-12T00:00:00Z"), gender: "FEMALE" };
  const at = new Date("2026-12-22T10:30:00Z");
  const field = (m: string, seg: string, n: number, which = 0) => hl7Segments(m).filter((s) => s[0] === seg)[which]?.[seg === "MSH" ? n - 1 : n] ?? "";

  it("escapes separators and line breaks so text cannot forge a field or a segment", () => {
    expect(hl7Escape("A|B^C&D~E\\F")).toBe("A\\F\\B\\S\\C\\T\\D\\R\\E\\E\\F");
    expect(hl7Escape("fall\rPID|1||EVIL")).toBe("fall PID\\F\\1\\F\\\\F\\EVIL");
    expect(hl7Stamp(at)).toBe("20261222103000+0000");
  });

  it("builds an admission with the patient, bed, doctor and visit number in their fields", () => {
    const m = buildAdt({ event: "A01", controlId: "A01X1", at, sender, patient, visit: { number: "stay1", ward: "Medical Ward A", bed: "3", attending: "Dr. Meera Rao", reason: "Pneumonia | needs IV", admittedAt: at } });
    expect(m.endsWith("\r")).toBe(true);
    expect(hl7Segments(m).map((s) => s[0])).toEqual(["MSH", "EVN", "PID", "PV1", "PV2"]);
    expect(field(m, "MSH", 9)).toBe("ADT^A01^ADT_A01");
    expect(field(m, "MSH", 10)).toBe("A01X1");
    expect(field(m, "MSH", 12)).toBe("2.5.1");
    expect(field(m, "PID", 3)).toBe("SH0000000001^^^CLINIC^MR");
    expect(field(m, "PID", 5)).toBe("Verma^Asha");
    expect([field(m, "PID", 7), field(m, "PID", 8)]).toEqual(["19680412", "F"]);
    expect([field(m, "PV1", 2), field(m, "PV1", 3), field(m, "PV1", 7), field(m, "PV1", 19), field(m, "PV1", 44)]).toEqual(["I", "Medical Ward A^^3", "^Dr. Meera Rao", "stay1", "20261222103000+0000"]);
    expect(field(m, "PV2", 3)).toBe("^Pneumonia \\F\\ needs IV");
  });

  it("carries the earlier bed on a transfer and the outcome and time on a discharge", () => {
    const visit = { number: "stay1", ward: "Intensive Care", bed: "1", attending: "Dr. Meera Rao", reason: "Pneumonia", admittedAt: at };
    const move = buildAdt({ event: "A02", controlId: "c", at, sender, patient, visit: { ...visit, priorWard: "Medical Ward A", priorBed: "3" } });
    expect([field(move, "MSH", 9), field(move, "PV1", 6)]).toEqual(["ADT^A02^ADT_A02", "Medical Ward A^^3"]);
    const out = buildAdt({ event: "A03", controlId: "c", at, sender, patient, visit: { ...visit, dischargedAt: new Date("2026-12-24T09:00:00Z"), disposition: "HOME" } });
    expect([field(out, "EVN", 1), field(out, "PV1", 36), field(out, "PV1", 45)]).toEqual(["A03", "HOME", "20261224090000+0000"]);
  });

  it("builds a lab order whose placer number is the order id, one request per test", () => {
    const m = buildOml({ controlId: "O1", at, sender, patient, order: { id: "ord_42", orderedAt: at, orderedBy: "Dr. Meera Rao", urgent: true, reason: "CKD review", tests: [{ name: "Creatinine", loinc: "2160-0" }, { name: "Local test" }] } });
    expect(hl7Segments(m).map((s) => s[0])).toEqual(["MSH", "PID", "ORC", "TQ1", "OBR", "ORC", "TQ1", "OBR"]);
    expect(field(m, "MSH", 9)).toBe("OML^O21^OML_O21");
    expect([field(m, "ORC", 1), field(m, "ORC", 2), field(m, "TQ1", 9)]).toEqual(["NW", "ord_42", "S"]);
    expect([field(m, "OBR", 2), field(m, "OBR", 4), field(m, "OBR", 31)]).toEqual(["ord_42", "2160-0^Creatinine^LN", "^CKD review"]);
    expect([field(m, "OBR", 1, 1), field(m, "OBR", 4, 1)]).toEqual(["2", "^Local test"]);
  });

  it("answers the laboratory's result for that order: the reply is matched on the same number", () => {
    const reply = ["MSH|^~\\&|LIS|CITY LAB|||20261222120000||ORU^R01|R77|P|2.5.1", "PID|1||SH0000000001^^^CLINIC^MR||Verma^Asha||19680412|F", "OBR|1|ord_42||2160-0^Creatinine^LN", "OBX|1|NM|2160-0^Creatinine^LN||1.4|mg/dL|0.6-1.2|H|||F"].join("\r");
    expect(parseOru(reply).placerOrder).toBe("ord_42");
    const ack = buildAck({ sender, controlId: "K1", at, inResponseTo: "R77", code: "AA", text: "1 result imported" });
    expect([field(ack, "MSH", 9), field(ack, "MSA", 1), field(ack, "MSA", 2), field(ack, "MSA", 3)]).toEqual(["ACK", "AA", "R77", "1 result imported"]);
  });
});

describe("messages built to cause harm", () => {
  it("refuses a message that holds more than one patient, instead of filing every result under the first", () => {
    const two = MESSAGE + "\rPID|2||MRN100002^^^CLINIC^MR||Other^Person||19700101|M\rOBX|9|NM|2160-0^Creatinine^LN||9.9|mg/dL|||||F";
    expect(() => parseOru(two)).toThrow(/more than one patient/);
  });
  it("reads a message padded with 200,000 blanks without stalling the server", () => {
    const padded = MESSAGE.replace("\r", " ".repeat(200_000) + "\r");
    const start = Date.now();
    expect(parseOru(padded).observations.length).toBeGreaterThan(0);
    expect(hl7Segments(padded)[0][0]).toBe("MSH");
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
