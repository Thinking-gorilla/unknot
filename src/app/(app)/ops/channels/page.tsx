import { requireViewer } from "@/server/page-auth";
import { WorkChannels } from "./work-channels";

export default async function ChannelsPage({ searchParams }: { searchParams: Promise<{ unread?: string }> }) {
  await requireViewer(["admin", "agent"]);
  const { unread } = await searchParams;
  return <WorkChannels key={unread} startUnread={unread === "true"} />;
}
