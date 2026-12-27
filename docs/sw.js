// 화면 파일을 휴대폰에 담아 두어 연결이 없어도 열리게 한다.
// 연결이 되면 항상 새 파일을 먼저 받으므로, 고쳐 올린 것은 다음에 열 때 바로 반영된다.
const CACHE = 'fridge-v2';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
));

self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  const font = u.hostname === 'cdn.jsdelivr.net';
  if (u.origin !== location.origin && !font) return; // Supabase 호출은 건드리지 않는다
  if (font) {
    e.respondWith(caches.open(CACHE).then(c => c.match(r).then(hit => hit || fetch(r).then(res => {
      if (res.ok) c.put(r, res.clone());
      return res;
    }))));
    return;
  }
  // 브라우저의 10분짜리 저장본을 쓰지 않고 매번 서버에 새 파일인지 물어본다.
  // 그러지 않으면 화면(index.html)은 새것인데 동작(app.js)은 옛것인 채로 섞여 버튼이 안 눌릴 수 있다
  e.respondWith(fetch(r.url, { cache: 'no-cache' }).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(r, copy)); }
    return res;
  }).catch(() => caches.match(r, { ignoreSearch: true }).then(hit => hit || caches.match('./'))));
});

// 알림
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(m.title || '우리집 냉장고', {
    body: m.body || '', tag: m.tag || 'fridge', icon: 'icon-192.png', badge: 'icon-192.png'
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(cs => cs.length ? cs[0].focus() : self.clients.openWindow('./')));
});
