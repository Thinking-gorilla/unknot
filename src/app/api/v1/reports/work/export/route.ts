import { route } from "@/server/http/route";
import { csvResponse, workReport } from "@/server/services/work-reports";

export const GET = route({ access: { kind: "session" } }, async ({ app, actor, query }) => {
  const report = await workReport(app, actor, query);
  return csvResponse(`ticket-work-${report.month}.csv`, [
    ["티켓", "제목", "요청 부서", "접수", "해결", "작업시간 (분)"],
    ...report.items.map((item) => [item.number, item.title, item.department, item.created ? 1 : 0, item.resolved ? 1 : 0, item.minutes]),
  ]);
});
