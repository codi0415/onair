"use client";

import { useEffect, useRef, useState } from "react";
import Dialog from "@/app/components/Dialog";
import { AI_PRESETS } from "@/lib/aiPresets";
import { hostOf } from "../shared";

const VERDICT = { ok: "문제 없음", warn: "확인 권장", block: "부적절" };

export default function AiSettings({ adminFetch, screening, onReload }) {
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [filter, setFilter] = useState("warn");
  const [confirmReset, setConfirmReset] = useState(null);
  // "남은 곡 전부"를 눌렀을 때 한 번의 실행으로 안 끝나면 이어서 돌립니다.
  // 45초마다 버튼을 다시 누르게 하는 건 208곡짜리 작업에서 할 짓이 아닙니다.
  const [progress, setProgress] = useState(null);
  const [models, setModels] = useState(null);
  const [modelsBusy, setModelsBusy] = useState(false);
  const [spent, setSpent] = useState(0);
  const stopRef = useRef(false);

  async function loadModels() {
    setModelsBusy(true);
    setMessage(null);
    try {
      const out = await adminFetch("/api/admin/screen", {
        method: "POST",
        body: JSON.stringify({ action: "listModels" }),
      });
      if (!out.ok) throw new Error(out.error || "모델 목록을 못 받았습니다.");
      setModels(out.models || []);
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    } finally {
      setModelsBusy(false);
    }
  }

  // 서버에서 받은 설정을 편집용으로 한 번만 복사합니다.
  useEffect(() => {
    if (screening?.settings && !draft) setDraft(screening.settings);
  }, [screening, draft]);

  if (!screening) return <p className="empty">불러오는 중</p>;
  if (!screening.enabled) {
    return (
      <section>
        <h2>AI 심사</h2>
        <p>서버에 OPENROUTER_API_KEY가 없어 꺼져 있습니다. 키를 넣고 다시 배포하면 켜집니다.</p>
      </section>
    );
  }

  const s = draft || screening.settings;
  // 서버가 준 추정치는 "저장된 설정" 기준입니다. 화면에서 값을 만지는 동안에도
  // 비용이 따라 움직여야 하므로, 같은 공식을 여기서 한 번 더 돕니다.
  // (공식이 두 곳에 있는 건 부담이지만, 저장해야만 비용이 보이는 것보다 낫습니다.)
  const est = estimateFor(s, screening.unscreened, screening.estimate);
  const dirty = draft && JSON.stringify(draft) !== JSON.stringify(screening.settings);

  function setField(key, value) {
    setDraft((d) => ({ ...(d || screening.settings), [key]: value }));
  }

  function applyPreset(patch) {
    setDraft((d) => ({ ...(d || screening.settings), ...patch }));
  }

  // 지금 값이 어느 프리셋과 같은지 표시하기 위한 비교.
  // 프리셋이 건드리는 항목만 봅니다(모델은 프리셋이 정하지 않습니다).
  function matchesPreset(current, patch) {
    return Object.entries(patch).every(([k, v]) => String(current?.[k]) === String(v));
  }

  async function saveSettings() {
    setBusy(true);
    setMessage(null);
    try {
      const out = await adminFetch("/api/admin/screen", {
        method: "POST",
        body: JSON.stringify({ action: "saveSettings", settings: draft }),
      });
      setDraft(out.settings);
      setMessage({ type: "ok", text: "설정을 저장했습니다." });
      await onReload();
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function runOnce(limit) {
    return adminFetch("/api/admin/screen", {
      method: "POST",
      body: JSON.stringify({ action: "run", limit }),
    });
  }

  // 남은 곡이 없어질 때까지(또는 멈춤/한도 초과까지) 이어서 실행합니다.
  async function runAll() {
    stopRef.current = false;
    setBusy(true);
    setMessage(null);
    let done = 0;
    let rounds = 0;
    let spentUsd = 0;
    setSpent(0);
    try {
      for (;;) {
        if (stopRef.current) {
          setMessage({
            type: "ok",
            text: `중단했습니다 · ${done}곡 심사 완료${spentUsd ? ` · 이번 비용 $${spentUsd.toFixed(3)}` : ""}`,
          });
          break;
        }
        rounds += 1;
        setProgress({ done, round: rounds });
        const out = await runOnce(undefined);
        done += out.screened || 0;
        spentUsd += out.cost || 0;
        setSpent(spentUsd);
        setProgress({ done, round: rounds });

        if (out.errors?.length) {
          setMessage({ type: "error", text: `${done}곡 처리 후 중단 · ${out.errors[0]}` });
          break;
        }
        if (out.rateLimited) {
          setMessage({
            type: "error",
            text: `${done}곡까지 하고 무료 한도에 걸렸습니다. 분당 요청 수를 낮추거나 내일 이어서 해 주세요.`,
          });
          break;
        }
        if (!out.remaining) {
          setMessage({
            type: "ok",
            text: `${done}곡 심사 완료 · 남은 곡 없음${spentUsd ? ` · 이번 비용 $${spentUsd.toFixed(3)}` : ""}`,
          });
          break;
        }
        // stoppedEarly면 시간이 모자라 끊긴 것뿐이라 그대로 다음 회차로 넘어갑니다.
      }
    } catch (err) {
      setMessage({ type: "error", text: `${done}곡 처리 후 실패 · ${err.message}` });
    } finally {
      setProgress(null);
      setBusy(false);
      await onReload();
    }
  }

  async function testConnection() {
    setBusy(true);
    setMessage(null);
    try {
      const out = await adminFetch("/api/admin/screen", {
        method: "POST",
        body: JSON.stringify({ action: "diagnose" }),
      });
      const d = out.diagnosis || {};
      if (!d.ok) {
        setMessage({ type: "error", text: `모델 ${d.model || "?"} · ${d.error || d.reason || "알 수 없는 실패"}` });
      } else if (d.grounded && !d.citedCount) {
        // 이게 없으면 "판정은 나왔는데 사실 추측이었다"를 알아챌 방법이 없습니다.
        setMessage({
          type: "error",
          text: "연결은 되지만 검색 결과가 하나도 붙지 않았습니다 — 이 상태로 심사하면 근거 없는 추측이 쌓입니다. 다른 모델로 바꿔 보세요.",
        });
      } else {
        const cost = typeof d.cost === "number" && d.cost > 0 ? ` · 이번 호출 $${d.cost.toFixed(4)}` : "";
        setMessage({
          type: "ok",
          text: d.grounded
            ? `정상 · 모델 ${d.model} · 검색 결과 ${d.citedCount}건 (${(d.sources || []).slice(0, 2).map((x) => hostOf(x.url)).join(" / ")})${cost}`
            : `정상 · 모델 ${d.model} · 검색 꺼짐(추측 모드)${cost}`,
        });
      }
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  }

  // 곡 하나만 다시 심사: 판정을 지우면 다음 실행에서 대상에 들어갑니다.
  async function rescreenOne(key) {
    setBusy(true);
    setMessage(null);
    try {
      await adminFetch("/api/admin/screen", {
        method: "POST",
        body: JSON.stringify({ action: "resetScreenings", scope: "one", songKey: key }),
      });
      setMessage({ type: "ok", text: "판정을 지웠습니다. 다음 심사에서 다시 봅니다." });
      await onReload();
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function resetScreenings(scope) {
    setBusy(true);
    setMessage(null);
    try {
      const out = await adminFetch("/api/admin/screen", {
        method: "POST",
        body: JSON.stringify({ action: "resetScreenings", scope }),
      });
      setMessage({
        type: "ok",
        text: scope === "keepLegacy"
          ? `${out.updated ?? 0}건을 그대로 쓰기로 표시했습니다.`
          : `${out.deleted ?? 0}건을 지웠습니다. 다시 심사 대상이 됩니다.`,
      });
      setConfirmReset(null);
      await onReload();
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  }

  const rows = (screening.screenings || []).filter((r) => {
    if (filter === "all") return true;
    if (filter === "legacy") return !r.grounded;
    return r.grounded && r.verdict === filter;
  });

  const modelLabel = (m) => `${m.id}${m.free ? ", 무료" : `, $${m.inPerM}/$${m.outPerM} (100만 토큰)`}`;
  const numberField = (key, label, max, hint, disabled) => (
    <label>
      {label}
      <input
        className="input"
        type="number"
        min={1}
        max={max}
        value={s[key]}
        disabled={disabled}
        onChange={(e) => setField(key, e.target.value)}
      />
      <span className="fine">{hint}</span>
    </label>
  );

  return (
    <>
      <section>
        <h2>AI 심사</h2>
        <p>새로 들어온 곡의 가사와 소개를 AI가 먼저 찾아보고, 걱정되는 곡에 경고를 붙입니다.</p>
        <div className="set-acts">
          <button className="btn btn-main" disabled={busy || screening.unscreened === 0} onClick={runAll}>
            {busy && progress
              ? `심사하는 중, ${progress.done}곡 완료${spent ? ` ($${spent.toFixed(3)})` : ""}`
              : screening.unscreened > 0
              ? `새 곡 ${screening.unscreened}개 심사`
              : "모두 심사했습니다"}
          </button>
          {busy && progress && (
            <button className="btn" onClick={() => (stopRef.current = true)}>
              멈추기
            </button>
          )}
          <button className="btn" disabled={busy} onClick={testConnection}>
            연결 확인
          </button>
        </div>
        {screening.unscreened > 0 && (
          <p className="fine">
            약 {Math.max(1, Math.ceil(est.estimatedSeconds / 60))}분, 요청 {est.requests}번
            {est.searches > 0 ? `, 검색비 약 $${est.searchCostUsd}` : ""}
          </p>
        )}
        {message && (
          <p className={`callout${message.type === "error" ? " callout-bad" : ""}`} role="status">
            {message.text}
          </p>
        )}
      </section>

      <section>
        <h2>판정 결과</h2>
        <div className="chips">
          {[
            ["warn", `확인 권장 ${screening.counts.warn}`],
            ["block", `부적절 ${screening.counts.block}`],
            ["ok", `문제 없음 ${screening.counts.ok}`],
            ...(screening.legacy > 0 ? [["legacy", `옛 판정 ${screening.legacy}`]] : []),
          ].map(([key, label]) => (
            <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {label}
            </button>
          ))}
        </div>
        {filter === "legacy" && (
          <div className="callout">
            자료를 찾지 않고 추측으로 낸 옛 판정이라 심사 화면에 보여주지 않습니다.
            <div className="set-acts">
              <button className="btn btn-sm" disabled={busy} onClick={() => setConfirmReset("legacy")}>
                지우고 다시 심사
              </button>
              <button className="btn btn-sm" disabled={busy} onClick={() => setConfirmReset("keepLegacy")}>
                그대로 쓰기
              </button>
            </div>
          </div>
        )}
        <ul className="verdicts">
          {rows.slice(0, 200).map((r) => (
            <li key={r.song_key}>
              <div>
                <b>{r.title}</b> {r.artist}
                {r.reason && <p>{r.reason}</p>}
                {r.sources?.slice(0, 3).map((src, i) => (
                  <a key={src.url || i} href={src.url} target="_blank" rel="noopener noreferrer">
                    {src.title || hostOf(src.url)}
                  </a>
                ))}
                {!r.grounded && <p className="fine">옛 판정: {VERDICT[r.verdict]}</p>}
              </div>
              <button className="link" disabled={busy} onClick={() => rescreenOne(r.song_key)}>
                다시 심사
              </button>
            </li>
          ))}
        </ul>
        {rows.length === 0 && <p className="empty">해당하는 곡이 없습니다.</p>}
        {rows.length > 200 && <p className="fine">{rows.length - 200}곡이 더 있습니다.</p>}
        <button className="link" disabled={busy} onClick={() => setConfirmReset("all")}>
          판정 기록 모두 지우기
        </button>
      </section>

      <section>
        <details>
          <summary>심사 방식 바꾸기</summary>
          <div className="presets">
            {Object.entries(AI_PRESETS).map(([key, preset]) => (
              <button
                key={key}
                aria-pressed={matchesPreset(s, preset.settings)}
                onClick={() => applyPreset(preset.settings)}
              >
                <b>{preset.label}</b>
                <span>{preset.hint}</span>
              </button>
            ))}
          </div>

          <div className="form form-2">
            <label>
              모델
              {models ? (
                <select
                  className="input"
                  value={s.model}
                  disabled={screening.modelLockedByEnv}
                  onChange={(e) => setField("model", e.target.value)}
                >
                  {!models.some((m) => m.id === s.model) && <option value={s.model}>{s.model}</option>}
                  {models.slice(0, 120).map((m) => (
                    <option key={m.id} value={m.id}>
                      {modelLabel(m)}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  className="input"
                  value={s.model}
                  disabled={screening.modelLockedByEnv}
                  onChange={(e) => setField("model", e.target.value)}
                />
              )}
              <span className="fine">
                {screening.modelLockedByEnv
                  ? "환경변수 OPENROUTER_MODEL로 고정돼 있습니다."
                  : "이름이 :free로 끝나면 무료입니다."}
              </span>
            </label>
            <label>
              예비 모델 (최대 3개)
              <select
                className="input"
                value=""
                disabled={!models || (s.fallbackModels || []).length >= 3}
                onChange={(e) => setField("fallbackModels", [...(s.fallbackModels || []), e.target.value])}
              >
                <option value="">{models ? "추가할 모델 고르기" : "모델 목록을 먼저 불러오세요"}</option>
                {(models || [])
                  .filter((m) => m.id !== s.model && !(s.fallbackModels || []).includes(m.id))
                  .slice(0, 120)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {modelLabel(m)}
                    </option>
                  ))}
              </select>
              <span className="fine">첫 모델이 한도에 걸리면 순서대로 넘어갑니다.</span>
            </label>
            {(s.fallbackModels || []).length > 0 && (
              <div className="chips form-full">
                {s.fallbackModels.map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-label={`${m} 빼기`}
                    onClick={() => setField("fallbackModels", s.fallbackModels.filter((x) => x !== m))}
                  >
                    {m} ✕
                  </button>
                ))}
              </div>
            )}
            <div className="form-full">
              <button className="btn btn-sm" disabled={busy || modelsBusy} onClick={loadModels}>
                {modelsBusy ? "불러오는 중" : "모델 목록 불러오기"}
              </button>
            </div>
            <label>
              자료를 찾는 곳
              <select
                className="input"
                value={s.groundingSource}
                onChange={(e) => setField("groundingSource", e.target.value)}
              >
                <option value="free">위키백과 (무료)</option>
                <option value="web">웹 검색 (유료)</option>
                <option value="off">찾지 않음</option>
              </select>
              <span className="fine">
                {s.groundingSource === "web"
                  ? "가사까지 찾아 가장 정확합니다. 요청 한 번에 약 $0.007입니다."
                  : s.groundingSource === "free"
                  ? "위키백과에 문서가 없는 곡은 확인하지 못합니다."
                  : "추측만 하므로 심사 화면에 경고가 붙지 않습니다."}
              </span>
            </label>
            {numberField("webResultsPerSong", "곡마다 볼 검색 결과", 5, "웹 검색일 때만 씁니다.", s.groundingSource !== "web")}
            {numberField("batchSize", "요청 한 번에 보낼 곡", 20, "많을수록 한도를 아끼지만 10곡이 넘으면 부실해집니다.")}
            {numberField("rpm", "1분에 보낼 요청", 300, "한도 오류가 나면 낮추세요. 무료 모델은 20 안팎입니다.")}
            {numberField("maxPerRun", "한 번에 심사할 최대 곡", 500, "비용이 한꺼번에 나가는 것을 막습니다.")}
            <label className="check form-full">
              <input type="checkbox" checked={s.enabled} onChange={(e) => setField("enabled", e.target.checked)} />
              AI 심사 사용
            </label>
          </div>
          <div className="set-acts">
            <button className="btn btn-main" disabled={busy || !dirty} onClick={saveSettings}>
              {dirty ? "저장" : "저장됨"}
            </button>
            {dirty && (
              <button className="btn" onClick={() => setDraft(screening.settings)}>
                취소
              </button>
            )}
            <button className="btn btn-plain" disabled={busy} onClick={() => setDraft(screening.defaults)}>
              기본값으로
            </button>
          </div>
        </details>
      </section>

      {confirmReset && (
        <Dialog
          title={confirmReset === "keepLegacy" ? "옛 판정을 그대로 쓸까요?" : "판정을 지울까요?"}
          onClose={() => setConfirmReset(null)}
        >
          <div className="form">
            <p>
              {confirmReset === "keepLegacy"
                ? `추측으로 낸 판정 ${screening.legacy}건이 심사 화면에 다시 보입니다. 출처는 없습니다.`
                : confirmReset === "legacy"
                ? `옛 판정 ${screening.legacy}건을 지웁니다. 다음 심사 때 자료를 찾아 다시 봅니다.`
                : "모든 곡을 처음부터 다시 심사해야 하고 그만큼 한도를 씁니다."}
            </p>
            <button
              className={`btn ${confirmReset === "keepLegacy" ? "btn-main" : "btn-bad"}`}
              disabled={busy}
              onClick={() => resetScreenings(confirmReset)}
            >
              {confirmReset === "keepLegacy" ? "그대로 쓰기" : "지우기"}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

// lib/aiSettings.js의 quotaEstimate와 같은 공식입니다.
// 검색 요금: 요청당 $0.007(결과 10개 포함), 초과분 1개당 $0.001.
function estimateFor(settings, songCount, fallback) {
  const batchSize = Number(settings?.batchSize) || 1;
  const rpm = Number(settings?.rpm) || 1;
  const perSong = Number(settings?.webResultsPerSong) || 1;
  if (!songCount) return fallback;

  const requests = Math.ceil(songCount / batchSize);
  const resultsPerRequest = Math.min(20, Math.max(3, batchSize * perSong));
  const perRequestUsd = 0.007 + Math.max(0, resultsPerRequest - 10) * 0.001;

  return {
    requests,
    searches: settings?.groundingSource === "web" ? requests : 0,
    searchCostUsd: settings?.groundingSource === "web" ? Math.round(requests * perRequestUsd * 1000) / 1000 : 0,
    resultsPerRequest,
    estimatedSeconds: Math.ceil((requests / rpm) * 60),
  };
}
