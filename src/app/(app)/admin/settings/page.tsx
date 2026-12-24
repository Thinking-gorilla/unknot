import { redirect } from "next/navigation";
import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { Settings } from "./settings";

/** SCR-31 운영 설정 (계정·고객사·접수 창구·팀·기본 배정·연동 토큰·GitHub·조직) */
export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireViewer(["admin"]);
  // GitHub 설치 복귀(API 명세 14.2): ?tab=services&github=connected|failed&reason=…
  const query = await searchParams;
  if (query.tab === "users") redirect("/admin/access");
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
  const github = one(query.github);
  return (
    <>
      <PageTitle title="운영 설정" description="고객사, 접수 창구, 팀과 기본 배정, 외부 연동을 관리합니다. 바꾼 내용은 변경 이력에 남습니다." />
      <Settings tab={one(query.tab)} githubReturn={github === "connected" || github === "failed" ? { result: github, reason: one(query.reason) } : undefined} />
    </>
  );
}
