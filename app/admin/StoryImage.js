"use client";

import { useEffect, useRef, useState } from "react";
import { useEscape, weekdayOf } from "./shared";

// 인스타 스토리용 이미지(1080×1920)를 브라우저에서 바로 그립니다.
//
// 자동 게시가 아니라 이미지를 만드는 이유:
//   인스타 게시 API는 프로페셔널 계정만 쓸 수 있는데 학교 계정은 일반 계정입니다.
//   휴대폰에서는 "공유하기"로 인스타 앱을 바로 열 수 있습니다.

const W = 1080;
const H = 1920;
const LEFT = 90;
const RIGHT = W - 90;
// 스토리 위아래는 인스타 화면(프로필·답장 칸)이 덮으므로 비워 둡니다.
const TOP = 270;
const BOTTOM = H - 350;

const SANS = '"IBM Plex Sans KR", sans-serif';
const SERIF = 'Newsreader, "Gowun Batang", serif';

function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    // 이게 없으면 캔버스가 오염돼 이미지로 저장할 수 없습니다.
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src.replace("100x100bb", "300x300bb");
  });
}

function fit(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  const chars = [...text];
  while (chars.length > 1 && ctx.measureText(`${chars.join("")}…`).width > width) chars.pop();
  return `${chars.join("").trimEnd()}…`;
}

function dot(dateKey) {
  return `${Number(dateKey.slice(5, 7))}.${Number(dateKey.slice(8))}`;
}

async function draw(canvas, days) {
  const shown = days.filter((d) => d.songs.length > 0);
  const songs = shown.flatMap((d) => d.songs);
  const text = songs.map((s) => s.title + s.artist).join("");
  await Promise.all([
    document.fonts.load(`600 40px "IBM Plex Sans KR"`, `${text}월화수목금`),
    document.fonts.load(`400 40px "IBM Plex Sans KR"`, text),
    document.fonts.load(`400 80px "Gowun Batang"`, "이번 주 기상곡"),
    document.fonts.load(`italic 400 60px Newsreader`, "on air"),
    document.fonts.load(`400 60px Newsreader`, "0123456789."),
  ]).catch(() => {});
  const images = new Map(
    await Promise.all(songs.map(async (s) => [s.id, await loadImage(s.album_image_url)]))
  );

  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#f1f4f7";
  ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = "alphabetic";

  ctx.fillStyle = "#39823c";
  ctx.beginPath();
  ctx.arc(LEFT + 10, TOP - 14, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#171c22";
  ctx.font = `italic 400 56px ${SERIF}`;
  ctx.fillText("on air", LEFT + 36, TOP);

  ctx.font = `400 92px ${SERIF}`;
  ctx.fillText("이번 주 기상곡", LEFT, TOP + 128);
  ctx.textAlign = "right";
  ctx.font = `400 46px ${SERIF}`;
  ctx.fillStyle = "#4f5b67";
  ctx.fillText(`${dot(days[0].date)} – ${dot(days[days.length - 1].date)}`, RIGHT, TOP);
  ctx.textAlign = "left";

  // 곡 수가 많은 주에도 한 장에 들어가도록 남은 높이를 곡 수로 나눕니다.
  const start = TOP + 190;
  const dayGap = 34;
  const rowH = Math.min(116, (BOTTOM - start - dayGap * shown.length) / Math.max(1, songs.length));
  const art = rowH - 18;
  const scale = Math.min(1, rowH / 100);

  let y = start;
  for (const day of shown) {
    ctx.fillStyle = "#d3dae1";
    ctx.fillRect(LEFT, y, RIGHT - LEFT, 2);
    y += dayGap / 2;

    ctx.fillStyle = "#171c22";
    ctx.font = `600 ${Math.round(42 * scale)}px ${SANS}`;
    ctx.fillText(weekdayOf(day.date), LEFT, y + rowH * 0.47);
    ctx.fillStyle = "#4f5b67";
    ctx.font = `400 ${Math.round(28 * scale)}px ${SANS}`;
    ctx.fillText(dot(day.date), LEFT, y + rowH * 0.83);

    for (const song of day.songs) {
      const x = LEFT + 130;
      const top = y + (rowH - art) / 2;
      const img = images.get(song.id);
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x, top, art, art, 14);
      ctx.clip();
      ctx.fillStyle = "#d9e0e7";
      ctx.fillRect(x, top, art, art);
      if (img) {
        ctx.drawImage(img, x, top, art, art);
      } else {
        // 앨범 사진이 없는 곡은 화면과 똑같이 첫 글자로 채웁니다.
        ctx.fillStyle = "#4f5b67";
        ctx.font = `600 ${Math.round(40 * scale)}px ${SANS}`;
        ctx.textAlign = "center";
        ctx.fillText([...song.title][0] || "", x + art / 2, top + art / 2 + 14 * scale);
        ctx.textAlign = "left";
      }
      ctx.restore();

      const tx = x + art + 28;
      ctx.fillStyle = "#171c22";
      ctx.font = `600 ${Math.round(40 * scale)}px ${SANS}`;
      ctx.fillText(fit(ctx, song.title, RIGHT - tx), tx, y + rowH * 0.47);
      ctx.fillStyle = "#4f5b67";
      ctx.font = `400 ${Math.round(31 * scale)}px ${SANS}`;
      ctx.fillText(fit(ctx, song.artist, RIGHT - tx), tx, y + rowH * 0.83);
      y += rowH;
    }
    y += dayGap / 2;
  }
}

export default function StoryImage({ days, onClose }) {
  const canvasRef = useRef(null);
  // 공유 창은 버튼을 누른 "바로 그 순간"에만 열립니다. 이미지를 미리 파일로 만들어 둡니다.
  const [file, setFile] = useState(null);
  const [error, setError] = useState(null);
  // 열어 둔 사이 10초마다 목록이 새로고침돼도 그림은 연 시점의 것으로 둡니다.
  const daysRef = useRef(days);
  useEscape(onClose);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const canvas = canvasRef.current;
        await draw(canvas, daysRef.current);
        const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.93));
        if (!blob) throw new Error("이미지 변환 실패");
        if (alive) {
          setFile(
            new File([blob], `기상곡_${daysRef.current[0].date}.jpg`, { type: "image/jpeg" })
          );
        }
      } catch (err) {
        console.error(err);
        if (alive) setError("이미지를 만들지 못했습니다. 새로고침한 뒤 다시 시도해 주세요.");
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const canShare = Boolean(file && navigator.canShare?.({ files: [file] }));

  async function share() {
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      if (err.name !== "AbortError") setError("공유 창을 열지 못했습니다. 이미지를 저장해서 올려 주세요.");
    }
  }

  function save() {
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="ad-overlay" onClick={onClose}>
      <div
        className="ad-modal ad-story"
        role="dialog"
        aria-modal="true"
        aria-label="스토리 이미지"
        onClick={(e) => e.stopPropagation()}
      >
        <canvas ref={canvasRef} width={W} height={H} />
        {error && <p className="ad-error">{error}</p>}
        <div className="ad-actions">
          {canShare && (
            <button className="ad-btn ad-btn-main" onClick={share}>
              인스타로 공유
            </button>
          )}
          <button
            className={`ad-btn${canShare ? "" : " ad-btn-main"}`}
            disabled={!file}
            onClick={save}
          >
            {file || error ? "이미지 저장" : "만드는 중…"}
          </button>
          <button className="ad-btn ad-push" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
