import { HomeStatus } from "./home-status";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-4 px-6">
      <h1 className="text-2xl font-semibold">unknot</h1>
      <HomeStatus />
    </main>
  );
}
