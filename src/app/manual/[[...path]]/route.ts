import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { getApp } from "@/server/app";
import { isStaff, resolveSession, type Actor } from "@/server/auth/actor";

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

type Audience = "all" | "staff" | "admin";
const RANK: Record<Audience, number> = { all: 0, staff: 1, admin: 2 };
/** 담당자용·관리자용 구간 표시. */
const marked = () => /<!-- manual:(staff|admin) -->([\s\S]*?)<!-- \/manual -->/g;
const mayRead = (actor: Actor, audience: Audience) => (audience === "admin" ? actor.role === "admin" : audience === "staff" ? isStaff(actor.role) : true);

/** 화면을 독자별 조각으로 나눈다. 표시(manual:staff·admin) 안쪽은 그 독자, 나머지는 모두. */
function segments(html: string): [Audience, string][] {
  const out: [Audience, string][] = [];
  const rest = html.replace(marked(), (_marker, audience: Audience, section: string) => {
    out.push([audience, section]);
    return "";
  });
  return [...out, ["all", rest]];
}

/** 내보낼 화면: 내 역할이 볼 수 없는 구간을 지운다. */
const visibleTo = (html: string, actor: Actor) =>
  html.replace(marked(), (_marker, audience: Audience, section: string) => (mayRead(actor, audience) ? section : ""));

/** 조각 안의 상대 주소를 안내서 폴더 기준 경로로 바꾼다. */
const targets = (fromDir: string, html: string, pattern: RegExp) =>
  [...html.matchAll(pattern)].map(([, ref]) => path.posix.normalize(path.posix.join(fromDir, ref)));

/**
 * 화면과 그림의 독자를 센다. 목차의 링크를 가리는 것만으로는 주소를 아는 사람이 담당자·관리자 장과 그 화면 캡처를
 * 그대로 받으므로, 파일을 내보낼 때도 같은 기준으로 가린다.
 * - 화면: 첫 화면(index.html)의 목차가 그 화면의 링크를 보여 주는 독자. 여러 곳에 있으면 가장 넓은 독자, 목차에 없으면 모두.
 * - 그림: 그 그림을 싣는 화면과 구간의 독자. 여러 화면에 실렸으면 가장 넓은 독자.
 */
async function scanAudiences() {
  const found = new Map<string, Audience>();
  const note = (key: string, audience: Audience) => {
    const before = found.get(key);
    if (!before || RANK[audience] < RANK[before]) found.set(key, audience);
  };
  for (const [audience, part] of segments(await readFile(path.join(ROOT, "index.html"), "utf8"))) {
    for (const page of targets("", part, /href="([^"#?:]+\.html)(?:[#?][^"]*)?"/g)) note(page, audience);
  }
  for (const name of await readdir(ROOT, { recursive: true })) {
    const page = name.split(path.sep).join("/");
    if (!page.endsWith(".html") || page.split("/").some((part) => part.startsWith("_") || part.startsWith("."))) continue;
    const pageAudience = found.get(page) ?? "all";
    for (const [audience, part] of segments(await readFile(path.join(ROOT, name), "utf8"))) {
      const narrower = RANK[audience] > RANK[pageAudience] ? audience : pageAudience;
      for (const image of targets(path.posix.dirname(page), part, /(?:src|href)="([^"#?:]+\.(?:jpg|png|svg))"/g)) note(image, narrower);
    }
  }
  return found;
}

let scanned: Promise<Map<string, Audience>> | null = null;
/** 운영에서는 한 번만 센다. 개발에서는 안내서를 고치는 중일 수 있어 매번 다시 센다. */
const audiences = () =>
  process.env.NODE_ENV === "production"
    ? (scanned ??= scanAudiences().catch((error: unknown) => {
        scanned = null;
        throw error;
      }))
    : scanAudiences();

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
  const html = type.startsWith("text/html");
  const image = parts[0] === "images";
  if (html || image) {
    // 내 역할이 볼 화면과 그 화면의 그림만 준다. 어느 화면에도 실리지 않은 그림은 관리자만 받는다.
    const audience = (await audiences()).get(parts.join("/")) ?? (image ? "admin" : "all");
    if (!mayRead(actor, audience)) return notFound();
  }
  let body: Buffer;
  try {
    body = await readFile(file);
  } catch {
    return notFound();
  }
  const content = html ? visibleTo(body.toString("utf8"), actor) : new Uint8Array(body);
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
