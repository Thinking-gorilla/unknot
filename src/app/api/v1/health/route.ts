import { connection } from "next/server";
import { getDb } from "@/server/db";
import { readEnv } from "@/server/env";
import { canSeeHealthDetail, checkHealth, summarizeHealth } from "@/server/health";

export async function GET(request: Request) {
  await connection();
  const env = readEnv();
  const health = await checkHealth(getDb(), env.BUILD_ID);
  const detail = canSeeHealthDetail(request.headers.get("authorization"), env.HEALTH_TOKEN, process.env.NODE_ENV === "production");
  return Response.json(detail ? health : summarizeHealth(health), {
    status: health.database === "ok" ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
