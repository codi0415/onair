"use client";

import { useState } from "react";
import { dedupeBySong, groupBySong } from "@/lib/songKey";
import { classifyDate } from "@/lib/schoolCalendar";
import { Art, friendlyDate, localDateKey, shiftDate, weekdayOf } from "./shared";
import StoryImage from "./StoryImage";

// 들어오자마자 볼 것은 두 가지뿐입니다: 지금 할 일, 그리고 이번 주에 뭐가 나가는지.
// 나머지 정보는 각 탭에 있으므로 여기서 다시 보여주지 않습니다.
export default function Home({ requests, calendar, screening, onUpdate, onGo }) {
  const todayKey = localDateKey(new Date());
  // 주말에는 이미 끝난 주보다 다음 주가 궁금합니다.
  const isWeekend = ["토", "일"].includes(weekdayOf(todayKey));
  const [weekOffset, setWeekOffset] = useState(isWeekend ? 1 : 0);
  const [storyOpen, setStoryOpen] = useState(false);

  if (requests === null) return <p className="ad-note">불러오는 중…</p>;

  const pending = groupBySong(requests.filter((r) => r.status === "pending"));
  const flagged = pending.filter((g) => g.some((r) => r.needs_review)).length;
  const undated = groupBySong(requests.filter((r) => r.status === "approved")).length;
  const aired = requests.filter((r) => r.scheduled_date && ["scheduled", "played"].includes(r.status));
  const overdue = dedupeBySong(
    aired.filter((r) => r.status === "scheduled" && r.scheduled_date < todayKey)
  ).length;

  const todos = [
    pending.length > 0 && {
      label: "검토할 신청",
      count: pending.length,
      note: flagged > 0 ? `${flagged}곡은 확인 필요` : null,
      go: () => onGo("review", "pending"),
    },
    overdue > 0 && {
      label: "완료 처리가 밀린 곡",
      count: overdue,
      go: () => onGo("schedule"),
    },
    calendar?.conflicts > 0 && {
      label: "방송 없는 날에 잡힌 곡",
      count: calendar.conflicts,
      unit: "일",
      go: () => onGo("schedule", "calendar"),
    },
    undated > 0 && {
      label: "날짜를 정할 곡",
      count: undated,
      go: () => onGo("schedule", "calendar"),
    },
    screening?.enabled &&
      screening.unscreened > 0 && {
        label: "AI 심사 안 한 곡",
        count: screening.unscreened,
        go: () => onGo("settings", "ai"),
      },
  ].filter(Boolean);

  // 이번 주 월요일. getDay()는 일요일이 0이라 월요일 기준으로 보정합니다.
  const back = (new Date().getDay() + 6) % 7;
  const monday = shiftDate(todayKey, weekOffset * 7 - back);
  const week = [0, 1, 2, 3, 4].map((i) => {
    const date = shiftDate(monday, i);
    const raw = aired.filter((r) => r.scheduled_date === date);
    const school = classifyDate(date, calendar?.overrides);
    return {
      date,
      songs: dedupeBySong(raw),
      openIds: raw.filter((r) => r.status === "scheduled").map((r) => r.id),
      closed: school.broadcast ? null : school.reason,
    };
  });

  return (
    <div className="ad-stack">
      <section className="ad-card">
        <h2 className="ad-h2">할 일</h2>
        {todos.length === 0 ? (
          <p className="ad-note">밀린 일이 없습니다.</p>
        ) : (
          <div className="ad-todos">
            {todos.map((t) => (
              <button key={t.label} className="ad-todo" onClick={t.go}>
                <span>{t.label}</span>
                {t.note && <span className="ad-tag ad-tag-warn">{t.note}</span>}
                <b>
                  {t.count}
                  {t.unit || "곡"}
                </b>
                <span aria-hidden="true">›</span>
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="ad-card">
        <div className="ad-cardhead">
          <h2 className="ad-h2">기상곡</h2>
          <div className="ad-seg">
            {["이번 주", "다음 주"].map((label, i) => (
              <button key={label} aria-pressed={weekOffset === i} onClick={() => setWeekOffset(i)}>
                {label}
              </button>
            ))}
          </div>
          <button
            className="ad-btn ad-push"
            disabled={week.every((d) => d.songs.length === 0)}
            onClick={() => setStoryOpen(true)}
          >
            스토리 이미지 만들기
          </button>
        </div>

        {week.map((day) => (
          <div key={day.date} className={`ad-day${day.date === todayKey ? " ad-day-today" : ""}`}>
            <div className="ad-daydate">
              {friendlyDate(day.date)}
              {day.date === todayKey && <span className="ad-tag">오늘</span>}
            </div>
            <div className="ad-daysongs">
              {day.songs.map((r) => (
                <div key={r.id} className="ad-song">
                  <Art src={r.album_image_url} title={r.title} />
                  <div className="ad-songtext">
                    <b>{r.title}</b>
                    <span>{r.artist}</span>
                  </div>
                </div>
              ))}
              {day.songs.length === 0 && (
                <span className="ad-note">{day.closed || "배정된 곡 없음"}</span>
              )}
            </div>
            {day.openIds.length > 0 && day.date <= todayKey ? (
              <button
                className="ad-btn"
                onClick={() => onUpdate(day.openIds, { status: "played" }, "방송 완료로 바꿨습니다")}
              >
                방송 완료
              </button>
            ) : (
              <span className="ad-daystate">
                {day.songs.length > 0 && day.openIds.length === 0 ? "완료" : ""}
              </span>
            )}
          </div>
        ))}
      </section>

      {storyOpen && <StoryImage days={week} onClose={() => setStoryOpen(false)} />}
    </div>
  );
}
