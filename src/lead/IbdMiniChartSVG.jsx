import { useMemo } from "react";
import { prepareIbdChartSeries } from "./ibdSheetMath.js";

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

function fmtPriceTick(v) {
  if (!Number.isFinite(v)) return "";
  if (v >= 100) return String(Math.round(v));
  if (v >= 20) return v.toFixed(0);
  return v.toFixed(1);
}

function fmtVolTick(v) {
  if (!Number.isFinite(v) || v <= 0) return "";
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}K`;
  return String(Math.round(v));
}

function barDateObj(b) {
  if (b?.date && typeof b.date === "string") {
    const d = new Date(`${b.date}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  if (typeof b?.time === "number" && Number.isFinite(b.time)) {
    const d = new Date(b.time * 1000);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}

/**
 * Compact IBD-50 style SVG mini-chart:
 * - OHLC high-low stems + close ticks (colored vs prior close)
 * - Daily: 21 EMA (blue/cyan) + 50 SMA (red)
 * - Weekly: 10-week MA (red) + 40-week MA (dashed muted)
 * - Bottom volume histogram with avg-volume reference line
 * - Right-hand price & volume ticks, month dividers, and in-chart Acc/Dis + PP overlay
 */
export default function IbdMiniChartSVG({
  bars,
  loading = false,
  isWeekly = false,
  paper = false,
  A,
  accDis = "—",
  ppCount = 0,
  zvr = null,
}) {
  const series = useMemo(() => prepareIbdChartSeries(bars, isWeekly), [bars, isWeekly]);

  const W = 310;
  const H = 136;
  const padL = 4;
  const padR = 34;
  const padT = 6;
  const priceH = 88;
  const volTop = padT + priceH + 8;
  const volH = 26;
  const plotW = W - padL - padR;

  const colors = paper
    ? {
        bg: "#ffffff",
        grid: "#e2e6ec",
        axisText: "#334155",
        up: "#1d4ed8",      // Classic IBD crisp royal blue for up bars
        down: "#dc2626",    // Classic IBD crimson red for down bars
        fastMa: isWeekly ? "#dc2626" : "#0284c7",
        slowMa: isWeekly ? "#64748b" : "#dc2626",
        volLine: "#dc2626",
        metaText: "#1e293b",
        divider: "#cbd5e1",
      }
    : {
        bg: A.bg,
        grid: "rgba(148,163,184,0.12)",
        axisText: A.textMuted,
        up: "#38bdf8",
        down: "#f87171",
        fastMa: isWeekly ? "#f87171" : "#38bdf8",
        slowMa: isWeekly ? "#94a3b8" : "#f87171",
        volLine: "#f59e0b",
        metaText: A.textDim,
        divider: A.border,
      };

  if (loading && !series) {
    return (
      <div
        className="tp-shimmer"
        style={{
          width: "100%",
          aspectRatio: `${W} / ${H}`,
          borderRadius: 3,
          border: `1px solid ${paper ? "#e2e8f0" : A.border}`,
        }}
      />
    );
  }

  if (!series) {
    return (
      <div
        style={{
          width: "100%",
          aspectRatio: `${W} / ${H}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 10,
          color: colors.axisText,
          background: colors.bg,
          border: `1px solid ${colors.grid}`,
          borderRadius: 3,
        }}
      >
        Chart unavailable
      </div>
    );
  }

  const { bars: bList, fastMa, slowMa, volMa } = series;
  const n = bList.length;

  let minP = Infinity;
  let maxP = -Infinity;
  let maxV = 0;
  for (let i = 0; i < n; i++) {
    const b = bList[i];
    if (b.low < minP) minP = b.low;
    if (b.high > maxP) maxP = b.high;
    if (fastMa[i] != null) {
      if (fastMa[i] < minP) minP = fastMa[i];
      if (fastMa[i] > maxP) maxP = fastMa[i];
    }
    if (slowMa[i] != null) {
      if (slowMa[i] < minP) minP = slowMa[i];
      if (slowMa[i] > maxP) maxP = slowMa[i];
    }
    if ((b.volume || 0) > maxV) maxV = b.volume || 0;
  }
  if (!(maxP > minP)) {
    maxP = minP + 1;
  }
  // Small padding top/bottom (log-like feel for clean IBD scaling)
  const pPad = (maxP - minP) * 0.06;
  const loP = Math.max(0.01, minP - pPad);
  const hiP = maxP + pPad;

  const xOf = (i) => padL + ((i + 0.5) / Math.max(1, n)) * plotW;
  const yOf = (p) => padT + (1 - (p - loP) / (hiP - loP)) * priceH;
  const barStep = plotW / Math.max(1, n);
  const tickHalf = Math.max(1.1, Math.min(2.6, barStep * 0.42));

  // Build MA SVG polylines
  const makePath = (arr) => {
    let d = "";
    for (let i = 0; i < n; i++) {
      const v = arr[i];
      if (v == null || !Number.isFinite(v)) continue;
      d += `${d ? " L" : "M"}${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`;
    }
    return d;
  };
  const fastPath = makePath(fastMa);
  const slowPath = makePath(slowMa);

  // Price gridlines (4 levels)
  const pTicks = [0, 0.33, 0.67, 1].map((f) => loP + (hiP - loP) * f);

  // Month boundary markers
  const monthMarks = [];
  let prevM = -1;
  for (let i = 0; i < n; i++) {
    const dt = barDateObj(bList[i]);
    if (!dt) continue;
    const m = dt.getUTCMonth();
    if (m !== prevM) {
      if (prevM !== -1) {
        const lbl = m === 0 ? `${MONTHS[m]} ${String(dt.getUTCFullYear()).slice(2)}` : MONTHS[m];
        monthMarks.push({ i, x: xOf(i), lbl });
      }
      prevM = m;
    }
  }
  // Thin month labels if Weekly spans > 6 months (show every 2nd or 3rd)
  const labelEvery = monthMarks.length > 7 ? 3 : monthMarks.length > 4 ? 2 : 1;

  // Avg volume line
  const lastVolMa = volMa[n - 1] ?? null;
  const volLineY = maxV > 0 && lastVolMa > 0
    ? volTop + volH - Math.min(1, lastVolMa / maxV) * volH
    : null;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{
        display: "block",
        width: "100%",
        height: "auto",
        background: colors.bg,
        borderRadius: 2,
      }}
    >
      {/* Horizontal price gridlines + right axis */}
      {pTicks.map((pv, idx) => {
        const y = yOf(pv);
        return (
          <g key={idx}>
            <line x1={padL} x2={W - padR} y1={y} y2={y} stroke={colors.grid} strokeWidth="0.7" />
            <text
              x={W - padR + 3}
              y={y + 3}
              fontSize="7.5"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              fill={colors.axisText}
            >
              {fmtPriceTick(pv)}
            </text>
          </g>
        );
      })}

      {/* Month vertical dashed dividers & labels */}
      {monthMarks.map((mm, idx) => (
        <g key={`${mm.i}-${mm.lbl}`}>
          <line
            x1={mm.x}
            x2={mm.x}
            y1={padT}
            y2={volTop + volH}
            stroke={colors.grid}
            strokeWidth="0.7"
            strokeDasharray="2,2"
          />
          {idx % labelEvery === 0 && (
            <text
              x={mm.x + 2}
              y={padT + priceH + 6.5}
              fontSize="7"
              fontWeight="700"
              fontFamily="ui-sans-serif, system-ui, sans-serif"
              fill={colors.axisText}
            >
              {mm.lbl}
            </text>
          )}
        </g>
      ))}

      {/* Separator between price and volume panes */}
      <line x1={padL} x2={W - padR} y1={volTop - 1} y2={volTop - 1} stroke={colors.divider} strokeWidth="0.6" />

      {/* OHLC Bars (High-Low stem + right Close tick) */}
      {bList.map((b, i) => {
        const prevC = i > 0 ? bList[i - 1].close : b.open;
        const isUp = b.close >= prevC;
        const col = isUp ? colors.up : colors.down;
        const x = xOf(i);
        const yH = yOf(b.high);
        const yL = yOf(b.low);
        const yC = yOf(b.close);
        return (
          <g key={i} stroke={col} strokeWidth={Math.max(0.9, Math.min(1.4, barStep * 0.32))}>
            <line x1={x} x2={x} y1={yH} y2={Math.max(yH + 0.8, yL)} />
            <line x1={x} x2={x + tickHalf} y1={yC} y2={yC} />
          </g>
        );
      })}

      {/* Slow MA (Daily: 50 SMA red; Weekly: 40w SMA dashed slate) */}
      {slowPath && (
        <path
          d={slowPath}
          fill="none"
          stroke={colors.slowMa}
          strokeWidth={isWeekly ? "0.95" : "1.2"}
          strokeDasharray={isWeekly ? "3,2" : undefined}
        />
      )}

      {/* Fast MA (Daily: 21 EMA blue; Weekly: 10w SMA red) */}
      {fastPath && (
        <path
          d={fastPath}
          fill="none"
          stroke={colors.fastMa}
          strokeWidth={isWeekly ? "1.25" : "1.1"}
        />
      )}

      {/* In-chart IBD Acc/Dis & PP/ZVR stamp (bottom-right of price pane) */}
      <text
        x={W - padR - 3}
        y={padT + priceH - 12}
        textAnchor="end"
        fontSize="7.5"
        fontWeight="700"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        fill={colors.metaText}
      >
        Acc/Dis {accDis}
      </text>
      {(ppCount > 0 || (zvr != null && zvr >= 1.2)) && (
        <text
          x={W - padR - 3}
          y={padT + priceH - 3}
          textAnchor="end"
          fontSize="7.2"
          fontWeight="600"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          fill={colors.axisText}
        >
          {[ppCount > 0 ? `PP ${ppCount}` : null, zvr != null ? `ZVR ${zvr.toFixed(1)}x` : null].filter(Boolean).join(" · ")}
        </text>
      )}

      {/* Volume Histogram */}
      {maxV > 0 && bList.map((b, i) => {
        const v = Number(b.volume) || 0;
        if (v <= 0) return null;
        const prevC = i > 0 ? bList[i - 1].close : b.open;
        const isUp = b.close >= prevC;
        const col = isUp ? colors.up : colors.down;
        const vh = Math.max(0.8, (v / maxV) * volH);
        const x = xOf(i);
        return (
          <line
            key={`v-${i}`}
            x1={x}
            x2={x}
            y1={volTop + volH}
            y2={volTop + volH - vh}
            stroke={col}
            strokeOpacity={paper ? 0.85 : 0.72}
            strokeWidth={Math.max(1, Math.min(2.2, barStep * 0.52))}
          />
        );
      })}

      {/* Average Volume Reference Line */}
      {volLineY != null && (
        <line
          x1={padL}
          x2={W - padR}
          y1={volLineY}
          y2={volLineY}
          stroke={colors.volLine}
          strokeWidth="0.85"
          strokeOpacity="0.8"
        />
      )}

      {/* Volume axis ticks (top + avg) */}
      {maxV > 0 && (
        <>
          <text
            x={W - padR + 3}
            y={volTop + 6}
            fontSize="7"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            fill={colors.axisText}
          >
            {fmtVolTick(maxV)}
          </text>
          {lastVolMa > 0 && (
            <text
              x={W - padR + 3}
              y={volTop + volH - 1}
              fontSize="7"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              fill={colors.axisText}
            >
              {fmtVolTick(lastVolMa)}
            </text>
          )}
        </>
      )}
    </svg>
  );
}
