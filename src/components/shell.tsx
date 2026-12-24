"use client";

import {
  Activity, AddAlt, Application, Chat, ChartLine, ChevronDown, ChevronRight, Close, Dashboard, Document,
  Email, Help, Logout, Notification, Settings,
  TaskView, TextAlignLeft, Ticket, Time, UserAvatar, WarningAlt,
} from "@carbon/icons-react";
import {
  Breadcrumb, BreadcrumbItem, Header, HeaderGlobalAction, HeaderGlobalBar,
  HeaderMenuButton, HeaderName, SkipToContent,
} from "@carbon/react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { HeaderAppearance } from "@/components/appearance-settings";
import { NotificationBell } from "@/components/notification-bell";
import { ViewModeSwitch } from "@/components/view-mode-switch";
import { ViewerProvider } from "@/components/viewer";
import { api, ROLE_NAMES } from "@/lib/api";
import { reloadTo } from "@/lib/navigate";
import { PERSONAL_MENU, type ViewMode } from "@/lib/view-mode";

export type ShellViewer = { id: string; name: string; role: string; organizationName: string; viewMode: ViewMode };

const STAFF = ["admin", "agent"];
const REQUESTERS = ["member", "customer", "customer_admin"];
const EVERYONE = [...STAFF, ...REQUESTERS];
const ADMIN = ["admin"];
const DESKTOP_MENU = "(min-width: 66rem)";
const PROJECTS_PATH = "/ops/projects";

type NavItem = { href: string; label: string; icon: typeof Dashboard; roles: string[] };
type NavGroup = { id: string; label: string; items: NavItem[] };
type ProjectLink = { id: string; name: string };

const NAV: NavGroup[] = [
  {
    id: "operations", label: "운영", items: [
      { href: "/ops/dashboard", label: "운영 현황", icon: Dashboard, roles: STAFF },
      { href: "/ops/inbox", label: "접수함", icon: Email, roles: STAFF },
      { href: "/ops/tickets", label: "티켓", icon: Ticket, roles: STAFF },
      { href: "/ops/problems", label: "문제 관리", icon: WarningAlt, roles: STAFF },
      { href: "/ops/reports", label: "리포트", icon: ChartLine, roles: STAFF },
    ],
  },
  {
    id: "development", label: "개발·배포", items: [
      { href: "/ops/my-work", label: "내 업무", icon: TaskView, roles: STAFF },
      { href: PROJECTS_PATH, label: "프로젝트", icon: Application, roles: STAFF },
    ],
  },
  {
    id: "collaboration", label: "협업", items: [
      { href: "/ops/dm", label: "DM", icon: Chat, roles: STAFF },
      { href: "/ops/channels", label: "알림 채널", icon: Notification, roles: STAFF },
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
      { href: "/admin/access", label: "사용자·권한", icon: UserAvatar, roles: ADMIN },
      { href: "/admin/settings", label: "운영 설정", icon: Settings, roles: ADMIN },
      { href: "/admin/operations", label: "운영 점검", icon: Activity, roles: ADMIN },
      { href: "/admin/email-deliveries", label: "수신 기록", icon: Email, roles: ADMIN },
      { href: "/admin/audit", label: "변경 이력", icon: Time, roles: ADMIN },
    ],
  },
];

/** 사용 안내서 첫 화면. */
export const MANUAL_HREF = "/manual/index.html";

function Location({ group, item, pathname }: { group?: string; item?: NavItem; pathname: string }) {
  const label = item?.label ?? (pathname === "/account" ? "내 계정" : null);
  if (!label) return null;
  const parent = item && pathname !== item.href ? item.href : null;
  const detail = pathname.includes("/repositories/") ? "저장소 상세" : "상세";
  return (
    <Breadcrumb noTrailingSlash aria-label="현재 위치" className="app-location">
      {group && <BreadcrumbItem className="app-location-group">{group}</BreadcrumbItem>}
      {parent && <BreadcrumbItem><Link href={parent}>{label}</Link></BreadcrumbItem>}
      <BreadcrumbItem isCurrentPage aria-current="page">{parent ? detail : label}</BreadcrumbItem>
    </Breadcrumb>
  );
}

function AppNavigation({ groups, current, pathname, projectLinks, projectsExpanded, onToggleProjects, onNavigate, idPrefix, collapsed = false, viewMode }: {
  groups: NavGroup[];
  current?: string;
  pathname: string;
  projectLinks: ProjectLink[];
  projectsExpanded: boolean;
  onToggleProjects: () => void;
  onNavigate?: () => void;
  idPrefix: string;
  collapsed?: boolean;
  viewMode?: ViewMode;
}) {
  const showProjects = !collapsed && projectLinks.length > 0;
  const projectListId = `${idPrefix}-active-projects`;
  const currentProject = showProjects && projectsExpanded ? projectLinks.find(({ id }) => {
    const href = `${PROJECTS_PATH}/${id}`;
    return pathname === href || pathname.startsWith(`${href}/`);
  }) : undefined;

  return (
    <nav aria-label="주 메뉴" className="app-sidebar-nav">
      {viewMode && !collapsed ? <div className="px-4 pt-2 pb-3"><ViewModeSwitch mode={viewMode} /></div> : null}
      {groups.map((group) => (
        <section key={group.id} aria-labelledby={`${idPrefix}-${group.id}`} className="app-sidebar-group">
          <h2 id={`${idPrefix}-${group.id}`} className="app-sidebar-label">
            {group.label}
          </h2>
          <ul>
            {group.items.map(({ href, icon: Icon, label }) => (
              <li key={href} className="min-w-0">
                <div className="flex">
                  <Link
                    href={href}
                    aria-current={href === current && !(href === PROJECTS_PATH && currentProject) ? "page" : undefined}
                    title={collapsed ? label : undefined}
                    className="app-sidebar-link min-w-0 flex-1"
                    onClick={onNavigate}
                  >
                    <Icon size={16} aria-hidden className="shrink-0" />
                    <span>{label}</span>
                  </Link>
                  {href === PROJECTS_PATH && showProjects ? (
                    <button
                      type="button"
                      className="app-sidebar-button grid w-10 shrink-0 place-items-center"
                      aria-label={projectsExpanded ? "활성 프로젝트 접기" : "활성 프로젝트 펼치기"}
                      aria-expanded={projectsExpanded}
                      aria-controls={projectListId}
                      onClick={onToggleProjects}
                    >
                      {projectsExpanded ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
                    </button>
                  ) : null}
                </div>
                {href === PROJECTS_PATH && showProjects ? (
                  <ul id={projectListId} aria-label="활성 프로젝트" className="app-sidebar-projects" hidden={!projectsExpanded}>
                    {projectLinks.map(({ id, name }) => {
                      const projectHref = `${PROJECTS_PATH}/${id}`;
                      return (
                        <li key={id}>
                          <Link
                            href={projectHref}
                            prefetch={false}
                            aria-current={currentProject?.id === id ? (pathname === projectHref ? "page" : "location") : undefined}
                            title={name}
                            className="app-sidebar-link"
                            onClick={onNavigate}
                          >
                            <span>{name}</span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}

/** 로그인한 화면의 공통 틀. */
export function Shell({ viewer, initialSidebarExpanded, initialProjectsExpanded, projectLinks, children }: {
  viewer: ShellViewer;
  initialSidebarExpanded: boolean;
  initialProjectsExpanded: boolean;
  projectLinks: ProjectLink[];
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const groups = NAV.map((group) => ({ ...group, items: group.items.filter((item) => item.roles.includes(viewer.role)) }))
    .filter((group) => group.items.length > 0);
  // 숨긴 메뉴의 화면도 링크로 열 수 있다. 현재 위치는 모든 메뉴에서 찾는다.
  const current = groups.flatMap((group) => group.items.map((item) => ({ group: group.label, item })))
    .filter(({ item }) => pathname === item.href || pathname.startsWith(`${item.href}/`))
    .sort((a, b) => b.item.href.length - a.item.href.length)[0];
  const staff = STAFF.includes(viewer.role);
  const personal = staff && viewer.viewMode === "personal";
  const menu = personal
    ? [{ id: "personal", label: "내 공간", items: groups.flatMap((group) => group.items).filter((item) => PERSONAL_MENU.includes(item.href))
        .map((item) => (item.href === PROJECTS_PATH ? { ...item, label: "내 프로젝트" } : item)) }]
    : groups;
  const viewMode = staff ? viewer.viewMode : undefined;
  const [sidebarExpanded, setSidebarExpanded] = useState(initialSidebarExpanded);
  const [projectsExpanded, setProjectsExpanded] = useState(initialProjectsExpanded);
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

  function toggleSidebar() {
    const expanded = !sidebarExpanded;
    setSidebarExpanded(expanded);
    document.cookie = `unknot_sidebar=${expanded}; path=/; max-age=31536000; samesite=lax`;
  }

  function toggleProjects() {
    const expanded = !projectsExpanded;
    setProjectsExpanded(expanded);
    document.cookie = `unknot_projects_expanded=${expanded}; path=/; max-age=31536000; samesite=lax`;
  }

  async function logout() {
    await api("POST", "/auth/logout", { redirectOnAuth: false }).catch(() => undefined);
    reloadTo("/login");
  }

  return (
    <>
      <Header aria-label="unknot" className="app-topbar cds--g100">
        <SkipToContent href="#main">본문으로 건너뛰기</SkipToContent>
        <HeaderMenuButton
          className="app-menu-toggle-desktop"
          isCollapsible
          aria-label={sidebarExpanded ? "왼쪽 메뉴 접기" : "왼쪽 메뉴 펼치기"}
          aria-controls="app-desktop-menu"
          aria-expanded={sidebarExpanded}
          onClick={toggleSidebar}
        />
        <HeaderMenuButton
          className="app-menu-toggle-mobile"
          isCollapsible
          aria-label="메뉴 열기"
          aria-controls="app-mobile-menu"
          aria-expanded={drawerOpen}
          onClick={openDrawer}
        />
        <HeaderName as={Link} href="/" prefix="" className="app-brand">
          <Image
            src="/unknot-logo.png"
            alt="unknot 홈"
            width={96}
            height={32}
            sizes="(max-width: 359px) 64px, (max-width: 639px) 80px, 96px"
            className="app-brand-logo"
            loading="eager"
          />
        </HeaderName>
        <Location group={current?.group} item={current?.item} pathname={pathname} />
        <HeaderGlobalBar className="app-header-actions">
          <span className="app-viewer" title={viewerLabel}>{viewerLabel}</span>
          <HeaderGlobalAction aria-label="사용 안내서" onClick={() => window.open(MANUAL_HREF, "_blank", "noopener")}>
            <Help size={20} />
          </HeaderGlobalAction>
          <NotificationBell staff={staff} />
          <HeaderAppearance />
          <HeaderGlobalAction aria-label="내 계정" onClick={() => router.push("/account")}>
            <UserAvatar size={20} />
          </HeaderGlobalAction>
          <HeaderGlobalAction aria-label="로그아웃" tooltipAlignment="end" onClick={logout}>
            <Logout size={20} />
          </HeaderGlobalAction>
        </HeaderGlobalBar>
      </Header>

      <div className="app-workspace" data-sidebar-collapsed={!sidebarExpanded || undefined}>
        <aside id="app-desktop-menu" className="app-sidebar-desktop cds--g10">
          <AppNavigation groups={menu} viewMode={viewMode} current={current?.item.href} pathname={pathname} projectLinks={projectLinks}
            projectsExpanded={projectsExpanded} onToggleProjects={toggleProjects}
            idPrefix="app-side-nav" collapsed={!sidebarExpanded} />
        </aside>
        <main id="main" tabIndex={-1} className="app-content">
          <ViewerProvider viewer={{ id: viewer.id, role: viewer.role, viewMode: viewMode ?? "workspace" }}>{children}</ViewerProvider>
        </main>
      </div>

      <dialog
        ref={mobileDrawer}
        id="app-mobile-menu"
        aria-labelledby="app-mobile-menu-title"
        className="app-sidebar-dialog cds--g10"
        onClose={() => setDrawerOpen(false)}
        onClick={(event) => { if (event.target === event.currentTarget) mobileDrawer.current?.close(); }}
      >
        <div className="flex h-full flex-col">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-(--cds-border-subtle-00) px-4">
            <h2 id="app-mobile-menu-title" className="text-sm font-semibold">메뉴</h2>
            <button
              type="button"
              className="app-sidebar-button grid size-12 shrink-0 place-items-center"
              aria-label="메뉴 닫기"
              onClick={() => mobileDrawer.current?.close()}
            >
              <Close size={20} aria-hidden />
            </button>
          </div>
          <AppNavigation groups={menu} viewMode={viewMode} current={current?.item.href} pathname={pathname} projectLinks={projectLinks} idPrefix="app-drawer-nav"
            projectsExpanded={projectsExpanded} onToggleProjects={toggleProjects}
            onNavigate={() => mobileDrawer.current?.close()} />
        </div>
      </dialog>
    </>
  );
}

export function PageTitle({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="app-page-title break-words">{title}</h1>
        {description && <p className="mt-1 text-sm text-(--cds-text-secondary)">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
