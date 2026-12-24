/** 보기 모드(코드·상태 정의서 24.3). 메뉴와 첫 화면만 바꾸고 권한에는 쓰지 않는다. */
export const VIEW_MODES = ["workspace", "personal"] as const;
export type ViewMode = (typeof VIEW_MODES)[number];
export const PERSONAL_HOME = "/ops/my-work";
/** 개인 모드의 메뉴. */
export const PERSONAL_MENU = [PERSONAL_HOME, "/ops/projects", "/ops/dm", "/ops/knowledge"];

/** 로그인한 뒤의 첫 화면. */
export function homeOf({ role, viewMode }: { role: string; viewMode: ViewMode }) {
  if (role !== "admin" && role !== "agent") return "/portal/tickets";
  return viewMode === "personal" ? PERSONAL_HOME : "/ops/tickets";
}
