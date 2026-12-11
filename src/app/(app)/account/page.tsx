import { PageTitle } from "@/components/shell";
import { requireViewer } from "@/server/page-auth";
import { Account } from "./account";

/** SCR-45 본인 계정 */
export default async function AccountPage() {
  const viewer = await requireViewer();
  return (
    <div className="max-w-3xl">
      <PageTitle title="내 계정" description={`${viewer.email} · ${viewer.organizationName}`} />
      <Account role={viewer.role} />
    </div>
  );
}
