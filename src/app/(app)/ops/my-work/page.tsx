import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { MyWork } from "./my-work";

/** 내 업무(화면 설계 22장) */
export default async function MyWorkPage() {
  await requireViewer(["admin", "agent"]);
  return (
    <>
      <PageTitle title="내 업무" description="내 프로젝트에서 나에게 배정된 Jira·GitHub 이슈를 가져오고, 맡은 작업을 처리합니다." />
      <MyWork />
    </>
  );
}
