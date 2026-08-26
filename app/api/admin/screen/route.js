import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin } from "@/lib/adminAuth";
import { songKey } from "@/lib/songKey";
import {
  screenSongs,
  geminiEnabled,
  geminiModel,
  diagnose,
  GEMINI_BATCH_SIZE,
} from "@/lib/gemini";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store, private, max-age=0" };

// 한 번 누를 때 최대 몇 곡까지 심사할지.
// 서버리스 실행 시간(60초) 안에 끝나야 하고, 한 번에 다 태우면 무료 한도를 한 번에 씁니다.
// 남은 곡은 버튼을 다시 누르면 이어서 처리됩니다.
const MAX_PER_RUN = 100;

// 아직 심사 안 된 곡이 몇 곡인지 알려줍니다. 버튼에 숫자를 띄우는 용도.
export async function GET(request) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  const pending = await collectUnscreened();
  if (pending.error) {
    return NextResponse.json({ error: pending.error }, { status: 500, headers: NO_STORE });
  }

  // 판정 결과를 통째로 내려줍니다. 곡 수가 수천 건이어도 한 줄이 100바이트 남짓이라
  // 화면에서 곡 키로 바로 찾아 쓰는 편이 곡마다 따로 묻는 것보다 훨씬 쌉니다.
  const { data: rows } = await supabaseAdmin
    .from("song_screenings")
    .select("song_key, verdict, reason");

  const counts = { ok: 0, warn: 0, block: 0 };
  for (const r of rows || []) if (counts[r.verdict] !== undefined) counts[r.verdict] += 1;

  return NextResponse.json(
    {
      enabled: geminiEnabled(),
      model: geminiModel(),
      unscreened: pending.songs.length,
      batchSize: GEMINI_BATCH_SIZE,
      maxPerRun: MAX_PER_RUN,
      counts,
      screenings: rows || [],
    },
    { headers: NO_STORE }
  );
}

// 아직 심사 안 된 곡만 골라 Gemini에 넘기고 결과를 저장합니다.
export async function POST(request) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  // 연결 진단: 곡 한 개로 실제 호출을 해 보고 상태 코드와 응답 원문을 그대로 돌려줍니다.
  // 결과를 저장하지 않으므로 몇 번을 눌러도 심사 기록이 오염되지 않습니다.
  if (new URL(request.url).searchParams.get("test") === "1") {
    return NextResponse.json({ diagnosis: await diagnose() }, { headers: NO_STORE });
  }

  if (!geminiEnabled()) {
    return NextResponse.json(
      { error: "GEMINI_API_KEY가 설정되지 않아 사전심사를 쓸 수 없습니다." },
      { status: 503, headers: NO_STORE }
    );
  }

  const pending = await collectUnscreened();
  if (pending.error) {
    return NextResponse.json({ error: pending.error }, { status: 500, headers: NO_STORE });
  }

  const batch = pending.songs.slice(0, MAX_PER_RUN);
  if (!batch.length) {
    return NextResponse.json(
      { screened: 0, remaining: 0, message: "심사할 새 곡이 없습니다." },
      { headers: NO_STORE }
    );
  }

  const { verdicts, errors, calls, tokens, rateLimited } = await screenSongs(batch);

  if (verdicts.length) {
    const model = geminiModel();
    const { error } = await supabaseAdmin.from("song_screenings").upsert(
      verdicts.map((v) => ({
        song_key: v.key,
        title: v.title,
        artist: v.artist,
        verdict: v.verdict,
        reason: v.reason || null,
        model,
        screened_at: new Date().toISOString(),
      })),
      { onConflict: "song_key" }
    );
    if (error) {
      console.error("사전심사 결과 저장 실패:", error.message);
      return NextResponse.json(
        { error: "판정은 받았지만 저장에 실패했습니다." },
        { status: 500, headers: NO_STORE }
      );
    }
  }

  return NextResponse.json(
    {
      screened: verdicts.length,
      remaining: Math.max(0, pending.songs.length - verdicts.length),
      calls,
      tokens,
      rateLimited,
      errors,
      flagged: verdicts.filter((v) => v.verdict !== "ok").length,
    },
    { headers: NO_STORE }
  );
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
    .select("song_key");

  if (doneError) {
    console.error("사전심사 기록 조회 실패:", doneError.message);
    return { error: "사전심사 기록을 읽지 못했습니다.", songs: [] };
  }

  for (const row of done || []) unique.delete(row.song_key);

  return { songs: [...unique.values()], error: null };
}
