// ThemePulse Unified "🏆 Top Setups" Cross-Scanner View:
// Calm, IronmanSec-inspired high-signal table fusing Leaders, Entry Setups,
// and Momentum scanners with AGENTS.md $10B+ Institutional DNA gating.

import { useEffect, useMemo, useRef, useState } from "react";
import { authFetch } from "../utils.js";
import {
  CopyTickersBtn,
  FlagButton,
  LayerLink,
  MONO,
  td,
  th,
} from "./core.jsx";
import { EmaStackPill, FactorScoreBar } from "./LeaderDossierCard.jsx";
import { applyPinnedRowOrder, computeFactorScorePercentile } from "./liquidLeaderMath.js";
import {
  SEEDED_ACTIVE_STRANGLES,
  buildStrangleScreenerBoard,
} from "./coveredStrangleMath.js";

const ACTIVE_STRANGLES_KEY = "tp-active-strangles-v2";
function readActiveStrangleTickers() {
  try {
    const raw = localStorage.getItem(ACTIVE_STRANGLES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length) {
        return parsed.map((p) => p?.ticker).filter(Boolean);
      }
    }
  } catch { /* ignore */ }
  return SEEDED_ACTIVE_STRANGLES.map((p) => p.ticker);
}

const SHORT_PUT_WINDOWS = {
  "25-30": { min: 25, max: 30, label: "25–30 DTE" },
  "30-45": { min: 30, max: 45, label: "30–45 DTE" },
};
const SHORT_PUT_CACHE_TTL_MS = 2 * 60 * 1000;

function fmtExpShort(iso) {
  if (!iso || iso.length < 10) return "—";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const parts = iso.slice(0, 10).split("-");
  const m = months[Number(parts[1]) - 1];
  const d = Number(parts[2]);
  return m && Number.isFinite(d) ? `${m} ${d}` : iso;
}

const TRIGGER_TONES = {
  green: "#4ade80",
  amber: "#fbbf24",
  cyan: "#38bdf8",
  red: "#f87171",
  muted: "#94a3b8",
};

function fmtPx(v) {
  return v != null && Number.isFinite(v) ? `$${v.toFixed(2)}` : "—";
}

function fmtChg(v) {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
}

function effColor(score, A) {
  if (score == null || !Number.isFinite(score)) return A.textMuted;
  if (score >= 65) return A.green || "#4ade80";
  if (score >= 45) return A.cyan || "#38bdf8";
  return A.textMuted || "#94a3b8";
}

function TogglePill({ active, onClick, label, title, accent, A }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      style={{
        background: active ? `${accent}1e` : "transparent",
        border: `1px solid ${active ? accent : A.border}`,
        color: active ? accent : A.textDim,
        borderRadius: 6,
        padding: "3px 8px",
        fontSize: 10.5,
        fontFamily: MONO,
        fontWeight: active ? 700 : 600,
        cursor: "pointer",
        whiteSpace: "nowrap",
        lineHeight: "15px",
      }}
    >
      {label}
    </button>
  );
}

function WatchStar({ t, active, onToggle, A }) {
  if (!onToggle) return null;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle(t);
      }}
      title={active ? `Remove ${t} from Watchlist` : `Add ${t} to Watchlist`}
      aria-label={active ? `Remove ${t} from Watchlist` : `Add ${t} to Watchlist`}
      style={{
        background: "none",
        border: "none",
        padding: 0,
        margin: 0,
        cursor: "pointer",
        fontSize: 12,
        lineHeight: 1,
        color: active ? "#fbbf24" : A.textMuted,
        opacity: active ? 1 : 0.42,
      }}
    >
      {active ? "★" : "☆"}
    </button>
  );
}

export function TopSetupsView({
  A = {},
  data = null,
  loading = false,
  hydratedCount = 0,
  totalCount = 0,
  chartTicker = null,
  onRowClick,
  onLayer,
  stockMap = null,
  tickerLayer = null,
  wlSet = null,
  onToggleWatch,
}) {
  const [scope, setScope] = useState("dna"); // "dna" | "all" | "watchlist" | "short_puts"
  const [themeFilter, setThemeFilter] = useState("");
  const [movingOnly, setMovingOnly] = useState(false);
  const [sortBy, setSortBy] = useState("confluence"); // "confluence" | "live"
  const [volOkOnly, setVolOkOnly] = useState(false);
  const [leadingEmaOnly, setLeadingEmaOnly] = useState(false);
  const [tightOnly, setTightOnly] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [pinnedOrder, setPinnedOrder] = useState(null);

  // ── Put-Protected Covered Strangle Screener state ──
  const [putPool, setPutPool] = useState("watchlist"); // "watchlist" | "dna15"
  const [putWindow, setPutWindow] = useState("25-30"); // "25-30" | "30-45"
  const [putBudgetK, setPutBudgetK] = useState(40); // stock core budget in $K (default $40K)
  const [putErSafeOnly, setPutErSafeOnly] = useState(false);
  const [putUncorrOnly, setPutUncorrOnly] = useState(false);
  const [putBelow50Only, setPutBelow50Only] = useState(false);
  const [putNonce, setPutNonce] = useState(0);
  const [putBundles, setPutBundles] = useState([]);
  const [putLoading, setPutLoading] = useState(false);
  const [putError, setPutError] = useState(null);
  const putCacheRef = useRef(new Map());

  const allRows = useMemo(() => (Array.isArray(data?.allRows) ? data.allRows : []), [data]);
  const dnaRows = useMemo(() => (Array.isArray(data?.dnaRows) ? data.dnaRows : []), [data]);
  const rowByTicker = useMemo(() => {
    const m = new Map();
    for (const r of allRows) m.set(r.t, r);
    return m;
  }, [allRows]);

  const wlAllTickers = useMemo(() => (wlSet?.size ? [...wlSet].slice(0, 24) : []), [wlSet]);
  const dnaPoolTickers = useMemo(
    () => (dnaRows.length ? dnaRows : allRows).slice(0, 15).map((r) => r.t),
    [dnaRows, allRows],
  );
  const effectivePutPool = putPool === "watchlist" && wlAllTickers.length === 0 ? "dna15" : putPool;
  const putTargetTickers = effectivePutPool === "watchlist" ? wlAllTickers : dnaPoolTickers;
  const putTickersKey = putTargetTickers.join(",");

  useEffect(() => {
    if (scope !== "short_puts") return;
    if (!putTargetTickers.length) {
      setPutBundles([]);
      setPutLoading(false);
      setPutError(null);
      return;
    }
    const win = SHORT_PUT_WINDOWS[putWindow] || SHORT_PUT_WINDOWS["25-30"];
    const cacheKey = `strangle:${putTickersKey}|${win.min}-${win.max}`;
    const cached = putNonce === 0 ? putCacheRef.current.get(cacheKey) : null;
    if (cached && Date.now() - cached.ts < SHORT_PUT_CACHE_TTL_MS) {
      setPutBundles(cached.items);
      setPutLoading(false);
      setPutError(null);
      return;
    }
    const ac = new AbortController();
    setPutLoading(true);
    setPutError(null);
    authFetch(
      `/api/options?mode=scan&tickers=${encodeURIComponent(putTickersKey)}&swing=0&shortPut=1&strangle=1&putDteMin=${win.min}&putDteMax=${win.max}`,
      { signal: ac.signal }
    )
      .then((r) => {
        if (!r.ok) throw new Error(`Options scan HTTP ${r.status}`);
        return r.json();
      })
      .then((json) => {
        if (ac.signal.aborted) return;
        const items = Array.isArray(json?.items) ? json.items : [];
        putCacheRef.current.set(cacheKey, { items, ts: Date.now() });
        setPutBundles(items);
        setPutLoading(false);
      })
      .catch((e) => {
        if (ac.signal.aborted) return;
        setPutError(e?.message || "Failed to load Put-Protected Strangle chains");
        setPutLoading(false);
      });
    return () => ac.abort();
  }, [scope, putTickersKey, putWindow, putNonce, putTargetTickers.length]);

  const activeStrangleTickers = useMemo(
    () => (scope === "short_puts" ? readActiveStrangleTickers() : []),
    [scope]
  );

  const strangleBoard = useMemo(() => {
    const win = SHORT_PUT_WINDOWS[putWindow] || SHORT_PUT_WINDOWS["25-30"];
    return buildStrangleScreenerBoard(putBundles, {
      stockMap: stockMap || {},
      tickerLayer: tickerLayer || {},
      rowByTicker,
      activeTickers: activeStrangleTickers,
      minDte: win.min,
      maxDte: win.max,
      budgetUsd: putBudgetK * 1000,
    });
  }, [putBundles, stockMap, tickerLayer, rowByTicker, activeStrangleTickers, putWindow, putBudgetK]);

  const filteredStrangleRows = useMemo(() => {
    return strangleBoard.rows.filter((r) => {
      if (putErSafeOnly && (r.erBeforeExpiry || r.guard.hasPeerErRisk)) return false;
      if (putUncorrOnly && r.guard.isCorrelated) return false;
      if (putBelow50Only && !r.putBelow50d) return false;
      return true;
    });
  }, [strangleBoard.rows, putErSafeOnly, putUncorrOnly, putBelow50Only]);
  const counts = data?.counts || {
    total: allRows.length,
    dna: dnaRows.length,
    volConfirmed: 0,
    leadingEma: 0,
    movingToday: 0,
    dnaMovingToday: 0,
  };

  const watchedRows = useMemo(
    () => (wlSet?.size ? allRows.filter((r) => wlSet.has(r.t)) : []),
    [allRows, wlSet],
  );
  const watchedCount = watchedRows.length;

  const baseRows = scope === "dna" ? dnaRows : scope === "watchlist" ? watchedRows : allRows;

  const movingCount = useMemo(
    () => baseRows.reduce((acc, r) => acc + (r.isLiveMover ? 1 : 0), 0),
    [baseRows],
  );

  // Theme dropdown options derived from current scope (fallback to data.themes)
  const themeOptions = useMemo(() => {
    const seen = new Set();
    const out = [];
    const src = baseRows.length > 0 ? baseRows : allRows;
    for (const r of src) {
      if (r.theme && !seen.has(r.theme)) {
        seen.add(r.theme);
        out.push(r.theme);
      }
    }
    if (out.length === 0 && Array.isArray(data?.themes)) {
      for (const item of data.themes) {
        const name = typeof item === "string" ? item : item?.theme;
        if (name && !seen.has(name)) {
          seen.add(name);
          out.push(name);
        }
      }
    }
    return out;
  }, [baseRows, allRows, data]);

  const activeTheme = themeFilter && themeOptions.includes(themeFilter) ? themeFilter : "";

  useEffect(() => {
    setPinnedOrder(null);
  }, [scope, sortBy, activeTheme, movingOnly, volOkOnly, leadingEmaOnly, tightOnly]);

  const liveFilteredRows = useMemo(() => {
    const rows = baseRows.filter((r) => {
      if (activeTheme && r.theme !== activeTheme) return false;
      if (movingOnly && !r.isLiveMover) return false;
      if (volOkOnly && !r.volConfirmed) return false;
      if (leadingEmaOnly && r.emaStack?.tier !== "Leading") return false;
      if (tightOnly && !r.stopExt?.actionable) return false;
      return true;
    });
    if (sortBy === "live") {
      return [...rows].sort(
        (a, b) =>
          (b.moverScore ?? 0) - (a.moverScore ?? 0) ||
          Number(Boolean(b.isBreakout)) - Number(Boolean(a.isBreakout)) ||
          (b.zvr ?? -1) - (a.zvr ?? -1) ||
          (b.chg ?? -999) - (a.chg ?? -999) ||
          a.t.localeCompare(b.t),
      );
    }
    return rows;
  }, [baseRows, activeTheme, movingOnly, volOkOnly, leadingEmaOnly, tightOnly, sortBy]);

  const { rows: filteredRows, orderChanged } = useMemo(
    () => applyPinnedRowOrder(liveFilteredRows, pinnedOrder, (r) => r.t),
    [liveFilteredRows, pinnedOrder],
  );

  const visibleRows = useMemo(
    () => (showAll ? filteredRows : filteredRows.slice(0, 15)),
    [filteredRows, showAll],
  );

  const visibleTickers = useMemo(
    () =>
      scope === "short_puts"
        ? filteredStrangleRows.map((r) => r.ticker)
        : visibleRows.map((r) => r.t),
    [scope, filteredStrangleRows, visibleRows],
  );

  const border = A.border || "rgba(148,163,184,0.2)";
  const bgCard = A.bgCard || "#0f172a";
  const bgHover = A.bgHover || "rgba(148,163,184,0.08)";
  const text = A.text || "#f8fafc";
  const textDim = A.textDim || "#cbd5e1";
  const textMuted = A.textMuted || "#94a3b8";
  const green = A.green || "#4ade80";
  const red = A.red || "#f87171";
  const cyan = A.cyan || "#38bdf8";
  const orange = A.orange || "#fb923c";

  const cellStyle = (align = "left", extra = {}) => ({
    ...td(A, align),
    padding: "7px 8px",
    fontSize: 11.5,
    verticalAlign: "middle",
    borderBottom: `1px solid ${border}`,
    ...extra,
  });

  const headStyle = (align = "left", extra = {}) => ({
    ...th(A, align),
    padding: "7px 8px",
    fontSize: 10,
    letterSpacing: 0.45,
    whiteSpace: "nowrap",
    ...extra,
  });

  const hasActiveFilters = Boolean(activeTheme || movingOnly || volOkOnly || leadingEmaOnly || tightOnly);

  return (
    <div>
      {/* Single Slim Top Toolbar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "6px 10px",
          padding: "7px 10px",
          marginBottom: 8,
          borderRadius: 8,
          background: bgHover,
          border: `1px solid ${border}`,
        }}
      >
        {/* Left: Segmented Scope Switch + Theme Dropdown + Compact Toggle Pills */}
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          {/* Segmented Scope Switch */}
          <div
            role="tablist"
            aria-label="Top Setups Scope"
            style={{
              display: "inline-flex",
              alignItems: "center",
              background: bgCard,
              border: `1px solid ${border}`,
              borderRadius: 7,
              padding: 2,
              gap: 2,
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={scope === "dna"}
              onClick={() => setScope("dna")}
              title="Strict AGENTS.md Institutional DNA: $10B+ MCap · ADR ≥ 3.5% · A+ Strike Sector · No ER ≤ 10d · No 2-Strike Ban · No ROC² Rollover · Non-Lagging EMA"
              style={{
                background: scope === "dna" ? `${green}1f` : "transparent",
                border: `1px solid ${scope === "dna" ? `${green}66` : "transparent"}`,
                color: scope === "dna" ? green : textDim,
                borderRadius: 5,
                padding: "3px 9px",
                fontSize: 11,
                fontFamily: MONO,
                fontWeight: scope === "dna" ? 800 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              🎯 $10B+ Edge ({counts.dna})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "all"}
              onClick={() => setScope("all")}
              title="All operating equities appearing in 2+ scanners (or APEX Confluence / A+ My 2026 DNA)"
              style={{
                background: scope === "all" ? `${cyan}1f` : "transparent",
                border: `1px solid ${scope === "all" ? `${cyan}66` : "transparent"}`,
                color: scope === "all" ? cyan : textDim,
                borderRadius: 5,
                padding: "3px 9px",
                fontSize: 11,
                fontFamily: MONO,
                fontWeight: scope === "all" ? 800 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              All Multi-Scan ({counts.total})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "watchlist"}
              onClick={() => setScope("watchlist")}
              title="Show only tickers starred in your Watchlist (premarket stalking list)"
              style={{
                background: scope === "watchlist" ? "rgba(251,191,36,0.18)" : "transparent",
                border: `1px solid ${scope === "watchlist" ? "rgba(251,191,36,0.65)" : "transparent"}`,
                color: scope === "watchlist" ? "#fbbf24" : textDim,
                borderRadius: 5,
                padding: "3px 9px",
                fontSize: 11,
                fontFamily: MONO,
                fontWeight: scope === "watchlist" ? 800 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              ★ Watchlist ({watchedCount})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "short_puts"}
              onClick={() => setScope("short_puts")}
              title="Live Put-Protected Covered Strangle screener (25–30 or 30–45 DTE) ranked by annualized yield, ER & peer-ER safety, -$2K eject room & correlation"
              style={{
                background: scope === "short_puts" ? "rgba(56,189,248,0.20)" : "transparent",
                border: `1px solid ${scope === "short_puts" ? "rgba(56,189,248,0.65)" : "transparent"}`,
                color: scope === "short_puts" ? "#38bdf8" : textDim,
                borderRadius: 5,
                padding: "3px 9px",
                fontSize: 11,
                fontFamily: MONO,
                fontWeight: scope === "short_puts" ? 800 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              🛡️ Best Strangles
            </button>
          </div>

          {scope === "short_puts" ? (
            <>
              {/* Pool Switcher: Watchlist vs Top $10B+ DNA */}
              <div
                role="group"
                aria-label="Short Put Ticker Pool"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  background: bgCard,
                  border: `1px solid ${border}`,
                  borderRadius: 6,
                  padding: 1.5,
                  gap: 1.5,
                }}
              >
                <button
                  type="button"
                  aria-pressed={effectivePutPool === "watchlist"}
                  disabled={wlAllTickers.length === 0}
                  onClick={() => setPutPool("watchlist")}
                  title="Scan all starred Watchlist tickers for 0.20Δ puts"
                  style={{
                    background: effectivePutPool === "watchlist" ? "rgba(251,191,36,0.18)" : "transparent",
                    border: `1px solid ${effectivePutPool === "watchlist" ? "rgba(251,191,36,0.55)" : "transparent"}`,
                    color: effectivePutPool === "watchlist" ? "#fbbf24" : textDim,
                    borderRadius: 4.5,
                    padding: "2px 7px",
                    fontSize: 10.5,
                    fontFamily: MONO,
                    fontWeight: effectivePutPool === "watchlist" ? 700 : 600,
                    cursor: wlAllTickers.length === 0 ? "not-allowed" : "pointer",
                    opacity: wlAllTickers.length === 0 ? 0.45 : 1,
                    whiteSpace: "nowrap",
                    lineHeight: "14px",
                  }}
                >
                  ★ Watchlist ({wlAllTickers.length})
                </button>
                <button
                  type="button"
                  aria-pressed={effectivePutPool === "dna15"}
                  onClick={() => setPutPool("dna15")}
                  title="Scan Top 15 $10B+ Edge leaders for 0.20Δ puts"
                  style={{
                    background: effectivePutPool === "dna15" ? `${green}1e` : "transparent",
                    border: `1px solid ${effectivePutPool === "dna15" ? `${green}55` : "transparent"}`,
                    color: effectivePutPool === "dna15" ? green : textDim,
                    borderRadius: 4.5,
                    padding: "2px 7px",
                    fontSize: 10.5,
                    fontFamily: MONO,
                    fontWeight: effectivePutPool === "dna15" ? 700 : 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    lineHeight: "14px",
                  }}
                >
                  🎯 Top $10B+ ({dnaPoolTickers.length})
                </button>
              </div>

              {/* DTE Window Switcher: 25–30 DTE | 30–45 DTE */}
              <div
                role="group"
                aria-label="Short Put DTE Window"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  background: bgCard,
                  border: `1px solid ${border}`,
                  borderRadius: 6,
                  padding: 1.5,
                  gap: 1.5,
                }}
              >
                {Object.entries(SHORT_PUT_WINDOWS).map(([key, meta]) => {
                  const active = putWindow === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setPutWindow(key)}
                      style={{
                        background: active ? `${cyan}1e` : "transparent",
                        border: `1px solid ${active ? `${cyan}55` : "transparent"}`,
                        color: active ? cyan : textDim,
                        borderRadius: 4.5,
                        padding: "2px 7px",
                        fontSize: 10.5,
                        fontFamily: MONO,
                        fontWeight: active ? 700 : 600,
                        cursor: "pointer",
                        whiteSpace: "nowrap",
                        lineHeight: "14px",
                      }}
                    >
                      {meta.label}
                    </button>
                  );
                })}
              </div>

              <select
                aria-label="Equity core budget"
                value={putBudgetK}
                onChange={(e) => setPutBudgetK(Number(e.target.value))}
                title="Target equity core size ($40K sweet spot; ≤$100K total max cap)"
                style={{
                  background: bgCard,
                  color: green,
                  border: `1px solid ${green}66`,
                  borderRadius: 6,
                  padding: "3px 7px",
                  fontSize: 10.5,
                  fontFamily: MONO,
                  fontWeight: 800,
                  cursor: "pointer",
                }}
              >
                {[25, 40, 60, 80].map((k) => (
                  <option key={k} value={k}>
                    Core ${k}K
                  </option>
                ))}
              </select>

              <TogglePill
                active={putErSafeOnly}
                onClick={() => setPutErSafeOnly((v) => !v)}
                label={putErSafeOnly ? `✓ ER+Peer Safe (${strangleBoard.counts.erSafe})` : `ER+Peer Safe (${strangleBoard.counts.erSafe})`}
                title="Hide campaigns where own OR peer bellwether earnings fall before expiration"
                accent={green}
                A={A}
              />
              <TogglePill
                active={putUncorrOnly}
                onClick={() => setPutUncorrOnly((v) => !v)}
                label={putUncorrOnly ? `✓ Uncorrelated (${strangleBoard.counts.uncorrelated})` : `Uncorrelated (${strangleBoard.counts.uncorrelated})`}
                title={`Hide tickers in the same sub-layer as your active strangles (${activeStrangleTickers.join(", ") || "none"})`}
                accent="#2dd4bf"
                A={A}
              />
              <TogglePill
                active={putBelow50Only}
                onClick={() => setPutBelow50Only((v) => !v)}
                label={putBelow50Only ? `✓ Below 50d (${strangleBoard.counts.below50d})` : `Below 50d (${strangleBoard.counts.below50d})`}
                title="Only show short puts seated at or below the 50-day moving average"
                accent={cyan}
                A={A}
              />
              <button
                type="button"
                onClick={() => setPutNonce((n) => n + 1)}
                disabled={putLoading}
                title="Refresh live Cboe/Yahoo option chains"
                style={{
                  background: "transparent",
                  border: `1px solid ${border}`,
                  color: textDim,
                  borderRadius: 6,
                  padding: "3px 8px",
                  fontSize: 10.5,
                  fontFamily: MONO,
                  fontWeight: 600,
                  cursor: putLoading ? "wait" : "pointer",
                  whiteSpace: "nowrap",
                  lineHeight: "15px",
                }}
              >
                {putLoading ? "Scanning…" : "↻ Refresh"}
              </button>
            </>
          ) : (
            <>
              {/* Theme Dropdown */}
              <select
                aria-label="Filter by theme"
                value={activeTheme}
                onChange={(e) => setThemeFilter(e.target.value)}
                style={{
                  background: bgCard,
                  color: activeTheme ? text : textDim,
                  border: `1px solid ${activeTheme ? cyan : border}`,
                  borderRadius: 6,
                  padding: "3.5px 8px",
                  fontSize: 11,
                  fontFamily: MONO,
                  cursor: "pointer",
                  maxWidth: 190,
                }}
              >
                <option value="">All Themes</option>
                {themeOptions.map((thName) => (
                  <option key={thName} value={thName}>
                    {thName}
                  </option>
                ))}
              </select>

              {/* Live Movers Toggle + Compact Sort Switch */}
              <TogglePill
                active={movingOnly}
                onClick={() => {
                  setMovingOnly((prev) => {
                    const next = !prev;
                    setSortBy(next ? "live" : "confluence");
                    return next;
                  });
                }}
                label={`🔥 Moving Today (${movingCount})`}
                title="Live intraday movers: Zanger / Stockbee 4% / Stockbee $ / Qullamaggie breakouts or ZVR ≥ 1.3× green surges (RS ≥ 80)"
                accent={orange}
                A={A}
              />
              <div
                role="group"
                aria-label="Sort Top Setups"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  background: bgCard,
                  border: `1px solid ${border}`,
                  borderRadius: 6,
                  padding: 1.5,
                  gap: 1.5,
                }}
              >
                <button
                  type="button"
                  aria-pressed={sortBy === "confluence"}
                  onClick={() => setSortBy("confluence")}
                  title="Sort by multi-scanner Confluence & 4-factor Rank Score"
                  style={{
                    background: sortBy === "confluence" ? `${cyan}1e` : "transparent",
                    border: `1px solid ${sortBy === "confluence" ? `${cyan}55` : "transparent"}`,
                    color: sortBy === "confluence" ? cyan : textDim,
                    borderRadius: 4.5,
                    padding: "2px 7px",
                    fontSize: 10.5,
                    fontFamily: MONO,
                    fontWeight: sortBy === "confluence" ? 700 : 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    lineHeight: "14px",
                  }}
                >
                  Confluence
                </button>
                <button
                  type="button"
                  aria-pressed={sortBy === "live"}
                  onClick={() => setSortBy("live")}
                  title="Sort by Live Action moverScore (breakouts, ZVR surge, Chg%, factor score & DNA)"
                  style={{
                    background: sortBy === "live" ? `${orange}22` : "transparent",
                    border: `1px solid ${sortBy === "live" ? `${orange}66` : "transparent"}`,
                    color: sortBy === "live" ? orange : textDim,
                    borderRadius: 4.5,
                    padding: "2px 7px",
                    fontSize: 10.5,
                    fontFamily: MONO,
                    fontWeight: sortBy === "live" ? 700 : 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    lineHeight: "14px",
                  }}
                >
                  🔥 Live Action
                </button>
              </div>

              {orderChanged && (
                <button
                  type="button"
                  onClick={() => setPinnedOrder(null)}
                  title="Row order locked while stepping through charts — click to apply latest live sort"
                  style={{
                    background: "rgba(245,158,11,0.16)",
                    border: "1px solid rgba(245,158,11,0.55)",
                    color: "#f59e0b",
                    borderRadius: 6,
                    padding: "2.5px 8px",
                    fontSize: 10.5,
                    fontFamily: MONO,
                    fontWeight: 700,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    lineHeight: "15px",
                  }}
                >
                  ↻ Re-sort
                </button>
              )}

              {/* Compact Toggle Pills */}
              <TogglePill
                active={volOkOnly}
                onClick={() => setVolOkOnly((v) => !v)}
                label={volOkOnly ? "✓ Vol OK" : "Vol OK"}
                title="Volume confirmed only: ZVR ≥ 1.3× and Closing Range ≥ 75%"
                accent={green}
                A={A}
              />
              <TogglePill
                active={tightOnly}
                onClick={() => setTightOnly((v) => !v)}
                label={tightOnly ? "✓ Tight ≤5%" : "Tight ≤5%"}
                title="Actionable buy-zone only: LoD stop ≤ -5.0% hard cap AND not extended (≤ 2.0× ADR above 20d EMA)"
                accent={cyan}
                A={A}
              />
              <TogglePill
                active={leadingEmaOnly}
                onClick={() => setLeadingEmaOnly((v) => !v)}
                label={leadingEmaOnly ? "✓ Leading EMA" : "Leading EMA"}
                title="Show only Leading EMA stacks (EMA 10 > 20 > 50)"
                accent="#a78bfa"
                A={A}
              />
              <TogglePill
                active={showAll}
                onClick={() => setShowAll((v) => !v)}
                label={showAll ? `All (${filteredRows.length})` : `Top 15 / ${filteredRows.length}`}
                title={showAll ? "Showing all matching rows — click for Top 15" : "Showing Top 15 — click to expand all"}
                accent={cyan}
                A={A}
              />
            </>
          )}
        </div>

        {/* Right: Subtle Hydration Status + Copy Tickers */}
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {scope === "short_puts" ? (
            <span
              style={{
                fontSize: 10,
                fontFamily: MONO,
                color: textMuted,
                whiteSpace: "nowrap",
              }}
            >
              {putLoading
                ? `Fetching ${putTargetTickers.length} chains…`
                : `${filteredStrangleRows.length}/${strangleBoard.counts.total} strangles`}
            </span>
          ) : loading ? (
            <span
              title="Streaming daily OHLC bars for exact Kaufman Efficiency and 24-state EMA stack"
              style={{
                fontSize: 10,
                fontFamily: MONO,
                color: textMuted,
                whiteSpace: "nowrap",
              }}
            >
              {totalCount > 0 ? `OHLC ${hydratedCount}/${totalCount}` : "Hydrating OHLC…"}
            </span>
          ) : null}
          <CopyTickersBtn
            tickers={visibleTickers}
            A={A}
            label="Copy TV"
            title={`Copy ${visibleTickers.length} visible tickers for TradingView`}
          />
        </div>
      </div>

      {/* Scope Body: Best Put-Protected Strangles Screener OR Clean 10-Column Equity Table */}
      {scope === "short_puts" ? (
        putLoading && filteredStrangleRows.length === 0 ? (
          <div
            style={{
              padding: "28px 16px",
              textAlign: "center",
              color: textMuted,
              fontSize: 12,
              fontFamily: MONO,
              borderRadius: 8,
              border: `1px dashed ${border}`,
            }}
          >
            Scanning live Cboe/Yahoo {SHORT_PUT_WINDOWS[putWindow]?.label} Put-Protected Strangles for {putTargetTickers.length} names…
          </div>
        ) : putError ? (
          <div
            style={{
              padding: "24px 16px",
              textAlign: "center",
              color: red,
              fontSize: 12,
              borderRadius: 8,
              border: `1px dashed ${red}55`,
            }}
          >
            {putError}
          </div>
        ) : filteredStrangleRows.length === 0 ? (
          <div
            style={{
              padding: "28px 16px",
              textAlign: "center",
              color: textMuted,
              fontSize: 12,
              borderRadius: 8,
              border: `1px dashed ${border}`,
            }}
          >
            {strangleBoard.counts.total > 0
              ? "No Put-Protected Strangles match the active ER / Uncorrelated / Below 50d filters."
              : "No liquid option chains returned for the selected pool."}
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={headStyle("right", { width: 30 })}>#</th>
                  <th style={headStyle("left", { minWidth: 148 })}>Ticker · Layer</th>
                  <th style={headStyle("left", { minWidth: 88 })}>Exp · DTE</th>
                  <th style={headStyle("right", { minWidth: 108 })} title="Core shares sized to budget + uncapped runner shares">
                    Shares (${putBudgetK}K)
                  </th>
                  <th style={headStyle("left", { minWidth: 146 })} title="Put Credit Spread (+long wing / -short put) · net credit · spread risk">
                    Put Spread
                  </th>
                  <th style={headStyle("left", { minWidth: 118 })} title="Covered Call strike (% OTM) · credit collected">
                    Covered Call
                  </th>
                  <th style={headStyle("right", { minWidth: 116 })} title="Total Net Credit · Annualized Yield on Max Cap · Max Capital">
                    Net · Ann%
                  </th>
                  <th style={headStyle("left", { minWidth: 158 })} title="Exact -$2,000 hard Full Eject price · Own & Peer-Bellwether ER safety">
                    🚨 -$2K Eject · ER
                  </th>
                  <th style={headStyle("right", { width: 86 })}>Studio</th>
                </tr>
              </thead>
              <tbody>
                {filteredStrangleRows.map((r, idx) => {
                  const isSelected = chartTicker === r.ticker;
                  const isWatched = Boolean(wlSet?.has?.(r.ticker));
                  const yieldCol = r.annYieldMaxCapPct >= 15 ? green : r.annYieldMaxCapPct >= 10 ? cyan : textDim;
                  const erCol = r.erBeforeExpiry ? red : r.erDays != null ? green : textMuted;
                  const peerWarn = r.guard.hasPeerErRisk ? r.guard.peerErBeforeExpiry[0] : null;
                  const corrTicker = r.guard.isCorrelated ? r.guard.sameLayerConflicts[0]?.ticker : null;

                  return (
                    <tr
                      key={r.ticker}
                      data-nav={r.ticker}
                      className={isSelected ? "tp-click-row tp-row-active" : "tp-click-row"}
                      onClick={() => onRowClick?.(r.ticker)}
                      style={{
                        cursor: onRowClick ? "pointer" : "default",
                        background: isSelected ? bgHover : "transparent",
                        boxShadow: isSelected ? `inset 2px 0 0 ${cyan}` : "none",
                        opacity: r.erBeforeExpiry || peerWarn ? 0.72 : 1,
                      }}
                    >
                      <td style={cellStyle("right", { fontFamily: MONO, fontSize: 11, fontWeight: 700, color: textMuted })}>
                        {idx + 1}
                      </td>
                      <td style={cellStyle("left")}>
                        <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                          <FlagButton t={r.ticker} A={A} />
                          <span style={{ fontFamily: MONO, fontSize: 12.5, fontWeight: 800, color: text }}>
                            {r.ticker}
                          </span>
                          <WatchStar t={r.ticker} active={isWatched} onToggle={onToggleWatch} A={A} />
                          <span style={{ fontFamily: MONO, fontSize: 10, color: textMuted }}>
                            {fmtPx(r.spot)}
                          </span>
                          {r.isActive && (
                            <span style={{ fontFamily: MONO, fontSize: 8.5, fontWeight: 800, color: green, background: `${green}18`, border: `1px solid ${green}50`, borderRadius: 3, padding: "0 4px" }}>
                              ACTIVE
                            </span>
                          )}
                          {corrTicker && (
                            <span
                              title={`Same sub-layer as your active ${corrTicker} strangle (AGENTS.md Rule #1)`}
                              style={{ fontFamily: MONO, fontSize: 8.5, fontWeight: 800, color: "#fbbf24", background: "rgba(251,191,36,0.14)", border: "1px solid rgba(251,191,36,0.5)", borderRadius: 3, padding: "0 4px" }}
                            >
                              ⚠ ={corrTicker}
                            </span>
                          )}
                        </div>
                        <div
                          style={{
                            fontSize: 10,
                            color: textMuted,
                            maxWidth: 170,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            marginTop: 1,
                          }}
                        >
                          {r.theme && r.theme !== "—" ? r.theme : r.company}
                        </div>
                      </td>
                      <td style={cellStyle("left", { fontFamily: MONO, whiteSpace: "nowrap" })}>
                        <div style={{ color: text, fontWeight: 700 }}>{fmtExpShort(r.expDate)}</div>
                        <div style={{ color: r.inTargetDte ? textDim : "#fbbf24", fontSize: 9.5 }}>
                          {r.dte}d{!r.inTargetDte ? "*" : ""} · {r.probProfitZonePct}% zone
                        </div>
                      </td>
                      <td style={cellStyle("right", { fontFamily: MONO, whiteSpace: "nowrap", lineHeight: "13px" })}>
                        <div style={{ color: text, fontWeight: 800 }}>
                          {r.shares} sh <span style={{ color: textMuted, fontWeight: 500 }}>({(r.stockCost / 1000).toFixed(1)}K)</span>
                        </div>
                        <div style={{ fontSize: 9.5, color: r.uncappedShares > 0 ? green : "#fbbf24", fontWeight: 700 }}>
                          {r.uncappedShares} uncapped
                        </div>
                      </td>
                      <td style={cellStyle("left", { fontFamily: MONO, whiteSpace: "nowrap", lineHeight: "13px" })}>
                        <div style={{ color: "#2dd4bf", fontWeight: 800 }}>
                          {r.lots}× {r.hasPutWing ? `+$${r.putWing.strike}/-$${r.putContract.strike}P` : `-$${r.putContract.strike}P`}
                          <span style={{ color: green, marginLeft: 5 }}>+${Math.round(r.putCredit)}</span>
                        </div>
                        <div style={{ fontSize: 9.5, color: textMuted }}>
                          ${(r.putCollateral / 1000).toFixed(1)}K risk{r.putBelow50d ? " · " : ""}
                          {r.putBelow50d && <span style={{ color: green, fontWeight: 700 }}>Below 50d ✓</span>}
                        </div>
                      </td>
                      <td style={cellStyle("left", { fontFamily: MONO, whiteSpace: "nowrap", lineHeight: "13px" })}>
                        <div style={{ color: "#fbbf24", fontWeight: 800 }}>
                          {r.lots}× -${r.callContract.strike}C
                          <span style={{ marginLeft: 5 }}>+${Math.round(r.callCredit)}</span>
                        </div>
                        <div style={{ fontSize: 9.5, color: textMuted }}>
                          +{r.callContract.otmPct.toFixed(1)}% OTM · +{r.callContract.absDelta.toFixed(2)}Δ
                        </div>
                      </td>
                      <td style={cellStyle("right", { fontFamily: MONO, whiteSpace: "nowrap", lineHeight: "13px" })}>
                        <div style={{ color: yieldCol, fontWeight: 800 }}>
                          +${Math.round(r.totalCredit).toLocaleString()} · {r.annYieldMaxCapPct.toFixed(1)}%
                        </div>
                        <div style={{ fontSize: 9.5, color: r.withinCap ? textMuted : red }}>
                          Cap ${(r.totalMaxCapital / 1000).toFixed(1)}K · Basis {fmtPx(r.netBasis)}
                        </div>
                      </td>
                      <td style={cellStyle("left", { fontFamily: MONO, whiteSpace: "nowrap", lineHeight: "14px" })}>
                        <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                          {r.eject2k && (
                            <span
                              title={`Exact -$2,000 hard Full Eject (${r.eject2k.distPct.toFixed(1)}% below entry)`}
                              style={{
                                fontSize: 9.5,
                                fontWeight: 800,
                                color: r.eject2k.tightWarning ? "#fbbf24" : red,
                                background: "rgba(248,113,113,0.12)",
                                border: "1px solid rgba(248,113,113,0.42)",
                                borderRadius: 4,
                                padding: "0.5px 5px",
                              }}
                            >
                              {fmtPx(r.eject2k.ejectPx)} ({r.eject2k.distPct.toFixed(1)}%)
                            </span>
                          )}
                          <span
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              color: erCol,
                              background: `${erCol}18`,
                              border: `1px solid ${erCol}4c`,
                              borderRadius: 4,
                              padding: "0.5px 4px",
                            }}
                          >
                            {r.erBeforeExpiry
                              ? `⚠ ER ${r.erDays}d`
                              : r.erDays != null
                                ? `✓ ER +${r.erBufferDays}d`
                                : "ER —"}
                          </span>
                          {peerWarn && (
                            <span
                              title={`Peer bellwether ${peerWarn.ticker} reports in ${peerWarn.erDays}d (before ${r.expDate} exp)`}
                              style={{
                                fontSize: 9,
                                fontWeight: 800,
                                color: red,
                                background: `${red}18`,
                                border: `1px solid ${red}4c`,
                                borderRadius: 4,
                                padding: "0.5px 4px",
                              }}
                            >
                              ⚠ {peerWarn.ticker} {peerWarn.erDays}d
                            </span>
                          )}
                        </div>
                      </td>
                      <td style={cellStyle("right", { whiteSpace: "nowrap" })}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            window.dispatchEvent(
                              new CustomEvent("tp-open-strangle", {
                                detail: {
                                  ticker: r.ticker,
                                  expDate: r.expDate || null,
                                  budgetK: putBudgetK,
                                  shares: r.shares,
                                  putQty: r.lots,
                                  callQty: r.lots,
                                  shortPutStrike: r.putContract?.strike ?? null,
                                  longPutStrike: r.putWing?.strike ?? null,
                                  shortCallStrike: r.callContract?.strike ?? null,
                                  ts: Date.now(),
                                },
                              })
                            );
                          }}
                          style={{
                            background: "rgba(56,189,248,0.16)",
                            color: "#38bdf8",
                            border: "1px solid rgba(56,189,248,0.5)",
                            borderRadius: 5,
                            padding: "3px 8px",
                            fontFamily: MONO,
                            fontSize: 10,
                            fontWeight: 800,
                            cursor: "pointer",
                          }}
                        >
                          Load →
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : visibleRows.length === 0 ? (
        <div
          style={{
            padding: "28px 16px",
            textAlign: "center",
            color: textMuted,
            fontSize: 12,
            borderRadius: 8,
            border: `1px dashed ${border}`,
          }}
        >
          {hasActiveFilters
            ? "No setups match the active filters."
            : scope === "dna" && counts.total > 0
              ? `No names currently pass all $10B+ Edge guardrails (${counts.total} in All Multi-Scan).`
              : "No multi-scan setups detected in the current universe."}
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={headStyle("right", { width: 34 })}>#</th>
                <th style={headStyle("left", { minWidth: 138 })}>Ticker</th>
                <th style={headStyle("center", { width: 78 })} title="Total scan hits · Modes hit out of 3 (Leaders, Entry Setups, Momentum)">
                  Scans
                </th>
                <th style={headStyle("left", { minWidth: 138 })} title="4-Factor Quant + Theme Composite Score (Momo+RS, Efficiency, Liquidity, Theme)">
                  Score
                </th>
                <th style={headStyle("left", { minWidth: 148 })} title="Ordered 10 / 20 / 50 EMA alignment and tier">
                  EMA
                </th>
                <th style={headStyle("right", { width: 48 })} title="Kaufman Trend Efficiency smoothness (0–100)">
                  Eff
                </th>
                <th style={headStyle("right", { minWidth: 108 })}>Px · Chg%</th>
                <th style={headStyle("right", { minWidth: 96 })} title="Zanger Volume Ratio · Closing Range % (green when ZVR ≥ 1.3× & CR ≥ 75%)">
                  ZVR · CR%
                </th>
                <th style={headStyle("right", { minWidth: 96 })} title="LoD Stop Risk % (≤ -5.0% ceiling) & Extension above 20d EMA in ADR multiples (≤ 1.5× buy zone, > 2.2× extended)">
                  Stop · Ext
                </th>
                <th style={headStyle("left", { minWidth: 170 })}>Trigger · Theme</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((r, idx) => {
                const isSelected = chartTicker === r.t;
                const isWatched = Boolean(wlSet?.has?.(r.t));
                const chgColor =
                  r.chg == null || !Number.isFinite(r.chg)
                    ? textMuted
                    : r.chg >= 0
                      ? green
                      : red;
                const effScore = r.efficiency?.score ?? null;
                const trig = r.primaryTrigger;
                const trigColor = trig ? (TRIGGER_TONES[trig.tone] || textMuted) : null;

                const scanTip = [
                  `${r.scanCount} scan${r.scanCount === 1 ? "" : "s"} across ${r.modesHit}/3 modes`,
                  r.scans?.length ? r.scans.join(" · ") : "",
                  !r.dnaPass && r.dnaBlockers?.length
                    ? `DNA blockers: ${r.dnaBlockers.join(", ")}`
                    : "",
                ]
                  .filter(Boolean)
                  .join("\n");

                const scanTone =
                  r.modesHit === 3 ? green : r.modesHit === 2 ? cyan : textDim;

                return (
                  <tr
                    key={r.t}
                    data-nav={r.t}
                    className={isSelected ? "tp-click-row tp-row-active" : "tp-click-row"}
                    onClick={() => {
                      if (!pinnedOrder && filteredRows.length > 1) {
                        setPinnedOrder(filteredRows.map((row) => row.t));
                      }
                      onRowClick?.(r.t);
                    }}
                    style={{
                      cursor: onRowClick ? "pointer" : "default",
                      background: isSelected ? bgHover : "transparent",
                      boxShadow: isSelected ? `inset 2px 0 0 ${green}` : "none",
                      opacity: scope === "all" && !r.dnaPass ? 0.78 : 1,
                    }}
                  >
                    {/* 1. Rank */}
                    <td
                      style={cellStyle("right", {
                        fontFamily: MONO,
                        fontSize: 11,
                        fontWeight: 700,
                        color: textMuted,
                      })}
                      title={`${sortBy === "live" ? `Mover Score ${r.moverScore ?? 0} · ` : ""}Rank Score ${r.rankScore}${!r.dnaPass && r.dnaBlockers?.length ? ` · DNA blockers: ${r.dnaBlockers.join(", ")}` : ""}`}
                    >
                      {idx + 1}
                    </td>

                    {/* 2. Ticker + Subtle Breakout Dot + Muted Company + Watch Star */}
                    <td style={cellStyle("left")}>
                      <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        <FlagButton t={r.t} A={A} />
                        <span
                          style={{
                            fontFamily: MONO,
                            fontSize: 12.5,
                            fontWeight: 800,
                            color: text,
                            letterSpacing: "-0.01em",
                          }}
                        >
                          {r.t}
                        </span>
                        {r.isBreakout && (
                          <span
                            title={`Live breakout: ${r.breakoutTypes?.length ? r.breakoutTypes.join(" + ") : "Breakout"}`}
                            aria-label="Live breakout"
                            style={{
                              fontSize: 10,
                              lineHeight: 1,
                              flexShrink: 0,
                            }}
                          >
                            🔥
                          </span>
                        )}
                        <WatchStar
                          t={r.t}
                          active={isWatched}
                          onToggle={onToggleWatch}
                          A={A}
                        />
                      </div>
                      {r.company && (
                        <div
                          title={r.company}
                          style={{
                            fontSize: 10,
                            color: textMuted,
                            maxWidth: 148,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            marginTop: 1,
                            lineHeight: 1.25,
                          }}
                        >
                          {r.company}
                        </div>
                      )}
                    </td>

                    {/* 3. Scans (7 · 3/3 pill with full hover list) */}
                    <td style={cellStyle("center")}>
                      <span
                        title={scanTip}
                        style={{
                          display: "inline-block",
                          fontFamily: MONO,
                          fontSize: 10.5,
                          fontWeight: 800,
                          color: scanTone,
                          background: `${scanTone}18`,
                          border: `1px solid ${scanTone}44`,
                          borderRadius: 5,
                          padding: "1.5px 6px",
                          whiteSpace: "nowrap",
                          lineHeight: "14px",
                        }}
                      >
                        {r.scanCount} · {r.modesHit}/3
                      </span>
                    </td>

                    {/* 4. Score */}
                    <td style={cellStyle("left")}>
                      <FactorScoreBar
                        factorScore={r.factorScore}
                        pct={computeFactorScorePercentile(r.factorScore?.finalScore, stockMap).pct}
                        A={A}
                        compact
                      />
                    </td>

                    {/* 5. EMA */}
                    <td style={cellStyle("left")}>
                      <EmaStackPill emaStack={r.emaStack} A={A} />
                    </td>

                    {/* 6. Efficiency */}
                    <td
                      style={cellStyle("right", {
                        fontFamily: MONO,
                        fontSize: 11.5,
                        fontWeight: 700,
                        color: effColor(effScore, A),
                      })}
                      title={
                        r.efficiency
                          ? `Trend Efficiency ${r.efficiency.score}/100 (${r.efficiency.tier} · ${r.efficiency.source})`
                          : undefined
                      }
                    >
                      {effScore != null ? effScore : "—"}
                    </td>

                    {/* 7. Px · Chg% */}
                    <td
                      style={cellStyle("right", {
                        fontFamily: MONO,
                        whiteSpace: "nowrap",
                      })}
                    >
                      <span style={{ color: text, fontWeight: 600 }}>{fmtPx(r.px)}</span>
                      <span style={{ color: textMuted, margin: "0 4px" }}>·</span>
                      <span
                        style={{
                          color: chgColor,
                          fontWeight: 700,
                          display: "inline-block",
                          minWidth: 46,
                          textAlign: "right",
                        }}
                      >
                        {fmtChg(r.chg)}
                      </span>
                    </td>

                    {/* 8. ZVR · CR% */}
                    <td
                      style={cellStyle("right", {
                        fontFamily: MONO,
                        whiteSpace: "nowrap",
                        color: r.volConfirmed ? green : textDim,
                        fontWeight: r.volConfirmed ? 700 : 500,
                      })}
                      title={
                        r.volConfirmed
                          ? "Volume confirmed (ZVR ≥ 1.3× & CR ≥ 75%)"
                          : "ZVR · Closing Range %"
                      }
                    >
                      {r.zvr != null ? `${r.zvr.toFixed(1)}×` : "—"}
                      <span style={{ color: textMuted, margin: "0 4px", fontWeight: 400 }}>·</span>
                      {r.cr != null ? `${Math.round(r.cr)}%` : "—"}
                    </td>

                    {/* 9. Stop · Ext (LoD Stop % vs -5% ceiling & 20d EMA Extension × ADR) */}
                    {(() => {
                      const se = r.stopExt;
                      const stopCol =
                        se?.stopStatus === "tight"
                          ? green
                          : se?.stopStatus === "ok"
                            ? cyan
                            : se?.stopStatus === "wide"
                              ? red
                              : textMuted;
                      const extCol =
                        se?.extStatus === "buyzone"
                          ? green
                          : se?.extStatus === "ok"
                            ? "#fbbf24"
                            : se?.extStatus === "extended"
                              ? red
                              : textMuted;
                      const seTip = [
                        se?.lodStopPct != null
                          ? `LoD Stop: -${se.lodStopPct.toFixed(1)}%${se.lodPx != null ? ` ($${se.lodPx.toFixed(2)})` : ""}${se.stopStatus === "wide" ? " — EXCEEDS -5.0% ceiling (snap to -5% or wait for tighter pivot)" : se.stopStatus === "tight" ? " — tight pilot-ready stop" : " — within -5.0% ceiling"}`
                          : "LoD stop unavailable",
                        se?.ext20Adr != null
                          ? `20d Extension: ${se.ext20Adr >= 0 ? "+" : ""}${se.ext20Adr.toFixed(1)}× ADR (${se.ext20Pct >= 0 ? "+" : ""}${se.ext20Pct.toFixed(1)}% vs 20d)${se.extStatus === "extended" ? " — EXTENDED chase risk" : se.extStatus === "buyzone" ? " — prime buy zone" : ""}`
                          : "20d extension unavailable",
                      ].join("\n");
                      return (
                        <td
                          title={seTip}
                          style={cellStyle("right", {
                            fontFamily: MONO,
                            whiteSpace: "nowrap",
                            lineHeight: "13px",
                          })}
                        >
                          <div style={{ fontSize: 11, fontWeight: se?.stopStatus === "wide" || se?.stopStatus === "tight" ? 700 : 600, color: stopCol }}>
                            {se?.lodStopPct != null ? `-${se.lodStopPct.toFixed(1)}%` : "—"}
                          </div>
                          <div style={{ fontSize: 9.5, fontWeight: se?.extStatus === "extended" ? 700 : 500, color: extCol }}>
                            {se?.ext20Adr != null ? `${se.ext20Adr >= 0 ? "+" : ""}${se.ext20Adr.toFixed(1)}× 20d` : "—"}
                          </div>
                        </td>
                      );
                    })()}

                    {/* 9. Trigger · Theme */}
                    <td style={cellStyle("left")}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          flexWrap: "nowrap",
                          minWidth: 0,
                        }}
                      >
                        {trig ? (
                          <span
                            title={trig.tip}
                            style={{
                              display: "inline-block",
                              fontFamily: MONO,
                              fontSize: 9.5,
                              fontWeight: 800,
                              color: trigColor,
                              background: `${trigColor}1c`,
                              border: `1px solid ${trigColor}55`,
                              borderRadius: 4,
                              padding: "1px 5.5px",
                              whiteSpace: "nowrap",
                              lineHeight: "14px",
                              flexShrink: 0,
                            }}
                          >
                            {trig.label}
                          </span>
                        ) : (
                          <span style={{ color: textMuted, fontFamily: MONO, fontSize: 10.5 }}>—</span>
                        )}
                        <span
                          style={{
                            fontSize: 11,
                            color: textMuted,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            maxWidth: 150,
                          }}
                        >
                          {r.layer ? (
                            <LayerLink r={r} A={A} onLayer={onLayer} />
                          ) : (
                            r.theme || "—"
                          )}
                        </span>
                      </div>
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

export default TopSetupsView;
