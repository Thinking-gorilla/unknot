import { readFileSync } from "node:fs";

// 페이지 공통 조각: 머리 메뉴, 틀, 캡처, 번호 설명.
export const chapterLabel = (number) => `제${number}장`;

// 파일로 열면 전부 보이고, 앱 라우트는 로그인 역할에 맞춰 탐색 링크를 걸러 낸다.
export const forAudience = (audience, html) => audience ? `<!-- manual:${audience} -->${html}<!-- /manual -->` : html;

export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function themeHead(prefix = "") {
  return `<meta name="color-scheme" content="light dark">
<script src="${prefix}assets/manual-appearance.js"></script>
<link rel="stylesheet" href="${prefix}assets/manual-theme.css">`;
}

const jpegFrameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const dimensions = new Map();

// JPEG의 프레임 헤더에서 치수를 읽어 빌드 때 캡처의 자리부터 확보한다.
export function jpegSize(file) {
  if (dimensions.has(file)) return dimensions.get(file);
  const jpeg = readFileSync(new URL(`../images/${file}`, import.meta.url));
  if (jpeg.length >= 2 && jpeg.readUInt16BE(0) === 0xffd8) {
    for (let offset = 2; offset + 4 <= jpeg.length && jpeg[offset] === 0xff;) {
      while (jpeg[offset] === 0xff) offset++;
      const marker = jpeg[offset++];
      if (marker === 0xda || marker === 0xd9 || offset + 2 > jpeg.length) break;
      const length = jpeg.readUInt16BE(offset);
      if (length < 2 || offset + length > jpeg.length) break;
      if (jpegFrameMarkers.has(marker) && length >= 7) {
        const height = jpeg.readUInt16BE(offset + 3);
        const width = jpeg.readUInt16BE(offset + 5);
        if (width && height) {
          const attributes = `width="${width}" height="${height}"`;
          dimensions.set(file, attributes);
          return attributes;
        }
      }
      offset += length;
    }
  }
  throw new Error(`JPEG 크기를 읽을 수 없습니다: ${file}`);
}

/** 머리 메뉴. depth 는 루트 기준 깊이(0 = 루트, 1 = lessons/). */
function top(depth, current) {
  const p = depth ? "../" : "";
  const items = [
    ["overview", `${p}overview.html`, "시스템 개요"],
    ["workflow", `${p}workflow.html`, "요청 처리 흐름"],
    ["launch", `${p}launch.html`, "도입·활용", "admin"],
  ];
  return `<a class="skip-link" href="#main-content">본문으로 건너뛰기</a>
<header class="top">
  <div class="top-in">
    <a class="brand" href="${p}index.html"${current === "index" ? ' aria-current="page"' : ""}><img src="${p}images/unknot-logo.png" width="96" height="32" alt="unknot"> <span>사용 안내서</span></a>
    <nav aria-label="매뉴얼 메뉴">${items.map(([id, href, label, audience]) => forAudience(audience, `<a href="${href}"${id === current ? ' aria-current="page"' : ""}${current === "index" && id === "workflow" ? ' id="workflow"' : ""}>${label}</a>`)).join("")}</nav>
  </div>
</header>`;
}

export function layout({ title, depth = 0, current, body, lesson = false }) {
  const p = depth ? "../" : "";
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · unknot 사용 안내서</title>
${themeHead(p)}
<link rel="stylesheet" href="${p}assets/manual.css?v=3">
</head>
<body>
${top(depth, current)}
<main id="main-content" class="page${lesson ? " lesson-page" : ""}" tabindex="-1">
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
  return `<figure class="shot ${size}"><button type="button" aria-label="${esc(alt)} 크게 보기"><img src="${p}images/${img}.jpg" ${jpegSize(`${img}.jpg`)} alt="${esc(alt)}" loading="lazy" decoding="async"></button>${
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

