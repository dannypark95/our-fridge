-- 우리집 냉장고: 테이블과 접근 규칙
-- Supabase SQL Editor에서 한 번 실행한다. 여러 번 실행해도 된다.

create table if not exists public.members (
  user_id uuid primary key references auth.users (id) on delete cascade
);

create table if not exists public.docs (
  kind text not null,
  id uuid not null default gen_random_uuid(),
  data jsonb not null default '{}'::jsonb,
  updated timestamptz not null default now(),
  primary key (kind, id),
  constraint docs_kind check (kind in ('stock', 'shop', 'supply', 'recipes', 'cal', 'money', 'pot', 'todo', 'rule', 'fam', 'car')),
  constraint docs_size check (pg_column_size(data) < 20000)
);

alter table public.docs drop constraint if exists docs_kind;
alter table public.docs add constraint docs_kind check (kind in ('stock', 'shop', 'supply', 'recipes', 'cal', 'money', 'pot', 'todo', 'rule', 'fam', 'car'));

alter table public.members enable row level security;
alter table public.docs enable row level security;

-- members에는 정책을 두지 않는다. 브라우저에서는 읽을 수도 쓸 수도 없다.
revoke all on public.members from anon, authenticated;
revoke all on public.docs from anon, authenticated;
grant select, insert, update, delete on public.docs to authenticated;

create or replace function public.is_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.members where user_id = (select auth.uid()));
$$;

revoke all on function public.is_member() from public, anon;
grant execute on function public.is_member() to authenticated;

drop policy if exists docs_read on public.docs;
drop policy if exists docs_insert on public.docs;
drop policy if exists docs_update on public.docs;
drop policy if exists docs_delete on public.docs;

create policy docs_read on public.docs for select to authenticated
  using ((select public.is_member()));
create policy docs_insert on public.docs for insert to authenticated
  with check ((select public.is_member()));
create policy docs_update on public.docs for update to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));
create policy docs_delete on public.docs for delete to authenticated
  using ((select public.is_member()));

create or replace function public.docs_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated := now();
  return new;
end;
$$;

revoke all on function public.docs_touch() from public, anon, authenticated;

drop trigger if exists docs_touch on public.docs;
create trigger docs_touch before insert or update on public.docs
  for each row execute function public.docs_touch();

-- 바뀐 것이 있는지 5초마다 확인하는 값. 호출한 사람의 권한으로 돌기 때문에 RLS가 그대로 적용된다.
create or replace function public.docs_rev()
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(max(updated)::text, '') || '/' || count(*)::text from public.docs;
$$;

revoke all on function public.docs_rev() from public, anon;
grant execute on function public.docs_rev() to authenticated;
