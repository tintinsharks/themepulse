import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MONO, computePipelineAlpha, stockThrust } from "./core.jsx";
import { authFetch } from "../utils.js";
import { filterRecentHeadlines } from "./briefLive.js";

const POPOVER_NEWS_TTL_MS = 5 * 60 * 1000;
const _popoverNewsCache = new Map();

const safeUrl = (u) => (typeof u === "string" && /^https?:\/\//i.test(u) ? u : null);

const isLightPalette = (A) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(A?.bg || "").trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) > 150;
};

const fmtPct = (v, dg = 1) =>
  typeof v === "number" && Number.isFinite(v) ? `${v > 0 ? "+" : ""}${v.toFixed(dg)}%` : "—";

const fmtSignedPts = (v) => {
  if (typeof v !== "number" || !Number.isFinite(v)) return "0";
  return v > 0 ? `+${v}` : String(v);
};

function computeScoreBreakdown(row, stock, themeClusterCount = 0) {
  if (!row) return null;
  const chg = typeof row.chg === "number" && Number.isFinite(row.chg) ? row.chg : null;
  const fromOpen = typeof row.fromOpen === "number" && Number.isFinite(row.fromOpen) ? row.fromOpen : null;
  const cr = typeof row.cr === "number" && Number.isFinite(row.cr) ? row.cr : null;
  const rs = typeof row.rs === "number" && Number.isFinite(row.rs) ? row.rs : 0;
  const adr = typeof row.adr === "number" && Number.isFinite(row.adr) && row.adr > 0 ? row.adr : 4.0;
  const thr = stockThrust(chg, row.zvr, adr);

  // 1. Live Tape (0..50)
  let thrPts = 0;
  if (thr != null && thr > 0) {
    thrPts = Math.min(28, Math.round((Math.min(thr, 3.0) / 3.0) * 28));
  } else if (chg != null && chg > 0) {
    thrPts = Math.min(10, Math.round((Math.min(chg / Math.max(adr, 1.5), 1.5) / 1.5) * 10));
  }
  const crPts = cr != null && (chg == null || chg >= 0)
    ? Math.max(0, Math.min(14, Math.round(((cr - 35) / 65) * 14)))
    : 0;
  const greenPts = (chg != null && chg > 0 ? 4 : 0)
    + (fromOpen != null ? (fromOpen > 0 ? 4 : 0) : (chg != null && chg >= 1.5 ? 4 : 0));
  const tapePts = Math.min(50, thrPts + crPts + greenPts);

  // 2. Multi-Week Structure (0..50)
  const rsPts = Math.max(0, Math.min(16, Math.round(((rs - 50) / 49) * 16)));
  const emaPts = row.emaStack ? 8 : 0;
  const freshPts = row.isFresh ? 6 : 0;
  const pp = row.ppCount ?? 0;
  const ppPts = pp >= 3 ? 6 : pp >= 2 ? 4 : pp >= 1 ? 2 : 0;
  const boCount = Array.isArray(row.breakoutTypes) ? row.breakoutTypes.length : 0;
  const boPts = boCount >= 2 ? 6 : boCount === 1 ? 4 : row.rsl ? 2 : 0;
  const clusterPts = themeClusterCount >= 5 ? 5 : themeClusterCount >= 3 ? 3 : themeClusterCount >= 2 ? 1 : 0;
  const layerPts = row.layerStatus === "lead" ? 3 : row.layerStatus === "emerg" ? 2 : 0;
  const themePts = Math.min(8, clusterPts + layerPts);
  const structPts = Math.min(50, rsPts + emaPts + freshPts + ppPts + boPts + themePts);

  // 3. Pipeline Alpha (merge row with stock fallback)
  const alphaSrc = stock ? { ...stock, ...row } : row;
  const alpha = computePipelineAlpha(alphaSrc, {
    px: row.price ?? row.close ?? stock?.close ?? null,
    zvr: row.zvr ?? null,
    chg,
    isBreakout: row.isBreakout != null
      ? Boolean(row.isBreakout)
      : boCount > 0,
  });

  // 4. Penalties
  const rawSum = Math.max(0, Math.min(100, tapePts + structPts + alpha.alphaPts));
  let running = rawSum;
  const penalties = [];
  if (chg != null && chg < 0) {
    const after = Math.min(49, Math.round(running * 0.45));
    penalties.push({
      id: "red",
      label: "Red-Day Penalty",
      detail: `Down ${fmtPct(chg, 1)} on day (×0.45, capped at 49)`,
      delta: after - running,
    });
    running = after;
  } else if (cr != null && cr < 40) {
    const after = Math.min(58, Math.round(running * 0.65));
    penalties.push({
      id: "squat",
      label: "Squat Closing Range",
      detail: `CR ${cr}% (< 40% intraday fade, ×0.65, capped at 58)`,
      delta: after - running,
    });
    running = after;
  }
  const hasGapFade = chg != null && chg > 0 && fromOpen != null && fromOpen < -1.0;
  if (hasGapFade) {
    penalties.push({
      id: "gapfade",
      label: "Gap-Fade Penalty",
      detail: `Green on day (${fmtPct(chg, 1)}) but ${fmtPct(fromOpen, 1)} below open (< −1.0%)`,
      delta: -8,
    });
    running -= 8;
  }
  const score = Math.max(0, Math.min(100, Math.round(running)));
  const grade = score >= 80 ? "A+" : score >= 65 ? "A" : score >= 50 ? "B" : "C";
  const tone = score >= 80 ? "good" : score >= 65 ? "cyan" : score >= 50 ? "amber" : "muted";

  return {
    score,
    grade,
    tone,
    tapePts,
    structPts,
    thr,
    thrPts,
    crPts,
    greenPts,
    rsPts,
    emaPts,
    freshPts,
    pp,
    ppPts,
    boCount,
    boPts,
    themePts,
    clusterPts,
    layerPts,
    alpha,
    penalties,
    hasGapFade,
    rawSum,
  };
}

export default function WhyScoredPopover({
  A,
  row,
  stock = null,
  ap = null,
  themeClusterCount = 0,
  initialHeadlines = [],
  liveOn = true,
  asOf = null,
  onClose,
  onTicker,
}) {
  const closeBtnRef = useRef(null);
  const ticker = row?.ticker || "";
  const [fetchedNews, setFetchedNews] = useState(null);
  const [newsLoading, setNewsLoading] = useState(false);

  // Close on Escape and focus the close button when opened
  useEffect(() => {
    if (!ticker) return undefined;
    closeBtnRef.current?.focus();
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ticker, onClose]);

  // Fetch live Finviz catalyst headlines if not already supplied
  const hasInitialNews = Array.isArray(initialHeadlines) && initialHeadlines.length > 0;
  useEffect(() => {
    if (!ticker || !liveOn || hasInitialNews) {
      setFetchedNews(null);
      setNewsLoading(false);
      return undefined;
    }
    const cached = _popoverNewsCache.get(ticker);
    if (cached && Date.now() - cached.ts < POPOVER_NEWS_TTL_MS) {
      setFetchedNews(cached.items);
      setNewsLoading(false);
      return undefined;
    }
    let alive = true;
    const ac = new AbortController();
    setNewsLoading(true);
    authFetch(`/api/live?news=${encodeURIComponent(ticker)}`, { cache: "no-store", signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive) return;
        const raw = (d?.news || [])
          .map((n) => ({
            title: n.title || n.headline || "",
            source: n.source || "",
            date: n.date || n.time || "",
            url: n.url || "",
          }))
          .filter((n) => n.title);
        const fresh = filterRecentHeadlines(raw, new Date(), 14).slice(0, 4);
        _popoverNewsCache.set(ticker, { ts: Date.now(), items: fresh });
        setFetchedNews(fresh);
      })
      .catch(() => {
        if (alive) setFetchedNews([]);
      })
      .finally(() => {
        if (alive) setNewsLoading(false);
      });
    return () => {
      alive = false;
      ac.abort();
    };
  }, [ticker, liveOn, hasInitialNews]);

  const bd = useMemo(
    () => computeScoreBreakdown(row, stock, themeClusterCount),
    [row, stock, themeClusterCount]
  );

  const headlines = useMemo(() => {
    if (hasInitialNews) return initialHeadlines;
    if (Array.isArray(fetchedNews) && fetchedNews.length > 0) return fetchedNews;
    const pipe = Array.isArray(row?.pipelineNews) ? row.pipelineNews : [];
    return filterRecentHeadlines(
      pipe.map((x) => (typeof x === "string" ? { title: x } : x)).filter((x) => x?.title),
      new Date(),
      14
    ).slice(0, 4);
  }, [hasInitialNews, initialHeadlines, fetchedNews, row]);

  if (!row || !bd) return null;

  const light = isLightPalette(A);
  const displayScore = ap?.score ?? bd.score;
  const displayGrade = ap?.grade ?? bd.grade;
  const displayTone = ap?.tone ?? bd.tone;
  const gradeColor =
    displayTone === "good" ? A.green
      : displayTone === "cyan" ? A.cyan
        : displayTone === "amber" ? (A.yellow || "#f59e0b")
          : A.textMuted;
  const amber = A.yellow || "#f59e0b";

  const sma50Pct = stock?.sma50_pct ?? null;
  const guiraoRes = row.guiraoResistance ?? stock?.guirao_resistance ?? null;
  const epsSurp = row.lastEpsSurprisePct ?? stock?.last_eps_surprise_pct ?? null;
  const revSurp = row.lastRevenueSurprisePct ?? stock?.last_revenue_surprise_pct ?? null;
  const streak = row.positiveSurpriseStreak ?? stock?.positive_surprise_streak ?? null;
  const insiderCluster = Boolean(row.insiderClusterBuy ?? stock?.insider_cluster_buy);
  const instNet = row.instNetChangePct ?? stock?.inst_net_change_pct ?? null;
  const shortFloat = row.shortFloat ?? stock?.short_float ?? null;
  const fwScore = row.frameworkScore ?? stock?.framework_score ?? null;

  // Build exact criteria checklist covering every scoring component
  const checklist = [
    {
      id: "rs",
      label: "RS Rank & Tier",
      status: row.rs >= 90 ? "pass" : row.rs >= 70 ? "partial" : "fail",
      value: [
        `RS ${row.rs ?? "—"}`,
        row.tier === "lead" ? "Leader" : row.tier === "emerg" ? "Emerging" : null,
        row.rsl ? "RSL 52wH" : null,
      ].filter(Boolean).join(" · "),
      pts: `${fmtSignedPts(bd.rsPts)}/16`,
      ptsTone: bd.rsPts >= 12 ? "good" : bd.rsPts > 0 ? "neutral" : "muted",
      sub: row.theme && row.theme !== "—"
        ? `${row.theme}${themeClusterCount >= 2 ? ` (${themeClusterCount} green in theme)` : ""}${row.layer && row.layer !== "—" ? ` · ${row.layer}` : ""} · Theme ${fmtSignedPts(bd.themePts)}/8`
        : `Theme & layer alignment ${fmtSignedPts(bd.themePts)}/8`,
    },
    {
      id: "zvr",
      label: "ZVR & ADR Thrust",
      status: (row.zvr ?? 0) >= 1.5 && (bd.thr ?? 0) >= 1.0 ? "pass" : (bd.thr ?? 0) > 0 ? "partial" : "fail",
      value: `${row.zvr != null ? `${row.zvr.toFixed(2)}x ZVR` : "— ZVR"} · Thr ${bd.thr != null ? `${bd.thr > 0 ? "+" : ""}${bd.thr.toFixed(1)}` : "—"}`,
      pts: `${fmtSignedPts(bd.thrPts)}/28`,
      ptsTone: bd.thrPts >= 18 ? "good" : bd.thrPts > 0 ? "neutral" : "muted",
      sub: [
        `Chg ${fmtPct(row.chg, 2)}`,
        row.adr != null ? `ADR ${row.adr.toFixed(1)}%` : null,
        row.breakoutTypes?.length ? `BO: ${row.breakoutTypes.join(", ")} (${fmtSignedPts(bd.boPts)}/6)` : null,
        bd.pp > 0 ? `PP×${bd.pp} (${fmtSignedPts(bd.ppPts)}/6)` : null,
        row.is9M ? "9M+ vol" : null,
      ].filter(Boolean).join(" · "),
    },
    {
      id: "cr",
      label: "CR% & Intraday Follow-Through",
      status: (row.cr ?? 0) >= 70 && (row.chg ?? 0) > 0 ? "pass" : (row.cr ?? 0) >= 40 ? "partial" : "fail",
      value: `CR ${row.cr != null ? `${row.cr}%` : "—"} · Opn ${fmtPct(row.fromOpen, 1)}`,
      pts: `${fmtSignedPts(bd.crPts + bd.greenPts)}/22`,
      ptsTone: bd.crPts + bd.greenPts >= 16 ? "good" : bd.crPts + bd.greenPts > 0 ? "neutral" : "muted",
      sub: `Closing range ${fmtSignedPts(bd.crPts)}/14 · Green/Above-open ${fmtSignedPts(bd.greenPts)}/8`,
    },
    {
      id: "ema50",
      label: "EMA Stack / 50d & Buy-Zone",
      status: row.emaStack && row.isFresh ? "pass" : (row.emaStack || row.isFresh || !row.below50) ? "partial" : "fail",
      value: [
        row.emaStack ? "8>20>50 Stack" : "No EMA Stack",
        row.reclaim50 ? "50d Reclaim ↑" : row.below50 ? "Below 50d ↓" : "Above 50d",
      ].join(" · "),
      pts: `${fmtSignedPts(bd.emaPts + bd.freshPts)}/14`,
      ptsTone: bd.emaPts + bd.freshPts >= 12 ? "good" : bd.emaPts + bd.freshPts > 0 ? "neutral" : "muted",
      sub: [
        row.isFresh ? `Fresh (${fmtPct(row.sma20Pct, 1)} vs 20d${row.ext20Adr != null ? `, ${row.ext20Adr.toFixed(1)}× ADR` : ""})` : (row.sma20Pct != null ? `Extended (${fmtPct(row.sma20Pct, 1)} vs 20d)` : "20d dist n/a"),
        sma50Pct != null ? `50d ${fmtPct(sma50Pct, 1)}` : null,
        row.off52 != null ? `${fmtPct(row.off52, 1)} off 52wH` : null,
      ].filter(Boolean).join(" · "),
    },
    {
      id: "pivot",
      label: "Guirao / Base Pivot",
      status: bd.alpha.pivotCleared ? "pass" : bd.alpha.overheadResistance ? "fail" : "neutral",
      value: bd.alpha.pivotCleared
        ? "Pivot Cleared"
        : bd.alpha.overheadResistance
          ? "Overhead Resistance"
          : (guiraoRes != null ? `Res $${guiraoRes.toFixed(2)}` : row.consolValid ? "Base Valid" : "No Pivot Trigger"),
      pts: fmtSignedPts(bd.alpha.pivotPts),
      ptsTone: bd.alpha.pivotPts > 0 ? "good" : bd.alpha.pivotPts < 0 ? "bad" : "muted",
      sub: [
        guiraoRes != null ? `Guirao res $${guiraoRes.toFixed(2)}` : null,
        bd.alpha.pivotGapPct != null ? `Gap to res ${fmtPct(bd.alpha.pivotGapPct, 1)}` : null,
        row.consolValid ? "Consolidation valid" : null,
        !guiraoRes && !row.consolValid ? "Needs Guirao resistance or valid base + ZVR ≥ 1.5x" : null,
      ].filter(Boolean).join(" · "),
    },
    {
      id: "pead",
      label: "PEAD Double-Beat",
      status: bd.alpha.peadDoubleBeat ? "pass" : "neutral",
      value: bd.alpha.peadDoubleBeat
        ? `EPS ${fmtPct(epsSurp, 1)} · Rev ${fmtPct(revSurp, 1)}`
        : (epsSurp != null || revSurp != null
          ? `EPS ${fmtPct(epsSurp, 1)} · Rev ${fmtPct(revSurp, 1)}`
          : "No recent double-beat"),
      pts: fmtSignedPts(bd.alpha.peadPts),
      ptsTone: bd.alpha.peadPts > 0 ? "good" : "muted",
      sub: [
        streak != null && streak > 0 ? `Beat streak: ${streak}q${streak >= 2 && bd.alpha.peadDoubleBeat ? " (+2 bonus)" : ""}` : null,
        row.eps != null ? `O'Neil EPS ${row.eps}${row.epsAccel ? " ▲ accel" : ""}` : null,
        !bd.alpha.peadDoubleBeat ? "+4 for positive EPS & Revenue surprise (+2 if 2q+ streak)" : null,
      ].filter(Boolean).join(" · "),
    },
    {
      id: "fuel",
      label: "Insider / Inst / Short Fuel",
      status: (bd.alpha.instPts + bd.alpha.squeezePts) > 0 ? "pass" : "neutral",
      value: [
        insiderCluster ? "Insider Cluster Buy" : null,
        instNet != null ? `Inst ${fmtPct(instNet, 1)}` : null,
        shortFloat != null ? `SI ${shortFloat.toFixed(1)}%` : null,
      ].filter(Boolean).join(" · ") || "No flow / squeeze trigger",
      pts: fmtSignedPts(bd.alpha.instPts + bd.alpha.squeezePts),
      ptsTone: (bd.alpha.instPts + bd.alpha.squeezePts) > 0 ? "good" : "muted",
      sub: [
        bd.alpha.instPts > 0 ? `Accumulation +${bd.alpha.instPts}` : "Inst ≥ +5% or insider cluster (+3)",
        bd.alpha.squeezePts > 0 ? `Squeeze +${bd.alpha.squeezePts}` : "SI ≥ 10% on ZVR ≥ 2.0x BO (+3)",
      ].join(" · "),
    },
    {
      id: "framework",
      label: "Framework Score",
      status: bd.alpha.frameworkPts > 0 ? "pass" : "neutral",
      value: fwScore != null ? `${Math.round(fwScore)} / 100` : "—",
      pts: fmtSignedPts(bd.alpha.frameworkPts),
      ptsTone: bd.alpha.frameworkPts > 0 ? "good" : "muted",
      sub: bd.alpha.frameworkPts > 0 ? "Meets ≥ 75 multi-factor Framework threshold" : "Awards +3 when Framework score ≥ 75",
    },
    {
      id: "penalties",
      label: "Gap-Fade / Squat Penalty",
      status: bd.penalties.length > 0 ? "fail" : "pass",
      value: bd.penalties.length > 0
        ? bd.penalties.map((p) => p.label).join(" + ")
        : "Clean Intraday Hold",
      pts: bd.penalties.length > 0
        ? fmtSignedPts(bd.penalties.reduce((sum, p) => sum + p.delta, 0))
        : "0",
      ptsTone: bd.penalties.length > 0 ? "bad" : "good",
      sub: bd.penalties.length > 0
        ? bd.penalties.map((p) => p.detail).join(" · ")
        : "No gap-fade (Opn < −1%), no squat (CR < 40%), not red on day",
    },
  ];

  const statusMeta = (status) => {
    if (status === "pass") return { icon: "✓", color: A.green, bg: A.glowGreen || `${A.green}1c` };
    if (status === "partial") return { icon: "•", color: amber, bg: `${amber}1c` };
    if (status === "fail") return { icon: "✕", color: A.red, bg: `${A.red}1c` };
    return { icon: "—", color: A.textMuted, bg: A.bgRow || A.bg };
  };

  const ptsColor = (tone) => {
    if (tone === "good") return A.green;
    if (tone === "bad") return A.red;
    if (tone === "neutral") return A.text;
    return A.textMuted;
  };

  const modal = (
    <div
      role="presentation"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose?.();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 14,
        background: light ? "rgba(15, 23, 42, 0.36)" : "rgba(0, 0, 0, 0.62)",
        backdropFilter: "blur(4px)",
        WebkitBackdropFilter: "blur(4px)",
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="why-scored-title"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%",
          maxWidth: 560,
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
          background: A.bgCard,
          color: A.text,
          border: `1px solid ${A.borderLight || A.border}`,
          borderRadius: 12,
          boxShadow: light
            ? "0 20px 50px rgba(15, 23, 42, 0.18)"
            : "0 24px 60px rgba(0, 0, 0, 0.65)",
          overflow: "hidden",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 10,
            padding: "12px 14px",
            borderBottom: `1px solid ${A.border}`,
            background: A.bgRow || A.bg,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span
                id="why-scored-title"
                style={{ fontFamily: MONO, fontWeight: 800, fontSize: 16, color: A.text }}
              >
                {row.ticker}
              </span>
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  fontFamily: MONO,
                  fontSize: 12,
                  fontWeight: 800,
                  padding: "2px 8px",
                  borderRadius: 6,
                  color: gradeColor,
                  background: `${gradeColor}1f`,
                  border: `1px solid ${gradeColor}66`,
                }}
              >
                <span>{displayGrade}</span>
                <span>{displayScore}/100</span>
              </span>
              {row.price != null && (
                <span style={{ fontFamily: MONO, fontSize: 12, fontWeight: 700, color: A.text }}>
                  ${row.price.toFixed(2)}
                </span>
              )}
              {row.chg != null && (
                <span
                  style={{
                    fontFamily: MONO,
                    fontSize: 12,
                    fontWeight: 700,
                    color: row.chg >= 0 ? A.green : A.red,
                  }}
                >
                  {fmtPct(row.chg, 2)}
                </span>
              )}
            </div>
            <div style={{ fontSize: 11, color: A.textMuted, marginTop: 3 }}>
              {[row.company, row.theme && row.theme !== "—" ? row.theme : null, row.layer && row.layer !== "—" ? row.layer : null]
                .filter(Boolean)
                .join(" · ")}
            </div>
          </div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {onTicker && (
              <button
                type="button"
                onClick={() => {
                  onTicker(row.ticker);
                  onClose?.();
                }}
                style={{
                  background: A.glowGreen || `${A.green}1a`,
                  border: `1px solid ${A.green}`,
                  color: A.green,
                  borderRadius: 6,
                  padding: "4px 9px",
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                Chart ↗
              </button>
            )}
            <button
              ref={closeBtnRef}
              type="button"
              onClick={() => onClose?.()}
              aria-label="Close Why It Scored breakdown"
              style={{
                width: 30,
                height: 30,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                background: "transparent",
                border: `1px solid ${A.border}`,
                borderRadius: 6,
                color: A.textDim,
                fontSize: 14,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              ✕
            </button>
          </div>
        </div>

        {/* Summary Pillar Strip */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: 8,
            padding: "9px 14px",
            borderBottom: `1px solid ${A.border}`,
            background: A.bg,
          }}
        >
          <div style={{ padding: "5px 8px", borderRadius: 6, border: `1px solid ${A.border}`, background: A.bgCard }}>
            <div style={{ fontSize: 10, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4, textTransform: "uppercase" }}>Live Tape</div>
            <div style={{ fontFamily: MONO, fontSize: 14, fontWeight: 800, color: bd.tapePts >= 35 ? A.green : A.text, marginTop: 1 }}>
              {bd.tapePts} <span style={{ fontSize: 10.5, fontWeight: 500, color: A.textMuted }}>/ 50</span>
            </div>
          </div>
          <div style={{ padding: "5px 8px", borderRadius: 6, border: `1px solid ${A.border}`, background: A.bgCard }}>
            <div style={{ fontSize: 10, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4, textTransform: "uppercase" }}>Structure</div>
            <div style={{ fontFamily: MONO, fontSize: 14, fontWeight: 800, color: bd.structPts >= 35 ? A.cyan : A.text, marginTop: 1 }}>
              {bd.structPts} <span style={{ fontSize: 10.5, fontWeight: 500, color: A.textMuted }}>/ 50</span>
            </div>
          </div>
          <div style={{ padding: "5px 8px", borderRadius: 6, border: `1px solid ${A.border}`, background: A.bgCard }}>
            <div style={{ fontSize: 10, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4, textTransform: "uppercase" }}>Pipeline Alpha</div>
            <div
              style={{
                fontFamily: MONO,
                fontSize: 14,
                fontWeight: 800,
                color: bd.alpha.alphaPts > 0 ? A.green : bd.alpha.alphaPts < 0 ? A.red : A.textMuted,
                marginTop: 1,
              }}
            >
              {fmtSignedPts(bd.alpha.alphaPts)}{" "}
              <span style={{ fontSize: 10.5, fontWeight: 500, color: A.textMuted }}>pts</span>
            </div>
          </div>
        </div>

        {/* Scrollable Criteria Checklist + Catalysts */}
        <div style={{ overflowY: "auto", padding: "10px 14px 14px", display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 10.5, fontWeight: 700, color: A.textMuted, letterSpacing: 0.5, textTransform: "uppercase" }}>
            Why It Scored — Exact Criteria Checklist
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            {checklist.map((item) => {
              const sm = statusMeta(item.status);
              return (
                <div
                  key={item.id}
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 8,
                    padding: "7px 9px",
                    borderRadius: 7,
                    background: A.bg,
                    border: `1px solid ${item.status === "fail" ? `${A.red}44` : A.border}`,
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 18,
                      height: 18,
                      borderRadius: 9,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                      marginTop: 1,
                      fontSize: 10.5,
                      fontWeight: 800,
                      fontFamily: MONO,
                      color: sm.color,
                      background: sm.bg,
                    }}
                  >
                    {sm.icon}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 11.5, fontWeight: 700, color: A.text }}>{item.label}</span>
                      <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 700, color: A.textDim }}>
                        {item.value}
                      </span>
                    </div>
                    {item.sub && (
                      <div style={{ fontSize: 10.5, color: A.textMuted, marginTop: 2, lineHeight: 1.4 }}>
                        {item.sub}
                      </div>
                    )}
                  </div>
                  <span
                    style={{
                      fontFamily: MONO,
                      fontSize: 11,
                      fontWeight: 800,
                      color: ptsColor(item.ptsTone),
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                      minWidth: 42,
                      textAlign: "right",
                      paddingTop: 1,
                    }}
                  >
                    {item.pts}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Catalyst Headlines + Timestamp */}
          <div
            style={{
              marginTop: 6,
              padding: "9px 10px",
              borderRadius: 7,
              background: A.bg,
              border: `1px solid ${A.border}`,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
              <span style={{ fontSize: 10.5, fontWeight: 700, color: A.textMuted, letterSpacing: 0.5, textTransform: "uppercase" }}>
                Catalyst Headlines (Last 14d)
              </span>
              <span style={{ fontSize: 10, fontFamily: MONO, color: A.textMuted }}>
                {liveOn && asOf
                  ? `Live · ${asOf.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}`
                  : liveOn
                    ? "Live Finviz feed"
                    : "Snapshot"}
              </span>
            </div>
            {newsLoading ? (
              <div style={{ fontSize: 11, color: A.textMuted }}>Fetching recent catalyst headlines…</div>
            ) : headlines.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {headlines.map((h, i) => {
                  const href = safeUrl(h.url);
                  const meta = [h.date, h.source].filter(Boolean).join(" · ");
                  return (
                    <div
                      key={`${h.title}-${i}`}
                      style={{
                        fontSize: 11.5,
                        lineHeight: 1.45,
                        paddingTop: i > 0 ? 5 : 0,
                        borderTop: i > 0 ? `1px solid ${A.border}` : "none",
                      }}
                    >
                      {href ? (
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ color: A.text, textDecoration: "underline", textDecorationColor: A.borderLight || A.border }}
                        >
                          {h.title}
                        </a>
                      ) : (
                        <span style={{ color: A.text }}>{h.title}</span>
                      )}
                      {meta && (
                        <div style={{ fontSize: 10, fontFamily: MONO, color: A.textMuted, marginTop: 1 }}>
                          {meta}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ fontSize: 11, color: A.textMuted }}>
                No recent catalyst headline found in the last 14 days.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(modal, document.body);
  }
  return modal;
}
