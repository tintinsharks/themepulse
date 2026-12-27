// IronmanSec-inspired Liquid-Leader EMA Stack Breadth Chart:
// Pure presentational SVG multi-line breadth chart comparing Leading (10>20>50),
// Mediocre, and Lagging (50>20>10) liquid leaders against QQQ price history.

import { useMemo, useState } from "react";
import { MONO } from "./core.jsx";

const SERIES_META = [
  {
    key: "leading",
    field: "leadingPct",
    countField: "leadingCount",
    label: "Leading",
    color: "#4ade80",
    strokeWidth: 2,
    opacity: 1,
    dash: null,
    tip: "Leading EMA Stack (EMA10 > EMA20 > EMA50)",
  },
  {
    key: "mediocre",
    field: "mediocrePct",
    countField: "mediocreCount",
    label: "Mediocre",
    color: "#94a3b8",
    strokeWidth: 1.5,
    opacity: 0.8,
    dash: null,
    tip: "Mediocre / Transitional EMA Stack (mixed 10/20/50 alignment)",
  },
  {
    key: "lagging",
    field: "laggingPct",
    countField: "laggingCount",
    label: "Lagging",
    color: "#f87171",
    strokeWidth: 1.75,
    opacity: 1,
    dash: null,
    tip: "Lagging EMA Stack (EMA50 > EMA20 > EMA10)",
  },
  {
    key: "qqq",
    field: "qqqClose",
    countField: null,
    label: "QQQ",
    color: "#38bdf8",
    strokeWidth: 1.6,
    opacity: 0.95,
    dash: "4 3",
    tip: "QQQ closing price (right axis)",
  },
];

const LOOKBACK_OPTIONS = [60, 120, 250];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const VB_W = 860;
const VB_H = 190;
const PAD_L = 38;
const PAD_R = 54;
const PAD_T = 14;
const PAD_B = 24;
const PLOT_W = VB_W - PAD_L - PAD_R;
const PLOT_H = VB_H - PAD_T - PAD_B;

function isNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function fmtPct(v, digits = 0) {
  return isNum(v) ? `${v.toFixed(digits)}%` : "—";
}

function fmtPrice(v, digits = 2) {
  return isNum(v) ? `$${v.toFixed(digits)}` : "—";
}

function fmtAxisDate(dateStr, multiYear) {
  if (!dateStr || typeof dateStr !== "string") return "";
  const parts = dateStr.slice(0, 10).split("-");
  if (parts.length !== 3) return dateStr;
  const year = parts[0];
  const monthIdx = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const mon = MONTHS[monthIdx];
  if (!mon || !Number.isFinite(day)) return dateStr;
  return multiYear ? `${mon} '${year.slice(2)}` : `${mon} ${day}`;
}

function buildLinePath(points, getX, getY) {
  let d = "";
  let drawing = false;
  for (let i = 0; i < points.length; i++) {
    const y = getY(points[i], i);
    if (!isNum(y)) {
      drawing = false;
      continue;
    }
    const x = getX(i);
    d += `${drawing ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
    drawing = true;
  }
  return d;
}

function buildAreaPath(points, getX, getY, baseY) {
  let d = "";
  let segStart = null;
  let lastX = null;
  for (let i = 0; i < points.length; i++) {
    const y = getY(points[i], i);
    const x = getX(i);
    if (!isNum(y)) {
      if (segStart != null && lastX != null) {
        d += `L${lastX.toFixed(1)},${baseY.toFixed(1)}L${segStart.toFixed(1)},${baseY.toFixed(1)}Z`;
      }
      segStart = null;
      lastX = null;
      continue;
    }
    if (segStart == null) {
      segStart = x;
      d += `M${x.toFixed(1)},${y.toFixed(1)}`;
    } else {
      d += `L${x.toFixed(1)},${y.toFixed(1)}`;
    }
    lastX = x;
  }
  if (segStart != null && lastX != null) {
    d += `L${lastX.toFixed(1)},${baseY.toFixed(1)}L${segStart.toFixed(1)},${baseY.toFixed(1)}Z`;
  }
  return d;
}

function SnapshotPill({ label, value, color, title }) {
  return (
    <span
      title={title}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: "1.5px 6px",
        borderRadius: 4,
        fontSize: 10,
        fontFamily: MONO,
        fontWeight: 700,
        color,
        background: `${color}1a`,
        border: `1px solid ${color}4d`,
        whiteSpace: "nowrap",
        lineHeight: "14px",
      }}
    >
      <span style={{ opacity: 0.85, fontWeight: 600 }}>{label}</span>
      <span>{value}</span>
    </span>
  );
}

export function EmaTrendBreadthChart({
  A = {},
  series = [],
  latest = null,
  tickerCount = 0,
  loading = false,
  hydratedCount = null,
  totalCount = null,
  defaultExpanded = true,
}) {
  const [expanded, setExpanded] = useState(Boolean(defaultExpanded));
  const [lookback, setLookback] = useState(120);
  const [visible, setVisible] = useState({
    leading: true,
    mediocre: true,
    lagging: true,
    qqq: true,
  });
  const [hoverIdx, setHoverIdx] = useState(null);

  const safeSeries = useMemo(() => (Array.isArray(series) ? series : []), [series]);
  const sliced = useMemo(() => {
    if (safeSeries.length <= lookback) return safeSeries;
    return safeSeries.slice(safeSeries.length - lookback);
  }, [safeSeries, lookback]);

  const effectiveLatest = latest || (safeSeries.length > 0 ? safeSeries[safeSeries.length - 1] : null);

  const qqqStats = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < sliced.length; i++) {
      const v = sliced[i]?.qqqClose;
      if (isNum(v)) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      return { hasQqq: false, min: 0, max: 1, mid: 0.5 };
    }
    const span = max - min;
    const pad = span > 0 ? span * 0.08 : Math.max(1, max * 0.02);
    const lo = Math.max(0, min - pad);
    const hi = max + pad;
    return { hasQqq: true, min: lo, max: hi, mid: (lo + hi) / 2, rawMin: min, rawMax: max };
  }, [sliced]);

  const multiYear = useMemo(() => {
    if (sliced.length < 2) return false;
    const y0 = String(sliced[0]?.date || "").slice(0, 4);
    const y1 = String(sliced[sliced.length - 1]?.date || "").slice(0, 4);
    return Boolean(y0 && y1 && y0 !== y1);
  }, [sliced]);

  const xTicks = useMemo(() => {
    const n = sliced.length;
    if (n < 2) return [];
    const target = Math.min(6, n);
    const idxs = new Set();
    for (let i = 0; i < target; i++) {
      const idx = Math.round((i * (n - 1)) / (target - 1));
      idxs.add(idx);
    }
    return Array.from(idxs).sort((a, b) => a - b);
  }, [sliced]);

  const getX = (i) => {
    if (sliced.length <= 1) return PAD_L;
    return PAD_L + (i / (sliced.length - 1)) * PLOT_W;
  };

  const getPctY = (pct) => {
    if (!isNum(pct)) return null;
    const clamped = Math.max(0, Math.min(100, pct));
    return PAD_T + (1 - clamped / 100) * PLOT_H;
  };

  const getQqqY = (px) => {
    if (!qqqStats.hasQqq || !isNum(px)) return null;
    const denom = qqqStats.max - qqqStats.min || 1;
    const frac = (px - qqqStats.min) / denom;
    return PAD_T + (1 - Math.max(0, Math.min(1, frac))) * PLOT_H;
  };

  const paths = useMemo(() => {
    if (sliced.length < 2) return {};
    const n = sliced.length;
    const xAt = (i) => PAD_L + (i / (n - 1)) * PLOT_W;
    const pctY = (pct) => {
      if (!isNum(pct)) return null;
      return PAD_T + (1 - Math.max(0, Math.min(100, pct)) / 100) * PLOT_H;
    };
    const qqqY = (px) => {
      if (!qqqStats.hasQqq || !isNum(px)) return null;
      const denom = qqqStats.max - qqqStats.min || 1;
      const frac = (px - qqqStats.min) / denom;
      return PAD_T + (1 - Math.max(0, Math.min(1, frac))) * PLOT_H;
    };
    return {
      leading: buildLinePath(sliced, xAt, (pt) => pctY(pt?.leadingPct)),
      leadingArea: buildAreaPath(sliced, xAt, (pt) => pctY(pt?.leadingPct), PAD_T + PLOT_H),
      mediocre: buildLinePath(sliced, xAt, (pt) => pctY(pt?.mediocrePct)),
      lagging: buildLinePath(sliced, xAt, (pt) => pctY(pt?.laggingPct)),
      qqq: buildLinePath(sliced, xAt, (pt) => qqqY(pt?.qqqClose)),
    };
  }, [sliced, qqqStats]);

  const toggleSeries = (key) => {
    setVisible((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleMouseMove = (e) => {
    if (sliced.length < 2) return;
    const svgEl = e.currentTarget;
    let svgX = null;
    if (typeof svgEl.createSVGPoint === "function" && typeof svgEl.getScreenCTM === "function") {
      const ctm = svgEl.getScreenCTM();
      if (ctm) {
        const pt = svgEl.createSVGPoint();
        pt.x = e.clientX;
        pt.y = e.clientY;
        svgX = pt.matrixTransform(ctm.inverse()).x;
      }
    }
    if (!isNum(svgX)) {
      const rect = svgEl.getBoundingClientRect();
      if (!rect.width) return;
      svgX = ((e.clientX - rect.left) / rect.width) * VB_W;
    }
    const clampedX = Math.max(PAD_L, Math.min(VB_W - PAD_R, svgX));
    const frac = (clampedX - PAD_L) / PLOT_W;
    const idx = Math.round(frac * (sliced.length - 1));
    setHoverIdx(Math.max(0, Math.min(sliced.length - 1, idx)));
  };

  const activeHoverIdx = hoverIdx != null && hoverIdx < sliced.length ? hoverIdx : null;
  const hoverPt = activeHoverIdx != null ? sliced[activeHoverIdx] : null;
  const hoverOnRight = activeHoverIdx != null && activeHoverIdx > sliced.length * 0.52;

  const bgCard = A.bgCard || "#0f172a";
  const bgHover = A.bgHover || "rgba(148,163,184,0.08)";
  const border = A.border || "rgba(148,163,184,0.22)";
  const text = A.text || "#f8fafc";
  const textDim = A.textDim || "#cbd5e1";
  const textMuted = A.textMuted || "#94a3b8";
  const cyan = A.cyan || "#38bdf8";

  const infoTooltip =
    "Liquid-Leader EMA Stack Breadth tracks daily alignment across hydrated leaders: " +
    "Leading (EMA10 > EMA20 > EMA50) vs Mediocre (mixed alignment) vs Lagging (EMA50 > EMA20 > EMA10), " +
    "overlaid against QQQ closing price (right axis).";

  const progressText =
    isNum(hydratedCount) && isNum(totalCount) && totalCount > 0
      ? `Hydrating EMA history… ${hydratedCount}/${totalCount}`
      : isNum(hydratedCount) && hydratedCount > 0
        ? `Hydrating EMA history… ${hydratedCount}`
        : "Hydrating EMA history…";

  const progressPct =
    isNum(hydratedCount) && isNum(totalCount) && totalCount > 0
      ? Math.max(4, Math.min(100, Math.round((hydratedCount / totalCount) * 100)))
      : null;

  return (
    <div
      style={{
        background: bgCard,
        border: `1px solid ${border}`,
        borderRadius: 10,
        padding: "9px 12px",
        marginBottom: 10,
      }}
    >
      {/* Header Bar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "6px 10px",
        }}
      >
        {/* Left: Title + Info + Snapshot Pills */}
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "5px 7px" }}>
          <span
            style={{
              fontSize: 12,
              fontWeight: 800,
              color: text,
              letterSpacing: "-0.01em",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
            }}
          >
            <span>📈 Liquid-Leader EMA Stack Breadth</span>
            <span
              title={infoTooltip}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 14,
                height: 14,
                borderRadius: "50%",
                fontSize: 9.5,
                fontFamily: MONO,
                color: textMuted,
                border: `1px solid ${border}`,
                cursor: "help",
              }}
            >
              i
            </span>
          </span>

          {tickerCount > 0 && (
            <span
              style={{
                fontSize: 10,
                fontFamily: MONO,
                color: textMuted,
                padding: "1px 5px",
                borderRadius: 4,
                background: bgHover,
                border: `1px solid ${border}`,
              }}
            >
              {tickerCount} leaders
            </span>
          )}

          {effectiveLatest && (
            <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
              <SnapshotPill
                label="Leading"
                value={fmtPct(effectiveLatest.leadingPct, 0)}
                color="#4ade80"
                title={`Leading (10>20>50): ${fmtPct(effectiveLatest.leadingPct, 1)}${
                  isNum(effectiveLatest.leadingCount) && isNum(effectiveLatest.total)
                    ? ` (${effectiveLatest.leadingCount}/${effectiveLatest.total})`
                    : ""
                }`}
              />
              <SnapshotPill
                label="Mediocre"
                value={fmtPct(effectiveLatest.mediocrePct, 0)}
                color="#94a3b8"
                title={`Mediocre (mixed): ${fmtPct(effectiveLatest.mediocrePct, 1)}${
                  isNum(effectiveLatest.mediocreCount) && isNum(effectiveLatest.total)
                    ? ` (${effectiveLatest.mediocreCount}/${effectiveLatest.total})`
                    : ""
                }`}
              />
              <SnapshotPill
                label="Lagging"
                value={fmtPct(effectiveLatest.laggingPct, 0)}
                color="#f87171"
                title={`Lagging (50>20>10): ${fmtPct(effectiveLatest.laggingPct, 1)}${
                  isNum(effectiveLatest.laggingCount) && isNum(effectiveLatest.total)
                    ? ` (${effectiveLatest.laggingCount}/${effectiveLatest.total})`
                    : ""
                }`}
              />
              {isNum(effectiveLatest.qqqClose) && (
                <SnapshotPill
                  label="QQQ"
                  value={fmtPrice(effectiveLatest.qqqClose, 2)}
                  color="#38bdf8"
                  title={`QQQ close on ${effectiveLatest.date || "latest"}: ${fmtPrice(effectiveLatest.qqqClose, 2)}`}
                />
              )}
            </div>
          )}

          {loading && (
            <span
              style={{
                fontSize: 10,
                fontFamily: MONO,
                fontWeight: 700,
                color: "#fbbf24",
                background: "#fbbf241a",
                border: "1px solid #fbbf2455",
                borderRadius: 4,
                padding: "1.5px 6px",
                whiteSpace: "nowrap",
              }}
            >
              ⏳ {progressText}
            </span>
          )}
        </div>

        {/* Right: Controls (Lookback, Series toggles, Collapse) */}
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          {expanded && (
            <>
              {/* Lookback Pills */}
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  background: bgHover,
                  border: `1px solid ${border}`,
                  borderRadius: 6,
                  padding: 1.5,
                  gap: 2,
                }}
              >
                {LOOKBACK_OPTIONS.map((days) => {
                  const active = lookback === days;
                  return (
                    <button
                      key={days}
                      type="button"
                      onClick={() => {
                        setLookback(days);
                        setHoverIdx(null);
                      }}
                      style={{
                        background: active ? `${cyan}24` : "transparent",
                        border: active ? `1px solid ${cyan}66` : "1px solid transparent",
                        color: active ? cyan : textMuted,
                        borderRadius: 4,
                        padding: "1.5px 6px",
                        fontSize: 10,
                        fontFamily: MONO,
                        fontWeight: active ? 800 : 600,
                        cursor: "pointer",
                        lineHeight: "14px",
                      }}
                    >
                      {days}D
                    </button>
                  );
                })}
              </div>

              {/* Interactive Series Toggle Pills */}
              <div style={{ display: "inline-flex", alignItems: "center", gap: 3, flexWrap: "wrap" }}>
                {SERIES_META.map((s) => {
                  const active = visible[s.key];
                  return (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => toggleSeries(s.key)}
                      title={`${active ? "Hide" : "Show"} ${s.tip}`}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        background: active ? `${s.color}1a` : "transparent",
                        border: `1px solid ${active ? `${s.color}66` : border}`,
                        color: active ? s.color : textMuted,
                        opacity: active ? 1 : 0.55,
                        borderRadius: 5,
                        padding: "1.5px 6px",
                        fontSize: 10,
                        fontFamily: MONO,
                        fontWeight: active ? 700 : 600,
                        cursor: "pointer",
                        lineHeight: "14px",
                      }}
                    >
                      <span
                        style={{
                          display: "inline-block",
                          width: 7,
                          height: 2,
                          borderRadius: 1,
                          background: s.color,
                          borderTop: s.dash ? `1.5px dashed ${s.color}` : "none",
                        }}
                      />
                      <span>{s.label}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {/* Collapse / Expand Toggle */}
          <button
            type="button"
            onClick={() => {
              setExpanded((v) => !v);
              setHoverIdx(null);
            }}
            style={{
              background: bgHover,
              border: `1px solid ${border}`,
              color: textDim,
              borderRadius: 6,
              padding: "2px 8px",
              fontSize: 10,
              fontFamily: MONO,
              fontWeight: 700,
              cursor: "pointer",
              whiteSpace: "nowrap",
              lineHeight: "15px",
            }}
          >
            {expanded ? "Hide Chart ▴" : "Show EMA Trend ▾"}
          </button>
        </div>
      </div>

      {/* Collapsible Chart Body */}
      {expanded && (
        <div style={{ marginTop: 8, position: "relative" }}>
          {sliced.length < 2 ? (
            <div
              style={{
                height: 120,
                borderRadius: 8,
                background: bgHover,
                border: `1px dashed ${border}`,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                padding: "12px 16px",
                textAlign: "center",
              }}
            >
              <div style={{ fontSize: 11.5, fontFamily: MONO, color: textDim, fontWeight: 600 }}>
                {loading
                  ? progressText
                  : "Waiting for daily EMA breadth history (need at least 2 sessions)…"}
              </div>
              {loading && progressPct != null && (
                <div
                  style={{
                    width: 220,
                    height: 5,
                    borderRadius: 99,
                    background: "rgba(148,163,184,0.18)",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      width: `${progressPct}%`,
                      height: "100%",
                      background: "#4ade80",
                      borderRadius: 99,
                      transition: "width 180ms ease-out",
                    }}
                  />
                </div>
              )}
              <div style={{ fontSize: 10, color: textMuted }}>
                Tracks Leading (10&gt;20&gt;50), Mediocre, and Lagging (50&gt;20&gt;10) breadth vs QQQ.
              </div>
            </div>
          ) : (
            <div style={{ position: "relative" }}>
              {/* Floating Hover Tooltip HUD */}
              {hoverPt && (
                <div
                  style={{
                    position: "absolute",
                    top: 6,
                    left: hoverOnRight ? 46 : "auto",
                    right: hoverOnRight ? "auto" : 62,
                    zIndex: 4,
                    pointerEvents: "none",
                    background: "rgba(15, 23, 42, 0.94)",
                    border: `1px solid ${border}`,
                    borderRadius: 6,
                    padding: "4px 8px",
                    display: "flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "3px 10px",
                    fontSize: 10.5,
                    fontFamily: MONO,
                    boxShadow: "0 4px 14px rgba(0,0,0,0.4)",
                  }}
                >
                  <span style={{ color: text, fontWeight: 800 }}>{hoverPt.date}</span>
                  {visible.leading && (
                    <span style={{ color: "#4ade80", fontWeight: 700 }}>
                      Lead {fmtPct(hoverPt.leadingPct, 1)}
                      {isNum(hoverPt.leadingCount) ? (
                        <span style={{ opacity: 0.78, fontWeight: 600 }}>
                          {" "}
                          ({hoverPt.leadingCount}
                          {isNum(hoverPt.total) ? `/${hoverPt.total}` : ""})
                        </span>
                      ) : null}
                    </span>
                  )}
                  {visible.mediocre && (
                    <span style={{ color: "#94a3b8", fontWeight: 700 }}>
                      Med {fmtPct(hoverPt.mediocrePct, 1)}
                      {isNum(hoverPt.mediocreCount) ? (
                        <span style={{ opacity: 0.78, fontWeight: 600 }}> ({hoverPt.mediocreCount})</span>
                      ) : null}
                    </span>
                  )}
                  {visible.lagging && (
                    <span style={{ color: "#f87171", fontWeight: 700 }}>
                      Lag {fmtPct(hoverPt.laggingPct, 1)}
                      {isNum(hoverPt.laggingCount) ? (
                        <span style={{ opacity: 0.78, fontWeight: 600 }}> ({hoverPt.laggingCount})</span>
                      ) : null}
                    </span>
                  )}
                  {visible.qqq && isNum(hoverPt.qqqClose) && (
                    <span style={{ color: "#38bdf8", fontWeight: 700 }}>
                      QQQ {fmtPrice(hoverPt.qqqClose, 2)}
                    </span>
                  )}
                </div>
              )}

              <svg
                viewBox={`0 0 ${VB_W} ${VB_H}`}
                width="100%"
                height={VB_H}
                onMouseMove={handleMouseMove}
                onMouseLeave={() => setHoverIdx(null)}
                style={{
                  display: "block",
                  width: "100%",
                  height: VB_H,
                  cursor: "crosshair",
                  userSelect: "none",
                }}
                role="img"
                aria-label="Liquid-Leader EMA Stack Breadth Chart"
              >
                <defs>
                  <linearGradient id="emaLeadFillGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#4ade80" stopOpacity="0.14" />
                    <stop offset="100%" stopColor="#4ade80" stopOpacity="0.0" />
                  </linearGradient>
                </defs>

                {/* Horizontal Gridlines & Left Y-Axis (0% - 100%) */}
                {[0, 25, 50, 75, 100].map((pct) => {
                  const y = getPctY(pct);
                  return (
                    <g key={pct}>
                      <line
                        x1={PAD_L}
                        x2={VB_W - PAD_R}
                        y1={y}
                        y2={y}
                        stroke={border}
                        strokeWidth={pct === 50 ? 1 : 0.75}
                        strokeDasharray={pct === 50 ? "3 3" : undefined}
                        opacity={pct === 50 ? 0.85 : 0.55}
                      />
                      <text
                        x={PAD_L - 6}
                        y={y + 3}
                        textAnchor="end"
                        fill={textMuted}
                        fontSize="9.5"
                        fontFamily={MONO}
                      >
                        {pct}%
                      </text>
                    </g>
                  );
                })}

                {/* Right Y-Axis: QQQ Min / Mid / Max */}
                {visible.qqq && qqqStats.hasQqq && (
                  <g>
                    {[
                      { val: qqqStats.max, y: PAD_T + 3 },
                      { val: qqqStats.mid, y: PAD_T + PLOT_H / 2 + 3 },
                      { val: qqqStats.min, y: PAD_T + PLOT_H + 3 },
                    ].map((tick, idx) => (
                      <text
                        key={idx}
                        x={VB_W - PAD_R + 6}
                        y={tick.y}
                        textAnchor="start"
                        fill="#38bdf8"
                        opacity={0.78}
                        fontSize="9.5"
                        fontFamily={MONO}
                      >
                        ${Math.round(tick.val)}
                      </text>
                    ))}
                  </g>
                )}

                {/* X-Axis Date Labels */}
                {xTicks.map((idx) => {
                  const x = getX(idx);
                  const isFirst = idx === 0;
                  const isLast = idx === sliced.length - 1;
                  return (
                    <text
                      key={idx}
                      x={x}
                      y={VB_H - 6}
                      textAnchor={isFirst ? "start" : isLast ? "end" : "middle"}
                      fill={textMuted}
                      fontSize="9.5"
                      fontFamily={MONO}
                    >
                      {fmtAxisDate(sliced[idx]?.date, multiYear)}
                    </text>
                  );
                })}

                {/* Subtle Area Under Leading */}
                {visible.leading && paths.leadingArea && (
                  <path d={paths.leadingArea} fill="url(#emaLeadFillGrad)" />
                )}

                {/* Data Lines */}
                {visible.mediocre && paths.mediocre && (
                  <path
                    d={paths.mediocre}
                    fill="none"
                    stroke="#94a3b8"
                    strokeWidth={1.5}
                    opacity={0.8}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}
                {visible.lagging && paths.lagging && (
                  <path
                    d={paths.lagging}
                    fill="none"
                    stroke="#f87171"
                    strokeWidth={1.75}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}
                {visible.leading && paths.leading && (
                  <path
                    d={paths.leading}
                    fill="none"
                    stroke="#4ade80"
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}
                {visible.qqq && paths.qqq && (
                  <path
                    d={paths.qqq}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth={1.6}
                    strokeDasharray="4 3"
                    opacity={0.92}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}

                {/* Hover Crosshair & Active Dots */}
                {hoverPt && activeHoverIdx != null && (
                  <g pointerEvents="none">
                    <line
                      x1={getX(activeHoverIdx)}
                      x2={getX(activeHoverIdx)}
                      y1={PAD_T}
                      y2={PAD_T + PLOT_H}
                      stroke={textDim}
                      strokeWidth={1}
                      strokeDasharray="3 3"
                      opacity={0.65}
                    />
                    {visible.mediocre && isNum(hoverPt.mediocrePct) && (
                      <circle
                        cx={getX(activeHoverIdx)}
                        cy={getPctY(hoverPt.mediocrePct)}
                        r={3.2}
                        fill="#94a3b8"
                        stroke={bgCard}
                        strokeWidth={1.4}
                      />
                    )}
                    {visible.lagging && isNum(hoverPt.laggingPct) && (
                      <circle
                        cx={getX(activeHoverIdx)}
                        cy={getPctY(hoverPt.laggingPct)}
                        r={3.5}
                        fill="#f87171"
                        stroke={bgCard}
                        strokeWidth={1.4}
                      />
                    )}
                    {visible.leading && isNum(hoverPt.leadingPct) && (
                      <circle
                        cx={getX(activeHoverIdx)}
                        cy={getPctY(hoverPt.leadingPct)}
                        r={3.8}
                        fill="#4ade80"
                        stroke={bgCard}
                        strokeWidth={1.5}
                      />
                    )}
                    {visible.qqq && isNum(hoverPt.qqqClose) && (
                      <circle
                        cx={getX(activeHoverIdx)}
                        cy={getQqqY(hoverPt.qqqClose)}
                        r={3.4}
                        fill="#38bdf8"
                        stroke={bgCard}
                        strokeWidth={1.4}
                      />
                    )}
                  </g>
                )}
              </svg>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default EmaTrendBreadthChart;
