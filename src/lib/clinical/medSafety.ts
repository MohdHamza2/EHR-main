// Medication safety engine. Deterministic and fully unit-tested: the same input always gives
// the same alerts, and every alert states its basis. It covers a deliberately small set of
// high-consequence, well-established rules rather than everything, so that clinicians are
// not trained to click through noise. It supports prescribing decisions; it does not make them.
//
// Sources for the rule families: FDA prescribing information and boxed warnings, AGS Beers
// Criteria 2023, KDIGO 2012/2024 CKD guidance, BNF interaction appendix.

export type AlertSeverity = "contraindicated" | "major" | "moderate";
export type AlertKind = "interaction" | "allergy" | "duplicate" | "condition" | "renal" | "age" | "pregnancy";

export interface SafetyAlert {
  kind: AlertKind;
  severity: AlertSeverity;
  title: string;
  detail: string;
  basis: string;
  drugs: string[];
}

export interface SafetyContext {
  ageYears?: number;
  pregnant?: boolean;
  egfr?: number; // mL/min/1.73m2
  activeMedications: string[];
  allergies: string[];
  conditionCodes: string[]; // ICD-10
}

// ─── Vocabulary ───────────────────────────────────────────────────────────────

const CLASSES: Record<string, string[]> = {
  nsaid: ["ibuprofen", "naproxen", "diclofenac", "ketorolac", "indomethacin", "celecoxib", "aceclofenac", "etoricoxib", "piroxicam", "meloxicam", "mefenamic acid"],
  aspirin: ["aspirin"],
  anticoagulant: ["warfarin", "apixaban", "rivaroxaban", "dabigatran", "edoxaban", "heparin", "enoxaparin"],
  antiplatelet: ["aspirin", "clopidogrel", "ticagrelor", "prasugrel"],
  acei: ["lisinopril", "enalapril", "ramipril", "captopril", "perindopril"],
  arb: ["losartan", "telmisartan", "valsartan", "olmesartan", "candesartan", "irbesartan"],
  ksparing: ["spironolactone", "eplerenone", "amiloride", "triamterene"],
  potassium: ["potassium chloride"],
  diuretic: ["furosemide", "torsemide", "hydrochlorothiazide", "chlorthalidone", "indapamide", "spironolactone", "eplerenone", "amiloride", "bumetanide"],
  thiazide: ["hydrochlorothiazide", "chlorthalidone", "indapamide"],
  statin: ["simvastatin", "atorvastatin", "lovastatin", "rosuvastatin", "pravastatin"],
  statin3a4: ["simvastatin", "atorvastatin", "lovastatin"],
  cyp3a4inhibitor: ["clarithromycin", "erythromycin", "itraconazole", "ketoconazole", "ritonavir"],
  nitrate: ["nitroglycerin", "isosorbide mononitrate", "isosorbide dinitrate"],
  pde5: ["sildenafil", "tadalafil", "vardenafil"],
  ssri: ["fluoxetine", "sertraline", "paroxetine", "citalopram", "escitalopram", "venlafaxine", "duloxetine"],
  maoi: ["phenelzine", "tranylcypromine", "selegiline", "isocarboxazid", "linezolid"],
  qt: ["amiodarone", "sotalol", "haloperidol", "ondansetron", "azithromycin", "clarithromycin", "erythromycin", "ciprofloxacin", "levofloxacin", "moxifloxacin", "citalopram", "escitalopram", "domperidone", "hydroxychloroquine", "methadone"],
  betablocker: ["metoprolol", "atenolol", "bisoprolol", "propranolol", "carvedilol", "nebivolol", "sotalol", "timolol", "nadolol"],
  nonselectivebb: ["propranolol", "carvedilol", "sotalol", "timolol", "nadolol"],
  ratelimitingccb: ["verapamil", "diltiazem"],
  opioid: ["morphine", "codeine", "tramadol", "oxycodone", "fentanyl", "hydrocodone", "tapentadol", "buprenorphine", "methadone"],
  benzodiazepine: ["diazepam", "alprazolam", "lorazepam", "clonazepam", "midazolam", "chlordiazepoxide"],
  ppi2c19: ["omeprazole", "esomeprazole"],
  penicillin: ["amoxicillin", "ampicillin", "penicillin", "piperacillin", "flucloxacillin", "cloxacillin"],
  cephalosporin: ["cephalexin", "cefuroxime", "ceftriaxone", "cefixime", "cefpodoxime", "cefazolin", "cefepime"],
  sulfonamide: ["sulfamethoxazole", "sulfadiazine", "sulfasalazine"],
  fluoroquinolone: ["ciprofloxacin", "levofloxacin", "moxifloxacin", "ofloxacin"],
  tetracycline: ["doxycycline", "tetracycline", "minocycline"],
  sulfonylurea: ["glibenclamide", "glimepiride", "gliclazide", "glipizide"],
  sedatingantihistamine: ["diphenhydramine", "chlorpheniramine", "hydroxyzine", "promethazine"],
  zdrug: ["zolpidem", "zopiclone", "eszopiclone"],
  tricyclic: ["amitriptyline", "imipramine", "nortriptyline", "doxepin"],
  thiopurine: ["azathioprine", "mercaptopurine"],
};

// Brand and combination products, including brands common in India. Each maps to its ingredients.
const ALIASES: Record<string, string[]> = {
  acetaminophen: ["paracetamol"],
  dolo: ["paracetamol"],
  crocin: ["paracetamol"],
  calpol: ["paracetamol"],
  combiflam: ["ibuprofen", "paracetamol"],
  brufen: ["ibuprofen"],
  voveran: ["diclofenac"],
  ecosprin: ["aspirin"],
  disprin: ["aspirin"],
  "acetylsalicylic acid": ["aspirin"],
  augmentin: ["amoxicillin", "clavulanate"],
  "co-amoxiclav": ["amoxicillin", "clavulanate"],
  "amoxicillin-clavulanate": ["amoxicillin", "clavulanate"],
  "co-trimoxazole": ["sulfamethoxazole", "trimethoprim"],
  cotrimoxazole: ["sulfamethoxazole", "trimethoprim"],
  septran: ["sulfamethoxazole", "trimethoprim"],
  bactrim: ["sulfamethoxazole", "trimethoprim"],
  glycomet: ["metformin"],
  glucophage: ["metformin"],
  telma: ["telmisartan"],
  amlong: ["amlodipine"],
  atorva: ["atorvastatin"],
  lipitor: ["atorvastatin"],
  azee: ["azithromycin"],
  azithral: ["azithromycin"],
  pan: ["pantoprazole"],
  omez: ["omeprazole"],
  glyburide: ["glibenclamide"],
  "glyceryl trinitrate": ["nitroglycerin"],
  gtn: ["nitroglycerin"],
  viagra: ["sildenafil"],
  coumadin: ["warfarin"],
  lasix: ["furosemide"],
  aldactone: ["spironolactone"],
  penicillins: ["penicillin"],
  sulfa: ["sulfamethoxazole"],
  "sulfa drugs": ["sulfamethoxazole"],
  nsaids: ["ibuprofen"],
};

/** "Tab. Dolo 650 mg BD" -> ["paracetamol"]; "Amoxicillin 500mg" -> ["amoxicillin"]. */
export function ingredients(raw: string): string[] {
  // Each part of a combination is read on its own, so "Paracetamol 500 mg + Phenytoin 100 mg" is two medicines and
  // not only the first. After a slash, "per dose" and "per 5 mL" are part of a strength, not another medicine.
  return [...new Set(raw.split("+").flatMap((part) => part.split("/").flatMap((p, i) => (i > 0 && PER_UNIT.test(p.trim().toLowerCase()) ? [] : oneIngredient(p)))))];
}
const PER_UNIT = /^(\d|(m?l|k?g|mg|mcg|iu|units?|doses?|day|hours?|hrs?|h|puffs?|actuations?|sprays?|drops?|tab(let)?s?|cap(sule)?s?|vials?|amp(oule)?s?|sachets?|w|v)\b)/;
function oneIngredient(raw: string): string[] {
  const name = raw
    .toLowerCase()
    .replace(/^\s*(tab|tablet|cap|capsule|inj|injection|syp|syrup)\.?\s+/, "")
    .replace(/[\s(,]*\d.*$/, "") // drop strength and everything after it
    .replace(/\s+(tablet|capsule|injection|syrup|sr|xr|er|cr)s?$/, "")
    .trim();
  return name ? (ALIASES[name] ?? [name]) : [];
}
/** The generic names in one of the classes above, for tests that hold two lists against each other. */
export const membersOf = (cls: string): string[] => CLASSES[cls] ?? [];

/**
 * The name the safety checks read when someone has said what a brand contains (the prescriber, or the clinic's
 * medicine list): its active ingredients as well as the written name, so an interaction or allergy is not missed
 * because the prescription carries a brand. Without a stated ingredient the written name is returned unchanged.
 */
export const nameForChecks = (written: string, generic?: string | null) =>
  (generic && [...new Set([...generic.split(/[+/,]/).flatMap(ingredients), ...ingredients(written)])].join(" + ")) || written;

/**
 * Generic names in everyday primary-care use that no rule above mentions, so that prescribing one is not met with
 * "this name is not recognised". International nonproprietary names are public property (WHO INN Programme).
 * Being here says only "this is a known generic": the high-alert classes in nursing.ts are still checked first.
 * Deliberately absent, so the prescriber or the clinic's list decides: medicines with a narrow margin of safety
 * (digoxin, lithium, phenytoin, carbamazepine, valproate, theophylline, colchicine) and oxytocin.
 */
export const COMMON_GENERICS = [
  "cetirizine", "levocetirizine", "loratadine", "fexofenadine", "montelukast", "salbutamol", "levosalbutamol", "ipratropium", "budesonide", "formoterol", "salmeterol", "fluticasone", "beclometasone",
  "prednisolone", "methylprednisolone", "dexamethasone", "hydrocortisone", "betamethasone", "rabeprazole", "ranitidine", "famotidine", "metoclopramide", "loperamide", "lactulose", "bisacodyl", "simethicone", "sucralfate",
  "clavulanic acid", "clavulanate", "metronidazole", "tinidazole", "nitrofurantoin", "fluconazole", "albendazole", "mebendazole", "ivermectin", "sitagliptin", "vildagliptin", "linagliptin", "dapagliflozin", "empagliflozin",
  "levothyroxine", "carbimazole", "folic acid", "ferrous sulfate", "ferrous fumarate", "calcium carbonate", "cholecalciferol", "cyanocobalamin", "methylcobalamin", "pyridoxine", "thiamine", "ascorbic acid", "zinc", "zinc sulfate", "oral rehydration salts",
  "gabapentin", "pregabalin", "levetiracetam", "tamsulosin", "finasteride", "allopurinol", "febuxostat", "chlorhexidine", "mupirocin", "clotrimazole", "miconazole", "permethrin", "calamine", "povidone iodine", "silver sulfadiazine",
  "drotaverine", "dicyclomine", "hyoscine", "tranexamic acid", "acetylcysteine", "ambroxol", "bromhexine", "dextromethorphan", "guaifenesin", "xylometazoline",
] as const;

/**
 * True when every ingredient of the written name is one these rules know: a generic name in a class above, or a
 * brand name they map to one. Used to tell a medicine the system can classify from a name it has never seen.
 */
export function recognised(raw: string): boolean {
  const known = (KNOWN ??= new Set([...Object.values(CLASSES).flat(), ...Object.values(ALIASES).flat(), ...Object.keys(PREGNANCY_AVOID), ...Object.keys(PREGNANCY_DRUGS), ...COMMON_GENERICS]));
  const ings = ingredients(raw);
  return ings.length > 0 && ings.every((i) => known.has(i));
}
let KNOWN: Set<string> | undefined;

const inClass = (ings: string[], cls: string) => ings.filter((i) => CLASSES[cls]?.includes(i));
const is = (ings: string[], ...names: string[]) => ings.filter((i) => names.includes(i));

// ─── Pairwise interactions ────────────────────────────────────────────────────
// A selector is a class name ("@nsaid") or a single ingredient ("warfarin").

interface PairRule {
  a: string;
  b: string;
  severity: AlertSeverity;
  title: string;
  detail: string;
  basis: string;
}

export const PAIRS: PairRule[] = [
  { a: "@nitrate", b: "@pde5", severity: "contraindicated", title: "Nitrate with PDE5 inhibitor", detail: "Can cause profound, life-threatening hypotension. Do not co-prescribe.", basis: "FDA labels: sildenafil, tadalafil (contraindication)" },
  { a: "@ssri", b: "@maoi", severity: "contraindicated", title: "Serotonergic antidepressant with MAO inhibitor", detail: "Risk of serotonin syndrome. Allow a 14-day washout (5 weeks after fluoxetine).", basis: "FDA labels: SSRIs/SNRIs (contraindication)" },
  { a: "methotrexate", b: "trimethoprim", severity: "contraindicated", title: "Methotrexate with trimethoprim", detail: "Additive antifolate effect: severe bone-marrow suppression and deaths reported.", basis: "BNF; FDA label: methotrexate" },
  { a: "@thiopurine", b: "allopurinol", severity: "major", title: "Thiopurine with allopurinol", detail: "Allopurinol blocks thiopurine metabolism: life-threatening myelosuppression unless the thiopurine dose is cut to about 25% with close blood-count monitoring.", basis: "FDA label: azathioprine" },
  { a: "warfarin", b: "@nsaid", severity: "major", title: "Warfarin with NSAID", detail: "Markedly raises the risk of serious gastrointestinal bleeding. Prefer paracetamol; if unavoidable add gastroprotection and monitor.", basis: "BNF; FDA label: warfarin" },
  { a: "@anticoagulant", b: "@antiplatelet", severity: "major", title: "Anticoagulant with antiplatelet", detail: "Additive bleeding risk. Confirm there is a clear indication for the combination and a planned duration.", basis: "ESC/AHA antithrombotic guidance" },
  { a: "warfarin", b: "amiodarone", severity: "major", title: "Warfarin with amiodarone", detail: "Amiodarone raises INR, often for months. Reduce the warfarin dose by a third to a half and monitor INR weekly.", basis: "FDA label: amiodarone" },
  { a: "warfarin", b: "fluconazole", severity: "major", title: "Warfarin with fluconazole", detail: "Fluconazole inhibits warfarin metabolism: INR rises and bleeding can follow. Monitor INR closely.", basis: "FDA label: fluconazole" },
  { a: "warfarin", b: "metronidazole", severity: "major", title: "Warfarin with metronidazole", detail: "Metronidazole potentiates warfarin. Monitor INR and consider a dose reduction.", basis: "FDA label: metronidazole" },
  { a: "warfarin", b: "sulfamethoxazole", severity: "major", title: "Warfarin with co-trimoxazole", detail: "Co-trimoxazole potentiates warfarin: INR rises and bleeding can follow. Choose another antibiotic or monitor INR closely.", basis: "FDA label: sulfamethoxazole-trimethoprim" },
  { a: "@statin3a4", b: "@cyp3a4inhibitor", severity: "major", title: "Statin with strong CYP3A4 inhibitor", detail: "Statin exposure rises sharply: risk of myopathy and rhabdomyolysis. Withhold the statin during the course or use a non-interacting agent.", basis: "FDA labels: simvastatin (contraindication), atorvastatin" },
  { a: "@acei", b: "@arb", severity: "major", title: "ACE inhibitor with ARB", detail: "Dual renin-angiotensin blockade increases hyperkalaemia, hypotension and kidney injury without added benefit.", basis: "ONTARGET; KDIGO; FDA labels" },
  { a: "@acei", b: "@ksparing", severity: "major", title: "ACE inhibitor with potassium-sparing diuretic", detail: "Risk of severe hyperkalaemia, especially with reduced kidney function. Check potassium and creatinine within 1-2 weeks.", basis: "BNF; KDIGO" },
  { a: "@arb", b: "@ksparing", severity: "major", title: "ARB with potassium-sparing diuretic", detail: "Risk of severe hyperkalaemia, especially with reduced kidney function. Check potassium and creatinine within 1-2 weeks.", basis: "BNF; KDIGO" },
  { a: "@acei", b: "@potassium", severity: "major", title: "ACE inhibitor with potassium supplement", detail: "Risk of hyperkalaemia. Confirm the supplement is still needed and monitor potassium.", basis: "BNF" },
  { a: "@arb", b: "@potassium", severity: "major", title: "ARB with potassium supplement", detail: "Risk of hyperkalaemia. Confirm the supplement is still needed and monitor potassium.", basis: "BNF" },
  { a: "lithium", b: "@nsaid", severity: "major", title: "Lithium with NSAID", detail: "NSAIDs reduce lithium clearance: toxicity can develop within days. Avoid or monitor lithium levels.", basis: "FDA label: lithium" },
  { a: "lithium", b: "@acei", severity: "major", title: "Lithium with ACE inhibitor", detail: "Reduced lithium clearance: risk of toxicity. Monitor lithium levels.", basis: "FDA label: lithium" },
  { a: "lithium", b: "@arb", severity: "major", title: "Lithium with ARB", detail: "Reduced lithium clearance: risk of toxicity. Monitor lithium levels.", basis: "FDA label: lithium" },
  { a: "lithium", b: "@thiazide", severity: "major", title: "Lithium with thiazide diuretic", detail: "Thiazides reduce lithium clearance: risk of toxicity. Monitor lithium levels.", basis: "FDA label: lithium" },
  { a: "digoxin", b: "amiodarone", severity: "major", title: "Digoxin with amiodarone", detail: "Digoxin levels roughly double. Halve the digoxin dose and monitor levels.", basis: "FDA label: amiodarone" },
  { a: "digoxin", b: "verapamil", severity: "major", title: "Digoxin with verapamil", detail: "Raised digoxin levels and additive AV-nodal block. Reduce the digoxin dose and monitor.", basis: "FDA label: digoxin" },
  { a: "digoxin", b: "clarithromycin", severity: "major", title: "Digoxin with clarithromycin", detail: "Clarithromycin raises digoxin levels: toxicity reported. Monitor levels or choose another antibiotic.", basis: "FDA label: clarithromycin" },
  { a: "@betablocker", b: "@ratelimitingccb", severity: "major", title: "Beta-blocker with verapamil or diltiazem", detail: "Additive AV-nodal depression: bradycardia, heart block and heart failure.", basis: "BNF; FDA labels" },
  { a: "@opioid", b: "@benzodiazepine", severity: "major", title: "Opioid with benzodiazepine", detail: "Profound sedation, respiratory depression, coma and death. Use only if alternatives are inadequate, at the lowest doses and shortest duration.", basis: "FDA boxed warning (2016)" },
  { a: "theophylline", b: "ciprofloxacin", severity: "major", title: "Theophylline with ciprofloxacin", detail: "Ciprofloxacin raises theophylline levels: seizures and arrhythmias reported.", basis: "FDA label: ciprofloxacin" },
  { a: "@qt", b: "@qt", severity: "major", title: "Two QT-prolonging medicines", detail: "Additive QT prolongation and risk of torsades de pointes. Review the need for both; check ECG and electrolytes if continued.", basis: "CredibleMeds known-risk list; FDA labels" },
  { a: "tramadol", b: "@ssri", severity: "moderate", title: "Tramadol with serotonergic antidepressant", detail: "Increased risk of serotonin syndrome and seizures. Counsel the patient and use the lowest effective dose.", basis: "FDA label: tramadol" },
  { a: "clopidogrel", b: "@ppi2c19", severity: "moderate", title: "Clopidogrel with omeprazole or esomeprazole", detail: "CYP2C19 inhibition reduces clopidogrel activation. Prefer pantoprazole if a PPI is needed.", basis: "FDA label: clopidogrel" },
  { a: "methotrexate", b: "@nsaid", severity: "moderate", title: "Methotrexate with NSAID", detail: "NSAIDs can reduce methotrexate clearance. Monitor blood count and renal function.", basis: "BNF" },
];

const select = (ings: string[], sel: string) => (sel.startsWith("@") ? inClass(ings, sel.slice(1)) : is(ings, sel));

function pairAlerts(newIngs: string[], current: { name: string; ings: string[] }[]): SafetyAlert[] {
  const out: SafetyAlert[] = [];
  for (const rule of PAIRS) {
    for (const cur of current) {
      for (const [x, y] of [[rule.a, rule.b], [rule.b, rule.a]]) {
        const n = select(newIngs, x);
        const c = select(cur.ings, y);
        // "@qt" vs "@qt" must be two different ingredients
        if (n.length && c.length && !(n.length === 1 && c.length === 1 && n[0] === c[0])) {
          out.push({ kind: "interaction", severity: rule.severity, title: rule.title, detail: rule.detail, basis: rule.basis, drugs: [...new Set([...n, ...c])] });
          break;
        }
      }
    }
  }
  return out;
}

// ─── Condition, age and organ-function rules ──────────────────────────────────

const hasCode = (codes: string[], ...prefixes: string[]) => codes.some((c) => prefixes.some((p) => c.toUpperCase().startsWith(p)));

const PREGNANCY_AVOID: Record<string, string> = {
  acei: "fetal renal failure and death in the second and third trimester",
  arb: "fetal renal failure and death in the second and third trimester",
  statin: "not recommended in pregnancy",
  tetracycline: "discolours teeth and affects fetal bone growth",
};
const PREGNANCY_DRUGS: Record<string, string> = {
  warfarin: "teratogenic (fetal warfarin syndrome) and causes fetal bleeding",
  methotrexate: "abortifacient and teratogenic",
  isotretinoin: "severe birth defects",
  valproate: "neural-tube defects and neurodevelopmental harm",
  misoprostol: "induces uterine contractions and miscarriage",
};

function contextAlerts(ings: string[], ctx: SafetyContext): SafetyAlert[] {
  const out: SafetyAlert[] = [];
  const push = (kind: AlertKind, severity: AlertSeverity, title: string, detail: string, basis: string, drugs: string[]) =>
    drugs.length && out.push({ kind, severity, title, detail, basis, drugs });
  const codes = ctx.conditionCodes;
  const age = ctx.ageYears;

  // Pregnancy: explicit flag or an active pregnancy code (O00-O9A, Z33, Z34)
  if (ctx.pregnant || hasCode(codes, "O", "Z33", "Z34")) {
    for (const [cls, why] of Object.entries(PREGNANCY_AVOID)) push("pregnancy", "contraindicated", "Avoid in pregnancy", `${inClass(ings, cls).join(", ")}: ${why}.`, "FDA labels", inClass(ings, cls));
    for (const [drug, why] of Object.entries(PREGNANCY_DRUGS)) push("pregnancy", "contraindicated", "Avoid in pregnancy", `${drug}: ${why}.`, "FDA labels", is(ings, drug));
  }

  // Kidney function
  if (ctx.egfr !== undefined) {
    if (ctx.egfr < 30) {
      push("renal", "contraindicated", "Metformin with eGFR below 30", `eGFR is ${ctx.egfr}. Metformin is contraindicated below 30 because of lactic acidosis risk.`, "FDA drug safety communication 2016", is(ings, "metformin"));
      push("renal", "major", "NSAID with eGFR below 30", `eGFR is ${ctx.egfr}. NSAIDs can precipitate acute kidney injury; avoid.`, "KDIGO CKD guideline", inClass(ings, "nsaid"));
      push("renal", "major", "Avoid with eGFR below 30", `eGFR is ${ctx.egfr}. Reduced efficacy and increased toxicity at this level of kidney function.`, "AGS Beers 2023; FDA labels", is(ings, "nitrofurantoin", "dabigatran"));
    } else if (ctx.egfr < 45) {
      push("renal", "moderate", "Metformin with eGFR 30-44", `eGFR is ${ctx.egfr}. Do not start metformin; if already taking it, reassess benefit and limit to 1000 mg/day.`, "FDA drug safety communication 2016", is(ings, "metformin"));
    }
    if (ctx.egfr >= 30 && ctx.egfr < 60) push("renal", "moderate", "NSAID with reduced kidney function", `eGFR is ${ctx.egfr}. Use the lowest dose for the shortest time, or prefer paracetamol.`, "KDIGO CKD guideline", inClass(ings, "nsaid"));
    if (ctx.egfr < 60) push("renal", "moderate", "Renal dose adjustment needed", `eGFR is ${ctx.egfr}. Reduce the dose according to kidney function.`, "FDA labels", is(ings, "gabapentin", "pregabalin"));
  }

  // Conditions
  if (hasCode(codes, "J45")) {
    push("condition", "major", "Non-selective beta-blocker in asthma", "Can cause severe bronchospasm. Use a cardioselective agent only if essential.", "GINA; FDA labels", inClass(ings, "nonselectivebb"));
    push("condition", "moderate", "NSAID in asthma", "Aspirin and NSAIDs trigger bronchospasm in some people with asthma. Ask about previous reactions.", "GINA", [...inClass(ings, "nsaid"), ...inClass(ings, "aspirin")]);
  }
  if (hasCode(codes, "K25", "K26", "K27", "K28", "K92.2")) push("condition", "major", "NSAID with peptic ulcer or GI bleed history", "High risk of recurrent bleeding. Avoid; if unavoidable use with a PPI.", "ACG guideline", [...inClass(ings, "nsaid"), ...inClass(ings, "aspirin")]);
  if (hasCode(codes, "I50")) {
    push("condition", "major", "NSAID in heart failure", "NSAIDs cause fluid retention and worsen heart failure.", "AHA/ACC/HFSA 2022", inClass(ings, "nsaid"));
    push("condition", "major", "Avoid in heart failure", "Can worsen heart failure (fluid retention or negative inotropy).", "AHA/ACC/HFSA 2022", [...is(ings, "pioglitazone"), ...inClass(ings, "ratelimitingccb")]);
  }
  if (hasCode(codes, "D55.0")) push("condition", "contraindicated", "Oxidant drug in G6PD deficiency", "Risk of acute haemolysis.", "FDA labels; WHO", is(ings, "primaquine", "dapsone", "nitrofurantoin", "rasburicase"));

  // Age
  if (age !== undefined && age >= 65) {
    const beers = [...inClass(ings, "sedatingantihistamine"), ...inClass(ings, "benzodiazepine"), ...inClass(ings, "zdrug"), ...inClass(ings, "tricyclic")];
    push("age", "moderate", "Potentially inappropriate in adults 65 and over", "Increases confusion, falls and fractures in older adults. Prefer a safer alternative.", "AGS Beers Criteria 2023", beers);
    push("age", "moderate", "Long-acting sulfonylurea in adults 65 and over", "Higher risk of prolonged hypoglycaemia. Prefer gliclazide or a non-sulfonylurea agent.", "AGS Beers Criteria 2023", is(ings, "glibenclamide", "glimepiride"));
  }
  if (age !== undefined && age < 16) push("age", "contraindicated", "Aspirin under 16", "Risk of Reye's syndrome. Use paracetamol or ibuprofen instead.", "MHRA; FDA", inClass(ings, "aspirin"));
  if (age !== undefined && age < 12) push("age", "contraindicated", "Codeine or tramadol under 12", "Risk of fatal respiratory depression in ultra-rapid metabolisers.", "FDA safety communication 2017", is(ings, "codeine", "tramadol"));
  if (age !== undefined && age < 8) push("age", "moderate", "Tetracycline under 8", "Can permanently discolour teeth. Reserve for infections with no good alternative; keep courses short.", "AAP Red Book", inClass(ings, "tetracycline"));

  return out;
}

function allergyAlerts(ings: string[], allergies: string[]): SafetyAlert[] {
  const out: SafetyAlert[] = [];
  for (const allergy of allergies) {
    const allergens = ingredients(allergy);
    for (const allergen of allergens) {
      const direct = ings.filter((i) => i === allergen);
      const shared = ["penicillin", "sulfonamide", "nsaid", "cephalosporin", "fluoroquinolone", "statin"].filter((c) => CLASSES[c].includes(allergen));
      const sameClass = shared.flatMap((c) => inClass(ings, c)).filter((i) => i !== allergen);
      const nsaidAspirin = (CLASSES.nsaid.includes(allergen) && ings.includes("aspirin")) || (allergen === "aspirin" && inClass(ings, "nsaid").length > 0);
      if (direct.length) out.push({ kind: "allergy", severity: "contraindicated", title: `Documented allergy to ${allergen}`, detail: `The patient has a recorded allergy to ${allergy}.`, basis: "Allergy list", drugs: direct });
      else if (sameClass.length || nsaidAspirin) out.push({ kind: "allergy", severity: "contraindicated", title: `Same class as documented allergy (${allergy})`, detail: "Cross-reactivity within the class is expected. Do not prescribe unless the allergy has been disproved.", basis: "Allergy list", drugs: sameClass.length ? sameClass : ings.filter((i) => i === "aspirin" || CLASSES.nsaid.includes(i)) });
      else if (CLASSES.penicillin.includes(allergen) && inClass(ings, "cephalosporin").length) out.push({ kind: "allergy", severity: "moderate", title: "Cephalosporin with penicillin allergy", detail: "Cross-reactivity is uncommon (about 1-2%) but avoid if the penicillin reaction was anaphylaxis or severe.", basis: "AAAAI drug allergy practice parameter 2022", drugs: inClass(ings, "cephalosporin") });
    }
  }
  return out;
}

const SEVERITY_ORDER: AlertSeverity[] = ["contraindicated", "major", "moderate"];

/** Check one new prescription against the patient's current medicines, allergies and context. */
export function checkPrescription(newDrug: string, ctx: SafetyContext): SafetyAlert[] {
  const ings = ingredients(newDrug);
  if (!ings.length) return [];
  const current = ctx.activeMedications.map((name) => ({ name, ings: ingredients(name) }));
  const alerts: SafetyAlert[] = [...allergyAlerts(ings, ctx.allergies), ...pairAlerts(ings, current), ...contextAlerts(ings, ctx)];

  // Duplicate therapy: the same ingredient, or a second drug from a class where two is never intended
  for (const cur of current) {
    const same = ings.filter((i) => cur.ings.includes(i));
    if (same.length) alerts.push({ kind: "duplicate", severity: "major", title: "Already prescribed", detail: `The patient is already taking ${cur.name}.`, basis: "Active medication list", drugs: same });
    else
      for (const cls of ["nsaid", "statin", "acei", "arb", "ssri", "benzodiazepine", "ppi2c19", "sulfonylurea", "anticoagulant"]) {
        const a = inClass(ings, cls), b = inClass(cur.ings, cls);
        if (a.length && b.length) alerts.push({ kind: "duplicate", severity: "major", title: `Two medicines from the same class (${cls})`, detail: `${a.join(", ")} duplicates ${cur.name}. Combining them adds risk without benefit.`, basis: "Therapeutic duplication", drugs: [...a, ...b] });
      }
  }

  // "Triple whammy": ACEi/ARB + diuretic + NSAID
  const all = [...ings, ...current.flatMap((c) => c.ings)];
  const raas = [...inClass(all, "acei"), ...inClass(all, "arb")], diur = inClass(all, "diuretic"), nsaid = inClass(all, "nsaid");
  const newCompletesIt = [...inClass(ings, "acei"), ...inClass(ings, "arb"), ...inClass(ings, "diuretic"), ...inClass(ings, "nsaid")].length > 0;
  if (raas.length && diur.length && nsaid.length && newCompletesIt)
    alerts.push({ kind: "interaction", severity: "major", title: "Triple whammy: ACE inhibitor/ARB + diuretic + NSAID", detail: "This combination is a leading cause of drug-induced acute kidney injury. Avoid the NSAID.", basis: "KDIGO AKI guidance; BMJ 2013;346:e8525", drugs: [...new Set([...raas, ...diur, ...nsaid])] });

  const seen = new Set<string>();
  return alerts
    .filter((a) => (seen.has(a.title + a.drugs.join()) ? false : seen.add(a.title + a.drugs.join())))
    .sort((x, y) => SEVERITY_ORDER.indexOf(x.severity) - SEVERITY_ORDER.indexOf(y.severity));
}

/** Alerts that must be consciously overridden, with a documented reason, before the order is saved. */
export const blocking = (alerts: SafetyAlert[]) => alerts.filter((a) => a.severity !== "moderate");

