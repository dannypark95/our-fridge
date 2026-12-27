-- 알림을 받을 휴대폰 목록. 1-schema.sql 다음에 한 번 실행한다. 여러 번 실행해도 된다.

create table if not exists public.push_subs (
  endpoint text primary key,
  p256dh text not null,
  auth text not null,
  who text not null default '',
  created timestamptz not null default now(),
  constraint push_len check (length(endpoint) < 1000 and length(p256dh) < 200 and length(auth) < 100 and length(who) < 40)
);

alter table public.push_subs enable row level security;
revoke all on public.push_subs from anon, authenticated;
grant select, insert, update, delete on public.push_subs to authenticated;

drop policy if exists push_read on public.push_subs;
drop policy if exists push_insert on public.push_subs;
drop policy if exists push_update on public.push_subs;
drop policy if exists push_delete on public.push_subs;

create policy push_read on public.push_subs for select to authenticated
  using ((select public.is_member()));
create policy push_insert on public.push_subs for insert to authenticated
  with check ((select public.is_member()));
create policy push_update on public.push_subs for update to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));
create policy push_delete on public.push_subs for delete to authenticated
  using ((select public.is_member()));

-- 알림을 보내는 함수(supabase/functions/notify)가 쓰는 권한
grant select, delete on public.push_subs to service_role;
grant select on public.docs, public.members to service_role;

-- 매일 아침 8시(한국 시간)에 함수를 부르는 예약은 비밀 값이 들어가서 이 파일에 두지 않는다.
-- CLAUDE.md의 "알림" 항목을 본다.
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
