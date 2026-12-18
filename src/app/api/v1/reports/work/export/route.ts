import { TICKET_WORK_PHASE_NAMES, TICKET_WORK_PHASES } from "@/lib/ticket-work";
import { isStaff } from "@/server/auth/actor";
import { route } from "@/server/http/route";
import { csvResponse, workReport } from "@/server/services/work-reports";

export const GET = route({ access: { kind: "session" } }, async ({ app, actor, query }) => {
  const report = await workReport(app, actor, query);
  const staff = isStaff(actor.role);
  const phases = [...TICKET_WORK_PHASES, null];
  return csvResponse(`ticket-work-${report.month}.csv`, [
    ["티켓", "제목", "요청 부서", "접수", "해결", "작업시간 (분)", ...phases.map((phase) => (phase ? TICKET_WORK_PHASE_NAMES[phase] : "단계 미지정") + " (분)"),
      "공개 버전", "공개 안내", "운영 확인 시각", "공개 시각", "운영 배포 롤백", ...(staff ? ["QA 대기 (분)", "운영 반영 대기 (분)"] : [])],
    ...report.items.map((item) => [item.number, item.title, item.department, item.created ? 1 : 0, item.resolved ? 1 : 0, item.minutes,
      ...phases.map((phase) => item.phases.find((row) => row.phase === phase)?.minutes ?? 0), item.release?.versionName ?? null, item.release?.summary ?? null,
      item.release?.verifiedAt ?? null, item.release?.publishedAt ?? null, item.release ? Number(item.release.rolledBack) : null,
      ...(staff ? [item.wait?.qaMinutes ?? null, item.wait?.deployMinutes ?? null] : [])]),
  ]);
});
