import { useEffect, useMemo, useState } from "react";
import { authFetch } from "../utils.js";
import { useLocalStorageList } from "../hooks/useUserData.js";
import {
  Card,
  CopyTickersBtn,
  FlagButton,
  LayerLink,
  MONO,
  TierMark,
  fmtDollarVol,
  td,
  th,
  useFlags,
} from "./core.jsx";
import {
  buildEarningsCalendarRows,
  filterEarningsRows,
  getTradingWeekRange,
  groupEarningsByDay,
} from "./earningsCalendarMath.js";

// Module-level cache of fetched FMP calendar weeks keyed by "from_to" (15m TTL)
const _weekFetchCache = new Map();
const WEEK_CLIENT_TTL_MS = 15 * 60_000;

const fmtEps = (v) => (typeof v === "number" && Number.isFinite(v) ? (v < 0 ? `-$${Math.abs(v).toFixed(2)}` : `$${v.toFixed(2)}`) : "—");
const fmtPct = (v, dg = 1) => (typeof v === "number" && Number.isFinite(v) ? `${v > 0 ? "+" : ""}${v.toFixed(dg)}%` : "—");

function EarningsCalendarPanel({
  A,
  stockMap = {},
  tickerLayer = {},
  onTicker,
  chartTicker,
  onLayer,
  portfolio = [],
  watchlist = [],
}) {
  const [weekOffset, setWeekOffset] = useState(0);
  const [scope, setScope] = useState("leaders"); // "leaders" | "personal" | "liquid" | "all"
  const [timing, setTiming] = useState("ALL");   // "ALL" | "BMO" | "AMC"
  const [viewMode, setViewMode] = useState("grid"); // "grid" | "list"
  const [themeFilter, setThemeFilter] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState({ k: "date", d: 1 });
  const [fmpState, setFmpState] = useState({ key: "", events: [], loading: false, error: null });

  const [focusList] = useLocalStorageList("themepulse-focus");
  const flags = useFlags();

  const week = useMemo(() => getTradingWeekRange(new Date(), weekOffset), [weekOffset]);
  const weekKey = `${week.from}_${week.to}`;

  // Fetch live FMP earnings calendar for the selected Mon-Fri week
  useEffect(() => {
    const hit = _weekFetchCache.get(weekKey);
    if (hit && Date.now() - hit.ts < WEEK_CLIENT_TTL_MS) {
      setFmpState({ key: weekKey, events: hit.events, loading: false, error: null });
      return undefined;
    }

    const ac = new AbortController();
    setFmpState((prev) => ({ key: weekKey, events: prev.key === weekKey ? prev.events : [], loading: true, error: null }));

    authFetch(`/api/earnings?from=${encodeURIComponent(week.from)}&to=${encodeURIComponent(week.to)}`, {
      signal: ac.signal,
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => {
        if (ac.signal.aborted) return;
        const events = Array.isArray(d?.events) ? d.events : [];
        _weekFetchCache.set(weekKey, { ts: Date.now(), events });
        setFmpState({ key: weekKey, events, loading: false, error: null });
      })
      .catch((err) => {
        if (ac.signal.aborted) return;
        setFmpState({ key: weekKey, events: [], loading: false, error: err?.message || "Calendar unavailable" });
      });

    return () => ac.abort();
  }, [weekKey, week.from, week.to]);

  const { portfolioSet, watchlistSet, focusSet, flaggedSet } = useMemo(() => {
    const norm = (arr) => new Set((arr || []).map((x) => String(typeof x === "string" ? x : x?.ticker || "").trim().toUpperCase()).filter(Boolean));
    const fl = new Set(
      Object.entries(flags || {})
        .filter(([, v]) => v?.c)
        .map(([t]) => String(t).trim().toUpperCase())
    );
    return {
      portfolioSet: norm(portfolio),
      watchlistSet: norm(watchlist),
      focusSet: norm(focusList),
      flaggedSet: fl,
    };
  }, [portfolio, watchlist, focusList, flags]);

  const allWeekRows = useMemo(
    () =>
      buildEarningsCalendarRows({
        fmpEvents: fmpState.key === weekKey ? fmpState.events : [],
        stockMap,
        tickerLayer,
        from: week.from,
        to: week.to,
        todayIso: week.todayIso,
        portfolioSet,
        watchlistSet,
        focusSet,
        flaggedSet,
      }),
    [fmpState.key, fmpState.events, weekKey, stockMap, tickerLayer, week.from, week.to, week.todayIso, portfolioSet, watchlistSet, focusSet, flaggedSet]
  );

  const scopeCounts = useMemo(() => {
    let leaders = 0, personal = 0, liquid = 0;
    for (const r of allWeekRows) {
      if (r.isLeader) leaders++;
      if (r.isPersonal) personal++;
      if (r.isLiquid) liquid++;
    }
    return { leaders, personal, liquid, all: allWeekRows.length };
  }, [allWeekRows]);

  const themeOptions = useMemo(() => {
    const map = new Map();
    for (const r of allWeekRows) {
      if (scope === "leaders" && !r.isLeader) continue;
      if (scope === "personal" && !r.isPersonal) continue;
      if (scope === "liquid" && !r.isLiquid) continue;
      if (r.theme) map.set(r.theme, (map.get(r.theme) || 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [allWeekRows, scope]);

  const filteredRows = useMemo(
    () => filterEarningsRows(allWeekRows, { scope, timing, theme: themeFilter, query }),
    [allWeekRows, scope, timing, themeFilter, query]
  );

  const dayColumns = useMemo(
    () => groupEarningsByDay(week.days, filteredRows),
    [week.days, filteredRows]
  );

  const sortedRows = useMemo(() => {
    const arr = [...filteredRows];
    const { k, d } = sort;
    arr.sort((x, y) => {
      const a = x[k];
      const b = y[k];
      if (a == null && b == null) return y.priorityScore - x.priorityScore || x.ticker.localeCompare(y.ticker);
      if (a == null) return 1;
      if (b == null) return -1;
      if (typeof a === "string" || typeof b === "string") {
        const cmp = String(a).localeCompare(String(b)) * d;
        return cmp || (y.priorityScore - x.priorityScore) || x.ticker.localeCompare(y.ticker);
      }
      return (a - b) * d || (y.priorityScore - x.priorityScore) || x.ticker.localeCompare(y.ticker);
    });
    return arr;
  }, [filteredRows, sort]);

  const copyTickers = useMemo(() => filteredRows.map((r) => r.ticker), [filteredRows]);

  const col = (k, label, title, align = "right") => (
    <th
      key={k}
      title={title}
      onClick={() =>
        setSort((p) => ({
          k,
          d: p.k === k ? -p.d : (k === "date" || k === "timing" || k === "ticker" || k === "layer" ? 1 : -1),
        }))
      }
      style={{
        ...th(A, align),
        padding: "5px 6px",
        fontSize: 10,
        cursor: "pointer",
        userSelect: "none",
        color: sort.k === k ? A.text : A.textMuted,
      }}
    >
      {label}{sort.k === k ? (sort.d < 0 ? "▼" : "▲") : ""}
    </th>
  );

  const std = (align = "left", extra) => ({ ...td(A, align), padding: "5px 6px", fontSize: 11, ...extra });

  const renderTile = (r) => {
    const active = chartTicker === r.ticker;
    const listTag = r.inPortfolio ? "PF" : r.inFocus ? "FC" : r.inWatchlist ? "WL" : r.isFlagged ? "⚑" : null;
    const listColor = r.inPortfolio ? A.yellow : r.inFocus ? A.cyan : r.inWatchlist ? A.green : "#f59e0b";
    const rsColor = r.rs == null ? A.textMuted : r.rs >= 90 ? A.green : r.rs >= 75 ? A.yellow : A.textDim;

    return (
      <div
        key={`${r.ticker}|${r.date}`}
        data-nav={r.ticker}
        role="button"
        tabIndex={0}
        onClick={() => onTicker?.(r.ticker)}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onTicker?.(r.ticker); } }}
        title={[
          `${r.ticker}${r.company ? ` — ${r.company}` : ""}`,
          r.theme ? `${r.theme}${r.layer ? ` · ${r.layer}` : ""}` : r.layer,
          r.epsEst != null ? `EPS Est ${fmtEps(r.epsEst)}` : null,
          r.epsAct != null ? `Actual ${fmtEps(r.epsAct)}${r.epsSurprisePct != null ? ` (${fmtPct(r.epsSurprisePct)})` : ""}` : null,
          r.avgErMove != null ? `Avg ER move ±${r.avgErMove.toFixed(1)}%` : null,
        ].filter(Boolean).join(" · ")}
        style={{
          padding: "5px 7px",
          borderRadius: 6,
          background: active ? A.bgHover : A.bg,
          border: `1px solid ${active ? A.green : r.isPersonal ? `${listColor}66` : A.border}`,
          cursor: "pointer",
          display: "flex",
          flexDirection: "column",
          gap: 2,
          transition: "border-color 120ms ease, background-color 120ms ease",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 3, minWidth: 0 }}>
            <span style={{ fontFamily: MONO, fontSize: 11.5, fontWeight: 800, color: active ? A.green : A.text }}>
              {r.ticker}
            </span>
            <TierMark t={r.ticker} />
            {listTag && (
              <span
                style={{
                  fontSize: 8.5,
                  fontFamily: MONO,
                  fontWeight: 800,
                  padding: "0 3px",
                  borderRadius: 3,
                  color: listColor,
                  background: `${listColor}1f`,
                  border: `1px solid ${listColor}55`,
                  lineHeight: 1.35,
                }}
              >
                {listTag}
              </span>
            )}
          </div>
          {r.rs != null && (
            <span style={{ fontFamily: MONO, fontSize: 10, fontWeight: 700, color: rsColor }}>
              RS {r.rs}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4, fontSize: 9.5, fontFamily: MONO, color: A.textMuted }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "62%" }}>
            {r.layer || r.theme || r.company || "—"}
          </span>
          <span style={{ flexShrink: 0 }}>
            {r.epsSurprisePct != null ? (
              <span style={{ color: r.epsSurprisePct >= 0 ? A.green : A.red, fontWeight: 700 }}>
                {r.epsSurprisePct >= 0 ? "BEAT " : "MISS "}{fmtPct(r.epsSurprisePct, 0)}
              </span>
            ) : r.avgErMove != null ? (
              <span style={{ color: r.avgErMove >= 10 ? "#f59e0b" : A.textDim }}>±{r.avgErMove.toFixed(1)}%</span>
            ) : r.epsEst != null ? (
              <span>{fmtEps(r.epsEst)}</span>
            ) : null}
          </span>
        </div>
      </div>
    );
  };

  return (
    <Card
      A={A}
      title="Earnings Calendar"
      sub={
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontFamily: MONO, fontSize: 10.5 }}>
          <span style={{ color: A.text, fontWeight: 700 }}>{week.label}</span>
          <span>· {filteredRows.length} shown</span>
          {scopeCounts.personal > 0 && (
            <span style={{ color: A.yellow }}>· {scopeCounts.personal} in your lists</span>
          )}
          {fmpState.loading && <span style={{ color: A.cyan }}>· Loading FMP…</span>}
          {fmpState.error && <span style={{ color: "#f59e0b" }} title={fmpState.error}>· Pipeline fallback</span>}
        </span>
      }
      right={
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <div style={{ display: "inline-flex", borderRadius: 6, overflow: "hidden", border: `1px solid ${A.border}` }}>
            <button
              type="button"
              onClick={() => setWeekOffset((w) => w - 1)}
              style={{ background: "transparent", border: "none", color: A.textDim, padding: "2px 8px", fontSize: 11, cursor: "pointer", fontFamily: MONO }}
              title="Previous week"
            >
              ◀
            </button>
            <button
              type="button"
              onClick={() => setWeekOffset(0)}
              style={{
                background: weekOffset === 0 ? "rgba(13,145,99,0.16)" : "transparent",
                border: "none",
                borderLeft: `1px solid ${A.border}`,
                borderRight: `1px solid ${A.border}`,
                color: weekOffset === 0 ? A.green : A.textDim,
                padding: "2px 8px",
                fontSize: 10.5,
                fontWeight: weekOffset === 0 ? 700 : 600,
                cursor: "pointer",
              }}
            >
              This Wk
            </button>
            <button
              type="button"
              onClick={() => setWeekOffset(1)}
              style={{
                background: weekOffset === 1 ? "rgba(13,145,99,0.16)" : "transparent",
                border: "none",
                borderRight: `1px solid ${A.border}`,
                color: weekOffset === 1 ? A.green : A.textDim,
                padding: "2px 8px",
                fontSize: 10.5,
                fontWeight: weekOffset === 1 ? 700 : 600,
                cursor: "pointer",
              }}
            >
              Next Wk
            </button>
            <button
              type="button"
              onClick={() => setWeekOffset((w) => w + 1)}
              style={{ background: "transparent", border: "none", color: A.textDim, padding: "2px 8px", fontSize: 11, cursor: "pointer", fontFamily: MONO }}
              title="Next week"
            >
              ▶
            </button>
          </div>
          <CopyTickersBtn A={A} tickers={copyTickers} label="Copy TV" />
        </div>
      }
    >
      {/* Compact 1-row filter toolbar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 6,
          marginBottom: 10,
          paddingBottom: 8,
          borderBottom: `1px solid ${A.border}`,
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
          {[
            ["leaders", "Leaders", scopeCounts.leaders, A.green, "Liquid leaders (avg $vol ≥ $20M & RS ≥ 70 or $150M+ mega-cap) + your lists"],
            ["personal", "My Lists", scopeCounts.personal, A.yellow, "Only Portfolio, Watchlist, Focus ⚡, and Flagged tickers"],
            ["liquid", "All Liquid", scopeCounts.liquid, A.cyan, "All universe stocks with avg $vol ≥ $5M"],
            ["all", "All FMP", scopeCounts.all, A.textDim, "Unfiltered FMP earnings calendar for this week"],
          ].map(([k, lbl, cnt, accent, tip]) => {
            const on = scope === k;
            return (
              <button
                key={k}
                type="button"
                title={tip}
                onClick={() => setScope(k)}
                style={{
                  background: on ? `${accent}20` : "transparent",
                  border: `1px solid ${on ? accent : A.border}`,
                  color: on ? accent : A.textDim,
                  borderRadius: 14,
                  padding: "2px 9px",
                  fontSize: 10.5,
                  fontWeight: on ? 700 : 600,
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <span>{lbl}</span>
                <span style={{ fontFamily: MONO, fontSize: 10, opacity: 0.85 }}>{cnt}</span>
              </button>
            );
          })}

          <div style={{ display: "inline-flex", borderRadius: 6, overflow: "hidden", border: `1px solid ${A.border}`, marginLeft: 4 }}>
            {["ALL", "BMO", "AMC"].map((tOpt) => {
              const on = timing === tOpt;
              return (
                <button
                  key={tOpt}
                  type="button"
                  onClick={() => setTiming(tOpt)}
                  style={{
                    background: on ? "rgba(56,189,248,0.18)" : "transparent",
                    border: "none",
                    color: on ? A.cyan : A.textDim,
                    padding: "2px 7px",
                    fontSize: 10,
                    fontFamily: MONO,
                    fontWeight: on ? 700 : 600,
                    cursor: "pointer",
                  }}
                >
                  {tOpt === "ALL" ? "All" : tOpt}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search…"
            aria-label="Search earnings tickers"
            style={{
              width: 105,
              background: A.bg,
              color: A.text,
              border: `1px solid ${query ? A.cyan : A.border}`,
              borderRadius: 6,
              padding: "2px 7px",
              fontSize: 11,
              fontFamily: MONO,
              outline: "none",
            }}
          />
          <select
            value={themeFilter}
            onChange={(e) => setThemeFilter(e.target.value)}
            style={{
              background: A.bg,
              color: A.text,
              border: `1px solid ${themeFilter ? A.cyan : A.border}`,
              borderRadius: 6,
              padding: "2px 6px",
              fontSize: 10.5,
              fontFamily: MONO,
              maxWidth: 150,
            }}
          >
            <option value="">All Themes</option>
            {themeOptions.map(([thName, cnt]) => (
              <option key={thName} value={thName}>{thName} ({cnt})</option>
            ))}
          </select>
          <div style={{ display: "inline-flex", borderRadius: 6, overflow: "hidden", border: `1px solid ${A.border}` }}>
            {[
              ["grid", "Week Grid"],
              ["list", "Table"],
            ].map(([m, lbl]) => {
              const on = viewMode === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => setViewMode(m)}
                  style={{
                    background: on ? "rgba(13,145,99,0.16)" : "transparent",
                    border: "none",
                    color: on ? A.green : A.textDim,
                    padding: "2px 8px",
                    fontSize: 10.5,
                    fontWeight: on ? 700 : 600,
                    cursor: "pointer",
                  }}
                >
                  {lbl}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Main Content: 5-Day Mon-Fri Grid OR Sortable Table */}
      {filteredRows.length === 0 ? (
        <div style={{ padding: "18px 6px", fontSize: 11.5, color: A.textMuted, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span>
            {fmpState.loading
              ? `Loading earnings for ${week.label}…`
              : scope === "personal"
                ? `None of your Portfolio / Watchlist / Focus / Flagged tickers report in ${week.label}.`
                : `No matching earnings events for ${week.label}.`}
          </span>
          {scope !== "all" && scopeCounts.all > 0 && (
            <button
              type="button"
              onClick={() => setScope(scope === "personal" ? "leaders" : "all")}
              style={{
                background: "transparent",
                border: `1px solid ${A.border}`,
                color: A.text,
                borderRadius: 6,
                padding: "2px 8px",
                fontSize: 10.5,
                cursor: "pointer",
              }}
            >
              Show {scope === "personal" ? `Leaders (${scopeCounts.leaders})` : `All FMP (${scopeCounts.all})`}
            </button>
          )}
        </div>
      ) : viewMode === "grid" ? (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))",
            gap: 8,
            alignItems: "start",
          }}
        >
          {dayColumns.map((day) => (
            <div
              key={day.iso}
              style={{
                background: A.bgRow || "rgba(148,163,184,0.04)",
                border: `1px solid ${day.isToday ? A.green : A.border}`,
                borderRadius: 8,
                padding: 8,
                minHeight: 160,
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              {/* Day header */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingBottom: 5,
                  borderBottom: `1px solid ${A.border}`,
                }}
              >
                <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <span style={{ fontWeight: 800, fontSize: 12, color: day.isToday ? A.green : A.text }}>
                    {day.dowLabel}
                  </span>
                  <span style={{ fontFamily: MONO, fontSize: 10.5, color: A.textMuted }}>{day.shortLabel}</span>
                  {day.isToday && (
                    <span
                      style={{
                        fontSize: 9,
                        fontFamily: MONO,
                        fontWeight: 800,
                        padding: "0 4px",
                        borderRadius: 3,
                        background: "rgba(13,145,99,0.2)",
                        color: A.green,
                      }}
                    >
                      TODAY
                    </span>
                  )}
                </div>
                <span style={{ fontFamily: MONO, fontSize: 10, color: A.textMuted }}>{day.total}</span>
              </div>

              {day.total === 0 ? (
                <div style={{ fontSize: 10.5, color: A.textMuted, padding: "10px 2px", textAlign: "center" }}>
                  No reports
                </div>
              ) : (
                <>
                  {day.BMO.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <div style={{ fontSize: 9.5, fontFamily: MONO, fontWeight: 700, color: "#fbbf24", letterSpacing: 0.4 }}>
                        ☀ BEFORE OPEN ({day.BMO.length})
                      </div>
                      {day.BMO.map(renderTile)}
                    </div>
                  )}
                  {day.AMC.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <div style={{ fontSize: 9.5, fontFamily: MONO, fontWeight: 700, color: "#818cf8", letterSpacing: 0.4 }}>
                        🌙 AFTER CLOSE ({day.AMC.length})
                      </div>
                      {day.AMC.map(renderTile)}
                    </div>
                  )}
                  {day.TBD.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <div style={{ fontSize: 9.5, fontFamily: MONO, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4 }}>
                        TIME TBD ({day.TBD.length})
                      </div>
                      {day.TBD.map(renderTile)}
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 250px)", overflowY: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
              <tr>
                {col("date", "Date", "Earnings report date", "left")}
                {col("timing", "Time", "BMO (Before Open) / AMC (After Close)", "left")}
                {col("ticker", "Ticker", "Click row to load chart & earnings history", "left")}
                {col("rs", "RS", "Relative Strength rank")}
                {col("epsRating", "EPS", "EPS composite rating")}
                {col("epsEst", "Est", "Consensus EPS estimate")}
                {col("epsSurprisePct", "Act / Surp", "Reported actual EPS & surprise %")}
                {col("avgErMove", "Avg ER±", "Historical average earnings move %")}
                {col("chg", "Chg%", "Latest daily % change")}
                {col("avgDv", "$Vol", "Average daily dollar volume")}
                {col("layer", "Theme / Layer", "ThemePulse layer / industry", "left")}
              </tr>
            </thead>
            <tbody>
              {sortedRows.map((r) => {
                const on = chartTicker === r.ticker;
                const tColor = r.timing === "BMO" ? "#fbbf24" : r.timing === "AMC" ? "#818cf8" : A.textMuted;
                const listTag = r.inPortfolio ? "PF" : r.inFocus ? "FC" : r.inWatchlist ? "WL" : null;
                return (
                  <tr
                    key={`${r.ticker}|${r.date}`}
                    data-nav={r.ticker}
                    className={on ? "tp-click-row tp-row-active" : "tp-click-row"}
                    onClick={() => onTicker?.(r.ticker)}
                    style={{
                      cursor: "pointer",
                      background: on ? A.bgHover : "transparent",
                      boxShadow: on ? `inset 2px 0 0 ${A.green}` : "none",
                    }}
                  >
                    <td style={std("left", { fontFamily: MONO, whiteSpace: "nowrap", color: r.date === week.todayIso ? A.green : A.textDim, fontWeight: r.date === week.todayIso ? 700 : 500 })}>
                      {r.date.slice(5)}
                    </td>
                    <td style={std("left", { fontFamily: MONO, whiteSpace: "nowrap", color: tColor, fontWeight: 700, fontSize: 10 })}>
                      {r.timing}
                    </td>
                    <td style={std("left")}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                        <FlagButton t={r.ticker} A={A} />
                        <span style={{ fontFamily: MONO, fontWeight: 700, color: on ? A.green : A.text }}>{r.ticker}</span>
                        <TierMark t={r.ticker} />
                        {listTag && (
                          <span style={{ fontFamily: MONO, fontSize: 9, fontWeight: 700, color: r.inPortfolio ? A.yellow : r.inFocus ? A.cyan : A.green }}>
                            {listTag}
                          </span>
                        )}
                      </div>
                    </td>
                    <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.rs >= 90 ? A.green : r.rs >= 70 ? A.yellow : r.rs != null ? A.red : A.textMuted })}>
                      {r.rs ?? "—"}
                    </td>
                    <td style={std("right", { fontFamily: MONO, color: r.epsRating >= 80 ? A.green : r.epsRating >= 50 ? A.yellow : A.textMuted })}>
                      {r.epsRating ?? "—"}
                    </td>
                    <td style={std("right", { fontFamily: MONO, color: A.textDim, whiteSpace: "nowrap" })}>
                      {fmtEps(r.epsEst)}
                    </td>
                    <td style={std("right", { fontFamily: MONO, whiteSpace: "nowrap", color: r.epsSurprisePct == null ? A.textMuted : r.epsSurprisePct >= 0 ? A.green : A.red, fontWeight: r.epsSurprisePct != null ? 700 : 400 })}>
                      {r.epsAct != null ? `${fmtEps(r.epsAct)}${r.epsSurprisePct != null ? ` (${fmtPct(r.epsSurprisePct, 0)})` : ""}` : "—"}
                    </td>
                    <td style={std("right", { fontFamily: MONO, whiteSpace: "nowrap", color: r.avgErMove == null ? A.textMuted : r.avgErMove >= 10 ? "#f59e0b" : A.textDim })}>
                      {r.avgErMove != null ? `±${r.avgErMove.toFixed(1)}%` : "—"}
                    </td>
                    <td style={std("right", { fontFamily: MONO, whiteSpace: "nowrap", color: r.chg == null ? A.textMuted : r.chg >= 0 ? A.green : A.red, fontWeight: 700 })}>
                      {fmtPct(r.chg, 1)}
                    </td>
                    <td style={std("right", { fontFamily: MONO, whiteSpace: "nowrap", color: r.avgDv >= 100e6 ? A.text : A.textDim })}>
                      {r.avgDv > 0 ? fmtDollarVol(r.avgDv) : "—"}
                    </td>
                    <td style={std("left", { fontSize: 10.5, maxWidth: 155, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}>
                      {r.layer ? <LayerLink r={r} A={A} onLayer={onLayer} /> : <span style={{ color: A.textMuted }}>{r.theme || "—"}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export default EarningsCalendarPanel;
