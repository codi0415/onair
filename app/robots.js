// 검색엔진이 무엇을 색인해도 되는지 알려줍니다.
//
// 이걸로 접근이 막히는 건 아닙니다(robots.txt는 요청일 뿐 강제력이 없습니다).
// 다만 /admin이 구글에 색인되면 "울산과학고 방송부 관리"로 검색해서 로그인 화면을
// 찾아내는 경로가 생깁니다. 실제 방어는 비밀번호와 레이트 리밋이 하고,
// 이건 "굳이 눈에 띄게 두지 않는다"는 정리에 가깝습니다.
export default function robots() {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/admin", "/api/"],
      },
    ],
  };
}
