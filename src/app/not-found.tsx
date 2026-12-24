import Link from "next/link";

/** 없는 주소. 로그인 여부와 상관없이 같은 안내를 보여 주고 처음 화면(역할에 맞는 홈 또는 로그인)으로 보낸다. */
export default function NotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-app-surface-muted px-4 py-12">
      <div className="w-full max-w-md bg-app-surface p-8">
        <h1 className="text-2xl font-semibold">페이지를 찾을 수 없습니다.</h1>
        <p className="mt-3 text-sm text-(--cds-text-secondary)">주소가 바뀌었거나 없는 화면입니다. 주소를 다시 확인해 주세요.</p>
        <Link className="cds--link mt-6 inline-block" href="/">
          처음 화면으로
        </Link>
      </div>
    </main>
  );
}
