import { requireViewer } from "@/server/page-auth";
import { Project } from "./project";

/** SCR-22·23 프로젝트 개요와 작업 */
export default async function ProjectPage({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const viewer = await requireViewer(["admin", "agent"]);
  const { projectId } = await params;
  const { task, open } = await searchParams;
  return <Project projectId={projectId} isAdmin={viewer.role === "admin"} initialTask={typeof task === "string" ? task : undefined} openAgent={open === "agent"} />;
}
