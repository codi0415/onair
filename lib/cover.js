"use client";

import { useEffect, useState } from "react";

// 앨범 표지의 크기 조절과 대표색.
//
// 화면의 바탕색은 그날 나올 노래의 표지에서 뽑습니다. 밝기는 고정하고 색상과 진하기만
// 가져오므로, 어떤 표지가 와도 검은 글씨가 또렷하게 읽힙니다.

export function coverAt(url, size) {
  if (!url) return null;
  return url
    .replace(/\/\d+x\d+bb\./, `/${size}x${size}bb.`) // Apple
    .replace(/\/\d+x\d+-000000/, `/${size}x${size}-000000`); // Deezer
}

function hash(text) {
  let h = 0;
  for (const ch of String(text || "")) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h;
}

// 표지가 없는 곡은 곡명에서 색을 정합니다. 같은 곡은 어디서든 같은 색이어야 합니다.
export function titleHue(title) {
  return hash(title) % 360;
}

function toOklab(r, g, b) {
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [R, G, B] = [lin(r / 255), lin(g / 255), lin(b / 255)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

// 표지에서 가장 넓고 진한 색상 하나를 고릅니다. 전체 평균을 내면 대부분 탁한 갈색이 됩니다.
function dominant(img) {
  const n = 32;
  const canvas = document.createElement("canvas");
  canvas.width = n;
  canvas.height = n;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, n, n);
  const px = ctx.getImageData(0, 0, n, n).data;

  const bins = Array.from({ length: 24 }, () => ({ w: 0, a: 0, b: 0 }));
  for (let i = 0; i < px.length; i += 4) {
    const [a, b] = toOklab(px[i], px[i + 1], px[i + 2]);
    const c = Math.hypot(a, b);
    if (c < 0.03) continue;
    const hue = (Math.atan2(b, a) * 180) / Math.PI;
    const bin = bins[Math.floor(((hue + 360) % 360) / 15)];
    bin.w += c;
    bin.a += a * c;
    bin.b += b * c;
  }
  const best = bins.reduce((x, y) => (y.w > x.w ? y : x));
  // 흑백 표지는 억지로 색을 입히지 않습니다.
  if (best.w < 0.25) return { h: 260, c: 0.008 };
  const a = best.a / best.w;
  const b = best.b / best.w;
  return {
    h: Math.round(((Math.atan2(b, a) * 180) / Math.PI + 360) % 360),
    c: Math.min(0.135, Math.max(best.w < 1.2 ? 0.05 : 0.07, Math.hypot(a, b) * 1.1)),
  };
}

const cache = new Map();

export function coverColor(url, title) {
  const key = url || `title:${title}`;
  if (!cache.has(key)) {
    cache.set(
      key,
      new Promise((resolve) => {
        const fallback = { h: titleHue(title), c: 0.09 };
        if (!url) return resolve(fallback);
        const img = new Image();
        img.crossOrigin = "anonymous"; // 없으면 캔버스에서 색을 읽을 수 없습니다.
        img.onload = () => {
          try {
            resolve(dominant(img));
          } catch {
            resolve(fallback);
          }
        };
        img.onerror = () => resolve(fallback);
        img.src = coverAt(url, 120);
      })
    );
  }
  return cache.get(key);
}

export function dayColor({ h, c }) {
  return `oklch(0.83 ${c.toFixed(3)} ${h})`;
}

// 그날의 색. 그날 나올 곡 가운데 표지가 가장 선명한 곡에서 가져옵니다.
export async function colorOfDay(songs) {
  const colors = await Promise.all(songs.map((s) => coverColor(s.cover, s.title)));
  return dayColor(colors.reduce((a, b) => (b.c > a.c ? b : a)));
}

// 처음에는 null이고, 표지를 읽은 뒤 색이 정해집니다.
export function useDayColor(songs) {
  const [color, setColor] = useState(null);
  const key = JSON.stringify(songs || []);
  useEffect(() => {
    const list = JSON.parse(key);
    if (!list.length) return undefined;
    let alive = true;
    colorOfDay(list).then((v) => alive && setColor(v));
    return () => {
      alive = false;
    };
  }, [key]);
  return color;
}
