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

const FONTS =
  "https://fonts.googleapis.com/css2?family=Gothic+A1:wght@400;500;700;800;900&display=swap";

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
