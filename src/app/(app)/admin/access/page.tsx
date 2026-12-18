import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { AccessSettings } from "./access-settings";

export default async function AccessPage() {
  const viewer = await requireViewer(["admin"]);
  return (
    <>
      <PageTitle title="사용자·권한" description="계정 역할, 프로젝트 구성원, 고객사별 문의 접수 프로젝트를 설정합니다." />
      <AccessSettings viewerEmail={viewer.email} />
    </>
  );
}
