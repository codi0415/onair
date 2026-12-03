import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getStudent } from "@/lib/studentAuth";
import { ACTIVE_NOTICE } from "@/lib/notice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// 아직 확인하지 않은 공지가 있으면 돌려줍니다. 없으면 notice: null.
//
// 로그인 전에는 아무것도 내려주지 않습니다. 누가 봤는지 셀 수 없으면
// "한 사람당 한 번"을 지킬 방법이 없기 때문입니다.
export async function GET(request) {
  const studentId = getStudent(request);
  if (!studentId || !ACTIVE_NOTICE) {
    return NextResponse.json({ notice: null }, { headers: NO_STORE });
  }

  const { data, error } = await supabaseAdmin
    .from("notice_acks")
    .select("student_id")
    .eq("student_id", studentId)
    .eq("notice_key", ACTIVE_NOTICE.key)
    .limit(1);

  if (error) {
    // 조회가 안 되면 띄우지 않습니다. 여기서 실패했다고 공지를 계속 띄우면
    // 확인 기록도 마찬가지로 안 남을 테니 매번 다시 뜨면서 신청을 아예 막게 됩니다.
    console.error("공지 확인 기록 조회 실패:", error.message);
    return NextResponse.json({ notice: null }, { headers: NO_STORE });
  }

  if (data?.length) return NextResponse.json({ notice: null }, { headers: NO_STORE });

  return NextResponse.json(
    { notice: { key: ACTIVE_NOTICE.key, body: ACTIVE_NOTICE.body, sign: ACTIVE_NOTICE.sign } },
    { headers: NO_STORE }
  );
}

// "확인" 버튼. 같은 학생이 여러 번 눌러도 (student_id, notice_key) unique 제약에 걸려
// 조용히 넘어갑니다(upsert). 두 탭에서 동시에 눌러도 에러가 나지 않습니다.
export async function POST(request) {
  const studentId = getStudent(request);
  if (!studentId) {
    return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401, headers: NO_STORE });
  }

  if (!ACTIVE_NOTICE) return NextResponse.json({ ok: true }, { headers: NO_STORE });

  const { error } = await supabaseAdmin
    .from("notice_acks")
    .upsert(
      { student_id: studentId, notice_key: ACTIVE_NOTICE.key },
      { onConflict: "student_id,notice_key", ignoreDuplicates: true }
    );

  if (error) {
    console.error("공지 확인 기록 실패:", error.message);
    return NextResponse.json({ error: "확인 처리에 실패했습니다." }, { status: 500, headers: NO_STORE });
  }

  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
