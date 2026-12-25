"use client";

import { useState } from "react";

export function Blocklist({ blocklist, adminFetch, onChange }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");

  async function run(url, options) {
    setError("");
    try {
      await adminFetch(url, options);
      setText("");
      onChange();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <section>
      <h2>비속어 사전</h2>
      <p>곡 제목이나 가수 이름에 이 말이 있으면 심사할 때 경고가 붙습니다. 가사는 보지 않습니다.</p>
      <form
        className="set-line"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) {
            run("/api/admin/blocklist", { method: "POST", body: JSON.stringify({ keyword: text.trim() }) });
          }
        }}
      >
        <input
          className="input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={100}
          placeholder="추가할 말"
          aria-label="추가할 말"
        />
        <button className="btn btn-main">추가</button>
      </form>
      {error && <p className="error">{error}</p>}
      <div className="chips">
        {blocklist.map((k) => (
          <button
            key={k.id}
            aria-label={`${k.keyword} 빼기`}
            onClick={() => run(`/api/admin/blocklist?id=${encodeURIComponent(k.id)}`, { method: "DELETE" })}
          >
            {k.keyword} ✕
          </button>
        ))}
      </div>
      {blocklist.length === 0 && <p className="empty">아직 등록한 말이 없습니다.</p>}
    </section>
  );
}

const SCOPES = [
  ["played", "방송이 끝난 곡"],
  ["rejected", "반려한 곡"],
  ["all", "모든 신청 (예정된 곡 포함)"],
];

export function Reset({ adminFetch, onChange }) {
  const [scope, setScope] = useState(null);
  const [phrase, setPhrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const out = await adminFetch("/api/admin/reset", {
        method: "POST",
        body: JSON.stringify({ scope, confirmText: phrase }),
      });
      setMessage({ text: `신청 ${out.deleted ?? 0}건을 지웠습니다.` });
      setScope(null);
      onChange();
    } catch (err) {
      setMessage({ bad: true, text: err.message });
    } finally {
      setPhrase("");
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>데이터 삭제</h2>
      <p>지운 신청은 되돌릴 수 없습니다. 한 곡만 지우려면 전체 곡에서 찾아 삭제하세요.</p>
      <div className="chips">
        {SCOPES.map(([key, label]) => (
          <button key={key} aria-pressed={scope === key} onClick={() => setScope(key)}>
            {label}
          </button>
        ))}
      </div>
      {scope && (
        <form className="form" onSubmit={submit}>
          <label>
            삭제 확인 문구
            <input
              className="input"
              type="password"
              autoComplete="off"
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
            />
            <span className="fine">방송부 담당자가 알고 있는 문구입니다.</span>
          </label>
          <button className="btn btn-bad" disabled={busy || phrase.trim().length < 8}>
            {busy ? "지우는 중" : `${SCOPES.find(([k]) => k === scope)[1]} 삭제`}
          </button>
        </form>
      )}
      {message && <p className={`callout${message.bad ? " callout-bad" : ""}`}>{message.text}</p>}
    </section>
  );
}
