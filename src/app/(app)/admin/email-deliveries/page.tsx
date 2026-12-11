import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { EmailDeliveries } from "./email-deliveries";

/** 수신 기록(SCR-33, API 명세 17.3): 받은 메일의 처리 결과와 보류 메일 재처리 */
export default async function EmailDeliveriesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireViewer(["admin"]);
  const query = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
  return (
    <>
      <PageTitle title="수신 기록" description="수신 메일함으로 들어온 메일이 티켓이 되었는지, 답변으로 붙었는지, 왜 보류되었는지 봅니다. 보류된 메일은 확인한 뒤 다시 처리합니다." />
      <EmailDeliveries initialStatus={one(query.status)} initialMailbox={one(query.mailbox)} initialOpen={one(query.open)} />
    </>
  );
}
