import { requireViewer } from "@/server/page-auth";
import { RepositoryPage } from "./repository";

/** SCR-48 저장소 화면 */
export default async function Page({ params, searchParams }: {
  params: Promise<{ projectId: string; repositoryId: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  await requireViewer(["admin", "agent"]);
  const { projectId, repositoryId } = await params;
  const { tab } = await searchParams;
  return <RepositoryPage projectId={projectId} repositoryId={repositoryId} initialTab={tab === "releases" || tab === "deployments" ? tab : undefined} />;
}
