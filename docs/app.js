'use strict';

const C = window.FRIDGE || {};
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// 사용자가 입력한 값은 HTML에 넣기 전에 반드시 여기를 거친다
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const TABS = ['home', 'set', 'shop', 'stock', 'supply', 'recipes', 'cal', 'todo', 'money'];
// 아래 탭 다섯 개: 오늘, 살림, 계획, 가계부, 우리집(설정). 살림과 계획은 안에서 화면을 오간다
const NAV = { home: ['home'], house: ['shop', 'stock', 'supply', 'recipes'], plan: ['cal', 'todo'], money: ['money'], me: ['set'] };
const GROUPS = Object.keys(NAV);
const groupOf = t => GROUPS.find(g => NAV[g].includes(t));
const WD = '일월화수목금토';
const blank = () => ({ stock: [], shop: [], supply: [], recipes: [], cal: [], money: [], pot: [], todo: [], rule: [], fam: [], car: [] });

let db = blank();
let sess = null;
try { sess = JSON.parse(localStorage.getItem('fridge.s')); } catch {}
let rev = null, loaded = false, pulse = null, refreshing = null, arrived = false;

// 오프라인: 마지막으로 본 내용과 아직 못 올린 변경을 휴대폰에 둔다. 로그아웃하면 지운다
let queue = [], flushing = false, warned = false;
try { queue = JSON.parse(localStorage.getItem('fridge.q')) || []; } catch {}
try {
  const c = JSON.parse(localStorage.getItem('fridge.db'));
  if (c && sess) { db = { ...blank(), ...c }; loaded = true; }
} catch {}
function saveLocal() {
  try { localStorage.setItem('fridge.db', JSON.stringify(db)); localStorage.setItem('fridge.q', JSON.stringify(queue)); } catch {}
}

const st = { tab: 'home', sub: {}, place: '전체', shopKind: 'food', fav: 'all', q: '', day: today(), ym: null, mm: null, pot: '', store: '', showDone: false, allRules: false };

/* 날짜 */
function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function today() { return ymd(new Date()); }
function parse(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
function okDate(s) { return /^\d{4}-\d\d-\d\d$/.test(s || '') ? s : ''; }
function dday(s) { return Math.round((parse(s) - parse(today())) / 864e5); }
function nice(s) { const d = parse(s); return `${d.getMonth() + 1}월 ${d.getDate()}일 ${WD[d.getDay()]}요일`; }
function niceTime(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || ''));
  if (!m) return '';
  const h = Number(m[1]);
  return (h < 12 ? '오전 ' : '오후 ') + (h % 12 || 12) + ':' + m[2];
}
function plus(days) { const d = new Date(); d.setDate(d.getDate() + days); return ymd(d); }

/* 서버 */
async function auth(grant, body) {
  const r = await fetch(`${C.url}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST',
    headers: { apikey: C.key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!r.ok) throw Object.assign(new Error('auth'), { status: r.status });
  const j = await r.json();
  sess = { a: j.access_token, r: j.refresh_token, exp: Date.now() + j.expires_in * 1000 };
  localStorage.setItem('fridge.s', JSON.stringify(sess));
}

async function token() {
  if (!sess) throw new Error('로그인이 필요해요');
  if (Date.now() > sess.exp - 60000) {
    refreshing = refreshing || auth('refresh_token', { refresh_token: sess.r }).finally(() => { refreshing = null; });
    try { await refreshing; }
    catch (e) { if (e.status) signOut(); throw e; }
  }
  return sess.a;
}

async function api(path, opt = {}) {
  const t = await token();
  const r = await fetch(C.url + '/rest/v1/' + path, {
    ...opt,
    headers: { apikey: C.key, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json', ...(opt.headers || {}) }
  });
  if (r.status === 401) { signOut(); throw new Error('401'); }
  if (!r.ok) throw Object.assign(new Error(await r.text()), { http: true, status: r.status });
  const txt = await r.text();
  return txt ? JSON.parse(txt) : null;
}

async function load() {
  const rows = await api('docs?select=kind,id,data');
  // 받는 사이에 이쪽에서 고친 것이 있으면 덮지 않는다. 그때는 받은 것으로 치지 않아 다음에 다시 받는다
  if (queue.length || flushing) return false;
  const n = blank();
  for (const r of rows) if (n[r.kind]) n[r.kind].push({ ...(r.data || {}), id: r.id });
  db = n;
  loaded = true;
  saveLocal();
  render();
  // 처음 한 번만 이 휴대폰 주인을 묻는다. 누가 했는지 남기는 데 쓴다
  try {
    if (!me() && !localStorage.getItem('fridge.asked')) { localStorage.setItem('fridge.asked', '1'); meSheet(null); }
  } catch {}
}

async function poll() {
  if (!sess || document.hidden) return;
  await flush();
  if (queue.length) return;
  try {
    const r = await api('rpc/docs_rev', { method: 'POST', body: '{}' });
    if (r !== rev || !loaded) { if (await load() !== false) rev = r; }
  } catch {}
}

// 변경은 줄을 세워 차례로 올린다. 연결이 끊기면 줄에 남겨 두었다가 다시 올린다
async function flush() {
  if (flushing || !sess) return;
  flushing = true;
  try {
    while (queue.length) {
      const op = queue[0];
      let net = false;
      try {
        if (op.m === 'del') await api(`docs?kind=eq.${op.kind}&id=eq.${encodeURIComponent(op.id)}`, { method: 'DELETE' });
        else if (op.m === 'delm') await api(`docs?kind=eq.${op.kind}&id=in.(${op.ids.map(encodeURIComponent).join(',')})`, { method: 'DELETE' });
        else await api('docs?on_conflict=kind,id', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(op.rows)
        });
      } catch (e) {
        // 서버가 잠깐 아픈 것(5xx, 429)은 연결이 끊긴 것처럼 줄에 남겨 다시 올린다. 내용이 틀려 거절된 것(4xx)만 버린다
        if (e.http && e.status < 500 && e.status !== 429) { toast('저장하지 못했어요. 다시 적어 주세요'); rev = null; }
        else net = true;
      }
      if (net) {
        if (!warned) { warned = true; toast('연결되면 올릴게요'); }
        break;
      }
      queue.shift();
      saveLocal();
    }
    if (!queue.length) warned = false;
  } finally { flushing = false; }
}

function put(kind, it) {
  const a = db[kind], i = a.findIndex(x => x.id === it.id);
  if (i < 0) a.push(it); else a[i] = it;
  render();
  const { id, ...data } = it;
  queue.push({ m: 'put', rows: [{ kind, id, data }] });
  saveLocal();
  flush();
}

function del(kind, id) {
  db[kind] = db[kind].filter(x => x.id !== id);
  render();
  queue.push({ m: 'del', kind, id });
  saveLocal();
  flush();
}

// 여러 개를 한 번에 지운다(요청도 한 번)
function delMany(kind, ids) {
  if (!ids.length) return;
  const gone = new Set(ids);
  db[kind] = db[kind].filter(x => !gone.has(x.id));
  render();
  for (let i = 0; i < ids.length; i += 100) queue.push({ m: 'delm', kind, ids: ids.slice(i, i + 100) });
  saveLocal();
  flush();
}

function signOut() {
  sess = null; rev = null; loaded = false; arrived = false; db = blank(); queue = [];
  localStorage.removeItem('fridge.s'); localStorage.removeItem('fridge.db'); localStorage.removeItem('fridge.q');
  closeSheet();
  show();
}

/* 그리기 */
function match(s) { return !st.q || String(s || '').toLowerCase().includes(st.q.toLowerCase()); }
// 빈 화면에는 직접 그린 그림이 작게 움직인다. 할 일을 다 했을 때는 가족 얼굴이 폴짝거린다
function art(kind) {
  const big = (key, cls) => IC[key].replace('class="ic"', `class="ic big ${cls}"`).replace('width="22" height="22"', 'width="56" height="56"');
  if (kind === 'todo') return db.fam.length ? `<span class="hops">${db.fam.map(f => face(f.face, 46)).join('')}</span>` : big('todo', 'bob');
  if (kind === 'shop') return big('shop', 'wig');
  if (kind === 'stock') return big('stock', 'bob');
  if (kind === 'supply') return big('supply', 'wig');
  if (kind === 'money') return big('money', 'flip');
  if (kind === 'recipes') return '<span class="heart on beat"></span>';
  return '';
}
function empty(msg, kind) {
  if (st.q) return '<li class="none">찾는 게 없어요</li>';
  return `<li class="none art">${kind ? art(kind) : ''}<span>${msg}</span></li>`;
}
function urgent() { return db.stock.filter(x => okDate(x.exp) && dday(x.exp) <= 3); }

function expText(s) {
  const d = dday(s);
  if (d < 0) return [`${-d}일 지남`, true];
  if (d === 0) return ['오늘까지', true];
  if (d <= 3) return [`${d}일 남음`, true];
  const p = parse(s);
  return [`${p.getMonth() + 1}월 ${p.getDate()}일까지`, false];
}

function rStock() {
  const key = x => okDate(x.exp) || '9';
  const a = db.stock
    .filter(x => (st.place === '전체' || x.place === st.place) && match(x.name))
    .sort((x, y) => key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : String(x.name).localeCompare(String(y.name), 'ko'));
  return a.map(x => {
    const e = okDate(x.exp) ? expText(x.exp) : null;
    const rest = [e && !e[1] ? e[0] : '', st.place === '전체' ? x.place : '', x.memo].filter(Boolean).map(esc).join(' · ');
    const hot = e && e[1] ? `<span class="red">${esc(e[0])}</span>${rest ? '<span class="soft"> · </span>' : ''}` : '';
    return `<li data-id="${esc(x.id)}">${pic(x.name, 'plate')}<button type="button" class="txt" data-do="edit"><b>${esc(x.name)}</b><small>${hot}${rest ? `<span class="soft">${rest}</span>` : ''}</small></button><span class="qty">${esc(x.qty)}</span></li>`;
  }).join('') || empty('아직 없어요. 아래 + 를 눌러 넣어 보세요', 'stock');
}

// 살 것은 어디서 살지(가게)로 묶는다. 가게도 고정 목록이 아니다: 기본 다섯 곳에 더해, 항목에 적힌 이름이 곧 가게가 된다
const STORES = ['쿠팡', '트레이더스', '코스트코', '노브랜드', '이마트'];
function shopStores() {
  const used = new Set(db.shop.map(x => x.store).filter(Boolean));
  return STORES.concat([...used].filter(s => !STORES.includes(s)).sort((a, b) => a.localeCompare(b, 'ko')));
}
function rShop() {
  const a = db.shop.filter(x => match(x.name)).sort((x, y) => (!!x.done - !!y.done) || ((x.at || 0) - (y.at || 0)));
  const row = x => `<li data-id="${esc(x.id)}" class="${x.done ? 'done' : ''}"><button type="button" class="chk ${x.done ? 'on' : ''} ${pulse === x.id ? 'squash' : ''}" data-do="check" aria-label="샀어요"></button>${pic(x.name, x.kind === 'supply' ? 'box' : 'plate')}<button type="button" class="txt" data-do="edit"><b>${esc(x.name)}</b><small class="soft">${x.kind === 'supply' ? '생필품' : ''}</small></button></li>`;
  const groups = shopStores().map(s => [s, a.filter(x => x.store === s)]).concat([['어디서든', a.filter(x => !x.store)]]);
  const shown = groups.filter(g => g[1].length);
  // 가게를 하나도 안 정했으면 머리글 없이 한 묶음으로 보여 준다
  if (shown.length === 1 && shown[0][0] === '어디서든') return shown[0][1].map(row).join('');
  return shown.map(([s, items]) => `<li class="head">${esc(s)}</li>` + items.map(row).join('')).join('') || empty('살 것이 없어요', 'shop');
}

const ST = { ok: '충분', low: '조금 남음', none: '없음' };
// 생필품 상태는 글자 대신 통에 남은 양으로 그린다
function jar(s) {
  const h = s === 'none' ? 0 : s === 'low' ? 3.5 : 9.5;
  return `<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M9.5 2.5h5v3L17 8v12a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 20V8l2.5-2.5z"/>${h ? `<rect class="fill" x="9" y="${19.5 - h}" width="6" height="${h}" rx="1"/>` : ''}</svg>`;
}
function rSupply() {
  const rank = { none: 0, low: 1, ok: 2 };
  const a = db.supply.filter(x => match(x.name))
    .sort((x, y) => ((rank[x.st] ?? 2) - (rank[y.st] ?? 2)) || String(x.name).localeCompare(String(y.name), 'ko'));
  const row = x => {
    const s = ST[x.st] ? x.st : 'ok';
    return `<li data-id="${esc(x.id)}">${pic(x.name, 'box')}<button type="button" class="txt" data-do="edit"><b>${esc(x.name)}</b><small class="soft">${esc(x.memo)}</small></button><button type="button" class="state ${s === 'none' ? 'out' : s} ${pulse === x.id ? 'squash' : ''}" data-do="cycle" aria-label="${ST[s]}">${jar(s)}</button></li>`;
  };
  return supplyCats().map(c => {
    const items = a.filter(x => supplyCat(x) === c);
    return items.length ? `<li class="head">${esc(c)}</li>` + items.map(row).join('') : '';
  }).join('') || empty('휴지, 세제처럼 떨어지면 곤란한 것을 적어 두세요', 'supply');
}

function rRecipes() {
  const a = db.recipes.filter(x => (st.fav === 'all' || x.fav) && (match(x.title) || match(x.ing)))
    .sort((x, y) => (!!y.fav - !!x.fav) || String(x.title).localeCompare(String(y.title), 'ko'));
  return a.map(x => {
    const sub = [x.cat, x.min ? x.min + '분' : ''].filter(Boolean).map(esc).join(' · ');
    return `<li data-id="${esc(x.id)}"><button type="button" class="txt" data-do="view"><b>${esc(x.title)}</b><small class="soft">${sub}</small></button><button type="button" class="heart ${x.fav ? 'on' : ''} ${pulse === x.id ? 'fill' : ''}" data-do="fav" aria-label="좋아하는 것" aria-pressed="${!!x.fav}"></button></li>`;
  }).join('') || empty(st.fav === 'fav' ? '하트를 눌러 모아 보세요' : '자주 해 먹는 것부터 적어 보세요', 'recipes');
}

// 오늘 일정 중 시작하고 한 시간이 지난 것은 지난 일정으로 본다(끝나는 시간을 따로 받지 않는다)
function calPast(x) {
  if (x.date !== today() || !/^\d\d:\d\d$/.test(x.time || '')) return false;
  const n = new Date();
  return n.getHours() * 60 + n.getMinutes() >= Number(x.time.slice(0, 2)) * 60 + Number(x.time.slice(3)) + 60;
}
// 해마다 돌아오는 일정(생일, 기념일). 따로 고르지 않아도 제목에 생일·기념일이 있으면 해마다로 본다. 처음 날짜 뒤로 매년 같은 날에 뜬다
function yearly(x) { return okDate(x.date) && (x.rep === 'year' || (x.rep !== 'once' && /생일|생신|기념일/.test(x.title || ''))); }
function calOn(d) { return db.cal.filter(x => x.date === d || (yearly(x) && x.date < d && x.date.slice(5) === d.slice(5))).map(x => x.date === d ? x : { ...x, date: d, since: x.date }); }
// 그날(from)부터 가장 가까운 날로 옮긴 일정
function calNext(x, from) {
  if (!yearly(x) || x.date >= from) return x;
  const y = Number(from.slice(0, 4)), d = y + x.date.slice(4);
  return { ...x, date: d < from ? (y + 1) + x.date.slice(4) : d, since: x.date };
}
// 일정 옆 그림: 제목의 낱말로 고른다. 직접 그린 것이고 이모지는 쓰지 않는다
const EV_PICS = {
  cake: '<path d="M5 20v-7h14v7z" fill="#ffe1e6"/><path d="M5 16c2 1.6 3-1.2 4.700 0s2.600 1.400 4.600 0 2.700-1.400 4.700 0M12 13V9.500M3.500 20h17"/><path d="M12 5.200c1 1 1 2 0 2.700-1-.7-1-1.700 0-2.700z" fill="#ffd166"/>',
  heart: '<path d="M12 19.500C6 15.500 4 12.400 4 9.600A4 4 0 0 1 12 8a4 4 0 0 1 8 1.600c0 2.800-2 5.900-8 9.900z" fill="#ffe1e6"/>',
  hosp: '<rect x="4.500" y="5" width="15" height="15" rx="3" fill="#e3f4ea"/><path d="M12 9v7M8.500 12.500h7"/>',
  church: '<path d="M8 20v-8.500l4-4 4 4V20z" fill="#eee8fb"/><path d="M12 2.800v4.700M10.300 4.500h3.400M8 13l-3.500 2v5M16 13l3.500 2v5M3.500 20h17M10.800 20v-3a1.200 1.200 0 0 1 2.400 0v3"/>',
  plane: '<path d="M3.500 13.200 20 5.500l-4.200 13-3.600-5.200z" fill="#e3effc"/><path d="M12.200 13.300 20 5.500"/>',
  gym: '<rect x="3.500" y="8.500" width="3.200" height="7" rx="1.200" fill="#e3effc"/><rect x="17.300" y="8.500" width="3.200" height="7" rx="1.200" fill="#e3effc"/><path d="M6.700 12h10.600"/>',
  work: '<rect x="4" y="8" width="16" height="11" rx="2.500" fill="#f1e7d8"/><path d="M9 8V6.500A1.500 1.500 0 0 1 10.500 5h3A1.500 1.500 0 0 1 15 6.500V8M4 13h16"/>',
  meal: '<path d="M4 12h16a8 8 0 0 1-16 0z" fill="#fff0d6"/><path d="M9 20h6M8.500 9c0-1.200 1-1.300 1-2.500M12.500 9c0-1.200 1-1.300 1-2.500M16.500 9c0-1.200 1-1.300 1-2.500"/>',
  etc: '<circle cx="12" cy="12" r="7.500" fill="#f1e7d8"/><path d="M12 8v4.200l2.600 1.600"/>'
};
const EV_WORDS = [['cake', /생일|생신|돌잔치/], ['heart', /기념일|데이트/], ['hosp', /병원|진료|검진|치과|안과|라식|난임|산부인과|주사|접종|약국|수술/], ['church', /예배|교회|성당|미사|기도|수련회|성경/], ['plane', /여행|비행|공항|출장|휴가|출국|귀국/], ['gym', /운동|헬스|필라테스|요가|러닝|수영|등산|골프|테니스/], ['work', /회사|회의|출근|면접|미팅|야근|워크숍/], ['meal', /식사|저녁|점심|아침|브런치|밥|약속|모임|회식|파티|집들이/]];
function evPic(title) { const k = EV_WORDS.find(([, re]) => re.test(title || '')); return `<svg class="pic" viewBox="0 0 24 24" aria-hidden="true">${EV_PICS[k ? k[0] : 'etc'].replace(/(\.\d)00/g, '$1')}</svg>`; }
function calRow(x, withDate) {
  const past = calPast(x);
  const sub = [past ? '지남' : '', withDate ? nice(x.date) : '', niceTime(x.time), x.place, x.who, x.memo, yearly(x) ? '해마다' : ''].filter(Boolean).map(esc).join(' · ');
  return `<li data-id="${esc(x.id)}" class="${past ? 'past' : ''}">${withDate ? '' : evPic(x.title)}<button type="button" class="txt" data-do="edit"><b>${esc(x.title)}</b><small class="soft">${sub}</small></button>${x.who === '같이' ? db.fam.map(f => face(f.face, 26)).join('') : faceOf(x.who, 30)}</li>`;
}

// 날짜의 하트(2027-01-01, 사용자 요청): 날마다 빈 하트나 꽉 찬 하트를 하나 붙인다. 뜻은 둘이 정한다
// 새 종류를 만들지 않고 cal의 정해 둔 한 줄(날짜 없는 줄이라 일정 목록·알림·위젯에 뜨지 않는다)의 days에 날짜마다 o(빈)·f(꽉 찬)로 둔다
const HEART_ID = '00000000-0000-4000-8000-00000000ea27';
function hearts() { const h = db.cal.find(x => x.id === HEART_ID); return h && h.days && typeof h.days === 'object' ? h.days : {}; }
function heartSvg(v, cls) { return `<svg class="${cls} ${v === 'f' ? 'f' : v === 'o' ? 'o' : ''}" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20C6 16 3.5 12.7 3.5 9.5A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 8.5 1.900c0 3.200-2.500 6.500-8.500 10.500z"/></svg>`.replace(/(\.\d)00/g, '$1'); }
function heartMark(hs, s) { return hs[s] === 'o' || hs[s] === 'f' ? heartSvg(hs[s], 'hm') : ''; }
function heartCycle(day) {
  const days = { ...hearts() }, next = days[day] === 'o' ? 'f' : days[day] === 'f' ? '' : 'o';
  if (next) days[day] = next; else delete days[day];
  put('cal', { id: HEART_ID, days });
  const hb = $('#heartBtn svg');
  if (hb && hb.animate && !calm.matches) {
    hb.animate([{ transform: 'scale(.6)' }, { transform: 'scale(1.25)' }, { transform: 'none' }], { duration: 320, easing: 'ease-out' });
    if (next === 'f') { const r = hb.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height / 2, 8); }
  }
  toast(next === 'o' ? '빈 하트를 붙였어요' : next === 'f' ? '꽉 찬 하트로 바꿨어요' : '하트를 뗐어요');
}

function rCal() {
  const [y, m] = st.ym;
  const first = new Date(y, m, 1).getDay(), days = new Date(y, m + 1, 0).getDate();
  const marks = dayMarks();
  const t = today(), hs = hearts(), hv = hs[st.day] === 'o' || hs[st.day] === 'f' ? hs[st.day] : '';
  let h = [...WD].map(w => `<span>${w}</span>`).join('') + '<b></b>'.repeat(first);
  for (let d = 1; d <= days; d++) {
    const s = ymd(new Date(y, m, d));
    h += `<button type="button" data-day="${s}" class="${s === t ? 'today' : ''} ${s === st.day ? 'sel' : ''} ${marks.has(s) ? 'has' : ''} ${marks.pay.has(s) ? 'pay' : ''}"><i>${d}</i>${heartMark(hs, s)}</button>`;
  }
  $('#grid').innerHTML = h;
  // 고른 날 제목 옆의 하트: 누를 때마다 없음 → 빈 하트 → 꽉 찬 하트 → 없음
  $('#dayTitle').innerHTML = `<span>${st.day === t ? '오늘' : esc(nice(st.day))}</span><button type="button" id="heartBtn" aria-label="${hv === 'f' ? '꽉 찬 하트' : hv === 'o' ? '빈 하트' : '하트 없음'}, 누르면 바뀌어요">${heartSvg(hv, 'hb')}</button>`;

  const byTime = (a, b) => String(a.time || '').localeCompare(String(b.time || ''));
  const ev = calOn(st.day).sort(byTime).map(x => calRow(x, false));
  const ex = db.stock.filter(x => x.exp === st.day).map(x => `<li><span class="txt"><b>${esc(x.name)}</b><small class="red">유통기한</small></span></li>`);
  const sd = parse(st.day), sym = [sd.getFullYear(), sd.getMonth()];
  const ru = db.rule.filter(r => ruleDate(r, sym) === st.day).map(r => ruleRow(r, sym, 'li'));
  $('#l-cal').innerHTML = loaded ? ev.concat(ru, ex).join('') : '';
  $('#l-caltodo').innerHTML = db.todo.filter(x => x.due === st.day).sort((a, b) => !!a.done - !!b.done).map(todoRow).join('');

  const next = db.cal.map(x => calNext(x, t)).filter(x => okDate(x.date) && x.date > t && x.date !== st.day)
    .sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : byTime(a, b)).slice(0, 5);
  $('#nextTitle').hidden = !next.length;
  $('#l-next').innerHTML = next.map(x => calRow(x, true)).join('');
}

function title() {
  const left = db.shop.filter(x => !x.done).length;
  const low = db.supply.filter(x => x.st === 'low' || x.st === 'none').length;
  const u = urgent().length;
  const open = db.todo.filter(x => !x.done);
  $('#n-house').textContent = left || '';
  $('#n-plan').textContent = (calOn(today()).filter(x => !calPast(x)).length + open.filter(x => okDate(x.due) && x.due <= today()).length) || '';
  if (!loaded) return '우리집';
  switch (st.tab) {
    case 'home': return nice(today());
    case 'set': return '우리집';
    case 'stock': return db.stock.length ? `식품 ${db.stock.length}가지` : '식품';
    case 'shop': return left ? `살 것 ${left}개` : '살 것 없음';
    case 'supply': return db.supply.length ? `생필품 ${db.supply.length}가지` : '생필품';
    case 'recipes': return db.recipes.length ? `레시피 ${db.recipes.length}개` : '레시피';
    case 'todo': return open.length ? `할 일 ${open.length}개` : '할 일을 다 했어요';
    // 제목에 쓴 돈을 붙였더니 무슨 숫자인지 모르겠다는 사용자 의견으로 달만 남겼다. 쓴 돈은 아래 월급 면에 이름과 함께 있다
    case 'money': return `${st.mm[0] === new Date().getFullYear() ? '' : st.mm[0] + '년 '}${st.mm[1] + 1}월 가계부`;
    default: return `${st.ym[0]}년 ${st.ym[1] + 1}월`;
  }
}

/* 가계부. 금액과 분류만 적는다. 계좌번호, 카드번호는 저장하지 않는다 */
const CATS = ['식비', '장보기', '생활', '교통', '주거', '의료', '여가', '경조사', '기타'];
const GUESS = {
  식비: /점심|저녁|아침|밥|식당|커피|카페|배달|치킨|피자|술|빵|간식|외식|야식/,
  장보기: /마트|장보|쿠팡|컬리|시장|편의점|이마트|코스트코/,
  생활: /다이소|세제|휴지|미용|옷|세탁|택배|가구|가전/,
  교통: /버스|지하철|택시|주유|기름|주차|기차|ktx|톨/i,
  주거: /월세|관리비|전기|가스|수도|인터넷|통신|휴대폰|보험|대출|이자/,
  의료: /병원|약국|약|치과|한의원|검진/,
  여가: /영화|여행|책|게임|운동|헬스|구독|넷플|공연|숙소/,
  경조사: /축의|부의|조의|선물|용돈|생신|생일|돌잔치/
};
function won(n) { return Math.round(Number(n) || 0).toLocaleString('ko-KR') + '원'; }
// 환율: 하루에 두 번쯤 받아 이 휴대폰에 둔다. 받을 때 금액이나 이름은 보내지 않는다. 못 받으면 창에서 손으로 적는다
let fx = (() => { try { return JSON.parse(localStorage.getItem('fridge.fx')) || {}; } catch { return {}; } })();
async function fxLoad() {
  if (fx.rate && Date.now() - fx.at < 12 * 3600e3) return;
  try {
    const j = await (await fetch('https://open.er-api.com/v6/latest/USD')).json(), v = Number(j && j.rates && j.rates.KRW);
    if (v > 500 && v < 5000) {
      fx = { rate: Math.round(v * 10) / 10, at: Date.now() };
      try { localStorage.setItem('fridge.fx', JSON.stringify(fx)); } catch {}
      if (st.tab === 'money') render();
    }
  } catch {}
}
function dec(s) { return Number(String(s ?? '').replace(/[^\d.]/g, '')) || 0; }
function usd(n) { return '$' + (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 }); }
// 큰 돈은 억·만으로 줄여 읽는다
function eok(n) {
  n = Math.round(Number(n) || 0);
  const a = Math.abs(n), e = Math.floor(a / 1e8), m = Math.floor(a % 1e8 / 1e4);
  return a < 1e4 ? won(n) : (n < 0 ? '-' : '') + [e ? e + '억' : '', m ? m.toLocaleString('ko-KR') + '만' : ''].filter(Boolean).join(' ') + ' 원';
}
// 금액 칸 아래의 원·달러 고르기. 달러를 고르면 환율 칸과 원화로 얼마인지가 보인다
function fxPart(isUsd, rate) {
  return pick('cur', [['krw', '원'], ['usd', '달러']], isUsd ? 'usd' : 'krw') +
    `<div id="fxbox" ${isUsd ? '' : 'hidden'}>${field('1달러에 몇 원', 'rate', rate || fx.rate || '', 'inputmode="decimal" placeholder="1340"')}<p id="fxsum" class="say"></p></div>`;
}
function fxSum() {
  const box = $('#fxbox'), sv = $('#svsum');
  // 모아 둔 돈 창: 달러로 적으면 원화로 얼마인지 바로 보여 준다
  if (sv) {
    const v = values(), on = v.cur === 'usd', inp = $('#sheet [name="amt"]'), d = dec(v.amt);
    if (inp) inp.setAttribute('inputmode', on ? 'decimal' : 'numeric');
    sv.hidden = !on;
    if (on) sv.innerHTML = !fx.rate ? '환율을 못 받아 원화로는 나중에 보여요' : d ? `${usd(d)}는 <b>${won(d * fx.rate)}</b><span class="soft"> · 1달러 ${won(fx.rate)}</span>` : `<span class="soft">오늘 1달러 ${won(fx.rate)}</span>`;
  }
  if (!box) return;
  const v = values(), on = v.cur === 'usd', inp = $('#sheet [name="amt"]');
  box.hidden = !on;
  // 숫자 자판에는 소수점이 없어서 달러일 때는 소수점 있는 자판을 띄운다
  if (inp) inp.setAttribute('inputmode', on ? 'decimal' : 'numeric');
  if (!on) return;
  const d = dec(v.amt), r = dec(v.rate);
  $('#fxsum').innerHTML = !r ? '환율을 적어 주세요' : d ? `${usd(d)}는 <b>${won(d * r)}</b>` : fx.rate && r === fx.rate ? '오늘 환율이에요. 실제 환율로 고쳐도 돼요' : '';
}
// 창에서 받은 값을 원화로. 달러면 달러 금액과 환율도 같이 돌려준다
function fxAmt(v, krw) {
  if (v.cur !== 'usd') return { amt: krw, usd: '', rate: '' };
  const d = dec(v.amt), r = dec(v.rate);
  return { amt: Math.round(d * r), usd: d || '', rate: r || '' };
}
function sum(a) { return a.reduce((s, x) => s + (Number(x.amt) || 0), 0); }
function inMonth(x, ym) { return okDate(x.date) && x.date.slice(0, 7) === ym[0] + '-' + String(ym[1] + 1).padStart(2, '0'); }
function num(s) { return Math.round(Number(String(s ?? '').replace(/[^\d.]/g, '')) || 0); }
function me() { try { return localStorage.getItem('fridge.me') || ''; } catch { return ''; } }

function parseMoney(s) {
  const re = /([+-]?)(\d[\d,]*(?:\.\d+)?)\s*(만|천)?\s*원?/g;
  let m, last = null;
  while ((m = re.exec(s))) last = m;
  if (!last) return null;
  const amt = Math.round(parseFloat(last[2].replace(/,/g, '')) * (last[3] === '만' ? 10000 : last[3] === '천' ? 1000 : 1));
  if (!amt) return null;
  const memo = (s.slice(0, last.index) + ' ' + s.slice(last.index + last[0].length)).replace(/\s+/g, ' ').trim();
  return { amt, memo, plus: last[1] === '+' };
}
// 가계부 분류 그림. 항목 그림(PICS)과 같은 방식으로 직접 그렸다
const CAT_PICS = {
  식비: () => PICS.rice,
  장보기: () => '<path d="M4.5 10h15l-1.6 9.5H6.1z" fill="#ffe3d6"/><path d="M8.5 10l2.5-5.5M15.5 10 13 4.5M10 13.5v2.5M14 13.5v2.5"/>',
  생활: () => PICS.tissue,
  교통: () => '<rect x="5" y="4.5" width="14" height="13" rx="2.5" fill="#e3effc"/><path d="M5 11h14M8 17.5v2M16 17.5v2"/><circle cx="8.6" cy="14.3" r="0.9" fill="currentColor" stroke="none"/><circle cx="15.4" cy="14.3" r="0.9" fill="currentColor" stroke="none"/>',
  주거: () => '<path d="M4.5 11 12 4.5l7.5 6.5v8.5h-15z" fill="#fff1c9"/><path d="M10 19.5v-5h4v5"/>',
  의료: () => '<rect x="4.5" y="7" width="15" height="12.5" rx="2.5" fill="#ffe1e1"/><path d="M9.5 7V4.8h5V7M12 10.5V16M9.2 13.2h5.6"/>',
  여가: () => '<path d="M4 8h16v3a1.8 1.8 0 0 0 0 3.6v2.9H4v-2.9a1.8 1.8 0 0 0 0-3.6z" fill="#efe3ff"/><path d="M14.5 8.6v1.6M14.5 12v1.6M14.5 15.4v1.6"/>',
  카드값: () => '<rect x="3.5" y="6" width="17" height="12" rx="2.5" fill="#e3effc"/><path d="M3.5 10h17M7 14.5h4"/>',
  고정비: () => CAT_PICS.주거(),
  구독: () => '<rect x="4" y="5.5" width="16" height="11.5" rx="2.5" fill="#ffe1e1"/><path d="M10.5 9v4.6l4-2.3zM8.5 20h7"/>',
  '저축·용돈': () => '<path d="M5 11.5c0-3 3-5 7-5s7 2 7 5c0 2-1.2 3.5-3 4.4V18h-2.5v-1.2h-3V18H8v-2.1c-1.8-.9-3-2.4-3-4.4z" fill="#ffe9ef"/><path d="M10.5 6.7h3M16 10.8h.01"/>',
  경조사: () => '<rect x="4" y="6.5" width="16" height="12" rx="2" fill="#ffe9ef"/><path d="M4.6 7.6 12 13l7.4-5.4"/>',
};
function catPic(c) { return `<svg class="pic" viewBox="0 0 24 24" aria-hidden="true">${(CAT_PICS[c] || (() => PICS.box))()}</svg>`; }
function guessCat(memo) {
  for (const c in GUESS) if (GUESS[c].test(memo)) return c;
  return '기타';
}

/* 매달 정해진 것: 한 번 등록하면 달력에 뜨고, 그날 한 번 눌러 가계부에 적는다 */
// 쉬는 날(관공서 공휴일 가운데 평일인 날). 2027년은 월력요항, 2028년은 현행 규정으로 셈한 것이라 임시공휴일은 없다
const HOLI = new Set(('2026-12-25 2027-01-01 2027-02-08 2027-02-09 2027-03-01 2027-05-03 2027-05-05 2027-05-13 2027-07-19 2027-08-16 2027-09-14 2027-09-15 2027-09-16 2027-10-04 2027-10-11 2027-12-27 ' +
  '2028-01-26 2028-01-27 2028-01-28 2028-03-01 2028-04-12 2028-05-01 2028-05-02 2028-05-05 2028-06-06 2028-07-17 2028-08-15 2028-10-02 2028-10-03 2028-10-04 2028-10-05 2028-10-09 2028-12-25').split(' '));
function offDay(d) { return d.getDay() === 0 || d.getDay() === 6 || HOLI.has(ymd(d)); }
function ymKey(ym) { const d = new Date(ym[0], ym[1], 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
// 들어오는 돈(월급)은 그날이 주말이나 공휴일이면 앞 평일로 당긴다. 나가는 돈은 그대로 둔다
function ruleDate(r, ym) {
  const last = new Date(ym[0], ym[1] + 1, 0).getDate();
  const d = new Date(ym[0], ym[1], Math.min(Math.max(1, Number(r.day) || 1), last));
  if (r.type === 'in') while (offDay(d)) d.setDate(d.getDate() - 1);
  return ymd(d);
}
// 날짜를 고쳐 적으면 다른 달로 넘어갈 수 있어, 어느 달 몫인지(for)를 같이 남긴다
function rulePaid(r, ym) { const k = ymKey(ym); return db.money.find(x => x.rule === r.id && (x.for ? x.for === k : inMonth(x, ym))); }
// 이번 달은 안 나가는 줄(모아 둔 돈으로 냈거나 청구가 없는 달)은 건너뛴 달을 rule.skip에 남긴다
function ruleSkip(r, ym) { return Array.isArray(r.skip) && r.skip.includes(ymKey(ym)); }
// 카드로 내는 것(관리비, 정수기, 구독)은 그 카드값 안에 들어 있다. 따로 확인하지 않고 쓴 돈에도 두 번 세지 않는다
// 카드로 쓴 것(money.card): 내역에는 남지만 쓴 돈·남은 돈 셈에는 넣지 않는다. 돈은 그 카드값을 확인할 때 한 번만 센다
// 한 건씩 적는 카드는 실적을 채워야 하는 카드뿐이다(사용자가 정함). 다른 카드는 카드값만 확인한다
function cardRules() { return db.rule.filter(r => r.type !== 'in' && r.perf); }
// 그 카드로 이번 달에 쓴 것: 한 건씩 적은 것과, 그 카드로 내는 정해진 것 중 금액을 아는 것
function cardUse(r, ym) { return cardSpent(r.id, ym) + sum(db.rule.filter(x => x.card === r.id && x.id !== r.id && x.type !== 'in' && !ruleSkip(x, ym))); }
function cardOf(x) { return x.card ? db.rule.find(r => r.id === x.card) : undefined; }
function cardSpent(id, ym) { return sum(db.money.filter(x => x.card === id && x.type !== 'in' && inMonth(x, ym))); }
function viaCard(r) { return r.card && r.type !== 'in' ? db.rule.find(x => x.id === r.card && x.id !== r.id && x.type !== 'in') : undefined; }
function ruleDone(r, ym) { return !!rulePaid(r, ym) || ruleSkip(r, ym) || !!viaCard(r); }
// 정해진 금액이 없는 통장(월급)의 한 달: 들어온 돈, 나간 돈, 남은 돈, 아직 나갈 정해진 것
// 한도가 있는 것(복지카드)은 해마다 1월 1일에 새로 시작한다. 그 해에 쓴 것만 센다
function limUsed(p, year) {
  const all = db.money.filter(x => x.pot === p.id && String(x.date || '').slice(0, 4) === String(year));
  return sum(all.filter(x => x.type !== 'in')) - sum(all.filter(x => x.type === 'in'));
}
function potMonth(p, ym) {
  const now = new Date(), nowYm = [now.getFullYear(), now.getMonth()];
  const ahead = ymKey(ym) >= ymKey(nowYm), isNow = ymKey(ym) === ymKey(nowYm);
  const gap = s => Math.round((parse(s) - parse(today())) / 864e5);
  const cur = db.money.filter(x => x.pot === p.id && inMonth(x, ym));
  const pin = sum(cur.filter(x => x.type === 'in')), pout = sum(cur.filter(x => x.type !== 'in'));
  const first = db.pot.find(x => !Number(x.limit));
  const mine = r => r.pot ? r.pot === p.id : first && first.id === p.id;
  const ru = db.rule.find(r => r.type === 'in' && mine(r));
  // 월급날이 지났는데 안 적혀 있으면 손으로 적었을 수 있으니 미리 넣지 않는다
  const due = ru && ahead && !ruleDone(ru, ym) && gap(ruleDate(ru, ym)) >= 0 ? Number(ru.amt) || 0 : 0;
  const wait = ahead ? db.rule.filter(r => r.type !== 'in' && mine(r) && !ruleDone(r, ym)) : [];
  const up = sum(wait), unk = wait.filter(r => !Number(r.amt)).length;
  const have = pin + due, left = have - pout;
  const days = new Date(nowYm[0], nowYm[1] + 1, 0).getDate() - now.getDate() + 1;
  return { ru, pin, pout, due, have, left, up, unk, free: left - up, days, isNow, gap };
}
function payRule(r, ym, ev) {
  if (ruleDone(r, ym)) return;
  const type = r.type === 'in' ? 'in' : 'out';
  // 달러 카드는 달러로 적으면 원화로 바꿔 넣는다. 한 번 달러로 적은 줄은 다음에도 달러로 열린다
  const isUsd = r.cur === 'usd' || (r.cur !== 'krw' && /달러/.test(r.memo || ''));
  const skip = () => { undoable(`${r.name}, ${ym[1] + 1}월은 낼 것 없음으로 해 뒀어요`, () => { put('rule', { ...r, skip: [...(Array.isArray(r.skip) ? r.skip : []), ymKey(ym)].slice(-24) }); }); };
  sheet(`<h2>${esc(r.name)} 확인</h2>
    ${field('금액', 'amt', isUsd ? '' : r.amt || '', 'inputmode="numeric" required')}
    ${fxPart(isUsd)}
    ${field(type === 'in' ? '들어온 날' : '나간 날', 'date', ruleDate(r, ym), 'type="date" required')}
    ${(() => { const pm = new Date(ym[0], ym[1] - 1, 1), a = cardSpent(r.id, [pm.getFullYear(), pm.getMonth()]), b = cardSpent(r.id, ym); return a || b ? `<p class="hint soft">카드로 적어 둔 것: ${pm.getMonth() + 1}월 ${won(a)} · ${ym[1] + 1}월 ${won(b)}</p>` : ''; })()}
    <div class="acts"><button class="main mag">확인</button><button type="button" data-act="skip">이번 달은 없음</button></div>`, ev, {
    msg: '',
    skip,
    save: v => {
      const f = fxAmt(v, num(v.amt)), amt = f.amt, date = okDate(v.date) || ruleDate(r, ym);
      // 0을 적고 확인을 누르면 "이번 달은 없음"과 같다(낼 돈이 없는 달에 0원을 적으려다 막힌다는 사용자 의견)
      if (!amt && /^[0\s.,원$]+$/.test(String(v.amt || '')) && /0/.test(v.amt)) { skip(); return; }
      if (!amt) { toast(v.cur === 'usd' ? '달러 금액과 환율을 적어 주세요' : '금액을 적어 주세요'); return false; }
      undoable(`${r.name} ${type === 'in' ? '+' : ''}${won(amt)} 확인했어요`, () => {
        const c = v.cur === 'usd' ? 'usd' : 'krw';
        if ((r.cur || '') !== c && (c === 'usd' || r.cur)) put('rule', { ...r, cur: c });
        put('money', { id: crypto.randomUUID(), type, amt, ...(f.usd ? { usd: f.usd, rate: f.rate } : {}), memo: r.name, cat: type === 'in' ? '' : guessCat(r.name), date, pot: r.pot || '', who: me(), rule: r.id, for: ymKey(ym), at: Date.now() });
        // 적금처럼 모으는 줄은 적은 만큼 모아 둔 돈에 더한다(되돌리기로 같이 돌아간다)
        const sp = budPot(), sa = type !== 'in' && r.save ? saves().find(x => x.id === r.save) : null, add = sa ? (sa.cur === 'usd' ? Number(f.usd) || 0 : amt) : 0;
        if (add) put('pot', { ...sp, saves: saves().map(x => x.id === sa.id ? { ...x, prev: Number(x.amt) || 0, amt: (Number(x.amt) || 0) + add, at: Date.now() } : x) });
        const t = today(), rest = db.rule.filter(x => !ruleDone(x, ym) && ruleDate(x, ym) <= t).length, all = db.rule.every(x => ruleDone(x, ym));
        return `${r.name} ${type === 'in' ? '+' : ''}${won(amt)} 확인했어요` + (add ? ` · ${sa.name}에 더했어요` : '') + (all ? ' · 이번 달 다 확인했어요' : rest ? ` · ${rest}개 남음` : ' · 지금 확인할 것 끝');
      });
    },
    close: () => {}
  });
  fxSum();
}
const RULE_GRPS = ['들어오는 돈', '카드값', '고정비', '구독', '저축·용돈'];
const IC_OK = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
// 묶음을 따로 고르지 않았으면 이름으로 짐작한다
function ruleGrp(r) {
  if (RULE_GRPS.includes(r.grp)) return r.grp;
  if (r.type === 'in') return '들어오는 돈';
  const n = r.name || '';
  if (/카드|체이스|아멕스/.test(n)) return '카드값';
  if (/저축|용돈|적금|투자|청약/.test(n)) return '저축·용돈';
  if (/와우|넷플|디즈니|유튜브|유투브|구독|네이버|멤버십|티빙|웨이브/.test(n)) return '구독';
  return '고정비';
}
function ruleRow(r, ym, tag) {
  const act = ruleDone(r, ym) ? `<span class="soft">${rulePaid(r, ym) || !viaCard(r) ? '확인함' : '카드로'}</span>` : `<button type="button" class="link" data-pay="${esc(r.id)}" data-ym="${ym[0]}-${ym[1]}">확인</button>`;
  const day = Math.min(Math.max(1, Number(r.day) || 1), 31), rd = parse(ruleDate(r, ym));
  const moved = rd.getDate() !== Math.min(day, new Date(ym[0], ym[1] + 1, 0).getDate()) ? `이번에는 ${rd.getDate()}일(${[...WD][rd.getDay()]})` : '';
  const sub = [tag ? (r.type === 'in' ? '들어오는 날' : '나가는 날') : `매달 ${day}일`, Number(r.amt) ? (r.type === 'in' ? '+' : '') + won(r.amt) : '달마다 다름', tag ? '' : r.who, tag ? '' : r.memo, moved].map(x => esc(x || '')).filter(Boolean).join(' · ');
  return `<${tag || 'div'} class="rule"><button type="button" class="txt" data-rule="${esc(r.id)}"><b>${esc(r.name)}</b><small class="soft">${sub}</small></button>${act}</${tag || 'div'}>`;
}
/* 예산. 묶음마다 한 달에 쓸 돈을 정한다. 월급 통장(pot)의 budget에 { 묶음: 금액 }으로 남긴다. 한도 카드(복지카드)로 쓴 돈은 세지 않는다 */
const BUD = ['카드값', '고정비', '구독', '저축·용돈', '그 밖'];
function budPot() { return db.pot.find(p => !Number(p.limit)); }
function budSpent(ym) {
  const lim = new Set(db.pot.filter(p => Number(p.limit)).map(p => p.id)), o = {};
  for (const x of db.money) {
    if (x.type === 'in' || x.card || !inMonth(x, ym) || lim.has(x.pot)) continue;
    const r = x.rule && db.rule.find(y => y.id === x.rule), k = r && r.type !== 'in' ? ruleGrp(r) : '그 밖';
    o[k] = (o[k] || 0) + (Number(x.amt) || 0);
  }
  return o;
}
function budSum() {
  const el = $('#bsum');
  if (!el) return;
  const t = $$('#sheet [data-bud]').reduce((s, i) => s + num(i.value), 0), sal = cur && cur.bud;
  el.innerHTML = !t ? '' : sal
    ? `월급 ${won(sal)}에서 예산 <b>${won(t)}</b>을 쓰면 <b class="${sal - t < 0 ? 'red' : ''}">${won(Math.abs(sal - t))}</b> ${sal - t < 0 ? '모자라요' : '남아요'}`
    : `예산 합계 <b>${won(t)}</b>`;
}
function budgetSheet(ev) {
  const p = budPot();
  if (!p) return toast('먼저 월급 통장을 추가해 주세요');
  const b = p.budget || {}, sal = db.rule.find(r => r.type === 'in' && Number(r.amt));
  const pd = new Date(st.mm[0], st.mm[1] - 1, 1), last = budSpent([pd.getFullYear(), pd.getMonth()]), now = budSpent(st.mm);
  const rows = BUD.map((g, i) => {
    const rs = db.rule.filter(r => r.type !== 'in' && ruleGrp(r) === g), fx = sum(rs), unk = rs.filter(r => !Number(r.amt)).length;
    const hint = [g === '그 밖' ? '정해진 것 말고 따로 적는 돈' : rs.length ? [fx ? `정해진 것 ${won(fx)}` : '', unk ? `금액 모르는 것 ${unk}개` : ''].filter(Boolean).join(' + ') : '', now[g] ? `이번 달 ${won(now[g])}` : '', last[g] ? `지난달 ${won(last[g])}` : ''].filter(Boolean).join(' · ');
    return field(g, 'b' + i, b[g] || '', 'inputmode="numeric" placeholder="안 정함" data-bud') + `<small class="soft hint">${esc(hint)}</small>`;
  }).join('');
  sheet(`<h2>예산 짜기</h2>
    <p class="soft">묶음마다 한 달에 쓸 돈을 정해요. 비워 둔 묶음은 보지 않아요</p>
    ${rows}
    <p id="bsum" class="say"></p>
    <div class="acts"><button class="main mag">저장</button><button type="button" data-act="close">닫기</button></div>`, ev, {
    msg: '예산을 저장했어요',
    bud: sal ? Number(sal.amt) : 0,
    save: v => {
      const nb = {};
      BUD.forEach((g, i) => { const n = num(v['b' + i]); if (n) nb[g] = n; });
      put('pot', { ...p, budget: nb });
    },
    close: () => {}
  });
  budSum();
}

// 약정이나 구독이 끝나는 날이 30일 안으로 다가왔거나 이미 지난 줄. 다시 약정하거나 갈아탈 때를 놓치지 않게 알린다
function ruleEnds() {
  return db.rule.filter(r => okDate(r.end)).map(r => ({ r, d: dday(r.end) })).filter(x => x.d <= 30).sort((a, b) => a.d - b.d);
}
function endText(d) { return d > 0 ? `${d}일 뒤 끝나요` : d === 0 ? '오늘 끝나요' : `${-d}일 전에 끝났어요`; }
const RULE_NAMES = ['휴대폰 요금', '인터넷·TV', '관리비', '전기·가스', '보험', '넷플릭스', '유튜브 프리미엄', '디즈니플러스', '네이버플러스 멤버십', '쿠팡 와우', '정수기 렌탈'];
function ruleSheet(r, ev) {
  const isNew = !r;
  r = r || { id: crypto.randomUUID(), name: '', amt: '', day: new Date().getDate(), type: 'out', pot: st.pot, who: me() };
  // 이 줄로 적은 지난 기록 여섯 개(카드값이 달마다 어떻게 달랐는지)
  const hist = db.money.filter(x => x.rule === r.id && okDate(x.date)).sort((a, b) => a.date < b.date ? 1 : -1).slice(0, 6);
  sheet(`<h2>${isNew ? '매달 정해진 것 추가' : esc(r.name)}</h2>
    ${field('이름', 'name', r.name, 'required placeholder="내 신용카드, 휴대폰 요금, 구독" list="ruleNames"')}<datalist id="ruleNames">${RULE_NAMES.map(n => `<option value="${n}">`).join('')}</datalist>
    <div class="two">${field('금액', 'amt', r.amt || '', 'inputmode="numeric" placeholder="달마다 다르면 비워 두기"')}${field('매달 며칠', 'day', r.day, 'inputmode="numeric" required')}</div>
    ${pick('type', [['out', '나가는 돈'], ['in', '들어오는 돈']], r.type === 'in' ? 'in' : 'out')}
    ${whoPick(r.who)}
    ${field('메모', 'memo', r.memo || '', 'maxlength="30" placeholder="자동이체, 달러 카드"')}
    <details class="opt" ${isNew ? '' : 'open'}><summary>더 자세히<small class="soft">카드로 내는 것, 묶음, 끝나는 날</small></summary>
    ${db.pot.length ? '<small class="soft hint">어느 통장·카드에서</small>' + pick('pot', db.pot.map(p => [p.id, p.name]), r.pot) : ''}
    <small class="soft hint gap">묶음</small>${pick('grp', [['', '알아서'], ...RULE_GRPS.filter(g => g !== '들어오는 돈').map(g => [g, g])], RULE_GRPS.includes(r.grp) ? r.grp : '')}
    ${(cards => cards.length ? '<small class="soft hint gap">카드로 내면 그 카드값에 들어 있어서 따로 확인하지 않아요</small>' + pick('card', [['', '통장에서'], ...cards.map(c => [c.id, c.name])], cards.some(c => c.id === r.card) ? r.card : '') : '')(db.rule.filter(c => c.id !== r.id && c.type !== 'in' && ruleGrp(c) === '카드값' && !c.card))}
    ${saves().length ? '<small class="soft hint gap">적금이면, 적을 때 모아 둔 돈에 더하기</small>' + pick('save', [['', '안 더함'], ...saves().map(a => [a.id, a.name])], saves().some(a => a.id === r.save) ? r.save : '') : ''}
    <small class="soft hint gap">실적을 채워야 하는 카드면, 쓴 것을 한 건씩 적고 얼마 남았는지 봐요</small>${pick('perf', [['', '아님'], ['y', '실적 카드']], r.perf ? 'y' : '')}
    ${field('한 달 실적 금액', 'goal', r.goal || '', 'inputmode="numeric" placeholder="300,000"')}
    ${field('약정·구독이 끝나는 날', 'end', okDate(r.end) || '', 'type="date"')}
    <div class="quick"><button type="button" data-days="">끝나는 날 없음</button><button type="button" data-days="365">1년 뒤</button><button type="button" data-days="730">2년 뒤</button></div>
    </details>
    ${hist.length ? `<div class="hist"><b>지난 기록</b>${hist.map(x => `<span class="row"><span>${parse(x.date).getFullYear() === new Date().getFullYear() ? '' : parse(x.date).getFullYear() + '년 '}${parse(x.date).getMonth() + 1}월</span><span>${won(x.amt)}</span></span>`).join('')}${hist.length > 1 ? `<span class="row soft"><span>평균</span><span>${won(sum(hist) / hist.length)}</span></span>` : ''}</div>` : ''}
    <div class="acts"><button class="main mag">저장</button>${isNew ? '<button type="button" data-act="close">닫기</button>' : '<button type="button" class="del" data-act="del">지우기</button>'}</div>`, ev, {
    msg: isNew ? '추가했어요' : '저장했어요',
    save: v => put('rule', { ...r, ...v, name: v.name.trim(), memo: (v.memo || '').trim(), amt: num(v.amt) || '', day: Math.min(31, Math.max(1, num(v.day) || 1)), end: okDate(v.end) || '', perf: v.perf === 'y', goal: num(v.goal) || '' }),
    del: () => del('rule', r.id),
    close: () => {}
  });
}

/* csv:start */
function csvRows(text) {
  const head = text.slice(0, 3000);
  const d = (head.match(/\t/g) || []).length > (head.match(/,/g) || []).length ? '\t' : ',';
  const rows = [];
  let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === d) { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
function bankDate(s) {
  const m = String(s || '').match(/(\d{4})\s*[-./년]?\s*(\d{1,2})\s*[-./월]?\s*(\d{1,2})/);
  if (!m) return '';
  const mo = Number(m[2]), da = Number(m[3]);
  if (mo < 1 || mo > 12 || da < 1 || da > 31) return '';
  return m[1] + '-' + String(mo).padStart(2, '0') + '-' + String(da).padStart(2, '0');
}
// 은행·카드 내역 파일에서 날짜, 금액, 내용만 읽는다. 계좌번호 같은 다른 칸은 버린다
function parseBank(text) {
  const rows = csvRows(text).filter(r => r.some(c => c.trim()));
  const hi = rows.findIndex(r => r.some(c => /일시|일자|날짜|거래일/.test(c)) && r.some(c => /금액|출금|입금|지출/.test(c)));
  if (hi < 0) return null;
  const H = rows[hi].map(c => c.replace(/\s/g, ''));
  const col = re => H.findIndex(c => re.test(c));
  const cDate = col(/일시|일자|날짜|거래일/);
  const cOut = col(/출금|지출|보낸금액|결제금액|이용금액/), cIn = col(/입금|수입|받은금액/);
  const cAmt = H.findIndex((c, i) => i !== cOut && i !== cIn && /금액/.test(c) && !/잔액/.test(c));
  const cMemo = col(/적요|내용|가맹점|거래처|사용처|상호|받는분|보낸분|메모/), cType = col(/구분|유형|종류/);
  const n = s => { const v = parseFloat(String(s || '').replace(/[^\d.\-]/g, '')); return isNaN(v) ? 0 : v; };
  const body = rows.slice(hi + 1);
  const signed = cAmt >= 0 && body.some(r => n(r[cAmt]) < 0);
  const out = [];
  for (const r of body) {
    const date = bankDate(r[cDate]);
    if (!date) continue;
    let amt = 0, type = 'out';
    if (cOut >= 0 && n(r[cOut])) amt = Math.abs(n(r[cOut]));
    else if (cIn >= 0 && n(r[cIn])) { amt = Math.abs(n(r[cIn])); type = 'in'; }
    else if (cAmt >= 0) {
      const v = n(r[cAmt]);
      amt = Math.abs(v);
      if (cType >= 0 && /입금|수입|받/.test(r[cType] || '')) type = 'in';
      else if (cType < 0 && signed && v > 0) type = 'in';
    }
    amt = Math.round(amt);
    if (!amt) continue;
    out.push({ date, amt, type, memo: String(cMemo >= 0 ? r[cMemo] || '' : '').trim().slice(0, 40) });
  }
  return out;
}
/* csv:end */

async function importFile(f) {
  if (/\.xlsx?$/i.test(f.name)) return toast('엑셀 파일은 CSV로 저장해서 올려 주세요');
  const buf = await f.arrayBuffer();
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { text = new TextDecoder('euc-kr').decode(buf); }
  const found = parseBank(text.replace(/^﻿/, ''));
  if (!found || !found.length) return toast('날짜와 금액을 찾지 못했어요');
  const key = x => [x.date, x.amt, x.type === 'in' ? 'in' : 'out', x.memo || ''].join('|');
  const have = new Set(db.money.map(key));
  const fresh = found.filter(x => !have.has(key(x)));
  if (!fresh.length) return toast('이미 다 들어 있어요');
  const nIn = fresh.filter(x => x.type === 'in').length;
  sheet(`<h2>${fresh.length}건을 넣을까요</h2>
    <p class="soft">지출 ${fresh.length - nIn}건, 수입 ${nIn}건${found.length > fresh.length ? `. 이미 있는 ${found.length - fresh.length}건은 뺐어요` : ''}</p>
    <ul class="ing">${fresh.slice(0, 5).map(x => `<li><span>${esc(x.date.slice(5).replace('-', '/'))} ${esc(x.memo)}</span><span>${x.type === 'in' ? '+' : ''}${won(x.amt)}</span></li>`).join('')}</ul>
    ${db.pot.length ? pick('pot', db.pot.map(p => [p.id, p.name]), st.pot) : ''}
    <div class="acts"><button class="main mag">넣기</button><button type="button" data-act="close">닫기</button></div>`, null, {
    msg: '',
    save: v => {
      const items = fresh.map((x, i) => ({ id: crypto.randomUUID(), type: x.type, amt: x.amt, memo: x.memo, cat: x.type === 'in' ? '' : guessCat(x.memo), date: x.date, pot: v.pot || '', who: me(), at: Date.now() + i }));
      db.money.push(...items);
      for (let i = 0; i < items.length; i += 200)
        queue.push({ m: 'put', rows: items.slice(i, i + 200).map(({ id, ...data }) => ({ kind: 'money', id, data })) });
      saveLocal();
      render();
      flush();
      toast(`${items.length}건을 넣었어요`);
    },
    close: () => {}
  });
}

function rMoney() {
  const cur = db.money.filter(x => inMonth(x, st.mm));
  const out = cur.filter(x => x.type !== 'in' && !x.card), inc = cur.filter(x => x.type === 'in');
  const total = sum(out);
  const pd = new Date(st.mm[0], st.mm[1] - 1, 1);
  const prev = sum(db.money.filter(x => x.type !== 'in' && !x.card && inMonth(x, [pd.getFullYear(), pd.getMonth()])));
  const pct = (a, b) => b > 0 ? Math.max(0, Math.min(100, Math.round(a / b * 100))) : 0;

  const now = new Date(), nowYm = [now.getFullYear(), now.getMonth()], isNow = ymKey(st.mm) === ymKey(nowYm);
  // 월급처럼 한 달을 보는 통장은 넓은 면 하나씩, 복지카드처럼 한도가 있는 것은 작은 타일로 나란히 둔다
  const n0 = v => won(v).replace('원', '');
  const heroes = [], lims = [];
  for (const p of db.pot) {
    const lim = Number(p.limit) || 0;
    if (lim) {
      const yr = st.mm[0], thisYr = yr === now.getFullYear(), used = limUsed(p, yr);
      const left = lim - used;
      lims.push(`<button type="button" class="tile" data-pot="${esc(p.id)}"><span class="h"><span>${esc(p.name)}</span></span><strong class="${left < 0 ? 'red' : ''}" data-cnt="${Math.abs(left)}" data-key="${esc(p.id)}" data-tail="${left < 0 ? ' 넘음' : ' 남음'}">${left < 0 ? won(-left) + ' 넘음' : won(left) + ' 남음'}</strong><span class="bar ink ${pct(used, lim) >= 80 ? 'hot' : ''}"><i data-w="${pct(used, lim)}"></i></span><small class="soft">${thisYr ? '올해' : yr + '년'} ${won(lim)} 중 ${won(used)} 씀</small>${thisYr && now.getMonth() === 11 ? '<small class="soft">1월 1일에 새로 시작해요</small>' : ''}${thisYr && used > 0 && left > 0 && now.getMonth() < 11 ? `<small class="soft">연말까지 나눠 쓰면 한 달 ${won(Math.floor(left / (12 - now.getMonth()) / 1000) * 1000)}꼴</small>` : ''}</button>`);
      continue;
    }
    // 통장에 남은 돈을 크게, 그 아래 들어온 돈·쓴 돈·나갈 것을 세 칸으로, 마지막 줄에 그것까지 내고 남는 돈
    // 카드가 1일~말일 기준이라 달력 한 달로 본다. 아직 안 들어온 월급도 이번 달 몫으로 미리 넣어 셈한다
    const m = potMonth(p, st.mm), { ru, pin, pout, due, have, left, up, unk, free } = m;
    let hint = '';
    if (m.isNow && ru && !ruleDone(ru, nowYm)) {
      const g = m.gap(ruleDate(ru, nowYm));
      hint = g > 0 ? `${esc(ru.name)}까지 ${g}일` : g === 0 ? `오늘 ${esc(ru.name)} 들어오는 날` : pin ? '' : `${esc(ru.name)} 아직 확인 안 했어요`;
    }
    const big = have ? (left < 0 ? won(-left) + ' 모자람' : won(left) + ' 남음') : won(pout) + ' 씀';
    const daily = v => m.isNow && v > 0 ? ` · 하루 ${won(Math.floor(v / m.days / 1000) * 1000)}꼴` : '';
    const stats = have ? `<span class="stats"><span><small class="soft">${due ? (pin ? '들어온·들어올 돈' : '들어올 돈') : '들어온 돈'}</small><b class="plus">+${n0(have)}</b></span><span><small class="soft">쓴 돈</small><b>${n0(pout)}</b></span><span><small class="soft">나갈 것</small><b>${up ? n0(up) : unk ? '모름' : '없음'}</b></span></span>` : '';
    const more = unk ? `<span class="soft"> · 금액 모르는 것 ${unk}개는 빼고</span>` : '';
    const end = !have ? '' : up || unk
      ? (free < 0 ? `<small><span class="red">다 내면 ${won(-free)} 모자라요</span>${more}</small>` : `<small>다 내고 남는 돈 <b>${won(free)}</b>${daily(free)}${more}</small>`)
      : left > 0 && m.isNow ? `<small class="soft">말일까지${daily(left).replace(' ·', '')}</small>` : '';
    heroes.push(`<div class="card"><button type="button" class="potrow" data-pot="${esc(p.id)}"><span class="row"><b>${esc(p.name)}</b><small class="soft">${hint}</small></span><strong class="${have && left < 0 ? 'red' : ''}" data-cnt="${have ? Math.abs(left) : pout}" data-key="${esc(p.id)}" data-tail="${have ? (left < 0 ? ' 모자람' : ' 남음') : ' 씀'}">${big}</strong>${have ? `<span class="bar ink ${free < 0 ? 'hot' : ''}"><i data-w="${pct(pout, have)}"></i></span>` : ''}${stats}${end}</button></div>`);
  }
  let h = heroes.join('') + (lims.length ? `<div class="tiles">${lims.join('')}</div>` : '');

  if (db.rule.length) {
    // 날짜가 된 것만 "확인할 것"으로 먼저 보이고, 전체(묶음별)는 접어 둔다. 열네 줄이 늘 펼쳐져 있으면 분석과 내역이 멀어진다
    const t = today(), rows = db.rule.map(r => ({ r, d: ruleDate(r, st.mm), paid: rulePaid(r, st.mm), skip: ruleSkip(r, st.mm), via: viaCard(r) }));
    const byDate = (x, y) => x.d < y.d ? -1 : x.d > y.d ? 1 : 0, ymAttr = `data-ym="${st.mm[0]}-${st.mm[1]}"`;
    const one = ({ r, d, paid, skip, via }, flat) => {
      const ed = okDate(r.end) ? parse(r.end) : null;
      // 이름이나 묶음 제목에 이미 있는 말(예은 용돈의 "예은", 구독 묶음의 "구독")은 되풀이하지 않는다
      const used = r.perf ? cardUse(r, st.mm) : cardSpent(r.id, st.mm), goal = r.perf ? Number(r.goal) || 0 : 0;
      const sub = [via ? via.name + '로' : '', goal ? `실적 ${won(used)} / ${won(goal)}` : used ? `${st.mm[1] + 1}월에 쓴 것 ${won(used)}` : '', r.who === '같이' || (r.name || '').includes(r.who) ? '' : r.who, r.memo === ruleGrp(r) ? '' : r.memo, ed ? `${String(ed.getFullYear()).slice(2)}년 ${ed.getMonth() + 1}월까지` : ''].filter(Boolean).map(esc).join(' · ');
      const amt = paid ? paid.amt : Number(r.amt) || 0, sign = r.type === 'in' ? '+' : '';
      const right = paid
        ? `<span class="ramt ${sign ? 'plus' : ''}">${sign}${won(amt)}</span><span class="rok" aria-label="확인함">${IC_OK}</span>`
        : skip ? `<button type="button" class="link off" data-unskip="${esc(r.id)}" ${ymAttr}>이번 달 없음</button>`
        : via ? (amt ? `<span class="ramt soft">${won(amt)}</span>` : '')
        : `${amt ? `<span class="ramt soft">${sign}${won(amt)}</span>` : ''}<button type="button" class="link" data-pay="${esc(r.id)}" ${ymAttr}>확인</button>`;
      // "확인할 것"(처음 이름은 "적을 것". 워딩이 어색하다는 사용자 의견으로 2026-12-30에 바꿈)은 할 일처럼 보인다: 왼쪽 체크 칸, 이름, 며칠 지났는지. 칸이나 줄을 누르면 금액 적는 창이 뜬다
      if (flat) {
        const late = Math.round((parse(t) - parse(d)) / 864e5);
        const info = [`${parse(d).getDate()}일`, late > 0 ? `${late}일 지남` : '오늘', r.who === '같이' ? '' : r.who].filter(Boolean).map(esc).join(' · ');
        return `<li class="rr do"><button type="button" class="chk" data-pay="${esc(r.id)}" ${ymAttr} aria-label="${esc(r.name)} 확인"></button><button type="button" class="txt" data-pay="${esc(r.id)}" ${ymAttr}><b>${esc(r.name)}</b><small class="soft">${info}</small></button>${amt ? `<span class="ramt soft">${sign}${won(amt)}</span>` : ''}</li>`;
      }
      return `<li class="rr ${paid || skip || via ? 'paid' : ''}"><span class="rd ${!flat && !paid && !skip && !via && d <= t ? 'red' : ''}">${parse(d).getDate()}일</span><button type="button" class="txt" data-rule="${esc(r.id)}"><b>${esc(r.name)}</b><small class="soft">${sub}</small></button>${right}</li>`;
    };
    // 지난달은 그 달에 적은 것이 하나라도 있을 때만 챙긴다. 앱을 쓰기 전의 달까지 "확인할 것"으로 조르지 않는다
    const live = isNow || cur.length > 0;
    const todo = live ? rows.filter(x => !x.paid && !x.skip && !x.via && x.d <= t).sort(byDate) : [];
    const next = rows.filter(x => !x.paid && !x.skip && !x.via && x.d > t).sort(byDate)[0];
    const ends = isNow ? ruleEnds() : [];
    if (ends.length) h += `<h2 class="rh">곧 끝나는 것<small class="soft">다시 약정하거나 바꿀 때</small></h2><ul class="rules">${ends.map(({ r, d }) => `<li class="rr"><span class="rd ${d <= 7 ? 'red' : ''}">${d >= 0 ? 'D-' + d : '지남'}</span><button type="button" class="txt" data-rule="${esc(r.id)}"><b>${esc(r.name)}</b><small class="soft">${esc(nice(r.end))}에 ${d < 0 ? '끝났어요' : '끝나요'}</small></button></li>`).join('')}</ul>`;
    if (todo.length) h += `<h2 class="rh">확인할 것<small class="soft">${todo.length}개</small></h2><ul class="rules">${todo.map(x => one(x, true)).join('')}</ul>`;
    const done = rows.filter(x => x.paid || x.skip || x.via).length;
    const allDone = done === rows.length;
    // 방금 마지막 줄을 적어 다 끝난 그 한 번만 체크가 그려진다
    const drawNow = st.ruleDone === false && allDone; st.ruleDone = allDone;
    const note = allDone ? '이번 달 다 확인했어요' : [`${rows.length}개 중 ${done}개 끝`, next ? `다음은 ${parse(next.d).getDate()}일 ${esc(next.r.name)}` : ''].filter(Boolean).join(' · ');
    h += `<button type="button" class="fold ${st.allRules ? 'on' : ''}" id="ruleAll" aria-expanded="${!!st.allRules}">${allDone ? `<span class="okc ${drawNow ? 'draw' : ''}">${IC_OK}</span>` : ''}<span class="ft"><b>매달 정해진 것</b><small class="soft">${note}</small></span>${IC.go}</button>`;
    if (st.allRules) h += '<ul class="rules">' + RULE_GRPS.map(g => {
      const a = rows.filter(x => ruleGrp(x.r) === g).sort(byDate);
      // 묶음 제목 옆에 그 묶음의 한 달 합계(적은 것은 실제 금액, 건너뛴 달은 빼고)
      const tot = sum(a.filter(x => !x.skip).map(x => ({ amt: x.paid ? x.paid.amt : Number(x.r.amt) || 0 })));
      return a.length ? `<li class="head hd2"><span>${g}</span>${tot ? `<span class="hs">${g === '들어오는 돈' ? '+' : ''}${won(tot)}</span>` : ''}</li>` + a.map(x => one(x)).join('') : '';
    }).join('') + '</ul><button type="button" class="link also newRule">매달 정해진 것 추가</button>';
  }

  // 모아 둔 돈: 통장마다 지금 있는 돈과 합계. 달러는 오늘 환율로 원화를 곁들인다
  if (budPot()) {
    const sv = saves().slice().sort((x, y) => saveWon(y) - saveWon(x));
    if (sv.length) {
      const noFx = sv.some(a => a.cur === 'usd' && !saveRate(a)), tot = sum(sv.map(a => ({ amt: saveWon(a) })));
      // 글자를 줄였다: 주인은 얼굴 그림으로, 합계는 맨 위에 크게, 늘어난 돈만 초록으로. 금액이 바뀌면 숫자가 굴러간다(data-cnt)
      const note = noFx ? '달러는 환율을 못 받아 뺐어요' : fx.rate && sv.some(a => a.cur === 'usd') ? `1달러 ${won(fx.rate)}` : '';
      h += `<h2 class="rh">모아 둔 돈<button type="button" class="link" id="saveNew">추가</button></h2><ul class="rules"><li class="rr svt"><strong data-cnt="${Math.round(tot)}" data-key="svtot">${won(tot)}</strong>${note ? `<small class="soft">${note}</small>` : ''}</li>` + sv.map(a => {
        const df = a.prev === '' || a.prev == null ? 0 : (Number(a.amt) || 0) - Number(a.prev), isUsd = a.cur === 'usd', sh = n => isUsd ? usd(n) : won(n);
        const up = df ? `<span class="${df > 0 ? 'plus' : 'soft'}">${df > 0 ? '+' : '-'}${sh(Math.abs(df))}</span>` : '';
        const who = a.who === '같이' ? db.fam.map(f => face(f.face, 22)).join('') : faceOf(a.who, 28);
        const low = isUsd ? [`<span class="soft">${saveRate(a) ? usd(a.amt) : '환율 못 받음'}</span>`, up].filter(Boolean).join(' ') : up;
        const main = isUsd && !saveRate(a) ? `<b>${usd(a.amt)}</b>` : `<b data-cnt="${Math.round(saveWon(a))}" data-key="sv${esc(a.id)}">${won(saveWon(a))}</b>`;
        return `<li class="rr sv ${Number(a.amt) ? '' : 'zero'}"><button type="button" class="txt svn" data-save="${esc(a.id)}" aria-label="${esc(a.name)}, ${esc(a.who || '')}"><span class="fc">${who}</span><b>${esc(a.name)}</b></button><span class="ramt usd2">${main}${low ? `<small>${low}</small>` : ''}</span></li>`;
      }).join('') + '</ul>';
    } else h += `<button type="button" class="fold" id="saveNew"><span class="ft"><b>모아 둔 돈 적기</b><small class="soft">저축, 적금, 주식을 적어 두고 같이 봐요</small></span>${IC.go}</button>`;
  }

  // 예산: 정해 둔 묶음마다 이번 달에 얼마 남았는지. 안 정했으면 짜러 가는 한 줄만 둔다
  const bp = budPot(), bud = bp && bp.budget && Object.keys(bp.budget).length ? bp.budget : null;
  if (bud) {
    const sp = budSpent(st.mm);
    h += '<div class="card"><h2 class="rh">예산<button type="button" class="link" id="budEdit">고치기</button></h2>' + BUD.filter(g => bud[g]).map(g => {
      const v = sp[g] || 0, left = bud[g] - v;
      return `<div class="cat"><span class="row"><span class="cn">${catPic(g === '그 밖' ? '기타' : g)}${g}</span><span class="${left < 0 ? 'red' : ''}">${left < 0 ? won(-left) + ' 넘음' : won(left) + ' 남음'}</span></span><span class="bar ink ${left < 0 ? 'hot' : ''}"><i data-w="${pct(v, bud[g])}"></i></span><small class="soft">${won(bud[g])} 중 ${won(v)} 씀</small></div>`;
    }).join('') + '</div>';
  } else if (bp) h += `<button type="button" class="fold" id="budEdit"><span class="ft"><b>예산 짜기</b><small class="soft">묶음마다 한 달에 쓸 돈 정하기</small></span>${IC.go}</button>`;

  // 달마다 나간 돈: 여섯 달을 막대로. 보고 있는 달만 진하게, 막대를 누르면 그 달로 간다
  const outAll = db.money.filter(x => x.type !== 'in' && !x.card && okDate(x.date));
  if (outAll.length) {
    const end = ymKey(st.mm) > ymKey(nowYm) ? st.mm : nowYm, e0 = new Date(end[0], end[1], 1);
    const far = (e0.getFullYear() - st.mm[0]) * 12 + e0.getMonth() - st.mm[1] > 5;
    const last = far ? st.mm : end;
    const ms = Array.from({ length: 6 }, (_, i) => { const d = new Date(last[0], last[1] - 5 + i, 1), ym = [d.getFullYear(), d.getMonth()]; return { ym, v: sum(outAll.filter(x => inMonth(x, ym))) }; });
    const top = Math.max(...ms.map(m => m.v), 1), man = v => v >= 10000 ? Math.round(v / 10000).toLocaleString() + '만' : won(v);
    const used = ms.filter(m => m.v > 0), avg = used.length ? sum(used.map(m => ({ amt: m.v }))) / used.length : 0;
    h += '<div class="card"><h2>달마다 나간 돈</h2><div class="trend">' + ms.map(m => {
      const on = ymKey(m.ym) === ymKey(st.mm);
      return `<button type="button" class="tb ${on ? 'on' : ''}" data-mm="${m.ym[0]}-${m.ym[1]}" aria-label="${m.ym[1] + 1}월 나간 돈 ${won(m.v)}"><span class="tv">${m.v && (on || m.v === top) ? man(m.v) : ''}</span><span class="tc"><i data-h="${m.v ? Math.max(4, Math.round(m.v / top * 100)) : 0}"></i></span><span class="tl">${m.ym[1] + 1}월</span></button>`;
    }).join('') + '</div>';
    // 돌아보는 말: 숫자 그림만으로는 안 보이는 것을 두세 줄로
    const say = [];
    if (prev && total) { const d = total - prev; say.push(`지난달보다 <b>${won(Math.abs(d))}</b> ${d > 0 ? '더' : '덜'} 나갔어요`); }
    if (used.length > 1) say.push(`적은 ${used.length}달 평균은 한 달 <b>${won(avg)}</b>`);
    const fixed = db.rule.filter(r => r.type !== 'in' && !viaCard(r)).map(r => {
      if (Number(r.amt)) return Number(r.amt);
      const p = db.money.filter(x => x.rule === r.id).sort((a, b) => a.date < b.date ? 1 : -1)[0];
      return p ? Number(p.amt) || 0 : 0;
    });
    const fx = fixed.reduce((a, b) => a + b, 0), sal = db.rule.find(r => r.type === 'in' && Number(r.amt));
    if (fx) say.push(`매달 정해진 것만 약 <b>${won(fx)}</b>${sal ? ` · ${esc(sal.name)}의 ${Math.round(fx / Number(sal.amt) * 100)}%` : ''}${fixed.some(v => !v) ? ' (금액 모르는 것은 빼고)' : ''}`);
    h += say.map(s => `<p class="say">${s}</p>`).join('') + '</div>';
  }

  if (out.length) {
    h += '<div class="card">';
    const by = {};
    const grpOf = x => { const r = x.rule && db.rule.find(y => y.id === x.rule); return r ? ruleGrp(r) : x.cat || '기타'; };
    for (const x of out) { const k = grpOf(x); by[k] = (by[k] || 0) + (Number(x.amt) || 0); }
    const cats = Object.entries(by).sort((a, b) => b[1] - a[1]);
    h += '<h2>어디로 나갔나</h2>' + cats.map(([c, v]) =>
      `<div class="cat"><span class="row"><span class="cn">${catPic(c)}${esc(c)}<small class="soft">${Math.round(v / total * 100)}%</small></span><span>${won(v)}</span></span><span class="bar ink"><i data-w="${pct(v, cats[0][1])}"></i></span></div>`).join('');
    const who = {};
    for (const x of out) if (x.who) who[x.who] = (who[x.who] || 0) + (Number(x.amt) || 0);
    const ws = Object.entries(who);
    if (ws.length > 1) h += '<p class="who">' + ws.map(([w, v]) => `${esc(w)} <b>${won(v)}</b>`).join(' · ') + '</p>';
    h += '</div>';
  }
  // 카드로 쓴 것: 한 건씩 적은 것을 분류로 나눠 어디에 썼는지 본다. 위의 쓴 돈과는 따로 센다(카드값으로 이미 세거나 셀 돈이다)
  const onCard = cur.filter(x => x.card && x.type !== 'in');
  if (onCard.length) {
    const by = {}, per = {}, tot = sum(onCard);
    for (const x of onCard) {
      const k = x.cat || '기타', n = (cardOf(x) || {}).name || '카드';
      by[k] = (by[k] || 0) + (Number(x.amt) || 0);
      per[n] = (per[n] || 0) + (Number(x.amt) || 0);
    }
    const cats = Object.entries(by).sort((a, b) => b[1] - a[1]);
    h += `<div class="card"><h2>카드로 쓴 것 ${won(tot)}</h2>` + cats.map(([c, v]) =>
      `<div class="cat"><span class="row"><span class="cn">${catPic(c)}${esc(c)}<small class="soft">${Math.round(v / tot * 100)}%</small></span><span>${won(v)}</span></span><span class="bar ink"><i data-w="${pct(v, cats[0][1])}"></i></span></div>`).join('') +
      '<p class="who">' + Object.entries(per).map(([n, v]) => `${esc(n)} <b>${won(v)}</b>`).join(' · ') + '</p></div>';
  }
  if (cur.length) h += '<h2>내역</h2>';
  $('#dash').innerHTML = loaded ? h : '';


  const pots = Object.fromEntries(db.pot.map(p => [p.id, p.name]));
  return cur.sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : (b.at || 0) - (a.at || 0)).map(x => {
    const d = parse(x.date);
    const sub = [`${d.getMonth() + 1}월 ${d.getDate()}일`, x.usd ? usd(x.usd) : '', x.type === 'in' ? '수입' : x.cat, pots[x.pot] || (cardOf(x) || {}).name, x.who].filter(Boolean).map(esc).join(' · ');
    return `<li data-id="${esc(x.id)}"><button type="button" class="txt" data-do="edit"><b>${esc(x.memo || x.cat || '수입')}</b><small class="soft">${sub}</small></button><span class="qty ${x.type === 'in' ? 'plus' : ''}">${x.type === 'in' ? '+' : ''}${won(x.amt)}</span></li>`;
  }).join('') || empty('이번 달 내역이 없어요', 'money');
}

function moneySheet(it, ev) {
  const isNew = !it;
  it = it || { id: crypto.randomUUID(), type: 'out', amt: '', memo: '', cat: '', date: today(), pot: st.payCard ? '' : st.pot, card: st.payCard || '', who: me(), at: Date.now() };
  // 실적 카드가 아닌 카드로 적어 둔 줄을 고칠 때는 그 카드도 고를 수 있게 둔다(빠지면 저장할 때 카드가 지워진다)
  const cards = cardRules(), own = cardOf(it);
  if (own && !cards.includes(own)) cards.push(own);
  sheet(`<h2>${isNew ? '가계부 적기' : esc(it.memo || it.cat || '수입')}</h2>
    ${field('금액', 'amt', it.usd || it.amt, 'inputmode="numeric" required placeholder="0" class="amt"')}
    ${fxPart(!!it.usd, it.rate)}
    ${field('내용', 'memo', it.memo, 'placeholder="점심, 이마트"')}
    ${pick('type', [['out', '지출'], ['in', '수입']], it.type === 'in' ? 'in' : 'out')}
    ${db.pot.length ? pick('pot', [...db.pot.map(p => [p.id, p.name]), ...cards.map(r => ['card:' + r.id, r.name])], it.card ? 'card:' + it.card : it.pot) : ''}
    ${cards.length ? '<small class="hint soft">실적 카드로 쓴 것은 내역과 실적에 남고, 돈은 카드값을 확인할 때 한 번만 세요</small>' : ''}
    <details class="opt" ${isNew ? '' : 'open'}><summary>분류<small class="soft">${isNew ? '안 고르면 내용을 보고 알아서' : ''}</small></summary>
    ${pick('cat', [...(isNew ? [['', '알아서']] : []), ...CATS.map(c => [c, c])], isNew ? '' : it.cat || '기타')}</details>
    ${field('날짜', 'date', okDate(it.date), 'type="date" required')}
    ${isNew ? '<div class="acts"><button class="main mag">적기</button><button type="button" data-act="close">닫기</button></div><button type="button" class="link also" data-act="rule">매달 나가는 카드·구독·요금 추가</button>' : ACTS()}`, ev, {
    msg: '',
    // 한 번 쓴 돈이 아니라 매달 나가는 것이면 정해진 것 창으로 넘어간다
    rule: () => { ruleSheet(null, null); return false; },
    save: v => {
      const f = fxAmt(v, (parseMoney(String(v.amt || '')) || {}).amt || 0), amt = f.amt;
      if (!amt) { toast(v.cur === 'usd' ? '달러 금액과 환율을 적어 주세요' : '금액을 적어 주세요'); return false; }
      toast(isNew ? won(amt) + ' 적었어요' : '저장했어요');
      const card = v.type !== 'in' && String(v.pot || '').startsWith('card:') ? v.pot.slice(5) : '';
      if (String(v.pot || '').startsWith('card:')) v.pot = '';
      st.payCard = card;
      if (v.pot) st.pot = v.pot;
      delete v.cur;
      put('money', { ...it, ...v, card, amt, usd: f.usd, rate: f.rate, cat: v.type === 'in' ? '' : v.cat || guessCat(v.memo || '') });
    },
    del: () => del('money', it.id),
    close: () => {}
  });
  fxSum();
}

// 모아 둔 돈(저축, 적금, 주식): 통장마다 지금 얼마 있는지만 손으로 적어 둘이 같이 본다. 새 종류를 만들지 않고 월급 통장의 saves에 둔다
function saves() { const p = budPot(); return p && Array.isArray(p.saves) ? p.saves : []; }
// 달러 계좌는 오늘 환율로, 환율을 못 받았으면 적을 때의 환율로 원화를 셈한다
function saveRate(a) { return fx.rate || Number(a.rate) || 0; }
function saveWon(a) { return a.cur === 'usd' ? (Number(a.amt) || 0) * saveRate(a) : Number(a.amt) || 0; }
function saveSheet(a, ev) {
  const p = budPot();
  if (!p) return toast('먼저 월급 통장을 추가해 주세요');
  const isNew = !a;
  a = a || { id: crypto.randomUUID(), name: '', amt: '', cur: 'krw', who: me() };
  sheet(`<h2>${isNew ? '모아 둔 돈 추가' : esc(a.name)}</h2>
    ${field('이름', 'name', a.name, 'required maxlength="30" placeholder="청약, 적금, 주식 계좌"')}
    ${field('지금 있는 돈', 'amt', a.amt, 'inputmode="numeric" required placeholder="0" class="amt"')}
    ${pick('cur', [['krw', '원'], ['usd', '달러']], a.cur === 'usd' ? 'usd' : 'krw')}
    <p id="svsum" class="say" hidden></p>
    ${whoPick(a.who)}
    <div class="acts"><button class="main mag">저장</button>${isNew ? '<button type="button" data-act="close">닫기</button>' : '<button type="button" class="del" data-act="del">지우기</button>'}</div>`, ev, {
    msg: isNew ? '추가했어요' : '저장했어요',
    save: v => {
      const amt = v.cur === 'usd' ? dec(v.amt) : num(v.amt), cur0 = v.cur === 'usd' ? 'usd' : 'krw';
      // 금액이 바뀌면 지난번 금액을 남겨 얼마나 늘었는지 보여 준다
      const moved = !isNew && a.cur === cur0 && Number(a.amt) !== amt;
      const n = { ...a, name: v.name.trim(), amt, cur: cur0, rate: cur0 === 'usd' ? fx.rate || a.rate || '' : '', who: v.who || '', at: Date.now(), ...(moved ? { prev: Number(a.amt) || 0 } : a.cur !== cur0 ? { prev: '' } : {}) };
      put('pot', { ...p, saves: [...saves().filter(x => x.id !== a.id), n] });
    },
    del: () => put('pot', { ...p, saves: saves().filter(x => x.id !== a.id) }),
    close: () => {}
  });
  fxSum();
}

function potSheet(p, ev) {
  const isNew = !p;
  p = p || { id: crypto.randomUUID(), name: '', limit: '' };
  sheet(`<h2>${isNew ? '카드·통장 추가' : esc(p.name)}</h2>
    ${field('이름', 'name', p.name, 'required placeholder="복지카드, 월급 통장"')}
    ${field('한 해에 정해진 금액, 없으면 비워 두기', 'limit', p.limit, 'inputmode="numeric" placeholder="6500000"')}
    <div class="acts"><button class="main mag">저장</button>${isNew ? '<button type="button" data-act="close">닫기</button>' : '<button type="button" class="del" data-act="del">지우기</button>'}</div>`, ev, {
    msg: isNew ? '추가했어요' : '저장했어요',
    save: v => put('pot', { ...p, name: v.name.trim(), limit: num(v.limit) || '' }),
    del: () => del('pot', p.id),
    close: () => {}
  });
}

function meSheet(ev) {
  const cur = db.fam.find(x => x.name === me());
  const pickFace = cur ? cur.face : Object.keys(FACE_SHAPES).find(k => !db.fam.some(f => f.face === k)) || 'tomato';
  sheet(`<h2>이 휴대폰은 누구 것인가요</h2>
    ${field('이름', 'name', me(), 'required maxlength="12" placeholder="누가 했는지 같이 남아요"')}
    <div class="pick faces">${Object.keys(FACE_SHAPES).map(k => `<label><input type="radio" name="face" value="${k}" ${k === pickFace ? 'checked' : ''} aria-label="${FACE_NAMES[k]}"><span>${face(k, 44)}</span></label>`).join('')}</div>
    <div class="acts"><button class="main mag">저장</button><button type="button" data-act="close">닫기</button></div>`, ev, {
    save: v => {
      const name = v.name.trim().slice(0, 12);
      if (!name) return;
      try { localStorage.setItem('fridge.me', name); } catch {}
      const f = db.fam.find(x => x.name === name) || (cur && cur.name === me() ? cur : null);
      put('fam', { ...(f || { id: crypto.randomUUID() }), name, face: FACE_SHAPES[v.face] ? v.face : 'tomato' });
    },
    close: () => {}
  });
}

const SK = '<li class="sk"></li>'.repeat(4);
// 움직임: 줄이 자리를 옮기면 미끄러져 가고, 새 줄은 내려앉고, 제목이 바뀌면 넘어간다.
// 움직임 줄이기를 켠 휴대폰에서는 하지 않는다
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let lastTab = '';
const cnts = {};
function rowsNow() {
  const m = new Map();
  $$(`[data-view="${st.tab}"] li[data-id]`).forEach(li => m.set((li.parentNode.id || 'home') + '|' + li.dataset.id, li));
  return m;
}
function render() {
  const moving = !calm.matches && loaded && lastTab === st.tab && document.body.animate;
  const before = new Map(), olds = [];
  let tap = null;
  if (moving) {
    rowsNow().forEach((li, k) => {
      const r = li.getBoundingClientRect();
      before.set(k, r.top);
      olds.push({ k, li, r, cls: li.parentNode.className });
    });
    const c = pulse && $$(`[data-view="${st.tab}"] li[data-id] .chk`).find(b => b.closest('li').dataset.id === pulse);
    if (c) tap = c.getBoundingClientRect();
  }
  const oldTitle = $('#title').textContent;
  draw();
  if (moving) {
    const now = rowsNow();
    // 지운 줄은 그 자리에서 옆으로 빠지며 사라진다. 화면에서만 빠진 줄(다른 달, 접힌 목록)은 그냥 둔다
    const ids = new Set();
    for (const k in db) db[k].forEach(x => ids.add(x.id));
    let n = 0;
    olds.forEach(o => {
      if (now.has(o.k) || ids.has(o.li.dataset.id) || n >= 6 || o.r.bottom < 0 || o.r.top > innerHeight) return;
      n++;
      ghost(o);
    });
    if (tap && $('.chk.on.squash')) burst(tap.left + tap.width / 2, tap.top + tap.height / 2);
    const fresh = [];
    now.forEach((li, k) => {
      const top = li.getBoundingClientRect().top;
      if (before.has(k)) {
        const d = before.get(k) - top;
        if (Math.abs(d) > 2) li.animate([{ transform: `translateY(${d}px)` }, { transform: 'none' }], { duration: 340, easing: 'cubic-bezier(.2,.9,.3,1)' });
      } else if (before.size || arrived) {
        fresh.push(li);
        li.animate([{ opacity: 0, transform: 'translateY(-10px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: 'cubic-bezier(.2,.9,.3,1)' });
      }
    });
    if (fresh.length === 1 && !olds.some(o => !now.has(o.k) && !ids.has(o.li.dataset.id))) {
      const r = fresh[0].getBoundingClientRect();
      if (r.top > 60 && r.bottom < innerHeight - 90) burst(r.left + 30, r.top + r.height / 2, 6);
    }
    if (oldTitle && oldTitle !== $('#title').textContent)
      $('#title').animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'ease-out' });
  }
  lastTab = st.tab;
}
function ghost({ li, r, cls }) {
  const host = $(`[data-view="${st.tab}"]`), ul = document.createElement('ul');
  if (!host) return;
  li.removeAttribute('data-id');
  li.classList.remove('open');
  ul.className = cls + ' ghost';
  ul.setAttribute('aria-hidden', 'true');
  ul.style.left = r.left + 'px'; ul.style.top = r.top + 'px'; ul.style.width = r.width + 'px';
  ul.append(li);
  host.append(ul);
  ul.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(-36px) scale(.95)' }], { duration: 260, easing: 'cubic-bezier(.4,0,.8,.4)', fill: 'forwards' });
  setTimeout(() => ul.remove(), 280);
}
// 체크하거나 하트를 채웠을 때 그 자리에서 작은 점들이 튄다
function burst(x, y, n = 7) {
  if (calm.matches || !document.body.animate) return;
  const b = document.createElement('div');
  b.className = 'burst';
  b.setAttribute('aria-hidden', 'true');
  b.style.left = x + 'px'; b.style.top = y + 'px';
  document.body.append(b);
  const ring = document.createElement('b');
  b.append(ring);
  ring.animate([{ transform: 'scale(.3)', opacity: .7 }, { transform: 'scale(1)', opacity: 0 }], { duration: 420, easing: 'ease-out', fill: 'forwards' });
  for (let i = 0; i < n; i++) {
    const d = document.createElement('i'), a = i / n * Math.PI * 2 + .4, far = 20 + (i % 2) * 9;
    b.append(d);
    d.animate([{ transform: 'translate(0, 0) scale(1)', opacity: 1 }, { transform: `translate(${Math.cos(a) * far}px, ${Math.sin(a) * far}px) scale(.3)`, opacity: 0 }], { duration: 480, easing: 'cubic-bezier(.15,.8,.3,1)', fill: 'forwards' });
  }
  setTimeout(() => b.remove(), 520);
}
function draw() {
  if (!db.pot.some(p => p.id === st.pot)) st.pot = db.pot[0] ? db.pot[0].id : '';
  $('#me').innerHTML = (faceOf(me(), 56) || '') + `<span>${me() ? esc(me()) : '이름과 그림 정하기'}</span>`;
  $('#fam').innerHTML = db.fam.filter(f => f.name !== me()).map(f => `<span class="mem">${face(f.face, 40)}<span>${esc(f.name)}</span></span>`).join('');
  $$('[data-seg]').forEach(b => b.classList.toggle('on', st[b.dataset.seg] === b.dataset.v));
  const lists = { stock: rStock, shop: rShop, supply: rSupply, recipes: rRecipes, money: rMoney, todo: rTodo };
  for (const k in lists) $('#l-' + k).innerHTML = loaded ? lists[k]() : SK;
  rCal();
  $('#today').innerHTML = rHome();
  $('#week').innerHTML = rWeek();
  // 금액이 바뀌면 전 숫자에서 새 숫자로 굴러간다(무엇이 달라졌는지 보이게). 움직임 줄이기에서는 바로 바뀐다
  $$('[data-cnt]').forEach(e => {
    const k = e.dataset.key, to = Number(e.dataset.cnt), from = cnts[k];
    cnts[k] = to;
    if (from === undefined || from === to || calm.matches || st.tab !== 'money') return;
    const t0 = performance.now(), tail = e.dataset.tail || '';
    const step = now => {
      if (!e.isConnected) return;
      const p = Math.max(0, Math.min(1, (now - t0) / 600)), v = from + (to - from) * (1 - Math.pow(1 - p, 3));
      e.textContent = won(v) + tail;
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    // 화면이 가려져 그림 차례가 멈춰도 끝 숫자는 맞게 남긴다
    setTimeout(() => { if (e.isConnected && cnts[k] === to) e.textContent = won(to) + tail; }, 700);
  });
  $$('[data-h]').forEach(e => { requestAnimationFrame(() => { e.style.transform = `translateY(${100 - Number(e.dataset.h)}%)`; }); });
  $$('[data-w]').forEach(e => { requestAnimationFrame(() => { e.style.transform = `translateX(${Number(e.dataset.w) - 100}%)`; }); });
  const th = document.documentElement.dataset.theme || 'tomato';
  $$('[data-pick]').forEach(b => b.classList.toggle('on', b.dataset.pick === th));
  $('#tidy').hidden = !db.shop.some(x => x.done);
  $$('[data-clear]').forEach(b => { b.hidden = db[b.dataset.clear].length < 2; });
  hintSwipe();
  $('#title').textContent = title();
  if (loaded && !arrived) {
    arrived = true;
    $$('#app ul').forEach(u => u.classList.add('arrive'));
    setTimeout(() => $$('#app ul').forEach(u => u.classList.remove('arrive')), 700);
  }
  pulse = null;
}

function setTab(t) {
  if (!TABS.includes(t)) t = 'home';
  const g = groupOf(t);
  st.tab = t; st.sub[g] = t; st.q = '';
  $('#q').value = ''; $('#search').classList.remove('on');
  $('#search').hidden = t === 'home' || t === 'set' || t === 'cal' || t === 'todo' || t === 'money';
  $('#monthNav').hidden = !(t === 'cal' || t === 'money');
  $('#fab').hidden = t === 'set';
  $('#fabText').textContent = FAB[t] || '';
  if (t === 'set') refreshPush();
  $$('[data-view]').forEach(s => { s.hidden = s.dataset.view !== t; });
  $$('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  $$('[data-nav]').forEach(b => b.classList.toggle('on', b.dataset.nav === g));
  $('#glide').style.transform = `translateX(${GROUPS.indexOf(g) * 100}%)`;
  window.scrollTo(0, 0);
  render();
  const secEl = $(`[data-view="${t}"]`);
  secEl.classList.remove('enter'); void secEl.offsetWidth; secEl.classList.add('enter');
}

/* 가족과 프로필 그림. 그림은 직접 그린 것만 쓴다(기본 이모지 아님) */
const FACE_SHAPES = {
  tomato: '<circle cx="20" cy="23" r="14" fill="#e8503a"/><path d="M20 11c-2-3-5-4-7-3 2 1 3 2 4 4-2 0-4 1-5 2 3 1 6 0 8-1 2 1 5 2 8 1-1-1-3-2-5-2 1-2 2-3 4-4-2-1-5 0-7 3z" fill="#3f9b57"/>',
  egg: '<ellipse cx="20" cy="22" rx="12.5" ry="15" fill="#fff4dc" stroke="#e6d3ab" stroke-width="1.2"/>',
  tofu: '<rect x="6.5" y="9" width="27" height="25" rx="8" fill="#fbf6ea" stroke="#e3d8bf" stroke-width="1.2"/>',
  peach: '<path d="M20 36c-9 0-14-6-14-13 0-6 4-10 8.500-10 2.500 0 4.200 1 5.500 2.600 1.300-1.600 3-2.600 5.500-2.600C30 13 34 17 34 23c0 7-5 13-14 13z" fill="#ffb1a3"/><path d="M21 12c0-4 3-7 7-7 0 4-3 7-7 7z" fill="#58a55c"/>',
  broccoli: '<circle cx="12" cy="17" r="8" fill="#4f9d58"/><circle cx="28" cy="17" r="8" fill="#4f9d58"/><circle cx="20" cy="12" r="8.500" fill="#4f9d58"/><circle cx="20" cy="24" r="12" fill="#62b36a"/>',
  bread: '<path d="M8 16a7 7 0 0 1 7-7h10a7 7 0 0 1 7 7c0 2-1 3.500-2.500 4.500V31a3.500 3.500 0 0 1-3.500 3.500H14A3.500 3.500 0 0 1 10.500 31V20.500C9 19.500 8 18 8 16z" fill="#f4d19c" stroke="#d6a763" stroke-width="1.200"/>',
  berry: '<circle cx="20" cy="23" r="13.500" fill="#6670d6"/><path d="M20 12.500l-2.600-3.500 2.600 1.200 2.600-1.200z" fill="#3c4296"/>',
  lemon: '<path d="M5 23c0-7 6.500-12 15-12s15 5 15 12-6.500 12-15 12S5 30 5 23z" fill="#ffd84f"/><path d="M4 22l2.500 1.500L4 25zM36 22l-2.500 1.500L36 25z" fill="#f2c230"/>'
};
const FACE_NAMES = { tomato: '토마토', egg: '계란', tofu: '두부', peach: '복숭아', broccoli: '브로콜리', bread: '식빵', berry: '블루베리', lemon: '레몬' };
function face(key, size = 28) {
  const shape = (FACE_SHAPES[key] || '').replace(/(\.\d)00/g, '$1');
  if (!shape) return '';
  return `<svg class="face" viewBox="0 0 40 40" width="${size}" height="${size}" aria-hidden="true">${shape}<circle cx="15" cy="23" r="1.5" fill="#2b2420"/><circle cx="25" cy="23" r="1.5" fill="#2b2420"/><path d="M17.3 26.8q2.7 2.6 5.400 0" fill="none" stroke="#2b2420" stroke-width="1.400" stroke-linecap="round"/><circle cx="11.5" cy="27" r="2.200" fill="#ff7b7b" opacity=".45"/><circle cx="28.500" cy="27" r="2.200" fill="#ff7b7b" opacity=".45"/></svg>`.replace(/(\.\d)00/g, '$1');
}
function faceOf(name, size) {
  const f = db.fam.find(x => x.name === name);
  return f ? face(f.face, size) : '';
}

/* 할 일 */
function names() {
  const s = new Set();
  for (const x of db.fam) if (x.name) s.add(x.name);
  if (me()) s.add(me());
  for (const x of db.money) if (x.who) s.add(x.who);
  for (const x of db.todo) if (x.who && x.who !== '같이') s.add(x.who);
  return [...s].slice(0, 4);
}
function dueText(s) {
  const d = dday(s);
  if (d < 0) return [`${-d}일 지남`, true];
  if (d === 0) return ['오늘', false];
  if (d === 1) return ['내일', false];
  const p = parse(s);
  return [`${p.getMonth() + 1}월 ${p.getDate()}일`, false];
}
function todoRow(x) {
  const due = okDate(x.due) && !x.done ? dueText(x.due) : null;
  const who = [x.who, x.cat].filter(Boolean).map(esc).join(' · ');
  return `<li data-id="${esc(x.id)}" class="${x.done ? 'done' : ''}"><button type="button" class="chk ${x.done ? 'on' : ''} ${pulse === x.id ? 'squash' : ''}" data-do="check" aria-label="했어요"></button><button type="button" class="txt" data-do="edit"><b>${esc(x.title)}</b><small><span class="soft">${who}</span>${due ? `${who ? '<span class="soft"> · </span>' : ''}<span class="${due[1] ? 'red' : 'soft'}">${esc(due[0])}</span>` : ''}</small></button>${x.who === '같이' ? db.fam.map(f => face(f.face, 26)).join('') : faceOf(x.who, 30)}</li>`;
}
function todoSort(a, b) {
  const ka = okDate(a.due) || '9', kb = okDate(b.due) || '9';
  return ka < kb ? -1 : ka > kb ? 1 : (a.at || 0) - (b.at || 0);
}
function rTodo() {
  const t = today();
  const open = db.todo.filter(x => !x.done).sort(todoSort);
  const now = open.filter(x => okDate(x.due) && x.due <= t), later = open.filter(x => !(okDate(x.due) && x.due <= t));
  const done = db.todo.filter(x => x.done).sort((a, b) => (b.at || 0) - (a.at || 0));
  // 남은 할 일이 없으면 가족 얼굴이 폴짝거리며 알려 준다
  const cheer = !open.length && done.length ? `<li class="none art">${art('todo')}<span>오늘은 여기까지. 수고했어요</span></li>` : '';
  return (cheer + (now.length ? '<li class="head">오늘까지</li>' + now.map(todoRow).join('') : '') +
    (later.length ? '<li class="head">나중에</li>' + later.map(todoRow).join('') : '') +
    (done.length ? `<li class="head"><button type="button" id="doneToggle">한 일 ${done.length}개 ${st.showDone ? '접기' : '보기'}</button></li>` + (st.showDone ? done.slice(0, 30).map(todoRow).join('') : '') : '')) ||
    empty(db.todo.length ? '오늘은 여기까지. 수고했어요' : '할 일을 적어 보세요. 분리수거, 화분 물 주기 같은 것', 'todo');
}
const TODO_CATS = ['집안일', '볼일', '약속', '기타'];
// 누가 할지 고르기: 가족 한 사람씩(그림과 함께) 또는 같이. 가족 이름이 아직 없으면 묻지 않는다
function whoPick(val) {
  const ns = names();
  if (!ns.length) return '';
  const opts = [...ns.map(n => [n, n]), ['같이', '같이']];
  const cur = opts.some(o => o[0] === val) ? val : '같이';
  return '<div class="pick who">' + opts.map(([v, l]) =>
    `<label><input type="radio" name="who" value="${esc(v)}" ${v === cur ? 'checked' : ''}><span>${faceOf(v, 24)}${esc(l)}</span></label>`).join('') + '</div>';
}
// it이 없으면 새로 적는 창이다. 제목만 적고 저장해도 된다
function todoSheet(it, ev) {
  const isNew = !it;
  it = it || { id: crypto.randomUUID(), title: '', who: '같이', due: today(), cat: '', done: false, at: Date.now() };
  sheet(`<h2>${isNew ? '할 일 추가' : esc(it.title)}</h2>
    ${field('할 일', 'title', it.title, 'required enterkeyhint="done" placeholder="분리수거, 화분 물 주기"')}
    ${whoPick(it.who)}
    ${field('언제까지', 'due', okDate(it.due), 'type="date"')}
    <div class="quick"><button type="button" data-days="0">오늘</button><button type="button" data-days="1">내일</button><button type="button" data-days="7">1주 뒤</button><button type="button" data-days="">없음</button></div>
    ${pick('cat', [['', '분류 없음'], ...TODO_CATS.map(c => [c, c])], TODO_CATS.includes(it.cat) ? it.cat : '')}
    ${isNew ? '<div class="acts"><button class="main mag">추가</button><button type="button" data-act="close">닫기</button></div>' : ACTS()}`, ev, {
    msg: isNew ? '할 일을 추가했어요' : '저장했어요',
    save: v => { if (v.title.trim()) put('todo', { ...it, ...v, title: v.title.trim() }); },
    del: () => del('todo', it.id),
    close: () => {}
  });
}

function dayMarks() {
  const now = new Date(), yms = [st.ym, [now.getFullYear(), now.getMonth()], [now.getFullYear(), now.getMonth() + 1]];
  const rules = db.rule.flatMap(r => yms.map(ym => ruleDate(r, [new Date(ym[0], ym[1], 1).getFullYear(), new Date(ym[0], ym[1], 1).getMonth()])));
  const yrs = [...new Set([st.ym[0], now.getFullYear(), now.getFullYear() + 1])];
  const marks = new Set(db.cal.flatMap(x => yearly(x) ? [x.date, ...yrs.map(y => y + x.date.slice(4)).filter(d => d > x.date)] : [x.date]).concat(db.stock.map(x => x.exp), db.todo.filter(x => !x.done).map(x => x.due), rules).filter(okDate));
  marks.pay = new Set(db.rule.filter(r => r.type === 'in').flatMap(r => yms.map(ym => ruleDate(r, [new Date(ym[0], ym[1], 1).getFullYear(), new Date(ym[0], ym[1], 1).getMonth()]))));
  return marks;
}

/* 오늘: 열자마자 챙길 것만 보여 준다. 누르면 그 화면으로 간다 */
function rWeek() {
  const t = today(), now = new Date(), marks = dayMarks(), hs = hearts();
  let h = [...WD].map(w => `<span>${w}</span>`).join('');
  for (let i = 0; i < 7; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() + i), s = ymd(d);
    h += `<button type="button" data-day="${s}" class="${s === t ? 'sel' : ''} ${marks.has(s) ? 'has' : ''} ${marks.pay.has(s) ? 'pay' : ''}"><i>${d.getDate()}</i>${heartMark(hs, s)}</button>`;
  }
  return h;
}

const svgIc = d => `<svg class="ic" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">${d}</svg>`;
const IC = {
  cal: svgIc('<rect x="4" y="5" width="16" height="15.5" rx="2.5"/><path d="M4 10h16M8.5 3v3.5M15.5 3v3.5"/><circle class="dot" cx="9" cy="15" r="1.4"/>'),
  todo: svgIc('<rect x="4" y="4" width="16" height="16" rx="4.5"/><path d="M8.3 12.3l2.6 2.6 4.8-5.3"/>'),
  stock: svgIc('<rect x="6" y="3" width="12" height="18" rx="2.5"/><path d="M6 10h12M9.5 6v1.5M9.5 13v3"/>'),
  shop: svgIc('<path d="M4 10h16l-1.6 9.2a1 1 0 0 1-1 .8H6.6a1 1 0 0 1-1-.8z"/><path d="M8.5 10l2.5-6M15.5 10 13 4M10 14v2.5M14 14v2.5"/>'),
  supply: svgIc('<path d="M9.5 2.5h5v3L17 8v12a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 20V8l2.5-2.5z"/><path d="M9.5 16.5h5"/>'),
  car: svgIc('<path d="M4 16.5v-4.3l2-5.2h12l2 5.2v4.3z"/><path d="M4.5 12h15M6.5 16.5v2M17.5 16.5v2"/><circle class="dot" cx="8" cy="14.3" r="1"/><circle class="dot" cx="16" cy="14.3" r="1"/>'),
  money: svgIc('<circle cx="12" cy="12" r="8.5"/><path d="M8.3 9.5l1.5 5.2L12 9.5l2.2 5.2 1.5-5.2"/>'),
  go: '<svg class="go" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>'
};

function rHome() {
  if (!loaded) return '<ul>' + SK + '</ul>';
  const t = today(), now = new Date();
  const line = (a, b, red) => `<span class="row"><span>${esc(a)}</span><span class="${red ? 'red' : 'soft'}">${esc(b || '')}</span></span>`;
  // 머리줄(그림, 제목, 화살표)을 누르면 그 화면으로 간다. after는 버튼 밖에 두는 내용(체크할 수 있는 줄)
  const block = (tab, head, body, after = '') => `<div class="card"><button type="button" class="blk" data-tab="${tab}"><span class="h">${IC[tab === 'cal' ? 'cal' : tab]}<span>${esc(head)}</span>${IC.go}</span>${body}</button>${after}</div>`;
  const out = [], tiles = [];
  let money = '';
  // 숫자 하나로 충분한 것은 작은 타일 두 칸으로, 내용을 읽어야 하는 것(일정, 할 일, 가계부)은 넓은 면으로 둔다
  const tile = (attr, ic, head, big, sub, red) => `<button type="button" class="tile" ${attr}><span class="h">${ic}<span>${esc(head)}</span></span><strong class="${red ? 'red' : ''}">${esc(big)}</strong><small class="soft">${esc(sub || '')}</small></button>`;

  const car = db.car[0];
// 차를 가지고 나가 있으면 지난 주차 자리를 보여 주지 않는다(운전 중인데 "집 B2"가 떠 있으면 헷갈린다는 사용자 의견)
  if (car && car.place) tiles.push(tile('data-car', IC.car, '주차', car.out ? '나가 있음' : [car.place, car.spot].filter(Boolean).join(' '), [car.who, carWhen(car.at)].filter(Boolean).join(' · ')));

  // 실적 카드: 이번 달에 얼마 썼고 실적까지 얼마 남았는지
  for (const r of cardRules()) {
    const ymN = [now.getFullYear(), now.getMonth()], use = cardUse(r, ymN), goal = Number(r.goal) || 0;
    tiles.push(tile('data-tab="money"', IC.money, r.name + ' 실적', goal ? (use >= goal ? '다 채움' : won(goal - use) + ' 남음') : won(use) + ' 씀', goal ? `${won(use).replace('원', '')} / ${won(goal)}` : '실적 금액 정하기'));
  }
  const byTime = (a, b) => String(a.time || '').localeCompare(String(b.time || ''));
  const ev = calOn(t).filter(x => !calPast(x)).sort(byTime);
  const nx = db.cal.map(x => calNext(x, t)).filter(x => okDate(x.date) && x.date > t).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : byTime(a, b))[0];
  if (ev.length) out.push(block('cal', `오늘 일정 ${ev.length}개`, ev.map(x => line(x.title, [niceTime(x.time), x.place].filter(Boolean).join(' · '))).join('')));
  // 곧 다가오는 것: 이레 안의 일정(생일·기념일 포함)과 사흘 안에 나가거나 들어오는 정해진 돈
  const ahead = n => ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n)), away = d => dday(d) === 1 ? '내일' : dday(d) + '일 뒤';
  const in7 = ahead(7), in3 = ahead(3), ymNow = [now.getFullYear(), now.getMonth()], ymNext = [now.getFullYear(), now.getMonth() + 1];
  const soon = db.cal.map(x => calNext(x, t)).filter(x => okDate(x.date) && x.date > t && x.date <= in7).map(x => ({ d: x.date, time: x.time, a: x.title, b: [away(x.date), niceTime(x.time)].filter(Boolean).join(' · ') }));
  for (const ym of [ymNow, ymNext]) db.rule.forEach(r => {
    const d = ruleDate(r, ym);
    if (d > t && d <= in3 && !ruleDone(r, ym)) soon.push({ d, time: '', a: r.name + (r.type === 'in' ? ' 들어오는 날' : ' 나가는 날'), b: [away(d), Number(r.amt) ? won(r.amt) : ''].filter(Boolean).join(' · ') });
  });
  soon.sort((x, y) => x.d < y.d ? -1 : x.d > y.d ? 1 : byTime(x, y));
  if (soon.length) out.push(block('cal', '곧 다가오는 것', soon.slice(0, 5).map(x => line(x.a, x.b)).join('')));
  else if (!ev.length && nx) out.push(block('cal', '다가오는 일정', line(nx.title, nice(nx.date))));

  const td = db.todo.filter(x => !x.done && okDate(x.due) && x.due <= t).sort(todoSort);
  if (td.length) out.push(block('todo', `오늘 할 일 ${td.length}개`, '', '<ul data-kind="todo">' + td.slice(0, 5).map(todoRow).join('') + '</ul>'));

  const nowYm = [now.getFullYear(), now.getMonth()];
  const due = db.rule.filter(r => ruleDate(r, nowYm) <= t && !ruleDone(r, nowYm));
  if (db.money.length || db.pot.length || due.length) {
    const spent = sum(db.money.filter(x => x.type !== 'in' && !x.card && inMonth(x, nowYm)));
    const pots = db.pot.map(p => {
      const lim = Number(p.limit);
      if (!lim) { const m = potMonth(p, nowYm); return m.have ? line(p.name, m.left < 0 ? won(-m.left) + ' 모자람' : won(m.left) + ' 남음', m.left < 0) : ''; }
      const left = lim - limUsed(p, now.getFullYear());
      return line(p.name, left < 0 ? won(-left) + ' 넘음' : won(left) + ' 남음', left < 0);
    }).join('');
    const todoMoney = due.length ? `<span class="more soft">${due.slice(0, 3).map(r => esc(r.name)).join(', ')}${due.length > 3 ? ' 등' : ''}</span>` : '';
    const endLine = ruleEnds().slice(0, 2).map(({ r, d }) => `<span class="more ${d <= 7 ? 'red' : ''}">${esc(r.name)} ${endText(d)}</span>`).join('');
    money = block('money', due.length ? `가계부 확인할 것 ${due.length}개` : `이번 달 ${won(spent)} 씀`, pots + todoMoney + endLine);
  }
  if (money) out.push(money);

  const left = db.shop.filter(x => !x.done);
  if (left.length) tiles.push(tile('data-tab="shop"', IC.shop, '살 것', left.length + '개', left.slice(0, 3).map(x => x.name).join(', ')));
  const u = urgent().sort((a, b) => a.exp < b.exp ? -1 : 1);
  if (u.length) tiles.push(tile('data-tab="stock"', IC.stock, '빨리 먹을 것', u.length + '개', u.slice(0, 3).map(x => x.name).join(', '), true));
  const low = db.supply.filter(x => x.st === 'low' || x.st === 'none');
  if (low.length) tiles.push(tile('data-tab="supply"', IC.supply, '떨어져 가는 것', low.length + '개', low.slice(0, 3).map(x => x.name).join(', ')));
  if (tiles.length) out.unshift(`<div class="tiles">${tiles.join('')}</div>`);
  return out.join('') || '<div class="card"><p class="none">오늘은 챙길 게 없어요</p></div>';
}

function swipe(dir, onGrid) {
  const t = st.tab, g = NAV[groupOf(t)];
  if (t === 'cal' && onGrid) { const d = new Date(st.ym[0], st.ym[1] + dir, 1); st.ym = [d.getFullYear(), d.getMonth()]; render(); }
  else if (t === 'money') { const d = new Date(st.mm[0], st.mm[1] + dir, 1); st.mm = [d.getFullYear(), d.getMonth()]; render(); }
  else if (g.length > 1) {
    const i = g.indexOf(t) + dir;
    if (i < 0 || i >= g.length) return;
    setTab(g[i]);
  } else return;
  haptic();
  const sec = $(`[data-view="${st.tab}"]`);
  sec.classList.remove('sl', 'sr'); void sec.offsetWidth; sec.classList.add(dir > 0 ? 'sl' : 'sr');
}

// 손끝 진동. 안드로이드는 vibrate를 쓰고, 아이폰은 vibrate가 없어서 스위치 칸이 눌릴 때 나는 기본 진동을 빌린다.
// 아이폰 버전에 따라 안 날 수 있다. 안 나도 아무 문제 없이 지나간다
let hapEl;
function haptic() {
  try {
    if (navigator.vibrate) { navigator.vibrate(8); return; }
    if (!hapEl) {
      hapEl = document.createElement('label');
      hapEl.className = 'hap';
      hapEl.setAttribute('aria-hidden', 'true');
      const i = document.createElement('input');
      i.type = 'checkbox';
      i.setAttribute('switch', '');
      i.tabIndex = -1;
      hapEl.append(i);
      document.body.append(hapEl);
    }
    hapEl.click();
  } catch {}
}

let toastT;
// 되돌릴 수 있는 일에는 "되돌리기"를 붙여 5초 동안 띄운다
function toast(msg, undo) {
  haptic();
  const el = $('#toast');
  el.textContent = msg;
  if (undo) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = '되돌리기';
    b.onclick = () => { el.classList.remove('on'); undo(); };
    el.append(b);
  }
  el.classList.toggle('act', !!undo);
  el.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('on'), undo ? 5000 : 2200);
}
// fn을 하기 전 모습을 기억해 두었다가, 되돌리기를 누르면 달라진 것만 원래대로 돌린다
function undoable(msg, fn) {
  const before = JSON.parse(JSON.stringify(db));
  const said = fn();
  toast(said || msg, () => {
    for (const k in before) {
      const now = new Map(db[k].map(x => [x.id, x])), old = new Map(before[k].map(x => [x.id, x]));
      for (const [id, x] of old) if (!now.has(id) || JSON.stringify(now.get(id)) !== JSON.stringify(x)) put(k, x);
      for (const id of now.keys()) if (!old.has(id)) del(k, id);
    }
  });
}

/* 창: 누른 자리에서 열린다 */
let cur = null;
// 창은 아래에서 밀려 올라오고, 닫을 때는 아래로 내려간다. quiet는 내용만 바꿀 때(움직임 없이)
let closeT;
function sheet(html, ev, handlers, quiet) {
  const d = $('#dim'), s = $('#sheet');
  clearTimeout(closeT);
  const wasOpen = !d.hidden && !d.classList.contains('closing');
  d.classList.remove('closing');
  s.style.transform = '';
  s.innerHTML = html;
  s.setAttribute('role', 'dialog');
  s.setAttribute('aria-modal', 'true');
  const hd = s.querySelector('h2');
  if (hd) { hd.id = 'sheetTitle'; s.setAttribute('aria-labelledby', 'sheetTitle'); } else s.removeAttribute('aria-labelledby');
  d.hidden = false;
  // 창이 떠 있는 동안 뒤 화면이 따라 움직이지 않게 묶는다
  document.documentElement.classList.add('lock');
  cur = handlers;
  if (!quiet && !wasOpen) {
    s.classList.remove('open'); void s.offsetWidth; s.classList.add('open');
  }
  if (!quiet) s.scrollTop = 0;
}
function closeSheet() {
  const d = $('#dim');
  cur = null;
  if (d.hidden) return;
  d.classList.add('closing');
  clearTimeout(closeT);
  closeT = setTimeout(() => { d.hidden = true; d.classList.remove('closing'); $('#sheet').innerHTML = ''; $('#sheet').style.transform = ''; document.documentElement.classList.remove('lock'); }, 230);
}
function values() { return Object.fromEntries([...new FormData($('#sheet'))].map(([k, v]) => [k.replace(/^f_/, ''), v])); }

// 날짜는 휴대폰 기본 표시("Dec 30, 2026") 대신 한글로 보여 준다. 기본 날짜 칸은 투명하게 위에 겹쳐 두어 누르면 달력이 뜬다
function dateText(v) {
  if (!okDate(v)) return '';
  const d = parse(v);
  return (d.getFullYear() === new Date().getFullYear() ? '' : d.getFullYear() + '년 ') + nice(v);
}
function field(label, name, val, attr = '') {
  if (attr.includes('type="date"')) {
    const t = dateText(val);
    return `<label>${label}<span class="date"><span class="dv ${t ? '' : 'soft'}">${t || '날짜 없음'}</span><input name="${name}" value="${esc(val)}" ${attr}></span></label>`;
  }
  // 시간은 휴대폰 기본 고르기(1분 단위) 대신 시와 분(5분 단위)을 따로 고른다
  if (attr.includes('type="time"')) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(val || ''));
    let h = m ? Number(m[1]) : -1, mi = m ? Math.round(Number(m[2]) / 5) * 5 : 0;
    if (mi === 60) { mi = 0; h = (h + 1) % 24; }
    const hl = x => (x < 12 ? '오전 ' : '오후 ') + (x % 12 || 12) + '시';
    const hs = '<option value="">시간 없음</option>' + Array.from({ length: 24 }, (_, x) => `<option value="${x}" ${x === h ? 'selected' : ''}>${hl(x)}</option>`).join('');
    const ms = Array.from({ length: 12 }, (_, x) => `<option value="${x * 5}" ${x * 5 === mi ? 'selected' : ''}>${String(x * 5).padStart(2, '0')}분</option>`).join('');
    const v = h < 0 ? '' : String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0');
    return `<label>${label}<span class="tm"><select data-h aria-label="시">${hs}</select><select data-m aria-label="분" ${h < 0 ? 'hidden' : ''}>${ms}</select><input type="hidden" name="${name}" value="${v}"></span></label>`;
  }
  // 칸 이름이 title, name이면 아이폰이 연락처 자동 완성 막대를 띄운다. 화면에서는 다른 이름을 쓰고 values()에서 되돌린다
  const nm = name === 'title' || name === 'name' ? 'f_' + name : name;
  return `<label>${label}<input name="${nm}" value="${esc(val)}" autocomplete="off" ${attr}></label>`;
}
function pick(name, opts, val) {
  return '<div class="pick">' + opts.map(([v, l]) =>
    `<label><input type="radio" name="${name}" value="${esc(v)}" ${v === val ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('') + '</div>';
}
const ACTS = (extra = '') => `<div class="acts"><button class="main mag">저장</button>${extra}<button type="button" class="del" data-act="del">지우기</button></div>`;

function addShop(name, kind, store) {
  name = String(name || '').trim();
  if (!name || db.shop.some(x => x.name === name && !x.done)) return false;
  put('shop', { id: crypto.randomUUID(), name, kind, store: store || '', done: false, at: Date.now() });
  noteShop(name);
  return true;
}

function stockSheet(it, ev) {
  const places = ['냉장', '냉동', '실온'].map(p => [p, p]);
  sheet(`<h2>${esc(it.name)}</h2>
    <div class="two">${field('이름', 'name', it.name, 'required')}${field('양', 'qty', it.qty)}</div>
    ${pick('place', places, it.place || '냉장')}
    ${field('유통기한', 'exp', okDate(it.exp), 'type="date"')}
    <div class="quick"><button type="button" data-days="3">3일 뒤</button><button type="button" data-days="7">1주 뒤</button><button type="button" data-days="30">1달 뒤</button><button type="button" data-days="">없음</button></div>
    ${field('메모', 'memo', it.memo)}
    ${ACTS('<button type="button" data-act="toShop">장보기에 담기</button>')}`, ev, {
    save: v => put('stock', { ...it, ...v }),
    toShop: () => { toast(addShop(it.name, 'food') ? '장보기에 담았어요' : '이미 담겨 있어요'); },
    del: () => del('stock', it.id)
  });
}

function shopSheet(it, ev) {
  const stores = shopStores();
  sheet(`<h2>${esc(it.name)}</h2>
    ${field('이름', 'name', it.name, 'required')}
    ${pick('kind', [['food', '식품'], ['supply', '생필품']], it.kind === 'supply' ? 'supply' : 'food')}
    ${pick('store', [['', '어디서든'], ...(it.store && !stores.includes(it.store) ? stores.concat(it.store) : stores).map(s => [s, s])], it.store || '')}
    ${field('새 가게 만들기', 'newstore', '', 'maxlength="12" placeholder="적으면 이 가게로 옮겨요"')}
    <div class="links"><a href="https://www.coupang.com/np/search?q=${encodeURIComponent(it.name)}" target="_blank" rel="noopener noreferrer">쿠팡에서 찾기</a></div>
    ${ACTS()}`, ev, {
    save: v => { const { newstore, ...rest } = v; put('shop', { ...it, ...rest, store: String(newstore || '').trim().slice(0, 12) || v.store || '' }); },
    del: () => del('shop', it.id)
  });
}

function supplySheet(it, ev) {
  const cats = supplyCats(), cur = supplyCat(it);
  sheet(`<h2>${esc(it.name)}</h2>
    ${field('이름', 'name', it.name, 'required')}
    ${pick('cat', (cats.includes(cur) ? cats : cats.concat(cur)).map(c => [c, c]), cur)}
    ${field('새 분류 만들기', 'newcat', '', 'maxlength="10" placeholder="적으면 이 이름의 분류로 옮겨요"')}
    ${field('메모', 'memo', it.memo, 'placeholder="어디 것, 몇 개씩 사는지"')}
    ${ACTS()}`, ev, {
    save: v => { const { newcat, ...rest } = v; put('supply', { ...it, ...rest, cat: String(newcat || '').trim().slice(0, 10) || v.cat || cur }); },
    del: () => del('supply', it.id)
  });
}

function calSheet(it, ev) {
  const isNew = !it;
  it = it || { id: crypto.randomUUID(), title: '', date: st.day, time: '', memo: '', who: '같이', place: '' };
  // 전에 적었던 장소는 늘어놓지 않고, 장소 칸에 글자를 칠 때만 후보로 뜬다(사용자 요청)
  const places = [...new Set(db.cal.slice().sort((a, b) => String(b.date).localeCompare(String(a.date))).map(x => String(x.place || '').trim()).filter(Boolean))].filter(p => p !== it.place).slice(0, 12);
  sheet(`<h2>${isNew ? '일정 추가' : esc(it.title)}</h2>
    ${field('일정', 'title', it.title, 'required enterkeyhint="done"')}
    <div class="two">${field('날짜', 'date', okDate(it.date), 'type="date" required')}${field('시간', 'time', it.time, 'type="time"')}</div>
    ${pick('rep', [['once', '한 번'], ['year', '해마다']], isNew ? '' : yearly(it) ? 'year' : 'once')}
    ${isNew ? '<small class="soft hint">안 고르면 생일·기념일만 해마다 떠요</small>' : ''}
    ${whoPick(it.who)}
    ${field('장소', 'place', it.place || '', 'maxlength="40" list="placeList" autocomplete="off" placeholder="병원 이름, 식당, 부모님 댁"')}
    <datalist id="placeList">${places.map(p => `<option value="${esc(p)}"></option>`).join('')}</datalist>
    ${it.place ? `<div class="links"><a href="https://map.naver.com/p/search/${encodeURIComponent(it.place)}" target="_blank" rel="noopener noreferrer">네이버 지도</a><a href="https://map.kakao.com/?q=${encodeURIComponent(it.place)}" target="_blank" rel="noopener noreferrer">카카오맵</a></div>` : ''}
    ${field('메모', 'memo', it.memo)}
    ${isNew ? '<div class="acts"><button class="main mag">추가</button><button type="button" data-act="close">닫기</button></div>' : ACTS()}`, ev, {
    msg: isNew ? '일정을 추가했어요' : '저장했어요',
    save: v => { if (v.title.trim()) put('cal', { ...it, ...v, title: v.title.trim() }); },
    del: () => del('cal', it.id),
    close: () => {}
  });
}

function lines(s) { return String(s || '').split('\n').map(x => x.trim()).filter(Boolean); }
function scale(s, k) {
  if (k === 1) return s;
  return String(s).replace(/(\d+)\/(\d+)|\d+(?:\.\d+)?/g, (m, a, b) => String(Math.round((b ? a / b : parseFloat(m)) * k * 10) / 10));
}

function recipeSheet(r, ev, n) {
  const base = Number(r.base) > 0 ? Number(r.base) : 2;
  n = n || base;
  const ing = lines(r.ing).map(l => { const [a, ...b] = l.split('|'); return [a.trim(), b.join('|').trim()]; });
  const have = db.stock.map(x => String(x.name || '')).filter(Boolean);
  const miss = ing.map(x => x[0]).filter(nm => nm && !have.some(h => h.includes(nm) || nm.includes(h)));
  const sub = [r.cat, r.min ? r.min + '분' : ''].filter(Boolean).map(esc).join(' · ');
  sheet(`<h2>${esc(r.title)}</h2>
    <p class="soft">${sub}</p>
    <div class="serve"><button type="button" data-act="less" aria-label="줄이기">−</button><span>${n}인분</span><button type="button" data-act="more" aria-label="늘리기">+</button></div>
    <ul class="ing">${ing.map(([a, b]) => `<li><span>${esc(a)}</span><span>${esc(scale(b, n / base))}</span></li>`).join('')}</ul>
    <ol class="steps">${lines(r.steps).map(s => `<li>${esc(s)}</li>`).join('')}</ol>
    ${miss.length ? `<p class="miss">집에 없는 것 <b>${miss.map(esc).join(', ')}</b></p>` : ''}
    <div class="acts">${miss.length ? '<button type="button" class="main mag" data-act="shop">장보기에 담기</button>' : ''}<button type="button" data-act="edit">고치기</button><button type="button" data-act="close">닫기</button></div>`, ev, {
    less: () => { recipeSheet(r, null, Math.max(1, n - 1)); return false; },
    more: () => { recipeSheet(r, null, Math.min(20, n + 1)); return false; },
    shop: () => { const c = miss.filter(nm => addShop(nm, 'food')).length; toast(c ? `${c}개 담았어요` : '이미 담겨 있어요'); },
    edit: () => { recipeForm(r, null); return false; },
    close: () => {}
  }, !ev);
}

function recipeForm(r, ev) {
  const isNew = !r;
  r = r || { id: crypto.randomUUID(), title: '', cat: '', min: '', base: 2, ing: '', steps: '', fav: false };
  sheet(`<h2>${isNew ? '새 레시피' : esc(r.title)}</h2>
    ${field('이름', 'title', r.title, 'required')}
    <div class="two">${field('종류', 'cat', r.cat, 'placeholder="국, 반찬"')}${field('걸리는 시간(분)', 'min', r.min, 'inputmode="numeric"')}${field('몇 인분', 'base', r.base, 'inputmode="numeric"')}</div>
    <label>재료, 한 줄에 하나씩 이름 | 양<textarea name="ing" placeholder="두부 | 1모&#10;대파 | 1/2대">${esc(r.ing)}</textarea></label>
    <label>만드는 법, 한 줄에 한 단계<textarea name="steps">${esc(r.steps)}</textarea></label>
    <div class="acts"><button class="main mag">저장</button>${isNew ? '<button type="button" data-act="close">닫기</button>' : '<button type="button" class="del" data-act="del">지우기</button>'}</div>`, ev, {
    msg: isNew ? '레시피를 추가했어요' : '저장했어요',
    save: v => put('recipes', { ...r, ...v, min: parseInt(v.min, 10) || '', base: parseInt(v.base, 10) || 2 }),
    del: () => del('recipes', r.id),
    close: () => {}
  }, !ev && !isNew);
}

/* 누르기 */
const DO = {
  edit(kind, it, e) { ({ stock: stockSheet, shop: shopSheet, supply: supplySheet, cal: calSheet, money: moneySheet, todo: todoSheet })[kind](it, e); },
  view(kind, it, e) { recipeSheet(it, e); },
  // 체크는 다시 누르면 풀리므로 알림을 띄우지 않는다
  check(kind, it) {
    haptic(); pulse = it.id; put(kind, { ...it, done: !it.done });
    if (kind === 'shop' && !it.done && db.shop.length > 1 && db.shop.every(x => x.done)) toast('다 샀어요. "산 것 정리하기"를 누르면 식품으로 옮겨요');
  },
  fav(kind, it) { haptic(); if (!it.fav) pulse = it.id; put('recipes', { ...it, fav: !it.fav }); },
  cycle(kind, it) {
    const next = { ok: 'low', low: 'none', none: 'ok' }[it.st] || 'low';
    pulse = it.id;
    put('supply', { ...it, st: next });
    // 그림만으로는 무엇으로 바뀌었는지 알기 어려워서 글자로도 알려 준다
    const added = next !== 'ok' && addShop(it.name, 'supply');
    toast(`${it.name} ${ST[next]}` + (added ? ', 장보기에 담았어요' : ''));
  }
};

/* 알림: 휴대폰마다 한 번 켠다. 아침에 챙길 것, 상대가 장보기에 담았을 때만 온다 */
function b64u(s) {
  const b = atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, c => c.charCodeAt(0));
}
const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!C.vapid;
async function mySub() {
  if (!canPush()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
async function callFn(body) {
  const t = await token();
  return fetch(C.url + '/functions/v1/notify', {
    method: 'POST',
    headers: { apikey: C.key, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    keepalive: true
  });
}
async function refreshPush() {
  const btn = $('#pushBtn'), note = $('#pushNote');
  if (!canPush()) {
    btn.hidden = true;
    note.textContent = '이 화면에서는 알림을 켤 수 없어요. 아이폰은 홈 화면에 추가한 뒤 그 아이콘으로 열어 주세요';
    return;
  }
  const on = !!(await mySub().catch(() => null));
  btn.hidden = false;
  btn.textContent = on ? '알림 끄기' : '알림 켜기';
  note.textContent = on ? '아침에 챙길 것이 있을 때, 상대가 장보기에 담았을 때 알려 드려요' : '';
}
async function togglePush() {
  const btn = $('#pushBtn');
  try {
    const cur = await mySub();
    if (cur) {
      const ep = cur.endpoint;
      await cur.unsubscribe();
      await api('push_subs?endpoint=eq.' + encodeURIComponent(ep), { method: 'DELETE' }).catch(() => {});
      toast('알림을 껐어요');
    } else {
      if (await Notification.requestPermission() !== 'granted') { toast('알림이 막혀 있어요. 휴대폰 설정에서 허용해 주세요'); return; }
      btn.textContent = '켜는 중';
      const reg = await navigator.serviceWorker.ready;
      const s = (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(C.vapid) })).toJSON();
      await api('push_subs?on_conflict=endpoint', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth, who: me() })
      });
      callFn({ kind: 'test', only: s.endpoint }).catch(() => {});
      toast('알림을 켰어요');
    }
  } catch { toast('알림 설정을 바꾸지 못했어요'); }
  refreshPush();
}
// 장보기에 담은 것은 여러 개를 한 번에 알리려고 10초 모은다. 그 전에 앱을 닫으면 바로 보낸다
let shopBuf = [], shopT;
async function flushShop() {
  clearTimeout(shopT);
  if (!shopBuf.length) return;
  const names = shopBuf; shopBuf = [];
  try { const s = await mySub(); await callFn({ kind: 'shop', names, who: me(), skip: s ? s.endpoint : '' }); } catch {}
}
function noteShop(name) {
  if (!canPush() || !name) return;
  shopBuf.push(String(name));
  clearTimeout(shopT);
  shopT = setTimeout(flushShop, 10000);
}

/* 기본 목록: 이름, 보관 장소, 보통 며칠 가는지(0은 기한 없음). 기한은 어림값이라 눌러서 고칠 수 있다 */
const FOODS = [
  ['우유', '냉장', 7], ['계란', '냉장', 21], ['두부', '냉장', 5], ['요거트', '냉장', 10], ['치즈', '냉장', 30], ['버터', '냉장', 60],
  ['김치', '냉장', 60], ['콩나물', '냉장', 3], ['숙주', '냉장', 3], ['시금치', '냉장', 4], ['상추', '냉장', 5], ['깻잎', '냉장', 5],
  ['오이', '냉장', 7], ['애호박', '냉장', 7], ['대파', '냉장', 10], ['양파', '실온', 30], ['감자', '실온', 30], ['고구마', '실온', 30],
  ['마늘', '냉장', 30], ['당근', '냉장', 14], ['버섯', '냉장', 5], ['토마토', '냉장', 7], ['사과', '냉장', 21], ['바나나', '실온', 5],
  ['귤', '실온', 10], ['딸기', '냉장', 4], ['포도', '냉장', 7], ['닭고기', '냉장', 2], ['돼지고기', '냉장', 3], ['소고기', '냉장', 3],
  ['삼겹살', '냉장', 3], ['생선', '냉장', 2], ['햄', '냉장', 14], ['소시지', '냉장', 14], ['어묵', '냉장', 7], ['만두', '냉동', 180],
  ['냉동밥', '냉동', 60], ['아이스크림', '냉동', 180], ['식빵', '실온', 4], ['주스', '냉장', 10], ['쌀', '실온', 0], ['라면', '실온', 0],
  ['김', '실온', 0], ['참치캔', '실온', 0], ['스팸', '실온', 0], ['두유', '실온', 0], ['생수', '실온', 0], ['맥주', '냉장', 0]
];
// 생필품 기본 목록과 분류. 분류는 고정이 아니다: 항목에 적힌 분류 이름이 곧 분류가 되므로 새 이름을 적으면 새 분류가 생긴다
const SUPPLY_CATS = {'욕실': ['휴지', '샴푸', '린스', '바디워시', '치약', '칫솔', '비누', '핸드워시'], '주방': ['주방세제', '키친타월', '수세미', '고무장갑', '지퍼백', '랩', '호일', '음식물봉투'], '세탁': ['세탁세제', '섬유유연제'], '청소': ['쓰레기봉투', '물티슈'], '건강': ['마스크', '면봉', '화장솜', '생리대', '면도날'], '기타': ['건전지']};
const SUPPLIES = Object.values(SUPPLY_CATS).flat();
function supplyCat(x) {
  if (x.cat) return x.cat;
  for (const c in SUPPLY_CATS) if (SUPPLY_CATS[c].includes(x.name)) return c;
  return '기타';
}
// 지금 쓰이는 분류들: 기본 순서 먼저, 직접 만든 것은 그 뒤에 이름 순
function supplyCats() {
  const used = new Set(db.supply.map(supplyCat)), base = Object.keys(SUPPLY_CATS);
  return base.filter(c => used.has(c)).concat([...used].filter(c => !base.includes(c)).sort((a, b) => a.localeCompare(b, 'ko')));
}
// 항목 옆에 붙는 그림. 전부 직접 그린 것이다(사용자가 이모지 대신 그려 달라고 했다). 24x24 칸에 먹색 선과 옅은 색 면으로 그린다.
// 새 그림을 넣을 때도 같은 굵기와 같은 색 묶음을 쓴다
const PICS = {
  milk: '<path d="M8.5 8.5 10 4.5h4l1.5 4V20h-7z" fill="#e3effc"/><path d="M8.5 8.5h7M12 4.5v4"/><rect x="10.2" y="12" width="3.6" height="4" rx="0.8" fill="#ffffff"/>',
  egg: '<path d="M12 3.8c3.2 0 5.8 5 5.8 9.2a5.8 5.8 0 0 1-11.6 0c0-4.2 2.6-9.2 5.8-9.2z" fill="#fdeccf"/><path d="M9.5 12.5c0-1.5.7-3 1.5-4"/>',
  tofu: '<path d="M4.5 10.5 8 7h11.5L16 10.5z" fill="#fffdf5"/><path d="M16 10.5 19.5 7v8L16 18.5z" fill="#f1e2bb"/><rect x="4.5" y="10.5" width="11.5" height="8" rx="1" fill="#fff3d6"/>',
  yogurt: '<path d="M14.5 9 17 3.5"/><path d="M7 9h10l-1.2 10a1.5 1.5 0 0 1-1.5 1.3H9.7a1.5 1.5 0 0 1-1.5-1.3z" fill="#fde3ef"/><path d="M6 9h12"/><circle cx="12" cy="14.6" r="2" fill="#ffffff"/>',
  cheese: '<path d="M3.5 15 14 6l6.5 9v4h-17z" fill="#fde58a"/><path d="M3.5 15h17"/><circle cx="9" cy="17" r="1"/><circle cx="13" cy="11.5" r="1.2"/><circle cx="16.5" cy="17" r="0.9"/>',
  butter: '<path d="M5 11l2-3h11l2.5 3" fill="#fff6d6"/><rect x="3.5" y="11" width="17" height="7.5" rx="1.5" fill="#fff0b8"/><path d="M8.5 11v7.5"/>',
  leaf: '<path d="M12 20.5C5.5 18 5 10 12 3.5 19 10 18.5 18 12 20.5z" fill="#c8efcf"/><path d="M12 20.5V9M12 14l-2.5-2.5M12 12l2.5-2.5"/>',
  kimchi: '<path d="M7 9h10v9.5a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 18.5z" fill="#f9c4bd"/><rect x="8" y="5.5" width="8" height="3.5" rx="1" fill="#e6e9ee"/><path d="M9.5 13c1.5 1.2 3.5 1.2 5 0M10 16c1.2.8 2.8.8 4 0"/>',
  sprout: '<path d="M12 20.5v-9"/><path d="M12 13c0-3.5-2.5-5.5-6.5-5.5 0 3.5 2.5 5.5 6.5 5.5z" fill="#c8efcf"/><path d="M12 10.5c0-3.5 2.3-5.5 6-5.5 0 3.5-2.3 5.5-6 5.5z" fill="#c8efcf"/>',
  scallion: '<path d="M12 20c-.3-5.5.2-11 1.2-16M12 20c1-5 3.3-9.3 6.5-12M12 20c-1.3-4-3.3-7-5.8-9" stroke="#3f9b57"/><path d="M10.8 19.5a1.2 1.2 0 0 0 2.4 0" fill="#ffffff"/>',
  cucumber: '<path d="M5.8 18.2a3.2 3.2 0 0 1 0-4.5l8-8a3.2 3.2 0 0 1 4.5 4.5l-8 8a3.2 3.2 0 0 1-4.5 0z" fill="#c8efcf"/><path d="M9 14.5l.5.5M12 11.5l.5.5M15 8.5l.5.5"/>',
  onion: '<path d="M12 6.5c4.5 1.5 6.5 4.5 6.5 7.5a6.5 6.5 0 0 1-13 0c0-3 2-6 6.5-7.5z" fill="#f6dcc0"/><path d="M12 6.5V3.5M9.5 12c0 3 1 5 2.5 6.5M14.5 12c0 3-1 5-2.5 6.5"/>',
  potato: '<path d="M6.5 9.5c2.5-4 9-4.5 11.5-.5s.5 9-4.5 10.5S3.5 15 6.5 9.5z" fill="#e9d2ad"/><path d="M10 11h.010M14 13.5h.010M10.5 15.5h.010"/>',
  sweetpotato: '<path d="M6.5 9.5c2.5-4 9-4.5 11.5-.5s.5 9-4.5 10.5S3.5 15 6.5 9.5z" fill="#e6bfd6"/><path d="M10 11h.010M14 13.5h.010"/>',
  garlic: '<path d="M12 4.5c.8 3 6 4.5 6 9a6 6 0 0 1-12 0c0-4.5 5.2-6 6-9z" fill="#f7f2e8"/><path d="M12 8v11.5M9.5 11c-.5 3 0 6 1 8M14.5 11c.5 3 0 6-1 8"/>',
  carrot: '<path d="M16.5 7.5 4.5 20l14.5-9z" fill="#fdc08a"/><path d="M17 7l.5-3.5M17.5 7.5 21 6M18 8l3.5 1" stroke="#3f9b57"/><path d="M11 12.5l1.5 1.5M8 15.5l1.5 1.5"/>',
  mushroom: '<path d="M10 12.5v5.5a2 2 0 0 0 4 0v-5.5" fill="#ffffff"/><path d="M4 12.5a8 8 0 0 1 16 0z" fill="#ecd9c8"/>',
  tomato: '<circle cx="12" cy="13.5" r="7" fill="#fbb0a8"/><path d="M12 6.5l-2.5-2M12 6.5l2.5-2M12 6.5V3.5" stroke="#3f9b57"/>',
  apple: '<path d="M12 8.5c-2-2-6.5-1-6.5 4s3 8 6.5 8 6.5-3 6.5-8-4.5-6-6.5-4z" fill="#fbb0a8"/><path d="M12 8.5c0-2 1-3.5 2.5-4.5"/>',
  peach: '<path d="M12 8.5c-2-2-6.5-1-6.5 4s3 8 6.5 8 6.5-3 6.5-8-4.5-6-6.5-4z" fill="#fdc9bb"/><path d="M12 8.5c1-2.5 3-3.5 5-3.5 0 2-2 3.5-5 3.5z" fill="#c8efcf"/>',
  banana: '<path d="M5 6.5c.5 7 5 11.5 13.5 11.5-1.5 2.5-6 3-9.5 1S3.5 12 5 6.5z" fill="#fde58a"/><path d="M5 6.5 4 4.5"/>',
  orange: '<circle cx="12" cy="13" r="7" fill="#fdc08a"/><path d="M12 6c1-2 2.5-2.5 4-2.5 0 1.5-1.5 2.5-4 2.5z" fill="#c8efcf"/><path d="M10 12h.010M14 15h.010"/>',
  strawberry: '<path d="M12 21c-4-2-7-6-7-10.5 2.5-2 11.5-2 14 0C19 15 16 19 12 21z" fill="#fbb0a8"/><path d="M12 9l-3-3M12 9l3-3M12 9V5" stroke="#3f9b57"/><path d="M9.5 13h.010M14 13h.010M12 16h.010"/>',
  grape: '<path d="M12 7V4l3-1"/><circle cx="9" cy="10" r="2.6" fill="#d3c8fb"/><circle cx="15" cy="10" r="2.6" fill="#d3c8fb"/><circle cx="12" cy="14" r="2.6" fill="#d3c8fb"/><circle cx="12" cy="18.6" r="2.2" fill="#d3c8fb"/>',
  watermelon: '<path d="M3.5 9.5a8.5 8.5 0 0 0 17 0z" fill="#fbb0a8"/><path d="M9 13h.010M12 15h.010M15 13h.010"/>',
  chicken: '<path d="M14 4a5.5 5.5 0 0 1 3.9 9.4c-1.5 1.5-3.7 1.9-5.6 1.3L9.5 17.5l-3-3 2.8-2.8C8.7 9.8 9.1 7.6 10.6 6.1A5.5 5.5 0 0 1 14 4z" fill="#f3cfa4"/><circle cx="5.6" cy="17" r="1.6" fill="#ffffff"/><circle cx="7.1" cy="18.6" r="1.6" fill="#ffffff"/>',
  meat: '<path d="M5 13.5c0-5 4.5-8.5 9.5-7.5s6 6 3.5 9.5-6.5 4.5-10 3S5 15.5 5 13.5z" fill="#f7b3ac"/><circle cx="14" cy="11" r="1.8" fill="#ffffff"/>',
  bacon: '<path d="M4 9c2.5-2 4.5 2 7 0s4.5-2 9 0v6c-4.5-2-6.5-2-9 0s-4.5-2-7 0z" fill="#f7b3ac"/><path d="M4 12c2.5-2 4.5 2 7 0s4.5-2 9 0"/>',
  fish: '<path d="M3 12c3-5 9-6 13-2l4.5-3v10L16 14c-4 4-10 3-13-2z" fill="#cfe2fb"/><path d="M7.5 11h.010M12 9.5c1 1.5 1 3.5 0 5"/>',
  sausage: '<path d="M5.8 18.2a3.2 3.2 0 0 1 0-4.5l8-8a3.2 3.2 0 0 1 4.5 4.5l-8 8a3.2 3.2 0 0 1-4.5 0z" fill="#f7b3ac"/><path d="M4 20l1.5-1.5M18.5 5.5 20 4"/>',
  fishcake: '<path d="M12 3v18"/><rect x="7.5" y="5.5" width="9" height="4.5" rx="2" fill="#f3cfa4"/><rect x="7.5" y="11.5" width="9" height="4.5" rx="2" fill="#f3cfa4"/>',
  dumpling: '<path d="M3.5 15.5a8.5 8.5 0 0 1 17 0c0 2.5-17 2.5-17 0z" fill="#fff3cf"/><path d="M7 11.5l1 1.5M10.5 9.5l.5 2M14 9.5l-.5 2M17 11.5 16 13"/>',
  rice: '<path d="M6 12.5a6 4.5 0 0 1 12 0" fill="#ffffff"/><path d="M4 12.5h16a8 8 0 0 1-16 0z" fill="#fbb0a8"/><path d="M10 10h.010M13 9.5h.010"/>',
  icecream: '<path d="M8 11.5 12 21l4-9.5" fill="#f3cfa4"/><circle cx="12" cy="8" r="4.5" fill="#fbd3e6"/>',
  bread: '<path d="M5 11.5A3.5 3.5 0 0 1 8.5 6h7A3.5 3.5 0 0 1 19 11.5V19H5z" fill="#f4d6a6"/>',
  bagel: '<circle cx="12" cy="12" r="7.5" fill="#f4d6a6"/><circle cx="12" cy="12" r="2.5" fill="#ffffff"/>',
  juice: '<path d="M13 8.5 15 3.5h2.5"/><path d="M7 8.5h10l-1 11.5H8z" fill="#fdc08a"/><path d="M7.5 12.5h9"/>',
  noodle: '<path d="M4 12h16a8 8 0 0 1-16 0z" fill="#fff3cf"/><path d="M8 12c0-2 1.5-2 1.5-4M12 12c0-2 1.5-2 1.5-4M15 3.5 9 9M18 4.5l-6 5"/>',
  seaweed: '<rect x="5" y="5" width="14" height="14" rx="1.5" fill="#6b7c72"/><path d="M8 9h8M8 12h8M8 15h8" stroke="#ffffff"/>',
  can: '<path d="M6 7v10c0 1.5 2.5 2.5 6 2.5s6-1 6-2.5V7" fill="#e6e9ee"/><ellipse cx="12" cy="7" rx="6" ry="2.5" fill="#f4f6f9"/><path d="M6 12c0 1.5 2.5 2.5 6 2.5s6-1 6-2.5"/>',
  water: '<path d="M12 3.5c3.5 4.5 6 8 6 11a6 6 0 0 1-12 0c0-3 2.5-6.5 6-11z" fill="#cfe2fb"/><path d="M9.5 15a2.5 2.5 0 0 0 2.5 2.5"/>',
  beer: '<path d="M6 9h9v10a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 6 19z" fill="#fde58a"/><path d="M15 11h2a2 2 0 0 1 2 2v1.5a2 2 0 0 1-2 2h-2"/><path d="M5.5 9c-.5-2 1.5-3.5 3.5-2.5 1-1.5 3.5-1.5 4.5 0 1.5-.5 2.5 1 2 2.5z" fill="#ffffff"/>',
  coffee: '<path d="M5 9h11v6a4.5 4.5 0 0 1-4.5 4.5h-2A4.5 4.5 0 0 1 5 15z" fill="#e9d2ad"/><path d="M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16M8.5 3.5v2M12 3.5v2"/>',
  cookie: '<circle cx="12" cy="12" r="8" fill="#e9d2ad"/><path d="M9 9.5h.010M14 9h.010M10.5 14h.010M15 14.5h.010M12 11.5h.010"/>',
  choco: '<rect x="6" y="4" width="12" height="16" rx="2" fill="#c39a76"/><path d="M12 4v16M6 9.3h12M6 14.7h12"/>',
  tissue: '<path d="M5 7.5c0-1.7 2.2-3 5-3h6c1.7 0 3 1.3 3 3v9c0 1.7-1.3 3-3 3h-6c-2.8 0-5-1.3-5-3z" fill="#ffffff"/><ellipse cx="10" cy="7.5" rx="5" ry="3" fill="#f4f6f9"/><ellipse cx="10" cy="7.5" rx="1.6" ry="1"/>',
  wipes: '<path d="M10 10.5c.5-2.5 1.3-3.5 2-3.5s1.5 1 2 3.5" fill="#ffffff"/><rect x="3.5" y="9" width="17" height="10" rx="2.5" fill="#dff1fb"/><rect x="8.5" y="11" width="7" height="3" rx="1.5" fill="#ffffff"/>',
  pump: '<path d="M8 11h8v8a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 8 19z" fill="#fbd3e6"/><path d="M10.5 11V8h3v3M12 8V5.5h4.5V7"/>',
  toothpaste: '<path d="M8 20h8l-1.5-12h-5z" fill="#cfe2fb"/><path d="M10 8V5.5h4V8M10.5 5.5V4h3v1.5"/>',
  toothbrush: '<path d="M3.5 15h10.5"/><rect x="14" y="13" width="6.5" height="3.5" rx="1.2" fill="#cfe2fb"/><path d="M15.5 13v-3.5M17.3 13v-3.5M19 13v-3.5"/>',
  soap: '<rect x="4" y="11" width="16" height="8" rx="3" fill="#dff1fb"/><circle cx="8" cy="7" r="1.6"/><circle cx="12.5" cy="5.5" r="2.2"/><circle cx="16.5" cy="8" r="1.3"/>',
  dishsoap: '<path d="M8.5 10h7v9a1.5 1.5 0 0 1-1.5 1.5h-4A1.5 1.5 0 0 1 8.5 19z" fill="#c8efcf"/><path d="M10.5 10V7.5h3V10M12 7.5V5"/><path d="M12 13.5c1 1.2 1.5 2 1.5 2.8a1.5 1.5 0 0 1-3 0c0-.8.5-1.6 1.5-2.8z" fill="#ffffff"/>',
  laundry: '<path d="M7 9l2.5-3h5v3l2.5 2v8a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 19z" fill="#cfe2fb"/><path d="M9.5 6V4h5v2"/><rect x="10" y="12.5" width="4.5" height="4.5" rx="1" fill="#ffffff"/>',
  sponge: '<rect x="4" y="7.5" width="16" height="7" rx="2" fill="#fde58a"/><rect x="4" y="13" width="16" height="5.5" rx="2" fill="#c8efcf"/>',
  glove: '<path d="M8 20v-6.5l-2-4a1.3 1.3 0 0 1 2.3-1.2L9.5 10V5.5a1.3 1.3 0 0 1 2.6 0V9.5 4.8a1.3 1.3 0 0 1 2.6 0V9.5 6a1.3 1.3 0 0 1 2.6 0v9.5c0 1.5-.5 2.5-1 3.5V20z" fill="#f7b3ac"/>',
  bag: '<path d="M7 9.5c-2 3-2.5 6-2 8.5a2.5 2.5 0 0 0 2.5 2h9a2.5 2.5 0 0 0 2.5-2c.5-2.5 0-5.5-2-8.5z" fill="#e6e9ee"/><path d="M8 9.5 10 7 8.5 4.5M16 9.5 14 7l1.5-2.5M10 7h4"/>',
  zipbag: '<rect x="5" y="5.5" width="14" height="14" rx="2" fill="#dff1fb"/><path d="M5 9h14M8 7.2h2"/>',
  wrapbox: '<rect x="3.5" y="8.5" width="17" height="6.5" rx="1.2" fill="#e6e9ee"/><path d="M3.5 15l1.420 1.8L6.340 15l1.420 1.8L9.180 15l1.420 1.8L12 15l1.420 1.8L14.840 15l1.420 1.8L17.680 15l1.420 1.8L20.5 15" fill="#ffffff"/>',
  battery: '<rect x="4" y="8.5" width="14" height="7" rx="1.5" fill="#fde58a"/><path d="M18 10.5h2v3h-2M8 10.5v3M6.5 12h3"/>',
  mask: '<path d="M5 9c2.5 0 4.5-1 7-1s4.5 1 7 1v5c0 2.5-3 4-7 4s-7-1.5-7-4z" fill="#dff1fb"/><path d="M5 10.5H3M19 10.5h2M8.5 12h7M9 14.5h6"/>',
  swab: '<path d="M6.5 17.5 17.5 6.5"/><circle cx="5.6" cy="18.4" r="2.1" fill="#ffffff"/><circle cx="18.4" cy="5.6" r="2.1" fill="#ffffff"/>',
  pad: '<circle cx="10" cy="13.5" r="6" fill="#ffffff"/><circle cx="14.5" cy="10.5" r="6" fill="#ffffff"/>',
  razor: '<path d="M12 20.5v-9.5"/><rect x="6" y="5.5" width="12" height="5.5" rx="1.5" fill="#e6e9ee"/><path d="M8.5 8.2h7"/>',
  plate: '<circle cx="12" cy="12" r="8.5" fill="#ffffff"/><circle cx="12" cy="12" r="4.8"/><path d="M12 3.5v0"/>',
  box: '<path d="M4 8.5 12 5l8 3.5v8L12 20l-8-3.5z" fill="#f4d6a6"/><path d="M4 8.5 12 12l8-3.5M12 12v8"/>'
};
// 이름에 아래 낱말이 들어 있으면 그 그림을 쓴다(긴 낱말 먼저). 없으면 식품은 접시, 생필품은 상자
const PIC_WORDS = {
  우유: 'milk', 두유: 'milk', 계란: 'egg', 달걀: 'egg', 두부: 'tofu', 요거트: 'yogurt', 요구르트: 'yogurt', 치즈: 'cheese',
  버터: 'butter', 김치: 'kimchi', 콩나물: 'sprout', 숙주: 'sprout', 시금치: 'leaf', 상추: 'leaf', 배추: 'leaf', 깻잎: 'leaf',
  대파: 'scallion', 쪽파: 'scallion', 부추: 'scallion', 오이: 'cucumber', 애호박: 'cucumber', 호박: 'cucumber', 양파: 'onion', 감자: 'potato',
  고구마: 'sweetpotato', 마늘: 'garlic', 당근: 'carrot', 버섯: 'mushroom', 토마토: 'tomato', 사과: 'apple', 복숭아: 'peach', 바나나: 'banana',
  귤: 'orange', 오렌지: 'orange', 딸기: 'strawberry', 포도: 'grape', 수박: 'watermelon', 닭: 'chicken', 돼지고기: 'bacon', 삼겹살: 'bacon',
  베이컨: 'bacon', 소고기: 'meat', 고기: 'meat', 햄: 'meat', 생선: 'fish', 고등어: 'fish', 새우: 'fish', 소시지: 'sausage',
  어묵: 'fishcake', 만두: 'dumpling', 밥: 'rice', 쌀: 'rice', 아이스크림: 'icecream', 식빵: 'bread', 빵: 'bread', 베이글: 'bagel',
  주스: 'juice', 라면: 'noodle', 국수: 'noodle', 김: 'seaweed', 참치: 'can', 스팸: 'can', 캔: 'can', 생수: 'water',
  물: 'water', 맥주: 'beer', 커피: 'coffee', 과자: 'cookie', 초콜릿: 'choco', 휴지: 'tissue', 키친타월: 'tissue', 물티슈: 'wipes',
  샴푸: 'pump', 린스: 'pump', 바디워시: 'pump', 로션: 'pump', 핸드워시: 'pump', 치약: 'toothpaste', 칫솔: 'toothbrush', 비누: 'soap',
  주방세제: 'dishsoap', 세탁세제: 'laundry', 섬유유연제: 'laundry', 세제: 'dishsoap', 수세미: 'sponge', 고무장갑: 'glove', 지퍼백: 'zipbag', 랩: 'wrapbox',
  호일: 'wrapbox', 음식물봉투: 'bag', 쓰레기봉투: 'bag', 봉투: 'bag', 건전지: 'battery', 마스크: 'mask', 면봉: 'swab', 화장솜: 'pad',
  생리대: 'pad', 면도: 'razor'
};
const PIC_KEYS = Object.keys(PIC_WORDS).sort((a, b) => b.length - a.length);
function pic(name, fallback) {
  name = String(name || '');
  const k = PIC_KEYS.find(k => name.includes(k));
  return `<svg class="pic" viewBox="0 0 24 24" aria-hidden="true">${PICS[k ? PIC_WORDS[k] : fallback]}</svg>`;
}

// 이름에 기본 목록의 이름이 들어 있으면 그 기본값을 쓴다("서울우유 1L" -> 우유)
function presetOf(name) {
  name = String(name || '');
  let best = null;
  for (const p of FOODS) if (name.includes(p[0]) && (!best || p[0].length > best[0].length)) best = p;
  return best;
}
function stockFrom(text, place) {
  const s = splitQty(text), p = presetOf(s.name);
  return { ...s, place: place || (p ? p[1] : '냉장'), exp: p && p[2] ? plus(p[2]) : '', memo: '' };
}
// 후보: 전에 넣었던 것이 먼저, 그다음 기본 목록
function suggest(kind, text, supply) {
  text = text.trim();
  const mine = supply ? db.supply.map(x => x.name) : db.stock.map(x => x.name).concat(db.shop.filter(x => x.kind !== 'supply').map(x => x.name));
  const all = [...new Set(mine.concat(supply ? SUPPLIES : FOODS.map(p => p[0])).map(x => String(x || '').trim()).filter(Boolean))];
  // 이미 들어 있는 것은 후보에서 뺀다
  const have = new Set(kind === 'supply' ? db.supply.map(x => x.name) : kind === 'shop' ? db.shop.filter(x => !x.done).map(x => x.name) : db.stock.map(x => x.name));
  // 아직 아무것도 안 쳤으면 자주 쓰는 것부터 보여 준다(전에 넣은 것, 그다음 기본 목록 순서)
  if (!text) return all.filter(n => !have.has(n)).slice(0, 10);
  const hit = all.filter(n => n !== text && !have.has(n) && n.includes(text));
  return hit.sort((a, b) => (b.startsWith(text) - a.startsWith(text)) || a.length - b.length).slice(0, 6);
}
/* 추가 버튼(오른쪽 아래)과 담는 창. 살 것·냉장고·생필품은 창을 닫지 않고 여러 개를 이어서 담는다 */
const FAB = { home: '추가', shop: '살 것', stock: '식품', supply: '생필품', recipes: '레시피', cal: '일정', todo: '할 일', money: '가계부' };
const QUICK = {
  shop: ['살 것 담기', '담기', '우유, 대파'],
  stock: ['식품 넣기', '넣기', '우유 2개'],
  supply: ['생필품 추가', '추가', '휴지, 세제 같은 것']
};
function refreshQ() {
  const f = $('#sheet'), box = $('#qsug');
  if (!box || !cur || !cur.kind) return;
  const kind = cur.kind, supply = kind === 'supply' || (kind === 'shop' && f.elements.kind && f.elements.kind.value === 'supply');
  box.innerHTML = suggest(kind, f.elements.text.value, supply).map(n => {
    const p = kind === 'stock' ? presetOf(n) : null;
    return `<button type="button" data-fill="${esc(n)}">${pic(n, supply ? 'box' : 'plate')}${esc(n)}${p && p[2] ? `<small>${p[1]} ${p[2]}일</small>` : ''}</button>`;
  }).join('');
}
// 담기에 성공하면 true. 창은 하나 담으면 닫는다(사용자 요청: 담았는데 창이 남아 있으면 헷갈린다)
function addQuick(kind, text, v) {
  const name = String(text || '').trim();
  if (!name) return false;
  if (v.kind) st.shopKind = v.kind;
  if (kind === 'shop') {
    st.store = v.store || '';
    const ok = addShop(name, v.kind === 'supply' ? 'supply' : 'food', v.store);
    toast(ok ? name + ' 담았어요' : '이미 담겨 있어요');
    return ok;
  }
  if (kind === 'stock') {
    const it = stockFrom(name, v.place || '');
    if (db.stock.some(x => x.name === it.name)) { toast('이미 있어요'); return false; }
    put('stock', { id: crypto.randomUUID(), ...it });
    toast(it.name + ' 넣었어요');
    return true;
  }
  if (db.supply.some(x => x.name === name)) { toast('이미 있어요'); return false; }
  const it = { name, st: 'ok', memo: '' };
  put('supply', { id: crypto.randomUUID(), ...it, cat: v.cat || supplyCat(it) });
  toast(name + ' 추가했어요');
  return true;
}
function quickSheet(kind, ev) {
  const t = QUICK[kind];
  sheet(`<h2>${t[0]}</h2>
    <div class="add"><input name="text" placeholder="${t[2]}" autocomplete="off" enterkeyhint="done"><button class="main mag">${t[1]}</button></div>
    ${kind === 'shop' ? pick('kind', [['food', '식품'], ['supply', '생필품']], st.shopKind) + pick('store', [['', '어디서든'], ...shopStores().map(s => [s, s])], shopStores().includes(st.store) ? st.store : '') : ''}
    ${kind === 'stock' ? pick('place', [['', '보관은 알아서'], ['냉장', '냉장'], ['냉동', '냉동'], ['실온', '실온']], '') : ''}
    ${kind === 'supply' ? pick('cat', [['', '분류는 알아서'], ...supplyCats().map(c => [c, c])], '') : ''}
    <div class="sug" id="qsug"></div>`, ev, {
    kind,
    msg: '',
    save: v => addQuick(kind, v.text, v) ? undefined : false,
    close: () => {}
  });
  // 창을 열 때 키보드를 바로 띄우지 않는다. 먼저 전체를 보고, 적을 칸을 눌렀을 때 키보드가 올라온다
  refreshQ();
}
function fabGo(ev) {
  const t = st.tab;
  if (QUICK[t]) return quickSheet(t, ev);
  if (t === 'recipes') return recipeForm(null, ev);
  if (t === 'cal') return calSheet(null, ev);
  if (t === 'todo') return todoSheet(null, ev);
  if (t === 'money') return moneySheet(null, ev);
  // 오늘 화면에서는 무엇을 적을지 먼저 고른다
  const go = fn => () => { fn(); return false; };
  sheet(`<h2>무엇을 적을까요</h2>
    <div class="menu">
      <button type="button" data-act="shop">${IC.shop}살 것 담기</button>
      <button type="button" data-act="todo">${IC.todo}할 일 추가</button>
      <button type="button" data-act="cal">${IC.cal}일정 추가</button>
      <button type="button" data-act="money">${IC.money}가계부 적기</button>
      <button type="button" data-act="stock">${IC.stock}식품 넣기</button>
      <button type="button" data-act="car">${IC.car}주차한 곳</button>
    </div>`, ev, {
    shop: go(() => quickSheet('shop', null)), todo: go(() => todoSheet(null, null)), cal: go(() => calSheet(null, null)),
    money: go(() => moneySheet(null, null)), stock: go(() => quickSheet('stock', null)), car: go(() => carSheet(null)), close: () => {}
  });
}

/* 주차: 마지막으로 댄 곳 한 줄만 둔다. 장소는 글자로, 지도 위치(좌표)는 고른 사람만 같이 저장한다(시험 중) */
function carWhen(at) {
  if (!at) return '';
  const d = new Date(at), s = ymd(d), tm = niceTime(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
  return (s === today() ? '오늘' : s === plus(-1) ? '어제' : `${d.getMonth() + 1}월 ${d.getDate()}일`) + ' ' + tm;
}
function carSheet(ev) {
  // id 칸이 uuid라서 정해 둔 uuid 하나를 쓴다('now' 같은 글자는 서버가 받지 않는다)
  const c = db.car[0] || { id: '00000000-0000-4000-8000-000000000ca7', place: '', spot: '', past: [] };
  const FL = ['B1', 'B2', 'B3', 'B4'], fl0 = FL.find(f => String(c.spot || '').startsWith(f)) || '', rest0 = String(c.spot || '').slice(fl0.length).trim();
  const past = [...new Set(['집', '회사', ...(c.past || [])])].slice(0, 5);
  const known = past.includes(c.place);
  const maps = c.lat && c.lng ? `<div class="links"><a href="https://maps.apple.com/?ll=${Number(c.lat)},${Number(c.lng)}&q=${encodeURIComponent('주차한 곳')}" target="_blank" rel="noopener noreferrer">지도에서 보기</a><a href="https://map.kakao.com/link/map/${encodeURIComponent('주차한 곳')},${Number(c.lat)},${Number(c.lng)}" target="_blank" rel="noopener noreferrer">카카오맵</a></div>` : '';
  sheet(`<h2>주차한 곳</h2>
    ${pick('pl', [...past.map(p => [p, p]), ['', '직접 적기']], known ? c.place : c.place ? '' : '집')}
    ${pick('fl', [...FL.map(f => [f, f]), ['', '층 없음']], fl0)}
    ${field('직접 적기', 'f_name', known ? '' : c.place, 'maxlength="30" placeholder="이마트 일산점, 처가"')}
    ${field('자리, 없으면 비워 두기', 'spot', rest0, 'maxlength="26" placeholder="14번, 기둥 C"')}
    ${pick('geo', [['', '글자만'], ['1', '지도 위치도 저장']], '')}
    ${maps}
    <div class="acts"><button class="main mag">저장</button>${c.place && !c.out ? '<button type="button" data-act="out">차 가지고 나감</button>' : '<button type="button" data-act="close">닫기</button>'}</div>`, ev, {
    msg: '',
    out: () => { put('car', { ...c, out: true, who: me(), at: Date.now(), lat: '', lng: '' }); toast('차 가지고 나간 것으로 바꿨어요'); },
    save: v => {
      const place = (v.pl || String(v.name || '').trim()).slice(0, 30);
      if (!place) { toast('어디에 댔는지 골라 주세요'); return false; }
      const next = { id: '00000000-0000-4000-8000-000000000ca7', place, spot: [v.fl, String(v.spot || '').trim()].filter(Boolean).join(' ').slice(0, 30), who: me(), at: Date.now(), past: [...new Set([place, ...(c.past || [])])].filter(p => p !== '집' && p !== '회사').slice(0, 3) };
      put('car', next);
      toast(`주차 ${[place, next.spot].filter(Boolean).join(' ')} 저장했어요`);
      if (v.geo && navigator.geolocation) navigator.geolocation.getCurrentPosition(
        p => { put('car', { ...next, lat: Math.round(p.coords.latitude * 1e5) / 1e5, lng: Math.round(p.coords.longitude * 1e5) / 1e5 }); toast('지도 위치도 저장했어요'); },
        () => toast('위치를 읽지 못했어요. 글자만 저장했어요'),
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
    },
    close: () => {}
  });
}

function splitQty(s) {
  s = s.trim();
  const m = s.match(/^(.*\S)\s+(\d\S*)$/);
  return m ? { name: m[1], qty: m[2] } : { name: s, qty: '' };
}

// 산 것 정리: 식품은 냉장고로(기본 보관 장소와 기한), 생필품은 넉넉함으로. 쓴 돈을 적으면 가계부에 장보기로 들어간다
// 지우기 전에 한 번 묻는다(사용자 요청). 지운 뒤에도 되돌리기는 뜬다
function ask(text, yes, fn) {
  sheet(`<div class="ask">
      <span class="askic"><svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M4.5 7h15M9.5 7V5.2a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V7M6.5 7l.9 11.6a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4L17.5 7M10 11v5M14 11v5"/></svg></span>
      <h2>${esc(text)}</h2>
      <p class="soft">지운 뒤 5초 동안은 되돌릴 수 있어요</p>
      <div class="pair"><button type="button" class="plain" data-act="close">취소</button><button type="button" class="main danger" data-act="yes">${esc(yes)}</button></div>
    </div>`, null, {
    yes: () => { fn(); },
    close: () => {}
  });
}
const TRAY = 136;
const TRAY_HTML = '<span class="swipe"><button type="button" data-sw="edit" aria-label="수정"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4.5 19.5l1-4.2L16.2 4.6a1.8 1.8 0 0 1 2.5 0l.7.7a1.8 1.8 0 0 1 0 2.5L8.7 18.5z"/><path d="M14 6.8l3.2 3.2"/></svg></button><button type="button" data-sw="del" aria-label="지우기"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4.5 7h15M9.5 7V5.2a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V7M6.5 7l.9 11.6a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4L17.5 7M10 11v5M14 11v5"/></svg></button></span>';
// 줄을 밀 수 있다는 것을 처음 한 번만 알려 준다: 첫 줄의 버튼이 살짝 나왔다 들어간다
let hinted = false;
function hintSwipe() {
  if (hinted || !loaded || cur || calm.matches || !matchMedia('(pointer: coarse)').matches) return;
  try { if (localStorage.getItem('fridge.hint')) { hinted = true; return; } } catch { return; }
  const li = $(`[data-view="${st.tab}"] ul[data-kind] > li[data-id]`);
  if (!li) return;
  hinted = true;
  try { localStorage.setItem('fridge.hint', '1'); } catch {}
  setTimeout(() => {
    if (!li.isConnected) return;
    if (!li.querySelector('.swipe')) li.insertAdjacentHTML('beforeend', TRAY_HTML);
    li.classList.add('sw', 'anim');
    requestAnimationFrame(() => li.style.setProperty('--dx', '-64px'));
    setTimeout(() => li.style.setProperty('--dx', '0px'), 900);
  }, 700);
}
addEventListener('scroll', () => { const f = $('#fab'); if (f) f.classList.toggle('mini', scrollY > 80); }, { passive: true });
let swiped = 0;
function closeRows(except) {
  $$('li.open').forEach(li => { if (li !== except) { li.classList.add('anim'); li.classList.remove('open'); li.style.setProperty('--dx', '0px'); } });
}
// 알림과 물음에 쓰는 항목 이름. 가계부는 메모와 금액을 같이 보여 준다
function label(it) {
  const t = String(it.name || it.title || it.memo || '').trim(), short = t.length > 14 ? t.slice(0, 14) + '…' : t;
  if (it.amt) return (short ? short + ' ' : '') + won(it.amt);
  return short || '이 항목';
}

function rowAct(li, act) {
  const kind = li.parentNode.dataset.kind, it = db[kind].find(x => x.id === li.dataset.id);
  closeRows();
  if (!it) return;
  if (act === 'del') return ask(`"${label(it)}" 지울까요?`, '지우기', () => undoable(label(it) + ' 지웠어요', () => del(kind, it.id)));
  if (kind === 'recipes') return recipeForm(it, null);
  DO.edit(kind, it, null);
}

function tidy(ev) {
  const n = db.shop.filter(x => x.done).length;
  if (!n) return;
  sheet(`<h2>산 것 ${n}개 정리</h2>
    ${field('얼마 썼나요', 'amt', '', 'inputmode="numeric" placeholder="적으면 가계부에 들어가요"')}
    ${db.pot.length ? pick('pot', db.pot.map(p => [p.id, p.name]), st.pot) : ''}
    <div class="acts"><button class="main mag">정리하기</button><button type="button" data-act="close">닫기</button></div>`, ev, {
    msg: '',
    save: v => undoable('정리했어요', () => {
      let moved = 0;
      for (const x of db.shop.filter(y => y.done)) {
        if (x.kind === 'supply') {
          // "휴지 30롤"처럼 양을 붙여 담아도 생필품의 "휴지"와 잇는다
          const nm = String(x.name || '').trim(), base = splitQty(nm).name;
          const s = db.supply.find(y => y.name === nm) || db.supply.find(y => y.name === base) || db.supply.find(y => y.name && nm.startsWith(y.name + ' '));
          if (s) put('supply', { ...s, st: 'ok' });
        } else {
          // 같은 이름이 이미 있으면 새로 만들지 않고 유통기한만 새로 산 것 기준으로 늦춘다
          const nu = stockFrom(String(x.name || '')), ex = db.stock.find(y => y.name === nu.name);
          if (!ex) put('stock', { id: crypto.randomUUID(), ...nu });
          else if (nu.exp && nu.exp > (okDate(ex.exp) || '')) put('stock', { ...ex, exp: nu.exp });
          moved++;
        }
        del('shop', x.id);
      }
      const amt = (parseMoney(String(v.amt || '')) || {}).amt || 0;
      if (amt) put('money', { id: crypto.randomUUID(), type: 'out', amt, memo: '장보기', cat: '장보기', date: today(), pot: v.pot || '', who: me(), at: Date.now() });
      return [moved ? moved + '가지를 식품으로 옮겼어요' : '', amt ? won(amt) + ' 적었어요' : ''].filter(Boolean).join(', ');
    }),
    close: () => {}
  });
}

function wire() {
  $('#app').addEventListener('click', e => {
    const q = s => e.target.closest(s);
    let b;
    if ((b = q('[data-sw]'))) return rowAct(b.closest('li'), b.dataset.sw);
    // 줄을 밀어 놓은 상태에서 다른 곳을 누르면 닫기만 한다
    if (Date.now() - swiped < 350) return;
    if ($('li.open')) return closeRows();
    if ((b = q('[data-nav]'))) {
      const svg = b.querySelector('svg');
      svg.classList.remove('squash'); void svg.getBoundingClientRect(); svg.classList.add('squash');
      haptic();
      return setTab(b.dataset.nav === 'home' ? 'home' : st.sub[b.dataset.nav] || NAV[b.dataset.nav][0]);
    }
    if (q('[data-car]')) return carSheet(e);
    if ((b = q('[data-tab]'))) return setTab(b.dataset.tab);
    if ((b = q('[data-seg]'))) { st[b.dataset.seg] = b.dataset.v; return render(); }
    if (q('#heartBtn')) return heartCycle(st.day);
    if ((b = q('[data-day]'))) {
      st.day = b.dataset.day;
      const d = parse(st.day);
      st.ym = [d.getFullYear(), d.getMonth()];
      return st.tab === 'cal' ? render() : setTab('cal');
    }
    if (q('#doneToggle')) { st.showDone = !st.showDone; return render(); }
    if ((b = q('[data-step]'))) return swipe(Number(b.dataset.step), true);
    if (q('#title') && (st.tab === 'cal' || st.tab === 'money')) {
      const d = new Date();
      st.ym = [d.getFullYear(), d.getMonth()]; st.mm = st.ym.slice(); st.day = today();
      return render();
    }
    if (q('#budEdit')) return budgetSheet(e);
    if (q('#saveNew')) return saveSheet(null, e);
    if ((b = q('[data-save]'))) { const a = saves().find(x => x.id === b.dataset.save); return a && saveSheet(a, e); }
    if ((b = q('[data-mm]'))) { st.mm = b.dataset.mm.split('-').map(Number); haptic(); return render(); }
    if ((b = q('[data-pot]'))) { const p = db.pot.find(x => x.id === b.dataset.pot); return p && potSheet(p, e); }
    if ((b = q('[data-pay]'))) {
      const r = db.rule.find(x => x.id === b.dataset.pay), ym = b.dataset.ym.split('-').map(Number);
      return r && payRule(r, ym, e);
    }
    if ((b = q('[data-unskip]'))) {
      const r = db.rule.find(x => x.id === b.dataset.unskip), k = ymKey(b.dataset.ym.split('-').map(Number));
      if (!r) return;
      put('rule', { ...r, skip: (r.skip || []).filter(x => x !== k) });
      return toast(`${r.name}, 다시 확인할 것으로 돌렸어요`);
    }
    if (q('#ruleAll')) {
      st.allRules = !st.allRules; haptic(); render();
      // 펼칠 때 목록이 위에서 내려오며 나타난다
      const u = $('#ruleAll + .rules');
      if (u && u.animate && !calm.matches) u.animate([{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'ease-out' });
      return;
    }
    if ((b = q('[data-rule]'))) { const r = db.rule.find(x => x.id === b.dataset.rule); return r && ruleSheet(r, e); }
    if (q('#pushBtn')) return togglePush();
    if ((b = q('[data-fill]'))) {
      const f = $(`form[data-add="${b.dataset.form}"]`);
      f.text.value = b.dataset.fill;
      return f.requestSubmit();
    }
    if (q('#fab')) return fabGo(e);
    if (q('#newRule, .newRule')) return ruleSheet(null, e);
    if (q('#csvBtn')) return $('#csvFile').click();
    if (q('#newPot')) return potSheet(null, e);
    if (q('#me')) return meSheet(e);
    if ((b = q('[data-pick]'))) {
      const t = b.dataset.pick;
      if (t === 'tomato') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
      try { if (t === 'tomato') localStorage.removeItem('fridge.theme'); else localStorage.setItem('fridge.theme', t); } catch {}
      const m = $('meta[name="theme-color"]');
      if (m) m.content = (window.FRIDGE_PAGE || {})[t] || '#f5f1eb';
      return render();
    }
    if (q('#newRecipe')) return recipeForm(null, e);
    if (q('#tidy')) return tidy(e);
    if ((b = q('[data-clear]'))) {
      const k = b.dataset.clear, n = db[k].length;
      const what = k === 'shop' ? '살 것' : '식품';
      return ask(`${what} ${n}개를 모두 지울까요?`, '모두 지우기', () => undoable(`${what} ${n}개를 모두 지웠어요`, () => delMany(k, db[k].map(x => x.id))));
    }
    if (q('#out')) return signOut();
    if (q('#qBtn')) {
      const on = $('#search').classList.toggle('on');
      if (on) $('#q').focus(); else { st.q = ''; $('#q').value = ''; render(); }
      return;
    }
    if (!(b = q('[data-do]'))) return;
    const li = b.closest('li'), kind = li.parentNode.dataset.kind;
    const it = db[kind].find(x => x.id === li.dataset.id);
    if (it) DO[b.dataset.do](kind, it, e);
  });

  $('#csvFile').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) importFile(f).catch(() => toast('파일을 읽지 못했어요')); });
  window.addEventListener('online', poll);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  document.addEventListener('input', e => {
    const dt = e.target.type === 'date' && e.target.closest('.date');
    if (dt) {
      const t = dateText(e.target.value), dv = dt.querySelector('.dv');
      dv.textContent = t || '날짜 없음';
      dv.classList.toggle('soft', !t);
    }
  });

  // 옆으로 밀기 규칙은 하나다: 위쪽 큰 글자로 나뉜 옆 화면으로 간다(살림 네 개, 계획 두 개).
  // 달이 넘어가는 것은 달 자체를 밀 때뿐이다: 달력 그림 위, 그리고 옆 화면이 없는 가계부
  let sx = null, sy = 0, s0 = 0, onGrid = false;
  // 화면 전체에서 받는다. 내용이 짧은 화면의 빈 곳을 잡아도 동작해야 한다
  const app = document;
  app.addEventListener('touchstart', e => {
    if (e.touches.length !== 1 || cur || $('#app').hidden || e.target.closest('li[data-id], li.rr') || e.target.closest('input, textarea, nav')) { sx = null; return; }
    sx = e.touches[0].clientX; sy = e.touches[0].clientY; s0 = Date.now();
    onGrid = !!e.target.closest('#grid');
  }, { passive: true });
  app.addEventListener('touchend', e => {
    if (sx === null) return;
    const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
    sx = null;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.8 || Date.now() - s0 > 700) return;
    swipe(dx < 0 ? 1 : -1, onGrid);
  }, { passive: true });

  // 키보드가 올라오면 보이는 영역이 줄어든다. 창을 그 영역 아래쪽에 붙여 입력칸이 키보드에 가려지지 않게 한다
  if (window.visualViewport) {
    const vv = window.visualViewport, dim = $('#dim');
    const fit = () => { dim.style.height = vv.height + 'px'; dim.style.top = vv.offsetTop + 'px'; };
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    fit();
  }
  $('#sheet').addEventListener('input', () => { if (cur && cur.kind) refreshQ(); if (cur && cur.bud !== undefined) budSum(); fxSum(); });
  $('#sheet').addEventListener('change', e => {
    fxSum();
    if (cur && cur.kind) refreshQ();
    const tm = e.target.closest('.tm');
    if (!tm) return;
    const h = tm.querySelector('[data-h]'), m = tm.querySelector('[data-m]');
    m.hidden = h.value === '';
    tm.querySelector('input[type=hidden]').value = h.value === '' ? '' : String(h.value).padStart(2, '0') + ':' + String(m.value).padStart(2, '0');
  });
  // 창 맨 위에서 아래로 끌어내리면 닫힌다
  let dy0 = null, dyd = 0;
  const sh = $('#sheet');
  sh.addEventListener('touchstart', e => { dy0 = sh.scrollTop <= 0 && !e.target.closest('input, textarea, select') ? e.touches[0].clientY : null; dyd = 0; }, { passive: true });
  sh.addEventListener('touchmove', e => {
    if (dy0 === null) return;
    dyd = Math.max(0, e.touches[0].clientY - dy0);
    if (sh.scrollTop > 0) { dyd = 0; dy0 = null; sh.style.transform = ''; return; }
    if (dyd > 0 && e.cancelable) e.preventDefault();
    sh.style.transition = 'none';
    sh.style.transform = 'translateY(' + dyd + 'px)';
  }, { passive: false });
  // 창 바깥(어두운 부분)을 밀어도 뒤 화면이 움직이지 않는다. 창 안에서는 창이 끝까지 내려갔거나 올라갔을 때만 막는다
  $('#dim').addEventListener('touchmove', e => {
    if (!e.cancelable) return;
    if (!e.target.closest('#sheet') || sh.scrollHeight <= sh.clientHeight) e.preventDefault();
  }, { passive: false });
  sh.addEventListener('touchend', () => {
    if (dy0 === null) return;
    dy0 = null;
    sh.style.transition = '';
    if (dyd > 90) closeSheet(); else sh.style.transform = '';
  }, { passive: true });

  $('#sheet').addEventListener('focusin', e => {
    if (e.target.matches('input, textarea')) setTimeout(() => e.target.scrollIntoView({ block: 'center', behavior: 'smooth' }), 350);
  });

  // 목록의 줄을 왼쪽으로 밀면 수정·지우기가 나온다. 끝까지 밀면 바로 지운다(되돌리기 가능).
  // 줄 위에서 시작한 옆 밀기는 줄의 것이고, 화면 넘기기는 줄 밖에서 시작했을 때만 한다
  let rw = null, py = null, px = 0, pd = 0;
  const ptr = $('#ptr');
  document.addEventListener('touchstart', e => {
    const li = !cur && e.touches.length === 1 && e.target.closest('#app ul[data-kind] > li[data-id]');
    if (!li) { rw = null; if (!e.target.closest('.swipe')) closeRows(); return; }
    closeRows(li);
    rw = { li, x: e.touches[0].clientX, y: e.touches[0].clientY, base: li.classList.contains('open') ? -TRAY : 0, dx: 0, on: false };
  }, { passive: true });
  document.addEventListener('touchmove', e => {
    if (!rw) return;
    const dx = e.touches[0].clientX - rw.x, dy = e.touches[0].clientY - rw.y;
    if (!rw.on) {
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.5) { if (Math.abs(dy) > 14) rw = null; return; }
      rw.on = true;
      if (!rw.li.querySelector('.swipe')) rw.li.insertAdjacentHTML('beforeend', TRAY_HTML);
      rw.li.classList.add('sw');
      rw.li.classList.remove('anim');
    }
    rw.dx = Math.max(-rw.li.offsetWidth, Math.min(0, rw.base + dx));
    // 버튼은 제자리까지만 나오고, 더 밀면 조금씩만 따라온다(이름을 덮지 않게)
    const shown = rw.dx < -TRAY ? -TRAY - (-rw.dx - TRAY) * 0.15 : rw.dx;
    rw.li.style.setProperty('--dx', shown + 'px');
  }, { passive: true });
  document.addEventListener('touchend', () => {
    if (!rw || !rw.on) { rw = null; return; }
    const { li, dx } = rw;
    rw = null;
    swiped = Date.now();
    li.classList.add('anim');
    const full = dx < -li.offsetWidth * 0.62;
    const open = !full && dx < -TRAY / 2;
    li.classList.toggle('open', open);
    li.style.setProperty('--dx', open ? -TRAY + 'px' : '0px');
    if (open) haptic();
    if (full) rowAct(li, 'del');
  }, { passive: true });
  // 아이폰이 손짓을 가로채면(스크롤, 화면 가장자리 등) touchend 대신 touchcancel이 온다. 그때도 원래대로 돌려놓는다
  document.addEventListener('touchcancel', () => {
    if (rw && rw.on) { rw.li.classList.add('anim'); rw.li.classList.remove('open'); rw.li.style.setProperty('--dx', '0px'); }
    rw = null;
    sx = null;
    py = null; pd = 0;
    ptr.classList.add('back'); ptr.style.opacity = 0; ptr.style.transform = '';
    dy0 = null; sh.style.transition = ''; sh.style.transform = '';
  }, { passive: true });

  // 맨 위에서 아래로 당기면 새로 고친다. 홈 화면 앱에는 새로 고침 버튼이 없어서 넣었다.
  // 화면을 통째로 다시 불러와 새 내용과 새 버전을 함께 받고, 보던 화면으로 돌아온다

  app.addEventListener('touchstart', e => {
    py = window.scrollY <= 0 && !cur && !$('#app').hidden && e.touches.length === 1 && !e.target.closest('nav, #dim, #fab') ? e.touches[0].clientY : null;
    px = e.touches[0] ? e.touches[0].clientX : 0;
    pd = 0;
    ptr.classList.remove('back');
  }, { passive: true });
  app.addEventListener('touchmove', e => {
    if (py === null) return;
    const ddx = Math.abs(e.touches[0].clientX - px), ddy = e.touches[0].clientY - py;
    // 옆으로 미는 중이거나 줄을 밀고 있으면 새로 고침이 아니다
    if ((rw && rw.on) || ddx > Math.abs(ddy)) { py = null; pd = 0; ptr.style.opacity = 0; ptr.style.transform = ''; return; }
    pd = window.scrollY > 0 ? 0 : Math.max(0, ddy / 2.2);
    const y = Math.min(pd, 84);
    ptr.style.opacity = y > 10 ? 1 : 0;
    ptr.style.transform = 'translateY(' + (y - 50) + 'px) rotate(' + y * 4 + 'deg)';
  }, { passive: true });
  app.addEventListener('touchend', () => {
    if (py === null) return;
    py = null;
    ptr.classList.add('back');
    if (pd >= 64) {
      haptic();
      ptr.classList.add('spin');
      ptr.style.transform = 'translateY(26px)';
      location.hash = st.tab;
      setTimeout(() => location.reload(), 300);
    } else { ptr.style.opacity = 0; ptr.style.transform = ''; }
  }, { passive: true });

  $('#q').addEventListener('input', e => { st.q = e.target.value.trim(); render(); });

  document.addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target;
    if (f.id === 'sheet') {
      // 저장이 되면 창을 닫고 무엇을 했는지 알려 준다. msg가 ''인 창은 스스로 알린다
      const h = cur;
      if (h && h.save(values()) !== false) { closeSheet(); if (h.msg !== '') toast(h.msg || '저장했어요'); }
      return;
    }
    if (f.id === 'loginForm') return login(f);
  });

  $('#dim').addEventListener('click', e => {
    if (e.target.id === 'dim') return closeSheet();
    const fl = e.target.closest('[data-fill]');
    if (fl && cur && cur.kind) { if (addQuick(cur.kind, fl.dataset.fill, values())) closeSheet(); return; }
    const pl = e.target.closest('[data-place]');
    if (pl) { $('#sheet input[name=place]').value = pl.dataset.place; return; }
    const d = e.target.closest('[data-days]');
    if (d) { const inp = $('#sheet input[type=date]');
      inp.value = d.dataset.days ? plus(Number(d.dataset.days)) : '';
      inp.dispatchEvent(new Event('input', { bubbles: true })); return; }
    const a = e.target.closest('[data-act]');
    if (!a || !cur) return;
    // 지우기는 묻지 않고 바로 지우고, 되돌리기를 띄운다
    if (a.dataset.act === 'del') {
      const h = cur, t = ($('#sheet h2') || {}).textContent || '이 항목';
      return ask(`"${t}" 지울까요?`, '지우기', () => undoable('지웠어요', () => {
        // 창에서 지운 것이 무엇인지는 지우기 전후를 견주어 찾는다
        const was = Object.values(db).flat();
        h.del();
        const left = new Set(Object.values(db).flat().map(x => x.id)), lost = was.filter(x => !left.has(x.id));
        return lost.length === 1 ? label(lost[0]) + ' 지웠어요' : '';
      }));
    }
    if (cur[a.dataset.act](values()) !== false) closeSheet();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && cur) closeSheet(); });

  // 자석 버튼, 마우스만
  let mag = null;
  const drop = () => { if (mag) { mag.style.transform = ''; mag = null; } };
  document.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const b = e.target.closest ? e.target.closest('.mag') : null;
    if (b !== mag) drop();
    if (!b) return;
    mag = b;
    const r = b.getBoundingClientRect();
    b.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * .22}px, ${(e.clientY - r.top - r.height / 2) * .3}px)`;
  });
  document.addEventListener('pointerleave', drop);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { flushShop(); return; }
    if (st.day < today() && st.tab !== 'cal') st.day = today();
    poll();
  });
  setInterval(poll, 5000);
}

async function login(f) {
  const btn = f.querySelector('button'), msg = $('#loginMsg');
  msg.textContent = '';
  btn.classList.add('busy');
  try {
    await auth('password', { email: C.email, password: $('#pw').value });
    $('#pw').value = '';
    start();
  } catch (e) {
    msg.textContent = e.status === 400 ? '비밀번호가 맞지 않아요' : e.status === 429 ? '잠시 뒤에 다시 해 주세요' : '연결하지 못했어요';
  } finally {
    btn.classList.remove('busy');
  }
}

function show() {
  $('#login').hidden = !!sess;
  $('#app').hidden = !sess;
  if (!sess && !(C.url && C.key && C.email)) $('#loginMsg').textContent = 'docs/config.js를 먼저 채워 주세요';
}

async function start() {
  show();
  if (!sess) return;
  const d = new Date();
  st.ym = [d.getFullYear(), d.getMonth()];
  st.mm = [d.getFullYear(), d.getMonth()];
  st.day = today();
  setTab(location.hash.slice(1));
  fxLoad();
  await poll();
  if (sess && !loaded) toast('불러오지 못했어요');
}

st.ym = [new Date().getFullYear(), new Date().getMonth()];
st.mm = st.ym.slice();
wire();
start();
