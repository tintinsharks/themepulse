// Interactive Power Flag Rotation Swimlane & Winner Matrix (ThemePulse UI).
// Displays rolling 20-day +IN / -OUT / COIL / WAKE / BO / Graduated Winner
// transitions, Peak Gain % bars, forensic 4-point Winner Edge badges
// (RS 95+ · Theme Cluster >= 2 · ADR >= 4.5% · >15% 50d), and a click-to-inspect
// SVG price lifecycle chart with 1-click chart opening.

import { useEffect, useMemo, useState } from "react";
import { buildPowerFlagSwimlaneModel, sortPowerFlagCopyTickers } from "./powerFlagHistoryMath.js";

const MONO = "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace";

let _cachedHistory = null;
let _historyPromise = null;

function fetchPowerFlagHistory() {
  if (_cachedHistory) return Promise.resolve(_cachedHistory);
  if (!_historyPromise) {
    _historyPromise = fetch("/data/power_flag_history.json")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && Array.isArray(d.days)) _cachedHistory = d;
        return _cachedHistory;
      })
      .catch(() => null);
  }
  return _historyPromise;
}

const fmtPct = (v, d = 1) =>
  typeof v === "number" && Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(d)}%` : "—";

const VIEW_TABS = [
  { id: "watch", label: "🎯 Watch Now", title: "Active Power Flags right now (ready to enter or breaking out)" },
  { id: "winners", label: "🏆 Past Winners", title: "20-day Power Flags that gained ≥ +5% or broke out" },
  { id: "all", label: "All 20d", title: "Every Power Flag seen over the rolling 20 trading days" },
];

export default function PowerFlagSwimlane({
  A,
  stockMap,
  quotes = null,
  zvrByTicker = null,
  isLive = false,
  onSelectTicker = null,
  compact = false,
}) {
  const [history, setHistory] = useState(_cachedHistory);
  const [loading, setLoading] = useState(!_cachedHistory);
  const [expanded, setExpanded] = useState(true);
  const [viewTab, setViewTab] = useState("watch"); // "watch" | "winners" | "all"
  const [onlyElite, setOnlyElite] = useState(false);
  const [onlyEpVdu, setOnlyEpVdu] = useState(false);
  const [onlyFresh, setOnlyFresh] = useState(false);
  const [themeClusterFilter, setThemeClusterFilter] = useState(null);
  const [sortBy, setSortBy] = useState("elite"); // "elite" | "peak" | "active" | "newest"
  const [selectedTicker, setSelectedTicker] = useState(null);
  const [hoverTip, setHoverTip] = useState(null);
  const [copiedMsg, setCopiedMsg] = useState(null);

  useEffect(() => {
    let alive = true;
    if (_cachedHistory) {
      setHistory(_cachedHistory);
      setLoading(false);
      return undefined;
    }
    fetchPowerFlagHistory().then((data) => {
      if (!alive) return;
      setHistory(data);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, []);

  const model = useMemo(
    () =>
      buildPowerFlagSwimlaneModel({
        history,
        stockMap,
        liveQuotes: quotes,
        zvrByTicker,
        isLive,
      }),
    [history, stockMap, quotes, zvrByTicker, isLive]
  );

  // Base rows for the chosen primary tab (before theme/refiner filters)
  const tabBaseRows = useMemo(() => {
    if (viewTab === "watch") return model.rows.filter((r) => r.activeToday);
    if (viewTab === "winners") return model.rows.filter((r) => r.peakGainPct >= 5 || r.brokeOut);
    return model.rows;
  }, [model.rows, viewTab]);

  // Context-aware theme chips: only show themes that actually have rows in the current tab
  const visibleThemes = useMemo(() => {
    const byTheme = new Map();
    for (const r of tabBaseRows) {
      const th = r.theme || "";
      if (!th) continue;
      const cur = byTheme.get(th) || { theme: th, count: 0, elite: 0, active: 0, tickers: [] };
      cur.count += 1;
      if (r.isElite) cur.elite += 1;
      if (r.activeToday) cur.active += 1;
      cur.tickers.push(r.ticker);
      byTheme.set(th, cur);
    }
    return [...byTheme.values()]
      .sort((a, b) => (b.count - a.count) || (b.elite - a.elite) || a.theme.localeCompare(b.theme));
  }, [tabBaseRows]);

  // Auto-clear selected theme if switching tabs leaves it empty
  const effectiveThemeFilter = useMemo(
    () => (themeClusterFilter && visibleThemes.some((t) => t.theme === themeClusterFilter) ? themeClusterFilter : null),
    [themeClusterFilter, visibleThemes]
  );

  const visibleRows = useMemo(() => {
    let out = [...tabBaseRows];
    if (effectiveThemeFilter) out = out.filter((r) => r.theme === effectiveThemeFilter);
    if (onlyElite) out = out.filter((r) => r.isElite);
    if (onlyEpVdu) out = out.filter((r) => r.hasEpFlag || r.hasVduFlag);
    if (onlyFresh) out = out.filter((r) => r.isFreshToday);

    if (sortBy === "peak") {
      out.sort((a, b) => (b.peakGainPct - a.peakGainPct) || (b.closeGainPct - a.closeGainPct));
    } else if (sortBy === "elite") {
      out.sort((a, b) =>
        (Number(b.isElite) - Number(a.isElite)) ||
        (Number(b.activeStatus === "BO") - Number(a.activeStatus === "BO")) ||
        (b.winnerEdge - a.winnerEdge) ||
        ((b.activeDna ?? 0) - (a.activeDna ?? 0)) ||
        (b.peakGainPct - a.peakGainPct)
      );
    } else if (sortBy === "active") {
      out.sort((a, b) => (Number(b.activeToday) - Number(a.activeToday)) || (Number(b.isElite) - Number(a.isElite)) || (b.peakGainPct - a.peakGainPct));
    } else if (sortBy === "newest") {
      out.sort((a, b) => (b.firstInIdx - a.firstInIdx) || (b.peakGainPct - a.peakGainPct));
    }
    return out;
  }, [tabBaseRows, effectiveThemeFilter, onlyElite, onlyEpVdu, onlyFresh, sortBy]);

  // Pick a clean default inspected ticker from visible rows first
  const effectiveSelected = useMemo(() => {
    if (selectedTicker && model.rows.some((r) => r.ticker === selectedTicker)) {
      return selectedTicker;
    }
    return visibleRows[0]?.ticker || model.rows[0]?.ticker || null;
  }, [selectedTicker, visibleRows, model.rows]);

  const selectedRow = useMemo(
    () => model.rows.find((r) => r.ticker === effectiveSelected) || null,
    [model.rows, effectiveSelected]
  );

  const copyTickers = useMemo(() => sortPowerFlagCopyTickers(visibleRows), [visibleRows]);

  const handleCopyTickers = () => {
    if (!copyTickers.length) return;
    const text = copyTickers.join(",");
    try {
      navigator.clipboard?.writeText(text);
    } catch {
      /* ignore clipboard error in restricted env */
    }
    setCopiedMsg(`✓ Copied ${copyTickers.length}`);
    setTimeout(() => setCopiedMsg(null), 1800);
  };

  const maxAbsPeak = useMemo(
    () => Math.max(20, ...model.rows.map((r) => Math.abs(r.peakGainPct || 0))),
    [model.rows]
  );

  const tabCounts = useMemo(
    () => ({
      watch: model.summary.activeCount,
      winners: model.rows.filter((r) => r.peakGainPct >= 5 || r.brokeOut).length,
      all: model.rows.length,
    }),
    [model]
  );

  const switchViewTab = (nextTab) => {
    setViewTab(nextTab);
    setOnlyFresh(false);
    if (nextTab === "winners") setSortBy("peak");
    else if (nextTab === "watch") setSortBy("elite");
  };

  if (loading && !model.rows.length) {
    return (
      <div style={{ padding: "8px 10px", fontSize: 11, color: A.textMuted, fontFamily: MONO }}>
        Loading Power Flags rotation history...
      </div>
    );
  }
  if (!model.rows.length) return null;

  const renderSparkline = (r) => {
    const valid = r.cells.map((c, i) => ({ c, i })).filter(({ c }) => c.px != null);
    if (valid.length < 2) return null;
    const prices = valid.map(({ c }) => c.px);
    const minP = Math.min(...prices);
    const maxP = Math.max(...prices);
    const pad = Math.max(0.01, (maxP - minP) * 0.16);
    const lo = minP - pad;
    const hi = maxP + pad;
    const W = 720;
    const H = 108;
    const PL = 46;
    const PR = 18;
    const PT = 14;
    const PB = 22;
    const nDays = Math.max(1, model.days.length - 1);
    const xOf = (idx) => PL + (idx / nDays) * (W - PL - PR);
    const yOf = (p) => PT + (1 - (p - lo) / (hi - lo)) * (H - PT - PB);
    const pts = valid.map(({ c, i }) => `${xOf(i).toFixed(1)},${yOf(c.px).toFixed(1)}`).join(" ");

    return (
      <div style={{ width: "100%", overflowX: "auto" }}>
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", minWidth: 500, height: "auto", display: "block" }}>
          {r.firstInPx != null && (
            <>
              <line
                x1={PL}
                y1={yOf(r.firstInPx)}
                x2={W - PR}
                y2={yOf(r.firstInPx)}
                stroke="#f59e0b"
                strokeDasharray="4 4"
                opacity="0.55"
              />
              <text x="4" y={yOf(r.firstInPx) + 3.5} fontSize="10" fill="#f59e0b" fontFamily={MONO}>
                ${r.firstInPx.toFixed(r.firstInPx >= 100 ? 0 : 2)}
              </text>
            </>
          )}
          <polyline
            fill="none"
            stroke={A.cyan || "#38bdf8"}
            strokeWidth="2.2"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={pts}
          />
          {r.cells.map((c, i) => {
            if (c.px == null) return null;
            const cx = xOf(i);
            const cy = yOf(c.px);
            let fill = A.textMuted;
            let rad = 3;
            let stroke = "none";
            if (c.state === "COIL") {
              fill = "#f59e0b";
              rad = 4.8;
              stroke = A.bgCard;
            } else if (c.state === "WAKE") {
              fill = "#38bdf8";
              rad = 5;
              stroke = A.bgCard;
            } else if (c.state === "BO") {
              fill = A.green;
              rad = 6.2;
              stroke = A.bgCard;
            } else if (c.state === "EXT_WIN") {
              fill = A.green;
              rad = 5.2;
              stroke = "#fbbf24";
            }
            const showDayLbl = model.days.length <= 14 || i % 2 === 0 || i === model.days.length - 1;
            return (
              <g key={c.date}>
                <circle cx={cx} cy={cy} r={rad} fill={fill} stroke={stroke} strokeWidth="1.5" />
                {i === r.firstInIdx && (
                  <text x={cx} y={Math.max(10, cy - 8)} textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#f59e0b" fontFamily={MONO}>
                    +IN
                  </text>
                )}
                {c.state === "BO" && (
                  <text x={cx} y={Math.max(10, cy - 9)} textAnchor="middle" fontSize="10" fontWeight="800" fill={A.green} fontFamily={MONO}>
                    🚀
                  </text>
                )}
                {showDayLbl && (
                  <text x={cx} y={H - 5} textAnchor="middle" fontSize="9.5" fill={A.textMuted} fontFamily={MONO}>
                    {c.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    );
  };

  const renderTile = (r, c) => {
    const baseStyle = {
      width: 28,
      height: 20,
      margin: "0 auto",
      borderRadius: 4,
      fontFamily: MONO,
      fontSize: 9.5,
      fontWeight: 800,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      cursor: "pointer",
    };

    if (c.state === "PRE") {
      return (
        <div style={{ ...baseStyle, width: 22, cursor: "default" }}>
          <span style={{ width: 4, height: 4, borderRadius: 99, background: A.textMuted, opacity: 0.22 }} />
        </div>
      );
    }
    if (c.state === "OUT") {
      return (
        <div
          style={{ ...baseStyle, width: 22, background: "rgba(239,68,68,0.11)" }}
          onMouseEnter={() => setHoverTip({ r, c })}
          onMouseLeave={() => setHoverTip(null)}
        >
          <span style={{ width: 5, height: 5, borderRadius: 99, background: A.red, opacity: 0.55 }} />
        </div>
      );
    }
    if (c.state === "COIL") {
      const bg = c.dna >= 90 ? "rgba(245,158,11,0.88)" : c.dna >= 85 ? "rgba(245,158,11,0.68)" : "rgba(245,158,11,0.46)";
      return (
        <div
          style={{ ...baseStyle, background: bg, color: "#111827" }}
          onMouseEnter={() => setHoverTip({ r, c })}
          onMouseLeave={() => setHoverTip(null)}
        >
          {c.dna}
        </div>
      );
    }
    if (c.state === "WAKE") {
      return (
        <div
          style={{ ...baseStyle, background: "#38bdf8", color: "#082f49" }}
          onMouseEnter={() => setHoverTip({ r, c })}
          onMouseLeave={() => setHoverTip(null)}
        >
          ⚡
        </div>
      );
    }
    if (c.state === "BO") {
      return (
        <div
          style={{ ...baseStyle, background: A.green, color: "#052e16", boxShadow: "0 0 8px rgba(74,222,128,0.35)" }}
          onMouseEnter={() => setHoverTip({ r, c })}
          onMouseLeave={() => setHoverTip(null)}
        >
          🚀
        </div>
      );
    }
    if (c.state === "EXT_WIN") {
      return (
        <div
          style={{
            ...baseStyle,
            background: "rgba(74,222,128,0.20)",
            border: `1px solid ${A.green}`,
            color: A.green,
          }}
          onMouseEnter={() => setHoverTip({ r, c })}
          onMouseLeave={() => setHoverTip(null)}
        >
          🏆
        </div>
      );
    }
    return null;
  };

  return (
    <div
      style={{
        marginBottom: 10,
        borderRadius: 10,
        border: `1px solid ${A.border}`,
        background: A.bgCard,
        overflow: "hidden",
      }}
    >
      {/* Header Strip */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "8px 10px",
          borderBottom: expanded ? `1px solid ${A.border}` : "none",
          background: "rgba(249,115,22,0.06)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              background: "none",
              border: "none",
              padding: 0,
              color: A.text,
              fontWeight: 800,
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            <span>{expanded ? "▾" : "▸"}</span>
            <span>🚩 Power Flags Rotation Swimlane</span>
          </button>
          <span style={{ fontFamily: MONO, fontSize: 10, color: A.textMuted }}>
            {model.days.length}d window · <strong style={{ color: A.green }}>{model.summary.winnersCount}</strong> winners ≥+5% (avg {fmtPct(model.summary.avgWinnerPeak)}) · <strong style={{ color: "#fbbf24" }}>{model.summary.activeEliteCount}★</strong> active Elite
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: 10 }}>
          <span
            title="Forensic Winner-Edge Rule (Dec 2026 audit): RS ≥ 95 + Theme Cluster ≥ 2 peers + ≥ +15% above 50d SMA went 80% WR / +9.5% avg peak vs 11% WR / +1.9% for lone/slower setups"
            style={{
              fontFamily: MONO,
              fontSize: 10,
              padding: "2px 6px",
              borderRadius: 5,
              background: "rgba(251,191,36,0.14)",
              border: "1px solid rgba(251,191,36,0.4)",
              color: "#fbbf24",
              fontWeight: 700,
            }}
          >
            ★ Elite Edge: RS95+ · Cluster ≥2 · &gt;15% 50d · ADR ≥4.5%
          </span>
        </div>
      </div>

      {expanded && (
        <div style={{ padding: compact ? "8px" : "10px", display: "flex", flexDirection: "column", gap: 8 }}>
          {/* Selected Ticker Lifecycle Inspector */}
          {selectedRow && (
            <div
              style={{
                borderRadius: 8,
                border: `1px solid ${A.border}`,
                background: A.bg,
                padding: "8px 10px",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span style={{ fontFamily: MONO, fontWeight: 800, fontSize: 13, color: A.text }}>
                    {selectedRow.ticker}
                  </span>
                  {selectedRow.isElite && (
                    <span
                      title="Passes 3-factor Elite Winner Edge (RS ≥ 95 · Theme Cluster ≥ 2 · ≥ +15% above 50d SMA) — 80% WR / +9.5% avg peak"
                      style={{
                        fontFamily: MONO,
                        fontSize: 10,
                        fontWeight: 800,
                        padding: "1px 5px",
                        borderRadius: 4,
                        background: "rgba(74,222,128,0.18)",
                        border: `1px solid ${A.green}`,
                        color: A.green,
                      }}
                    >
                      ★ ELITE {selectedRow.winnerEdge}/4
                    </span>
                  )}
                  {!selectedRow.isElite && (
                    <span style={{ fontFamily: MONO, fontSize: 10, color: A.textMuted }}>
                      Edge {selectedRow.winnerEdge}/4
                    </span>
                  )}
                  <span style={{ fontSize: 10.5, color: A.textDim }}>
                    {selectedRow.theme} · {selectedRow.cap}{selectedRow.isMidCap ? " · ½ Size" : ""}
                  </span>
                  {selectedRow.maxStreak >= 2 && (
                    <span style={{ fontFamily: MONO, fontSize: 10, color: A.cyan }}>
                      {selectedRow.maxStreak}d streak
                    </span>
                  )}
                  {selectedRow.hasEpFlag && (
                    <span
                      title="EP-FLAG: High-velocity >= +20% surge within 3–15d resting tightly with institutional volume"
                      style={{
                        fontFamily: MONO,
                        fontSize: 9.5,
                        fontWeight: 800,
                        padding: "1px 5px",
                        borderRadius: 4,
                        background: "rgba(168,85,247,0.18)",
                        border: "1px solid rgba(192,132,252,0.5)",
                        color: "#c084fc",
                      }}
                    >
                      EP-FLAG
                    </span>
                  )}
                  {selectedRow.hasVduFlag && (
                    <span
                      title="VDU-FLAG: Tight dry-up coil (+15%..+18% vs 20d with RS >= 95 & contracting range)"
                      style={{
                        fontFamily: MONO,
                        fontSize: 9.5,
                        fontWeight: 800,
                        padding: "1px 5px",
                        borderRadius: 4,
                        background: "rgba(34,211,238,0.18)",
                        border: "1px solid rgba(34,211,238,0.5)",
                        color: "#22d3ee",
                      }}
                    >
                      VDU-FLAG
                    </span>
                  )}
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 10, fontFamily: MONO, fontSize: 10.5, flexWrap: "wrap" }}>
                  <span style={{ color: A.textDim }}>
                    +IN <strong style={{ color: "#fbbf24" }}>{selectedRow.firstInDay} @ ${selectedRow.firstInPx?.toFixed(2)}</strong>
                  </span>
                  <span style={{ color: A.textDim }}>
                    Peak{" "}
                    <strong style={{ color: selectedRow.peakGainPct >= 5 ? A.green : selectedRow.peakGainPct < 0 ? A.red : A.text }}>
                      {fmtPct(selectedRow.peakGainPct)}
                    </strong>
                    {selectedRow.peakDayAfter ? ` (${selectedRow.peakDayAfter})` : ""}
                  </span>
                  {selectedRow.activePivot != null && (
                    <span style={{ color: A.cyan }}>
                      Pivot ${selectedRow.activePivot.toFixed(2)} ({fmtPct(selectedRow.activeGap)})
                    </span>
                  )}
                  {onSelectTicker && (
                    <button
                      type="button"
                      onClick={() => onSelectTicker(selectedRow.ticker)}
                      style={{
                        background: "rgba(56,189,248,0.16)",
                        border: "1px solid rgba(56,189,248,0.45)",
                        color: "#38bdf8",
                        borderRadius: 5,
                        padding: "2px 7px",
                        fontSize: 10,
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      Open Chart →
                    </button>
                  )}
                </div>
              </div>

              {renderSparkline(selectedRow)}

              <div
                style={{
                  fontFamily: MONO,
                  fontSize: 10,
                  lineHeight: "18px",
                  minHeight: 22,
                  color: hoverTip ? A.textDim : A.textMuted,
                  borderTop: `1px solid ${A.border}`,
                  paddingTop: 4,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {hoverTip ? (
                  <>
                    <strong style={{ color: A.text }}>{hoverTip.r.ticker} · {hoverTip.c.label}</strong>
                    {" · "}{hoverTip.c.state}
                    {hoverTip.c.px != null ? ` · $${hoverTip.c.px.toFixed(2)} (${fmtPct(hoverTip.c.chg)})` : ""}
                    {hoverTip.c.dna != null ? ` · DNA ${hoverTip.c.dna}` : ""}
                    {hoverTip.c.flags?.length ? ` · ${hoverTip.c.flags.join("+")}` : ""}
                    {hoverTip.c.pivot != null ? ` · Pivot $${hoverTip.c.pivot.toFixed(2)}` : ""}
                    {hoverTip.c.reason ? ` · ${hoverTip.c.reason}` : ""}
                  </>
                ) : (
                  "Hover any day tile to inspect price, DNA, flags, or drop-out reason · click a row to inspect sparkline"
                )}
              </div>
            </div>
          )}

          {/* Row 1: Primary 3-Tab View + Stackable Refiners + Compact Sort & Copy */}
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              {/* Primary Segmented Control */}
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  padding: 2,
                  borderRadius: 7,
                  background: A.bg,
                  border: `1px solid ${A.border}`,
                  gap: 2,
                }}
              >
                {VIEW_TABS.map((t) => {
                  const on = viewTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      title={t.title}
                      onClick={() => switchViewTab(t.id)}
                      style={{
                        padding: "3px 9px",
                        borderRadius: 5,
                        fontSize: 10.5,
                        fontWeight: on ? 800 : 600,
                        cursor: "pointer",
                        border: "none",
                        background: on ? "rgba(249,115,22,0.22)" : "transparent",
                        color: on ? "#fb923c" : A.textDim,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {t.label} <span style={{ fontFamily: MONO, opacity: 0.85 }}>{tabCounts[t.id]}</span>
                    </button>
                  );
                })}
              </div>

              <span aria-hidden="true" style={{ width: 1, height: 14, background: A.border }} />

              {/* Stackable Quality Refiners */}
              <button
                type="button"
                onClick={() => setOnlyElite((v) => !v)}
                title="Only show ★ Elite setups (RS ≥ 95 + Theme Cluster ≥ 2 + >15% above 50d — 80% WR / +9.5% avg peak)"
                style={{
                  padding: "3px 8px",
                  borderRadius: 5,
                  fontSize: 10.5,
                  fontWeight: onlyElite ? 800 : 600,
                  cursor: "pointer",
                  background: onlyElite ? "rgba(251,191,36,0.20)" : "transparent",
                  border: `1px solid ${onlyElite ? "#fbbf24" : A.border}`,
                  color: onlyElite ? "#fbbf24" : A.textDim,
                  whiteSpace: "nowrap",
                }}
              >
                ★ Elite Only
              </button>
              <button
                type="button"
                onClick={() => setOnlyEpVdu((v) => !v)}
                title="Only show post-surge EP-FLAG or tight dry-up VDU-FLAG setups"
                style={{
                  padding: "3px 8px",
                  borderRadius: 5,
                  fontSize: 10.5,
                  fontWeight: onlyEpVdu ? 800 : 600,
                  cursor: "pointer",
                  background: onlyEpVdu ? "rgba(168,85,247,0.20)" : "transparent",
                  border: `1px solid ${onlyEpVdu ? "#c084fc" : A.border}`,
                  color: onlyEpVdu ? "#c084fc" : A.textDim,
                  whiteSpace: "nowrap",
                }}
              >
                ⚡ EP / VDU
              </button>
              {model.summary.freshTodayCount > 0 && (
                <button
                  type="button"
                  onClick={() => setOnlyFresh((v) => !v)}
                  title="Only show brand-new Day-1 +IN Power Flags added today"
                  style={{
                    padding: "3px 8px",
                    borderRadius: 5,
                    fontSize: 10.5,
                    fontWeight: onlyFresh ? 800 : 600,
                    cursor: "pointer",
                    background: onlyFresh ? "rgba(34,197,94,0.18)" : "transparent",
                    border: `1px solid ${onlyFresh ? A.green : A.border}`,
                    color: onlyFresh ? A.green : A.textDim,
                    whiteSpace: "nowrap",
                  }}
                >
                  🆕 New Today <span style={{ fontFamily: MONO }}>{model.summary.freshTodayCount}</span>
                </button>
              )}
            </div>

            {/* Right Controls: Compact Sort Select + 1-Click TV Copy */}
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10, color: A.textMuted }}>
                <span>Sort</span>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                  style={{
                    background: A.bg,
                    border: `1px solid ${A.border}`,
                    color: A.text,
                    borderRadius: 5,
                    padding: "2px 6px",
                    fontSize: 10.5,
                    fontFamily: MONO,
                    cursor: "pointer",
                  }}
                >
                  <option value="elite">★ Elite first</option>
                  <option value="peak">Peak Gain %</option>
                  <option value="active">Active first</option>
                  <option value="newest">Newest +IN</option>
                </select>
              </label>
              <button
                type="button"
                onClick={handleCopyTickers}
                disabled={!copyTickers.length}
                title={`Copy ${copyTickers.length} tickers for TradingView: ${copyTickers.join(",")}`}
                style={{
                  padding: "3px 8px",
                  borderRadius: 5,
                  fontSize: 10.5,
                  fontFamily: MONO,
                  fontWeight: 800,
                  cursor: copyTickers.length ? "pointer" : "default",
                  opacity: copyTickers.length ? 1 : 0.45,
                  background: copiedMsg ? "rgba(34,197,94,0.20)" : "rgba(249,115,22,0.16)",
                  border: `1px solid ${copiedMsg ? A.green : "rgba(249,115,22,0.5)"}`,
                  color: copiedMsg ? A.green : "#fb923c",
                  whiteSpace: "nowrap",
                }}
              >
                {copiedMsg || `📋 Copy (${copyTickers.length})`}
              </button>
            </div>
          </div>

          {/* Row 2: Clean Context-Aware Theme Filter Strip */}
          {visibleThemes.length > 1 && (
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
              <span style={{ fontFamily: MONO, fontSize: 10, color: A.textMuted, marginRight: 2 }}>
                Theme:
              </span>
              <button
                type="button"
                onClick={() => setThemeClusterFilter(null)}
                style={{
                  padding: "2px 7px",
                  borderRadius: 5,
                  fontSize: 10,
                  fontFamily: MONO,
                  fontWeight: !effectiveThemeFilter ? 800 : 600,
                  cursor: "pointer",
                  background: !effectiveThemeFilter ? "rgba(56,189,248,0.16)" : "transparent",
                  border: `1px solid ${!effectiveThemeFilter ? "#38bdf8" : A.border}`,
                  color: !effectiveThemeFilter ? "#38bdf8" : A.textMuted,
                }}
              >
                All
              </button>
              {visibleThemes.slice(0, 7).map((c) => {
                const on = effectiveThemeFilter === c.theme;
                const isCluster = c.count >= 2;
                return (
                  <button
                    key={c.theme}
                    type="button"
                    onClick={() => setThemeClusterFilter((prev) => (prev === c.theme ? null : c.theme))}
                    title={`${c.theme}: ${c.count} stocks (${c.elite} ★ Elite) — ${c.tickers.join(", ")}`}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      padding: "2px 7px",
                      borderRadius: 5,
                      fontSize: 10,
                      fontFamily: MONO,
                      fontWeight: on ? 800 : isCluster ? 700 : 600,
                      cursor: "pointer",
                      background: on
                        ? "rgba(251,191,36,0.22)"
                        : isCluster
                          ? "rgba(249,115,22,0.10)"
                          : "transparent",
                      border: `1px solid ${on ? "#fbbf24" : isCluster ? "rgba(249,115,22,0.40)" : A.border}`,
                      color: on ? "#fbbf24" : isCluster ? "#fb923c" : A.textDim,
                    }}
                  >
                    <span>{isCluster ? "🔥 " : ""}{c.theme}</span>
                    <span style={{ opacity: 0.85 }}>{c.count}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Compact Hoverable Tile Key directly above the grid */}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 10,
              fontSize: 10,
              color: A.textMuted,
              fontFamily: MONO,
              padding: "1px 2px",
            }}
          >
            <span
              title="COILING (Tight Flag) — Number inside is My 2026 DNA score (higher & brighter = stronger). 2–5 amber boxes in a row = tight base ready to fire."
              style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "help" }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 20, height: 15, borderRadius: 3, background: "rgba(245,158,11,0.75)", color: "#111827", fontSize: 9, fontWeight: 800 }}>85</span>
              <span>Coil (DNA)</span>
            </span>
            <span
              title="WAKING UP — Green day starting to perk up on volume (watch closely for pivot break)."
              style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "help" }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 17, height: 15, borderRadius: 3, background: "#38bdf8", color: "#082f49", fontSize: 9, fontWeight: 800 }}>⚡</span>
              <span>Wake</span>
            </span>
            <span
              title="BREAKING OUT — Cleared breakout pivot or surged +2.5%+ on volume with strong close."
              style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "help" }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 17, height: 15, borderRadius: 3, background: A.green, color: "#052e16", fontSize: 9, fontWeight: 800 }}>🚀</span>
              <span>Breakout</span>
            </span>
            <span
              title="GRADUATED WINNER — Ran > +15% above 20d SMA after breaking out. Too extended to chase — proves the breakout worked."
              style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "help" }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 17, height: 15, borderRadius: 3, background: "rgba(74,222,128,0.20)", border: `1px solid ${A.green}`, color: A.green, fontSize: 9, fontWeight: 800 }}>🏆</span>
              <span>Ext Win</span>
            </span>
            <span
              title="DROPPED OFF — Temporarily lost tightness or dipped out of criteria. Hover any red dot in the grid for the exact reason."
              style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "help" }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 15, height: 15, borderRadius: 3, background: "rgba(239,68,68,0.14)" }}>
                <span style={{ width: 5, height: 5, borderRadius: 99, background: A.red, opacity: 0.7 }} />
              </span>
              <span>Dropped</span>
            </span>
            <span aria-hidden="true" style={{ opacity: 0.35 }}>|</span>
            <span
              title="★ ELITE (80% WR edge) — RS ≥ 95 + Theme Cluster ≥ 2 peers + ≥ +15% above 50d SMA."
              style={{ display: "inline-flex", alignItems: "center", gap: 3, cursor: "help" }}
            >
              <span style={{ color: "#fbbf24" }}>★</span>
              <span>Elite</span>
            </span>
            <span
              title="$5B–$10B mid-cap Power Flag — enforce Half-Size Max (plain shares only)."
              style={{ display: "inline-flex", alignItems: "center", gap: 3, cursor: "help" }}
            >
              <span style={{ fontSize: 8.5, padding: "0 3px", borderRadius: 3, color: "#fbbf24", border: "1px solid rgba(251,191,36,0.45)" }}>½</span>
              <span>Half-Size</span>
            </span>
          </div>

          {/* Scrollable Swimlane Matrix */}
          <div style={{ overflowX: "auto", maxHeight: compact ? 310 : 380, overflowY: "auto", border: `1px solid ${A.border}`, borderRadius: 8 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 10.5 }}>
              <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 2 }}>
                <tr style={{ borderBottom: `1px solid ${A.border}` }}>
                  <th style={{ textAlign: "left", padding: "5px 8px", position: "sticky", left: 0, background: A.bgCard, zIndex: 3, minWidth: 124, color: A.textMuted }}>
                    Ticker · Edge
                  </th>
                  {model.days.map((d) => (
                    <th
                      key={d.date}
                      style={{
                        textAlign: "center",
                        padding: "5px 2px",
                        fontFamily: MONO,
                        fontSize: 9.5,
                        minWidth: 32,
                        color: d.isLive ? A.green : A.textMuted,
                      }}
                    >
                      {d.isLive ? "LIVE" : d.label}
                    </th>
                  ))}
                  <th style={{ textAlign: "right", padding: "5px 8px", minWidth: 106, color: A.textMuted }}>
                    Peak Since +IN
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((r) => {
                  const isSel = r.ticker === effectiveSelected;
                  const barW = Math.min(100, Math.round((Math.abs(r.peakGainPct) / maxAbsPeak) * 100));
                  const barCol = r.peakGainPct >= 5 ? A.green : r.peakGainPct > 0 ? "#38bdf8" : A.red;
                  return (
                    <tr
                      key={r.ticker}
                      onClick={() => setSelectedTicker(r.ticker)}
                      style={{
                        borderBottom: `1px solid ${A.border}`,
                        cursor: "pointer",
                        background: isSel ? "rgba(56,189,248,0.10)" : "transparent",
                      }}
                    >
                      <td
                        style={{
                          padding: "4px 8px",
                          position: "sticky",
                          left: 0,
                          background: A.bgCard,
                          boxShadow: isSel ? "inset 3px 0 0 #38bdf8" : "none",
                          borderRight: `1px solid ${A.border}`,
                          whiteSpace: "nowrap",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                            <strong
                              onClick={(e) => {
                                if (onSelectTicker) {
                                  e.stopPropagation();
                                  setSelectedTicker(r.ticker);
                                  onSelectTicker(r.ticker);
                                }
                              }}
                              style={{
                                fontFamily: MONO,
                                color: r.peakGainPct >= 5 ? A.green : A.text,
                                textDecoration: onSelectTicker ? "underline" : "none",
                                textDecorationColor: "rgba(148,163,184,0.35)",
                              }}
                            >
                              {r.ticker}
                            </strong>
                            {r.isElite && <span title="★ Elite 80%-WR setup (RS95+ · Cluster≥2 · >15% 50d)" style={{ color: "#fbbf24" }}>★</span>}
                            {r.isMidCap && (
                              <span
                                title="$5B–$10B mid-cap — ½ Size Max"
                                style={{
                                  fontFamily: MONO,
                                  fontSize: 8.5,
                                  padding: "0 3px",
                                  borderRadius: 3,
                                  color: "#fbbf24",
                                  border: "1px solid rgba(251,191,36,0.45)",
                                }}
                              >
                                ½
                              </span>
                            )}
                          </span>
                          <span style={{ fontFamily: MONO, fontSize: 9.5, color: A.textMuted }}>
                            {r.cap}
                          </span>
                        </div>
                      </td>
                      {r.cells.map((c) => (
                        <td key={c.date} style={{ padding: "3px 1px", textAlign: "center" }}>
                          {renderTile(r, c)}
                        </td>
                      ))}
                      <td style={{ padding: "4px 8px" }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
                          <div style={{ width: 44, height: 6, borderRadius: 99, background: "rgba(148,163,184,0.16)", overflow: "hidden" }}>
                            <div style={{ width: `${barW}%`, height: "100%", borderRadius: 99, background: barCol }} />
                          </div>
                          <span style={{ fontFamily: MONO, fontWeight: 800, color: barCol, minWidth: 44, textAlign: "right" }}>
                            {fmtPct(r.peakGainPct)}
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
