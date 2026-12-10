// Interactive Group ATR Leadership Wall — dense multi-chart studio comparing
// every member in a theme/layer (or scanner cohort) sorted by Wilder ATR(14)
// multiples above its 1M / 3M / 6M / 12M low, instantly separating true
// Group Alphas from Weak peers. Pure inline SVG, zero external chart deps.

import { useMemo, useState } from "react";
import { ATR_LOOKBACKS, ATR_LOOKBACK_MAP } from "./atrStrengthMath.js";

const MONO = "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace";

function CopyLeadersBtn({ tickers, A, label }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        const text = (tickers || []).join(",");
        try { navigator.clipboard?.writeText(text); } catch { /* ignore */ }
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      title={`Copy ${tickers.length} top leaders for TradingView`}
      style={{
        background: copied ? `${A.green}22` : "transparent",
        border: `1px solid ${copied ? A.green : A.border}`,
        color: copied ? A.green : A.textDim,
        borderRadius: 5,
        padding: "2px 7px",
        fontSize: 10,
        fontWeight: 700,
        fontFamily: MONO,
        cursor: "pointer",
        whiteSpace: "nowrap",
      }}
    >
      {copied ? "✓ Copied" : label}
    </button>
  );
}

const fmtSignedPct = (v, d = 1) =>
  v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(d)}%`;

const fmtPx = (v) =>
  v == null || !Number.isFinite(v) ? "—" : v >= 1000 ? `$${Math.round(v)}` : `$${v.toFixed(2)}`;

function roleStyle(role, A) {
  if (role === "ALPHA") return { label: "👑 ALPHA", color: A.green, bg: `${A.green}20`, border: `${A.green}66` };
  if (role === "STRONG") return { label: "STRONG", color: A.cyan || "#38bdf8", bg: `${A.cyan || "#38bdf8"}18`, border: `${A.cyan || "#38bdf8"}55` };
  if (role === "WEAK") return { label: "↓ WEAK", color: A.red, bg: `${A.red}1d`, border: `${A.red}66` };
  return { label: "INLINE", color: A.textMuted, bg: "transparent", border: A.border };
}

function computeEmaSeries(closes, period) {
  const out = new Array(closes.length).fill(null);
  if (closes.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += closes[i];
  let ema = sum / period;
  out[period - 1] = ema;
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function computeSmaSeries(closes, period) {
  const out = new Array(closes.length).fill(null);
  if (closes.length < period) return out;
  let sum = 0;
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i];
    if (i >= period) sum -= closes[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function AtrMiniChartSVG({ row, lookback, A, height = 148 }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const bars = row?.bars;
  const winBars = ATR_LOOKBACK_MAP[lookback]?.bars || 63;

  const geom = useMemo(() => {
    if (!Array.isArray(bars) || bars.length < 5) return null;
    const allCloses = bars.map((b) => Number(b.close));
    const ema20All = computeEmaSeries(allCloses, 20);
    const sma50All = computeSmaSeries(allCloses, 50);

    const startIdx = Math.max(0, bars.length - winBars);
    const slice = bars.slice(startIdx);
    const ema20 = ema20All.slice(startIdx);
    const sma50 = sma50All.slice(startIdx);

    let lo = Infinity;
    let hi = -Infinity;
    let maxVol = 0;
    for (let i = 0; i < slice.length; i++) {
      const b = slice[i];
      const bl = Number(b.low ?? b.close);
      const bh = Number(b.high ?? b.close);
      const bv = Number(b.volume) || 0;
      if (bl > 0 && bl < lo) lo = bl;
      if (bh > hi) hi = bh;
      if (bv > maxVol) maxVol = bv;
      if (ema20[i] != null) {
        if (ema20[i] < lo) lo = ema20[i];
        if (ema20[i] > hi) hi = ema20[i];
      }
      if (sma50[i] != null) {
        if (sma50[i] < lo) lo = sma50[i];
        if (sma50[i] > hi) hi = sma50[i];
      }
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return null;

    // Exact price-bar period low/high (for floor & ceiling zones)
    let pLo = Infinity;
    let pHi = -Infinity;
    for (const b of slice) {
      const bl = Number(b.low ?? b.close);
      const bh = Number(b.high ?? b.close);
      if (bl > 0 && bl < pLo) pLo = bl;
      if (bh > pHi) pHi = bh;
    }

    const W = 320;
    const H = height;
    const padL = 4;
    const padR = 40;
    const padT = 8;
    const volH = 22;
    const priceH = H - padT - volH - 6;
    const plotW = W - padL - padR;

    const span = hi - lo;
    const yLo = lo - span * 0.05;
    const yHi = hi + span * 0.06;
    const ySpan = yHi - yLo || 1;

    const xOf = (i) => padL + ((i + 0.5) / slice.length) * plotW;
    const yOf = (p) => padT + (1 - (p - yLo) / ySpan) * priceH;
    const candleW = Math.max(1.2, Math.min(5.2, (plotW / slice.length) * 0.68));

    const toPath = (series) => {
      let d = "";
      for (let i = 0; i < series.length; i++) {
        if (series[i] == null) continue;
        d += `${d ? "L" : "M"}${xOf(i).toFixed(1)},${yOf(series[i]).toFixed(1)}`;
      }
      return d;
    };

    const yFloor = yOf(pLo);
    const yCeil = yOf(pHi);
    const curPx = row.px ?? slice[slice.length - 1].close;
    const yCur = yOf(Math.max(yLo, Math.min(yHi, curPx)));

    return {
      W, H, padL, padR, padT, priceH, volH, plotW,
      slice, maxVol, candleW, xOf, yOf,
      ema20Path: toPath(ema20),
      sma50Path: toPath(sma50),
      pLo, pHi, yFloor, yCeil, yCur, curPx,
    };
  }, [bars, winBars, height, row?.px]);

  if (!geom) {
    // Graceful compact range-position gauge while daily OHLC bars hydrate
    const pct = row?.rangePct ?? Math.min(100, Math.round(((row?.atrAboveLow ?? 0) / 10) * 100));
    const barCol = row?.role === "ALPHA" ? A.green : row?.role === "WEAK" ? A.red : (A.cyan || "#38bdf8");
    return (
      <div
        style={{
          height,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          gap: 8,
          padding: "8px 10px",
          background: A.bg,
          borderRadius: 6,
          border: `1px dashed ${A.border}`,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, fontFamily: MONO, color: A.textMuted }}>
          <span>Low {fmtPx(row?.low)}</span>
          <span style={{ color: barCol, fontWeight: 700 }}>
            {row?.atrAboveLow != null ? `${row.atrAboveLow.toFixed(2)} ATR↑` : "Loading OHLC…"}
          </span>
          <span>High {fmtPx(row?.high)}</span>
        </div>
        <div style={{ height: 6, borderRadius: 3, background: A.border, overflow: "hidden" }}>
          <div style={{ width: `${Math.max(4, Math.min(100, pct))}%`, height: "100%", background: barCol, borderRadius: 3 }} />
        </div>
        <div style={{ fontSize: 9.5, color: A.textMuted, fontFamily: MONO, textAlign: "center" }}>
          {row?.isProxy ? "Hydrating daily OHLC for exact Wilder ATR(14)…" : "Loading candles…"}
        </div>
      </div>
    );
  }

  const hBar = hoverIdx != null && geom.slice[hoverIdx] ? geom.slice[hoverIdx] : null;
  const hAtrFromLow = hBar && row.atr > 0 ? Math.max(0, (hBar.close - geom.pLo) / row.atr) : null;
  const rulerCol = row.role === "ALPHA" ? A.green : row.role === "WEAK" ? A.red : (A.cyan || "#38bdf8");

  return (
    <div style={{ position: "relative", width: "100%", height }}>
      <svg
        viewBox={`0 0 ${geom.W} ${geom.H}`}
        preserveAspectRatio="none"
        style={{ width: "100%", height: "100%", display: "block", background: A.bg, borderRadius: 6 }}
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * geom.W;
          const frac = (relX - geom.padL) / Math.max(1, geom.plotW);
          const idx = Math.max(0, Math.min(geom.slice.length - 1, Math.floor(frac * geom.slice.length)));
          setHoverIdx(idx);
        }}
      >
        {/* Period Low support floor band */}
        <rect
          x={geom.padL}
          y={Math.max(geom.padT, geom.yFloor - 4)}
          width={geom.plotW}
          height={6}
          fill={`${A.green}1a`}
        />
        <line
          x1={geom.padL}
          x2={geom.W - geom.padR}
          y1={geom.yFloor}
          y2={geom.yFloor}
          stroke={`${A.green}88`}
          strokeWidth="0.9"
          strokeDasharray="3 2"
        />

        {/* Period High resistance band */}
        <rect
          x={geom.padL}
          y={Math.max(geom.padT, geom.yCeil - 2)}
          width={geom.plotW}
          height={6}
          fill={`${A.red}16`}
        />
        <line
          x1={geom.padL}
          x2={geom.W - geom.padR}
          y1={geom.yCeil}
          y2={geom.yCeil}
          stroke={`${A.red}66`}
          strokeWidth="0.8"
          strokeDasharray="2 2"
        />

        {/* Volume histogram */}
        {geom.maxVol > 0 && geom.slice.map((b, i) => {
          const v = Number(b.volume) || 0;
          const vh = Math.max(0.8, (v / geom.maxVol) * (geom.volH - 2));
          const up = Number(b.close) >= Number(b.open ?? b.close);
          return (
            <rect
              key={`v-${i}`}
              x={geom.xOf(i) - geom.candleW / 2}
              y={geom.H - vh - 1}
              width={geom.candleW}
              height={vh}
              fill={up ? `${A.green}44` : `${A.red}3d`}
            />
          );
        })}

        {/* Moving Averages: 50 SMA & 20 EMA */}
        {geom.sma50Path && (
          <path d={geom.sma50Path} fill="none" stroke="#f59e0b" strokeWidth="1.1" opacity="0.78" />
        )}
        {geom.ema20Path && (
          <path d={geom.ema20Path} fill="none" stroke={A.cyan || "#38bdf8"} strokeWidth="1.15" opacity="0.88" />
        )}

        {/* Candlesticks */}
        {geom.slice.map((b, i) => {
          const o = Number(b.open ?? b.close);
          const c = Number(b.close);
          const h = Number(b.high ?? Math.max(o, c));
          const l = Number(b.low ?? Math.min(o, c));
          const x = geom.xOf(i);
          const up = c >= o;
          const col = up ? A.green : A.red;
          const yTop = geom.yOf(Math.max(o, c));
          const yBot = geom.yOf(Math.min(o, c));
          const bodyH = Math.max(1, yBot - yTop);
          return (
            <g key={`c-${i}`}>
              <line x1={x} x2={x} y1={geom.yOf(h)} y2={geom.yOf(l)} stroke={col} strokeWidth="0.85" />
              <rect x={x - geom.candleW / 2} y={yTop} width={geom.candleW} height={bodyH} fill={col} />
            </g>
          );
        })}

        {/* Right-edge vertical ATR Rise Ruler (Period Low -> Current Price) */}
        <line
          x1={geom.W - geom.padR + 4}
          x2={geom.W - geom.padR + 4}
          y1={geom.yFloor}
          y2={geom.yCur}
          stroke={rulerCol}
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        <circle cx={geom.W - geom.padR + 4} cy={geom.yCur} r="2.4" fill={rulerCol} />
        <text
          x={geom.W - geom.padR + 8}
          y={Math.max(12, Math.min(geom.priceH, geom.yCur + 3))}
          fill={rulerCol}
          fontSize="8.5"
          fontWeight="800"
          fontFamily={MONO}
        >
          {fmtPx(geom.curPx)}
        </text>
        <text
          x={geom.W - geom.padR + 8}
          y={Math.min(geom.H - 4, Math.max(22, geom.yFloor + 3))}
          fill={A.textMuted}
          fontSize="7.5"
          fontFamily={MONO}
        >
          L {fmtPx(geom.pLo)}
        </text>

        {/* Interactive Hover Crosshair */}
        {hoverIdx != null && hBar && (
          <g>
            <line
              x1={geom.xOf(hoverIdx)}
              x2={geom.xOf(hoverIdx)}
              y1={geom.padT}
              y2={geom.H - 2}
              stroke={A.textMuted}
              strokeWidth="0.8"
              strokeDasharray="2 2"
            />
            <circle cx={geom.xOf(hoverIdx)} cy={geom.yOf(Number(hBar.close))} r="2.8" fill={A.text} />
          </g>
        )}
      </svg>

      {/* Hover readout pill */}
      {hBar && (
        <div
          style={{
            position: "absolute",
            top: 4,
            left: 6,
            background: `${A.bgCard}ee`,
            border: `1px solid ${A.border}`,
            borderRadius: 4,
            padding: "1.5px 5px",
            fontSize: 9.5,
            fontFamily: MONO,
            color: A.text,
            pointerEvents: "none",
            display: "inline-flex",
            gap: 6,
          }}
        >
          <span style={{ color: A.textMuted }}>{String(hBar.date || "").slice(0, 10)}</span>
          <span style={{ fontWeight: 700 }}>{fmtPx(Number(hBar.close))}</span>
          {hAtrFromLow != null && (
            <span style={{ color: rulerCol, fontWeight: 700 }}>{hAtrFromLow.toFixed(1)} ATR↑</span>
          )}
        </div>
      )}
    </div>
  );
}

export function GroupAtrWall({
  A,
  title = null,
  ranked,
  lookback,
  onLookback,
  loading = false,
  chartTicker,
  onTicker,
  wlSet,
  onToggleWatch,
  defaultCols = 3,
  maxCards = 36,
}) {
  const [cols, setCols] = useState(defaultCols);
  const [roleFilter, setRoleFilter] = useState(() => ((ranked?.rows?.length ?? 0) > 20 ? "focus" : "all")); // focus | all | alpha | bluedot | tight | weak
  const [sortBy, setSortBy] = useState("atrDesc"); // atrDesc | weakAsc | nearHi | chg | rs

  const rows = useMemo(() => ranked?.rows || [], [ranked?.rows]);
  const summary = ranked?.summary || {};
  const focusCount = useMemo(() => rows.filter((r) => r.role === "ALPHA" || r.blueDot).length, [rows]);

  const filtered = useMemo(() => {
    let list = rows;
    if (roleFilter === "focus") list = rows.filter((r) => r.role === "ALPHA" || r.blueDot);
    else if (roleFilter === "alpha") list = rows.filter((r) => r.role === "ALPHA");
    else if (roleFilter === "bluedot") list = rows.filter((r) => r.blueDot);
    else if (roleFilter === "weak") list = rows.filter((r) => r.role === "WEAK");
    else if (roleFilter === "tight") list = rows.filter((r) => r.atrBelowHigh != null && r.atrBelowHigh <= 2.0);

    const copy = [...list];
    copy.sort((a, b) => {
      if (sortBy === "weakAsc") return a.atrAboveLow - b.atrAboveLow || (a.rs ?? 0) - (b.rs ?? 0);
      if (sortBy === "nearHi") return (a.atrBelowHigh ?? 999) - (b.atrBelowHigh ?? 999) || b.atrAboveLow - a.atrAboveLow;
      if (sortBy === "chg") return (b.chg ?? -999) - (a.chg ?? -999);
      if (sortBy === "rs") return (b.rs ?? -1) - (a.rs ?? -1);
      return b.atrAboveLow - a.atrAboveLow || (a.atrBelowHigh ?? 999) - (b.atrBelowHigh ?? 999);
    });
    return copy.slice(0, maxCards);
  }, [rows, roleFilter, sortBy, maxCards]);

  const alphaTickers = useMemo(
    () => rows.filter((r) => r.role === "ALPHA" || r.role === "STRONG").map((r) => r.t),
    [rows]
  );

  const chipStyle = (active, color) => ({
    background: active ? `${color}22` : "transparent",
    border: `1px solid ${active ? color : A.border}`,
    color: active ? color : A.textDim,
    borderRadius: 5,
    padding: "2px 7px",
    fontSize: 10,
    fontWeight: active ? 800 : 600,
    fontFamily: MONO,
    cursor: "pointer",
    whiteSpace: "nowrap",
  });

  return (
    <div>
      {/* Telemetry & Control Strip */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          padding: "6px 8px",
          marginBottom: 8,
          borderRadius: 8,
          background: A.bgHover,
          border: `1px solid ${A.border}`,
        }}
      >
        {/* Left: Lookback + KPI telemetry */}
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          {title && (
            <span style={{ fontSize: 10.5, fontWeight: 800, color: A.text, marginRight: 2 }}>{title}</span>
          )}
          <div style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
            <span style={{ fontSize: 9.5, fontWeight: 700, color: A.textMuted, marginRight: 2 }}>LOW</span>
            {ATR_LOOKBACKS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => onLookback?.(id)}
                style={chipStyle(lookback === id, A.green)}
              >
                {label}
              </button>
            ))}
          </div>

          <span style={{ color: A.border }}>|</span>

          <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 8, fontSize: 10, fontFamily: MONO }}>
            <span title="Group median ATR multiples above period low">
              <span style={{ color: A.textMuted }}>Med </span>
              <strong style={{ color: A.text }}>{summary.median != null ? `${summary.median.toFixed(1)} ATR` : "—"}</strong>
            </span>
            {summary.top && summary.bottom && (
              <span title={`Leader vs Weak spread across this group (${summary.top.t} ${summary.top.atrAboveLow.toFixed(1)} vs ${summary.bottom.t} ${summary.bottom.atrAboveLow.toFixed(1)} ATR)`}>
                <span style={{ color: A.green, fontWeight: 700 }}>👑 {summary.top.t} {summary.top.atrAboveLow.toFixed(1)}</span>
                <span style={{ color: A.textMuted }}> vs </span>
                <span style={{ color: A.red, fontWeight: 700 }}>↓ {summary.bottom.t} {summary.bottom.atrAboveLow.toFixed(1)}</span>
              </span>
            )}
            <span title="% of group members trading above their 50-day SMA (broad group participation)">
              <span style={{ color: A.textMuted }}>&gt;50d </span>
              <strong style={{ color: (summary.pctAbove50d ?? 0) >= 60 ? A.green : A.text }}>
                {summary.pctAbove50d ?? 0}%
              </strong>
            </span>
            <span title="% of group members trading ≥ 3.0 ATR above period low (group thrust breadth)">
              <span style={{ color: A.textMuted }}>≥3ATR </span>
              <strong style={{ color: (summary.pctAbove3Atr ?? 0) >= 60 ? A.green : A.text }}>
                {summary.pctAbove3Atr ?? 0}%
              </strong>
            </span>
            {loading && (
              <span style={{ color: A.cyan || "#38bdf8", fontSize: 9.5 }}>
                ● hydrating OHLC ({summary.ohlcHydratedCount ?? 0}/{summary.count ?? 0})
              </span>
            )}
          </div>
        </div>

        {/* Right: Filters, Sort, Density, Copy */}
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
          {[
            ["focus", `👑/🔵 ${focusCount}`, "#38bdf8"],
            ["all", `All ${rows.length}`, A.textDim],
            ["alpha", `👑 ${summary.alphaCount ?? 0}`, A.green],
            ["bluedot", `🔵 ${summary.blueDotCount ?? 0}`, "#38bdf8"],
            ["tight", "≤2 ATR↓Hi", "#fbbf24"],
            ["weak", `Weak ${summary.weakCount ?? 0}`, A.red],
          ].map(([k, lbl, col]) => (
            <button key={k} type="button" onClick={() => setRoleFilter(k)} style={chipStyle(roleFilter === k, col)}>
              {lbl}
            </button>
          ))}
          <span style={{ color: A.border, margin: "0 1px" }}>|</span>
          {[
            ["atrDesc", "ATR↑↓"],
            ["weakAsc", "Weak↑"],
            ["nearHi", "Near Hi"],
            ["chg", "Chg%"],
            ["rs", "RS"],
          ].map(([k, lbl]) => (
            <button key={k} type="button" onClick={() => setSortBy(k)} style={chipStyle(sortBy === k, A.text)}>
              {lbl}
            </button>
          ))}
          <span style={{ color: A.border, margin: "0 1px" }}>|</span>
          {[2, 3, 4].map((c) => (
            <button key={c} type="button" onClick={() => setCols(c)} style={chipStyle(cols === c, A.cyan || "#38bdf8")}>
              {c}×
            </button>
          ))}
          {alphaTickers.length > 0 && (
            <CopyLeadersBtn tickers={alphaTickers} A={A} label={`Copy ${alphaTickers.length} Leaders`} />
          )}
        </div>
      </div>

      {/* Multi-Chart Grid */}
      {!filtered.length ? (
        <div style={{ fontSize: 11, color: A.textMuted, padding: "12px 4px" }}>
          No stocks match this filter in the current group.
        </div>
      ) : (
        <div
          data-nav-scope="grid"
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            gap: 8,
          }}
        >
          {filtered.map((r) => {
            const rs = roleStyle(r.role, A);
            const active = chartTicker === r.t;
            const inWl = wlSet?.has?.(r.t);
            const chgCol = r.chg == null ? A.textMuted : r.chg >= 0 ? A.green : A.red;
            const atrCol = r.role === "ALPHA" ? A.green : r.role === "WEAK" ? A.red : r.atrAboveLow >= 4 ? (A.cyan || "#38bdf8") : A.text;

            return (
              <div
                key={r.t}
                data-nav={r.t}
                onClick={() => onTicker?.(r.t)}
                style={{
                  background: A.bgCard,
                  border: `1px solid ${active ? A.green : r.role === "ALPHA" ? `${A.green}55` : r.role === "WEAK" ? `${A.red}44` : A.border}`,
                  borderRadius: 8,
                  padding: "6px 7px",
                  cursor: "pointer",
                  boxShadow: active ? `0 0 0 1px ${A.green}` : "none",
                  transition: "border-color 140ms ease",
                }}
              >
                {/* Card Header Row 1: Rank + Ticker + Role + Bold ATR↑Low */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4, marginBottom: 4 }}>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 4, minWidth: 0 }}>
                    <span
                      style={{
                        fontFamily: MONO,
                        fontSize: 9.5,
                        fontWeight: 800,
                        color: r.groupRank === 1 ? A.green : A.textMuted,
                        minWidth: 16,
                      }}
                    >
                      {r.groupRank != null ? `#${r.groupRank}` : "PIN"}
                    </span>
                    {onToggleWatch && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleWatch(r.t);
                        }}
                        title={inWl ? `Remove ${r.t} from Watchlist` : `Add ${r.t} to Watchlist`}
                        style={{
                          background: inWl ? `${A.cyan || "#38bdf8"}1c` : "transparent",
                          border: `1px solid ${inWl ? `${A.cyan || "#38bdf8"}66` : "transparent"}`,
                          color: inWl ? (A.cyan || "#38bdf8") : A.textMuted,
                          borderRadius: 3,
                          padding: "0 3px",
                          fontSize: 8.5,
                          fontWeight: 700,
                          fontFamily: MONO,
                          cursor: "pointer",
                        }}
                      >
                        {inWl ? "W" : "+W"}
                      </button>
                    )}
                    <span style={{ fontFamily: MONO, fontSize: 12, fontWeight: 800, color: A.text }}>
                      {r.t}
                    </span>
                    {r.blueDot && (
                      <span
                        title={r.blueDotTip || "RS 🔵 52wH"}
                        style={{ color: A.blue || "#3b82f6", fontSize: 11, lineHeight: 1 }}
                      >
                        ●
                      </span>
                    )}
                    {r.role !== "INLINE" && (
                      <span
                        style={{
                          fontFamily: MONO,
                          fontSize: 8.5,
                          fontWeight: 800,
                          padding: "0.5px 4px",
                          borderRadius: 3,
                          color: rs.color,
                          background: rs.bg,
                          border: `1px solid ${rs.border}`,
                          whiteSpace: "nowrap",
                        }}
                      >
                        {rs.label}
                      </span>
                    )}
                  </div>

                  <div
                    title={`${r.atrAboveLow.toFixed(2)} ATR above ${lookback.toUpperCase()} low (${fmtPx(r.low)}, ${fmtSignedPct(r.pctAboveLow, 0)}) · ATR(14) ${fmtPx(r.atr)} (${r.atrPct?.toFixed(1)}%)${r.deltaVsMed != null ? ` · ${r.deltaVsMed >= 0 ? "+" : ""}${r.deltaVsMed.toFixed(1)} vs group median` : ""}`}
                    style={{ display: "inline-flex", alignItems: "baseline", gap: 4, flexShrink: 0 }}
                  >
                    <span style={{ fontFamily: MONO, fontSize: 12.5, fontWeight: 900, color: atrCol }}>
                      {r.atrAboveLow.toFixed(2)}
                    </span>
                    <span style={{ fontFamily: MONO, fontSize: 9, fontWeight: 700, color: A.textMuted }}>
                      ATR{r.isProxy ? "~" : ""}
                    </span>
                  </div>
                </div>

                {/* Card Header Row 2: Price/Chg + Delta vs Med + ATR↓High + RS/ADR */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, fontSize: 9.5, fontFamily: MONO, color: A.textMuted, marginBottom: 4 }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <span style={{ color: A.text, fontWeight: 600 }}>{fmtPx(r.px)}</span>
                    <span style={{ color: chgCol, fontWeight: 700 }}>{fmtSignedPct(r.chg, 1)}</span>
                    {r.deltaVsMed != null && (
                      <span style={{ color: r.deltaVsMed >= 0 ? A.green : A.red }}>
                        ({r.deltaVsMed >= 0 ? "+" : ""}{r.deltaVsMed.toFixed(1)} vs med)
                      </span>
                    )}
                  </span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                    {r.atrBelowHigh != null && (
                      <span
                        title={`Distance below ${lookback.toUpperCase()} high (${fmtPx(r.high)}) in ATR multiples`}
                        style={{ color: r.atrBelowHigh <= 1.2 ? A.green : r.atrBelowHigh >= 4 ? A.red : A.textDim }}
                      >
                        -{r.atrBelowHigh.toFixed(1)}↓Hi
                      </span>
                    )}
                    <span>RS {r.rs ?? "—"}</span>
                    <span>{r.adr != null ? `${r.adr.toFixed(1)}%` : "—"}</span>
                  </span>
                </div>

                {/* Pure SVG Candlestick + EMA20/SMA50 + Low Floor + Vertical ATR Ruler */}
                <AtrMiniChartSVG row={r} lookback={lookback} A={A} height={cols >= 4 ? 126 : cols === 3 ? 142 : 168} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default GroupAtrWall;
