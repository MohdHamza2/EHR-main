import { describe, expect, it } from "vitest";
import { consentState, messageLink, mobileDigits, reminderText } from "./patient-messages";

describe("mobileDigits", () => {
  const each = (values: (string | null | undefined)[], expected: string | null) => { for (const v of values) expect(mobileDigits(v), String(v)).toBe(expected); };
  it("reads Indian mobiles however they are typed", () => each([
    "98765 43210", "9876543210", "987 654 3210", "98765-43210", "09876543210", "098765 43210", "0 98765 43210", "+91 98765-43210", "+919876543210", "+ 91 98765 43210",
    "919876543210", "91 9876543210", "91-98765 43210", "(+91) 9876543210", "+91 (0)98765 43210", "+91 0 98765 43210", "0091 98765 43210",
  ], "919876543210"));
  it("keeps a foreign number of eleven or more digits exactly as typed, without the 0 that is not dialled from abroad", () => {
    each(["+1 415 555 0100", "+1 (415) 555-0100", "001 415 555 0100", "+1 415 555 (0)100"], "14155550100");
    each(["0044 7700 900123", "+44 (0)7700 900123", "+44 7700 900123"], "447700900123");
    expect(mobileDigits("+971 50 123 4567")).toBe("971501234567");
    expect(mobileDigits("+86 138 0013 8000")).toBe("8613800138000");
  });
  it("refuses a landline where the typing shows one", () => each([
    "040 2345 6789", "080 2345 6789", "080 2345 - 6789", "(079) 2345-6789", "(080)23456789", "080(2345)6789", "011-23456789", "80 2345 6789", "0 80 2345 6789",
    "+91 80 2345 6789", "+91-79-2345-6789", "+91(80)23456789", "+91 0 80 2345 6789", "91 80 2345 6789", "+91 40 2345 6789", "+91 11 2345 6789",
  ], null));
  it("never turns a mistyped number into someone else's: the 91 forgotten after a +, however it is spaced", () => each([
    "+98765 43210", "+9876543210", "+987 654 3210", "+987-654-3210", "+98 765 43210", "00987 654 3210", "0065 8123 4567", "+65 8123 4567",
  ], null));
  it("refuses a country code that starts with 0, a wrong length, and anything that is not a number", () => each([
    "+0 98765 43210", "+09876543210", "000 98765 43210", "+0091 98765 43210", "++91 98765 43210", "+91 91 98765 43210", "+91 98765 4321", "+91 98765 432100", "971501234567",
    "Tel: +65 8123 4567", "\u202a+91 98765 43210", "+1 415 555 0100 ext 12", "+1 415 555 O100", "12345", "5876543210", "00", "+12", "9".repeat(5000), "   ", "", null, undefined,
  ], null));
});

describe("mobileDigits, generated typings", () => {
  it("whatever the spacing, brackets or prefix, the answer is the number that was meant or nothing", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n; // the same typings on every run
    const digits = (n: number) => Array.from({ length: n }, () => rnd(10)).join("");
    const spaced = (d: string) => [...d].map((c, i) => (i && rnd(4) === 0 ? " -"[rnd(2)] : "") + c).join("");
    let read = 0;
    for (let n = 0; n < 3000; n++) {
      // an Indian mobile behind every prefix a person might put there, right or wrong
      const mobile = "6789"[rnd(4)] + digits(9), typed = ["", "0", "+91 ", "+91", "91 ", "0091 ", "+91 0", "(+91) ", "+91 (0)", "+", "+0", "00", "+ ", "(0)"][rnd(14)] + spaced(mobile);
      const got = mobileDigits(typed);
      expect([null, "91" + mobile], typed).toContain(got);
      if (got) read++;
      // a foreign number of 11 to 14 digits that does not begin 91
      const foreign = "2345678"[rnd(7)] + digits(10 + rnd(4)), typedAbroad = ["+", "00", "+ "][rnd(3)] + spaced(foreign);
      expect([null, foreign], typedAbroad).toContain(mobileDigits(typedAbroad));
    }
    expect(read, "most ordinary typings are read, not refused").toBeGreaterThan(1200);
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

describe("messages that a visit is due", () => {
  it("names the clinic and how to book, and no medicine, test or date", async () => {
    const { recallText, messageLink } = await import("./patient-messages");
    expect(recallText({ name: "Sanativa Health", phone: "040 1234 5678" })).toBe("Sanativa Health: our records show you are due a visit. To book one, call 040 1234 5678. To stop these messages, tell us at any time.");
    expect(recallText({ name: "Sanativa Health" })).toContain("please contact the clinic");
    expect(messageLink("WHATSAPP", "919876543210", recallText({ name: "A & B Clinic" }))).toContain("text=A%20%26%20B%20Clinic%3A");
  });
  it("are covered only by an answer given after the patient was told about them", async () => {
    const { coversRecall, MESSAGE_NOTICE } = await import("./patient-messages");
    expect(coversRecall("2026-12")).toBe(false);
    expect(coversRecall(MESSAGE_NOTICE.version)).toBe(true);
    expect(MESSAGE_NOTICE.text).toMatch(/due a visit/);
    expect(MESSAGE_NOTICE.text).toMatch(/never contains test results, diagnoses or medicines/);
  });
});
