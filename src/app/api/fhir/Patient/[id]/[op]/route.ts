import { api } from "@/lib/api";
import { notFound } from "@/lib/errors";
import { fhirEverything } from "@/server/fhir";

const TYPES = ["Observation", "Condition", "AllergyIntolerance", "MedicationRequest", "Immunization"];

/** GET /api/fhir/Patient/:id/$everything, or /api/fhir/Patient/:id/Observation for one resource type. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string; op: string }> }) {
  const { id, op } = await params;
  const operation = decodeURIComponent(op);
  return api((actor) => {
    if (operation !== "$everything" && !TYPES.includes(operation)) throw notFound("Unknown FHIR operation.");
    return fhirEverything(actor, id, operation === "$everything" ? undefined : operation);
  }, { "Content-Type": "application/fhir+json" });
}
