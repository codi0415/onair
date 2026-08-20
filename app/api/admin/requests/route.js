import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin } from "@/lib/adminAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private, max-age=0" };

export async function GET(request) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  const { data, error } = await supabaseAdmin
    .from("song_requests")
    .select("*")
    .order("created_at", { ascending: false })
    // 전체를 한 번에 끌어오면 데이터가 쌓였을 때 응답이 수 MB가 됩니다.
    // 대시보드가 실제로 보여주는 양보다 넉넉하되 상한은 둡니다.
    .limit(2000);

  if (error) {
    console.error("방송부 목록 조회 실패:", error.message);
    return NextResponse.json({ error: "조회에 실패했습니다." }, { status: 500, headers: NO_STORE });
  }

  return NextResponse.json({ requests: data }, { headers: NO_STORE });
}
