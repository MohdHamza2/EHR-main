import { api } from "@/lib/api";
import { fhirOwnRecord } from "@/server/fhir";

export const GET = () => api(fhirOwnRecord, { "Content-Type": "application/fhir+json", "Content-Disposition": 'attachment; filename="my-health-record.json"' });
