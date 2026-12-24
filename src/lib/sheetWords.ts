// The fixed headings and standard lines of the papers the clinic hands over, in Hindi and Telugu.
// Only these fixed phrases are shown in a second language: what a clinician wrote is never translated by the program.
// They were written for this project and have NOT been checked by a native speaker; the English is always printed too.
import type { SheetLanguage } from "@/lib/clinical/sig";

export const SHEET_WORDS = {
  "Prescription": ["दवा का पर्चा", "మందుల చీటీ"],
  "Visit summary": ["मुलाक़ात का सारांश", "సందర్శన సారాంశం"],
  "Discharge summary": ["अस्पताल से छुट्टी का सारांश", "డిశ్చార్జ్ సారాంశం"],
  "Bill": ["बिल", "బిల్లు"],
  "Receipt": ["रसीद", "రసీదు"],
  "Bill (cancelled)": ["बिल (रद्द)", "బిల్లు (రద్దు చేయబడింది)"],
  "Patient": ["मरीज़", "రోగి"],
  "Record number": ["रिकॉर्ड संख्या", "రికార్డు సంఖ్య"],
  "Age and sex": ["आयु और लिंग", "వయస్సు మరియు లింగం"],
  "Allergies": ["एलर्जी", "అలెర్జీలు"],
  "Date of visit": ["मुलाक़ात की तारीख़", "సందర్శన తేదీ"],
  "Seen by": ["किसने देखा", "చూసిన వైద్యులు"],
  "Reason for the visit": ["आने का कारण", "రావడానికి కారణం"],
  "What we discussed": ["हमने क्या बात की", "మనం చర్చించినది"],
  "Your medicines now": ["आपकी अभी की दवाएँ", "మీ ప్రస్తుత మందులు"],
  "Tests still awaited": ["जाँचें जिनके नतीजे आने बाकी हैं", "ఫలితాలు రావలసిన పరీక్షలు"],
  "Your next appointments": ["आपकी अगली मुलाक़ातें", "మీ తదుపరి అపాయింట్‌మెంట్లు"],
  "Admitted": ["भर्ती की तारीख़", "చేరిన తేదీ"],
  "Discharged": ["छुट्टी की तारीख़", "డిశ్చార్జ్ అయిన తేదీ"],
  "Ward": ["वार्ड", "వార్డు"],
  "Doctor in charge": ["प्रभारी डॉक्टर", "బాధ్యత వహించిన వైద్యులు"],
  "Reason for admission": ["भर्ती का कारण", "చేర్చుకోవడానికి కారణం"],
  "Diagnosis": ["निदान", "రోగ నిర్ధారణ"],
  "Summary of the stay": ["भर्ती के दौरान का सारांश", "ఆసుపత్రిలో ఉన్న కాలం సారాంశం"],
  "Follow-up": ["आगे की देखभाल", "తదుపరి సంరక్షణ"],
  "On leaving": ["अस्पताल से जाते समय", "ఆసుపత్రి నుండి వెళ్ళేటప్పుడు"],
  "Medicines current on the printed date": ["छपाई की तारीख़ पर चल रही दवाएँ", "ముద్రించిన తేదీన వాడుతున్న మందులు"],
  "Service": ["सेवा", "సేవ"],
  "Quantity": ["मात्रा", "పరిమాణం"],
  "Each": ["एक की दर", "ఒక్కొక్కటి ధర"],
  "Amount": ["राशि", "మొత్తం"],
  "Total": ["कुल", "మొత్తం కలిపి"],
  "Paid": ["चुकाया गया", "చెల్లించినది"],
  "Still to pay": ["अभी देना बाकी", "ఇంకా చెల్లించవలసినది"],
  "Balance": ["शेष", "మిగిలినది"],
  "Payments received": ["प्राप्त भुगतान", "అందిన చెల్లింపులు"],
  "Credit notes": ["क्रेडिट नोट (घटाई गई राशि)", "క్రెడిట్ నోట్లు (తగ్గించిన మొత్తం)"],
  "Refunded": ["वापस की गई राशि", "తిరిగి ఇచ్చిన మొత్తం"],
  "To be refunded": ["वापस की जाने वाली राशि", "తిరిగి ఇవ్వవలసిన మొత్తం"],
  "Credit notes and refunds": ["क्रेडिट नोट और धन-वापसी", "క్రెడిట్ నోట్లు మరియు వాపసులు"],
  "Signature": ["हस्ताक्षर", "సంతకం"],
  "In an emergency call": ["आपात स्थिति में इस नंबर पर फ़ोन करें", "అత్యవసర పరిస్థితిలో ఈ నంబరుకు ఫోన్ చేయండి"],
  "Take medicines only as written here.": ["दवाएँ केवल वैसे ही लें जैसा यहाँ लिखा है।", "మందులను ఇక్కడ రాసిన విధంగానే తీసుకోండి."],
} as const satisfies Record<string, readonly [hi: string, te: string]>;

export type SheetWord = keyof typeof SHEET_WORDS;
/** The phrase in that language, or nothing when the sheet is English only or the phrase is not one of the fixed ones. */
export const sheetWord = (lang: SheetLanguage | undefined, english: string): string | undefined =>
  lang && english in SHEET_WORDS ? SHEET_WORDS[english as SheetWord][lang === "hi" ? 0 : 1] : undefined;
