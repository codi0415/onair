"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useIsMobile } from "@/lib/useIsMobile";
import { classifyDate } from "@/lib/schoolCalendar";
import { AI_PRESETS } from "@/lib/aiPresets";
import { groupBySong, dedupeBySong } from "@/lib/songKey";
import {
  SortSelect,
  WEEKDAYS,
  friendlyDate,
  localDateKey,
  relativeDayLabel,
  sameSongIds,
  sortGroups,
  useEscape,
} from "./shared";
import Home from "./Home";
import Review from "./Review";
import ScheduleList from "./ScheduleList";
import "./admin.css";

// 비밀번호를 브라우저에 저장하지 않습니다.
// 예전에는 sessionStorage에 평문으로 뒀는데, JS가 읽을 수 있어 XSS 한 번이면 그대로 유출됐습니다.
// 지금은 로그인 시 서버가 httpOnly 쿠키를 심어주고, 그 쿠키는 JS가 아예 못 읽습니다.

// 서버 쪽 상한과 같은 값입니다. 여기서 미리 막아야 방송부가 길게 써 놓고
// 저장 버튼을 누른 뒤에야 거절당하는 일이 없습니다.
const MAX_TEXT_LENGTH = 200; // 곡명/아티스트/담당자
const MAX_KEYWORD_LENGTH = 100; // 비속어 사전 키워드

const TABS = [
  { key: "home", label: "홈" },
  { key: "review", label: "신청 검토" },
  { key: "schedule", label: "방송 일정" },
  { key: "settings", label: "설정" },
];
const SETTINGS_TABS = [
  { key: "manual", label: "곡 직접 등록" },
  { key: "ai", label: "AI 자동심사" },
  { key: "blocklist", label: "비속어 사전" },
  { key: "danger", label: "데이터 삭제" },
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
          <div className="ad-logo">on air</div>
          <h1 style={styles.loginTitle}>방송부 관리</h1>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !busy && tryLogin()}
            placeholder="방송부 비밀번호"
            aria-label="방송부 비밀번호"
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

  return (
    <Dashboard
      onAuthFail={handleAuthFail}
      onLogout={() => {
        setAuthError(null);
        setAuthed(false);
      }}
    />
  );
}

function Dashboard({ onAuthFail, onLogout }) {
  const isMobile = useIsMobile();
  const [filter, setFilter] = useState("pending");
  const [requests, setRequests] = useState(null);
  const [blocklist, setBlocklist] = useState([]);
  const [calendar, setCalendar] = useState(null);
  // AI 사전심사: 곡 키 -> {verdict, reason}. 카드에 배지로 붙습니다.
  const [screening, setScreening] = useState(null);
  const [view, setView] = useState("home");
  const [scheduleMode, setScheduleMode] = useState("list"); // "list" | "calendar"
  const [settingsTab, setSettingsTab] = useState("manual");
  const [loadError, setLoadError] = useState(null);
  const [toast, setToast] = useState(null); // { text, undo }
  const toastTimer = useRef(null);
  // 여러 건을 저장하는 중에 10초 새로고침이 끼어들면 처리한 곡이 잠깐 되살아나 보입니다.
  const savingRef = useRef(0);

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
      if (savingRef.current > 0) return;
      // 서버는 최신순으로 줍니다. 화면은 전부 "먼저 신청한 곡이 앞"으로 통일합니다.
      setRequests([...(data.requests || [])].reverse());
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

  function showToast(text, undo = null) {
    clearTimeout(toastTimer.current);
    setToast({ text, undo });
    toastTimer.current = setTimeout(() => setToast(null), undo ? 8000 : 4000);
  }

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  // [{ id, payload }]를 차례로 저장하고 실패한 건의 사유를 돌려줍니다.
  // 신청자마다 각각 결과 메일을 받아야 하니 건별로 PATCH를 보냅니다.
  async function saveAll(changes) {
    const failed = [];
    savingRef.current += 1;
    for (const { id, payload } of changes) {
      try {
        await adminFetch(`/api/admin/requests/${id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      } catch (err) {
        failed.push(err.message);
      }
    }
    savingRef.current -= 1;
    await loadRequests();
    // 실패했는데 성공한 것처럼 목록만 새로고침되면 방송부가 처리됐다고 착각합니다.
    if (failed.length) {
      showToast(`${changes.length}건 중 ${failed.length}건 처리 실패: ${failed[0]}`);
    }
    return failed;
  }

  // 같은 곡을 여러 학생이 신청했으면 ids에 전원이 들어옵니다. 처리도 전원에게 적용합니다.
  async function updateRequests(ids, payload, message = "저장했습니다") {
    const before = (requests || []).filter((r) => ids.includes(r.id));
    // 누르는 즉시 화면에 반영하고, 서버 저장이 끝나면 실제 값으로 다시 맞춥니다.
    setRequests((prev) =>
      (prev || []).map((r) =>
        ids.includes(r.id)
          ? {
              ...r,
              status: payload.status ?? r.status,
              scheduled_date:
                payload.scheduledDate === undefined ? r.scheduled_date : payload.scheduledDate,
              reject_reason:
                payload.rejectReason === undefined ? r.reject_reason : payload.rejectReason,
            }
          : r
      )
    );

    const failed = await saveAll(ids.map((id) => ({ id, payload })));
    if (failed.length) return;

    showToast(message, async () => {
      setToast(null);
      const undone = await saveAll(
        before.map((r) => ({
          id: r.id,
          payload: {
            status: r.status,
            scheduledDate: r.scheduled_date ?? null,
            rejectReason: r.reject_reason || "",
            notify: false,
          },
        }))
      );
      if (undone.length) return;
      // 승인·반려는 결과 메일이 이미 나갔을 수 있습니다.
      const mailed = payload.status === "approved" || payload.status === "rejected";
      showToast(
        mailed && payload.notify !== false
          ? "되돌렸습니다. 이미 보낸 결과 메일은 취소되지 않습니다."
          : "되돌렸습니다"
      );
    });
  }

  async function deleteRequests(ids) {
    const failed = [];
    for (const id of ids) {
      try {
        await adminFetch(`/api/admin/requests/${id}`, { method: "DELETE" });
      } catch (err) {
        failed.push(err.message);
      }
    }
    showToast(failed.length ? `삭제 실패: ${failed[0]}` : "삭제했습니다");
    loadRequests();
  }

  // 홈의 "할 일"에서 해당 탭의 해당 화면으로 바로 보냅니다.
  function go(nextView, detail) {
    if (nextView === "review" && detail) setFilter(detail);
    if (nextView === "schedule") setScheduleMode(detail || "list");
    if (nextView === "settings" && detail) setSettingsTab(detail);
    setView(nextView);
    window.scrollTo(0, 0);
  }

  async function logout() {
    try {
      await fetch("/api/admin/logout", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
    } finally {
      onLogout();
    }
  }

  const todayKey = localDateKey(new Date());

  return (
    <div className="ad-root">
      <header className="ad-top">
        <div className="ad-topin">
          <span className="ad-logo">on air</span>
          <nav className="ad-nav">
            {TABS.map((t) => (
              <button
                key={t.key}
                aria-current={view === t.key ? "page" : undefined}
                onClick={() => go(t.key)}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <button className="ad-link ad-push" onClick={logout}>
            로그아웃
          </button>
        </div>
      </header>

      <main className="ad-page">
        {loadError && (
          <div className="ad-alert" role="alert">
            {loadError}
            <button className="ad-link" onClick={loadRequests}>
              다시 불러오기
            </button>
          </div>
        )}

        {view === "home" && (
          <Home
            requests={requests}
            calendar={calendar}
            screening={screening}
            onUpdate={updateRequests}
            onGo={go}
          />
        )}

        {view === "review" && (
          <Review
            requests={requests}
            screening={screening?.map}
            filter={filter}
            onFilter={setFilter}
            onUpdate={updateRequests}
            onDelete={deleteRequests}
          />
        )}

        {view === "schedule" && (
          <div className="ad-stack">
            <div className="ad-seg" style={{ alignSelf: "flex-start" }}>
              {[
                ["list", "목록"],
                ["calendar", "달력"],
              ].map(([key, label]) => (
                <button
                  key={key}
                  aria-pressed={scheduleMode === key}
                  onClick={() => setScheduleMode(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            {scheduleMode === "list" ? (
              <ScheduleList
                requests={requests}
                overrides={calendar?.overrides}
                onUpdate={updateRequests}
              />
            ) : (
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
          </div>
        )}

        {view === "settings" && (
          <div className="ad-stack ad-narrow">
            <div className="ad-seg" style={{ alignSelf: "flex-start" }}>
              {SETTINGS_TABS.map((t) => (
                <button
                  key={t.key}
                  aria-pressed={settingsTab === t.key}
                  onClick={() => setSettingsTab(t.key)}
                >
                  {t.label}
                </button>
              ))}
            </div>
            {settingsTab === "manual" && (
              <ManualAddForm
                adminFetch={adminFetch}
                onAdded={() => {
                  loadRequests();
                  go("review", "approved");
                }}
              />
            )}
            {settingsTab === "ai" && (
              <AiScreeningView
                adminFetch={adminFetch}
                screening={screening}
                onReload={loadScreening}
                isMobile={isMobile}
              />
            )}
            {settingsTab === "blocklist" && (
              <BlocklistManager
                blocklist={blocklist}
                adminFetch={adminFetch}
                onChange={loadBlocklist}
              />
            )}
            {settingsTab === "danger" && (
              <DangerZone adminFetch={adminFetch} onChange={loadRequests} />
            )}
          </div>
        )}
      </main>

      {toast && (
        <div className="ad-toast" role="status">
          <div>
            {toast.text}
            {toast.undo && (
              <button className="ad-link" onClick={toast.undo}>
                되돌리기
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function EmptyNote({ children }) {
  return <p style={styles.emptyNote}>{children}</p>;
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
  const closeDay = useCallback(() => setDayFor(null), []);
  useEscape(closeDay, Boolean(dayFor));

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
      <div className="ad-cardhead">
        <button
          className="ad-btn"
          aria-label="이전 달"
          onClick={() => setMonthCursor(new Date(year, month - 1, 1))}
        >
          ‹
        </button>
        <h2 className="ad-h2">
          {year}년 {month + 1}월
        </h2>
        <button
          className="ad-btn"
          aria-label="다음 달"
          onClick={() => setMonthCursor(new Date(year, month + 1, 1))}
        >
          ›
        </button>
        <button className="ad-btn ad-push" onClick={() => setAdjustOpen(true)}>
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
                {songs.length > 0 && <span className="ad-calcount" style={styles.calendarDayCount}>{songs.length}</span>}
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
                    <div
                      key={s.id}
                      style={{
                        ...styles.calendarSongTag,
                        ...(s.status === "played" ? styles.calendarSongTagPlayed : {}),
                      }}
                      title={`${s.title} - ${s.artist}`}
                    >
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
                배정할 승인곡이 없습니다. 신청 검토에서 먼저 승인해 주세요.
              </EmptyNote>
            ) : (
              <>
                {approvedGroups.length > 1 && (
                  <SortSelect value={pickerSort} onChange={setPickerSort} />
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
// 홈에서 떼어낸 이유: 실행·설정·판정 관리가 한 패널에 다 들어가니 설명 문장만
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
      <details className="ad-fold" style={styles.aiPanel}>
        <summary>심사 설정</summary>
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
      </details>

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
  useEscape(onClose);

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
          방과후처럼 방학에도 학교에 오는 기간입니다. 그 기간 평일에 곡을 배정할 수 있습니다.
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
                곡이 예정보다 앞당겨질 수 있습니다. 끄면 뒤로만 밀립니다.
              </span>
            </span>
          </label>
        </div>

        {/* ── 건너뛸 날 ─────────────────────────────────────────────── */}
        <div style={styles.modalSectionLabel}>이 날은 방송 없음</div>
        <p style={styles.adjustLead}>
          체크한 날의 곡은 다음 방송일로 밀립니다. 공휴일은 체크하지 않아도 자동으로 밀립니다.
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
        검색에 안 나오는 곡을 직접 등록합니다. 검토 없이 바로 승인됩니다.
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
        ⚠ 이 화면의 작업은 되돌릴 수 없습니다. 신청곡 데이터를 지우는 기능이며,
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
  deleteLinkButton: {
    background: "none",
    border: "none",
    color: "var(--ad-dim)",
    fontSize: 12,
    cursor: "pointer",
    textDecoration: "underline",
    padding: 0,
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
    background: "var(--ad-surface)",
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
    background: "var(--ad-sunken)",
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
  calendarSongTagPlayed: {
    background: "var(--ad-bg)",
    color: "var(--ad-dim)",
  },
  calendarSongTag: {
    fontSize: 12,
    background: "var(--ad-accent-soft)",
    color: "var(--ad-accent-deep)",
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
    background: "rgba(23, 28, 34, 0.45)",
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
    background: "var(--ad-red-soft)",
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
  queueTitle: {
    fontSize: 13,
    fontWeight: 600,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
};
