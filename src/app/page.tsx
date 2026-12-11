import { redirect } from "next/navigation";
import { currentActor, homeFor } from "@/server/page-auth";

export default async function Home() {
  const actor = await currentActor();
  redirect(actor ? homeFor(actor.role) : "/login");
}
