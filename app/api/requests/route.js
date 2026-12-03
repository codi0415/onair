import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { checkMusixmatchExplicit } from "@/lib/musixmatch";
import { checkKeywordBlocklist } from "@/lib/keywordFilter";
import { normalizeUrl, cleanText, isShortString } from "@/lib/validate";
import { getWeeklyUsage, WEEKLY_LIMIT } from "@/lib/weeklyQuota";
import { requireStudent } from "@/lib/studentAuth";
import { verifyTrackToken } from "@/lib/trackToken";
import { dedupeBySong } from "@/lib/songKey";
import { kstDateKey } from "@/lib/kstWeek";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private, max-age=0" };
const MAX_TEXT_LENGTH = 100; // 곡명/아티스트명 상한. 정상 곡 제목은 이 안에 들어옵니다.
const MAX_TRACK_ID_LENGTH = 64;

function bad(message, status = 400) {
  return NextResponse.json({ error: message }, { status, headers: NO_STORE });
}

export async function POST(request) {
  // ── 신원 확인 ─────────────────────────────────────────────────────────────
  // 학번은 요청 본문에서 읽지 않습니다. 서버가 서명한 쿠키에서만 나옵니다.
  // 예전에는 body.studentId를 그대로 믿어서, 아무나 남의 학번으로 신청할 수 있었습니다.
  const auth = requireStudent(request);
  if (!auth.ok) return auth.response;
  const studentId = auth.studentId;

  let body;
  try {
    body = await request.json();
  } catch {
    return bad("요청 형식이 올바르지 않습니다.");
  }

  const { itunesTrackId, albumImageUrl, previewUrl, explicit, isManual, trackToken } = body;

  const titleResult = cleanText(body.title, { label: "곡 제목", max: MAX_TEXT_LENGTH });
  if (!titleResult.ok) return bad(titleResult.reason);
  const artistResult = cleanText(body.artist, { label: "아티스트", max: MAX_TEXT_LENGTH });
  if (!artistResult.ok) return bad(artistResult.reason);

  const trimmedTitle = titleResult.value;
  const trimmedArtist = artistResult.value;
  const manual = isManual === true;

  // ── 곡 정보 검증 ──────────────────────────────────────────────────────────
  let finalExplicit = false;
  let imageUrl = null;
  let previewUrlValue = null;
  // 방송부가 눈으로 꼭 봐야 하는 신청인지. 자동 판정을 믿을 수 없는 경우 켭니다.
  let forceReview = false;
  let forceReviewReason = null;

  if (manual) {
    // 검색에 없는 곡을 직접 입력한 경우. 외부 카탈로그로 대조할 방법이 없으므로
    // 자동 필터(iTunes explicit, Musixmatch)가 모두 무력합니다. 반드시 사람이 봅니다.
    forceReview = true;
    forceReviewReason = "검색 없이 직접 입력한 곡";
  } else {
    if (!isShortString(itunesTrackId, MAX_TRACK_ID_LENGTH)) {
      return bad("곡 정보가 올바르지 않습니다.");
    }
    // 검색 결과에 함께 내려준 서명입니다. 이게 맞아야만 신청을 받습니다.
    // 서명이 맞다는 것 = 곡명/아티스트/앨범아트/미리듣기/19금 여부가 모두
    // 서버가 실제로 검색해서 내려준 값 그대로라는 뜻입니다.
    const candidate = {
      itunesTrackId,
      title: body.title,
      artist: body.artist,
      albumImageUrl,
      previewUrl,
      explicit,
    };
    if (typeof trackToken !== "string" || !verifyTrackToken(trackToken, candidate)) {
      return bad("곡 정보가 검색 결과와 일치하지 않습니다. 다시 검색한 뒤 신청해 주세요.");
    }

    // 서명이 검증됐으므로 여기서부터는 값을 신뢰할 수 있습니다.
    finalExplicit = Boolean(explicit);

    const image = normalizeUrl(albumImageUrl);
    const preview = normalizeUrl(previewUrl);
    // 서명을 통과한 값이라 여기서 걸릴 일은 거의 없지만,
    // 검색 소스가 바뀌어 낯선 호스트가 섞여 들어오는 경우를 대비해 그대로 둡니다.
    imageUrl = image.ok ? image.value : null;
    previewUrlValue = preview.ok ? preview.value : null;
  }

  // ── 주간 신청 한도 ────────────────────────────────────────────────────────
  const quota = await getWeeklyUsage(studentId);
  if (quota.unknown) {
    // 셀 수 없으면 통과시키지 않습니다. 예전에는 여기서 그냥 통과시켜,
    // DB가 흔들리는 동안 한도가 통째로 사라졌습니다.
    return bad("지금 신청 상태를 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.", 503);
  }
  if (quota.remaining <= 0) {
    return NextResponse.json(
      {
        error: `일주일에 ${WEEKLY_LIMIT}곡까지 신청할 수 있습니다. 다음 주 월요일에 다시 신청해 주세요.`,
        quota,
      },
      { status: 429, headers: NO_STORE }
    );
  }

  // ── 중복 확인 ─────────────────────────────────────────────────────────────
  const duplicateQuery = supabaseAdmin
    .from("song_requests")
    .select("id")
    .eq("student_id", studentId)
    .in("status", ["pending", "approved", "scheduled"])
    .limit(1);

  const { data: existing } = manual
    ? await duplicateQuery.eq("title", trimmedTitle).eq("artist", trimmedArtist)
    : await duplicateQuery.eq("itunes_track_id", itunesTrackId);

  if (existing?.length) {
    return NextResponse.json(
      { error: "이미 신청한 곡입니다. 신청 현황에서 확인해 주세요." },
      { status: 409, headers: NO_STORE }
    );
  }

  // ── 부적절 콘텐츠 2차 확인 ────────────────────────────────────────────────
  const [musixmatchExplicit, keywordResult] = await Promise.all([
    checkMusixmatchExplicit(trimmedTitle, trimmedArtist),
    checkKeywordBlocklist(trimmedTitle, trimmedArtist),
  ]);

  const keywordFlag = keywordResult.flagged || forceReview;
  const keywordReason = keywordResult.flagged ? keywordResult.reason : forceReviewReason;

  const { data: inserted, error } = await supabaseAdmin
    .from("song_requests")
    .insert({
      student_id: studentId,
      itunes_track_id: manual ? `manual-${crypto.randomUUID()}` : itunesTrackId,
      title: trimmedTitle,
      artist: trimmedArtist,
      album_image_url: imageUrl,
      preview_url: previewUrlValue,
      is_manual: manual,
      itunes_explicit: finalExplicit,
      musixmatch_explicit: musixmatchExplicit,
      keyword_flag: keywordFlag,
      keyword_flag_reason: keywordReason,
    })
    .select()
    .single();

  if (error) {
    // 23505 = unique 제약 위반. 위 중복 확인을 통과한 두 요청이 거의 동시에 들어온 경우
    // (신청 버튼 연타, 모바일 더블탭 등) DB가 두 번째를 여기서 막아줍니다.
    if (error.code === "23505") {
      return NextResponse.json(
        { error: "이미 신청한 곡입니다. 신청 현황에서 확인해 주세요." },
        { status: 409, headers: NO_STORE }
      );
    }
    console.error("신청 저장 실패:", error.message);
    return bad("신청 저장에 실패했습니다.", 500);
  }

  return NextResponse.json(
    {
      request: {
        id: inserted.id,
        title: inserted.title,
        artist: inserted.artist,
        status: inserted.status,
        created_at: inserted.created_at,
      },
      quota: { ...quota, used: quota.used + 1, remaining: Math.max(0, quota.remaining - 1) },
    },
    { headers: NO_STORE }
  );
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const scope = searchParams.get("scope"); // "mine" | "upcoming" | "quota"

  // ── 공개 목록 ─────────────────────────────────────────────────────────────
  // 방송 예정곡은 원래 모두에게 보여주는 정보입니다. 개인 식별 정보는 담기지 않습니다.
  if (scope === "upcoming") {
    const today = kstDateKey();
    const { data, error } = await supabaseAdmin
      .from("song_requests")
      .select("id, title, artist, album_image_url, status, scheduled_date")
      // 오늘 방송이 끝난 곡도 그날 하루는 남깁니다. 완료 처리하자마자 사라지면
      // "오늘 아침에 나온 노래 뭐였지?"를 찾으러 온 학생이 아무것도 못 봅니다.
      .or(`status.in.(approved,scheduled),and(status.eq.played,scheduled_date.eq.${today})`)
      .order("scheduled_date", { ascending: true, nullsFirst: false })
      // 같은 날 안에서는 먼저 신청한 곡이 앞. 방송부 화면과 같은 순서여야 합니다.
      .order("created_at", { ascending: true })
      .limit(200);

    if (error) {
      console.error("방송 예정곡 조회 실패:", error.message);
      return bad("조회에 실패했습니다.", 500);
    }

    // 같은 곡을 여러 명이 신청하면 전원 승인되지만 방송은 한 번만 나갑니다.
    // 목록에 같은 곡이 여러 줄 뜨면 학생 입장에서 오해하므로 곡 단위로 한 번만 보여줍니다.
    return NextResponse.json(
      {
        requests: dedupeBySong(data).map((r) => ({
          id: r.id,
          title: r.title,
          artist: r.artist,
          albumImageUrl: r.album_image_url,
          status: r.status,
          scheduledDate: r.scheduled_date,
        })),
      },
      // 공개 정보지만 자주 바뀌므로 짧게만 캐싱합니다.
      { headers: { "Cache-Control": "public, max-age=30" } }
    );
  }

  if (scope !== "mine" && scope !== "quota") {
    return bad("scope 파라미터가 필요합니다.");
  }

  // ── 본인 정보 ─────────────────────────────────────────────────────────────
  // studentId를 쿼리스트링에서 받지 않습니다. 예전에는 받았고, 그래서 아무나
  // ?scope=mine&studentId=23105 로 남의 신청 내역을 볼 수 있었습니다.
  const auth = requireStudent(request);
  if (!auth.ok) return auth.response;
  const studentId = auth.studentId;

  if (scope === "quota") {
    return NextResponse.json({ quota: await getWeeklyUsage(studentId) }, { headers: NO_STORE });
  }

  const { data, error } = await supabaseAdmin
    .from("song_requests")
    .select("id, itunes_track_id, title, artist, album_image_url, status, scheduled_date, reject_reason, created_at")
    .eq("student_id", studentId)
    .order("created_at", { ascending: false })
    .limit(200);

  if (error) {
    console.error("내 신청 조회 실패:", error.message);
    return bad("조회에 실패했습니다.", 500);
  }

  // scope === "mine" 만 여기 도달합니다. "upcoming"은 위에서, "quota"는 228번째 줄에서 이미 처리했습니다.
  // select에서 이미 필요한 필드만 골랐으므로(방송부 내부 정보인 keyword_flag_reason 등은 제외) 그대로 내려줍니다.
  return NextResponse.json({ requests: data }, { headers: NO_STORE });
}
