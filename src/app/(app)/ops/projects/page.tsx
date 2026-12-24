import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { Projects } from "./projects";

/** SCR-21 프로젝트 목록 */
export default async function ProjectsPage() {
  const { viewMode } = await requireViewer(["admin", "agent"]);
  return (
    <>
      <PageTitle title={viewMode === "personal" ? "내 프로젝트" : "프로젝트"} description="프로젝트마다 진행 중인 주기의 단계와 작업, 연결된 티켓을 봅니다." />
      <Projects />
    </>
  );
}
