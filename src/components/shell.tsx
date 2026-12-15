"use client";

import { Help, Logout, UserAvatar } from "@carbon/icons-react";
import {
  Header,
  HeaderGlobalAction,
  HeaderGlobalBar,
  HeaderMenu,
  HeaderMenuButton,
  HeaderMenuItem,
  HeaderName,
  HeaderNavigation,
  SideNav,
  SideNavItems,
  SideNavLink,
  SideNavMenu,
  SideNavMenuItem,
  SkipToContent,
} from "@carbon/react";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { NotificationBell } from "@/components/notification-bell";
import { api, ROLE_NAMES } from "@/lib/api";
import { reloadTo } from "@/lib/navigate";

export type ShellViewer = { name: string; role: string; organizationName: string };

const STAFF = ["admin", "agent"];
const EVERYONE = ["admin", "agent", "member", "customer", "customer_admin"];

/** group 이 있으면 위쪽 메뉴에서 그 이름의 펼침 메뉴로 묶는다. 직원 메뉴가 한 줄에 넘치지 않게 한다. */
const NAV: { href: string; label: string; roles: string[]; group?: { label: string; roles: string[] } }[] = [
  { href: "/ops/dashboard", label: "운영 현황", roles: STAFF },
  { href: "/ops/reports", label: "리포트", roles: STAFF },
  { href: "/ops/tickets", label: "티켓", roles: STAFF },
  { href: "/ops/projects", label: "프로젝트", roles: STAFF },
  { href: "/ops/problems", label: "문제 관리", roles: STAFF },
  { href: "/ops/knowledge", label: "지식 문서", roles: STAFF },
  { href: "/ops/reply-templates", label: "답변 템플릿", roles: STAFF },
  { href: "/portal/tickets", label: "내 티켓", roles: EVERYONE, group: { label: "내 요청", roles: STAFF } },
  { href: "/portal/tickets/new", label: "요청 등록", roles: EVERYONE, group: { label: "내 요청", roles: STAFF } },
  { href: "/portal/faq", label: "자주 묻는 질문", roles: ["member", "customer", "customer_admin"] },
  { href: "/admin/settings", label: "운영 설정", roles: ["admin"], group: { label: "관리", roles: ["admin"] } },
  { href: "/admin/operations", label: "운영 점검", roles: ["admin"], group: { label: "관리", roles: ["admin"] } },
  { href: "/admin/email-deliveries", label: "수신 기록", roles: ["admin"], group: { label: "관리", roles: ["admin"] } },
  { href: "/admin/audit", label: "변경 이력", roles: ["admin"], group: { label: "관리", roles: ["admin"] } },
];

type NavEntry = { kind: "item"; href: string; label: string } | { kind: "group"; label: string; items: { href: string; label: string }[] };

/** 역할에 맞는 메뉴를 순서대로 고르고, 묶음은 처음 나온 자리에 한 번만 둔다. */
function entriesFor(role: string): NavEntry[] {
  const out: NavEntry[] = [];
  for (const item of NAV.filter((i) => i.roles.includes(role))) {
    const group = item.group && item.group.roles.includes(role) ? item.group.label : null;
    if (!group) {
      out.push({ kind: "item", href: item.href, label: item.label });
      continue;
    }
    const existing = out.find((e): e is Extract<NavEntry, { kind: "group" }> => e.kind === "group" && e.label === group);
    if (existing) existing.items.push({ href: item.href, label: item.label });
    else out.push({ kind: "group", label: group, items: [{ href: item.href, label: item.label }] });
  }
  return out;
}

/** 사용 안내서 첫 화면. 정적 파일이라 로그인 없이도 열린다. */
export const MANUAL_HREF = "/manual/index.html";

/** 로그인한 화면의 공통 틀: 위쪽 메뉴와 본문. */
export function Shell({ viewer, children }: { viewer: ShellViewer; children: ReactNode }) {
  const pathname = usePathname();
  const items = NAV.filter((item) => item.roles.includes(viewer.role));
  const entries = entriesFor(viewer.role);
  // 가장 길게 맞는 메뉴 하나만 현재 위치로 표시한다.
  const current = items.filter((item) => pathname === item.href || pathname.startsWith(`${item.href}/`)).sort((a, b) => b.href.length - a.href.length)[0];
  // 좁은 화면(1056px 미만)에서는 위쪽 메뉴가 숨으므로 왼쪽 서랍 메뉴로 연다.
  // 연 화면의 경로를 기억해 두어, 다른 화면으로 옮기면 저절로 닫힌다.
  const [drawerPath, setDrawerPath] = useState<string | null>(null);
  const drawer = drawerPath === pathname;
  const setDrawer = (open: boolean | ((v: boolean) => boolean)) => setDrawerPath((typeof open === "function" ? open(drawer) : open) ? pathname : null);
  async function logout() {
    await api("POST", "/auth/logout", { redirectOnAuth: false }).catch(() => undefined);
    reloadTo("/login");
  }
  return (
    <>
      <Header aria-label="unknot">
        <SkipToContent href="#main" />
        {/* 헤더 안쪽을 본문과 같은 폭(max-w-7xl)과 좌우 여백으로 맞춘다. 아래 경계선은 화면 끝까지 둔다. */}
        <div className="relative mx-auto flex h-full w-full max-w-7xl items-center md:px-4">
          <HeaderMenuButton aria-label={drawer ? "메뉴 닫기" : "메뉴 열기"} aria-expanded={drawer} isActive={drawer} onClick={() => setDrawer((v) => !v)} />
          <HeaderName href="/" prefix="" className="shrink-0 px-1.5 min-[360px]:px-2 sm:px-4">
            <Image
              src="/unknot-logo.png"
              alt="unknot 홈"
              width={108}
              height={36}
              sizes="(max-width: 359px) 64px, (max-width: 639px) 84px, 108px"
              className="block h-auto w-16 min-[360px]:w-[84px] sm:w-[108px]"
              loading="eager"
            />
          </HeaderName>
          <HeaderNavigation aria-label="주 메뉴">
            {entries.map((entry) =>
              entry.kind === "item" ? (
                <HeaderMenuItem key={entry.href} href={entry.href} isActive={current?.href === entry.href}>
                  {entry.label}
                </HeaderMenuItem>
              ) : (
                <HeaderMenu key={entry.label} aria-label={entry.label} menuLinkName={entry.label} isActive={entry.items.some((i) => i.href === current?.href)}>
                  {entry.items.map((item) => (
                    <HeaderMenuItem key={item.href} href={item.href} isActive={current?.href === item.href}>
                      {item.label}
                    </HeaderMenuItem>
                  ))}
                </HeaderMenu>
              ),
            )}
          </HeaderNavigation>
          <HeaderGlobalBar>
            <span className="hidden self-center px-4 text-sm text-[#525252] md:inline">
              {viewer.name} · {ROLE_NAMES[viewer.role]}
            </span>
            {/* 사용 안내서(docs/사용자매뉴얼 → public/manual)는 화면을 보며 따라 하도록 새 탭에서 연다. */}
            <HeaderGlobalAction aria-label="사용 안내서" onClick={() => window.open(MANUAL_HREF, "_blank", "noopener")}>
              <Help size={20} />
            </HeaderGlobalAction>
            <NotificationBell staff={viewer.role === "admin" || viewer.role === "agent"} />
            <HeaderGlobalAction aria-label="내 계정" onClick={() => reloadTo("/account")}>
              <UserAvatar size={20} />
            </HeaderGlobalAction>
            <HeaderGlobalAction aria-label="로그아웃" tooltipAlignment="end" onClick={logout}>
              <Logout size={20} />
            </HeaderGlobalAction>
          </HeaderGlobalBar>
        </div>
        <SideNav aria-label="주 메뉴" expanded={drawer} isPersistent={false} onOverlayClick={() => setDrawer(false)} onSideNavBlur={() => setDrawer(false)}>
          <SideNavItems>
            {entries.map((entry) =>
              entry.kind === "item" ? (
                <SideNavLink key={entry.href} href={entry.href} isActive={current?.href === entry.href}>
                  {entry.label}
                </SideNavLink>
              ) : (
                <SideNavMenu key={entry.label} title={entry.label} isActive={entry.items.some((i) => i.href === current?.href)} defaultExpanded>
                  {entry.items.map((item) => (
                    <SideNavMenuItem key={item.href} href={item.href} isActive={current?.href === item.href}>
                      {item.label}
                    </SideNavMenuItem>
                  ))}
                </SideNavMenu>
              ),
            )}
          </SideNavItems>
        </SideNav>
      </Header>
      <main id="main" className="mx-auto w-full max-w-7xl px-4 pb-16 pt-20 md:px-8">
        {children}
      </main>
    </>
  );
}

export function PageTitle({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold">{title}</h1>
        {description ? <p className="mt-1 text-sm text-[#525252]">{description}</p> : null}
      </div>
      {actions}
    </div>
  );
}
