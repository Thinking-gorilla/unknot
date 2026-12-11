import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { NewTicket } from "./new-ticket";

/** SCR-04 요청 등록. 포털 홈 진입점이 ?type=&subtype=으로 유형을 골라 연다. */
export default async function NewTicketPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireViewer();
  const { type, subtype } = await searchParams;
  return (
    <div className="max-w-2xl">
      <PageTitle title="요청 등록" description="접수하면 번호가 발급되고, 내 티켓에서 진행 상황을 볼 수 있습니다." />
      <NewTicket initialType={typeof type === "string" ? type : undefined} initialSubtype={typeof subtype === "string" ? subtype : undefined} />
    </div>
  );
}
