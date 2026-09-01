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

  // 조정 창에 띄울 날 세 종류:
  //   1) 지금 기준 방송하는 날            → 체크해서 건너뛸 수 있는 후보
  //   2) 이미 건너뛰기로 지정해 둔 날      → 체크를 풀어 되돌릴 수 있게
  //   3) **학사일정상 방송이 없는데 곡이 잡혀 있는 날** (한글날에 배정된 곡 등)
  //      이걸 빼먹어서 처음엔 그런 곡을 화면에서 볼 수도, 옮길 수도 없었습니다.
  //      체크 대상은 아닙니다(이미 공휴일이라 건너뛸 필요가 없음). 대신 "옮겨야 함"으로
  //      드러내서, 미리보기를 누르면 뒤로 밀린다는 걸 알 수 있게 합니다.
  //
  // 주말·방학이면서 곡도 없는 날은 뿌려 봐야 고를 게 없어서 뺍니다.
  const days = [];
  const songCountByDate = new Map();
  for (const g of groups) {
    songCountByDate.set(g.oldDate, (songCountByDate.get(g.oldDate) || 0) + 1);
  }

  let conflicts = 0;
  for (let d = today; d <= windowEnd; d = addDays(d, 1)) {
    const info = classifyDate(d, overrides);
    const skipped = Boolean(overrides.skipDays[d]);
    const songs = songCountByDate.get(d) || 0;
    if (!info.broadcast && !skipped && songs === 0) continue;

    // 방송이 없는 날인데 곡이 잡혀 있음 = 그대로 두면 그 곡은 그냥 안 나갑니다.
    const conflict = !info.broadcast && !skipped && songs > 0;
    if (conflict) conflicts += 1;

    days.push({
      date: d,
      weekday: weekdayLabel(d),
      skipped,
      broadcast: info.broadcast,
      conflict,
      // 왜 방송이 없는 날인지(한글날 / 주말 / 겨울방학 …)를 그대로 보여줍니다.
      reason: skipped ? overrides.skipDays[d] : info.broadcast ? null : info.reason,
      caution: info.caution || null,
      songs,
    });
  }

  return NextResponse.json(
    {
      today,
      overrides,
      days,
      // 공휴일·주말에 잘못 잡혀 있는 곡이 몇 날에 걸쳐 있는지.
      // 창을 열자마자 이 숫자로 "지금 손봐야 하는 게 있다"를 알립니다.
      conflicts,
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
  const plan = planReflow(groups, nextOverrides, {
    songsPerDay: Number(body.songsPerDay) || 2,
    compact: body.compact === true,
  });

  if (action === "preview") {
    return NextResponse.json(
      {
        moves: plan.moves,
        unplaced: plan.unplaced,
        total: groups.length,
        // 지금 설정으로 몇 곡까지 들어가는지. 이걸 미리 보여줘야
        // "자리가 모자란다"가 실행 후가 아니라 실행 전에 드러납니다.
        capacity: countCapacity(nextOverrides, today, Number(body.songsPerDay) || 2),
      },
      { headers: NO_STORE }
    );
  }

  // ── 실제 적용 ──────────────────────────────────────────────────────────────
  //
  // 자리를 못 찾은 곡이 있으면 **적용하지 않습니다.**
  //
  // 2026-09-01에 이걸로 사고가 났습니다. 그때는 하루 1곡이라 168곡에 168일이
  // 필요했는데 학사일정상 남은 방송일은 95일뿐이었습니다. 앞의 95곡만 자리를 받고
  // 나머지 73곡은 unplaced가 되어 **원래 날짜에 그대로 남았습니다.** 그 결과
  // 앞은 하루 1곡, 뒤는 2~3곡이 겹쳐 쌓였고, 방학인 12/31에 남은 곡까지 생겼습니다.
  // 경고는 토스트 한 줄로 나갔지만 그걸로는 무슨 일이 벌어지는지 알 수 없었습니다.
  //
  // 절반만 반영된 일정은 아무것도 안 한 것보다 나쁩니다. 되돌리려면 손으로 다 고쳐야 합니다.
  if (plan.unplaced.length && body.allowPartial !== true) {
    return NextResponse.json(
      {
        error:
          `${plan.unplaced.length}곡이 들어갈 방송일이 모자라 아무것도 바꾸지 않았습니다. ` +
          `하루 곡 수를 늘리거나, 건너뛴 날을 줄이거나, 학사일정에 등교 기간을 더해 주세요.`,
        unplaced: plan.unplaced,
        capacity: true,
      },
      { status: 409, headers: NO_STORE }
    );
  }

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
    detail: `skip=${Object.keys(nextOverrides.skipDays).length}, perDay=${Number(body.songsPerDay) || 2}, compact=${body.compact === true}, moved=${moved}, groups=${plan.moves.length}`,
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

// 오늘 이후 학사일정에 남은 방송일 × 하루 곡 수 = 담을 수 있는 곡 수.
// 재배치를 누르기 전에 "들어갈 자리가 있는지"를 숫자로 보여주기 위한 것입니다.
function countCapacity(overrides, from, songsPerDay) {
  let days = 0;
  let d = from;
  // 학사일정표가 2027-02-05에서 끝나므로 그 뒤로는 셀 것이 없습니다.
  for (let i = 0; i < 800 && d <= "2027-12-31"; i += 1) {
    if (classifyDate(d, overrides).broadcast) days += 1;
    d = addDays(d, 1);
  }
  return { days, songs: days * Math.max(1, songsPerDay) };
}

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
 *   · **하루에 songsPerDay곡까지만** 놓습니다. 다 차면 다음 방송일로 넘어갑니다.
 *   · compact = false (기본)
 *       원래 날짜보다 앞으로는 옮기지 않습니다. 건너뛴 날 뒤로 미는 것만 합니다.
 *       "내일 나온다던 곡이 오늘 나오는" 일을 막기 위한 것입니다.
 *   · compact = true
 *       빈칸을 메우며 처음부터 다시 채웁니다. 곡이 앞당겨질 수 있습니다.
 *       하루 1곡과 3곡이 뒤섞인 상태를 고르게 펴려면 이 방법밖에 없습니다.
 *
 * @param {number} songsPerDay 하루에 놓을 곡 수
 * @param {boolean} compact    앞으로 당기는 것을 허용할지
 */
function planReflow(groups, overrides, { songsPerDay = 2, compact = false } = {}) {
  const moves = [];
  const unplaced = [];

  const perDay = Math.max(1, Math.min(10, Math.round(songsPerDay) || 1));

  // 지금 채우고 있는 날과, 그 날에 몇 곡을 넣었는지.
  let slotDate = null;
  let slotUsed = 0;

  for (const g of groups) {
    // 압축 모드가 아니면 원래 날짜보다 앞으로는 못 갑니다.
    const floor = compact ? slotDate : slotDate && slotDate > g.oldDate ? slotDate : g.oldDate;
    let candidate = floor ? floor : g.oldDate;

    // 현재 날이 꽉 찼거나, 후보가 더 뒤면 다음 날부터 다시 찾습니다.
    if (slotDate && candidate === slotDate && slotUsed >= perDay) {
      candidate = addDays(slotDate, 1);
    } else if (slotDate && candidate > slotDate) {
      slotUsed = 0;
    }

    const placed = nextBroadcastDay(candidate, overrides);
    if (!placed) {
      unplaced.push({ title: g.title, artist: g.artist, oldDate: g.oldDate });
      continue;
    }

    if (placed !== slotDate) {
      slotDate = placed;
      slotUsed = 0;
    }
    slotUsed += 1;

    if (placed !== g.oldDate) {
      moves.push({
        ids: g.ids,
        title: g.title,
        artist: g.artist,
        count: g.ids.length,
        oldDate: g.oldDate,
        newDate: placed,
      });
    }
  }

  return { moves, unplaced };
}
