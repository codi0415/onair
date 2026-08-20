import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin, writeAudit } from "@/lib/adminAuth";
import { checkKeywordBlocklist } from "@/lib/keywordFilter";
import { normalizeUrl, cleanText } from "@/lib/validate";
import { getClientIp } from "@/lib/clientIp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private, max-age=0" };
const MAX_TEXT_LENGTH = 200;

function bad(message, status = 400) {
  return NextResponse.json({ error: message }, { status, headers: NO_STORE });
}

// iTunes 카탈로그에 없는 곡을 방송부가 직접 등록하는 API입니다.
// 방송부가 직접 확인하고 입력하는 것이므로 승인(approved) 상태로 바로 생성됩니다.
export async function POST(request) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  let body;
  try {
    body = await request.json();
  } catch {
    return bad("요청 형식이 올바르지 않습니다.");
  }

  const title = cleanText(body.title, { label: "곡 제목", max: MAX_TEXT_LENGTH });
  if (!title.ok) return bad(title.reason);
  const artist = cleanText(body.artist, { label: "아티스트", max: MAX_TEXT_LENGTH });
  if (!artist.ok) return bad(artist.reason);
  // 예전에는 reviewedBy에 타입 검사가 없어, 숫자를 보내면 .trim()에서 500이 났습니다.
  const reviewer = cleanText(body.reviewedBy, { label: "담당자", max: MAX_TEXT_LENGTH, required: false });
  if (!reviewer.ok) return bad(reviewer.reason);

  // 방송부는 iTunes/Deezer 밖의 출처를 쓸 수 있어야 하므로 호스트 제한은 풀되,
  // https 강제와 길이 제한은 그대로 적용됩니다. 최종 방어선은 CSP(next.config.js)입니다.
  const image = normalizeUrl(body.albumImageUrl, { restrictHost: false });
  if (!image.ok) return bad(`앨범아트 URL: ${image.reason}`);
  const preview = normalizeUrl(body.previewUrl, { restrictHost: false });
  if (!preview.ok) return bad(`미리듣기 URL: ${preview.reason}`);

  const keywordResult = await checkKeywordBlocklist(title.value, artist.value);

  const { data: inserted, error } = await supabaseAdmin
    .from("song_requests")
    .insert({
      student_id: "방송부",
      itunes_track_id: `manual-${crypto.randomUUID()}`,
      title: title.value,
      artist: artist.value,
      album_image_url: image.value,
      preview_url: preview.value,
      is_manual: true,
      itunes_explicit: false,
      musixmatch_explicit: null,
      keyword_flag: keywordResult.flagged,
      keyword_flag_reason: keywordResult.reason,
      status: "approved",
      reviewed_by: reviewer.value,
      reviewed_at: new Date().toISOString(),
    })
    .select()
    .single();

  if (error) {
    console.error("곡 직접 등록 실패:", error.message);
    return bad("곡 등록에 실패했습니다.", 500);
  }

  await writeAudit({
    action: "manual_add",
    targetId: inserted.id,
    detail: `${title.value} / ${artist.value}`,
    ip: getClientIp(request),
  });

  return NextResponse.json({ request: inserted }, { headers: NO_STORE });
}
