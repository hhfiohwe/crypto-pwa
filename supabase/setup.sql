-- 在 Supabase 專案的 SQL Editor 貼上這整段，按 Run 一次即可。
-- 建立一張表，每個帳號一列，存自選清單與設定（不含任何交易所金鑰）。
-- 可以重複執行，不會刪掉已經存在的資料。

create table if not exists public.user_data (
  user_id uuid primary key references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.user_data enable row level security;

-- 每個人只能讀寫自己的那一列
drop policy if exists "own row select" on public.user_data;
drop policy if exists "own row insert" on public.user_data;
drop policy if exists "own row update" on public.user_data;

create policy "own row select" on public.user_data
  for select using (auth.uid() = user_id);
create policy "own row insert" on public.user_data
  for insert with check (auth.uid() = user_id);
create policy "own row update" on public.user_data
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
