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
    expect(r.skipped).toEqual(['HbA1c: ">14" is not a plain number']); // a number that is not one waits to be entered by hand
    expect(r.reports).toEqual([expect.objectContaining({ testName: "Comprehensive metabolic panel", text: "Urine colour: Yellow", status: "FINAL", isolates: [], flagged: false })]); // a result in words is kept as a report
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
    const cancelled = buildAdt({ event: "A11", controlId: "c", at, sender, patient, visit }); // a stay entered for the wrong patient and withdrawn
    expect([field(cancelled, "MSH", 9), field(cancelled, "EVN", 1), field(cancelled, "PV1", 19)]).toEqual(["ADT^A11^ADT_A09", "A11", "stay1"]);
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

describe("cultures and reports in words", () => {
  const head = ["MSH|^~\\&|LIS|MICRO LAB|||20261222090000||ORU^R01|C1|P|2.5.1", "PID|1||SH1^^^^MR||Verma^Asha||19680314|F"];
  const culture = [
    ...head,
    "SPM|1|||UR^Urine, mid-stream",
    "OBR|1|ORD9||630-4^Urine culture^LN|||20261220070000",
    "OBX|1|CE|11475-1^Organism identified^LN|1|ECO^Escherichia coli^L|||A|||F",
    "OBX|2|ST|564-5^Colony count^LN|1|>100,000 CFU/mL||||||F",
    "OBX|3|CE|11475-1^Organism identified^LN|2|KPN^Klebsiella pneumoniae^L|||A|||F",
    "OBR|2|ORD9||50545-3^Susceptibility panel^LN||||||||||||||||||||||11475-1&Organism identified&LN^1^Escherichia coli",
    "OBX|1|SN|18864-9^Ampicillin^LN||>^32|ug/mL||R|||F",
    "OBX|2|NM|18955-5^Nitrofurantoin^LN||16|ug/mL||S|||F",
    "OBR|3|ORD9||50545-3^Susceptibility panel^LN||||||||||||||||||||||11475-1&Organism identified&LN^2^Klebsiella pneumoniae",
    "OBX|1|ST|18906-8^Ciprofloxacin^LN|||ug/mL||I|||F",
  ].join("\r");

  const panelFor = (parent: string) => `OBR|9|||50545-3^Susceptibility panel^LN${"|".repeat(22)}11475-1&Organism identified&LN^${parent}`;
  it("files a sensitivity panel under the culture its parent field names, not under the test that happens to come before it", () => {
    const child = (status: string, own = "") => `OBR|3|${own}||50545-3^Susceptibility panel^LN${"|".repeat(21)}${status}|11475-1&Organism identified&LN^1^Escherichia coli|||ORD-A`;
    const two = ["OBR|1|ORD-A||630-4^Urine culture^LN", "OBX|1|CE|11475-1^Organism identified^LN|1|ECO^Escherichia coli^L|||A|||F", "OBR|2|ORD-B||6462-6^Wound culture^LN", "OBX|1|ST|6462-6^Culture^LN||No growth||||||F"];
    const r = parseOru([...head, ...two, child("P"), "OBX|1|NM|18864-9^Ampicillin^LN||4|ug/mL||S|||F", "OBX|2|SN|18928-2^Gentamicin^LN||<=^1|ug/mL||S|||F"].join("\r"));
    expect(r.partialOrders, "the unfinished panel keeps culture A open, not culture B").toEqual(["ORD-A"]);
    expect(r.reports.find((x) => x.order === "ORD-A")?.isolates[0].susceptibilities.length).toBeGreaterThan(0);
    expect(r.reports.find((x) => x.order === "ORD-B")?.isolates).toEqual([]);
    expect(r.notFiled.every((n) => n.order !== "ORD-B")).toBe(true);
    // the laboratory's own number on the panel does not hide which order is unfinished
    expect(parseOru([...head, ...two, child("P", "LAB-77"), "OBX|1|NM|18864-9^Ampicillin^LN||4|ug/mL||S|||F"].join("\r")).partialOrders).toEqual(["ORD-A"]);
  });
  it("puts a sensitivity panel's words in its own culture's report, and reads a parent number that carries a namespace", () => {
    const two = ["OBR|1|ORD-A||630-4^Urine culture^LN", "OBX|1|CE|11475-1^Organism identified^LN|1|ECO^Escherichia coli^L|||A|||F", "OBR|2|ORD-B||6462-6^Wound culture^LN", "OBX|1|ST|6462-6^Culture^LN||No growth||||||F"];
    const child = (parent: string) => `OBR|3|||50545-3^Susceptibility panel^LN${"|".repeat(21)}F|11475-1&Organism identified&LN^1^Escherichia coli|||${parent}`;
    for (const parent of ["ORD-A", "ORD-A&HIS^LAB1&LAB"]) {
      const r = parseOru([...head, ...two, child(parent), "OBX|1|ST|ESBL^ESBL screen^L||Positive||||||F", "OBX|2|NM|18864-9^Ampicillin^LN||32|ug/mL||R|||F"].join("\r"));
      const [a, b] = ["ORD-A", "ORD-B"].map((o) => r.reports.find((x) => x.order === o)!);
      expect(a.text, parent).toContain("ESBL screen: Positive");
      expect(b.text, parent).not.toContain("ESBL");
      expect(a.isolates[0].susceptibilities.map((x) => x.antibiotic), parent).toEqual(["Ampicillin"]);
      expect(b.isolates, parent).toEqual([]);
    }
  });
  it("with two cultures under one order number, a panel's words go to the culture that grew the organism it names", () => {
    const r = parseOru([...head,
      "OBR|1|ORD-A||630-4^Urine culture^LN", "OBX|1|CE|11475-1^Organism identified^LN|1|ECO^Escherichia coli^L|||A|||F",
      "OBR|2|ORD-A||6462-6^Wound culture^LN", "OBX|1|CE|11475-1^Organism identified^LN|1|SAU^Staphylococcus aureus^L|||A|||F",
      `OBR|3|||50545-3^Susceptibility panel^LN${"|".repeat(21)}F|11475-1&Organism identified&LN^1^Staphylococcus aureus|||ORD-A`, "OBX|1|ST|MRSA^MRSA screen^L||Positive||||||F",
    ].join("\r"));
    expect(r.reports.find((x) => x.testName === "Wound culture")!.text).toContain("MRSA screen: Positive");
    expect(r.reports.find((x) => x.testName === "Urine culture")!.text).not.toContain("MRSA");
  });
  it("says which order each result, report and unfiled result was sent under", () => {
    const r = parseOru([...head,
      "OBR|1|ORD-A||718-7^Haemoglobin^LN", "OBX|1|NM|718-7^Haemoglobin^LN||13.4|g/dL|13-17||||F",
      "OBR|2|ORD-B||630-4^Urine culture^LN|||||||||||||||||||||P", "OBX|1|ST|630-4^Culture^LN||No growth so far||||||P", "OBX|2|SN|564-5^Colony count^LN||>^100000",
      "OBR|3|||2951-2^Sodium^LN", "OBX|1|NM|2951-2^Sodium^LN||139|mmol/L|136-145||||F",
    ].join("\r"));
    expect(r.observations.map((o) => [o.name, o.order])).toEqual([["Haemoglobin", "ORD-A"], ["Sodium", undefined]]);
    expect(r.reports.map((x) => [x.testName, x.order])).toEqual([["Urine culture", "ORD-B"]]);
    expect(r.notFiled.map((n) => n.order)).toEqual(["ORD-B"]);
    expect(r.partialOrders).toEqual(["ORD-B"]);
    expect(r.placerOrder).toBe("ORD-A");
    expect(r.orders).toEqual(["ORD-A", "ORD-B"]);
  });
  it("keeps each test's specimen with that test when one message reports two", () => {
    const urine = ["OBR|1|U1||630-4^Urine culture^LN", "OBX|1|ST|630-4^Culture^LN||No growth||||||F"];
    const wound = ["OBR|2|W1||6462-6^Wound culture^LN", "OBX|1|CE|11475-1^Organism identified^LN|1|SAU^Staphylococcus aureus^L|||A|||F"];
    const specimens = (...parts: string[][]) => parseOru([...head, ...parts.flat()].join("\r")).reports.map((r) => r.specimen);
    // as the standard sends it: each specimen after its own test's results
    expect(specimens(urine, ["SPM|1|||UR^Urine"], wound, ["SPM|2|||WND^Wound swab"])).toEqual(["Urine", "Wound swab"]);
    // sent straight after the test line instead
    expect(specimens([urine[0], "SPM|1|||UR^Urine", urine[1]], [wound[0], "SPM|2|||WND^Wound swab", wound[1]])).toEqual(["Urine", "Wound swab"]);
    // a test with no specimen of its own does not borrow its neighbour's
    expect(specimens(urine, ["SPM|1|||UR^Urine"], wound)).toEqual(["Urine", undefined]);
    // one specimen sent ahead of every test covers the message; a sensitivity panel's specimen stays with its culture
    expect(specimens(["SPM|1|||BLD^Blood"], urine, wound)).toEqual(["Blood", "Blood"]);
    expect(specimens(urine, ["SPM|1|||UR^Urine"], wound, [panelFor("1^Staphylococcus aureus"), "OBX|1|NM|18961-3^Oxacillin^LN||4|ug/mL||R|||F", "SPM|2|||WND^Wound swab"])).toEqual(["Urine", "Wound swab"]);
  });
  it("gives a specimen sent under a sensitivity panel to that panel's culture, not to the report last opened", () => {
    const urine = ["OBR|1|U1||630-4^Urine culture^LN", "OBX|1|CE|11475-1^Organism identified^LN|1|ECO^Escherichia coli^L|||A|||F"];
    const wound = ["OBR|2|W1||6462-6^Wound culture^LN", "OBX|1|CE|11475-1^Organism identified^LN|1|SAU^Staphylococcus aureus^L|||A|||F"];
    const sens = "OBX|1|NM|18864-9^Ampicillin^LN||4|ug/mL||S|||F", spm = "SPM|1|||UR^Urine";
    const specimens = (...rest: string[]) => parseOru([...head, ...urine, ...wound, panelFor("1^Escherichia coli"), ...rest].join("\r")).reports.map((r) => r.specimen);
    expect(specimens(sens, spm)).toEqual(["Urine", undefined]);
    expect(specimens(spm, sens)).toEqual(["Urine", undefined]);
    // the culture's own specimen is not replaced by one sent later under its panel
    expect(parseOru([...head, ...urine, "SPM|1|||UR^Urine, mid-stream", panelFor("1^Escherichia coli"), sens, spm].join("\r")).reports[0].specimen).toBe("Urine, mid-stream");
  });
  it("does not put one culture's sensitivities under another culture's organism when both number theirs 1", () => {
    const two = [...head,
      "OBR|1|U1||630-4^Urine culture^LN", "OBX|1|CE|11475-1^Organism identified^LN|1|ECO^Escherichia coli^L|||A|||F",
      "OBR|2|B1||600-7^Blood culture^LN", "OBX|1|CE|11475-1^Organism identified^LN|1|SAU^Staphylococcus aureus^L|||A|||F",
      panelFor("1^Staphylococcus aureus"), "OBX|1|NM|18961-3^Oxacillin^LN||4|ug/mL||R|||F",
    ];
    const [urine, blood] = parseOru(two.join("\r")).reports;
    expect(urine.isolates).toEqual([{ organism: "Escherichia coli", susceptibilities: [] }]);
    expect(blood.isolates[0].susceptibilities).toEqual([{ antibiotic: "Oxacillin", result: "R", mic: "4 ug/mL" }]);
    // with nothing but the number to go on, it fits both organisms: shown apart and marked, never guessed
    const unsure = parseOru([...two.slice(0, -2), panelFor("1"), "OBX|1|NM|18961-3^Oxacillin^LN||4|ug/mL||R|||F", "OBX|2|NM|18928-2^Gentamicin^LN||1|ug/mL||S|||F"].join("\r")).reports;
    expect(unsure.flatMap((r) => r.isolates).map((i) => [i.organism, i.susceptibilities.length])).toEqual([["Escherichia coli", 0], ["Organism not named with these sensitivities", 2], ["Staphylococcus aureus", 0]]);
    expect(unsure[0].flagged).toBe(true);
  });
  it("writes the organisms into the report when there are more than the table holds, instead of losing them", () => {
    const many = parseOru([...head, "OBR|1|||6462-6^Wound culture^LN", ...Array.from("abcdefghijkl", (c, i) => `OBX|${i + 1}|CE|11475-1^Organism identified^LN|${i + 1}|X${i}^Organism ${c}${c}^L|||A|||F`), panelFor("12^Organism ll"), "OBX|1|NM|18961-3^Oxacillin^LN||4|ug/mL||R|||F"].join("\r")).reports[0];
    expect(many).toMatchObject({ isolates: [], flagged: true });
    expect(many.text).toContain("Organisms and sensitivities as sent:");
    expect(many.text).toMatch(/Organism ll\n {2}Oxacillin R 4 ug\/mL/);
  });
  it("marks a preliminary number, and says the test is not finished so the order stays open", () => {
    const r = parseOru(MESSAGE);
    expect(r.partial).toBe(true);
    expect(r.observations.map((o) => [o.name, !!o.preliminary])).toEqual([["Creatinine", false], ["Potassium", false], ["Sodium", true]]);
    // a line with no status of its own takes its test's (OBR-25)
    const underTest = parseOru([...head, `OBR|1|||24323-8^Metabolic panel^LN${"|".repeat(21)}P`, "OBX|1|NM|2951-2^Sodium^LN||139|mmol/L|136-145"].join("\r"));
    expect(underTest).toMatchObject({ partial: true, observations: [expect.objectContaining({ name: "Sodium", preliminary: true })] });
    expect(parseOru(culture).partial).toBe(false);
  });
  it("keeps each organism with the sensitivities the laboratory reported for it, never as numbers in the chart", () => {
    const r = parseOru(culture);
    expect(r.observations).toEqual([]);
    expect(r.skipped).toEqual([]);
    expect(r.reports).toHaveLength(1);
    const [rep] = r.reports;
    expect(rep).toMatchObject({ testName: "Urine culture", specimen: "Urine, mid-stream", status: "FINAL", flagged: true, at: new Date(2026, 11, 20, 7, 0, 0) });
    expect(rep.text).toBe("Organism identified: Escherichia coli\nColony count: >100,000 CFU/mL\nOrganism identified: Klebsiella pneumoniae");
    expect(rep.isolates).toEqual([
      { organism: "Escherichia coli", susceptibilities: [{ antibiotic: "Ampicillin", result: "R", mic: ">32 ug/mL" }, { antibiotic: "Nitrofurantoin", result: "S", mic: "16 ug/mL" }] },
      { organism: "Klebsiella pneumoniae", susceptibilities: [{ antibiotic: "Ciprofloxacin", result: "I", mic: undefined }] },
    ]);
  });

  it("does not guess which organism a sensitivity belongs to", () => {
    const orphan = [...head, "OBR|1|||630-4^Urine culture^LN", "OBX|1|CE|11475-1^Organism identified^LN|1|ECO^Escherichia coli^L||||||F", "OBX|2|CE|11475-1^Organism identified^LN|2|KPN^Klebsiella pneumoniae^L||||||F", "OBX|3|NM|18864-9^Ampicillin^LN||4|ug/mL||S|||F"].join("\r");
    const [rep] = parseOru(orphan).reports;
    expect(rep.isolates.map((i) => [i.organism, i.susceptibilities.length])).toEqual([["Escherichia coli", 0], ["Klebsiella pneumoniae", 0], ["Organism not named with these sensitivities", 1]]);
    expect(rep.flagged).toBe(true);
    const single = [...head, "OBR|1|||630-4^Urine culture^LN", "OBX|1|CE|11475-1^Organism identified^LN|1|ECO^Escherichia coli^L||||||F", "OBX|2|NM|18864-9^Ampicillin^LN||4|ug/mL||S|||F"].join("\r");
    expect(parseOru(single).reports[0].isolates).toEqual([{ organism: "Escherichia coli", susceptibilities: [{ antibiotic: "Ampicillin", result: "S", mic: "4 ug/mL" }] }]); // only one organism: no doubt
  });

  it("reads no growth as words, marks a preliminary report, and keeps a separate report for each test", () => {
    const m = [...head, "OBR|1|||600-7^Blood culture^LN", "OBX|1|CE|11475-1^Organism identified^LN||NG^No growth after 48 hours^L||||||P", "OBR|2|||664-3^Gram stain^LN", "OBX|1|TX|664-3^Gram stain^LN||Gram-positive cocci in clusters|||A|||F", "OBX|2|TX|664-3^Gram stain^LN||Moderate pus cells||||||F", "OBX|3|TX|664-3^Gram stain^LN||Withdrawn line||||||X"].join("\r");
    const r = parseOru(m);
    expect(r.reports.map((x) => [x.testName, x.status, x.flagged, x.isolates.length])).toEqual([["Blood culture", "PRELIMINARY", false, 0], ["Gram stain", "FINAL", true, 0]]);
    expect(r.reports[1].text).toBe("Gram stain: Gram-positive cocci in clusters\nGram stain: Moderate pus cells");
    expect(r.skipped).toEqual(["Gram stain: not a final result (status X)"]);
  });

  it("keeps a long report whole and cuts only past the limit, saying so", () => {
    const long = "Mixed growth. ".repeat(300); // 4,200 characters
    const one = parseOru([...head, "OBR|1|||X^Sputum culture^L", `OBX|1|FT|X^Sputum culture^L||${long}||||||F`].join("\r")).reports[0];
    expect(one.text).toBe(`Sputum culture: ${long.trim()}`);
    expect(one.flagged).toBe(false);
    const cut = parseOru([...head, "OBR|1|||X^Sputum culture^L", `OBX|1|FT|X^Sputum culture^L||${long}||||||F`, `OBX|2|FT|X^Sputum culture^L||${long}||||||F`].join("\r")).reports[0];
    expect(cut.text.length).toBeLessThanOrEqual(8000);
    expect(cut.text).toMatch(/cut short: read the laboratory's own report\)$/);
    expect(cut.flagged).toBe(true);
  });
});
