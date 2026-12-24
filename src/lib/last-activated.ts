/**
 * 사용자가 마지막으로 누른(마우스·터치·키보드) 조작 요소를 기억한다.
 * 창(모달)을 닫을 때 초점을 연 곳으로 돌려주는 데 쓴다.
 *
 * document.activeElement 로는 알 수 없는 경우가 있어서 따로 기억한다:
 * - Carbon 모달은 열리자마자 초점을 창 안으로 옮긴다(연 곳을 알 수 없다).
 * - Safari 는 버튼을 눌러도 그 버튼에 초점을 주지 않는다.
 */
const INTERACTIVE = "button, a[href], input, select, textarea, summary, [tabindex], [role='button'], [role='menuitem'], [role='tab'], [role='option']";

let last: HTMLElement | null = null;

function remember(event: Event) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const element = target.closest<HTMLElement>(INTERACTIVE);
  if (element) last = element;
}

if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", remember, true);
  document.addEventListener("keydown", remember, true);
}

export const lastActivated = () => last;
