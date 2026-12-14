// 팸플릿의 인쇄 버튼. 안내서 페이지는 인라인 스크립트를 쓰지 않는다(CSP).
document.getElementById("print")?.addEventListener("click", () => window.print());
