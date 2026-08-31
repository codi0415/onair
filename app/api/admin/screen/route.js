import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin, writeAudit } from "@/lib/adminAuth";
import { getClientIp } from "@/lib/clientIp";
import { songKey } from "@/lib/songKey";
import { screenSongs, aiEnabled, aiModel, diagnose, listModels } from "@/lib/aiScreening";
import { getAiSettings, saveAiSettings, quotaEstimate, DEFAULT_AI_SETTINGS } from "@/lib/aiSettings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store, private, max-age=0" };

// maxDuration(60초)보다 넉넉히 앞에서 멈춥니다.
// 진행 중이던 호출이 끝나고 저장까지 마칠 시간을 남겨 둬야 합니다.
const DEADLINE_MS = 45000;

function bad(message, status = 400) {
  return NextResponse.json({ error: message }, { status, headers: NO_STORE });
}

// ---------------------------------------------------------------------------
// GET — 현황 + 설정 + 판정 목록
// ---------------------------------------------------------------------------

export async function GET(request) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  const settings = await getAiSettings();
  const pending = await collectUnscreened();
  if (pending.error) return bad(pending.error, 500);

  // 판정 결과를 통째로 내려줍니다. 곡 수가 수천 건이어도 한 줄이 수백 바이트라
  // 화면에서 곡 키로 바로 찾아 쓰는 편이 곡마다 따로 묻는 것보다 훨씬 쌉니다.
  const { data: rows, error } = await supabaseAdmin
    .from("song_screenings")
    .select("song_key, title, artist, verdict, reason, sources, search_queries, grounded, model, screened_at")
    .order("screened_at", { ascending: false })
    .limit(3000);

  if (error) {
    console.error("사전심사 기록 조회 실패:", error.message);
    return bad("사전심사 기록을 읽지 못했습니다.", 500);
  }

  // 카운트는 **검색으로 확인한 판정만** 셉니다.
  // 예전 추측 판정은 화면 어디에도 노출하지 않기로 했으므로 숫자에도 넣지 않습니다.
  const counts = { ok: 0, warn: 0, block: 0 };
  let legacy = 0;
  for (const r of rows || []) {
    if (!r.grounded) {
      legacy += 1;
      continue;
    }
    if (counts[r.verdict] !== undefined) counts[r.verdict] += 1;
  }

  return NextResponse.json(
    {
      enabled: aiEnabled(),
      model: aiModel(settings),
      // 환경변수 OPENROUTER_MODEL이 설정돼 있으면 화면 설정이 무시된다는 걸 알려줘야 합니다.
      modelLockedByEnv: Boolean(process.env.OPENROUTER_MODEL),
      settings,
      defaults: DEFAULT_AI_SETTINGS,
      unscreened: pending.songs.length,
      counts,
      legacy,
      estimate: quotaEstimate(settings, pending.songs.length),
      screenings: rows || [],
    },
    { headers: NO_STORE }
  );
}

// ---------------------------------------------------------------------------
// POST — 실행 / 진단 / 설정 저장 / 판정 관리
// ---------------------------------------------------------------------------

export async function POST(request) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  // 본문이 없을 수도 있어(예전 호출 방식) 조용히 빈 객체로 둡니다.
  let body = {};
  try {
    body = (await request.json()) || {};
  } catch {
    body = {};
  }

  const url = new URL(request.url);
  // 예전 방식(?test=1)도 계속 받습니다.
  const action = url.searchParams.get("test") === "1" ? "diagnose" : body.action || "run";

  if (action === "diagnose") {
    const settings = await getAiSettings();
    return NextResponse.json({ diagnosis: await diagnose(settings) }, { headers: NO_STORE });
  }

  // 쓸 수 있는 모델 목록. 카탈로그가 수시로 바뀌어서 코드에 박아 두면
  // 없어진 이름이 기본값으로 남아 404가 납니다.
  if (action === "listModels") {
    return NextResponse.json(await listModels(), { headers: NO_STORE });
  }

  if (action === "saveSettings") {
    const out = await saveAiSettings(body.settings || {});
    if (!out.ok) return bad(out.error, 500);
    await writeAudit({
      action: "ai_settings_update",
      detail: JSON.stringify(out.settings),
      ip: getClientIp(request),
    });
    const pending = await collectUnscreened();
    return NextResponse.json(
      { settings: out.settings, estimate: quotaEstimate(out.settings, pending.songs?.length || 0) },
      { headers: NO_STORE }
    );
  }

  // 판정 기록 관리. 되돌릴 수 없는 작업이라 감사 로그에 남깁니다.
  if (action === "resetScreenings") {
    return handleReset(request, body);
  }

  if (action === "run") {
    return handleRun(request, body);
  }

  return bad("알 수 없는 action입니다.");
}

// ---------------------------------------------------------------------------

async function handleRun(request, body) {
  const settings = await getAiSettings();

  if (!aiEnabled()) {
    return bad("OPENROUTER_API_KEY가 설정되지 않아 사전심사를 쓸 수 없습니다.", 503);
  }
  if (!settings.enabled) {
    return bad("AI 자동심사가 꺼져 있습니다. 설정에서 켜 주세요.", 409);
  }

  const pending = await collectUnscreened();
  if (pending.error) return bad(pending.error, 500);

  // 화면에서 "이번엔 N곡만" 같이 줄여 보낼 수 있게 합니다(무료 한도 아껴 쓸 때).
  const requested = Number(body.limit);
  const cap = Number.isFinite(requested) && requested > 0
    ? Math.min(requested, settings.maxPerRun)
    : settings.maxPerRun;

  const batch = pending.songs.slice(0, cap);
  if (!batch.length) {
    return NextResponse.json(
      { screened: 0, remaining: 0, message: "심사할 새 곡이 없습니다." },
      { headers: NO_STORE }
    );
  }

  const { verdicts, errors, calls, tokens, cost, searches, rateLimited, stoppedEarly } =
    await screenSongs(batch, { settings, deadline: Date.now() + DEADLINE_MS });

  if (verdicts.length) {
    const model = aiModel(settings);
    const { error } = await supabaseAdmin.from("song_screenings").upsert(
      verdicts.map((v) => ({
        song_key: v.key,
        title: v.title,
        artist: v.artist,
        verdict: v.verdict,
        reason: v.reason || null,
        // 무엇을 보고 판단했는지. 근거를 열어볼 수 없으면 방송부에게는
        // 여전히 "AI가 그냥 찍은 값"이라 판정과 함께 남깁니다.
        sources: v.sources?.length ? v.sources : null,
        search_queries: v.queries?.length ? v.queries : null,
        grounded: v.grounded,
        model,
        screened_at: new Date().toISOString(),
      })),
      { onConflict: "song_key" }
    );
    if (error) {
      console.error("사전심사 결과 저장 실패:", error.message);
      return bad("판정은 받았지만 저장에 실패했습니다.", 500);
    }
  }

  return NextResponse.json(
    {
      screened: verdicts.length,
      remaining: Math.max(0, pending.songs.length - verdicts.length),
      calls,
      tokens,
      searches,
      // OpenRouter가 알려주는 실제 청구액(USD). 검색이 요청당 과금이라
      // "이번에 얼마 나갔는지"를 방송부가 볼 수 있어야 합니다.
      cost,
      rateLimited,
      // 시간이 모자라 도중에 멈췄다는 뜻. 화면이 이어서 돌릴 수 있게 올립니다.
      stoppedEarly,
      errors,
      flagged: verdicts.filter((v) => v.verdict !== "ok").length,
    },
    { headers: NO_STORE }
  );
}

async function handleReset(request, body) {
  const scope = body.scope;
  const ip = getClientIp(request);

  // legacy — 예전 추측 판정만 지웁니다. 검색 기반 판정은 그대로 두므로
  // "다시 심사할 곡"만 정확히 남습니다.
  if (scope === "legacy") {
    const { error, count } = await supabaseAdmin
      .from("song_screenings")
      .delete({ count: "exact" })
      .eq("grounded", false);
    if (error) return bad("삭제에 실패했습니다.", 500);
    await writeAudit({ action: "ai_screening_reset", detail: `legacy, deleted=${count ?? "?"}`, ip });
    return NextResponse.json({ ok: true, deleted: count ?? null }, { headers: NO_STORE });
  }

  // keepLegacy — 예전 판정을 "검색으로 확인한 것"으로 표시만 바꿉니다.
  // 다시 심사하지 않고 지금 값을 그대로 쓰고 싶을 때(무료 한도 아낄 때).
  if (scope === "keepLegacy") {
    const { error, count } = await supabaseAdmin
      .from("song_screenings")
      .update({ grounded: true }, { count: "exact" })
      .eq("grounded", false);
    if (error) return bad("변경에 실패했습니다.", 500);
    await writeAudit({ action: "ai_screening_keep_legacy", detail: `updated=${count ?? "?"}`, ip });
    return NextResponse.json({ ok: true, updated: count ?? null }, { headers: NO_STORE });
  }

  if (scope === "all") {
    const { error, count } = await supabaseAdmin
      .from("song_screenings")
      .delete({ count: "exact" })
      .neq("song_key", "");
    if (error) return bad("삭제에 실패했습니다.", 500);
    await writeAudit({ action: "ai_screening_reset", detail: `all, deleted=${count ?? "?"}`, ip });
    return NextResponse.json({ ok: true, deleted: count ?? null }, { headers: NO_STORE });
  }

  // one — 곡 하나만 다시 심사시키기
  if (scope === "one") {
    const key = typeof body.songKey === "string" ? body.songKey : "";
    if (!key) return bad("songKey가 필요합니다.");
    const { error } = await supabaseAdmin.from("song_screenings").delete().eq("song_key", key);
    if (error) return bad("삭제에 실패했습니다.", 500);
    await writeAudit({ action: "ai_screening_reset", detail: `one, key=${key.slice(0, 80)}`, ip });
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  }

  return bad("잘못된 scope입니다.");
}

// 신청 목록에서 곡 키를 뽑고, 이미 심사된 키를 빼서 "심사 대상"만 남깁니다.
// 반려된 신청은 어차피 방송에 안 나가므로 심사하지 않습니다(호출 낭비).
async function collectUnscreened() {
  const { data: requests, error } = await supabaseAdmin
    .from("song_requests")
    .select("title, artist, status")
    .neq("status", "rejected")
    .limit(2000);

  if (error) {
    console.error("신청 목록 조회 실패:", error.message);
    return { error: "신청 목록을 읽지 못했습니다.", songs: [] };
  }

  const unique = new Map();
  for (const r of requests || []) {
    const key = songKey(r.title, r.artist);
    if (!unique.has(key)) unique.set(key, { key, title: r.title, artist: r.artist });
  }

  const { data: done, error: doneError } = await supabaseAdmin
    .from("song_screenings")
    .select("song_key, grounded");

  if (doneError) {
    console.error("사전심사 기록 조회 실패:", doneError.message);
    return { error: "사전심사 기록을 읽지 못했습니다.", songs: [] };
  }

  // 검색으로 확인한 판정만 "끝난 것"으로 봅니다.
  // 예전의 추측 판정(grounded = false)은 다시 심사 대상에 넣습니다 —
  // 그 판정은 카드에 아예 표시하지 않기로 했으므로, 다시 보지 않으면 영영 신호가 없습니다.
  for (const row of done || []) {
    if (row.grounded) unique.delete(row.song_key);
  }

  return { songs: [...unique.values()], error: null };
}
