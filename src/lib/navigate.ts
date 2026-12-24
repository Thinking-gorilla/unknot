"use client";

/**
 * 로그인 상태가 바뀌는 이동(로그인, 로그아웃, 세션 만료)은 화면을 새로 불러온다.
 * 서버가 그리는 틀(메뉴, 역할)이 새 세션으로 다시 만들어져야 하기 때문이다.
 */
export function reloadTo(path: string) {
  window.location.assign(path);
}

/**
 * 앱 안의 주소를 가진 Carbon 링크 부품(타일 등)에 붙이는 누름 처리.
 * 화면 전체를 다시 불러오지 않고 옮겨 간다. 새 탭·새 창으로 여는 누름은 브라우저에 맡긴다.
 */
export function softLink(push: (href: string) => void, href: string) {
  return {
    href,
    onClick(event: { defaultPrevented: boolean; button?: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault(): void }) {
      if (event.defaultPrevented || (event.button ?? 0) !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      push(href);
    },
  };
}
