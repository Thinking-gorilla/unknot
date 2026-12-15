"use client";

import {
  Activity, AddAlt, Application, Chat, ChartLine, Close, Dashboard, Document,
  Email, Help, Logout, Notification, Settings,
  TextAlignLeft, Ticket, Time, UserAvatar, WarningAlt,
} from "@carbon/icons-react";
import {
  Header, HeaderGlobalAction, HeaderGlobalBar, HeaderMenu, HeaderMenuButton,
  HeaderMenuItem, HeaderName, HeaderNavigation, SkipToContent,
} from "@carbon/react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { NotificationBell } from "@/components/notification-bell";
import { api, ROLE_NAMES } from "@/lib/api";
import { reloadTo } from "@/lib/navigate";

export type ShellViewer = { name: string; role: string; organizationName: string };

const STAFF = ["admin", "agent"];
const REQUESTERS = ["member", "customer", "customer_admin"];
const EVERYONE = [...STAFF, ...REQUESTERS];
const ADMIN = ["admin"];
const DESKTOP_MENU = "(min-width: 68rem)";

type NavItem = { href: string; label: string; icon: typeof Dashboard; roles: string[]; showInHeader?: boolean };
type NavGroup = { id: string; label: string; items: NavItem[] };

const NAV: NavGroup[] = [
  {
    id: "operations", label: "운영", items: [
      { href: "/ops/dashboard", label: "운영 현황", icon: Dashboard, roles: STAFF },
      { href: "/ops/tickets", label: "티켓", icon: Ticket, roles: STAFF, showInHeader: true },
      { href: "/ops/problems", label: "문제 관리", icon: WarningAlt, roles: STAFF },
      { href: "/ops/reports", label: "리포트", icon: ChartLine, roles: STAFF },
    ],
  },
  {
    id: "development", label: "개발·배포", items: [
      { href: "/ops/projects", label: "프로젝트", icon: Application, roles: STAFF, showInHeader: true },
    ],
  },
  {
    id: "collaboration", label: "협업", items: [
      { href: "/ops/dm", label: "DM", icon: Chat, roles: STAFF, showInHeader: true },
      { href: "/ops/channels", label: "알림 채널", icon: Notification, roles: STAFF, showInHeader: true },
    ],
  },
  {
    id: "resources", label: "지원 자료", items: [
      { href: "/ops/knowledge", label: "지식 문서", icon: Document, roles: STAFF },
      { href: "/ops/reply-templates", label: "답변 템플릿", icon: TextAlignLeft, roles: STAFF },
    ],
  },
  {
    id: "requests", label: "내 요청", items: [
      { href: "/portal/tickets", label: "내 티켓", icon: Ticket, roles: EVERYONE },
      { href: "/portal/tickets/new", label: "요청 등록", icon: AddAlt, roles: EVERYONE },
      { href: "/portal/faq", label: "자주 묻는 질문", icon: Help, roles: REQUESTERS },
    ],
  },
  {
    id: "admin", label: "관리", items: [
      { href: "/admin/settings", label: "운영 설정", icon: Settings, roles: ADMIN },
      { href: "/admin/operations", label: "운영 점검", icon: Activity, roles: ADMIN },
      { href: "/admin/email-deliveries", label: "수신 기록", icon: Email, roles: ADMIN },
      { href: "/admin/audit", label: "변경 이력", icon: Time, roles: ADMIN },
    ],
  },
];

/** 사용 안내서 첫 화면. 정적 파일이라 로그인 없이도 열린다. */
export const MANUAL_HREF = "/manual/index.html";

function DesktopNavigation({ groups, current, staff }: { groups: NavGroup[]; current?: string; staff: boolean }) {
  const directLinks = groups.flatMap(({ items }) => items.filter((item) => !staff || item.showInHeader));
  return (
    <HeaderNavigation className="app-header-nav hidden shrink-0 whitespace-nowrap min-[68rem]:block" aria-label="주 메뉴">
      {directLinks.map(({ href, label }) => (
        <HeaderMenuItem key={href} as={Link} href={href} isActive={href === current}>{label}</HeaderMenuItem>
      ))}
      {staff && groups.map(({ id, label, items }) => {
        const submenu = items.filter((item) => !item.showInHeader);
        if (!submenu.length) return null;
        return (
          <HeaderMenu key={id} aria-label={label} menuLinkName={label} isActive={submenu.some(({ href }) => href === current)}>
            {submenu.map((item) => (
              <HeaderMenuItem key={item.href} as={Link} href={item.href} isActive={item.href === current}>{item.label}</HeaderMenuItem>
            ))}
          </HeaderMenu>
        );
      })}
    </HeaderNavigation>
  );
}

function MobileNavigation({ groups, current, onNavigate }: {
  groups: NavGroup[];
  current?: string;
  onNavigate: () => void;
}) {
  return (
    <nav aria-label="주 메뉴" className="app-sidebar-nav min-h-0 flex-1 overflow-y-auto px-2 pb-4">
      {groups.map((group) => (
        <section key={group.id} aria-labelledby={`app-mobile-nav-${group.id}`} className="app-sidebar-group">
          <h2 id={`app-mobile-nav-${group.id}`} className="px-2 py-1.5 text-xs font-semibold text-[#525252]">
            {group.label}
          </h2>
          <ul className="grid gap-0.5">
            {group.items.map(({ href, icon: Icon, label }) => (
              <li key={href} className="min-w-0">
                <Link
                  href={href}
                  aria-current={href === current ? "page" : undefined}
                  className="app-sidebar-link flex min-h-10 min-w-0 items-center gap-2.5 rounded-md px-2 text-sm"
                  onClick={onNavigate}
                >
                  <Icon size={18} aria-hidden className="shrink-0" />
                  <span className="min-w-0">{label}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}

/** 로그인한 화면의 공통 틀. 넓은 화면은 상단 메뉴, 좁은 화면은 서랍을 쓴다. */
export function Shell({ viewer, children }: { viewer: ShellViewer; children: ReactNode }) {
  const pathname = usePathname();
  const groups = NAV.map((group) => ({ ...group, items: group.items.filter((item) => item.roles.includes(viewer.role)) }))
    .filter((group) => group.items.length > 0);
  const current = groups.flatMap((group) => group.items)
    .filter((item) => pathname === item.href || pathname.startsWith(`${item.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const staff = STAFF.includes(viewer.role);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const mobileDrawer = useRef<HTMLDialogElement>(null);
  const viewerLabel = `${viewer.name} · ${ROLE_NAMES[viewer.role]}`;

  useEffect(() => {
    mobileDrawer.current?.close();
  }, [pathname]);

  useEffect(() => {
    const desktop = window.matchMedia(DESKTOP_MENU);
    const closeOnDesktop = () => { if (desktop.matches) mobileDrawer.current?.close(); };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  function openDrawer() {
    const dialog = mobileDrawer.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    setDrawerOpen(true);
  }

  async function logout() {
    await api("POST", "/auth/logout", { redirectOnAuth: false }).catch(() => undefined);
    reloadTo("/login");
  }

  return (
    <>
      <Header aria-label="unknot">
        <SkipToContent href="#main" />
        <div className="relative mx-auto flex h-full w-full max-w-7xl items-center md:px-4">
          <HeaderMenuButton
            className="app-header-toggle shrink-0 min-[68rem]:hidden"
            isCollapsible
            aria-label="메뉴 열기"
            aria-controls="app-mobile-menu"
            aria-expanded={drawerOpen}
            onClick={openDrawer}
          />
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
          <DesktopNavigation groups={groups} current={current} staff={staff} />
          <HeaderGlobalBar className="app-header-actions min-w-0">
            <span className="hidden min-w-0 max-w-40 self-center truncate px-2 text-sm text-[#525252] min-[80rem]:block" title={viewerLabel}>
              {viewerLabel}
            </span>
            <HeaderGlobalAction aria-label="사용 안내서" onClick={() => window.open(MANUAL_HREF, "_blank", "noopener")}>
              <Help size={20} />
            </HeaderGlobalAction>
            <NotificationBell staff={staff} />
            <HeaderGlobalAction aria-label="내 계정" onClick={() => reloadTo("/account")}>
              <UserAvatar size={20} />
            </HeaderGlobalAction>
            <HeaderGlobalAction aria-label="로그아웃" tooltipAlignment="end" onClick={logout}>
              <Logout size={20} />
            </HeaderGlobalAction>
          </HeaderGlobalBar>
        </div>
      </Header>

      <main id="main" className="mx-auto w-full min-w-0 max-w-7xl px-4 pb-16 pt-20 md:px-8">
        {children}
      </main>

      <dialog
        ref={mobileDrawer}
        id="app-mobile-menu"
        aria-labelledby="app-mobile-menu-title"
        className="app-sidebar-dialog border-r min-[68rem]:hidden"
        onClose={() => setDrawerOpen(false)}
        onClick={(event) => { if (event.target === event.currentTarget) mobileDrawer.current?.close(); }}
      >
        <div className="flex h-full flex-col">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#e0e0e0] px-3 py-2">
            <h2 id="app-mobile-menu-title" className="text-sm font-semibold">메뉴</h2>
            <button
              type="button"
              className="app-sidebar-button grid size-11 shrink-0 place-items-center rounded-md"
              aria-label="메뉴 닫기"
              onClick={() => mobileDrawer.current?.close()}
            >
              <Close size={20} aria-hidden />
            </button>
          </div>
          <MobileNavigation groups={groups} current={current} onNavigate={() => mobileDrawer.current?.close()} />
        </div>
      </dialog>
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
