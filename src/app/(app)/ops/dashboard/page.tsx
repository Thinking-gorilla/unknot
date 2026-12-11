import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { Dashboard } from "./dashboard";

/** SCR-44 운영 현황(F-26) */
export default async function DashboardPage() {
  await requireViewer(["admin", "agent"]);
  return (
    <>
      <PageTitle title="운영 현황" description="내 조회 범위의 미처리 티켓입니다. 숫자를 누르면 같은 조건의 티켓 목록이 열립니다." />
      <Dashboard />
    </>
  );
}
