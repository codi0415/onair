// 요청자의 IP를 고릅니다. 레이트 리밋의 기준값이므로 "공격자가 마음대로 바꿀 수 있는 헤더"를
// 쓰면 안 됩니다. 그러면 헤더 하나 바꿔가며 제한을 무한히 우회할 수 있습니다.
//
// Vercel 뒤에서 동작할 때의 신뢰 순서:
//   1) x-vercel-forwarded-for : Vercel 엣지가 직접 채웁니다. 클라이언트가 보낸 같은 이름의 헤더는 덮어써집니다.
//   2) x-real-ip              : Vercel이 함께 채웁니다.
//   3) x-forwarded-for        : 마지막 수단. 클라이언트가 앞쪽에 값을 끼워 넣을 수 있으므로
//                               "가장 마지막 항목"(가장 가까운 프록시가 붙인 값)을 씁니다.
//
// 로컬 개발처럼 아무 헤더도 없으면 "local"로 묶입니다.

export function getClientIp(request) {
  const vercel = request.headers.get("x-vercel-forwarded-for");
  if (vercel) return normalize(vercel.split(",")[0]);

  const real = request.headers.get("x-real-ip");
  if (real) return normalize(real);

  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) return normalize(parts[parts.length - 1]);
  }

  return "local";
}

function normalize(ip) {
  const trimmed = String(ip || "").trim();
  // 값 자체가 키로 쓰이므로 길이를 제한합니다(비정상적으로 긴 헤더로 저장소를 부풀리는 것 방지).
  if (!trimmed || trimmed.length > 64) return "unknown";
  return trimmed;
}

// IPv4 /24, IPv6 /48 단위로 묶은 키. 한 사람이 IP를 조금씩 바꿔가며(모바일 네트워크 등)
// 제한을 우회하는 걸 완화합니다. 학교처럼 다수가 같은 IP를 공유하는 환경도 있어
// 개별 IP 제한과 병행해서 "더 느슨한 한도"로만 씁니다.
export function getClientSubnet(request) {
  const ip = getClientIp(request);
  if (ip === "local" || ip === "unknown") return ip;
  if (ip.includes(":")) return ip.split(":").slice(0, 3).join(":"); // IPv6 /48
  return ip.split(".").slice(0, 3).join("."); // IPv4 /24
}
