"use client";

import { useState } from "react";
import Dialog from "@/app/components/Dialog";
import { fullDate, monthDay } from "@/lib/dates";
import { PER_DAY } from "./shared";

// 하는 일 두 가지:
//   1) 방학 중에도 등교하는 기간(겨울방학 방과후 등)을 등록합니다.
//   2) 방송이 없는 날을 빼고 예정곡을 뒤로 밉니다.
// 곡 수십 개의 날짜가 한 번에 바뀌므로 저장 전에 반드시 결과를 먼저 보여줍니다.
export default function AdjustDialog({ calendar, adminFetch, onClose, onApplied }) {
  const [ranges, setRanges] = useState(() => calendar?.overrides?.extraBroadcastRanges || []);
  const [skip, setSkip] = useState(() => ({ ...(calendar?.overrides?.skipDays || {}) }));
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [songsPerDay, setSongsPerDay] = useState(PER_DAY);
  // 빈칸을 메우며 처음부터 다시 채울지. 곡이 앞당겨질 수 있어 기본은 꺼 둡니다.
  const [compact, setCompact] = useState(false);

  if (!calendar) {
    return (
      <Dialog title="휴일·일정 조정" onClose={onClose}>
        <p>학사일정을 불러오지 못했습니다. 새로고침해 주세요.</p>
      </Dialog>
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
        setMessage({ type: "ok", text: "옮길 곡이 없습니다. 저장을 누르면 쉬는 날과 등교 기간만 저장됩니다." });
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

  const short = preview?.unplaced?.length || 0;

  return (
    <Dialog title="휴일·일정 조정" onClose={onClose} wide>
      <div className="adjust">
        {calendar.conflicts > 0 && (
          <p className="callout callout-bad">
            방송이 없는 날 {calendar.conflicts}일에 곡이 잡혀 있습니다. 아래 날짜를 고르지 않아도 결과 보기를
            누르면 다음 방송일로 옮겨집니다.
          </p>
        )}

        <section>
          <h3>방송을 쉬는 날</h3>
          <p className="fine">고른 날의 곡은 다음 방송일로 밀립니다. 공휴일은 고르지 않아도 됩니다.</p>
          <ul className="adjust-days">
            {days.map((d) =>
              d.conflict ? (
                <li key={d.date} className="bad">
                  <b>{fullDate(d.date)}</b> {d.reason}, {d.songs}곡 옮겨야 함
                </li>
              ) : (
                <li key={d.date}>
                  <label>
                    <input
                      type="checkbox"
                      checked={Boolean(skip[d.date])}
                      onChange={() => toggleDay(d.date, d.caution)}
                    />
                    <b>{fullDate(d.date)}</b>
                    <span>
                      {d.songs > 0 ? `${d.songs}곡` : "비어 있음"}
                      {d.caution ? `, ${d.caution}` : ""}
                    </span>
                  </label>
                </li>
              )
            )}
          </ul>
        </section>

        <section>
          <h3>방학인데 등교하는 기간</h3>
          <p className="fine">방과후 수업처럼 방학에도 방송하는 기간입니다.</p>
          {ranges.map((r, i) => (
            <div key={i} className="adjust-range">
              <input
                className="input"
                value={r.name}
                onChange={(e) => updateRange(i, "name", e.target.value)}
                aria-label="기간 이름"
                maxLength={40}
              />
              <input
                className="input"
                type="date"
                value={r.start}
                onChange={(e) => updateRange(i, "start", e.target.value)}
                aria-label="시작일"
              />
              <input
                className="input"
                type="date"
                value={r.end}
                onChange={(e) => updateRange(i, "end", e.target.value)}
                aria-label="종료일"
              />
              <button className="link" onClick={() => removeRange(i)}>
                빼기
              </button>
            </div>
          ))}
          <button className="btn btn-sm" onClick={addRange}>
            기간 추가
          </button>
        </section>

        <section>
          <h3>옮기는 방법</h3>
          <label className="check">
            하루
            <input
              className="input input-num"
              type="number"
              min={1}
              max={10}
              value={songsPerDay}
              onChange={(e) => setPlan(() => setSongsPerDay(Number(e.target.value) || 1))}
            />
            곡까지
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={compact}
              onChange={(e) => setPlan(() => setCompact(e.target.checked))}
            />
            빈 날을 메우며 앞으로 당기기 (끄면 뒤로만 밀립니다)
          </label>
        </section>

        {preview?.moves.length > 0 && (
          <section>
            <h3>{preview.moves.length}곡이 옮겨집니다</h3>
            <ul className="autolist">
              {preview.moves.map((m, i) => (
                <li key={i}>
                  <span>
                    {monthDay(m.oldDate)} → {monthDay(m.newDate)}
                  </span>
                  <b>{m.title}</b>
                </li>
              ))}
            </ul>
          </section>
        )}
        {short > 0 && (
          <p className="callout callout-bad">
            남은 방송일이 모자라 {short}곡이 들어갈 자리가 없습니다. 하루 곡 수를 늘리거나 등교 기간을 더해 주세요.
          </p>
        )}
        {message && (
          <p className={`callout${message.type === "error" ? " callout-bad" : ""}`} role="status">
            {message.text}
          </p>
        )}

        <div className="adjust-foot">
          <button className={`btn btn-big${preview ? "" : " btn-main"}`} disabled={busy} onClick={runPreview}>
            {busy && !preview ? "계산하는 중" : "결과 보기"}
          </button>
          {preview && (
            <button className="btn btn-main btn-big" disabled={busy || short > 0} onClick={apply}>
              {preview.moves.length ? `${preview.moves.length}곡 옮기고 저장` : "저장"}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
