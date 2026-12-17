/*
 * unknot 접수 위젯 (SCR-07). 고객사 사이트에 아래처럼 넣는다.
 *   <script src="https://<unknot 주소>/widget.js" data-unknot-key="<위젯 공개 키>" async></script>
 * 허용 목록에 등록한 사이트에서만 동작한다. 화면은 Shadow DOM 안에 그려서 사이트의 스타일과 섞이지 않는다.
 * 사이트에서 온 값과 서버 응답은 모두 textContent 로만 넣는다.
 */
(function () {
  "use strict";
  var script = document.currentScript;
  if (!script || window.__unknotWidget) return;
  var key = script.getAttribute("data-unknot-key");
  if (!key) return;
  window.__unknotWidget = true;
  var base = new URL(script.src).origin + "/api/v1/public/widgets/" + encodeURIComponent(key);
  var TYPES = { incident: "장애 신고", bug: "버그 신고", service_request: "서비스 요청", improvement: "개선 제안" };
  var CSS =
    ":host{all:initial;position:fixed;right:20px;bottom:20px;z-index:2147483000;font-family:'IBM Plex Sans KR','IBM Plex Sans',system-ui,sans-serif;font-size:14px;color:#161616}" +
    "*{box-sizing:border-box;font-family:inherit}" +
    "button{cursor:pointer;border:0;font-size:14px}" +
    ".open{background:#0f62fe;color:#fff;padding:12px 16px;box-shadow:0 2px 6px rgba(0,0,0,.3)}" +
    ".open:hover,.send:hover{background:#0353e9}" +
    ".panel{width:340px;max-width:calc(100vw - 40px);max-height:calc(100vh - 40px);overflow:auto;background:#fff;border:1px solid #c6c6c6;box-shadow:0 4px 16px rgba(0,0,0,.25);padding:16px}" +
    ".head{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px}" +
    "h2{margin:0;font-size:16px;font-weight:600}" +
    ".close{background:none;font-size:20px;line-height:1;padding:4px 8px;color:#161616}" +
    "label{display:block;font-size:12px;color:#525252;margin:12px 0 4px}" +
    "input,select,textarea{width:100%;padding:8px 12px;border:0;border-bottom:1px solid #8d8d8d;background:#f4f4f4;font-size:14px;color:#161616}" +
    "textarea{min-height:96px;resize:vertical}" +
    "button:focus-visible,input:focus,select:focus,textarea:focus{outline:2px solid #0f62fe;outline-offset:-2px}" +
    ".send{margin-top:16px;width:100%;background:#0f62fe;color:#fff;padding:12px 16px;text-align:left}" +
    ".send[disabled]{background:#c6c6c6;cursor:not-allowed}" +
    ".error{margin-top:12px;padding:8px 12px;border-left:3px solid #da1e28;background:#fff1f1}" +
    ".done{margin:8px 0}.num{font-family:'IBM Plex Mono',monospace;font-size:22px;margin:4px 0 12px}" +
    ".bot{margin-top:12px}[hidden]{display:none!important}";

  function el(tag, props, children) {
    var node = document.createElement(tag);
    for (var name in props || {}) {
      if (name === "text") node.textContent = props[name];
      else if (name in node) node[name] = props[name];
      else node.setAttribute(name, props[name]);
    }
    (children || []).forEach(function (child) {
      node.appendChild(child);
    });
    return node;
  }
  function newKey() {
    return window.crypto.randomUUID
      ? window.crypto.randomUUID()
      : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, function (c) {
          return (c ^ (window.crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16);
        });
  }

  function start(config) {
    if (!config.types.length) return;
    var host = el("div", { id: "unknot-widget" });
    var root = host.attachShadow({ mode: "open" });
    // 봇 방지 화면은 Shadow DOM 안에서 그려지지 않을 수 있어 바깥 요소에 그리고 slot 으로 끼운다.
    var botBox = el("div", { slot: "bot" });
    host.appendChild(botBox);
    var botToken = config.botSiteKey ? "" : "no-bot-check";
    var botWidget = null;
    var submitKey = newKey();

    var openButton = el("button", { className: "open", type: "button", text: "문의하기" });
    openButton.setAttribute("aria-haspopup", "dialog");
    var type = el("select", { id: "t" }, config.types.map(function (code) { return el("option", { value: code, text: TYPES[code] || code }); }));
    var subtype = el("select", { id: "s" }, config.subtypes.map(function (item) { return el("option", { value: item.code, text: item.name }); }));
    var subtypeRow = el("div", {}, [el("label", { htmlFor: "s", text: "요청 종류" }), subtype]);
    var title = el("input", { id: "ti", type: "text", maxLength: 200, required: true });
    var body = el("textarea", { id: "b", maxLength: 20000, required: true });
    var extras = {
      environment: { label: "환경", max: 2000 },
      reproSteps: { label: "재현 절차", max: 5000 },
      expectedResult: { label: "기대 결과", max: 2000 },
      doneCriteria: { label: "완료 조건", max: 2000 },
    };
    Object.keys(extras).forEach(function (field) {
      var item = extras[field];
      item.input = el("textarea", { id: field, maxLength: item.max });
      item.row = el("div", { hidden: true }, [el("label", { htmlFor: field, text: item.label }), item.input]);
      item.input.addEventListener("input", syncExtras);
    });
    var email = el("input", { id: "e", type: "email", autocomplete: "email" });
    var error = el("div", { className: "error", hidden: true });
    error.setAttribute("role", "alert");
    var send = el("button", { className: "send", type: "submit", text: "보내기" });
    var form = el("form", { noValidate: true }, [
      el("div", config.types.length > 1 ? {} : { hidden: true }, [el("label", { htmlFor: "t", text: "유형" }), type]),
      subtypeRow,
      el("label", { htmlFor: "ti", text: "제목" }), title,
      el("label", { htmlFor: "b", text: "내용" }), body,
      el("div", {}, Object.keys(extras).map(function (field) { return extras[field].row; })),
      el("label", { htmlFor: "e", text: "이메일 (선택) — 적으면 처리 결과를 알려 드립니다" }), email,
      el("div", { className: "bot" }, [el("slot", { name: "bot" })]),
      error,
      send,
    ]);
    var doneNumber = el("p", { className: "num" });
    var doneText = el("p", { className: "done" });
    var again = el("button", { className: "send", type: "button", text: "다른 문의 보내기" });
    var done = el("div", { hidden: true }, [el("p", { className: "done", text: "접수했습니다. 접수 번호" }), doneNumber, doneText, again]);
    done.setAttribute("role", "status");
    var close = el("button", { className: "close", type: "button", text: "×" });
    close.setAttribute("aria-label", "닫기");
    var panel = el("div", { className: "panel", hidden: true }, [el("div", { className: "head" }, [el("h2", { text: "문의하기" }), close]), form, done]);
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "문의하기");
    root.appendChild(el("style", { text: CSS }));
    root.appendChild(openButton);
    root.appendChild(panel);
    document.body.appendChild(host);

    function syncSubtype() {
      subtypeRow.hidden = type.value !== "service_request";
      syncExtras();
    }
    function syncExtras() {
      var required = (config.requiredFields || {})[type.value] || [];
      var rules = (config.conditionalFields || {})[type.value] || [];
      Object.keys(extras).forEach(function (field) {
        var conditions = rules.filter(function (rule) { return rule.field === field; });
        var matched = conditions.some(function (rule) {
          var source = extras[rule.whenField];
          return source && source.input.value.trim().toLowerCase() === rule.equals.toLowerCase();
        });
        var item = extras[field];
        item.input.required = required.includes(field) || matched;
        item.row.hidden = !item.input.required && !rules.some(function (rule) { return rule.whenField === field; });
      });
    }
    function fail(message) {
      error.textContent = message;
      error.hidden = false;
    }
    function renderBot() {
      if (!config.botSiteKey) return;
      if (botWidget !== null) {
        botToken = "";
        window.turnstile.reset(botWidget);
        return;
      }
      function draw() {
        botWidget = window.turnstile.render(botBox, {
          sitekey: config.botSiteKey,
          cData: key,
          language: "ko",
          callback: function (token) { botToken = token; },
          "expired-callback": function () { botToken = ""; },
          "error-callback": function () { botToken = ""; },
        });
      }
      if (window.turnstile) return draw();
      var loader = el("script", { src: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", async: true });
      loader.onload = draw;
      loader.onerror = function () { fail("봇 방지 검증을 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요."); };
      document.head.appendChild(loader);
    }
    function show(open) {
      panel.hidden = !open;
      openButton.hidden = open;
      if (open) {
        if (botWidget === null) renderBot();
        title.focus();
      } else openButton.focus();
    }
    openButton.addEventListener("click", function () { show(true); });
    close.addEventListener("click", function () { show(false); });
    panel.addEventListener("keydown", function (event) { if (event.key === "Escape") show(false); });
    type.addEventListener("change", syncSubtype);
    syncSubtype();
    again.addEventListener("click", function () {
      submitKey = newKey();
      title.value = "";
      body.value = "";
      Object.keys(extras).forEach(function (field) { extras[field].input.value = ""; });
      syncExtras();
      done.hidden = true;
      form.hidden = false;
      renderBot();
      title.focus();
    });
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      error.hidden = true;
      if (!title.value.trim() || !body.value.trim()) return fail("제목과 내용을 입력해 주세요.");
      if (!botToken) return fail("봇 방지 검증을 먼저 마쳐 주세요.");
      var payload = { type: type.value, title: title.value, body: body.value, botToken: botToken };
      if (type.value === "service_request") payload.subtype = subtype.value;
      if (email.value.trim()) payload.email = email.value.trim();
      var visible = Object.keys(extras).filter(function (field) { return !extras[field].row.hidden; });
      var missing = visible.find(function (field) { return extras[field].input.required && !extras[field].input.value.trim(); });
      if (missing) return fail(extras[missing].label + " 항목을 입력해 주세요.");
      visible.forEach(function (field) {
        var value = extras[field].input.value.trim();
        if (value) payload[field] = value;
      });
      send.disabled = true;
      fetch(base + "/submissions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": submitKey },
        body: JSON.stringify(payload),
      })
        .then(function (response) {
          return response.json().then(function (data) { return { ok: response.ok, data: data }; });
        })
        .then(function (result) {
          if (!result.ok) {
            // 검증 값은 한 번만 쓸 수 있다. 실패하면 새로 받는다. 입력은 그대로 둔다.
            renderBot();
            return fail((result.data && result.data.error && result.data.error.message) || "보내지 못했습니다. 다시 시도해 주세요.");
          }
          doneNumber.textContent = result.data.receiptNumber;
          doneText.textContent = result.data.canReceiveReply ? "처리 결과는 입력한 이메일로 알려 드립니다." : "이메일을 적지 않아 처리 결과를 따로 알려 드리지 못합니다. 접수 번호를 적어 두세요.";
          form.hidden = true;
          done.hidden = false;
          again.focus();
        })
        .catch(function () {
          // 같은 제출 키로 다시 보내므로 티켓이 두 번 생기지 않는다.
          fail("서버에 연결하지 못했습니다. 다시 눌러 주세요.");
        })
        .then(function () { send.disabled = false; });
    });
  }

  function boot() {
    fetch(base)
      .then(function (response) { return response.ok ? response.json() : Promise.reject(response.status); })
      .then(start)
      .catch(function (status) {
        // 허용하지 않은 사이트이거나 꺼진 위젯이면 아무것도 그리지 않는다.
        if (window.console) console.warn("unknot 위젯을 쓸 수 없습니다.", status);
      });
  }
  if (document.body) boot();
  else document.addEventListener("DOMContentLoaded", boot);
})();
