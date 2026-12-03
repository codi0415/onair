import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin, writeAudit } from "@/lib/adminAuth";
import { isUuid, isDateString, cleanText } from "@/lib/validate";
import { sendStatusEmail } from "@/lib/mailer";
import { getClientIp } from "@/lib/clientIp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private, max-age=0" };
const MAX_TEXT_LENGTH = 200;
const ALLOWED_STATUS = ["pending", "approved", "rejected", "scheduled", "played"];

function bad(message, status = 400) {
  return NextResponse.json({ error: message }, { status, headers: NO_STORE });
}

// Next.js 15부터 동적 라우트의 params는 Promise입니다.
export async function PATCH(request, { params }) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!isUuid(id)) return bad("잘못된 신청 ID입니다.");

  let body;
  try {
    body = await request.json();
  } catch {
    return bad("요청 형식이 올바르지 않습니다.");
  }
  const { status, scheduledDate, rejectReason, reviewedBy, notify } = body;

  if (status !== undefined && !ALLOWED_STATUS.includes(status)) {
    return bad("잘못된 상태값입니다.");
  }

  // 날짜는 date 컬럼이라 형식이 틀리면 쿼리 자체가 에러납니다. 먼저 걸러냅니다.
  // null은 "배정 취소"라는 뜻으로 허용합니다.
  if (scheduledDate !== undefined && scheduledDate !== null && !isDateString(scheduledDate)) {
    return bad("날짜 형식이 올바르지 않습니다.");
  }

  // 반려 사유는 학생에게 메일로 그대로 나갑니다. 제어문자/양방향 문자를 여기서 걷어냅니다.
  const reason = cleanText(rejectReason, { label: "반려 사유", max: MAX_TEXT_LENGTH, required: false });
  if (!reason.ok) return bad(reason.reason);
  const reviewer = cleanText(reviewedBy, { label: "담당자", max: MAX_TEXT_LENGTH, required: false });
  if (!reviewer.ok) return bad(reviewer.reason);

  const updatePayload = { reviewed_at: new Date().toISOString() };
  if (status !== undefined) updatePayload.status = status;
  if (scheduledDate !== undefined) updatePayload.scheduled_date = scheduledDate;
  if (rejectReason !== undefined) updatePayload.reject_reason = reason.value;
  if (reviewedBy !== undefined) updatePayload.reviewed_by = reviewer.value;

  // 상태가 실제로 바뀌었는지 판단하려면 바꾸기 전 값을 알아야 합니다.
  // (같은 상태로 다시 저장할 때 결과 메일이 또 나가는 걸 막기 위한 것)
  const { data: before } = await supabaseAdmin
    .from("song_requests")
    .select("status")
    .eq("id", id)
    .maybeSingle();
  const previousStatus = before?.status ?? null;

  const { data, error } = await supabaseAdmin
    .from("song_requests")
    .update(updatePayload)
    .eq("id", id)
    .select()
    .maybeSingle();

  if (error) {
    console.error("신청 업데이트 실패:", error.message);
    return bad("업데이트에 실패했습니다.", 500);
  }
  if (!data) {
    return bad("이미 삭제된 신청입니다. 목록을 새로고침해 주세요.", 404);
  }

  await writeAudit({
    action: "request_update",
    targetId: id,
    detail: `${previousStatus ?? "-"} → ${data.status}`,
    ip: getClientIp(request),
  });

  // 상태가 실제로 "바뀐" 경우에만 메일을 보냅니다.
  // notify: false = 잘못 누른 걸 되돌리는 중. 이때 결과 메일이 또 가면 학생이 헷갈립니다.
  let mail = null;
  if (status && status !== previousStatus && notify !== false) {
    mail = await sendStatusEmail(data);
    if (mail.error) console.error("결과 메일 발송 실패:", mail.error);
  }

  return NextResponse.json({ request: data, mail }, { headers: NO_STORE });
}

export async function DELETE(request, { params }) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!isUuid(id)) return bad("잘못된 신청 ID입니다.");

  const { error } = await supabaseAdmin.from("song_requests").delete().eq("id", id);

  if (error) {
    console.error("신청 삭제 실패:", error.message);
    return bad("삭제에 실패했습니다.", 500);
  }

  await writeAudit({ action: "request_delete", targetId: id, ip: getClientIp(request) });

  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
