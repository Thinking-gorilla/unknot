// 화면 캡처를 누르면 크게 보여 준다. 시작 페이지에서는 흐름 지도를 다룬다.
(function () {
  var box = document.createElement("dialog");
  box.className = "lightbox";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "화면 크게 보기");
  box.innerHTML = '<div class="lightbox-body"><button type="button" autofocus>닫기</button><img alt=""></div>';
  document.body.appendChild(box);
  var big = box.querySelector("img");
  var opener;
  box.querySelector("button").addEventListener("click", function () { box.close(); });
  box.addEventListener("click", function (e) { if (e.target === box) box.close(); });
  box.addEventListener("close", function () {
    if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  });
  document.addEventListener("click", function (e) {
    var btn = e.target.closest(".shot button");
    if (!btn || box.open) return;
    var img = btn.querySelector("img");
    opener = btn;
    big.src = img.currentSrc || img.src;
    big.alt = img.alt;
    box.showModal();
    box.scrollTop = 0;
  });

  var header = document.querySelector(".top");
  if (header && typeof ResizeObserver === "function") {
    var updateHeaderOffset = function () {
      document.documentElement.style.setProperty("--manual-header-offset", Math.ceil(header.getBoundingClientRect().height + 16) + "px");
    };
    new ResizeObserver(updateHeaderOffset).observe(header);
    updateHeaderOffset();
  }

  var chapterSidebar = document.querySelector(".chapter-sidebar");
  if (chapterSidebar) {
    var desktop = window.matchMedia("(min-width: 58rem)");
    var updateSidebar = function () {
      chapterSidebar.open = desktop.matches;
      if (!desktop.matches) return;
      var menu = chapterSidebar.querySelector("nav");
      var current = menu.querySelector('[aria-current="page"]');
      if (current) {
        var overflow = current.getBoundingClientRect().bottom - menu.getBoundingClientRect().bottom;
        if (overflow > 0) menu.scrollTop += overflow + 8;
      }
    };
    desktop.addEventListener("change", updateSidebar);
    updateSidebar();
  }

  // 흐름 지도: 단계 카드를 고르면 아래 설명이 바뀌고, 카드 사이에 번호 붙은 화살표를 그린다.
  var flow = document.querySelector(".flow");
  if (!flow) return;
  var stages = [].slice.call(flow.querySelectorAll(".stage"));
  var panels = [].slice.call(document.querySelectorAll("[data-panel]"));
  function show(id) {
    stages.forEach(function (s) { s.classList.toggle("on", s.dataset.stage === id); s.setAttribute("aria-pressed", s.dataset.stage === id); });
    panels.forEach(function (p) { p.hidden = p.dataset.panel !== id; });
  }
  stages.forEach(function (s) { s.addEventListener("click", function () { show(s.dataset.stage); }); });
  var svg = flow.querySelector("svg");
  function draw() {
    var r = flow.getBoundingClientRect();
    if (!r.width || !r.height) return;
    svg.setAttribute("viewBox", "0 0 " + Math.round(r.width) + " " + Math.round(r.height));
    var out = "";
    for (var i = 0; i < stages.length - 1; i++) {
      var a = stages[i].getBoundingClientRect(), b = stages[i + 1].getBoundingClientRect();
      if (Math.abs(a.top - b.top) > 10) continue;
      var x1 = a.right - r.left, x2 = b.left - r.left, y = a.top + a.height / 2 - r.top, mx = (x1 + x2) / 2;
      out += '<path d="M ' + x1 + " " + y + " L " + x2 + " " + y + '"></path><circle cx="' + mx + '" cy="' + y + '" r="11"></circle><text x="' + mx + '" y="' + (y + 4) + '" text-anchor="middle">' + (i + 1) + "</text>";
    }
    svg.innerHTML = out;
  }
  window.addEventListener("resize", draw);
  var workflow = flow.closest("details");
  if (workflow) workflow.addEventListener("toggle", draw);
  draw();
  show(stages[0].dataset.stage);
})();
