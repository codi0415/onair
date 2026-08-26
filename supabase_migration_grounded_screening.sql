-- AI 사전심사를 "추측"에서 "검색해서 판단"으로 바꾸면서 필요한 컬럼입니다.
-- 이미 배포된 프로젝트라면 이 파일만 SQL Editor에서 추가로 실행하면 됩니다.
-- 여러 번 실행해도 안전합니다.
--
-- 왜 필요한가:
--   예전 판정은 제목·아티스트만 보고 모델이 기억으로 낸 값이라, 모르는 곡에
--   그럴듯한 사유가 붙는 일이 있었습니다. 이제는 google_search로 실제 가사·곡 정보를
--   찾아본 뒤 판정하고, **무엇을 보고 판단했는지**를 같이 남깁니다.
--   근거를 열어볼 수 없으면 방송부 입장에서는 여전히 "AI가 그냥 찍은 값"입니다.

alter table song_screenings
  add column if not exists sources jsonb;

alter table song_screenings
  add column if not exists search_queries jsonb;

-- 검색 기반 판정인지. 예전에 쌓인 추측 판정과 구분해야
-- "검색으로 다시 봐야 할 곡"을 골라낼 수 있습니다.
alter table song_screenings
  add column if not exists grounded boolean not null default false;

comment on column song_screenings.sources is '모델이 판정 근거로 연 자료 [{url, title}]';
comment on column song_screenings.search_queries is '모델이 실제로 검색한 쿼리 문자열 배열';
comment on column song_screenings.grounded is 'true면 google_search로 확인한 판정, false면 예전 추측 판정';

-- 검색 기반으로 다시 볼 곡을 고르는 인덱스.
create index if not exists idx_song_screenings_grounded on song_screenings(grounded);

-- 참고: 이 마이그레이션을 실행하면 기존 판정은 전부 grounded = false가 됩니다.
-- 방송부 화면의 "AI 사전심사" 버튼을 누르면 그 곡들부터 검색으로 다시 심사합니다.
-- 다시 심사하고 싶지 않고 예전 판정을 그대로 두려면 아래를 실행하세요:
--   update song_screenings set grounded = true;
