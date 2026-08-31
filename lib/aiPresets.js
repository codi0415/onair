// AI 자동심사 추천 설정.
//
// aiSettings.js가 아니라 여기 따로 둔 이유: aiSettings.js는 supabaseAdmin(서비스 롤 키)을
// import합니다. 방송부 화면(클라이언트 컴포넌트)에서 프리셋을 쓰려고 그 파일을 import하면
// 서버 전용 모듈이 브라우저 번들에 딸려 들어갑니다. 여기에는 순수 상수만 둡니다.
//
// ⚠ 먼저 분명히 해둘 것: **OpenRouter의 웹 검색은 무료가 아닙니다.**
// 모델을 :free로 골라도 검색 플러그인은 크레딧에서 빠집니다(요청당 $0.007, 결과 10개 포함).
// 그래서 "완전 무료"는 웹 검색 대신 **우리가 위키백과에서 직접 자료를 가져오는** 방식입니다
// (lib/freeGrounding.js). 근거도 출처도 남고 돈은 안 듭니다. 대신 위키 문서가 없는 곡은
// "확인 불가"로 나옵니다 — 근거 없이 찍는 것보다 그게 낫습니다.
//
// :free 모델 한도(2026-08 확인): 분당 20회 · 하루 50회(구매 크레딧 $10 미만) / 1,000회($10 이상).
// 아래 batchSize는 200곡을 하루 50회 안에 끝낼 수 있는 선으로 잡았습니다.

export const AI_PRESETS = {
  free: {
    label: "완전 무료 (권장)",
    hint: "위키백과에서 곡 정보를 직접 가져와 근거로 씁니다. 무료 모델과 함께 쓰면 0원. 다만 위키 문서가 있는 곡만 근거가 잡힙니다.",
    // 200곡 = 20요청. :free 모델 하루 50회 안에 들어옵니다.
    settings: { groundingSource: "free", batchSize: 10, webResultsPerSong: 1, rpm: 15, maxPerRun: 200 },
  },
  cheap: {
    label: "최저 비용 (웹 검색)",
    hint: "OpenRouter 웹 검색을 쓰되 결과를 요청당 10개로 맞춰 추가 요금을 안 냅니다. 200곡에 $0.15 안팎.",
    // batchSize 10 × 결과 1개 = 요청당 10개 → 기본 요금($0.007)에 딱 포함됩니다.
    settings: { groundingSource: "web", batchSize: 10, webResultsPerSong: 1, rpm: 15, maxPerRun: 200 },
  },
  accurate: {
    label: "정확도 우선",
    hint: "웹 검색 + 작은 묶음으로 곡마다 더 꼼꼼히 봅니다. 200곡에 $0.3 안팎.",
    settings: { groundingSource: "web", batchSize: 5, webResultsPerSong: 2, rpm: 20, maxPerRun: 200 },
  },
};
