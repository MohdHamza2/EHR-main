import { z } from "zod";
import { api } from "@/lib/api";
import { authorize } from "@/lib/auth/session";
import { searchDrugs } from "@/lib/terminology";

export const GET = (req: Request) =>
  api((actor) => {
    authorize(actor, "clinical:write");
    return searchDrugs(z.string().trim().min(2).max(60).parse(new URL(req.url).searchParams.get("q")));
  });
