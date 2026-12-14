import { requireViewer } from "@/server/page-auth";
import { RepositoryPage } from "./repository";

/** SCR-48 저장소 화면 */
export default async function Page({ params }: { params: Promise<{ projectId: string; repositoryId: string }> }) {
  await requireViewer(["admin", "agent"]);
  const { projectId, repositoryId } = await params;
  return <RepositoryPage projectId={projectId} repositoryId={repositoryId} />;
}
