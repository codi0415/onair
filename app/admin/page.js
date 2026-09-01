"use client";

import { useState, useEffect, useCallback, useRef, Children } from "react";
import { useIsMobile } from "@/lib/useIsMobile";
import { classifyDate } from "@/lib/schoolCalendar";
import { AI_PRESETS } from "@/lib/aiPresets";
import AudioPreview from "@/app/components/AudioPreview";
import {
  songKey,
  groupBySong,
  dedupeBySong,
  buildBroadcastIndex,
  findRebroadcasts,
} from "@/lib/songKey";

const FILTERS = [
  { key: "pending", label: "검토 대기" },
  { key: "approved", label: "승인됨" },
  { key: "scheduled", label: "예정" },
  { key: "rejected", label: "반려됨" },
  { key: "played", label: "방송 완료" },
  { key: "all", label: "전체" },
];

// 비밀번호를 브라우저에 저장하지 않습니다.
// 예전에는 sessionStorage에 평문으로 뒀는데, JS가 읽을 수 있어 XSS 한 번이면 그대로 유출됐습니다.
// 지금은 로그인 시 서버가 httpOnly 쿠키를 심어주고, 그 쿠키는 JS가 아예 못 읽습니다.

// 곡 묶음 정렬 기준. 목록 탭과 달력 배정 창에서 같은 옵션을 씁니다.
// 기본값을 "등록순"으로 둔 이유: 먼저 신청한 곡이 먼저 배정되는 게 학생 입장에서 공평합니다.
// 가로로 정보를 펼치는 화면입니다. 목록·폼 화면까지 넓히면 한 줄이 길어져 오히려 읽기 나빠집니다.
const WIDE_VIEWS = new Set(["dashboard", "queue", "calendar"]);

const SORT_OPTIONS = [
  { key: "oldest", label: "등록순" },
  { key: "popular", label: "인기순" },
  { key: "recent", label: "최신순" },
  { key: "title", label: "곡명순" },
];

function sortGroups(groups, sortKey) {
  const first = (g) => new Date(g[0].created_at).getTime();
  const sorted = [...groups];
  switch (sortKey) {
    case "popular":
      // 신청자 많은 순. 같은 인원이면 먼저 신청된 곡이 앞으로.
      sorted.sort((a, b) => b.length - a.length || first(a) - first(b));
      break;
    case "recent":
      sorted.sort((a, b) => first(b) - first(a));
      break;
    case "title":
      sorted.sort((a, b) => (a[0].title || "").localeCompare(b[0].title || "", "ko"));
      break;
    case "oldest":
    default:
      sorted.sort((a, b) => first(a) - first(b));
  }
  return sorted;
}

function SortBar({ value, onChange, label = "정렬" }) {
  return (
    <div style={styles.sortBar}>
      <span style={styles.sortLabel}>{label}</span>
      {SORT_OPTIONS.map((o) => (
        <button
          key={o.key}
          onClick={() => onChange(o.key)}
          style={{
            ...styles.sortButton,
            ...(value === o.key ? styles.sortButtonActive : {}),
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// 서버 쪽 상한과 같은 값입니다. 여기서 미리 막아야 방송부가 길게 써 놓고
// 저장 버튼을 누른 뒤에야 거절당하는 일이 없습니다.
const MAX_TEXT_LENGTH = 200; // 곡명/아티스트/반려 사유/담당자
const MAX_KEYWORD_LENGTH = 100; // 비속어 사전 키워드

// 반려 사유 프리셋. 학생에게 메일로 그대로 나가는 문구라 존댓말/완결된 문장으로 씁니다.
const REJECT_PRESETS = [
  "가사에 부적절한 표현이 있습니다",
  "아침 방송 분위기와 맞지 않습니다",
  "최근에 이미 방송된 곡입니다",
  "음원을 확인할 수 없어 검토가 어렵습니다",
  "신청이 몰려 이번에는 반영하지 못했습니다",
];

export default function AdminPage() {
  const [password, setPassword] = useState("");
  const [authed, setAuthed] = useState(false);
  const [authError, setAuthError] = useState(null);
  const [busy, setBusy] = useState(false);
  // 쿠키가 살아 있는지 확인하는 동안 로그인 화면이 깜빡이지 않도록 대기 상태를 둡니다.
  const [restoring, setRestoring] = useState(true);

  // 새로고침했을 때 쿠키가 아직 유효한지 서버에 물어봅니다.
  // 비밀번호를 들고 있지 않으므로 이 확인은 쿠키만으로 이루어집니다.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/admin/login", { credentials: "same-origin" });
        if (!cancelled) setAuthed(res.ok);
      } catch {
        if (!cancelled) setAuthed(false);
      } finally {
        if (!cancelled) setRestoring(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function tryLogin() {
    if (!password) return;
    setAuthError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (res.ok) {
        // 화면에서도 비밀번호를 즉시 지웁니다. 메모리에 남겨둘 이유가 없습니다.
        setPassword("");
        setAuthed(true);
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (res.status === 429) {
        setAuthError(data.error || "로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.");
      } else if (res.status === 401) {
        setAuthError("비밀번호가 올바르지 않습니다.");
      } else {
        setAuthError(data.error || "로그인에 실패했습니다.");
      }
    } catch {
      setAuthError("서버에 연결하지 못했습니다. 네트워크를 확인해 주세요.");
    } finally {
      setBusy(false);
    }
  }

  // 세션이 만료되면(8시간) 다시 로그인 화면으로 돌립니다.
  const handleAuthFail = useCallback(() => {
    setAuthed(false);
    setAuthError("로그인이 만료되었습니다. 비밀번호를 다시 입력해 주세요.");
  }, []);

  if (restoring) {
    return (
      <div className="ad-root" style={styles.loginPage}>
        <p style={styles.hint}>확인 중…</p>
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="ad-root" style={styles.loginPage}>
        <div style={styles.loginCard}>
          <div style={styles.onAirBadge}>
            <span style={styles.onAirDot} />
            ON AIR · 방송부
          </div>
          <h1 style={styles.loginTitle}>방송부 관리 페이지</h1>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !busy && tryLogin()}
            placeholder="방송부 비밀번호"
            style={styles.loginInput}
          />
          {authError && <p style={styles.errorText}>{authError}</p>}
          <button style={styles.primaryButton} disabled={busy} onClick={tryLogin}>
            {busy ? "확인 중…" : "입장하기"}
          </button>
        </div>
      </div>
    );
  }

  return <Dashboard onAuthFail={handleAuthFail} />;
}

function Dashboard({ onAuthFail }) {
  const isMobile = useIsMobile();
  const [filter, setFilter] = useState("pending");
  const [requests, setRequests] = useState(null);
  const [blocklist, setBlocklist] = useState([]);
  const [calendar, setCalendar] = useState(null);
  // AI 사전심사: 곡 키 -> {verdict, reason}. 카드에 배지로 붙습니다.
  const [screening, setScreening] = useState(null);
  // 방송부가 들어오자마자 "지금 뭘 해야 하는지"부터 보이도록 대시보드를 첫 화면으로 둡니다.
  const [view, setView] = useState("dashboard"); // "dashboard" | "queue" | "list" | "calendar" | "manual" | "ai" | "blocklist" | "danger"
  const [loadError, setLoadError] = useState(null);
  const [listSort, setListSort] = useState("oldest"); // 목록 탭 정렬 기준

  // 방송부 화면의 모든 요청이 거치는 공통 fetch.
  // 인증 헤더를 직접 붙이지 않습니다 — httpOnly 쿠키가 브라우저에 의해 자동으로 실려 갑니다.
  // credentials: "same-origin"은 같은 출처에만 쿠키를 보낸다는 뜻입니다.
  const adminFetch = useCallback(
    async (url, options = {}) => {
      // 본문이 있는 메서드에는 Content-Type: application/json이 반드시 붙어야 합니다.
      // middleware.js가 JSON이 아닌 POST를 415로 막습니다(교차 출처 CSRF 차단).
      // 보낼 내용이 없어도 빈 객체를 실어야 통과합니다 —
      // 헤더만 붙이고 본문을 비우면 서버가 JSON 파싱에서 400을 냅니다.
      const method = (options.method || "GET").toUpperCase();
      const needsBody = method === "POST" || method === "PUT" || method === "PATCH";
      const withBody = needsBody
        ? {
            headers: { "Content-Type": "application/json", ...(options.headers || {}) },
            body: options.body ?? "{}",
          }
        : {};

      const res = await fetch(url, {
        ...options,
        ...withBody,
        credentials: "same-origin",
      });
      if (res.status === 401) {
        onAuthFail();
        throw new Error("로그인이 만료되었습니다.");
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "요청에 실패했습니다.");
      return data;
    },
    [onAuthFail]
  );

  const loadRequests = useCallback(async () => {
    try {
      const data = await adminFetch("/api/admin/requests");
      setRequests(data.requests || []);
      setLoadError(null);
    } catch (err) {
      setLoadError(err.message);
    }
  }, [adminFetch]);

  const loadScreening = useCallback(async () => {
    try {
      const data = await adminFetch("/api/admin/screen");
      const map = new Map();
      for (const row of data.screenings || []) {
        map.set(row.song_key, {
          verdict: row.verdict,
          reason: row.reason,
          sources: row.sources || [],
          grounded: Boolean(row.grounded),
        });
      }
      setScreening({ ...data, map });
    } catch {
      // 사전심사는 보조 신호라, 못 받아와도 화면 전체를 막지 않습니다.
      setScreening(null);
    }
  }, [adminFetch]);

  // 심사가 실패할 때 원인을 가르기 위한 진단. 상태 코드와 응답 원문을 그대로 보여줍니다.
  // 학사일정 보정값(방학 중 등교 기간 / 건너뛸 날). 달력과 방송 순서가 같은 값을 봐야
  // 한쪽에서는 방송일인데 다른 쪽에서는 아닌 상태가 안 생깁니다.
  const loadCalendar = useCallback(async () => {
    try {
      const data = await adminFetch("/api/admin/calendar");
      setCalendar(data);
    } catch {
      // 보정값을 못 받아도 원래 학사일정만으로 화면은 돕니다.
      setCalendar(null);
    }
  }, [adminFetch]);

  const loadBlocklist = useCallback(async () => {
    try {
      const data = await adminFetch("/api/admin/blocklist");
      setBlocklist(data.keywords || []);
    } catch {
      // 사전 목록은 부가 기능이라 실패해도 화면 전체를 막지 않습니다.
    }
  }, [adminFetch]);

  useEffect(() => {
    loadRequests();
    loadBlocklist();
    loadScreening();
    loadCalendar();

    // 10초마다 자동으로 새 요청이 있는지 확인합니다.
    // 화면이 백그라운드 탭으로 가려져 있을 때는 불필요한 요청을 줄이기 위해 멈춥니다.
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") {
        loadRequests();
      }
    }, 10000);

    return () => clearInterval(interval);
  }, [loadRequests, loadBlocklist, loadScreening, loadCalendar]);

  // 같은 곡을 여러 학생이 신청한 경우 한 카드로 묶여 있으므로, 처리도 그 그룹 전체에 적용합니다.
  // 신청자마다 각각 결과 메일을 받아야 하니 건별로 PATCH를 보냅니다(보통 1~3건).
  async function updateRequests(ids, payload) {
    const list = Array.isArray(ids) ? ids : [ids];
    const failed = [];
    for (const id of list) {
      try {
        await adminFetch(`/api/admin/requests/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      } catch (err) {
        failed.push(err.message);
      }
    }
    // 실패했는데 성공한 것처럼 목록만 새로고침되면 방송부가 처리됐다고 착각합니다.
    setLoadError(
      failed.length
        ? `${list.length}건 중 ${failed.length}건 처리 실패: ${failed[0]}`
        : null
    );
    loadRequests();
  }

  async function deleteRequests(ids) {
    const list = Array.isArray(ids) ? ids : [ids];
    const failed = [];
    for (const id of list) {
      try {
        await adminFetch(`/api/admin/requests/${id}`, { method: "DELETE" });
      } catch (err) {
        failed.push(err.message);
      }
    }
    setLoadError(failed.length ? `삭제 실패: ${failed[0]}` : null);
    loadRequests();
  }

  const filtered =
    requests === null
      ? null
      : filter === "all"
      ? requests
      : requests.filter((r) => r.status === filter);

  // 같은 곡을 신청한 건들을 한 묶음으로. 방송은 한 번만 나가므로 카드도 하나여야 합니다.
  const groups = filtered === null ? null : sortGroups(groupBySong(filtered), listSort);

  // 이미 방송된 곡 색인. 필터와 무관하게 **전체** 신청에서 만들어야
  // "검토 대기"만 보고 있어도 과거 방송과 겹치는지 알 수 있습니다.
  const todayKey = localDateKey(new Date());
  const broadcastIndex =
    requests === null ? new Map() : buildBroadcastIndex(requests, todayKey);

  const TABS = [
    { key: "dashboard", label: "대시보드" },
    { key: "queue", label: "방송 순서" },
    { key: "list", label: "목록" },
    { key: "calendar", label: "달력" },
    { key: "manual", label: "곡 직접 등록" },
    { key: "ai", label: "AI 자동심사" },
    { key: "blocklist", label: "비속어 사전" },
    { key: "danger", label: "데이터 관리" },
  ];

  // 대시보드에서 "검토 대기 12건" 같은 항목을 누르면 목록 탭으로 넘어가면서
  // 해당 필터가 바로 걸리도록 합니다. 한 번 더 찾아 들어갈 필요가 없게.
  function goToList(nextFilter) {
    setFilter(nextFilter);
    setView("list");
  }

  return (
    <div className="ad-root">
    <div
      style={{
        ...styles.page,
        padding: isMobile ? "20px 12px 60px" : "30px 20px 60px",
      }}
    >
      <header
        style={{
          ...styles.dashHeader,
          flexDirection: isMobile ? "column" : "row",
          alignItems: isMobile ? "flex-start" : "center",
        }}
      >
        <div style={styles.onAirBadge}>
          <span style={styles.onAirDot} />
          ON AIR · 방송부 관리
        </div>
        {/* 탭이 7개라 좁은 폭에서는 반드시 두 줄이 됩니다.
            rowGap이 없으면 줄바꿈된 버튼이 위 줄에 딱 붙어 겹쳐 보입니다. */}
        <div style={styles.tabRow}>
          {TABS.map((t) => (
            <button
              key={t.key}
              style={{ ...styles.linkButton, ...(view === t.key ? styles.linkButtonActive : {}) }}
              onClick={() => setView(t.key)}
            >
              {t.label}
            </button>
          ))}
          {/* 공용 PC에서 자리를 뜰 때 세션을 즉시 끊을 수단이 필요합니다.
              쿠키를 서버에서 지우므로, 브라우저를 닫지 않아도 로그아웃됩니다. */}
          <button
            style={{ ...styles.linkButton, color: "var(--ad-red)" }}
            onClick={async () => {
              try {
                // 이 호출은 지금까지 Content-Type이 없어 middleware에서 415로 막혔습니다.
                // finally에서 화면만 로그아웃시켜 통과한 것처럼 보였지만
                // 서버 쿠키는 그대로 살아 있었습니다.
                await fetch("/api/admin/logout", {
                  method: "POST",
                  credentials: "same-origin",
                  headers: { "Content-Type": "application/json" },
                  body: "{}",
                });
              } finally {
                onAuthFail();
              }
            }}
          >
            로그아웃
          </button>
        </div>
      </header>

      {loadError && (
        <div style={{ ...styles.messageBox, border: "1px solid var(--ad-red)", color: "var(--ad-red)" }}>
          {loadError}
        </div>
      )}

      {/* 폭이 좁아지는 건 여기부터입니다. 헤더(탭 줄)는 위에서 항상 같은 폭을 씁니다 —
          탭마다 메뉴바가 접혔다 펴졌다 하면 누르려던 버튼이 자리를 옮깁니다. */}
      <div style={{ maxWidth: WIDE_VIEWS.has(view) ? "none" : 760, margin: "0 auto" }}>

      {view === "dashboard" && (
        <DashboardOverview
          requests={requests}
          onUpdate={updateRequests}
          onGoToList={goToList}
          onGoToView={setView}
          isMobile={isMobile}
          screening={screening}
        />
      )}

      {view === "ai" && (
        <AiScreeningView
          adminFetch={adminFetch}
          screening={screening}
          onReload={loadScreening}
          isMobile={isMobile}
        />
      )}

      {view === "blocklist" && (
        <BlocklistManager blocklist={blocklist} adminFetch={adminFetch} onChange={loadBlocklist} />
      )}

      {view === "queue" && (
        <BroadcastQueue
          requests={requests}
          onUpdate={updateRequests}
          onGoToView={setView}
          isMobile={isMobile}
          overrides={calendar?.overrides}
        />
      )}

      {view === "calendar" && (
        <CalendarView
          requests={requests || []}
          onUpdate={updateRequests}
          isMobile={isMobile}
          todayKey={todayKey}
          calendar={calendar}
          adminFetch={adminFetch}
          onCalendarChange={async () => {
            await loadCalendar();
            await loadRequests();
          }}
        />
      )}

      {view === "danger" && (
        <DangerZone adminFetch={adminFetch} onChange={loadRequests} />
      )}

      {view === "manual" && (
        <ManualAddForm
          adminFetch={adminFetch}
          onAdded={() => {
            loadRequests();
            setView("list");
            setFilter("approved");
          }}
        />
      )}

      {view === "list" && (
        <>
          <nav style={styles.filterRow}>
            {FILTERS.map((f) => (
              <button
                key={f.key}
                onClick={() => setFilter(f.key)}
                style={{
                  ...styles.filterButton,
                  ...(filter === f.key ? styles.filterButtonActive : {}),
                }}
              >
                {f.label}
                {requests && f.key !== "all" && (
                  <span style={styles.filterCount}>
                    {requests.filter((r) => r.status === f.key).length}
                  </span>
                )}
              </button>
            ))}
          </nav>

          {groups && groups.length > 1 && (
            <SortBar value={listSort} onChange={setListSort} />
          )}

          {filtered === null && <p style={styles.hint}>불러오는 중…</p>}
          {filtered && filtered.length === 0 && (
            <p style={styles.hint}>해당 상태의 신청이 없습니다.</p>
          )}
          {groups && groups.length < filtered.length && (
            <p style={styles.groupNotice}>
              같은 곡을 여러 명이 신청한 건은 하나로 묶어서 보여줍니다 —
              신청 {filtered.length}건이 곡 {groups.length}개로 정리됐습니다.
              승인·반려는 묶인 신청 전체에 한 번에 적용됩니다.
            </p>
          )}

          <ul style={styles.list}>
            {groups?.map((group) => (
              <RequestCard
                key={group[0].id}
                group={group}
                onUpdate={updateRequests}
                onDelete={deleteRequests}
                isMobile={isMobile}
                broadcastIndex={broadcastIndex}
                todayKey={todayKey}
                screening={screening?.map}
              />
            ))}
          </ul>
        </>
      )}

      </div>
    </div>
    </div>
  );
}

// 오늘 날짜를 "YYYY-MM-DD"로. scheduled_date가 Postgres date 타입이라
// UTC 기준으로 변환하면 한국 시간 기준 날짜와 하루가 어긋날 수 있어 로컬 기준으로 직접 만듭니다.
function localDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

// 출처 링크에 제목이 없을 때 대신 보여줄 도메인.
// 전체 URL을 그대로 뿌리면 한 줄을 다 잡아먹습니다.
function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "출처";
  }
}

/**
 * 같은 곡을 여러 명이 신청했으면 방송 완료·배정 취소는 그 신청 전부에 적용돼야 합니다.
 * 화면에는 dedupeBySong으로 대표 한 건만 보이므로, 대표 건으로부터 나머지 id를 되찾습니다.
 * 배정일까지 같이 보는 이유: 같은 곡이 다른 날에도 잡혀 있으면 그 날 것까지 건드리면 안 됩니다.
 */
function sameSongIds(pool, representative) {
  const key = songKey(representative.title, representative.artist);
  return pool
    .filter(
      (x) =>
        songKey(x.title, x.artist) === key &&
        x.scheduled_date === representative.scheduled_date &&
        x.status === representative.status
    )
    .map((x) => x.id);
}

// "오늘"/"내일"처럼 사람이 바로 읽는 표현. 그 외에는 null을 돌려 날짜만 쓰게 합니다.
function relativeDayLabel(dateKey, todayKey) {
  if (!dateKey) return null;
  if (dateKey === todayKey) return "오늘";
  const [y, m, d] = todayKey.split("-").map(Number);
  const tomorrow = localDateKey(new Date(y, m - 1, d + 1));
  const yesterday = localDateKey(new Date(y, m - 1, d - 1));
  if (dateKey === tomorrow) return "내일";
  if (dateKey === yesterday) return "어제";
  return null;
}

// "2026-08-04" → "8월 4일 (화)". 대시보드에서는 연도까지 읽을 이유가 없고,
// 요일이 있어야 "내일이 토요일이라 방송이 없네" 같은 판단이 바로 됩니다.
function friendlyDate(dateKey) {
  if (!dateKey) return "";
  const [y, m, d] = dateKey.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  if (Number.isNaN(date.getTime())) return dateKey;
  return `${m}월 ${d}일 (${WEEKDAYS[date.getDay()]})`;
}

function DashboardOverview({
  requests,
  onUpdate,
  onGoToList,
  onGoToView,
  isMobile,
  screening,
}) {
  if (requests === null) {
    return <p style={styles.hint}>불러오는 중…</p>;
  }

  const today = localDateKey(new Date());

  const by = (status) => requests.filter((r) => r.status === status);
  const pending = by("pending");
  const approved = by("approved"); // 승인은 됐지만 아직 날짜가 안 잡힌 곡
  const scheduled = by("scheduled");
  const played = by("played");

  // 확인이 필요한 곡 = 자동 필터에 걸린 것 중 아직 판단 안 한 것.
  // 이미 승인/반려한 곡까지 세면 "처리해야 할 일"이 아닌데도 숫자가 줄지 않습니다.
  const needsReview = pending.filter((r) => r.needs_review);

  // 여러 명이 신청한 곡은 전원 승인되므로, 화면에는 곡 단위로 한 번만 보여야 합니다.
  const todaySongs = dedupeBySong(scheduled.filter((r) => r.scheduled_date === today));
  const upcoming = dedupeBySong(
    scheduled
      .filter((r) => r.scheduled_date && r.scheduled_date > today)
      .sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date))
  );
  // 날짜가 지났는데 아직 "방송 완료" 처리를 안 한 곡. 그냥 두면 예정 목록에 계속 쌓입니다.
  const overdue = dedupeBySong(
    scheduled
      .filter((r) => r.scheduled_date && r.scheduled_date < today)
      .sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date))
  );

  // 검토 대기도 곡 단위로 묶어서 보여줍니다. 같은 곡이 여러 줄 뜨면 몇 곡이 밀렸는지 알기 어렵습니다.
  const pendingGroups = groupBySong(pending);
  const recentPending = pendingGroups.slice(0, 5);

  // 인기 신청곡: 여러 명이 신청한 곡을 신청자 수 순으로.
  // 방송부가 "많이 원하는 곡"을 먼저 배정할 수 있게 하고,
  // 동시에 중복 신청을 손으로 반려할 이유 자체를 없앱니다.
  const popular = groupBySong(
    requests.filter((r) => r.status !== "rejected")
  )
    .filter((g) => g.length > 1)
    .sort((a, b) => b.length - a.length)
    .slice(0, 5);

  // 이미 방송된 곡과 겹치는 신청. 승인 전에 걸러야 같은 곡이 두 번 나가지 않습니다.
  const broadcastIndex = buildBroadcastIndex(requests, today);
  const rebroadcasts = findRebroadcasts(
    groupBySong(requests.filter((r) => r.status !== "rejected")),
    broadcastIndex,
    today
  );

  return (
    <div style={styles.dash}>
      {/* 히어로: 이 화면에서 제일 먼저 알아야 하는 단 하나의 숫자 */}
      <section
        style={{
          ...styles.heroCard,
          flexDirection: isMobile ? "column" : "row",
          alignItems: isMobile ? "flex-start" : "center",
        }}
      >
        <div>
          <div style={styles.heroLabel}>검토 대기 중인 신청</div>
          <div style={styles.heroValue}>
            {pending.length}
            <span style={styles.heroUnit}>건</span>
          </div>
          <div style={styles.heroSub}>
            {pending.length === 0
              ? "밀린 신청이 없습니다. 잘 하고 있어요."
              : needsReview.length > 0
              ? `이 중 ${needsReview.length}건은 확인이 필요한 곡입니다.`
              : "자동 필터에 걸린 곡은 없습니다."}
          </div>
        </div>
        {pending.length > 0 && (
          <button style={styles.heroButton} onClick={() => onGoToList("pending")}>
            검토하러 가기 →
          </button>
        )}
      </section>

      {/* KPI 줄: 나머지 상태를 한눈에. 누르면 해당 필터가 걸린 목록으로 이동합니다. */}
      <div style={{ ...styles.statRow, gridTemplateColumns: isMobile ? "1fr 1fr" : "repeat(4, 1fr)" }}>
        <StatTile
          label="확인 필요"
          value={needsReview.length}
          tone={needsReview.length > 0 ? "warn" : "muted"}
          note={needsReview.length > 0 ? "직접 들어보기" : "없음"}
          onClick={() => onGoToList("pending")}
        />
        <StatTile
          label="배정 대기"
          value={approved.length}
          tone={approved.length > 0 ? "accent" : "muted"}
          note={approved.length > 0 ? "날짜 미정" : "없음"}
          onClick={() => onGoToList("approved")}
        />
        <StatTile
          label="방송 예정"
          value={scheduled.length}
          tone="ok"
          note="날짜 배정됨"
          onClick={() => onGoToList("scheduled")}
        />
        <StatTile
          label="방송 완료"
          value={played.length}
          tone="muted"
          note="누적"
          onClick={() => onGoToList("played")}
        />
      </div>

      <PanelColumns isMobile={isMobile}>
        {/* 오늘 나갈 곡 */}
        <Panel
          title="오늘의 기상곡"
          badge={friendlyDate(today)}
          action={{ label: "달력 보기", onClick: () => onGoToView("calendar") }}
        >
          {todaySongs.length === 0 ? (
            <EmptyNote>
              오늘 배정된 곡이 없습니다.
              {approved.length > 0 && ` 배정 대기 중인 승인곡이 ${approved.length}곡 있습니다.`}
            </EmptyNote>
          ) : (
            todaySongs.map((r) => (
              <SongRow
                key={r.id}
                request={r}
                highlight
                action={
                  <button
                    style={styles.rowButton}
                    onClick={() => onUpdate(sameSongIds(scheduled, r), { status: "played" })}
                  >
                    방송 완료
                  </button>
                }
              />
            ))
          )}
        </Panel>

        {/* AI 사전심사 요약. 실행·설정·관리는 전용 탭으로 옮겼습니다 —
            대시보드는 "지금 뭘 해야 하는지"만 보여주는 자리라 설명이 길어지면 안 됩니다. */}
        <Panel
          title="AI 자동심사"
          badge={screening?.enabled ? screening.model : "꺼짐"}
          action={{ label: "관리", onClick: () => onGoToView("ai") }}
        >
          {!screening ? (
            <EmptyNote>불러오는 중…</EmptyNote>
          ) : !screening.enabled ? (
            <EmptyNote>
              OPENROUTER_API_KEY를 설정하면 신청곡을 미리 훑어 부적절한 곡을 골라 줍니다.
            </EmptyNote>
          ) : (
            <>
              <div style={styles.aiCountRow}>
                <span style={styles.aiCount}>
                  <b style={{ color: "var(--ad-red-deep)" }}>{screening.counts.block}</b> 부적절
                </span>
                <span style={styles.aiCount}>
                  <b style={{ color: "var(--ad-amber-deep)" }}>{screening.counts.warn}</b> 확인 권장
                </span>
                <span style={styles.aiCount}>
                  <b>{screening.counts.ok}</b> 문제 없음
                </span>
              </div>
              {screening.unscreened > 0 ? (
                <button style={styles.aiButton} onClick={() => onGoToView("ai")}>
                  심사 안 된 {screening.unscreened}곡 처리하러 가기 →
                </button>
              ) : (
                <EmptyNote>모든 신청곡이 심사되었습니다.</EmptyNote>
              )}
            </>
          )}
        </Panel>

        {/* 다가오는 방송 */}
        <Panel title="다가오는 방송" badge={`${upcoming.length}곡`}>
          {upcoming.length === 0 ? (
            <EmptyNote>예정된 곡이 아직 없습니다.</EmptyNote>
          ) : (
            upcoming.slice(0, 4).map((r) => (
              <SongRow key={r.id} request={r} meta={friendlyDate(r.scheduled_date)} />
            ))
          )}
          {upcoming.length > 4 && (
            <button style={styles.moreButton} onClick={() => onGoToList("scheduled")}>
              전체 {upcoming.length}곡 보기 →
            </button>
          )}
        </Panel>

        {/* 방송일이 지났는데 완료 처리가 안 된 곡 */}
        {overdue.length > 0 && (
          <Panel title="완료 처리가 안 된 곡" badge={`${overdue.length}곡`} tone="warn">
            {overdue.slice(0, 4).map((r) => (
              <SongRow
                key={r.id}
                request={r}
                meta={`${friendlyDate(r.scheduled_date)} 예정이었음`}
                action={
                  <button
                    style={styles.rowButton}
                    onClick={() => onUpdate(sameSongIds(scheduled, r), { status: "played" })}
                  >
                    방송 완료
                  </button>
                }
              />
            ))}
            {overdue.length > 4 && (
              <button style={styles.moreButton} onClick={() => onGoToView("queue")}>
                밀린 {overdue.length}곡 전체 처리하기 →
              </button>
            )}
          </Panel>
        )}

        {/* 이미 방송된 곡과 겹치는 신청 — 그냥 두면 같은 곡이 또 나갑니다 */}
        {rebroadcasts.length > 0 && (
          <Panel title="이미 방송된 곡" badge={`${rebroadcasts.length}곡`} tone="warn">
            {rebroadcasts.slice(0, 6).map(({ group: g, info }) => (
              <SongRow
                key={g[0].id}
                request={g[0]}
                meta={
                  info.date
                    ? `${friendlyDate(info.date)} 방송${info.count > 1 ? ` · 총 ${info.count}회` : ""}`
                    : "이전에 방송됨"
                }
                action={
                  <button style={styles.rowGhostButton} onClick={() => onGoToList(g[0].status)}>
                    보기
                  </button>
                }
                highlight
              />
            ))}
            {rebroadcasts.length > 6 && (
              <EmptyNote>외 {rebroadcasts.length - 6}곡 더 있습니다.</EmptyNote>
            )}
          </Panel>
        )}

        {/* 인기 신청곡 — 여러 명이 원한 곡을 먼저 배정할 수 있게 */}
        {popular.length > 0 && (
          <Panel title="인기 신청곡" badge={`${popular.length}곡`}>
            {popular.map((g) => (
              <SongRow
                key={g[0].id}
                request={g[0]}
                meta={`${g.length}명이 신청`}
                warn={g.some((x) => x.needs_review)}
              />
            ))}
          </Panel>
        )}

        {/* 최근 신청 - 여기서 바로 승인까지 끝낼 수 있게 */}
        <Panel
          title="최근 신청"
          badge={`${pendingGroups.length}곡 대기`}
          action={
            pendingGroups.length > 5
              ? { label: "전체 보기", onClick: () => onGoToList("pending") }
              : null
          }
        >
          {recentPending.length === 0 ? (
            <EmptyNote>검토할 신청이 없습니다.</EmptyNote>
          ) : (
            recentPending.map((g) => {
              const r = g[0];
              return (
                <SongRow
                  key={r.id}
                  request={r}
                  meta={
                    g.length > 1
                      ? `${g.length}명이 신청`
                      : r.student_id === "방송부"
                      ? "방송부 등록"
                      : `${r.student_id}@ushs.hs.kr`
                  }
                  warn={g.some((x) => x.needs_review)}
                  action={
                    <button
                      style={styles.rowApprove}
                      onClick={() => onUpdate(g.map((x) => x.id), { status: "approved" })}
                    >
                      승인
                    </button>
                  }
                />
              );
            })
          )}
        </Panel>
      </PanelColumns>
    </div>
  );
}

/**
 * 패널을 두 세로줄에 번갈아 흘려 넣습니다.
 *
 * 예전에는 CSS 멀티컬럼(columnCount)을 썼습니다. 패널 높이가 제각각이라 grid보다 촘촘했지만,
 * 브라우저가 컬럼 높이를 균형 맞추려고 조각을 다시 배치하면서 break-inside: avoid가
 * 무시되는 경우가 있었습니다 — 패널이 컬럼 경계에서 잘리거나 아래 패널과 겹쳐 보였습니다.
 * 두 개의 flex 컬럼으로 직접 나누면 그 계산 자체가 사라져 겹칠 수가 없고,
 * 패널은 여전히 자기 높이만 차지합니다.
 */
function PanelColumns({ isMobile, children }) {
  // Children.toArray는 조건부 렌더링이 만든 false/null을 알아서 걸러냅니다.
  const panels = Children.toArray(children);
  if (isMobile) return <div style={styles.panelColumn}>{panels}</div>;
  return (
    <div style={styles.panelColumns}>
      <div style={styles.panelColumn}>{panels.filter((_, i) => i % 2 === 0)}</div>
      <div style={styles.panelColumn}>{panels.filter((_, i) => i % 2 === 1)}</div>
    </div>
  );
}

function StatTile({ label, value, note, tone = "muted", onClick }) {
  const toneColor = {
    ok: "var(--ad-accent)",
    warn: "var(--ad-red)",
    accent: "var(--ad-accent)",
    muted: "var(--ad-dim)",
  }[tone];

  return (
    <button className="onair-card" style={styles.statTile} onClick={onClick}>
      <span style={styles.statLabel}>{label}</span>
      <span style={{ ...styles.statValue, color: toneColor }}>{value}</span>
      <span style={styles.statNote}>{note}</span>
    </button>
  );
}

function Panel({ title, badge, action, tone, children }) {
  return (
    <section
      className="onair-card"
      style={{
        ...styles.panel,
        // border 축약형과 borderColor를 섞으면 tone이 바뀔 때 색이 잘못 남습니다(React 경고).
        // 축약형은 축약형으로만 덮어씁니다.
        ...(tone === "warn" ? { border: "1px solid var(--ad-red)" } : {}),
      }}
    >
      <div style={styles.panelHead}>
        <h2 style={styles.panelTitle}>{title}</h2>
        {badge && (
          <span
            style={{
              ...styles.panelBadge,
              ...(tone === "warn"
                ? { color: "var(--ad-red)", border: "1px solid var(--ad-red)" }
                : {}),
            }}
          >
            {badge}
          </span>
        )}
        {action && (
          <button style={styles.panelAction} onClick={action.onClick}>
            {action.label}
          </button>
        )}
      </div>
      <div style={styles.panelBody}>{children}</div>
    </section>
  );
}

function SongRow({ request: r, meta, action, warn, highlight }) {
  return (
    <div style={{ ...styles.songRow, ...(highlight ? styles.songRowHighlight : {}) }}>
      {r.album_image_url ? (
        <img src={r.album_image_url} alt="" style={styles.songArt} />
      ) : (
        <div style={{ ...styles.songArt, background: "var(--ad-line)" }} />
      )}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={styles.songTitleRow}>
          <span style={styles.songTitle}>{r.title}</span>
          {/* 상태는 색만으로 구분하지 않고 항상 글자를 같이 둡니다. */}
          {warn && <span style={styles.songWarn}>⚠ 확인 필요</span>}
        </div>
        <div style={styles.songMeta}>
          {r.artist}
          {meta ? ` · ${meta}` : ""}
        </div>
      </div>
      {action}
    </div>
  );
}

function EmptyNote({ children }) {
  return <p style={styles.emptyNote}>{children}</p>;
}

function RequestCard({
  group,
  onUpdate,
  onDelete,
  isMobile,
  broadcastIndex,
  todayKey,
  screening,
}) {
  // 같은 곡을 여러 명이 신청했으면 group에 여러 건이 들어옵니다.
  // 대표(r)는 가장 먼저 신청한 건이고, 처리는 항상 그룹 전체(ids)에 적용합니다.
  const r = group[0];
  const ids = group.map((x) => x.id);
  const multi = group.length > 1;

  const [scheduledDate, setScheduledDate] = useState(r.scheduled_date || "");
  const [rejectReason, setRejectReason] = useState(r.reject_reason || "");
  const [showReject, setShowReject] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // 플래그는 그룹 안 어느 건에서든 걸렸으면 표시합니다.
  // (같은 곡이라도 신청 시점에 따라 explicit 판정이 다르게 저장됐을 수 있습니다.)
  const flags = [];
  if (group.some((x) => x.itunes_explicit)) flags.push("iTunes explicit");
  if (group.some((x) => x.musixmatch_explicit)) flags.push("Musixmatch explicit");
  const kw = group.find((x) => x.keyword_flag);
  if (kw) flags.push(`자체 사전: "${kw.keyword_flag_reason}"`);
  const needsReview = group.some((x) => x.needs_review);

  const requesters = group
    .filter((x) => x.student_id !== "방송부")
    .map((x) => x.student_id);

  // 이미 방송된 곡과 겹치는지. 자기 자신(지난 배정일의 scheduled)은 제외해야
  // 방송 기록에 스스로 경고가 붙습니다.
  const isPastBroadcast =
    r.status === "played" ||
    (r.status === "scheduled" && r.scheduled_date && r.scheduled_date < todayKey);
  const rebroadcast =
    !isPastBroadcast && r.status !== "rejected"
      ? broadcastIndex?.get(songKey(r.title, r.artist))
      : null;

  // AI 사전심사 결과.
  //   · ok는 굳이 알릴 필요가 없어 표시하지 않습니다
  //     (전부 배지가 붙으면 정작 봐야 할 warn/block이 묻힙니다).
  //   · grounded가 아닌 판정(예전 추측 방식)도 표시하지 않습니다. 근거 없이 나온 값이라
  //     방송부가 그걸 믿고 반려하면 학생만 손해입니다. 다시 심사되면 그때 다시 뜹니다.
  const ai = screening?.get(songKey(r.title, r.artist));
  const aiFlag = ai && ai.grounded && ai.verdict !== "ok" ? ai : null;

  return (
    <li style={styles.card}>
      <div style={{ ...styles.cardTop, flexDirection: isMobile ? "column" : "row" }}>
        <div style={{ display: "flex", gap: 12, width: "100%" }}>
          {r.album_image_url ? (
            <img src={r.album_image_url} alt="" style={styles.albumArt} />
          ) : (
            <div style={{ ...styles.albumArt, background: "var(--ad-line)" }} />
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={styles.cardTitleRow}>
              <span style={styles.cardTitle}>{r.title}</span>
              {multi && <span style={styles.countBadge}>{group.length}명이 신청</span>}
              {r.is_manual && r.student_id === "방송부" && (
                <span style={styles.manualBadge}>방송부 직접 등록</span>
              )}
              {r.is_manual && r.student_id !== "방송부" && (
                <span style={styles.manualBadge}>학생 직접 입력</span>
              )}
            </div>
            <div style={styles.cardArtist}>{r.artist}</div>
            <div style={styles.cardMeta}>
              {r.student_id === "방송부"
                ? `방송부 직접 등록 · ${new Date(r.created_at).toLocaleString("ko-KR")}`
                : multi
                ? `신청자 ${requesters.length}명: ${requesters.join(", ")} · 처음 신청 ${new Date(
                    r.created_at
                  ).toLocaleString("ko-KR")}`
                : `신청자: ${r.student_id}@ushs.hs.kr · ${new Date(r.created_at).toLocaleString("ko-KR")}${
                    r.is_manual ? " · 검색 없이 직접 입력한 곡" : ""
                  }`}
            </div>
            {multi && (
              <div style={styles.groupHint}>
                아래 처리는 {group.length}명 신청 전체에 함께 적용됩니다 (방송은 한 번만 나갑니다).
              </div>
            )}
          </div>
        </div>
      </div>

      {rebroadcast && (
        <div style={styles.rebroadcastBox}>
          🔁 이미 방송된 곡입니다
          {rebroadcast.date ? ` — ${friendlyDate(rebroadcast.date)} 방송` : ""}
          {rebroadcast.count > 1 ? ` (총 ${rebroadcast.count}회)` : ""}
          <div style={styles.rebroadcastHint}>
            같은 곡을 또 내보내도 괜찮은지 확인해 주세요. 반려한다면 사유에
            &ldquo;최근에 이미 방송된 곡입니다&rdquo;를 쓰면 학생에게 그대로 전달됩니다.
          </div>
        </div>
      )}

      {aiFlag && (
        <div
          style={{
            ...styles.aiBox,
            ...(aiFlag.verdict === "block" ? styles.aiBoxBlock : {}),
          }}
        >
          {aiFlag.verdict === "block" ? "AI 판정: 부적절" : "AI 판정: 확인 권장"}
          {aiFlag.reason ? ` — ${aiFlag.reason}` : ""}
          <div style={styles.rebroadcastHint}>
            검색으로 곡을 찾아본 뒤 낸 판정입니다. 그래도 최종 결정은 직접 들어 보고 해 주세요.
          </div>
          {/* 무엇을 보고 판단했는지. 근거를 열어볼 수 없으면 방송부 입장에서는
              여전히 "AI가 그냥 찍은 값"이라, 출처를 판정 바로 밑에 둡니다. */}
          {aiFlag.sources?.length > 0 && (
            <div style={styles.aiSourceRow}>
              <span style={styles.aiSourceLabel}>참고한 자료</span>
              {aiFlag.sources.slice(0, 3).map((srcItem, i) => (
                <a
                  key={srcItem.url || i}
                  href={srcItem.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={styles.aiSourceLink}
                  title={srcItem.url}
                >
                  {srcItem.title || hostOf(srcItem.url)}
                </a>
              ))}
            </div>
          )}
        </div>
      )}

      {needsReview && (
        <div style={styles.warningBox}>
          ⚠ 확인 필요 — {flags.join(" · ")}
        </div>
      )}

      {r.preview_url ? (
        <div style={styles.previewWrap}>
          <AudioPreview src={r.preview_url} variant="light" framed />
        </div>
      ) : (
        <p style={styles.noPreview}>
          {r.is_manual && r.student_id !== "방송부"
            ? "학생이 검색 없이 직접 입력한 곡이라 미리듣기가 없습니다. 곡명/아티스트를 직접 확인한 뒤 승인 여부를 결정해 주세요."
            : "미리듣기를 찾을 수 없습니다."}
        </p>
      )}

      {/* 아직 결정이 안 된 곡만 승인/반려 버튼 노출. 한 번 결정되면 다시 뜨지 않습니다. */}
      {r.status === "pending" && (
        <>
          <div style={{ ...styles.actionRow, flexDirection: isMobile ? "column" : "row" }}>
            <button
              style={{ ...styles.approveButton, width: isMobile ? "100%" : "auto" }}
              onClick={() => onUpdate(ids, { status: "approved" })}
            >
              승인
            </button>
            <button
              style={{ ...styles.rejectButton, width: isMobile ? "100%" : "auto" }}
              onClick={() => setShowReject((v) => !v)}
            >
              반려
            </button>
          </div>

          {showReject && (
            <>
              {/* 자주 쓰는 사유는 눌러서 채웁니다. 누른 뒤에도 자유롭게 고칠 수 있습니다.
                  매번 직접 타이핑하면 사람마다 문구가 달라져서 학생에게 가는 안내도 들쭉날쭉해집니다. */}
              <div style={styles.presetRow}>
                {REJECT_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    style={{
                      ...styles.presetButton,
                      ...(rejectReason === preset ? styles.presetButtonActive : {}),
                    }}
                    onClick={() => setRejectReason(preset)}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <div style={{ ...styles.rejectRow, flexDirection: isMobile ? "column" : "row" }}>
                <input
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  maxLength={MAX_TEXT_LENGTH}
                  placeholder="반려 사유 입력 (위에서 고르거나 직접 작성)"
                  style={styles.smallInput}
                />
                <button
                  style={{ ...styles.rejectButton, width: isMobile ? "100%" : "auto" }}
                  disabled={!rejectReason.trim()}
                  onClick={() => {
                    onUpdate(ids, { status: "rejected", rejectReason: rejectReason.trim() });
                    setShowReject(false);
                  }}
                >
                  반려 확정
                </button>
              </div>
              <p style={styles.rejectHint}>
                반려 사유는 학생에게 그대로 메일로 전달됩니다.
              </p>
            </>
          )}
        </>
      )}

      {/* 승인된 곡만 날짜 배정 UI 노출 */}
      {(r.status === "approved" || r.status === "scheduled") && (
        <div style={{ ...styles.scheduleRow, flexDirection: isMobile ? "column" : "row" }}>
          <input
            type="date"
            value={scheduledDate}
            onChange={(e) => setScheduledDate(e.target.value)}
            style={{ ...styles.smallInput, width: isMobile ? "100%" : "auto" }}
          />
          <button
            style={{ ...styles.scheduleButton, width: isMobile ? "100%" : "auto" }}
            onClick={() => onUpdate(ids, { status: "scheduled", scheduledDate })}
            disabled={!scheduledDate}
          >
            {r.status === "scheduled" ? "날짜 변경" : "이 날짜로 배정"}
          </button>
          {r.status === "scheduled" && (
            <button
              style={{ ...styles.playedButton, width: isMobile ? "100%" : "auto" }}
              onClick={() => onUpdate(ids, { status: "played" })}
            >
              방송 완료 처리
            </button>
          )}
        </div>
      )}

      {/* 반려/완료된 곡은 상태만 표시 */}
      {(r.status === "rejected" || r.status === "played") && (
        <div style={styles.decidedTag}>
          {r.status === "rejected" ? `반려됨${r.reject_reason ? ` · ${r.reject_reason}` : ""}` : "방송 완료"}
        </div>
      )}

      {/* 개별 삭제는 위험 작업이라 항상 2단계 확인 */}
      <div style={styles.deleteRow}>
        {confirmDelete ? (
          <>
            <span style={styles.deleteConfirmText}>정말 삭제할까요? 되돌릴 수 없습니다.</span>
            <button style={styles.deleteConfirmButton} onClick={() => onDelete(ids)}>
              삭제 확정
            </button>
            <button style={styles.linkButton} onClick={() => setConfirmDelete(false)}>
              취소
            </button>
          </>
        ) : (
          <button style={styles.deleteLinkButton} onClick={() => setConfirmDelete(true)}>
            이 신청 삭제
          </button>
        )}
      </div>
    </li>
  );
}

// 방송 순서 탭의 한 줄. 컴포넌트를 BroadcastQueue 안에 두면 10초마다 도는 자동 새로고침 때마다
// 타입이 새로 만들어져 React가 줄 전체를 다시 마운트합니다(앨범아트가 깜빡임). 그래서 밖에 둡니다.
function QueueRow({ r, no, canComplete, isMobile, people, onComplete }) {
  return (
    <li style={{ ...styles.queueRow, flexDirection: isMobile ? "column" : "row" }}>
      <div style={styles.queueRowMain}>
        {no != null && <span style={styles.queueNum}>{no}</span>}
        {r.album_image_url ? (
          <img src={r.album_image_url} alt="" style={styles.songArt} />
        ) : (
          <div style={{ ...styles.songArt, background: "var(--ad-line)" }} />
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={styles.queueTitle}>{r.title}</div>
          <div style={styles.songMeta}>
            {r.artist}
            {people > 1 ? ` · ${people}명이 신청` : ""}
          </div>
        </div>
      </div>
      {canComplete && (
        <button
          style={{ ...styles.rowButton, width: isMobile ? "100%" : "auto" }}
          onClick={onComplete}
        >
          방송 완료
        </button>
      )}
    </li>
  );
}

/**
 * 방송 순서 탭.
 *
 * 왜 따로 필요한가:
 *   목록 탭은 "상태별"로, 달력 탭은 "날짜 격자"로 보여줍니다. 둘 다
 *   "그래서 내일 아침에 뭘 트는가"를 한 줄로 읽기 어렵습니다.
 *   이 화면은 오직 그 순서만 위에서 아래로 보여주고, 그 자리에서 완료 처리까지 끝냅니다.
 */
function BroadcastQueue({ requests, onUpdate, onGoToView, isMobile, overrides }) {
  if (requests === null) return <p style={styles.hint}>불러오는 중…</p>;

  const todayKey = localDateKey(new Date());
  const scheduled = requests.filter((r) => r.status === "scheduled" && r.scheduled_date);

  // 날짜별로 묶습니다. 같은 날 안에서는 먼저 신청된 곡이 앞 순서입니다.
  const byDate = new Map();
  for (const r of [...scheduled].sort(
    (a, b) => new Date(a.created_at) - new Date(b.created_at)
  )) {
    if (!byDate.has(r.scheduled_date)) byDate.set(r.scheduled_date, []);
    byDate.get(r.scheduled_date).push(r);
  }

  const dates = [...byDate.keys()].sort();
  const overdueDates = dates.filter((d) => d < todayKey);
  const upcomingDates = dates.filter((d) => d >= todayKey);

  // 방송 순번은 오늘 이후 예정분에만 매깁니다. 지난 날짜까지 번호에 넣으면
  // "3번째로 나갈 곡"이 이미 지나간 곡을 가리키게 됩니다.
  let seq = 0;
  const plan = upcomingDates.map((date) => ({
    date,
    songs: dedupeBySong(byDate.get(date)).map((r) => ({ r, no: ++seq })),
  }));
  const totalSongs = seq;

  const approvedGroups = sortGroups(
    groupBySong(requests.filter((r) => r.status === "approved")),
    "oldest"
  );

  const dayIds = (date) => byDate.get(date).map((r) => r.id);
  const rowProps = (r) => ({
    r,
    isMobile,
    people: sameSongIds(scheduled, r).length,
    onComplete: () => onUpdate(sameSongIds(scheduled, r), { status: "played" }),
  });

  return (
    <div style={styles.queueWrap}>
      <div style={styles.queueSummary}>
        {totalSongs === 0
          ? "앞으로 예정된 곡이 없습니다. 달력에서 승인곡에 날짜를 배정해 주세요."
          : `앞으로 ${totalSongs}곡이 ${plan.length}일에 걸쳐 예정되어 있습니다. 위에서부터 나가는 순서입니다.`}
      </div>

      {/* 날짜가 지났는데 완료 처리가 안 된 방송 — 그냥 두면 예정 목록에 영원히 남습니다 */}
      {overdueDates.length > 0 && (
        <section style={{ ...styles.queueDay, border: "1px solid var(--ad-red)" }}>
          <div style={styles.queueDayHead}>
            <span style={{ ...styles.queueDayDate, color: "var(--ad-red)" }}>
              완료 처리가 밀린 방송
            </span>
            <span style={styles.queueDayCount}>
              {overdueDates.reduce((n, d) => n + dedupeBySong(byDate.get(d)).length, 0)}곡
            </span>
          </div>
          {overdueDates.map((date) => (
            <div key={date} style={styles.queueOverdueBlock}>
              <div style={styles.queueOverdueHead}>
                <span style={styles.queueOverdueDate}>{friendlyDate(date)} 예정이었음</span>
                <button
                  style={styles.queueDayDone}
                  onClick={() => onUpdate(dayIds(date), { status: "played" })}
                >
                  이 날 전체 완료
                </button>
              </div>
              <ol style={styles.queueList}>
                {dedupeBySong(byDate.get(date)).map((r) => (
                  <QueueRow key={r.id} {...rowProps(r)} no={null} canComplete />
                ))}
              </ol>
            </div>
          ))}
        </section>
      )}

      {plan.map(({ date, songs }) => {
        const rel = relativeDayLabel(date, todayKey);
        // 오늘 방송분은 이미 나갔을 수 있으니 그 자리에서 완료 처리할 수 있어야 합니다.
        // 아직 오지 않은 날짜는 완료 버튼을 두지 않습니다 — 실수로 누르면 되돌리기 번거롭습니다.
        const canComplete = date === todayKey;
        return (
          <section key={date} style={styles.queueDay}>
            <div style={styles.queueDayHead}>
              <span style={styles.queueDayDate}>{friendlyDate(date)}</span>
              {rel && <span style={styles.queueDayBadge}>{rel}</span>}
              {/* 학사일정상 방송이 없는 날에 곡이 배정돼 있으면 그 곡은 그냥 안 나갑니다.
                  달력에서만 알려주면 이 화면만 보고 넘어갈 때 놓칩니다. */}
              {!classifyDate(date, overrides).broadcast && (
                <span style={styles.queueDayClosed}>
                  방송 없음 · {classifyDate(date, overrides).reason}
                </span>
              )}
              {classifyDate(date, overrides).caution && (
                <span style={styles.queueDayCaution}>{classifyDate(date, overrides).caution}</span>
              )}
              <span style={styles.queueDayCount}>{songs.length}곡</span>
              {canComplete && songs.length > 1 && (
                <button
                  style={styles.queueDayDone}
                  onClick={() => onUpdate(dayIds(date), { status: "played" })}
                >
                  전체 완료
                </button>
              )}
            </div>
            <ol style={styles.queueList}>
              {songs.map(({ r, no }) => (
                <QueueRow key={r.id} {...rowProps(r)} no={no} canComplete={canComplete} />
              ))}
            </ol>
          </section>
        );
      })}

      {/* 아직 날짜가 없는 승인곡 — 이 화면에 순서가 비어 보이는 이유가 대개 여기 있습니다 */}
      <section style={styles.queueDay}>
        <div style={styles.queueDayHead}>
          <span style={styles.queueDayDate}>배정 대기</span>
          <span style={styles.queueDayCount}>{approvedGroups.length}곡</span>
          {approvedGroups.length > 0 && (
            <button style={styles.queueDayDone} onClick={() => onGoToView("calendar")}>
              달력에서 배정하기 →
            </button>
          )}
        </div>
        {approvedGroups.length === 0 ? (
          <EmptyNote>승인은 됐지만 날짜가 안 잡힌 곡이 없습니다.</EmptyNote>
        ) : (
          <ol style={styles.queueList}>
            {approvedGroups.slice(0, 12).map((g) => (
              <li key={g[0].id} style={{ ...styles.queueRow, flexDirection: "row" }}>
                <div style={styles.queueRowMain}>
                  {g[0].album_image_url ? (
                    <img src={g[0].album_image_url} alt="" style={styles.songArt} />
                  ) : (
                    <div style={{ ...styles.songArt, background: "var(--ad-line)" }} />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={styles.queueTitle}>{g[0].title}</div>
                    <div style={styles.songMeta}>
                      {g[0].artist}
                      {g.length > 1 ? ` · ${g.length}명이 신청` : ""}
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
        {approvedGroups.length > 12 && (
          <EmptyNote>외 {approvedGroups.length - 12}곡 더 있습니다.</EmptyNote>
        )}
      </section>
    </div>
  );
}

function CalendarView({ requests, onUpdate, isMobile, todayKey, calendar, adminFetch, onCalendarChange }) {
  const overrides = calendar?.overrides;
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [monthCursor, setMonthCursor] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  // 날짜 칸을 누르면 그 날 전체를 다루는 창이 열립니다.
  // 예전에는 "배정할 곡 고르기"만 있었는데, 이미 배정된 곡을 그 자리에서 완료 처리할 방법이 없었습니다.
  const [dayFor, setDayFor] = useState(null);
  const [pickerSort, setPickerSort] = useState("oldest");

  const year = monthCursor.getFullYear();
  const month = monthCursor.getMonth();
  const startWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  // 날짜별 원본 목록(같은 곡의 여러 신청이 그대로 들어 있음).
  // 완료 처리는 이 원본의 id 전부에 적용해야 신청자 모두의 상태가 맞습니다.
  const rawByDate = {};
  for (const r of requests) {
    if (r.status !== "scheduled" && r.status !== "played") continue;
    if (!r.scheduled_date) continue;
    if (!rawByDate[r.scheduled_date]) rawByDate[r.scheduled_date] = [];
    rawByDate[r.scheduled_date].push(r);
  }

  const approvedGroups = sortGroups(
    groupBySong(requests.filter((r) => r.status === "approved")),
    pickerSort
  );

  const cells = [];
  for (let i = 0; i < startWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  function dateKey(day) {
    return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  // 그 날 아직 완료 처리가 안 된 신청 전부(같은 곡의 중복 신청 포함).
  function unplayedIds(date) {
    return (rawByDate[date] || []).filter((r) => r.status === "scheduled").map((r) => r.id);
  }

  const cellMinHeight = isMobile ? 84 : 132;

  const dayRaw = dayFor ? rawByDate[dayFor] || [] : [];
  const daySongs = dedupeBySong(dayRaw);
  const dayUnplayed = unplayedIds(dayFor);
  // 아직 오지 않은 날짜는 완료 처리 대상이 아닙니다.
  // 실수로 누르면 방송도 안 한 곡이 "방송 완료"로 남고, 재방송 경고까지 잘못 붙습니다.
  const dayCanComplete = Boolean(dayFor) && dayFor <= todayKey;

  return (
    <div>
      <div style={styles.calendarHeader}>
        <button style={styles.linkButton} onClick={() => setMonthCursor(new Date(year, month - 1, 1))}>
          ← 이전 달
        </button>
        <span style={styles.calendarTitle}>
          {year}년 {month + 1}월
        </span>
        <button style={styles.linkButton} onClick={() => setMonthCursor(new Date(year, month + 1, 1))}>
          다음 달 →
        </button>
      </div>

      <div style={styles.calendarToolRow}>
        <p style={{ ...styles.calendarHint, margin: 0, flex: 1, minWidth: 220 }}>
          날짜 칸을 누르면 그 날 방송 목록과 곡 배정 창이 열립니다.
          지난 날짜에 완료 처리가 안 된 곡이 있으면 칸에 <b>완료</b> 버튼이 바로 나타납니다.
        </p>
        <button style={styles.calendarAdjustButton} onClick={() => setAdjustOpen(true)}>
          일정 조정
        </button>
      </div>

      {adjustOpen && (
        <ScheduleAdjustModal
          calendar={calendar}
          adminFetch={adminFetch}
          isMobile={isMobile}
          onClose={() => setAdjustOpen(false)}
          onApplied={onCalendarChange}
        />
      )}

      <div style={styles.calendarGrid}>
        {WEEKDAYS.map((w) => (
          <div key={w} style={styles.calendarWeekday}>{w}</div>
        ))}
        {cells.map((day, idx) => {
          if (day === null)
            return <div key={idx} style={{ ...styles.calendarCellEmpty, minHeight: cellMinHeight }} />;
          const key = dateKey(day);
          // 학사일정 기준 방송 여부. 방학·공휴일 칸에 곡을 배정하면 그 곡은 그냥 안 나갑니다.
          const school = classifyDate(key, overrides);
          const songs = dedupeBySong(rawByDate[key] || []);
          const pending = unplayedIds(key).length;
          const isToday = key === todayKey;
          const isPast = key < todayKey;
          // 지난 날짜(또는 오늘)에 아직 안 끝난 곡이 남아 있으면 그 자리에서 처리하게 합니다.
          const showDone = pending > 0 && key <= todayKey;
          // 모바일에서는 칸 폭이 50px 남짓이라 곡 제목이 "어…"까지밖에 안 들어갑니다.
          // 읽히지 않는 글자 대신 점으로 "몇 곡이, 끝났는지 아닌지"만 보여주고,
          // 제목은 칸을 눌러 열리는 창에서 읽게 합니다.
          const visible = isMobile ? [] : songs.slice(0, 3);

          return (
            <div
              key={idx}
              style={{
                ...styles.calendarCell,
                minHeight: cellMinHeight,
                ...(!school.broadcast ? styles.calendarCellClosed : {}),
                ...(isToday ? styles.calendarCellToday : {}),
                ...(showDone && !isToday ? styles.calendarCellOverdue : {}),
                ...(isPast && !showDone ? styles.calendarCellPast : {}),
              }}
              title={school.broadcast ? school.caution || "" : `방송 없음 · ${school.reason}`}
              onClick={() => setDayFor(key)}
            >
              <div style={styles.calendarDayRow}>
                <span style={{ ...styles.calendarDayNum, ...(isToday ? styles.calendarDayNumToday : {}) }}>
                  {day}
                </span>
                {songs.length > 0 && <span style={styles.calendarDayCount}>{songs.length}</span>}
              </div>

              {/* 방송이 없는 날은 왜 없는지를 칸 안에 적어 둡니다.
                  모바일은 칸 폭이 좁아 글자가 잘리므로 title 속성으로만 남깁니다. */}
              {!isMobile && !school.broadcast && (
                <div style={styles.calendarClosedTag}>{school.reason}</div>
              )}
              {!isMobile && school.broadcast && school.caution && (
                <div style={styles.calendarCautionTag}>{school.caution}</div>
              )}

              {isMobile ? (
                songs.length > 0 && (
                  <div style={styles.calendarDotRow}>
                    {songs.slice(0, 6).map((s) => (
                      <span
                        key={s.id}
                        style={{
                          ...styles.calendarDot,
                          ...(s.status === "played" ? styles.calendarDotPlayed : {}),
                        }}
                      />
                    ))}
                  </div>
                )
              ) : (
                <>
                  {visible.map((s) => (
                    <div key={s.id} style={styles.calendarSongTag} title={`${s.title} - ${s.artist}`}>
                      {s.status === "played" ? "✓ " : ""}
                      {s.title}
                    </div>
                  ))}
                  {songs.length > visible.length && (
                    <div style={styles.calendarMoreTag}>+{songs.length - visible.length}</div>
                  )}
                </>
              )}

              {showDone && (
                <button
                  style={{
                    ...styles.calendarDoneButton,
                    // 오늘은 "밀린 것"이 아니라 정상 흐름이라 경고색을 쓰지 않습니다.
                    ...(isToday ? styles.calendarDoneButtonToday : {}),
                  }}
                  onClick={(e) => {
                    // 칸 클릭(=창 열기)까지 같이 일어나면 처리하자마자 창이 뜹니다.
                    e.stopPropagation();
                    onUpdate(unplayedIds(key), { status: "played" });
                  }}
                >
                  완료
                </button>
              )}
            </div>
          );
        })}
      </div>

      {dayFor && (
        <div style={styles.modalOverlay} onClick={() => setDayFor(null)}>
          <div style={styles.modalBox} onClick={(e) => e.stopPropagation()}>
            <div style={styles.modalHead}>
              <h3 style={styles.modalTitle}>{friendlyDate(dayFor)}</h3>
              {/* 곡을 고르기 직전이 방송 여부를 알려야 할 가장 중요한 순간입니다.
                  달력 칸에만 표시하면 창을 연 뒤에는 안 보입니다. */}
              {!classifyDate(dayFor, overrides).broadcast && (
                <span style={styles.queueDayClosed}>
                  방송 없음 · {classifyDate(dayFor, overrides).reason}
                </span>
              )}
              {classifyDate(dayFor, overrides).caution && (
                <span style={styles.queueDayCaution}>{classifyDate(dayFor, overrides).caution}</span>
              )}
              {relativeDayLabel(dayFor, todayKey) && (
                <span style={styles.queueDayBadge}>{relativeDayLabel(dayFor, todayKey)}</span>
              )}
              <button style={styles.modalClose} onClick={() => setDayFor(null)}>
                닫기
              </button>
            </div>

            <div style={styles.modalSectionLabel}>이 날 방송</div>
            {daySongs.length === 0 ? (
              <EmptyNote>아직 배정된 곡이 없습니다.</EmptyNote>
            ) : (
              <ul style={styles.modalList}>
                {daySongs.map((r) => (
                  <li key={r.id} style={styles.modalSongRow}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={styles.queueTitle}>{r.title}</div>
                      <div style={styles.songMeta}>
                        {r.artist} · {r.status === "played" ? "방송 완료" : "방송 예정"}
                      </div>
                    </div>
                    {r.status === "scheduled" && dayCanComplete && (
                      <button
                        style={styles.rowButton}
                        onClick={() => onUpdate(sameSongIds(dayRaw, r), { status: "played" })}
                      >
                        방송 완료
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {dayCanComplete && dayUnplayed.length > 1 && (
              <button
                style={styles.modalWideButton}
                onClick={() => onUpdate(dayUnplayed, { status: "played" })}
              >
                이 날 {daySongs.filter((s) => s.status === "scheduled").length}곡 전체 방송 완료
              </button>
            )}

            {!dayCanComplete && daySongs.length > 0 && (
              <EmptyNote>방송이 나간 뒤에 완료 처리 버튼이 생깁니다.</EmptyNote>
            )}

            <div style={styles.modalSectionLabel}>이 날짜에 곡 배정</div>
            {approvedGroups.length === 0 ? (
              <EmptyNote>
                배정할 승인곡이 없습니다. 목록 탭에서 신청을 먼저 승인해 주세요.
              </EmptyNote>
            ) : (
              <>
                {approvedGroups.length > 1 && (
                  <SortBar value={pickerSort} onChange={setPickerSort} />
                )}
                <ul style={styles.modalList}>
                  {approvedGroups.map((g) => (
                    <li key={g[0].id} style={styles.modalSongRow}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={styles.queueTitle}>{g[0].title}</div>
                        <div style={styles.songMeta}>
                          {g[0].artist}
                          {g.length > 1 ? ` · ${g.length}명이 신청` : ""}
                        </div>
                      </div>
                      <button
                        style={styles.scheduleButton}
                        onClick={() => {
                          onUpdate(g.map((x) => x.id), {
                            status: "scheduled",
                            scheduledDate: dayFor,
                          });
                          setDayFor(null);
                        }}
                      >
                        배정
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}


// ---------------------------------------------------------------------------
// AI 자동심사 탭
// ---------------------------------------------------------------------------
//
// 대시보드에서 떼어낸 이유: 실행·설정·판정 관리가 한 패널에 다 들어가니 설명 문장만
// 길어지고, 정작 방송부가 조정해야 하는 값(분당 요청 수, 한 요청당 곡 수)은 손댈 수가
// 없었습니다. 무료 한도에 걸리는 건 그 값들을 못 만져서 생기는 문제입니다.

// 모델 목록을 코드에 박지 않습니다. OpenRouter 카탈로그는 수시로 바뀌어서,
// 하드코딩해 두면 없어진 이름이 남아 404가 나고 그때 무엇으로 바꿔야 할지 알 수가 없습니다.
// 대신 "목록 불러오기"로 실제 쓸 수 있는 모델을 받아 옵니다.

function AiScreeningView({ adminFetch, screening, onReload, isMobile }) {
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [filter, setFilter] = useState("warn");
  const [confirmReset, setConfirmReset] = useState(null);
  // "남은 곡 전부"를 눌렀을 때 한 번의 실행으로 안 끝나면 이어서 돌립니다.
  // 45초마다 버튼을 다시 누르게 하는 건 208곡짜리 작업에서 할 짓이 아닙니다.
  const [progress, setProgress] = useState(null);
  const [models, setModels] = useState(null);
  const [modelsBusy, setModelsBusy] = useState(false);
  const [spent, setSpent] = useState(0);
  const stopRef = useRef(false);

  async function loadModels() {
    setModelsBusy(true);
    setMessage(null);
    try {
      const out = await adminFetch("/api/admin/screen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "listModels" }),
      });
      if (!out.ok) throw new Error(out.error || "모델 목록을 못 받았습니다.");
      setModels(out.models || []);
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    } finally {
      setModelsBusy(false);
    }
  }

  // 서버에서 받은 설정을 편집용으로 한 번만 복사합니다.
  useEffect(() => {
    if (screening?.settings && !draft) setDraft(screening.settings);
  }, [screening, draft]);

  if (!screening) return <p style={styles.hint}>불러오는 중…</p>;

  if (!screening.enabled) {
    return (
      <div style={styles.aiPanel}>
        <h2 style={styles.aiSectionTitle}>AI 자동심사</h2>
        <p style={styles.aiLead}>
          <b>OPENROUTER_API_KEY</b>가 서버에 설정되지 않아 기능이 꺼져 있습니다.
          openrouter.ai/keys 에서 키를 발급해 Vercel 환경변수에 넣고 재배포하면 켜집니다.
        </p>
      </div>
    );
  }

  const s = draft || screening.settings;
  // 서버가 준 추정치는 "저장된 설정" 기준입니다. 화면에서 값을 만지는 동안에도
  // 비용이 따라 움직여야 하므로, 같은 공식을 여기서 한 번 더 돕니다.
  // (공식이 두 곳에 있는 건 부담이지만, 저장해야만 비용이 보이는 것보다 낫습니다.)
  const est = estimateFor(s, screening.unscreened, screening.estimate);
  const dirty = draft && JSON.stringify(draft) !== JSON.stringify(screening.settings);

  function setField(key, value) {
    setDraft((d) => ({ ...(d || screening.settings), [key]: value }));
  }

  function applyPreset(patch) {
    setDraft((d) => ({ ...(d || screening.settings), ...patch }));
  }

  // 지금 값이 어느 프리셋과 같은지 표시하기 위한 비교.
  // 프리셋이 건드리는 항목만 봅니다(모델은 프리셋이 정하지 않습니다).
  function matchesPreset(current, patch) {
    return Object.entries(patch).every(([k, v]) => String(current?.[k]) === String(v));
  }

  async function saveSettings() {
    setBusy(true);
    setMessage(null);
    try {
      const out = await adminFetch("/api/admin/screen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "saveSettings", settings: draft }),
      });
      setDraft(out.settings);
      setMessage({ type: "ok", text: "설정을 저장했습니다." });
      await onReload();
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function runOnce(limit) {
    return adminFetch("/api/admin/screen", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "run", limit }),
    });
  }

  // 남은 곡이 없어질 때까지(또는 멈춤/한도 초과까지) 이어서 실행합니다.
  async function runAll() {
    stopRef.current = false;
    setBusy(true);
    setMessage(null);
    let done = 0;
    let rounds = 0;
    let spentUsd = 0;
    setSpent(0);
    try {
      for (;;) {
        if (stopRef.current) {
          setMessage({
            type: "ok",
            text: `중단했습니다 · ${done}곡 심사 완료${spentUsd ? ` · 이번 비용 $${spentUsd.toFixed(3)}` : ""}`,
          });
          break;
        }
        rounds += 1;
        setProgress({ done, round: rounds });
        const out = await runOnce(undefined);
        done += out.screened || 0;
        spentUsd += out.cost || 0;
        setSpent(spentUsd);
        setProgress({ done, round: rounds });

        if (out.errors?.length) {
          setMessage({ type: "error", text: `${done}곡 처리 후 중단 · ${out.errors[0]}` });
          break;
        }
        if (out.rateLimited) {
          setMessage({
            type: "error",
            text: `${done}곡까지 하고 무료 한도에 걸렸습니다. 아래 설정에서 분당 요청 수를 낮추거나, 내일 다시 이어서 해 주세요.`,
          });
          break;
        }
        if (!out.remaining) {
          setMessage({
            type: "ok",
            text: `${done}곡 심사 완료 · 남은 곡 없음${spentUsd ? ` · 이번 비용 $${spentUsd.toFixed(3)}` : ""}`,
          });
          break;
        }
        // stoppedEarly면 시간이 모자라 끊긴 것뿐이라 그대로 다음 회차로 넘어갑니다.
      }
    } catch (err) {
      setMessage({ type: "error", text: `${done}곡 처리 후 실패 · ${err.message}` });
    } finally {
      setProgress(null);
      setBusy(false);
      await onReload();
    }
  }

  async function testConnection() {
    setBusy(true);
    setMessage(null);
    try {
      const out = await adminFetch("/api/admin/screen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "diagnose" }),
      });
      const d = out.diagnosis || {};
      if (!d.ok) {
        setMessage({ type: "error", text: `모델 ${d.model || "?"} · ${d.error || d.reason || "알 수 없는 실패"}` });
      } else if (d.grounded && !d.citedCount) {
        // 이게 없으면 "판정은 나왔는데 사실 추측이었다"를 알아챌 방법이 없습니다.
        setMessage({
          type: "error",
          text: "연결은 되지만 검색 결과가 하나도 붙지 않았습니다 — 이 상태로 심사하면 근거 없는 추측이 쌓입니다. 다른 모델로 바꿔 보세요.",
        });
      } else {
        const cost = typeof d.cost === "number" && d.cost > 0 ? ` · 이번 호출 $${d.cost.toFixed(4)}` : "";
        setMessage({
          type: "ok",
          text: d.grounded
            ? `정상 · 모델 ${d.model} · 검색 결과 ${d.citedCount}건 (${(d.sources || []).slice(0, 2).map((x) => hostOf(x.url)).join(" / ")})${cost}`
            : `정상 · 모델 ${d.model} · 검색 꺼짐(추측 모드)${cost}`,
        });
      }
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  }

  // 곡 하나만 다시 심사: 판정을 지우면 다음 실행에서 대상에 들어갑니다.
  async function rescreenOne(key) {
    setBusy(true);
    setMessage(null);
    try {
      await adminFetch("/api/admin/screen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resetScreenings", scope: "one", songKey: key }),
      });
      setMessage({ type: "ok", text: "판정을 지웠습니다. 다음 심사에서 다시 봅니다." });
      await onReload();
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function resetScreenings(scope) {
    setBusy(true);
    setMessage(null);
    try {
      const out = await adminFetch("/api/admin/screen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resetScreenings", scope }),
      });
      setMessage({
        type: "ok",
        text: scope === "keepLegacy"
          ? `${out.updated ?? 0}건을 그대로 쓰기로 표시했습니다.`
          : `${out.deleted ?? 0}건을 지웠습니다. 다시 심사 대상이 됩니다.`,
      });
      setConfirmReset(null);
      await onReload();
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  }

  const rows = (screening.screenings || []).filter((r) => {
    if (filter === "all") return true;
    if (filter === "legacy") return !r.grounded;
    return r.grounded && r.verdict === filter;
  });

  return (
    <div style={styles.aiWrap}>
      {message && (
        <div
          style={{
            ...styles.messageBox,
            border: `1px solid ${message.type === "error" ? "var(--ad-red)" : "var(--ad-accent)"}`,
            color: message.type === "error" ? "var(--ad-red-deep)" : "var(--ad-accent-deep)",
          }}
        >
          {message.text}
        </div>
      )}

      {/* ── 실행 ─────────────────────────────────────────────────────── */}
      <section style={styles.aiPanel}>
        <div style={styles.aiPanelHead}>
          <h2 style={styles.aiSectionTitle}>심사 실행</h2>
          <span style={styles.aiBadge}>{screening.model}</span>
        </div>

        <div style={{ ...styles.aiStatRow, gridTemplateColumns: isMobile ? "1fr 1fr" : "repeat(4, 1fr)" }}>
          <AiStat label="심사 안 됨" value={screening.unscreened} tone={screening.unscreened ? "warn" : "muted"} />
          <AiStat label="부적절" value={screening.counts.block} tone="bad" />
          <AiStat label="확인 권장" value={screening.counts.warn} tone="warn" />
          <AiStat label="문제 없음" value={screening.counts.ok} tone="ok" />
        </div>

        {screening.unscreened > 0 && (
          <p style={styles.aiLead}>
            지금 설정이면 <b>{est.requests}회 요청</b> · 약{" "}
            <b>{Math.ceil(est.estimatedSeconds / 60)}분</b> 걸립니다.
            {est.searches > 0 && (
              <>
                {" "}검색비 약 <b>${est.searchCostUsd}</b>
                {est.resultsPerRequest > 10 && (
                  <span style={{ color: "var(--ad-amber-deep)" }}>
                    {" "}(요청당 결과 {est.resultsPerRequest}개 — 10개 초과분에 추가 요금)
                  </span>
                )}
              </>
            )}
            <br />
            <span style={styles.aiMuted}>
              {s.groundingSource === "web"
                ? "웹 검색은 요청당 과금입니다(약 $0.007). 모델 토큰값은 별도이며, 실제 총액은 실행 후 표시됩니다."
                : s.groundingSource === "free"
                ? "위키백과에서 직접 가져오므로 검색비가 없습니다. 무료(:free) 모델을 고르면 총 비용이 0원입니다."
                : "자료 없이 판정합니다. 검색비는 없지만 신청 카드에 근거(출처)가 붙지 않습니다."}
            </span>
          </p>
        )}

        <div style={styles.aiButtonRow}>
          <button
            style={styles.aiPrimaryButton}
            disabled={busy || screening.unscreened === 0}
            onClick={runAll}
          >
            {busy && progress
              ? `심사 중… ${progress.done}곡 완료${spent ? ` ($${spent.toFixed(3)})` : ""}`
              : screening.unscreened > 0
              ? `남은 ${screening.unscreened}곡 전부 심사`
              : "심사할 새 곡 없음"}
          </button>
          {busy && progress && (
            <button style={styles.aiGhostButton} onClick={() => (stopRef.current = true)}>
              멈추기
            </button>
          )}
          <button style={styles.aiGhostButton} disabled={busy} onClick={testConnection}>
            연결 테스트
          </button>
        </div>

        {screening.legacy > 0 && (
          <div style={styles.aiLegacyBox}>
            <b>구버전 판정 {screening.legacy}건</b> — 검색 없이 추측으로 낸 값이라 신청 카드에는
            표시하지 않습니다. 위에서 심사를 돌리면 검색으로 다시 봅니다.
            <div style={styles.aiButtonRow}>
              <button
                style={styles.aiGhostButton}
                disabled={busy}
                onClick={() => setConfirmReset("keepLegacy")}
              >
                다시 안 하고 그대로 쓰기
              </button>
              <button
                style={styles.aiGhostButton}
                disabled={busy}
                onClick={() => setConfirmReset("legacy")}
              >
                구버전 판정 지우기
              </button>
            </div>
          </div>
        )}
      </section>

      {/* ── 설정 ─────────────────────────────────────────────────────── */}
      <section style={styles.aiPanel}>
        <h2 style={styles.aiSectionTitle}>설정</h2>
        <div style={styles.aiPresetRow}>
          {Object.entries(AI_PRESETS).map(([key, preset]) => (
            <button
              key={key}
              style={{
                ...styles.aiPresetButton,
                ...(matchesPreset(s, preset.settings) ? styles.aiPresetButtonActive : {}),
              }}
              onClick={() => applyPreset(preset.settings)}
              title={preset.hint}
            >
              <span style={styles.aiPresetLabel}>{preset.label}</span>
              <span style={styles.aiPresetHint}>{preset.hint}</span>
            </button>
          ))}
        </div>

        <div style={{ ...styles.aiFormGrid, gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr" }}>
          <label style={styles.aiField}>
            <span style={styles.aiFieldLabel}>모델</span>
            {models ? (
              <select
                value={models.some((m) => m.id === s.model) ? s.model : "__custom"}
                disabled={screening.modelLockedByEnv}
                onChange={(e) => e.target.value !== "__custom" && setField("model", e.target.value)}
                style={styles.aiInput}
              >
                {!models.some((m) => m.id === s.model) && (
                  <option value="__custom">{s.model} (목록에 없음)</option>
                )}
                {models.slice(0, 120).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id}
                    {m.free ? " · 무료" : ` · $${m.inPerM}/$${m.outPerM} per 1M`}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={s.model}
                disabled={screening.modelLockedByEnv}
                onChange={(e) => setField("model", e.target.value)}
                placeholder="google/gemini-2.5-flash-lite"
                style={styles.aiInput}
              />
            )}
            <div style={styles.aiButtonRow}>
              <button style={styles.aiGhostButton} disabled={busy || modelsBusy} onClick={loadModels}>
                {modelsBusy ? "불러오는 중…" : models ? `목록 새로고침 (${models.length}개)` : "모델 목록 불러오기"}
              </button>
              {models && (
                <button style={styles.aiGhostButton} onClick={() => setModels(null)}>
                  직접 입력
                </button>
              )}
            </div>
            {screening.modelLockedByEnv ? (
              <span style={styles.aiFieldHint}>환경변수 OPENROUTER_MODEL이 설정돼 있어 여기서 못 바꿉니다.</span>
            ) : (
              <span style={styles.aiFieldHint}>
                싼 순서로 정렬됩니다. 분류 작업이라 비싼 모델을 쓸 이유가 없습니다.
                무료(:free) 모델은 분당·하루 한도가 낮아 200곡을 한 번에 돌리기 어렵습니다.
              </span>
            )}
          </label>

          <label style={styles.aiField}>
            <span style={styles.aiFieldLabel}>예비 모델 (최대 3개)</span>
            {models ? (
              <select
                value=""
                onChange={(e) => {
                  const v = e.target.value;
                  if (!v) return;
                  const cur = s.fallbackModels || [];
                  if (v === s.model || cur.includes(v) || cur.length >= 3) return;
                  setField("fallbackModels", [...cur, v]);
                }}
                style={styles.aiInput}
              >
                <option value="">+ 예비 모델 추가</option>
                {models
                  .filter((m) => m.id !== s.model && !(s.fallbackModels || []).includes(m.id))
                  .slice(0, 120)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                      {m.free ? " · 무료" : ` · $${m.inPerM}/$${m.outPerM} per 1M`}
                    </option>
                  ))}
              </select>
            ) : (
              <span style={styles.aiFieldHint}>모델 목록을 먼저 불러오면 여기서 고를 수 있습니다.</span>
            )}
            {(s.fallbackModels || []).length > 0 && (
              <div style={styles.aiChipRow}>
                {s.fallbackModels.map((m, i) => (
                  <span key={m} style={styles.aiChip}>
                    {i + 1}. {m}
                    <button
                      style={styles.aiChipRemove}
                      onClick={() =>
                        setField("fallbackModels", s.fallbackModels.filter((x) => x !== m))
                      }
                      aria-label="제거"
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            )}
            <span style={styles.aiFieldHint}>
              첫 모델이 하루 한도에 걸리거나 공급자가 죽으면 순서대로 넘어갑니다.
              무료(:free) 모델은 하루 50회(크레딧 $10 이상이면 1,000회)라, 여러 개 걸어 두면
              하나가 막혀도 심사가 멈추지 않습니다.
            </span>
          </label>

          <label style={styles.aiField}>
            <span style={styles.aiFieldLabel}>한 요청당 곡 수</span>
            <input
              type="number"
              min={1}
              max={20}
              value={s.batchSize}
              onChange={(e) => setField("batchSize", e.target.value)}
              style={styles.aiInput}
            />
            <span style={styles.aiFieldHint}>
              크게 잡을수록 요청 수가 줄어 한도에 덜 걸립니다. 너무 크면(10 이상) 뒤쪽 곡 판정이 부실해집니다.
            </span>
          </label>

          <label style={styles.aiField}>
            <span style={styles.aiFieldLabel}>분당 요청 수</span>
            <input
              type="number"
              min={1}
              max={300}
              value={s.rpm}
              onChange={(e) => setField("rpm", e.target.value)}
              style={styles.aiInput}
            />
            <span style={styles.aiFieldHint}>
              429가 나면 낮추세요. 무료(:free) 모델은 분당 20회 안팎, 유료 모델은 충전한 크레딧에 따라 더 열립니다.
            </span>
          </label>

          <label style={styles.aiField}>
            <span style={styles.aiFieldLabel}>곡당 검색 결과 수</span>
            <input
              type="number"
              min={1}
              max={5}
              value={s.webResultsPerSong}
              onChange={(e) => setField("webResultsPerSong", e.target.value)}
              disabled={s.groundingSource !== "web"}
              style={styles.aiInput}
            />
            <span style={styles.aiFieldHint}>
              {s.groundingSource === "web"
                ? "한 요청에 받는 검색 결과는 10개까지 기본 요금에 포함되고, 넘으면 1개당 $0.001이 붙습니다. 가사 페이지 하나만 잡혀도 판정에는 대개 충분합니다."
                : "웹 검색(유료)을 골랐을 때만 쓰입니다."}
            </span>
          </label>

          <label style={styles.aiField}>
            <span style={styles.aiFieldLabel}>한 번에 최대 곡 수</span>
            <input
              type="number"
              min={1}
              max={500}
              value={s.maxPerRun}
              onChange={(e) => setField("maxPerRun", e.target.value)}
              style={styles.aiInput}
            />
            <span style={styles.aiFieldHint}>한 번 실행에서 처리할 최대 곡 수. 비용이 한 번에 크게 나가는 걸 막는 상한입니다.</span>
          </label>
        </div>

        <div style={styles.aiFieldLabel}>판정 근거를 어디서 가져올까요</div>
        <div style={styles.aiSourceRow}>
          {[
            {
              key: "free",
              title: "위키백과 (무료)",
              desc: "우리가 곡 문서를 직접 가져와 근거로 씁니다. 돈이 안 듭니다. 위키 문서가 없는 곡은 '확인 불가'로 나옵니다.",
            },
            {
              key: "web",
              title: "웹 검색 (유료)",
              desc: "OpenRouter가 웹을 검색합니다. 가사까지 닿아 가장 정확하지만 요청당 $0.007이 붙습니다.",
            },
            {
              key: "off",
              title: "끔",
              desc: "자료 없이 모델이 아는 대로만 판정합니다. 공짜지만 근거가 없어 카드에 출처가 안 붙습니다.",
            },
          ].map((opt) => (
            <label
              key={opt.key}
              style={{
                ...styles.aiSourceOption,
                ...(s.groundingSource === opt.key ? styles.aiSourceOptionActive : {}),
              }}
            >
              <input
                type="radio"
                name="groundingSource"
                checked={s.groundingSource === opt.key}
                onChange={() => setField("groundingSource", opt.key)}
              />
              <span style={{ minWidth: 0 }}>
                <b>{opt.title}</b>
                <span style={styles.aiFieldHint}>{opt.desc}</span>
              </span>
            </label>
          ))}
        </div>

        <label style={styles.aiToggleRow}>
          <input
            type="checkbox"
            checked={s.enabled}
            onChange={(e) => setField("enabled", e.target.checked)}
          />
          <span>
            <b>자동심사 사용</b>
            <span style={styles.aiFieldHint}>끄면 심사를 실행할 수 없습니다. 이미 나온 판정은 그대로 남습니다.</span>
          </span>
        </label>

        <div style={styles.aiButtonRow}>
          <button style={styles.aiPrimaryButton} disabled={busy || !dirty} onClick={saveSettings}>
            {dirty ? "설정 저장" : "저장됨"}
          </button>
          {dirty && (
            <button style={styles.aiGhostButton} onClick={() => setDraft(screening.settings)}>
              되돌리기
            </button>
          )}
          <button
            style={styles.aiGhostButton}
            disabled={busy}
            onClick={() => setDraft(screening.defaults)}
          >
            기본값으로
          </button>
        </div>
      </section>

      {/* ── 판정 관리 ────────────────────────────────────────────────── */}
      <section style={styles.aiPanel}>
        <div style={styles.aiPanelHead}>
          <h2 style={styles.aiSectionTitle}>판정 결과</h2>
          <span style={styles.aiBadge}>{rows.length}곡</span>
        </div>

        <div style={styles.aiFilterRow}>
          {[
            { key: "warn", label: "확인 권장" },
            { key: "block", label: "부적절" },
            { key: "ok", label: "문제 없음" },
            { key: "legacy", label: `구버전 ${screening.legacy}` },
            { key: "all", label: "전체" },
          ].map((f) => (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              style={{
                ...styles.aiFilterButton,
                ...(filter === f.key ? styles.aiFilterButtonActive : {}),
              }}
            >
              {f.label}
            </button>
          ))}
        </div>

        {rows.length === 0 ? (
          <EmptyNote>해당하는 판정이 없습니다.</EmptyNote>
        ) : (
          <ul style={styles.aiList}>
            {rows.slice(0, 200).map((r) => (
              <li key={r.song_key} style={styles.aiRow}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={styles.aiRowTitle}>
                    <span style={styles.aiRowName}>{r.title}</span>
                    <span
                      style={{
                        ...styles.aiVerdictTag,
                        ...(r.verdict === "block"
                          ? { background: "var(--ad-red-soft)", color: "var(--ad-red-deep)" }
                          : r.verdict === "warn"
                          ? { background: "var(--ad-amber-soft)", color: "var(--ad-amber-deep)" }
                          : { background: "var(--ad-accent-soft)", color: "var(--ad-accent-deep)" }),
                      }}
                    >
                      {r.verdict === "block" ? "부적절" : r.verdict === "warn" ? "확인 권장" : "문제 없음"}
                    </span>
                    {!r.grounded && <span style={styles.aiLegacyTag}>구버전 · 표시 안 됨</span>}
                  </div>
                  <div style={styles.aiRowMeta}>
                    {r.artist}
                    {r.reason ? ` · ${r.reason}` : ""}
                  </div>
                  {r.sources?.length > 0 && (
                    <div style={styles.aiRowSources}>
                      {r.sources.slice(0, 3).map((src, i) => (
                        <a
                          key={src.url || i}
                          href={src.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={styles.aiRowSourceLink}
                          title={src.url}
                        >
                          {src.title || hostOf(src.url)}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
                <button style={styles.aiRowButton} disabled={busy} onClick={() => rescreenOne(r.song_key)}>
                  다시 심사
                </button>
              </li>
            ))}
          </ul>
        )}

        {rows.length > 200 && <EmptyNote>외 {rows.length - 200}곡 더 있습니다.</EmptyNote>}

        <div style={styles.aiDangerRow}>
          <button style={styles.aiDangerButton} disabled={busy} onClick={() => setConfirmReset("all")}>
            판정 기록 전체 삭제
          </button>
        </div>
      </section>

      {confirmReset && (
        <div style={styles.modalOverlay} onClick={() => setConfirmReset(null)}>
          <div style={styles.modalBox} onClick={(e) => e.stopPropagation()}>
            <h3 style={styles.modalTitle}>
              {confirmReset === "keepLegacy" ? "구버전 판정을 그대로 쓸까요?" : "정말 지울까요?"}
            </h3>
            <p style={styles.aiLead}>
              {confirmReset === "keepLegacy"
                ? `구버전 판정 ${screening.legacy}건을 "검색으로 확인한 것"으로 표시합니다. 다시 심사하지 않고 지금 값을 그대로 쓰며, 신청 카드에도 다시 표시됩니다. 근거(출처)는 없는 상태로 남습니다.`
                : confirmReset === "legacy"
                ? `구버전 판정 ${screening.legacy}건을 지웁니다. 다음 심사에서 검색으로 다시 봅니다.`
                : "모든 판정 기록을 지웁니다. 전체 곡을 처음부터 다시 심사해야 하고, 그만큼 무료 한도를 씁니다."}
            </p>
            <div style={styles.aiButtonRow}>
              <button
                style={styles.aiDangerButton}
                disabled={busy}
                onClick={() => resetScreenings(confirmReset)}
              >
                {busy ? "처리 중…" : "실행"}
              </button>
              <button style={styles.aiGhostButton} onClick={() => setConfirmReset(null)}>
                취소
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// lib/aiSettings.js의 quotaEstimate와 같은 공식입니다.
// 검색 요금: 요청당 $0.007(결과 10개 포함), 초과분 1개당 $0.001.
function estimateFor(settings, songCount, fallback) {
  const batchSize = Number(settings?.batchSize) || 1;
  const rpm = Number(settings?.rpm) || 1;
  const perSong = Number(settings?.webResultsPerSong) || 1;
  if (!songCount) return fallback;

  const requests = Math.ceil(songCount / batchSize);
  const resultsPerRequest = Math.min(20, Math.max(3, batchSize * perSong));
  const perRequestUsd = 0.007 + Math.max(0, resultsPerRequest - 10) * 0.001;

  return {
    requests,
    searches: settings?.grounded ? requests : 0,
    searchCostUsd: settings?.grounded ? Math.round(requests * perRequestUsd * 1000) / 1000 : 0,
    resultsPerRequest,
    estimatedSeconds: Math.ceil((requests / rpm) * 60),
  };
}

function AiStat({ label, value, tone }) {
  const color = {
    bad: "var(--ad-red-deep)",
    warn: "var(--ad-amber-deep)",
    ok: "var(--ad-accent-deep)",
    muted: "var(--ad-mute)",
  }[tone];
  return (
    <div style={styles.aiStat}>
      <span style={styles.aiStatLabel}>{label}</span>
      <span style={{ ...styles.aiStatValue, color }}>{value}</span>
    </div>
  );
}


// ---------------------------------------------------------------------------
// 일정 조정
// ---------------------------------------------------------------------------
//
// 하는 일 두 가지:
//   1) 방학 중에도 등교하는 기간(겨울방학 방과후 등)을 등록합니다.
//      학사일정표에는 "방학"이라 코드가 막고 있는데 실제로는 학교에 오는 기간입니다.
//   2) "이 날은 방송 없음"으로 체크한 날을 빼고 예정곡을 뒤로 한 칸씩 밉니다.
//
// 미리보기를 먼저 보여주는 이유: 곡 수십 개의 날짜가 한 번에 바뀌는 작업입니다.
// 무엇이 어디로 가는지 보지 않고 누르게 하면, 되돌리려면 일일이 손으로 고쳐야 합니다.

function ScheduleAdjustModal({ calendar, adminFetch, isMobile, onClose, onApplied }) {
  const [ranges, setRanges] = useState(() => calendar?.overrides?.extraBroadcastRanges || []);
  const [skip, setSkip] = useState(() => ({ ...(calendar?.overrides?.skipDays || {}) }));
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [songsPerDay, setSongsPerDay] = useState(2);
  // 빈칸을 메우며 처음부터 다시 채울지. 곡이 앞당겨질 수 있어 기본은 꺼 둡니다.
  const [compact, setCompact] = useState(false);

  if (!calendar) {
    return (
      <div style={styles.modalOverlay} onClick={onClose}>
        <div style={styles.modalBox} onClick={(e) => e.stopPropagation()}>
          <p style={styles.hint}>학사일정을 불러오는 중…</p>
        </div>
      </div>
    );
  }

  const days = calendar.days || [];
  // 체크 상태가 바뀌면 이전 미리보기는 더 이상 맞지 않습니다.
  function toggleDay(date, reason) {
    setPreview(null);
    setSkip((prev) => {
      const next = { ...prev };
      if (next[date]) delete next[date];
      else next[date] = reason || "방송부 지정";
      return next;
    });
  }

  function setPlan(setter) {
    setPreview(null);
    setter();
  }

  function updateRange(i, field, value) {
    setPreview(null);
    setRanges((prev) => prev.map((r, idx) => (idx === i ? { ...r, [field]: value } : r)));
  }

  function addRange() {
    setPreview(null);
    setRanges((prev) => [...prev, { name: "겨울방학 방과후", start: "", end: "" }]);
  }

  function removeRange(i) {
    setPreview(null);
    setRanges((prev) => prev.filter((_, idx) => idx !== i));
  }

  const validRanges = ranges.filter((r) => r.start && r.end && r.start <= r.end);

  async function runPreview() {
    setBusy(true);
    setMessage(null);
    try {
      const out = await adminFetch("/api/admin/calendar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "preview",
          skipDays: skip,
          extraBroadcastRanges: validRanges,
          songsPerDay,
          compact,
        }),
      });
      setPreview(out);
      if (!out.moves.length) {
        setMessage({ type: "ok", text: "옮길 곡이 없습니다. 지금 배정 그대로 괜찮습니다." });
      }
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    setBusy(true);
    setMessage(null);
    try {
      const out = await adminFetch("/api/admin/calendar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply",
          skipDays: skip,
          extraBroadcastRanges: validRanges,
          songsPerDay,
          compact,
        }),
      });
      const parts = [`곡 ${out.movedSongs}개(신청 ${out.movedRequests}건) 이동`];
      if (out.unplaced?.length) parts.push(`자리를 못 찾은 곡 ${out.unplaced.length}개`);
      if (out.errors?.length) parts.push(out.errors[0]);
      setMessage({ type: out.errors?.length ? "error" : "ok", text: parts.join(" · ") });
      setPreview(null);
      await onApplied();
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  }

  const checkedCount = Object.keys(skip).length;

  return (
    <div style={styles.modalOverlay} onClick={onClose}>
      <div
        style={{ ...styles.modalBox, width: 620, maxHeight: "88vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={styles.modalHead}>
          <h3 style={styles.modalTitle}>일정 조정</h3>
          <button style={styles.modalClose} onClick={onClose}>닫기</button>
        </div>

        {message && (
          <div
            style={{
              ...styles.messageBox,
              border: `1px solid ${message.type === "error" ? "var(--ad-red)" : "var(--ad-accent)"}`,
              color: message.type === "error" ? "var(--ad-red-deep)" : "var(--ad-accent-deep)",
            }}
          >
            {message.text}
          </div>
        )}

        {/* ── 방학 중 등교 기간 ─────────────────────────────────────── */}
        {calendar.conflicts > 0 && (
          <div style={styles.adjustConflictBox}>
            <b>공휴일·주말에 잡혀 있는 곡이 {calendar.conflicts}일치 있습니다.</b>
            <br />
            그대로 두면 그 곡은 그냥 안 나갑니다. 아무것도 체크하지 않고 <b>미리보기</b>만
            눌러도 다음 방송일로 밀어냅니다.
          </div>
        )}

        <div style={styles.modalSectionLabel}>방학 중 등교 기간</div>
        <p style={styles.adjustLead}>
          학사일정표상 방학이지만 실제로는 학교에 오는 기간입니다(겨울방학 방과후 등).
          등록하면 그 기간 평일에도 곡을 배정할 수 있습니다. 주말·공휴일은 그대로 제외됩니다.
        </p>

        {ranges.length === 0 && <EmptyNote>등록된 기간이 없습니다.</EmptyNote>}
        {ranges.map((r, i) => (
          <div key={i} style={{ ...styles.adjustRangeRow, flexDirection: isMobile ? "column" : "row" }}>
            <input
              value={r.name}
              onChange={(e) => updateRange(i, "name", e.target.value)}
              placeholder="이름 (예: 겨울방학 방과후)"
              maxLength={40}
              style={{ ...styles.aiInput, flex: 1, minWidth: 0 }}
            />
            <input
              type="date"
              value={r.start}
              onChange={(e) => updateRange(i, "start", e.target.value)}
              style={{ ...styles.aiInput, flex: "none" }}
            />
            <input
              type="date"
              value={r.end}
              onChange={(e) => updateRange(i, "end", e.target.value)}
              style={{ ...styles.aiInput, flex: "none" }}
            />
            <button style={styles.adjustRemoveButton} onClick={() => removeRange(i)}>
              삭제
            </button>
          </div>
        ))}
        <button style={styles.aiGhostButton} onClick={addRange}>
          기간 추가
        </button>

        {/* ── 배치 규칙 ─────────────────────────────────────────────── */}
        <div style={styles.modalSectionLabel}>배치 규칙</div>
        <div style={styles.adjustRuleRow}>
          <label style={styles.adjustRuleField}>
            <span style={styles.aiFieldLabel}>하루에 몇 곡</span>
            <input
              type="number"
              min={1}
              max={10}
              value={songsPerDay}
              onChange={(e) => setPlan(() => setSongsPerDay(Number(e.target.value) || 1))}
              style={{ ...styles.aiInput, width: 90 }}
            />
          </label>
          <label style={styles.adjustCompactRow}>
            <input
              type="checkbox"
              checked={compact}
              onChange={(e) => setPlan(() => setCompact(e.target.checked))}
            />
            <span>
              <b>빈칸 없이 처음부터 다시 채우기</b>
              <span style={styles.aiFieldHint}>
                하루 1곡과 3곡이 뒤섞여 있으면 이걸 켜야 고르게 펴집니다.
                <b> 곡이 예정보다 앞당겨질 수 있습니다</b> — 끄면 뒤로 미는 것만 합니다.
              </span>
            </span>
          </label>
        </div>

        {/* ── 건너뛸 날 ─────────────────────────────────────────────── */}
        <div style={styles.modalSectionLabel}>이 날은 방송 없음</div>
        <p style={styles.adjustLead}>
          체크한 날에는 곡이 배정되지 않고, 그 뒤 곡들이 한 칸씩 밀립니다.
          <b> 앞으로 당겨지지는 않습니다</b> — 이미 잡힌 곡이 예정보다 일찍 나가는 일은 없습니다.
          <br />
          한글날처럼 <b>이미 공휴일인 날</b>은 체크할 필요가 없습니다. 곡이 잡혀 있으면
          <span style={{ color: "var(--ad-red-deep)" }}> ! 표시</span>로 나오고, 미리보기를 누르면 함께 밀려납니다.
        </p>

        {days.length === 0 ? (
          <EmptyNote>조정할 방송일이 없습니다.</EmptyNote>
        ) : (
          <div style={styles.adjustDayList}>
            {days.map((d) => {
              const checked = Boolean(skip[d.date]);
              // 이미 공휴일·주말인데 곡이 잡혀 있는 날. 체크로 건너뛸 대상이 아니라
              // (이미 방송이 없는 날이라) 밀어내야 하는 대상입니다.
              if (d.conflict) {
                return (
                  <div key={d.date} style={{ ...styles.adjustDayRow, ...styles.adjustDayRowConflict }}>
                    <span style={styles.adjustConflictMark}>!</span>
                    <span style={styles.adjustDayDate}>
                      {d.date.slice(5).replace("-", ".")} ({d.weekday})
                    </span>
                    <span style={styles.adjustDayMeta}>
                      {d.reason} · {d.songs}곡 배정됨 — 옮겨야 함
                    </span>
                  </div>
                );
              }
              return (
                <label
                  key={d.date}
                  style={{
                    ...styles.adjustDayRow,
                    ...(checked ? styles.adjustDayRowChecked : {}),
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleDay(d.date, d.caution)}
                  />
                  <span style={styles.adjustDayDate}>
                    {d.date.slice(5).replace("-", ".")} ({d.weekday})
                  </span>
                  <span style={styles.adjustDayMeta}>
                    {d.songs > 0 ? `${d.songs}곡 배정됨` : "비어 있음"}
                    {d.caution ? ` · ${d.caution}` : ""}
                    {checked && d.reason ? ` · ${d.reason}` : ""}
                  </span>
                </label>
              );
            })}
          </div>
        )}

        {/* ── 미리보기 ──────────────────────────────────────────────── */}
        {preview && preview.moves.length > 0 && (
          <>
            <div style={styles.modalSectionLabel}>이렇게 바뀝니다 · {preview.moves.length}곡</div>
            <div style={styles.adjustPreviewList}>
              {preview.moves.slice(0, 60).map((m, i) => (
                <div key={i} style={styles.adjustPreviewRow}>
                  <span style={styles.adjustPreviewTitle}>{m.title}</span>
                  <span style={styles.adjustPreviewDates}>
                    {m.oldDate.slice(5).replace("-", ".")}
                    <span style={styles.adjustArrow}> → </span>
                    <b>{m.newDate.slice(5).replace("-", ".")}</b>
                  </span>
                </div>
              ))}
              {preview.moves.length > 60 && (
                <EmptyNote>외 {preview.moves.length - 60}곡 더 있습니다.</EmptyNote>
              )}
            </div>
            {preview.unplaced?.length > 0 && (
              <div style={styles.adjustBlockBox}>
                <b>자리가 모자라 저장할 수 없습니다 — {preview.unplaced.length}곡</b>
                <br />
                학사일정에 남은 방송일이{" "}
                {preview.capacity ? `${preview.capacity.days}일(최대 ${preview.capacity.songs}곡)` : "부족"}
                뿐입니다. <b>하루 곡 수</b>를 늘리거나, 건너뛴 날을 줄이거나,
                방학 중 등교 기간을 더해 주세요.
                <br />
                <span style={styles.aiFieldHint}>
                  절반만 반영된 일정은 아무것도 안 한 것보다 나쁩니다. 자리가 다 나올 때까지 저장을 막습니다.
                </span>
              </div>
            )}
          </>
        )}

        <div style={styles.aiButtonRow}>
          <button style={styles.aiGhostButton} disabled={busy} onClick={runPreview}>
            {busy ? "계산 중…" : "미리보기"}
          </button>
          <button
            style={styles.aiPrimaryButton}
            disabled={busy || !preview || preview.unplaced?.length > 0}
            onClick={apply}
            title={
              preview
                ? preview.unplaced?.length
                  ? "자리가 모자란 곡이 있어 저장할 수 없습니다"
                  : ""
                : "먼저 미리보기로 결과를 확인해 주세요"
            }
          >
            {preview?.unplaced?.length
              ? "자리 부족 — 저장 불가"
              : preview?.moves?.length
              ? `${preview.moves.length}곡 옮기고 저장`
              : "저장"}
          </button>
        </div>
        <p style={styles.adjustFoot}>
          체크한 날({checkedCount}일)은 저장 후에도 계속 방송 없는 날로 유지됩니다.
          체크를 풀고 다시 저장하면 되돌아갑니다.
        </p>
      </div>
    </div>
  );
}


function BlocklistManager({ blocklist, adminFetch, onChange }) {
  const [newKeyword, setNewKeyword] = useState("");
  const [error, setError] = useState(null);

  async function addKeyword() {
    if (!newKeyword.trim()) return;
    setError(null);
    try {
      await adminFetch("/api/admin/blocklist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword: newKeyword.trim() }),
      });
      setNewKeyword("");
      onChange();
    } catch (err) {
      setError(err.message);
    }
  }

  async function removeKeyword(id) {
    setError(null);
    try {
      await adminFetch(`/api/admin/blocklist?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      onChange();
    } catch (err) {
      setError(`삭제에 실패했습니다: ${err.message}`);
    }
  }

  return (
    <div>
      <p style={styles.hint}>
        곡명/아티스트명에 포함되면 자동으로 "확인 필요" 표시가 붙는 키워드 사전입니다.
        가사 전체가 아닌 곡 제목·아티스트명만 검사합니다.
      </p>
      <div style={styles.scheduleRow}>
        <input
          value={newKeyword}
          onChange={(e) => setNewKeyword(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addKeyword()}
          maxLength={MAX_KEYWORD_LENGTH}
          placeholder="키워드 추가"
          style={styles.smallInput}
        />
        <button style={styles.approveButton} onClick={addKeyword}>
          추가
        </button>
      </div>
      {error && <p style={styles.errorText}>{error}</p>}
      {/* 입력줄과 목록 첫 칸이 딱 붙어서 한 덩어리로 보이던 걸 띄웁니다. */}
      <ul style={{ ...styles.list, marginTop: 14 }}>
        {blocklist.map((k) => (
          <li key={k.id} style={styles.keywordRow}>
            <span>{k.keyword}</span>
            <button style={styles.rejectButton} onClick={() => removeKeyword(k.id)}>
              삭제
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ManualAddForm({ adminFetch, onAdded }) {
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [albumImageUrl, setAlbumImageUrl] = useState("");
  const [previewUrl, setPreviewUrl] = useState("");
  const [reviewedBy, setReviewedBy] = useState("");
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!title.trim() || !artist.trim()) {
      setMessage({ type: "error", text: "곡 제목과 아티스트는 필수입니다." });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const data = await adminFetch("/api/admin/manual-add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          artist,
          albumImageUrl,
          previewUrl,
          reviewedBy,
        }),
      });
      setMessage({ type: "success", text: `"${data.request.title}"이(가) 승인 상태로 등록되었습니다.` });
      setTitle("");
      setArtist("");
      setAlbumImageUrl("");
      setPreviewUrl("");
      onAdded();
    } catch (err) {
      setMessage({ type: "error", text: err.message || "등록 중 문제가 발생했습니다." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <p style={styles.hint}>
        iTunes 검색에 안 잡히는 곡(국내 유통 계약 미체결 등)을 방송부가 직접 등록합니다.
        여기서 등록한 곡은 학생 검토 절차 없이 <b>바로 승인(approved)</b> 상태로 들어가며,
        곧바로 "목록" 탭이나 "달력" 탭에서 날짜 배정이 가능합니다.
      </p>

      {message && (
        <div
          style={{
            ...styles.messageBox,
            border: `1px solid ${message.type === "error" ? "var(--ad-red)" : "var(--ad-accent)"}`,
            color: message.type === "error" ? "var(--ad-red)" : "var(--ad-accent)",
          }}
        >
          {message.text}
        </div>
      )}

      <div style={styles.manualForm}>
        <label style={styles.manualLabel}>
          곡 제목 <span style={styles.requiredMark}>*</span>
        </label>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={MAX_TEXT_LENGTH}
          placeholder="예: 곡예사"
          style={styles.manualInput}
        />

        <label style={styles.manualLabel}>
          아티스트 <span style={styles.requiredMark}>*</span>
        </label>
        <input
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
          maxLength={MAX_TEXT_LENGTH}
          placeholder="예: 아티스트명"
          style={styles.manualInput}
        />

        <label style={styles.manualLabel}>앨범아트 이미지 URL (선택)</label>
        <input
          value={albumImageUrl}
          onChange={(e) => setAlbumImageUrl(e.target.value)}
          placeholder="https://..."
          style={styles.manualInput}
        />

        <label style={styles.manualLabel}>미리듣기 오디오 URL (선택)</label>
        <input
          value={previewUrl}
          onChange={(e) => setPreviewUrl(e.target.value)}
          placeholder="https://... (mp3 등 직접 재생 가능한 링크)"
          style={styles.manualInput}
        />

        <label style={styles.manualLabel}>등록 담당자 (선택)</label>
        <input
          value={reviewedBy}
          onChange={(e) => setReviewedBy(e.target.value)}
          maxLength={MAX_TEXT_LENGTH}
          placeholder="예: 방송부 3학년 아무개"
          style={styles.manualInput}
        />

        <button style={{ ...styles.primaryButton, marginTop: 14 }} disabled={busy} onClick={submit}>
          {busy ? "등록 중…" : "곡 등록하기"}
        </button>
      </div>
    </div>
  );
}

function DangerZone({ adminFetch, onChange }) {
  const [confirmText, setConfirmText] = useState("");
  const [pendingScope, setPendingScope] = useState(null); // "played" | "rejected" | "all"
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);

  const SCOPE_LABEL = {
    played: "방송 완료된 곡만",
    rejected: "반려된 곡만",
    all: "전체 신청 데이터 (승인/대기/예정 포함 전부)",
  };

  async function runReset(scope) {
    setBusy(true);
    setMessage(null);
    try {
      await adminFetch("/api/admin/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope, confirmText }),
      });
      setMessage({ type: "success", text: "삭제가 완료되었습니다." });
      setPendingScope(null);
      setConfirmText("");
      onChange();
    } catch (err) {
      setMessage({ type: "error", text: err.message || "삭제 중 문제가 발생했습니다." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div style={styles.dangerWarning}>
        ⚠ 이 화면의 작업은 되돌릴 수 없습니다. 신청곡 데이터베이스 자체를 삭제하는 기능이며,
        비속어 사전은 영향을 받지 않습니다.
      </div>

      {message && (
        <div
          style={{
            ...styles.messageBox,
            border: `1px solid ${message.type === "error" ? "var(--ad-red)" : "var(--ad-accent)"}`,
            color: message.type === "error" ? "var(--ad-red)" : "var(--ad-accent)",
          }}
        >
          {message.text}
        </div>
      )}

      <div style={styles.dangerOptionList}>
        {["played", "rejected", "all"].map((scope) => (
          <div key={scope} style={styles.dangerOptionCard}>
            <div style={styles.dangerOptionLabel}>{SCOPE_LABEL[scope]} 삭제</div>
            {pendingScope === scope ? (
              <div style={styles.dangerConfirmBox}>
                <p style={styles.dangerConfirmText}>
                  아래 입력창에 <b>삭제 확인 문구</b>를 정확히 입력해야 삭제가 실행됩니다.
                  <br />
                  <span style={{ color: "var(--ad-dim)" }}>
                    문구는 서버 환경변수(ADMIN_RESET_PASSPHRASE)에만 있습니다. 모르면 방송부 담당자에게 문의하세요.
                  </span>
                </p>
                <input
                  type="password"
                  autoComplete="off"
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  placeholder="삭제 확인 문구"
                  style={styles.smallInput}
                />
                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  <button
                    style={styles.deleteConfirmButton}
                    disabled={busy || confirmText.trim().length < 8}
                    onClick={() => runReset(scope)}
                  >
                    {busy ? "삭제 중…" : "최종 삭제 실행"}
                  </button>
                  <button
                    style={styles.linkButton}
                    onClick={() => {
                      setPendingScope(null);
                      setConfirmText("");
                    }}
                  >
                    취소
                  </button>
                </div>
              </div>
            ) : (
              <button style={styles.deleteLinkButton} onClick={() => setPendingScope(scope)}>
                삭제 진행
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

const styles = {
  // ---------- 대시보드 ----------
  dash: {
    display: "flex",
    flexDirection: "column",
    gap: 14,
  },
  heroCard: {
    display: "flex",
    justifyContent: "space-between",
    gap: 16,
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 16,
    padding: "22px 24px",
  },
  heroLabel: {
    fontSize: 13,
    color: "var(--ad-dim)",
    fontWeight: 600,
    marginBottom: 6,
  },
  heroValue: {
    // 이 화면이 이끄는 단 하나의 숫자. 본문과 같은 sans를 그대로 쓰고 크기로만 위계를 만듭니다.
    fontSize: 52,
    fontWeight: 700,
    lineHeight: 1,
    letterSpacing: "-0.02em",
    color: "var(--ad-ink)",
  },
  heroUnit: {
    fontSize: 20,
    fontWeight: 600,
    color: "var(--ad-dim)",
    marginLeft: 4,
  },
  heroSub: {
    fontSize: 13,
    color: "var(--ad-dim)",
    marginTop: 10,
  },
  heroButton: {
    flexShrink: 0,
    background: "var(--ad-accent)",
    color: "var(--ad-on-accent)",
    border: "none",
    borderRadius: 10,
    padding: "11px 18px",
    fontSize: 14,
    fontWeight: 700,
    cursor: "pointer",
  },
  statRow: {
    display: "grid",
    gap: 10,
  },
  statTile: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 4,
    minWidth: 0,
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 14,
    padding: "14px 16px",
    cursor: "pointer",
    textAlign: "left",
  },
  statLabel: {
    fontSize: 12,
    color: "var(--ad-dim)",
    fontWeight: 600,
  },
  statValue: {
    fontSize: 28,
    fontWeight: 700,
    lineHeight: 1.1,
  },
  statNote: {
    fontSize: 11,
    color: "var(--ad-dim)",
  },
  // 두 세로줄을 직접 만들어 패널을 나눠 담습니다(PanelColumns 참고).
  // 같은 줄에 놓인 두 패널의 높이가 서로를 끌고 다니지 않아 빈칸도, 겹침도 없습니다.
  panelColumns: {
    display: "flex",
    alignItems: "flex-start",
    gap: 12,
  },
  panelColumn: {
    flex: 1,
    // flex 자식은 기본적으로 내용보다 작아지지 않습니다.
    // 이게 없으면 긴 제목 하나가 컬럼을 밀어내 옆 컬럼과 겹쳐 보입니다.
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: 12,
  },
  panel: {
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 14,
    padding: 16,
    minWidth: 0,
  },
  panelHead: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    // 제목이 길거나 배지·액션이 함께 있으면 좁은 폭에서 줄이 바뀝니다.
    // rowGap이 없으면 바뀐 줄이 위 줄에 붙어 글자가 겹쳐 보입니다.
    flexWrap: "wrap",
    rowGap: 6,
    marginBottom: 12,
  },
  panelTitle: {
    fontSize: 14,
    fontWeight: 700,
    margin: 0,
    minWidth: 0,
    overflowWrap: "anywhere",
  },
  panelBadge: {
    fontSize: 11,
    fontWeight: 600,
    color: "var(--ad-dim)",
    border: "1px solid var(--ad-line)",
    borderRadius: 999,
    padding: "2px 8px",
  },
  panelAction: {
    marginLeft: "auto",
    flexShrink: 0,
    background: "none",
    border: "none",
    color: "var(--ad-accent)",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
    padding: 0,
  },
  panelBody: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  songRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: "8px 10px",
    borderRadius: 10,
    background: "var(--ad-sunken)",
    minWidth: 0,
  },
  songRowHighlight: {
    border: "1px solid var(--ad-accent)",
    background: "rgba(255,180,84,0.08)",
  },
  songArt: {
    width: 38,
    height: 38,
    borderRadius: 8,
    objectFit: "cover",
    flexShrink: 0,
    border: "1px solid var(--ad-line)",
  },
  songTitleRow: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
  },
  songTitle: {
    fontSize: 13,
    fontWeight: 600,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    // flex 자식은 기본적으로 내용보다 작아지지 않아서, 이게 없으면
    // 제목이 긴 곡에서 말줄임이 안 걸리고 카드 밖으로 삐져나갑니다.
    minWidth: 0,
    // flexWrap된 부모(songTitleRow) 안에서도 남는 폭을 채운 뒤 말줄임되도록.
    flex: "1 1 auto",
    maxWidth: "100%",
  },
  songWarn: {
    fontSize: 10,
    fontWeight: 700,
    color: "var(--ad-red)",
    border: "1px solid var(--ad-red)",
    borderRadius: 4,
    padding: "0 5px",
    flexShrink: 0,
  },
  songMeta: {
    fontSize: 11,
    color: "var(--ad-dim)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    marginTop: 2,
  },
  rowButton: {
    flexShrink: 0,
    background: "none",
    border: "1px solid var(--ad-line)",
    color: "var(--ad-dim)",
    borderRadius: 8,
    padding: "6px 10px",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
  },
  rowApprove: {
    flexShrink: 0,
    background: "var(--ad-accent)",
    color: "var(--ad-on-accent)",
    border: "none",
    borderRadius: 8,
    padding: "6px 12px",
    fontSize: 12,
    fontWeight: 700,
    cursor: "pointer",
  },
  moreButton: {
    background: "none",
    border: "none",
    color: "var(--ad-accent)",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
    padding: "6px 0 0",
    textAlign: "left",
  },
  emptyNote: {
    fontSize: 12,
    color: "var(--ad-dim)",
    margin: 0,
    padding: "10px 2px",
    lineHeight: 1.6,
  },

  loginPage: {
    minHeight: "100vh",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  loginCard: {
    width: 320,
    maxWidth: "90vw",
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 16,
    padding: 28,
    textAlign: "center",
  },
  loginTitle: {
    fontFamily: "var(--ad-mono)",
    fontSize: 20,
    margin: "16px 0 20px",
  },
  loginInput: {
    width: "100%",
    background: "var(--ad-sunken)",
    border: "1px solid var(--ad-line)",
    borderRadius: 10,
    padding: "12px 14px",
    color: "var(--ad-ink)",
    fontSize: 15,
    marginBottom: 12,
    outline: "none",
  },
  primaryButton: {
    width: "100%",
    background: "var(--ad-accent)",
    color: "var(--ad-on-accent)",
    border: "none",
    borderRadius: 10,
    padding: "12px 0",
    fontWeight: 700,
    fontSize: 15,
    cursor: "pointer",
  },
  errorText: {
    color: "var(--ad-red)",
    fontSize: 13,
    marginBottom: 10,
  },
  page: {
    // 헤더까지 포함한 바깥 폭. 항상 이 값이라 탭을 옮겨도 메뉴바가 안 움직입니다.
    // 본문만 view에 따라 좁아집니다(WIDE_VIEWS 참고).
    maxWidth: 1080,
    margin: "0 auto",
  },
  dashHeader: {
    display: "flex",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 12,
    marginBottom: 24,
  },
  tabRow: {
    display: "flex",
    gap: 6,
    // 탭이 7개 + 로그아웃이라 좁은 폭에서는 반드시 두 줄이 됩니다.
    flexWrap: "wrap",
    rowGap: 6,
  },
  onAirBadge: {
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
    // 이게 없으면 좁은 폭에서 "ON AIR · 방송부 관 / 리" 로 줄바꿈되어
    // 알약 테두리가 두세 줄로 늘어납니다. 짧은 라벨이라 줄바꿈할 이유가 없습니다.
    whiteSpace: "nowrap",
    flexShrink: 0,
    fontFamily: "var(--ad-mono)",
    fontSize: 12,
    fontWeight: 700,
    letterSpacing: "0.14em",
    color: "var(--ad-accent-deep)",
    border: "1px solid var(--ad-accent)",
    borderRadius: 999,
    padding: "5px 12px",
  },
  onAirDot: {
    width: 6,
    height: 6,
    borderRadius: "50%",
    background: "var(--ad-accent)",
  },
  linkButton: {
    background: "none",
    border: "1px solid var(--ad-line)",
    color: "var(--ad-accent)",
    fontSize: 13,
    cursor: "pointer",
    fontWeight: 600,
    borderRadius: 8,
    padding: "8px 14px",
  },
  linkButtonActive: {
    background: "var(--ad-accent)",
    color: "var(--ad-on-accent)",
    border: "1px solid var(--ad-accent)",
  },
  filterRow: {
    display: "flex",
    gap: 6,
    flexWrap: "wrap",
    marginBottom: 20,
  },
  filterButton: {
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    color: "var(--ad-dim)",
    borderRadius: 999,
    padding: "7px 14px",
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    gap: 6,
  },
  filterButtonActive: {
    background: "var(--ad-accent)",
    color: "var(--ad-on-accent)",
    border: "1px solid var(--ad-accent)",
  },
  filterCount: {
    fontSize: 11,
    opacity: 0.8,
  },
  hint: {
    color: "var(--ad-dim)",
    fontSize: 14,
    padding: "20px 0",
    lineHeight: 1.6,
  },
  messageBox: {
    // border는 호출부에서 색까지 포함해 지정합니다. 여기서 색 없는 축약형을 두면
    // 호출부의 borderColor와 섞여 React가 "shorthand/non-shorthand 혼용" 경고를 냅니다.
    borderRadius: 10,
    padding: "10px 14px",
    fontSize: 13,
    marginBottom: 14,
  },
  list: {
    listStyle: "none",
    padding: 0,
    margin: 0,
    display: "flex",
    flexDirection: "column",
    gap: 14,
  },
  card: {
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 14,
    padding: 16,
  },
  cardTop: {
    display: "flex",
    gap: 12,
    marginBottom: 10,
  },
  albumArt: {
    width: 56,
    height: 56,
    borderRadius: 8,
    objectFit: "cover",
    flexShrink: 0,
  },
  cardTitleRow: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: 700,
    // 공백 없는 긴 제목(예: "Pneumono..._Extended_Remastered_Version")은
    // 기본 규칙으로는 어디서도 끊기지 않아 카드를 뚫고 나갑니다.
    // 실측: 375px 모바일에서 문서 폭이 725px로 늘어나 화면 전체에 가로 스크롤이 생겼습니다.
    // SongRow의 songTitle은 말줄임(ellipsis)으로 처리했지만, 방송부는 제목 전체를 읽고
    // 승인 여부를 판단해야 하므로 여기서는 자르지 않고 줄바꿈시킵니다.
    overflowWrap: "anywhere",
    minWidth: 0,
  },
  sortBar: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
    marginBottom: 12,
  },
  sortLabel: {
    fontSize: 12,
    color: "var(--ad-dim)",
    marginRight: 2,
  },
  sortButton: {
    background: "none",
    border: "1px solid var(--ad-line)",
    color: "var(--ad-dim)",
    borderRadius: 999,
    padding: "5px 12px",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
  },
  sortButtonActive: {
    background: "var(--ad-accent)",
    border: "1px solid var(--ad-accent)",
    color: "var(--ad-on-accent)",
  },
  countBadge: {
    fontSize: 10,
    fontWeight: 700,
    background: "rgba(255,180,84,0.15)",
    color: "var(--ad-accent)",
    border: "1px solid var(--ad-accent)",
    borderRadius: 4,
    padding: "1px 6px",
    flexShrink: 0,
  },
  groupHint: {
    fontSize: 11,
    color: "var(--ad-accent)",
    marginTop: 6,
  },
  groupNotice: {
    fontSize: 12,
    color: "var(--ad-dim)",
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 10,
    padding: "9px 14px",
    margin: "0 0 14px",
    lineHeight: 1.6,
  },
  manualBadge: {
    fontSize: 10,
    fontWeight: 700,
    background: "rgba(95,208,167,0.15)",
    color: "var(--ad-accent)",
    borderRadius: 4,
    padding: "2px 6px",
  },
  cardArtist: {
    fontSize: 13,
    color: "var(--ad-dim)",
    overflowWrap: "anywhere",
  },
  cardMeta: {
    fontSize: 11,
    color: "var(--ad-dim)",
    marginTop: 4,
  },
  // 재방송 경고. "확인 필요"(빨강)와 성격이 달라 색을 구분합니다.
  // 빨강은 "부적절할 수 있음", 주황은 "괜찮지만 중복임" — 방송부가 둘을 헷갈리면 안 됩니다.
  // AI 사전심사 배지. 기존 "확인 필요"(메타데이터 기반)와 색을 나눠서
  // 어느 쪽이 걸렸는지 한눈에 구분되게 합니다.
  aiBox: {
    fontSize: 12,
    lineHeight: 1.5,
    color: "var(--ad-amber-deep)",
    background: "var(--ad-amber-soft)",
    border: "1px solid var(--ad-amber-deep)",
    borderRadius: 8,
    padding: "8px 10px",
    marginTop: 8,
  },
  aiSourceRow: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 8,
    paddingTop: 8,
    borderTop: "1px solid currentColor",
    // 위 경고 문구와 같은 색을 쓰되 구분선은 흐리게. 근거는 보조 정보입니다.
    opacity: 0.85,
  },
  aiSourceLabel: {
    fontFamily: "var(--ad-mono)",
    fontSize: 10,
    letterSpacing: "0.08em",
    opacity: 0.75,
  },
  aiSourceLink: {
    fontSize: 11.5,
    color: "inherit",
    textDecoration: "underline",
    textUnderlineOffset: 2,
    maxWidth: 220,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  aiBoxBlock: {
    color: "var(--ad-red-deep)",
    background: "var(--ad-red-soft)",
    border: "1px solid var(--ad-red)",
  },
  // ---------- AI 자동심사 탭 ----------
  aiWrap: {
    display: "flex",
    flexDirection: "column",
    gap: 14,
  },
  aiPanel: {
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 14,
    padding: 18,
    minWidth: 0,
  },
  aiPanelHead: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
    rowGap: 6,
    marginBottom: 12,
  },
  aiSectionTitle: {
    margin: 0,
    fontSize: 15,
    fontWeight: 700,
  },
  aiBadge: {
    fontFamily: "var(--ad-mono)",
    fontSize: 11,
    color: "var(--ad-dim)",
    border: "1px solid var(--ad-line)",
    borderRadius: 999,
    padding: "2px 9px",
  },
  aiLead: {
    fontSize: 13,
    lineHeight: 1.7,
    color: "var(--ad-dim)",
    margin: "0 0 12px",
    wordBreak: "keep-all",
  },
  aiMuted: {
    fontSize: 12,
    color: "var(--ad-mute)",
  },
  aiStatRow: {
    display: "grid",
    gap: 8,
    marginBottom: 14,
  },
  aiStat: {
    display: "flex",
    flexDirection: "column",
    gap: 3,
    background: "var(--ad-sunken)",
    border: "1px solid var(--ad-line)",
    borderRadius: 10,
    padding: "10px 12px",
    minWidth: 0,
  },
  aiStatLabel: {
    fontSize: 11,
    color: "var(--ad-mute)",
    fontWeight: 600,
  },
  aiStatValue: {
    fontFamily: "var(--ad-serif)",
    fontSize: 26,
    lineHeight: 1.1,
  },
  aiButtonRow: {
    display: "flex",
    gap: 8,
    flexWrap: "wrap",
    marginTop: 10,
  },
  aiPrimaryButton: {
    border: 0,
    borderRadius: 10,
    background: "var(--ad-accent)",
    color: "var(--ad-on-accent)",
    padding: "11px 18px",
    fontSize: 14,
    fontWeight: 600,
    cursor: "pointer",
    minHeight: 44,
  },
  aiGhostButton: {
    border: "1px solid var(--ad-line-strong)",
    background: "var(--ad-surface)",
    color: "var(--ad-ink-2)",
    borderRadius: 10,
    padding: "11px 16px",
    fontSize: 13.5,
    cursor: "pointer",
    minHeight: 44,
  },
  aiDangerButton: {
    border: "1px solid var(--ad-red)",
    background: "var(--ad-surface)",
    color: "var(--ad-red-deep)",
    borderRadius: 10,
    padding: "10px 16px",
    fontSize: 13.5,
    fontWeight: 600,
    cursor: "pointer",
    minHeight: 42,
  },
  aiLegacyBox: {
    marginTop: 14,
    background: "var(--ad-sunken)",
    border: "1px dashed var(--ad-line-strong)",
    borderRadius: 10,
    padding: "12px 14px",
    fontSize: 12.5,
    lineHeight: 1.7,
    color: "var(--ad-dim)",
    wordBreak: "keep-all",
  },
  aiPresetRow: {
    display: "flex",
    gap: 8,
    flexWrap: "wrap",
    marginBottom: 16,
  },
  aiPresetButton: {
    flex: "1 1 200px",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 4,
    textAlign: "left",
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 12,
    padding: "12px 14px",
    cursor: "pointer",
  },
  aiPresetButtonActive: {
    border: "1px solid var(--ad-accent)",
    background: "var(--ad-accent-soft)",
  },
  aiPresetLabel: {
    fontSize: 13.5,
    fontWeight: 700,
  },
  aiPresetHint: {
    fontSize: 11.5,
    lineHeight: 1.6,
    color: "var(--ad-mute)",
    wordBreak: "keep-all",
  },
  aiSourceRow: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    marginBottom: 14,
  },
  aiSourceOption: {
    display: "flex",
    alignItems: "flex-start",
    gap: 10,
    border: "1px solid var(--ad-line)",
    borderRadius: 10,
    padding: "11px 13px",
    cursor: "pointer",
    fontSize: 13.5,
    lineHeight: 1.6,
    minWidth: 0,
  },
  aiSourceOptionActive: {
    border: "1px solid var(--ad-accent)",
    background: "var(--ad-accent-soft)",
  },
  aiChipRow: {
    display: "flex",
    gap: 6,
    flexWrap: "wrap",
    marginTop: 6,
  },
  aiChip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    background: "var(--ad-sunken)",
    border: "1px solid var(--ad-line)",
    borderRadius: 999,
    padding: "4px 6px 4px 11px",
    fontFamily: "var(--ad-mono)",
    fontSize: 11,
    maxWidth: "100%",
    overflow: "hidden",
  },
  aiChipRemove: {
    border: 0,
    background: "transparent",
    color: "var(--ad-mute)",
    cursor: "pointer",
    fontSize: 11,
    padding: "0 3px",
    lineHeight: 1,
  },
  aiFormGrid: {
    display: "grid",
    gap: 14,
    marginBottom: 14,
  },
  aiField: {
    display: "flex",
    flexDirection: "column",
    gap: 5,
    minWidth: 0,
  },
  aiFieldLabel: {
    fontFamily: "var(--ad-mono)",
    fontSize: 11,
    letterSpacing: "0.06em",
    color: "var(--ad-dim)",
    fontWeight: 600,
  },
  aiFieldHint: {
    display: "block",
    fontSize: 11.5,
    lineHeight: 1.6,
    color: "var(--ad-mute)",
    wordBreak: "keep-all",
  },
  aiInput: {
    background: "var(--ad-sunken)",
    border: "1px solid var(--ad-line)",
    borderRadius: 9,
    padding: "10px 12px",
    fontSize: 14,
    outline: "none",
    minWidth: 0,
  },
  aiToggleRow: {
    display: "flex",
    alignItems: "flex-start",
    gap: 10,
    padding: "10px 0",
    borderTop: "1px solid var(--ad-line)",
    fontSize: 13.5,
    lineHeight: 1.6,
  },
  aiFilterRow: {
    display: "flex",
    gap: 6,
    flexWrap: "wrap",
    marginBottom: 12,
  },
  aiFilterButton: {
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    color: "var(--ad-dim)",
    borderRadius: 999,
    padding: "6px 13px",
    fontSize: 12.5,
    fontWeight: 600,
    cursor: "pointer",
  },
  aiFilterButtonActive: {
    background: "var(--ad-accent)",
    border: "1px solid var(--ad-accent)",
    color: "var(--ad-on-accent)",
  },
  aiList: {
    listStyle: "none",
    padding: 0,
    margin: 0,
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  aiRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    background: "var(--ad-sunken)",
    border: "1px solid var(--ad-line)",
    borderRadius: 10,
    padding: "10px 12px",
    minWidth: 0,
  },
  aiRowTitle: {
    display: "flex",
    alignItems: "center",
    gap: 7,
    flexWrap: "wrap",
    rowGap: 4,
    minWidth: 0,
  },
  aiRowName: {
    fontSize: 13.5,
    fontWeight: 600,
    overflowWrap: "anywhere",
  },
  aiVerdictTag: {
    flexShrink: 0,
    fontSize: 10.5,
    fontWeight: 700,
    borderRadius: 999,
    padding: "2px 8px",
  },
  aiLegacyTag: {
    flexShrink: 0,
    fontFamily: "var(--ad-mono)",
    fontSize: 10,
    color: "var(--ad-mute)",
    border: "1px solid var(--ad-line-strong)",
    borderRadius: 4,
    padding: "1px 5px",
  },
  aiRowMeta: {
    fontSize: 12,
    color: "var(--ad-mute)",
    marginTop: 3,
    overflowWrap: "anywhere",
  },
  aiRowSources: {
    display: "flex",
    gap: 8,
    flexWrap: "wrap",
    marginTop: 5,
  },
  aiRowSourceLink: {
    fontSize: 11,
    color: "var(--ad-accent-deep)",
    textDecoration: "underline",
    textUnderlineOffset: 2,
    maxWidth: 200,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  aiRowButton: {
    flexShrink: 0,
    border: "1px solid var(--ad-line-strong)",
    background: "var(--ad-surface)",
    color: "var(--ad-dim)",
    borderRadius: 8,
    padding: "7px 11px",
    fontSize: 12,
    cursor: "pointer",
  },
  aiDangerRow: {
    marginTop: 14,
    paddingTop: 14,
    borderTop: "1px solid var(--ad-line)",
  },
  aiCountRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: 14,
    marginBottom: 8,
  },
  aiCount: {
    fontSize: 13,
    color: "var(--ad-dim)",
  },
  aiButton: {
    width: "100%",
    background: "var(--ad-accent)",
    color: "var(--ad-on-accent)",
    border: "none",
    borderRadius: 10,
    padding: "11px 0",
    fontSize: 14,
    fontWeight: 700,
    cursor: "pointer",
  },
  rebroadcastBox: {
    background: "rgba(255,180,84,0.12)",
    border: "1px solid var(--ad-accent)",
    color: "var(--ad-accent)",
    borderRadius: 8,
    padding: "8px 12px",
    fontSize: 12,
    marginBottom: 10,
    fontWeight: 600,
  },
  rebroadcastHint: {
    marginTop: 4,
    fontSize: 11,
    fontWeight: 400,
    lineHeight: 1.6,
    color: "var(--ad-dim)",
  },
  rowGhostButton: {
    flexShrink: 0,
    background: "transparent",
    border: "1px solid var(--ad-line)",
    color: "var(--ad-dim)",
    borderRadius: 7,
    padding: "5px 10px",
    fontSize: 12,
    cursor: "pointer",
  },
  warningBox: {
    background: "rgba(255,90,78,0.12)",
    border: "1px solid var(--ad-red)",
    color: "var(--ad-red)",
    borderRadius: 8,
    padding: "8px 12px",
    fontSize: 12,
    marginBottom: 10,
    fontWeight: 600,
  },
  previewWrap: {
    // 위쪽 경고 박스(재방송·AI 판정·확인 필요)와 붙어 보이지 않도록 한 칸 띄웁니다.
    // 경고끼리는 8px로 붙여 한 덩어리로 읽히게 두고, 플레이어는 성격이 달라 더 벌립니다.
    marginTop: 16,
    marginBottom: 16,
  },
  noPreview: {
    fontSize: 12,
    color: "var(--ad-dim)",
    marginBottom: 12,
  },
  actionRow: {
    display: "flex",
    gap: 8,
    marginBottom: 8,
  },
  approveButton: {
    background: "var(--ad-accent)",
    color: "var(--ad-on-accent)",
    border: "none",
    borderRadius: 8,
    padding: "9px 16px",
    fontSize: 13,
    fontWeight: 700,
    cursor: "pointer",
  },
  rejectButton: {
    background: "none",
    color: "var(--ad-red)",
    border: "1px solid var(--ad-red)",
    borderRadius: 8,
    padding: "9px 16px",
    fontSize: 13,
    fontWeight: 700,
    cursor: "pointer",
  },
  rejectRow: {
    display: "flex",
    gap: 8,
    marginBottom: 10,
  },
  presetRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: 6,
    marginBottom: 8,
  },
  presetButton: {
    background: "none",
    border: "1px solid var(--ad-line)",
    color: "var(--ad-dim)",
    borderRadius: 999,
    padding: "5px 11px",
    fontSize: 12,
    cursor: "pointer",
  },
  presetButtonActive: {
    border: "1px solid var(--ad-red)",
    color: "var(--ad-red)",
  },
  rejectHint: {
    fontSize: 11,
    color: "var(--ad-dim)",
    margin: "0 0 8px",
  },
  scheduleRow: {
    display: "flex",
    gap: 8,
    alignItems: "center",
    flexWrap: "wrap",
  },
  smallInput: {
    flex: 1,
    background: "var(--ad-sunken)",
    border: "1px solid var(--ad-line)",
    borderRadius: 8,
    padding: "9px 12px",
    color: "var(--ad-ink)",
    fontSize: 13,
    outline: "none",
  },
  scheduleButton: {
    background: "var(--ad-accent)",
    color: "var(--ad-on-accent)",
    border: "none",
    borderRadius: 8,
    padding: "9px 14px",
    fontSize: 13,
    fontWeight: 700,
    cursor: "pointer",
  },
  playedButton: {
    background: "none",
    border: "1px solid var(--ad-line)",
    color: "var(--ad-dim)",
    borderRadius: 8,
    padding: "9px 14px",
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
  },
  decidedTag: {
    fontSize: 12,
    color: "var(--ad-dim)",
    fontWeight: 600,
    padding: "8px 0 0",
  },
  deleteRow: {
    marginTop: 10,
    paddingTop: 10,
    borderTop: "1px solid var(--ad-line)",
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  deleteLinkButton: {
    background: "none",
    border: "none",
    color: "var(--ad-dim)",
    fontSize: 12,
    cursor: "pointer",
    textDecoration: "underline",
    padding: 0,
  },
  deleteConfirmText: {
    fontSize: 12,
    color: "var(--ad-red)",
  },
  deleteConfirmButton: {
    background: "var(--ad-red)",
    color: "white",
    border: "none",
    borderRadius: 8,
    padding: "7px 12px",
    fontSize: 12,
    fontWeight: 700,
    cursor: "pointer",
  },
  keywordRow: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 10,
    padding: "10px 14px",
    fontSize: 14,
  },
  calendarHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
  },
  calendarTitle: {
    fontFamily: "var(--ad-mono)",
    fontSize: 16,
    fontWeight: 700,
  },
  // ---------- 일정 조정 ----------
  calendarToolRow: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    flexWrap: "wrap",
    rowGap: 8,
    marginBottom: 12,
  },
  calendarAdjustButton: {
    flexShrink: 0,
    border: "1px solid var(--ad-line-strong)",
    background: "var(--ad-surface)",
    color: "var(--ad-ink-2)",
    borderRadius: 10,
    padding: "9px 16px",
    fontSize: 13.5,
    fontWeight: 600,
    cursor: "pointer",
    minHeight: 40,
  },
  adjustLead: {
    fontSize: 12.5,
    lineHeight: 1.7,
    color: "var(--ad-dim)",
    margin: "0 0 10px",
    wordBreak: "keep-all",
  },
  adjustRangeRow: {
    display: "flex",
    gap: 8,
    marginBottom: 8,
    alignItems: "center",
  },
  adjustRemoveButton: {
    flexShrink: 0,
    border: "1px solid var(--ad-line-strong)",
    background: "var(--ad-surface)",
    color: "var(--ad-red-deep)",
    borderRadius: 8,
    padding: "9px 12px",
    fontSize: 12.5,
    cursor: "pointer",
  },
  adjustRuleRow: {
    display: "flex",
    gap: 16,
    alignItems: "flex-start",
    flexWrap: "wrap",
    marginBottom: 4,
  },
  adjustRuleField: {
    display: "flex",
    flexDirection: "column",
    gap: 5,
    flexShrink: 0,
  },
  adjustCompactRow: {
    display: "flex",
    alignItems: "flex-start",
    gap: 9,
    flex: 1,
    minWidth: 240,
    fontSize: 13,
    lineHeight: 1.6,
    cursor: "pointer",
  },
  adjustDayList: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    maxHeight: 260,
    overflowY: "auto",
    border: "1px solid var(--ad-line)",
    borderRadius: 10,
    padding: 6,
  },
  adjustDayRow: {
    display: "flex",
    alignItems: "center",
    gap: 9,
    padding: "7px 9px",
    borderRadius: 8,
    fontSize: 13,
    cursor: "pointer",
    minWidth: 0,
  },
  adjustConflictBox: {
    background: "var(--ad-red-soft)",
    color: "var(--ad-red-deep)",
    border: "1px solid var(--ad-red)",
    borderRadius: 10,
    padding: "11px 14px",
    fontSize: 12.5,
    lineHeight: 1.7,
    marginBottom: 14,
    wordBreak: "keep-all",
  },
  adjustDayRowConflict: {
    background: "var(--ad-red-soft)",
    color: "var(--ad-red-deep)",
    cursor: "default",
  },
  adjustConflictMark: {
    flexShrink: 0,
    width: 16,
    height: 16,
    borderRadius: "50%",
    background: "var(--ad-red)",
    color: "#fff",
    fontSize: 11,
    fontWeight: 700,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  adjustDayRowChecked: {
    background: "var(--ad-red-soft)",
    color: "var(--ad-red-deep)",
  },
  adjustDayDate: {
    fontFamily: "var(--ad-mono)",
    fontSize: 12.5,
    fontWeight: 600,
    flexShrink: 0,
  },
  adjustDayMeta: {
    fontSize: 11.5,
    color: "var(--ad-mute)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  adjustPreviewList: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    maxHeight: 220,
    overflowY: "auto",
    background: "var(--ad-sunken)",
    border: "1px solid var(--ad-line)",
    borderRadius: 10,
    padding: 8,
  },
  adjustPreviewRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    fontSize: 12.5,
    padding: "4px 4px",
    minWidth: 0,
  },
  adjustPreviewTitle: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  adjustPreviewDates: {
    flexShrink: 0,
    fontFamily: "var(--ad-mono)",
    fontSize: 12,
    color: "var(--ad-dim)",
  },
  adjustArrow: {
    color: "var(--ad-mute)",
  },
  adjustBlockBox: {
    marginTop: 8,
    background: "var(--ad-red-soft)",
    color: "var(--ad-red-deep)",
    border: "1px solid var(--ad-red)",
    borderRadius: 8,
    padding: "11px 13px",
    fontSize: 12.5,
    lineHeight: 1.7,
    wordBreak: "keep-all",
  },
  adjustFoot: {
    fontSize: 11.5,
    color: "var(--ad-mute)",
    lineHeight: 1.6,
    margin: "10px 0 0",
  },
  calendarHint: {
    fontSize: 12,
    color: "var(--ad-dim)",
    lineHeight: 1.6,
    margin: "0 0 12px",
  },
  calendarGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(7, 1fr)",
    gap: 6,
  },
  calendarWeekday: {
    textAlign: "center",
    fontSize: 12,
    color: "var(--ad-dim)",
    fontWeight: 600,
    padding: "6px 0",
  },
  calendarCellEmpty: {},
  calendarCell: {
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 10,
    padding: 7,
    cursor: "pointer",
    // grid 아이템은 기본 min-width가 auto라, 이게 없으면 긴 곡 제목이 칸을 밀어
    // 달력 전체가 옆으로 늘어나고 칸끼리 겹쳐 보입니다.
    minWidth: 0,
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
    gap: 3,
  },
  calendarCellToday: {
    border: "1px solid var(--ad-accent)",
    background: "rgba(255,180,84,0.08)",
  },
  // 지난 날짜인데 완료 처리가 남아 있는 칸. 눈에 띄어야 밀린 게 쌓이지 않습니다.
  calendarCellOverdue: {
    border: "1px solid var(--ad-red)",
  },
  // 방학·공휴일 등 방송이 없는 날. 배정을 막지는 않되(보충 방송 등 예외가 있을 수 있음)
  // 한눈에 "여긴 안 나간다"가 보이도록 바탕을 죽이고 사선을 깝니다.
  calendarCellClosed: {
    background:
      "repeating-linear-gradient(135deg, var(--ad-bg) 0 6px, var(--ad-sunken) 6px 12px)",
    color: "var(--ad-faint)",
  },
  calendarClosedTag: {
    fontSize: 10,
    lineHeight: 1.3,
    color: "var(--ad-mute)",
    marginTop: 2,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  calendarCautionTag: {
    fontSize: 10,
    lineHeight: 1.3,
    color: "var(--ad-amber-deep)",
    background: "var(--ad-amber-soft)",
    borderRadius: 4,
    padding: "1px 4px",
    marginTop: 2,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  calendarCellPast: {
    opacity: 0.62,
  },
  calendarDayRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 4,
  },
  calendarDayNum: {
    fontSize: 13,
    fontWeight: 600,
    color: "var(--ad-dim)",
  },
  calendarDayNumToday: {
    color: "var(--ad-accent)",
  },
  calendarDayCount: {
    fontSize: 10,
    fontWeight: 700,
    color: "var(--ad-dim)",
    border: "1px solid var(--ad-line)",
    borderRadius: 999,
    padding: "0 5px",
  },
  calendarSongTag: {
    fontSize: 11,
    background: "rgba(255,180,84,0.15)",
    color: "var(--ad-accent)",
    borderRadius: 5,
    padding: "2px 5px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  calendarDotRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: 3,
    marginTop: 2,
  },
  calendarDot: {
    width: 7,
    height: 7,
    borderRadius: "50%",
    background: "var(--ad-accent)",
  },
  // 방송이 끝난 곡은 채우지 않고 테두리만 남깁니다 — 색만으로 구분하지 않기 위한 것.
  calendarDotPlayed: {
    background: "transparent",
    border: "1px solid var(--ad-dim)",
  },
  calendarMoreTag: {
    fontSize: 10,
    color: "var(--ad-dim)",
    padding: "0 5px",
  },
  calendarDoneButton: {
    // marginTop:auto로 칸 아래쪽에 붙습니다. 절대배치를 쓰면 곡이 많은 칸에서 태그 위에 겹칩니다.
    marginTop: "auto",
    background: "var(--ad-red)",
    color: "white",
    border: "none",
    borderRadius: 6,
    padding: "4px 0",
    fontSize: 11,
    fontWeight: 700,
    cursor: "pointer",
    width: "100%",
  },
  calendarDoneButtonToday: {
    background: "var(--ad-accent)",
    color: "var(--ad-on-accent)",
  },
  modalOverlay: {
    position: "fixed",
    inset: 0,
    background: "rgba(0,0,0,0.6)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 100,
    padding: 16,
  },
  modalBox: {
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 14,
    padding: 20,
    width: 520,
    maxWidth: "100%",
    maxHeight: "82vh",
    overflowY: "auto",
  },
  modalHead: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
    rowGap: 6,
    marginBottom: 14,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: 700,
    margin: 0,
  },
  modalClose: {
    marginLeft: "auto",
    flexShrink: 0,
    background: "none",
    border: "1px solid var(--ad-line)",
    color: "var(--ad-dim)",
    borderRadius: 8,
    padding: "6px 12px",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
  },
  modalSectionLabel: {
    fontSize: 11,
    fontWeight: 700,
    letterSpacing: "0.08em",
    color: "var(--ad-dim)",
    margin: "18px 0 6px",
  },
  modalList: {
    listStyle: "none",
    padding: 0,
    margin: 0,
  },
  // 완료 처리는 되돌리기 어려운 작업이 아니라 일상 작업입니다.
  // 붉은 채움은 데이터 삭제에만 쓰고, 여기서는 테두리 버튼으로 둡니다.
  modalWideButton: {
    width: "100%",
    marginTop: 10,
    background: "none",
    border: "1px solid var(--ad-accent)",
    color: "var(--ad-accent)",
    borderRadius: 8,
    padding: "10px 0",
    fontSize: 13,
    fontWeight: 700,
    cursor: "pointer",
  },
  modalSongRow: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    fontSize: 13,
    padding: "9px 0",
    borderBottom: "1px solid var(--ad-line)",
    gap: 10,
    minWidth: 0,
  },
  dangerWarning: {
    background: "rgba(255,90,78,0.1)",
    border: "1px solid var(--ad-red)",
    color: "var(--ad-red)",
    borderRadius: 10,
    padding: "12px 16px",
    fontSize: 13,
    marginBottom: 20,
    lineHeight: 1.6,
  },
  dangerOptionList: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
  },
  dangerOptionCard: {
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 12,
    padding: 16,
  },
  dangerOptionLabel: {
    fontSize: 14,
    fontWeight: 600,
    marginBottom: 10,
  },
  dangerConfirmBox: {
    marginTop: 6,
  },
  dangerConfirmText: {
    fontSize: 12,
    color: "var(--ad-dim)",
    marginBottom: 8,
  },
  manualForm: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 14,
    padding: 20,
  },
  manualLabel: {
    fontSize: 12,
    color: "var(--ad-dim)",
    fontWeight: 600,
    marginTop: 8,
  },
  requiredMark: {
    color: "var(--ad-red)",
  },
  manualInput: {
    background: "var(--ad-sunken)",
    border: "1px solid var(--ad-line)",
    borderRadius: 8,
    padding: "10px 12px",
    color: "var(--ad-ink)",
    fontSize: 14,
    outline: "none",
  },

  // ---------- 방송 순서 탭 ----------
  queueWrap: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
  },
  queueSummary: {
    fontSize: 13,
    color: "var(--ad-dim)",
    lineHeight: 1.6,
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 10,
    padding: "11px 14px",
  },
  queueDay: {
    background: "var(--ad-surface)",
    border: "1px solid var(--ad-line)",
    borderRadius: 14,
    padding: 16,
    minWidth: 0,
  },
  queueDayHead: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
    rowGap: 6,
    marginBottom: 10,
  },
  queueDayDate: {
    fontSize: 14,
    fontWeight: 700,
  },
  queueDayClosed: {
    fontSize: 11,
    fontWeight: 700,
    color: "var(--ad-red-deep)",
    background: "var(--ad-red-soft)",
    border: "1px solid var(--ad-red)",
    borderRadius: 999,
    padding: "2px 8px",
  },
  queueDayCaution: {
    fontSize: 11,
    fontWeight: 700,
    color: "var(--ad-amber-deep)",
    background: "var(--ad-amber-soft)",
    borderRadius: 999,
    padding: "2px 8px",
  },
  queueDayBadge: {
    fontSize: 11,
    fontWeight: 700,
    color: "var(--ad-on-accent)",
    background: "var(--ad-accent)",
    borderRadius: 999,
    padding: "2px 9px",
    flexShrink: 0,
  },
  queueDayCount: {
    fontSize: 11,
    fontWeight: 600,
    color: "var(--ad-dim)",
    border: "1px solid var(--ad-line)",
    borderRadius: 999,
    padding: "2px 8px",
    flexShrink: 0,
  },
  queueDayDone: {
    marginLeft: "auto",
    flexShrink: 0,
    background: "none",
    border: "1px solid var(--ad-line)",
    color: "var(--ad-accent)",
    borderRadius: 8,
    padding: "6px 12px",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
  },
  queueList: {
    listStyle: "none",
    padding: 0,
    margin: 0,
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  queueRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: "8px 10px",
    borderRadius: 10,
    background: "var(--ad-sunken)",
    minWidth: 0,
  },
  queueRowMain: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    flex: 1,
    minWidth: 0,
    width: "100%",
  },
  queueNum: {
    flexShrink: 0,
    width: 22,
    textAlign: "center",
    fontSize: 12,
    fontWeight: 700,
    color: "var(--ad-accent)",
  },
  queueTitle: {
    fontSize: 13,
    fontWeight: 600,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  queueOverdueBlock: {
    marginTop: 10,
  },
  queueOverdueHead: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
    rowGap: 6,
    marginBottom: 6,
  },
  queueOverdueDate: {
    fontSize: 12,
    fontWeight: 600,
    color: "var(--ad-dim)",
  },
};
