// 색 테마는 휴대폰마다 따로 고른다. 화면이 그려지기 전에 적용해 깜빡임을 막는다.
// PAGE는 style.css의 --page와 같은 값이다. 휴대폰 위쪽 상태 표시줄 색을 맞추는 데 쓴다.
window.FRIDGE_PAGE = { tomato: '#f5f1eb', spinach: '#eef3ec', mackerel: '#edf1f7', eggplant: '#f2eef6', pumpkin: '#f8f1e4', gim: '#121110' };
(function () {
  var t;
  try { t = localStorage.getItem('fridge.theme'); } catch (e) {}
  if (!t || !window.FRIDGE_PAGE[t]) return;
  document.documentElement.setAttribute('data-theme', t);
  var m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', window.FRIDGE_PAGE[t]);
})();
