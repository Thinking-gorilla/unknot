import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { Problems } from "./problems";

/** SCR-41 문제 목록 */
export default async function ProblemsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireViewer(["admin", "agent"]);
  const query = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
  return (
    <>
      <PageTitle title="문제 관리" description="반복되는 장애를 문제로 묶어 원인을 조사하고, 연결 티켓과 재발 방지 작업을 함께 봅니다." />
      <Problems initial={{ q: one(query.q), status: one(query.status), ownerId: one(query.ownerId), service: one(query.service) }} />
    </>
  );
}
