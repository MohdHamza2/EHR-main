import Link from "next/link";
import { authorize, requireUser } from "@/lib/auth/session";
import { ActionForm } from "@/components/action-form";
import { PatientFields } from "@/components/patient-fields";
import { createPatientAction } from "@/app/actions";

export const metadata = { title: "Register a patient" };

export default async function NewPatientPage() {
  authorize(await requireUser(), "patients:write");
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <header>
        <Link href="/patients" className="text-sm font-medium text-primary hover:underline">← Patients</Link>
        <h1 className="mt-1">Register a patient</h1>
        <p className="hint">A medical record number is assigned automatically.</p>
      </header>
      <div className="panel">
        <ActionForm action={createPatientAction} submit="Register patient" keepValues><PatientFields /></ActionForm>
      </div>
    </div>
  );
}
