import "./globals.css";

const description = "울산과학고등학교 아침 기상곡을 신청하고, 이번 주에 나올 노래를 확인하세요.";

export const metadata = {
  metadataBase: new URL(process.env.APP_URL || "https://onair-three-beta.vercel.app"),
  title: "ON AIR",
  description,
  openGraph: {
    title: "ON AIR · 울산과학고 기상곡",
    description,
    locale: "ko_KR",
    type: "website",
  },
  twitter: { card: "summary_large_image" },
};

export const viewport = {
  themeColor: "#ffffff",
};

// IBM Plex Sans KR(본문) / IBM Plex Mono(숫자) / Newsreader(로고·큰 숫자).
// Gowun Batang은 제목의 한글에만 쓰여 400 한 가지 굵기만 받습니다(한글 웹폰트는 굵기마다 수백 KB).
const FONTS =
  "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+KR:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;1,6..72,400&family=Gowun+Batang&display=swap";

export default function RootLayout({ children }) {
  return (
    <html lang="ko">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href={FONTS} />
      </head>
      <body>{children}</body>
    </html>
  );
}
