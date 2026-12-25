"use client";

import { useState } from "react";
import Cover from "@/app/components/Cover";
import { monthDay } from "@/lib/dates";
import { kstDateKey } from "@/lib/kstWeek";
import AddSong from "./AddSong";
import { groupByState, STAFF, stateText } from "./shared";

const FILTERS = [
  ["all", "전체"],
  ["approved", "날짜 미정"],
  ["scheduled", "예정"],
  ["played", "방송함"],
  ["rejected", "반려"],
];
const PAGE = 40;

// 지금까지 들어온 모든 곡. 찾아서 상태를 되돌리거나 지웁니다.
export default function Library({ rows, onUpdate, onDelete, onMove, onReview, adminFetch, onAdded }) {
  const [text, setText] = useState("");
  const [filter, setFilter] = useState("all");
  const [count, setCount] = useState(PAGE);
  const [openId, setOpenId] = useState(null);
  const [adding, setAdding] = useState(false);

  if (!rows) return <p className="empty">불러오는 중</p>;

  const squash = (s) => String(s || "").toLowerCase().replace(/\s/g, "");
  const q = squash(text);
  const found = groupByState(
    rows.filter(
      (r) =>
        (filter === "all" || r.status === filter) &&
        (!q || squash(r.title + r.artist).includes(q) || squash(r.student_id).includes(q))
    )
  ).sort((a, b) => (a[0].created_at < b[0].created_at ? 1 : -1));

  return (
    <div className="library">
      <div className="library-top">
        <input
          className="input"
          type="search"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setCount(PAGE);
          }}
          placeholder="곡, 가수, 학번으로 찾기"
          aria-label="곡 찾기"
        />
        <button className="btn btn-main" onClick={() => setAdding(true)}>
          곡 추가
        </button>
      </div>
      <div className="chips">
        {FILTERS.map(([key, label]) => (
          <button
            key={key}
            aria-pressed={filter === key}
            onClick={() => {
              setFilter(key);
              setCount(PAGE);
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <p className="fine">{found.length}곡</p>
      <ul className="rows">
        {found.slice(0, count).map((group) => {
          const r = group[0];
          const ids = group.map((x) => x.id);
          const open = openId === r.id;
          return (
            <li key={r.id}>
              <button className="row" aria-expanded={open} onClick={() => setOpenId(open ? null : r.id)}>
                <Cover src={r.album_image_url} title={r.title} />
                <span className="song">
                  <b>{r.title}</b>
                  <span>{r.artist}</span>
                </span>
                <span className="row-state">{stateText(r)}</span>
              </button>
              {open && (
                <Manage
                  r={r}
                  group={group}
                  onReview={onReview}
                  onMove={() => onMove({ ...r, ids })}
                  onDelete={() => onDelete(ids)}
                  onBack={() =>
                    onUpdate(
                      ids,
                      { status: "pending", scheduledDate: null, rejectReason: "", notify: false },
                      `‘${r.title}’ 다시 심사할 곡으로 돌렸습니다`
                    )
                  }
                />
              )}
            </li>
          );
        })}
      </ul>
      {found.length > count && (
        <button className="btn btn-wide" onClick={() => setCount((n) => n + PAGE)}>
          {found.length - count}곡 더 보기
        </button>
      )}
      {adding && <AddSong adminFetch={adminFetch} onAdded={onAdded} onClose={() => setAdding(false)} />}
    </div>
  );
}

function Manage({ r, group, onReview, onMove, onBack, onDelete }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="manage">
      <p>
        {group
          .map((x) =>
            x.student_id === STAFF
              ? "방송부 등록"
              : `${x.student_id} (${monthDay(kstDateKey(x.created_at))} 신청)`
          )
          .join(", ")}
        {r.is_manual && r.student_id !== STAFF && ". 학생이 제목을 직접 쓴 곡"}
      </p>
      {r.status === "rejected" && r.reject_reason && <p>반려 사유: {r.reject_reason}</p>}
      {confirm ? (
        <div className="manage-acts">
          <span className="error">학생 신청 기록까지 지워지고 되돌릴 수 없습니다.</span>
          <button className="btn btn-bad btn-sm" onClick={onDelete}>
            삭제
          </button>
          <button className="btn btn-plain btn-sm" onClick={() => setConfirm(false)}>
            취소
          </button>
        </div>
      ) : (
        <div className="manage-acts">
          {r.status === "pending" && (
            <button className="btn btn-sm" onClick={onReview}>
              심사하기
            </button>
          )}
          {["approved", "scheduled", "played"].includes(r.status) && (
            <button className="btn btn-sm" onClick={onMove}>
              {r.status === "approved" ? "날짜 정하기" : r.status === "played" ? "다시 편성" : "날짜 바꾸기"}
            </button>
          )}
          {["approved", "rejected"].includes(r.status) && (
            <button className="btn btn-sm" onClick={onBack}>
              다시 심사
            </button>
          )}
          <button className="btn btn-plain btn-sm" onClick={() => setConfirm(true)}>
            삭제
          </button>
        </div>
      )}
    </div>
  );
}
