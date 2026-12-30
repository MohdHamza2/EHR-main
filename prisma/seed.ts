// Demo data for local development: `npm run db:seed`. Every account gets SEED_PASSWORD from .env.
// Refuses to run in production or over existing data. All people here are fictional.
import { PrismaClient, type Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { findLabTest, interpretLab, VITALS, ON_OXYGEN, CONSCIOUSNESS, type VitalKey } from "../src/lib/clinical/catalog";
import { triageByRules } from "../src/lib/ai/triage";

const db = new PrismaClient();
const HOUR = 3600_000, DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms);
const todayAt = (h: number, m = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); return d; };

function vitals(patientId: string, at: Date, v: Partial<Record<VitalKey, number>>, extra: { onOxygen?: boolean; consciousness?: string } = {}): Prisma.ObservationCreateManyInput[] {
  const base = { patientId, category: "vital-signs", effectiveDateTime: at, issued: at };
  return [
    ...(Object.keys(v) as VitalKey[]).map((k) => ({ ...base, code: VITALS[k].code, codeDisplay: VITALS[k].label, valueQuantity: v[k], valueUnit: VITALS[k].unit })),
    ...(v.spo2 !== undefined ? [{ ...base, code: ON_OXYGEN, codeDisplay: "On supplemental oxygen", valueString: String(!!extra.onOxygen) }] : []),
    ...(extra.consciousness ? [{ ...base, code: CONSCIOUSNESS, codeDisplay: "Level of consciousness (ACVPU)", valueString: extra.consciousness }] : []),
  ];
}

function lab(patientId: string, name: string, value: number, collectedAt: Date, acknowledged = true): Prisma.LabResultCreateManyInput {
  const t = findLabTest(name);
  if (!t) throw new Error(`Unknown lab test in seed: ${name}`);
  const interpretation = interpretLab(value, t);
  const abnormal = interpretation !== "normal";
  return {
    patientId, testName: t.name, loincCode: t.loinc, value, unit: t.unit, referenceLow: t.low, referenceHigh: t.high, interpretation, isAbnormal: abnormal, isCritical: interpretation === "critical",
    collectedAt, reportedAt: new Date(collectedAt.getTime() + 6 * HOUR), performingLab: "Sanativa Central Lab",
    ...(abnormal && acknowledged ? { acknowledgedAt: new Date(collectedAt.getTime() + DAY), acknowledgedByName: "Dr. Meera Rao" } : {}),
  };
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("The demo seed must not run in production.");
  const password = process.env.SEED_PASSWORD;
  if (!password || password.length < 10) throw new Error("Set SEED_PASSWORD (10+ characters) in .env before seeding.");
  if (await db.user.count()) {
    // a demo database made before version 1.2 has people but no wards, prices or stock: add only those
    if ((await db.ward.count()) || (await db.chargeItem.count()) || (await db.stockItem.count())) return console.log("Database already has users; seed skipped.");
    await hospitalDemo();
    return console.log("Database already has users; added the demo wards, price list and pharmacy stock only.");
  }
  const hash = await bcrypt.hash(password, 12);

  const [rao, priya] = await Promise.all([
    db.practitioner.create({ data: { identifier: "PR100001", prefix: "Dr.", firstName: "Meera", lastName: "Rao", specialty: "Internal Medicine", credentials: "MD" } }),
    db.practitioner.create({ data: { identifier: "PR100002", firstName: "Priya", lastName: "Nair", specialty: "Nursing", credentials: "RN" } }),
  ]);

  const person = (mrn: string, firstName: string, lastName: string, dob: string, gender: "MALE" | "FEMALE", bloodGroup: string, phone: string, city: string, preferredLanguage = "en") =>
    db.patient.create({
      data: {
        mrn, firstName, lastName, dateOfBirth: new Date(dob), gender, bloodGroup, preferredLanguage, primaryPhysicianId: rao.id,
        telecoms: { create: { system: "PHONE", value: phone, isPrimary: true } },
        addresses: { create: { line1: "12 Lake View Road", city, state: "Telangana", postalCode: "500034", country: "IN", isPrimary: true } },
      },
    });
  const asha = await person("SH0000000001", "Asha", "Verma", "1968-03-14", "FEMALE", "B+", "+91 90000 10001", "Hyderabad", "hi");
  const ramesh = await person("SH0000000002", "Ramesh", "Iyer", "1951-11-02", "MALE", "O+", "+91 90000 10002", "Hyderabad");
  const farhan = await person("SH0000000003", "Farhan", "Khan", "1990-07-21", "MALE", "A+", "+91 90000 10003", "Secunderabad");
  const lakshmi = await person("SH0000000004", "Lakshmi", "Devi", "1975-01-30", "FEMALE", "AB+", "+91 90000 10004", "Warangal", "te");
  const sunita = await person("SH0000000005", "Sunita", "Sharma", "1994-09-09", "FEMALE", "O-", "+91 90000 10005", "Hyderabad");
  const arjun = await person("SH0000000006", "Arjun", "Mehta", "2016-05-18", "MALE", "A-", "+91 90000 10006", "Hyderabad");

  const user = (email: string, name: string, role: Prisma.UserCreateInput["role"], link: { practitionerId?: string; patientId?: string } = {}) =>
    db.user.create({ data: { email, name, role, password: hash, ...link } });
  await user("admin@sanativa.health", "Anil Kapoor", "ADMIN");
  const drRao = await user("dr.rao@sanativa.health", "Dr. Meera Rao", "PHYSICIAN", { practitionerId: rao.id });
  await user("nurse.priya@sanativa.health", "Priya Nair", "NURSE", { practitionerId: priya.id });
  await user("frontdesk@sanativa.health", "Kavya Reddy", "FRONT_DESK");
  const ashaUser = await user("asha.verma@example.com", "Asha Verma", "PATIENT", { patientId: asha.id });
  const farhanUser = await user("farhan.khan@example.com", "Farhan Khan", "PATIENT", { patientId: farhan.id });

  const problem = (patientId: string, code: string, codeDisplay: string, yearsAgo: number): Prisma.ConditionCreateManyInput => ({ patientId, code, codeDisplay, category: "problem-list-item", onsetDate: ago(yearsAgo * 365 * DAY), recordedById: drRao.id });
  await db.condition.createMany({
    data: [
      problem(asha.id, "E11.9", "Type 2 diabetes mellitus without complications", 9),
      problem(asha.id, "I10", "Essential (primary) hypertension", 6),
      problem(asha.id, "N18.30", "Chronic kidney disease, stage 3", 1),
      problem(ramesh.id, "I48.91", "Atrial fibrillation", 4),
      problem(ramesh.id, "I50.9", "Heart failure", 2),
      problem(farhan.id, "J45.909", "Asthma", 12),
      problem(lakshmi.id, "E03.9", "Hypothyroidism", 5),
      problem(sunita.id, "Z34.90", "Supervision of normal pregnancy", 0.3),
    ],
  });

  const rx = (patientId: string, medicationDisplay: string, dosageInstruction: string, monthsAgo: number, durationDays?: number): Prisma.MedicationRequestCreateManyInput => ({ patientId, durationDays, medicationCode: medicationDisplay.toLowerCase(), medicationDisplay, dosageInstruction, requesterId: drRao.id, authoredOn: ago(monthsAgo * 30 * DAY) });
  await db.medicationRequest.createMany({
    data: [
      rx(asha.id, "Metformin 500 mg tablet", "1 tablet twice daily with food", 30),
      rx(asha.id, "Telmisartan 40 mg tablet", "1 tablet once daily", 18),
      rx(ramesh.id, "Warfarin 5 mg tablet", "1 tablet once daily in the evening", 40),
      rx(ramesh.id, "Bisoprolol 5 mg tablet", "1 tablet once daily", 20),
      rx(ramesh.id, "Furosemide 40 mg tablet", "1 tablet every morning", 20),
      rx(farhan.id, "Salbutamol 100 mcg inhaler", "2 puffs when needed for wheeze", 24),
      rx(lakshmi.id, "Levothyroxine 50 mcg tablet", "1 tablet every morning on an empty stomach", 36),
      rx(arjun.id, "Montelukast 5 mg chewable tablet", "1 tablet at night", 1, 30), // runs out today: he is on the recall list
      rx(sunita.id, "Folic acid 5 mg tablet", "1 tablet once daily", 3),
    ],
  });

  await db.allergyIntolerance.createMany({
    data: [
      { patientId: asha.id, code: "penicillin", codeDisplay: "Penicillin", category: ["MEDICATION"], reactionManifestation: "Widespread rash", reactionSeverity: "MODERATE", criticality: "LOW" },
      { patientId: farhan.id, code: "aspirin", codeDisplay: "Aspirin", category: ["MEDICATION"], reactionManifestation: "Wheeze", reactionSeverity: "SEVERE", criticality: "HIGH" },
    ],
  });

  await db.observation.createMany({
    data: [
      ...vitals(asha.id, ago(180 * DAY), { systolicBp: 146, diastolicBp: 90, heartRate: 78, weightKg: 71, heightCm: 158 }),
      ...vitals(asha.id, ago(60 * DAY), { systolicBp: 150, diastolicBp: 92, heartRate: 80, weightKg: 72 }),
      ...vitals(asha.id, ago(3 * HOUR), { systolicBp: 152, diastolicBp: 94, heartRate: 82, respiratoryRate: 16, spo2: 98, temperatureC: 36.8, weightKg: 72.5 }, { consciousness: "Alert" }),
      ...vitals(ramesh.id, ago(30 * DAY), { systolicBp: 118, diastolicBp: 74, heartRate: 84, respiratoryRate: 18, spo2: 96, temperatureC: 36.7, weightKg: 68, heightCm: 170 }, { consciousness: "Alert" }),
      ...vitals(ramesh.id, ago(2 * HOUR), { systolicBp: 98, diastolicBp: 60, heartRate: 118, respiratoryRate: 24, spo2: 91, temperatureC: 38.6 }, { consciousness: "Alert" }),
      ...vitals(farhan.id, ago(4 * HOUR), { systolicBp: 122, diastolicBp: 78, heartRate: 76, respiratoryRate: 15, spo2: 98, temperatureC: 36.6, weightKg: 74, heightCm: 176 }, { consciousness: "Alert" }),
      ...vitals(sunita.id, ago(14 * DAY), { systolicBp: 112, diastolicBp: 70, heartRate: 88, weightKg: 61, heightCm: 162 }),
    ],
  });

  await db.labResult.createMany({
    data: [
      lab(asha.id, "HbA1c", 7.6, ago(800 * DAY)),
      lab(asha.id, "HbA1c", 8.4, ago(420 * DAY)),
      lab(asha.id, "Creatinine", 1.2, ago(420 * DAY)),
      lab(asha.id, "Creatinine", 1.5, ago(2 * DAY), false),
      lab(asha.id, "Potassium", 5.8, ago(2 * DAY), false),
      lab(asha.id, "LDL cholesterol", 142, ago(420 * DAY)),
      lab(ramesh.id, "INR", 2.6, ago(40 * DAY)),
      lab(ramesh.id, "INR", 5.4, ago(1 * DAY), false),
      lab(ramesh.id, "Hemoglobin", 11.2, ago(1 * DAY), false),
      lab(lakshmi.id, "TSH", 9.2, ago(3 * DAY), false),
      lab(farhan.id, "Hemoglobin", 14.8, ago(90 * DAY)),
    ],
  });

  await db.immunization.createMany({
    data: [
      { patientId: asha.id, vaccine: "Influenza vaccine", cvxCode: "88", occurredAt: ago(500 * DAY) },
      { patientId: ramesh.id, vaccine: "Pneumococcal vaccine (PPSV23)", cvxCode: "33", occurredAt: ago(700 * DAY) },
      { patientId: arjun.id, vaccine: "Tetanus (Tdap)", cvxCode: "115", occurredAt: ago(400 * DAY) },
      { patientId: arjun.id, vaccine: "MMR", cvxCode: "03", occurredAt: ago(3000 * DAY) },
    ],
  });

  const visit = (patientId: string, start: Date, reason: string, status: Prisma.AppointmentCreateManyInput["status"] = "BOOKED", type: Prisma.AppointmentCreateManyInput["type"] = "IN_PERSON"): Prisma.AppointmentCreateManyInput => ({ patientId, practitionerId: rao.id, start, durationMin: 20, reason, status, type });
  await db.appointment.createMany({
    data: [
      visit(asha.id, todayAt(9, 30), "Diabetes and blood pressure review", "ARRIVED"),
      visit(ramesh.id, todayAt(10, 0), "Breathlessness and fever", "ARRIVED"),
      visit(farhan.id, todayAt(11, 0), "Asthma review"),
      visit(lakshmi.id, todayAt(14, 30), "Thyroid follow-up", "BOOKED", "TELEHEALTH"),
      { patientId: sunita.id, start: todayAt(9, 0), durationMin: 15, reason: "Antenatal check-up", status: "REQUESTED", type: "IN_PERSON" },
    ],
  });

  const thread = (patientId: string, sender: { id: string; name: string }, subject: string, body: string) => {
    const t = triageByRules(`${subject}. ${body}`);
    return db.messageThread.create({ data: { patientId, subject, category: t.category, priority: t.priority, triageReason: t.reason, triagedBy: "rules", messages: { create: { senderId: sender.id, senderName: sender.name, fromPatient: true, body } } } });
  };
  await thread(asha.id, ashaUser, "Refill request", "Namaste doctor, my metformin tablets will finish in three days. Please send a refill prescription.");
  await thread(farhan.id, farhanUser, "Chest tightness", "Since this morning I have chest tightness and I am short of breath even after two puffs of my inhaler.");

  await db.clinicalNote.create({
    data: {
      patient: { connect: { id: asha.id } }, authorId: drRao.id, authorName: drRao.name, status: "SIGNED", signedAt: ago(60 * DAY), createdAt: ago(60 * DAY),
      subjective: "Feels well. No dizziness, chest pain or swelling of the feet. Takes all tablets regularly.",
      objective: "BP 150/92 mmHg, heart rate 80/min, weight 72 kg.",
      assessment: "Type 2 diabetes, not at target. Hypertension, above target.",
      plan: "Continue metformin and telmisartan. Repeat HbA1c, creatinine and potassium. Review in 2 months.",
      patientSummary: "Your blood pressure was a little high today and your sugar control needs to improve. Keep taking your tablets every day. We have asked for blood tests and will see you again in two months.",
      encounter: { create: { identifier: "V-SEED-0001", status: "FINISHED", patientId: asha.id, practitionerId: rao.id, periodStart: ago(60 * DAY), periodEnd: ago(60 * DAY), type: "Clinic visit" } },
    },
  });

  // The laboratory bench and the pharmacy counter: no chart access, each works from its own queue
  await db.user.createMany({ data: [
    { email: "lab@sanativa.health", name: "Kiran Lab", role: "LAB_TECH", password: hash },
    { email: "pharmacy@sanativa.health", name: "Deepa Pharmacy", role: "PHARMACIST", password: hash },
  ] });

  await hospitalDemo();

  console.log("Seeded 6 patients and 8 accounts. Sign in with any of these emails and SEED_PASSWORD from .env:");
  console.log("  admin@sanativa.health · dr.rao@sanativa.health · nurse.priya@sanativa.health · frontdesk@sanativa.health");
  console.log("  lab@sanativa.health · pharmacy@sanativa.health");
  console.log("  asha.verma@example.com · farhan.khan@example.com (patient portal)");
}

async function hospitalDemo() {
  // Wards, a price list and pharmacy stock, so admissions, billing and dispensing work from the first sign-in
  for (const [name, kind, beds] of [["Medical Ward A", "GENERAL", 6], ["Intensive Care", "ICU", 2]] as const) {
    await db.ward.create({ data: { name, kind, beds: { create: Array.from({ length: beds }, (_, n) => ({ label: String(n + 1) })) } } });
  }
  const price = (code: string, name: string, category: string, rupees: number) => ({ code, name, category, pricePaise: rupees * 100 });
  await db.chargeItem.createMany({ data: [
    price("CONSULT", "Consultation", "CONSULTATION", 500),
    price("LAB", "Laboratory test", "LAB", 300), price("LAB-HBA1C", "HbA1c", "LAB", 450), price("LAB-CREATININE", "Creatinine", "LAB", 200),
    price("IMG", "Imaging study", "IMAGING", 1500), price("IMG-XR", "X-ray", "IMAGING", 600), price("IMG-CT", "CT scan", "IMAGING", 4500), price("IMG-MR", "MRI scan", "IMAGING", 7500), price("IMG-US", "Ultrasound", "IMAGING", 1200),
    price("BED-GENERAL", "General ward, per day", "BED", 1800), price("BED-ICU", "Intensive care, per day", "BED", 9000), price("BED", "Ward bed, per day", "BED", 2500),
    price("OT", "Operation, theatre and surgeon", "PROCEDURE", 15000), price("ANAES", "Anaesthesia", "PROCEDURE", 4000), price("ANAES-LOCAL", "Local anaesthesia", "PROCEDURE", 800),
    price("DRESSING", "Wound dressing", "PROCEDURE", 250),
  ] });
  const inDays = (n: number) => new Date(Date.now() + n * DAY);
  const shelf = (name: string, batchNumber: string, days: number, quantity: number, reorderLevel: number, paise: number) => ({ name, batchNumber, expiresOn: inDays(days), quantity, reorderLevel, unitPricePaise: paise, supplier: "Demo Pharma Distributors" });
  await db.stockItem.createMany({ data: [
    shelf("Metformin 500 mg tablet", "MF2401", 400, 600, 200, 150), shelf("Metformin 500 mg tablet", "MF2309", 40, 90, 200, 150),
    shelf("Telmisartan 40 mg tablet", "TL5512", 300, 240, 100, 420), shelf("Warfarin 5 mg tablet", "WF0098", 500, 60, 100, 310),
    shelf("Salbutamol 100 mcg inhaler", "SB7731", 250, 25, 10, 14500), shelf("Paracetamol 500 mg tablet", "PC1120", 600, 1000, 300, 90),
  ] });
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
