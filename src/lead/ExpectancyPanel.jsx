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
  DOL_CAP_STEPS,
  EXTRA_TRADES_STORAGE_KEY,
  MONTHS,
  PCT_CAP_STEPS,
  VEHICLE_LABELS,
  computeDiagnostics,
  computeDistributionBuckets,
  computeExpectancyStats,
  computeMonthlyBreakdown,
  getBaselineCampaigns,
  normalizeCampaign,
  parseFidelityActivityCsv,
  rootTickerOf,
  simulateCampaigns,
} from "./expectancyMath.js";

function fmtDollar(v, showSign = true) {
  const n = Number(v) || 0;
  const abs = Math.abs(n);
  const str = "$" + Math.round(abs).toLocaleString("en-US");
  if (!showSign) return str;
  return (n >= 0 ? "+" : "-") + str;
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
  onTicker,
  chartOpen = false,
  onToggleChart,
}) {
  const baseline = useMemo(() => getBaselineCampaigns(), []);
  const [extraTrades, setExtraTrades] = useState(readExtraCampaigns);
  const [vehicle, setVehicle] = useState("ALL");
  const [dolIdx, setDolIdx] = useState(0);
  const [pctIdx, setPctIdx] = useState(0);
  const [twoStrike, setTwoStrike] = useState(false);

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
    try {
      localStorage.setItem(EXTRA_TRADES_STORAGE_KEY, JSON.stringify(next));
    } catch { /* storage blocked */ }
  };

  const allCampaigns = useMemo(
    () => [...baseline, ...extraTrades],
    [baseline, extraTrades]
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

  const monthly = useMemo(() => computeMonthlyBreakdown(rows, simOn), [rows, simOn]);
  const buckets = useMemo(() => computeDistributionBuckets(rows, simOn), [rows, simOn]);
  const diag = useMemo(() => computeDiagnostics(rows), [rows]);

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

  // Cumulative curve geometry
  const curve = useMemo(() => {
    const W = 960;
    const H = 250;
    const padL = 62;
    const padR = 16;
    const padT = 16;
    const padB = 26;

    let runA = 0;
    let runS = 0;
    const ptsA = [{ x: 0, y: 0, d: null }];
    const ptsS = [{ x: 0, y: 0, d: null }];
    const mStarts = [];
    let prevM = "";

    rows.forEach((d, i) => {
      if (d.m !== prevM) {
        mStarts.push({ i: i + 1, m: d.m });
        prevM = d.m;
      }
      runA += d.pnl;
      runS += d.spnl;
      ptsA.push({ x: i + 1, y: runA, d });
      ptsS.push({ x: i + 1, y: runS, d });
    });

    const allY = [...ptsA.map((p) => p.y), ...(simOn ? ptsS.map((p) => p.y) : [])];
    const minY = Math.min(0, ...allY);
    const maxY = Math.max(1000, ...allY);
    const rngY = maxY - minY || 1;
    const sx = (x) => padL + (x / Math.max(1, rows.length)) * (W - padL - padR);
    const sy = (y) => padT + (1 - (y - minY) / rngY) * (H - padT - padB);
    const y0 = sy(0);

    const pathA = ptsA.map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(" ");
    const areaA = `${pathA} L${sx(rows.length).toFixed(1)},${y0.toFixed(1)} L${sx(0).toFixed(1)},${y0.toFixed(1)} Z`;
    const pathS = simOn
      ? ptsS.map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(" ")
      : "";

    const yTicks = [0, 1, 2, 3, 4].map((k) => {
      const val = minY + (rngY * k) / 4;
      return { val, y: sy(val) };
    });

    return { W, H, padL, padR, padT, padB, ptsA, ptsS, mStarts, sx, sy, y0, pathA, areaA, pathS, yTicks };
  }, [rows, simOn]);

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
          text: `No new closed round-trips found (${parsed.openCount} open position${parsed.openCount === 1 ? "" : "s"} skipped).`,
        });
        return;
      }
      // Deduplicate against existing cost+proc+month+root
      const sig = (c) => `${c.m}|${c.t.split("#")[0]}|${c.type}|${Math.round(c.cost)}|${Math.round(c.proc)}`;
      const seen = new Set(allCampaigns.map(sig));
      const fresh = parsed.campaigns.filter((c) => !seen.has(sig(c)));
      if (!fresh.length) {
        setImportMsg({ ok: true, text: `All ${parsed.campaigns.length} closed campaigns in CSV are already loaded.` });
        return;
      }
      saveExtras([...extraTrades, ...fresh]);
      setImportMsg({
        ok: true,
        text: `Imported ${fresh.length} new closed campaign${fresh.length === 1 ? "" : "s"} (${parsed.openCount} still open skipped).`,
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
            <span style={{ fontSize: 15, fontWeight: 800, letterSpacing: 0.2 }}>
              Expectancy &amp; Risk Audit
            </span>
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
              {allCampaigns.length} Active Campaigns · Jan–Dec 18, 2026
            </span>
          </div>
          <div style={{ fontSize: 11, color: A.textMuted, marginTop: 3 }}>
            Economic cash-flow basis (flat→flat, wash-sale adjusted, legacy pre-2026 GME excluded). Click any ticker to inspect chart.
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
            title="Import a Fidelity Accounts_History.csv export to append new closed campaigns"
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

      {/* 6 Reactive KPI Cards */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
          gap: 10,
        }}
      >
        {[
          {
            label: "Net Realized P&L",
            val: fmtDollar(curStats.net),
            color: curStats.net >= 0 ? A.green : A.red,
            sub: simOn
              ? `Act ${fmtDollar(actStats.net)} (${fmtDollar(simStats.net - actStats.net)})`
              : `${curStats.n} closed campaigns`,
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

      {/* Interactive Cumulative Equity Curve */}
      <div style={cardStyle}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>
            Cumulative Realized Equity Curve
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 11, color: A.textMuted }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span style={{ width: 12, height: 2, background: A.blue, display: "inline-block" }} />
              Actual
            </span>
            {simOn && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, color: A.green }}>
                <span style={{ width: 12, height: 0, borderTop: `2px dashed ${A.green}`, display: "inline-block" }} />
                Simulated ({fmtDollar(simStats.net - actStats.net)})
              </span>
            )}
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
                  {t.val < 0 ? "-" : ""}${Math.round(Math.abs(t.val) / 1000)}k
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
            <path d={curve.pathA} fill="none" stroke={A.blue} strokeWidth="2.3" strokeLinejoin="round" />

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
                <circle cx={curve.sx(hoveredA.x)} cy={curve.sy(hoveredA.y)} r="4.5" fill={A.blue} />
                {simOn && hoveredS && (
                  <circle cx={curve.sx(hoveredS.x)} cy={curve.sy(hoveredS.y)} r="4.5" fill={A.green} />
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
                {fmtDollar(hoveredA.d.pnl)} ({hoveredA.d.pct >= 0 ? "+" : ""}{hoveredA.d.pct.toFixed(1)}%)
              </span>{" "}
              · Cum: {fmtDollar(hoveredA.y)}
              {simOn && hoveredS && (
                <>
                  {" · "}
                  <span style={{ color: A.green }}>
                    Sim: {fmtDollar(hoveredS.y)}{hoveredA.d.skipped ? " (skipped)" : ""}
                  </span>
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
                    <button
                      type="button"
                      onClick={() => handleTickerClick(d.t)}
                      style={{ background: "transparent", border: "none", padding: 0, color: A.text, cursor: "pointer", fontFamily: FONT_MONO, fontSize: 11.5 }}
                    >
                      <strong>{d.t}</strong> <span style={{ color: A.textMuted }}>{d.m}</span>
                    </button>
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
                    <button
                      type="button"
                      onClick={() => handleTickerClick(d.t)}
                      style={{ background: "transparent", border: "none", padding: 0, color: A.text, cursor: "pointer", fontFamily: FONT_MONO, fontSize: 11.5 }}
                    >
                      <strong>{d.t}</strong> <span style={{ color: A.textMuted }}>{d.m}</span>
                    </button>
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
                <th style={{ padding: "6px 8px" }}>Month</th>
                <th style={{ padding: "6px 8px" }}>Campaign</th>
                <th style={{ padding: "6px 8px" }}>Type</th>
                <th style={{ padding: "6px 8px", textAlign: "right" }}>Capital</th>
                <th style={{ padding: "6px 8px", textAlign: "right" }}>Actual P&amp;L</th>
                <th style={{ padding: "6px 8px", textAlign: "right" }}>Return %</th>
                {simOn && <th style={{ padding: "6px 8px", textAlign: "right" }}>Sim P&amp;L</th>}
                <th style={{ padding: "6px 4px", textAlign: "right" }} />
              </tr>
            </thead>
            <tbody>
              {ledgerRows.map((d) => {
                const clr = d.pnl >= 0 ? A.green : A.red;
                const sClr = d.skipped ? A.textMuted : d.spnl >= 0 ? A.green : A.red;
                return (
                  <tr
                    key={d.id}
                    style={{ borderBottom: `1px solid ${A.border}` }}
                  >
                    <td style={{ padding: "5px 8px", color: A.textMuted }}>{d.idx}</td>
                    <td style={{ padding: "5px 8px" }}>{d.m}</td>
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
                        title={`Open ${rootTickerOf(d.t) || d.t} chart`}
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
                    <td style={{ padding: "5px 4px", textAlign: "right" }}>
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
    </div>
  );
}
