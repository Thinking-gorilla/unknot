import { redirect } from "next/navigation";
import { PortalTicketDetail } from "@/components/portal-ticket-detail";
import { requireViewer } from "@/server/page-auth";

/** SCR-06 고객용 티켓 상세. 관리자·담당자는 같은 티켓을 담당자 화면으로 연다. */
export default async function PortalTicket({ params }: { params: Promise<{ ticketId: string }> }) {
  const viewer = await requireViewer();
  const { ticketId } = await params;
  if (viewer.role === "admin" || viewer.role === "agent") redirect(`/ops/tickets/${encodeURIComponent(ticketId)}`);
  return <PortalTicketDetail ticketId={ticketId} />;
}
