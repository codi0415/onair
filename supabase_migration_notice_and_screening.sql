-- ============================================================================
-- 공지 확인 기록 + Gemini 사전심사 캐시
--   Supabase Dashboard > SQL Editor 에 통째로 붙여넣고 실행하세요.
--   여러 번 실행해도 안전합니다(전부 if not exists).
-- ============================================================================

-- ── 1) 공지 확인 기록 ────────────────────────────────────────────────────────
--
-- "한 사람당 정확히 한 번" 보여주기 위한 표입니다.
-- 예전에는 브라우저 localStorage에 남겼는데, 그러면 폰/노트북에서 두 번 보이고
-- 캐시를 지우면 안 본 걸로 돌아갑니다. 학번 기준으로 서버에 남겨야 셀 수 있습니다.
create table if not exists notice_acks (
  student_id text not null,
  notice_key text not null,          -- lib/notice.js의 ACTIVE_NOTICE.key
  acked_at timestamptz not null default now(),
  primary key (student_id, notice_key)
);

alter table notice_acks enable row level security;
-- 정책 없음 + RLS = 익명 키로는 접근 불가. 읽기/쓰기는 서버가 service_role로만 합니다.

-- ── 2) Gemini 사전심사 결과 ──────────────────────────────────────────────────
--
-- 곡 하나당 한 줄. 같은 곡을 100명이 신청해도 API 호출은 한 번뿐입니다.
-- 키는 lib/songKey.js의 songKey(title, artist) — 괄호/공백/대소문자를 무시한 값이라
-- "FE!N"과 "FE!N (feat. …)"이 같은 줄을 씁니다.
create table if not exists song_screenings (
  song_key text primary key,
  title text not null,               -- 사람이 표에서 알아볼 수 있게 남기는 참고값
  artist text not null,
  verdict text not null check (verdict in ('ok', 'warn', 'block')),
  reason text,                       -- 한 줄 사유 (ok면 비어 있음)
  model text,                        -- 어떤 모델이 판정했는지 (모델을 바꾼 뒤 재심사 판단용)
  screened_at timestamptz not null default now()
);

create index if not exists idx_song_screenings_verdict on song_screenings(verdict);

alter table song_screenings enable row level security;

-- 판정을 다시 받고 싶으면 (문구를 바꿨거나 모델을 바꿨을 때) 해당 줄을 지우면 됩니다:
--   delete from song_screenings;                          -- 전체 재심사
--   delete from song_screenings where verdict = 'warn';   -- 애매한 것만 재심사
