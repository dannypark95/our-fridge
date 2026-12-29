// 우리집 위젯 불러오기 (아이폰 Scriptable 앱용)
// 이 짧은 스크립트만 Scriptable에 붙여 넣어 두면, 위젯 내용(widget.js)이 바뀌어도 다시 붙여 넣지 않아도 된다.
// 실행할 때마다 우리집 사이트에서 새 widget.js를 받아 돌리고, 연결이 안 되면 마지막으로 받은 것을 쓴다.
const SRC = 'https://dannypark95.github.io/our-fridge/widget.js';
const fm = FileManager.local(), keep = fm.joinPath(fm.documentsDirectory(), 'woorijip-widget.js');
let code = null;
try {
  const r = new Request(SRC);
  r.timeoutInterval = 10;
  const t = await r.loadString();
  if (r.response.statusCode === 200 && t.includes('function summary(')) { code = t; fm.writeString(keep, t); }
} catch (e) {}
if (!code && fm.fileExists(keep)) code = fm.readString(keep);
if (code) await eval('(async () => {' + code + '\n})()');
else {
  const w = new ListWidget();
  w.addText('우리집 위젯을 받아오지 못했어요');
  if (config.runsInWidget) Script.setWidget(w); else await w.presentMedium();
  Script.complete();
}
