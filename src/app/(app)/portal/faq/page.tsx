import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { FaqList } from "./faq";

/** 고객 포털 자주 묻는 질문(게시된 공개 FAQ, API 명세 20.5) */
export default async function FaqPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireViewer();
  const { q } = await searchParams;
  return (
    <>
      <PageTitle title="자주 묻는 질문" description="자주 접수되는 문의의 답입니다. 찾는 답이 없으면 요청을 등록해 주세요." />
      <FaqList initialQuery={typeof q === "string" ? q : ""} />
    </>
  );
}
