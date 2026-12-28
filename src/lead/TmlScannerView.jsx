// ThemePulse True Market Leaders (👑 TML) Scanner View:
// Clean 3-sub-tab architecture (Ranking / Theme Heat / EMA Trend), single calm
// toolbar with compact Filters popover + Clean/Full density toggle, and progressive
// disclosure from 9 calm default columns to 17 full telemetry columns.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  EarningsBadge,
  EPS_TIP,
  FlagButton,
  LayerLink,
  MONO,
  RslDot,
  TierMark,
  td,
  th,
} from "./core.jsx";
import { VCS_COLORS } from "./vcsMath.js";
import EmaTrendBreadthChart from "./EmaTrendBreadthChart.jsx";
import { EmaStackPill, FactorScoreBar } from "./LeaderDossierCard.jsx";
import { computeFactorScorePercentile } from "./liquidLeaderMath.js";

const TML_ACCENT = "#fbbf24";
const SUBVIEW_STORAGE_KEY = "tp-tml-subview";
const DENSITY_STORAGE_KEY = "tp-tml-density";
const VALID_SUBVIEWS = ["ranking", "themes", "trend"];
const VALID_DENSITIES = ["clean", "full"];

const SUBTAB_ITEMS = [
  ["ranking", "Ranking"],
  ["themes", "Theme Heat"],
  ["trend", "EMA Trend"],
];

const ASC_DEFAULT_KEYS = new Set(["t", "layer", "flagsText", "emaRank24"]);

function readStored(key, allowed, fallback) {
  try {
    const val = window.localStorage.getItem(key);
    return allowed.includes(val) ? val : fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key, val) {
  try {
    window.localStorage.setItem(key, val);
  } catch {
    // Ignore storage errors (private mode / quota)
  }
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function fmtMcap(mcapB) {
  if (mcapB == null || !Number.isFinite(mcapB)) return "—";
  if (mcapB >= 1000) return `$${(mcapB / 1000).toFixed(2)}T`;
  if (mcapB >= 100) return `$${Math.round(mcapB)}B`;
  return `$${mcapB.toFixed(1)}B`;
}

function fmtAdv(advM) {
  if (advM == null || !Number.isFinite(advM)) return "—";
  if (advM >= 1000) return `$${(advM / 1000).toFixed(1)}B`;
  return `$${Math.round(advM)}M`;
}

function fmtPx(v) {
  return v == null || !Number.isFinite(v) ? "—" : `$${v.toFixed(2)}`;
}

function fmtSignedPct(v, d = 1) {
  return v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(d)}%`;
}

function verdictMeta(verdict, A) {
  if (verdict === "BROAD LEADER STRENGTH") {
    return {
      color: A.green,
      bg: `${A.green}1f`,
      border: `${A.green}66`,
      short: "Broad",
      arrow: "↑",
    };
  }
  if (verdict === "MIXED / SELECTIVE") {
    return {
      color: "#fbbf24",
      bg: "#fbbf241f",
      border: "#fbbf2466",
      short: "Mixed",
      arrow: "→",
    };
  }
  return {
    color: A.red,
    bg: `${A.red}1f`,
    border: `${A.red}66`,
    short: "Dist",
    arrow: "↓",
  };
}

function pctTone(pct, A) {
  if (pct == null || !Number.isFinite(pct)) return A.textMuted;
  if (pct >= 65) return A.green;
  if (pct >= 45) return "#fbbf24";
  return A.red;
}

function rocTone(roc2, A) {
  if (roc2 == null || !Number.isFinite(roc2)) return A.textMuted;
  if (roc2 >= 10) return A.green;
  if (roc2 <= -25) return A.red;
  if (roc2 <= -15) return "#fbbf24";
  return A.textDim;
}

function scoreTone(score, A) {
  if (score == null || !Number.isFinite(score)) return A.textMuted;
  if (score >= 75) return A.green;
  if (score >= 55) return A.cyan || "#38bdf8";
  if (score >= 40) return "#fbbf24";
  return A.textDim;
}

function medianOf(nums) {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function buildCleanSignal(r, A) {
  const isOwnEr = Boolean(
    (r.erTag && r.erTag.startsWith("⚠️ ER ")) ||
      (r.ownErDays != null && r.ownErDays >= 0 && r.ownErDays <= 3)
  );
  const isPeerEr = Boolean(r.erTag && !isOwnEr);
  const isTrig = Boolean(r.pivot && (r.pivot.state === "TRIGGERED" || r.pivot.orStatus === "ORH_BO"));
  const isArmed = Boolean(r.pivot && !isTrig && (r.pivot.state === "ARMED" || r.pivot.actionable));
  const isVcsHigh = Boolean(r.vcs && (r.vcs.score >= 80 || r.vcs.breakingOut));
  const isVcsMid = Boolean(r.vcs && !isVcsHigh && r.vcs.score >= 60);
  const isRocRollover = r.roc2 != null && r.roc2 <= -15;

  const details = [];
  if (isOwnEr) {
    details.push(
      `Own earnings imminent (${r.erTag ? r.erTag.replace(/^⚠️\s*/, "") : `ER ${r.ownErDays}d`})`
    );
  } else if (isPeerEr) {
    details.push(`Peer ER (${r.erTag})`);
  }
  if (isTrig || isArmed) {
    const pBits = [`30m ${r.pivot.badge || r.pivot.state}`];
    if (r.pivot.entry != null) pBits.push(`Entry $${r.pivot.entry.toFixed(2)}`);
    if (r.pivot.riskPct != null) pBits.push(`Risk -${Math.abs(r.pivot.riskPct).toFixed(1)}%`);
    details.push(pBits.join(" · "));
  }
  if (isVcsHigh || isVcsMid) {
    details.push(
      `VCS ${Math.round(r.vcs.score)}${r.vcs.breakingOut ? " BO" : ""}${r.vcs.daysTight ? ` (${r.vcs.daysTight}d tight)` : ""}`
    );
  }
  if (isRocRollover) {
    details.push(`Layer ROC² rolling over (${Math.round(r.roc2)})`);
  } else if (r.roc2 != null && r.roc2 >= 10) {
    details.push(`Layer ROC² +${Math.round(r.roc2)} accelerating`);
  }

  let pill = null;
  if (isOwnEr) {
    const label = r.erTag
      ? r.erTag.replace(/^⚠️\s*/, "")
      : r.ownErDays === 0
        ? "ER Today"
        : `ER ${r.ownErDays}d`;
    pill = { label, color: A.red };
  } else if (isTrig) {
    pill = { label: "30m TRIG", color: A.green };
  } else if (isArmed) {
    pill = { label: "30m ARMED", color: "#fbbf24" };
  } else if (isVcsHigh) {
    pill = {
      label: `VCS ${Math.round(r.vcs.score)}${r.vcs.breakingOut ? " BO" : ""}`,
      color: VCS_COLORS.high,
    };
  } else if (isRocRollover) {
    pill = { label: "⚠️ ROC²↘", color: r.roc2 <= -25 ? A.red : "#fbbf24" };
  }

  return {
    pill,
    tooltip: details.length ? details.join(" · ") : "No active signal flags",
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

function WatchStarBtn({ t, active, visible, onToggle, A }) {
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
        background: "transparent",
        border: "none",
        padding: 0,
        width: 14,
        height: 14,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: 11,
        lineHeight: 1,
        cursor: "pointer",
        color: active ? TML_ACCENT : A.textMuted,
        opacity: active ? 1 : visible ? 0.72 : 0.14,
        transition: "opacity 120ms ease",
        flexShrink: 0,
      }}
    >
      {active ? "★" : "☆"}
    </button>
  );
}

function Pill({ label, color, title }) {
  return (
    <span
      title={title}
      style={{
        display: "inline-block",
        padding: "1px 5px",
        borderRadius: 4,
        fontSize: 9.5,
        fontWeight: 800,
        fontFamily: MONO,
        color,
        background: `${color}1d`,
        border: `1px solid ${color}55`,
        whiteSpace: "nowrap",
        lineHeight: "13px",
      }}
    >
      {label}
    </span>
  );
}

export function TmlScannerView({
  A,
  scope = "inst",
  onScope,
  counts,
  breadth,
  nonHealthBreadth,
  greenOnly = false,
  onToggleGreenOnly,
  cr65Only = false,
  onToggleCr65Only,
  hideEr3d = false,
  onToggleHideEr3d,
  leadingEmaOnly = false,
  onToggleLeadingEmaOnly,
  emaBreadthSeries = null,
  emaHydrating = false,
  emaHydratedCount = 0,
  emaTotalCount = 0,
  themeClusters = [],
  totalClusterRows = 0,
  activeTheme = null,
  onSelectTheme,
  rows = [],
  sort,
  setSort,
  chartTicker,
  onRowClick,
  onLayer,
  stockMap,
  wlSet,
  onToggleWatch,
}) {
  const [tmlView, setTmlView] = useState(() =>
    readStored(SUBVIEW_STORAGE_KEY, VALID_SUBVIEWS, "ranking")
  );
  const [density, setDensity] = useState(() =>
    readStored(DENSITY_STORAGE_KEY, VALID_DENSITIES, "clean")
  );
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [hoveredTicker, setHoveredTicker] = useState(null);
  const filtersRef = useRef(null);

  const selectSubView = (next) => {
    setTmlView(next);
    writeStored(SUBVIEW_STORAGE_KEY, next);
  };

  const selectDensity = (next) => {
    setDensity(next);
    writeStored(DENSITY_STORAGE_KEY, next);
  };

  useEffect(() => {
    if (!filtersOpen) return undefined;
    const onMouseDown = (e) => {
      if (filtersRef.current && !filtersRef.current.contains(e.target)) {
        setFiltersOpen(false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") setFiltersOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [filtersOpen]);

  const std = (align = "left", extra) => ({
    ...td(A, align),
    padding: "4.5px 5px",
    fontSize: 11,
    ...extra,
  });
  const ctd = (align = "left", extra) => ({
    ...td(A, align),
    padding: "6.5px 7px",
    fontSize: 11.5,
    ...extra,
  });
  const pc = (v) => (v == null ? A.textMuted : v >= 0 ? A.green : A.red);

  const handleSort = (k) => {
    if (!setSort) return;
    setSort((prev) => ({
      k,
      d: prev?.k === k ? -prev.d : ASC_DEFAULT_KEYS.has(k) ? 1 : -1,
    }));
  };

  const col = (k, label, tip, align = "right", pad = "5px 5px") => {
    const active = sort?.k === k;
    return (
      <th
        key={`${k}-${label}`}
        onClick={() => handleSort(k)}
        title={tip}
        style={{
          ...th(A, align),
          padding: pad,
          fontSize: 10,
          cursor: "pointer",
          userSelect: "none",
          color: active ? TML_ACCENT : A.textMuted,
          whiteSpace: "nowrap",
        }}
      >
        {label}
        {active ? (sort.d === -1 ? " ▼" : " ▲") : ""}
      </th>
    );
  };

  const br = breadth || {
    total: 0,
    green: 0,
    pctGreen: 0,
    pctCr65: 0,
    medianVsSpy: null,
    verdict: "LEADER DISTRIBUTION",
  };
  const nhBr = nonHealthBreadth || { total: 0, green: 0, pctGreen: 0 };
  const vStyle = verdictMeta(br.verdict, A);

  const activeFilterCount =
    (greenOnly ? 1 : 0) +
    (cr65Only ? 1 : 0) +
    (leadingEmaOnly ? 1 : 0) +
    (hideEr3d ? 1 : 0);
  const hasAnyFilters = activeFilterCount > 0 || Boolean(activeTheme);

  const clearPopoverFilters = () => {
    if (greenOnly) onToggleGreenOnly?.();
    if (cr65Only) onToggleCr65Only?.();
    if (leadingEmaOnly) onToggleLeadingEmaOnly?.();
    if (hideEr3d) onToggleHideEr3d?.();
  };

  const clearAllFilters = () => {
    clearPopoverFilters();
    if (activeTheme) onSelectTheme?.(null);
  };

  const themeOptions = useMemo(() => {
    const list = Array.isArray(themeClusters) ? themeClusters : [];
    const hasActive = !activeTheme || list.some((c) => c.theme === activeTheme);
    return hasActive ? list : [{ theme: activeTheme, count: rows.length }, ...list];
  }, [themeClusters, activeTheme, rows.length]);

  const themeCards = useMemo(() => {
    if (!rows.length) return [];
    const map = new Map();
    for (const r of rows) {
      const hasTheme = Boolean(r.theme && r.theme !== "—");
      const key = hasTheme ? r.theme : "Other";
      let grp = map.get(key);
      if (!grp) {
        grp = {
          theme: key,
          filterable: hasTheme,
          leaders: [],
          greenCount: 0,
          scores: [],
          effs: [],
          roc2s: [],
          leadCount: 0,
          emergCount: 0,
        };
        map.set(key, grp);
      }
      grp.leaders.push(r);
      if (r.chg != null && r.chg > 0) grp.greenCount += 1;
      const sc = r.finalScore ?? r.factorScore?.finalScore;
      if (typeof sc === "number" && Number.isFinite(sc)) grp.scores.push(sc);
      const ef = r.effScore ?? r.efficiency?.score;
      if (typeof ef === "number" && Number.isFinite(ef)) grp.effs.push(ef);
      if (typeof r.roc2 === "number" && Number.isFinite(r.roc2)) grp.roc2s.push(r.roc2);
      if (r.layerSt === "lead") grp.leadCount += 1;
      else if (r.layerSt === "emerg") grp.emergCount += 1;
    }

    const cards = [...map.values()].map((g) => {
      g.leaders.sort(
        (a, b) =>
          (b.finalScore ?? b.factorScore?.finalScore ?? -1) -
            (a.finalScore ?? a.factorScore?.finalScore ?? -1) ||
          (b.rs ?? -1) - (a.rs ?? -1) ||
          (b.chg ?? -999) - (a.chg ?? -999)
      );
      const count = g.leaders.length;
      const pctGreen = count > 0 ? Math.round((g.greenCount / count) * 100) : 0;
      const avgScore = g.scores.length
        ? g.scores.reduce((acc, v) => acc + v, 0) / g.scores.length
        : null;
      const avgEff = g.effs.length
        ? g.effs.reduce((acc, v) => acc + v, 0) / g.effs.length
        : null;
      const dominantRoc2 = medianOf(g.roc2s);
      const dominantSt =
        g.leadCount > 0 ? "lead" : g.emergCount > 0 ? "emerg" : null;
      return {
        theme: g.theme,
        filterable: g.filterable,
        leaders: g.leaders,
        count,
        greenCount: g.greenCount,
        pctGreen,
        avgScore,
        avgEff,
        dominantRoc2,
        dominantSt,
      };
    });

    cards.sort(
      (a, b) =>
        (b.avgScore ?? -1) - (a.avgScore ?? -1) ||
        b.count - a.count ||
        b.pctGreen - a.pctGreen ||
        a.theme.localeCompare(b.theme)
    );

    return cards.map((card, i) => ({ ...card, rank: i + 1 }));
  }, [rows]);

  const emaCounts = useMemo(() => {
    const latest = emaBreadthSeries?.latest;
    if (
      latest &&
      typeof latest.leadingCount === "number" &&
      typeof latest.mediocreCount === "number" &&
      typeof latest.laggingCount === "number"
    ) {
      return {
        leading: latest.leadingCount,
        mediocre: latest.mediocreCount,
        lagging: latest.laggingCount,
      };
    }
    let leading = 0;
    let mediocre = 0;
    let lagging = 0;
    for (const r of rows) {
      const tier = r.emaStack?.tier;
      if (tier === "Leading") leading += 1;
      else if (tier === "Lagging") lagging += 1;
      else if (tier) mediocre += 1;
    }
    return { leading, mediocre, lagging };
  }, [emaBreadthSeries, rows]);

  const breadthTooltip = [
    `TML Live Breadth: ${br.total > 0 ? br.verdict : "NO LEADERS"}`,
    `Green: ${br.green}/${br.total} (${br.pctGreen}%)`,
    `CR ≥ 65%: ${br.pctCr65}%`,
    `Med vsSPY: ${fmtSignedPct(br.medianVsSpy, 1)}`,
    `Non-Health: ${nhBr.green}/${nhBr.total} (${nhBr.pctGreen}%)`,
    "Click to open EMA Trend",
  ].join(" · ");

  const selectStyle = {
    background: A.bgCard,
    border: `1px solid ${A.border}`,
    color: A.text,
    borderRadius: 6,
    padding: "3.5px 8px",
    fontSize: 11,
    fontFamily: MONO,
    fontWeight: 600,
    cursor: "pointer",
    outline: "none",
    maxWidth: 195,
  };

  const filterItems = [
    {
      key: "green",
      active: greenOnly,
      onToggle: onToggleGreenOnly,
      label: "Green Only",
      hint: "Chg% > 0",
      accent: A.green,
    },
    {
      key: "cr65",
      active: cr65Only,
      onToggle: onToggleCr65Only,
      label: "CR ≥ 65%",
      hint: "Upper range",
      accent: A.cyan || "#38bdf8",
    },
    {
      key: "leadingEma",
      active: leadingEmaOnly,
      onToggle: onToggleLeadingEmaOnly,
      label: "Leading EMA",
      hint: "10 > 20 > 50",
      accent: "#4ade80",
    },
    {
      key: "hideEr3d",
      active: hideEr3d,
      onToggle: onToggleHideEr3d,
      label: "Hide ER ≤3d",
      hint: "Own earnings",
      accent: "#fbbf24",
    },
  ];

  const renderEmptyState = () => (
    <div
      style={{
        fontSize: 11.5,
        color: A.textMuted,
        padding: "16px 10px",
        display: "flex",
        alignItems: "center",
        gap: 8,
        flexWrap: "wrap",
        borderRadius: 8,
        border: `1px dashed ${A.border}`,
        background: A.bgCard,
      }}
    >
      <span>No True Market Leaders match the current scope and filters.</span>
      {hasAnyFilters && (
        <button
          type="button"
          onClick={clearAllFilters}
          style={{
            background: "transparent",
            border: `1px solid ${TML_ACCENT}`,
            color: TML_ACCENT,
            borderRadius: 6,
            padding: "2.5px 9px",
            fontSize: 10.5,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          Clear TML Filters
        </button>
      )}
      {scope !== "all" && (counts?.all ?? 0) > 0 && (
        <button
          type="button"
          onClick={() => onScope?.("all")}
          style={{
            background: "transparent",
            border: `1px solid ${A.border}`,
            color: A.textDim,
            borderRadius: 6,
            padding: "2.5px 9px",
            fontSize: 10.5,
            cursor: "pointer",
          }}
        >
          Show All Leaders ({counts?.all})
        </button>
      )}
    </div>
  );

  return (
    <div>
      {/* Single Slim, Calm Toolbar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
          padding: "6px 8px",
          marginBottom: 8,
          borderRadius: 8,
          background: A.bgHover || "rgba(148,163,184,0.06)",
          border: `1px solid ${A.border}`,
        }}
      >
        {/* Left: Sub-Tab Segmented Control + Scope Dropdown + Theme Dropdown */}
        <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 7 }}>
          <div
            role="tablist"
            aria-label="True Market Leaders views"
            style={{
              display: "inline-flex",
              alignItems: "center",
              background: A.bgCard,
              border: `1px solid ${A.border}`,
              borderRadius: 7,
              padding: 2,
              gap: 2,
            }}
          >
            {SUBTAB_ITEMS.map(([key, label]) => {
              const active = tmlView === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => selectSubView(key)}
                  style={{
                    background: active ? `${TML_ACCENT}20` : "transparent",
                    border: `1px solid ${active ? `${TML_ACCENT}66` : "transparent"}`,
                    color: active ? TML_ACCENT : A.textDim,
                    borderRadius: 5,
                    padding: "3px 9px",
                    fontSize: 11,
                    fontWeight: active ? 700 : 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    lineHeight: "14px",
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <select
            aria-label="Leader scope"
            value={scope}
            onChange={(e) => onScope?.(e.target.value)}
            title="Switch between Institutional TML ($10B+ · $100M+ ADV · RS 90+), High-Beta Leaders ($1B–$10B · $25M+ ADV · RS 95+), or All Market Leaders"
            style={selectStyle}
          >
            <option value="inst">👑 Inst $10B+ ({counts?.inst ?? 0})</option>
            <option value="mid">🚀 High-Beta ({counts?.mid ?? 0})</option>
            <option value="all">All ({counts?.all ?? 0})</option>
          </select>

          <select
            aria-label="Filter by theme"
            value={activeTheme || ""}
            onChange={(e) => onSelectTheme?.(e.target.value || null)}
            title="Filter True Market Leaders by leading theme cluster"
            style={{
              ...selectStyle,
              border: `1px solid ${activeTheme ? TML_ACCENT : A.border}`,
              color: activeTheme ? TML_ACCENT : A.text,
            }}
          >
            <option value="">All Themes ({totalClusterRows})</option>
            {themeOptions.map((c) => (
              <option key={c.theme} value={c.theme}>
                {c.theme} ({c.count})
              </option>
            ))}
          </select>
        </div>

        {/* Right: Filters Popover + Clean|Full Density Toggle + Compact Live Breadth Pill */}
        <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          {/* Filters Popover */}
          <div ref={filtersRef} style={{ position: "relative" }}>
            <button
              type="button"
              onClick={() => setFiltersOpen((v) => !v)}
              aria-expanded={filtersOpen}
              aria-haspopup="true"
              title="Toggle TML session & quality filters"
              style={{
                background:
                  activeFilterCount > 0 || filtersOpen ? `${TML_ACCENT}1c` : A.bgCard,
                border: `1px solid ${
                  activeFilterCount > 0 || filtersOpen ? TML_ACCENT : A.border
                }`,
                color: activeFilterCount > 0 || filtersOpen ? TML_ACCENT : A.textDim,
                borderRadius: 6,
                padding: "3.5px 9px",
                fontSize: 11,
                fontFamily: MONO,
                fontWeight: activeFilterCount > 0 ? 700 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {activeFilterCount > 0 ? `Filters (${activeFilterCount}) ▾` : "Filters ▾"}
            </button>

            {filtersOpen && (
              <div
                style={{
                  position: "absolute",
                  right: 0,
                  top: "calc(100% + 6px)",
                  zIndex: 40,
                  minWidth: 230,
                  background: A.bgCard,
                  border: `1px solid ${A.border}`,
                  borderRadius: 8,
                  padding: 8,
                  boxShadow: "0 12px 28px rgba(0, 0, 0, 0.45)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "2px 4px 5px",
                    borderBottom: `1px solid ${A.border}`,
                    marginBottom: 2,
                  }}
                >
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      letterSpacing: 0.4,
                      color: A.textMuted,
                      fontFamily: MONO,
                      textTransform: "uppercase",
                    }}
                  >
                    Quick Filters
                  </span>
                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={clearPopoverFilters}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: TML_ACCENT,
                        fontSize: 10,
                        fontFamily: MONO,
                        fontWeight: 700,
                        cursor: "pointer",
                        padding: 0,
                      }}
                    >
                      Clear all
                    </button>
                  )}
                </div>

                {filterItems.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => item.onToggle?.()}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      width: "100%",
                      textAlign: "left",
                      background: item.active ? `${item.accent}18` : "transparent",
                      border: `1px solid ${item.active ? `${item.accent}55` : "transparent"}`,
                      borderRadius: 6,
                      padding: "5px 7px",
                      cursor: "pointer",
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                      <span
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: 4,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontSize: 10,
                          fontWeight: 800,
                          border: `1px solid ${item.active ? item.accent : A.border}`,
                          background: item.active ? `${item.accent}28` : "transparent",
                          color: item.active ? item.accent : "transparent",
                          flexShrink: 0,
                        }}
                      >
                        ✓
                      </span>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: item.active ? 700 : 600,
                          color: item.active ? A.text : A.textDim,
                        }}
                      >
                        {item.label}
                      </span>
                    </span>
                    <span style={{ fontSize: 9.5, fontFamily: MONO, color: A.textMuted }}>
                      {item.hint}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Clean | Full Column Density Toggle */}
          <div
            role="group"
            aria-label="Table column density"
            title="Switch between Clean (9 calm columns) and Full (17 detailed telemetry columns)"
            style={{
              display: "inline-flex",
              alignItems: "center",
              background: A.bgCard,
              border: `1px solid ${A.border}`,
              borderRadius: 7,
              padding: 2,
              gap: 2,
            }}
          >
            {[
              ["clean", "Clean"],
              ["full", "Full"],
            ].map(([k, label]) => {
              const active = density === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => selectDensity(k)}
                  style={{
                    background: active ? A.bgHover || "rgba(148,163,184,0.16)" : "transparent",
                    border: `1px solid ${active ? A.border : "transparent"}`,
                    color: active ? A.text : A.textMuted,
                    borderRadius: 5,
                    padding: "2.5px 7px",
                    fontSize: 10.5,
                    fontFamily: MONO,
                    fontWeight: active ? 700 : 600,
                    cursor: "pointer",
                    lineHeight: "14px",
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Compact 1-Pill Live Breadth Readout */}
          <button
            type="button"
            onClick={() => selectSubView("trend")}
            title={breadthTooltip}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "3.5px 8.5px",
              borderRadius: 12,
              fontSize: 10.5,
              fontWeight: 800,
              fontFamily: MONO,
              color: br.total > 0 ? vStyle.color : A.textMuted,
              background: br.total > 0 ? vStyle.bg : A.bgCard,
              border: `1px solid ${br.total > 0 ? vStyle.border : A.border}`,
              cursor: "pointer",
              whiteSpace: "nowrap",
              lineHeight: "14px",
            }}
          >
            {br.total > 0 ? `${br.pctGreen}% ${vStyle.arrow} · ${vStyle.short}` : "0% · None"}
          </button>
        </div>
      </div>

      {/* Sub-Tab 1: Ranking Table (Default) */}
      {tmlView === "ranking" && (
        !rows.length ? (
          renderEmptyState()
        ) : density === "clean" ? (
          <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 210px)", overflowY: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
                <tr>
                  {col(
                    "finalScore",
                    "#",
                    "Final 4-Factor Rank (#1..N) and delta vs pure Quant Rank",
                    "left",
                    "6px 7px"
                  )}
                  {col("t", "Ticker", "Sort by ticker", "left", "6px 7px")}
                  {col(
                    "finalScore",
                    "Score",
                    "4-Factor Liquid Leader Score (Momo+RS /30 · Efficiency /25 · Liquidity /20 · Theme /25)",
                    "left",
                    "6px 7px"
                  )}
                  {col(
                    "emaRank24",
                    "EMA",
                    "24-State EMA Stack Alignment (10>20>50 Leading · Mediocre · Lagging)",
                    "left",
                    "6px 7px"
                  )}
                  {col(
                    "effScore",
                    "Eff",
                    "Kaufman Trend Efficiency (0–100: Smooth ≥65 · Orderly 45–64 · Choppy <45)",
                    "right",
                    "6px 7px"
                  )}
                  {col(
                    "chg",
                    "Px · Chg%",
                    "Live/last price and session % change (click to sort by Chg%)",
                    "right",
                    "6px 7px"
                  )}
                  {col(
                    "zvr",
                    "ZVR · CR%",
                    "Zanger Volume Ratio and Closing Range % (highlighted when ZVR ≥ 1.3× and CR ≥ 75%)",
                    "right",
                    "6px 7px"
                  )}
                  {col(
                    "layer",
                    "Theme",
                    "ThemePulse layer with LEAD/EMERG status dot",
                    "left",
                    "6px 7px"
                  )}
                  {col(
                    "flagsText",
                    "Signal",
                    "Highest-priority actionable signal (ER ≤3d > 30m TRIG > 30m ARMED > VCS 80+ > ROC²↘); hover for secondary flags",
                    "left",
                    "6px 7px"
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, idx) => {
                  const on = chartTicker === r.t;
                  const isHovered = hoveredTicker === r.t;
                  const finalRank = r.factorScore?.finalRank ?? r.finalRank ?? idx + 1;
                  const quantRank = r.factorScore?.quantRank ?? r.quantRank ?? null;
                  const rankDelta =
                    r.factorScore?.rankDelta ??
                    r.rankDelta ??
                    (quantRank != null && finalRank != null ? quantRank - finalRank : 0);
                  const isVolConfirmed =
                    r.zvr != null && r.zvr >= 1.3 && r.cr != null && r.cr >= 75;
                  const sig = buildCleanSignal(r, A);

                  return (
                    <tr
                      key={r.t}
                      data-nav={r.t}
                      data-nav-tf="D"
                      className={on ? "tp-click-row tp-row-active" : "tp-click-row"}
                      onClick={() => onRowClick?.(r)}
                      onMouseEnter={() => setHoveredTicker(r.t)}
                      onMouseLeave={() => setHoveredTicker((prev) => (prev === r.t ? null : prev))}
                      style={{
                        cursor: "pointer",
                        background: on ? A.bgHover : "transparent",
                        boxShadow: on ? `inset 2px 0 0 ${TML_ACCENT}` : "none",
                      }}
                    >
                      {/* 1. # Rank + Quant Delta */}
                      <td
                        title={
                          quantRank != null
                            ? `Final Rank #${finalRank} vs Quant Rank #${quantRank}${rankDelta ? ` (${rankDelta > 0 ? `+${rankDelta}` : rankDelta})` : ""}`
                            : `Rank #${finalRank}`
                        }
                        style={ctd("left", {
                          fontFamily: MONO,
                          whiteSpace: "nowrap",
                          width: 56,
                        })}
                      >
                        <div style={{ display: "inline-flex", alignItems: "baseline", gap: 4 }}>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: finalRank <= 5 ? 800 : 600,
                              color: finalRank <= 3 ? TML_ACCENT : A.textDim,
                            }}
                          >
                            #{finalRank}
                          </span>
                          {rankDelta !== 0 && Number.isFinite(rankDelta) && (
                            <span
                              style={{
                                fontSize: 9.5,
                                fontWeight: 700,
                                color: rankDelta > 0 ? A.green : A.red,
                              }}
                            >
                              {rankDelta > 0 ? `↑${rankDelta}` : `↓${Math.abs(rankDelta)}`}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* 2. Ticker (Watch star + bold ticker + muted company subtitle) */}
                      <td style={ctd("left", { whiteSpace: "nowrap" })}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <WatchStarBtn
                            t={r.t}
                            active={Boolean(wlSet?.has?.(r.t))}
                            visible={isHovered || on}
                            onToggle={onToggleWatch}
                            A={A}
                          />
                          <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 1 }}>
                            <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                              <span
                                style={{
                                  color: on ? TML_ACCENT : A.text,
                                  fontWeight: 700,
                                  fontFamily: MONO,
                                  fontSize: 12,
                                  lineHeight: "14px",
                                }}
                              >
                                {r.t}
                              </span>
                              {scope === "all" && (
                                <span
                                  title={
                                    r.tier === "inst"
                                      ? "Institutional TML ($10B+)"
                                      : "High-Beta Leader ($1B–$10B)"
                                  }
                                  style={{ fontSize: 9.5, lineHeight: 1 }}
                                >
                                  {r.tier === "inst" ? "👑" : "🚀"}
                                </span>
                              )}
                            </div>
                            {r.company ? (
                              <span
                                title={r.company}
                                style={{
                                  fontSize: 9.5,
                                  color: A.textMuted,
                                  maxWidth: 135,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  lineHeight: "12px",
                                }}
                              >
                                {r.company}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </td>

                      {/* 3. Score */}
                      <td style={ctd("left", { whiteSpace: "nowrap" })}>
                        <FactorScoreBar
                          factorScore={r.factorScore}
                          pct={computeFactorScorePercentile(r.factorScore?.finalScore, stockMap).pct}
                          A={A}
                          compact
                        />
                      </td>

                      {/* 4. EMA */}
                      <td style={ctd("left", { whiteSpace: "nowrap" })}>
                        <EmaStackPill emaStack={r.emaStack} A={A} />
                      </td>

                      {/* 5. Eff */}
                      <td
                        title={
                          r.efficiency
                            ? `Trend Efficiency ${r.efficiency.score}/100 (${r.efficiency.tier}) · Direction: ${r.efficiency.direction}${r.efficiency.ker20 != null ? ` · KER20 ${(r.efficiency.ker20 * 100).toFixed(0)}%` : ""}${r.efficiency.ker40 != null ? ` · KER40 ${(r.efficiency.ker40 * 100).toFixed(0)}%` : ""} · Source: ${r.efficiency.source}`
                            : "Trend Efficiency unavailable"
                        }
                        style={ctd("right", {
                          fontFamily: MONO,
                          fontWeight: (r.effScore ?? 0) >= 65 ? 700 : 500,
                          color:
                            r.effScore == null
                              ? A.textMuted
                              : r.effScore >= 65
                                ? A.green
                                : r.effScore >= 45
                                  ? A.cyan || "#38bdf8"
                                  : "#fbbf24",
                          whiteSpace: "nowrap",
                        })}
                      >
                        {r.effScore != null ? Math.round(r.effScore) : "—"}
                      </td>

                      {/* 6. Px · Chg% */}
                      <td
                        title={
                          r.vsSpy != null
                            ? `Price ${fmtPx(r.px)} · Chg ${fmtSignedPct(r.chg, 1)} · vsSPY ${fmtSignedPct(r.vsSpy, 1)}`
                            : `Price ${fmtPx(r.px)} · Chg ${fmtSignedPct(r.chg, 1)}`
                        }
                        style={ctd("right", { fontFamily: MONO, whiteSpace: "nowrap" })}
                      >
                        <div
                          style={{
                            display: "inline-flex",
                            alignItems: "baseline",
                            justifyContent: "flex-end",
                            gap: 7,
                          }}
                        >
                          <span style={{ color: A.text, fontSize: 11.5 }}>{fmtPx(r.px)}</span>
                          <span
                            style={{
                              color: pc(r.chg),
                              fontWeight: 700,
                              fontSize: 11.5,
                              minWidth: 46,
                              textAlign: "right",
                            }}
                          >
                            {fmtSignedPct(r.chg, 1)}
                          </span>
                        </div>
                      </td>

                      {/* 7. ZVR · CR% */}
                      <td
                        title={`ZVR ${r.zvr != null ? `${r.zvr.toFixed(2)}×` : "—"} · Closing Range ${r.cr != null ? `${r.cr}%` : "—"}${isVolConfirmed ? " · Volume & Range Confirmed" : ""}`}
                        style={ctd("right", { fontFamily: MONO, whiteSpace: "nowrap" })}
                      >
                        <div
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "flex-end",
                            gap: 6,
                            padding: isVolConfirmed ? "1.5px 6px" : "1.5px 2px",
                            borderRadius: 5,
                            background: isVolConfirmed ? `${A.green}16` : "transparent",
                            border: `1px solid ${isVolConfirmed ? `${A.green}44` : "transparent"}`,
                          }}
                        >
                          <span
                            style={{
                              color: isVolConfirmed
                                ? A.green
                                : r.zvr == null
                                  ? A.textMuted
                                  : r.zvr >= 2
                                    ? "#fbbf24"
                                    : r.zvr >= 1.5
                                      ? A.green
                                      : A.textDim,
                              fontWeight: (r.zvr ?? 0) >= 1.3 ? 700 : 500,
                              fontSize: 11,
                            }}
                          >
                            {r.zvr != null ? `${r.zvr.toFixed(1)}×` : "—"}
                          </span>
                          <span style={{ color: A.textMuted, fontSize: 10 }}>·</span>
                          <span
                            style={{
                              color: isVolConfirmed
                                ? A.green
                                : r.cr == null
                                  ? A.textMuted
                                  : r.cr >= 65
                                    ? A.green
                                    : r.cr < 35
                                      ? A.red
                                      : A.textDim,
                              fontWeight: r.cr != null && (r.cr >= 65 || r.cr < 35) ? 700 : 500,
                              fontSize: 11,
                              minWidth: 28,
                              textAlign: "right",
                            }}
                          >
                            {r.cr != null ? `${r.cr}%` : "—"}
                          </span>
                        </div>
                      </td>

                      {/* 8. Theme (LayerLink + subtle LEAD/EMERG dot) */}
                      <td style={ctd("left", { whiteSpace: "nowrap" })}>
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          {r.layerSt === "lead" || r.layerSt === "emerg" ? (
                            <span
                              title={
                                r.layerSt === "lead"
                                  ? "Leading ThemePulse layer"
                                  : "Emerging ThemePulse layer"
                              }
                              style={{
                                width: 6,
                                height: 6,
                                borderRadius: "50%",
                                background: r.layerSt === "lead" ? A.green : A.cyan || "#38bdf8",
                                boxShadow: `0 0 0 2px ${
                                  r.layerSt === "lead"
                                    ? `${A.green}26`
                                    : `${A.cyan || "#38bdf8"}26`
                                }`,
                                flexShrink: 0,
                              }}
                            />
                          ) : null}
                          <span
                            style={{
                              fontSize: 11,
                              maxWidth: 155,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              display: "inline-block",
                            }}
                          >
                            <LayerLink r={r} A={A} onLayer={onLayer} />
                          </span>
                        </div>
                      </td>

                      {/* 9. Signal (ONE highest-priority pill only, secondary flags in hover tooltip) */}
                      <td title={sig.tooltip} style={ctd("left", { whiteSpace: "nowrap" })}>
                        {sig.pill ? (
                          <Pill label={sig.pill.label} color={sig.pill.color} title={sig.tooltip} />
                        ) : (
                          <span style={{ color: A.textMuted, fontFamily: MONO }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          /* Full Mode: All 17 detailed telemetry columns */
          <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 210px)", overflowY: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
                <tr>
                  {col("t", "Ticker", "Sort by ticker", "left")}
                  {col(
                    "finalScore",
                    "Score",
                    "4-Factor Liquid Leader Score (Momo+RS /30 · Efficiency /25 · Liquidity /20 · Theme /25, with ROC² rollover & Lagging guardrails) + Quant vs Final rank",
                    "left"
                  )}
                  {col(
                    "effScore",
                    "Eff",
                    "Kaufman Trend Efficiency (0–100: Smooth ≥65 · Orderly 45–64 · Choppy <45)"
                  )}
                  {col(
                    "emaRank24",
                    "EMA",
                    "24-State (4!) EMA Stack Alignment (10>20>50 Leading · Mediocre · 50>20>10 Lagging)",
                    "left"
                  )}
                  {col("mcapB", "MCap", "Market Capitalization ($B / $T)")}
                  {col("advM", "ADV", "Average Daily Dollar Volume ($M / $B)")}
                  {col("px", "Px", "Live or last close price")}
                  {col("chg", "Chg%", "Live or session % change")}
                  {col("vsSpy", "vsSPY", "Relative session % spread vs SPY (Chg% − SPY%)")}
                  {col(
                    "zvr",
                    "ZVR",
                    "Zanger Volume Ratio vs 10d intraday profile (falls back to EOD RVol)"
                  )}
                  {col("cr", "CR%", "Closing / intraday range % (green ≥65%, red <35%)")}
                  {col("rs", "RS", "Relative Strength rank (1–99)")}
                  {col("eps", "EPS", EPS_TIP)}
                  {col("r3m", "3M%", "3-month price return %")}
                  {col("off52", "Off 52wH", "% distance from 52-week high")}
                  {col(
                    "layer",
                    "Layer",
                    "ThemePulse layer, LEAD/EMERG status, and Druckenmiller ROC²",
                    "left"
                  )}
                  {col(
                    "flagsText",
                    "Flags",
                    "Imminent Earnings / Peer ER, ROC² rollover, 30m Pivot, and VCS signals",
                    "left"
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const on = chartTicker === r.t;
                  const s = r.s || stockMap?.[r.t];
                  const isOwnEr = Boolean(r.erTag && r.erTag.startsWith("⚠️ ER "));
                  const isRocRollover = r.roc2 != null && r.roc2 <= -15;
                  const rocColor = rocTone(r.roc2, A);
                  const showPivotFlag =
                    r.pivot &&
                    (r.pivot.actionable ||
                      r.pivot.state === "TRIGGERED" ||
                      r.pivot.state === "ARMED" ||
                      r.pivot.orStatus === "ORH_BO");
                  const pivotColor =
                    r.pivot?.state === "TRIGGERED" || r.pivot?.orStatus === "ORH_BO"
                      ? A.green
                      : r.pivot?.state === "ARMED"
                        ? "#fbbf24"
                        : A.cyan || "#38bdf8";
                  const showVcsFlag = r.vcs && (r.vcs.score >= 60 || r.vcs.breakingOut);
                  const vcsColor =
                    r.vcs && (r.vcs.score >= 80 || r.vcs.breakingOut)
                      ? VCS_COLORS.high
                      : VCS_COLORS.low;
                  const hasAnyFlag = Boolean(
                    r.erTag || isRocRollover || showPivotFlag || showVcsFlag
                  );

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
                        boxShadow: on ? `inset 2px 0 0 ${TML_ACCENT}` : "none",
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
                          <span
                            title={r.company ? `${r.t} — ${r.company}` : r.t}
                            style={{
                              color: on ? TML_ACCENT : A.text,
                              fontWeight: 700,
                              fontFamily: MONO,
                            }}
                          >
                            {r.t}
                          </span>
                          {scope === "all" && (
                            <span
                              title={
                                r.tier === "inst"
                                  ? "Institutional TML ($10B+)"
                                  : "High-Beta Leader ($1B–$10B)"
                              }
                              style={{ fontSize: 9.5, lineHeight: 1 }}
                            >
                              {r.tier === "inst" ? "👑" : "🚀"}
                            </span>
                          )}
                          {r.srcTag ? (
                            <span
                              title={r.srcTag === "P" ? "In Portfolio" : "In Watchlist"}
                              style={{
                                fontSize: 9,
                                fontWeight: 800,
                                fontFamily: MONO,
                                color: r.srcTag === "P" ? "#fbbf24" : A.cyan || "#38bdf8",
                                border: `1px solid ${
                                  r.srcTag === "P"
                                    ? "#fbbf2455"
                                    : `${A.cyan || "#38bdf8"}55`
                                }`,
                                borderRadius: 3,
                                padding: "0 3px",
                                lineHeight: "13px",
                              }}
                            >
                              {r.srcTag}
                            </span>
                          ) : null}
                          <TierMark t={r.t} />
                          <EarningsBadge s={s} />
                          <RslDot tip={r.rsl} A={A} />
                        </div>
                      </td>

                      {/* 4-Factor Score Bar */}
                      <td style={std("left", { whiteSpace: "nowrap" })}>
                        <FactorScoreBar
                          factorScore={r.factorScore}
                          pct={computeFactorScorePercentile(r.factorScore?.finalScore, stockMap).pct}
                          A={A}
                          compact
                        />
                      </td>

                      {/* Trend Efficiency */}
                      <td
                        title={
                          r.efficiency
                            ? `Trend Efficiency ${r.efficiency.score}/100 (${r.efficiency.tier}) · Direction: ${r.efficiency.direction}${r.efficiency.ker20 != null ? ` · KER20 ${(r.efficiency.ker20 * 100).toFixed(0)}%` : ""}${r.efficiency.ker40 != null ? ` · KER40 ${(r.efficiency.ker40 * 100).toFixed(0)}%` : ""} · Source: ${r.efficiency.source}`
                            : "Trend Efficiency unavailable"
                        }
                        style={std("right", {
                          fontFamily: MONO,
                          fontWeight: (r.effScore ?? 0) >= 65 ? 700 : 500,
                          color:
                            r.effScore == null
                              ? A.textMuted
                              : r.effScore >= 65
                                ? A.green
                                : r.effScore >= 45
                                  ? A.cyan || "#38bdf8"
                                  : "#fbbf24",
                          whiteSpace: "nowrap",
                        })}
                      >
                        {r.effScore != null ? Math.round(r.effScore) : "—"}
                      </td>

                      {/* 24-State EMA Stack Alignment Pill */}
                      <td style={std("left", { whiteSpace: "nowrap" })}>
                        <EmaStackPill emaStack={r.emaStack} A={A} />
                      </td>

                      {/* MCap */}
                      <td
                        title={
                          r.tier === "inst"
                            ? "Institutional TML ($10B+)"
                            : "High-Beta Leader ($1B–$10B)"
                        }
                        style={std("right", {
                          fontFamily: MONO,
                          color: (r.mcapB ?? 0) >= 50 ? A.text : A.textDim,
                          fontWeight: (r.mcapB ?? 0) >= 100 ? 700 : 500,
                          whiteSpace: "nowrap",
                        })}
                      >
                        {fmtMcap(r.mcapB)}
                      </td>

                      {/* ADV */}
                      <td
                        style={std("right", {
                          fontFamily: MONO,
                          color: (r.advM ?? 0) >= 500 ? A.text : A.textDim,
                          fontWeight: (r.advM ?? 0) >= 500 ? 600 : 400,
                          whiteSpace: "nowrap",
                        })}
                      >
                        {fmtAdv(r.advM)}
                      </td>

                      {/* Px */}
                      <td
                        style={std("right", {
                          fontFamily: MONO,
                          color: A.text,
                          whiteSpace: "nowrap",
                        })}
                      >
                        {fmtPx(r.px)}
                      </td>

                      {/* Chg% */}
                      <td
                        style={std("right", {
                          fontFamily: MONO,
                          fontWeight: 700,
                          color: pc(r.chg),
                          whiteSpace: "nowrap",
                        })}
                      >
                        {fmtSignedPct(r.chg, 1)}
                      </td>

                      {/* vsSPY */}
                      <td
                        style={std("right", {
                          fontFamily: MONO,
                          fontWeight: r.vsSpy != null && Math.abs(r.vsSpy) >= 1 ? 700 : 500,
                          color: pc(r.vsSpy),
                          whiteSpace: "nowrap",
                        })}
                      >
                        {fmtSignedPct(r.vsSpy, 1)}
                      </td>

                      {/* ZVR */}
                      <td
                        style={std("right", {
                          fontFamily: MONO,
                          color:
                            r.zvr == null
                              ? A.textMuted
                              : r.zvr >= 2
                                ? "#fbbf24"
                                : r.zvr >= 1.5
                                  ? A.green
                                  : A.textDim,
                          fontWeight: (r.zvr ?? 0) >= 1.5 ? 700 : 400,
                          whiteSpace: "nowrap",
                        })}
                      >
                        {r.zvr != null ? `${r.zvr.toFixed(1)}×` : "—"}
                      </td>

                      {/* CR% */}
                      <td style={std("right", { fontFamily: MONO, whiteSpace: "nowrap" })}>
                        {r.cr == null ? (
                          <span style={{ color: A.textMuted }}>—</span>
                        ) : r.cr >= 65 ? (
                          <span
                            style={{
                              color: A.green,
                              fontWeight: 700,
                              background: `${A.green}18`,
                              border: `1px solid ${A.green}44`,
                              borderRadius: 3,
                              padding: "0.5px 4px",
                            }}
                          >
                            {r.cr}%
                          </span>
                        ) : r.cr < 35 ? (
                          <span
                            style={{
                              color: A.red,
                              fontWeight: 700,
                              background: `${A.red}18`,
                              border: `1px solid ${A.red}44`,
                              borderRadius: 3,
                              padding: "0.5px 4px",
                            }}
                          >
                            {r.cr}%
                          </span>
                        ) : (
                          <span style={{ color: A.textDim }}>{r.cr}%</span>
                        )}
                      </td>

                      {/* RS */}
                      <td
                        style={std("right", {
                          fontFamily: MONO,
                          fontWeight: 700,
                          color:
                            r.rs >= 95
                              ? "#fbbf24"
                              : r.rs >= 90
                                ? A.green
                                : r.rs != null
                                  ? A.yellow
                                  : A.textMuted,
                        })}
                      >
                        {r.rs ?? "—"}
                      </td>

                      {/* EPS */}
                      <td
                        title={r.epsTip || ""}
                        style={std("right", {
                          fontFamily: MONO,
                          color:
                            r.eps >= 80
                              ? A.green
                              : r.eps >= 50
                                ? A.yellow
                                : r.eps != null
                                  ? A.red
                                  : A.textMuted,
                          whiteSpace: "nowrap",
                        })}
                      >
                        {r.eps ?? "—"}
                        {r.epsAcc ? <span style={{ color: A.green, fontSize: 10 }}>▲</span> : null}
                      </td>

                      {/* 3M% */}
                      <td
                        style={std("right", {
                          fontFamily: MONO,
                          color: pc(r.r3m),
                          whiteSpace: "nowrap",
                        })}
                      >
                        {fmtSignedPct(r.r3m, 0)}
                      </td>

                      {/* Off 52wH */}
                      <td
                        style={std("right", {
                          fontFamily: MONO,
                          color: (r.off52 ?? -99) >= -5 ? A.green : A.textDim,
                          fontWeight: (r.off52 ?? -99) >= -3 ? 700 : 400,
                          whiteSpace: "nowrap",
                        })}
                      >
                        {fmtSignedPct(r.off52, 1)}
                      </td>

                      {/* Layer + LEAD/EMERG + ROC² */}
                      <td style={std("left", { whiteSpace: "nowrap" })}>
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <span
                            style={{
                              fontSize: 10.5,
                              maxWidth: 135,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              display: "inline-block",
                            }}
                          >
                            <LayerLink r={r} A={A} onLayer={onLayer} />
                          </span>
                          {r.layerSt === "lead" ? (
                            <Pill label="LEAD" color={A.green} title="Leading ThemePulse layer" />
                          ) : r.layerSt === "emerg" ? (
                            <Pill
                              label="EMERG"
                              color={A.cyan || "#38bdf8"}
                              title="Emerging ThemePulse layer"
                            />
                          ) : null}
                          {r.roc2 != null && (
                            <Pill
                              label={`ROC² ${r.roc2 > 0 ? "+" : ""}${Math.round(r.roc2)}`}
                              color={rocColor}
                              title={`Druckenmiller ROC² (layer momentum acceleration): ${r.roc2 > 0 ? "+" : ""}${Math.round(r.roc2)} (≥+10 accelerating, ≤-15 rolling over)`}
                            />
                          )}
                        </div>
                      </td>

                      {/* Flags */}
                      <td style={std("left", { whiteSpace: "nowrap" })}>
                        {!hasAnyFlag ? (
                          <span style={{ color: A.textMuted, fontFamily: MONO }}>—</span>
                        ) : (
                          <div
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              flexWrap: "nowrap",
                            }}
                          >
                            {r.erTag && (
                              <Pill
                                label={r.erTag}
                                color={isOwnEr ? A.red : "#fbbf24"}
                                title={
                                  isOwnEr
                                    ? "Stock reports earnings within 3 days"
                                    : "Major $10B+ layer peer reports earnings within 3 days"
                                }
                              />
                            )}
                            {isRocRollover && (
                              <Pill
                                label="⚠️ ROC²↘"
                                color={r.roc2 <= -25 ? A.red : "#fbbf24"}
                                title={`Layer ROC² rolling over (${Math.round(r.roc2)}) — watch for leader distribution`}
                              />
                            )}
                            {showPivotFlag && (
                              <Pill
                                label={`30m ${r.pivot.badge || r.pivot.state}`}
                                color={pivotColor}
                                title={`30m Pivot: ${r.pivot.badge || r.pivot.state}${r.pivot.entry != null ? ` · Entry $${r.pivot.entry.toFixed(2)}` : ""}${r.pivot.riskPct != null ? ` · Risk -${Math.abs(r.pivot.riskPct).toFixed(1)}%` : ""}`}
                              />
                            )}
                            {showVcsFlag && (
                              <Pill
                                label={`VCS ${Math.round(r.vcs.score)}${r.vcs.breakingOut ? " BO" : ""}`}
                                color={vcsColor}
                                title={`Volatility Contraction Score ${r.vcs.score.toFixed(0)} (${r.vcs.shortLabel || r.vcs.zone})${r.vcs.daysTight ? ` · ${r.vcs.daysTight}d tight` : ""}`}
                              />
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      )}

      {/* Sub-Tab 2: Theme Heat Card Grid */}
      {tmlView === "themes" && (
        !themeCards.length ? (
          renderEmptyState()
        ) : (
          <div>
            {activeTheme && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "4px 8px",
                  marginBottom: 8,
                  borderRadius: 6,
                  background: `${TML_ACCENT}12`,
                  border: `1px solid ${TML_ACCENT}44`,
                  fontSize: 10.5,
                  fontFamily: MONO,
                  color: A.textDim,
                }}
              >
                <span>
                  Filtered to theme <strong style={{ color: TML_ACCENT }}>{activeTheme}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => onSelectTheme?.(null)}
                  style={{
                    background: "transparent",
                    border: "none",
                    color: TML_ACCENT,
                    fontSize: 10.5,
                    fontFamily: MONO,
                    fontWeight: 700,
                    cursor: "pointer",
                    padding: 0,
                  }}
                >
                  Show all themes ×
                </button>
              </div>
            )}

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
                gap: 10,
              }}
            >
              {themeCards.map((card) => {
                const greenCol = pctTone(card.pctGreen, A);
                const scCol = scoreTone(card.avgScore, A);
                const barPct = card.avgScore != null ? clamp(card.avgScore, 0, 100) : 0;
                const rocCol = rocTone(card.dominantRoc2, A);

                const openThemeRanking = () => {
                  onSelectTheme?.(card.filterable ? card.theme : null);
                  selectSubView("ranking");
                };

                return (
                  <div
                    key={card.theme}
                    style={{
                      background: A.bgCard,
                      border: `1px solid ${A.border}`,
                      borderRadius: 9,
                      padding: "10px 11px",
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    {/* Clickable Card Header → Filter Ranking to Theme */}
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={openThemeRanking}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openThemeRanking();
                        }
                      }}
                      title={`Filter Ranking to ${card.theme} (${card.count} leader${card.count === 1 ? "" : "s"})`}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        cursor: "pointer",
                      }}
                    >
                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          minWidth: 0,
                        }}
                      >
                        <span
                          style={{
                            fontFamily: MONO,
                            fontSize: 10.5,
                            fontWeight: 800,
                            color: card.rank <= 3 ? TML_ACCENT : A.textMuted,
                            flexShrink: 0,
                          }}
                        >
                          #{card.rank}
                        </span>
                        <span
                          style={{
                            fontSize: 12.5,
                            fontWeight: 700,
                            color: A.text,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {card.theme}
                        </span>
                      </div>

                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                          flexShrink: 0,
                        }}
                      >
                        <span
                          style={{
                            fontFamily: MONO,
                            fontSize: 10,
                            color: A.textMuted,
                            fontWeight: 600,
                          }}
                        >
                          {card.count}
                        </span>
                        <span
                          style={{
                            fontFamily: MONO,
                            fontSize: 10,
                            fontWeight: 800,
                            color: greenCol,
                            background: `${greenCol}1a`,
                            border: `1px solid ${greenCol}4d`,
                            borderRadius: 10,
                            padding: "1px 6px",
                            lineHeight: "13px",
                          }}
                        >
                          {card.pctGreen}% ↑
                        </span>
                      </div>
                    </div>

                    {/* Avg Score + Avg Efficiency + Dominant ROC² */}
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                        fontFamily: MONO,
                        fontSize: 10.5,
                      }}
                    >
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                        <span style={{ color: A.textMuted }}>
                          Score{" "}
                          <strong style={{ color: scCol }}>
                            {card.avgScore != null ? card.avgScore.toFixed(1) : "—"}
                          </strong>
                        </span>
                        <span style={{ color: A.textMuted }}>
                          Eff{" "}
                          <strong
                            style={{
                              color:
                                card.avgEff == null
                                  ? A.textMuted
                                  : card.avgEff >= 65
                                    ? A.green
                                    : card.avgEff >= 45
                                      ? A.cyan || "#38bdf8"
                                      : "#fbbf24",
                            }}
                          >
                            {card.avgEff != null ? Math.round(card.avgEff) : "—"}
                          </strong>
                        </span>
                      </div>

                      {card.dominantRoc2 != null ? (
                        <Pill
                          label={`ROC² ${card.dominantRoc2 > 0 ? "+" : ""}${Math.round(card.dominantRoc2)}`}
                          color={rocCol}
                          title={`Median layer ROC² across ${card.theme}: ${card.dominantRoc2 > 0 ? "+" : ""}${Math.round(card.dominantRoc2)}`}
                        />
                      ) : card.dominantSt === "lead" ? (
                        <Pill label="LEAD" color={A.green} title="Leading ThemePulse layer" />
                      ) : card.dominantSt === "emerg" ? (
                        <Pill
                          label="EMERG"
                          color={A.cyan || "#38bdf8"}
                          title="Emerging ThemePulse layer"
                        />
                      ) : null}
                    </div>

                    {/* Clean Horizontal Score Bar */}
                    <div
                      style={{
                        width: "100%",
                        height: 5,
                        borderRadius: 3,
                        background: A.bgHover || "rgba(148,163,184,0.12)",
                        overflow: "hidden",
                      }}
                    >
                      <div
                        style={{
                          width: `${barPct}%`,
                          height: "100%",
                          borderRadius: 3,
                          background: scCol,
                          transition: "width 180ms ease",
                        }}
                      />
                    </div>

                    {/* Clickable Ticker Chips */}
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5, paddingTop: 2 }}>
                      {card.leaders.map((r) => {
                        const selected = chartTicker === r.t;
                        return (
                          <button
                            key={r.t}
                            type="button"
                            onClick={() => onRowClick?.(r)}
                            title={`${r.t}${r.company ? ` — ${r.company}` : ""} · Score ${r.finalScore != null ? r.finalScore.toFixed(1) : "—"} · Chg ${fmtSignedPct(r.chg, 1)}`}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              padding: "2.5px 6.5px",
                              borderRadius: 5,
                              background: selected
                                ? `${TML_ACCENT}1f`
                                : A.bgHover || "rgba(148,163,184,0.08)",
                              border: `1px solid ${selected ? TML_ACCENT : A.border}`,
                              fontFamily: MONO,
                              fontSize: 10.5,
                              cursor: "pointer",
                              lineHeight: "14px",
                            }}
                          >
                            <span style={{ fontWeight: 700, color: selected ? TML_ACCENT : A.text }}>
                              {r.t}
                            </span>
                            <span style={{ fontWeight: 600, color: pc(r.chg) }}>
                              {fmtSignedPct(r.chg, 1)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )
      )}

      {/* Sub-Tab 3: Dedicated EMA Trend View */}
      {tmlView === "trend" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {/* Concise 1-Line Breadth Summary Strip */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "6px 12px",
              padding: "7px 10px",
              borderRadius: 8,
              background: A.bgCard,
              border: `1px solid ${br.total > 0 ? vStyle.border : A.border}`,
              fontFamily: MONO,
              fontSize: 10.5,
              color: A.textDim,
            }}
          >
            <span
              style={{
                display: "inline-block",
                padding: "1.5px 7px",
                borderRadius: 4,
                fontSize: 10,
                fontWeight: 800,
                letterSpacing: 0.3,
                color: br.total > 0 ? vStyle.color : A.textMuted,
                background: br.total > 0 ? vStyle.bg : "transparent",
                border: `1px solid ${br.total > 0 ? vStyle.border : A.border}`,
                whiteSpace: "nowrap",
              }}
            >
              {br.total > 0 ? br.verdict : "NO LEADERS"}
            </span>

            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "4px 10px",
              }}
            >
              <span>
                Green:{" "}
                <strong style={{ color: pctTone(br.pctGreen, A) }}>
                  {br.green}/{br.total} ({br.pctGreen}%)
                </strong>
              </span>
              <span style={{ color: A.textMuted }}>·</span>
              <span>
                CR ≥ 65%:{" "}
                <strong
                  style={{
                    color: br.pctCr65 >= 50 ? A.green : br.pctCr65 >= 35 ? "#fbbf24" : A.red,
                  }}
                >
                  {br.pctCr65}%
                </strong>
              </span>
              <span style={{ color: A.textMuted }}>·</span>
              <span>
                Med vsSPY:{" "}
                <strong style={{ color: pc(br.medianVsSpy) }}>
                  {fmtSignedPct(br.medianVsSpy, 1)}
                </strong>
              </span>
              <span style={{ color: A.textMuted }}>·</span>
              <span>
                Non-Health:{" "}
                <strong style={{ color: pctTone(nhBr.pctGreen, A) }}>
                  {nhBr.green}/{nhBr.total} ({nhBr.pctGreen}%)
                </strong>
              </span>
              <span style={{ color: A.textMuted }}>·</span>
              <span>
                EMA:{" "}
                <strong style={{ color: "#4ade80" }}>{emaCounts.leading} Lead</strong>
                <span style={{ color: A.textMuted }}> / </span>
                <strong style={{ color: A.textDim }}>{emaCounts.mediocre} Med</strong>
                <span style={{ color: A.textMuted }}> / </span>
                <strong style={{ color: A.red }}>{emaCounts.lagging} Lag</strong>
              </span>
            </div>
          </div>

          <EmaTrendBreadthChart
            A={A}
            series={emaBreadthSeries?.series || []}
            latest={emaBreadthSeries?.latest || null}
            tickerCount={emaBreadthSeries?.tickerCount || 0}
            loading={emaHydrating}
            hydratedCount={emaHydratedCount}
            totalCount={emaTotalCount}
            defaultExpanded={true}
          />
        </div>
      )}
    </div>
  );
}

export default TmlScannerView;
