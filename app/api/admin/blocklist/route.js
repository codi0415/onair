import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin, writeAudit } from "@/lib/adminAuth";
import { isUuid, cleanText } from "@/lib/validate";
import { getClientIp } from "@/lib/clientIp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private, max-age=0" };
const MAX_KEYWORD_LENGTH = 100;

export async function GET(request) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  const { data, error } = await supabaseAdmin
    .from("blocklist_keywords")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(2000);

  if (error) {
    console.error("사전 조회 실패:", error.message);
    return NextResponse.json({ error: "조회에 실패했습니다." }, { status: 500, headers: NO_STORE });
  }
  return NextResponse.json({ keywords: data }, { headers: NO_STORE });
}

export async function POST(request) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  let raw;
  try {
    ({ keyword: raw } = await request.json());
  } catch {
    return NextResponse.json({ error: "요청 형식이 올바르지 않습니다." }, { status: 400, headers: NO_STORE });
  }

  const keyword = cleanText(raw, { label: "키워드", max: MAX_KEYWORD_LENGTH });
  if (!keyword.ok) {
    return NextResponse.json({ error: keyword.reason }, { status: 400, headers: NO_STORE });
  }

  const { data, error } = await supabaseAdmin
    .from("blocklist_keywords")
    .insert({ keyword: keyword.value })
    .select()
    .single();

  if (error) {
    if (error.code === "23505") {
      return NextResponse.json({ error: "이미 등록된 키워드입니다." }, { status: 409, headers: NO_STORE });
    }
    console.error("사전 추가 실패:", error.message);
    return NextResponse.json({ error: "추가에 실패했습니다." }, { status: 500, headers: NO_STORE });
  }

  await writeAudit({ action: "blocklist_add", targetId: data.id, ip: getClientIp(request) });
  return NextResponse.json({ keyword: data }, { headers: NO_STORE });
}

export async function DELETE(request) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  if (!isUuid(id)) {
    return NextResponse.json({ error: "잘못된 id입니다." }, { status: 400, headers: NO_STORE });
  }

  const { error } = await supabaseAdmin.from("blocklist_keywords").delete().eq("id", id);
  if (error) {
    console.error("사전 삭제 실패:", error.message);
    return NextResponse.json({ error: "삭제에 실패했습니다." }, { status: 500, headers: NO_STORE });
  }

  await writeAudit({ action: "blocklist_delete", targetId: id, ip: getClientIp(request) });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
