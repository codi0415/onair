/** @type {import('next').NextConfig} */

// Content-Security-Policy: 이 페이지가 무엇을 불러올 수 있는지 브라우저에 알려줍니다.
// XSS가 뚫리더라도 공격자가 데이터를 어디로 보내거나 외부 스크립트를 부르지 못하게 하는 마지막 방어선입니다.
//
// script-src에 'unsafe-inline'이 남아 있는 이유:
//   Next.js App Router는 하이드레이션용 인라인 스크립트를 직접 넣습니다.
//   이를 없애려면 nonce 기반 CSP + 커스텀 Document가 필요한데, 그건 미들웨어에서 요청마다
//   nonce를 발급하는 구조 변경이 따릅니다. 지금은 나머지 지시자를 좁혀 피해 범위를 줄이는 쪽을 택했습니다.
//   (connect-src가 'self'뿐이라 XSS가 나도 데이터를 외부로 보낼 수 없습니다 — 여기가 실질적인 차단선입니다.)
const csp = [
  "default-src 'self'",
  // 개발 서버(next dev)는 webpack HMR 때문에 eval을 씁니다.
  // 'unsafe-eval'이 없으면 하이드레이션 자체가 CSP에 막혀 화면이 "불러오는 중…"에서 멈춥니다.
  // 프로덕션 빌드는 eval을 쓰지 않으므로 배포본에는 들어가지 않습니다.
  process.env.NODE_ENV === "development"
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
    : "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  // 앨범아트는 iTunes/Deezer CDN에서만 옵니다. 신청 본문에 임의 주소가 들어와도 여기서 막힙니다.
  // Apple은 이미지(mzstatic)와 오디오(itunes.apple.com)를 다른 도메인에서 서빙하므로
  // media-src에 audio-ssl.itunes.apple.com 을 반드시 넣어야 미리듣기가 재생됩니다.
  // lib/validate.js의 ALLOWED_MEDIA_HOSTS와 항상 같이 맞추세요.
  "img-src 'self' data: https://*.mzstatic.com https://*.dzcdn.net",
  "media-src 'self' https://*.mzstatic.com https://*.itunes.apple.com https://*.dzcdn.net",
  // 브라우저가 직접 통신해야 하는 외부 출처가 없습니다.
  // 이 한 줄 덕분에, 설령 XSS가 뚫려도 훔친 데이터를 외부로 보낼 수 없습니다.
  "connect-src 'self'",
  "frame-ancestors 'none'", // 다른 사이트가 iframe으로 겹쳐 띄우는 클릭재킹 차단
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "upgrade-insecure-requests",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  },
  // Vercel이 기본으로 붙여주지만, 다른 곳에 배포해도 유지되도록 명시합니다.
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  // 교차 출처 문서가 이 페이지의 창을 참조하지 못하게 합니다(탭내빙 방지).
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
];

const nextConfig = {
  // 응답 헤더에 Next.js 버전을 흘리지 않습니다. 버전이 보이면 그 버전의 알려진 취약점부터 시도됩니다.
  poweredByHeader: false,
  // 예전에는 images.remotePatterns를 두었지만 이 앱은 next/image를 한 번도 쓰지 않습니다.
  // 설정만 남아 /_next/image 이미지 프록시가 열려 있었고, 관련 DoS 권고 대상이 되었습니다.
  // 쓰지 않는 기능은 켜두지 않습니다.
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // 방송부 페이지와 API는 검색 결과에 뜰 이유가 없습니다.
      // robots.txt를 무시하는 크롤러도 이 헤더는 대체로 존중합니다.
      {
        source: "/admin/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }],
      },
      {
        source: "/admin",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};

module.exports = nextConfig;
