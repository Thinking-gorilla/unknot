import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { Knowledge } from "./knowledge";

/** SCR-43 FAQ·지식 관리 */
export default async function KnowledgePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const viewer = await requireViewer(["admin", "agent"]);
  const { article } = await searchParams;
  return (
    <>
      <PageTitle title="FAQ·지식 문서" description="반복 문의는 공개 FAQ로, 운영 절차는 내부 문서로 관리합니다. 공개 FAQ는 관리자가 승인·게시해야 고객 포털에 보입니다." />
      <Knowledge isAdmin={viewer.role === "admin"} initialArticle={typeof article === "string" ? article : undefined} />
    </>
  );
}
