import { NextResponse } from "next/server";
import { capabilityStatement } from "@/server/fhir";

export const GET = () => NextResponse.json(capabilityStatement(), { headers: { "Content-Type": "application/fhir+json" } });
