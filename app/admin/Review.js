"use client";

import { useState } from "react";
import AudioPreview from "@/app/components/AudioPreview";
import { buildBroadcastIndex, groupBySong, songKey } from "@/lib/songKey";
import { Art, SortSelect, friendlyDate, localDateKey, sortGroups } from "./shared";

const FILTERS = [
  { key: "pending", label: "검토 대기" },
  { key: "approved", label: "날짜 미정" },
  { key: "scheduled", label: "방송 예정" },
  { key: "played", label: "방송 완료" },
  { key: "rejected", label: "반려" },
];

// 반려 사유 프리셋. 학생에게 메일로 그대로 나가는 문구라 존댓말/완결된 문장으로 씁니다.
const REJECT_PRESETS = [
  "가사에 부적절한 표현이 있습니다",
  "아침 방송 분위기와 맞지 않습니다",
  "최근에 이미 방송된 곡입니다",
  "음원을 확인할 수 없어 검토가 어렵습니다",
  "신청이 몰려 이번에는 반영하지 못했습니다",
];
const MAX_REASON = 200; // 서버 상한과 같은 값

// 출처 링크에 제목이 없을 때 대신 보여줄 도메인.
function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "출처";
  }
}

// 이 곡을 승인하기 전에 봐야 할 것들. 줄에는 짧은 꼬리표로, 펼치면 이유까지 보여줍니다.
function warningsFor(group, { broadcastIndex, screening, todayKey }) {
  const r = group[0];
  const out = [];
  if (r.status === "rejected" || r.status === "played") return out;

  // AI 판정은 실제 자료를 찾아보고 낸 것(grounded)만 씁니다. 추측으로 낸 값을 믿고
  // 반려하면 학생만 손해입니다. "문제 없음"은 알릴 필요가 없어 표시하지 않습니다.
  const ai = screening?.get(songKey(r.title, r.artist));
  if (ai?.grounded && ai.verdict !== "ok") {
    out.push({
      key: "ai",
      bad: ai.verdict === "block",
      label: ai.verdict === "block" ? "AI: 부적절" : "AI: 확인 권장",
      text: ai.reason || "AI가 확인을 권한 곡입니다.",
      sources: ai.sources,
    });
  }

  if (group.some((x) => x.needs_review)) {
    const why = [];
    if (group.some((x) => x.itunes_explicit)) why.push("음원 사이트에 19금으로 표시된 곡");
    if (group.some((x) => x.musixmatch_explicit)) why.push("가사 사이트에 19금으로 표시된 곡");
    const kw = group.find((x) => x.keyword_flag);
    if (kw) why.push(kw.keyword_flag_reason || "비속어 사전에 걸린 곡");
    out.push({ key: "review", bad: true, label: "확인 필요", text: why.join(" · ") || "직접 들어 보고 결정해 주세요." });
  }

  // 배정일이 지난 scheduled는 그 자신이 방송 기록이라 경고하지 않습니다.
  const isRecord = r.status === "scheduled" && r.scheduled_date < todayKey;
  const aired = !isRecord && broadcastIndex.get(songKey(r.title, r.artist));
  if (aired) {
    out.push({
      key: "aired",
      label: "이미 방송됨",
      text: aired.date ? `${friendlyDate(aired.date)}에 방송한 곡입니다.` : "전에 방송한 곡입니다.",
    });
  }
  return out;
}

export default function Review({ requests, screening, filter, onFilter, onUpdate, onDelete }) {
  const [sort, setSort] = useState("oldest");
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [picked, setPicked] = useState(() => new Set());
  const [openId, setOpenId] = useState(null);

  if (requests === null) return <p className="ad-note">불러오는 중…</p>;

  const todayKey = localDateKey(new Date());
  const context = { todayKey, screening, broadcastIndex: buildBroadcastIndex(requests, todayKey) };
  // 같은 곡을 신청한 건들을 한 줄로. 방송은 한 번만 나가므로 처리도 한 번이면 됩니다.
  const all = sortGroups(groupBySong(requests.filter((r) => r.status === filter)), sort).map(
    (group) => ({ id: group[0].id, group, warnings: warningsFor(group, context) })
  );
  const isPending = filter === "pending";
  const flaggedCount = all.filter((x) => x.warnings.length > 0).length;
  const rows = onlyFlagged && flaggedCount > 0 ? all.filter((x) => x.warnings.length > 0) : all;

  // 일괄 승인은 경고 없는 곡만 대상입니다. 경고가 붙은 곡은 하나씩 보고 결정해야 합니다.
  const clean = isPending ? rows.filter((x) => x.warnings.length === 0) : [];
  const chosen = rows.filter((x) => picked.has(x.id));
  const allPicked = clean.length > 0 && clean.every((x) => picked.has(x.id));

  function changeFilter(key) {
    onFilter(key);
    setPicked(new Set());
    setOpenId(null);
    setOnlyFlagged(false);
  }

  function toggle(id) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  return (
    <div className="ad-stack">
      <div className="ad-toolbar">
        <div className="ad-seg">
          {FILTERS.map((f) => (
            <button key={f.key} aria-pressed={filter === f.key} onClick={() => changeFilter(f.key)}>
              {f.label}{" "}
              <small>{groupBySong(requests.filter((r) => r.status === f.key)).length}</small>
            </button>
          ))}
        </div>
        <SortSelect value={sort} onChange={setSort} />
      </div>

      <section className="ad-card ad-card-flush">
        {isPending && rows.length > 0 && (
          <div className="ad-bulk">
            <label>
              <input
                type="checkbox"
                checked={allPicked}
                disabled={clean.length === 0}
                onChange={() => setPicked(allPicked ? new Set() : new Set(clean.map((x) => x.id)))}
              />
              경고 없는 {clean.length}곡 모두 선택
            </label>
            {flaggedCount > 0 && (
              <label>
                <input
                  type="checkbox"
                  checked={onlyFlagged}
                  onChange={(e) => {
                    setOnlyFlagged(e.target.checked);
                    setPicked(new Set());
                  }}
                />
                경고 있는 {flaggedCount}곡만 보기
              </label>
            )}
            {chosen.length > 0 && (
              <button
                className="ad-btn ad-btn-main ad-push"
                onClick={() => {
                  onUpdate(
                    chosen.flatMap((x) => x.group.map((r) => r.id)),
                    { status: "approved" },
                    `${chosen.length}곡을 승인했습니다`
                  );
                  setPicked(new Set());
                }}
              >
                {chosen.length}곡 승인
              </button>
            )}
          </div>
        )}

        {rows.length === 0 && <p className="ad-note ad-pad">해당하는 곡이 없습니다.</p>}

        <ul className="ad-list">
          {rows.map((row) => (
            <Row
              key={row.id}
              {...row}
              picked={picked.has(row.id)}
              onPick={isPending ? () => toggle(row.id) : null}
              open={openId === row.id}
              onToggle={() => setOpenId(openId === row.id ? null : row.id)}
              onUpdate={onUpdate}
              onDelete={onDelete}
            />
          ))}
        </ul>
      </section>
    </div>
  );
}

function Row({ group, warnings, picked, onPick, open, onToggle, onUpdate, onDelete }) {
  const r = group[0];
  const ids = group.map((x) => x.id);
  const byStaff = r.student_id === "방송부";
  const who = byStaff
    ? "방송부 등록"
    : group.length > 1
    ? `${group.length}명 신청`
    : r.student_id;

  return (
    <li className="ad-item">
      <div className="ad-itemrow">
        {onPick && (
          <input type="checkbox" checked={picked} onChange={onPick} aria-label={`${r.title} 선택`} />
        )}
        <button className="ad-itemmain" onClick={onToggle} aria-expanded={open}>
          <Art src={r.album_image_url} title={r.title} />
          <span className="ad-songtext">
            <b>{r.title}</b>
            <span>
              {r.artist} · {who}
              {r.scheduled_date ? ` · ${friendlyDate(r.scheduled_date)}` : ""}
            </span>
            {warnings.length > 0 && (
              <span className="ad-tags">
                {warnings.map((w) => (
                  <span key={w.key} className={`ad-tag ${w.bad ? "ad-tag-bad" : "ad-tag-warn"}`}>
                    {w.label}
                  </span>
                ))}
              </span>
            )}
          </span>
        </button>
        {r.status === "pending" && (
          <>
            <div className="ad-preview">
              {r.preview_url ? <AudioPreview src={r.preview_url} /> : <span>미리듣기 없음</span>}
            </div>
            <div className="ad-decide">
              <button
                className="ad-btn ad-btn-main"
                onClick={() => onUpdate(ids, { status: "approved" }, `‘${r.title}’ 승인했습니다`)}
              >
                승인
              </button>
              <button className="ad-btn" onClick={onToggle}>
                반려
              </button>
            </div>
          </>
        )}
        {r.status !== "pending" && (
          <button className="ad-btn" onClick={onToggle}>
            {open ? "접기" : "관리"}
          </button>
        )}
      </div>

      {open && (
        <Details r={r} group={group} warnings={warnings} onUpdate={onUpdate} onDelete={onDelete} />
      )}
    </li>
  );
}

function Details({ r, group, warnings, onUpdate, onDelete }) {
  const ids = group.map((x) => x.id);
  const [date, setDate] = useState(r.scheduled_date || "");
  const [reason, setReason] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const back = (status, scheduledDate, message) =>
    onUpdate(ids, { status, scheduledDate, rejectReason: "", notify: false }, message);

  return (
    <div className="ad-details">
      {warnings.map((w) => (
        <p key={w.key} className="ad-warntext">
          <b>{w.label}</b> {w.text}
          {w.sources?.slice(0, 3).map((s, i) => (
            <a key={s.url || i} href={s.url} target="_blank" rel="noopener noreferrer">
              {s.title || hostOf(s.url)}
            </a>
          ))}
        </p>
      ))}

      {r.status === "pending" && (
        <>
          <div className="ad-actions">
            {REJECT_PRESETS.map((preset) => (
              <button
                key={preset}
                className="ad-chip"
                aria-pressed={reason === preset}
                onClick={() => setReason(preset)}
              >
                {preset}
              </button>
            ))}
          </div>
          <div className="ad-actions">
            <input
              className="ad-input"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={MAX_REASON}
              placeholder="반려 사유 (학생에게 메일로 그대로 갑니다)"
              aria-label="반려 사유"
            />
            <button
              className="ad-btn ad-btn-bad"
              disabled={!reason.trim()}
              onClick={() =>
                onUpdate(
                  ids,
                  { status: "rejected", rejectReason: reason.trim() },
                  `‘${r.title}’ 반려했습니다`
                )
              }
            >
              반려하기
            </button>
          </div>
        </>
      )}

      {(r.status === "approved" || r.status === "scheduled") && (
        <div className="ad-actions">
          <input
            className="ad-input ad-input-date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            aria-label="방송 날짜"
          />
          <button
            className="ad-btn ad-btn-main"
            disabled={!date || date === r.scheduled_date}
            onClick={() =>
              onUpdate(
                ids,
                { status: "scheduled", scheduledDate: date },
                `${friendlyDate(date)}로 정했습니다`
              )
            }
          >
            {r.status === "scheduled" ? "날짜 변경" : "이 날짜로 배정"}
          </button>
          {r.status === "scheduled" && (
            <>
              <button
                className="ad-btn"
                onClick={() => onUpdate(ids, { status: "played" }, "방송 완료로 바꿨습니다")}
              >
                방송 완료
              </button>
              <button
                className="ad-btn"
                onClick={() => back("approved", null, "날짜를 비웠습니다")}
              >
                날짜 비우기
              </button>
            </>
          )}
        </div>
      )}

      {r.status === "rejected" && r.reject_reason && <p>반려 사유: {r.reject_reason}</p>}

      <div className="ad-actions ad-meta">
        <span>
          {group
            .filter((x) => x.student_id !== "방송부")
            .map((x) => x.student_id)
            .join(", ")}{" "}
          {new Date(r.created_at).toLocaleDateString("ko-KR")} 신청
          {r.is_manual && r.student_id !== "방송부" ? " · 학생이 직접 입력" : ""}
        </span>
        {(r.status === "approved" || r.status === "rejected") && (
          <button
            className="ad-link"
            onClick={() => back("pending", null, "검토 대기로 되돌렸습니다")}
          >
            검토 대기로 되돌리기
          </button>
        )}
        {r.status === "played" && (
          <button
            className="ad-link"
            onClick={() =>
              r.scheduled_date
                ? back("scheduled", r.scheduled_date, "방송 예정으로 되돌렸습니다")
                : back("approved", null, "날짜 미정으로 되돌렸습니다")
            }
          >
            방송 완료 취소
          </button>
        )}
        {confirmDelete ? (
          <>
            <span className="ad-error">삭제하면 되돌릴 수 없습니다.</span>
            <button className="ad-btn ad-btn-bad" onClick={() => onDelete(ids)}>
              삭제
            </button>
            <button className="ad-btn" onClick={() => setConfirmDelete(false)}>
              취소
            </button>
          </>
        ) : (
          <button className="ad-link" onClick={() => setConfirmDelete(true)}>
            신청 삭제
          </button>
        )}
      </div>
    </div>
  );
}
