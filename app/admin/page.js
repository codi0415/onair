"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { stopPreview } from "@/app/components/player";
import { kstDateKey } from "@/lib/kstWeek";
import AiSettings from "./_settings/Ai";
import { Blocklist, Reset } from "./_settings/Others";
import Library from "./Library";
import Plan from "./Plan";
import Review from "./Review";
import { reviewQueue, withPhase } from "./shared";
import "./admin.css";

// 비밀번호는 로그인 요청 한 번에만 쓰고 브라우저에 저장하지 않습니다. 이후 인증은 httpOnly 쿠키가 합니다.

const SETTINGS = [
  ["ai", "AI 심사"],
  ["blocklist", "비속어 사전"],
  ["reset", "데이터 삭제"],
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

  if (restoring) return null;

  if (!authed) {
    return (
      <main className="gate">
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            tryLogin();
          }}
        >
          <span className="wordmark">ON AIR</span>
          <h1>방송부</h1>
          <label>
            비밀번호
            <input
              className="input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoFocus
            />
          </label>
          {authError && (
            <p className="error" role="alert">
              {authError}
            </p>
          )}
          <button className="btn btn-main btn-big" disabled={busy || !password}>
            {busy ? "확인하는 중" : "들어가기"}
          </button>
        </form>
      </main>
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
  const [requests, setRequests] = useState(null);
  const [blocklist, setBlocklist] = useState([]);
  const [calendar, setCalendar] = useState(null);
  const [screening, setScreening] = useState(null);
  const [view, setView] = useState("review");
  const [settingsTab, setSettingsTab] = useState("ai");
  const [picked, setPicked] = useState(null); // 편성에서 들고 있는 곡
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

  // [{ id, payload }]를 저장하고 화면을 다시 맞춥니다. 건별로 보내야 신청자마다 결과가 기록됩니다.
  async function saveAll(changes) {
    const byId = new Map(changes.map((c) => [c.id, c.payload]));
    // 누르는 즉시 화면에 반영하고, 저장이 끝나면 서버 값으로 다시 맞춥니다.
    setRequests((prev) =>
      (prev || []).map((r) => {
        const p = byId.get(r.id);
        if (!p) return r;
        return {
          ...r,
          status: p.status ?? r.status,
          scheduled_date: p.scheduledDate === undefined ? r.scheduled_date : p.scheduledDate,
          reject_reason: p.rejectReason === undefined ? r.reject_reason : p.rejectReason,
        };
      })
    );
    const failed = [];
    savingRef.current += 1;
    for (const { id, payload } of changes) {
      try {
        await adminFetch(`/api/admin/requests/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
      } catch (err) {
        failed.push(err.message);
      }
    }
    savingRef.current -= 1;
    await loadRequests();
    loadCalendar();
    if (failed.length) showToast(`${changes.length}건 중 ${failed.length}건을 저장하지 못했습니다. ${failed[0]}`);
    return failed.length === 0;
  }

  async function applyChanges(changes, message) {
    const ids = new Set(changes.map((c) => c.id));
    const before = (requests || []).filter((r) => ids.has(r.id));
    if (!(await saveAll(changes))) return;
    showToast(message, async () => {
      setToast(null);
      const ok = await saveAll(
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
      if (ok) showToast("되돌렸습니다");
    });
  }

  const updateRequests = (ids, payload, message) =>
    applyChanges(ids.map((id) => ({ id, payload })), message);

  async function deleteRequests(ids) {
    const failed = [];
    for (const id of ids) {
      try {
        await adminFetch(`/api/admin/requests/${id}`, { method: "DELETE" });
      } catch (err) {
        failed.push(err.message);
      }
    }
    showToast(failed.length ? `삭제하지 못했습니다. ${failed[0]}` : "삭제했습니다");
    loadRequests();
  }

  function go(next) {
    stopPreview();
    setPicked(null);
    setView(next);
    window.scrollTo(0, 0);
  }

  async function logout() {
    try {
      await adminFetch("/api/admin/logout", { method: "POST" });
    } catch {
      /* 이미 만료된 세션이면 그대로 로그인 화면으로 갑니다 */
    }
    onLogout();
  }

  const today = kstDateKey();
  const rows = useMemo(() => requests && withPhase(requests, today), [requests, today]);
  // 처음 열 때 한 번만: 심사할 곡이 없으면 편성부터 보여줍니다.
  const opened = useRef(false);
  useEffect(() => {
    if (!requests || opened.current) return;
    opened.current = true;
    if (!requests.some((r) => r.status === "pending")) setView("plan");
  }, [requests]);
  const queue = useMemo(() => rows && reviewQueue(rows, screening?.map), [rows, screening]);
  const refreshCalendar = async () => {
    await loadCalendar();
    await loadRequests();
  };

  const tabs = [
    ["review", "심사", queue?.length],
    ["plan", "편성"],
    ["library", "전체 곡"],
    ["settings", "설정"],
  ];

  return (
    <div className="staff">
      <header className="staff-top">
        <span className="wordmark">ON AIR</span>
        <nav>
          {tabs.map(([key, label, count]) => (
            <button key={key} aria-current={view === key ? "page" : undefined} onClick={() => go(key)}>
              {label}
              {count > 0 && <span>{count}</span>}
            </button>
          ))}
        </nav>
        <button className="account" onClick={logout}>
          로그아웃
        </button>
      </header>

      <main className="staff-main">
        {loadError && (
          <p className="callout callout-bad" role="alert">
            {loadError}{" "}
            <button className="link" onClick={loadRequests}>
              다시 불러오기
            </button>
          </p>
        )}

        {view === "review" && <Review queue={queue} onUpdate={updateRequests} onPlan={() => go("plan")} />}

        {view === "plan" && (
          <Plan
            rows={rows}
            today={today}
            calendar={calendar}
            picked={picked}
            onPick={setPicked}
            onUpdate={updateRequests}
            onApply={applyChanges}
            adminFetch={adminFetch}
            onCalendarChange={refreshCalendar}
          />
        )}

        {view === "library" && (
          <Library
            rows={rows}
            onUpdate={updateRequests}
            onDelete={deleteRequests}
            onReview={() => go("review")}
            onMove={(song) => {
              go("plan");
              setPicked(song);
            }}
            adminFetch={adminFetch}
            onAdded={(title) => {
              showToast(`‘${title}’ 추가했습니다. 편성에서 날짜를 정하세요`);
              loadRequests();
            }}
          />
        )}

        {view === "settings" && (
          <div className="settings">
            <nav>
              {SETTINGS.map(([key, label]) => (
                <button key={key} aria-current={settingsTab === key ? "page" : undefined} onClick={() => setSettingsTab(key)}>
                  {label}
                </button>
              ))}
            </nav>
            <div>
              {settingsTab === "ai" && (
                <AiSettings adminFetch={adminFetch} screening={screening} onReload={loadScreening} />
              )}
              {settingsTab === "blocklist" && (
                <Blocklist blocklist={blocklist} adminFetch={adminFetch} onChange={loadBlocklist} />
              )}
              {settingsTab === "reset" && <Reset adminFetch={adminFetch} onChange={refreshCalendar} />}
            </div>
          </div>
        )}
      </main>

      {toast && (
        <div className="toast" role="status">
          {toast.text}
          {toast.undo && (
            <button className="link" onClick={toast.undo}>
              되돌리기
            </button>
          )}
        </div>
      )}
    </div>
  );
}
