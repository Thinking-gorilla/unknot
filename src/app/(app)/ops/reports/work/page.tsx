import Link from "next/link";
import { PageTitle } from "@/components/shell";
import { MonthlyWorkReport } from "@/components/work-report";
import { requireViewer } from "@/server/page-auth";

export default async function WorkReportPage() {
  await requireViewer(["admin", "agent"]);
  return <>
    <PageTitle title="부서별 월간 투입 리포트" />
    <Link className="cds--link mb-4 inline-block text-sm" href="/ops/reports">서비스 리포트로</Link>
    <MonthlyWorkReport staff />
  </>;
}
