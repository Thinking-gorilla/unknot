import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { ReplyTemplates } from "./reply-templates";

/** SCR-50 답변 템플릿(F-28) */
export default async function ReplyTemplatesPage() {
  await requireViewer(["admin", "agent"]);
  return (
    <>
      <PageTitle title="답변 템플릿" description="자주 쓰는 답변을 저장해 두고 티켓의 답변 작성 창에서 골라 넣습니다." />
      <ReplyTemplates />
    </>
  );
}
