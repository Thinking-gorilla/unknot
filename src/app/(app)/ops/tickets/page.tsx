import { SkeletonText } from "@carbon/react";
import { Suspense } from "react";
import { OpsTicketList } from "@/components/ops-ticket-list";
import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";

/** SCR-11 담당자 티켓 목록. 거르기는 주소에 남아 운영 현황의 숫자에서 바로 열 수 있다. */
export default async function OpsTickets() {
  await requireViewer(["admin", "agent"]);
  return (
    <>
      <PageTitle title="티켓" description="내 조회 범위에 접수된 요청입니다. 포털, 공개 양식, 위젯, API 접수가 모두 여기에 모입니다." />
      <Suspense fallback={<SkeletonText paragraph lineCount={6} />}>
        <OpsTicketList />
      </Suspense>
    </>
  );
}
