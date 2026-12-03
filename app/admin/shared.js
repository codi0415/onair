"use client";

import { useEffect } from "react";
import { songKey } from "@/lib/songKey";

// 방송부 화면의 여러 탭이 같이 쓰는 날짜 계산과 작은 조각들.

// 오늘 날짜를 "YYYY-MM-DD"로. scheduled_date가 Postgres date 타입이라
// UTC 기준으로 변환하면 한국 시간 기준 날짜와 하루가 어긋날 수 있어 로컬 기준으로 직접 만듭니다.
export function localDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

function toDate(dateKey) {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function shiftDate(dateKey, days) {
  const date = toDate(dateKey);
  date.setDate(date.getDate() + days);
  return localDateKey(date);
}

export function weekdayOf(dateKey) {
  return WEEKDAYS[toDate(dateKey).getDay()];
}

// "2026-08-04" → "8월 4일 (화)". 요일이 있어야 "내일이 토요일이라 방송이 없네"가 바로 됩니다.
export function friendlyDate(dateKey) {
  if (!dateKey) return "";
  const date = toDate(dateKey);
  if (Number.isNaN(date.getTime())) return dateKey;
  return `${date.getMonth() + 1}월 ${date.getDate()}일 (${WEEKDAYS[date.getDay()]})`;
}

// "오늘"/"내일"처럼 사람이 바로 읽는 표현. 그 외에는 null을 돌려 날짜만 쓰게 합니다.
export function relativeDayLabel(dateKey, todayKey) {
  if (!dateKey) return null;
  if (dateKey === todayKey) return "오늘";
  if (dateKey === shiftDate(todayKey, 1)) return "내일";
  if (dateKey === shiftDate(todayKey, -1)) return "어제";
  return null;
}

/**
 * 같은 곡을 여러 명이 신청했으면 방송 완료·배정 취소는 그 신청 전부에 적용돼야 합니다.
 * 화면에는 dedupeBySong으로 대표 한 건만 보이므로, 대표 건으로부터 나머지 id를 되찾습니다.
 * 배정일까지 같이 보는 이유: 같은 곡이 다른 날에도 잡혀 있으면 그 날 것까지 건드리면 안 됩니다.
 */
export function sameSongIds(pool, representative) {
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

const SORT_OPTIONS = [
  { key: "oldest", label: "먼저 신청한 순" },
  { key: "recent", label: "최근 신청한 순" },
  { key: "popular", label: "신청자 많은 순" },
  { key: "title", label: "곡명순" },
];

export function sortGroups(groups, sortKey) {
  const first = (g) => new Date(g[0].created_at).getTime();
  const sorted = [...groups];
  switch (sortKey) {
    case "popular":
      // 신청자 많은 순. 같은 인원이면 먼저 신청된 곡이 앞으로.
      return sorted.sort((a, b) => b.length - a.length || first(a) - first(b));
    case "recent":
      return sorted.sort((a, b) => first(b) - first(a));
    case "title":
      return sorted.sort((a, b) => (a[0].title || "").localeCompare(b[0].title || "", "ko"));
    default:
      return sorted.sort((a, b) => first(a) - first(b));
  }
}

export function SortSelect({ value, onChange }) {
  return (
    <select
      className="ad-select"
      aria-label="정렬"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {SORT_OPTIONS.map((o) => (
        <option key={o.key} value={o.key}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

// 앨범아트가 없으면 곡명 첫 글자로 대신합니다.
export function Art({ src, title }) {
  if (src) return <img className="ad-art" src={src} alt="" loading="lazy" />;
  return (
    <span className="ad-art" aria-hidden="true">
      {String(title || "♪").trim()[0]}
    </span>
  );
}

export function useEscape(onClose, active = true) {
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, active]);
}
