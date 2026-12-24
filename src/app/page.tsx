import { redirect } from "next/navigation";
import { homeOf } from "@/lib/view-mode";
import { currentActor } from "@/server/page-auth";

export default async function Home() {
  const actor = await currentActor();
  redirect(actor ? homeOf(actor) : "/login");
}
