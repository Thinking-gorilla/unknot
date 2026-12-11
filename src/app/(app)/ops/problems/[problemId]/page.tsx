import { requireViewer } from "@/server/page-auth";
import { Problem } from "./problem";

/** SCR-42 문제 상세 */
export default async function ProblemPage({ params }: { params: Promise<{ problemId: string }> }) {
  await requireViewer(["admin", "agent"]);
  const { problemId } = await params;
  return <Problem problemId={problemId} />;
}
