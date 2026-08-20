-- ============================================================================
-- 보안 강화 마이그레이션
--   Supabase Dashboard > SQL Editor 에 통째로 붙여넣고 실행하세요.
--   여러 번 실행해도 안전합니다(전부 if not exists / drop if exists).
-- ============================================================================

-- ── 1) 전체 공개 읽기 정책 제거 ──────────────────────────────────────────────
--
-- 기존 정책 이름은 "public can view non-sensitive request list"였지만
-- 실제로는 **행 전체**가 열려 있었습니다 — student_id, reject_reason,
-- keyword_flag_reason, reviewed_by까지. publishable(구 anon) 키만 있으면
-- PostgREST로 직접 전교생 데이터를 덤프할 수 있었습니다.
--
-- 이 앱은 모든 읽기/쓰기를 서버(API Route)에서 service_role 키로 처리하고
-- service_role은 RLS를 우회하므로, 이 정책을 지워도 기능은 그대로입니다.
drop policy if exists "public can view non-sensitive request list" on song_requests;
drop policy if exists "no direct insert from client" on song_requests;
drop policy if exists "no direct update from client" on song_requests;

-- 정책이 하나도 없는 상태 + RLS 활성화 = 익명 키로는 아무것도 못 함.
alter table song_requests enable row level security;

-- ── 2) 로그인 코드 (학교 메일 6자리 인증) ────────────────────────────────────
create table if not exists login_codes (
  id uuid primary key default gen_random_uuid(),
  student_id text not null unique,
  code_hash text not null,          -- 코드 원문은 저장하지 않습니다(SHA-256만)
  attempts int not null default 0,  -- 이 코드로 몇 번 틀렸는지
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_login_codes_expires on login_codes(expires_at);
alter table login_codes enable row level security;

-- ── 3) 레이트 리밋 기록 (비밀번호 대입·코드 요청 등) ─────────────────────────
--
-- Vercel은 요청마다 인스턴스가 달라질 수 있어 메모리 카운터로는 정확히 셀 수 없습니다.
-- "한 번도 새면 안 되는" 인증 경로만 여기에 기록합니다.
create table if not exists rate_limit_hits (
  id bigint generated always as identity primary key,
  bucket text not null,             -- "admin_login", "login_code_ip" 등 용도
  key text not null,                -- IP 또는 학번
  success boolean not null default false,
  hit_at timestamptz not null default now()
);

create index if not exists idx_rate_limit_lookup
  on rate_limit_hits (bucket, key, hit_at desc);

alter table rate_limit_hits enable row level security;

-- ── 4) 방송부 감사 로그 ──────────────────────────────────────────────────────
--
-- 공유 비밀번호 구조라 "누가" 했는지까지는 알 수 없지만,
-- 최소한 "언제 어디서 무엇이 바뀌고 지워졌는지"는 남아야 사고 범위를 판단할 수 있습니다.
create table if not exists admin_audit_log (
  id bigint generated always as identity primary key,
  action text not null,             -- admin_login_failed, request_delete, reset_executed ...
  target_id text,
  detail text,
  ip text,
  at timestamptz not null default now()
);

create index if not exists idx_admin_audit_at on admin_audit_log (at desc);
create index if not exists idx_admin_audit_action on admin_audit_log (action, at desc);

alter table admin_audit_log enable row level security;

-- 위 세 테이블 모두 정책을 만들지 않습니다 = 익명 키로는 접근 불가.
-- 서버의 service_role만 읽고 씁니다.

-- ── 5) 정리 작업 ────────────────────────────────────────────────────────────
--
-- 애플리케이션에서도 확률적으로 지우지만(lib/itunes.js, lib/deezer.js, lib/rateLimit.js),
-- 트래픽이 없는 시간대에는 그 코드가 아예 안 돌아 쌓이기만 합니다.
-- 아래 함수를 Supabase Dashboard > Integrations > Cron 에서 매시간 돌리세요.
--   스케줄: 0 * * * *     명령: select cleanup_expired_rows();
create or replace function cleanup_expired_rows()
returns void
language sql
security definer
set search_path = public
as $$
  delete from login_codes      where expires_at  < now();
  delete from rate_limit_hits  where hit_at      < now() - interval '24 hours';
  delete from itunes_search_cache where created_at < now() - interval '12 hours';
  delete from deezer_search_cache where created_at < now() - interval '12 hours';
  delete from itunes_call_log  where called_at   < now() - interval '1 hour';
  delete from deezer_call_log  where called_at   < now() - interval '1 hour';
  delete from admin_audit_log  where at          < now() - interval '180 days';
$$;

-- ── 6) 확인 ─────────────────────────────────────────────────────────────────
-- 실행 후 아래로 점검하세요. song_requests의 policy_count가 0이어야 정상입니다.
--
-- select tablename, count(p.policyname) as policy_count
-- from pg_tables t
-- left join pg_policies p on p.tablename = t.tablename and p.schemaname = t.schemaname
-- where t.schemaname = 'public'
-- group by 1 order by 1;
