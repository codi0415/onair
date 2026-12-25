"use client";

import { useState } from "react";
import Cover from "@/app/components/Cover";
import { fullDate, monthDay } from "@/lib/dates";
import { kstDateKey } from "@/lib/kstWeek";

const OPEN = ["pending", "approved", "scheduled"];

// 신청이 지금 어디까지 왔는지. step은 신청 → 승인 → 방송 세 칸 중 채워진 칸 수입니다.
export function progressOf(r, today) {
  if (r.status === "rejected") return { done: true, text: "이번에는 틀지 못해요" };
  if (r.status === "played" || (r.status === "scheduled" && r.scheduled_date < today)) {
    return { done: true, text: r.scheduled_date ? `${fullDate(r.scheduled_date)}에 나왔어요` : "방송했어요" };
  }
  if (r.status === "scheduled") {
    return {
      step: 3,
      date: r.scheduled_date,
      text: r.scheduled_date === today ? "오늘 나와요" : `${fullDate(r.scheduled_date)}에 나와요`,
    };
  }
  if (r.status === "approved") return { step: 2, text: "승인됐어요. 날짜를 정하고 있어요" };
  return { step: 1, text: "방송부가 확인하고 있어요" };
}

export default function Mine({ requests, error, today, news, onDate, onCancel, onRetry }) {
  const [asking, setAsking] = useState(null);
  const [busy, setBusy] = useState(false);

  if (error) {
    return (
      <p className="empty">
        신청 내역을 불러오지 못했어요.{" "}
        <button className="link" onClick={onRetry}>
          다시 시도
        </button>
      </p>
    );
  }
  if (!requests) return <p className="empty">불러오는 중</p>;
  if (requests.length === 0) {
    return <p className="empty">아직 신청한 곡이 없어요. 아침에 듣고 싶은 노래를 검색해 보세요.</p>;
  }

  const rows = requests.map((r) => ({ r, p: progressOf(r, today) }));
  // 방금 결과가 나온 곡은 끝난 곡이어도 위에 둡니다. 접힌 목록 안에 있으면 못 봅니다.
  const now = rows.filter((x) => !x.p.done || news.has(x.r.id));
  const past = rows.filter((x) => x.p.done && !news.has(x.r.id));

  async function cancel(id) {
    setBusy(true);
    await onCancel(id);
    setBusy(false);
    setAsking(null);
  }

  const render = ({ r, p }) => (
    <li key={r.id} className="req">
      <Cover src={r.album_image_url} title={r.title} />
      <div className="req-body">
        <b>{r.title}</b>
        <span>{r.artist}</span>
        {p.step && (
          <span className="steps" aria-hidden="true">
            {["신청", "승인", "방송"].map((label, i) => (
              <i key={label} className={i < p.step ? "on" : ""}>
                {label}
              </i>
            ))}
          </span>
        )}
        <span className="req-state">
          {news.has(r.id) && <em>새 소식</em>}
          {p.date ? (
            <button className="link" onClick={() => onDate(p.date)}>
              {p.text}
            </button>
          ) : (
            p.text
          )}
        </span>
        {r.status === "rejected" && r.reject_reason && <span>{r.reject_reason}</span>}
        {r.status === "pending" &&
          (asking === r.id ? (
            <span className="req-ask">
              이 신청을 취소할까요?
              <button className="btn btn-sm" disabled={busy} onClick={() => cancel(r.id)}>
                {busy ? "취소하는 중" : "신청 취소"}
              </button>
              <button className="btn btn-sm btn-plain" onClick={() => setAsking(null)}>
                그대로 두기
              </button>
            </span>
          ) : (
            <button className="link req-cancel" onClick={() => setAsking(r.id)}>
              신청 취소
            </button>
          ))}
      </div>
      <span className="req-when">{monthDay(kstDateKey(r.created_at))} 신청</span>
    </li>
  );

  return (
    <>
      {now.length > 0 ? (
        <ul className="reqs">{now.map(render)}</ul>
      ) : (
        <p className="empty">지금 진행 중인 신청이 없어요.</p>
      )}
      {past.length > 0 && (
        <details className="past">
          <summary>지난 신청 {past.length}곡</summary>
          <ul className="reqs">{past.map(render)}</ul>
        </details>
      )}
    </>
  );
}

// 지난번에 본 뒤로 결과가 바뀐 신청을 찾습니다.
// 결과 메일이 꺼져 있어도 다음에 들어왔을 때 무엇이 달라졌는지 바로 보이게 하려는 것입니다.
export function collectNews(studentId, requests) {
  const key = `onair-seen:${studentId}`;
  const now = Object.fromEntries(requests.map((r) => [r.id, `${r.status}|${r.scheduled_date || ""}`]));
  let before = null;
  try {
    before = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify(now));
  } catch {
    /* 저장이 막힌 브라우저에서는 새 소식 표시만 빠집니다 */
  }
  if (!before) return [];
  return requests
    .filter((r) => r.status !== "pending" && before[r.id] && before[r.id] !== now[r.id])
    // 방송 완료 처리는 새 소식이 아닙니다.
    .filter((r) => r.status !== "played")
    .map((r) => r.id);
}

export function isOpen(r) {
  return OPEN.includes(r.status);
}
