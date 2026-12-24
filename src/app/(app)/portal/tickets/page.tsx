import Link from "next/link";
import { LinkButton } from "@/components/link-button";
import { PortalCatalog } from "@/components/portal-catalog";
import { PageTitle } from "@/components/shell";
import { TicketList } from "@/components/ticket-list";
import { requireViewer } from "@/server/page-auth";

/** SCR-02 고객 포털 홈과 SCR-03 내 티켓. 고객사 관리자는 고객사 전체로 바꿔 볼 수 있다. */
export default async function PortalTickets() {
  const viewer = await requireViewer();
  const scopes =
    viewer.role === "customer_admin"
      ? [
          { value: "mine", label: "내가 참여한 티켓" },
          { value: "company", label: "우리 회사 전체" },
        ]
      : undefined;
  return (
    <>
      <PageTitle title="고객 지원" description="필요한 도움을 고르거나, 접수한 요청의 진행 상황을 확인하세요." />
      <PortalCatalog />
      <div id="my-tickets" className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">내 티켓</h2>
        <Link className="cds--link mr-auto text-sm" href="/portal/reports">월간 투입 내역</Link>
        <LinkButton size="md" href="/portal/tickets/new">
          요청 등록
        </LinkButton>
      </div>
      <TicketList scope="mine" basePath="/portal/tickets" scopes={scopes} />
    </>
  );
}
