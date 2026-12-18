// 앱에서 선택한 테마를 따르고, 로컬 파일에서는 시스템 테마를 사용한다.
(function () {
  if (location.protocol === "file:") return;
  var preference = document.cookie.match(/(?:^|;\s*)unknot_appearance=(light|dark)(?:;|$)/);
  if (preference) document.documentElement.dataset.appearance = preference[1];
})();
