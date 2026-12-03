"use client";

import { useState } from "react";
import { dedupeBySong } from "@/lib/songKey";
import { classifyDate } from "@/lib/schoolCalendar";
import { Art, friendlyDate, localDateKey, relativeDayLabel } from "./shared";

const FIRST_DAYS = 10;

// 날짜순 방송 목록. 완료 처리가 밀린 날이 있으면 맨 위에 먼저 나옵니다.
export default function ScheduleList({ requests, overrides, onUpdate }) {
  const [showAll, setShowAll] = useState(false);
  if (requests === null) return <p className="ad-note">불러오는 중…</p>;

  const todayKey = localDateKey(new Date());
  const byDate = new Map();
  for (const r of requests) {
    if (r.status !== "scheduled" || !r.scheduled_date) continue;
    if (!byDate.has(r.scheduled_date)) byDate.set(r.scheduled_date, []);
    byDate.get(r.scheduled_date).push(r);
  }
  const dates = [...byDate.keys()].sort();
  if (dates.length === 0) {
    return <p className="ad-note">예정된 곡이 없습니다. 달력에서 날짜를 정해 주세요.</p>;
  }
  const shown = showAll ? dates : dates.slice(0, FIRST_DAYS);

  return (
    <section className="ad-card">
      {shown.map((date) => {
        const raw = byDate.get(date);
        const school = classifyDate(date, overrides);
        const late = date < todayKey;
        const rel = relativeDayLabel(date, todayKey);
        return (
          <div key={date} className={`ad-day${date === todayKey ? " ad-day-today" : ""}`}>
            <div className="ad-daydate">
              {friendlyDate(date)}
              {late && <span className="ad-tag ad-tag-bad">완료 처리 안 됨</span>}
              {!late && rel && <span className="ad-tag">{rel}</span>}
              {/* 방송이 없는 날에 잡힌 곡은 그대로 두면 안 나갑니다. */}
              {!school.broadcast && (
                <span className="ad-tag ad-tag-bad">방송 없음 · {school.reason}</span>
              )}
              {school.caution && <span className="ad-tag ad-tag-warn">{school.caution}</span>}
            </div>
            <div className="ad-daysongs">
              {dedupeBySong(raw).map((r) => (
                <div key={r.id} className="ad-song">
                  <Art src={r.album_image_url} title={r.title} />
                  <div className="ad-songtext">
                    <b>{r.title}</b>
                    <span>{r.artist}</span>
                  </div>
                </div>
              ))}
            </div>
            {date <= todayKey ? (
              <button
                className="ad-btn"
                onClick={() =>
                  onUpdate(raw.map((r) => r.id), { status: "played" }, "방송 완료로 바꿨습니다")
                }
              >
                방송 완료
              </button>
            ) : (
              <span className="ad-daystate" />
            )}
          </div>
        );
      })}
      {dates.length > shown.length && (
        <button className="ad-btn ad-wide" onClick={() => setShowAll(true)}>
          이후 {dates.length - shown.length}일 더 보기
        </button>
      )}
    </section>
  );
}
