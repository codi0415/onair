"use client";

import { useEffect, useRef, useState } from "react";
import { PlayCover } from "@/app/components/Cover";
import Dialog from "@/app/components/Dialog";

// 방송부가 직접 넣는 곡은 심사 없이 바로 "날짜 정할 곡"이 됩니다.
export default function AddSong({ adminFetch, onAdded, onClose }) {
  const [text, setText] = useState("");
  const [tracks, setTracks] = useState(null);
  const [byHand, setByHand] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const seq = useRef(0);

  useEffect(() => {
    const q = text.trim();
    const id = ++seq.current;
    if (q.length < 2) {
      setTracks(null);
      return undefined;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
        const data = await res.json();
        if (id !== seq.current) return;
        setTracks(data.tracks || []);
        setError(data.notice || data.error || "");
      } catch {
        if (id === seq.current) setError("검색하지 못했습니다. 인터넷 연결을 확인해 주세요.");
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [text]);

  async function add(song) {
    setBusy(true);
    setError("");
    try {
      await adminFetch("/api/admin/manual-add", { method: "POST", body: JSON.stringify(song) });
      onAdded(song.title);
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Dialog title="곡 추가" onClose={onClose}>
      {byHand ? (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            add(Object.fromEntries(new FormData(e.currentTarget)));
          }}
        >
          <label>
            곡 제목
            <input className="input" name="title" defaultValue={text} required maxLength={200} autoFocus />
          </label>
          <label>
            가수
            <input className="input" name="artist" required maxLength={200} />
          </label>
          {error && <p className="error">{error}</p>}
          <button className="btn btn-main" disabled={busy}>
            추가
          </button>
          <button type="button" className="link" onClick={() => setByHand(false)}>
            검색으로 찾기
          </button>
        </form>
      ) : (
        <>
          <input
            className="input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={60}
            placeholder="가수와 제목"
            aria-label="추가할 곡 검색"
            data-focus
          />
          {error && <p className="error">{error}</p>}
          <ul className="tracks">
            {(tracks || []).slice(0, 15).map((t) => (
              <li key={t.itunesTrackId} className="track">
                <PlayCover src={t.albumImageUrl} title={t.title} preview={t.previewUrl} />
                <div className="track-body">
                  <b>{t.title}</b>
                  <span>{t.artist}</span>
                  {t.explicit && <em className="tag-bad">19금 표시 곡</em>}
                </div>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    add({
                      title: t.title,
                      artist: t.artist,
                      albumImageUrl: t.albumImageUrl,
                      previewUrl: t.previewUrl,
                    })
                  }
                >
                  추가
                </button>
              </li>
            ))}
          </ul>
          <p className="manual">
            검색에 없으면{" "}
            <button className="link" onClick={() => setByHand(true)}>
              제목을 직접 써서 추가
            </button>
          </p>
        </>
      )}
    </Dialog>
  );
}
