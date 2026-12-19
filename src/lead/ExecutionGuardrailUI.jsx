// Shared compact UI primitives for Execution Guardrails & Market-Regime Lock.
// Used in Scanner.jsx, FocusCockpitDrawer.jsx, and FlaggedTab (core.jsx).

import { useMemo } from "react";
import { evaluateMarketGuardrail } from "./executionGuardrails.js";
import { evaluateSectorStrikeZone } from "./expectancyMath.js";

const MONO = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

export function MarketGuardrailBanner({ A, brief, breadth = null, compact = false }) {
  const g = useMemo(() => evaluateMarketGuardrail(brief, breadth), [brief, breadth]);
  if (!g.hasData || g.severity === "green") return null;

  const accent =
    g.severity === "trap"
      ? A.red
      : g.severity === "red"
      ? "#ef4444"
      : A.yellow || "#f59e0b";
  const bg =
    g.severity === "trap"
      ? "rgba(239,68,68,0.16)"
      : g.severity === "red"
      ? "rgba(239,68,68,0.10)"
      : "rgba(245,158,11,0.11)";

  return (
    <div
      role="status"
      title={
        g.damagedTickers.length
          ? `Damaged leaders (${g.leaderDamageCount}): ${g.damagedTickers.join(", ")}`
          : g.detail
      }
      style={{
        display: "flex",
        alignItems: "center",
        gap: "4px 10px",
        flexWrap: "wrap",
        padding: compact ? "6px 10px" : "7px 12px",
        marginBottom: compact ? 8 : 10,
        borderRadius: 7,
        background: bg,
        border: `1px solid ${accent}66`,
        borderLeft: `3px solid ${accent}`,
        fontSize: compact ? 10.5 : 11,
        lineHeight: 1.35,
      }}
    >
      <span style={{ fontWeight: 800, color: accent, fontFamily: MONO, letterSpacing: 0.2 }}>
        {g.headline}
      </span>
      <span style={{ color: A.textDim, fontFamily: MONO, fontSize: compact ? 10 : 10.5 }}>
        {g.detail}
      </span>
      {g.stamp && (
        <span style={{ marginLeft: "auto", color: A.textMuted, fontFamily: MONO, fontSize: 9.5 }}>
          {g.stamp}
        </span>
      )}
    </div>
  );
}

export function ExecFlagBadge({ A, exec }) {
  if (!exec) return <span style={{ color: A.textMuted, fontFamily: MONO, fontSize: 10 }}>—</span>;

  const amber = A.yellow || "#f59e0b";
  const toneColor = (t) =>
    t === "green" ? A.green : t === "red" ? A.red : t === "amber" ? amber : A.textMuted;

  const c = toneColor(exec.statusTone);
  const extraCount = exec.flags.length > 1 ? exec.flags.length - 1 : 0;

  return (
    <span
      title={exec.tooltip}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 3,
        padding: "1px 5px",
        borderRadius: 4,
        fontSize: 9.5,
        fontWeight: exec.statusTone === "muted" ? 600 : 700,
        fontFamily: MONO,
        color: c,
        background: exec.statusTone === "muted" ? "transparent" : `${c}1a`,
        border: `1px solid ${exec.statusTone === "muted" ? A.border : `${c}55`}`,
        whiteSpace: "nowrap",
      }}
    >
      <span>{exec.shortLabel}</span>
      {extraCount > 0 && !exec.volConfirmed && (
        <span style={{ opacity: 0.8, fontSize: 8.5 }}>+{extraCount}</span>
      )}
    </span>
  );
}

export function ConfirmedOnlyBtn({ A, active, count, total, onToggle }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      title="Show only institutional volume-confirmed setups (ZVR ≥ 1.3×, CR ≥ 75%, no GAP FADE / THIN VOL / CHASE / WEAK CR flags)"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        background: active ? `${A.green}20` : "transparent",
        border: `1px solid ${active ? A.green : A.border}`,
        color: active ? A.green : A.textDim,
        borderRadius: 6,
        padding: "2px 8px",
        fontSize: 11,
        fontWeight: active ? 700 : 600,
        fontFamily: MONO,
        cursor: "pointer",
        whiteSpace: "nowrap",
      }}
    >
      <span>✅ Confirmed Only</span>
      {typeof count === "number" && (
        <span style={{ fontSize: 10, opacity: 0.85 }}>
          {typeof total === "number" ? `(${count}/${total})` : `(${count})`}
        </span>
      )}
    </button>
  );
}

function strikeTone(A, tier) {
  const amber = A.yellow || "#f59e0b";
  if (tier === "strike") return { color: A.green, bg: `${A.green}1a`, border: `${A.green}55`, icon: "🎯" };
  if (tier === "bleed") return { color: A.red, bg: "rgba(239,68,68,0.14)", border: "rgba(239,68,68,0.55)", icon: "🚫" };
  if (tier === "dead") return { color: amber, bg: "rgba(245,158,11,0.14)", border: "rgba(245,158,11,0.55)", icon: "⚠️" };
  return { color: A.textMuted, bg: "transparent", border: A.border, icon: "•" };
}

/** Compact pill showing whether a ticker's sector is in your A+ Strike Zone, HC Churn, 2-Strike, or Bleed. */
export function SectorStrikePill({ A, sector, industry, ticker, hideNeutral = false }) {
  const info = useMemo(
    () => evaluateSectorStrikeZone({ sector, industry, ticker }),
    [sector, industry, ticker]
  );
  if (!info || (hideNeutral && info.tier === "neutral")) return null;
  const t = strikeTone(A, info.tier);
  return (
    <span
      title={`${info.headline}\n${info.detail}\n${info.guidance}`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 3,
        padding: "1px 6px",
        borderRadius: 4,
        fontSize: 9.5,
        fontWeight: 700,
        fontFamily: MONO,
        color: t.color,
        background: t.bg,
        border: `1px solid ${t.border}`,
        whiteSpace: "nowrap",
        flexShrink: 0,
        letterSpacing: 0.2,
      }}
    >
      <span>{t.icon}</span>
      <span>{info.badge}</span>
    </span>
  );
}

/**
 * Pre-trade guardrail banner rendered in the Chart TRADE calculator (and for
 * Bleed / 2-Strike / HC Churn warnings right on the chart header).
 */
export function TradeStrikeGuardrailBanner({
  A,
  sector,
  industry,
  ticker,
  warningsOnly = false,
  compact = false,
}) {
  const info = useMemo(
    () => evaluateSectorStrikeZone({ sector, industry, ticker }),
    [sector, industry, ticker]
  );
  if (!info) return null;
  if (warningsOnly && info.tier !== "bleed" && info.tier !== "dead") return null;

  const t = strikeTone(A, info.tier);
  return (
    <div
      role="status"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "4px 10px",
        flexWrap: "wrap",
        padding: compact ? "5px 10px" : "6px 12px",
        marginBottom: compact ? 6 : 8,
        borderRadius: 6,
        background: t.bg,
        border: `1px solid ${t.border}`,
        borderLeft: `3px solid ${t.color}`,
        fontSize: compact ? 10 : 10.5,
        lineHeight: 1.35,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontWeight: 800, color: t.color, fontFamily: MONO, letterSpacing: 0.2 }}>
          {t.icon} {info.headline}
        </span>
        <span style={{ color: A.textDim, fontFamily: MONO }}>
          {info.detail}
        </span>
      </div>
      <span style={{ color: A.textMuted, fontSize: compact ? 10 : 10.5 }}>
        {info.guidance}
      </span>
    </div>
  );
}
