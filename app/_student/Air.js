"use client";

import { useEffect, useRef, useState } from "react";
import { PlayCover } from "@/app/components/Cover";
import Dialog from "@/app/components/Dialog";
import { useDayColor } from "@/lib/cover";
import { fullDate, monthDay, morningName, weekdayLabel } from "@/lib/dates";
import { songKey } from "@/lib/songKey";

// 화면의 색면. 고른 날 아침에 나올 노래와, 그 앞뒤 날짜를 보여줍니다.
export default function Air({ days, undated, error, today, date, onDate, myKeys, account }) {
  const [listOpen, setListOpen] = useState(false);
  const strip = useRef(null);
  const day = days?.find((d) => d.date === date) || days?.[0];
  const color = useDayColor(day?.songs.map((s) => ({ cover: s.albumImageUrl, title: s.title })));
  const isMine = (s) => myKeys.has(songKey(s.title, s.artist));

  // "내 신청"에서 날짜를 눌러 왔을 때 그 날짜가 줄 밖에 숨어 있지 않게 합니다.
  useEffect(() => {
    const row = strip.current;
    const on = row?.querySelector("[aria-pressed=true]");
    if (on) row.scrollTo({ left: on.offsetLeft - row.clientWidth / 2 + on.clientWidth / 2, behavior: "smooth" });
  }, [day?.date]);

  useEffect(() => {
    if (!color) return;
    document.documentElement.style.setProperty("--day", color);
    document.querySelector("meta[name=theme-color]")?.setAttribute("content", color);
  }, [color]);

  return (
    <section className="air" aria-label="기상곡 편성">
      <div className="air-top">
        <span className="wordmark">ON AIR</span>
        {account}
      </div>

      {!day ? (
        <div className="air-main">
          <h1>{error ? "편성표를 불러오지 못했어요" : days ? "아직 정해진 곡이 없어요" : ""}</h1>
          <p className="air-date">
            {error ? "잠시 후 새로고침해 주세요." : days ? "첫 곡을 신청해 보세요." : "불러오는 중"}
          </p>
        </div>
      ) : (
        <>
          <div className="air-main">
            <h1>{morningName(day.date, today)}</h1>
            <p className="air-date">{fullDate(day.date)} 기상곡</p>
            <ul className={`air-songs${day.songs.length === 1 ? " air-solo" : ""}`} key={day.date}>
              {day.songs.map((s) => (
                <li key={s.id}>
                  <PlayCover src={s.albumImageUrl} title={s.title} preview={s.previewUrl} size={600} />
                  <b>{s.title}</b>
                  <span>{s.artist}</span>
                  {isMine(s) && <em>내가 신청한 곡</em>}
                </li>
              ))}
            </ul>
          </div>

          <div className="air-nav">
            <div className="strip" ref={strip}>
              {days.map((d) => (
                <button
                  key={d.date}
                  aria-pressed={d.date === day.date}
                  aria-label={`${fullDate(d.date)}${d.songs.some(isMine) ? ", 내 곡" : ""}`}
                  onClick={() => onDate(d.date)}
                >
                  <span>{weekdayLabel(d.date)}</span>
                  <b>{Number(d.date.slice(8))}</b>
                  <i>{d.songs.some(isMine) ? "내 곡" : ""}</i>
                </button>
              ))}
            </div>
            <button className="air-all" onClick={() => setListOpen(true)}>
              전체 보기
            </button>
          </div>
        </>
      )}

      {listOpen && (
        <Dialog title="전체 편성" onClose={() => setListOpen(false)}>
          <ol className="lineup">
            {days.map((d) => (
              <li key={d.date}>
                <button
                  onClick={() => {
                    onDate(d.date);
                    setListOpen(false);
                  }}
                >
                  <span className="lineup-date">
                    {monthDay(d.date)} {weekdayLabel(d.date)}
                  </span>
                  <span>
                    {d.songs.map((s) => (
                      <span key={s.id} className="lineup-song">
                        <b>{s.title}</b> {s.artist}
                        {isMine(s) && <em>내 곡</em>}
                      </span>
                    ))}
                  </span>
                </button>
              </li>
            ))}
          </ol>
          {undated.length > 0 && (
            <>
              <h3 className="lineup-rest">날짜를 기다리는 곡 {undated.length}</h3>
              <ul className="lineup-wait">
                {undated.map((s) => (
                  <li key={s.id}>
                    <b>{s.title}</b> {s.artist}
                    {isMine(s) && <em>내 곡</em>}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Dialog>
      )}
    </section>
  );
}
