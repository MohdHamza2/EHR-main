import { apiFile } from "@/lib/api";
import { orderMessage } from "@/server/lab";

/** GET /api/hl7/order/:orderId downloads a laboratory order as an HL7 v2.5.1 OML^O21 message. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return apiFile((actor) => orderMessage(actor, id), "application/hl7-v2; charset=utf-8");
}
