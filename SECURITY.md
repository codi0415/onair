# 보안 운영 문서

이 문서는 **지금 무엇이 켜져 있고, 무엇을 아직 해야 하는지**를 적습니다.
어떤 취약점이 있었는지에 대한 기록은 `SECURITY_AUDIT.md`(저장소에 커밋되지 않음)에 있습니다.

마지막 갱신: 2026-08-20

---

## 1. 지금 남은 일 (순서대로)

### ✅ 1-1. Supabase — 완료

프로젝트는 `ACTIVE_HEALTHY`이고 보안 마이그레이션도 적용했습니다(2026-08-20).
정지되면 신청 저장·조회·로그인이 전부 실패하므로, 그럴 땐 Dashboard에서 **Restore project**를 누르세요.

### ✅ 1-2. DB 마이그레이션 — 완료

`supabase_migration_security.sql`을 적용했습니다. 결과:

- `song_requests`의 전체 공개 읽기 정책 제거 (`policy_count: 0` 확인)
- `login_codes` / `rate_limit_hits` / `admin_audit_log` 생성
- `cleanup_expired_rows()` 생성

**아직 안 한 것**: Supabase Dashboard > Integrations > Cron 등록.
스케줄 `0 * * * *`, 명령 `select cleanup_expired_rows();`
등록하지 않으면 캐시·로그 테이블이 계속 쌓입니다.

### ⚠️ 1-3. 학생 본인 확인이 꺼져 있습니다 (의도된 상태)

지금은 **메일 앞자리를 입력하면 바로 신청**됩니다. 본인 확인을 하지 않습니다.
`MAIL_FROM`이 없어 메일을 보낼 수 없는 상태라, 운영을 위해 이 모드로 두었습니다.

**이 모드에서 막히는 것 / 안 막히는 것을 정확히 알고 계셔야 합니다.**

| | |
|---|---|
| ✅ 막힘 | `?studentId=` 를 바꿔가며 전교생 신청 내역을 긁는 것 (어제 발견된 방식). 조회 API가 학번을 파라미터로 받지 않고, 오직 서명 쿠키에서만 읽습니다. |
| ✅ 막힘 | 대량 자동 수집. 학번을 바꾸려면 `/api/auth/claim`을 다시 호출해야 하고 IP당 시간 100회·하루 400회로 제한되며, 걸리면 `admin_audit_log`에 `id_claim_rate_limited`로 남습니다. |
| ❌ 안 막힘 | **특정 학생의 학번을 아는 사람이 그 값을 입력해 그 학생의 신청 내역을 보거나 그 이름으로 신청하는 것.** 본인 확인을 하지 않는다는 선택의 직접적 결과이며, 코드로는 메울 수 없습니다. |

**해결 방법은 하나뿐입니다 — `MAIL_FROM`을 채우세요.** 그 순간 자동으로 6자리 코드 인증으로
전환되고 위 ❌ 항목이 사라집니다. 코드는 이미 다 들어가 있어 환경변수만 넣고 Redeploy 하면 됩니다.

Resend는 DNS 인증을 마친 본인 소유 도메인만 발신자로 허용합니다
(`vercel.app`은 불가 — NOTES.md 2-1절 확인 기록). 선택지:

- 도메인 구입(연 1~2만원) → Resend 등록·DNS 인증 → `MAIL_FROM=ON AIR <onair@내도메인>`
- 학교 도메인 `ushs.hs.kr`에 학교 IT가 DNS 레코드를 추가해 주도록 요청

현재 모드 확인:

```
curl -s https://<배포주소>/api/auth/config
→ {"methods":{"mode":"claim", ...}}   claim = 앞자리 입력 / email = 코드 인증
```

### ⚠️ 1-4. 외부 발급 키 교체 (제가 못 하는 부분)

아래 세 개는 **각 서비스 대시보드에서만** 재발급할 수 있어 제가 대신 할 수 없습니다.
"이미 털렸을 수도 있다"는 전제라면 셋 다 교체하세요.

| 키 | 어디서 | 방법 |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase Dashboard > Settings > API Keys | 새 secret 키 생성 → Vercel 환경변수 교체 → 옛 키 revoke |
| `RESEND_API_KEY` | resend.com > API Keys | 새 키 발급 → Vercel 교체 → 옛 키 삭제 |
| `MUSIXMATCH_API_KEY` | developer.musixmatch.com | 재발급 |

교체 후 반드시 **Redeploy** 해야 반영됩니다.

> `SUPABASE_SERVICE_ROLE_KEY`가 가장 중요합니다. 이 키는 RLS를 우회하므로,
> 유출되면 인증을 아무리 강화해도 DB 전체를 직접 읽고 쓸 수 있습니다.

### ⚠️ 1-5. Vercel 플랫폼 방어 (DDoS)

**코드로 막을 수 있는 건 애플리케이션 계층까지입니다.** 회선을 채우는 대용량 DDoS는
아래 플랫폼 설정으로만 막을 수 있습니다. Vercel Dashboard > 프로젝트 > Settings:

1. **Firewall > Attack Challenge Mode** — 공격을 받는 중일 때 켜면 모든 방문자에게
   브라우저 검증을 요구합니다. 자동화 트래픽이 거의 다 걸러집니다.
2. **Firewall > Rate Limiting** — 경로별 IP 한도. 미들웨어보다 앞단(엣지)에서 끊어
   함수 호출 자체가 발생하지 않습니다.
3. **Spend Management** — 사용량 상한과 자동 정지. 공격이 요금 폭탄으로 이어지는 걸 막습니다.
   > 참고: 2026-08-20 점검 중 프로덕션이 `DEPLOYMENT_PAUSED` 상태였습니다.
   > 이 항목이 이미 동작했거나 누군가 수동으로 정지한 것으로 보입니다.
4. **Deployment Protection** — Preview 배포에 인증을 걸어, 실험 중인 코드가 공개되지 않게 합니다.

---

## 2. 지금 적용되어 있는 방어

### 신원 확인

| | 이전 | 지금 |
|---|---|---|
| 학번 출처 | **요청 본문/쿼리스트링** — 아무나 남의 학번을 넣을 수 있었음 | **서명된 httpOnly 쿠키에서만** |
| 남의 내역 조회 | `?studentId=` 숫자만 바꾸면 전교생 조회 | 그런 파라미터가 존재하지 않음 |
| 본인 확인 | 없음 | `MAIL_FROM` 설정 시 메일 코드 인증 (현재는 1-3절 참고) |
| 방송부 | 매 요청에 비밀번호 헤더 + sessionStorage 평문 저장 | 로그인 시 1회만 전송 → httpOnly 쿠키 (8시간) |

- 쿠키는 `httpOnly; Secure; SameSite=Lax` — JavaScript가 못 읽으므로 XSS로도 탈취 불가
- `ADMIN_PASSWORD`를 바꾸면 발급된 방송부 세션이 **전부 즉시 무효**
- `SESSION_EPOCH`를 올리면 학생·방송부 세션이 **전부 즉시 무효**

### 무차별 대입

- 비밀번호 비교는 상수 시간(`lib/crypto.js`의 `safeEqual`)
- IP당 15분에 8회 실패하면 차단, 실패마다 0.8초 지연
- 카운터는 DB 기반 — 서버리스에서 인스턴스가 달라져도 정확히 셉니다
- **DB를 못 읽으면 통과가 아니라 거부**(fail-closed)
- 예전의 무제한 대입용 엔드포인트 `/api/admin/verify`는 삭제됨

### 요청 폭주 (`middleware.js`)

라우트 핸들러에 닿기 전에 걸러내므로 DB·외부 API·함수 시간을 쓰지 않습니다.

| 경로 | IP당/분 | 서브넷(/24)당/분 |
|---|---|---|
| `/api/auth/*` | 10 | 60 |
| `/api/admin/login` | 10 | 40 |
| `/api/admin/*` | 120 | 400 |
| `/api/requests` | 40 | 200 |
| `/api/search` | 30 | 200 |

함께 차단하는 것: 허용되지 않은 HTTP 메서드, `application/json`이 아닌 본문(415),
16KB 초과 본문(413), 다른 출처에서 온 상태 변경 요청(403).

### 곡 정보 조작

검색 결과의 각 곡에 서버 서명(`trackToken`)을 붙여 내려보내고, 신청할 때 되받아 검증합니다.
곡명·아티스트·앨범아트·미리듣기·19금 여부 중 **한 글자라도 바뀌면 신청이 거부**됩니다.
→ 19금 곡을 `explicit: false`로 바꿔 보내는 필터 우회가 불가능해졌습니다.

### 그 외

- CSP·X-Frame-Options·nosniff·Referrer-Policy·Permissions-Policy·COOP (`next.config.js`)
- 앨범아트/미리듣기는 `*.mzstatic.com`, `*.dzcdn.net`에서만 (추적 픽셀 차단)
- 개인정보 응답에 `Cache-Control: no-store`
- 입력 텍스트에서 제어문자·제로폭 문자·양방향 제어문자 제거
- 비속어 사전 조회 실패 시 "통과"가 아니라 "검토 필요"로 표시
- 하루 한도를 못 세면 통과가 아니라 거부
- 방송부 작업 감사 로그(`admin_audit_log`)
- 전체 삭제 확인 문구를 서버 환경변수로 이동 (예전엔 `"삭제확인"`이 공개 저장소에 하드코딩)
- 의존성 취약점 22건 → 0건 (Next.js 14.2.35 → 15.5.23)

---

## 3. 사고가 났을 때

1. **Vercel > Firewall > Attack Challenge Mode 켜기** — 자동화 트래픽 즉시 차단
2. **전체 강제 로그아웃** — Vercel 환경변수 `SESSION_EPOCH` 숫자를 +1 하고 Redeploy
3. **방송부 비밀번호 교체** — `ADMIN_PASSWORD` 변경 후 Redeploy (세션도 함께 무효화됨)
4. **무슨 일이 있었는지 확인**
   ```sql
   select * from admin_audit_log order by at desc limit 100;
   select bucket, key, count(*) from rate_limit_hits
   where success = false and hit_at > now() - interval '24 hours'
   group by 1,2 order by 3 desc limit 20;
   ```
5. **최악의 경우** — Vercel에서 배포 일시중지(Pause). 데이터가 더 새는 것보다 낫습니다.

---

## 4. 알고 있는 한계

정직하게 적어둡니다. "다 막았다"고 생각하는 것이 가장 위험합니다.

- **CSP에 `script-src 'unsafe-inline'`이 남아 있습니다.** Next.js App Router가 하이드레이션용
  인라인 스크립트를 직접 넣기 때문입니다. 다만 `connect-src 'self'`라서, XSS가 나더라도
  데이터를 외부로 보낼 수는 없습니다 — 여기가 실질적인 차단선입니다.
  완전히 없애려면 요청마다 nonce를 발급하는 구조로 바꿔야 합니다.
- **미들웨어의 레이트 리밋은 인스턴스 메모리 기반**입니다. Vercel은 인스턴스가 여러 개라
  한 사람의 요청이 흩어지면 실효 한도가 인스턴스 수만큼 늘어납니다.
  정확해야 하는 인증 경로만 DB로 셉니다. 더 엄밀하게 하려면 Vercel KV나 Upstash Redis가 필요합니다.
- **방송부는 여전히 공유 비밀번호 하나**입니다. 누가 무엇을 했는지 개인 단위로는 알 수 없습니다.
  인원이 늘거나 책임 추적이 필요해지면 Supabase Auth 기반 개별 계정으로 바꿔야 합니다.
- **`service_role` 키가 유출되면 위 방어가 전부 무의미합니다.** 이 키는 RLS를 우회합니다.
  Vercel 환경변수 밖으로 절대 내보내지 마세요.
- **애플리케이션 계층 방어는 대용량 DDoS를 막지 못합니다.** 1-5의 플랫폼 설정이 그 몫입니다.
