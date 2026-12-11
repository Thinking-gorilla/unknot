import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { Operations } from "./operations";

/** 운영 점검: 워커, 메일·이관·웹훅 실패, AI 추천 실패, GitHub 권한 문제(API 명세 16.2) */
export default async function OperationsPage() {
  await requireViewer(["admin"]);
  return (
    <>
      <PageTitle title="운영 점검" description="워커와 외부 연동이 제대로 도는지, 사람이 손봐야 할 실패가 있는지 봅니다." />
      <Operations />
    </>
  );
}
