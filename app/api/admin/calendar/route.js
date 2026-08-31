import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin, writeAudit } from "@/lib/adminAuth";
import { getClientIp } from "@/lib/clientIp";
import { songKey } from "@/lib/songKey";
import { getCalendarOverrides, saveCalendarOverrides } from "@/lib/calendarSettings";
import {
  classifyDate,
  normalizeOverrides,
  nextBroadcastDay,
  addDays,
  weekdayLabel,
} from "@/lib/schoolCalendar";
import { kstDateKey } from "@/lib/kstWeek";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private, max-age=0" };
// 조정 창에 띄울 날짜 창의 최대 길이. 이보다 멀리 잡힌 곡은 거의 없고,
// 화면에 몇백 줄을 뿌려 봐야 고르기만 어려워집니다.
const WINDOW_DAYS = 120;

function bad(message, status = 400) {
  return NextResponse.json({ error: message }, { status, headers: NO_STORE });
}

// ---------------------------------------------------------------------------

export async function GET(request) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  const overrides = await getCalendarOverrides();
  const today = kstDateKey();

  const { data: rows, error } = await supabaseAdmin
    .from("song_requests")
    .select("id, title, artist, scheduled_date, created_at")
    .eq("status", "scheduled")
    .gte("scheduled_date", today)
    .order("scheduled_date", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    console.error("예정곡 조회 실패:", error.message);
    return bad("예정곡을 읽지 못했습니다.", 500);
  }

  const groups = groupBySongAndDate(rows || []);
  const lastScheduled = groups.length ? groups[groups.length - 1].oldDate : today;

  // 창의 끝: 마지막 예정일보다 2주 더. 곡을 뒤로 미루면 그만큼 뒤 날짜가 필요합니다.
  let windowEnd = addDays(lastScheduled, 14);
  if (windowEnd > addDays(today, WINDOW_DAYS)) windowEnd = addDays(today, WINDOW_DAYS);

  // 조정 후보로 보여줄 날: 지금 기준 "방송하는 날" + 이미 건너뛰기로 지정한 날.
  // 주말·방학처럼 원래 방송이 없는 날까지 뿌리면 목록만 길어지고 고를 게 없습니다.
  const days = [];
  const songCountByDate = new Map();
  for (const g of groups) {
    songCountByDate.set(g.oldDate, (songCountByDate.get(g.oldDate) || 0) + 1);
  }

  for (let d = today; d <= windowEnd; d = addDays(d, 1)) {
    const info = classifyDate(d, overrides);
    const skipped = Boolean(overrides.skipDays[d]);
    if (!info.broadcast && !skipped) continue;
    days.push({
      date: d,
      weekday: weekdayLabel(d),
      skipped,
      reason: skipped ? overrides.skipDays[d] : null,
      caution: info.caution || null,
      songs: songCountByDate.get(d) || 0,
    });
  }

  return NextResponse.json(
    {
      today,
      overrides,
      days,
      scheduled: groups.map((g) => ({
        date: g.oldDate,
        title: g.title,
        artist: g.artist,
        count: g.ids.length,
      })),
    },
    { headers: NO_STORE }
  );
}

// ---------------------------------------------------------------------------

export async function POST(request) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  let body;
  try {
    body = (await request.json()) || {};
  } catch {
    return bad("요청 형식이 올바르지 않습니다.");
  }

  const action = body.action || "preview";

  if (action !== "preview" && action !== "apply" && action !== "saveRanges") {
    return bad("알 수 없는 action입니다.");
  }

  const current = await getCalendarOverrides();

  // 등교 기간(겨울방학 방과후 등)만 저장하는 경로. 곡은 건드리지 않습니다.
  if (action === "saveRanges") {
    const out = await saveCalendarOverrides({
      extraBroadcastRanges: body.extraBroadcastRanges,
      skipDays: current.skipDays,
    });
    if (!out.ok) return bad(out.error, 500);
    await writeAudit({
      action: "calendar_ranges_update",
      detail: JSON.stringify(out.overrides.extraBroadcastRanges),
      ip: getClientIp(request),
    });
    return NextResponse.json({ overrides: out.overrides }, { headers: NO_STORE });
  }

  // 체크한 날들을 건너뛰기 목록으로 삼아 예정곡을 다시 배치합니다.
  const nextOverrides = normalizeOverrides({
    extraBroadcastRanges: body.extraBroadcastRanges ?? current.extraBroadcastRanges,
    skipDays: body.skipDays ?? current.skipDays,
  });

  const today = kstDateKey();
  const { data: rows, error } = await supabaseAdmin
    .from("song_requests")
    .select("id, title, artist, scheduled_date, created_at")
    .eq("status", "scheduled")
    .gte("scheduled_date", today)
    .order("scheduled_date", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    console.error("예정곡 조회 실패:", error.message);
    return bad("예정곡을 읽지 못했습니다.", 500);
  }

  const groups = groupBySongAndDate(rows || []);
  const plan = planReflow(groups, nextOverrides);

  if (action === "preview") {
    return NextResponse.json(
      { moves: plan.moves, unplaced: plan.unplaced, total: groups.length },
      { headers: NO_STORE }
    );
  }

  // ── 실제 적용 ──────────────────────────────────────────────────────────────
  const saved = await saveCalendarOverrides(nextOverrides);
  if (!saved.ok) return bad(saved.error, 500);

  let moved = 0;
  const failed = [];
  // 날짜를 뒤에서부터 바꿉니다. 앞에서부터 바꾸면 중간 상태에서 두 곡이 같은 날에
  // 겹쳐 보이는 구간이 생기는데, 화면이 그 사이에 새로고침되면 방송부가 놀랍니다.
  for (const m of [...plan.moves].reverse()) {
    const { error: upErr } = await supabaseAdmin
      .from("song_requests")
      .update({ scheduled_date: m.newDate })
      .in("id", m.ids);
    if (upErr) {
      failed.push(`${m.title}: ${upErr.message}`);
      continue;
    }
    moved += m.ids.length;
  }

  await writeAudit({
    action: "calendar_reflow",
    detail: `skip=${Object.keys(nextOverrides.skipDays).length}, moved=${moved}, groups=${plan.moves.length}`,
    ip: getClientIp(request),
  });

  return NextResponse.json(
    {
      overrides: saved.overrides,
      movedRequests: moved,
      movedSongs: plan.moves.length - failed.length,
      unplaced: plan.unplaced,
      errors: failed,
    },
    { headers: NO_STORE }
  );
}

// ---------------------------------------------------------------------------

// 같은 곡을 여러 명이 신청하면 행이 여러 개지만 방송은 한 번입니다.
// 곡+날짜를 한 자리로 묶어야 "한 칸씩 밀기"가 자리 단위로 맞습니다.
function groupBySongAndDate(rows) {
  const seen = new Map();
  const groups = [];
  for (const r of rows) {
    if (!r.scheduled_date) continue;
    const key = `${songKey(r.title, r.artist)}::${r.scheduled_date}`;
    const found = seen.get(key);
    if (found) {
      found.ids.push(r.id);
      continue;
    }
    const g = {
      key,
      oldDate: r.scheduled_date,
      ids: [r.id],
      title: r.title,
      artist: r.artist,
    };
    seen.set(key, g);
    groups.push(g);
  }
  return groups;
}

/**
 * 예정곡을 순서대로 유효한 방송일에 다시 배치합니다.
 *
 * 규칙:
 *   · 순서는 그대로 둡니다(먼저 잡혀 있던 곡이 먼저).
 *   · **원래 날짜보다 앞으로는 절대 안 옮깁니다.** 빈칸을 메우겠다고 곡을 당겨오면
 *     "내일 나온다던 곡이 오늘 나오는" 일이 생깁니다. 건너뛴 날 뒤로 미는 것만 합니다.
 *   · 한 날에 한 자리. 원래 같은 날에 두 곡이 있었다면 뒤 곡은 다음 방송일로 갑니다.
 */
function planReflow(groups, overrides) {
  const moves = [];
  const unplaced = [];
  let cursor = null;

  for (const g of groups) {
    // 원래 날짜보다 앞은 안 됩니다. 커서(직전 곡 다음 날)와 비교해 더 뒤를 택합니다.
    const from = cursor && cursor > g.oldDate ? cursor : g.oldDate;
    const slot = nextBroadcastDay(from, overrides);

    if (!slot) {
      unplaced.push({ title: g.title, artist: g.artist, oldDate: g.oldDate });
      continue;
    }

    cursor = addDays(slot, 1);
    if (slot !== g.oldDate) {
      moves.push({
        ids: g.ids,
        title: g.title,
        artist: g.artist,
        count: g.ids.length,
        oldDate: g.oldDate,
        newDate: slot,
      });
    }
  }

  return { moves, unplaced };
}
