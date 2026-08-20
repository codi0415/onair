import { NextResponse } from "next/server";
import { searchAllTracks } from "@/lib/search";
import { issueTrackToken } from "@/lib/trackToken";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 60;

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const raw = searchParams.get("q") || "";

  // 제어문자/제로폭 문자를 먼저 걷어냅니다. 캐시 키가 보이지 않는 문자 때문에
  // 무한히 갈라지는 것(= 캐시 무력화 + DB 증식)을 막습니다.
  const term = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200d\ufeff\u202a-\u202e]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_QUERY_LENGTH);

  // 1글자 검색은 캐시 적중률이 낮고 외부 API 호출만 소모합니다.
  // (예전에는 1글자도 허용해서, 무작위 한 글자 질의로 레이트 리밋을 태울 수 있었습니다.)
  if (term.length < MIN_QUERY_LENGTH) {
    return NextResponse.json(
      { tracks: [], notice: term ? `${MIN_QUERY_LENGTH}글자 이상 입력해 주세요.` : undefined },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const { tracks, notice } = await searchAllTracks(term);

    // 각 곡에 서명을 붙여 내려보냅니다. 신청할 때 이 서명을 그대로 돌려받아야만 접수됩니다.
    // 이렇게 하면 곡명·19금 여부 같은 값을 중간에 바꿔치기할 수 없습니다.
    const signed = tracks.map((t) => ({ ...t, trackToken: issueTrackToken(t) }));

    return NextResponse.json(
      { tracks: signed, notice: notice || undefined },
      // 검색 결과는 공개 정보지만 서명이 포함되므로 공유 캐시에 남기지 않습니다.
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("검색 처리 실패:", err.message);
    return NextResponse.json(
      { tracks: [], notice: "곡 검색 서비스에 일시적인 문제가 있습니다. 잠시 후 다시 시도해 주세요." },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
}
