// ThemePulse Volatility Contraction Score (VCS 80+) Scanner View:
// Ranks liquid leaders & user tickers by multi-factor volatility compression
// (13d vs 63d ATR SMA, population Close StDev, 5d vs 50d Volume, Kaufman
// efficiency penalty, Higher-Low base structure, and multi-day tight persistence).

import {
  EarningsBadge,
  FlagButton,
  LayerLink,
  MONO,
  RslDot,
  SetupGradePill,
  TierMark,
  td,
  th,
} from "./core.jsx";
import { VCS_COLORS } from "./vcsMath.js";

const VCS_ACCENT = "#00E676";

const VCS_UNIVERSE_ITEMS = [
  ["both", "Both", "Portfolio · Watchlist · Flagged + Elite RS (RS ≥ 90, ADV ≥ $20M), capped at 72"],
  ["tml", "TML", "True Market Leaders: MCap ≥ $10B, ADV ≥ $100M, RS ≥ 88"],
  ["elite", "Elite RS", "Liquid Elite RS leaders: RS ≥ 90, ADV ≥ $20M"],
  ["user", "Port · Watch · Flg", "Portfolio, Watchlist & Flagged tickers"],
];

const VCS_MODE_ITEMS = [
  ["all60", "60+ Developing & Critical", "Show all developing (60–80), critical (80+), and breaking-out coils"],
  ["crit80", "80+ Critical Only", "Extreme volatility contraction (VCS ≥ 80) or breaking out from an 80+ coil"],
  ["boready", "BO Ready (<=3% to High)", "Compressed setups (VCS ≥ 60) within 3% of 13d consolidation high or breaking out"],
];

const ASC_DEFAULT_KEYS = new Set([
  "t",
  "layer",
  "ratioATR",
  "ratioStd",
  "volRatio",
  "efficiency",
  "rangePct",
  "distToBo",
]);

function fmtPx(v) {
  return v == null || !Number.isFinite(v) ? "—" : `$${v.toFixed(2)}`;
}

function fmtSignedPct(v, d = 1) {
  return v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(d)}%`;
}

function fmtRatio(v) {
  return v == null || !Number.isFinite(v) ? "—" : `${v.toFixed(2)}×`;
}

function fmtEff(v) {
  return v == null || !Number.isFinite(v) ? "—" : v.toFixed(2);
}

function vcsScoreColor(score) {
  if (score == null || !Number.isFinite(score)) return VCS_COLORS.base;
  if (score >= 80) return VCS_COLORS.high;
  if (score >= 60) return VCS_COLORS.low;
  return VCS_COLORS.base;
}

function stateBadgeStyle(r, A) {
  if (r.breakoutConfirmed) {
    return {
      label: "BO CONFIRMED",
      color: VCS_COLORS.high,
      bg: `${VCS_COLORS.high}26`,
      border: `${VCS_COLORS.high}88`,
      tip: "Breaking out above 13d consolidation high with ZVR ≥ 1.5× volume confirmation",
    };
  }
  if (r.breakingOut) {
    return {
      label: "BREAKING OUT",
      color: VCS_COLORS.high,
      bg: `${VCS_COLORS.high}1a`,
      border: `${VCS_COLORS.high}66`,
      tip: "Price breaking through 13d consolidation range high (watch for ZVR ≥ 1.5×)",
    };
  }
  if ((r.vcsScore ?? 0) >= 80) {
    const col = r.isHigherLow ? VCS_COLORS.high : "#fbbf24";
    return {
      label: "CRITICAL 80+",
      color: col,
      bg: `${col}1d`,
      border: `${col}66`,
      tip: r.isHigherLow
        ? "Critical volatility contraction (VCS ≥ 80) with intact higher-low structure"
        : "Critical volatility contraction (VCS ≥ 80) — note lower-low structure (×0.75 penalty)",
    };
  }
  if ((r.vcsScore ?? 0) >= 60) {
    return {
      label: "DEVELOPING",
      color: VCS_COLORS.low,
      bg: `${VCS_COLORS.low}1f`,
      border: `${VCS_COLORS.low}66`,
      tip: "Developing volatility contraction (VCS 60–80)",
    };
  }
  return {
    label: "EXPANSION",
    color: A.textMuted || VCS_COLORS.base,
    bg: "transparent",
    border: A.border,
    tip: "Volatility expansion phase (VCS < 60)",
  };
}

function WatchMiniBtn({ t, active, onToggle, A }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle?.(t);
      }}
      title={active ? `In Watchlist — click to remove ${t}` : `Add ${t} to Watchlist`}
      aria-label={active ? `Remove ${t} from watchlist` : `Add ${t} to watchlist`}
      style={{
        background: active ? `${A.cyan || "#38bdf8"}1c` : "transparent",
        border: `1px solid ${active ? `${A.cyan || "#38bdf8"}66` : "transparent"}`,
        color: active ? (A.cyan || "#38bdf8") : A.textMuted,
        borderRadius: 3,
        padding: "0 3px",
        fontSize: 9,
        fontWeight: active ? 800 : 600,
        fontFamily: MONO,
        lineHeight: "13px",
        cursor: "pointer",
        opacity: active ? 1 : 0.45,
        marginRight: 2,
      }}
    >
      {active ? "✓W" : "+W"}
    </button>
  );
}

export function VcsScannerView({
  A,
  universe,
  onUniverse,
  mode,
  onMode,
  hlOnly,
  onToggleHlOnly,
  counts,
  rows,
  totalCandidates = 0,
  loadedCount = 0,
  loading = false,
  error = null,
  updatedAt = null,
  onRefresh,
  sort,
  setSort,
  chartTicker,
  onRowClick,
  onLayer,
  onInspectGrade,
  stockMap,
  wlSet,
  onToggleWatch,
}) {
  const std = (align = "left", extra) => ({ ...td(A, align), padding: "4.5px 5px", fontSize: 11, ...extra });
  const pc = (v) => (v == null ? A.textMuted : v >= 0 ? A.green : A.red);

  const handleSort = (k) => {
    if (!setSort) return;
    setSort((prev) => ({
      k,
      d: prev?.k === k ? -prev.d : (ASC_DEFAULT_KEYS.has(k) ? 1 : -1),
    }));
  };

  const col = (k, label, tip, align = "right") => {
    const active = sort?.k === k;
    return (
      <th
        key={k}
        onClick={() => handleSort(k)}
        title={tip}
        style={{
          ...th(A, align),
          padding: "5px 5px",
          fontSize: 10,
          cursor: "pointer",
          userSelect: "none",
          color: active ? VCS_ACCENT : A.textMuted,
          whiteSpace: "nowrap",
        }}
      >
        {label}{active ? (sort.d === -1 ? " ▼" : " ▲") : ""}
      </th>
    );
  };

  const critCount = counts?.critical ?? 0;
  const devCount = counts?.developing ?? 0;
  const modeCounts = {
    all60: counts?.all60 ?? 0,
    crit80: counts?.crit80 ?? 0,
    boready: counts?.boready ?? 0,
  };

  return (
    <div>
      {/* Top control strip: Universe + Mode + HL toggle + Status / Refresh */}
      <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 8 }}>
        {/* Row A: Universe pills + Status / Refresh */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
            <span style={{ fontSize: 10, fontWeight: 700, color: A.textMuted, letterSpacing: 0.45, marginRight: 2 }}>
              UNIVERSE
            </span>
            {VCS_UNIVERSE_ITEMS.map(([k, label, tip]) => {
              const active = universe === k;
              return (
                <button
                  key={k}
                  type="button"
                  title={tip}
                  onClick={() => onUniverse?.(k)}
                  style={{
                    background: active ? `${VCS_ACCENT}1f` : "transparent",
                    border: `1px solid ${active ? VCS_ACCENT : A.border}`,
                    color: active ? VCS_ACCENT : A.textDim,
                    borderRadius: 12,
                    padding: "2px 8.5px",
                    fontSize: 10.5,
                    fontWeight: active ? 700 : 600,
                    cursor: "pointer",
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 8, fontFamily: MONO, fontSize: 10.5 }}>
            {error && (
              <span style={{ color: A.red }} title={error}>
                {error}
              </span>
            )}
            <span style={{ color: A.textMuted }}>
              {loading ? (
                <span style={{ color: VCS_ACCENT }}>
                  Loading {loadedCount}/{totalCandidates} daily charts…
                </span>
              ) : (
                <>
                  Loaded <strong style={{ color: A.text }}>{loadedCount}/{totalCandidates}</strong> daily charts
                </>
              )}
              {" · "}
              Critical: <strong style={{ color: critCount > 0 ? VCS_COLORS.high : A.textMuted }}>{critCount}</strong>
              {" · "}
              Developing: <strong style={{ color: devCount > 0 ? VCS_COLORS.low : A.textMuted }}>{devCount}</strong>
              {updatedAt && !loading ? (
                <span> · {updatedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
              ) : null}
            </span>
            <button
              type="button"
              disabled={loading || totalCandidates === 0}
              onClick={() => onRefresh?.()}
              title="Re-fetch daily OHLC bars for VCS calculation"
              style={{
                background: "transparent",
                border: `1px solid ${A.border}`,
                color: loading ? A.textMuted : A.textDim,
                borderRadius: 6,
                padding: "2px 8px",
                fontSize: 10.5,
                fontWeight: 600,
                cursor: loading || totalCandidates === 0 ? "default" : "pointer",
                opacity: loading || totalCandidates === 0 ? 0.55 : 1,
              }}
            >
              ↻ Refresh
            </button>
          </div>
        </div>

        {/* Row B: Mode filter pills + HL Only checkbox toggle */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
          <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
            <span style={{ fontSize: 10, fontWeight: 700, color: A.textMuted, letterSpacing: 0.45, marginRight: 2 }}>
              MODE
            </span>
            {VCS_MODE_ITEMS.map(([k, label, tip]) => {
              const active = mode === k;
              const cnt = modeCounts[k];
              return (
                <button
                  key={k}
                  type="button"
                  title={tip}
                  onClick={() => onMode?.(k)}
                  style={{
                    background: active ? `${VCS_ACCENT}1f` : "transparent",
                    border: `1px solid ${active ? VCS_ACCENT : A.border}`,
                    color: active ? VCS_ACCENT : A.textDim,
                    borderRadius: 6,
                    padding: "2.5px 9px",
                    fontSize: 10.5,
                    fontWeight: active ? 700 : 600,
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                >
                  <span>{label}</span>
                  <span style={{ fontFamily: MONO, fontSize: 10, color: active ? VCS_ACCENT : A.textMuted }}>
                    {cnt}
                  </span>
                </button>
              );
            })}

            <label
              title="Require higher-low base structure (13d low ≥ prior 63d base low)"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                marginLeft: 4,
                padding: "2.5px 8px",
                borderRadius: 6,
                border: `1px solid ${hlOnly ? VCS_ACCENT : A.border}`,
                background: hlOnly ? `${VCS_ACCENT}1a` : "transparent",
                color: hlOnly ? VCS_ACCENT : A.textDim,
                fontSize: 10.5,
                fontFamily: MONO,
                fontWeight: hlOnly ? 700 : 600,
                cursor: "pointer",
                userSelect: "none",
              }}
            >
              <input
                type="checkbox"
                checked={Boolean(hlOnly)}
                onChange={() => onToggleHlOnly?.()}
                style={{ margin: 0, accentColor: VCS_ACCENT, cursor: "pointer" }}
              />
              <span>HL Only</span>
            </label>
          </div>
        </div>
      </div>

      {/* Body states */}
      {totalCandidates === 0 ? (
        <div style={{ fontSize: 11, color: A.textMuted, padding: "8px 2px", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span>
            {universe === "user"
              ? "No Portfolio, Watchlist, or Flagged tickers match the current filters."
              : "No liquid non-pinned tickers match the selected universe and filters."}
          </span>
          {universe !== "both" && (
            <button
              type="button"
              onClick={() => onUniverse?.("both")}
              style={{
                background: "transparent",
                border: `1px solid ${A.border}`,
                color: A.textDim,
                borderRadius: 6,
                padding: "2px 8px",
                fontSize: 10.5,
                cursor: "pointer",
              }}
            >
              Switch to Both
            </button>
          )}
        </div>
      ) : loading && loadedCount === 0 ? (
        <div style={{ fontSize: 11, color: A.textMuted, padding: "10px 2px", fontFamily: MONO }}>
          Scanning daily VCS compression across {totalCandidates} tickers…
        </div>
      ) : !rows.length ? (
        <div style={{ fontSize: 11, color: A.textMuted, padding: "8px 2px", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span>
            No stocks match this VCS filter right now ({loadedCount} daily charts evaluated).
          </span>
          {mode !== "all60" && (
            <button
              type="button"
              onClick={() => onMode?.("all60")}
              style={{
                background: "transparent",
                border: `1px solid ${VCS_ACCENT}`,
                color: VCS_ACCENT,
                borderRadius: 6,
                padding: "2px 8px",
                fontSize: 10.5,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Show 60+ Developing &amp; Critical
            </button>
          )}
          {hlOnly && (
            <button
              type="button"
              onClick={() => onToggleHlOnly?.()}
              style={{
                background: "transparent",
                border: `1px solid ${A.border}`,
                color: A.textDim,
                borderRadius: 6,
                padding: "2px 8px",
                fontSize: 10.5,
                cursor: "pointer",
              }}
            >
              Include Lower-Low (LL)
            </button>
          )}
        </div>
      ) : (
        <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 300px)", overflowY: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
              <tr>
                {col("t", "Ticker", "Sort by ticker", "left")}
                {col("vcsScore", "VCS", "Volatility Contraction Score (0–100): 80+ Critical (#00E676), 60–80 Developing (#2962FF), <60 Expansion", "left")}
                {col("rankScore", "State", "Breakout & coil state (sorted by composite VCS rank score)", "left")}
                {col("daysTight", "Tight", "Consecutive sessions with smoothed physics ≥ 70")}
                {col("hlSort", "Struct", "Higher-Low structure check (13d low ≥ prior 63d base low; LL incurs ×0.75 penalty)", "left")}
                {col("ratioATR", "ATR×", "13d / 63d True Range SMA ratio (lower = tighter price range)")}
                {col("ratioStd", "Std×", "13d / 63d Close population StDev ratio (lower = tighter closes)")}
                {col("volRatio", "Vol×", "5d / 50d Volume SMA ratio (lower = stronger volume dry-up)")}
                {col("efficiency", "Eff", "Kaufman Efficiency Ratio over 13d (lower = sideways coil, higher = trending penalty)")}
                {col("distToBo", "Range (13d)", "13d consolidation $low–$high, range%, and distance to breakout high (sorted by Dist to BO%)", "right")}
                {col("px", "Px", "Live or last close price")}
                {col("chg", "Chg%", "Live or session % change")}
                {col("zvr", "ZVR", "Zanger Volume Ratio vs 10d intraday profile (≥1.5× confirms breakout)")}
                {col("rs", "RS", "Relative Strength rank (1–99)")}
                {col("layer", "Layer", "ThemePulse chain layer / industry", "left")}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const on = chartTicker === r.t;
                const s = r.s || stockMap?.[r.t];
                const scoreCol = vcsScoreColor(r.vcsScore);
                const st = stateBadgeStyle(r, A);
                const deltaVal = r.delta;
                const deltaUp = deltaVal != null && deltaVal > 0.05;
                const deltaDn = deltaVal != null && deltaVal < -0.05;
                const nearBo = !r.breakingOut && r.distToBo != null && r.distToBo >= 0 && r.distToBo <= 2.0;

                const pillarTip = [
                  r.ratioATR != null ? `ATR× ${r.ratioATR.toFixed(2)}` : null,
                  r.ratioStd != null ? `Std× ${r.ratioStd.toFixed(2)}` : null,
                  r.volRatio != null ? `Vol× ${r.volRatio.toFixed(2)}` : null,
                  r.efficiency != null ? `Eff ${r.efficiency.toFixed(2)}` : null,
                  r.smoothPhysics != null ? `SmoothPhys ${r.smoothPhysics.toFixed(1)}` : null,
                  `Rank ${r.rankScore.toFixed(1)}`,
                ].filter(Boolean).join(" · ");

                return (
                  <tr
                    key={r.t}
                    data-nav={r.t}
                    data-nav-tf="D"
                    className={on ? "tp-click-row tp-row-active" : "tp-click-row"}
                    onClick={() => onRowClick?.(r)}
                    style={{
                      cursor: "pointer",
                      background: on ? A.bgHover : "transparent",
                      boxShadow: on ? `inset 2px 0 0 ${VCS_ACCENT}` : "none",
                    }}
                  >
                    {/* Ticker */}
                    <td style={std("left", { whiteSpace: "nowrap" })}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                        <WatchMiniBtn
                          t={r.t}
                          active={wlSet?.has?.(r.t)}
                          onToggle={onToggleWatch}
                          A={A}
                        />
                        <FlagButton t={r.t} A={A} />
                        <span style={{ color: on ? VCS_ACCENT : A.text, fontWeight: 700, fontFamily: MONO }}>
                          {r.t}
                        </span>
                        {r.srcTag ? (
                          <span
                            title={r.srcTag === "P" ? "In Portfolio" : "In Watchlist"}
                            style={{
                              fontSize: 9,
                              fontWeight: 800,
                              fontFamily: MONO,
                              color: r.srcTag === "P" ? "#fbbf24" : (A.cyan || "#38bdf8"),
                              border: `1px solid ${r.srcTag === "P" ? "#fbbf2455" : `${A.cyan || "#38bdf8"}55`}`,
                              borderRadius: 3,
                              padding: "0 3px",
                              lineHeight: "13px",
                            }}
                          >
                            {r.srcTag}
                          </span>
                        ) : null}
                        <TierMark t={r.t} />
                        <SetupGradePill A={A} evalObj={r.gradeEval} onInspect={onInspectGrade} />
                        <EarningsBadge s={s} />
                        <RslDot tip={r.rsl} A={A} />
                      </div>
                    </td>

                    {/* VCS Score pill + delta */}
                    <td style={std("left", { whiteSpace: "nowrap" })} title={pillarTip}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <span
                          style={{
                            display: "inline-block",
                            padding: "1px 6px",
                            borderRadius: 4,
                            fontSize: 11,
                            fontWeight: 800,
                            fontFamily: MONO,
                            color: scoreCol,
                            background: `${scoreCol}22`,
                            border: `1px solid ${scoreCol}77`,
                            minWidth: 34,
                            textAlign: "center",
                          }}
                        >
                          {r.vcsScore != null ? r.vcsScore.toFixed(0) : "—"}
                        </span>
                        {deltaUp || deltaDn ? (
                          <span
                            title={`1-session VCS change: ${deltaVal > 0 ? "+" : ""}${deltaVal.toFixed(1)}`}
                            style={{
                              fontFamily: MONO,
                              fontSize: 9.5,
                              fontWeight: 700,
                              color: deltaUp ? VCS_COLORS.high : A.red,
                            }}
                          >
                            {deltaUp ? "▲" : "▼"}{Math.abs(deltaVal).toFixed(0)}
                          </span>
                        ) : (
                          <span style={{ fontFamily: MONO, fontSize: 9.5, color: A.textMuted }}>·</span>
                        )}
                      </div>
                    </td>

                    {/* State badge */}
                    <td style={std("left", { whiteSpace: "nowrap" })} title={st.tip}>
                      <span
                        style={{
                          display: "inline-block",
                          padding: "1px 5.5px",
                          borderRadius: 4,
                          fontSize: 9.5,
                          fontWeight: 800,
                          letterSpacing: 0.25,
                          fontFamily: MONO,
                          color: st.color,
                          background: st.bg,
                          border: `1px solid ${st.border}`,
                        }}
                      >
                        {st.label}
                      </span>
                    </td>

                    {/* Tight */}
                    <td
                      title={r.daysTight > 0 ? `${r.daysTight} consecutive tight sessions (+${r.consistencyScore} consistency bonus)` : "0 tight sessions"}
                      style={std("right", {
                        fontFamily: MONO,
                        fontWeight: (r.daysTight ?? 0) >= 5 ? 800 : (r.daysTight ?? 0) >= 2 ? 700 : 400,
                        color: (r.daysTight ?? 0) >= 5 ? VCS_COLORS.high : (r.daysTight ?? 0) >= 2 ? A.text : A.textMuted,
                        whiteSpace: "nowrap",
                      })}
                    >
                      {r.daysTight != null && r.daysTight > 0 ? `${r.daysTight}d` : "—"}
                    </td>

                    {/* Struct */}
                    <td style={std("left", { whiteSpace: "nowrap" })}>
                      {r.isHigherLow == null ? (
                        <span style={{ color: A.textMuted, fontFamily: MONO }}>—</span>
                      ) : r.isHigherLow ? (
                        <span
                          title="Higher-Low structure intact (13d low ≥ prior 63d base low)"
                          style={{
                            fontFamily: MONO,
                            fontSize: 10,
                            fontWeight: 700,
                            color: VCS_COLORS.high,
                          }}
                        >
                          ✓ HL
                        </span>
                      ) : (
                        <span
                          title="Lower-Low structure — VCS score penalized by ×0.75"
                          style={{
                            fontFamily: MONO,
                            fontSize: 10,
                            fontWeight: 700,
                            color: "#fbbf24",
                          }}
                        >
                          LL ×0.75
                        </span>
                      )}
                    </td>

                    {/* Pillar breakdown: ATR× / Std× / Vol× / Eff */}
                    <td
                      title="13d / 63d True Range SMA ratio (lower = tighter range)"
                      style={std("right", {
                        fontFamily: MONO,
                        fontSize: 10.5,
                        fontWeight: r.ratioATR != null && r.ratioATR <= 0.65 ? 700 : 400,
                        color: r.ratioATR == null ? A.textMuted : r.ratioATR <= 0.65 ? VCS_COLORS.high : r.ratioATR <= 0.85 ? A.text : A.textMuted,
                      })}
                    >
                      {fmtRatio(r.ratioATR)}
                    </td>
                    <td
                      title="13d / 63d population Close StDev ratio (lower = tighter closes)"
                      style={std("right", {
                        fontFamily: MONO,
                        fontSize: 10.5,
                        fontWeight: r.ratioStd != null && r.ratioStd <= 0.65 ? 700 : 400,
                        color: r.ratioStd == null ? A.textMuted : r.ratioStd <= 0.65 ? VCS_COLORS.high : r.ratioStd <= 0.85 ? A.text : A.textMuted,
                      })}
                    >
                      {fmtRatio(r.ratioStd)}
                    </td>
                    <td
                      title="5d / 50d Volume SMA ratio (lower = stronger volume dry-up)"
                      style={std("right", {
                        fontFamily: MONO,
                        fontSize: 10.5,
                        fontWeight: r.volRatio != null && r.volRatio <= 0.7 ? 700 : 400,
                        color: r.volRatio == null ? A.textMuted : r.volRatio <= 0.7 ? VCS_COLORS.high : r.volRatio <= 0.9 ? A.text : A.textMuted,
                      })}
                    >
                      {fmtRatio(r.volRatio)}
                    </td>
                    <td
                      title="Kaufman Efficiency over 13d (0 = flat sideways coil, 1 = straight trend)"
                      style={std("right", {
                        fontFamily: MONO,
                        fontSize: 10.5,
                        fontWeight: r.efficiency != null && r.efficiency <= 0.2 ? 700 : 400,
                        color: r.efficiency == null ? A.textMuted : r.efficiency <= 0.2 ? (A.cyan || "#38bdf8") : r.efficiency >= 0.45 ? "#fbbf24" : A.textDim,
                      })}
                    >
                      {fmtEff(r.efficiency)}
                    </td>

                    {/* Range (13d): $low–$high, range%, Dist to BO% */}
                    <td
                      title={
                        r.rangeLow != null && r.rangeHigh != null
                          ? `13d Range: ${fmtPx(r.rangeLow)}–${fmtPx(r.rangeHigh)} (${r.rangePct != null ? `${r.rangePct.toFixed(1)}%` : "—"} wide) · Dist to BO: ${r.distToBo != null ? `${r.distToBo.toFixed(2)}%` : "—"}`
                          : undefined
                      }
                      style={std("right", { fontFamily: MONO, whiteSpace: "nowrap" })}
                    >
                      {r.rangeLow != null && r.rangeHigh != null ? (
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                          <span style={{ color: A.textDim, fontSize: 10.5 }}>
                            {fmtPx(r.rangeLow)}–{fmtPx(r.rangeHigh)}
                          </span>
                          {r.rangePct != null && (
                            <span
                              style={{
                                fontSize: 9.5,
                                color: r.rangePct <= 6 ? VCS_COLORS.high : A.textMuted,
                                fontWeight: r.rangePct <= 6 ? 700 : 500,
                              }}
                            >
                              ({r.rangePct.toFixed(1)}%)
                            </span>
                          )}
                          {r.breakingOut ? (
                            <span
                              style={{
                                padding: "0.5px 4.5px",
                                borderRadius: 3,
                                fontSize: 9.5,
                                fontWeight: 800,
                                color: VCS_COLORS.high,
                                background: `${VCS_COLORS.high}22`,
                                border: `1px solid ${VCS_COLORS.high}66`,
                              }}
                            >
                              {r.distToBo != null && r.distToBo < 0 ? `BO +${Math.abs(r.distToBo).toFixed(1)}%` : "BO"}
                            </span>
                          ) : r.distToBo != null ? (
                            <span
                              style={{
                                padding: nearBo ? "0.5px 4.5px" : 0,
                                borderRadius: 3,
                                fontSize: 9.5,
                                fontWeight: nearBo ? 800 : 500,
                                color: nearBo ? "#fbbf24" : A.textMuted,
                                background: nearBo ? "#fbbf241f" : "transparent",
                                border: nearBo ? "1px solid #fbbf2466" : "none",
                              }}
                            >
                              {r.distToBo.toFixed(1)}%
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <span style={{ color: A.textMuted }}>—</span>
                      )}
                    </td>

                    {/* Px */}
                    <td style={std("right", { fontFamily: MONO, color: A.text, whiteSpace: "nowrap" })}>
                      {fmtPx(r.px)}
                    </td>

                    {/* Chg% */}
                    <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: pc(r.chg), whiteSpace: "nowrap" })}>
                      {fmtSignedPct(r.chg, 1)}
                    </td>

                    {/* ZVR */}
                    <td
                      style={std("right", {
                        fontFamily: MONO,
                        color: r.zvr == null ? A.textMuted : r.zvr >= 2 ? "#fbbf24" : r.zvr >= 1.5 ? A.green : A.textDim,
                        fontWeight: (r.zvr ?? 0) >= 1.5 ? 700 : 400,
                        whiteSpace: "nowrap",
                      })}
                    >
                      {r.zvr != null ? `${r.zvr.toFixed(1)}×` : "—"}
                    </td>

                    {/* RS */}
                    <td
                      style={std("right", {
                        fontFamily: MONO,
                        fontWeight: 700,
                        color: r.rs >= 90 ? A.green : r.rs >= 70 ? A.yellow : r.rs != null ? A.red : A.textMuted,
                      })}
                    >
                      {r.rs ?? "—"}
                    </td>

                    {/* Layer */}
                    <td style={std("left", { fontSize: 10.5, maxWidth: 145, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}>
                      <LayerLink r={r} A={A} onLayer={onLayer} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default VcsScannerView;
