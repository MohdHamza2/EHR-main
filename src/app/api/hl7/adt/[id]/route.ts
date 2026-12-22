import { apiFile } from "@/lib/api";
import { adtMessage } from "@/server/inpatient";

/** GET /api/hl7/adt/:stayId downloads the stay as an HL7 v2.5.1 ADT message (A01, A02 or A03). */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return apiFile((actor) => adtMessage(actor, id), "application/hl7-v2; charset=utf-8");
}
