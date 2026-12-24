-- ============================================================================
-- English-Speaking-study-app — Supabase Schema, RLS & Daily Quota Guard
-- Run this entire script once in Supabase Dashboard -> SQL Editor
-- ============================================================================

-- 1. Per-user synced study data (progress, SRS, IH sentence bank, activity, monologue history)
create table if not exists public.user_study_data (
  user_id uuid primary key references auth.users(id) on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.user_study_data enable row level security;

drop policy if exists "Users can view own study data" on public.user_study_data;
create policy "Users can view own study data"
  on public.user_study_data for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own study data" on public.user_study_data;
create policy "Users can insert own study data"
  on public.user_study_data for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own study data" on public.user_study_data;
create policy "Users can update own study data"
  on public.user_study_data for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 2. Allowlist for shared Gemini API key access (protects owner's API billing from strangers!)
--    Only emails listed here with enabled = true can use the shared Edge Function proxy.
create table if not exists public.allowed_users (
  email text primary key,
  display_name text default '',
  daily_text_limit integer not null default 80,
  daily_stt_limit integer not null default 40,
  daily_tts_limit integer not null default 30,
  daily_live_limit integer not null default 5,
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.allowed_users enable row level security;

-- Authenticated users can only check their own allowlist row (read-only)
drop policy if exists "Users can check own allowlist status" on public.allowed_users;
create policy "Users can check own allowlist status"
  on public.allowed_users for select
  using (lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')));

-- 3. Per-user daily API usage counter (Seoul KST date)
create table if not exists public.api_usage_daily (
  user_id uuid not null references auth.users(id) on delete cascade,
  usage_date date not null default ((now() at time zone 'Asia/Seoul')::date),
  text_calls integer not null default 0,
  stt_calls integer not null default 0,
  tts_calls integer not null default 0,
  live_tokens integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, usage_date)
);

alter table public.api_usage_daily enable row level security;

drop policy if exists "Users can view own daily API usage" on public.api_usage_daily;
create policy "Users can view own daily API usage"
  on public.api_usage_daily for select
  using (auth.uid() = user_id);

-- 4. Invite / signup approval requests (managed via access-control Edge Function; zero direct client access)
create table if not exists public.access_requests (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  display_name text not null default '',
  note text not null default '',
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

alter table public.access_requests enable row level security;
revoke all on public.access_requests from public, anon, authenticated;
grant all on public.access_requests to service_role;

-- 5. Atomic allowlist + daily quota check & increment RPC (called by Edge Functions via service_role)
create or replace function public.check_and_increment_usage(
  p_user_id uuid,
  p_email text,
  p_kind text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_allow record;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_row public.api_usage_daily%rowtype;
  v_current integer := 0;
  v_limit integer := 0;
begin
  select * into v_allow
  from public.allowed_users
  where lower(email) = lower(trim(coalesce(p_email, '')))
    and enabled = true
  limit 1;

  if not found then
    return jsonb_build_object(
      'allowed', false,
      'code', 'NOT_ALLOWED',
      'reason', '공유 AI 멤버로 등록되지 않은 이메일입니다. 관리자에게 이메일 등록을 요청하거나 설정에서 본인 Gemini API 키를 입력해 주세요.'
    );
  end if;

  insert into public.api_usage_daily (user_id, usage_date)
  values (p_user_id, v_today)
  on conflict (user_id, usage_date) do nothing;

  select * into v_row
  from public.api_usage_daily
  where user_id = p_user_id and usage_date = v_today
  for update;

  if p_kind = 'text' then
    v_current := v_row.text_calls;
    v_limit := v_allow.daily_text_limit;
  elsif p_kind = 'stt' then
    v_current := v_row.stt_calls;
    v_limit := v_allow.daily_stt_limit;
  elsif p_kind = 'tts' then
    v_current := v_row.tts_calls;
    v_limit := v_allow.daily_tts_limit;
  elsif p_kind = 'live' then
    v_current := v_row.live_tokens;
    v_limit := v_allow.daily_live_limit;
  else
    return jsonb_build_object('allowed', false, 'code', 'INVALID_KIND', 'reason', 'Unsupported usage kind.');
  end if;

  if v_current >= v_limit then
    return jsonb_build_object(
      'allowed', false,
      'code', 'QUOTA_EXCEEDED',
      'reason', format('오늘의 공유 AI %s 한도(%s회)를 모두 사용했습니다. 내일(한국시간 0시) 자동 초기화됩니다.', p_kind, v_limit),
      'used', v_current,
      'limit', v_limit
    );
  end if;

  if p_kind = 'text' then
    update public.api_usage_daily set text_calls = text_calls + 1, updated_at = now()
    where user_id = p_user_id and usage_date = v_today;
  elsif p_kind = 'stt' then
    update public.api_usage_daily set stt_calls = stt_calls + 1, updated_at = now()
    where user_id = p_user_id and usage_date = v_today;
  elsif p_kind = 'tts' then
    update public.api_usage_daily set tts_calls = tts_calls + 1, updated_at = now()
    where user_id = p_user_id and usage_date = v_today;
  elsif p_kind = 'live' then
    update public.api_usage_daily set live_tokens = live_tokens + 1, updated_at = now()
    where user_id = p_user_id and usage_date = v_today;
  end if;

  return jsonb_build_object(
    'allowed', true,
    'used', v_current + 1,
    'limit', v_limit,
    'remaining', greatest(0, v_limit - (v_current + 1))
  );
end;
$$;

-- Restrict direct execution of check_and_increment_usage to service_role only
revoke all on function public.check_and_increment_usage(uuid, text, text) from public;
revoke all on function public.check_and_increment_usage(uuid, text, text) from anon;
revoke all on function public.check_and_increment_usage(uuid, text, text) from authenticated;
grant execute on function public.check_and_increment_usage(uuid, text, text) to service_role;

-- Explicit least-privilege Data API grants (required on hardened Supabase projects)
revoke all on public.user_study_data, public.allowed_users, public.api_usage_daily from anon;
grant usage on schema public to authenticated;
grant select, insert, update on public.user_study_data to authenticated;
grant select on public.allowed_users to authenticated;
grant select on public.api_usage_daily to authenticated;
grant all on public.user_study_data, public.allowed_users, public.api_usage_daily to service_role;

-- 6. Study Club peer cheers (1 cheer per pair per KST day; accessed via study-board Edge Function)
create table if not exists public.study_cheers (
  id uuid primary key default gen_random_uuid(),
  from_user_id uuid not null references auth.users(id) on delete cascade,
  to_user_id uuid not null references auth.users(id) on delete cascade,
  cheer_date date not null default ((now() at time zone 'Asia/Seoul')::date),
  created_at timestamptz not null default now(),
  constraint study_cheers_no_self check (from_user_id <> to_user_id),
  unique (from_user_id, to_user_id, cheer_date)
);

alter table public.study_cheers enable row level security;
revoke all on public.study_cheers from public, anon, authenticated;
grant all on public.study_cheers to service_role;

-- ============================================================================
-- Example: Register yourself and friends (edit emails and run!)
-- ============================================================================
-- insert into public.allowed_users (email, display_name, daily_text_limit, daily_stt_limit, daily_tts_limit, daily_live_limit)
-- values
--   ('my-email@gmail.com', '관리자', 150, 80, 60, 10),
--   ('friend1@gmail.com', '지인1', 80, 40, 30, 5),
--   ('friend2@gmail.com', '지인2', 80, 40, 30, 5)
-- on conflict (email) do update set enabled = true;
