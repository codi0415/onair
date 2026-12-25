"use client";

import { useCallback, useSyncExternalStore } from "react";

// 미리듣기 플레이어. 화면 전체에 오디오는 하나뿐이라 두 곡이 겹쳐 나올 수 없습니다.
// 누르기 전에는 아무것도 내려받지 않습니다.

const IDLE = { playing: false, time: 0, duration: 0, failed: false };
const listeners = new Set();
let audio = null;
let src = null;
let state = IDLE;

function update(patch) {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
}

function player() {
  if (audio) return audio;
  audio = new Audio();
  audio.addEventListener("play", () => update({ playing: true }));
  audio.addEventListener("pause", () => update({ playing: false }));
  audio.addEventListener("timeupdate", () => update({ time: audio.currentTime }));
  audio.addEventListener("loadedmetadata", () => update({ duration: audio.duration || 0 }));
  audio.addEventListener("ended", () => update({ playing: false, time: 0 }));
  audio.addEventListener("error", () => update({ playing: false, failed: true }));
  return audio;
}

export function togglePreview(url) {
  const el = player();
  if (src !== url || state.failed) {
    src = url;
    state = IDLE;
    el.src = url;
  } else if (!el.paused) {
    el.pause();
    return;
  }
  el.play().catch((err) => {
    // 다른 곡으로 넘어가면서 끊긴 것은 실패가 아닙니다.
    if (err.name !== "AbortError" && src === url) update({ playing: false, failed: true });
  });
}

export function seekPreview(time) {
  player().currentTime = time;
  update({ time });
}

export function stopPreview() {
  audio?.pause();
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function usePreview(url) {
  const snapshot = useCallback(() => (url && url === src ? state : IDLE), [url]);
  return useSyncExternalStore(subscribe, snapshot, () => IDLE);
}
