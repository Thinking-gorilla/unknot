import Link from "next/link";
import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { Reports } from "./reports";

/** SCR-49 서비스 리포트(F-27) */
export default async function ReportsPage() {
  await requireViewer(["admin", "agent"]);
  return (
    <>
      <PageTitle title="서비스 리포트" description="정한 기간에 내 조회 범위의 티켓을 얼마나 빨리, 기한 안에 처리했는지 봅니다." />
      <Link className="cds--link mb-5 inline-block" href="/ops/reports/work">부서별 월간 투입 리포트</Link>
      <Reports />
    </>
  );
}
