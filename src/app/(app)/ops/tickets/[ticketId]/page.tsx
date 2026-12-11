import { OpsTicketDetail } from "@/components/ops-ticket-detail";
import { requireViewer } from "@/server/page-auth";

/** SCR-12 담당자 티켓 상세 */
export default async function OpsTicket({ params }: { params: Promise<{ ticketId: string }> }) {
  await requireViewer(["admin", "agent"]);
  const { ticketId } = await params;
  return <OpsTicketDetail ticketId={ticketId} />;
}
