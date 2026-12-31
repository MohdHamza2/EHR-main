import Link from "next/link";
import { BRAND } from "@/lib/brand";
import { env } from "@/lib/env";
import { adjustmentNumber, invoiceBalance, invoiceNumber, rupees } from "@/lib/money";
import { calculateAge, cn, formatDate } from "@/lib/utils";
import { SHEET_LANGUAGES, sigOf, sigTextIn, type SheetLanguage } from "@/lib/clinical/sig";
import { sheetWord } from "@/lib/sheetWords";
import { PrintButton } from "@/components/rate-ai";
import type { prescriptionData } from "@/server/clinical";
import type { billSheet, dischargeSheet, visitSheet } from "@/server/documents";
import type { preparationSheet } from "@/server/theatre";
import { SIDES, type Side } from "@/lib/theatre";

export const DAY = "dd MMM yyyy";
export interface SheetPatient { firstName: string; lastName: string; mrn: string; dateOfBirth: Date; gender: string }
type Medicines = Awaited<ReturnType<typeof prescriptionData>>;

/** The language of the second line under each medicine, from the address (?lang=hi). Anything else is English only. */
export const sheetLanguage = (v: string | undefined): SheetLanguage | undefined => (v && Object.hasOwn(SHEET_LANGUAGES, v) ? (v as SheetLanguage) : undefined);

/** A fixed heading or standard line, followed by the same phrase in the sheet's second language when it has one. */
const Bi = ({ lang, children }: { lang?: SheetLanguage; children: string }) => {
  const local = sheetWord(lang, children);
  return <>{children}{local && <span lang={lang} className="font-normal normal-case tracking-normal"> · {local}</span>}</>;
};

/**
 * One layout for every paper the clinic hands over: the clinic's name and details, what the paper is, who it is for,
 * the body, and a foot. Printed black on white with the screen's menus removed (see `.print-sheet` in globals.css).
 */
export function PrintSheet({ title, number, patient, children, foot, tools, lang, printedAt = new Date() }: { title: string; number?: string; patient: SheetPatient; children: React.ReactNode; foot?: React.ReactNode; tools?: React.ReactNode; lang?: SheetLanguage; printedAt?: Date }) {
  const { CLINIC_ADDRESS: address, CLINIC_PHONE: phone, CLINIC_REGISTRATION: registration } = env();
  return (
    <article className="panel print-sheet mx-auto max-w-3xl space-y-4" aria-labelledby="sheet-title">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-foreground/60 pb-3">
        <div className="text-sm">
          <p className="text-xl font-semibold tracking-tight">{BRAND.name}</p>
          {address && <p className="whitespace-pre-line">{address}</p>}
          {phone && <p>Telephone {phone}</p>}
          {registration && <p className="hint">Registration {registration}</p>}
        </div>
        <div className="text-right text-sm">
          <h1 id="sheet-title" className="text-base font-semibold uppercase tracking-wide"><Bi lang={lang}>{title}</Bi></h1>
          {number && <p className="tabular-nums">{number}</p>}
          <p className="hint">Printed {formatDate(printedAt, DAY)}</p>
          <div className="no-print mt-2 flex flex-wrap items-center justify-end gap-2">{tools}<PrintButton /></div>
        </div>
      </header>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
        <div className="col-span-2"><dt className="hint"><Bi lang={lang}>Patient</Bi></dt><dd className="font-medium">{patient.firstName} {patient.lastName}</dd></div>
        <div><dt className="hint"><Bi lang={lang}>Record number</Bi></dt><dd>{patient.mrn}</dd></div>
        <div><dt className="hint"><Bi lang={lang}>Age and sex</Bi></dt><dd>{calculateAge(patient.dateOfBirth)} years · {patient.gender.toLowerCase()}</dd></div>
      </dl>
      {children}
      <footer className="space-y-2 border-t pt-3 text-sm">
        {foot}
        <p className="hint">In an emergency call {BRAND.emergencyNumber}.{sheetWord(lang, "In an emergency call") && <span lang={lang}> {sheetWord(lang, "In an emergency call")}: {BRAND.emergencyNumber}</span>}</p>
        {lang && <p className="hint">The {SHEET_LANGUAGES[lang]} headings are fixed phrases that a native speaker has not yet checked. Anything your clinician wrote is shown as written and is not translated.</p>}
      </footer>
    </article>
  );
}

export function SheetSection({ title, children, className, lang }: { title: string; children: React.ReactNode; className?: string; lang?: SheetLanguage }) {
  return <section className={cn("space-y-1 text-sm", className)}><h2 className="text-sm font-semibold uppercase tracking-wide"><Bi lang={lang}>{title}</Bi></h2>{children}</section>;
}

/** Links that add Hindi or Telugu to the fixed headings and to each medicine written as fields. They are not printed. */
export function LanguageLinks({ path, lang }: { path: string; lang?: SheetLanguage }) {
  const item = (code: SheetLanguage | undefined, label: string) => <Link key={label} prefetch={false} href={code ? `${path}?lang=${code}` : path} aria-current={lang === code ? "true" : undefined} className={cn("rounded-md border px-2 py-1 text-xs font-medium", lang === code ? "border-primary text-primary" : "hover:bg-muted")}>{label}</Link>;
  return <span className="flex items-center gap-1">{item(undefined, "English")}{(Object.keys(SHEET_LANGUAGES) as SheetLanguage[]).map((c) => item(c, `+ ${SHEET_LANGUAGES[c]}`))}</span>;
}

/**
 * Each medicine with how to take it. With a language, a prescription written as fields gets a second line in that
 * language built from fixed phrases; one written in words stays in English, because free text is never translated.
 */
export function MedicineList({ sheet, lang }: { sheet: Medicines; lang?: SheetLanguage }) {
  if (sheet.medicines.length === 0) return <p className="text-sm">No current medicines are prescribed.</p>;
  const inWords = lang ? sheet.medicines.filter((m) => !sigOf(m)).length : 0;
  return (
    <>
      <ol className="list-decimal space-y-3 pl-5 text-sm">
        {sheet.medicines.map((m) => {
          const sig = sigOf(m);
          return (
            <li key={m.id}>
              <p className="font-semibold">{m.medicationDisplay}</p>
              <p>{m.dosageInstruction || "As directed by the prescriber"}{m.duration && !sig?.durationDays ? ` · for ${m.duration}` : ""}</p>
              {lang && sig && <p lang={lang}>{sigTextIn(sig, lang)}</p>}
              <p className="hint">Prescribed {formatDate(m.authoredOn, DAY)}{m.prescriber ? ` by ${m.prescriber.name}` : ""}</p>
            </li>
          );
        })}
      </ol>
      {lang && <p className="hint">The {SHEET_LANGUAGES[lang]} lines are built from fixed phrases for the dose, route and times; they have not yet been checked by a clinician who is a native speaker. The English line is the prescription.{inWords ? ` ${inWords} medicine${inWords === 1 ? " is" : "s are"} written in words and shown in English only.` : ""}</p>}
    </>
  );
}

const PrescriberLines = ({ sheet }: { sheet: Medicines }) => (
  <>{[...new Map(sheet.medicines.flatMap((m) => (m.prescriber ? [[m.prescriber.name, m.prescriber] as const] : []))).values()].map((d) => <p key={d.name}>{d.name}{d.credentials ? `, ${d.credentials}` : ""}{d.registration ? ` · registration ${d.registration}` : ""}</p>)}</>
);
const Allergies = ({ sheet, lang }: { sheet: Medicines; lang?: SheetLanguage }) => <p className="text-sm"><span className="font-medium"><Bi lang={lang}>Allergies</Bi>:</span> {sheet.allergies.length ? sheet.allergies.join(", ") : "none recorded"}</p>;

/** The prescription as it goes on paper: who it is for, allergies, each medicine with how to take it, and who prescribed it. */
export function PrescriptionSheet({ sheet, lang, path }: { sheet: Medicines; lang?: SheetLanguage; path: string }) {
  return (
    <PrintSheet lang={lang} title="Prescription" patient={sheet.patient} printedAt={sheet.printedAt} tools={<LanguageLinks path={path} lang={lang} />}
      foot={<><PrescriberLines sheet={sheet} /><p className="pt-6"><Bi lang={lang}>Signature</Bi>: ______________________</p><p className="hint"><Bi lang={lang}>Take medicines only as written here.</Bi> This sheet lists the medicines current on the printed date; an earlier sheet may be out of date.</p></>}>
      <Allergies sheet={sheet} lang={lang} />
      <MedicineList sheet={sheet} lang={lang} />
    </PrintSheet>
  );
}

/** What the clinician wrote for the patient at one visit, the medicines current now, tests still awaited and what is booked next. */
export function VisitSheet({ data, lang, path }: { data: Awaited<ReturnType<typeof visitSheet>>; lang?: SheetLanguage; path: string }) {
  const { note, sheet, appointments, tests } = data;
  return (
    <PrintSheet lang={lang} title="Visit summary" number={note.encounter?.identifier} patient={sheet.patient} printedAt={sheet.printedAt} tools={<LanguageLinks path={path} lang={lang} />}
      foot={<p>Written and signed by {note.authorName} on {formatDate(note.signedAt, DAY)}.</p>}>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
        <div><dt className="hint"><Bi lang={lang}>Date of visit</Bi></dt><dd>{formatDate(note.encounter?.periodStart ?? note.signedAt, DAY)}</dd></div>
        <div><dt className="hint"><Bi lang={lang}>Seen by</Bi></dt><dd>{note.authorName}</dd></div>
        {note.encounter?.reasonDisplay && <div className="col-span-2"><dt className="hint"><Bi lang={lang}>Reason for the visit</Bi></dt><dd>{note.encounter.reasonDisplay}</dd></div>}
      </dl>
      <SheetSection lang={lang} title="What we discussed">
        {note.patientSummary ? <p className="whitespace-pre-wrap">{note.patientSummary}</p> : <p>No summary for the patient was written at this visit. Ask your clinician if you would like one.</p>}
      </SheetSection>
      <SheetSection lang={lang} title="Your medicines now"><Allergies sheet={sheet} lang={lang} /><MedicineList sheet={sheet} lang={lang} /></SheetSection>
      <SheetSection lang={lang} title="Tests still awaited">
        {tests.length === 0 ? <p>None.</p> : <ul className="list-disc pl-5">{tests.map((t) => <li key={t.id}>{t.tests.join(", ")} · ordered {formatDate(t.orderedAt, DAY)}{t.status === "ORDERED" ? " · sample not yet taken" : " · sample taken, result awaited"}</li>)}</ul>}
      </SheetSection>
      <SheetSection lang={lang} title="Your next appointments">
        {appointments.length === 0 ? <p>None booked.</p> : <ul className="list-disc pl-5">{appointments.map((a) => <li key={a.id}>{formatDate(a.start, "EEE dd MMM yyyy, h:mm a")}{a.practitioner ? ` with ${[a.practitioner.prefix, a.practitioner.firstName, a.practitioner.lastName].filter(Boolean).join(" ")}` : ""} · {a.reason}{a.status === "REQUESTED" ? " (requested, not yet confirmed)" : ""}</li>)}</ul>}
      </SheetSection>
    </PrintSheet>
  );
}

const DISPOSITION: Record<string, string> = { HOME: "Went home", TRANSFERRED: "Transferred to another hospital", LEFT_AGAINST_ADVICE: "Left against medical advice", DIED: "Died" };

/** The signed discharge summary of a finished stay. */
export function DischargeSheet({ data, lang, path }: { data: Awaited<ReturnType<typeof dischargeSheet>>; lang?: SheetLanguage; path: string }) {
  const { stay, sheet } = data;
  return (
    <PrintSheet lang={lang} title="Discharge summary" patient={sheet.patient} printedAt={sheet.printedAt} tools={<LanguageLinks path={path} lang={lang} />}
      foot={<><p>Signed by {stay.dischargedByName} on {formatDate(stay.dischargedAt, DAY)}.{stay.summaryAiDrafted ? " Started from a computer draft, then reviewed and signed by this doctor." : ""}</p><p className="pt-6"><Bi lang={lang}>Signature</Bi>: ______________________</p></>}>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
        <div><dt className="hint"><Bi lang={lang}>Admitted</Bi></dt><dd>{formatDate(stay.admittedAt, DAY)}</dd></div>
        <div><dt className="hint"><Bi lang={lang}>Discharged</Bi></dt><dd>{formatDate(stay.dischargedAt, DAY)}</dd></div>
        <div><dt className="hint"><Bi lang={lang}>Ward</Bi></dt><dd>{stay.bed.ward.name}</dd></div>
        <div><dt className="hint"><Bi lang={lang}>Doctor in charge</Bi></dt><dd>{stay.attendingName}</dd></div>
        <div className="col-span-2"><dt className="hint"><Bi lang={lang}>Reason for admission</Bi></dt><dd>{stay.reason}</dd></div>
        {stay.diagnosis && <div className="col-span-2"><dt className="hint"><Bi lang={lang}>Diagnosis</Bi></dt><dd>{stay.diagnosis}</dd></div>}
        {stay.disposition && <div className="col-span-2"><dt className="hint"><Bi lang={lang}>On leaving</Bi></dt><dd>{DISPOSITION[stay.disposition] ?? stay.disposition}</dd></div>}
      </dl>
      <SheetSection lang={lang} title="Summary of the stay"><p className="whitespace-pre-wrap">{stay.dischargeSummary}</p></SheetSection>
      <SheetSection lang={lang} title="Follow-up"><p className="whitespace-pre-wrap">{stay.followUp || "None arranged."}</p></SheetSection>
      <SheetSection lang={lang} title="Medicines current on the printed date"><Allergies sheet={sheet} lang={lang} /><MedicineList sheet={sheet} lang={lang} /></SheetSection>
    </PrintSheet>
  );
}

const METHOD: Record<string, string> = { CASH: "cash", UPI: "UPI", CARD: "card", INSURANCE: "insurance", OTHER: "another method" };

/** An issued bill and what has been paid against it. */
export function BillSheet({ inv, lang, path }: { inv: Awaited<ReturnType<typeof billSheet>>; lang?: SheetLanguage; path: string }) {
  const { owed, refundable } = invoiceBalance(inv), cancelled = inv.status === "VOID";
  return (
    <PrintSheet lang={lang} tools={<LanguageLinks path={path} lang={lang} />} title={cancelled ? "Bill (cancelled)" : inv.status === "PAID" ? "Receipt" : "Bill"} number={invoiceNumber(inv.seq)} patient={inv.patient}
      foot={<p>Prepared by {inv.createdByName}. Amounts are in Indian rupees.</p>}>
      {cancelled && <p className="rounded-md border-2 border-foreground p-2 text-sm font-semibold">This bill was cancelled on {formatDate(inv.voidedAt, DAY)}: {inv.voidReason}. Nothing is owed on it.</p>}
      <p className="text-sm">Issued {formatDate(inv.issuedAt, DAY)}</p>
      <table className="w-full text-sm">
        <thead><tr className="border-b text-left"><th className="py-1 pr-3 font-semibold"><Bi lang={lang}>Service</Bi></th><th className="pr-3 text-right font-semibold"><Bi lang={lang}>Quantity</Bi></th><th className="pr-3 text-right font-semibold"><Bi lang={lang}>Each</Bi></th><th className="text-right font-semibold"><Bi lang={lang}>Amount</Bi></th></tr></thead>
        <tbody className="divide-y">
          {inv.lines.map((l) => <tr key={l.id}><td className="py-1.5 pr-3">{l.description}</td><td className="pr-3 text-right tabular-nums">{l.quantity}</td><td className="pr-3 text-right tabular-nums">{rupees(l.unitPaise)}</td><td className="text-right tabular-nums">{rupees(l.amountPaise)}</td></tr>)}
        </tbody>
        <tfoot className="border-t-2 border-foreground/60">
          <tr className="font-semibold"><td colSpan={3} className="py-1.5 pr-3 text-right"><Bi lang={lang}>Total</Bi></td><td className="text-right tabular-nums">{rupees(inv.totalPaise)}</td></tr>
          {inv.creditedPaise > 0 && <tr><td colSpan={3} className="pr-3 text-right"><Bi lang={lang}>Credit notes</Bi></td><td className="text-right tabular-nums">−{rupees(inv.creditedPaise)}</td></tr>}
          <tr><td colSpan={3} className="pr-3 text-right"><Bi lang={lang}>Paid</Bi></td><td className="text-right tabular-nums">{rupees(inv.paidPaise)}</td></tr>
          {inv.refundedPaise > 0 && <tr><td colSpan={3} className="pr-3 text-right"><Bi lang={lang}>Refunded</Bi></td><td className="text-right tabular-nums">−{rupees(inv.refundedPaise)}</td></tr>}
          {!cancelled && refundable > 0 && <tr className="font-semibold"><td colSpan={3} className="py-1.5 pr-3 text-right"><Bi lang={lang}>To be refunded</Bi></td><td className="text-right tabular-nums">{rupees(refundable)}</td></tr>}
          {!cancelled && <tr className="font-semibold"><td colSpan={3} className="py-1.5 pr-3 text-right"><Bi lang={lang}>{owed > 0 ? "Still to pay" : "Balance"}</Bi></td><td className="text-right tabular-nums">{rupees(Math.max(owed, 0))}</td></tr>}
        </tfoot>
      </table>
      {inv.adjustments.length > 0 && (
        <SheetSection lang={lang} title="Credit notes and refunds">
          <ul className="list-disc pl-5">{inv.adjustments.map((x) => <li key={x.id}>{adjustmentNumber(x.kind, x.seq)} · {formatDate(x.createdAt, DAY)} · {rupees(x.amountPaise)} {x.kind === "REFUND" ? `refunded by ${METHOD[x.method ?? ""] ?? (x.method ?? "").toLowerCase()}` : "credited"} · {x.reason}</li>)}</ul>
        </SheetSection>
      )}
      {inv.payments.length > 0 && (
        <SheetSection lang={lang} title="Payments received">
          <ul className="list-disc pl-5">{inv.payments.map((x) => <li key={x.id}>{formatDate(x.receivedAt, DAY)} · {rupees(x.amountPaise)} by {METHOD[x.method] ?? x.method.toLowerCase()}{x.reference ? ` (reference ${x.reference})` : ""}</li>)}</ul>
        </SheetSection>
      )}
    </PrintSheet>
  );
}

/**
 * How to prepare for a coming operation, to hand to a patient who does not use the portal. What the clinic wrote is printed as written;
 * only the fixed headings and the three standing lines at the foot have a second language.
 */
export function PreparationSheet({ op, lang, path }: { op: Awaited<ReturnType<typeof preparationSheet>>; lang?: SheetLanguage; path: string }) {
  return (
    <PrintSheet title="How to prepare for your operation" patient={op.patient} lang={lang} tools={<LanguageLinks path={path} lang={lang} />}
      foot={<><p><Bi lang={lang}>The time above is when the operation is planned to start, not when to arrive.</Bi></p><p><Bi lang={lang}>If the day or time of your operation changes, ask the clinic if these instructions still apply.</Bi></p><p><Bi lang={lang}>If anything is unclear, or no time to arrive is written here, call the clinic.</Bi></p></>}>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
        <div><dt className="hint"><Bi lang={lang}>Operation</Bi></dt><dd className="break-words font-medium">{op.procedure}{op.side === "NONE" ? "" : ` · ${SIDES[op.side as Side] ?? op.side}`}</dd></div>
        <div><dt className="hint"><Bi lang={lang}>Planned start in theatre</Bi></dt><dd className="font-medium">{formatDate(op.start, "EEEE, d MMM yyyy, h:mm a")}</dd></div>
        <div><dt className="hint"><Bi lang={lang}>Theatre</Bi></dt><dd className="break-words">{op.theatre.name}</dd></div>
        <div><dt className="hint"><Bi lang={lang}>Surgeon</Bi></dt><dd className="break-words">{op.surgeonName}</dd></div>
      </dl>
      <SheetSection title="What the clinic asks you to do" lang={lang}>
        <p className="whitespace-pre-wrap break-words text-base [unicode-bidi:plaintext]">{op.preparation}</p>
        <p className="hint">Written by the clinic on {formatDate(op.preparationAt, "d MMM yyyy, h:mm a")}.</p>
      </SheetSection>
    </PrintSheet>
  );
}
