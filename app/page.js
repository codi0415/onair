"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import AudioPreview, { pausePreview } from "@/app/components/AudioPreview";
import { songKey } from "@/lib/songKey";
import { kstDateKey, kstWeekDays } from "@/lib/kstWeek";

// 화면 구성은 Claude Design 프로젝트 "온에어 기상곡 신청 사이트"의
// `ON AIR 기상곡 신청.dc.html` / `OnAirApp.dc.html` 시안(1a 확정안)을 따릅니다.
//   · 밝은 슬레이트 지면(#f1f4f7) + 흰 카드, 시그널은 초록 하나
//   · 곡 신청 / 내 신청 현황 / 방송 예정곡 세 화면
//   · 폭에 따라 하단 탭 → 상단 탭 → 좌측 레일로 전환 (전환은 globals.css의 미디어 쿼리)
//   · 직접 등록은 검색 결과 맨 아래 카드로 (시안의 manual-entry="bottom")

const TABS = [
  { key: "search", label: "곡 신청" },
  { key: "mine", label: "내 신청 현황" },
  { key: "upcoming", label: "방송 예정곡" },
];

// 저장소의 상태값(5종) → 시안의 상태 칩.
// 시안은 pending을 "방송부 검토 중"으로 부릅니다. 학생 입장에서 "검토 대기"보다
// 지금 무슨 일이 일어나는지가 분명해서 그대로 가져왔습니다.
const STATUS_CHIP = {
  pending: { label: "방송부 검토 중", bg: "var(--st-amber-soft)", fg: "var(--st-amber-deep)" },
  approved: { label: "승인됨 · 날짜 조율 중", bg: "var(--st-green-soft)", fg: "var(--st-green-deep)" },
  scheduled: { label: "승인 · 방송 예정", bg: "var(--st-green-soft)", fg: "var(--st-green-deep)" },
  rejected: { label: "반려", bg: "var(--st-red-soft)", fg: "var(--st-red-deep)" },
  played: { label: "방송 완료", bg: "#f2f4f7", fg: "var(--st-mute-2)" },
};
const UNKNOWN_CHIP = { label: "알 수 없음", bg: "#eef1f5", fg: "var(--st-dim)" };

// 나중에 상태값이 하나 추가되어도 학생 화면이 통째로 깨지지 않도록 기본값을 둡니다.
function statusChip(status) {
  return STATUS_CHIP[status] || UNKNOWN_CHIP;
}

// 서버(app/api/requests/route.js)의 STUDENT_ID_PATTERN과 같은 규칙입니다.
// 여기서 미리 막아야 학생이 신청 버튼을 누른 뒤에야 형식 오류를 보는 일이 없습니다.
const STUDENT_ID_PATTERN = /^[a-zA-Z0-9._-]{2,30}$/;
const MAX_STUDENT_ID_LENGTH = 30;
const MAX_QUERY_LENGTH = 100; // app/api/search/route.js와 동일
const MAX_SONG_TEXT_LENGTH = 200; // app/api/requests/route.js와 동일
const PAGE_SIZE = 10; // 검색 결과를 한 번에 보여주는 개수 ("더보기"로 이만큼씩 추가)

// 공지 문구와 표시 기간은 더 이상 화면이 정하지 않습니다.
// 무엇을 띄울지는 서버(/api/notice)가 "이 학생이 아직 확인 안 한 공지"로 골라 줍니다.
// 문구는 lib/notice.js에 있습니다.

// 앨범아트가 없는 곡(직접 등록곡 등)을 곡명 첫 글자 타일로 대신할 때 쓰는 색.
// 빈 회색 네모가 줄지어 있으면 어느 카드가 어느 곡인지 눈으로 구분이 안 됩니다.
const TINTS = [
  "oklch(0.62 0.14 145)",
  "oklch(0.62 0.14 85)",
  "oklch(0.62 0.14 250)",
  "oklch(0.62 0.14 25)",
  "oklch(0.62 0.14 310)",
  "oklch(0.62 0.14 190)",
];

// 같은 곡은 어느 화면에서든 같은 색이어야 합니다. 그래서 난수가 아니라 곡명에서 뽑습니다.
function tintFor(text) {
  let h = 0;
  for (const ch of String(text || "")) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return TINTS[h % TINTS.length];
}

function initialOf(title) {
  return String(title || "").trim()[0] || "♪";
}

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

function splitKey(dateKey) {
  const [y, m, d] = String(dateKey).split("-").map(Number);
  return { y, m, d };
}

// "2026-08-25" → "8월 25일"
function monthDay(dateKey) {
  if (!dateKey) return "";
  const { m, d } = splitKey(dateKey);
  if (!m || !d) return dateKey;
  return `${m}월 ${d}일`;
}

// "2026-08-25" → "08.25" (시안의 방송 예정곡 날짜 표기)
function dotDate(dateKey) {
  if (!dateKey) return "";
  const { m, d } = splitKey(dateKey);
  if (!m || !d) return dateKey;
  return `${String(m).padStart(2, "0")}.${String(d).padStart(2, "0")}`;
}

function weekdayOf(dateKey) {
  const { y, m, d } = splitKey(dateKey);
  const date = new Date(y, m - 1, d);
  return Number.isNaN(date.getTime()) ? "" : WEEKDAYS[date.getDay()];
}

// 내 신청 카드의 한 줄 요약. 지금 어느 단계인지가 날짜와 함께 보여야 합니다.
function metaFor(r) {
  if (r.scheduled_date) {
    const when = `${monthDay(r.scheduled_date)} (${weekdayOf(r.scheduled_date)})`;
    return r.status === "played" ? `${when} 방송됨` : `${when} 방송 예정`;
  }
  const created = kstDateKey(r.created_at);
  return created ? `${monthDay(created)} 신청` : "";
}

export default function StudentPage() {
  // 로그인 상태는 서버(httpOnly 쿠키)가 알고 있습니다. 화면은 물어보기만 합니다.
  // 예전에는 학번을 localStorage에 넣고 그대로 신청에 썼는데,
  // 그건 신원 확인이 아니라 그냥 이름표라서 아무나 남의 학번을 쓸 수 있었습니다.
  const [session, setSession] = useState(null); // null = 확인 중, {authenticated, studentId}
  const [authConfig, setAuthConfig] = useState(null);
  const [tab, setTab] = useState("search");
  // 로그인하지 않고 방송 예정곡만 보러 들어온 경우. 시안에는 없는 상태지만,
  // 지금까지 로그인 없이 볼 수 있던 화면을 이번 개편으로 잠가버리지 않기 위해 남겼습니다.
  const [guest, setGuest] = useState(false);
  // 아직 확인하지 않은 공지. null이면 띄울 게 없다는 뜻입니다.
  // 서버 렌더 결과와 어긋나지 않도록 null로 시작해서 로그인 후에 받아옵니다.
  const [notice, setNotice] = useState(null);

  // 세 화면이 같은 숫자를 보여주므로(탭 옆 개수, 헤더 잔여 알약, 레일 카드)
  // 데이터를 탭 안이 아니라 여기서 한 번만 받습니다.
  const [quota, setQuota] = useState(null);
  const [mine, setMine] = useState(null);
  const [mineError, setMineError] = useState(null);
  const [upcoming, setUpcoming] = useState(null);
  const [upcomingError, setUpcomingError] = useState(null);

  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  const flash = useCallback((text, tone = "ok") => {
    clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const refreshSession = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/me", { credentials: "same-origin" });
      const data = await res.json();
      setSession(data);
      return data;
    } catch {
      setSession({ authenticated: false });
      return { authenticated: false };
    }
  }, []);

  // 로그인한 뒤에 물어봅니다. 누가 봤는지 학번으로 세야 "한 사람당 한 번"이 지켜집니다.
  // 로그인 전(둘러보기 포함)에는 서버가 항상 null을 주므로 공지가 뜨지 않습니다.
  useEffect(() => {
    if (session?.authenticated !== true) {
      setNotice(null);
      return;
    }
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/notice", { credentials: "same-origin" });
        const data = await res.json();
        if (alive) setNotice(data.notice || null);
      } catch {
        // 공지를 못 받아온 것 때문에 신청 자체를 막을 이유는 없습니다.
      }
    })();
    return () => {
      alive = false;
    };
  }, [session?.authenticated]);

  async function dismissNotice() {
    // 먼저 닫습니다. 기록이 늦거나 실패해도 화면이 멈춰 있으면 안 됩니다.
    // 기록에 실패하면 다음 접속 때 한 번 더 뜨는데, "꼭 한 번은 본다"는 목적에는 어긋나지 않습니다.
    setNotice(null);
    try {
      await fetch("/api/notice", { method: "POST", credentials: "same-origin" });
    } catch {
      /* 다음 접속 때 다시 뜹니다 */
    }
  }

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/auth/config");
        setAuthConfig(await res.json());
      } catch {
        setAuthConfig({ methods: { email: false }, emailDomain: "ushs.hs.kr" });
      }
    })();
    refreshSession();
  }, [refreshSession]);

  const authed = session?.authenticated === true;

  const loadQuota = useCallback(async () => {
    try {
      // 학번을 붙이지 않습니다. 서버가 쿠키에서 알아냅니다.
      const res = await fetch("/api/requests?scope=quota", { credentials: "same-origin" });
      const data = await res.json();
      if (res.ok) setQuota(data.quota);
    } catch {
      /* 표시용 부가 정보라 조용히 넘어갑니다 */
    }
  }, []);

  const loadMine = useCallback(async () => {
    setMineError(null);
    try {
      // 학번을 쿼리로 넘기지 않습니다. 예전에는 넘겼고, 그래서 아무나
      // 남의 학번을 넣어 신청 내역을 볼 수 있었습니다.
      const res = await fetch("/api/requests?scope=mine", { credentials: "same-origin" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "조회 실패");
      setMine(data.requests || []);
    } catch {
      // 여기서 안 잡으면 화면이 "불러오는 중…"에서 영영 멈춥니다.
      setMineError("신청 현황을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.");
    }
  }, []);

  useEffect(() => {
    if (!authed) {
      setQuota(null);
      setMine(null);
      return;
    }
    loadQuota();
    loadMine();
  }, [authed, loadQuota, loadMine]);

  // 방송 예정곡은 공개 정보라 로그인 여부와 무관하게 받아둡니다.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/requests?scope=upcoming");
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) throw new Error(data.error || "조회 실패");
        setUpcoming(data.requests || []);
      } catch {
        if (!cancelled) setUpcomingError("방송 예정곡을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
    setSession({ authenticated: false });
    setGuest(false);
    setTab("search");
  }

  const domain = authConfig?.emailDomain || "ushs.hs.kr";

  // 로그인 화면(시안의 isLogin). 세션 확인이 끝나기 전에는 아무것도 정하지 않습니다 —
  // 로그인 화면을 먼저 그렸다가 곧바로 앱으로 바뀌면 그게 더 어수선합니다.
  if (session === null) {
    return (
      <div className="st-root">
        <div style={styles.bootWrap}>
          <span className="st-dot" style={{ width: 9, height: 9 }} />
          <span style={styles.bootText}>불러오는 중…</span>
        </div>
      </div>
    );
  }

  if (!authed && !guest) {
    return (
      <div className="st-root">
        <LoginScreen
          config={authConfig}
          onLoggedIn={refreshSession}
          onBrowse={() => {
            setGuest(true);
            setTab("upcoming");
          }}
        />
      </div>
    );
  }

  // 오늘 이미 나간 곡은 목록에는 남기지만 "예정" 개수에는 넣지 않습니다.
  const upcomingCount = upcoming?.filter((r) => r.status !== "played").length ?? 0;
  const navItems = TABS.map((t) => ({
    ...t,
    active: t.key === tab,
    count:
      t.key === "mine"
        ? authed && mine
          ? String(mine.length)
          : ""
        : t.key === "upcoming"
        ? upcomingCount
          ? String(upcomingCount)
          : ""
        : "",
    go: () => {
      pausePreview();
      setTab(t.key);
    },
  }));

  const pageTitle = (TABS.find((t) => t.key === tab) || TABS[0]).label;

  return (
    <div className="st-root">
      {notice && <NoticeModal notice={notice} onConfirm={dismissNotice} />}

      <div className="st-shell">
        <Rail
          navItems={navItems}
          quota={quota}
          authed={authed}
          studentId={session?.studentId}
          domain={domain}
          onLogout={handleLogout}
          onLogin={() => setGuest(false)}
        />

        <div className="st-maincol">
          <header className="st-header">
            <div className="st-headinner">
              <h1 className="st-pagetitle" style={styles.pageTitle}>
                {pageTitle}
              </h1>
              <div className="st-headlogo" style={styles.headLogo}>
                <span className="st-dot" style={{ width: 8, height: 8 }} />
                <span style={styles.logoWord}>on air</span>
              </div>

              <nav className="st-topnav" style={styles.topNav}>
                {navItems.map((n) => (
                  <button
                    key={n.key}
                    onClick={n.go}
                    style={{
                      ...styles.topNavButton,
                      background: n.active ? "var(--st-bg)" : "transparent",
                      color: n.active ? "var(--st-ink)" : "var(--st-mute)",
                      fontWeight: n.active ? 600 : 400,
                    }}
                  >
                    {n.label}
                  </button>
                ))}
              </nav>

              <div style={styles.headRight}>
                {authed ? (
                  <QuotaPill quota={quota} />
                ) : (
                  <button style={styles.headLoginButton} onClick={() => setGuest(false)}>
                    로그인
                  </button>
                )}
                {authed && (
                  <button
                    className="st-headaccount"
                    style={styles.headAccount}
                    onClick={handleLogout}
                  >
                    {session.studentId} · 로그아웃
                  </button>
                )}
              </div>
            </div>
          </header>

          <main className="st-main">
            <div className="st-mainwrap">
              {/* 검색 탭은 다른 탭에 있을 때도 지우지 않고 숨깁니다.
                  지우면 다녀올 때마다 검색어와 결과가 사라집니다. */}
              <div hidden={tab !== "search"}>
                <SearchTab
                  authed={authed}
                  mine={mine}
                  upcoming={upcoming}
                  quota={quota}
                  onQuota={setQuota}
                  onRequested={() => {
                    loadQuota();
                    loadMine();
                  }}
                  flash={flash}
                  onNeedLogin={() => setGuest(false)}
                />
              </div>
              {tab === "mine" && (
                <MineTab
                  authed={authed}
                  quota={quota}
                  requests={mine}
                  error={mineError}
                  onNeedLogin={() => setGuest(false)}
                />
              )}
              {tab === "upcoming" && (
                <UpcomingTab requests={upcoming} error={upcomingError} mine={authed ? mine : null} />
              )}

              <div className="st-mobileaccount" style={styles.mobileAccount}>
                {authed ? (
                  <>
                    <span style={styles.railAccountId}>
                      {session.studentId}@{domain}
                    </span>
                    <button style={styles.mobileAccountButton} onClick={handleLogout}>
                      로그아웃
                    </button>
                  </>
                ) : (
                  <span>로그인하지 않고 둘러보는 중입니다</span>
                )}
              </div>

              <div className="st-footcredit" style={styles.footCredit}>
                <span>ON AIR · USHS</span>
                <span>BUILT BY LAYOUT</span>
              </div>
            </div>
          </main>

          <nav className="st-barnav">
            {navItems.map((n) => (
              <button
                key={n.key}
                onClick={n.go}
                style={{ ...styles.barNavButton, color: n.active ? "var(--st-ink)" : "var(--st-mute)" }}
              >
                <span
                  style={{
                    ...styles.barNavMark,
                    background: n.active ? "var(--st-green)" : "transparent",
                  }}
                />
                <span style={{ fontSize: 12.5, fontWeight: n.active ? 600 : 400 }}>{n.label}</span>
              </button>
            ))}
          </nav>
        </div>
      </div>

      {toast && (
        <div className="st-toastwrap">
          <div
            style={{
              ...styles.toast,
              background: toast.tone === "bad" ? "var(--st-red-deep)" : "var(--st-ink)",
            }}
            role="status"
          >
            {toast.text}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 공지
// ---------------------------------------------------------------------------

// 확인을 누르기 전에는 뒤쪽 화면을 가립니다. 신청 전에 반드시 한 번 읽게 하려는 공지라
// 바깥을 눌러서 닫는 동작은 일부러 넣지 않았습니다.
function NoticeModal({ notice, onConfirm }) {
  return (
    <div style={styles.noticeOverlay} role="dialog" aria-modal="true" aria-label="공지">
      <div style={styles.noticeCard}>
        <div style={styles.noticeBadge}>공지</div>
        <p style={styles.noticeBody}>{notice.body}</p>
        {notice.sign && <p style={styles.noticeSign}>{notice.sign}</p>}
        <button style={styles.noticeButton} onClick={onConfirm} autoFocus>
          확인
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 로그인
// ---------------------------------------------------------------------------

// 두 가지 모드가 있고, 서버가 어느 쪽인지 알려줍니다(/api/auth/config).
//   "claim" — 메일 앞자리만 입력하면 바로 시작. 본인 확인은 하지 않습니다.
//   "email" — 학교 메일로 받은 6자리 코드까지 맞아야 로그인. (MAIL_FROM 설정 시 자동 전환)
//
// 어느 모드든 **학번은 서버가 서명한 쿠키에만 담깁니다.** 조회 API가 학번을
// 파라미터로 받지 않기 때문에, 주소창 숫자를 바꿔 남의 신청 내역을 긁는 건 불가능합니다.
function LoginScreen({ config, onLoggedIn, onBrowse }) {
  const [studentId, setStudentId] = useState("");
  const [code, setCode] = useState("");
  const [stage, setStage] = useState("id"); // "id" | "code"
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  const mode = config?.methods?.mode || "claim";
  const domain = config?.emailDomain || "ushs.hs.kr";

  function normalized() {
    return studentId.trim().toLowerCase();
  }

  async function post(url, body) {
    const res = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "요청에 실패했습니다.");
    return data;
  }

  // 앞자리만 입력하는 모드: 확인을 누르면 곧바로 세션이 생깁니다.
  async function claimId() {
    const id = normalized();
    if (!STUDENT_ID_PATTERN.test(id)) {
      setError("학교 메일 앞부분을 입력해 주세요. (영문/숫자 2~30자, 예: 23105)");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await post("/api/auth/claim", { studentId: id });
      await onLoggedIn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function requestCode() {
    const id = normalized();
    if (!STUDENT_ID_PATTERN.test(id)) {
      setError("학교 메일 앞부분을 입력해 주세요. (영문/숫자 2~30자, 예: 23105)");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await post("/api/auth/request-code", { studentId: id });
      setStage("code");
      setNotice(`${id}@${domain} 으로 6자리 코드를 보냈습니다. 10분 안에 입력해 주세요.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitCode() {
    setBusy(true);
    setError(null);
    try {
      await post("/api/auth/verify-code", { studentId: normalized(), code: code.trim() });
      await onLoggedIn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const onIdEnter = mode === "email" ? requestCode : claimId;

  return (
    <div style={styles.loginPage}>
      <div style={styles.loginCard}>
        <div style={styles.loginLogo}>
          <span className="st-dot" style={{ width: 9, height: 9 }} />
          <span style={styles.loginLogoWord}>on air</span>
        </div>

        <h1 style={styles.loginTitle}>
          여러분의 아침을 담당하는
          <br />
          기상곡을 신청하세요!
        </h1>

        {stage === "id" ? (
          <>
            <label htmlFor="st-sid" style={styles.fieldLabel}>
              학번
            </label>
            <div className="st-field" style={styles.sidField}>
              <input
                id="st-sid"
                value={studentId}
                onChange={(e) => setStudentId(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !busy && onIdEnter()}
                maxLength={MAX_STUDENT_ID_LENGTH}
                autoComplete="username"
                placeholder="23105"
                style={styles.sidInput}
              />
              <span style={styles.sidSuffix}>@{domain}</span>
            </div>
            <div style={styles.fieldMessage} role="alert">{error || ""}</div>
            <button style={styles.primaryButton} disabled={busy} onClick={onIdEnter}>
              {busy ? "확인 중…" : mode === "email" ? "코드 받기" : "로그인"}
            </button>
          </>
        ) : (
          <>
            <label htmlFor="st-code" style={styles.fieldLabel}>
              메일로 받은 6자리
            </label>
            <div className="st-field" style={styles.sidField}>
              <input
                id="st-code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ""))}
                onKeyDown={(e) => e.key === "Enter" && !busy && code.length === 6 && submitCode()}
                maxLength={6}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                style={{ ...styles.sidInput, letterSpacing: "0.34em", textAlign: "center" }}
              />
            </div>
            <div style={styles.fieldMessage} role="alert">{error || ""}</div>
            <button
              style={styles.primaryButton}
              disabled={busy || code.length !== 6}
              onClick={submitCode}
            >
              {busy ? "확인 중…" : "로그인"}
            </button>
            <button
              style={styles.quietLink}
              onClick={() => {
                setStage("id");
                setCode("");
                setNotice(null);
                setError(null);
              }}
            >
              학번 다시 입력
            </button>
          </>
        )}

        {notice && <p style={styles.loginNotice}>{notice}</p>}

        <p style={styles.loginHint}>
          검토 결과가 학교 메일로 가니 반드시 <b>본인 메일 앞자리</b>를 입력해 주세요.
        </p>

        <button style={styles.quietLink} onClick={onBrowse}>
          로그인 없이 방송 예정곡 보기
        </button>
      </div>

      <div style={styles.builtBy}>BUILT BY LAYOUT</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 셸 조각
// ---------------------------------------------------------------------------

function Rail({ navItems, quota, authed, studentId, domain, onLogout, onLogin }) {
  return (
    <aside className="st-rail">
      <div style={styles.railLogo}>
        <span className="st-dot" style={{ width: 8, height: 8 }} />
        <span style={styles.railLogoWord}>on air</span>
      </div>

      <nav style={styles.railNav}>
        {navItems.map((n) => (
          <button
            key={n.key}
            onClick={n.go}
            style={{
              ...styles.railNavButton,
              background: n.active ? "var(--st-bg)" : "transparent",
              color: n.active ? "var(--st-ink)" : "var(--st-mute)",
              fontWeight: n.active ? 600 : 400,
            }}
          >
            <span>{n.label}</span>
            <span
              style={{
                ...styles.railNavCount,
                color: n.active ? "var(--st-dim-2)" : "var(--st-faint-2)",
              }}
            >
              {n.count}
            </span>
          </button>
        ))}
      </nav>

      <div style={styles.railFoot}>
        {authed && quota && (
          <div style={styles.railQuotaCard}>
            <div style={styles.microLabel}>이번 주 남은 신청</div>
            <div style={styles.railQuotaRow}>
              <span
                style={{
                  ...styles.railQuotaValue,
                  color: quota.remaining === 0 ? "var(--st-red)" : "var(--st-ink)",
                }}
              >
                {quota.remaining}
              </span>
              <span style={styles.railQuotaUnit}>/ {quota.limit}곡</span>
            </div>
            <QuotaPips quota={quota} height={4} radius={2} />
          </div>
        )}

        <div style={styles.railAccount}>
          {authed ? (
            <>
              <span style={styles.railAccountId}>
                {studentId}@{domain}
              </span>
              <button style={styles.railAccountButton} onClick={onLogout}>
                로그아웃
              </button>
            </>
          ) : (
            <button style={styles.railAccountButton} onClick={onLogin}>
              로그인하고 신청하기 →
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}

// 남은 신청 수를 점으로. 숫자만 있으면 "3곡 중 몇 곡"인지 한눈에 안 들어옵니다.
function QuotaPips({ quota, height = 6, radius = 3 }) {
  if (!quota) return null;
  const used = Math.max(0, quota.limit - quota.remaining);
  return (
    <div style={{ display: "flex", gap: 4 }}>
      {Array.from({ length: quota.limit }, (_, i) => (
        <span
          key={i}
          style={{
            flex: 1,
            height,
            borderRadius: radius,
            background: i < used ? "var(--st-line-3)" : "var(--st-green)",
          }}
        />
      ))}
    </div>
  );
}

function QuotaPill({ quota }) {
  if (!quota) return null;
  const used = Math.max(0, quota.limit - quota.remaining);
  return (
    <div style={styles.quotaPill}>
      <span style={{ display: "flex", gap: 3 }}>
        {Array.from({ length: quota.limit }, (_, i) => (
          <span
            key={i}
            style={{
              width: 6,
              height: 6,
              borderRadius: "50%",
              background: i < used ? "var(--st-line-3)" : "var(--st-green)",
            }}
          />
        ))}
      </span>
      <span style={styles.quotaPillText}>
        {quota.remaining}/{quota.limit} 남음
      </span>
    </div>
  );
}

// 앨범아트. 이미지가 없으면 곡명 첫 글자를 얹은 색 타일로 대신합니다.
function Art({ src, title, size = "st-art" }) {
  if (src) return <img src={src} alt="" className={size} />;
  return (
    <div className={size} style={{ background: tintFor(title) }} aria-hidden="true">
      {initialOf(title)}
    </div>
  );
}

function SignInPrompt({ what, onNeedLogin }) {
  return (
    <div style={styles.emptyCard}>
      <p style={styles.emptyTitle}>로그인이 필요합니다</p>
      <p style={styles.emptyText}>학교 메일 앞자리로 로그인하면 {what}</p>
      <button style={{ ...styles.outlineButton, marginTop: 14 }} onClick={onNeedLogin}>
        로그인하기
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 곡 신청
// ---------------------------------------------------------------------------

function SearchTab({ authed, mine, upcoming, quota, onQuota, onRequested, flash, onNeedLogin }) {
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState(null);
  const [applyingId, setApplyingId] = useState(null);
  const [manualOpen, setManualOpen] = useState(false);
  // 이미 신청한 곡은 버튼을 "신청됨"으로 바꿔 잠급니다.
  // 안 그러면 다시 눌렀을 때 서버가 409로 막으면서 "이미 신청한 곡입니다" 에러만 뜨는데,
  // 학생 입장에서는 방금 성공했는데 왜 에러가 나는지 알기 어렵습니다.
  const [appliedIds, setAppliedIds] = useState(() => new Set());
  // 서버는 최대 40곡까지 내려주지만 처음부터 다 펼치면 스크롤이 너무 길어집니다.
  // 10개만 보여주고, 찾는 곡이 없으면 "더보기"로 넓혀가게 합니다.
  // (더보기는 이미 받아온 결과를 펼치는 것뿐이라 API를 다시 호출하지 않습니다.)
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  // 타이핑 중에는 여러 검색이 동시에 떠 있을 수 있고, 먼저 보낸 요청이 나중에 도착하면
  // 최신 검색 결과를 옛날 결과가 덮어씁니다. 가장 마지막 요청의 결과만 반영하려고 순번을 둡니다.
  const searchSeq = useRef(0);
  const debounceRef = useRef(null);

  const runSearch = useCallback(async (q, force = false) => {
    // 2글자 미만은 자동 검색(타이핑 중)에서는 건너뛰지만,
    // force=true(검색 버튼을 직접 눌렀을 때)는 1글자여도 그대로 검색합니다.
    if (q.trim().length < 1 || (!force && q.trim().length < 2)) {
      if (!q.trim()) {
        searchSeq.current += 1; // 진행 중이던 검색 결과가 뒤늦게 들어오지 않도록 무효화
        setResults([]);
        setSubmittedQuery("");
        setVisibleCount(PAGE_SIZE);
        setLoading(false);
      }
      return;
    }
    const seq = ++searchSeq.current;
    setLoading(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (seq !== searchSeq.current) return; // 이미 더 최신 검색이 시작됨
      setResults(data.tracks || []);
      setSubmittedQuery(q.trim());
      setVisibleCount(PAGE_SIZE); // 새 검색이면 다시 처음 10개부터
      if (data.notice) setNotice(data.notice);
    } catch {
      if (seq !== searchSeq.current) return;
      setNotice("검색 중 문제가 발생했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      if (seq === searchSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    debounceRef.current = setTimeout(() => runSearch(query), 400);
    return () => clearTimeout(debounceRef.current);
  }, [query, runSearch]);

  // 로그인 상태가 바뀌면 "신청됨" 표시를 초기화합니다.
  useEffect(() => {
    setAppliedIds(new Set());
  }, [authed]);

  // 검색 버튼/엔터로 바로 검색할 때는 대기 중이던 자동 검색 타이머를 먼저 취소합니다.
  // 안 그러면 400ms 뒤에 똑같은 검색이 한 번 더 나가서 API 호출을 두 배로 씁니다.
  function searchNow() {
    clearTimeout(debounceRef.current);
    runSearch(query, true);
  }

  function clearQuery() {
    clearTimeout(debounceRef.current);
    searchSeq.current += 1;
    setQuery("");
    setSubmittedQuery("");
    setResults([]);
    setNotice(null);
    setVisibleCount(PAGE_SIZE);
    setLoading(false);
  }

  async function submitRequest(payload, applyKey) {
    if (!authed) {
      flash("먼저 로그인해 주세요.", "bad");
      onNeedLogin();
      return false;
    }
    setApplyingId(applyKey);
    try {
      const res = await fetch("/api/requests", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        // studentId는 보내지 않습니다. 서버가 쿠키에서 확인합니다.
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (res.status === 401) {
        flash("로그인이 만료되었습니다. 다시 로그인해 주세요.", "bad");
        onNeedLogin();
        return false;
      }
      if (data.quota) onQuota(data.quota); // 한도 초과 응답에도 최신 값이 들어옵니다
      if (!res.ok) {
        flash(data.error || "신청에 실패했습니다.", "bad");
        return false;
      }
      flash(`‘${payload.title}’ 신청 완료 · 결과는 학교 메일로 갑니다`);
      onRequested();
      return true;
    } catch {
      flash("신청 중 문제가 발생했습니다.", "bad");
      return false;
    } finally {
      setApplyingId(null);
    }
  }

  async function applySong(track) {
    const ok = await submitRequest(
      {
        itunesTrackId: track.itunesTrackId,
        title: track.title,
        artist: track.artist,
        albumImageUrl: track.albumImageUrl,
        previewUrl: track.previewUrl,
        explicit: track.explicit,
        isManual: false,
        // 검색 결과에 함께 내려온 서명. 이게 있어야만 서버가 신청을 받습니다.
        // (곡명이나 19금 여부를 중간에 바꿔치기하는 걸 막습니다.)
        trackToken: track.trackToken,
      },
      track.itunesTrackId
    );
    if (ok) setAppliedIds((prev) => new Set(prev).add(track.itunesTrackId));
  }

  // 예전에 신청해서 아직 처리 중인 곡도 "신청됨"으로 보여줍니다.
  const openIds = new Set(
    (mine || [])
      .filter((r) => ["pending", "approved", "scheduled"].includes(r.status))
      .map((r) => r.itunes_track_id)
  );

  const outOfQuota = quota ? quota.remaining <= 0 : false;
  const searched = submittedQuery.length > 0;
  const visible = results.slice(0, visibleCount);

  return (
    <section>
      <div style={styles.searchRow}>
        <div className="st-field" style={styles.searchField}>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && searchNow()}
            maxLength={MAX_QUERY_LENGTH}
            placeholder="곡 제목이나 아티스트를 검색하세요"
            aria-label="곡 검색"
            style={styles.searchInput}
          />
          {query.length > 0 && (
            <button style={styles.searchClear} onClick={clearQuery} aria-label="검색어 지우기">
              ✕
            </button>
          )}
        </div>
        <button style={styles.searchButton} onClick={searchNow} disabled={!query.trim()}>
          검색
        </button>
      </div>

      <div style={styles.resultBar}>
        <span style={styles.microLabel}>
          {loading
            ? "검색 중…"
            : searched
            ? `검색 결과 ${results.length}곡`
            : "가수명과 곡 제목을 함께 쓰면 더 잘 찾아집니다"}
        </span>
        {outOfQuota && <span style={styles.outNote}>이번 주 신청을 모두 사용했습니다</span>}
      </div>

      {notice && <div style={styles.noticeLine}>{notice}</div>}

      {manualOpen && (
        <ManualForm
          busy={applyingId === "manual"}
          onClose={() => setManualOpen(false)}
          onSubmit={async (title, artist) => {
            const ok = await submitRequest({ title, artist, isManual: true, explicit: false }, "manual");
            if (ok) setManualOpen(false);
            return ok;
          }}
        />
      )}

      {visible.length > 0 && (
        <div className="st-results">
          {visible.map((track) => {
            const applying = applyingId === track.itunesTrackId;
            const applied = appliedIds.has(track.itunesTrackId) || openIds.has(track.itunesTrackId);
            const off = applied || outOfQuota || applying;
            return (
              <div
                key={track.itunesTrackId}
                className="st-result-card st-card-hover"
                style={styles.resultCard}
              >
                <Art src={track.albumImageUrl} title={track.title} size="st-art" />

                <div style={styles.resultBody}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
                    <span style={styles.resultTitleRow}>
                      <span style={styles.resultTitle}>{track.title}</span>
                      {track.explicit && <span style={styles.explicitBadge}>19</span>}
                    </span>
                    <span style={styles.resultArtist}>{track.artist}</span>
                  </div>

                  {track.explicit ? (
                    <span style={styles.previewNote}>19금 표시 곡 · 미리듣기 없음</span>
                  ) : track.previewUrl ? (
                    <AudioPreview src={track.previewUrl} />
                  ) : (
                    <span style={styles.previewNote}>미리듣기 없음</span>
                  )}
                </div>

                <button
                  onClick={() => applySong(track)}
                  disabled={off}
                  style={{
                    ...styles.applyButton,
                    background: off ? "#f2f4f7" : "var(--st-green)",
                    color: off ? "var(--st-faint)" : "#fff",
                    border: off ? "1px solid var(--st-rule)" : "0",
                    cursor: off ? "default" : "pointer",
                  }}
                >
                  {applied ? "신청됨" : applying ? "신청 중…" : outOfQuota ? "마감" : "신청"}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* 찾는 곡이 위쪽에 없을 때 더 펼쳐볼 수 있게. 이미 받아온 결과라 재검색은 없습니다. */}
      {results.length > visibleCount && (
        <button style={styles.moreButton} onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}>
          더보기 <span style={styles.moreCount}>({results.length - visibleCount}곡 더 있음)</span>
        </button>
      )}

      {/* 안내 문구(레이트리밋/장애)가 이미 떠 있으면 "결과 없음"까지 겹쳐 보여주지 않습니다. */}
      {!loading && searched && results.length === 0 && !notice && (
        <div style={styles.emptyCard}>
          <p style={styles.emptyTitle}>‘{submittedQuery}’ 검색 결과가 없습니다</p>
          <p style={styles.emptyText}>가수 이름으로 다시 찾거나, 아래에서 직접 등록해 주세요.</p>
        </div>
      )}

      {!loading && !searched && (
        <NextBroadcast requests={upcoming} />
      )}

      {/* 직접 등록 진입점. 시안 1a 확정안대로 검색 상단이 아니라 결과 맨 아래에 둡니다. */}
      {!manualOpen && (
        <div style={styles.manualCta}>
          <div style={{ minWidth: 0 }}>
            <div style={styles.manualCtaTitle}>찾는 곡이 없나요?</div>
            <div style={styles.manualCtaText}>
              곡 제목과 가수만 남기면 방송부가 직접 확인합니다.
            </div>
          </div>
          <button style={styles.outlineButton} onClick={() => setManualOpen(true)}>
            직접 등록해 신청
          </button>
        </div>
      )}
    </section>
  );
}

function ManualForm({ onSubmit, onClose, busy }) {
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [error, setError] = useState("");

  function submit() {
    if (!title.trim() || !artist.trim()) {
      setError("곡 제목과 가수는 반드시 입력해 주세요.");
      return;
    }
    setError("");
    onSubmit(title.trim(), artist.trim());
  }

  return (
    <div style={styles.manualCard}>
      <div style={styles.manualHead}>
        <h3 style={styles.manualTitle}>검색에 없는 곡 직접 등록</h3>
        <button style={styles.manualClose} onClick={onClose} aria-label="닫기">
          ✕
        </button>
      </div>
      <p style={styles.manualLead}>
        국내 힙합이나 최신 곡은 검색에 안 잡히는 경우가 있습니다. 방송부가 직접 확인한 뒤 처리합니다.
      </p>

      <div className="st-manual-grid" style={{ marginBottom: 16 }}>
        <label style={styles.manualLabel}>
          <span style={styles.microLabel}>곡 제목</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={MAX_SONG_TEXT_LENGTH}
            placeholder="예: 곡예사"
            className="st-input"
            style={styles.manualInput}
          />
        </label>
        <label style={styles.manualLabel}>
          <span style={styles.microLabel}>가수</span>
          <input
            value={artist}
            onChange={(e) => setArtist(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !busy && submit()}
            maxLength={MAX_SONG_TEXT_LENGTH}
            placeholder="예: 아티스트명"
            className="st-input"
            style={styles.manualInput}
          />
        </label>
      </div>

      <div style={styles.manualFoot}>
        <button style={styles.primaryButtonInline} disabled={busy} onClick={submit}>
          {busy ? "신청 중…" : "이 곡으로 신청"}
        </button>
        <span style={{ ...styles.manualCtaText, color: error ? "var(--st-red)" : "var(--st-mute)" }}>
          {error || "방송부 검토 후 결과가 ‘내 신청 현황’에 표시됩니다."}
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 내 신청 현황
// ---------------------------------------------------------------------------

function MineTab({ authed, quota, requests, error, onNeedLogin }) {
  if (!authed) {
    return <SignInPrompt what="내가 신청한 곡과 검토 결과를 볼 수 있어요." onNeedLogin={onNeedLogin} />;
  }
  if (error) {
    return <div style={{ ...styles.emptyCard, borderColor: "var(--st-red)" }}>{error}</div>;
  }

  const week = kstWeekDays();

  return (
    <>
      {quota && (
        <div style={styles.quotaCard}>
          <div>
            <div style={styles.microLabel}>
              이번 주 남은 신청 · {monthDay(week.first)} – {monthDay(week.last)}
            </div>
            <div style={styles.quotaValueRow}>
              <span
                style={{
                  ...styles.quotaValue,
                  color: quota.remaining === 0 ? "var(--st-red)" : "var(--st-ink)",
                }}
              >
                {quota.remaining}
              </span>
              <span style={styles.quotaUnit}>/ {quota.limit}곡</span>
            </div>
          </div>
          <div style={styles.quotaPipsWrap}>
            <div style={{ marginBottom: 8 }}>
              <QuotaPips quota={quota} />
            </div>
            <div style={styles.quotaNote}>
              {quota.remaining === 0 ? "다음 주 월요일 0시에 다시 열립니다" : "월요일 0시에 초기화"}
            </div>
          </div>
        </div>
      )}

      {requests === null ? (
        <p style={styles.hint}>불러오는 중…</p>
      ) : requests.length === 0 ? (
        <div style={styles.emptyCard}>
          <p style={styles.emptyTitle}>아직 신청한 곡이 없습니다</p>
          <p style={styles.emptyText}>‘곡 신청’에서 마음에 드는 곡을 골라 보세요.</p>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {requests.map((r) => {
            const chip = statusChip(r.status);
            return (
              <div key={r.id} className="st-card-hover" style={styles.mineCard}>
                <Art src={r.album_image_url} title={r.title} size="st-art-md" />
                <div style={styles.mineBody}>
                  <div style={styles.mineTopRow}>
                    <div style={{ minWidth: 0 }}>
                      <div style={styles.mineTitle}>{r.title}</div>
                      <div style={styles.mineArtist}>{r.artist}</div>
                    </div>
                    <span style={{ ...styles.chip, background: chip.bg, color: chip.fg }}>
                      {chip.label}
                    </span>
                  </div>
                  <div style={styles.mineMeta}>{metaFor(r)}</div>
                  {r.status === "rejected" && r.reject_reason && (
                    <div style={styles.rejectReason}>{r.reject_reason}</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 방송 예정곡
// ---------------------------------------------------------------------------

// 날짜가 잡힌 곡을 날짜별로. 지난 날짜(완료 처리가 밀린 곡)는 이미 나간 방송이라 뺍니다.
function broadcastDays(requests) {
  const todayKey = kstDateKey();
  const byDate = new Map();
  for (const r of requests || []) {
    if (!r.scheduledDate || r.scheduledDate < todayKey) continue;
    if (!byDate.has(r.scheduledDate)) byDate.set(r.scheduledDate, []);
    byDate.get(r.scheduledDate).push(r);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, songs]) => ({ date, songs }));
}

// 검색 전 첫 화면. 오늘 방송이 있으면 오늘, 없으면 가장 가까운 방송일을 보여줍니다.
function NextBroadcast({ requests }) {
  const next = broadcastDays(requests)[0];
  if (!next) {
    return (
      <div style={styles.emptyCard}>
        <p style={styles.emptyTitle}>어떤 곡으로 아침을 열까요?</p>
        <p style={styles.emptyText}>듣고 싶은 노래를 검색해 신청해 보세요.</p>
      </div>
    );
  }
  const isToday = next.date === kstDateKey();
  return (
    <section style={styles.nextCard}>
      <div style={styles.nextHead}>
        <h2 style={styles.nextTitle}>{isToday ? "오늘의 기상곡" : "다음 기상곡"}</h2>
        <span style={styles.nextDate}>
          {monthDay(next.date)} {weekdayOf(next.date)}요일
        </span>
      </div>
      <div style={styles.nextSongs}>
        {next.songs.map((s) => (
          <div key={s.id} style={styles.nextSong}>
            <Art src={s.albumImageUrl} title={s.title} size="st-art" />
            <div style={{ minWidth: 0 }}>
              <div style={styles.nextSongTitle}>{s.title}</div>
              <div style={styles.scheduleArtist}>{s.artist}</div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// 한 번에 다 펼치면 휴대폰에서 화면 열 개 길이가 됩니다. 이 만큼만 먼저 보여줍니다.
const FIRST_DAYS = 5;

function UpcomingTab({ requests, error, mine }) {
  const [showAll, setShowAll] = useState(false);
  const [showUndated, setShowUndated] = useState(false);
  if (error) {
    return <div style={{ ...styles.emptyCard, borderColor: "var(--st-red)" }}>{error}</div>;
  }
  if (requests === null) return <p style={styles.hint}>불러오는 중…</p>;
  if (requests.length === 0) {
    return (
      <div style={styles.emptyCard}>
        <p style={styles.emptyTitle}>예정된 기상곡이 아직 없습니다</p>
        <p style={styles.emptyText}>방송부가 곡을 배정하면 여기에 날짜별로 올라옵니다.</p>
      </div>
    );
  }

  // 내가 신청한 곡 표시("MY PICK"). 예정곡 API는 개인 식별 정보를 담지 않으므로
  // 곡 키(제목+아티스트 정규화)로 내 신청 목록과 맞춰봅니다 — 방송부 화면과 같은 기준입니다.
  const myKeys = new Set((mine || []).map((r) => songKey(r.title, r.artist)));
  const todayKey = kstDateKey();

  // 아직 날짜가 안 잡힌 승인곡(approved)은 맨 뒤에 따로 모읍니다.
  const undated = requests.filter((r) => !r.scheduledDate);
  const days = broadcastDays(requests);
  const shownDays = showAll ? days : days.slice(0, FIRST_DAYS);

  const renderSong = (s) => (
    <div key={s.id} className="st-card-hover" style={styles.scheduleCard}>
      <Art src={s.albumImageUrl} title={s.title} size="st-art-sm" />
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={styles.scheduleTitle}>{s.title}</div>
        <div style={styles.scheduleArtist}>{s.artist}</div>
      </div>
      {myKeys.has(songKey(s.title, s.artist)) && <span style={styles.myPick}>MY PICK</span>}
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      {shownDays.map(({ date, songs }) => {
        const isToday = date === todayKey;
        return (
          <section key={date}>
            <div style={styles.dayHead}>
              <span
                style={{
                  ...styles.dayDate,
                  color: isToday ? "var(--st-green-deep)" : "var(--st-dim)",
                }}
              >
                {dotDate(date)}
              </span>
              <span style={styles.dayName}>{weekdayOf(date)}요일</span>
              {isToday && (
                <span style={styles.onAirTag}>
                  <span className="st-dot" style={{ width: 5, height: 5 }} />
                  ON AIR
                </span>
              )}
              <span style={styles.dayRule} />
              <span style={styles.dayCount}>{songs.length}곡</span>
            </div>
            <div className="st-schedule-grid">
              {songs.map(renderSong)}
            </div>
          </section>
        );
      })}

      {days.length > shownDays.length && (
        <button style={{ ...styles.moreButton, marginTop: 0 }} onClick={() => setShowAll(true)}>
          이후 {days.length - shownDays.length}일 더 보기
        </button>
      )}

      {undated.length > 0 && (
        <section>
          <div style={styles.dayHead}>
            <span style={{ ...styles.dayDate, color: "var(--st-dim)" }}>날짜 미정</span>
            <span style={styles.dayName}>승인됨 · 배정 대기</span>
            <span style={styles.dayRule} />
            <span style={styles.dayCount}>{undated.length}곡</span>
          </div>
          {showUndated ? (
            <div className="st-schedule-grid">{undated.map(renderSong)}</div>
          ) : (
            <button
              style={{ ...styles.moreButton, marginTop: 0 }}
              onClick={() => setShowUndated(true)}
            >
              {undated.length}곡 보기
            </button>
          )}
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 스타일
// ---------------------------------------------------------------------------
//
// 색·서체는 전부 globals.css의 .st-root 토큰을 참조합니다.
// 여기에 원시 색상값을 직접 쓰면 테마를 손볼 때 두 군데를 고쳐야 합니다.

const styles = {
  bootWrap: {
    flex: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
  },
  bootText: {
    fontFamily: "var(--st-mono)",
    fontSize: 12,
    letterSpacing: "0.08em",
    color: "var(--st-mute)",
  },

  // ---------- 로그인 ----------
  loginPage: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    alignItems: "center",
    padding: "32px 20px",
  },
  loginCard: {
    width: "100%",
    maxWidth: 380,
  },
  loginLogo: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    marginBottom: 28,
  },
  loginLogoWord: {
    fontFamily: "var(--st-serif)",
    fontStyle: "italic",
    fontSize: 32,
    lineHeight: 1,
    letterSpacing: "-0.01em",
  },
  loginTitle: {
    margin: "0 0 28px",
    fontFamily: "var(--st-serif)",
    fontWeight: 400,
    fontSize: 29,
    lineHeight: 1.4,
    letterSpacing: "-0.01em",
    wordBreak: "keep-all",
  },
  fieldLabel: {
    display: "block",
    fontFamily: "var(--st-mono)",
    fontSize: 11,
    letterSpacing: "0.09em",
    color: "var(--st-dim-2)",
    marginBottom: 8,
  },
  sidField: {
    display: "flex",
    alignItems: "center",
    background: "var(--st-surface)",
    border: "1px solid var(--st-line-2)",
    borderRadius: 12,
    padding: "0 14px 0 0",
  },
  sidInput: {
    flex: 1,
    minWidth: 0,
    border: 0,
    outline: "none",
    background: "transparent",
    padding: "15px 14px",
    fontFamily: "var(--st-mono)",
    fontSize: 19,
    letterSpacing: "0.06em",
  },
  sidSuffix: {
    fontFamily: "var(--st-mono)",
    fontSize: 14,
    color: "var(--st-mute-2)",
    whiteSpace: "nowrap",
  },
  // 에러가 나타났다 사라질 때 버튼이 위아래로 튀지 않도록 자리를 미리 잡아둡니다.
  fieldMessage: {
    minHeight: 20,
    padding: "6px 2px 0",
    fontSize: 12,
    color: "var(--st-red)",
    lineHeight: 1.5,
  },
  primaryButton: {
    width: "100%",
    marginTop: 6,
    border: 0,
    borderRadius: 12,
    background: "var(--st-green)",
    color: "#fff",
    padding: 15,
    fontSize: 15,
    fontWeight: 600,
    cursor: "pointer",
    minHeight: 48,
  },
  quietLink: {
    display: "block",
    width: "100%",
    marginTop: 12,
    border: 0,
    background: "transparent",
    color: "var(--st-mute)",
    fontSize: 12.5,
    cursor: "pointer",
    padding: 6,
  },
  loginNotice: {
    margin: "14px 0 0",
    fontSize: 12.5,
    lineHeight: 1.6,
    color: "var(--st-green-deep)",
  },
  loginHint: {
    margin: "18px 0 0",
    fontSize: 12.5,
    lineHeight: 1.65,
    color: "var(--st-mute)",
    wordBreak: "keep-all",
  },
  builtBy: {
    marginTop: 44,
    fontFamily: "var(--st-mono)",
    fontSize: 10.5,
    letterSpacing: "0.14em",
    color: "var(--st-faint)",
  },

  // ---------- 셸 ----------
  headLogo: {
    alignItems: "center",
    gap: 7,
  },
  logoWord: {
    fontFamily: "var(--st-serif)",
    fontStyle: "italic",
    fontSize: 23,
    lineHeight: 1,
  },
  pageTitle: {
    margin: 0,
    fontFamily: "var(--st-serif)",
    fontWeight: 400,
    fontSize: 23,
    letterSpacing: "0.005em",
  },
  topNav: {
    gap: 4,
  },
  topNavButton: {
    border: 0,
    cursor: "pointer",
    borderRadius: 9,
    padding: "9px 14px",
    minHeight: 40,
    fontSize: 14.5,
  },
  headRight: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    flexShrink: 0,
  },
  headLoginButton: {
    border: 0,
    borderRadius: 999,
    background: "var(--st-green)",
    color: "#fff",
    padding: "8px 16px",
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    minHeight: 36,
  },
  headAccount: {
    alignItems: "center",
    border: "1px solid var(--st-line)",
    background: "transparent",
    cursor: "pointer",
    borderRadius: 999,
    fontFamily: "var(--st-mono)",
    fontSize: 11.5,
    color: "var(--st-dim-2)",
    padding: "7px 12px",
    minHeight: 34,
  },
  quotaPill: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    border: "1px solid var(--st-line)",
    borderRadius: 999,
    padding: "6px 12px 6px 10px",
    flexShrink: 0,
  },
  quotaPillText: {
    fontFamily: "var(--st-mono)",
    fontSize: 11.5,
    color: "var(--st-dim)",
    whiteSpace: "nowrap",
  },
  barNavButton: {
    flex: 1,
    border: 0,
    background: "transparent",
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 4,
    padding: "8px 4px",
    minHeight: 52,
  },
  barNavMark: {
    width: 16,
    height: 2,
    borderRadius: 1,
  },
  footCredit: {
    marginTop: 36,
    paddingTop: 16,
    borderTop: "1px solid var(--st-line)",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    fontFamily: "var(--st-mono)",
    fontSize: 10.5,
    letterSpacing: "0.12em",
    color: "var(--st-faint)",
  },

  mobileAccount: {
    marginTop: 28,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    fontSize: 12.5,
    color: "var(--st-mute)",
  },
  mobileAccountButton: {
    flexShrink: 0,
    border: "1px solid var(--st-line-3)",
    background: "var(--st-surface)",
    borderRadius: 999,
    padding: "0 16px",
    minHeight: 40,
    fontSize: 13,
    cursor: "pointer",
  },

  // ---------- 레일 ----------
  railLogo: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    padding: "0 6px 26px",
  },
  railLogoWord: {
    fontFamily: "var(--st-serif)",
    fontStyle: "italic",
    fontSize: 26,
    lineHeight: 1,
  },
  railNav: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
  },
  railNavButton: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    textAlign: "left",
    border: 0,
    cursor: "pointer",
    borderRadius: 10,
    padding: 12,
    minHeight: 44,
    fontSize: 14.5,
  },
  railNavCount: {
    fontFamily: "var(--st-mono)",
    fontSize: 11,
  },
  railFoot: {
    marginTop: "auto",
    display: "flex",
    flexDirection: "column",
    gap: 14,
    paddingTop: 20,
  },
  railQuotaCard: {
    border: "1px solid var(--st-line)",
    borderRadius: 12,
    padding: 14,
  },
  railQuotaRow: {
    display: "flex",
    alignItems: "baseline",
    gap: 5,
    margin: "8px 0 10px",
  },
  railQuotaValue: {
    fontFamily: "var(--st-serif)",
    fontSize: 30,
    lineHeight: 1,
  },
  railQuotaUnit: {
    fontSize: 13,
    color: "var(--st-mute)",
  },
  railAccount: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    padding: "0 4px",
    minWidth: 0,
  },
  railAccountId: {
    fontFamily: "var(--st-mono)",
    fontSize: 11.5,
    color: "var(--st-dim-2)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  railAccountButton: {
    flexShrink: 0,
    border: 0,
    background: "transparent",
    cursor: "pointer",
    fontSize: 12,
    color: "var(--st-mute-2)",
    padding: 4,
  },

  // ---------- 검색 ----------
  searchRow: {
    display: "flex",
    gap: 10,
    alignItems: "stretch",
    marginBottom: 10,
  },
  searchField: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: 10,
    background: "var(--st-surface)",
    border: "1px solid var(--st-line-2)",
    borderRadius: 12,
    padding: "0 14px",
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    border: 0,
    outline: "none",
    background: "transparent",
    padding: "14px 0",
    fontSize: 15,
  },
  searchClear: {
    border: 0,
    background: "transparent",
    cursor: "pointer",
    color: "var(--st-faint)",
    fontSize: 15,
    padding: "4px 2px",
    flexShrink: 0,
  },
  searchButton: {
    flex: "none",
    border: 0,
    borderRadius: 12,
    background: "var(--st-ink)",
    color: "#fff",
    padding: "0 20px",
    fontSize: 14.5,
    fontWeight: 500,
    cursor: "pointer",
    minHeight: 48,
  },
  resultBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    margin: "0 2px 16px",
    minHeight: 20,
    flexWrap: "wrap",
    rowGap: 6,
  },
  microLabel: {
    fontFamily: "var(--st-mono)",
    fontSize: 10.5,
    letterSpacing: "0.09em",
    color: "var(--st-mute)",
  },
  outNote: {
    fontSize: 12,
    color: "var(--st-red)",
  },
  noticeLine: {
    background: "var(--st-amber-soft)",
    color: "var(--st-amber-deep)",
    borderRadius: 10,
    padding: "10px 14px",
    fontSize: 12.5,
    lineHeight: 1.6,
    marginBottom: 12,
  },
  resultCard: {
    background: "var(--st-surface)",
    border: "1px solid var(--st-line)",
    borderRadius: 14,
    display: "flex",
    gap: 13,
    alignItems: "center",
    minWidth: 0,
  },
  resultBody: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: 5,
  },
  resultTitleRow: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
  },
  resultTitle: {
    fontSize: 15,
    fontWeight: 600,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    minWidth: 0,
  },
  explicitBadge: {
    flexShrink: 0,
    fontFamily: "var(--st-mono)",
    fontSize: 9.5,
    fontWeight: 500,
    color: "var(--st-red-deep)",
    border: "1px solid var(--st-red-deep)",
    borderRadius: 4,
    padding: "0 4px",
    lineHeight: 1.5,
  },
  resultArtist: {
    fontSize: 13,
    color: "var(--st-dim-2)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  previewNote: {
    fontSize: 11.5,
    color: "var(--st-mute)",
    minHeight: 30,
    display: "flex",
    alignItems: "center",
  },
  applyButton: {
    flex: "none",
    alignSelf: "stretch",
    width: 78,
    borderRadius: 10,
    padding: 0,
    fontSize: 13.5,
    fontWeight: 500,
    minHeight: 44,
    whiteSpace: "nowrap",
  },
  moreButton: {
    marginTop: 12,
    width: "100%",
    background: "var(--st-surface)",
    border: "1px solid var(--st-line)",
    borderRadius: 12,
    color: "var(--st-dim)",
    padding: "12px 0",
    fontSize: 13.5,
    fontWeight: 500,
    cursor: "pointer",
  },
  moreCount: {
    color: "var(--st-faint)",
    fontSize: 12,
  },

  // ---------- 직접 등록 ----------
  manualCta: {
    marginTop: 10,
    background: "var(--st-surface)",
    border: "1px dashed var(--st-line-3)",
    borderRadius: 14,
    padding: 18,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 14,
    flexWrap: "wrap",
  },
  manualCtaTitle: {
    fontSize: 14.5,
    fontWeight: 600,
    marginBottom: 2,
  },
  manualCtaText: {
    fontSize: 12.5,
    color: "var(--st-mute)",
    lineHeight: 1.6,
  },
  outlineButton: {
    border: "1px solid var(--st-ink)",
    background: "var(--st-surface)",
    color: "var(--st-ink)",
    borderRadius: 11,
    padding: "0 18px",
    fontSize: 14,
    fontWeight: 500,
    cursor: "pointer",
    minHeight: 46,
    flexShrink: 0,
  },
  manualCard: {
    background: "var(--st-surface)",
    border: "1px solid var(--st-line-2)",
    borderRadius: 14,
    padding: 18,
    marginBottom: 16,
  },
  manualHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginBottom: 4,
  },
  manualTitle: {
    margin: 0,
    fontSize: 15.5,
    fontWeight: 600,
  },
  manualClose: {
    border: 0,
    background: "transparent",
    cursor: "pointer",
    color: "var(--st-mute-2)",
    fontSize: 15,
    padding: 4,
  },
  manualLead: {
    margin: "0 0 16px",
    fontSize: 12.5,
    color: "var(--st-mute)",
    lineHeight: 1.6,
  },
  manualLabel: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  manualInput: {
    border: "1px solid var(--st-line-2)",
    borderRadius: 10,
    background: "var(--st-field)",
    padding: "12px 13px",
    outline: "none",
    fontSize: 14.5,
    minWidth: 0,
  },
  manualFoot: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    flexWrap: "wrap",
  },
  primaryButtonInline: {
    border: 0,
    borderRadius: 11,
    background: "var(--st-green)",
    color: "#fff",
    padding: "12px 20px",
    fontSize: 14.5,
    fontWeight: 600,
    cursor: "pointer",
    minHeight: 46,
  },

  // ---------- 내 신청 현황 ----------
  quotaCard: {
    background: "var(--st-surface)",
    border: "1px solid var(--st-line)",
    borderRadius: 14,
    padding: 20,
    marginBottom: 20,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 20,
    flexWrap: "wrap",
  },
  quotaValueRow: {
    display: "flex",
    alignItems: "baseline",
    gap: 7,
    marginTop: 7,
  },
  quotaValue: {
    fontFamily: "var(--st-serif)",
    fontSize: 44,
    lineHeight: 1,
  },
  quotaUnit: {
    fontSize: 14,
    color: "var(--st-mute)",
  },
  quotaPipsWrap: {
    flex: 1,
    minWidth: 200,
    maxWidth: 320,
  },
  quotaNote: {
    fontSize: 12.5,
    color: "var(--st-mute)",
  },
  mineCard: {
    background: "var(--st-surface)",
    border: "1px solid var(--st-line)",
    borderRadius: 14,
    padding: 14,
    display: "flex",
    gap: 13,
    alignItems: "flex-start",
    minWidth: 0,
  },
  mineBody: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  mineTopRow: {
    display: "flex",
    alignItems: "baseline",
    gap: 10,
    justifyContent: "space-between",
    flexWrap: "wrap",
    rowGap: 4,
  },
  mineTitle: {
    fontSize: 15,
    fontWeight: 600,
    overflowWrap: "anywhere",
  },
  mineArtist: {
    fontSize: 13,
    color: "var(--st-dim-2)",
    overflowWrap: "anywhere",
  },
  chip: {
    flex: "none",
    borderRadius: 999,
    padding: "4px 11px",
    fontSize: 11.5,
    fontWeight: 500,
    whiteSpace: "nowrap",
  },
  mineMeta: {
    fontFamily: "var(--st-mono)",
    fontSize: 11.5,
    color: "var(--st-mute-2)",
  },
  rejectReason: {
    borderLeft: "2px solid var(--st-red)",
    padding: "2px 0 2px 10px",
    fontSize: 12.5,
    color: "var(--st-dim)",
    wordBreak: "keep-all",
    overflowWrap: "break-word",
    lineHeight: 1.6,
  },

  // ---------- 오늘/다음 기상곡 ----------
  nextCard: {
    background: "var(--st-surface)",
    border: "1px solid var(--st-line)",
    borderRadius: 14,
    padding: 20,
  },
  nextHead: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 12,
    flexWrap: "wrap",
    marginBottom: 16,
  },
  nextTitle: {
    margin: 0,
    fontFamily: "var(--st-serif)",
    fontWeight: 400,
    fontSize: 23,
  },
  nextDate: {
    fontSize: 13,
    color: "var(--st-mute)",
  },
  nextSongs: {
    display: "flex",
    flexDirection: "column",
    gap: 14,
  },
  nextSong: {
    display: "flex",
    alignItems: "center",
    gap: 14,
    minWidth: 0,
  },
  nextSongTitle: {
    fontSize: 16,
    fontWeight: 600,
    overflowWrap: "anywhere",
  },

  // ---------- 방송 예정곡 ----------
  dayHead: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    marginBottom: 9,
    padding: "0 2px",
  },
  dayDate: {
    fontFamily: "var(--st-mono)",
    fontSize: 12,
    letterSpacing: "0.06em",
    flexShrink: 0,
  },
  dayName: {
    fontSize: 13,
    color: "var(--st-mute)",
    flexShrink: 0,
  },
  onAirTag: {
    display: "flex",
    alignItems: "center",
    gap: 5,
    borderRadius: 999,
    background: "var(--st-green-soft)",
    color: "var(--st-green-deep)",
    padding: "3px 10px",
    fontFamily: "var(--st-mono)",
    fontSize: 10,
    letterSpacing: "0.1em",
    flexShrink: 0,
  },
  dayRule: {
    flex: 1,
    height: 1,
    background: "var(--st-line)",
    minWidth: 8,
  },
  dayCount: {
    fontFamily: "var(--st-mono)",
    fontSize: 11,
    color: "var(--st-faint)",
    flexShrink: 0,
  },
  scheduleCard: {
    background: "var(--st-surface)",
    border: "1px solid var(--st-line)",
    borderRadius: 12,
    padding: "11px 13px",
    display: "flex",
    gap: 12,
    alignItems: "center",
    minWidth: 0,
  },
  scheduleTitle: {
    fontSize: 14.5,
    fontWeight: 600,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  scheduleArtist: {
    fontSize: 12.5,
    color: "var(--st-dim-2)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  myPick: {
    flex: "none",
    fontFamily: "var(--st-mono)",
    fontSize: 10,
    letterSpacing: "0.08em",
    color: "var(--st-green-deep)",
  },

  // ---------- 공통 ----------
  hint: {
    color: "var(--st-mute)",
    fontSize: 14,
    padding: "20px 0",
    lineHeight: 1.6,
  },
  emptyCard: {
    background: "var(--st-surface)",
    border: "1px dashed var(--st-line-3)",
    borderRadius: 14,
    padding: "26px 20px",
    textAlign: "center",
    fontSize: 13,
    color: "var(--st-dim)",
    lineHeight: 1.6,
  },
  emptyTitle: {
    margin: "0 0 4px",
    fontSize: 15,
    fontWeight: 600,
    color: "var(--st-ink)",
  },
  emptyText: {
    margin: 0,
    fontSize: 13,
    color: "var(--st-mute)",
    lineHeight: 1.6,
    wordBreak: "keep-all",
  },
  toast: {
    color: "#f4f7f9",
    borderRadius: 11,
    padding: "11px 16px",
    fontSize: 13.5,
    lineHeight: 1.5,
    boxShadow: "0 8px 24px rgba(15,25,35,0.18)",
    maxWidth: 420,
    wordBreak: "keep-all",
  },

  // ---------- 공지 ----------
  noticeOverlay: {
    position: "fixed",
    inset: 0,
    background: "rgba(23, 28, 34, 0.45)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
    zIndex: 100,
  },
  noticeCard: {
    background: "var(--st-surface)",
    border: "1px solid var(--st-line)",
    borderRadius: 16,
    maxWidth: 420,
    width: "100%",
    padding: "26px 24px",
    textAlign: "center",
    boxShadow: "0 18px 40px rgba(23,28,34,0.16)",
  },
  noticeBadge: {
    display: "inline-block",
    fontFamily: "var(--st-mono)",
    fontSize: 10.5,
    fontWeight: 500,
    letterSpacing: "0.12em",
    color: "var(--st-green-deep)",
    background: "var(--st-green-soft)",
    borderRadius: 999,
    padding: "4px 12px",
    marginBottom: 16,
  },
  noticeBody: {
    fontSize: 15,
    lineHeight: 1.75,
    color: "var(--st-ink)",
    margin: 0,
    wordBreak: "keep-all",
  },
  noticeSign: {
    fontSize: 13.5,
    color: "var(--st-mute)",
    margin: "12px 0 0",
  },
  noticeButton: {
    width: "100%",
    marginTop: 22,
    background: "var(--st-green)",
    color: "#fff",
    border: 0,
    borderRadius: 12,
    padding: "13px 0",
    fontWeight: 600,
    fontSize: 15,
    cursor: "pointer",
    minHeight: 48,
  },
};
