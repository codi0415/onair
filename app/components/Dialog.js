"use client";

import { useEffect, useRef } from "react";

// 브라우저 기본 <dialog>를 씁니다. 초점 가두기, Esc로 닫기, 뒤쪽 잠금을 브라우저가 해 줍니다.
// onClose를 주지 않으면 바깥을 누르거나 Esc를 눌러도 닫히지 않습니다(꼭 읽어야 하는 공지).
export default function Dialog({ title, onClose, wide, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el.open) el.showModal();
    // showModal은 첫 버튼(닫기)에 초점을 둡니다. 바로 입력할 칸이 있으면 그쪽으로 옮깁니다.
    el.querySelector("[data-focus]")?.focus();
    return () => el.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className={`dialog${wide ? " dialog-wide" : ""}`}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose?.();
      }}
      onMouseDown={(e) => e.target === ref.current && onClose?.()}
    >
      <div className="dialog-in">
        <div className="dialog-head">
          <h2>{title}</h2>
          {onClose && (
            <button type="button" className="icon-btn" aria-label="닫기" onClick={onClose}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" strokeWidth="1.8" fill="none" />
              </svg>
            </button>
          )}
        </div>
        {children}
      </div>
    </dialog>
  );
}
