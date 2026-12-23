import { describe, expect, it } from "vitest";
import { boundaryOf, buildRelated, MultipartError, splitRelated } from "./multipart";

const bytes = (...n: number[]) => Uint8Array.from(n);

describe("multipart/related", () => {
  it("reads the boundary, quoted or not, and only from multipart/related", () => {
    expect(boundaryOf('multipart/related; type="application/dicom"; boundary=abc123')).toBe("abc123");
    expect(boundaryOf('multipart/related; boundary="a b:c"; type="application/dicom"')).toBe("a b:c");
    expect(boundaryOf("multipart/form-data; boundary=x")).toBeNull();
    expect(boundaryOf("application/dicom")).toBeNull();
    expect(boundaryOf(null)).toBeNull();
  });

  it("returns each part's bytes exactly, including line breaks and dashes inside binary data", () => {
    const a = bytes(0, 13, 10, 13, 10, 45, 45, 255), b = bytes(1, 2, 3);
    const parts = splitRelated(buildRelated([a, b], "BOUND"), "BOUND", 10);
    expect(parts.map((p) => p.type)).toEqual(["application/dicom", "application/dicom"]);
    expect([...parts[0].bytes]).toEqual([...a]);
    expect([...parts[1].bytes]).toEqual([...b]);
  });

  it("refuses a truncated body, a body with no parts, and too many parts", () => {
    const whole = buildRelated([bytes(1, 2, 3)], "B");
    expect(() => splitRelated(whole.subarray(0, whole.length - 8), "B", 10)).toThrow(MultipartError);
    expect(() => splitRelated(bytes(1, 2, 3), "B", 10)).toThrow(MultipartError);
    expect(() => splitRelated(buildRelated([bytes(1), bytes(2), bytes(3)], "B"), "B", 2)).toThrow(/More than 2/);
  });
});
