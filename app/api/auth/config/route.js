import { NextResponse } from "next/server";
import { enabledAuthMethods, EMAIL_DOMAIN } from "@/lib/studentAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 로그인 화면이 "어떤 폼을 보여줄지" 정하는 데 쓰는 공개 설정입니다. 비밀값은 없습니다.
export async function GET() {
  return NextResponse.json(
    { methods: enabledAuthMethods(), emailDomain: EMAIL_DOMAIN },
    { headers: { "Cache-Control": "no-store" } }
  );
}
