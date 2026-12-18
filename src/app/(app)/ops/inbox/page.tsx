import { OpsIntakeInbox } from "@/components/ops-intake-inbox";
import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";

export default async function OpsInbox() {
  await requireViewer(["admin", "agent"]);
  return (
    <>
      <PageTitle title="접수함" description="요청 내용을 확인하고 우선순위와 담당자를 정합니다." />
      <OpsIntakeInbox />
    </>
  );
}
