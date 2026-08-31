import { supabaseAdmin } from "./supabaseAdmin";
import { normalizeOverrides } from "./schoolCalendar";

// 방송부가 화면에서 조정하는 학사일정 보정값.
//
// lib/schoolCalendar.js의 표는 연간 학사일정을 옮긴 것이라 코드를 고쳐야 바뀝니다.
// 그런데 실제 운영에서는 그걸로 안 되는 두 가지가 있어서 DB에 따로 둡니다.
//   1) 방학 중에도 등교하는 기간 (겨울방학 방과후 등)
//   2) 그때그때 정해지는 "이 날은 방송 안 함"
// 둘 다 학기 중에 바뀌는 값이라, 코드 수정 + 재배포를 거치게 만들면 제때 못 고칩니다.

const SETTINGS_KEY = "calendar_overrides";

export async function getCalendarOverrides() {
  const { data, error } = await supabaseAdmin
    .from("app_settings")
    .select("value")
    .eq("key", SETTINGS_KEY)
    .maybeSingle();

  if (error) {
    // 못 읽으면 보정 없이 원래 학사일정만 씁니다.
    // 여기서 막으면 달력 화면 전체가 죽습니다.
    console.error("학사일정 보정값 조회 실패:", error.message);
    return normalizeOverrides(null);
  }

  return normalizeOverrides(data?.value);
}

export async function saveCalendarOverrides(patch) {
  const next = normalizeOverrides(patch);

  const { error } = await supabaseAdmin
    .from("app_settings")
    .upsert(
      { key: SETTINGS_KEY, value: next, updated_at: new Date().toISOString() },
      { onConflict: "key" }
    );

  if (error) {
    console.error("학사일정 보정값 저장 실패:", error.message);
    return { ok: false, error: "설정 저장에 실패했습니다." };
  }

  return { ok: true, overrides: next };
}

export { SETTINGS_KEY as CALENDAR_SETTINGS_KEY };
