"use client";

import { useState } from "react";
import Dialog from "@/app/components/Dialog";

// 두 가지 모드가 있고, 서버가 어느 쪽인지 알려줍니다(/api/auth/config).
//   "claim": 메일 앞자리만 입력하면 바로 시작. 본인 확인은 하지 않습니다.
//   "email": 학교 메일로 받은 6자리 코드까지 맞아야 로그인. (MAIL_FROM 설정 시 자동 전환)
// 어느 모드든 학번은 서버가 서명한 쿠키에만 담깁니다.

const STUDENT_ID_PATTERN = /^[a-zA-Z0-9._-]{2,30}$/;

async function post(url, body) {
  const res = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "요청에 실패했습니다.");
  return data;
}

export default function Login({ config, song, onDone, onClose }) {
  const [studentId, setStudentId] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const byEmail = config?.methods?.mode === "email";
  const domain = config?.emailDomain || "ushs.hs.kr";
  const id = studentId.trim().toLowerCase();

  async function submit(e) {
    e.preventDefault();
    if (!codeSent && !STUDENT_ID_PATTERN.test(id)) {
      setError("학교 메일에서 @ 앞부분만 입력해 주세요. 예: 23105");
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (codeSent) await post("/api/auth/verify-code", { studentId: id, code });
      else if (byEmail) {
        await post("/api/auth/request-code", { studentId: id });
        setCodeSent(true);
        return;
      } else await post("/api/auth/claim", { studentId: id });
      await onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="로그인" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {song && (
          <p>
            로그인하면 <b>{song.title}</b> 신청이 바로 접수됩니다.
          </p>
        )}
        {codeSent ? (
          <label>
            {id}@{domain} 으로 보낸 6자리 숫자
            <input
              key="code"
              className="input input-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              maxLength={6}
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
            />
          </label>
        ) : (
          <label>
            학번
            <span className="input input-id">
              <input
                value={studentId}
                onChange={(e) => setStudentId(e.target.value)}
                maxLength={30}
                autoComplete="username"
                autoCapitalize="off"
                placeholder="23105"
                data-focus
              />
              <span>@{domain}</span>
            </span>
          </label>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-main" disabled={busy || (codeSent && code.length !== 6)}>
          {busy ? "확인하는 중" : codeSent || !byEmail ? "로그인" : "인증 코드 받기"}
        </button>
        {codeSent ? (
          <button
            type="button"
            className="link"
            onClick={() => {
              setCodeSent(false);
              setCode("");
              setError("");
            }}
          >
            학번 다시 입력
          </button>
        ) : (
          !byEmail && <p className="fine">다른 사람 학번으로 신청하면 그 사람의 이번 주 신청이 줄어듭니다.</p>
        )}
      </form>
    </Dialog>
  );
}
