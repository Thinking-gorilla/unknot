// 페이지 공통 조각: 머리 메뉴, 틀, 캡처, 번호 설명.
export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 머리 메뉴. depth 는 루트 기준 깊이(0 = 루트, 1 = lessons/). */
function top(depth, current) {
  const p = depth ? "../" : "";
  const items = [
    ["index", `${p}index.html`, "처음 화면"],
    ["overview", `${p}overview.html`, "시스템 개요"],
    ["customer", `${p}lessons/02-request.html`, "고객"],
    ["agent", `${p}lessons/04-dashboard.html`, "담당자"],
    ["admin", `${p}lessons/09-admin-people.html`, "관리자"],
    ["launch", `${p}launch.html`, "도입·활용"],
  ];
  return `<header class="top"><div class="top-in"><a class="brand" href="${p}index.html"><img src="${p}images/unknot-logo.png" width="96" height="32" alt="unknot"> <span>사용 안내서</span></a><nav aria-label="매뉴얼 메뉴">${items
    .map(([id, href, label]) => `<a href="${href}"${id === current ? ' aria-current="page"' : ""}>${label}</a>`)
    .join("")}</nav></div></header>`;
}

export function layout({ title, depth = 0, current, body }) {
  const p = depth ? "../" : "";
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · unknot 사용 안내서</title>
<link rel="stylesheet" href="${p}assets/manual.css">
</head>
<body>
${top(depth, current)}
<main class="page">
${body}
<footer class="foot">unknot 사용 안내서 · 화면은 연습용 예시 자료로 찍었습니다. 실제 회사·사람 이름과 관계없습니다.</footer>
</main>
<script src="${p}assets/manual.js"></script>
</body>
</html>
`;
}

/** 번호 상자가 그려진 캡처. size: "" | "mid" | "narrow". */
export function shot(img, alt, caption, size = "", depth = 1) {
  const p = depth ? "../" : "";
  return `<figure class="shot ${size}"><button type="button" aria-label="${esc(alt)} 크게 보기"><img src="${p}images/${img}.jpg" alt="${esc(alt)}" loading="lazy"></button>${
    caption ? `<figcaption>${caption}</figcaption>` : ""
  }</figure>`;
}

/** 캡처 속 ①②③ 번호에 맞춘 설명. */
export const points = (items) =>
  `<ol class="points">${items.map((t, i) => `<li><span class="n">${i + 1}</span><div>${t}</div></li>`).join("")}</ol>`;


const st = (cls, text) => `<span class="status ${cls}">${text}</span>`;
export const S = {
  new: st("new", "접수됨"),
  prog: st("prog", "처리 중"),
  wait: st("wait", "답변 대기"),
  res: st("res", "해결됨"),
  closed: st("closed", "종료"),
};

