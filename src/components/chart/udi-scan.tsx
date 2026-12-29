"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { GS_SHOWN, parseUdi, udiWords } from "@/lib/udi";

/**
 * A box to scan or paste the barcode of an implant's pack. Reading it fills the device identifier, lot, serial number
 * and expiry date of the form it sits in; nothing is saved until the form is. A scanner types like a keyboard and ends with Enter.
 */
export function UdiScan({ id }: { id: string }) {
  const box = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const read = () => {
    const input = box.current;
    if (!input?.form) return;
    const u = parseUdi(input.value);
    if (!u.ok) return setSaid({ text: u.error, bad: true });
    // what the barcode says replaces what was in these four boxes; one it does not carry is left empty, to be typed
    for (const [name, value] of Object.entries({ deviceId: u.deviceId, lot: u.lot, serial: u.serial, expiresOn: u.expiresOn })) {
      const field = input.form.elements.namedItem(name);
      if (field instanceof HTMLInputElement) field.value = value ?? "";
    }
    input.value = "";
    setSaid({ text: `${udiWords(u)} Check them against the sticker, then say what it is and who made it.`, bad: false });
  };
  return (
    <div className="space-y-1">
      <label className="label" htmlFor={id}>Barcode on the pack (scan or paste it, then press Enter)</label>
      <div className="flex flex-wrap gap-2">
        <input
          ref={box} id={id} className="field min-w-0 flex-1" autoComplete="off" spellCheck={false} maxLength={300}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); read(); } // a scanner ends with Enter: it reads the barcode, it does not save the form
            else if (e.ctrlKey && e.key === "]") { e.preventDefault(); e.currentTarget.setRangeText(GS_SHOWN, e.currentTarget.selectionStart ?? 0, e.currentTarget.selectionEnd ?? 0, "end"); } // how a scanner types the separator
          }}
        />
        <Button type="button" variant="outline" onClick={read}>Read barcode</Button>
      </div>
      <p aria-live="polite" className={said?.bad ? "text-sm text-red-700" : "hint"}>{said?.text ?? "GS1 barcodes only. If the pack has none, or it will not read, copy the details from the sticker."}</p>
    </div>
  );
}
