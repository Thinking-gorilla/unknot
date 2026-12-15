import { route } from "@/server/http/route";
import { reportQuery, serviceReportCsv } from "@/server/services/reports";

export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, query }) => {
  const file = await serviceReportCsv(app, actor, reportQuery(query));
  return new Response(file.body, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${file.fileName}"`, "Cache-Control": "no-store" },
  });
});
