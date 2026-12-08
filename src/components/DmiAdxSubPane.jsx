// Pure-SVG Directional Movement (13, 8) + ADX sub-pane for ChartPanelInline.
// Matches Dr. Charles Schaap's ADXcellence chart layout:
//   - +DMI(13): green solid line
//   - -DMI(13): red dotted line
//   - ADX(8):   bold amber/gold line
//   - Dashed horizontal thresholds at 15 (ADXpress floor) and 25 (+DMI / ADXtender power)
//   - Live setup badge (ADXpress / ADXtender + W->D Fractal) & hover crosshair readout.

import { useMemo, useState } from "react";
import { analyzeAdxcellenceBars, computeDmiAdx } from "../lead/adxcellenceMath.js";

const MONO = "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace";

export function DmiAdxSubPane({ bars, dailyBars = null, visibleCount = 168, A, height = 96 }) {
  const [hoverIdx, setHoverIdx] = useState(null);

  const computed = useMemo(() => {
    if (!Array.isArray(bars) || bars.length < 25) return null;
    const dmi = computeDmiAdx(bars, 13, 8);
    if (!dmi) return null;

    const start = Math.max(0, bars.length - visibleCount);
    const sliceBars = bars.slice(start);
    const pdi = dmi.plusDi.slice(start);
    const mdi = dmi.minusDi.slice(start);
    const adx = dmi.adx.slice(start);

    let yMax = 45;
    for (let i = 0; i < sliceBars.length; i++) {
      if (pdi[i] != null && pdi[i] > yMax) yMax = pdi[i];
      if (mdi[i] != null && mdi[i] > yMax) yMax = mdi[i];
      if (adx[i] != null && adx[i] > yMax) yMax = adx[i];
    }
    yMax = Math.min(80, Math.ceil((yMax + 4) / 5) * 5);

    const W = 720;
    const H = height - 22;
    const padL = 8;
    const padR = 44;
    const padT = 6;
    const padB = 6;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const xOf = (i) => padL + ((i + 0.5) / Math.max(1, sliceBars.length)) * plotW;
    const yOf = (v) => padT + (1 - Math.max(0, Math.min(yMax, v)) / yMax) * plotH;

    const toPath = (arr) => {
      let d = "";
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] == null) continue;
        d += `${d ? "L" : "M"}${xOf(i).toFixed(1)},${yOf(arr[i]).toFixed(1)}`;
      }
      return d;
    };

    // Evaluate Schaap ADXpress / ADXtender + W->D fractal on daily bars
    const adxAnalysis = Array.isArray(dailyBars) && dailyBars.length >= 35
      ? analyzeAdxcellenceBars(dailyBars)
      : (bars.length >= 35 ? analyzeAdxcellenceBars(bars) : null);

    return {
      W,
      H,
      padL,
      padR,
      padT,
      plotW,
      plotH,
      yMax,
      sliceBars,
      pdi,
      mdi,
      adx,
      xOf,
      yOf,
      pdiPath: toPath(pdi),
      mdiPath: toPath(mdi),
      adxPath: toPath(adx),
      latest: dmi.latest,
      adxAnalysis,
    };
  }, [bars, dailyBars, visibleCount, height]);

  if (!computed) return null;

  const { latest, adxAnalysis } = computed;
  const hIdx = hoverIdx != null && hoverIdx >= 0 && hoverIdx < computed.sliceBars.length ? hoverIdx : null;
  const dispAdx = hIdx != null ? computed.adx[hIdx] : latest.adx;
  const dispPdi = hIdx != null ? computed.pdi[hIdx] : latest.plusDi;
  const dispMdi = hIdx != null ? computed.mdi[hIdx] : latest.minusDi;
  const dispDate = hIdx != null ? String(computed.sliceBars[hIdx]?.date || "").slice(0, 10) : null;

  const primary = adxAnalysis?.primary;
  const ruleTip = primary
    ? [
      `${primary.type} (${primary.status}) · ${primary.rulesPassed}/6 Schaap rules`,
      ...(adxAnalysis.fractalDetail ? [`⚡ ${adxAnalysis.fractalDetail}`] : []),
      ...(primary.rules || []).map((r) => `${r.ok ? "✓" : "○"} ${r.id}. ${r.label} — ${r.detail}`),
      `Trigger $${primary.trigger} · Pivot-Low Stop $${primary.stop} (-${primary.riskPct}%)`,
    ].join("\n")
    : "";

  const slopeArrow = latest.adxSlope == null ? "" : latest.adxSlope > 0.15 ? "↗" : latest.adxSlope < -0.15 ? "↘" : "→";

  return (
    <div
      style={{
        borderTop: `1px solid ${A.border}`,
        background: A.bg,
        padding: "2px 10px 4px",
        flexShrink: 0,
      }}
    >
      {/* Compact Legend & Active Schaap Setup Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          fontSize: 10,
          fontFamily: MONO,
          height: 20,
          overflow: "hidden",
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}>
          <span style={{ color: A.textMuted, fontWeight: 700 }}>DMI(13,8)</span>
          <span style={{ color: "#f59e0b", fontWeight: 800 }}>
            ADX {dispAdx != null ? dispAdx.toFixed(1) : "—"}{hIdx == null ? slopeArrow : ""}
          </span>
          <span style={{ color: A.green, fontWeight: 700 }}>
            +DI {dispPdi != null ? dispPdi.toFixed(1) : "—"}
          </span>
          <span style={{ color: A.red, fontWeight: 600 }}>
            -DI {dispMdi != null ? dispMdi.toFixed(1) : "—"}
          </span>
          {dispDate && <span style={{ color: A.textMuted }}>· {dispDate}</span>}
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 5, whiteSpace: "nowrap" }}>
          {primary?.matched && (
            <span
              title={ruleTip}
              style={{
                fontSize: 9.5,
                fontWeight: 800,
                padding: "0.5px 5px",
                borderRadius: 3,
                color: primary.type === "ADXpress" ? A.green : (A.cyan || "#38bdf8"),
                background: primary.type === "ADXpress" ? `${A.green}1c` : "rgba(56,189,248,0.16)",
                border: `1px solid ${primary.type === "ADXpress" ? `${A.green}66` : "rgba(56,189,248,0.55)"}`,
              }}
            >
              {primary.type === "ADXpress" ? "🚀 ADXpress" : "🎯 ADXtender"} {primary.rulesPassed}/6 · {primary.status === "TRIGGERED" ? "TRIG" : "COIL"}
              {primary.stop ? ` · Stop $${primary.stop} (-${primary.riskPct}%)` : ""}
            </span>
          )}
          {adxAnalysis?.isFractal && (
            <span
              title={adxAnalysis.fractalDetail}
              style={{
                fontSize: 9,
                fontWeight: 800,
                padding: "0.5px 5px",
                borderRadius: 3,
                color: "#c084fc",
                background: "rgba(192,132,252,0.16)",
                border: "1px solid rgba(192,132,252,0.55)",
              }}
            >
              ⚡ {adxAnalysis.fractalTag}
            </span>
          )}
        </div>
      </div>

      {/* SVG Plot */}
      <svg
        viewBox={`0 0 ${computed.W} ${computed.H}`}
        preserveAspectRatio="none"
        style={{ width: "100%", height: computed.H, display: "block", cursor: "crosshair" }}
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * computed.W;
          const idx = Math.floor(((relX - computed.padL) / Math.max(1, computed.plotW)) * computed.sliceBars.length);
          if (idx >= 0 && idx < computed.sliceBars.length) setHoverIdx(idx);
          else setHoverIdx(null);
        }}
      >
        {/* Reference lines at 15 (ADXpress floor) and 25 (+DMI / ADXtender power) */}
        {[15, 25].map((lvl) => {
          const y = computed.yOf(lvl);
          return (
            <g key={lvl}>
              <line
                x1={computed.padL}
                x2={computed.W - computed.padR}
                y1={y}
                y2={y}
                stroke={lvl === 25 ? "rgba(245,158,11,0.35)" : A.border}
                strokeDasharray="3,3"
                strokeWidth={1}
              />
              <text
                x={computed.W - computed.padR + 4}
                y={y + 3}
                fill={lvl === 25 ? "#f59e0b" : A.textMuted}
                fontSize={9}
                fontFamily={MONO}
              >
                {lvl}
              </text>
            </g>
          );
        })}

        {/* -DMI (red dotted — exact Dr. Schaap chart convention) */}
        {computed.mdiPath && (
          <path d={computed.mdiPath} fill="none" stroke={A.red} strokeWidth={1.15} strokeDasharray="2,2" opacity={0.85} />
        )}
        {/* +DMI (green solid) */}
        {computed.pdiPath && (
          <path d={computed.pdiPath} fill="none" stroke={A.green} strokeWidth={1.35} />
        )}
        {/* ADX (bold amber/gold) */}
        {computed.adxPath && (
          <path d={computed.adxPath} fill="none" stroke="#f59e0b" strokeWidth={1.85} />
        )}

        {/* Right-edge current ADX label */}
        {latest.adx != null && (
          <text
            x={computed.W - computed.padR + 4}
            y={Math.max(10, Math.min(computed.H - 3, computed.yOf(latest.adx) + 3))}
            fill="#f59e0b"
            fontSize={9.5}
            fontWeight={800}
            fontFamily={MONO}
          >
            {latest.adx.toFixed(0)}
          </text>
        )}

        {/* Hover crosshair */}
        {hIdx != null && (
          <line
            x1={computed.xOf(hIdx)}
            x2={computed.xOf(hIdx)}
            y1={0}
            y2={computed.H}
            stroke={A.textMuted}
            strokeDasharray="2,2"
            strokeWidth={1}
          />
        )}
      </svg>
    </div>
  );
}

export default DmiAdxSubPane;
