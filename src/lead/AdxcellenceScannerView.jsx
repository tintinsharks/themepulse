// Dedicated Dr. Charles Schaap ADXcellence Scanner View:
// Surfaces ADXpress™ (early momentum emergence) & ADXtender™ (20 EMA trend continuation)
// with Weekly -> Daily Fractal alignment, 6-rule Schaap checklist, and exact Trigger / Pivot-Low Stop / Risk%.

import { useMemo, useState } from "react";
import { ADX_MODES } from "./adxcellenceMath.js";
import {
  EarningsBadge,
  FlagButton,
  LayerLink,
  MONO,
  RslDot,
  TierMark,
  td,
  th,
} from "./core.jsx";

const ADX_ACCENT = "#f59e0b";

const fmtSignedPct = (v, d = 1) =>
  v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(d)}%`;

const fmtPx = (v) =>
  v == null || !Number.isFinite(v) ? "—" : v >= 1000 ? `$${Math.round(v)}` : `$${v.toFixed(2)}`;

function formatRuleChecklist(r) {
  const lines = [
    `${r.type} (${r.status}) · Score ${r.score}/100 · ${r.source === "ohlc" ? "Exact Wilder DMI(13,8)" : "Pre-screen proxy"}`,
  ];
  if (r.fractalDetail) lines.push(`⚡ ${r.fractalDetail}`);
  if (Array.isArray(r.rules)) {
    for (const rule of r.rules) {
      lines.push(`${rule.ok ? "✓" : "○"} ${rule.id ? `${rule.id}. ` : ""}${rule.label} — ${rule.detail}`);
    }
  }
  if (r.weeklyAdx != null) {
    lines.push(`Weekly DMI(13,8): W-ADX ${r.weeklyAdx} · W+DI ${r.weeklyPlusDi ?? "—"}`);
  }
  return lines.join("\n");
}

export function AdxcellenceScannerView({
  A,
  mode,
  onMode,
  counts,
  rows,
  sort,
  onSort,
  hydrating = false,
  hydratedCount = 0,
  hydrateTotal = 0,
  chartTicker,
  onTicker,
  onLayer,
  stockMap,
  wlSet,
  onToggleWatch,
}) {
  const [onlyRs85, setOnlyRs85] = useState(false);
  const [onlyBlueDot, setOnlyBlueDot] = useState(false);
  const [onlyTriggered, setOnlyTriggered] = useState(false);

  const visibleRows = useMemo(() => {
    return (rows || []).filter((r) => {
      if (onlyRs85 && (r.rs ?? 0) < 85) return false;
      if (onlyBlueDot && !r.blueDot) return false;
      if (onlyTriggered && r.status !== "TRIGGERED") return false;
      return true;
    });
  }, [rows, onlyRs85, onlyBlueDot, onlyTriggered]);

  const pillBtn = (active, accent) => ({
    background: active ? `${accent}22` : "transparent",
    border: `1px solid ${active ? accent : A.border}`,
    color: active ? accent : A.textDim,
    borderRadius: 6,
    padding: "3px 8px",
    fontSize: 10.5,
    fontWeight: active ? 800 : 600,
    fontFamily: MONO,
    cursor: "pointer",
    whiteSpace: "nowrap",
  });

  const col = (k, label, title, align = "right") => (
    <th
      key={k}
      onClick={() => onSort?.(k)}
      title={title}
      style={{
        ...th(A, align),
        cursor: "pointer",
        userSelect: "none",
        color: sort?.k === k ? A.text : A.textMuted,
        padding: "5px 5px",
        fontSize: 10,
      }}
    >
      {label}
      {sort?.k === k ? (sort.d < 0 ? " ▼" : " ▲") : ""}
    </th>
  );

  const std = (align = "right", extra = {}) => ({
    ...td(A, align),
    padding: "5px 5px",
    fontSize: 11,
    ...extra,
  });

  const pc = (v) => (v == null ? A.textMuted : v > 0 ? A.green : v < 0 ? A.red : A.textMuted);

  return (
    <div>
      {/* Top Mode & Focus Controls */}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6, marginBottom: 8 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
          {ADX_MODES.map(([k, label, tip]) => {
            const active = mode === k;
            const colAcc = k === "adxpress" ? A.green : k === "adxtender" ? (A.cyan || "#38bdf8") : k === "fractal" ? "#c084fc" : ADX_ACCENT;
            return (
              <button
                key={k}
                type="button"
                onClick={() => onMode?.(k)}
                title={tip}
                style={{
                  ...pillBtn(active, colAcc),
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
              >
                <span>{label}</span>
                <span style={{ fontSize: 10, opacity: 0.8 }}>{counts?.[k] ?? 0}</span>
              </button>
            );
          })}
        </div>

        <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            onClick={() => setOnlyTriggered((v) => !v)}
            title="Show only triggered pivot-low reversals up (hides coiled setups waiting for breakout)"
            style={pillBtn(onlyTriggered, A.green)}
          >
            ⚡ Triggered
          </button>
          <button
            type="button"
            onClick={() => setOnlyRs85((v) => !v)}
            title="Tighten from broader RS ≥ 70 momentum universe to RS ≥ 85 leaders"
            style={pillBtn(onlyRs85, "#fbbf24")}
          >
            RS ≥ 85
          </button>
          <button
            type="button"
            onClick={() => setOnlyBlueDot((v) => !v)}
            title="Show only setups with active RS 🔵 (52-week RS line high)"
            style={pillBtn(onlyBlueDot, "#38bdf8")}
          >
            🔵 RS Only
          </button>
          {hydrateTotal > 0 && (
            <span
              title="Exact Wilder Directional Movement(13,8) Daily + Weekly OHLC verification"
              style={{
                fontSize: 9.5,
                fontFamily: MONO,
                color: hydrating ? (A.cyan || "#38bdf8") : A.green,
                marginLeft: 4,
              }}
            >
              {hydrating
                ? `● verifying DMI(13,8) ${hydratedCount}/${hydrateTotal}`
                : `✓ DMI(13,8) ${counts?.verified ?? 0} verified`}
            </span>
          )}
        </div>
      </div>

      {!visibleRows.length ? (
        <div style={{ fontSize: 11, color: A.textMuted, padding: "10px 2px" }}>
          {hydrating
            ? "Hydrating daily OHLC bars to compute exact Dr. Charles Schaap DMI(13,8) + Weekly fractal alignment…"
            : "No ADXpress / ADXtender setups match the active filters right now."}
        </div>
      ) : (
        <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 280px)", overflowY: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
              <tr>
                {col("t", "Ticker", "Ticker symbol (● = RS Blue Dot 52wH)", "left")}
                <th style={{ ...th(A, "left"), padding: "5px 5px", fontSize: 10 }}>Setup</th>
                {col("score", "Score", "ADXcellence quality score (hover Rules for full 6-point Schaap checklist)")}
                {col("adx", "ADX", "Wilder ADX(13,8) — >15 rising for ADXpress, cooling from >25 for ADXtender")}
                {col("plusDi", "+DI / -DI", "Wilder +DMI(13) vs -DMI(13) — +DI > 25 pivot for ADXpress; -DI never crosses +DI for ADXtender")}
                {col("trigger", "Trigger", "Pivot reversal entry level")}
                {col("stop", "Stop", "Stop-loss placed below pullback/pause price pivot low")}
                {col("riskPct", "Risk%", "Distance from Trigger to Pivot-Low Stop")}
                {col("chg", "Chg%")}
                {col("rs", "RS")}
                {col("adr", "ADR")}
                {col("layer", "Layer", "ThemePulse chain layer", "left")}
              </tr>
            </thead>
            <tbody>
              {visibleRows.slice(0, 120).map((r) => {
                const s = r.stock || stockMap?.[r.t];
                const isSel = chartTicker === r.t;
                const inWl = wlSet?.has?.(r.t);
                const isPress = r.type === "ADXpress";
                const setupCol = isPress ? A.green : (A.cyan || "#38bdf8");
                const isTrig = r.status === "TRIGGERED";
                const tip = formatRuleChecklist(r);

                return (
                  <tr
                    key={r.t}
                    data-nav={r.t}
                    onClick={() => onTicker?.(r.t)}
                    className={isSel ? "tp-click-row tp-row-active" : "tp-click-row"}
                    style={{
                      cursor: "pointer",
                      background: isSel ? A.bgHover : "transparent",
                      boxShadow: isSel ? `inset 2px 0 0 ${ADX_ACCENT}` : "none",
                    }}
                  >
                    <td style={std("left", { whiteSpace: "nowrap" })}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); onToggleWatch?.(r.t); }}
                          title={inWl ? "Remove from watchlist" : "Add to watchlist"}
                          style={{
                            background: inWl ? `${A.green}22` : "transparent",
                            border: `1px solid ${inWl ? A.green : A.border}`,
                            color: inWl ? A.green : A.textMuted,
                            borderRadius: 4,
                            padding: "0 4px",
                            fontSize: 9,
                            fontFamily: MONO,
                            lineHeight: "13px",
                            cursor: "pointer",
                            opacity: inWl ? 1 : 0.45,
                          }}
                        >
                          {inWl ? "W" : "+W"}
                        </button>
                        <FlagButton t={r.t} A={A} />
                        <span style={{ fontFamily: MONO, fontWeight: 700, color: isSel ? ADX_ACCENT : A.text }}>
                          {r.t}
                        </span>
                        <TierMark t={r.t} A={A} />
                        <RslDot tip={r.blueDotTip} A={A} />
                        <EarningsBadge s={s} A={A} />
                      </div>
                    </td>

                    <td title={tip} style={std("left", { whiteSpace: "nowrap" })}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <span
                          style={{
                            fontFamily: MONO,
                            fontSize: 9.5,
                            fontWeight: 800,
                            padding: "1px 5px",
                            borderRadius: 3,
                            color: setupCol,
                            background: `${setupCol}1c`,
                            border: `1px solid ${setupCol}55`,
                          }}
                        >
                          {isPress ? "🚀 ADXpress" : "🎯 ADXtender"}
                        </span>
                        <span
                          style={{
                            fontFamily: MONO,
                            fontSize: 8.5,
                            fontWeight: 800,
                            padding: "0.5px 4px",
                            borderRadius: 3,
                            color: isTrig ? "#fbbf24" : A.textMuted,
                            background: isTrig ? "rgba(251,191,36,0.16)" : "transparent",
                            border: `1px solid ${isTrig ? "rgba(251,191,36,0.55)" : A.border}`,
                          }}
                        >
                          {isTrig ? "TRIG" : "COIL"}
                        </span>
                        {r.isFractal && (
                          <span
                            title={r.fractalDetail || r.fractalTag}
                            style={{
                              fontFamily: MONO,
                              fontSize: 8.5,
                              fontWeight: 800,
                              padding: "0.5px 4px",
                              borderRadius: 3,
                              color: "#c084fc",
                              background: "rgba(192,132,252,0.16)",
                              border: "1px solid rgba(192,132,252,0.55)",
                            }}
                          >
                            ⚡ {r.fractalTag}
                          </span>
                        )}
                      </div>
                    </td>

                    <td title={tip} style={std("right", { fontFamily: MONO, whiteSpace: "nowrap" })}>
                      <span style={{ fontWeight: 800, color: r.score >= 85 ? A.green : r.score >= 72 ? "#fbbf24" : A.text }}>
                        {r.score}
                      </span>
                      <span style={{ fontSize: 9.5, color: A.textMuted, marginLeft: 3 }}>
                        {r.source === "ohlc" ? `${r.rulesPassed}/6` : "~"}
                      </span>
                    </td>

                    <td title={tip} style={std("right", { fontFamily: MONO, fontWeight: 700, color: (r.adx ?? 0) >= 25 ? "#fbbf24" : (r.adx ?? 0) >= 15 ? A.green : A.textMuted })}>
                      {r.adx != null ? r.adx.toFixed(1) : "—"}
                    </td>

                    <td title={tip} style={std("right", { fontFamily: MONO, whiteSpace: "nowrap" })}>
                      {r.plusDi != null && r.minusDi != null ? (
                        <>
                          <span style={{ color: r.plusDi >= 25 ? A.green : A.text, fontWeight: 700 }}>{r.plusDi.toFixed(0)}</span>
                          <span style={{ color: A.textMuted }}>/</span>
                          <span style={{ color: A.red, opacity: 0.85 }}>{r.minusDi.toFixed(0)}</span>
                        </>
                      ) : (
                        <span style={{ color: A.textMuted }}>—</span>
                      )}
                    </td>

                    <td style={std("right", { fontFamily: MONO, color: A.text, fontWeight: 600 })}>
                      {fmtPx(r.trigger)}
                    </td>

                    <td style={std("right", { fontFamily: MONO, color: A.red })}>
                      {fmtPx(r.stop)}
                    </td>

                    <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: (r.riskPct ?? 99) <= 5 ? A.green : (r.riskPct ?? 99) <= 7.5 ? "#fbbf24" : A.red })}>
                      {r.riskPct != null ? `-${r.riskPct.toFixed(1)}%` : "—"}
                    </td>

                    <td style={std("right", { fontFamily: MONO, fontWeight: 600, color: pc(r.chg) })}>
                      {fmtSignedPct(r.chg)}
                    </td>

                    <td style={std("right", { fontFamily: MONO, fontWeight: (r.rs ?? 0) >= 85 ? 700 : 500, color: (r.rs ?? 0) >= 90 ? "#fbbf24" : A.text })}>
                      {r.rs ?? "—"}
                    </td>

                    <td style={std("right", { fontFamily: MONO, color: A.textDim })}>
                      {r.adr != null ? `${r.adr.toFixed(1)}%` : "—"}
                    </td>

                    <td style={std("left", { maxWidth: 155, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}>
                      <LayerLink t={r.t} name={r.layer} st={r.layerSt} onLayer={onLayer} A={A} />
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

export default AdxcellenceScannerView;
