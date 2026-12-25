"use client";

import { coverAt, titleHue } from "@/lib/cover";
import { togglePreview, usePreview } from "./player";

export default function Cover({ src, title, size = 120 }) {
  if (src) return <img className="cover" src={coverAt(src, size)} alt="" loading="lazy" />;
  return (
    <span
      className="cover cover-none"
      style={{ background: `oklch(0.83 0.09 ${titleHue(title)})` }}
      aria-hidden="true"
    >
      {[...String(title || "♪").trim()][0]}
    </span>
  );
}

// 표지를 누르면 30초 미리듣기가 나옵니다. 음원이 없는 곡은 그냥 표지입니다.
export function PlayCover({ src, title, preview, size }) {
  const { playing, time, duration, failed } = usePreview(preview);
  if (!preview) {
    return (
      <span className="play">
        <Cover src={src} title={title} size={size} />
      </span>
    );
  }
  return (
    <button
      type="button"
      className="play"
      aria-label={`${title} 미리듣기 ${playing ? "멈추기" : "재생"}`}
      onClick={() => togglePreview(preview)}
    >
      <Cover src={src} title={title} size={size} />
      {failed ? (
        <span className="play-fail">재생 불가</span>
      ) : (
        <span className="play-icon">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d={playing ? "M4 3h3v10H4zM9 3h3v10H9z" : "M5 2.8v10.4L13 8z"} />
          </svg>
        </span>
      )}
      {time > 0 && duration > 0 && (
        <span className="play-bar" style={{ transform: `scaleX(${time / duration})` }} />
      )}
    </button>
  );
}
