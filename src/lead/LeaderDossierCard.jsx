// IronmanSec-inspired Leader Dossier Card + Reusable FactorScoreBar & EmaStackPill:
// Pure presentational components for TML Scanner rows and ChartPanelInline dossiers.

import { useState } from "react";
import { MONO } from "./core.jsx";

export const FACTOR_COLORS = {
  momoRs: "#38bdf8",
  efficiency: "#a78bfa",
  liquidity: "#fbbf24",
  themeBonus: "#4ade80",
};

const FACTOR_DEFS = [
  { key: "momoRs", label: "Tape+RS", short: "Tape+RS", max: 30, color: FACTOR_COLORS.momoRs },
  { key: "efficiency", label: "Efficiency", short: "Eff", max: 20, color: FACTOR_COLORS.efficiency },
  { key: "liquidity", label: "Inst DNA", short: "Inst", max: 25, color: FACTOR_COLORS.liquidity },
  { key: "themeBonus", label: "Theme", short: "Theme", max: 25, color: FACTOR_COLORS.themeBonus },
];

const EMA_TOKEN_COLORS = {
  "10": "#a78bfa",
  "20": "#38bdf8",
  "50": "#fbbf24",
};

function isNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function fmtPx(v) {
  return isNum(v) ? `$${v.toFixed(2)}` : "—";
}

function tierMeta(tier) {
  const norm = String(tier || "").trim().toLowerCase();
  if (norm.startsWith("lead")) return { label: "Leading", color: "#4ade80" };
  if (norm.startsWith("lag")) return { label: "Lagging", color: "#f87171" };
  return { label: "Mediocre", color: "#94a3b8" };
}

function statusMeta(status) {
  const norm = String(status || "").trim().toLowerCase();
  if (norm === "lead" || norm === "leading") return { label: "LEAD", color: "#4ade80" };
  if (norm === "emerg" || norm === "emerging") return { label: "EMERG", color: "#38bdf8" };
  if (norm === "weak" || norm === "weakening") return { label: "WEAK", color: "#fbbf24" };
  if (norm === "brk" || norm === "breaking" || norm === "breakdown") return { label: "BRK", color: "#f87171" };
  if (norm === "lag" || norm === "lagging") return { label: "LAG", color: "#94a3b8" };
  return status ? { label: String(status).toUpperCase(), color: "#94a3b8" } : null;
}

function roc2Meta(roc2) {
  if (roc2 == null) return null;
  if (typeof roc2 === "object") {
    const raw = roc2.label || roc2.signal || roc2.state || roc2.trend || "";
    const norm = String(raw).toLowerCase();
    if (norm.includes("inflect") || norm.includes("accel") || norm.includes("up") || roc2.bullish) {
      return { label: raw || "ROC² ↑", color: "#4ade80" };
    }
    if (norm.includes("roll") || norm.includes("decel") || norm.includes("down") || roc2.rollover) {
      return { label: raw || "ROC² ↘", color: "#f87171" };
    }
    return raw ? { label: String(raw), color: "#94a3b8" } : null;
  }
  if (typeof roc2 === "number" && Number.isFinite(roc2)) {
    if (roc2 > 0.25) return { label: `ROC² +${roc2.toFixed(1)}`, color: "#4ade80" };
    if (roc2 < -0.25) return { label: `ROC² ${roc2.toFixed(1)}`, color: "#f87171" };
    return { label: `ROC² ${roc2.toFixed(1)}`, color: "#94a3b8" };
  }
  const s = String(roc2).trim();
  if (!s) return null;
  const low = s.toLowerCase();
  if (low.includes("inflect") || low.includes("accel") || low.includes("rising") || low.includes("↑") || low.includes("▲")) {
    return { label: s, color: "#4ade80" };
  }
  if (low.includes("roll") || low.includes("decel") || low.includes("fade") || low.includes("↓") || low.includes("↘")) {
    return { label: s, color: "#f87171" };
  }
  return { label: s, color: "#94a3b8" };
}

function normalizeFactorScore(fs) {
  if (!fs || typeof fs !== "object") return null;
  const c = fs.components || fs.parts || fs.breakdown || fs;
  const momoRs = isNum(c.momoRs)
    ? c.momoRs
    : isNum(c.momoRsPts)
      ? c.momoRsPts
      : isNum(c.momo)
        ? c.momo
        : isNum(fs.momoRsPts)
          ? fs.momoRsPts
          : isNum(fs.momoRs)
            ? fs.momoRs
            : 0;
  const efficiency = isNum(c.efficiency)
    ? c.efficiency
    : isNum(c.efficiencyPts)
      ? c.efficiencyPts
      : isNum(c.eff)
        ? c.eff
        : isNum(fs.efficiencyPts)
          ? fs.efficiencyPts
          : isNum(fs.efficiency)
            ? fs.efficiency
            : 0;
  const liquidity = isNum(c.liquidity)
    ? c.liquidity
    : isNum(c.liquidityPts)
      ? c.liquidityPts
      : isNum(c.liq)
        ? c.liq
        : isNum(fs.liquidityPts)
          ? fs.liquidityPts
          : isNum(fs.liquidity)
            ? fs.liquidity
            : 0;
  const themeBonus = isNum(c.themeBonus)
    ? c.themeBonus
    : isNum(c.themeBonusPts)
      ? c.themeBonusPts
      : isNum(c.theme)
        ? c.theme
        : isNum(fs.themeBonusPts)
          ? fs.themeBonusPts
          : isNum(fs.themeBonus)
            ? fs.themeBonus
            : 0;

  const finalScore = isNum(fs.finalScore)
    ? fs.finalScore
    : isNum(fs.score)
      ? fs.score
      : momoRs + efficiency + liquidity + themeBonus;

  const quantScore = isNum(fs.quantScore) ? fs.quantScore : momoRs + efficiency + liquidity;
  const quantRank = isNum(fs.quantRank) ? fs.quantRank : null;
  const finalRank = isNum(fs.finalRank) ? fs.finalRank : null;
  const rankDelta = isNum(fs.rankDelta)
    ? fs.rankDelta
    : isNum(fs.rankLift)
      ? fs.rankLift
      : quantRank != null && finalRank != null
        ? quantRank - finalRank
        : null;

  return {
    finalScore: clamp(finalScore, 0, 100),
    quantScore: clamp(quantScore, 0, 100),
    momoRs: clamp(momoRs, 0, 30),
    efficiency: clamp(efficiency, 0, 25),
    liquidity: clamp(liquidity, 0, 20),
    themeBonus: clamp(themeBonus, 0, 25),
    quantRank,
    finalRank,
    rankDelta,
    rocPenaltyApplied: Boolean(fs.rocPenaltyApplied),
  };
}

function normalizeEmaStack(es) {
  if (!es || typeof es !== "object") return null;
  let tokens = [];
  if (Array.isArray(es.order) && es.order.length > 0) {
    tokens = es.order.map((x) => String(x).replace(/[^0-9]/g, "")).filter((x) => EMA_TOKEN_COLORS[x]);
  } else if (typeof es.order === "string") {
    const matches = es.order.match(/10|20|50/g);
    if (matches) tokens = matches;
  }
  if (tokens.length !== 3 && isNum(es.ema10) && isNum(es.ema20) && isNum(es.ema50)) {
    tokens = [
      ["10", es.ema10],
      ["20", es.ema20],
      ["50", es.ema50],
    ]
      .sort((a, b) => b[1] - a[1])
      .map((pair) => pair[0]);
  }
  if (tokens.length !== 3) {
    const normTier = String(es.tier || "").toLowerCase();
    tokens = normTier.startsWith("lag") ? ["50", "20", "10"] : ["10", "20", "50"];
  }
  const rank = isNum(es.emaRank24) ? es.emaRank24 : isNum(es.rank) ? es.rank : isNum(es.emaRank) ? es.emaRank : null;
  const rankTotal = isNum(es.rankTotal) ? es.rankTotal : 24;
  return {
    tokens,
    tier: tierMeta(es.tier),
    rank,
    rankTotal,
    ema10: isNum(es.ema10) ? es.ema10 : null,
    ema20: isNum(es.ema20) ? es.ema20 : null,
    ema50: isNum(es.ema50) ? es.ema50 : null,
    ema10Up3d: typeof es.ema10Up3d === "boolean" ? es.ema10Up3d : null,
    source: es.source || null,
  };
}

function normalizeThemes(dossier) {
  if (!dossier || typeof dossier !== "object") return [];
  const rawList = Array.isArray(dossier.themes)
    ? dossier.themes
    : Array.isArray(dossier.themeExposure)
      ? dossier.themeExposure
      : Array.isArray(dossier.layers)
        ? dossier.layers
        : null;

  if (rawList) {
    return rawList.filter(Boolean).map((item, idx) => {
      const name = item.layer || item.name || item.theme || "—";
      const relRaw = String(item.relation || item.exposure || item.kind || "").toLowerCase();
      const isDirect =
        typeof item.isPrimary === "boolean"
          ? item.isPrimary
          : relRaw
            ? relRaw.includes("direct") || relRaw.includes("primary")
            : idx === 0;
      return {
        name,
        layerKey: item.layer || item.name || item.theme || null,
        parentTheme: item.theme && item.layer && item.theme !== item.layer ? item.theme : null,
        isDirect,
        rsRank: isNum(item.rsRank) ? item.rsRank : isNum(item.rank) ? item.rank : null,
        rs: isNum(item.rs) ? item.rs : null,
        status: statusMeta(item.status),
        roc2: roc2Meta(item.roc2 ?? item.roc2Trend ?? item.roc2Signal),
        raw: item,
      };
    });
  }

  const out = [];
  if (dossier.primaryTheme) {
    const p = typeof dossier.primaryTheme === "string" ? { name: dossier.primaryTheme } : dossier.primaryTheme;
    out.push({
      name: p.layer || p.name || p.theme || "—",
      layerKey: p.layer || p.name || p.theme || null,
      parentTheme: p.theme && p.layer && p.theme !== p.layer ? p.theme : null,
      isDirect: true,
      rsRank: isNum(p.rsRank) ? p.rsRank : isNum(p.layerRank) ? p.layerRank : isNum(p.rank) ? p.rank : null,
      rs: isNum(p.rs) ? p.rs : null,
      status: statusMeta(p.status ?? p.layerSt),
      roc2: roc2Meta(p.roc2 ?? p.roc2Trend),
      raw: p,
    });
  }
  if (Array.isArray(dossier.secondaryThemes)) {
    for (const sRaw of dossier.secondaryThemes) {
      if (!sRaw) continue;
      const s = typeof sRaw === "string" ? { name: sRaw } : sRaw;
      out.push({
        name: s.layer || s.name || s.theme || "—",
        layerKey: s.layer || s.name || s.theme || null,
        parentTheme: s.theme && s.layer && s.theme !== s.layer ? s.theme : null,
        isDirect: false,
        rsRank: isNum(s.rsRank) ? s.rsRank : isNum(s.layerRank) ? s.layerRank : isNum(s.rank) ? s.rank : null,
        rs: isNum(s.rs) ? s.rs : null,
        status: statusMeta(s.status ?? s.layerSt),
        roc2: roc2Meta(s.roc2 ?? s.roc2Trend),
        raw: s,
      });
    }
  }
  return out;
}

function safeExternalUrl(url) {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) return trimmed;
  return null;
}

function fmtHeadlineDate(raw) {
  if (!raw) return "";
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const parts = s.slice(0, 10).split("-");
    const m = months[Number(parts[1]) - 1];
    const d = Number(parts[2]);
    if (m && Number.isFinite(d)) return `${m} ${d}`;
  }
  return s.slice(0, 12);
}

/**
 * 4-color proportional stacked Factor Score bar (`Momo+RS`, `Efficiency`, `Liquidity`, `Theme`)
 * usable both compactly inside TML scanner table rows and expanded in LeaderDossierCard.
 */
export function FactorScoreBar({ factorScore, pct = null, A = {}, compact = false }) {
  const fs = normalizeFactorScore(factorScore);
  const textMuted = A.textMuted || "#94a3b8";
  const textDim = A.textDim || "#cbd5e1";
  const text = A.text || "#f8fafc";
  const border = A.border || "rgba(148,163,184,0.22)";
  const trackBg = A.bgHover || "rgba(148,163,184,0.14)";

  if (!fs) {
    return <span style={{ color: textMuted, fontFamily: MONO, fontSize: 10 }}>—</span>;
  }

  const hasPct = isNum(pct);
  const tooltipParts = [
    ...(hasPct ? [`ThemePulse P${Math.round(pct)}`] : []),
    `Tape+RS ${fs.momoRs.toFixed(1)}/30`,
    `Eff ${fs.efficiency.toFixed(1)}/20`,
    `Inst DNA ${fs.liquidity.toFixed(1)}/25`,
    `Theme ${fs.themeBonus.toFixed(1)}/25`,
  ];
  if (fs.quantRank != null && fs.finalRank != null) {
    tooltipParts.push(`Quant #${fs.quantRank} vs Final #${fs.finalRank}`);
  }
  if (fs.rocPenaltyApplied) {
    tooltipParts.push("⚠️ ROC² Rollover (Theme Bonus = 0)");
  }
  const tooltip = tooltipParts.join(" · ");

  const scoreColor = hasPct
    ? pct >= 90
      ? "#4ade80"
      : pct >= 75
        ? "#38bdf8"
        : pct >= 50
          ? "#fbbf24"
          : pct < 30
            ? "#f87171"
            : textDim
    : fs.finalScore >= 75
      ? "#4ade80"
      : fs.finalScore >= 55
        ? "#38bdf8"
        : textDim;

  const stackedTrack = (
    <div
      style={{
        display: "flex",
        width: compact ? 66 : "100%",
        height: compact ? 6 : 8,
        borderRadius: 3,
        overflow: "hidden",
        background: trackBg,
        border: `1px solid ${border}`,
        flexShrink: 0,
      }}
    >
      {FACTOR_DEFS.map((f) => {
        const val = fs[f.key];
        if (val <= 0) return null;
        return (
          <div
            key={f.key}
            style={{
              width: `${val}%`,
              height: "100%",
              background: f.color,
            }}
          />
        );
      })}
    </div>
  );

  if (compact) {
    return (
      <div
        title={tooltip}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 5,
          fontFamily: MONO,
          whiteSpace: "nowrap",
        }}
      >
        <span style={{ fontSize: 11, fontWeight: 800, color: scoreColor, minWidth: 30, textAlign: "right" }}>
          {fs.finalScore.toFixed(1)}
        </span>
        {stackedTrack}
        {hasPct && (
          <span
            style={{
              fontSize: 9.5,
              fontWeight: 800,
              color: scoreColor,
              background: `${scoreColor}1a`,
              border: `1px solid ${scoreColor}50`,
              borderRadius: 3.5,
              padding: "0.5px 4px",
              lineHeight: "13px",
              minWidth: 26,
              textAlign: "center",
            }}
          >
            P{Math.round(pct)}
          </span>
        )}
        {fs.rocPenaltyApplied && (
          <span
            title="ROC² Rollover — Theme Bonus zeroed"
            style={{ fontSize: 9.5, color: "#fbbf24", lineHeight: 1 }}
          >
            ⚠
          </span>
        )}
      </div>
    );
  }

  return (
    <div title={tooltip} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {/* Top Score + Rank Lift Row */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
        <div style={{ display: "inline-flex", alignItems: "baseline", gap: 6 }}>
          <span style={{ fontSize: 10, fontFamily: MONO, color: textMuted, fontWeight: 700, textTransform: "uppercase" }}>
            Factor Score
          </span>
          <span style={{ fontSize: 15, fontFamily: MONO, fontWeight: 800, color: scoreColor }}>
            {fs.finalScore.toFixed(1)}
          </span>
          <span style={{ fontSize: 10, fontFamily: MONO, color: textMuted }}>/100</span>
          {hasPct && (
            <span
              style={{
                fontSize: 10,
                fontFamily: MONO,
                fontWeight: 800,
                color: scoreColor,
                background: `${scoreColor}1a`,
                border: `1px solid ${scoreColor}50`,
                borderRadius: 4,
                padding: "0.5px 5px",
              }}
            >
              P{Math.round(pct)}
            </span>
          )}
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
          {fs.rocPenaltyApplied && (
            <span
              style={{
                fontSize: 9.5,
                fontFamily: MONO,
                fontWeight: 700,
                color: "#fbbf24",
                background: "#fbbf241a",
                border: "1px solid #fbbf2455",
                borderRadius: 4,
                padding: "1px 5px",
              }}
            >
              ⚠️ ROC² Rollover (Theme = 0)
            </span>
          )}
        </div>
      </div>

      {/* Main 4-Color Stacked Bar */}
      {stackedTrack}

      {/* 4 Mini Factor Breakdown Bars */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
          gap: "5px 10px",
          marginTop: 2,
        }}
      >
        {FACTOR_DEFS.map((f) => {
          const val = fs[f.key];
          const fillPct = clamp((val / f.max) * 100, 0, 100);
          return (
            <div key={f.key} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  fontSize: 10,
                  fontFamily: MONO,
                }}
              >
                <span style={{ color: textDim, fontWeight: 600 }}>{f.label}</span>
                <span style={{ color: text, fontWeight: 700 }}>
                  {val.toFixed(1)}
                  <span style={{ color: textMuted, fontWeight: 500 }}>/{f.max}</span>
                </span>
              </div>
              <div
                style={{
                  height: 4,
                  width: "100%",
                  borderRadius: 99,
                  background: trackBg,
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    width: `${fillPct}%`,
                    height: "100%",
                    background: f.color,
                    borderRadius: 99,
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * IronmanSec-style ordered EMA stack micro-pills (`10 › 20 › 50`) paired with
 * Leading / Mediocre / Lagging tier badge, optional `↑3D` dot, and optional `#X/24` rank.
 */
export function EmaStackPill({ emaStack, A = {}, showRank = false }) {
  const es = normalizeEmaStack(emaStack);
  const textMuted = A.textMuted || "#94a3b8";
  const border = A.border || "rgba(148,163,184,0.22)";

  if (!es) {
    return <span style={{ color: textMuted, fontFamily: MONO, fontSize: 10 }}>—</span>;
  }

  const tipParts = [];
  if (es.rank != null) tipParts.push(`EMA Rank #${es.rank}/${es.rankTotal}`);
  tipParts.push(`Order ${es.tokens.join(">")}`);
  if (es.ema10 != null) tipParts.push(`EMA10 ${fmtPx(es.ema10)}`);
  if (es.ema20 != null) tipParts.push(`EMA20 ${fmtPx(es.ema20)}`);
  if (es.ema50 != null) tipParts.push(`EMA50 ${fmtPx(es.ema50)}`);
  if (es.ema10Up3d != null) tipParts.push(`EMA10 Up 3D: ${es.ema10Up3d ? "Yes" : "No"}`);
  if (es.source) tipParts.push(es.source);
  const tooltip = tipParts.join(" · ");

  return (
    <span
      title={tooltip}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        fontFamily: MONO,
        whiteSpace: "nowrap",
      }}
    >
      {/* Ordered 10 / 20 / 50 Micro-Pills */}
      <span style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
        {es.tokens.map((tok, i) => {
          const c = EMA_TOKEN_COLORS[tok] || textMuted;
          return (
            <span key={`${tok}-${i}`} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
              <span
                style={{
                  fontSize: 9,
                  fontWeight: 800,
                  color: c,
                  background: `${c}1f`,
                  border: `1px solid ${c}55`,
                  borderRadius: 3,
                  padding: "0.5px 3.5px",
                  lineHeight: "12px",
                }}
              >
                {tok}
              </span>
              {i < es.tokens.length - 1 && (
                <span style={{ fontSize: 9, color: textMuted, lineHeight: 1 }}>›</span>
              )}
            </span>
          );
        })}
      </span>

      {/* Tier Badge */}
      <span
        style={{
          fontSize: 9,
          fontWeight: 800,
          color: es.tier.color,
          background: `${es.tier.color}1c`,
          border: `1px solid ${es.tier.color}55`,
          borderRadius: 3,
          padding: "0.5px 4.5px",
          lineHeight: "13px",
        }}
      >
        {es.tier.label}
      </span>

      {/* Optional EMA10 Rising 3D Indicator */}
      {es.ema10Up3d === true && (
        <span
          title="EMA10 rising for 3+ consecutive sessions"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 2,
            fontSize: 8.5,
            fontWeight: 800,
            color: "#4ade80",
            background: "#4ade801a",
            border: "1px solid #4ade8055",
            borderRadius: 3,
            padding: "0.5px 3.5px",
            lineHeight: "12px",
          }}
        >
          ↑3D
        </span>
      )}

      {/* Optional Rank Pill (#X/24) */}
      {showRank && es.rank != null && (
        <span
          style={{
            fontSize: 9.5,
            fontWeight: 700,
            color: A.textDim || "#cbd5e1",
            border: `1px solid ${border}`,
            borderRadius: 3,
            padding: "0.5px 4px",
            lineHeight: "13px",
          }}
        >
          #{es.rank}/{es.rankTotal}
        </span>
      )}
    </span>
  );
}

/**
 * Collapsible compact Leader Dossier card designed for ChartPanelInline.jsx:
 * Left column: Quant Factor Score breakdown, EMA Stack + 3D trend, Primary & Secondary Themes.
 * Right column: Recent Catalysts / Headlines with source tags and honest disclaimer.
 */
export function LeaderDossierCard({
  dossier,
  A = {},
  onLayer,
  defaultExpanded = true,
  headerLeft = null,
  factorPct = null,
  stranglePreview = null,
  strangleLoading = false,
  putWindow = "25-30",
  onPutWindowChange = null,
  putBudgetK = 40,
  onPutBudgetChange = null,
  onOpenStrangle = null,
}) {
  const [expanded, setExpanded] = useState(Boolean(defaultExpanded));

  if (!dossier) return null;

  const bgCard = A.bgCard || "#0f172a";
  const bgHover = A.bgHover || "rgba(148,163,184,0.08)";
  const border = A.border || "rgba(148,163,184,0.22)";
  const text = A.text || "#f8fafc";
  const textDim = A.textDim || "#cbd5e1";
  const textMuted = A.textMuted || "#94a3b8";

  const fs = normalizeFactorScore(dossier.factorScore);
  const es = normalizeEmaStack(dossier.emaStack);
  const themes = normalizeThemes(dossier);

  const rawHeadlines = Array.isArray(dossier.catalysts)
    ? dossier.catalysts
    : Array.isArray(dossier.headlines)
      ? dossier.headlines
      : Array.isArray(dossier.news)
        ? dossier.news
        : [];
  const catalysts = rawHeadlines.filter(Boolean).slice(0, 5);

  const effDisplay = isNum(dossier.efficiencyPct)
    ? `${Math.round(dossier.efficiencyPct)}%`
    : isNum(dossier.efficiency)
      ? dossier.efficiency <= 1
        ? `${Math.round(dossier.efficiency * 100)}%`
        : `${dossier.efficiency.toFixed(1)}`
      : fs
        ? `${fs.efficiency.toFixed(1)}/20`
        : null;

  const erDays = isNum(dossier.earningsDays)
    ? dossier.earningsDays
    : isNum(dossier.erDays)
      ? dossier.erDays
      : isNum(dossier.daysToEarnings)
        ? dossier.daysToEarnings
        : null;
  const showErWarning = erDays != null && erDays >= 0 && erDays <= 14;

  const researchNotes = Array.isArray(dossier.researchNotes)
    ? dossier.researchNotes.filter(Boolean)
    : typeof dossier.researchNotes === "string" && dossier.researchNotes.trim()
      ? [dossier.researchNotes.trim()]
      : typeof dossier.notes === "string" && dossier.notes.trim()
        ? [dossier.notes.trim()]
        : [];

  return (
    <div
      style={{
        background: bgCard,
        border: `1px solid ${border}`,
        borderRadius: 8,
        padding: "8px 10px",
        marginTop: 6,
      }}
    >
      {/* Compact Header Bar */}
      <div
        onClick={() => setExpanded((v) => !v)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "5px 8px",
          cursor: "pointer",
          userSelect: "none",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          {headerLeft || (
            <>
              <span style={{ fontSize: 11.5, fontWeight: 800, color: text, letterSpacing: "-0.01em" }}>
                🧭 Leader Dossier
              </span>
              <span style={{ fontSize: 10.5, color: textMuted }}>
                — Theme Exposure, Quant Profile &amp; Catalysts
              </span>
            </>
          )}
        </div>

        {/* Quick Pills + Collapse Chevron */}
        <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
          {es && (
            <span
              style={{
                fontSize: 9.5,
                fontFamily: MONO,
                fontWeight: 800,
                color: es.tier.color,
                background: `${es.tier.color}1a`,
                border: `1px solid ${es.tier.color}55`,
                borderRadius: 4,
                padding: "1px 5px",
              }}
            >
              {es.tier.label}
            </span>
          )}
          {effDisplay && (
            <span
              title="Trend Efficiency"
              style={{
                fontSize: 9.5,
                fontFamily: MONO,
                fontWeight: 700,
                color: "#a78bfa",
                background: "#a78bfa1a",
                border: "1px solid #a78bfa55",
                borderRadius: 4,
                padding: "1px 5px",
              }}
            >
              Eff {effDisplay}
            </span>
          )}
          {fs && (() => {
            const scCol =
              factorPct != null
                ? factorPct >= 90
                  ? "#4ade80"
                  : factorPct >= 75
                    ? "#38bdf8"
                    : factorPct >= 50
                      ? "#fbbf24"
                      : factorPct < 30
                        ? "#f87171"
                        : textDim
                : fs.finalScore >= 75
                  ? "#4ade80"
                  : "#38bdf8";
            return (
              <span
                title={`Final Liquid-Leader Factor Score${factorPct != null ? ` · P${factorPct} in ThemePulse` : ""}`}
                style={{
                  fontSize: 9.5,
                  fontFamily: MONO,
                  fontWeight: 800,
                  color: scCol,
                  background: `${scCol}1a`,
                  border: `1px solid ${scCol}55`,
                  borderRadius: 4,
                  padding: "1px 5px",
                }}
              >
                Score {fs.finalScore.toFixed(1)}{factorPct != null ? ` · P${factorPct}` : ""}
              </span>
            );
          })()}
          {dossier?.stopExt?.lodStopPct != null && (() => {
            const se = dossier.stopExt;
            const col = se.stopStatus === "tight" ? "#4ade80" : se.stopStatus === "ok" ? "#38bdf8" : "#f87171";
            return (
              <span
                title={`LoD Stop Risk: -${se.lodStopPct.toFixed(1)}%${se.lodPx != null ? ` ($${se.lodPx.toFixed(2)})` : ""}${se.stopStatus === "wide" ? " — exceeds -5.0% hard stop ceiling; snap to -5% or wait for tighter pivot" : " — within -5.0% hard stop ceiling"}`}
                style={{
                  fontSize: 9.5,
                  fontFamily: MONO,
                  fontWeight: 800,
                  color: col,
                  background: `${col}1a`,
                  border: `1px solid ${col}55`,
                  borderRadius: 4,
                  padding: "1px 5px",
                }}
              >
                {se.stopStatus === "wide" ? "⚠ " : ""}LoD -{se.lodStopPct.toFixed(1)}%
              </span>
            );
          })()}
          {dossier?.stopExt?.ext20Adr != null && (() => {
            const se = dossier.stopExt;
            const col =
              se.extStatus === "buyzone"
                ? "#4ade80"
                : se.extStatus === "ok"
                  ? "#fbbf24"
                  : se.extStatus === "extended"
                    ? "#f87171"
                    : textMuted;
            return (
              <span
                title={`20d EMA Extension: ${se.ext20Adr >= 0 ? "+" : ""}${se.ext20Adr.toFixed(1)}× ADR (${se.ext20Pct >= 0 ? "+" : ""}${se.ext20Pct.toFixed(1)}% vs 20d)${se.extStatus === "extended" ? " — extended chase zone (>2.2× ADR)" : se.extStatus === "buyzone" ? " — prime buy zone (≤1.5× ADR)" : ""}`}
                style={{
                  fontSize: 9.5,
                  fontFamily: MONO,
                  fontWeight: 700,
                  color: col,
                  background: `${col}1a`,
                  border: `1px solid ${col}55`,
                  borderRadius: 4,
                  padding: "1px 5px",
                }}
              >
                {se.extStatus === "extended" ? "⚠ " : ""}Ext {se.ext20Adr >= 0 ? "+" : ""}{se.ext20Adr.toFixed(1)}×
              </span>
            );
          })()}
          {showErWarning && (
            <span
              title={`Earnings in ${Math.round(erDays)} days — verify binary event runway`}
              style={{
                fontSize: 9.5,
                fontFamily: MONO,
                fontWeight: 800,
                color: "#fbbf24",
                background: "#fbbf2420",
                border: "1px solid #fbbf2466",
                borderRadius: 4,
                padding: "1px 5px",
              }}
            >
              ER {Math.round(erDays)}d
            </span>
          )}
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
            {expanded ? "▴" : "▾"}
          </span>
        </div>
      </div>

      {/* Collapsible 2-Column Responsive Body */}
      {expanded && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
            gap: 12,
            marginTop: 8,
            paddingTop: 8,
            borderTop: `1px solid ${border}`,
          }}
        >
          {/* Left Column: Quant & Theme Exposure */}
          <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
            <FactorScoreBar factorScore={dossier.factorScore} pct={factorPct} A={A} compact={false} />

            {/* EMA Stack Row */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 6,
                padding: "5px 7px",
                borderRadius: 6,
                background: bgHover,
                border: `1px solid ${border}`,
              }}
            >
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span
                  style={{
                    fontSize: 10,
                    fontFamily: MONO,
                    color: textMuted,
                    fontWeight: 700,
                    textTransform: "uppercase",
                  }}
                >
                  EMA Stack
                </span>
                <EmaStackPill emaStack={dossier.emaStack} A={A} showRank={true} />
              </div>

              {es && es.ema10Up3d != null && (
                <span
                  style={{
                    fontSize: 9.5,
                    fontFamily: MONO,
                    fontWeight: 700,
                    color: es.ema10Up3d ? "#4ade80" : textMuted,
                  }}
                >
                  EMA10 Up 3D: {es.ema10Up3d ? "Yes" : "No"}
                </span>
              )}
            </div>

            {/* Compact Put-Protected Covered Strangle Card (25–30d | 30–45d + Deep-Link to STRANGLE Studio) */}
            {(stranglePreview || strangleLoading || onPutWindowChange || onOpenStrangle) && (() => {
              const st = stranglePreview;
              const erColor = st?.erBeforeExpiry ? "#f87171" : st?.erDays != null ? "#4ade80" : textMuted;
              const yieldColor = st?.annYieldMaxCapPct >= 15 ? "#4ade80" : st?.annYieldMaxCapPct >= 10 ? "#38bdf8" : textDim;
              const capColor = st?.withinCap ? "#4ade80" : "#f87171";
              const expShort = st?.expDate ? fmtHeadlineDate(st.expDate) : "";
              const putLeg = st?.putContract;
              const callLeg = st?.callContract;
              const wing = st?.putWing;
              return (
                <div
                  title={
                    st
                      ? `${st.structureLabel} (${String(st.source || "cboe").toUpperCase()}) · ${st.shares} sh (${st.uncappedShares} uncapped) · Net Credit +$${Math.round(st.totalCredit).toLocaleString()} · Net Basis ${fmtPx(st.netBasis)} · Max Cap $${(st.totalMaxCapital / 1000).toFixed(1)}K`
                      : "Put-Protected Covered Strangle preview (Stock + Put Credit Spread + Covered Call)"
                  }
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 5,
                    padding: "6px 8px",
                    borderRadius: 6,
                    background: "linear-gradient(135deg, rgba(16,185,129,0.06), rgba(56,189,248,0.05))",
                    border: `1px solid ${st?.erBeforeExpiry ? "#f8717155" : "rgba(56,189,248,0.28)"}`,
                  }}
                >
                  {/* Header row: title + DTE toggle + stock budget + Open Studio button */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 5,
                    }}
                  >
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                      <span
                        style={{
                          fontSize: 10,
                          fontFamily: MONO,
                          color: "#38bdf8",
                          fontWeight: 800,
                          textTransform: "uppercase",
                          letterSpacing: "0.02em",
                        }}
                      >
                        🛡️ Put-Protected Strangle
                      </span>
                      {onPutWindowChange && (
                        <span
                          style={{
                            display: "inline-flex",
                            borderRadius: 4,
                            overflow: "hidden",
                            border: `1px solid ${border}`,
                          }}
                        >
                          {["25-30", "30-45"].map((w) => {
                            const active = putWindow === w;
                            return (
                              <button
                                key={w}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onPutWindowChange(w);
                                }}
                                style={{
                                  background: active ? "rgba(56,189,248,0.18)" : "transparent",
                                  color: active ? "#38bdf8" : textMuted,
                                  border: "none",
                                  padding: "1px 5px",
                                  fontSize: 9,
                                  fontFamily: MONO,
                                  fontWeight: active ? 800 : 600,
                                  cursor: "pointer",
                                  lineHeight: "13px",
                                }}
                              >
                                {w}d
                              </button>
                            );
                          })}
                        </span>
                      )}
                      {onPutBudgetChange && (
                        <select
                          aria-label="Equity core budget"
                          value={putBudgetK}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => onPutBudgetChange(Number(e.target.value))}
                          title="Target stock core size ($40K sweet spot; ≤$100K total max cap)"
                          style={{
                            background: bgCard,
                            color: "#4ade80",
                            border: `1px solid ${border}`,
                            borderRadius: 4,
                            padding: "0.5px 4px",
                            fontSize: 9,
                            fontFamily: MONO,
                            fontWeight: 700,
                            cursor: "pointer",
                            lineHeight: "13px",
                          }}
                        >
                          {[25, 40, 60, 80].map((k) => (
                            <option key={k} value={k}>
                              ${k}K
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    {onOpenStrangle && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenStrangle();
                        }}
                        title="Load this exact Put-Protected Covered Strangle into the STRANGLE Studio"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                          background: "rgba(56,189,248,0.16)",
                          color: "#38bdf8",
                          border: "1px solid rgba(56,189,248,0.5)",
                          borderRadius: 4,
                          padding: "1.5px 7px",
                          fontSize: 9.5,
                          fontFamily: MONO,
                          fontWeight: 800,
                          cursor: "pointer",
                          lineHeight: "14px",
                          whiteSpace: "nowrap",
                        }}
                      >
                        Load in Studio →
                      </button>
                    )}
                  </div>

                  {strangleLoading && !st ? (
                    <span style={{ fontSize: 10, fontFamily: MONO, color: textMuted }}>
                      Loading {putWindow}d strangle chain…
                    </span>
                  ) : !st ? (
                    <span style={{ fontSize: 10, fontFamily: MONO, color: textMuted }}>
                      No liquid {putWindow}d option chain available.
                    </span>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 4, fontFamily: MONO, fontSize: 10, lineHeight: 1.35 }}>
                      {/* Status & Expiry badges */}
                      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "3px 6px" }}>
                        <span
                          style={{
                            fontSize: 9,
                            fontWeight: 800,
                            color: erColor,
                            background: `${erColor}18`,
                            border: `1px solid ${erColor}50`,
                            borderRadius: 4,
                            padding: "0.5px 5px",
                          }}
                        >
                          {st.erBeforeExpiry
                            ? `⚠ ER in ${st.erDays}d (before exp)`
                            : st.erDays != null
                              ? `✓ ER Safe (+${st.erBufferDays}d)`
                              : "ER —"}
                        </span>
                        <span style={{ color: text, fontWeight: 800 }}>
                          {expShort} ({st.dte}d){!st.inTargetDte ? "*" : ""}
                        </span>
                        {st.putBelow50d === true && (
                          <span
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              color: "#4ade80",
                              background: "rgba(74,222,128,0.14)",
                              border: "1px solid rgba(74,222,128,0.45)",
                              borderRadius: 3,
                              padding: "0.5px 4px",
                            }}
                          >
                            Below 50d ✓
                          </span>
                        )}
                        <span style={{ color: "#38bdf8", fontWeight: 700, fontSize: 9.5 }}>
                          {st.probProfitZonePct}% Sweet Spot
                        </span>
                        {!st.liquid && (
                          <span
                            title="Wide bid-ask spread or thin open interest on one or more option legs"
                            style={{ fontSize: 9, color: "#fbbf24", fontWeight: 700 }}
                          >
                            ⚠ Thin
                          </span>
                        )}
                      </div>

                      {/* Leg 1: Equity Core + Uncapped Runners */}
                      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "2px 7px", color: textDim }}>
                        <span style={{ color: textMuted, fontWeight: 700, minWidth: 46 }}>SHARES</span>
                        <span style={{ color: text, fontWeight: 800 }}>
                          {st.shares} sh (${(st.stockCost / 1000).toFixed(1)}K)
                        </span>
                        <span
                          style={{
                            color: st.uncappedShares > 0 ? "#4ade80" : "#fbbf24",
                            fontWeight: 700,
                          }}
                        >
                          {st.uncappedShares} uncapped
                        </span>
                        <span>
                          Basis <strong style={{ color: text }}>{fmtPx(st.netBasis)}</strong>
                        </span>
                      </div>

                      {/* Leg 2: Put Credit Spread (or Short Put fallback) */}
                      {putLeg && st.putQty > 0 && (
                        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "2px 7px", color: textDim }}>
                          <span style={{ color: "#38bdf8", fontWeight: 700, minWidth: 46 }}>
                            {st.hasPutWing ? "PUT SPD" : "PUT"}
                          </span>
                          <span style={{ color: text, fontWeight: 800 }}>
                            {st.putQty}× {st.hasPutWing ? `+$${wing.strike}P / -$${putLeg.strike}P` : `-$${putLeg.strike}P`}
                          </span>
                          <span>{putLeg.delta.toFixed(2)}Δ</span>
                          <span style={{ color: "#4ade80", fontWeight: 800 }}>
                            +${Math.round(st.putCredit).toLocaleString()}
                          </span>
                          {st.hasPutWing ? (
                            <span style={{ color: textMuted, fontSize: 9.5 }}>
                              ${(st.putCollateral / 1000).toFixed(1)}K risk · frees ${(st.collateralFreed / 1000).toFixed(1)}K
                            </span>
                          ) : (
                            <span style={{ color: textMuted, fontSize: 9.5 }}>
                              ${(st.putCollateral / 1000).toFixed(1)}K CSP
                            </span>
                          )}
                        </div>
                      )}

                      {/* Leg 3: Covered Call */}
                      {callLeg && st.callQty > 0 && (
                        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "2px 7px", color: textDim }}>
                          <span style={{ color: "#fbbf24", fontWeight: 700, minWidth: 46 }}>CALL</span>
                          <span style={{ color: text, fontWeight: 800 }}>
                            {st.callQty}× -${callLeg.strike}C
                          </span>
                          <span>
                            +{callLeg.absDelta.toFixed(2)}Δ (+{callLeg.otmPct.toFixed(1)}%)
                          </span>
                          <span style={{ color: "#fbbf24", fontWeight: 800 }}>
                            +${Math.round(st.callCredit).toLocaleString()}
                          </span>
                          {st.callBtc != null && (
                            <span style={{ color: textMuted, fontSize: 9.5 }}>
                              50% GTC ${st.callBtc.toFixed(2)}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Bottom Summary Pill */}
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: "3px 8px",
                          paddingTop: 2,
                        }}
                      >
                        <span
                          style={{
                            color: "#4ade80",
                            background: "rgba(74,222,128,0.14)",
                            border: "1px solid rgba(74,222,128,0.45)",
                            borderRadius: 4,
                            padding: "1px 6px",
                            fontWeight: 800,
                          }}
                        >
                          Net +${Math.round(st.totalCredit).toLocaleString()} ({st.rocOnMaxCapPct.toFixed(2)}%)
                        </span>
                        <span style={{ color: yieldColor, fontWeight: 800 }}>
                          {st.annYieldMaxCapPct.toFixed(1)}% ann
                        </span>
                        <span style={{ color: capColor, fontWeight: 700, fontSize: 9.5 }}>
                          Max Cap ${(st.totalMaxCapital / 1000).toFixed(1)}K {st.withinCap ? "✓" : "> $100K"}
                        </span>
                        {st.eject2k && (
                          <span
                            title={`Hard -$2,000 Full Campaign Eject (Stock ${Math.round(st.eject2k.stockPnl)} · Put ${Math.round(st.eject2k.putPnl)} · Call +${Math.round(st.eject2k.callPnl)} = -$2,000 max)`}
                            style={{
                              color: st.eject2k.tightWarning ? "#fbbf24" : "#f87171",
                              background: "rgba(248,113,113,0.12)",
                              border: "1px solid rgba(248,113,113,0.42)",
                              borderRadius: 4,
                              padding: "0.5px 5px",
                              fontWeight: 800,
                              fontSize: 9.5,
                            }}
                          >
                            🚨 -$2K Eject {fmtPx(st.eject2k.ejectPx)} ({st.eject2k.distPct.toFixed(1)}%)
                          </span>
                        )}
                        {st.putSpreadBtc != null && (
                          <span style={{ color: textMuted, fontSize: 9.5 }}>
                            Put 50% GTC ${st.putSpreadBtc.toFixed(2)}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Primary & Secondary Themes */}
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span
                style={{
                  fontSize: 10,
                  fontFamily: MONO,
                  color: textMuted,
                  fontWeight: 700,
                  textTransform: "uppercase",
                }}
              >
                Theme Exposure
              </span>
              {themes.length === 0 ? (
                <span style={{ fontSize: 10.5, color: textMuted }}>
                  No mapped ThemePulse layers for this ticker.
                </span>
              ) : (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                  {themes.map((thItem, idx) => {
                    const relColor = thItem.isDirect ? "#38bdf8" : "#94a3b8";
                    const clickable = Boolean(onLayer && thItem.layerKey);
                    return (
                      <button
                        key={`${thItem.name}-${idx}`}
                        type="button"
                        disabled={!clickable}
                        onClick={() => {
                          if (clickable) onLayer(thItem.layerKey, thItem.raw);
                        }}
                        title={
                          clickable
                            ? `Open ${thItem.name} layer${thItem.parentTheme ? ` (${thItem.parentTheme})` : ""}`
                            : thItem.name
                        }
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: 4,
                          background: bgHover,
                          border: `1px solid ${thItem.isDirect ? `${relColor}55` : border}`,
                          borderRadius: 6,
                          padding: "3px 6px",
                          fontSize: 10,
                          fontFamily: MONO,
                          color: text,
                          cursor: clickable ? "pointer" : "default",
                          textAlign: "left",
                        }}
                      >
                        <span
                          style={{
                            fontSize: 8.5,
                            fontWeight: 800,
                            color: relColor,
                            background: `${relColor}1c`,
                            border: `1px solid ${relColor}4d`,
                            borderRadius: 3,
                            padding: "0.5px 3.5px",
                            lineHeight: "12px",
                          }}
                        >
                          {thItem.isDirect ? "Direct" : "Adjacent"}
                        </span>
                        <span style={{ fontWeight: 700, color: text }}>{thItem.name}</span>
                        {thItem.rsRank != null ? (
                          <span style={{ fontSize: 9.5, color: textDim }}>RS #{thItem.rsRank}</span>
                        ) : thItem.rs != null ? (
                          <span style={{ fontSize: 9.5, color: textDim }}>RS {Math.round(thItem.rs)}</span>
                        ) : null}
                        {thItem.status && (
                          <span
                            style={{
                              fontSize: 8.5,
                              fontWeight: 800,
                              color: thItem.status.color,
                              background: `${thItem.status.color}1a`,
                              border: `1px solid ${thItem.status.color}4d`,
                              borderRadius: 3,
                              padding: "0.5px 3.5px",
                              lineHeight: "12px",
                            }}
                          >
                            {thItem.status.label}
                          </span>
                        )}
                        {thItem.roc2 && (
                          <span
                            style={{
                              fontSize: 8.5,
                              fontWeight: 700,
                              color: thItem.roc2.color,
                            }}
                          >
                            {thItem.roc2.label}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Catalysts & Research Notes */}
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 6 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              <span
                style={{
                  fontSize: 10,
                  fontFamily: MONO,
                  color: textMuted,
                  fontWeight: 700,
                  textTransform: "uppercase",
                }}
              >
                Catalysts &amp; Research Notes
              </span>

              {researchNotes.length > 0 && (
                <div
                  style={{
                    fontSize: 10.5,
                    color: textDim,
                    background: bgHover,
                    border: `1px solid ${border}`,
                    borderRadius: 6,
                    padding: "5px 7px",
                    lineHeight: 1.4,
                  }}
                >
                  {researchNotes.map((note, idx) => (
                    <div key={idx}>{note}</div>
                  ))}
                </div>
              )}

              {catalysts.length === 0 ? (
                <div
                  style={{
                    fontSize: 10.5,
                    color: textMuted,
                    background: bgHover,
                    border: `1px dashed ${border}`,
                    borderRadius: 6,
                    padding: "10px 10px",
                    textAlign: "center",
                  }}
                >
                  No recent catalysts or headlines available.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column" }}>
                  {catalysts.map((item, idx) => {
                    const titleText = item.title || item.headline || item.summary || "Untitled catalyst";
                    const href = safeExternalUrl(item.url || item.link);
                    const dateLabel = fmtHeadlineDate(item.date || item.publishedAt || item.time);
                    const sourceLabel = item.source || item.publisher || null;

                    return (
                      <div
                        key={idx}
                        style={{
                          display: "flex",
                          alignItems: "baseline",
                          gap: 6,
                          padding: "4px 0",
                          borderTop: idx > 0 ? `1px solid ${border}` : "none",
                          fontSize: 10.5,
                          lineHeight: 1.35,
                        }}
                      >
                        {dateLabel && (
                          <span
                            style={{
                              fontSize: 9.5,
                              fontFamily: MONO,
                              color: textMuted,
                              flexShrink: 0,
                              minWidth: 42,
                            }}
                          >
                            {dateLabel}
                          </span>
                        )}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          {href ? (
                            <a
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{
                                color: text,
                                textDecoration: "none",
                                fontWeight: 600,
                              }}
                              onMouseEnter={(e) => {
                                e.currentTarget.style.textDecoration = "underline";
                                e.currentTarget.style.color = "#38bdf8";
                              }}
                              onMouseLeave={(e) => {
                                e.currentTarget.style.textDecoration = "none";
                                e.currentTarget.style.color = text;
                              }}
                            >
                              {titleText}
                            </a>
                          ) : (
                            <span style={{ color: text, fontWeight: 600 }}>{titleText}</span>
                          )}
                          {sourceLabel && (
                            <span
                              style={{
                                marginLeft: 5,
                                fontSize: 9,
                                fontFamily: MONO,
                                color: textMuted,
                                background: bgHover,
                                border: `1px solid ${border}`,
                                borderRadius: 3,
                                padding: "0.5px 4px",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {sourceLabel}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Honest Footer Disclaimer */}
            <div
              style={{
                fontSize: 9.5,
                color: textMuted,
                opacity: 0.8,
                borderTop: `1px solid ${border}`,
                paddingTop: 5,
                fontStyle: "italic",
              }}
            >
              Price-move causation not verified — verify primary filings &amp; tape before sizing.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default LeaderDossierCard;
