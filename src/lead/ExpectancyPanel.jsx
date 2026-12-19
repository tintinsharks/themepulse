// ── Interactive Expectancy & Risk-Discipline Dashboard (Individual TOD Z30-271367) ──
//
// Full-width ThemePulse tab featuring:
// - Live KPI scorecard (Net P&L, Win/Loss Rate, Avg/Median W/L, Payoff, Expectancy $ & R, PF)
// - Interactive What-If Risk Simulator (Hard $ Loss Cap, Hard % Stop, 2-Strike Cooldown)
// - Interactive SVG Cumulative Equity Curve (Actual vs. Simulated + hover tooltip)
// - Monthly P&L & Selectivity Bar Chart + Edge Diagnostics
// - P&L Size Distribution + Top 8 Winners / Worst 8 Losers (clickable to open chart)
// - Fidelity Activity CSV importer + Manual Quick-Add (persisted in localStorage)
// - Searchable, filterable, sortable 253+ campaign ledger

import { useMemo, useRef, useState } from "react";
import { FONT_MONO, FONT_SANS } from "../styles.js";
import {
  BASE_CAPITAL_STORAGE_KEY,
  DEFAULT_STARTING_CAPITAL,
  DOL_CAP_STEPS,
  EXTRA_TRADES_STORAGE_KEY,
  MONTHS,
  PCT_CAP_STEPS,
  VEHICLE_LABELS,
  buildBenchmarkSeries,
  computeDiagnostics,
  computeDistributionBuckets,
  computeExpectancyStats,
  computeMaxDrawdown,
  computeMonthlyBreakdown,
  computeSectorScorecard,
  getBaselineCampaigns,
  normalizeCampaign,
  parseFidelityActivityCsv,
  rootTickerOf,
  simulateCampaigns,
} from "./expectancyMath.js";
import {
  FILL_ENRICHMENT_STORAGE_KEY,
  MODELBOOK_PINS_STORAGE_KEY,
  mergeCampaignsWithFills,
  partitionImportedCsvCampaigns,
  readStoredJson,
  writeStoredJson,
} from "./modelBookMath.js";
import {
  ENTRY_DNA_BENCHMARKS,
  computeFillForensics,
} from "./winnerDnaMath.js";
import ModelBookView from "./ModelBookView.jsx";
import ForensicsLabView from "./ForensicsLabView.jsx";

function fmtDollar(v, showSign = true) {
  const n = Number(v) || 0;
  const abs = Math.abs(n);
  const str = "$" + Math.round(abs).toLocaleString("en-US");
  if (!showSign) return str;
  return (n >= 0 ? "+" : "-") + str;
}

function fmtPct(v, showSign = true) {
  const n = Number(v) || 0;
  const abs = Math.abs(n).toFixed(1) + "%";
  if (!showSign) return abs;
  return (n >= 0 ? "+" : "-") + abs;
}

function readBaseCapital() {
  try {
    const n = Number(localStorage.getItem(BASE_CAPITAL_STORAGE_KEY));
    return Number.isFinite(n) && n >= 1000 ? n : DEFAULT_STARTING_CAPITAL;
  } catch {
    return DEFAULT_STARTING_CAPITAL;
  }
}

function readExtraCampaigns() {
  try {
    const raw = JSON.parse(localStorage.getItem(EXTRA_TRADES_STORAGE_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.map((x, i) => normalizeCampaign(x, i, x.source || "user"));
  } catch {
    return [];
  }
}

export default function ExpectancyPanel({
  A,
  idxBars,
  stockMap,
  onTicker,
  chartOpen = false,
  onToggleChart,
}) {
  const baseline = useMemo(() => getBaselineCampaigns(), []);
  const [extraTrades, setExtraTrades] = useState(readExtraCampaigns);
  const [csvFills, setCsvFills] = useState(() => readStoredJson(FILL_ENRICHMENT_STORAGE_KEY, []));
  const [manualPins, setManualPins] = useState(() => readStoredJson(MODELBOOK_PINS_STORAGE_KEY, {}));
  const [subTab, setSubTab] = useState("audit"); // "audit" | "modelbook"
  const [focusBookId, setFocusBookId] = useState(null);
  const [vehicle, setVehicle] = useState("ALL");
  const [dolIdx, setDolIdx] = useState(0);
  const [pctIdx, setPctIdx] = useState(0);
  const [twoStrike, setTwoStrike] = useState(false);

  // Performance & benchmark overlay controls
  const [chartMode, setChartMode] = useState("pct"); // "pct" | "usd"
  const [showSpy, setShowSpy] = useState(true);
  const [showQqq, setShowQqq] = useState(true);
  const [baseCapital, setBaseCapital] = useState(readBaseCapital);

  const handleBaseCapitalChange = (raw) => {
    const n = Number(String(raw).replace(/[^0-9.]/g, ""));
    if (!Number.isFinite(n) || n <= 0) return;
    setBaseCapital(n);
    try {
      localStorage.setItem(BASE_CAPITAL_STORAGE_KEY, String(n));
    } catch { /* storage blocked */ }
  };

  // Ledger controls
  const [search, setSearch] = useState("");
  const [monthFilter, setMonthFilter] = useState("ALL");
  const [resultFilter, setResultFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState("chrono");

  // Hover state for equity curve
  const [hoverIdx, setHoverIdx] = useState(null);
  const svgRef = useRef(null);
  const fileInputRef = useRef(null);

  // Import / Add trade UI state
  const [importMsg, setImportMsg] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [draft, setDraft] = useState({ m: "Dec", t: "", type: "L", cost: "", proc: "" });

  const saveExtras = (next) => {
    setExtraTrades(next);
    writeStoredJson(EXTRA_TRADES_STORAGE_KEY, next, { notify: true });
  };

  const saveCsvFills = (next) => {
    setCsvFills(next);
    writeStoredJson(FILL_ENRICHMENT_STORAGE_KEY, next, { notify: true });
  };

  const handleSaveManualPin = (campaignId, pin) => {
    const next = { ...manualPins, [campaignId]: pin };
    setManualPins(next);
    writeStoredJson(MODELBOOK_PINS_STORAGE_KEY, next, { notify: true });
  };

  const handleClearManualPin = (campaignId) => {
    const next = { ...manualPins };
    delete next[campaignId];
    setManualPins(next);
    writeStoredJson(MODELBOOK_PINS_STORAGE_KEY, next, { notify: true });
  };

  const openInModelBook = (campaignId) => {
    setFocusBookId(campaignId);
    setSubTab("modelbook");
  };

  const allCampaigns = useMemo(
    () => mergeCampaignsWithFills(baseline, extraTrades, csvFills, manualPins).campaigns,
    [baseline, extraTrades, csvFills, manualPins]
  );

  const dolCap = DOL_CAP_STEPS[dolIdx];
  const pctCap = PCT_CAP_STEPS[pctIdx];
  const simOn = dolCap > 0 || pctCap > 0 || twoStrike;

  const rows = useMemo(
    () => simulateCampaigns(allCampaigns, { vehicle, dolCap, pctCap, twoStrike }),
    [allCampaigns, vehicle, dolCap, pctCap, twoStrike]
  );

  const actStats = useMemo(() => computeExpectancyStats(rows, false), [rows]);
  const simStats = useMemo(() => computeExpectancyStats(rows, true), [rows]);
  const curStats = simOn ? simStats : actStats;
  const maxDd = useMemo(
    () => computeMaxDrawdown(rows, { useSim: simOn, baseCapital }),
    [rows, simOn, baseCapital]
  );

  const spyBench = useMemo(
    () => buildBenchmarkSeries(idxBars?.SPY, rows, { year: 2026, baseCapital }),
    [idxBars?.SPY, rows, baseCapital]
  );
  const qqqBench = useMemo(
    () => buildBenchmarkSeries(idxBars?.QQQ, rows, { year: 2026, baseCapital }),
    [idxBars?.QQQ, rows, baseCapital]
  );
  const curReturnPct = baseCapital > 0 ? (curStats.net / baseCapital) * 100 : 0;
  const actReturnPct = baseCapital > 0 ? (actStats.net / baseCapital) * 100 : 0;
  const alphaSpy = spyBench ? curReturnPct - spyBench.ytdPct : null;
  const alphaQqq = qqqBench ? curReturnPct - qqqBench.ytdPct : null;

  const monthly = useMemo(() => computeMonthlyBreakdown(rows, simOn), [rows, simOn]);
  const buckets = useMemo(() => computeDistributionBuckets(rows, simOn), [rows, simOn]);
  const diag = useMemo(() => computeDiagnostics(rows), [rows]);
  const sectorScorecard = useMemo(() => computeSectorScorecard(rows, stockMap), [rows, stockMap]);
  const forensics = useMemo(() => computeFillForensics(rows), [rows]);

  const { topWinners, worstLosers } = useMemo(() => {
    const key = simOn ? "spnl" : "pnl";
    const active = simOn ? rows.filter((d) => !d.skipped) : rows;
    const wins = [...active].filter((d) => d[key] > 0).sort((a, b) => b[key] - a[key]).slice(0, 8);
    const losses = [...active].filter((d) => d[key] <= 0).sort((a, b) => a[key] - b[key]).slice(0, 8);
    return { topWinners: wins, worstLosers: losses };
  }, [rows, simOn]);

  const ledgerRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out = rows.filter((d) => {
      if (q && !d.t.toLowerCase().includes(q)) return false;
      if (monthFilter !== "ALL" && d.m !== monthFilter) return false;
      if (resultFilter === "W" && d.pnl <= 0) return false;
      if (resultFilter === "L" && d.pnl > 0) return false;
      return true;
    });
    if (sortBy === "pnl_desc") out.sort((a, b) => b.pnl - a.pnl);
    else if (sortBy === "pnl_asc") out.sort((a, b) => a.pnl - b.pnl);
    else if (sortBy === "pct_desc") out.sort((a, b) => b.pct - a.pct);
    else if (sortBy === "size_desc") out.sort((a, b) => b.cost - a.cost);
    return out;
  }, [rows, search, monthFilter, resultFilter, sortBy]);

  // Cumulative curve geometry (% Performance or $ P&L + optional SPY/QQQ overlays)
  const curve = useMemo(() => {
    const W = 960;
    const H = 260;
    const padL = 62;
    const padR = 16;
    const padT = 16;
    const padB = 26;
    const cap = baseCapital > 0 ? baseCapital : DEFAULT_STARTING_CAPITAL;
    const isPct = chartMode === "pct";

    let runA = 0;
    let runS = 0;
    const ptsA = [{ x: 0, usd: 0, pct: 0, v: 0, d: null }];
    const ptsS = [{ x: 0, usd: 0, pct: 0, v: 0, d: null }];
    const mStarts = [];
    let prevM = "";

    rows.forEach((d, i) => {
      if (d.m !== prevM) {
        mStarts.push({ i: i + 1, m: d.m });
        prevM = d.m;
      }
      runA += d.pnl;
      runS += d.spnl;
      const pctA = (runA / cap) * 100;
      const pctS = (runS / cap) * 100;
      ptsA.push({ x: i + 1, usd: runA, pct: pctA, v: isPct ? pctA : runA, d });
      ptsS.push({ x: i + 1, usd: runS, pct: pctS, v: isPct ? pctS : runS, d });
    });

    const ptsSpy = showSpy && spyBench
      ? spyBench.points.map((p) => ({ ...p, v: isPct ? p.pct : p.dollars }))
      : null;
    const ptsQqq = showQqq && qqqBench
      ? qqqBench.points.map((p) => ({ ...p, v: isPct ? p.pct : p.dollars }))
      : null;

    const allY = [
      ...ptsA.map((p) => p.v),
      ...(simOn ? ptsS.map((p) => p.v) : []),
      ...(ptsSpy ? ptsSpy.map((p) => p.v) : []),
      ...(ptsQqq ? ptsQqq.map((p) => p.v) : []),
    ];
    const minY = Math.min(0, ...allY);
    const maxY = Math.max(isPct ? 5 : 1000, ...allY);
    const rngY = maxY - minY || 1;
    const sx = (x) => padL + (x / Math.max(1, rows.length)) * (W - padL - padR);
    const sy = (y) => padT + (1 - (y - minY) / rngY) * (H - padT - padB);
    const y0 = sy(0);

    const toPath = (pts) =>
      pts.map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.x).toFixed(1)},${sy(p.v).toFixed(1)}`).join(" ");

    const pathA = toPath(ptsA);
    const areaA = `${pathA} L${sx(rows.length).toFixed(1)},${y0.toFixed(1)} L${sx(0).toFixed(1)},${y0.toFixed(1)} Z`;
    const pathS = simOn ? toPath(ptsS) : "";
    const pathSpy = ptsSpy ? toPath(ptsSpy) : "";
    const pathQqq = ptsQqq ? toPath(ptsQqq) : "";

    const yTicks = [0, 1, 2, 3, 4].map((k) => {
      const val = minY + (rngY * k) / 4;
      const label = isPct
        ? `${val >= 0 ? "+" : ""}${val.toFixed(0)}%`
        : `${val < 0 ? "-" : ""}$${Math.round(Math.abs(val) / 1000)}k`;
      return { val, y: sy(val), label };
    });

    return {
      W, H, padL, padR, padT, padB,
      ptsA, ptsS, ptsSpy, ptsQqq,
      mStarts, sx, sy, y0,
      pathA, areaA, pathS, pathSpy, pathQqq,
      yTicks,
    };
  }, [rows, simOn, chartMode, baseCapital, showSpy, showQqq, spyBench, qqqBench]);

  const handleTickerClick = (label) => {
    const sym = rootTickerOf(label);
    if (!sym || !onTicker) return;
    onTicker(sym);
    if (onToggleChart && !chartOpen) onToggleChart(true);
  };

  const handleCurveMove = (e) => {
    if (!svgRef.current || rows.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * curve.W;
    const raw = Math.round(((relX - curve.padL) / (curve.W - curve.padL - curve.padR)) * rows.length);
    setHoverIdx(Math.max(1, Math.min(rows.length, raw)));
  };

  const handleCsvFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseFidelityActivityCsv(String(reader.result || ""));
      if (parsed.error) {
        setImportMsg({ ok: false, text: parsed.error });
        return;
      }
      if (!parsed.campaigns.length) {
        setImportMsg({
          ok: false,
          text: `No closed round-trips found (${parsed.openCount} open position${parsed.openCount === 1 ? "" : "s"} skipped).`,
        });
        return;
      }
      const { enrichedCount, newCampaigns, mergedFillRecords } = partitionImportedCsvCampaigns(
        allCampaigns,
        parsed.campaigns,
        csvFills
      );
      if (mergedFillRecords.length !== csvFills.length) {
        saveCsvFills(mergedFillRecords);
      }
      if (newCampaigns.length) {
        saveExtras([...extraTrades, ...newCampaigns]);
      }
      if (!newCampaigns.length && !enrichedCount) {
        setImportMsg({
          ok: true,
          text: `All ${parsed.campaigns.length} closed campaigns in CSV are already loaded & pinned.`,
        });
        return;
      }
      const parts = [];
      if (enrichedCount > 0) parts.push(`pinned exact fills onto ${enrichedCount} existing campaign${enrichedCount === 1 ? "" : "s"}`);
      if (newCampaigns.length > 0) parts.push(`imported ${newCampaigns.length} new campaign${newCampaigns.length === 1 ? "" : "s"}`);
      setImportMsg({
        ok: true,
        text: `Synced CSV: ${parts.join(" and ")} (${parsed.openCount} open skipped).`,
      });
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const handleAddDraft = (e) => {
    e.preventDefault();
    const t = draft.t.trim().toUpperCase();
    const cost = Number(draft.cost);
    const proc = Number(draft.proc);
    if (!t || !Number.isFinite(cost) || cost <= 0 || !Number.isFinite(proc) || proc < 0) return;
    const next = [
      ...extraTrades,
      normalizeCampaign(
        { id: `manual-${Date.now()}`, m: draft.m, t, type: draft.type, cost, proc, source: "manual" },
        extraTrades.length,
        "manual"
      ),
    ];
    saveExtras(next);
    setDraft({ m: draft.m, t: "", type: draft.type, cost: "", proc: "" });
    setAddOpen(false);
    setImportMsg({ ok: true, text: `Logged ${t} (${fmtDollar(proc - cost)}) to local Expectancy ledger.` });
  };

  const handleDeleteExtra = (id) => {
    saveExtras(extraTrades.filter((x) => x.id !== id));
  };

  const resetSim = () => {
    setVehicle("ALL");
    setDolIdx(0);
    setPctIdx(0);
    setTwoStrike(false);
  };

  const cardStyle = {
    background: A.bgCard,
    border: `1px solid ${A.border}`,
    borderRadius: 10,
    padding: 14,
    boxShadow: A.cardSheen || undefined,
  };

  const pillBtn = (active, accent = A.green) => ({
    background: active ? (accent === A.green ? (A.glowGreen || "rgba(52,211,153,0.14)") : "rgba(56,189,248,0.14)") : "transparent",
    border: `1px solid ${active ? accent : A.border}`,
    color: active ? accent : A.textDim,
    padding: "4px 10px",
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
    fontSize: 11.5,
    fontFamily: FONT_MONO,
  };

  const hoveredA = hoverIdx != null ? curve.ptsA[hoverIdx] : null;
  const hoveredS = hoverIdx != null ? curve.ptsS[hoverIdx] : null;
  const hoveredSpy = hoverIdx != null && curve.ptsSpy ? curve.ptsSpy[hoverIdx] : null;
  const hoveredQqq = hoverIdx != null && curve.ptsQqq ? curve.ptsQqq[hoverIdx] : null;

  const maxBucketSum = Math.max(1, ...buckets.map((b) => Math.abs(b.sum)));
  const maxWinVal = topWinners.length ? topWinners[0][simOn ? "spnl" : "pnl"] : 1;
  const maxLossVal = worstLosers.length ? Math.abs(worstLosers[0][simOn ? "spnl" : "pnl"]) : 1;
  const maxMoAbs = Math.max(5000, ...monthly.map((b) => Math.abs(b.net)));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, fontFamily: FONT_SANS, color: A.text, minWidth: 0 }}>
      {/* Header + Actions */}
      <div
        style={{
          ...cardStyle,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div
              style={{
                display: "inline-flex",
                gap: 3,
                padding: 3,
                borderRadius: 8,
                border: `1px solid ${A.border}`,
                background: A.bg,
              }}
            >
              <button
                type="button"
                onClick={() => setSubTab("audit")}
                style={{
                  ...pillBtn(subTab === "audit"),
                  border: "none",
                  padding: "4px 10px",
                  fontSize: 12,
                  fontWeight: 700,
                }}
              >
                📊 Expectancy Audit
              </button>
              <button
                type="button"
                onClick={() => setSubTab("modelbook")}
                style={{
                  ...pillBtn(subTab === "modelbook", A.cyan),
                  border: "none",
                  padding: "4px 10px",
                  fontSize: 12,
                  fontWeight: 700,
                }}
              >
                📖 Model Book ({allCampaigns.length})
              </button>
              <button
                type="button"
                onClick={() => setSubTab("forensics")}
                style={{
                  ...pillBtn(subTab === "forensics", A.yellow || "#f59e0b"),
                  border: "none",
                  padding: "4px 10px",
                  fontSize: 12,
                  fontWeight: 700,
                }}
              >
                🔬 Forensics Lab
              </button>
            </div>
            <span
              style={{
                fontSize: 10.5,
                fontFamily: FONT_MONO,
                padding: "2px 7px",
                borderRadius: 999,
                border: `1px solid ${A.border}`,
                color: A.textDim,
              }}
            >
              Individual TOD · Z30-271367
            </span>
            <span
              style={{
                fontSize: 10.5,
                fontFamily: FONT_MONO,
                padding: "2px 7px",
                borderRadius: 999,
                border: `1px solid ${A.green}`,
                color: A.green,
                background: A.glowGreen || "rgba(52,211,153,0.12)",
              }}
            >
              {allCampaigns.length} Campaigns · Jan–Dec 18, 2026
            </span>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={handleCsvFile}
            style={{ display: "none" }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            style={pillBtn(false)}
            title="Import a Fidelity Accounts_History.csv export to pin fills & append new closed campaigns"
          >
            ↑ Import Fidelity CSV
          </button>
          <button
            type="button"
            onClick={() => setAddOpen((v) => !v)}
            style={pillBtn(addOpen, A.cyan)}
          >
            + Add Campaign
          </button>
          {extraTrades.length > 0 && (
            <button
              type="button"
              onClick={() => {
                saveExtras([]);
                setImportMsg({ ok: true, text: "Cleared locally imported/added campaigns (restored 253 baseline)." });
              }}
              style={{ ...pillBtn(false), color: A.red }}
              title="Remove locally added/imported campaigns"
            >
              Clear Extra ({extraTrades.length})
            </button>
          )}
          {onToggleChart && (
            <button
              type="button"
              onClick={() => onToggleChart(!chartOpen)}
              style={pillBtn(chartOpen, A.cyan)}
              title="Toggle sticky side chart panel"
            >
              {chartOpen ? "📈 Hide Chart" : "📈 Side Chart"}
            </button>
          )}
        </div>
      </div>

      {importMsg && (
        <div
          style={{
            padding: "8px 12px",
            borderRadius: 8,
            border: `1px solid ${importMsg.ok ? A.green : A.red}`,
            background: importMsg.ok ? (A.glowGreen || "rgba(52,211,153,0.1)") : "rgba(248,113,113,0.1)",
            color: importMsg.ok ? A.green : A.red,
            fontSize: 11.5,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <span>{importMsg.text}</span>
          <button
            type="button"
            onClick={() => setImportMsg(null)}
            style={{ background: "transparent", border: "none", color: "inherit", cursor: "pointer", fontSize: 12 }}
          >
            ✕
          </button>
        </div>
      )}

      {addOpen && (
        <form
          onSubmit={handleAddDraft}
          style={{
            ...cardStyle,
            display: "flex",
            flexWrap: "wrap",
            alignItems: "flex-end",
            gap: 8,
            fontSize: 11,
          }}
        >
          <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ color: A.textMuted }}>Month</span>
            <select value={draft.m} onChange={(e) => setDraft({ ...draft, m: e.target.value })} style={inputStyle}>
              {MONTHS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ color: A.textMuted }}>Campaign / Ticker</span>
            <input
              type="text"
              placeholder="e.g. SN#4"
              value={draft.t}
              onChange={(e) => setDraft({ ...draft, t: e.target.value })}
              style={{ ...inputStyle, width: 110 }}
              required
            />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ color: A.textMuted }}>Type</span>
            <select value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.target.value })} style={inputStyle}>
              <option value="L">Eq Long</option>
              <option value="S">Eq Short</option>
              <option value="O">Option</option>
            </select>
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ color: A.textMuted }}>Cost ($)</span>
            <input
              type="number"
              step="0.01"
              placeholder="25000"
              value={draft.cost}
              onChange={(e) => setDraft({ ...draft, cost: e.target.value })}
              style={{ ...inputStyle, width: 110 }}
              required
            />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ color: A.textMuted }}>Proceeds ($)</span>
            <input
              type="number"
              step="0.01"
              placeholder="27500"
              value={draft.proc}
              onChange={(e) => setDraft({ ...draft, proc: e.target.value })}
              style={{ ...inputStyle, width: 110 }}
              required
            />
          </label>
          <button type="submit" style={pillBtn(true)}>
            Save Campaign
          </button>
        </form>
      )}

      {subTab === "modelbook" ? (
        <ModelBookView
          A={A}
          campaigns={allCampaigns}
          stockMap={stockMap}
          initialCampaignId={focusBookId}
          onClearInitialCampaign={() => setFocusBookId(null)}
          onTriggerCsvImport={() => fileInputRef.current?.click()}
          onSaveManualPin={handleSaveManualPin}
          onClearManualPin={handleClearManualPin}
          onOpenSideChart={handleTickerClick}
        />
      ) : subTab === "forensics" ? (
        <ForensicsLabView
          A={A}
          campaigns={allCampaigns}
          stockMap={stockMap}
          onTicker={handleTickerClick}
          onOpenModelBook={openInModelBook}
        />
      ) : (
      <>
      {/* Interactive Filter & What-If Simulator Bar */}
      <div style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
            {[
              ["ALL", "All Vehicles"],
              ["L", "Equities Long"],
              ["S", "Equities Short"],
              ["O", "Options"],
              ["Dec", "Dec Only"],
            ].map(([k, lbl]) => (
              <button key={k} type="button" onClick={() => setVehicle(k)} style={pillBtn(vehicle === k)}>
                {lbl}
              </button>
            ))}
          </div>
          {(simOn || vehicle !== "ALL") && (
            <button type="button" onClick={resetSim} style={pillBtn(false)}>
              Reset Filters &amp; Sim
            </button>
          )}
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
            gap: 12,
            paddingTop: 10,
            borderTop: `1px solid ${A.border}`,
            fontSize: 11.5,
          }}
        >
          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ display: "flex", justifyContent: "space-between", color: A.textMuted }}>
              <span>What-If Hard $ Loss Cap</span>
              <strong style={{ fontFamily: FONT_MONO, color: dolCap ? A.green : A.text }}>
                {dolCap ? `-$${dolCap.toLocaleString()}` : "Off"}
              </strong>
            </span>
            <input
              type="range"
              min={0}
              max={DOL_CAP_STEPS.length - 1}
              step={1}
              value={dolIdx}
              onChange={(e) => setDolIdx(Number(e.target.value))}
              style={{ accentColor: A.green, width: "100%" }}
            />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ display: "flex", justifyContent: "space-between", color: A.textMuted }}>
              <span>What-If Hard % Stop (Eq)</span>
              <strong style={{ fontFamily: FONT_MONO, color: pctCap ? A.green : A.text }}>
                {pctCap ? `-${pctCap}%` : "Off"}
              </strong>
            </span>
            <input
              type="range"
              min={0}
              max={PCT_CAP_STEPS.length - 1}
              step={1}
              value={pctIdx}
              onChange={(e) => setPctIdx(Number(e.target.value))}
              style={{ accentColor: A.green, width: "100%" }}
            />
          </label>

          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={twoStrike}
              onChange={(e) => setTwoStrike(e.target.checked)}
              style={{ accentColor: A.green, width: 15, height: 15 }}
            />
            <span>
              <strong>2-Strike Cooldown</strong>{" "}
              <span style={{ color: A.textMuted }}>(skip 3rd+ 0-win re-entry)</span>
            </span>
          </label>
        </div>
      </div>

      {/* 7 Reactive KPI Cards (Performance + Expectancy) */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
          gap: 10,
        }}
      >
        {[
          {
            label: "Performance (Realized)",
            val: fmtPct(curReturnPct),
            color: curReturnPct >= 0 ? A.green : A.red,
            sub: alphaSpy != null && alphaQqq != null
              ? `vs SPY ${fmtPct(alphaSpy)} · QQQ ${fmtPct(alphaQqq)}`
              : simOn
                ? `Act ${fmtPct(actReturnPct)} on ${fmtDollar(baseCapital, false)}`
                : `on ${fmtDollar(baseCapital, false)} base`,
          },
          {
            label: "Net Realized P&L",
            val: fmtDollar(curStats.net),
            color: curStats.net >= 0 ? A.green : A.red,
            sub: simOn
              ? `Act ${fmtDollar(actStats.net)} (${fmtDollar(simStats.net - actStats.net)})`
              : `Max DD ${fmtDollar(maxDd.dollars)} (${fmtPct(maxDd.pct)})`,
          },
          {
            label: "Win / Loss Rate",
            val: `${curStats.winRate.toFixed(1)}%`,
            color: A.text,
            sub: `${curStats.wins}W · ${curStats.losses}L (${curStats.lossRate.toFixed(1)}% L)`,
          },
          {
            label: "Average Win",
            val: `${fmtDollar(curStats.avgWin)} (+${curStats.avgWinPct.toFixed(1)}%)`,
            color: A.green,
            sub: `Median ${fmtDollar(curStats.medWin)}`,
          },
          {
            label: "Average Loss",
            val: `-${fmtDollar(curStats.avgLoss, false)} (${curStats.avgLossPct.toFixed(1)}%)`,
            color: A.red,
            sub: `Median -${fmtDollar(curStats.medLoss, false)}`,
          },
          {
            label: "Payoff Ratio",
            val: `${curStats.payoff.toFixed(2)}x`,
            color: curStats.payoff >= 2 ? A.green : A.yellow,
            sub: `Profit Factor ${curStats.profitFactor.toFixed(2)}`,
          },
          {
            label: "Expectancy / Trade",
            val: fmtDollar(curStats.expectancy),
            color: curStats.expectancy >= 0 ? A.green : A.red,
            sub: `${curStats.expectancyR >= 0 ? "+" : ""}${curStats.expectancyR.toFixed(2)}R per trade`,
          },
        ].map((k) => (
          <div key={k.label} style={{ ...cardStyle, padding: "11px 13px" }}>
            <div style={{ fontSize: 11, color: A.textMuted }}>{k.label}</div>
            <div style={{ fontSize: 16, fontWeight: 700, fontFamily: FONT_MONO, color: k.color, marginTop: 3 }}>
              {k.val}
            </div>
            <div style={{ fontSize: 10.5, fontFamily: FONT_MONO, color: A.textMuted, marginTop: 2 }}>
              {k.sub}
            </div>
          </div>
        ))}
      </div>

      {/* Interactive Performance & Cumulative Equity Curve with SPY / QQQ Overlay */}
      <div style={cardStyle}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>
              {chartMode === "pct" ? "Cumulative Performance (%)" : "Cumulative Realized P&L ($)"}
            </span>
            <div style={{ display: "inline-flex", gap: 3, padding: 2, borderRadius: 6, border: `1px solid ${A.border}`, background: A.bg }}>
              <button
                type="button"
                onClick={() => setChartMode("pct")}
                style={{ ...pillBtn(chartMode === "pct"), padding: "2px 8px", border: "none" }}
              >
                % Perf
              </button>
              <button
                type="button"
                onClick={() => setChartMode("usd")}
                style={{ ...pillBtn(chartMode === "usd"), padding: "2px 8px", border: "none" }}
              >
                $ P&amp;L
              </button>
            </div>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11, color: A.textMuted }}>
              <span>Base $</span>
              <input
                type="number"
                step="1000"
                min="1000"
                value={Math.round(baseCapital)}
                onChange={(e) => handleBaseCapitalChange(e.target.value)}
                style={{ ...inputStyle, width: 88, padding: "2px 6px", fontSize: 11 }}
                title="Starting account equity used to compute % performance and scaled SPY/QQQ overlay"
              />
            </label>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 11 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5, color: A.textDim, fontFamily: FONT_MONO }}>
              <span style={{ width: 12, height: 2, background: A.blue, display: "inline-block" }} />
              Acct {fmtPct(actReturnPct)}
            </span>
            {simOn && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, color: A.green, fontFamily: FONT_MONO }}>
                <span style={{ width: 12, height: 0, borderTop: `2px dashed ${A.green}`, display: "inline-block" }} />
                Sim {fmtPct(curReturnPct)}
              </span>
            )}
            <button
              type="button"
              onClick={() => setShowSpy((v) => !v)}
              style={{
                ...pillBtn(showSpy, A.yellow),
                padding: "2px 8px",
                fontFamily: FONT_MONO,
                background: showSpy ? "rgba(251,191,36,0.14)" : "transparent",
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
              }}
              title="Toggle SPY benchmark overlay"
            >
              <span style={{ width: 8, height: 2, background: A.yellow, display: "inline-block" }} />
              SPY{spyBench ? ` ${fmtPct(spyBench.ytdPct)}` : ""}
            </button>
            <button
              type="button"
              onClick={() => setShowQqq((v) => !v)}
              style={{
                ...pillBtn(showQqq, A.cyan),
                padding: "2px 8px",
                fontFamily: FONT_MONO,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
              }}
              title="Toggle QQQ benchmark overlay"
            >
              <span style={{ width: 8, height: 2, background: A.cyan, display: "inline-block" }} />
              QQQ{qqqBench ? ` ${fmtPct(qqqBench.ytdPct)}` : ""}
            </button>
          </div>
        </div>

        <div style={{ position: "relative", width: "100%", overflowX: "auto" }}>
          <svg
            ref={svgRef}
            viewBox={`0 0 ${curve.W} ${curve.H}`}
            style={{ width: "100%", minWidth: 520, height: "auto", display: "block", userSelect: "none" }}
          >
            {curve.yTicks.map((t, i) => (
              <g key={i}>
                <line
                  x1={curve.padL}
                  y1={t.y}
                  x2={curve.W - curve.padR}
                  y2={t.y}
                  stroke={A.border}
                  strokeWidth="1"
                />
                <text
                  x={curve.padL - 8}
                  y={t.y + 4}
                  textAnchor="end"
                  fill={A.textMuted}
                  fontSize="11.5"
                  fontFamily={FONT_MONO}
                >
                  {t.label}
                </text>
              </g>
            ))}

            <line
              x1={curve.padL}
              y1={curve.y0}
              x2={curve.W - curve.padR}
              y2={curve.y0}
              stroke={A.textMuted}
              strokeWidth="1"
              strokeDasharray="3,3"
              opacity="0.7"
            />

            {curve.mStarts.map((ms, i) => {
              const x = curve.sx(ms.i);
              return (
                <g key={ms.m + i}>
                  {i > 0 && (
                    <line x1={x} y1={curve.padT} x2={x} y2={curve.H - curve.padB} stroke={A.border} strokeWidth="1" opacity="0.5" />
                  )}
                  <text x={x + 3} y={curve.H - 7} fill={A.textMuted} fontSize="11.5" fontFamily={FONT_SANS}>
                    {ms.m}
                  </text>
                </g>
              );
            })}

            <path d={curve.areaA} fill={A.blue} opacity="0.12" />
            {curve.pathSpy && (
              <path d={curve.pathSpy} fill="none" stroke={A.yellow} strokeWidth="1.8" opacity="0.9" strokeLinejoin="round" />
            )}
            {curve.pathQqq && (
              <path d={curve.pathQqq} fill="none" stroke={A.cyan} strokeWidth="1.8" opacity="0.9" strokeLinejoin="round" />
            )}
            <path d={curve.pathA} fill="none" stroke={A.blue} strokeWidth="2.4" strokeLinejoin="round" />

            {simOn && (
              <path
                d={curve.pathS}
                fill="none"
                stroke={A.green}
                strokeWidth="2.3"
                strokeDasharray="6,4"
                strokeLinejoin="round"
              />
            )}

            {hoveredA && (
              <>
                <line
                  x1={curve.sx(hoveredA.x)}
                  y1={curve.padT}
                  x2={curve.sx(hoveredA.x)}
                  y2={curve.H - curve.padB}
                  stroke={A.text}
                  strokeWidth="1"
                  opacity="0.4"
                />
                {hoveredSpy && (
                  <circle cx={curve.sx(hoveredSpy.x)} cy={curve.sy(hoveredSpy.v)} r="3.8" fill={A.yellow} />
                )}
                {hoveredQqq && (
                  <circle cx={curve.sx(hoveredQqq.x)} cy={curve.sy(hoveredQqq.v)} r="3.8" fill={A.cyan} />
                )}
                <circle cx={curve.sx(hoveredA.x)} cy={curve.sy(hoveredA.v)} r="4.5" fill={A.blue} />
                {simOn && hoveredS && (
                  <circle cx={curve.sx(hoveredS.x)} cy={curve.sy(hoveredS.v)} r="4.5" fill={A.green} />
                )}
              </>
            )}

            <rect
              x={curve.padL}
              y={curve.padT}
              width={curve.W - curve.padL - curve.padR}
              height={curve.H - curve.padT - curve.padB}
              fill="transparent"
              style={{ cursor: "crosshair" }}
              onMouseMove={handleCurveMove}
              onMouseLeave={() => setHoverIdx(null)}
              onClick={() => hoveredA?.d && handleTickerClick(hoveredA.d.t)}
            />
          </svg>

          {hoveredA?.d && (
            <div
              style={{
                position: "absolute",
                top: 8,
                left: 70,
                pointerEvents: "none",
                padding: "5px 10px",
                borderRadius: 6,
                background: A.bg,
                border: `1px solid ${A.borderLight || A.border}`,
                fontSize: 11.5,
                fontFamily: FONT_MONO,
                boxShadow: A.shadow,
              }}
            >
              #{hoveredA.x} · {hoveredA.d.m} <strong>{hoveredA.d.t}</strong>{" "}
              <span style={{ color: hoveredA.d.pnl >= 0 ? A.green : A.red }}>
                {fmtDollar(hoveredA.d.pnl)}
              </span>{" "}
              · Acct: <strong>{fmtPct(hoveredA.pct)}</strong> ({fmtDollar(hoveredA.usd)})
              {simOn && hoveredS && (
                <>
                  {" · "}
                  <span style={{ color: A.green }}>
                    Sim: {fmtPct(hoveredS.pct)}{hoveredA.d.skipped ? " (skip)" : ""}
                  </span>
                </>
              )}
              {hoveredSpy && (
                <>
                  {" · "}
                  <span style={{ color: A.yellow }}>SPY: {fmtPct(hoveredSpy.pct)}</span>
                </>
              )}
              {hoveredQqq && (
                <>
                  {" · "}
                  <span style={{ color: A.cyan }}>QQQ: {fmtPct(hoveredQqq.pct)}</span>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Monthly P&L Bars + Edge Diagnostics */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 12 }}>
        <div style={{ ...cardStyle, gridColumn: "span 1" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>Monthly P&amp;L &amp; Selectivity (Jan–Dec)</span>
            <span style={{ fontSize: 10.5, color: A.textMuted }}>Bottom: N · Win%</span>
          </div>
          <div style={{ width: "100%", overflowX: "auto" }}>
            <svg viewBox="0 0 660 230" style={{ width: "100%", minWidth: 460, height: "auto", display: "block" }}>
              {(() => {
                const padL = 12;
                const padR = 12;
                const padT = 24;
                const padB = 42;
                const H = 230;
                const W = 660;
                const y0 = padT + (H - padT - padB) * 0.62;
                const sUp = (y0 - padT) / maxMoAbs;
                const sDn = (H - padB - y0) / maxMoAbs;
                const bw = (W - padL - padR) / 12;
                return (
                  <>
                    <line x1={padL} y1={y0} x2={W - padR} y2={y0} stroke={A.borderLight || A.border} strokeWidth="1" />
                    {monthly.map((b, i) => {
                      const x = padL + i * bw + 7;
                      const w = bw - 14;
                      const pos = b.net >= 0;
                      const bh = b.n ? Math.max(2, Math.abs(b.net) * (pos ? sUp : sDn)) : 0;
                      const y = pos ? y0 - bh : y0;
                      const col = pos ? A.green : A.red;
                      const lbl =
                        (b.net >= 0 ? "+" : "-") +
                        "$" +
                        (Math.abs(b.net) >= 1000 ? (Math.abs(b.net) / 1000).toFixed(1) + "k" : Math.round(Math.abs(b.net)));
                      return (
                        <g key={b.m}>
                          <rect x={x} y={y} width={w} height={bh} rx="3" fill={col} opacity="0.85" />
                          {b.n > 0 && (
                            <text
                              x={x + w / 2}
                              y={pos ? y - 5 : y + bh + 12}
                              textAnchor="middle"
                              fill={col}
                              fontSize="11"
                              fontFamily={FONT_MONO}
                            >
                              {lbl}
                            </text>
                          )}
                          <text x={x + w / 2} y={H - 20} textAnchor="middle" fill={A.text} fontSize="11.5" fontWeight="600">
                            {b.m}
                          </text>
                          <text x={x + w / 2} y={H - 6} textAnchor="middle" fill={A.textMuted} fontSize="10.5" fontFamily={FONT_MONO}>
                            {b.n}·{b.winRate}%
                          </text>
                        </g>
                      );
                    })}
                  </>
                );
              })()}
            </svg>
          </div>
        </div>

        <div style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 10, fontSize: 11.5 }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>Edge Diagnostics</span>

          <div style={{ padding: 10, borderRadius: 8, border: `1px solid ${A.border}`, background: A.bg }}>
            <div style={{ color: A.textMuted, fontSize: 11, marginBottom: 5 }}>Selectivity Edge (Monthly Activity)</div>
            <div style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT_MONO, marginBottom: 3 }}>
              <span>Selective (&lt;20/mo, N={diag.selective.n})</span>
              <strong style={{ color: A.green }}>
                {diag.selective.n ? fmtDollar(diag.selective.exp) : "—"}/tr ({diag.selective.winRate.toFixed(0)}% W)
              </strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT_MONO }}>
              <span>High-Vol (≥20/mo, N={diag.highVol.n})</span>
              <span>
                {diag.highVol.n ? fmtDollar(diag.highVol.exp) : "—"}/tr ({diag.highVol.winRate.toFixed(0)}% W)
              </span>
            </div>
          </div>

          <div style={{ padding: 10, borderRadius: 8, border: `1px solid ${A.border}`, background: A.bg }}>
            <div style={{ color: A.textMuted, fontSize: 11, marginBottom: 5 }}>Progressive Exposure Sizing (Eq Long)</div>
            <div style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT_MONO, marginBottom: 3 }}>
              <span>Avg Winner Capital</span>
              <strong style={{ color: A.green }}>{fmtDollar(diag.avgWinCapital, false)}</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT_MONO }}>
              <span>Avg Loser Capital</span>
              <span>{fmtDollar(diag.avgLossCapital, false)}</span>
            </div>
          </div>

          <div style={{ padding: 10, borderRadius: 8, border: `1px solid ${A.border}`, background: A.bg }}>
            <div style={{ color: A.textMuted, fontSize: 11, marginBottom: 5 }}>0-Win Repeat Ticker Leaks (3+ tries)</div>
            {diag.leaks.length === 0 ? (
              <div style={{ color: A.textMuted }}>None in selected slice</div>
            ) : (
              diag.leaks.map((lk) => (
                <div
                  key={lk.ticker}
                  style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT_MONO, marginBottom: 2 }}
                >
                  <button
                    type="button"
                    onClick={() => handleTickerClick(lk.ticker)}
                    style={{ background: "transparent", border: "none", padding: 0, color: A.text, cursor: "pointer", fontFamily: FONT_MONO, fontSize: 11.5 }}
                  >
                    {lk.ticker} ({lk.n}x · 0W)
                  </button>
                  <strong style={{ color: A.red }}>{fmtDollar(lk.net)}</strong>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Distribution Buckets + Top 8 Winners + Worst 8 Losers */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12, fontSize: 11.5 }}>
        <div style={cardStyle}>
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>P&amp;L Size Distribution</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            {buckets.map((b) => {
              const wPct = b.n ? Math.max(2, (Math.abs(b.sum) / maxBucketSum) * 100) : 0;
              const col = b.pos ? A.green : A.red;
              return (
                <div key={b.label}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT_MONO, marginBottom: 2 }}>
                    <span>
                      {b.label} <span style={{ color: A.textMuted }}>({b.n})</span>
                    </span>
                    <span style={{ color: col }}>{fmtDollar(b.sum)}</span>
                  </div>
                  <div style={{ height: 6, borderRadius: 4, background: A.bg, overflow: "hidden" }}>
                    <div style={{ width: `${wPct}%`, height: "100%", background: col, borderRadius: 4 }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div style={cardStyle}>
          <div style={{ fontSize: 13, fontWeight: 700, color: A.green, marginBottom: 10 }}>Top 8 Winners</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            {topWinners.map((d) => {
              const v = simOn ? d.spnl : d.pnl;
              const pct = d.cost > 0 ? (v / d.cost) * 100 : 0;
              return (
                <div key={d.id}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT_MONO, marginBottom: 2 }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                      <button
                        type="button"
                        onClick={() => openInModelBook(d.id)}
                        title={`Review ${d.t} entry/exit chart in Model Book`}
                        style={{ background: "transparent", border: "none", padding: 0, color: A.text, cursor: "pointer", fontFamily: FONT_MONO, fontSize: 11.5 }}
                      >
                        <strong>{d.t}</strong> <span style={{ color: A.textMuted }}>{d.m}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openInModelBook(d.id)}
                        title="Open in Model Book"
                        style={{ background: "transparent", border: "none", padding: 0, color: A.cyan, cursor: "pointer", fontSize: 11 }}
                      >
                        📖
                      </button>
                    </span>
                    <span style={{ color: A.green }}>
                      {fmtDollar(v)} (+{pct.toFixed(1)}%)
                    </span>
                  </div>
                  <div style={{ height: 5, borderRadius: 4, background: A.bg }}>
                    <div style={{ width: `${(v / maxWinVal) * 100}%`, height: "100%", background: A.green, borderRadius: 4 }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div style={cardStyle}>
          <div style={{ fontSize: 13, fontWeight: 700, color: A.red, marginBottom: 10 }}>Worst 8 Losers</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            {worstLosers.map((d) => {
              const v = simOn ? d.spnl : d.pnl;
              const pct = d.cost > 0 ? (v / d.cost) * 100 : 0;
              return (
                <div key={d.id}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT_MONO, marginBottom: 2 }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                      <button
                        type="button"
                        onClick={() => openInModelBook(d.id)}
                        title={`Review ${d.t} entry/exit chart in Model Book`}
                        style={{ background: "transparent", border: "none", padding: 0, color: A.text, cursor: "pointer", fontFamily: FONT_MONO, fontSize: 11.5 }}
                      >
                        <strong>{d.t}</strong> <span style={{ color: A.textMuted }}>{d.m}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openInModelBook(d.id)}
                        title="Open in Model Book"
                        style={{ background: "transparent", border: "none", padding: 0, color: A.cyan, cursor: "pointer", fontSize: 11 }}
                      >
                        📖
                      </button>
                    </span>
                    <span style={{ color: A.red }}>
                      {fmtDollar(v)} ({pct.toFixed(1)}%)
                    </span>
                  </div>
                  <div style={{ height: 5, borderRadius: 4, background: A.bg }}>
                    <div style={{ width: `${(Math.abs(v) / maxLossVal) * 100}%`, height: "100%", background: A.red, borderRadius: 4 }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Sector Strike-Zone vs. Bleed Scorecard */}
      {sectorScorecard.length > 0 && (
        <div style={cardStyle}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>
              Sector Strike Zone vs. Bleed Guardrail Scorecard
            </span>
            <span style={{ fontSize: 10.5, color: A.textMuted, fontFamily: FONT_MONO }}>
              Active on Chart Header, TRADE Calculator &amp; Focus Cockpit
            </span>
          </div>
          <div style={{ width: "100%", overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: FONT_MONO, fontSize: 11.5 }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${A.border}`, color: A.textMuted, textAlign: "left" }}>
                  <th style={{ padding: "5px 8px" }}>Sector</th>
                  <th style={{ padding: "5px 8px" }}>Zone</th>
                  <th style={{ padding: "5px 8px", textAlign: "right" }}>Trades</th>
                  <th style={{ padding: "5px 8px", textAlign: "right" }}>Win %</th>
                  <th style={{ padding: "5px 8px", textAlign: "right" }}>PF</th>
                  <th style={{ padding: "5px 8px", textAlign: "right" }}>Exp / Trade</th>
                  <th style={{ padding: "5px 8px", textAlign: "right" }}>Net P&amp;L</th>
                </tr>
              </thead>
              <tbody>
                {sectorScorecard.map((s) => {
                  const zClr =
                    s.tier === "strike" ? A.green : s.tier === "bleed" ? A.red : s.tier === "dead" ? A.yellow : A.textMuted;
                  const zLbl =
                    s.tier === "strike" ? "🎯 A+ STRIKE" : s.tier === "bleed" ? "🚫 BLEED" : s.tier === "dead" ? "⚠️ HC CHURN" : "• NEUTRAL";
                  return (
                    <tr key={s.sector} style={{ borderBottom: `1px solid ${A.border}` }}>
                      <td style={{ padding: "5px 8px", fontWeight: 600 }}>{s.sector}</td>
                      <td style={{ padding: "5px 8px", color: zClr, fontWeight: 700 }}>{zLbl}</td>
                      <td style={{ padding: "5px 8px", textAlign: "right" }}>{s.n}</td>
                      <td style={{ padding: "5px 8px", textAlign: "right" }}>{s.winRate.toFixed(0)}%</td>
                      <td style={{ padding: "5px 8px", textAlign: "right", color: s.profitFactor >= 1.3 ? A.green : s.profitFactor < 0.85 ? A.red : A.text }}>
                        {s.profitFactor.toFixed(2)}
                      </td>
                      <td style={{ padding: "5px 8px", textAlign: "right", color: s.expectancy >= 0 ? A.green : A.red }}>
                        {fmtDollar(s.expectancy)}
                      </td>
                      <td style={{ padding: "5px 8px", textAlign: "right", fontWeight: 700, color: s.net >= 0 ? A.green : A.red }}>
                        {fmtDollar(s.net)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Fill-Level Execution Forensics (Hold Time, Pyramiding, Exits, DOW & Re-entry Cooldown) */}
      {forensics.totalFull > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(330px, 1fr))", gap: 12, fontSize: 11.5 }}>
          <div style={cardStyle}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 700 }}>⏱ Hold Duration Edge</span>
              <span style={{ fontSize: 10.5, color: A.textMuted, fontFamily: FONT_MONO }}>
                {forensics.totalFull} campaigns w/ exact fill dates
              </span>
            </div>
            <div style={{ width: "100%", overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: FONT_MONO, fontSize: 11 }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${A.border}`, color: A.textMuted, textAlign: "left" }}>
                    <th style={{ padding: "4px 6px" }}>Hold</th>
                    <th style={{ padding: "4px 6px", textAlign: "right" }}>n</th>
                    <th style={{ padding: "4px 6px", textAlign: "right" }}>WR%</th>
                    <th style={{ padding: "4px 6px", textAlign: "right" }}>PF</th>
                    <th style={{ padding: "4px 6px", textAlign: "right" }}>Exp/tr</th>
                    <th style={{ padding: "4px 6px", textAlign: "right" }}>Net P&amp;L</th>
                  </tr>
                </thead>
                <tbody>
                  {forensics.holdBuckets.map((h) => (
                    <tr key={h.key} style={{ borderBottom: `1px solid ${A.border}` }}>
                      <td style={{ padding: "4px 6px", fontWeight: 600 }}>{h.label}</td>
                      <td style={{ padding: "4px 6px", textAlign: "right" }}>{h.n}</td>
                      <td style={{ padding: "4px 6px", textAlign: "right", color: h.winRate >= 50 ? A.green : h.winRate <= 15 && h.n >= 5 ? A.red : A.text }}>
                        {h.n ? `${h.winRate.toFixed(0)}%` : "—"}
                      </td>
                      <td style={{ padding: "4px 6px", textAlign: "right", color: h.pf >= 2 ? A.green : h.pf < 0.7 && h.n > 0 ? A.red : A.text }}>
                        {h.n ? (h.pf >= 90 ? "∞" : h.pf.toFixed(2)) : "—"}
                      </td>
                      <td style={{ padding: "4px 6px", textAlign: "right", color: h.exp >= 0 ? A.green : A.red }}>
                        {h.n ? fmtDollar(h.exp) : "—"}
                      </td>
                      <td style={{ padding: "4px 6px", textAlign: "right", fontWeight: 700, color: h.net >= 0 ? A.green : A.red }}>
                        {h.n ? fmtDollar(h.net) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ marginTop: 8, padding: "6px 8px", borderRadius: 6, background: A.bg, border: `1px solid ${A.border}`, fontSize: 10.5, color: A.textDim }}>
              <strong style={{ color: A.yellow }}>Re-Entry Cooldown (Eq):</strong>{" "}
              ≤7d after loss: <strong style={{ color: forensics.reentry.fastAfterLoss.net >= 0 ? A.green : A.red }}>{forensics.reentry.fastAfterLoss.wins}/{forensics.reentry.fastAfterLoss.n}W ({fmtDollar(forensics.reentry.fastAfterLoss.net)})</strong>
              {" · "}&gt;7d cool-off: <strong style={{ color: forensics.reentry.coolAfterLoss.net >= 0 ? A.green : A.red }}>{forensics.reentry.coolAfterLoss.wins}/{forensics.reentry.coolAfterLoss.n}W ({fmtDollar(forensics.reentry.coolAfterLoss.net)})</strong>
              {" · "}After win: <strong style={{ color: forensics.reentry.afterWin.net >= 0 ? A.green : A.red }}>{forensics.reentry.afterWin.wins}/{forensics.reentry.afterWin.n}W ({fmtDollar(forensics.reentry.afterWin.net)})</strong>
            </div>
          </div>

          <div style={cardStyle}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 700 }}>📐 Scaling, Exits &amp; Entry Day</span>
              <span style={{ fontSize: 10.5, color: A.textMuted, fontFamily: FONT_MONO }}>
                {forensics.totalEqFull} Eq campaigns
              </span>
            </div>
            <div style={{ width: "100%", overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: FONT_MONO, fontSize: 11 }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${A.border}`, color: A.textMuted, textAlign: "left" }}>
                    <th style={{ padding: "4px 6px" }}>Execution Style</th>
                    <th style={{ padding: "4px 6px", textAlign: "right" }}>n</th>
                    <th style={{ padding: "4px 6px", textAlign: "right" }}>WR%</th>
                    <th style={{ padding: "4px 6px", textAlign: "right" }}>PF</th>
                    <th style={{ padding: "4px 6px", textAlign: "right" }}>Net P&amp;L</th>
                  </tr>
                </thead>
                <tbody>
                  {[...forensics.scaling, ...forensics.exitStyles].map((row) => (
                    <tr key={row.key} style={{ borderBottom: `1px solid ${A.border}` }}>
                      <td style={{ padding: "4px 6px", fontWeight: 600 }}>{row.label}</td>
                      <td style={{ padding: "4px 6px", textAlign: "right" }}>{row.n}</td>
                      <td style={{ padding: "4px 6px", textAlign: "right", color: row.winRate >= 50 ? A.green : row.winRate <= 25 && row.n >= 5 ? A.red : A.text }}>
                        {row.n ? `${row.winRate.toFixed(0)}%` : "—"}
                      </td>
                      <td style={{ padding: "4px 6px", textAlign: "right", color: row.pf >= 1.8 ? A.green : row.pf < 0.8 && row.n > 0 ? A.red : A.text }}>
                        {row.n ? (row.pf >= 90 ? "∞" : row.pf.toFixed(2)) : "—"}
                      </td>
                      <td style={{ padding: "4px 6px", textAlign: "right", fontWeight: 700, color: row.net >= 0 ? A.green : A.red }}>
                        {row.n ? fmtDollar(row.net) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 5, marginTop: 8 }}>
              {forensics.dayOfWeek.map((d) => (
                <div
                  key={d.day}
                  style={{
                    padding: "5px 4px",
                    borderRadius: 6,
                    border: `1px solid ${d.net >= 0 ? `${A.green}44` : `${A.red}44`}`,
                    background: A.bg,
                    textAlign: "center",
                    fontFamily: FONT_MONO,
                  }}
                >
                  <div style={{ fontSize: 10, color: A.textMuted }}>{d.day} ({d.n})</div>
                  <div style={{ fontSize: 11, fontWeight: 700, color: d.net >= 0 ? A.green : A.red }}>
                    {d.n ? fmtDollar(d.net) : "—"}
                  </div>
                  <div style={{ fontSize: 9.5, color: A.textMuted }}>
                    {d.n ? `${d.pf >= 90 ? "∞" : d.pf.toFixed(2)} PF` : ""}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 2026 Point-in-Time Entry DNA & Sub-Theme Forensics */}
      <div style={cardStyle}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>
            🧬 2026 Point-in-Time Winner DNA &amp; Sub-Theme Edge (212 Eq Long Entries)
          </span>
          <span
            style={{
              fontSize: 10.5,
              fontFamily: FONT_MONO,
              padding: "2px 8px",
              borderRadius: 999,
              border: "1px solid rgba(245,158,11,0.55)",
              background: "rgba(245,158,11,0.12)",
              color: "#f59e0b",
              fontWeight: 700,
            }}
          >
            Live Screener: Scanner → 🧬 My 2026 DNA
          </span>
        </div>
        <div style={{ width: "100%", overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: FONT_MONO, fontSize: 11 }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${A.border}`, color: A.textMuted, textAlign: "left" }}>
                <th style={{ padding: "5px 8px" }}>Entry-Day OHLC Factor</th>
                <th style={{ padding: "5px 8px", textAlign: "right" }}>Trades</th>
                <th style={{ padding: "5px 8px", textAlign: "right" }}>Win %</th>
                <th style={{ padding: "5px 8px", textAlign: "right" }}>PF</th>
                <th style={{ padding: "5px 8px", textAlign: "right" }}>Net P&amp;L</th>
                <th style={{ padding: "5px 8px" }}>Empirical Finding</th>
              </tr>
            </thead>
            <tbody>
              {ENTRY_DNA_BENCHMARKS.map((b) => {
                const clr = b.tone === "elite" ? "#f59e0b" : b.tone === "win" ? A.green : A.red;
                return (
                  <tr
                    key={b.factor}
                    style={{
                      borderBottom: `1px solid ${A.border}`,
                      background: b.tone === "elite" ? "rgba(245,158,11,0.08)" : "transparent",
                    }}
                  >
                    <td style={{ padding: "5px 8px", fontWeight: 700, color: b.tone === "elite" ? "#f59e0b" : A.text }}>
                      {b.factor}
                    </td>
                    <td style={{ padding: "5px 8px", textAlign: "right" }}>{b.n}</td>
                    <td style={{ padding: "5px 8px", textAlign: "right" }}>{b.wr.toFixed(1)}%</td>
                    <td style={{ padding: "5px 8px", textAlign: "right", fontWeight: 700, color: clr }}>
                      {b.pf.toFixed(2)}
                    </td>
                    <td style={{ padding: "5px 8px", textAlign: "right", fontWeight: 700, color: clr }}>
                      {fmtDollar(b.net)}
                    </td>
                    <td style={{ padding: "5px 8px", fontFamily: FONT_SANS, fontSize: 11, color: A.textDim }}>
                      {b.note}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 8, marginTop: 10, fontSize: 11 }}>
          <div style={{ padding: "7px 10px", borderRadius: 7, border: `1px solid ${A.green}44`, background: A.bg }}>
            <div style={{ fontWeight: 700, color: A.green, marginBottom: 3 }}>✅ Top Winning Sub-Themes (2026)</div>
            <div style={{ color: A.textDim, lineHeight: 1.45 }}>
              Memory / Storage (<strong style={{ color: A.green }}>6.06 PF</strong>), HBM Supply Chain (<strong style={{ color: A.green }}>4.60 PF</strong>), Custom Silicon (<strong style={{ color: A.green }}>4.24 PF</strong>), AI Compute (<strong style={{ color: A.green }}>3.05 PF</strong>), AI Connectivity (<strong style={{ color: A.green }}>2.87 PF</strong>), Neoclouds (<strong style={{ color: A.green }}>5.57 PF</strong>), Cyber (<strong style={{ color: A.green }}>2.50 PF</strong>), Consumer Home &amp; Restaurants (<strong style={{ color: A.green }}>6.2–16.9 PF</strong>).
            </div>
          </div>
          <div style={{ padding: "7px 10px", borderRadius: 7, border: `1px solid ${A.red}44`, background: A.bg }}>
            <div style={{ fontWeight: 700, color: A.red, marginBottom: 3 }}>⚠️ Historical 2026 Trap Sub-Themes (Reference — Not Excluded)</div>
            <div style={{ color: A.textDim, lineHeight: 1.45 }}>
              Photonics / Optical (<strong style={{ color: A.red }}>0.05 PF, -$15.1K</strong>), GLP-1 / Obesity (<strong style={{ color: A.red }}>0% WR, -$12.4K</strong>), Power Grid (<strong style={{ color: A.red }}>-$10.9K</strong>), DTC E-Comm (<strong style={{ color: A.red }}>0.01 PF</strong>), Semi Equipment &amp; Test/Pkg (<strong style={{ color: A.red }}>0% WR</strong>), Hydrogen, Robotics &amp; Quantum (<strong style={{ color: A.red }}>0.06 PF</strong>).
            </div>
          </div>
        </div>
      </div>

      {/* Searchable, Sortable Closed Campaign Ledger */}
      <div style={cardStyle}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10 }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>
            Closed Campaign Ledger ({ledgerRows.length})
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            <input
              type="text"
              placeholder="Search ticker…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ ...inputStyle, width: 130 }}
            />
            <select value={monthFilter} onChange={(e) => setMonthFilter(e.target.value)} style={inputStyle}>
              <option value="ALL">All Months</option>
              {MONTHS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            <select value={resultFilter} onChange={(e) => setResultFilter(e.target.value)} style={inputStyle}>
              <option value="ALL">Wins &amp; Losses</option>
              <option value="W">Winners Only</option>
              <option value="L">Losers Only</option>
            </select>
            <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} style={inputStyle}>
              <option value="chrono">Chronological</option>
              <option value="pnl_desc">Best P&amp;L First</option>
              <option value="pnl_asc">Worst P&amp;L First</option>
              <option value="pct_desc">Best % First</option>
              <option value="size_desc">Largest Capital</option>
            </select>
          </div>
        </div>

        <div style={{ width: "100%", overflowX: "auto", maxHeight: 420, overflowY: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: FONT_MONO, fontSize: 11.5 }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${A.border}`, color: A.textMuted, textAlign: "left" }}>
                <th style={{ padding: "6px 8px" }}>#</th>
                <th style={{ padding: "6px 8px" }}>Dates</th>
                <th style={{ padding: "6px 8px" }}>Campaign</th>
                <th style={{ padding: "6px 8px" }}>Type</th>
                <th style={{ padding: "6px 8px", textAlign: "right" }}>Capital</th>
                <th style={{ padding: "6px 8px", textAlign: "right" }}>Actual P&amp;L</th>
                <th style={{ padding: "6px 8px", textAlign: "right" }}>Return %</th>
                {simOn && <th style={{ padding: "6px 8px", textAlign: "right" }}>Sim P&amp;L</th>}
                <th style={{ padding: "6px 6px", textAlign: "right" }}>Study</th>
              </tr>
            </thead>
            <tbody>
              {ledgerRows.map((d) => {
                const clr = d.pnl >= 0 ? A.green : A.red;
                const sClr = d.skipped ? A.textMuted : d.spnl >= 0 ? A.green : A.red;
                const dateCol = d.entryDate && d.exitDate
                  ? `${d.entryDate.slice(5)}→${d.exitDate.slice(5)}`
                  : d.exitDate
                    ? `25→${d.exitDate.slice(5)}`
                    : d.m;
                return (
                  <tr
                    key={d.id}
                    style={{ borderBottom: `1px solid ${A.border}` }}
                  >
                    <td style={{ padding: "5px 8px", color: A.textMuted }}>{d.idx}</td>
                    <td style={{ padding: "5px 8px", color: A.textDim, whiteSpace: "nowrap" }}>{dateCol}</td>
                    <td style={{ padding: "5px 8px" }}>
                      <button
                        type="button"
                        onClick={() => handleTickerClick(d.t)}
                        style={{
                          background: "transparent",
                          border: "none",
                          padding: 0,
                          color: A.text,
                          fontWeight: 700,
                          fontFamily: FONT_MONO,
                          fontSize: 11.5,
                          cursor: "pointer",
                        }}
                        title={`Open ${rootTickerOf(d.t) || d.t} side chart`}
                      >
                        {d.t}
                      </button>
                    </td>
                    <td style={{ padding: "5px 8px", color: A.textMuted }}>{VEHICLE_LABELS[d.type] || d.type}</td>
                    <td style={{ padding: "5px 8px", textAlign: "right" }}>{fmtDollar(d.cost, false)}</td>
                    <td style={{ padding: "5px 8px", textAlign: "right", color: clr }}>{fmtDollar(d.pnl)}</td>
                    <td style={{ padding: "5px 8px", textAlign: "right", color: clr }}>
                      {d.pct >= 0 ? "+" : ""}{d.pct.toFixed(1)}%
                    </td>
                    {simOn && (
                      <td style={{ padding: "5px 8px", textAlign: "right", color: sClr }}>
                        {d.skipped ? "SKIP" : fmtDollar(d.spnl)}
                      </td>
                    )}
                    <td style={{ padding: "5px 6px", textAlign: "right", whiteSpace: "nowrap" }}>
                      <button
                        type="button"
                        onClick={() => openInModelBook(d.id)}
                        title={`Open ${d.t} entry/exit annotated chart in Model Book`}
                        style={{
                          background: "transparent",
                          border: `1px solid ${A.border}`,
                          borderRadius: 4,
                          color: A.cyan,
                          cursor: "pointer",
                          fontSize: 10.5,
                          padding: "1px 5px",
                          marginRight: d.source !== "base" ? 4 : 0,
                        }}
                      >
                        📖
                      </button>
                      {d.source !== "base" && (
                        <button
                          type="button"
                          onClick={() => handleDeleteExtra(d.id)}
                          title="Delete custom campaign"
                          style={{ background: "transparent", border: "none", color: A.textMuted, cursor: "pointer", fontSize: 11 }}
                        >
                          ✕
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      </>
      )}
    </div>
  );
}
