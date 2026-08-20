// 인스턴스 메모리만 쓰는 슬라이딩 윈도 제한기입니다.
// 의존성이 하나도 없어야 Edge 런타임(middleware.js)에서도 그대로 돌아갑니다.
//
// 특징:
//   - DB를 안 건드립니다. 요청이 폭주하는 순간에도 추가 비용이 0이라, 폭주 자체를 흡수하는 데 적합합니다.
//   - Vercel은 인스턴스가 여러 개라 한 사람의 요청이 흩어지면 실효 한도가 인스턴스 수만큼 늘어납니다.
//     그래서 "정확한 한도"가 아니라 "폭주 1차 차단"으로만 씁니다.
//     정확해야 하는 곳(비밀번호 대입)은 lib/rateLimit.js의 dbLimit을 씁니다.

const buckets = new Map();
const MAX_KEYS = 20000;

function prune() {
  if (buckets.size <= MAX_KEYS) return;
  // Map은 삽입 순서를 유지하므로 앞쪽이 가장 오래된 키입니다.
  const excess = buckets.size - Math.floor(MAX_KEYS * 0.8);
  let removed = 0;
  for (const key of buckets.keys()) {
    buckets.delete(key);
    if (++removed >= excess) break;
  }
}

/**
 * @returns {{ ok: boolean, remaining: number, retryAfterSec: number }}
 */
export function memoryLimit(key, limit, windowMs) {
  const now = Date.now();
  const cutoff = now - windowMs;

  let hits = buckets.get(key);
  if (!hits) {
    hits = [];
    buckets.set(key, hits);
  }

  while (hits.length && hits[0] <= cutoff) hits.shift();

  if (hits.length >= limit) {
    return {
      ok: false,
      remaining: 0,
      retryAfterSec: Math.max(1, Math.ceil((hits[0] + windowMs - now) / 1000)),
    };
  }

  hits.push(now);
  prune();
  return { ok: true, remaining: limit - hits.length, retryAfterSec: 0 };
}
