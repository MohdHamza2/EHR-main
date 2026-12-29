"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { GS_SHOWN, parseUdi, udiWords } from "@/lib/udi";

const BOXES = ["deviceId", "lot", "serial", "expiresOn"] as const;

/**
 * A box to scan or paste the barcode of an implant's pack. Reading it fills the device identifier, lot, serial number
 * and expiry date of the form it sits in; nothing is saved until the form is. A scanner types like a keyboard and ends with Enter.
 */
export function UdiScan({ id }: { id: string }) {
  const box = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState<{ text: string; tone: "bad" | "warn" | "plain" } | null>(null);
  useEffect(() => { // once the implant is saved the form is emptied, and so is what was said about the last scan
    const form = box.current?.form, clear = () => setSaid(null);
    // a scanner aimed at the wrong box types the barcode there and presses Enter: in this form Enter in a box never saves, only the button does
    const enter = (e: KeyboardEvent) => { if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault(); };
    form?.addEventListener("reset", clear);
    form?.addEventListener("keydown", enter);
    return () => { form?.removeEventListener("reset", clear); form?.removeEventListener("keydown", enter); };
  }, []);
  const read = (caps = false) => {
    const input = box.current, form = input?.form;
    if (!input || !form) return;
    const u = parseUdi(input.value);
    if (!u.ok) {
      input.focus();
      input.select(); // the next scan replaces this one instead of being joined to it
      return setSaid({ text: u.error, tone: "bad" });
    }
    const field = (name: string) => { const f = form.elements.namedItem(name); return f instanceof HTMLInputElement ? f : null; };
    // a label may carry two barcodes, so a scan fills only what it holds. A different device identifier is another pack: nothing of the last one stays.
    const before = field("deviceId")?.value.trim(), another = !!u.deviceId && !!before && before !== u.deviceId;
    for (const name of BOXES) { const f = field(name); if (f && (u[name] !== null || another)) f.value = u[name] ?? ""; }
    input.value = "";
    const kept = !another && BOXES.some((name) => u[name] === null);
    setSaid({
      text: `${udiWords(u)}${another ? " This is another pack: the lot, serial number and expiry of the last one were emptied." : kept ? " A box the barcode did not fill is left as it was." : ""}${caps ? " Caps Lock is on, so the scanner's letters may be in the wrong case." : ""} Check every box against the sticker, then say what it is and who made it.`,
      tone: u.partial || caps ? "warn" : "plain",
    });
  };
  return (
    <div className="space-y-1">
      <label className="label" htmlFor={id}>Barcode on the pack (scan or paste it, then press Enter)</label>
      <div className="flex flex-wrap gap-2">
        <input
          ref={box} id={id} className="field min-w-0 flex-1" autoComplete="off" spellCheck={false} maxLength={300} aria-describedby={`${id}-said`}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); read(e.getModifierState("CapsLock")); } // a scanner ends with Enter: it reads the barcode, it does not save the form
            // how a scanner types the separator. Not with Alt: on some keyboards that is how a person types "]".
            else if (e.ctrlKey && !e.altKey && (e.code === "BracketRight" || e.key === "]")) { e.preventDefault(); e.currentTarget.setRangeText(GS_SHOWN, e.currentTarget.selectionStart ?? 0, e.currentTarget.selectionEnd ?? 0, "end"); }
          }}
        />
        <Button type="button" variant="outline" onClick={() => read()}>Read barcode</Button>
      </div>
      <p id={`${id}-said`} aria-live="polite" className={said?.tone === "bad" ? "text-sm text-red-700" : said?.tone === "warn" ? "text-sm font-medium" : "hint"}>{said?.text ?? "It reads the barcode whose numbers start (01). If the pack has none, or it will not read, copy the details from the sticker."}</p>
    </div>
  );
}
