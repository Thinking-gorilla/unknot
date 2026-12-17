import { PublicForm } from "./public-form";

/** SCR-05 공개 요청 접수. 로그인 없이 연다. */
export default async function RequestPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return (
    <main className="min-h-dvh bg-app-surface-muted px-4 py-12">
      <div className="mx-auto w-full max-w-2xl bg-app-surface p-8">
        <PublicForm slug={slug} />
      </div>
    </main>
  );
}
