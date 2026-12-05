import { connection } from "next/server";

import { handleSessionCheck } from "@/lib/auth/page-account";
import { getUser } from "@/lib/auth/session";

export const maxDuration = 10;

export async function GET(request: Request): Promise<Response> {
  // Answered for each request: it depends on the caller's session.
  await connection();
  return handleSessionCheck(request, { userId: async () => (await getUser())?.id ?? null });
}
