"use client";

import { useEffect, useRef, useState } from "react";
import Cover, { PlayCover } from "@/app/components/Cover";
import { seekPreview, stopPreview, usePreview } from "@/app/components/player";
import { monthDay } from "@/lib/dates";
import { kstDateKey } from "@/lib/kstWeek";
import { hostOf, requesters } from "./shared";

// 학생에게 그대로 보이는 문구라 완결된 문장으로 씁니다.
const REJECT_PRESETS = [
  "가사에 부적절한 표현이 있습니다",
  "아침 방송 분위기와 맞지 않습니다",
  "최근에 이미 방송된 곡입니다",
  "음원을 확인할 수 없어 검토가 어렵습니다",
  "신청이 몰려 이번에는 반영하지 못했습니다",
];

// 한 곡씩 듣고 정합니다. 승인이나 반려를 누르면 바로 다음 곡이 올라옵니다.
export default function Review({ queue, onUpdate, onPlan }) {
  const [currentId, setCurrentId] = useState(null);
  const [bulkAsk, setBulkAsk] = useState(false);

  if (!queue) return <p className="empty">불러오는 중</p>;
  if (queue.length === 0) {
    return (
      <div className="blank">
        <h1>심사할 신청이 없습니다</h1>
        <p>새 신청이 들어오면 여기에 바로 나타납니다.</p>
        <button className="btn" onClick={onPlan}>
          편성 보기
        </button>
      </div>
    );
  }

  const index = Math.max(0, queue.findIndex((x) => x.id === currentId));
  const current = queue[index];
  const clean = queue.filter((x) => x.warnings.length === 0);

  function decide(payload, message) {
    stopPreview();
    setCurrentId((queue[index + 1] || queue[index - 1])?.id || null);
    onUpdate(current.group.map((r) => r.id), payload, message);
  }

  return (
    <div className="review">
      <Card
        key={current.id}
        item={current}
        position={`${index + 1} / ${queue.length}`}
        onSkip={queue.length > 1 ? () => setCurrentId(queue[(index + 1) % queue.length].id) : null}
        onDecide={decide}
      />

      <aside className="queue">
        <h2>
          심사할 곡 <span>{queue.length}</span>
        </h2>
        {clean.length > 1 &&
          (bulkAsk ? (
            <div className="queue-bulk">
              <p>경고가 없는 {clean.length}곡을 모두 승인할까요?</p>
              <button
                className="btn btn-main btn-sm"
                onClick={() => {
                  setBulkAsk(false);
                  onUpdate(
                    clean.flatMap((x) => x.group.map((r) => r.id)),
                    { status: "approved" },
                    `${clean.length}곡을 승인했습니다`
                  );
                }}
              >
                {clean.length}곡 승인
              </button>
              <button className="btn btn-plain btn-sm" onClick={() => setBulkAsk(false)}>
                취소
              </button>
            </div>
          ) : (
            <button className="btn btn-wide btn-sm" onClick={() => setBulkAsk(true)}>
              경고 없는 {clean.length}곡 한 번에 승인
            </button>
          ))}
        <ul>
          {queue.map((x) => (
            <li key={x.id}>
              <button
                aria-current={x.id === current.id ? "true" : undefined}
                onClick={() => {
                  setCurrentId(x.id);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              >
                <Cover src={x.group[0].album_image_url} title={x.group[0].title} />
                <span className="song">
                  <b>{x.group[0].title}</b>
                  <span>{x.group[0].artist}</span>
                  {x.warnings.map((w) => (
                    <em key={w.label} className={w.bad ? "tag tag-bad" : "tag tag-warn"}>
                      {w.label}
                    </em>
                  ))}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}

function Card({ item, position, onSkip, onDecide }) {
  const { group, warnings } = item;
  const r = group[0];
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const form = useRef(null);
  const find = (q) => encodeURIComponent(`${r.title} ${r.artist} ${q}`.trim());

  useEffect(() => stopPreview, []);
  useEffect(() => {
    if (rejecting) form.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [rejecting]);

  return (
    <article className="case">
      <div className="case-cover">
        <PlayCover src={r.album_image_url} title={r.title} preview={r.preview_url} size={600} />
        {r.preview_url ? <Seek src={r.preview_url} /> : <p className="fine">미리듣기가 없는 곡입니다</p>}
      </div>

      <div className="case-body">
        <p className="case-pos">
          {position}
          {onSkip && (
            <button className="link" onClick={onSkip}>
              나중에 정하기
            </button>
          )}
        </p>
        <h1>{r.title}</h1>
        <p className="case-artist">{r.artist}</p>
        <p className="case-who">
          {requesters(group)}, {monthDay(kstDateKey(r.created_at))} 신청
        </p>

        {warnings.length > 0 && (
          <ul className="case-warn">
            {warnings.map((w) => (
              <li key={w.label} className={w.bad ? "bad" : ""}>
                <b>{w.label}</b> {w.text}
                {w.sources?.slice(0, 3).map((s, i) => (
                  <a key={s.url || i} href={s.url} target="_blank" rel="noopener noreferrer">
                    {s.title || hostOf(s.url)}
                  </a>
                ))}
              </li>
            ))}
          </ul>
        )}

        <p className="case-links">
          <a href={`https://www.google.com/search?q=${find("가사")}`} target="_blank" rel="noopener noreferrer">
            가사 찾기
          </a>
          <a href={`https://www.youtube.com/results?search_query=${find("")}`} target="_blank" rel="noopener noreferrer">
            유튜브에서 전곡 듣기
          </a>
        </p>

        {rejecting ? (
          <form
            ref={form}
            className="reject"
            onSubmit={(e) => {
              e.preventDefault();
              onDecide({ status: "rejected", rejectReason: reason.trim() }, `‘${r.title}’ 반려했습니다`);
            }}
          >
            <p>학생에게 보일 사유를 고르거나 직접 써 주세요.</p>
            <div className="chips">
              {REJECT_PRESETS.map((p) => (
                <button key={p} type="button" aria-pressed={reason === p} onClick={() => setReason(p)}>
                  {p}
                </button>
              ))}
            </div>
            <input
              className="input"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={200}
              aria-label="반려 사유"
              placeholder="반려 사유"
            />
            <div className="case-decide">
              <button type="button" className="btn btn-big" onClick={() => setRejecting(false)}>
                돌아가기
              </button>
              <button className="btn btn-bad btn-big" disabled={!reason.trim()}>
                반려하기
              </button>
            </div>
          </form>
        ) : (
          <div className="case-decide">
            <button className="btn btn-big" onClick={() => setRejecting(true)}>
              반려
            </button>
            <button
              className="btn btn-main btn-big"
              onClick={() => onDecide({ status: "approved" }, `‘${r.title}’ 승인했습니다`)}
            >
              승인
            </button>
          </div>
        )}
      </div>
    </article>
  );
}

// 가사를 확인하려고 앞뒤로 넘겨 듣는 막대.
function Seek({ src }) {
  const { time, duration } = usePreview(src);
  return (
    <input
      type="range"
      className="seek"
      min={0}
      max={duration || 30}
      step={0.1}
      value={time}
      disabled={!duration}
      onChange={(e) => seekPreview(Number(e.target.value))}
      aria-label="재생 위치"
    />
  );
}
