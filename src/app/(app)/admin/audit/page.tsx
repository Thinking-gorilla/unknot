import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { AuditLog } from "./audit-log";

/** SCR-46 변경 이력 */
export default async function AuditPage() {
  await requireViewer(["admin"]);
  return (
    <>
      <PageTitle title="변경 이력" description="누가 언제 무엇을 바꿨는지 봅니다. 이력은 고치거나 지울 수 없습니다." />
      <AuditLog />
    </>
  );
}
