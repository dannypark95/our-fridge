// 색 테마는 휴대폰마다 따로 고른다. 화면이 그려지기 전에 적용해 깜빡임을 막는다.
(function () {
  var t;
  try { t = localStorage.getItem('fridge.theme'); } catch (e) {}
  if (!t) return;
  document.documentElement.setAttribute('data-theme', t);
  var m = document.querySelector('meta[name="theme-color"]');
  if (m && t === 'gim') m.setAttribute('content', '#181716');
})();
