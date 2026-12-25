"use client";

import { useEffect, useRef, useState } from "react";
import Dialog from "@/app/components/Dialog";
import { colorOfDay, coverAt } from "@/lib/cover";
import { weekdayLabel } from "@/lib/dates";

// 인스타 스토리용 이미지(1080×1920)를 브라우저에서 바로 그립니다.
// 인스타 게시 API는 프로페셔널 계정만 쓸 수 있는데 학교 계정은 일반 계정이라 자동 게시가 안 됩니다.
// 대신 휴대폰에서 "인스타로 공유"로 앱을 바로 엽니다.

const W = 1080;
const H = 1920;
const LEFT = 84;
const RIGHT = W - 84;
// 스토리 위아래는 인스타 화면(프로필·답장 칸)이 덮으므로 비워 둡니다.
const TOP = 250;
const BOTTOM = H - 320;
const SANS = '"Gothic A1", "Apple SD Gothic Neo", sans-serif';
const INK = "#131417";

function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    img.crossOrigin = "anonymous"; // 없으면 캔버스를 이미지로 저장할 수 없습니다.
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = coverAt(src, 300);
  });
}

function fit(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  const chars = [...text];
  while (chars.length > 1 && ctx.measureText(`${chars.join("")}…`).width > width) chars.pop();
  return `${chars.join("").trimEnd()}…`;
}

const dot = (date) => `${Number(date.slice(5, 7))}.${Number(date.slice(8))}`;

async function draw(canvas, days) {
  const shown = days.filter((d) => d.songs.length > 0);
  const songs = shown.flatMap((d) => d.songs);
  const text = songs.map((s) => s.title + s.artist).join("");
  await Promise.all([
    document.fonts.load(`900 40px "Gothic A1"`, "기상곡 ON AIR"),
    document.fonts.load(`800 40px "Gothic A1"`, `${text}월화수목금0123456789.`),
    document.fonts.load(`500 40px "Gothic A1"`, `${text}0123456789.–`),
  ]).catch(() => {});
  const color = await colorOfDay(songs.map((s) => ({ cover: s.album_image_url, title: s.title })));
  const images = new Map(
    await Promise.all(songs.map(async (s) => [s.id, await loadImage(s.album_image_url)]))
  );

  const ctx = canvas.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = INK;
  ctx.textBaseline = "alphabetic";
  ctx.letterSpacing = "-1px";

  ctx.font = `900 40px ${SANS}`;
  ctx.fillText("ON AIR", LEFT, TOP);
  ctx.textAlign = "right";
  ctx.font = `500 40px ${SANS}`;
  ctx.fillText(`${dot(days[0].date)} – ${dot(days[days.length - 1].date)}`, RIGHT, TOP);
  ctx.textAlign = "left";
  ctx.letterSpacing = "-10px";
  ctx.font = `900 190px ${SANS}`;
  ctx.fillText("기상곡", LEFT - 6, TOP + 205);
  ctx.letterSpacing = "-1px";

  // 남은 높이를 곡 수로 나눕니다. 곡이 많은 주는 작게, 적은 주는 크게 들어갑니다.
  const start = TOP + 275;
  const gap = 30;
  const rowH = Math.min(156, (BOTTOM - start - gap * (shown.length - 1)) / songs.length);
  const k = Math.min(1.3, rowH / 112);
  const art = rowH - 12;

  let y = start;
  for (const day of shown) {
    ctx.fillStyle = INK;
    ctx.font = `800 ${Math.round(58 * k)}px ${SANS}`;
    ctx.fillText(weekdayLabel(day.date), LEFT, y + 52 * k);
    ctx.font = `500 ${Math.round(30 * k)}px ${SANS}`;
    ctx.fillText(dot(day.date), LEFT, y + 94 * k);

    for (const song of day.songs) {
      const x = LEFT + 128 * Math.max(1, k);
      const img = images.get(song.id);
      ctx.fillStyle = "rgb(19 20 23 / 0.14)";
      ctx.fillRect(x, y, art, art);
      if (img) ctx.drawImage(img, x, y, art, art);
      ctx.fillStyle = INK;
      if (!img) {
        ctx.font = `800 ${Math.round(44 * k)}px ${SANS}`;
        ctx.textAlign = "center";
        ctx.fillText([...song.title][0] || "", x + art / 2, y + art / 2 + 16 * k);
        ctx.textAlign = "left";
      }
      const tx = x + art + 28;
      ctx.font = `800 ${Math.round(42 * k)}px ${SANS}`;
      ctx.fillText(fit(ctx, song.title, RIGHT - tx), tx, y + 47 * k);
      ctx.font = `500 ${Math.round(31 * k)}px ${SANS}`;
      ctx.fillText(fit(ctx, song.artist, RIGHT - tx), tx, y + 90 * k);
      y += rowH;
    }
    y += gap;
  }
}

export default function StoryImage({ days, onClose }) {
  const canvasRef = useRef(null);
  // 공유 창은 버튼을 누른 "바로 그 순간"에만 열립니다. 이미지를 미리 파일로 만들어 둡니다.
  const [file, setFile] = useState(null);
  const [error, setError] = useState(null);
  // 열어 둔 사이 10초마다 목록이 새로고침돼도 그림은 연 시점의 것으로 둡니다.
  const daysRef = useRef(days);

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
    <Dialog title="스토리 이미지" onClose={onClose}>
      <div className="story">
        <canvas ref={canvasRef} width={W} height={H} aria-label="이번 주 기상곡 목록 이미지" role="img" />
        {error && <p className="error">{error}</p>}
        <div className="story-acts">
          <button className={`btn btn-big${canShare ? "" : " btn-main"}`} disabled={!file} onClick={save}>
            {file || error ? "저장" : "만드는 중"}
          </button>
          {canShare && (
            <button className="btn btn-big btn-main" onClick={share}>
              인스타로 공유
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
