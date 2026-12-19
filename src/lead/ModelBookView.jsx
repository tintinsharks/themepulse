// ── Interactive 2026 Model Book (Trade Chart Study & Forensic Review) ──────
//
// Full-width sub-view inside the Expectancy tab allowing the trader to step
// through every 2026 campaign (winners and losers), inspect exact Entry / Add /
// Trim / Exit / Stop-Out arrows plotted directly on DailyChartSVG, analyze MFE /
// MAE / Post-Exit 20d follow-through & SMA extension, and record persisted
// self-grades, setup/mistake tags, and post-trade lessons.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FONT_MONO, FONT_SANS } from "../styles.js";
import { ohlcStore } from "../ohlcStore.js";
import { DailyChartSVG } from "../components/DailyChartSVG.jsx";
import { ErrorBoundary } from "../components/ErrorBoundary.jsx";
import {
  MONTHS,
  VEHICLE_LABELS,
  evaluateSectorStrikeZone,
  rootTickerOf,
} from "./expectancyMath.js";
import {
  MODELBOOK_GRADES,
  MODELBOOK_MISTAKE_TAGS,
  MODELBOOK_NOTES_STORAGE_KEY,
  MODELBOOK_SETUP_TAGS,
  chartTickerOf,
  clusterCampaignsByDate,
  computeTradeExcursion,
  computeTradeFocusWindow,
  hasExactTradePins,
  readStoredJson,
  summarizeCampaignFills,
  writeStoredJson,
} from "./modelBookMath.js";

function fmtDollar(v, showSign = true) {
  const n = Number(v) || 0;
  const abs = Math.abs(n);
  const str = "$" + Math.round(abs).toLocaleString("en-US");
  if (!showSign) return str;
  return (n >= 0 ? "+" : "-") + str;
}

function fmtPct(v, showSign = true) {
  if (v == null || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v).toFixed(1) + "%";
  if (!showSign) return abs;
  return (v >= 0 ? "+" : "-") + abs;
}

function fmtPx(v) {
  if (v == null || !Number.isFinite(v)) return "—";
  return "$" + (v >= 1000 ? v.toFixed(1) : v >= 100 ? v.toFixed(2) : v.toFixed(2));
}

function fmtShortDate(iso) {
  if (!iso || iso.length < 10) return "";
  const mo = MONTHS[Number(iso.slice(5, 7)) - 1] || iso.slice(5, 7);
  const dy = Number(iso.slice(8, 10));
  return `${mo} ${dy}`;
}

const SIDE_COLORS = {
  BUY: "#22c55e",
  ADD: "#38bdf8",
  TRIM: "#fbbf24",
  SELL: "#f87171",
  SHORT: "#f59e0b",
  SHORT_ADD: "#fb923c",
  COVER_TRIM: "#38bdf8",
  COVER: "#22c55e",
  EXPIRED: "#f87171",
  ASSIGNED: "#a78bfa",
};

export default function ModelBookView({
  A,
  campaigns,
  stockMap,
  initialCampaignId = null,
  onClearInitialCampaign,
  onTriggerCsvImport,
  onSaveManualPin,
  onClearManualPin,
  onOpenSideChart,
}) {
  // Persisted notes/tags/grades keyed by campaign.id
  const [notesMap, setNotesMap] = useState(() => readStoredJson(MODELBOOK_NOTES_STORAGE_KEY, {}));

  const updateNote = useCallback((campaignId, patch) => {
    if (!campaignId) return;
    setNotesMap((prev) => {
      const cur = prev[campaignId] || { grade: "", tags: [], note: "" };
      const nextEntry = { ...cur, ...patch, updatedAt: new Date().toISOString() };
      const next = { ...prev, [campaignId]: nextEntry };
      writeStoredJson(MODELBOOK_NOTES_STORAGE_KEY, next);
      return next;
    });
  }, []);

  // Filters & sorting
  const [resultFilter, setResultFilter] = useState("ALL"); // ALL | W | L | STOP8 | BIG_W | BIG_L | TAGGED
  const [monthFilter, setMonthFilter] = useState("ALL");
  const [vehicleFilter, setVehicleFilter] = useState("ALL");
  const [tagFilter, setTagFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState("chrono"); // chrono | newest | pnl_desc | pnl_asc | pct_desc | pct_asc | size_desc

  // Chart options (default Focus Only so multi-campaign tickers stay crystal clear)
  const [showAllTickerTrades, setShowAllTickerTrades] = useState(false);
  const [logScale, setLogScale] = useState(true);
  const [showDmi, setShowDmi] = useState(false);
  const [reframeNonce, setReframeNonce] = useState(0);
  const [pinEditorOpen, setPinEditorOpen] = useState(false);
  const [pinDraft, setPinDraft] = useState({ entryDate: "", entryPrice: "", exitDate: "", exitPrice: "" });

  // Active selection
  const [selectedId, setSelectedId] = useState(() => initialCampaignId || campaigns[0]?.id || null);
  const listItemRefs = useRef({});

  // Sync external jump from Expectancy ledger ("Review in Model Book")
  useEffect(() => {
    if (!initialCampaignId) return;
    setResultFilter("ALL");
    setMonthFilter("ALL");
    setVehicleFilter("ALL");
    setTagFilter("ALL");
    setSearch("");
    setSelectedId(initialCampaignId);
    onClearInitialCampaign?.();
  }, [initialCampaignId, onClearInitialCampaign]);

  // Enrich rows with pnl/pct once
  const enrichedRows = useMemo(
    () =>
      campaigns.map((c, idx) => {
        const pnl = c.pnl != null ? c.pnl : (Number(c.proc) || 0) - (Number(c.cost) || 0);
        const pct = c.pct != null ? c.pct : (c.cost > 0 ? (pnl / c.cost) * 100 : 0);
        return { ...c, _seq: idx, pnl, pct };
      }),
    [campaigns]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out = enrichedRows.filter((c) => {
      if (q && !c.t.toLowerCase().includes(q)) return false;
      if (monthFilter !== "ALL" && c.m !== monthFilter) return false;
      if (vehicleFilter !== "ALL" && c.type !== vehicleFilter) return false;
      if (resultFilter === "W" && c.pnl <= 0) return false;
      if (resultFilter === "L" && c.pnl > 0) return false;
      if (resultFilter === "STOP8" && !(c.type !== "O" && c.pct <= -8)) return false;
      if (resultFilter === "BIG_W" && c.pnl < 2000) return false;
      if (resultFilter === "BIG_L" && c.pnl > -2000) return false;
      if (resultFilter === "TAGGED") {
        const n = notesMap[c.id];
        if (!n || (!n.grade && !(n.tags?.length) && !(n.note || "").trim())) return false;
      }
      if (tagFilter !== "ALL") {
        const n = notesMap[c.id];
        if (!n?.tags?.includes(tagFilter)) return false;
      }
      return true;
    });

    if (sortBy === "newest") out.sort((a, b) => b._seq - a._seq);
    else if (sortBy === "pnl_desc") out.sort((a, b) => b.pnl - a.pnl);
    else if (sortBy === "pnl_asc") out.sort((a, b) => a.pnl - b.pnl);
    else if (sortBy === "pct_desc") out.sort((a, b) => b.pct - a.pct);
    else if (sortBy === "pct_asc") out.sort((a, b) => a.pct - b.pct);
    else if (sortBy === "size_desc") out.sort((a, b) => b.cost - a.cost);
    else out.sort((a, b) => a._seq - b._seq);

    return out;
  }, [enrichedRows, search, monthFilter, vehicleFilter, resultFilter, tagFilter, sortBy, notesMap]);

  // Keep active selection valid inside filtered list
  const activeIndex = useMemo(() => {
    if (!filtered.length) return -1;
    const idx = filtered.findIndex((c) => c.id === selectedId);
    return idx >= 0 ? idx : 0;
  }, [filtered, selectedId]);

  const activeCampaign = activeIndex >= 0 ? filtered[activeIndex] : null;

  useEffect(() => {
    if (activeCampaign && activeCampaign.id !== selectedId) {
      setSelectedId(activeCampaign.id);
    }
  }, [activeCampaign, selectedId]);

  // Auto-scroll active item into view in left sidebar
  useEffect(() => {
    const id = activeCampaign?.id;
    if (!id) return;
    const el = listItemRefs.current[id];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [activeCampaign?.id]);

  // Sync manual pin draft when campaign changes
  useEffect(() => {
    setPinEditorOpen(false);
    if (!activeCampaign) return;
    setPinDraft({
      entryDate: activeCampaign.entryDate || "",
      entryPrice: activeCampaign.avgEntryPrice != null ? String(activeCampaign.avgEntryPrice) : "",
      exitDate: activeCampaign.exitDate || "",
      exitPrice: activeCampaign.avgExitPrice != null ? String(activeCampaign.avgExitPrice) : "",
    });
  }, [activeCampaign]);

  const stepSelection = useCallback(
    (delta) => {
      if (!filtered.length) return;
      const nextIdx = Math.max(0, Math.min(filtered.length - 1, (activeIndex < 0 ? 0 : activeIndex) + delta));
      setSelectedId(filtered[nextIdx].id);
    },
    [filtered, activeIndex]
  );

  // Keyboard navigation (ArrowUp/ArrowDown or J/K) when not typing
  useEffect(() => {
    const onKey = (e) => {
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowDown" || e.key === "j" || e.key === "J") {
        e.preventDefault();
        stepSelection(1);
      } else if (e.key === "ArrowUp" || e.key === "k" || e.key === "K") {
        e.preventDefault();
        stepSelection(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stepSelection]);

  // Fetch daily OHLC for active campaign's ticker (+ prefetch next campaign for snappy browsing)
  const activeRoot = activeCampaign ? rootTickerOf(activeCampaign.t) : "";
  const chartTicker = activeCampaign ? chartTickerOf(activeCampaign.t) : "";
  const [ohlcState, setOhlcState] = useState({ ticker: "", bars: [], loading: false, error: false });

  useEffect(() => {
    if (!chartTicker) {
      setOhlcState({ ticker: "", bars: [], loading: false, error: true });
      return;
    }
    const cached = ohlcStore.getCached(chartTicker, "1d");
    if (cached && cached.length) {
      setOhlcState({ ticker: chartTicker, bars: cached, loading: false, error: false });
      return;
    }
    const ac = new AbortController();
    setOhlcState({ ticker: chartTicker, bars: [], loading: true, error: false });
    ohlcStore
      .fetchSingle(chartTicker, "1d", { signal: ac.signal })
      .then((bars) => {
        if (ac.signal.aborted) return;
        if (Array.isArray(bars) && bars.length) {
          setOhlcState({ ticker: chartTicker, bars, loading: false, error: false });
        } else {
          setOhlcState({ ticker: chartTicker, bars: [], loading: false, error: true });
        }
      })
      .catch(() => {
        if (!ac.signal.aborted) {
          setOhlcState({ ticker: chartTicker, bars: [], loading: false, error: true });
        }
      });
    return () => ac.abort();
  }, [chartTicker]);

  // Background prefetch of next ticker in list
  useEffect(() => {
    const next = filtered[activeIndex + 1];
    if (!next) return;
    const nextSym = chartTickerOf(next.t);
    if (!nextSym || nextSym === chartTicker || ohlcStore.getCached(nextSym, "1d")) return;
    const tid = setTimeout(() => {
      ohlcStore.fetchSingle(nextSym, "1d").catch(() => {});
    }, 250);
    return () => clearTimeout(tid);
  }, [filtered, activeIndex, chartTicker]);

  const activeBars = useMemo(
    () => (ohlcState.ticker === chartTicker ? ohlcState.bars : []),
    [ohlcState, chartTicker]
  );

  // Same-ticker campaigns (e.g. SNDK#1..#5)
  const sameTickerCampaigns = useMemo(() => {
    if (!activeCampaign) return [];
    return enrichedRows.filter(
      (c) => rootTickerOf(c.t) === activeRoot || chartTickerOf(c.t) === chartTicker
    );
  }, [enrichedRows, activeCampaign, activeRoot, chartTicker]);

  const clusteredTickerCampaigns = useMemo(
    () => clusterCampaignsByDate(sameTickerCampaigns),
    [sameTickerCampaigns]
  );

  const activeFillSummary = useMemo(
    () => (activeCampaign ? summarizeCampaignFills(activeCampaign) : null),
    [activeCampaign]
  );

  const chartMarkers = useMemo(() => {
    if (!activeCampaign) return [];
    return showAllTickerTrades ? sameTickerCampaigns : [activeCampaign];
  }, [activeCampaign, showAllTickerTrades, sameTickerCampaigns]);

  const focusWindow = useMemo(() => {
    if (!activeBars.length || !activeCampaign) return null;
    const win = computeTradeFocusWindow(activeBars, activeCampaign, { preBars: 45, postBars: 25, year: 2026 });
    return win ? { ...win, nonce: reframeNonce } : null;
  }, [activeBars, activeCampaign, reframeNonce]);

  const excursion = useMemo(
    () => (activeCampaign ? computeTradeExcursion(activeBars, activeCampaign, { year: 2026 }) : null),
    [activeBars, activeCampaign]
  );

  const stockInfo = useMemo(
    () => stockMap?.[chartTicker] || stockMap?.[activeRoot] || {},
    [stockMap, chartTicker, activeRoot]
  );

  const strikeZone = useMemo(
    () =>
      activeCampaign
        ? evaluateSectorStrikeZone(
            { sector: stockInfo.sector, industry: stockInfo.industry, ticker: activeRoot },
            enrichedRows
          )
        : null,
    [activeCampaign, stockInfo, activeRoot, enrichedRows]
  );

  // Filtered aggregate summary
  const summary = useMemo(() => {
    let wins = 0;
    let net = 0;
    let pinned = 0;
    let stopViol = 0;
    for (const c of filtered) {
      if (c.pnl > 0) wins++;
      net += c.pnl;
      if (hasExactTradePins(c)) pinned++;
      if (c.type !== "O" && c.pct <= -8) stopViol++;
    }
    return {
      n: filtered.length,
      wins,
      losses: filtered.length - wins,
      winRate: filtered.length ? (wins / filtered.length) * 100 : 0,
      net,
      pinned,
      stopViol,
    };
  }, [filtered]);

  const activeNote = activeCampaign ? (notesMap[activeCampaign.id] || { grade: "", tags: [], note: "" }) : null;

  const toggleTag = (tag) => {
    if (!activeCampaign) return;
    const cur = activeNote?.tags || [];
    const next = cur.includes(tag) ? cur.filter((t) => t !== tag) : [...cur, tag];
    updateNote(activeCampaign.id, { tags: next });
  };

  const handleSavePinSubmit = (e) => {
    e.preventDefault();
    if (!activeCampaign || !onSaveManualPin) return;
    onSaveManualPin(activeCampaign.id, {
      entryDate: pinDraft.entryDate || null,
      entryPrice: pinDraft.entryPrice !== "" ? Number(pinDraft.entryPrice) : null,
      exitDate: pinDraft.exitDate || null,
      exitPrice: pinDraft.exitPrice !== "" ? Number(pinDraft.exitPrice) : null,
    });
    setPinEditorOpen(false);
    setReframeNonce((n) => n + 1);
  };

  const handleExportJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      account: "Z30-271367",
      totalCampaigns: enrichedRows.length,
      notes: notesMap,
      campaigns: enrichedRows.map((c) => ({
        ...c,
        review: notesMap[c.id] || null,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `themepulse-model-book-2026-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const cardStyle = {
    background: A.bgCard,
    border: `1px solid ${A.border}`,
    borderRadius: 10,
    padding: 12,
    boxShadow: A.cardSheen || undefined,
  };

  const pillBtn = (active, accent = A.green) => ({
    background: active
      ? accent === A.green
        ? (A.glowGreen || "rgba(52,211,153,0.14)")
        : accent === A.red
          ? "rgba(248,113,113,0.14)"
          : accent === A.yellow
            ? "rgba(251,191,36,0.14)"
            : "rgba(56,189,248,0.14)"
      : "transparent",
    border: `1px solid ${active ? accent : A.border}`,
    color: active ? accent : A.textDim,
    padding: "3px 9px",
    borderRadius: 6,
    cursor: "pointer",
    fontFamily: FONT_SANS,
    fontSize: 11,
    fontWeight: 600,
    whiteSpace: "nowrap",
  });

  const inputStyle = {
    background: A.bg,
    border: `1px solid ${A.border}`,
    color: A.text,
    borderRadius: 6,
    padding: "4px 8px",
    fontSize: 11,
    fontFamily: FONT_MONO,
  };

  const verdictColors = {
    win: { fg: A.green, bg: A.glowGreen || "rgba(52,211,153,0.12)" },
    violation: { fg: "#ffffff", bg: "#991b1b" },
    loss: { fg: A.red, bg: "rgba(248,113,113,0.12)" },
    neutral: { fg: A.yellow, bg: "rgba(251,191,36,0.12)" },
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, fontFamily: FONT_SANS, color: A.text, minWidth: 0 }}>
      {/* Filter & Model Book Controls Bar */}
      <div style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 9 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            {[
              ["ALL", `All (${enrichedRows.length})`],
              ["W", "Winners (+)"],
              ["L", "Losers (−)"],
              ["STOP8", ">8% Stops"],
              ["BIG_W", "≥ +$2K"],
              ["BIG_L", "≤ -$2K"],
              ["TAGGED", "Annotated"],
            ].map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setResultFilter(k)}
                style={pillBtn(resultFilter === k, k === "L" || k === "STOP8" || k === "BIG_L" ? A.red : k === "TAGGED" ? A.cyan : A.green)}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: 11, fontFamily: FONT_MONO }}>
            <span
              style={{
                padding: "2px 8px",
                borderRadius: 999,
                border: `1px solid ${summary.pinned === summary.n ? A.green : A.yellow}`,
                color: summary.pinned === summary.n ? A.green : A.yellow,
                background: summary.pinned === summary.n ? (A.glowGreen || "rgba(52,211,153,0.1)") : "rgba(251,191,36,0.1)",
              }}
              title="Number of visible trades with exact entry/exit chart pins"
            >
              📍 {summary.pinned}/{summary.n} Pinned
            </span>
            <span style={{ color: A.textDim }}>
              {summary.wins}W·{summary.losses}L ({summary.winRate.toFixed(0)}%)
            </span>
            <strong style={{ color: summary.net >= 0 ? A.green : A.red }}>
              {fmtDollar(summary.net)}
            </strong>
            {onTriggerCsvImport && (
              <button
                type="button"
                onClick={onTriggerCsvImport}
                style={pillBtn(false, A.cyan)}
                title="Import an updated Fidelity Accounts_History.csv to add new closed trades & pin exact fills"
              >
                ↑ Sync CSV
              </button>
            )}
            <button
              type="button"
              onClick={handleExportJson}
              style={pillBtn(false)}
              title="Download full Model Book (all 2026 trades, fill dates, grades, tags & notes) as JSON"
            >
              ↓ Export JSON
            </button>
          </div>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 7, paddingTop: 8, borderTop: `1px solid ${A.border}` }}>
          <input
            type="text"
            placeholder="Search ticker (SNDK, LITE, SN…)"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ ...inputStyle, width: 175 }}
          />
          <select value={monthFilter} onChange={(e) => setMonthFilter(e.target.value)} style={inputStyle}>
            <option value="ALL">All Months</option>
            {MONTHS.map((m) => (
              <option key={m} value={m}>{m} 2026</option>
            ))}
          </select>
          <select value={vehicleFilter} onChange={(e) => setVehicleFilter(e.target.value)} style={inputStyle}>
            <option value="ALL">All Vehicles</option>
            <option value="L">Eq Long</option>
            <option value="S">Eq Short</option>
            <option value="O">Options</option>
          </select>
          <select value={tagFilter} onChange={(e) => setTagFilter(e.target.value)} style={inputStyle}>
            <option value="ALL">All Study Tags</option>
            <optgroup label="Setups">
              {MODELBOOK_SETUP_TAGS.map((t) => <option key={t} value={t}>{t}</option>)}
            </optgroup>
            <optgroup label="Mistakes">
              {MODELBOOK_MISTAKE_TAGS.map((t) => <option key={t} value={t}>{t}</option>)}
            </optgroup>
          </select>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} style={inputStyle}>
            <option value="chrono">Chronological (Jan → Dec)</option>
            <option value="newest">Newest First (Dec → Jan)</option>
            <option value="pnl_desc">Biggest Winners ($)</option>
            <option value="pnl_asc">Worst Losers ($)</option>
            <option value="pct_desc">Best Return (%)</option>
            <option value="pct_asc">Worst Return (%)</option>
            <option value="size_desc">Largest Size ($)</option>
          </select>
          {(resultFilter !== "ALL" || monthFilter !== "ALL" || vehicleFilter !== "ALL" || tagFilter !== "ALL" || search) && (
            <button
              type="button"
              onClick={() => {
                setResultFilter("ALL");
                setMonthFilter("ALL");
                setVehicleFilter("ALL");
                setTagFilter("ALL");
                setSearch("");
              }}
              style={pillBtn(false)}
            >
              Reset
            </button>
          )}
          <span style={{ marginLeft: "auto", fontSize: 10.5, color: A.textMuted, fontFamily: FONT_MONO }}>
            ↑ / ↓ or J / K to flip trades
          </span>
        </div>
      </div>

      {/* Master-Detail Split: Left Trade List + Right Chart Study Stage */}
      {filtered.length === 0 ? (
        <div style={{ ...cardStyle, textAlign: "center", padding: 32, color: A.textMuted, fontSize: 12 }}>
          No trades match the current Model Book filters.
        </div>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(250px, 295px) minmax(0, 1fr)",
            gap: 10,
            alignItems: "start",
          }}
        >
          {/* Left: Scrollable Trade Index */}
          <div
            style={{
              ...cardStyle,
              padding: 6,
              maxHeight: 820,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: 4,
            }}
          >
            {filtered.map((c, idx) => {
              const isSelected = activeCampaign && c.id === activeCampaign.id;
              const isWin = c.pnl > 0;
              const isStop8 = c.type !== "O" && c.pct <= -8;
              const note = notesMap[c.id];
              const dateSpan = c.entryDate && c.exitDate
                ? c.entryDate === c.exitDate
                  ? fmtShortDate(c.entryDate)
                  : `${fmtShortDate(c.entryDate)} → ${fmtShortDate(c.exitDate)}`
                : c.exitDate
                  ? `2025 → ${fmtShortDate(c.exitDate)}`
                  : `${c.m} 2026`;

              return (
                <button
                  key={c.id}
                  ref={(el) => { listItemRefs.current[c.id] = el; }}
                  type="button"
                  onClick={() => setSelectedId(c.id)}
                  style={{
                    width: "100%",
                    textAlign: "left",
                    background: isSelected
                      ? (isWin ? "rgba(34,197,94,0.13)" : "rgba(248,113,113,0.13)")
                      : "transparent",
                    border: `1px solid ${isSelected ? (isWin ? A.green : A.red) : A.border}`,
                    borderLeft: `3px solid ${isStop8 ? "#dc2626" : isWin ? A.green : A.red}`,
                    borderRadius: 7,
                    padding: "7px 8px",
                    cursor: "pointer",
                    color: A.text,
                    display: "flex",
                    flexDirection: "column",
                    gap: 3,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
                      <span style={{ fontSize: 10, color: A.textMuted, fontFamily: FONT_MONO }}>#{idx + 1}</span>
                      <strong style={{ fontSize: 12, fontFamily: FONT_MONO, color: A.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {c.t}
                      </strong>
                      <span
                        style={{
                          fontSize: 9,
                          fontFamily: FONT_MONO,
                          padding: "0px 4px",
                          borderRadius: 3,
                          border: `1px solid ${A.border}`,
                          color: c.type === "O" ? A.yellow : c.type === "S" ? A.cyan : A.textMuted,
                        }}
                      >
                        {c.type}
                      </span>
                    </div>
                    <strong style={{ fontSize: 11.5, fontFamily: FONT_MONO, color: isWin ? A.green : A.red, flexShrink: 0 }}>
                      {fmtDollar(c.pnl)}
                    </strong>
                  </div>

                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, fontSize: 10, fontFamily: FONT_MONO, color: A.textMuted }}>
                    <span>{dateSpan}</span>
                    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      {isStop8 && (
                        <span style={{ fontSize: 9, fontWeight: 800, color: "#fff", background: "#991b1b", padding: "0 4px", borderRadius: 3 }}>
                          &gt;8%
                        </span>
                      )}
                      {note?.grade && (
                        <span style={{ fontSize: 9, fontWeight: 800, color: A.cyan, border: `1px solid ${A.cyan}`, padding: "0 3px", borderRadius: 3 }}>
                          {note.grade}
                        </span>
                      )}
                      {note?.tags?.length > 0 && (
                        <span style={{ fontSize: 9, color: A.yellow }} title={note.tags.join(", ")}>
                          ★{note.tags.length}
                        </span>
                      )}
                      <span style={{ color: isWin ? A.green : A.red, fontWeight: 700 }}>
                        {fmtPct(c.pct)}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right: Annotated Model Book Study Stage */}
          {activeCampaign && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
              {/* Trade Title + Navigation + Chart Controls */}
              <div style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 18, fontWeight: 800, fontFamily: FONT_MONO, letterSpacing: 0.3 }}>
                      {activeCampaign.t}
                    </span>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontFamily: FONT_MONO,
                        fontWeight: 700,
                        padding: "2px 7px",
                        borderRadius: 5,
                        border: `1px solid ${A.border}`,
                        color: activeCampaign.type === "O" ? A.yellow : activeCampaign.type === "S" ? A.cyan : A.textDim,
                      }}
                    >
                      {VEHICLE_LABELS[activeCampaign.type] || activeCampaign.type}
                    </span>
                    {excursion?.verdict && (() => {
                      const vc = verdictColors[excursion.verdict.tone] || verdictColors.neutral;
                      return (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 800,
                            fontFamily: FONT_MONO,
                            padding: "2px 8px",
                            borderRadius: 999,
                            color: vc.fg,
                            background: vc.bg,
                            border: `1px solid ${vc.fg === "#ffffff" ? "#dc2626" : vc.fg}`,
                          }}
                        >
                          {excursion.verdict.label}
                        </span>
                      );
                    })()}
                    {strikeZone && (
                      <span
                        title={`${strikeZone.headline} · ${strikeZone.detail}`}
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          fontFamily: FONT_MONO,
                          padding: "2px 7px",
                          borderRadius: 999,
                          color: strikeZone.tier === "strike" ? A.green : strikeZone.tier === "bleed" ? A.red : A.yellow,
                          border: `1px solid ${strikeZone.tier === "strike" ? A.green : strikeZone.tier === "bleed" ? A.red : A.yellow}`,
                        }}
                      >
                        {strikeZone.badge} · {strikeZone.sector}
                      </span>
                    )}
                    {stockInfo?.company && (
                      <span style={{ fontSize: 11.5, color: A.textMuted }}>
                        {stockInfo.company}
                      </span>
                    )}
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      disabled={activeIndex <= 0}
                      onClick={() => stepSelection(-1)}
                      style={{ ...pillBtn(false), opacity: activeIndex <= 0 ? 0.4 : 1 }}
                    >
                      ← Prev
                    </button>
                    <span style={{ fontSize: 11, fontFamily: FONT_MONO, color: A.textDim, padding: "0 4px" }}>
                      {activeIndex + 1} / {filtered.length}
                    </span>
                    <button
                      type="button"
                      disabled={activeIndex >= filtered.length - 1}
                      onClick={() => stepSelection(1)}
                      style={{ ...pillBtn(false), opacity: activeIndex >= filtered.length - 1 ? 0.4 : 1 }}
                    >
                      Next →
                    </button>
                    {onOpenSideChart && chartTicker && (
                      <button
                        type="button"
                        onClick={() => onOpenSideChart(chartTicker)}
                        style={pillBtn(false, A.cyan)}
                        title={`Open ${chartTicker} in full side chart panel`}
                      >
                        📈 Full Chart
                      </button>
                    )}
                  </div>
                </div>

                {/* 6-Card Forensic Metrics Strip */}
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(138px, 1fr))",
                    gap: 8,
                    paddingTop: 8,
                    borderTop: `1px solid ${A.border}`,
                  }}
                >
                  <div style={{ background: A.bg, border: `1px solid ${A.border}`, borderRadius: 7, padding: "7px 9px" }}>
                    <div style={{ fontSize: 10, color: A.textMuted }}>Realized P&amp;L</div>
                    <div style={{ fontSize: 14, fontWeight: 800, fontFamily: FONT_MONO, color: activeCampaign.pnl > 0 ? A.green : A.red, marginTop: 2 }}>
                      {fmtDollar(activeCampaign.pnl)} ({fmtPct(activeCampaign.pct)})
                    </div>
                    <div style={{ fontSize: 10, fontFamily: FONT_MONO, color: A.textMuted }}>
                      {fmtDollar(activeCampaign.cost, false)} → {fmtDollar(activeCampaign.proc, false)}
                    </div>
                  </div>

                  <div style={{ background: A.bg, border: `1px solid ${A.border}`, borderRadius: 7, padding: "7px 9px" }}>
                    <div style={{ fontSize: 10, color: A.textMuted }}>Entry → Exit</div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, fontFamily: FONT_MONO, color: A.text, marginTop: 2 }}>
                      {activeCampaign.entryDate ? fmtShortDate(activeCampaign.entryDate) : "Dec '25"} → {activeCampaign.exitDate ? fmtShortDate(activeCampaign.exitDate) : activeCampaign.m}
                    </div>
                    <div style={{ fontSize: 10, fontFamily: FONT_MONO, color: A.textMuted }}>
                      {activeCampaign.avgEntryPrice != null ? fmtPx(activeCampaign.avgEntryPrice) : "Prior yr"} → {fmtPx(activeCampaign.avgExitPrice)}
                      {excursion?.tradingDaysHeld != null ? ` · ${excursion.tradingDaysHeld}td` : activeCampaign.holdDays != null ? ` · ${activeCampaign.holdDays}d` : ""}
                    </div>
                  </div>

                  <div style={{ background: A.bg, border: `1px solid ${A.border}`, borderRadius: 7, padding: "7px 9px" }}>
                    <div style={{ fontSize: 10, color: A.textMuted }}>
                      {excursion?.mode === "exact" ? "Hold MFE (Peak)" : "Month Return"}
                    </div>
                    <div style={{ fontSize: 13.5, fontWeight: 700, fontFamily: FONT_MONO, color: A.green, marginTop: 2 }}>
                      {excursion?.mode === "exact"
                        ? fmtPct(excursion.mfePct)
                        : fmtPct(excursion?.monthReturnPct)}
                    </div>
                    <div style={{ fontSize: 10, fontFamily: FONT_MONO, color: A.textMuted }}>
                      {excursion?.mode === "exact"
                        ? `Peak ${fmtPx(excursion.mfePrice)}${excursion.isUnderlyingRef ? " (und)" : ""}`
                        : excursion?.monthHigh != null
                          ? `Hi ${fmtPx(excursion.monthHigh)}`
                          : "—"}
                    </div>
                  </div>

                  <div style={{ background: A.bg, border: `1px solid ${A.border}`, borderRadius: 7, padding: "7px 9px" }}>
                    <div style={{ fontSize: 10, color: A.textMuted }}>
                      {excursion?.mode === "exact" ? "Hold MAE (Heat)" : "Month Range"}
                    </div>
                    <div
                      style={{
                        fontSize: 13.5,
                        fontWeight: 700,
                        fontFamily: FONT_MONO,
                        color: excursion?.maePct != null && excursion.maePct <= -8 ? A.red : A.text,
                        marginTop: 2,
                      }}
                    >
                      {excursion?.mode === "exact"
                        ? fmtPct(excursion.maePct)
                        : fmtPct(excursion?.monthRangePct, false)}
                    </div>
                    <div style={{ fontSize: 10, fontFamily: FONT_MONO, color: A.textMuted }}>
                      {excursion?.mode === "exact"
                        ? `Low ${fmtPx(excursion.maePrice)}`
                        : excursion?.monthLow != null
                          ? `Lo ${fmtPx(excursion.monthLow)}`
                          : "—"}
                    </div>
                  </div>

                  <div style={{ background: A.bg, border: `1px solid ${A.border}`, borderRadius: 7, padding: "7px 9px" }}>
                    <div style={{ fontSize: 10, color: A.textMuted }}>Post-Exit (20d)</div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, fontFamily: FONT_MONO, marginTop: 2 }}>
                      {excursion?.postExitBestPct != null ? (
                        <>
                          <span style={{ color: A.green }}>{fmtPct(excursion.postExitBestPct)}</span>
                          <span style={{ color: A.textMuted }}> / </span>
                          <span style={{ color: A.red }}>{fmtPct(excursion.postExitWorstPct)}</span>
                        </>
                      ) : (
                        <span style={{ color: A.textMuted }}>—</span>
                      )}
                    </div>
                    <div style={{ fontSize: 10, fontFamily: FONT_MONO, color: A.textMuted }}>
                      {excursion?.postExitBestPct != null
                        ? excursion.postExitBestPct >= 15
                          ? "Ran further after exit"
                          : excursion.postExitWorstPct <= -10
                            ? "Exit saved deeper drop"
                            : "Post-exit range"
                        : "Recent / no post bars"}
                    </div>
                  </div>

                  <div style={{ background: A.bg, border: `1px solid ${A.border}`, borderRadius: 7, padding: "7px 9px" }}>
                    <div style={{ fontSize: 10, color: A.textMuted }}>Entry Extension</div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, fontFamily: FONT_MONO, color: A.text, marginTop: 2 }}>
                      {excursion?.entryVsSma20Pct != null ? `20d ${fmtPct(excursion.entryVsSma20Pct)}` : "—"}
                    </div>
                    <div style={{ fontSize: 10, fontFamily: FONT_MONO, color: A.textMuted }}>
                      {excursion?.entryVsSma50Pct != null
                        ? `50d ${fmtPct(excursion.entryVsSma50Pct)}`
                        : activeCampaign.maxQty
                          ? `Peak ${activeCampaign.maxQty.toLocaleString()} ${activeCampaign.type === "O" ? "cts" : "sh"}`
                          : "—"}
                    </div>
                  </div>
                </div>
              </div>

              {/* Annotated Daily Chart Card */}
              <div style={{ ...cardStyle, padding: "10px 10px 6px" }}>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6, padding: "0 4px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 10.5, fontFamily: FONT_MONO }}>
                    <strong style={{ color: A.text }}>{chartTicker || activeRoot} · Daily Chart</strong>
                    {activeCampaign.type === "O" && (
                      <span style={{ color: A.yellow }}>
                        (Option plotted on {chartTicker} underlying)
                      </span>
                    )}
                    {activeCampaign.carryoverFromPriorYear && (
                      <span style={{ color: A.yellow }}>
                        (Opened Dec 2025 · Exact Jan exit pinned)
                      </span>
                    )}
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 3, color: A.textDim }}>
                      <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 13, height: 13, borderRadius: "50%", background: "#16a34a", color: "#fff", fontSize: 8, fontWeight: 900 }}>B</span>
                      Entry
                    </span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 3, color: A.textDim }}>
                      <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 13, height: 13, borderRadius: "50%", background: "#0284c7", color: "#fff", fontSize: 9, fontWeight: 900 }}>+</span>
                      Add
                    </span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 3, color: A.textDim }}>
                      <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 13, height: 13, borderRadius: "50%", background: "#f59e0b", color: "#090d16", fontSize: 8, fontWeight: 900 }}>T</span>
                      Trim
                    </span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 3, color: A.textDim }}>
                      <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 13, height: 13, borderRadius: "50%", background: "#dc2626", color: "#fff", fontSize: 8, fontWeight: 900 }}>S</span>
                      Exit / ✕ &gt;8%
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                    {sameTickerCampaigns.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setShowAllTickerTrades((v) => !v)}
                        style={pillBtn(showAllTickerTrades, A.cyan)}
                        title="Toggle between isolating this single campaign cleanly vs overlaying all 2026 campaigns on this ticker"
                      >
                        {showAllTickerTrades ? `All ${activeRoot} (${sameTickerCampaigns.length})` : `Focus Only (+${sameTickerCampaigns.length - 1} other)`}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setReframeNonce((n) => n + 1)}
                      style={pillBtn(false)}
                      title="Re-center chart on this trade's base + hold + post-exit window"
                    >
                      ⌖ Reframe
                    </button>
                    <button
                      type="button"
                      onClick={() => setLogScale((v) => !v)}
                      style={pillBtn(logScale, A.cyan)}
                    >
                      {logScale ? "LOG" : "LIN"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowDmi((v) => !v)}
                      style={pillBtn(showDmi, A.yellow)}
                    >
                      DMI
                    </button>
                    <button
                      type="button"
                      onClick={() => setPinEditorOpen((v) => !v)}
                      style={pillBtn(pinEditorOpen, A.yellow)}
                      title="Manually adjust Entry/Exit dates or fill prices for this campaign"
                    >
                      📌 {activeCampaign.manualPin ? "Pinned" : "Edit Pin"}
                    </button>
                  </div>
                </div>

                {activeFillSummary && (activeFillSummary.avgEntryPrice != null || activeFillSummary.avgExitPrice != null) && (
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 8,
                      padding: "5px 8px",
                      marginBottom: 6,
                      borderRadius: 6,
                      background: A.bg,
                      border: `1px solid ${A.border}`,
                      fontSize: 10.5,
                      fontFamily: FONT_MONO,
                    }}
                  >
                    {activeFillSummary.avgEntryPrice != null && !activeCampaign.carryoverFromPriorYear && (
                      <span style={{ color: "#38bdf8", fontWeight: 700 }}>
                        {activeFillSummary.isMultiBuy ? "AVG BUY" : "BUY"} {fmtPx(activeFillSummary.avgEntryPrice)}
                        <span style={{ color: A.textMuted, fontWeight: 500 }}>
                          {activeFillSummary.isMultiBuy
                            ? ` (${activeFillSummary.buyCount} buys: ${fmtShortDate(activeFillSummary.firstBuyDate)}–${fmtShortDate(activeFillSummary.lastBuyDate)})`
                            : activeFillSummary.firstBuyDate
                              ? ` (${fmtShortDate(activeFillSummary.firstBuyDate)})`
                              : ""}
                        </span>
                      </span>
                    )}
                    {activeFillSummary.avgExitPrice != null && (
                      <span style={{ color: activeCampaign.pnl > 0 ? A.green : A.red, fontWeight: 700 }}>
                        {activeFillSummary.isTieredExit ? "AVG SELL" : "SELL"} {fmtPx(activeFillSummary.avgExitPrice)}
                        <span style={{ color: A.textMuted, fontWeight: 500 }}>
                          {activeFillSummary.isTieredExit
                            ? ` (${activeFillSummary.sellCount} exits: ${fmtShortDate(activeFillSummary.firstSellDate)}–${fmtShortDate(activeFillSummary.lastSellDate)})`
                            : activeFillSummary.lastSellDate
                              ? ` (${fmtShortDate(activeFillSummary.lastSellDate)})`
                              : ""}
                        </span>
                      </span>
                    )}
                    <span style={{ marginLeft: "auto", color: A.textMuted, fontSize: 10 }}>
                      Hover any dot/candle for exact fill shares &amp; price
                    </span>
                  </div>
                )}

                {pinEditorOpen && (
                  <form
                    onSubmit={handleSavePinSubmit}
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "flex-end",
                      gap: 8,
                      padding: "8px 10px",
                      marginBottom: 8,
                      borderRadius: 7,
                      background: A.bg,
                      border: `1px solid ${A.border}`,
                      fontSize: 11,
                    }}
                  >
                    <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span style={{ color: A.textMuted }}>Entry Date</span>
                      <input
                        type="date"
                        value={pinDraft.entryDate}
                        onChange={(e) => setPinDraft({ ...pinDraft, entryDate: e.target.value })}
                        style={inputStyle}
                      />
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span style={{ color: A.textMuted }}>Entry Price ($)</span>
                      <input
                        type="number"
                        step="0.01"
                        value={pinDraft.entryPrice}
                        onChange={(e) => setPinDraft({ ...pinDraft, entryPrice: e.target.value })}
                        style={{ ...inputStyle, width: 92 }}
                      />
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span style={{ color: A.textMuted }}>Exit Date</span>
                      <input
                        type="date"
                        value={pinDraft.exitDate}
                        onChange={(e) => setPinDraft({ ...pinDraft, exitDate: e.target.value })}
                        style={inputStyle}
                      />
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span style={{ color: A.textMuted }}>Exit Price ($)</span>
                      <input
                        type="number"
                        step="0.01"
                        value={pinDraft.exitPrice}
                        onChange={(e) => setPinDraft({ ...pinDraft, exitPrice: e.target.value })}
                        style={{ ...inputStyle, width: 92 }}
                      />
                    </label>
                    <button type="submit" style={pillBtn(true)}>
                      Save Pin
                    </button>
                    {activeCampaign.manualPin && onClearManualPin && (
                      <button
                        type="button"
                        onClick={() => {
                          onClearManualPin(activeCampaign.id);
                          setPinEditorOpen(false);
                        }}
                        style={pillBtn(false, A.red)}
                      >
                        Restore Fidelity Fills
                      </button>
                    )}
                  </form>
                )}

                <div style={{ height: 470 + (showDmi ? 70 : 0), width: "100%", overflow: "hidden" }}>
                  {ohlcState.loading ? (
                    <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: A.textMuted, fontSize: 12, fontFamily: FONT_MONO }}>
                      Loading {chartTicker} daily OHLC bars…
                    </div>
                  ) : activeBars.length > 0 ? (
                    <ErrorBoundary>
                      <DailyChartSVG
                        ohlc={activeBars}
                        stock={stockInfo}
                        height={460}
                        logScale={logScale}
                        onToggleLog={() => setLogScale((v) => !v)}
                        showDmi={showDmi}
                        tradeMarkers={chartMarkers}
                        focusCampaignId={activeCampaign.id}
                        focusWindow={focusWindow}
                      />
                    </ErrorBoundary>
                  ) : (
                    <div style={{ height: "100%", display: "flex", flexDirection: "column", gap: 6, alignItems: "center", justifyContent: "center", color: A.textMuted, fontSize: 12, fontFamily: FONT_MONO }}>
                      <span>Daily OHLC bars unavailable for {chartTicker || activeCampaign.t}</span>
                      <span style={{ fontSize: 10.5 }}>
                        (Delisted, OTC, or restructured symbol — execution fills and study notes remain available below.)
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Bottom 2-Column Grid: Execution Fills Log + Model Book Study & Lessons */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(310px, 1fr))",
                  gap: 10,
                }}
              >
                {/* Execution Fills Table + Same-Ticker History */}
                <div style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700 }}>
                      Execution Fills ({activeCampaign.fills?.length || 0})
                    </span>
                    <span style={{ fontSize: 10, fontFamily: FONT_MONO, color: A.textMuted }}>
                      Fidelity Z30-271367
                    </span>
                  </div>

                  {activeCampaign.fills?.length > 0 ? (
                    <div style={{ overflowX: "auto" }}>
                      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11, fontFamily: FONT_MONO }}>
                        <thead>
                          <tr style={{ color: A.textMuted, borderBottom: `1px solid ${A.border}`, textAlign: "left" }}>
                            <th style={{ padding: "4px 6px" }}>Date</th>
                            <th style={{ padding: "4px 6px" }}>Action</th>
                            <th style={{ padding: "4px 6px", textAlign: "right" }}>Qty</th>
                            <th style={{ padding: "4px 6px", textAlign: "right" }}>Price</th>
                            <th style={{ padding: "4px 6px", textAlign: "right" }}>Cash Flow</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeCampaign.fills.map((f, i) => (
                            <tr key={`${f.date}_${f.side}_${i}`} style={{ borderBottom: `1px solid ${A.border}` }}>
                              <td style={{ padding: "5px 6px", color: A.textDim }}>{f.date}</td>
                              <td style={{ padding: "5px 6px", fontWeight: 700, color: SIDE_COLORS[f.side] || A.text }}>
                                {f.side}
                              </td>
                              <td style={{ padding: "5px 6px", textAlign: "right", color: A.text }}>
                                {f.qty > 0 ? `+${f.qty.toLocaleString()}` : f.qty.toLocaleString()}
                              </td>
                              <td style={{ padding: "5px 6px", textAlign: "right", color: A.text }}>
                                {f.price != null ? fmtPx(f.price) : "—"}
                              </td>
                              <td style={{ padding: "5px 6px", textAlign: "right", color: (f.amount || 0) >= 0 ? A.green : A.textDim }}>
                                {fmtDollar(f.amount || 0)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div style={{ fontSize: 11, color: A.textMuted }}>
                      No exact fills recorded yet — click <strong>📌 Edit Pin</strong> or sync your Fidelity CSV.
                    </div>
                  )}

                  {clusteredTickerCampaigns.length > 1 && (
                    <div style={{ paddingTop: 8, borderTop: `1px solid ${A.border}`, display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: A.textDim }}>
                        Date-Clustered Campaigns on {activeRoot} ({clusteredTickerCampaigns.length} separate campaigns)
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                        {clusteredTickerCampaigns.map((cl) => {
                          const sc = cl.campaign;
                          const sm = cl.summary;
                          const isCur = sc.id === activeCampaign.id;
                          const dSpan = cl.spanStart === cl.spanEnd
                            ? fmtShortDate(cl.spanStart)
                            : `${fmtShortDate(cl.spanStart)}–${fmtShortDate(cl.spanEnd)}`;
                          const legsChip = sm && (sm.buyCount > 1 || sm.sellCount > 1)
                            ? ` · ${sm.buyCount}B/${sm.sellCount}S`
                            : "";
                          return (
                            <button
                              key={sc.id}
                              type="button"
                              onClick={() => {
                                if (!filtered.some((x) => x.id === sc.id)) {
                                  setResultFilter("ALL");
                                  setMonthFilter("ALL");
                                  setVehicleFilter("ALL");
                                  setTagFilter("ALL");
                                  setSearch("");
                                }
                                setSelectedId(sc.id);
                              }}
                              title={`Campaign #${cl.clusterNo}${cl.gapDaysFromPrev != null ? ` (${cl.gapDaysFromPrev}d after prior exit)` : ""} · Avg Buy ${fmtPx(sm?.avgEntryPrice)} → Avg Sell ${fmtPx(sm?.avgExitPrice)}`}
                              style={{
                                ...pillBtn(isCur, sc.pnl > 0 ? A.green : A.red),
                                fontFamily: FONT_MONO,
                                fontSize: 10.5,
                              }}
                            >
                              {sc.t} · {dSpan}{legsChip} · {fmtDollar(sc.pnl)} ({fmtPct(sc.pct)})
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Model Book Study Card: Self-Grade, Setup/Mistake Tags & Notes */}
                <div style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 9 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700 }}>
                      Model Book Study &amp; Lessons
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      <span style={{ fontSize: 10, color: A.textMuted }}>Grade:</span>
                      {MODELBOOK_GRADES.map((g) => {
                        const on = activeNote?.grade === g;
                        const col = g === "A+" || g === "A" ? A.green : g === "B" ? A.cyan : g === "C" ? A.yellow : A.red;
                        return (
                          <button
                            key={g}
                            type="button"
                            onClick={() => updateNote(activeCampaign.id, { grade: on ? "" : g })}
                            style={{
                              ...pillBtn(on, col),
                              padding: "1px 6px",
                              fontSize: 10,
                              fontFamily: FONT_MONO,
                            }}
                          >
                            {g}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: 10, color: A.textMuted, marginBottom: 4 }}>Setup Tags</div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                      {MODELBOOK_SETUP_TAGS.map((tag) => {
                        const on = activeNote?.tags?.includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => toggleTag(tag)}
                            style={{ ...pillBtn(on, A.green), padding: "2px 7px", fontSize: 10.5 }}
                          >
                            {tag}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: 10, color: A.textMuted, marginBottom: 4 }}>Mistake / Discipline Tags</div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                      {MODELBOOK_MISTAKE_TAGS.map((tag) => {
                        const on = activeNote?.tags?.includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => toggleTag(tag)}
                            style={{ ...pillBtn(on, A.red), padding: "2px 7px", fontSize: 10.5 }}
                          >
                            {tag}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span style={{ fontSize: 10, color: A.textMuted }}>
                      Post-Trade Notes (auto-saved locally)
                    </span>
                    <textarea
                      rows={4}
                      placeholder="What was the base / catalyst? Was entry tight off the pivot or chased? Did you respect your stop or trail properly?"
                      value={activeNote?.note || ""}
                      onChange={(e) => updateNote(activeCampaign.id, { note: e.target.value })}
                      style={{
                        ...inputStyle,
                        fontFamily: FONT_SANS,
                        fontSize: 11.5,
                        lineHeight: 1.45,
                        resize: "vertical",
                        width: "100%",
                        boxSizing: "border-box",
                      }}
                    />
                  </label>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
