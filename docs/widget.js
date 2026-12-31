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
// 위젯마다 다르게 하려면 위젯 편집의 Parameter 칸에 이름을 쉼표로 적는다(예: 돈, 확인할것, 살것)
const ITEMS = [['money', '월급 남은 돈', '돈'], ['due', '가계부 확인할 것', '확인할것'], ['shop', '살 것', '살것'], ['cal', '오늘 일정', '일정'], ['todo', '오늘 할 일', '할일'], ['eat', '빨리 먹을 것', '먹을것'], ['low', '떨어져 가는 생필품', '생필품'], ['lim', '복지카드 남은 돈', '복지카드'], ['car', '주차한 곳', '주차']];
const BASE = ['money', 'due', 'shop', 'cal', 'eat', 'car'];
function shown() {
  const p = String(args.widgetParameter || '').replace(/\s/g, '').replace('적을것', '확인할것');
  if (p) { const a = ITEMS.filter(x => p.split(',').includes(x[2])).map(x => x[0]); if (a.length) return a; }
  try { if (Keychain.contains(SHOW)) { const a = JSON.parse(Keychain.get(SHOW)); if (Array.isArray(a)) return a; } } catch (e) {}
  return BASE;
}

const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const won = n => Math.round(n).toLocaleString('ko-KR') + '원';
const short = n => { const a = Math.abs(n); return a >= 10000 ? Math.floor(a / 10000).toLocaleString('ko-KR') + '만 원' : won(a); };

// 앱(docs/app.js)의 셈을 줄여 옮긴 것: 살 것, 가계부 확인할 것, 월급 남은 돈, 오늘 일정, 빨리 먹을 것, 주차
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
  const done = r => (Array.isArray(r.skip) && r.skip.includes(ym)) || (r.card && r.type !== 'in' && of('rule').some(x => x.id === r.card)) ||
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
  // 시작하고 한 시간이 지난 오늘 일정은 뺀다
  const mins = now.getHours() * 60 + now.getMinutes();
  const yearly = x => /^\d{4}-\d\d-\d\d$/.test(x.date || '') && (x.rep === 'year' || (x.rep !== 'once' && /생일|생신|기념일/.test(x.title || '')));
  const cal = of('cal').filter(x => (x.date === t || (yearly(x) && x.date < t && x.date.slice(5) === t.slice(5))) && !(/^\d\d:\d\d$/.test(x.time || '') && mins >= Number(x.time.slice(0, 2)) * 60 + Number(x.time.slice(3)) + 60)).sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
  const car = of('car')[0];
  const todo = of('todo').filter(x => !x.done && /^\d{4}-\d\d-\d\d$/.test(x.due || '') && x.due <= t);
  const low = of('supply').filter(x => x.st === 'low' || x.st === 'none');
  // 한도가 있는 것(복지카드)은 올해 쓴 것만 센다
  const lim = of('pot').filter(x => Number(x.limit)).map(x => {
    const all = of('money').filter(m => m.pot === x.id && String(m.date || '').slice(0, 4) === t.slice(0, 4));
    return { name: x.name, left: Number(x.limit) - sum(all.filter(m => m.type !== 'in')) + sum(all.filter(m => m.type === 'in')) };
  });
  return { pot, due, shop, eat, cal, todo, low, lim, car: car && car.place ? (car.out ? '나가 있음' : [car.place, car.spot].filter(Boolean).join(' ')) : '' };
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

// 어두운 바탕 하나로 둔다(사용자가 고름). 남은 돈은 왼쪽에 크게, 나머지는 이름 위·내용 아래의 칸으로 두 줄씩 놓는다
function build(s, err) {
  const ink = new Color('#f5f1ea'), soft = new Color('#f5f1ea', .6), red = new Color('#ff8a73');
  const w = new ListWidget();
  w.backgroundColor = new Color('#1b1a18');
  w.url = SITE;
  w.setPadding(14, 16, 12, 16);
  // 아이폰이 알아서 정하지만 15분 뒤부터는 다시 불러도 된다고 알려 둔다
  w.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);
  const fam = config.widgetFamily || 'medium', small = fam === 'small', large = fam === 'large';
  // 왼쪽으로 붙는 한 줄
  const line = (to, text, font, color, scale) => {
    const h = to.addStack();
    const t = h.addText(text); t.font = font; t.textColor = color; t.lineLimit = 1; t.minimumScaleFactor = scale || .8;
    h.addSpacer();
    return t;
  };

  const d = new Date(), head = w.addStack();
  head.centerAlignContent();
  try { const ic = head.addImage(SFSymbol.named('house.fill').image); ic.imageSize = new Size(13, 13); ic.tintColor = red; head.addSpacer(5); } catch (e) {}
  const h = head.addText('우리집'); h.font = Font.semiboldSystemFont(13); h.textColor = ink;
  head.addSpacer();
  const stamp = small ? pad(d.getHours()) + ':' + pad(d.getMinutes()) : (d.getMonth() + 1) + '월 ' + d.getDate() + '일 ' + '일월화수목금토'[d.getDay()] + ' · ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  const tm = head.addText(stamp); tm.font = Font.systemFont(11); tm.textColor = soft;
  w.addSpacer(small ? 8 : 10);

  if (err) { const e = w.addText(err); e.font = Font.systemFont(14); e.textColor = ink; w.addSpacer(); return w; }

  const on = shown(), has = k => on.includes(k);
  const some = a => a[0] + (a.length > 1 ? ' 외 ' + (a.length - 1) : '');
  const cells = [];
  if (has('due') && s.due.length) cells.push(['가계부 확인할 것 ' + s.due.length + '개', some(s.due.map(x => x.name)), true]);
  if (has('cal') && s.cal.length) cells.push(['오늘 일정', some(s.cal.map(x => (x.time ? x.time + ' ' : '') + x.title))]);
  if (has('todo') && s.todo.length) cells.push(['오늘 할 일 ' + s.todo.length + '개', some(s.todo.map(x => x.title))]);
  if (has('shop') && s.shop.length) cells.push(['살 것 ' + s.shop.length + '개', some(s.shop.map(x => x.name))]);
  if (has('eat') && s.eat.length) cells.push(['빨리 먹을 것 ' + s.eat.length + '개', some(s.eat.map(x => x.name)), true]);
  if (has('low') && s.low.length) cells.push(['떨어져 가는 것 ' + s.low.length + '개', some(s.low.map(x => x.name))]);
  if (has('lim')) for (const p of s.lim) cells.push([p.name, p.left < 0 ? short(p.left) + ' 넘음' : short(p.left) + ' 남음', p.left < 0]);
  if (has('car') && s.car) cells.push(['주차', s.car]);
  const hero = s.pot && has('money') ? s.pot : null;
  if (!cells.length && !hero) cells.push(['오늘 챙길 것', '없어요']);

  const cell = (to, [k, v, hot], gap) => {
    line(to, k, Font.systemFont(11), soft);
    to.addSpacer(1);
    line(to, v, Font.semiboldSystemFont(15), hot ? red : ink);
    to.addSpacer(gap);
  };
  const big = to => {
    line(to, hero.name + ' 남은 돈', Font.systemFont(11), soft);
    to.addSpacer(2);
    line(to, hero.left < 0 ? short(hero.left) + ' 모자람' : short(hero.left), Font.boldSystemFont(small ? 22 : 27), hero.left < 0 ? red : ink, .6);
    to.addSpacer(2);
    line(to, '이번 달', Font.systemFont(11), soft);
  };

  if (small) {
    if (hero) { big(w); w.addSpacer(8); }
    for (const c of cells.slice(0, hero ? 1 : 3)) cell(w, c, 6);
    w.addSpacer();
    return w;
  }
  // 두 칸: 왼쪽 너비를 정해 두어 오른쪽 칸이 늘 같은 자리에서 시작한다
  const rows = large ? 6 : 3, body = w.addStack();
  body.topAlignContent();
  const L = body.addStack(); L.layoutVertically(); L.size = new Size(150, 0);
  body.addSpacer(12);
  const R = body.addStack(); R.layoutVertically();
  const list = hero ? cells.slice(0, rows) : cells.slice(0, rows * 2);
  if (hero) { big(L); list.forEach(c => cell(R, c, 7)); }
  else if (list.length <= rows) { list.forEach(c => cell(L, c, 7)); R.addSpacer(); }
  else list.forEach((c, i) => cell(i % 2 ? R : L, c, 7));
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
