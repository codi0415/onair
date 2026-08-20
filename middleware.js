import { NextResponse } from "next/server";
import { memoryLimit } from "@/lib/memoryRateLimit";
import { getClientIp, getClientSubnet } from "@/lib/clientIp";

// 모든 /api 요청이 라우트 핸들러에 닿기 **전에** 통과하는 관문입니다.
// 여기서 걸러내면 DB도, 외부 API도, 함수 실행 시간도 쓰지 않고 끝나므로
// 폭주 상황에서 비용과 지연을 가장 크게 줄일 수 있습니다.
//
// 하는 일:
//   1) 경로별 IP 레이트 리밋 (+ /24 서브넷 단위 완충)
//   2) 허용하지 않은 HTTP 메서드 차단
//   3) 본문이 있는 요청의 Content-Type / 크기 검사
//   4) 상태를 바꾸는 요청의 Origin 검사 (SameSite 쿠키와 함께 CSRF 이중 차단)
//   5) 보안 헤더 최종 보강
//
// ⚠ 이건 애플리케이션 계층 방어입니다. 회선을 채우는 대용량 DDoS는 코드로 막을 수 없고
//   Vercel Firewall / Attack Challenge Mode로 막아야 합니다. SECURITY.md의 "플랫폼 설정" 참고.

// [경로 접두사, 분당 IP 한도, 분당 서브넷 한도]
// 값은 "정상 사용자가 절대 넘지 않되, 자동화는 곧바로 걸리는" 선으로 잡았습니다.
// 학생 한 명이 1분 안에 검색을 30번 넘게 하는 일은 사실상 없습니다.
const RULES = [
  { prefix: "/api/auth/", ip: 10, subnet: 60 }, // 로그인/코드 요청: 가장 엄격
  { prefix: "/api/admin/login", ip: 10, subnet: 40 }, // 비밀번호 대입 1차 차단
  { prefix: "/api/admin/", ip: 120, subnet: 400 }, // 방송부 대시보드는 조회가 잦음
  { prefix: "/api/requests", ip: 40, subnet: 200 },
  { prefix: "/api/search", ip: 30, subnet: 200 },
  { prefix: "/api/", ip: 60, subnet: 300 },
];

const WINDOW_MS = 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024; // 이 API가 받는 JSON은 모두 수 KB 이하입니다
const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PATCH", "DELETE", "OPTIONS"]);
const BODY_METHODS = new Set(["POST", "PATCH", "PUT"]);
const STATE_CHANGING = new Set(["POST", "PATCH", "PUT", "DELETE"]);

function ruleFor(pathname) {
  return RULES.find((r) => pathname.startsWith(r.prefix));
}

function deny(status, message, extraHeaders = {}) {
  return NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store", ...extraHeaders } }
  );
}

export function middleware(request) {
  const { pathname } = request.nextUrl;
  const method = request.method.toUpperCase();

  if (!ALLOWED_METHODS.has(method)) {
    return deny(405, "허용되지 않은 요청 방식입니다.");
  }

  // --- 1) 레이트 리밋 ---
  const rule = ruleFor(pathname);
  if (rule) {
    const ip = getClientIp(request);
    const subnet = getClientSubnet(request);

    const perIp = memoryLimit(`ip:${rule.prefix}:${ip}`, rule.ip, WINDOW_MS);
    if (!perIp.ok) {
      return deny(429, "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.", {
        "Retry-After": String(perIp.retryAfterSec),
      });
    }

    // 한 사람이 IP를 조금씩 바꾸며 우회하는 경우를 완충합니다.
    // 학교처럼 다수가 같은 IP 대역을 쓰는 환경을 고려해 훨씬 느슨하게 잡습니다.
    const perSubnet = memoryLimit(`net:${rule.prefix}:${subnet}`, rule.subnet, WINDOW_MS);
    if (!perSubnet.ok) {
      return deny(429, "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.", {
        "Retry-After": String(perSubnet.retryAfterSec),
      });
    }
  }

  // --- 2) 본문 검사 ---
  if (BODY_METHODS.has(method)) {
    const contentType = request.headers.get("content-type") || "";
    // JSON만 받습니다. text/plain을 허용하면 preflight 없이 교차 출처 POST가 가능해져
    // (CORS의 "simple request") CSRF 경로가 열립니다.
    if (!contentType.toLowerCase().startsWith("application/json")) {
      return deny(415, "요청 형식이 올바르지 않습니다.");
    }

    const declared = Number(request.headers.get("content-length") || 0);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return deny(413, "요청 본문이 너무 큽니다.");
    }
  }

  // --- 3) Origin 검사 (CSRF 이중 방어) ---
  // 쿠키가 SameSite=Lax라 교차 출처 POST에는 어차피 안 붙지만,
  // 브라우저 버그나 향후 설정 변경에 대비해 서버에서도 한 번 더 확인합니다.
  if (STATE_CHANGING.has(method)) {
    const origin = request.headers.get("origin");
    if (origin) {
      let originHost;
      try {
        originHost = new URL(origin).host;
      } catch {
        return deny(403, "허용되지 않은 요청 출처입니다.");
      }
      const host = request.headers.get("host");
      if (!host || originHost !== host) {
        return deny(403, "허용되지 않은 요청 출처입니다.");
      }
    }
    // Origin이 아예 없는 경우(브라우저가 아닌 클라이언트)는 막지 않습니다.
    // 실제 인증은 쿠키가 하고, 쿠키는 브라우저에서만 자동으로 붙기 때문입니다.
  }

  // --- 4) 보안 헤더 보강 ---
  const response = NextResponse.next();
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (pathname.startsWith("/api/")) {
    // API 응답은 어떤 캐시에도 남지 않게 합니다(개인정보 포함 가능).
    response.headers.set("Cache-Control", "no-store, private, max-age=0");
  }
  return response;
}

export const config = {
  // 정적 파일까지 미들웨어를 태우면 불필요한 지연만 생깁니다.
  matcher: ["/api/:path*", "/admin/:path*"],
};
