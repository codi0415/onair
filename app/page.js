"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Air from "./_student/Air";
import Login from "./_student/Login";
import Mine, { collectNews, isOpen } from "./_student/Mine";
import Results from "./_student/Results";
import Dialog from "./components/Dialog";
import { stopPreview } from "./components/player";
import { addDays } from "@/lib/dates";
import { kstDateKey } from "@/lib/kstWeek";
import { songKey } from "@/lib/songKey";

// 한 화면에 세 가지: 다음 아침에 나올 노래, 검색, 내 신청.
// 로그인은 신청하는 순간에만 묻습니다. 편성은 누구나 볼 수 있는 정보입니다.

const EMPTY_SEARCH = { query: "", tracks: [], loading: false, notice: null };

async function getJson(url) {
  const res = await fetch(url, { credentials: "same-origin" });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "조회 실패");
  return data;
}

// 날짜가 잡힌 곡을 날짜별로 묶습니다.
function groupDays(upcoming, today) {
  if (!upcoming) return null;
  const byDate = new Map();
  for (const s of upcoming) {
    if (!s.scheduledDate || s.scheduledDate < today) continue;
    if (!byDate.has(s.scheduledDate)) byDate.set(s.scheduledDate, []);
    byDate.get(s.scheduledDate).push(s);
  }
  return [...byDate].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, songs]) => ({ date, songs }));
}

export default function StudentPage() {
  const today = kstDateKey();
  const [config, setConfig] = useState(null);
  const [session, setSession] = useState(null);
  const [quota, setQuota] = useState(null);
  const [mine, setMine] = useState(null);
  const [mineError, setMineError] = useState(false);
  const [news, setNews] = useState(() => new Set());
  const [upcoming, setUpcoming] = useState(null);
  const [upcomingError, setUpcomingError] = useState(false);
  const [notice, setNotice] = useState(null);

  const [date, setDate] = useState(null);
  const [searching, setSearching] = useState(false);
  const [text, setText] = useState("");
  const [search, setSearch] = useState(EMPTY_SEARCH);
  const [applying, setApplying] = useState(null);
  const [login, setLogin] = useState(null); // null | { song }
  const [toast, setToast] = useState(null);

  const input = useRef(null);
  const seq = useRef(0);
  const toastTimer = useRef(null);
  const authed = session?.authenticated === true;
  const studentId = session?.studentId;

  const flash = useCallback((message, bad = false) => {
    clearTimeout(toastTimer.current);
    setToast({ message, bad });
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }, []);

  const loadSession = useCallback(async () => {
    const data = await getJson("/api/auth/me").catch(() => ({ authenticated: false }));
    setSession(data);
  }, []);

  const loadMine = useCallback(async () => {
    setMineError(false);
    getJson("/api/requests?scope=quota")
      .then((d) => setQuota(d.quota))
      .catch(() => {});
    try {
      const { requests } = await getJson("/api/requests?scope=mine");
      setMine(requests);
      const fresh = collectNews(studentId, requests);
      if (fresh.length) setNews((prev) => new Set([...prev, ...fresh]));
    } catch {
      setMineError(true);
    }
  }, [studentId]);

  useEffect(() => {
    loadSession();
    getJson("/api/auth/config")
      .then(setConfig)
      .catch(() => {});
    getJson("/api/requests?scope=upcoming")
      .then((d) => setUpcoming(d.requests))
      .catch(() => setUpcomingError(true));
  }, [loadSession]);

  useEffect(() => {
    if (!authed) {
      setMine(null);
      setQuota(null);
      setNews(new Set());
      return;
    }
    loadMine();
    getJson("/api/notice")
      .then((d) => setNotice(d.notice || null))
      .catch(() => {});
  }, [authed, loadMine]);

  // ── 검색 ────────────────────────────────────────────────────────────────

  const runSearch = useCallback(async (raw) => {
    const q = raw.trim();
    const id = ++seq.current; // 늦게 도착한 옛 검색이 최신 결과를 덮어쓰지 않도록
    if (q.length < 2) {
      setSearch(EMPTY_SEARCH);
      return;
    }
    setSearch((s) => ({ ...s, loading: true, notice: null }));
    try {
      const data = await getJson(`/api/search?q=${encodeURIComponent(q)}`);
      if (id === seq.current) {
        setSearch({ query: q, tracks: data.tracks || [], loading: false, notice: data.notice || null });
      }
    } catch (err) {
      if (id === seq.current) setSearch({ query: q, tracks: [], loading: false, notice: err.message });
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => runSearch(text), 400);
    return () => clearTimeout(timer);
  }, [text, runSearch]);

  // 휴대폰에서 뒤로 가기를 누르면 사이트를 나가지 않고 검색만 닫힙니다.
  function openSearch() {
    // 넓은 화면에서는 검색 결과가 옆에 나오므로 화면을 바꾸지 않습니다.
    if (searching || !window.matchMedia("(max-width: 899px)").matches) return;
    window.history.pushState({ search: true }, "");
    setSearching(true);
    window.scrollTo(0, 0);
  }
  function closeSearch() {
    if (searching) window.history.back();
  }
  useEffect(() => {
    const onPop = () => {
      setSearching(false);
      setText("");
      setSearch(EMPTY_SEARCH);
      window.scrollTo(0, 0);
      stopPreview();
      input.current?.blur();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  function clearSearch() {
    setText("");
    setSearch(EMPTY_SEARCH);
    input.current?.focus();
  }

  // ── 신청 ────────────────────────────────────────────────────────────────

  async function apply(song) {
    if (!authed) {
      setLogin({ song });
      return;
    }
    await send(song);
  }

  async function send(song) {
    setApplying(song.itunesTrackId || "manual");
    try {
      const res = await fetch("/api/requests", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          song.manual
            ? { title: song.title, artist: song.artist, isManual: true, explicit: false }
            : {
                itunesTrackId: song.itunesTrackId,
                title: song.title,
                artist: song.artist,
                albumImageUrl: song.albumImageUrl,
                previewUrl: song.previewUrl,
                explicit: song.explicit,
                isManual: false,
                trackToken: song.trackToken, // 검색 결과에 함께 내려온 서명
              }
        ),
      });
      const data = await res.json();
      if (res.status === 401) {
        setSession({ authenticated: false });
        setLogin({ song });
        return;
      }
      if (data.quota) setQuota(data.quota);
      if (!res.ok) {
        flash(data.error || "신청하지 못했어요.", true);
        return;
      }
      flash(`‘${song.title}’ 신청했어요. 이번 주에 ${data.quota.remaining}곡 더 신청할 수 있어요.`);
      loadMine();
    } catch {
      flash("신청하지 못했어요. 인터넷 연결을 확인해 주세요.", true);
    } finally {
      setApplying(null);
    }
  }

  async function cancel(id) {
    try {
      const res = await fetch(`/api/requests?id=${id}`, { method: "DELETE", credentials: "same-origin" });
      const data = await res.json();
      flash(res.ok ? "신청을 취소했어요." : data.error || "취소하지 못했어요.", !res.ok);
    } catch {
      flash("취소하지 못했어요. 인터넷 연결을 확인해 주세요.", true);
    }
    await loadMine();
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => {});
    setSession({ authenticated: false });
  }

  // ── 화면 ────────────────────────────────────────────────────────────────

  const days = useMemo(() => groupDays(upcoming, today), [upcoming, today]);
  const undated = useMemo(() => (upcoming || []).filter((s) => !s.scheduledDate), [upcoming]);
  const myKeys = useMemo(() => new Set((mine || []).map((r) => songKey(r.title, r.artist))), [mine]);
  // 오전에는 오늘 나온 곡, 오후부터는 다음에 나올 곡을 먼저 보여줍니다.
  const kstHour = (new Date().getUTCHours() + 9) % 24;
  const from = kstHour < 12 ? today : addDays(today, 1);
  const shownDate = date || (days?.find((d) => d.date >= from) || days?.[0])?.date;

  const account = session && (
    <button className="account" onClick={authed ? logout : () => setLogin({})}>
      {authed ? `${studentId} 로그아웃` : "로그인"}
    </button>
  );

  return (
    <div className={`app${searching ? " app-searching" : ""}`}>
      <Air
        days={days}
        undated={undated}
        error={upcomingError}
        today={today}
        date={shownDate}
        onDate={(d) => {
          stopPreview();
          setDate(d);
        }}
        myKeys={myKeys}
        account={account}
      />

      <main className="desk">
        <form
          className="finder"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            runSearch(text);
            input.current?.blur();
          }}
        >
          {searching && (
            <button type="button" className="icon-btn finder-back" aria-label="검색 닫기" onClick={closeSearch}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M10 3L5 8l5 5" stroke="currentColor" strokeWidth="1.8" fill="none" />
              </svg>
            </button>
          )}
          <input
            ref={input}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onFocus={openSearch}
            maxLength={60}
            enterKeyHint="search"
            autoComplete="off"
            placeholder="아침에 듣고 싶은 노래"
            aria-label="신청할 노래 검색"
          />
          {text && (
            <button type="button" className="link" onClick={clearSearch}>
              지우기
            </button>
          )}
        </form>

        {(searching || text) && (
          <Results
            search={search}
            today={today}
            upcoming={upcoming}
            mineOpen={(mine || []).filter(isOpen)}
            quota={quota}
            applying={applying}
            onApply={apply}
          />
        )}

        <section className="mine" hidden={text.length > 0}>
          <div className="mine-head">
            <h2>내 신청</h2>
            {quota && (
              <span>
                {quota.remaining > 0
                  ? `이번 주에 ${quota.remaining}곡 더 신청할 수 있어요`
                  : "이번 주 신청을 다 썼어요. 월요일에 다시 열려요"}
              </span>
            )}
          </div>
          {session && !authed ? (
            <p className="empty">
              <button className="link" onClick={() => setLogin({})}>
                로그인
              </button>
              하면 신청한 곡이 어디까지 왔는지 볼 수 있어요.
            </p>
          ) : (
            <Mine
              requests={mine}
              error={mineError}
              today={today}
              news={news}
              onCancel={cancel}
              onRetry={loadMine}
              onDate={(d) => {
                setDate(d);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
            />
          )}
        </section>

        <footer className="foot">울산과학고 방송부 · 만든 곳 LAYOUT</footer>
      </main>

      {login && (
        <Login
          config={config}
          song={login.song}
          onClose={() => setLogin(null)}
          onDone={async () => {
            const { song } = login;
            await loadSession();
            setLogin(null);
            if (song) await send(song);
          }}
        />
      )}

      {notice && (
        <Dialog title="공지">
          <div className="form">
            <p className="notice-body">{notice.body}</p>
            {notice.sign && <p>{notice.sign}</p>}
            <button
              className="btn btn-main"
              data-focus
              onClick={() => {
                setNotice(null);
                // 기록에 실패하면 다음 접속 때 한 번 더 뜹니다.
                fetch("/api/notice", {
                  method: "POST",
                  credentials: "same-origin",
                  headers: { "Content-Type": "application/json" },
                  body: "{}",
                }).catch(() => {});
              }}
            >
              확인
            </button>
          </div>
        </Dialog>
      )}

      {toast && (
        <div className={`toast${toast.bad ? " toast-bad" : ""}`} role="status">
          {toast.message}
        </div>
      )}
    </div>
  );
}
