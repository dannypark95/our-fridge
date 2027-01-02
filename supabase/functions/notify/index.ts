// 알림 보내기. 두 가지 경우에만 부른다.
// 1) 매일 아침 예약(pg_cron)이 x-cron-secret을 달고 부른다 -> 오늘 챙길 것이 있으면 한 줄로 보낸다
// 2) 로그인한 가족이 부른다 -> 장보기에 담았다는 알림, 알림을 켰다는 확인
// 비밀 값(VAPID_PRIVATE, CRON_SECRET)은 Supabase secrets에만 있다. 코드나 저장소에 넣지 않는다.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
webpush.setVapidDetails("mailto:woorijip@example.com", Deno.env.get("VAPID_PUBLIC")!, Deno.env.get("VAPID_PRIVATE")!);

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });

type Msg = { title: string; body: string; tag: string };
type Doc = { kind: string; id: string; data: Record<string, unknown> };

function kst(offsetDays = 0) {
  return new Date(Date.now() + 9 * 3600e3 + offsetDays * 864e5).toISOString().slice(0, 10);
}
const list = (a: string[], n = 3) => a.slice(0, n).join(", ") + (a.length > n ? " 등" : "");

async function morning(): Promise<Msg | null> {
  const { data } = await admin.from("docs").select("kind,id,data");
  const docs = (data || []) as Doc[];
  const of = (k: string) => docs.filter((d) => d.kind === k);
  const today = kst(), tomorrow = kst(1), ym = today.slice(0, 7);
  const parts: string[] = [];

  const eat = of("stock").filter((d) => /^\d{4}-\d\d-\d\d$/.test(String(d.data.exp || "")) && String(d.data.exp) <= tomorrow);
  if (eat.length) parts.push("빨리 먹을 것 " + list(eat.map((d) => String(d.data.name))));

  // 해마다 돌아오는 일정(생일, 기념일)은 같은 달·날이면 넣는다. app.js의 yearly와 같은 규칙
  const yearly = (x: Record<string, unknown>) => /^\d{4}-\d\d-\d\d$/.test(String(x.date || "")) && (x.rep === "year" || (x.rep !== "once" && /생일|생신|기념일/.test(String(x.title || ""))));
  const ev = of("cal").filter((d) => d.data.date === today || (yearly(d.data) && String(d.data.date) < today && String(d.data.date).slice(5) === today.slice(5)));
  if (ev.length) parts.push("오늘 일정 " + list(ev.map((d) => String(d.data.title))));
  // 다가오는 것: 내일 일정은 전날 아침에, 생일·기념일은 이레 전에도 한 번 알린다
  const on = (day: string) => of("cal").filter((d) => d.data.date === day || (yearly(d.data) && String(d.data.date) < day && String(d.data.date).slice(5) === day.slice(5)));
  const tmr = on(tomorrow);
  if (tmr.length) parts.push("내일 " + list(tmr.map((d) => String(d.data.title))));
  const wk = on(kst(7)).filter((d) => yearly(d.data));
  if (wk.length) parts.push("7일 뒤 " + list(wk.map((d) => String(d.data.title))));

  const todo = of("todo").filter((d) => !d.data.done && d.data.due && String(d.data.due) <= today);
  if (todo.length) parts.push("할 일 " + list(todo.map((d) => String(d.data.title))));

  const lastDay = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  // 어느 달 몫인지(for)가 적혀 있으면 그것으로, 없으면 날짜로 본다. "이번 달은 없음"으로 건너뛴 달(skip)도 뺀다
  const paid = new Set(of("money").filter((d) => d.data.for ? d.data.for === ym : String(d.data.date || "").startsWith(ym)).map((d) => d.data.rule));
  const rules = of("rule").filter((d) => {
    const day = Math.min(Math.max(1, Number(d.data.day) || 1), lastDay);
    const skipped = Array.isArray(d.data.skip) && d.data.skip.includes(ym);
    // 카드로 내는 것(card)은 그 카드값에 들어 있어 따로 확인하지 않는다
    return ym + "-" + String(day).padStart(2, "0") === today && !paid.has(d.id) && !skipped && !d.data.card;
  });
  if (rules.length) parts.push("가계부에서 확인할 것 " + list(rules.map((d) => String(d.data.name))));

  // 약정·구독이 끝나는 날: 매일 조르지 않게 30일 전, 7일 전, 하루 전, 그날에만 알린다
  const t0 = Date.parse(today + "T00:00:00Z");
  for (const d of of("rule")) {
    const end = String(d.data.end || "");
    if (!/^\d{4}-\d\d-\d\d$/.test(end)) continue;
    const left = Math.round((Date.parse(end + "T00:00:00Z") - t0) / 864e5);
    if (left === 30 || left === 7 || left === 1) parts.push(String(d.data.name) + " " + left + "일 뒤 끝나요");
    else if (left === 0) parts.push(String(d.data.name) + " 오늘 끝나요");
  }

  if (!parts.length) return null;
  return { title: "오늘 챙길 것", body: parts.join(" · ").slice(0, 180), tag: "morning" };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const body = await req.json().catch(() => ({}));
  let msg: Msg | null = null;
  let skip = "", only = "", toWho = "";

  const secret = Deno.env.get("CRON_SECRET") || "";
  if (secret && req.headers.get("x-cron-secret") === secret) {
    // 예약 비밀 값을 아는 쪽(데이터베이스 안의 예약, 나중에 Home Assistant)은 한 사람에게 한 줄을 보낼 수 있다
    if (body.kind === "say" && body.text) {
      msg = { title: "우리집", body: String(body.text).slice(0, 180), tag: "say" };
      toWho = String(body.who || "");
    } else msg = await morning();
  } else {
    const token = (req.headers.get("authorization") || "").replace(/^Bearer /i, "");
    const { data } = await admin.auth.getUser(token);
    if (!data?.user) return json({ error: "login" }, 401);
    const { data: m } = await admin.from("members").select("user_id").eq("user_id", data.user.id).maybeSingle();
    if (!m) return json({ error: "member" }, 403);

    if (body.kind === "shop" && Array.isArray(body.names)) {
      const names = body.names.map((s: unknown) => String(s).slice(0, 30)).filter(Boolean).slice(0, 20);
      const who = String(body.who || "").slice(0, 12);
      if (names.length) msg = { title: "장보기", body: (who ? who + "님이 " : "") + list(names, 5) + " 담았어요", tag: "shop" };
      skip = String(body.skip || "");
    } else if (body.kind === "test") {
      msg = { title: "우리집", body: "알림이 켜졌어요", tag: "test" };
      only = String(body.only || "");
      if (!only) return json({ error: "only" }, 400);
    }
  }
  if (!msg) return json({ sent: 0 });

  const { data: subs } = await admin.from("push_subs").select("endpoint,p256dh,auth,who");
  let sent = 0;
  for (const s of subs || []) {
    if (s.endpoint === skip || (only && s.endpoint !== only) || (toWho && s.who !== toWho)) continue;
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg));
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await admin.from("push_subs").delete().eq("endpoint", s.endpoint);
    }
  }
  return json({ sent, body: msg.body });
});
