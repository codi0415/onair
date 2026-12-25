"use client";

import { useState } from "react";
import Cover from "@/app/components/Cover";
import Dialog from "@/app/components/Dialog";
import { addDays, fullDate, mondayOf, monthDay, weekdayLabel } from "@/lib/dates";
import { classifyDate, weekdayOf } from "@/lib/schoolCalendar";
import { groupBySong } from "@/lib/songKey";
import AdjustDialog from "./AdjustDialog";
import StoryImage from "./StoryImage";
import { PER_DAY, planEmptySlots, requesters, songsByDate } from "./shared";

// 곡을 누르고 날짜를 누르면 옮겨집니다. 새로 배정하기, 날짜 바꾸기, 못 튼 곡 다시 잡기가 모두 같은 동작입니다.
export default function Plan({ rows, today, calendar, picked, onPick, onUpdate, onApply, adminFetch, onCalendarChange }) {
  const weekend = [0, 6].includes(weekdayOf(today));
  const thisMonday = mondayOf(today);
  const [pastWeeks, setPastWeeks] = useState(0);
  const [adjusting, setAdjusting] = useState(false);
  const [auto, setAuto] = useState(null);
  const [story, setStory] = useState(null);

  if (!rows) return <p className="empty">불러오는 중</p>;

  const overrides = calendar?.overrides;
  const byDate = songsByDate(rows);
  const waiting = groupBySong(rows.filter((r) => r.status === "approved")).sort((a, b) =>
    a[0].created_at < b[0].created_at ? -1 : 1
  );

  const last = [...byDate.keys()].sort().at(-1) || today;
  const start = addDays(thisMonday, (weekend ? 7 : 0) - pastWeeks * 7);
  // 마지막 편성 다음 주까지 보여줘야 뒤에 이어 붙일 자리가 있습니다.
  const end = addDays(mondayOf(last > today ? last : today), 7);
  const weeks = [];
  for (let monday = start; monday <= end; monday = addDays(monday, 7)) weeks.push(monday);

  function pick(song) {
    onPick(picked && picked.ids[0] === song.ids[0] ? null : song);
  }

  function place(date) {
    if (!picked) return;
    if (picked.scheduled_date !== date) {
      onUpdate(
        picked.ids,
        { status: "scheduled", scheduledDate: date },
        `‘${picked.title}’ ${fullDate(date)}로 정했습니다`
      );
    }
    onPick(null);
  }

  const songButton = (song, extra) => (
    <button
      key={song.ids[0]}
      className="slot"
      aria-pressed={picked?.ids[0] === song.ids[0]}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", song.title);
        // 끌기가 시작된 순간 화면이 바뀌면 크롬이 끌기를 취소합니다. 한 박자 늦춥니다.
        setTimeout(() => onPick(song), 0);
      }}
      onDragEnd={() => onPick(null)}
      onClick={(e) => {
        // 곡을 든 채로 다른 곡을 누르면 그 날짜 칸을 누른 것으로 봅니다.
        if (picked && picked.ids[0] !== song.ids[0] && song.scheduled_date) return;
        e.stopPropagation();
        pick(song);
      }}
    >
      <Cover src={song.album_image_url} title={song.title} />
      <span className="song">
        <b>{song.title}</b>
        <span>{song.artist}</span>
        {extra}
      </span>
    </button>
  );

  return (
    <div className="plan">
      <aside className="pool">
        <h2>
          날짜 정할 곡 <span>{waiting.length}</span>
        </h2>
        {waiting.length === 0 ? (
          <p className="empty">승인한 곡이 모두 편성됐습니다.</p>
        ) : (
          <>
            <button
              className="btn btn-main btn-sm btn-wide"
              onClick={() => setAuto(planEmptySlots(waiting, byDate, today, overrides))}
            >
              빈 날에 자동 배정
            </button>
            <div className="pool-list">
              {waiting.map((g) =>
                songButton(
                  { ...g[0], ids: g.map((r) => r.id) },
                  g.length > 1 ? <em className="tag">{requesters(g)}</em> : null
                )
              )}
            </div>
          </>
        )}
      </aside>

      <div className="weeks">
        <div className="weeks-top">
          <button className="link" onClick={() => setPastWeeks((n) => n + 1)}>
            지난주 보기
          </button>
          <button className="link" onClick={() => setAdjusting(true)}>
            휴일·일정 조정
          </button>
        </div>
        {calendar?.conflicts > 0 && (
          <p className="callout callout-bad">
            방송이 없는 날에 잡힌 곡이 있습니다. 그대로 두면 나가지 않습니다.{" "}
            <button className="link" onClick={() => setAdjusting(true)}>
              한 번에 옮기기
            </button>
          </p>
        )}

        {weeks.map((monday) => {
          const days = [0, 1, 2, 3, 4].map((i) => {
            const date = addDays(monday, i);
            return { date, songs: byDate.get(date) || [], ...classifyDate(date, overrides) };
          });
          const diff = monday === thisMonday ? "이번 주" : monday === addDays(thisMonday, 7) ? "다음 주" : null;
          return (
            <section key={monday} className="week">
              <div className="week-head">
                <h2>
                  {diff || `${monthDay(monday)} 주`}
                  {diff && <span>{monthDay(monday)}부터</span>}
                </h2>
                {days.some((d) => d.songs.length > 0) && (
                  <button className="link" onClick={() => setStory(days)}>
                    스토리 이미지
                  </button>
                )}
              </div>
              <div className="week-days">
                {days.map((d) => {
                  const past = d.date < today;
                  const target = Boolean(picked) && !past && d.broadcast;
                  return (
                    <div
                      key={d.date}
                      className={[
                        "cell",
                        past && "cell-past",
                        d.date === today && "cell-today",
                        !d.broadcast && "cell-closed",
                        target && "cell-target",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      onClick={target ? () => place(d.date) : undefined}
                      onDragOver={target ? (e) => e.preventDefault() : undefined}
                      onDrop={
                        target
                          ? (e) => {
                              e.preventDefault();
                              place(d.date);
                            }
                          : undefined
                      }
                    >
                      <div className="cell-date">
                        <b>{Number(d.date.slice(8))}</b> {weekdayLabel(d.date)}
                        {d.date === today && <em className="tag tag-day">오늘</em>}
                      </div>
                      {(d.caution || !d.broadcast) && (
                        <p className={!d.broadcast && d.songs.length > 0 ? "cell-note bad" : "cell-note"}>
                          {d.broadcast ? d.caution : `방송 없음, ${d.reason}`}
                        </p>
                      )}
                      {d.songs.map((s) => songButton(s))}
                      {target ? (
                        <button className="cell-put">여기로</button>
                      ) : (
                        d.broadcast && !past && d.songs.length < PER_DAY && (
                          <span className="cell-empty">{PER_DAY - d.songs.length}곡 비어 있음</span>
                        )
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>

      {picked && (
        <div className="holding" role="status">
          <Cover src={picked.album_image_url} title={picked.title} />
          <span className="song">
            <b>{picked.title}</b>
            <span>
              {picked.scheduled_date
                ? `${fullDate(picked.scheduled_date)}. 옮길 날짜를 누르세요`
                : "틀 날짜를 누르세요"}
            </span>
          </span>
          {picked.scheduled_date && (
            <button
              className="btn btn-sm"
              onClick={() => {
                onUpdate(
                  picked.ids,
                  { status: "approved", scheduledDate: null, notify: false },
                  `‘${picked.title}’ 날짜를 비웠습니다`
                );
                onPick(null);
              }}
            >
              날짜 비우기
            </button>
          )}
          <button className="btn btn-sm" onClick={() => onPick(null)}>
            취소
          </button>
        </div>
      )}

      {auto && (
        <Dialog title="빈 날에 자동 배정" onClose={() => setAuto(null)}>
          {auto.placed.length === 0 ? (
            <p>학사일정 안에 남은 빈 날이 없습니다. 휴일·일정 조정에서 등교 기간을 더해 주세요.</p>
          ) : (
            <>
              <p>먼저 신청한 곡부터 하루 {PER_DAY}곡씩 채웁니다. 이미 정해진 곡은 그대로 둡니다.</p>
              <ul className="autolist">
                {auto.placed.map(({ group, date }) => (
                  <li key={group[0].id}>
                    <span>
                      {monthDay(date)} {weekdayLabel(date)}
                    </span>
                    <b>{group[0].title}</b>
                  </li>
                ))}
              </ul>
              {auto.left > 0 && <p className="fine">{auto.left}곡은 남은 방송일이 모자라 그대로 남습니다.</p>}
              <button
                className="btn btn-main btn-wide btn-big"
                onClick={() => {
                  onApply(
                    auto.placed.flatMap(({ group, date }) =>
                      group.map((r) => ({ id: r.id, payload: { status: "scheduled", scheduledDate: date } }))
                    ),
                    `${auto.placed.length}곡을 배정했습니다`
                  );
                  setAuto(null);
                }}
              >
                {auto.placed.length}곡 배정
              </button>
            </>
          )}
        </Dialog>
      )}
      {adjusting && (
        <AdjustDialog
          calendar={calendar}
          adminFetch={adminFetch}
          onClose={() => setAdjusting(false)}
          onApplied={onCalendarChange}
        />
      )}
      {story && <StoryImage days={story} onClose={() => setStory(null)} />}
    </div>
  );
}
