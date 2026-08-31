-- 방송부가 화면에서 바꾸는 설정을 담는 표입니다.
-- 이미 배포된 프로젝트라면 이 파일만 SQL Editor에서 추가로 실행하면 됩니다.
-- 여러 번 실행해도 안전합니다.
--
-- 왜 환경변수가 아니라 DB인가:
--   모델 이름·분당 요청 수·검색 사용 여부는 무료 한도에 걸릴 때마다 바로 조정해야 하는 값입니다.
--   환경변수로 두면 값 하나 바꿀 때마다 Vercel 설정 → 재배포를 거쳐야 해서,
--   정작 급할 때(429가 나는 중) 손을 못 씁니다. API 키만 환경변수로 남깁니다.

create table if not exists app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

alter table app_settings enable row level security;
-- 정책 없음 + RLS = 익명 키로는 접근 불가. 읽기/쓰기는 서버가 service_role로만 합니다.

comment on table app_settings is '방송부 화면에서 조정하는 운영 설정 (키별 jsonb 한 줄)';
