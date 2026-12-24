import { cookies } from "next/headers";
import { Shell } from "@/components/shell";
import { getApp } from "@/server/app";
import { isStaff } from "@/server/auth/actor";
import { requireActor } from "@/server/page-auth";
import { listActiveProjectLinks } from "@/server/services/projects";

/** 로그인한 화면의 입구. 세션이 없으면 로그인으로 보낸다. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const actor = await requireActor();
  const [cookieStore, projectLinks] = await Promise.all([
    cookies(),
    isStaff(actor.role) ? listActiveProjectLinks(getApp(), actor, actor.viewMode === "personal") : [],
  ]);
  const { userPublicId: id, name, role, organizationName, viewMode } = actor;
  const initialSidebarExpanded = cookieStore.get("unknot_sidebar")?.value !== "false";
  const initialProjectsExpanded = cookieStore.get("unknot_projects_expanded")?.value !== "false";
  return (
    <Shell viewer={{ id, name, role, organizationName, viewMode }} initialSidebarExpanded={initialSidebarExpanded}
      initialProjectsExpanded={initialProjectsExpanded} projectLinks={projectLinks}>
      {children}
    </Shell>
  );
}
