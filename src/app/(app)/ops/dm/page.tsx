import { requireViewer } from "@/server/page-auth";
import { DirectInbox } from "./direct-inbox";

export default async function DirectMessagesPage({ searchParams }: { searchParams: Promise<{ conversation?: string | string[] }> }) {
  await requireViewer(["admin", "agent"]);
  const { conversation } = await searchParams;
  return <DirectInbox selected={typeof conversation === "string" ? conversation : undefined} />;
}
