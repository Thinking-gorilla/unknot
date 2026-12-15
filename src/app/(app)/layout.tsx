import { cookies } from "next/headers";
import { Shell } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";

/** 로그인한 화면의 입구. 세션이 없으면 로그인으로 보낸다. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const viewer = await requireViewer();
  const initialSidebarExpanded = (await cookies()).get("unknot_sidebar")?.value !== "false";
  return (
    <Shell viewer={viewer} initialSidebarExpanded={initialSidebarExpanded}>
      {children}
    </Shell>
  );
}
