import Link from "next/link";
import { PageTitle } from "@/components/shell";
import { MonthlyWorkReport } from "@/components/work-report";
import { requireViewer } from "@/server/page-auth";

export default async function PortalReportPage() {
  const viewer = await requireViewer();
  return <>
    <PageTitle title="월간 요청 처리 및 투입 내역" />
    <Link className="cds--link mb-4 inline-block text-sm" href="/portal/tickets">내 티켓으로</Link>
    <MonthlyWorkReport staff={false} company={viewer.role === "customer_admin"} />
  </>;
}
