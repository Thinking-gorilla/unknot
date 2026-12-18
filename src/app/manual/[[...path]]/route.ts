import { readFile } from "node:fs/promises";
import path from "node:path";
import { getApp } from "@/server/app";
import { isStaff, resolveSession } from "@/server/auth/actor";

/**
 * 사용 안내서(docs/사용자매뉴얼)를 로그인한 사람에게만 내보낸다.
 * public/ 에 두면 누구나 열 수 있어서 이 라우트로 읽는다. 배포 묶음에는 next.config 의 outputFileTracingIncludes 로 들어간다.
 * 안내서는 같은 출처의 파일만 쓰므로 화면용 nonce CSP(src/proxy.ts) 대신 아래 CSP 를 붙인다.
 */
const ROOT = path.join(process.cwd(), "docs", "사용자매뉴얼");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const notFound = () => new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export async function GET(request: Request, { params }: { params: Promise<{ path?: string[] }> }) {
  const parts = (await params).path ?? [];
  const url = new URL(request.url);
  const actor = await resolveSession(getApp(), request.headers);
  if (!actor) {
    // 로그인한 뒤 보던 안내서 쪽으로 돌아온다.
    const login = new URL("/login", url);
    login.searchParams.set("next", url.pathname);
    return new Response(null, { status: 302, headers: { Location: `${login.pathname}${login.search}`, "Cache-Control": "no-store" } });
  }
  // /manual 과 /manual/ 은 첫 화면으로 보낸다. 상대 경로(assets/…)가 맞게 풀리도록 주소를 바꿔 준다.
  if (parts.length === 0) return new Response(null, { status: 302, headers: { Location: "/manual/index.html", "Cache-Control": "no-store" } });
  // 생성기(_src)와 설명서(README)는 내보내지 않는다. 숨김 파일과 상위 폴더 이동도 막는다.
  if (parts.some((p) => p === "" || p === "." || p === ".." || p.startsWith(".") || p.startsWith("_") || p.includes("/") || p.includes("\\"))) return notFound();
  const type = TYPES[path.extname(parts[parts.length - 1]).toLowerCase()];
  if (!type) return notFound();
  const file = path.join(ROOT, ...parts);
  if (!file.startsWith(ROOT + path.sep)) return notFound();
  let body: Buffer;
  try {
    body = await readFile(file);
  } catch {
    return notFound();
  }
  const html = type.startsWith("text/html");
  const content = html ? body.toString("utf8").replace(
    /<!-- manual:(staff|admin) -->([\s\S]*?)<!-- \/manual -->/g,
    (_marker, audience: string, section: string) =>
      (audience === "admin" ? actor.role === "admin" : isStaff(actor.role)) ? section : "",
  ) : new Uint8Array(body);
  return new Response(content, {
    headers: {
      "Content-Type": type,
      // 로그인한 사람만 보는 내용이라 공유 캐시에 두지 않는다. 화면은 매번 새로 받아 로그아웃 뒤에는 열리지 않게 한다.
      "Cache-Control": html ? "private, no-store" : "private, max-age=3600",
      "Content-Security-Policy": CSP,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
