import { describe, expect, it } from "vitest";
import { consentState, messageLink, mobileDigits, reminderText } from "./patient-messages";

describe("mobileDigits", () => {
  it("reads Indian mobiles however they are typed", () => {
    for (const v of ["98765 43210", "9876543210", "987 654 3210", "09876543210", "098765 43210", "0 98765 43210", "+91 98765-43210", "+919876543210", "919876543210", "91-98765 43210", "(+91) 9876543210", "0091 98765 43210", "+91 (0)98765 43210"])
      expect(mobileDigits(v), v).toBe("919876543210");
  });
  it("keeps a foreign number written with its country code, without the 0 that is not dialled from abroad", () => {
    expect(mobileDigits("+1 415 555 0100")).toBe("14155550100");
    expect(mobileDigits("0044 7700 900123")).toBe("447700900123");
    expect(mobileDigits("+44 (0)7700 900123")).toBe("447700900123");
    expect(mobileDigits("+65 8123 4567"), "ten digits like an Indian mobile, but the country code stands apart").toBe("6581234567");
  });
  it("refuses landlines, short numbers and nothing", () => {
    for (const v of ["040 2345 6789", "080 2345 6789", "080 2345 - 6789", "(079) 2345-6789", "80 2345 6789", "+91 80 2345 6789", "+91-79-2345-6789", "91 80 2345 6789", "+91 40 2345 6789", "12345", "5876543210", "", null, undefined, "+12"])
      expect(mobileDigits(v), String(v)).toBeNull();
  });
  it("refuses a number that could be read two ways rather than guess", () => {
    for (const v of ["+98765 43210", "+9876543210"]) expect(mobileDigits(v), `${v}: the 91 was forgotten, this is not a number in country 98`).toBeNull();
    expect(mobileDigits("0065 81234567".replace(" ", "")), "Singapore run together, or an Indian mobile: unclear").toBeNull();
    expect(mobileDigits("+91 91 98765 43210"), "too long for India").toBeNull();
  });
});

describe("reminderText and messageLink", () => {
  const text = reminderText(new Date(2027, 0, 4, 10, 30), { name: "Lake Clinic", phone: "040 0000 0000" });
  it("gives the day, the time, the clinic and how to stop, and nothing else", () => {
    expect(text).toMatch(/^Lake Clinic: a reminder of your appointment on Monday,? 4 January.* 10:30 am\. To change it, call 040 0000 0000\. To stop these messages, tell us at any time\.$/i);
    expect(reminderText(new Date(2027, 0, 4, 10, 30), { name: "Lake Clinic" })).toContain("please contact the clinic");
  });
  it("builds a link for each channel with the text encoded", () => {
    expect(messageLink("WHATSAPP", "919876543210", "a b&c")).toBe("https://wa.me/919876543210?text=a%20b%26c");
    expect(messageLink("SMS", "919876543210", "a b&c")).toBe("sms:+919876543210?&body=a%20b%26c");
  });
});

describe("consentState", () => {
  const row = (channel: string, granted: boolean, replaced = false) => ({ channel, granted, replacedAt: replaced ? new Date() : null });
  it("reads the current answer for each channel", () => {
    const answers = [row("WHATSAPP", true), row("SMS", false), row("WHATSAPP", false, true)];
    expect(consentState(answers, "WHATSAPP").state).toBe("agreed");
    expect(consentState(answers, "SMS").state).toBe("refused");
  });
  it("says ask again when an agreement ended with nothing after it, and not asked when there is nothing", () => {
    expect(consentState([row("SMS", true, true)], "SMS").state).toBe("ask-again");
    expect(consentState([row("SMS", true, true)], "WHATSAPP").state).toBe("not-asked");
    expect(consentState([row("SMS", false, true)], "SMS").state).toBe("not-asked");
  });
});
