// CalmOptionsSurface.jsx — Minimalist Volatility Surface Matrix, Term Structure,
// Click/Drag Spread Selector, Aligned IV Skew Equalizer & Segmented Payoff Visualizer.
// Inspired by calm, low-noise options surface design, natively wired to ThemePulse's
// Put-Protected Covered Strangle Studio.

import { useMemo, useState, useCallback, useEffect } from "react";
import {
  buildCalmSurfaceModel,
  evaluateCampaignOnStrikes,
  evaluateSurfaceSelection,
  quantizeEqualizer,
  resolveRealizedVol,
} from "./calmSurfaceMath.js";

const MONO = "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace";

function fmtExpLabel(iso) {
  if (!iso || iso.length < 10) return "—";
  const dt = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return iso;
  const nowYr = new Date().getUTCFullYear();
  const yr = dt.getUTCFullYear();
  const mon = dt.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  const day = dt.getUTCDate();
  if (yr > nowYr + 1) return `${mon} '${String(yr).slice(2)}`;
  return `${mon} ${day}`;
}

function fmtStrikeAxis(k) {
  if (k == null) return "";
  return Number.isInteger(k) ? String(k) : k.toFixed(1);
}

function fmtSigned(v, dec = 2) {
  if (v == null || !Number.isFinite(v)) return "—";
  const sign = v > 0 ? "+" : v < 0 ? "−" : "";
  return `${sign}${Math.abs(v).toFixed(dec)}`;
}

export function CalmOptionsSurface({
  ticker,
  spot,
  changePct = null,
  surface = null,
  bars = [],
  adr20 = null,
  erDays = null,
  sma50 = null,
  selectedExpUnix = null,
  onSelectExp = null,
  shares = 150,
  entryPx = null,
  putQty = 1,
  callQty = 1,
  shortPutStrike = null,
  longPutStrike = null,
  shortCallStrike = null,
  longCallStrike = null,
  onPickPutStrike = null,
  onPickPutSpread = null,
  onPickCallStrike = null,
  onPickCallSpread = null,
  onHoverStrike = null,
  loading = false,
  A = {},
}) {
  const [mode, setMode] = useState("rich"); // "today" | "rich" | "skew" — default "rich" so Sell (amber) vs Buy (blue) is instant
  const [showGuide, setShowGuide] = useState(false);
  const [payoffView, setPayoffView] = useState("auto"); // "auto" | "campaign"
  const [hoverCell, setHoverCell] = useState(null); // { rowIdx, colIdx }
  const [dragState, setDragState] = useState(null); // { rowIdx, startCol, endCol }

  const bgSurface = A.bgCard ? "#0b111e" : "#0b111e";
  const border = A.border || "rgba(148,163,184,0.18)";
  const text = A.text || "#f1f5f9";
  const textDim = A.textDim || "#cbd5e1";
  const textMuted = A.textMuted || "#64748b";
  const blue = "#3b82f6";
  const teal = "#2dd4bf";
  const green = "#34d399";
  const red = "#f43f5e";
  const amber = "#f59e0b";

  const hv20 = useMemo(() => resolveRealizedVol(bars, adr20), [bars, adr20]);

  const model = useMemo(
    () =>
      buildCalmSurfaceModel(surface, {
        spot,
        hv20,
        erDays,
        mode,
        selectedExpUnix,
      }),
    [surface, spot, hv20, erDays, mode, selectedExpUnix]
  );

  // Clean up drag on global mouseup so dragging outside the grid commits gracefully
  const commitDrag = useCallback(
    (ds) => {
      if (!ds || !model) return;
      const row = model.rows[ds.rowIdx];
      if (!row) return;
      const { startCol, endCol } = ds;
      const strikeA = model.strikes[startCol];
      const strikeB = model.strikes[endCol];

      // Switch expiration if clicked/dragged on another row
      if (row.unix && row.unix !== selectedExpUnix && onSelectExp) {
        onSelectExp(row.unix);
      }

      if (startCol === endCol) {
        if (strikeA < spot) onPickPutStrike?.(strikeA);
        else onPickCallStrike?.(strikeA);
        return;
      }

      const lo = Math.min(strikeA, strikeB);
      const hi = Math.max(strikeA, strikeB);
      const mid = (lo + hi) / 2;
      if (mid < spot) {
        onPickPutSpread?.(lo, hi);
      } else {
        onPickCallSpread?.(lo, hi);
      }
    },
    [model, spot, selectedExpUnix, onSelectExp, onPickPutStrike, onPickPutSpread, onPickCallStrike, onPickCallSpread]
  );

  useEffect(() => {
    if (!dragState) return undefined;
    const onUp = () => {
      commitDrag(dragState);
      setDragState(null);
    };
    window.addEventListener("mouseup", onUp);
    return () => window.removeEventListener("mouseup", onUp);
  }, [dragState, commitDrag]);

  // Determine which row is in focus for the equalizers (drag > hover > active campaign expiry)
  const focusRowIdx = dragState?.rowIdx ?? hoverCell?.rowIdx ?? model?.activeRowIdx ?? 0;
  const focusRow = model?.rows?.[focusRowIdx] ?? null;

  // Map active campaign strikes onto column indices (nearest match within 0.6%)
  const findColIdx = useCallback(
    (k) => {
      if (!model || !k) return -1;
      let bestIdx = -1;
      let bestDist = Infinity;
      model.strikes.forEach((s, idx) => {
        const d = Math.abs(s - k);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = idx;
        }
      });
      return bestIdx >= 0 && bestDist / Math.max(k, 1) <= 0.015 ? bestIdx : -1;
    },
    [model]
  );

  const spCol = findColIdx(putQty > 0 ? shortPutStrike : null);
  const lpCol = findColIdx(putQty > 0 ? longPutStrike : null);
  const scCol = findColIdx(callQty > 0 ? shortCallStrike : null);
  const lcCol = findColIdx(callQty > 0 ? longCallStrike : null);
  const sma50Col = findColIdx(sma50);

  // Evaluate hovered/dragged selection OR resting campaign summary
  const activeSelection = useMemo(() => {
    if (!model || !focusRow) return null;
    if (dragState) {
      return evaluateSurfaceSelection(focusRow, model.strikes, {
        spot,
        colA: dragState.startCol,
        colB: dragState.endCol,
      });
    }
    if (hoverCell && payoffView === "auto") {
      return evaluateSurfaceSelection(focusRow, model.strikes, {
        spot,
        colA: hoverCell.colIdx,
      });
    }
    return evaluateCampaignOnStrikes(focusRow, model.strikes, {
      spot,
      entryPx,
      shares,
      putQty,
      callQty,
      shortPutStrike,
      longPutStrike,
      shortCallStrike,
      longCallStrike,
    });
  }, [
    model,
    focusRow,
    dragState,
    hoverCell,
    payoffView,
    spot,
    entryPx,
    shares,
    putQty,
    callQty,
    shortPutStrike,
    longPutStrike,
    shortCallStrike,
    longCallStrike,
  ]);

  // Skew Smile equalizer bars for the focus row
  const smileBars = useMemo(() => {
    if (!focusRow) return [];
    const vals = focusRow.cells.map((c) => c.iv);
    return quantizeEqualizer(vals, { maxBars: 6, signed: false });
  }, [focusRow]);

  // Payoff equalizer bars for the active selection / campaign
  const payoffBars = useMemo(() => {
    if (!activeSelection?.payoffs) return [];
    return quantizeEqualizer(activeSelection.payoffs, { maxBars: 5, signed: true });
  }, [activeSelection]);

  // Right-side big calm readout next to the IV smile equalizer
  const bigReadout = useMemo(() => {
    if (!focusRow) return { main: "—", sub: "implied", tone: text };
    const colIdx = dragState?.endCol ?? hoverCell?.colIdx ?? model?.atmCol ?? 0;
    const cell = focusRow.cells?.[colIdx];
    if (mode === "rich") {
      const diff = cell?.metricVal;
      if (diff == null) return { main: `${focusRow.atmIvPct}%`, sub: "implied", tone: text };
      return {
        main: `${diff >= 0 ? "+" : ""}${diff.toFixed(1)}`,
        sub: model?.hv20Pct != null ? `pts vs ${model.hv20Pct}% HV` : "pts vs ATM",
        tone: diff >= 2 ? amber : diff <= -2 ? "#60a5fa" : text,
      };
    }
    if (mode === "skew") {
      const diff = cell?.metricVal;
      if (diff == null) return { main: "0.0", sub: "pts skew", tone: text };
      return {
        main: `${diff >= 0 ? "+" : ""}${diff.toFixed(1)}`,
        sub: "pts vs ATM",
        tone: diff >= 1.5 ? amber : diff <= -1.5 ? "#60a5fa" : text,
      };
    }
    const ivDisp = cell?.ivPct ?? focusRow.atmIvPct;
    return {
      main: ivDisp != null ? `${ivDisp.toFixed(1)}%` : "—",
      sub: "implied",
      tone: text,
    };
  }, [focusRow, dragState, hoverCell, model, mode, text, amber]);

  // Choose sparse clean tick labels along the strike axis (~6 evenly spaced labels)
  const axisTicks = useMemo(() => {
    if (!model) return new Set();
    const n = model.strikes.length;
    const set = new Set();
    const step = Math.max(2, Math.round(n / 6));
    for (let i = 1; i < n - 1; i += step) set.add(i);
    return set;
  }, [model]);

  if (loading && !model) {
    return (
      <div
        style={{
          background: bgSurface,
          border: `1px solid ${border}`,
          borderRadius: 14,
          padding: "28px 18px",
          textAlign: "center",
          fontFamily: MONO,
          fontSize: 11.5,
          color: textMuted,
        }}
      >
        Loading multi-expiration volatility surface for {ticker}…
      </div>
    );
  }

  if (!model) return null;

  const nCols = model.strikes.length;
  const activeColIdx = dragState?.endCol ?? hoverCell?.colIdx ?? null;
  const dragLo = dragState ? Math.min(dragState.startCol, dragState.endCol) : -1;
  const dragHi = dragState ? Math.max(dragState.startCol, dragState.endCol) : -1;

  return (
    <div
      style={{
        background: bgSurface,
        border: `1px solid ${border}`,
        borderRadius: 14,
        padding: "16px 18px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 12,
        userSelect: "none",
        boxShadow: "0 10px 30px rgba(2, 6, 23, 0.45)",
      }}
    >
      {/* 1. Calm Top Bar: Ticker + Spot + Mode Pill Switch */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 10,
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 14,
              fontWeight: 800,
              color: text,
              letterSpacing: "-0.01em",
            }}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                background: green,
                boxShadow: `0 0 8px ${green}`,
              }}
            />
            {ticker}
          </span>
          <span style={{ fontFamily: MONO, fontSize: 13.5, fontWeight: 700, color: textDim }}>
            {spot != null ? spot.toFixed(2) : "—"}
          </span>
          {changePct != null && (
            <span
              style={{
                fontFamily: MONO,
                fontSize: 12,
                fontWeight: 700,
                color: changePct >= 0 ? green : red,
              }}
            >
              {changePct >= 0 ? "+" : ""}
              {changePct.toFixed(2)}%
            </span>
          )}
          <span style={{ fontFamily: MONO, fontSize: 10, color: textMuted, marginLeft: 4 }}>
            Click a strike to snap · Drag across puts to set spread
          </span>
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            title="Toggle 30-second plain-English reading guide"
            style={{
              background: showGuide ? "rgba(59,130,246,0.18)" : "transparent",
              border: `1px solid ${showGuide ? "rgba(59,130,246,0.5)" : border}`,
              color: showGuide ? "#93c5fd" : textMuted,
              borderRadius: 999,
              padding: "3.5px 9px",
              fontSize: 10.5,
              fontFamily: MONO,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            {showGuide ? "✕ Hide Guide" : "? How to read"}
          </button>

          {/* Payoff Equalizer Lock Toggle */}
          <button
            type="button"
            onClick={() => setPayoffView((v) => (v === "auto" ? "campaign" : "auto"))}
            title="Auto previews hovered leg/spread payoff; Lock Campaign keeps full Shares + Put Spread + Call payoff visible"
            style={{
              background: payoffView === "campaign" ? "rgba(45,212,191,0.14)" : "transparent",
              border: `1px solid ${payoffView === "campaign" ? "rgba(45,212,191,0.45)" : border}`,
              color: payoffView === "campaign" ? teal : textMuted,
              borderRadius: 999,
              padding: "3.5px 10px",
              fontSize: 10.5,
              fontFamily: MONO,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            {payoffView === "campaign" ? "🛡️ Campaign Locked" : "Hover Preview"}
          </button>

          {/* 3-Way Surface Mode Switch (Today | Rich or cheap | Skew) */}
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              background: "rgba(15, 23, 42, 0.9)",
              border: `1px solid ${border}`,
              borderRadius: 999,
              padding: 2,
              gap: 2,
            }}
          >
            {[
              { id: "today", label: "Today" },
              { id: "rich", label: "Rich or cheap" },
              { id: "skew", label: "Skew" },
            ].map((m) => {
              const active = mode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMode(m.id)}
                  style={{
                    background: active ? "rgba(59, 130, 246, 0.22)" : "transparent",
                    color: active ? "#93c5fd" : textMuted,
                    border: "none",
                    borderRadius: 999,
                    padding: "4px 11px",
                    fontSize: 11,
                    fontWeight: active ? 700 : 500,
                    cursor: "pointer",
                    transition: "all 120ms ease",
                  }}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 1B. Plain-English Dynamic Color & Marker Legend */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "4px 12px",
          padding: "5px 10px",
          borderRadius: 8,
          background: "rgba(15, 23, 42, 0.65)",
          border: `1px solid ${border}`,
          fontFamily: MONO,
          fontSize: 10,
          color: textDim,
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {mode === "rich" ? (
            <>
              <span>
                <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: amber, marginRight: 5, verticalAlign: "middle" }} />
                <strong style={{ color: amber }}>Amber = Rich</strong> (IV &gt; stock&apos;s real move → best to <strong>SELL</strong>)
              </span>
              <span>
                <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: blue, marginRight: 5, verticalAlign: "middle" }} />
                <strong style={{ color: "#60a5fa" }}>Blue = Cheap</strong> (best to <strong>BUY</strong> put wing)
              </span>
            </>
          ) : mode === "skew" ? (
            <>
              <span>
                <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: amber, marginRight: 5, verticalAlign: "middle" }} />
                <strong style={{ color: amber }}>Amber = Extra Skew</strong> (pays extra fear premium vs ATM)
              </span>
              <span>
                <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: blue, marginRight: 5, verticalAlign: "middle" }} />
                <strong style={{ color: "#60a5fa" }}>Blue = Flat / Discount</strong> vs ATM
              </span>
            </>
          ) : (
            <span>
              <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: "#1e3a5f", marginRight: 4, verticalAlign: "middle" }} />
              Dim = Low IV ·{" "}
              <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: "#60a5fa", marginRight: 4, verticalAlign: "middle" }} />
              <strong style={{ color: "#93c5fd" }}>Bright = High IV</strong> (bigger option premium)
            </span>
          )}
        </div>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 9.5, color: textMuted }}>
          <span>
            <strong style={{ color: teal }}>+ / −</strong> Active Put Spread
          </span>
          <span>
            <strong style={{ color: amber }}>−</strong> Short Call
          </span>
          <span>
            <strong style={{ color: amber }}>ER</strong> Post-Earnings Row
          </span>
        </div>
      </div>

      {showGuide && (
        <div
          style={{
            padding: "9px 12px",
            borderRadius: 8,
            background: "rgba(30, 58, 138, 0.16)",
            border: "1px solid rgba(96, 165, 250, 0.30)",
            fontSize: 11,
            color: textDim,
            lineHeight: 1.5,
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            gap: 10,
          }}
        >
          <div>
            <strong style={{ color: text }}>1. Rows = Dates · Columns = Strikes</strong>
            <div style={{ color: textMuted, fontSize: 10.5 }}>
              Left side is <strong>Puts</strong> (below stock price), right side is <strong>Calls</strong> (above stock). Click any date on the left to switch expiration.
            </div>
          </div>
          <div>
            <strong style={{ color: text }}>2. Find Amber to Sell, Blue to Buy</strong>
            <div style={{ color: textMuted, fontSize: 10.5 }}>
              In <strong>Rich or cheap</strong> mode, sell your short put/call in <strong style={{ color: amber }}>amber</strong> squares and buy your protective wing further left. Right bars show avg IV per expiry (watch for the <strong style={{ color: amber }}>ER</strong> jump).
            </div>
          </div>
          <div>
            <strong style={{ color: text }}>3. Click or Drag to Set Strikes</strong>
            <div style={{ color: textMuted, fontSize: 10.5 }}>
              <strong>Click</strong> a square to snap your short put or short call. <strong>Drag</strong> across 2 put squares to snap both your <strong style={{ color: teal }}>+ Wing</strong> and <strong style={{ color: teal }}>− Short Put</strong> at once!
            </div>
          </div>
        </div>
      )}

      {/* 2. Column Zone Header (Expiry | ◀ PUTS · SPOT · CALLS ▶ | Avg IV) */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "62px 1fr 82px",
          gap: "0 12px",
          alignItems: "center",
          fontFamily: MONO,
          fontSize: 9,
          fontWeight: 700,
          color: textMuted,
          textTransform: "uppercase",
          letterSpacing: "0.04em",
          marginBottom: -6,
        }}
      >
        <div style={{ textAlign: "right", paddingRight: 4 }}>Expiry</div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
          <span style={{ color: teal }}>◀ Puts (below ${spot != null ? spot.toFixed(0) : "—"})</span>
          <span style={{ color: textDim }}>Spot ${spot != null ? spot.toFixed(2) : "—"}</span>
          <span style={{ color: amber }}>Calls (above ${spot != null ? spot.toFixed(0) : "—"}) ▶</span>
        </div>
        <div style={{ textAlign: "right" }}>Avg IV</div>
      </div>

      {/* 2B. Volatility Surface Matrix (Expirations × Strikes) + Right Term Structure Bars */}
      <div
        onMouseLeave={() => {
          setHoverCell(null);
          onHoverStrike?.({ strike: null, side: null });
        }}
        style={{
          display: "grid",
          gridTemplateColumns: "62px 1fr 82px",
          gap: "4px 12px",
          alignItems: "center",
        }}
      >
        {model.rows.map((row, rowIdx) => {
          const isFocusRow = rowIdx === focusRowIdx;
          const isActiveExp = rowIdx === model.activeRowIdx;
          const hasPutBracket = isActiveExp && lpCol >= 0 && spCol >= 0 && lpCol < spCol;
          const hasCallBracket = isActiveExp && scCol >= 0 && lcCol >= 0 && scCol < lcCol;
          const hasDragBracket = dragState && dragState.rowIdx === rowIdx && dragLo !== dragHi;

          return (
            <div
              key={row.unix || row.date}
              style={{
                display: "contents",
              }}
            >
              {/* Left Y-axis: Expiration Date Pill */}
              <button
                type="button"
                onClick={() => onSelectExp?.(row.unix)}
                title={`${row.date} (${row.dte} DTE)${row.isMonthly ? " · Monthly OPEX" : ""}${row.erCrossed ? " · After Earnings" : " · ER-Safe"}`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "flex-end",
                  gap: 4,
                  background: isFocusRow ? blue : isActiveExp ? "rgba(59,130,246,0.22)" : "transparent",
                  color: isFocusRow ? "#ffffff" : isActiveExp ? "#93c5fd" : textMuted,
                  border: "none",
                  borderRadius: 5,
                  padding: "2px 6px",
                  fontFamily: MONO,
                  fontSize: 10,
                  fontWeight: isFocusRow || isActiveExp ? 800 : 500,
                  cursor: "pointer",
                  height: 19,
                  lineHeight: 1,
                  transition: "all 100ms ease",
                }}
              >
                {row.isFirstPostEr && (
                  <span
                    title="Earnings falls before this expiration"
                    style={{
                      width: 5,
                      height: 5,
                      borderRadius: "50%",
                      background: amber,
                      flexShrink: 0,
                    }}
                  />
                )}
                <span>{fmtExpLabel(row.date)}</span>
              </button>

              {/* Center Row of Rounded IV Cells */}
              <div
                style={{
                  position: "relative",
                  display: "grid",
                  gridTemplateColumns: `repeat(${nCols}, minmax(0, 1fr))`,
                  gap: 3,
                  height: 19,
                  alignItems: "center",
                }}
              >
                {row.cells.map((cell, colIdx) => {
                  const isAtmCol = colIdx === model.atmCol;
                  const isHovered = hoverCell?.rowIdx === rowIdx && hoverCell?.colIdx === colIdx;
                  const isSameColAsHover = activeColIdx === colIdx;
                  const inDrag = hasDragBracket && colIdx >= dragLo && colIdx <= dragHi;

                  // Active campaign markers on the selected expiration row
                  const isLp = isActiveExp && colIdx === lpCol;
                  const isSp = isActiveExp && colIdx === spCol;
                  const isSc = isActiveExp && colIdx === scCol;
                  const isLc = isActiveExp && colIdx === lcCol;
                  const inPutSpan = hasPutBracket && colIdx >= lpCol && colIdx <= spCol;
                  const inCallSpan = hasCallBracket && colIdx >= scCol && colIdx <= lcCol;

                  let glyph = "";
                  let glyphColor = "#ffffff";
                  if (inDrag) {
                    if (colIdx === dragLo) glyph = "+";
                    else if (colIdx === dragHi) glyph = "−";
                  } else if (isLp) {
                    glyph = "+";
                    glyphColor = "#042f2e";
                  } else if (isSp) {
                    glyph = "−";
                    glyphColor = "#042f2e";
                  } else if (isSc) {
                    glyph = "−";
                    glyphColor = "#451a03";
                  } else if (isLc) {
                    glyph = "+";
                    glyphColor = "#082f49";
                  }

                  const cellBg = inDrag
                    ? blue
                    : isLp || isSp
                      ? teal
                      : isSc
                        ? amber
                        : isLc
                          ? "#38bdf8"
                          : cell.fill;

                  const cellOpacity =
                    isFocusRow || isHovered || inDrag || isLp || isSp || isSc || isLc
                      ? 1
                      : isSameColAsHover
                        ? 0.85
                        : isAtmCol
                          ? 0.72
                          : 0.44;

                  const ring = isHovered
                    ? "0 0 0 1.5px #f8fafc"
                    : inDrag
                      ? "0 0 0 1px #93c5fd"
                      : inPutSpan
                        ? `0 0 0 1px rgba(45,212,191,0.55)`
                        : inCallSpan
                          ? `0 0 0 1px rgba(245,158,11,0.55)`
                          : "none";

                  return (
                    <div
                      key={cell.k}
                      onMouseDown={(e) => {
                        if (e.button !== 0) return;
                        setDragState({ rowIdx, startCol: colIdx, endCol: colIdx });
                      }}
                      onMouseEnter={() => {
                        setHoverCell({ rowIdx, colIdx });
                        onHoverStrike?.({
                          strike: cell.k,
                          side: cell.k < spot ? "put" : "call",
                        });
                        if (dragState && dragState.rowIdx === rowIdx) {
                          setDragState((prev) => (prev ? { ...prev, endCol: colIdx } : null));
                        }
                      }}
                      style={{
                        height: 17,
                        borderRadius: 4,
                        background: cellBg,
                        opacity: cellOpacity,
                        boxShadow: ring,
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontFamily: MONO,
                        fontSize: 11,
                        fontWeight: 900,
                        color: glyphColor,
                        transition: "opacity 90ms ease, transform 90ms ease, box-shadow 90ms ease",
                        transform: isHovered ? "scale(1.12)" : "scale(1)",
                        zIndex: isHovered ? 3 : inDrag || isLp || isSp || isSc || isLc ? 2 : 1,
                      }}
                    >
                      {glyph}
                    </div>
                  );
                })}
              </div>

              {/* Right Strip: Term Structure Horizontal Bar + Focus % */}
              <div
                title={`${fmtExpLabel(row.date)} ATM IV: ${row.atmIvPct.toFixed(1)}%${row.erCrossed ? " (includes Earnings)" : " (ER-Safe)"}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 4,
                  height: 17,
                  paddingLeft: 2,
                }}
              >
                <div style={{ flex: 1, display: "flex", alignItems: "center", height: 13 }}>
                  <div
                    style={{
                      width: `${row.termWidthPct}%`,
                      height: 12,
                      borderRadius: "3px 2px 2px 3px",
                      background: isFocusRow
                        ? "rgba(59, 130, 246, 0.72)"
                        : row.erCrossed
                          ? "rgba(245, 158, 11, 0.30)"
                          : "rgba(96, 165, 250, 0.24)",
                      borderRight: `2px solid ${
                        isFocusRow ? "#93c5fd" : row.erCrossed ? amber : "rgba(147,197,253,0.45)"
                      }`,
                      transition: "all 120ms ease",
                    }}
                  />
                </div>
                <span
                  style={{
                    fontFamily: MONO,
                    fontSize: 8.5,
                    fontWeight: isFocusRow || row.isFirstPostEr ? 800 : 500,
                    color: row.isFirstPostEr ? amber : isFocusRow ? "#93c5fd" : textMuted,
                    minWidth: 26,
                    textAlign: "right",
                  }}
                >
                  {row.isFirstPostEr ? "ER" : `${Math.round(row.atmIvPct)}%`}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* 3. Aligned Skew Smile Equalizer + Big Calm Implied Readout */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "62px 1fr 82px",
          gap: "0 12px",
          alignItems: "end",
          paddingTop: 4,
        }}
      >
        <div style={{ textAlign: "right", fontFamily: MONO, fontSize: 9, color: textMuted, paddingBottom: 2 }}>
          IV Skew
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${nCols}, minmax(0, 1fr))`,
            gap: 3,
            alignItems: "end",
            height: 36,
          }}
        >
          {smileBars.map((b, idx) => {
            const isHighlighted =
              idx === activeColIdx ||
              (dragState && idx >= dragLo && idx <= dragHi) ||
              (!hoverCell && !dragState && (idx === spCol || idx === lpCol || idx === scCol));
            return (
              <div
                key={model.strikes[idx]}
                style={{
                  display: "flex",
                  flexDirection: "column-reverse",
                  gap: 2,
                  alignItems: "stretch",
                }}
              >
                {Array.from({ length: b.bars }).map((_, segIdx) => {
                  const isTop = segIdx === b.bars - 1;
                  return (
                    <div
                      key={segIdx}
                      style={{
                        height: 3,
                        borderRadius: 1.5,
                        background: isHighlighted
                          ? isTop
                            ? "#93c5fd"
                            : "rgba(59, 130, 246, 0.72)"
                          : isTop
                            ? "rgba(96, 165, 250, 0.72)"
                            : "rgba(59, 130, 246, 0.24)",
                        transition: "background 100ms ease",
                      }}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>

        {/* Big Right-Side Readout (e.g. 41.3% implied) */}
        <div style={{ textAlign: "right", lineHeight: 1.1 }}>
          <div style={{ fontFamily: MONO, fontSize: 16, fontWeight: 800, color: bigReadout.tone, letterSpacing: "-0.02em" }}>
            {bigReadout.main}
          </div>
          <div style={{ fontSize: 9.5, color: textMuted, marginTop: 2 }}>{bigReadout.sub}</div>
        </div>
      </div>

      {/* 4. Aligned Strike X-Axis (with Active Pill, Spot & 50d Marker) */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "62px 1fr 82px",
          gap: "0 12px",
          alignItems: "center",
        }}
      >
        <div style={{ textAlign: "right", fontFamily: MONO, fontSize: 9, color: textMuted }}>
          Strikes
        </div>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${nCols}, minmax(0, 1fr))`,
            gap: 3,
            alignItems: "center",
          }}
        >
          {model.strikes.map((k, idx) => {
            const isHoverK = idx === activeColIdx;
            const isSpotCol = idx === model.atmCol;
            const isCampaignK = idx === spCol || idx === lpCol || idx === scCol;
            const showTick = isHoverK || isSpotCol || isCampaignK || axisTicks.has(idx);
            const isSma50 = idx === sma50Col;

            return (
              <div
                key={k}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  minHeight: 18,
                }}
              >
                {showTick ? (
                  <span
                    style={{
                      fontFamily: MONO,
                      fontSize: isHoverK ? 10 : 9.5,
                      fontWeight: isHoverK || isSpotCol || isCampaignK ? 800 : 500,
                      color: isHoverK
                        ? "#ffffff"
                        : isSpotCol
                          ? text
                          : idx === spCol || idx === lpCol
                            ? teal
                            : idx === scCol
                              ? amber
                              : textMuted,
                      background: isHoverK ? blue : "transparent",
                      borderRadius: 4,
                      padding: isHoverK ? "1px 5px" : "0",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {isSpotCol && !isHoverK ? spot.toFixed(0) : fmtStrikeAxis(k)}
                  </span>
                ) : null}
                {isSma50 && (
                  <span
                    title={`50d SMA ($${sma50.toFixed(2)})`}
                    style={{
                      fontFamily: MONO,
                      fontSize: 7.5,
                      fontWeight: 800,
                      color: "#38bdf8",
                      lineHeight: 1,
                      marginTop: 1,
                    }}
                  >
                    50d
                  </span>
                )}
              </div>
            );
          })}
        </div>
        <div style={{ textAlign: "right", fontFamily: MONO, fontSize: 9, color: textMuted }}>
          {model.hv20Pct != null ? `HV20 ${model.hv20Pct}%` : ""}
        </div>
      </div>

      {/* 5. Aligned Segmented Payoff Equalizer (Green above zero / Crimson below) */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "62px 1fr 82px",
          gap: "0 12px",
          alignItems: "center",
        }}
      >
        <div style={{ textAlign: "right", fontFamily: MONO, fontSize: 9, color: textMuted }}>
          {activeSelection?.kind === "campaign" ? "Campaign" : "Leg P&L"}
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${nCols}, minmax(0, 1fr))`,
            gap: 3,
            alignItems: "center",
            height: 46,
            position: "relative",
          }}
        >
          {/* Subtle zero baseline */}
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: "50%",
              height: 1,
              background: "rgba(148,163,184,0.16)",
              pointerEvents: "none",
            }}
          />
          {payoffBars.map((pb, idx) => (
            <div
              key={model.strikes[idx]}
              style={{
                display: "flex",
                flexDirection: "column",
                height: "100%",
                justifyContent: "center",
              }}
            >
              {/* Positive half (stacks upward from center) */}
              <div
                style={{
                  height: "50%",
                  display: "flex",
                  flexDirection: "column-reverse",
                  gap: 2,
                  paddingBottom: 2,
                }}
              >
                {pb.sign > 0 &&
                  Array.from({ length: pb.bars }).map((_, segIdx) => (
                    <div
                      key={segIdx}
                      style={{
                        height: 3,
                        borderRadius: 1.5,
                        background:
                          segIdx === pb.bars - 1
                            ? green
                            : "rgba(52, 211, 153, 0.42)",
                      }}
                    />
                  ))}
              </div>

              {/* Negative half (stacks downward from center) */}
              <div
                style={{
                  height: "50%",
                  display: "flex",
                  flexDirection: "column",
                  gap: 2,
                  paddingTop: 2,
                }}
              >
                {pb.sign < 0 &&
                  Array.from({ length: pb.bars }).map((_, segIdx) => (
                    <div
                      key={segIdx}
                      style={{
                        height: 3,
                        borderRadius: 1.5,
                        background:
                          segIdx === pb.bars - 1
                            ? red
                            : "rgba(244, 63, 94, 0.42)",
                      }}
                    />
                  ))}
              </div>
            </div>
          ))}
        </div>

        <div style={{ textAlign: "right", fontSize: 10, color: textMuted }}>Payoff</div>
      </div>

      {/* 6. Calm 5-Column Footer Metrics Bar (Expiry/Contract · Price/Credit · Delta · Theta · Vega) */}
      {activeSelection && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(180px, 1.8fr) repeat(4, minmax(70px, 1fr))",
            gap: 10,
            paddingTop: 10,
            borderTop: `1px solid ${border}`,
            alignItems: "center",
          }}
        >
          <div>
            <div style={{ fontSize: 10.5, color: textMuted }}>
              {fmtExpLabel(activeSelection.expDate)}, {activeSelection.dte} days
            </div>
            <div style={{ fontFamily: MONO, fontSize: 13, fontWeight: 800, color: text, marginTop: 2 }}>
              {activeSelection.title}
            </div>
          </div>

          <div>
            <div style={{ fontSize: 10.5, color: textMuted }}>{activeSelection.priceLabel}</div>
            <div
              style={{
                fontFamily: MONO,
                fontSize: 13,
                fontWeight: 800,
                color:
                  activeSelection.kind === "campaign" || activeSelection.isCreditSpread
                    ? green
                    : text,
                marginTop: 2,
              }}
            >
              {activeSelection.priceFormatted}
            </div>
          </div>

          <div>
            <div style={{ fontSize: 10.5, color: textMuted }}>
              Delta{" "}
              <span style={{ fontSize: 9, opacity: 0.75 }}>
                {activeSelection.kind === "single"
                  ? `(~${Math.round(Math.abs(activeSelection.delta) * 100)}% ITM)`
                  : activeSelection.kind === "campaign"
                    ? "(share eq.)"
                    : ""}
              </span>
            </div>
            <div style={{ fontFamily: MONO, fontSize: 13, fontWeight: 800, color: text, marginTop: 2 }}>
              {fmtSigned(activeSelection.delta, 2)}
            </div>
          </div>

          <div>
            <div style={{ fontSize: 10.5, color: textMuted }}>
              {activeSelection.kind === "campaign" ? "Theta / day" : "Theta (decay/d)"}
            </div>
            <div
              style={{
                fontFamily: MONO,
                fontSize: 13,
                fontWeight: 800,
                color:
                  activeSelection.kind === "campaign"
                    ? (activeSelection.thetaUsd ?? 0) >= 0
                      ? green
                      : red
                    : text,
                marginTop: 2,
              }}
            >
              {activeSelection.kind === "campaign"
                ? `${(activeSelection.thetaUsd ?? 0) >= 0 ? "+" : "−"}$${Math.abs(Math.round(activeSelection.thetaUsd ?? 0))}`
                : fmtSigned(activeSelection.theta, 2)}
            </div>
          </div>

          <div>
            <div style={{ fontSize: 10.5, color: textMuted }}>
              {activeSelection.kind === "campaign" ? "Vega / 1% IV" : "Vega (1% IV)"}
            </div>
            <div style={{ fontFamily: MONO, fontSize: 13, fontWeight: 800, color: text, marginTop: 2 }}>
              {activeSelection.kind === "campaign"
                ? `${(activeSelection.vegaUsd ?? 0) >= 0 ? "+" : "−"}$${Math.abs(Math.round(activeSelection.vegaUsd ?? 0))}`
                : fmtSigned(activeSelection.vega, 2)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default CalmOptionsSurface;
