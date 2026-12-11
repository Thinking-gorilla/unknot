"use client";

/**
 * 로그인 상태가 바뀌는 이동(로그인, 로그아웃, 세션 만료)은 화면을 새로 불러온다.
 * 서버가 그리는 틀(메뉴, 역할)이 새 세션으로 다시 만들어져야 하기 때문이다.
 */
export function reloadTo(path: string) {
  window.location.assign(path);
}
