// 우리집 위젯 (아이폰 Scriptable 앱용)
// 쓰는 법: Scriptable에서 새 스크립트를 만들고 이 파일 내용을 통째로 붙여 넣은 뒤 한 번 실행한다.
// 처음 실행할 때 우리집 비밀번호를 묻고, 이 아이폰의 키체인에만 넣어 둔다. 그 뒤 홈 화면에 Scriptable 위젯을 올리고 이 스크립트를 고른다.
// 여기 적힌 주소와 키는 공개되어도 되는 값이다. 비밀번호는 이 파일에 적지 않는다.
const URL0 = 'https://bkxhchsdanjsgjheepak.supabase.co';
const KEY = 'sb_publishable_pOHiOZiBvrqLk3Sh6P5V4Q_UDPL_00H';
const EMAIL = 'woorijip@example.com';
const SITE = 'https://dannypark95.github.io/our-fridge/';
const PW = 'woorijip.pw', SHOW = 'woorijip.show';
// 위젯에 보일 것. Scriptable에서 이 스크립트를 실행하면 고를 수 있고, 이 아이폰에만 저장된다.
// 위젯마다 다르게 하려면 위젯 편집의 Parameter 칸에 이름을 쉼표로 적는다(예: 돈, 적을것, 살것)
const ITEMS = [['money', '월급 남은 돈', '돈'], ['due', '가계부 적을 것', '적을것'], ['shop', '살 것', '살것'], ['cal', '오늘 일정', '일정'], ['todo', '오늘 할 일', '할일'], ['eat', '빨리 먹을 것', '먹을것'], ['low', '떨어져 가는 생필품', '생필품'], ['lim', '복지카드 남은 돈', '복지카드'], ['car', '주차한 곳', '주차']];
const BASE = ['money', 'due', 'shop', 'cal', 'eat', 'car'];
function shown() {
  const p = String(args.widgetParameter || '').replace(/\s/g, '');
  if (p) { const a = ITEMS.filter(x => p.split(',').includes(x[2])).map(x => x[0]); if (a.length) return a; }
  try { if (Keychain.contains(SHOW)) { const a = JSON.parse(Keychain.get(SHOW)); if (Array.isArray(a)) return a; } } catch (e) {}
  return BASE;
}

const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const won = n => Math.round(n).toLocaleString('ko-KR') + '원';
const short = n => { const a = Math.abs(n); return a >= 10000 ? Math.floor(a / 10000).toLocaleString('ko-KR') + '만 원' : won(a); };

// 앱(docs/app.js)의 셈을 줄여 옮긴 것: 살 것, 가계부 적을 것, 월급 남은 돈, 오늘 일정, 빨리 먹을 것, 주차
function summary(rows, now) {
  const db = {};
  for (const r of rows) (db[r.kind] = db[r.kind] || []).push({ ...(r.data || {}), id: r.id });
  const of = k => db[k] || [];
  const t = ymd(now), ym = t.slice(0, 7);
  const sum = a => a.reduce((s, x) => s + (Number(x.amt) || 0), 0);
  const ruleDate = r => {
    const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const d = new Date(now.getFullYear(), now.getMonth(), Math.min(Math.max(1, Number(r.day) || 1), last));
    // 들어오는 돈은 주말이면 앞 평일로 당긴다(공휴일 표는 앱에만 있다)
    if (r.type === 'in') while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() - 1);
    return ymd(d);
  };
  const done = r => (Array.isArray(r.skip) && r.skip.includes(ym)) ||
    of('money').some(x => x.rule === r.id && (x.for ? x.for === ym : String(x.date || '').slice(0, 7) === ym));
  const due = of('rule').filter(r => ruleDate(r) <= t && !done(r));

  let pot = null;
  const p = of('pot').find(x => !Number(x.limit));
  if (p) {
    const cur = of('money').filter(x => x.pot === p.id && String(x.date || '').slice(0, 7) === ym);
    const pin = sum(cur.filter(x => x.type === 'in')), pout = sum(cur.filter(x => x.type !== 'in'));
    const ru = of('rule').find(r => r.type === 'in' && (r.pot ? r.pot === p.id : true));
    const coming = ru && !done(ru) && ruleDate(ru) >= t ? Number(ru.amt) || 0 : 0;
    if (pin + coming) pot = { name: p.name, left: pin + coming - pout };
  }

  const shop = of('shop').filter(x => !x.done);
  const soon = new Date(now); soon.setDate(soon.getDate() + 3);
  const eat = of('stock').filter(x => /^\d{4}-\d\d-\d\d$/.test(x.exp || '') && x.exp <= ymd(soon));
  const cal = of('cal').filter(x => x.date === t).sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
  const car = of('car')[0];
  const todo = of('todo').filter(x => !x.done && /^\d{4}-\d\d-\d\d$/.test(x.due || '') && x.due <= t);
  const low = of('supply').filter(x => x.st === 'low' || x.st === 'none');
  // 한도가 있는 것(복지카드)은 올해 쓴 것만 센다
  const lim = of('pot').filter(x => Number(x.limit)).map(x => {
    const all = of('money').filter(m => m.pot === x.id && String(m.date || '').slice(0, 4) === t.slice(0, 4));
    return { name: x.name, left: Number(x.limit) - sum(all.filter(m => m.type !== 'in')) + sum(all.filter(m => m.type === 'in')) };
  });
  return { pot, due, shop, eat, cal, todo, low, lim, car: car && car.place ? [car.place, car.spot].filter(Boolean).join(' ') : '' };
}

async function ask() {
  const a = new Alert();
  a.title = '우리집 비밀번호';
  a.message = '이 아이폰의 키체인에만 저장해요';
  a.addSecureTextField('비밀번호');
  a.addAction('저장');
  a.addCancelAction('취소');
  if (await a.presentAlert() === -1) return null;
  const v = a.textFieldValue(0);
  if (v) Keychain.set(PW, v);
  return v || null;
}

async function fetchRows() {
  if (!Keychain.contains(PW)) {
    if (config.runsInWidget) throw new Error('Scriptable 앱에서 한 번 실행해 주세요');
    if (!await ask()) throw new Error('비밀번호가 필요해요');
  }
  const a = new Request(URL0 + '/auth/v1/token?grant_type=password');
  a.method = 'POST';
  a.headers = { apikey: KEY, 'Content-Type': 'application/json' };
  a.body = JSON.stringify({ email: EMAIL, password: Keychain.get(PW) });
  const s = await a.loadJSON();
  if (!s || !s.access_token) {
    // 비밀번호가 틀렸을 때만 지운다. 연결이 안 된 것일 수도 있다
    if (a.response && a.response.statusCode === 400) Keychain.remove(PW);
    throw new Error(a.response && a.response.statusCode === 400 ? '비밀번호가 달라요. 앱에서 다시 실행해 주세요' : '불러오지 못했어요');
  }
  const r = new Request(URL0 + '/rest/v1/docs?select=kind,id,data&kind=in.(shop,stock,cal,money,pot,rule,car,todo,supply)');
  r.headers = { apikey: KEY, Authorization: 'Bearer ' + s.access_token };
  const rows = await r.loadJSON();
  if (!Array.isArray(rows)) throw new Error('불러오지 못했어요');
  return rows;
}

function build(s, err) {
  const dark = Device.isUsingDarkAppearance();
  const ink = dark ? new Color('#f3efe8') : new Color('#1f1d1a');
  const soft = new Color(dark ? '#f3efe8' : '#1f1d1a', .66);
  const red = new Color(dark ? '#ff8a73' : '#c9351e');
  const w = new ListWidget();
  w.backgroundColor = dark ? new Color('#1f1d1a') : new Color('#ffffff');
  w.url = SITE;
  w.setPadding(14, 16, 14, 16);
  // 아이폰이 알아서 정하지만 15분 뒤부터는 다시 불러도 된다고 알려 둔다
  w.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);
  const small = config.widgetFamily === 'small';

  const head = w.addStack();
  const h = head.addText('우리집'); h.font = Font.semiboldSystemFont(13); h.textColor = soft;
  head.addSpacer();
  if (!small) { const d = new Date(); const tm = head.addText(pad(d.getHours()) + ':' + pad(d.getMinutes())); tm.font = Font.systemFont(11); tm.textColor = soft; }
  w.addSpacer(6);

  if (err) { const e = w.addText(err); e.font = Font.systemFont(14); e.textColor = ink; w.addSpacer(); return w; }

  const on = shown(), has = k => on.includes(k);
  if (s.pot && has('money')) {
    const b = w.addText(s.pot.left < 0 ? short(s.pot.left) + ' 모자람' : short(s.pot.left) + ' 남음');
    b.font = Font.boldSystemFont(small ? 19 : 21); b.textColor = s.pot.left < 0 ? red : ink; b.minimumScaleFactor = .7; b.lineLimit = 1;
    const n = w.addText(s.pot.name + ' · 이번 달'); n.font = Font.systemFont(11); n.textColor = soft;
    w.addSpacer(8);
  }
  const lines = [];
  if (has('due') && s.due.length) lines.push(['가계부 적을 것', s.due.length + '개', true]);
  if (has('shop') && s.shop.length) lines.push(['살 것', s.shop.length + '개' + (small ? '' : ' · ' + s.shop.slice(0, 2).map(x => x.name).join(', '))]);
  if (has('cal') && s.cal.length) lines.push(['오늘', s.cal[0].title + (s.cal.length > 1 ? ' 외 ' + (s.cal.length - 1) : '')]);
  if (has('todo') && s.todo.length) lines.push(['오늘 할 일', s.todo.length + '개']);
  if (has('eat') && s.eat.length) lines.push(['빨리 먹을 것', s.eat.length + '개', true]);
  if (has('low') && s.low.length) lines.push(['떨어져 가는 것', s.low.length + '개']);
  if (has('lim')) for (const p of s.lim) lines.push([p.name, p.left < 0 ? short(p.left) + ' 넘음' : short(p.left) + ' 남음', p.left < 0]);
  if (has('car') && s.car) lines.push(['주차', s.car]);
  if (!lines.length) lines.push(['오늘 챙길 것', '없음']);
  for (const [k, v, hot] of lines.slice(0, config.widgetFamily === 'large' ? 9 : small ? 3 : s.pot && has('money') ? 4 : 6)) {
    const row = w.addStack();
    const a = row.addText(k); a.font = Font.systemFont(13); a.textColor = soft; a.lineLimit = 1;
    row.addSpacer();
    const b = row.addText(v); b.font = Font.semiboldSystemFont(13); b.textColor = hot ? red : ink; b.lineLimit = 1;
    w.addSpacer(3);
  }
  w.addSpacer();
  return w;
}

// 앱에서 실행했을 때: 미리 보기, 보일 것 고르기, 비밀번호 다시 넣기
async function pickItems() {
  let on = shown();
  for (;;) {
    const a = new Alert();
    a.title = '위젯에 보일 것';
    a.message = '누르면 켜지고 꺼져요. 챙길 것이 없는 줄은 켜 두어도 안 보여요';
    for (const [k, name] of ITEMS) a.addAction((on.includes(k) ? '✓ ' : '') + name);
    a.addCancelAction('다 골랐어요');
    const i = await a.presentSheet();
    if (i < 0) break;
    const k = ITEMS[i][0];
    on = on.includes(k) ? on.filter(x => x !== k) : ITEMS.map(x => x[0]).filter(x => x === k || on.includes(x));
  }
  Keychain.set(SHOW, JSON.stringify(on));
}
let go = true;
if (!config.runsInWidget && Keychain.contains(PW)) {
  const m = new Alert();
  m.title = '우리집 위젯';
  m.addAction('미리 보기');
  m.addAction('보일 것 고르기');
  m.addAction('비밀번호 다시 넣기');
  m.addCancelAction('닫기');
  const i = await m.presentSheet();
  if (i === 1) await pickItems();
  if (i === 2) await ask();
  if (i < 0) go = false;
}

if (go) {
  let widget;
  try { widget = build(summary(await fetchRows(), new Date())); }
  catch (e) { widget = build(null, String(e && e.message || e)); }
  if (config.runsInWidget) Script.setWidget(widget);
  else await widget.presentMedium();
}
Script.complete();
