"use client";

import { useState } from "react";
import { PlayCover } from "@/app/components/Cover";
import Dialog from "@/app/components/Dialog";
import { fullDate } from "@/lib/dates";
import { songKey } from "@/lib/songKey";

const PAGE = 12;

export default function Results({ search, today, upcoming, mineOpen, quota, applying, onApply }) {
  const [shown, setShown] = useState({ query: "", count: PAGE });
  const [manual, setManual] = useState(false);
  const { query, tracks, loading, notice } = search;

  const count = shown.query === query ? shown.count : PAGE;
  const out = quota ? quota.remaining <= 0 : false;
  const myIds = new Set(mineOpen.map((r) => r.itunes_track_id));
  const myKeys = new Set(mineOpen.map((r) => songKey(r.title, r.artist)));
  const airing = new Map(
    (upcoming || [])
      .filter((s) => s.status !== "played" && (!s.scheduledDate || s.scheduledDate >= today))
      .map((s) => [songKey(s.title, s.artist), s.scheduledDate])
  );

  return (
    <div className="results" aria-busy={loading}>
      {out && <p className="callout">이번 주에 {quota.limit}곡을 다 신청했어요. 월요일에 다시 신청할 수 있어요.</p>}
      {notice && <p className="callout">{notice}</p>}
      {!query && !loading && (
        <p className="empty">가수 이름과 제목을 같이 쓰면 더 잘 찾아요. 예: 아이유 좋은 날</p>
      )}
      {loading && tracks.length === 0 && <p className="empty">찾는 중</p>}
      {!loading && query && tracks.length === 0 && !notice && (
        <p className="empty">‘{query}’에 맞는 노래가 없어요. 가수 이름으로도 찾아보세요.</p>
      )}

      <ul className={loading ? "tracks tracks-stale" : "tracks"}>
        {tracks.slice(0, count).map((t) => {
          const key = songKey(t.title, t.artist);
          const mine = myIds.has(t.itunesTrackId) || myKeys.has(key);
          const date = airing.get(key);
          return (
            <li key={t.itunesTrackId} className="track">
              <PlayCover
                src={t.albumImageUrl}
                title={t.title}
                preview={t.explicit ? null : t.previewUrl}
              />
              <div className="track-body">
                <b>{t.title}</b>
                <span>{t.artist}</span>
                {t.explicit && <em className="tag-bad">19금 표시 곡</em>}
                {airing.has(key) && (
                  <em>{date ? `${fullDate(date)}에 나와요` : "이미 승인된 곡이에요"}</em>
                )}
              </div>
              <button
                className={mine ? "btn" : "btn btn-main"}
                disabled={mine || out || applying !== null}
                onClick={() => onApply(t)}
              >
                {mine ? "신청함" : applying === t.itunesTrackId ? "신청 중" : "신청"}
              </button>
            </li>
          );
        })}
      </ul>

      {tracks.length > count && (
        <button className="btn btn-wide" onClick={() => setShown({ query, count: count + PAGE })}>
          {tracks.length - count}곡 더 보기
        </button>
      )}

      {query && !loading && (
        <p className="manual">
          찾는 노래가 없나요?{" "}
          <button className="link" disabled={out} onClick={() => setManual(true)}>
            제목을 직접 써서 신청
          </button>
        </p>
      )}

      {manual && (
        <Dialog title="직접 써서 신청" onClose={() => setManual(false)}>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              setManual(false);
              onApply({ title: f.get("title").trim(), artist: f.get("artist").trim(), manual: true });
            }}
          >
            <p>검색에 안 나오는 노래는 방송부가 직접 찾아 확인합니다.</p>
            <label>
              곡 제목
              <input className="input" name="title" required maxLength={100} pattern=".*\S.*" data-focus />
            </label>
            <label>
              가수
              <input className="input" name="artist" required maxLength={100} pattern=".*\S.*" />
            </label>
            <button className="btn btn-main">신청</button>
          </form>
        </Dialog>
      )}
    </div>
  );
}
