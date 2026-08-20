import { signToken, verifyToken, sha256 } from "./crypto";

// 검색 결과로 나간 곡 정보가 신청될 때 **그대로 돌아왔는지**를 서버가 확인하는 장치입니다.
//
// 왜 필요한가:
//   신청 API는 곡명·아티스트·앨범아트·미리듣기·19금 여부를 요청 본문으로 받습니다.
//   본문은 얼마든지 조작할 수 있으므로, 예전에는
//     - 19금 곡을 `explicit: false`로 바꿔 보내 필터 1차 방어선을 그냥 통과시키거나
//     - 검색에 없는 임의의 제목/주소를 심어 넣는 것
//   이 가능했습니다.
//
//   그래서 검색 응답에 각 곡의 "서명"을 함께 실어 보내고, 신청할 때 그 서명을 다시 받습니다.
//   서명은 서버 비밀키로만 만들 수 있으므로, 한 글자라도 바꾸면 검증이 실패합니다.
//   결과적으로 **신청 가능한 곡은 서버가 실제로 검색해서 내려준 곡뿐**이 됩니다.
//
// 토큰 안에는 원본 값이 아니라 해시만 넣습니다(토큰 크기를 작게 유지).

const TTL_MS = 1000 * 60 * 60 * 6; // 6시간. 검색하고 한참 뒤에 신청해도 되도록 넉넉히.

// 서명 대상 필드를 순서까지 고정합니다. 하나라도 빠지면 그 필드는 조작 가능해집니다.
function canonical(track) {
  return JSON.stringify([
    String(track?.itunesTrackId ?? ""),
    String(track?.title ?? ""),
    String(track?.artist ?? ""),
    String(track?.albumImageUrl ?? ""),
    String(track?.previewUrl ?? ""),
    Boolean(track?.explicit),
  ]);
}

export function issueTrackToken(track) {
  return signToken({ h: sha256(canonical(track)) }, TTL_MS);
}

/** 신청 본문의 곡 정보가 서버가 내려준 그대로인지 확인합니다. */
export function verifyTrackToken(token, track) {
  const payload = verifyToken(token);
  if (!payload || typeof payload.h !== "string") return false;
  return payload.h === sha256(canonical(track));
}
