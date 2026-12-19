// ── Forensics Lab View (Regime Autopsy · Compliance Grader · Post-Exit MFE · Intent Log) ──
//
// Unified interactive studio inside the Expectancy tab bringing together:
// 1. Market-Regime Entry Autopsy (QQQ vs 21d EMA / 50d SMA & NDX breadth)
// 2. Weekly & Monthly Rule-Compliance Grader (Clean vs Violated Expectancy)
// 3. Stop-Out Vindication & Post-Exit MFE Scanner (on-demand OHLC + Stop-Width Sensitivity)
// 4. Pre-Trade Intent Log (reconciling Copy-Plan 7/7 Checklist vs Override Plans)

import { useEffect, useMemo, useState } from "react";
import { FONT_MONO, FONT_SANS } from "../styles.js";
import { ohlcStore } from "../ohlcStore.js";
import { chartTickerOf } from "./modelBookMath.js";
import { computeRegimeAutopsy } from "./regimeAutopsyMath.js";
import { auditCampaignCompliance } from "./ruleComplianceMath.js";
import {
  POST_EXIT_AUDIT_CACHE_KEY,
  aggregatePostExitAudit,
  runStopWidthSensitivity,
} from "./postExitAuditMath.js";
import {
  readIntentLog,
  reconcileIntentsWithCampaigns,
  saveIntentLog,
} from "./tradeIntentMath.js";

function fmtD(v, sign = true) {
  const n = Number(v) || 0;
  const s = "$" + Math.round(Math.abs(n)).toLocaleString("en-US");
  return sign ? (n >= 0 ? "+" : "-") + s : s;
}

function fmtP(v, sign = true) {
  const n = Number(v) || 0;
  const s = Math.abs(n).toFixed(1) + "%";
  return sign ? (n >= 0 ? "+" : "-") + s : s;
}

function toneColor(A, tone) {
  if (tone === "green") return A.green;
  if (tone === "red") return A.red;
  if (tone === "cyan") return A.cyan;
  if (tone === "amber") return A.yellow || "#f59e0b";
  return A.textMuted;
}

function readCachedOhlc() {
  try {
    const raw = JSON.parse(localStorage.getItem(POST_EXIT_AUDIT_CACHE_KEY) || "null");
    if (raw && typeof raw === "object" && raw.bars && typeof raw.bars === "object") {
      return { bars: raw.bars, updatedAt: raw.updatedAt || null };
    }
  } catch { /* ignore */ }
  return { bars: {}, updatedAt: null };
}

export default function ForensicsLabView({
  A,
  campaigns = [],
  stockMap = {},
  onTicker,
  onOpenModelBook,
}) {
  const [section, setSection] = useState("regime"); // "regime" | "compliance" | "mfe" | "intents"
  const [qqqHistory, setQqqHistory] = useState(null);
  const [compPeriod, setCompPeriod] = useState("month"); // "month" | "week"

  // Post-exit MFE & Stop Vindication live OHLC hydration
  const [cachedAudit, setCachedAudit] = useState(readCachedOhlc);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState({ done: 0, total: 0 });

  // Pre-Trade Intent Log
  const [intents, setIntents] = useState(() => readIntentLog());
  useEffect(() => {
    const sync = () => setIntents(readIntentLog());
    window.addEventListener("tp-intent-updated", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("tp-intent-updated", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  // Load local QQQ & Nasdaq-100 breadth history JSON
  useEffect(() => {
    let alive = true;
    fetch("/data/qqq_breadth_history.json", { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (alive && d) setQqqHistory(d.history || d);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const regime = useMemo(
    () => (qqqHistory ? computeRegimeAutopsy(campaigns, qqqHistory) : null),
    [campaigns, qqqHistory]
  );

  const compliance = useMemo(
    () => auditCampaignCompliance(campaigns, stockMap),
    [campaigns, stockMap]
  );

  const postExit = useMemo(
    () => aggregatePostExitAudit(campaigns, cachedAudit.bars),
    [campaigns, cachedAudit.bars]
  );

  const stopSensitivity = useMemo(
    () => (postExit.auditedCount > 0 ? runStopWidthSensitivity(campaigns, cachedAudit.bars) : []),
    [campaigns, cachedAudit.bars, postExit.auditedCount]
  );

  const intentRecon = useMemo(
    () => reconcileIntentsWithCampaigns(intents, campaigns),
    [intents, campaigns]
  );

  const handleRunOhlcAudit = async () => {
    if (scanning) return;
    const eqLong = campaigns.filter((c) => c.type === "L" && c.entryDate && c.exitDate);
    // Prioritize tickers by absolute P&L so biggest winners & biggest losers hydrate first
    const bySym = new Map();
    for (const c of eqLong) {
      const sym = chartTickerOf(c.t);
      if (!sym) continue;
      const absP = Math.abs((c.proc || 0) - (c.cost || 0));
      bySym.set(sym, Math.max(bySym.get(sym) || 0, absP));
    }
    const tickers = [...bySym.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([sym]) => sym)
      .slice(0, 60);

    setScanning(true);
    setScanProgress({ done: 0, total: tickers.length });
    const nextBars = { ...cachedAudit.bars };
    let done = 0;

    // Fetch in small parallel batches of 5 via ThemePulse's shared ohlcStore
    for (let i = 0; i < tickers.length; i += 5) {
      const batch = tickers.slice(i, i + 5);
      await Promise.all(
        batch.map(async (sym) => {
          try {
            const bars = await ohlcStore.fetchOhlc(sym, "1d");
            if (Array.isArray(bars) && bars.length > 0) {
              // Store compact 2026+ bars only to keep localStorage lean
              nextBars[sym] = bars
                .filter((b) => b && b.date && b.date >= "2025-12-15")
                .map((b) => ({
                  date: b.date,
                  open: Number(b.open),
                  high: Number(b.high),
                  low: Number(b.low),
                  close: Number(b.close),
                }));
            }
          } catch { /* skip unavailable symbol */ }
          done++;
          setScanProgress({ done, total: tickers.length });
        })
      );
      setCachedAudit({ bars: { ...nextBars }, updatedAt: new Date().toISOString() });
    }

    const payload = { bars: nextBars, updatedAt: new Date().toISOString() };
    setCachedAudit(payload);
    try {
      localStorage.setItem(POST_EXIT_AUDIT_CACHE_KEY, JSON.stringify(payload));
    } catch { /* quota full — keep in memory */ }
    setScanning(false);
  };

  const handleDeleteIntent = (id) => {
    const next = intents.filter((x) => x.id !== id);
    saveIntentLog(next);
    setIntents(next);
  };

  const handleClearIntents = () => {
    saveIntentLog([]);
    setIntents([]);
  };

  const cardStyle = {
    background: A.bgCard,
    border: `1px solid ${A.border}`,
    borderRadius: 10,
    padding: 14,
    boxShadow: A.cardSheen || undefined,
  };

  const pillBtn = (active, accent = A.green) => ({
    background: active ? `${accent}20` : "transparent",
    border: `1px solid ${active ? accent : A.border}`,
    color: active ? accent : A.textDim,
    padding: "4px 10px",
    borderRadius: 6,
    cursor: "pointer",
    fontFamily: FONT_SANS,
    fontSize: 11.5,
    fontWeight: active ? 700 : 600,
    whiteSpace: "nowrap",
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, fontFamily: FONT_SANS, color: A.text }}>
      {/* Sub-Studio Navigation Bar */}
      <div style={{ ...cardStyle, padding: "10px 14px", display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {[
            ["regime", "🚦 Market-Regime Autopsy", A.green],
            ["compliance", `📋 Rule-Compliance Grader (${compliance.overall.grade})`, toneColor(A, compliance.overall.tone)],
            ["mfe", `🎯 Stop Vindication & MFE${postExit.auditedCount ? ` (${postExit.auditedCount})` : ""}`, A.cyan],
            ["intents", `✅ Pre-Trade Intent Log (${intents.length})`, A.yellow || "#f59e0b"],
          ].map(([id, lbl, clr]) => (
            <button key={id} type="button" onClick={() => setSection(id)} style={pillBtn(section === id, clr)}>
              {lbl}
            </button>
          ))}
        </div>
        <span style={{ fontSize: 11, fontFamily: FONT_MONO, color: A.textMuted }}>
          2026 Z30-271367 · {campaigns.length} campaigns
        </span>
      </div>

      {/* 1. MARKET-REGIME ENTRY AUTOPSY */}
      {section === "regime" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {!regime ? (
            <div style={{ ...cardStyle, fontSize: 12, color: A.textMuted }}>
              Loading Nasdaq-100 &amp; QQQ breadth history…
            </div>
          ) : (
            <>
              {/* Traffic Light Comparison Table */}
              <div style={cardStyle}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>
                    Entry-Day Traffic Light (QQQ 21d EMA × NDX Breadth p20) — {regime.matchedCount} Dated Trades
                  </span>
                  <span style={{ fontSize: 11, fontFamily: FONT_MONO, color: A.textMuted }}>
                    GREEN: QQQ&gt;21E &amp; p20≥50% · YELLOW: Mixed · RED: QQQ&lt;21E &amp; p20&lt;50%
                  </span>
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: FONT_MONO, fontSize: 11.5 }}>
                    <thead>
                      <tr style={{ borderBottom: `1px solid ${A.border}`, color: A.textMuted, textAlign: "left" }}>
                        <th style={{ padding: "5px 8px" }}>Regime Bucket</th>
                        <th style={{ padding: "5px 8px", textAlign: "right" }}>Eq Long N</th>
                        <th style={{ padding: "5px 8px", textAlign: "right" }}>Eq Long WR</th>
                        <th style={{ padding: "5px 8px", textAlign: "right" }}>Eq Long PF</th>
                        <th style={{ padding: "5px 8px", textAlign: "right" }}>Eq Long Net</th>
                        <th style={{ padding: "5px 8px", textAlign: "right" }}>Options Net</th>
                        <th style={{ padding: "5px 8px", textAlign: "right" }}>All Trades Net</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        { label: "🟢 GREEN (QQQ > 21E & p20 ≥ 50%)", b: regime.byTrafficLight.green, c: A.green },
                        { label: "🟡 YELLOW (Divergent / Chop)", b: regime.byTrafficLight.yellow, c: A.yellow || "#f59e0b" },
                        { label: "🔴 RED (QQQ < 21E & p20 < 50%)", b: regime.byTrafficLight.red, c: A.red },
                        { label: "▲ QQQ > 50d SMA", b: regime.byQqq50.above50, c: A.green },
                        { label: "▼ QQQ < 50d SMA", b: regime.byQqq50.below50, c: A.red },
                        { label: "▲ QQQ > 21d EMA", b: regime.byQqq21.above21, c: A.cyan },
                        { label: "▼ QQQ < 21d EMA", b: regime.byQqq21.below21, c: A.textDim },
                      ].map((row) => (
                        <tr key={row.label} style={{ borderBottom: `1px solid ${A.border}` }}>
                          <td style={{ padding: "6px 8px", fontWeight: 700, color: row.c }}>{row.label}</td>
                          <td style={{ padding: "6px 8px", textAlign: "right" }}>{row.b.eqLong.n}</td>
                          <td style={{ padding: "6px 8px", textAlign: "right" }}>{row.b.eqLong.winRate.toFixed(1)}%</td>
                          <td style={{ padding: "6px 8px", textAlign: "right", color: row.b.eqLong.profitFactor >= 1.2 ? A.green : row.b.eqLong.profitFactor < 0.9 ? A.red : A.text }}>
                            {row.b.eqLong.profitFactor.toFixed(2)}
                          </td>
                          <td style={{ padding: "6px 8px", textAlign: "right", fontWeight: 700, color: row.b.eqLong.net >= 0 ? A.green : A.red }}>
                            {fmtD(row.b.eqLong.net)}
                          </td>
                          <td style={{ padding: "6px 8px", textAlign: "right", color: row.b.options.net >= 0 ? A.green : A.red }}>
                            {row.b.options.n ? `${fmtD(row.b.options.net)} (${row.b.options.n})` : "—"}
                          </td>
                          <td style={{ padding: "6px 8px", textAlign: "right", fontWeight: 700, color: row.b.all.net >= 0 ? A.green : A.red }}>
                            {fmtD(row.b.all.net)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Regime-Adaptive Sizing Simulation */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
                {[
                  { title: "Actual Dated Eq Longs", s: regime.regimeSimulation.actual, accent: A.blue },
                  { title: "Half-Risk When QQQ < 21E", s: regime.regimeSimulation.halfRiskBelow21, accent: A.cyan },
                  { title: "Skip Eq Longs When QQQ < 21E", s: regime.regimeSimulation.skipBelow21EqLong, accent: A.green },
                  { title: "Skip Eq Longs in RED Tape", s: regime.regimeSimulation.skipRedEqLong, accent: A.yellow || "#f59e0b" },
                ].map(({ title, s, accent }) => (
                  <div key={title} style={{ ...cardStyle, borderTop: `2px solid ${accent}` }}>
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: accent }}>{title}</div>
                    <div style={{ fontSize: 17, fontWeight: 800, fontFamily: FONT_MONO, marginTop: 4, color: s.net >= 0 ? A.green : A.red }}>
                      {fmtD(s.net)}
                    </div>
                    <div style={{ fontSize: 11, fontFamily: FONT_MONO, color: A.textMuted, marginTop: 3 }}>
                      N={s.n} · WR {s.winRate.toFixed(1)}% · PF {s.profitFactor.toFixed(2)}
                    </div>
                    <div style={{ fontSize: 11, fontFamily: FONT_MONO, color: A.textDim, marginTop: 2 }}>
                      Max DD: {fmtD(s.maxDrawdown?.dollars ?? 0)}
                      {s.ddReliefDollars ? ` (${fmtD(s.ddReliefDollars)} less DD)` : ""}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* 2. WEEKLY & MONTHLY RULE-COMPLIANCE GRADER */}
      {section === "compliance" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {/* Clean vs Violated Expectancy Banner */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 10 }}>
            <div style={{ ...cardStyle, borderLeft: `3px solid ${toneColor(A, compliance.overall.tone)}` }}>
              <div style={{ fontSize: 11, color: A.textMuted }}>Overall 2026 Rule Compliance</div>
              <div style={{ fontSize: 22, fontWeight: 800, fontFamily: FONT_MONO, color: toneColor(A, compliance.overall.tone), marginTop: 2 }}>
                {compliance.overall.grade} · {compliance.overall.compliancePct.toFixed(1)}%
              </div>
              <div style={{ fontSize: 11, fontFamily: FONT_MONO, color: A.textMuted, marginTop: 2 }}>
                {compliance.overall.compliantCount} clean / {compliance.overall.violatedCount} violated ({compliance.overall.n} total)
              </div>
            </div>

            <div style={{ ...cardStyle, borderLeft: `3px solid ${A.green}` }}>
              <div style={{ fontSize: 11, color: A.green, fontWeight: 700 }}>Clean Trades (0 Rule Breaches)</div>
              <div style={{ fontSize: 18, fontWeight: 800, fontFamily: FONT_MONO, color: A.green, marginTop: 2 }}>
                {fmtD(compliance.overall.cleanStats.net)}
              </div>
              <div style={{ fontSize: 11, fontFamily: FONT_MONO, color: A.textDim, marginTop: 2 }}>
                N={compliance.overall.cleanStats.n} · WR {compliance.overall.cleanStats.winRate.toFixed(1)}% · PF {compliance.overall.cleanStats.profitFactor.toFixed(2)} · Exp {fmtD(compliance.overall.cleanStats.expectancy)}/tr
              </div>
            </div>

            <div style={{ ...cardStyle, borderLeft: `3px solid ${A.red}` }}>
              <div style={{ fontSize: 11, color: A.red, fontWeight: 700 }}>Violated Trades (1+ Rule Breach)</div>
              <div style={{ fontSize: 18, fontWeight: 800, fontFamily: FONT_MONO, color: A.red, marginTop: 2 }}>
                {fmtD(compliance.overall.violatedStats.net)}
              </div>
              <div style={{ fontSize: 11, fontFamily: FONT_MONO, color: A.textDim, marginTop: 2 }}>
                N={compliance.overall.violatedStats.n} · WR {compliance.overall.violatedStats.winRate.toFixed(1)}% · PF {compliance.overall.violatedStats.profitFactor.toFixed(2)} · Exp {fmtD(compliance.overall.violatedStats.expectancy)}/tr
              </div>
            </div>
          </div>

          {/* Per-Rule Breach Cost + Monthly/Weekly Progression */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 12 }}>
            <div style={cardStyle}>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>Cost of Each Rule Breach</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 11.5, fontFamily: FONT_MONO }}>
                {(() => {
                  const maxAbs = Math.max(1, ...compliance.byRule.map((r) => Math.abs(r.netPnl)));
                  return compliance.byRule.map((r) => (
                    <div key={r.id}>
                      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 2 }}>
                        <span>
                          <strong>{r.label}</strong> <span style={{ color: A.textMuted }}>({r.breachCount}x)</span>
                        </span>
                        <span style={{ color: r.netPnl < 0 ? A.red : A.green, fontWeight: 700 }}>
                          {fmtD(r.netPnl)} ({fmtD(r.avgPnl)}/tr)
                        </span>
                      </div>
                      <div style={{ height: 6, borderRadius: 4, background: A.bg }}>
                        <div
                          style={{
                            width: `${r.breachCount ? Math.max(3, (Math.abs(r.netPnl) / maxAbs) * 100) : 0}%`,
                            height: "100%",
                            background: r.netPnl < 0 ? A.red : A.green,
                            borderRadius: 4,
                          }}
                        />
                      </div>
                    </div>
                  ));
                })()}
              </div>
            </div>

            <div style={cardStyle}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>Compliance Grade Timeline</span>
                <div style={{ display: "inline-flex", gap: 4 }}>
                  <button type="button" onClick={() => setCompPeriod("month")} style={pillBtn(compPeriod === "month")}>Monthly</button>
                  <button type="button" onClick={() => setCompPeriod("week")} style={pillBtn(compPeriod === "week")}>Weekly</button>
                </div>
              </div>
              <div style={{ maxHeight: 310, overflowY: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: FONT_MONO, fontSize: 11 }}>
                  <thead>
                    <tr style={{ borderBottom: `1px solid ${A.border}`, color: A.textMuted, textAlign: "left" }}>
                      <th style={{ padding: "4px 6px" }}>{compPeriod === "month" ? "Month" : "ISO Week"}</th>
                      <th style={{ padding: "4px 6px", textAlign: "right" }}>Clean / N</th>
                      <th style={{ padding: "4px 6px", textAlign: "right" }}>Grade</th>
                      <th style={{ padding: "4px 6px", textAlign: "right" }}>Net P&amp;L</th>
                      <th style={{ padding: "4px 6px" }}>Top Breach</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(compPeriod === "month" ? compliance.byMonth : compliance.byWeek.slice(0, 26)).map((row) => {
                      const lbl = compPeriod === "month" ? row.m : row.week;
                      const gClr = toneColor(A, row.tone);
                      return (
                        <tr key={lbl} style={{ borderBottom: `1px solid ${A.border}` }}>
                          <td style={{ padding: "4px 6px", fontWeight: 700 }}>{lbl}</td>
                          <td style={{ padding: "4px 6px", textAlign: "right" }}>
                            {row.compliantCount}/{row.n} ({Math.round(row.compliancePct)}%)
                          </td>
                          <td style={{ padding: "4px 6px", textAlign: "right", fontWeight: 800, color: gClr }}>
                            {row.grade}
                          </td>
                          <td style={{ padding: "4px 6px", textAlign: "right", color: row.net >= 0 ? A.green : A.red }}>
                            {fmtD(row.net)}
                          </td>
                          <td style={{ padding: "4px 6px", color: A.textMuted }}>
                            {row.topBreach ? `${row.topBreach.id} (${row.topBreach.count})` : row.breachesCount === 0 ? "✓ Clean" : `${row.breachesCount} flags`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. STOP-OUT VINDICATION & POST-EXIT MFE AUDITOR */}
      {section === "mfe" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ ...cardStyle, display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>
                Post-Exit MFE (+5d/+15d/+30d) &amp; Stop-Width Sensitivity Scanner
              </div>
              <div style={{ fontSize: 11, color: A.textMuted, marginTop: 2 }}>
                Audited {postExit.auditedCount} / {postExit.totalEligible} Equity Longs using live daily OHLC bars
                {cachedAudit.updatedAt ? ` · cached ${cachedAudit.updatedAt.slice(0, 10)}` : ""}
              </div>
            </div>
            <button
              type="button"
              onClick={handleRunOhlcAudit}
              disabled={scanning}
              style={pillBtn(!scanning, A.cyan)}
            >
              {scanning
                ? `Scanning OHLC… ${scanProgress.done}/${scanProgress.total}`
                : postExit.auditedCount > 0
                  ? "↻ Refresh OHLC Audit (Top 60 Tickers)"
                  : "▶ Run Live 2026 OHLC Audit (Top 60 Tickers)"}
            </button>
          </div>

          {postExit.auditedCount === 0 ? (
            <div style={{ ...cardStyle, fontSize: 12, color: A.textMuted }}>
              Click <strong>Run Live 2026 OHLC Audit</strong> above to fetch daily OHLC bars for your top 60 traded tickers, compute your exact Stop-Out Vindication Rate, check if winners were sold too early, and test whether <code>-3%</code>, <code>-4%</code>, <code>-5%</code>, <code>-6%</code>, or <code>-7%</code> is your optimal stop ceiling. Results cache locally in your browser.
            </div>
          ) : (
            <>
              {/* Summary Cards */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
                <div style={{ ...cardStyle, borderLeft: `3px solid ${A.green}` }}>
                  <div style={{ fontSize: 11, color: A.textMuted }}>Stop-Out Vindication Rate</div>
                  <div style={{ fontSize: 20, fontWeight: 800, fontFamily: FONT_MONO, color: A.green, marginTop: 2 }}>
                    {postExit.losersSummary.vindicationRatePct.toFixed(1)}%
                  </div>
                  <div style={{ fontSize: 11, fontFamily: FONT_MONO, color: A.textDim, marginTop: 2 }}>
                    {postExit.losersSummary.vindicatedCount} vindicated · {postExit.losersSummary.shakenCount} shaken out · {postExit.losersSummary.chopCount} chop
                  </div>
                </div>
                <div style={{ ...cardStyle, borderLeft: `3px solid ${A.cyan}` }}>
                  <div style={{ fontSize: 11, color: A.textMuted }}>Winner Exit Quality ({postExit.winnersSummary.n} Wins)</div>
                  <div style={{ fontSize: 17, fontWeight: 800, fontFamily: FONT_MONO, color: A.cyan, marginTop: 2 }}>
                    {postExit.winnersSummary.optimalCount} Optimal · {postExit.winnersSummary.earlyCount} Early
                  </div>
                  <div style={{ fontSize: 11, fontFamily: FONT_MONO, color: A.textDim, marginTop: 2 }}>
                    Avg +15d upside left: {fmtP(postExit.winnersSummary.avgLeftOnTable15Pct)} · drop avoided: {fmtP(postExit.winnersSummary.avgDropAvoided15Pct)}
                  </div>
                </div>
              </div>

              {/* Stop-Width Sensitivity Table */}
              {stopSensitivity.length > 0 && (
                <div style={cardStyle}>
                  <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
                    Stop-Width Sensitivity Test (-3% to -7% Intraday/Daily MAE Simulation)
                  </div>
                  <div style={{ overflowX: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: FONT_MONO, fontSize: 11.5 }}>
                      <thead>
                        <tr style={{ borderBottom: `1px solid ${A.border}`, color: A.textMuted, textAlign: "left" }}>
                          <th style={{ padding: "5px 8px" }}>Stop Width</th>
                          <th style={{ padding: "5px 8px", textAlign: "right" }}>Losers Saved</th>
                          <th style={{ padding: "5px 8px", textAlign: "right" }}>Winners Shaken Out</th>
                          <th style={{ padding: "5px 8px", textAlign: "right" }}>Sim Net</th>
                          <th style={{ padding: "5px 8px", textAlign: "right" }}>Net Delta</th>
                          <th style={{ padding: "5px 8px" }}>Shook Out Winners</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stopSensitivity.map((s) => (
                          <tr key={s.stopPct} style={{ borderBottom: `1px solid ${A.border}`, background: s.stopPct === 5 ? `${A.green}10` : undefined }}>
                            <td style={{ padding: "5px 8px", fontWeight: 800 }}>-{s.stopPct}%{s.stopPct === 5 ? " (Rule)" : ""}</td>
                            <td style={{ padding: "5px 8px", textAlign: "right", color: A.green }}>
                              +{fmtD(s.losersSavedDollars, false)} ({s.losersCappedCount})
                            </td>
                            <td style={{ padding: "5px 8px", textAlign: "right", color: s.winnersShakenCount ? A.red : A.textMuted }}>
                              -{fmtD(s.winnersLostDollars, false)} ({s.winnersShakenCount})
                            </td>
                            <td style={{ padding: "5px 8px", textAlign: "right", fontWeight: 700 }}>{fmtD(s.simNet)}</td>
                            <td style={{ padding: "5px 8px", textAlign: "right", fontWeight: 800, color: s.netDelta >= 0 ? A.green : A.red }}>
                              {fmtD(s.netDelta)}
                            </td>
                            <td style={{ padding: "5px 8px", color: A.textMuted, fontSize: 10.5 }}>
                              {(s.shookOutTickers || []).slice(0, 6).join(", ") || "None"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Top Left-on-Table vs Top Vindicated Cuts */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 12, fontSize: 11.5 }}>
                <div style={cardStyle}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: A.yellow || "#f59e0b", marginBottom: 8 }}>
                    Top Winners Sold Early (+15d MFE Left on Table)
                  </div>
                  {(postExit.winnersSummary.topLeftOnTable || []).slice(0, 8).map((r) => (
                    <div key={r.id} style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT_MONO, padding: "3px 0", borderBottom: `1px solid ${A.border}` }}>
                      <button
                        type="button"
                        onClick={() => onOpenModelBook ? onOpenModelBook(r.id) : onTicker?.(r.t)}
                        style={{ background: "transparent", border: "none", padding: 0, color: A.text, cursor: "pointer", fontFamily: FONT_MONO, fontWeight: 700 }}
                      >
                        {r.t} <span style={{ color: A.textMuted, fontWeight: 400 }}>{r.exitDate}</span>
                      </button>
                      <span style={{ color: A.yellow || "#f59e0b" }}>+{r.maxHighPct15?.toFixed(1)}% in 15d</span>
                    </div>
                  ))}
                </div>

                <div style={cardStyle}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: A.green, marginBottom: 8 }}>
                    Top Vindicated Stop-Outs (Plunged After Cut)
                  </div>
                  {(postExit.losersSummary.topVindicated || []).slice(0, 8).map((r) => (
                    <div key={r.id} style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT_MONO, padding: "3px 0", borderBottom: `1px solid ${A.border}` }}>
                      <button
                        type="button"
                        onClick={() => onOpenModelBook ? onOpenModelBook(r.id) : onTicker?.(r.t)}
                        style={{ background: "transparent", border: "none", padding: 0, color: A.text, cursor: "pointer", fontFamily: FONT_MONO, fontWeight: 700 }}
                      >
                        {r.t} <span style={{ color: A.textMuted, fontWeight: 400 }}>{r.exitDate}</span>
                      </button>
                      <span style={{ color: A.green }}>{r.minLowPct15?.toFixed(1)}% drop avoided</span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* 4. PRE-TRADE INTENT LOG */}
      {section === "intents" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
            <div style={{ ...cardStyle, borderLeft: `3px solid ${A.green}` }}>
              <div style={{ fontSize: 11, color: A.green, fontWeight: 700 }}>Clean 7/7 Checklist Plans (Matched)</div>
              <div style={{ fontSize: 18, fontWeight: 800, fontFamily: FONT_MONO, marginTop: 2, color: A.green }}>
                {intentRecon.cleanIntents.n ? fmtD(intentRecon.cleanIntents.net) : "—"}
              </div>
              <div style={{ fontSize: 11, fontFamily: FONT_MONO, color: A.textMuted, marginTop: 2 }}>
                {intentRecon.cleanIntents.n} matched · WR {intentRecon.cleanIntents.winRate.toFixed(0)}% · PF {intentRecon.cleanIntents.profitFactor.toFixed(2)}
              </div>
            </div>
            <div style={{ ...cardStyle, borderLeft: `3px solid ${A.red}` }}>
              <div style={{ fontSize: 11, color: A.red, fontWeight: 700 }}>Override Plans (1+ Flag, Matched)</div>
              <div style={{ fontSize: 18, fontWeight: 800, fontFamily: FONT_MONO, marginTop: 2, color: A.red }}>
                {intentRecon.overrideIntents.n ? fmtD(intentRecon.overrideIntents.net) : "—"}
              </div>
              <div style={{ fontSize: 11, fontFamily: FONT_MONO, color: A.textMuted, marginTop: 2 }}>
                {intentRecon.overrideIntents.n} matched · WR {intentRecon.overrideIntents.winRate.toFixed(0)}% · PF {intentRecon.overrideIntents.profitFactor.toFixed(2)}
              </div>
            </div>
          </div>

          <div style={cardStyle}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 700 }}>
                Copied Order Tickets &amp; Checklist Score Log ({intents.length})
              </span>
              {intents.length > 0 && (
                <button type="button" onClick={handleClearIntents} style={{ ...pillBtn(false), color: A.red }}>
                  Clear Log
                </button>
              )}
            </div>
            {intents.length === 0 ? (
              <div style={{ fontSize: 12, color: A.textMuted }}>
                No order plans logged yet. Click the checklist-badged <strong>Copy Plan</strong> button on any chart&apos;s Risk Bar to copy your ticket and automatically record your pre-trade checklist score here.
              </div>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: FONT_MONO, fontSize: 11 }}>
                  <thead>
                    <tr style={{ borderBottom: `1px solid ${A.border}`, color: A.textMuted, textAlign: "left" }}>
                      <th style={{ padding: "5px 6px" }}>Date</th>
                      <th style={{ padding: "5px 6px" }}>Ticker</th>
                      <th style={{ padding: "5px 6px" }}>Score</th>
                      <th style={{ padding: "5px 6px", textAlign: "right" }}>Entry / Stop</th>
                      <th style={{ padding: "5px 6px", textAlign: "right" }}>Risk $</th>
                      <th style={{ padding: "5px 6px" }}>Flags Overridden</th>
                      <th style={{ padding: "5px 6px", textAlign: "right" }}>Matched P&amp;L</th>
                      <th style={{ padding: "5px 4px" }} />
                    </tr>
                  </thead>
                  <tbody>
                    {intentRecon.matches.map(({ intent: it, campaign }) => {
                      const c = toneColor(A, it.tone);
                      const pnl = campaign ? campaign.proc - campaign.cost : null;
                      return (
                        <tr key={it.id} style={{ borderBottom: `1px solid ${A.border}` }}>
                          <td style={{ padding: "5px 6px" }}>{it.date}</td>
                          <td style={{ padding: "5px 6px" }}>
                            <button
                              type="button"
                              onClick={() => onTicker?.(it.ticker)}
                              style={{ background: "transparent", border: "none", padding: 0, color: A.text, fontWeight: 700, fontFamily: FONT_MONO, cursor: "pointer" }}
                            >
                              {it.ticker}
                            </button>
                          </td>
                          <td style={{ padding: "5px 6px", color: c, fontWeight: 700 }}>
                            {it.passed}/{it.total}
                          </td>
                          <td style={{ padding: "5px 6px", textAlign: "right" }}>
                            ${Number(it.entry || 0).toFixed(2)} / ${Number(it.stop || 0).toFixed(2)}
                          </td>
                          <td style={{ padding: "5px 6px", textAlign: "right" }}>{fmtD(it.riskUsd, false)}</td>
                          <td style={{ padding: "5px 6px", color: A.textMuted }}>
                            {(it.failedLabels || []).join(", ") || "✓ Clean"}
                          </td>
                          <td style={{ padding: "5px 6px", textAlign: "right", fontWeight: 700, color: pnl == null ? A.textMuted : pnl >= 0 ? A.green : A.red }}>
                            {pnl == null ? "Pending" : fmtD(pnl)}
                          </td>
                          <td style={{ padding: "5px 4px", textAlign: "right" }}>
                            <button
                              type="button"
                              onClick={() => handleDeleteIntent(it.id)}
                              style={{ background: "transparent", border: "none", color: A.textMuted, cursor: "pointer" }}
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
