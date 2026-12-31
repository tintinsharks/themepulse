#!/usr/bin/env node
// ThemePulse — Intraday Playbook Runner (5 Pacific Time Checkpoints)
//
// Executes the complete ThemePulse intraday playbook against live quotes:
//   1. Tape & Risk Guardrail (SPY/QQQ/IWM, Market Monitor, Leader Damage, Pipeline Staleness)
//   1B. 👑 True Market Leaders (TML) Live Pulse & Breadth Verdict
//   1C. 🔥 Cross-Scanner Leaders, Tight Armed 30m Pivots, Day-0 EP / DE-Ready PEGs, Buyout Pin Quarantine
//   2. 🔥 Surging Live Layers (computeLiveLayerHeat — spots intraday rotations before EOD)
//   3. Druckenmiller ROC² Inflections & Rollovers (flags consumer/housing traps)
//   4. Tuned Preset Queues (Tight Bases 2DT, Early, ★ Go-To, Pullback w/ ROC² + Earnings Guardrails)
//   5. Live 30m Pivot / ORH Tags & Green-Only vsSPY Outperformers
//
// Usage:
//   node scripts/intraday-playbook.mjs            # live quotes if TP_PIN set, skips holidays/weekends
//   node scripts/intraday-playbook.mjs --force    # run even outside market hours / holidays (e.g. test run)
//   node scripts/intraday-playbook.mjs --offline  # force local EOD pipeline data (no network calls)
//   node scripts/intraday-playbook.mjs --no-write # stdout only (do not write reports/)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runZangerScan, isUsMarketHoliday } from "./zanger-scan.mjs";
import { computeDruckenmillerRoc2, isOperatingEquity, zvrFor } from "../src/lead/math.js";
import { buildTier1ConfluenceSetups } from "../src/lead/gotoAnalysis.js";
import { analyze30mPivot, score30mSetup } from "../src/lead/pivot30mMath.js";
import { evaluateExecutionFlags, partitionSurgingLayers } from "../src/lead/executionGuardrails.js";
import { analyzeVcsLatest } from "../src/lead/vcsMath.js";
import { buildConfluenceScan } from "../src/lead/confluenceMath.js";
import { buildPowerFlagsList } from "../src/lead/powerFlagMath.js";
import {
  buildCrossScannerLeaders,
  buildEarningsGuardrails,
  buildTrueMarketLeadersPulse,
  computePipelineStaleness,
  formatEarningsTag,
} from "../src/lead/playbookLeadersMath.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const BASE_URL = (process.env.TP_BASE_URL || "https://themepulse.vercel.app").replace(/\/$/, "");

const HEALTH_RE = /\b(health|biotech|pharma|medtech|medical|oncology|genomics|glp-1|therapeutics|hospital|managed care|diagnostics|life sci)/i;
const isHealthLayer = (l) => HEALTH_RE.test(`${l?.theme || ""} ${l?.name || ""}`);

const fmtPct = (v, d = 1) =>
  typeof v === "number" && Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(d)}%` : "—";
const fmtNum = (v, d = 1, suf = "") =>
  typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(d)}${suf}` : "—";
const fmtSigned = (v, d = 1) =>
  typeof v === "number" && Number.isFinite(v) ? `${v > 0 ? "+" : ""}${Number.isInteger(v) && d === 0 ? v : v.toFixed(d)}` : "—";

export function getPtClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const g = (t) => parts.find((p) => p.type === t)?.value || "";
  const date = `${g("year")}-${g("month")}-${g("day")}`;
  const hour = Number(g("hour"));
  const min = Number(g("minute"));
  const mins = hour * 60 + min;
  const hhmm = `${g("hour")}${g("minute")}`;
  const pretty = `${g("weekday")} ${date} ${g("hour")}:${g("minute")} PT`;
  return { date, weekday: g("weekday"), hour, min, mins, hhmm, pretty };
}

export function getPlaybookPhase(pt) {
  if (pt.mins < 8 * 60) {
    return {
      id: "open-thrust",
      title: "7:05 AM PT · Opening Thrust & 30m ORH",
      focus: "Focus on `Tight Bases (2DT)` and `Early` breaking 30m ORH on `ZVR ≥ 2.0×`, plus green `vsSPY` leaders and newly `🔥 Surging Live` layers.",
    };
  }
  if (pt.mins < 9 * 60 + 30) {
    return {
      id: "mid-morning",
      title: "8:30 AM PT · Mid-Morning Follow-Through",
      focus: "Confirm theme clustering (2+ names firing in the same group), `★ Go-To` + `Fresh` breakouts holding `CR ≥ 65%`, and `🔥 Surging Live` breadth.",
    };
  }
  if (pt.mins < 10 * 60 + 40) {
    return {
      id: "midday-rotation",
      title: "10:00 AM PT · Midday Rotation Radar",
      focus: "Check whether new `🔥 Surging Live` layers are rotating in alongside `ROC²` inflections, and monitor `Leader Damage` for midday distribution.",
    };
  }
  if (pt.mins < 11 * 60 + 55) {
    return {
      id: "afternoon-leaders",
      title: "11:00 AM PT · Afternoon Leaders & Pullbacks",
      focus: "Filter for leaders holding gains (`CR ≥ 65%`, `vsSPY > 0`) and clean `Pullback` entries in positive/neutral `ROC²` layers (skip `ROC² < -15↘` traps).",
    };
  }
  return {
    id: "power-hour",
    title: "12:30 PM PT · Power Hour Close Confirmation",
    focus: "Highest-probability entries: `Tight Bases (2DT)`, `Early`, `Pullback`, and `★ Go-To` holding strong closing range (`CR ≥ 75%`) on `ZVR ≥ 1.5×`.",
  };
}

function formatPivotCell(pv, isOrh = false) {
  if (!pv) return isOrh ? "ORH" : "—";
  const st = pv.state || pv.badge;
  const hasLevels = typeof pv.entry === "number" && typeof pv.stop === "number";
  const levelsStr = hasLevels
    ? ` $${pv.entry.toFixed(2)}/$${pv.stop.toFixed(2)}${typeof pv.riskPct === "number" ? ` (${pv.riskPct.toFixed(1)}%)` : ""}`
    : "";
  const orFlag = pv.orStatus === "ORH_BO" || isOrh;
  if (st === "TRIGGERED") {
    return `${orFlag ? "ORH · " : ""}TRIGGERED${levelsStr}`;
  }
  if (st === "ARMED") {
    return `${orFlag ? "ORH · " : ""}ARMED${levelsStr}`;
  }
  if (orFlag) return "ORH";
  if (st === "PULLBACK") return "PULLBACK";
  return "—";
}

function loadDashboardMeta() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, "public/dashboard_data.json"), "utf8"));
    return Object.fromEntries((raw.stocks || []).map((s) => [s.ticker, s]));
  } catch {
    return {};
  }
}

function formatPivotSigPrefix(pv, isOrh = false) {
  const orFlag = pv?.orStatus === "ORH_BO" || isOrh;
  if (pv?.state === "TRIGGERED") return orFlag ? "ORH+30m-TRIG " : "30m-TRIG ";
  if (pv?.state === "ARMED") return orFlag ? "ORH+30m-ARMED " : "30m-ARMED ";
  if (orFlag) return "ORH ";
  return "";
}

function formatVcsFlag(vcs) {
  if (!vcs || typeof vcs !== "object") return "";
  const score = typeof vcs.score === "number" && Number.isFinite(vcs.score) ? vcs.score : null;
  const breakingOut = Boolean(vcs.breakingOut || vcs.range?.breakingOut);
  const breakoutConfirmed = Boolean(vcs.breakoutConfirmed || vcs.range?.breakoutConfirmed);
  if (breakoutConfirmed) return "⚡VCS BO";
  if (score != null && score >= 80) {
    const days = typeof vcs.daysTight === "number" && vcs.daysTight > 0 ? ` ${vcs.daysTight}d` : "";
    return `VCS ${Math.round(score)}🟢${days}`;
  }
  if (score != null && score >= 60) {
    return `VCS ${Math.round(score)}🔵`;
  }
  if (breakingOut) return "VCS BO";
  return "";
}

export function select30mPivotCandidates(res, now = new Date()) {
  const stockMap = res?.stockMap || {};
  const liveQuotes = res?.liveQuotes || new Map();

  // 1. Top institutional TML candidates (mcap >= 10B, adv >= 100M, rs >= 90, above50, off52 >= -15, top 16)
  const tmlCandidates = [];
  for (const [k, s] of Object.entries(stockMap)) {
    if (!s || !isOperatingEquity(s)) continue;
    const tk = s.ticker || k;
    const mcap = typeof s.market_cap_raw === "number" ? s.market_cap_raw : 0;
    const adv = typeof s.avg_dollar_vol_raw === "number" ? s.avg_dollar_vol_raw : 0;
    const rs = typeof s.rs_rank === "number" ? s.rs_rank : 0;
    if (mcap < 10e9 || adv < 100e6 || rs < 90) continue;

    const q = liveQuotes instanceof Map ? liveQuotes.get(tk) : liveQuotes?.[tk];
    const px = q?.rthPrice ?? q?.price ?? s.px_live ?? s.close ?? s.price;
    if (typeof px !== "number" || !Number.isFinite(px) || px <= 0) continue;

    const sma50Lvl =
      typeof s.sma50_lvl === "number" && s.sma50_lvl > 0
        ? s.sma50_lvl
        : typeof s.close === "number" && s.close > 0 && typeof s.sma50_pct === "number"
          ? s.close / (1 + s.sma50_pct / 100)
          : null;
    const sma50Pct = sma50Lvl ? ((px / sma50Lvl) - 1) * 100 : s.sma50_pct;
    const above50 = typeof sma50Pct === "number" ? sma50Pct > 0 : Boolean(s.above_50ma);
    if (!above50) continue;

    const hi52 = Math.max(s.hi52_lvl || 0, q?.yearHigh || 0) || null;
    const off52 = hi52 ? ((px / hi52) - 1) * 100 : (s.off_52w_high ?? s.pct_from_high);
    if (typeof off52 !== "number" || !Number.isFinite(off52) || off52 < -15) continue;

    tmlCandidates.push({ ticker: tk, rs, mcap });
  }
  tmlCandidates.sort((a, b) => b.rs - a.rs || b.mcap - a.mcap || a.ticker.localeCompare(b.ticker));

  // 2. Confluence APEX candidates (if pre-available or derivable from stockMap)
  let apexTickers = [];
  if (Array.isArray(res?.confluence?.rows)) {
    apexTickers = res.confluence.rows
      .filter((r) => r.conviction === "APEX")
      .slice(0, 8)
      .map((r) => r.t || r.ticker);
  } else if (Object.keys(stockMap).length > 0) {
    try {
      const conf = buildConfluenceScan({
        stockMap,
        layers: res?.layers || [],
        tickerLayer: res?.tickerLayer || {},
        tiers: res?.tiers || null,
        quotes: liveQuotes,
        profiles: res?.profiles || null,
        themes: res?.themes || [],
        allScored: res?.allScored || null,
        now,
      });
      apexTickers = (conf.rows || [])
        .filter((r) => r.conviction === "APEX")
        .slice(0, 8)
        .map((r) => r.t);
    } catch { /* non-fatal */ }
  }

  const ordered = [
    ...tmlCandidates.slice(0, 16).map((c) => c.ticker),
    ...(res?.bestSetups?.tier1 || []).slice(0, 8).map((p) => p.ticker),
    ...(res?.presetScreens?.tightBases?.picks || []).slice(0, 8).map((p) => p.ticker),
    ...(res?.presetScreens?.early?.picks || []).slice(0, 8).map((p) => p.ticker),
    ...(res?.goToAnalysis?.leaders || []).slice(0, 8).map((p) => p.ticker),
    ...apexTickers,
    ...(res?.bestSetups?.coiledWatch || []).slice(0, 8).map((p) => p.ticker),
  ];

  return [...new Set(ordered.filter(Boolean))].slice(0, 48);
}

export async function fetch30mPivots(tickers, token, opts = {}) {
  const orhSet = new Set();
  const pivotByTicker = new Map();
  if (!token || !Array.isArray(tickers) || !tickers.length) {
    return { orhSet, pivotByTicker };
  }

  // Support either options object or legacy Map (priceByTicker) as 3rd argument
  const isMapArg = opts instanceof Map;
  const priceByTicker = isMapArg ? opts : (opts?.priceByTicker || new Map());
  const stockMap = isMapArg ? {} : (opts?.stockMap || {});
  const baseUrl = (isMapArg ? BASE_URL : (opts?.baseUrl || BASE_URL)).replace(/\/$/, "");
  const fetchFn = isMapArg ? globalThis.fetch : (opts?.fetchImpl || globalThis.fetch);

  const list = [...new Set(tickers.filter(Boolean))].slice(0, 48);
  const chunks = [];
  for (let i = 0; i < list.length; i += 24) {
    chunks.push(list.slice(i, i + 24));
  }

  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const r = await fetchFn(
          `${baseUrl}/api/ohlc?tickers=${encodeURIComponent(chunk.join(","))}&interval=30m&range=5d`,
          {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(15000),
          }
        );
        if (!r?.ok) return;
        const d = await r.json().catch(() => null);
        const byTk = d?.items || d?.tickers || d?.data || {};
        for (const tk of chunk) {
          const entry = byTk[tk];
          const bars = Array.isArray(entry) ? entry : entry?.bars;
          if (!Array.isArray(bars) || !bars.length) continue;

          const stock =
            stockMap instanceof Map ? (stockMap.get(tk) || {}) : (stockMap?.[tk] || {});
          const livePrice =
            priceByTicker instanceof Map ? priceByTicker.get(tk) : priceByTicker?.[tk];
          const adr20 =
            typeof stock.adr20 === "number" && Number.isFinite(stock.adr20)
              ? stock.adr20
              : typeof stock.adr_pct === "number" && Number.isFinite(stock.adr_pct)
                ? stock.adr_pct
                : undefined;

          const analysis = analyze30mPivot(bars, { livePrice, adr20 });
          if (!analysis?.ok) continue;

          const orStatus = analysis.openingRange?.status || null;
          if (orStatus === "ORH_BO") orhSet.add(tk);

          const scored = score30mSetup(analysis, stock);
          const p = analysis.pivot || {};
          pivotByTicker.set(tk, {
            state: p.state || null,
            badge: scored.badge,
            score: scored.score,
            actionable: scored.actionable,
            entry: p.entry ?? null,
            stop: p.stop ?? null,
            riskPct: p.riskPct ?? null,
            target2R: p.target2R ?? null,
            distToEntryPct: p.distToEntryPct ?? null,
            orStatus,
            summary: analysis.summary || "",
          });
        }
      } catch { /* non-fatal */ }
    })
  );

  return { orhSet, pivotByTicker };
}

export async function fetchDailyVcsMap(
  tickers,
  token,
  {
    priceByTicker = new Map(),
    zvrByTicker = new Map(),
    baseUrl = BASE_URL,
    fetchImpl = globalThis.fetch,
  } = {}
) {
  const vcsByTicker = new Map();
  if (!token || !Array.isArray(tickers) || !tickers.length) {
    return vcsByTicker;
  }

  const resolvedBase = (baseUrl || BASE_URL).replace(/\/$/, "");
  const fetchFn = fetchImpl || globalThis.fetch;
  const list = [...new Set(tickers.filter(Boolean))].slice(0, 48);
  const chunks = [];
  for (let i = 0; i < list.length; i += 24) {
    chunks.push(list.slice(i, i + 24));
  }

  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const r = await fetchFn(
          `${resolvedBase}/api/ohlc?tickers=${encodeURIComponent(chunk.join(","))}&interval=1d`,
          {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(15000),
          }
        );
        if (!r?.ok) return;
        const d = await r.json().catch(() => null);
        const byTk = d?.items || d?.tickers || d?.data || {};
        for (const tk of chunk) {
          const entry = byTk[tk];
          const bars = Array.isArray(entry) ? entry : entry?.bars;
          if (!Array.isArray(bars) || !bars.length) continue;

          const livePrice =
            priceByTicker instanceof Map ? priceByTicker.get(tk) : priceByTicker?.[tk];
          const liveZvr =
            zvrByTicker instanceof Map ? zvrByTicker.get(tk) : zvrByTicker?.[tk];

          const vcs = analyzeVcsLatest(bars, { livePrice, liveZvr });
          if (vcs?.ok) {
            vcsByTicker.set(tk, vcs);
          }
        }
      } catch { /* non-fatal */ }
    })
  );

  return vcsByTicker;
}

export function evaluateScanExecutionGate(res, { halfDay = false } = {}) {
  const mq = res?.market || null;
  const idxs = Array.isArray(mq?.indices) ? mq.indices : [];
  const mm = mq?.monitor || (mq?.decision || mq?.score != null ? mq : null);
  const damaged = Array.isArray(res?.leaderDamage?.damagedLeaders) ? res.leaderDamage.damagedLeaders : [];
  const holdRate = res?.delta?.holdRate || null;

  const belowMajorMas = idxs.length > 0 && idxs.filter((i) => /below/i.test(i.maStatus || "")).length >= 2;
  const decisionUpper = mm?.decision ? String(mm.decision).toUpperCase() : null;
  const scoreNum = typeof mm?.score === "number" ? mm.score : null;
  const isSquatTape = (holdRate?.totalToday ?? 0) >= 5 && typeof holdRate?.pct === "number" && holdRate.pct < 45;
  const isBuyFreeze = damaged.length >= 8;
  const isRedLight = Boolean(
    decisionUpper === "NO" ||
    (scoreNum != null && scoreNum < 55) ||
    isSquatTape ||
    (decisionUpper == null && scoreNum == null && belowMajorMas)
  );
  const isCautionPilot = !isBuyFreeze && !isRedLight && (decisionUpper === "CAUTION" || (scoreNum != null && scoreNum < 70) || belowMajorMas);

  const powerHourLabel = halfDay ? "9:30 AM PT / 12:30 PM ET (Half-Day)" : "12:30 PM PT / 3:30 PM ET";
  const eodCheckLabel = halfDay ? "9:45 AM PT" : "12:45 PM PT";

  let posture = "GO";
  let banner = "";
  if (isBuyFreeze) {
    posture = "BUY_FREEZE";
    banner = `🚨 **EXECUTION GATE: BUY FREEZE** (Leader Damage ${damaged.length} ≥ 8) — Freeze all new buys, tighten stops, wait for ${powerHourLabel} or stay cash.`;
  } else if (isRedLight) {
    posture = "RED_LIGHT";
    const reasons = [];
    if (isSquatTape) reasons.push(`Hold Rate ${holdRate.pct}% < 45%`);
    if (decisionUpper === "NO" || (scoreNum != null && scoreNum < 55)) reasons.push(`Gate ${decisionUpper || "NO"} ${scoreNum ?? "—"}/100`);
    else if (belowMajorMas && decisionUpper == null) reasons.push("≥2 Indexes < 50/200d");
    const reasonStr = reasons.length ? ` (${reasons.join(" · ")})` : "";
    banner = `🔴 **EXECUTION GATE: RED LIGHT**${reasonStr} — **NO thin-vol (\`ZVR < 1.3×\`) morning buys** · Half-size pilot (\`$25K–$40K\`, \`$750\` risk) ONLY on **Tier-1 Best Setups with \`ZVR ≥ 1.3×\` & \`CR ≥ 75%\`** (skip gaps \`Opn% ≥ +2%\`); all else wait for **${powerHourLabel}** (\`CR ≥ 75%\`, \`ZVR ≥ 1.3×\`) or cash · **${eodCheckLabel}**: Cut Day 1–5 EOD squats (\`CR < 25%\`).`;
  } else if (isCautionPilot) {
    posture = "CAUTION_PILOT";
    banner = `🟡 **EXECUTION GATE: CAUTION PILOT ONLY** — Half-size (\`$25K–$40K\`, \`$750\` risk, stop \`≤ -3.5%\`) ONLY if **ALL 3** pass: **A+ Go-To + Top-10 Layer + \`ZVR ≥ 1.5×\` & \`CR ≥ 70%\`** (skip gaps \`Opn% ≥ +2%\`; else **0 size**).`;
  } else {
    posture = "GO";
    banner = `🟢 **EXECUTION GATE: GO** — Full size allowed (\`$40K–$100K\`, \`$1,500\` std / \`$2,000\` max risk, \`-5.0%\` hard stop cap).`;
  }

  return {
    posture,
    isBuyFreeze,
    isRedLight,
    isCautionPilot,
    isSquatTape,
    belowMajorMas,
    leaderDamageCount: damaged.length,
    holdRate,
    powerHourLabel,
    eodCheckLabel,
    banner,
  };
}

export function buildMarkdown({
  pt,
  phase,
  res,
  orhSet = new Set(),
  pivotByTicker = new Map(),
  vcsByTicker = new Map(),
  now = new Date(),
  variant = "playbook",
  brokerState = null,
  halfDay = false,
}) {
  const isCombined = variant === "combined";
  const lines = [];
  const dashMeta = loadDashboardMeta();
  const spyChg = typeof res.spyChg === "number" && Number.isFinite(res.spyChg) ? res.spyChg : null;
  const stockMap = res.stockMap || {};
  const liveQuotes = res.liveQuotes || new Map();
  const tickerLayer = res.tickerLayer || {};
  const layers = res.layers || [];

  const effectiveOrhSet = new Set(orhSet instanceof Set ? orhSet : []);
  if (pivotByTicker instanceof Map) {
    for (const [tk, pv] of pivotByTicker.entries()) {
      if (pv?.orStatus === "ORH_BO" || pv?.openingRange?.status === "ORH_BO") {
        effectiveOrhSet.add(tk);
      }
    }
  }

  // Synthesize core playbook intelligence
  const staleness = computePipelineStaleness(res.pipelineLastRun || res.pipelineDate, now);
  const earningsGuardrails = buildEarningsGuardrails({ stockMap, tickerLayer });
  const tmlPulse = buildTrueMarketLeadersPulse({
    stockMap,
    liveQuotes,
    tickerLayer,
    layers,
    profiles: res.profiles || null,
    pivotByTicker,
    vcsByTicker,
    spyChg,
    earningsGuardrails,
    now,
  });
  const crossLeaders = buildCrossScannerLeaders({
    stockMap,
    liveQuotes,
    layers,
    tickerLayer,
    tiers: res.tiers || null,
    profiles: res.profiles || null,
    themes: res.themes || [],
    allScored: res.allScored || null,
    epSignals: res.epSignals || null,
    pegSetups: res.pegSetups || null,
    historicalEarningsMovers: res.historicalEarningsMovers || null,
    pivotByTicker,
    vcsByTicker,
    earningsGuardrails,
    now,
  });

  const quarantinedPins = new Set((crossLeaders.buyoutPins || []).map((p) => p.ticker));

  const scoredByTicker = new Map();
  for (const r of res.allScored || []) {
    if (r?.ticker) scoredByTicker.set(r.ticker, r);
  }
  for (const r of res.goToAnalysis?.leaders || []) {
    if (r?.ticker && !scoredByTicker.has(r.ticker)) scoredByTicker.set(r.ticker, r);
  }

  const layerByNameTheme = new Map();
  for (const l of layers) {
    const d2 = computeDruckenmillerRoc2(l);
    layerByNameTheme.set(`${l.theme}|${l.name}`, { l, d2 });
  }
  const getLayerMeta = (row) => {
    const k = `${row.theme}|${row.layer}`;
    const hit = layerByNameTheme.get(k);
    if (hit) return hit;
    const tl = tickerLayer?.[row.ticker];
    if (tl) return { l: tl, d2: computeDruckenmillerRoc2(tl) };
    return null;
  };
  const getLayerKey = (row, lm) =>
    lm?.l?.key ||
    (lm?.l?.theme && lm?.l?.name ? `${lm.l.theme}|${lm.l.name}` : null) ||
    (row?.theme && row?.layer ? `${row.theme}|${row.layer}` : null);

  const headingPrefix = isCombined ? "ThemePulse Combined Intraday Scan" : "ThemePulse Intraday Playbook";
  const execGate = evaluateScanExecutionGate(res, { halfDay });
  lines.push(`# ${headingPrefix} — ${phase.title}`);
  lines.push(
    `_${pt.pretty} · ET: ${res.stamp?.pretty || ""} · Mode: **${res.mode}** · Pipeline: ${res.pipelineDate || staleness.pipelineDate || "—"} (${res.pipelineSource || "local"})_`
  );
  if (halfDay) {
    lines.push("");
    lines.push("> ⏰ **NYSE Half-Day Early Close** — Regular session closes at **1:00 PM ET / 10:00 AM PT** today.");
  }
  lines.push("");
  lines.push(`> ${execGate.banner}`);
  if (staleness.stale) {
    lines.push("");
    lines.push(`> ⚠️ **${staleness.label}** — refresh pipeline before sizing entries.`);
  }
  lines.push("");
  lines.push(`> **Phase Focus**: ${phase.focus}`);
  lines.push("");

  // 1. Tape & Risk Guardrail (plus Platform Overview in combined mode)
  lines.push(isCombined ? "## 1. Platform Overview, Market Tape & Risk Guardrails" : "## 1. Market Tape & Risk Guardrail");
  const idxs = res.market?.indices || [];
  const mq = res.market;
  const futures = Array.isArray(mq?.futures) ? mq.futures : [];
  if (isCombined && futures.length) {
    lines.push(
      `- **Futures & Macro**: ${futures
        .map((f) => `${f.name} ${f.changePct != null ? fmtPct(f.changePct, 2) : "—"}`)
        .join(" · ")}`
    );
  }
  if (idxs.length) {
    if (isCombined) {
      lines.push("");
      lines.push("| Index | Price | Chg% | CR% | MA Posture |");
      lines.push("|-------|------:|-----:|----:|------------|");
      for (const i of idxs) {
        lines.push(
          `| **${i.ticker}** (${i.name}) | ${i.price != null ? i.price.toFixed(2) : "—"} | ${i.change != null ? fmtPct(i.change, 2) : "—"} | ${i.cr != null ? `${i.cr}%` : "—"} | ${i.maStatus || "—"} |`
        );
      }
      lines.push("");
    } else {
      const idxStr = idxs
        .map((i) => `**${i.ticker}** ${fmtPct(i.change)} (CR ${i.cr != null ? `${i.cr}%` : "—"}${i.maStatus ? ` · ${i.maStatus}` : ""})`)
        .join(" · ");
      lines.push(`- **Indices**: ${idxStr}`);
    }
  }
  const mm = mq?.monitor || (mq?.decision || mq?.score != null ? mq : null);
  const { isRedLight, isCautionPilot, powerHourLabel } = execGate;
  if (mm) {
    const vixStr = mq?.vix?.price != null ? ` · **VIX** ${mq.vix.price.toFixed(2)} (${fmtPct(mq.vix.change)})` : "";
    const tnxStr = mq?.tnx?.price != null ? ` · **10Y** ${mq.tnx.price.toFixed(2)}%` : "";
    const gateTag = isRedLight
      ? ` 🔴 **RED LIGHT — NO THIN-VOL MORNING BUYS (Tier-1 \`ZVR ≥ 1.3×\` & \`CR ≥ 75%\` half-size pilot only; else ${powerHourLabel})**`
      : isCautionPilot
        ? " 🟡 **CAUTION PILOT MODE — Half-size A+ 30m ORH OK (`ZVR ≥ 1.5×`, `CR ≥ 70%`); skip morning gaps (`Opn% ≥ +2%`)**"
        : "";
    lines.push(
      `- **Market Gate**: **${mm.decision || "—"}** (${mm.score ?? "—"}/100 · ${mm.regime || "—"} · Size: ${mm.positionSize || "—"})${vixStr}${tnxStr} · **Breakouts**: ${res.breakoutCount ?? 0} · **All Movers**: ${res.moverCount ?? 0}${gateTag}`
    );
  } else if (isRedLight) {
    lines.push(`- **Market Gate**: 🔴 **RED LIGHT (Major Indexes Below 50d/200d)** — NO THIN-VOL MORNING BUYS (Tier-1 \`ZVR ≥ 1.3×\` & \`CR ≥ 75%\` half-size pilot only; else ${powerHourLabel})`);
  }
  if (isCombined && Array.isArray(mq?.commentary) && mq.commentary.length) {
    for (const c of mq.commentary) {
      if (/^(Market Quality |Index action: )/.test(c)) continue;
      lines.push(`- **Platform Breadth**: ${c}`);
    }
  }
  const damaged = res.leaderDamage?.damagedLeaders || [];
  if (damaged.length) {
    const alarm = damaged.length >= 8 ? " 🚨 **ELEVATED DISTRIBUTION — TIGHTEN STOPS / AVOID CHASING**" : "";
    const shownDamaged = isCombined ? damaged : damaged.slice(0, 6);
    lines.push(
      `- **Leader Damage (${damaged.length})**${alarm}: ${shownDamaged
        .map((d) => `**${d.ticker}** ${fmtPct(d.chg)} (ZVR ${fmtNum(d.zvr, 1, "x")}, CR ${d.cr ?? "—"}%${isCombined ? `, RS ${d.rs}` : ""})`)
        .join(", ")}`
    );
  } else {
    lines.push("- **Leader Damage**: **0** (clean tape — no institutional distribution)");
  }
  if (isCombined && brokerState) {
    lines.push("");
    lines.push(`### Broker-Verified Positions & Cooldown Guardrail (${brokerState.account || "Z30-271367"})`);
    if (!brokerState.synced) {
      lines.push(
        "- **Active Positions**: _Not synced yet — paste your current broker positions (or report entries/exits) to populate `reports/active-positions.json`. ThemePulse web portfolio/watchlist is ignored._"
      );
    } else {
      const capTag = brokerState.atCap
        ? `🛑 **AT ${brokerState.maxPos}-POSITION CAP — ONE-OUT BEFORE ONE-IN**`
        : `✅ **${brokerState.slotsRemaining} of ${brokerState.maxPos} equity slots open**`;
      const cashStr =
        brokerState.cash != null
          ? ` · Cash: **$${Math.round(brokerState.cash).toLocaleString("en-US")}**${brokerState.cashPct != null ? ` (${brokerState.cashPct.toFixed(1)}%)` : ""}`
          : "";
      lines.push(
        `- **Open Equity Positions**: **${brokerState.openCount} / ${brokerState.maxPos}** (${capTag})${cashStr}${brokerState.asOf ? ` · _Synced ${brokerState.asOf}_` : ""}`
      );
      if (brokerState.rows?.length) {
        lines.push("");
        lines.push("| Ticker | Sh | Avg Cost | Live Px | Day% | CR% | Unrl P&L | Stop (Dist) | Flags |");
        lines.push("|--------|---:|---------:|--------:|-----:|----:|---------:|-------------|-------|");
        for (const r of brokerState.rows) {
          const pxStr = r.livePrice != null ? `$${r.livePrice.toFixed(2)}` : "—";
          const avgStr = r.avgCost != null ? `$${r.avgCost.toFixed(2)}` : "—";
          const crStr = r.cr != null ? `${r.cr}%` : "—";
          const pnlStr =
            r.pnlPct != null
              ? `${fmtPct(r.pnlPct)}${r.pnlUsd != null ? ` (${r.pnlUsd >= 0 ? "+" : "-"}$${Math.abs(Math.round(r.pnlUsd)).toLocaleString("en-US")})` : ""}`
              : "—";
          const stopStr =
            r.stop != null
              ? `$${r.stop.toFixed(2)}${r.distToStopPct != null ? ` (${r.distToStopPct >= 0 ? "-" : "+"}${Math.abs(r.distToStopPct).toFixed(1)}%)` : ""}`
              : "—";
          const flagStr = r.alerts?.length ? r.alerts.join(" · ") : "OK";
          lines.push(
            `| **${r.ticker}** | ${r.shares ?? "—"} | ${avgStr} | ${pxStr} | ${r.dayChg != null ? fmtPct(r.dayChg) : "—"} | ${crStr} | ${pnlStr} | ${stopStr} | ${flagStr} |`
          );
        }
      }
      if (brokerState.optionRows?.length) {
        const optVal = brokerState.optionRows.reduce((acc, o) => acc + (o.currentValue ?? 0), 0);
        lines.push("");
        lines.push(
          `- **Open Options (${brokerState.optionRows.length} contracts · Mkt Val $${Math.round(optVal).toLocaleString("en-US")})**:`
        );
        lines.push("");
        lines.push("| Contract | Cts | Underlying Live | Moneyness | DTE | Mkt Val | Total P&L | Flags |");
        lines.push("|----------|----:|-----------------|----------:|----:|--------:|-----------|-------|");
        for (const o of brokerState.optionRows) {
          const uStr =
            o.underlyingPx != null
              ? `$${o.underlyingPx.toFixed(2)} (${o.underlyingChg != null ? fmtPct(o.underlyingChg) : "—"})`
              : "—";
          const mStr =
            o.moneynessPct != null
              ? `${o.moneynessPct >= 0 ? "+" : ""}${o.moneynessPct.toFixed(1)}% ${o.moneynessPct >= 0 ? "ITM" : "OTM"}`
              : "—";
          const valStr = o.currentValue != null ? `$${o.currentValue.toFixed(0)}` : "—";
          const pnlStr =
            o.totalPnl != null
              ? `${o.totalPnl >= 0 ? "+" : "-"}$${Math.abs(Math.round(o.totalPnl)).toLocaleString("en-US")}${o.totalPnlPct != null ? ` (${o.totalPnlPct.toFixed(0)}%)` : ""}`
              : "—";
          const flagStr = o.alerts?.length ? o.alerts.join(" · ") : "OK";
          lines.push(
            `| **${o.contract}** | ${o.contracts ?? "—"} | ${uStr} | ${mStr} | ${o.dte != null ? `${o.dte}d` : "—"} | ${valStr} | ${pnlStr} | ${flagStr} |`
          );
        }
      }
    }
    if (brokerState.washoutCooldowns?.length) {
      lines.push(
        `- **🚫 10-Day Post-Loss Washout Cooldown**: ${brokerState.washoutCooldowns
          .map((c) => `**${c.ticker}** (stopped ${c.exitDate}, ${c.daysRemaining}d left)`)
          .join(" · ")}`
      );
    }
    if (brokerState.twoStrikeCooldown?.length) {
      lines.push(
        `- **🚫 2-Strike 0-Win Cooldown (30d)**: ${brokerState.twoStrikeCooldown.map((t) => `\`${t}\``).join(", ")}`
      );
    }
  } else if (isCombined && res.portfolioAlerts?.alerts?.length) {
    lines.push(
      `- **Portfolio Alerts**: ${res.portfolioAlerts.alerts
        .slice(0, 8)
        .map((a) => {
          const tagStr = Array.isArray(a.tags) ? a.tags.map((t) => t.label).filter(Boolean).join(", ") : "";
          return `**${a.ticker}** (${a.list}${tagStr ? `, ${tagStr}` : ""}${a.chg != null ? `, ${fmtPct(a.chg)}` : ""})`;
        })
        .join(" · ")}`
    );
  }
  if (isCombined && !brokerState && res.portfolioEarnings?.length) {
    lines.push(
      `- **Upcoming Earnings (Next 10d)**: ${res.portfolioEarnings
        .slice(0, 8)
        .map((e) => `**[${e.list}] ${e.ticker}** ${e.days === 0 ? "Today" : `in ${e.days}d`}${e.timing ? ` (${e.timing})` : ""}`)
        .join(" · ")}`
    );
  }
  lines.push("");

  // 1A. 🔥 Zanger Breakouts, Volume Movers & EP Gap-and-Go (Combined mode)
  const zangerMovers = res.zangerMovers || [];
  const epMovers = res.epMovers || [];
  if (isCombined) {
    lines.push("## 1A. 🔥 Zanger Breakouts, Intraday Volume Movers & EP Gap-and-Go");
    if (!zangerMovers.length) {
      lines.push("_No stocks currently pass Zanger, Stockbee 4%/$, Qullamaggie breakout, or ZVR ≥ 1.5× volume surge criteria._");
    } else {
      lines.push("| Signal | Ticker | Theme · Layer | ADR | Chg% | ZVR | CR% | RS | EPS | Off 52wH | Score |");
      lines.push("|--------|--------|---------------|----:|-----:|----:|----:|---:|----:|---------:|------:|");
      for (const m of zangerMovers.slice(0, 20)) {
        const newTag = m.isNew ? "🆕 " : "";
        const sig = `${newTag}${m.breakoutTypes?.length ? `🔥 ${m.breakoutTypes.join("+")}` : m.rsl ? "🔵 RSL" : "⚡ VOL"}`;
        const tierBadge = m.tier === "lead" ? " ⭐" : m.tier === "emerg" ? " 🌱" : "";
        const erTag = m.earningsDays != null && m.earningsDays >= 0 && m.earningsDays <= 5 ? ` ⚠️ER${m.earningsDays}d` : "";
        const epsStr = m.eps != null ? `${m.eps}${m.epsAccel ? "▲" : ""}` : "—";
        lines.push(
          `| ${sig} | **${m.ticker}**${tierBadge}${erTag} | ${m.theme} · ${m.layer} | ${m.adr != null ? `${m.adr.toFixed(1)}%` : "—"} | ${fmtPct(m.chg)} | **${m.zvr != null ? `${m.zvr.toFixed(2)}×` : "—"}** | ${m.cr != null ? `${m.cr}%` : "—"} | ${m.rs ?? "—"} | ${epsStr} | ${fmtPct(m.off52)} | ${m.score != null ? m.score.toFixed(1) : "—"} |`
        );
      }
      if (res.delta?.fadedBreakouts?.length) {
        lines.push("");
        lines.push(
          `- **Faded / Squatted since prior scan**: ${res.delta.fadedBreakouts
            .map((f) => `**${f.ticker}** (${fmtPct(f.chg)}, ${f.reason})`)
            .join(" · ")}`
        );
      }
      lines.push("");
      lines.push("### Catalyst Check (Top Zanger Movers)");
      for (const m of zangerMovers.slice(0, 8)) {
        const hlMap = res.headlines || {};
        const liveH = hlMap instanceof Map ? hlMap.get(m.ticker) : hlMap[m.ticker];
        const items = liveH?.length ? liveH.map((h) => `${h.title}${h.source ? ` _(${h.source})_` : ""}`) : m.pipelineNews;
        lines.push(
          `- **${m.ticker}** (${m.theme} · ${m.layer}, ${fmtPct(m.chg)}, ZVR ${m.zvr != null ? `${m.zvr.toFixed(2)}×` : "—"}, RS ${m.rs ?? "—"}): ${items?.length ? items.join(" | ") : "_No live headline returned — run catalyst check_"}`
        );
      }
    }
    if (epMovers.length) {
      lines.push("");
      lines.push("### EP / Gap-and-Go Movers");
      for (const e of epMovers.slice(0, 8)) {
        const volStr = e.volume >= 1e6 ? `${(e.volume / 1e6).toFixed(1)}M` : e.volume >= 1e3 ? `${Math.round(e.volume / 1e3)}K` : String(e.volume || "—");
        lines.push(`- **[${e.category}] ${e.ticker}** ${fmtPct(e.chg)} (vol ${volStr})${e.headline ? ` — ${e.headline}` : ""}`);
      }
    }
    lines.push("");
  }

  // 1B. 👑 True Market Leaders (TML) Live Pulse
  if (tmlPulse.breadth.total > 0) {
    lines.push("## 1B. 👑 True Market Leaders (TML) Live Pulse");
    lines.push(
      `**TML Breadth (${tmlPulse.breadth.verdict})**: ${tmlPulse.breadth.green}/${tmlPulse.breadth.total} green (${tmlPulse.breadth.pctGreen}%) · CR ≥ 65%: ${tmlPulse.breadth.pctCr65}% · Med vsSPY: ${fmtPct(tmlPulse.breadth.medianVsSpy)} (Non-Health: ${tmlPulse.nonHealthBreadth.green}/${tmlPulse.nonHealthBreadth.total}, ${tmlPulse.nonHealthBreadth.pctGreen}%)`
    );
    lines.push("");
    const topTmlNonHealth = tmlPulse.nonHealth.slice(0, 12);
    if (topTmlNonHealth.length) {
      lines.push("| Ticker | Theme · Layer | Px | Chg% | vsSPY | ZVR | CR | RS/EPS | 30m Pivot | Flags |");
      lines.push("|--------|---------------|---:|-----:|------:|----:|---:|-------:|-----------|-------|");
      for (const r of topTmlNonHealth) {
        const pvCell = formatPivotCell(r.pivot || pivotByTicker.get(r.ticker), effectiveOrhSet.has(r.ticker));
        const vcsFlag = formatVcsFlag(r.vcs || (vcsByTicker instanceof Map ? vcsByTicker.get(r.ticker) : vcsByTicker?.[r.ticker]));
        const flags = [
          r.erTag,
          vcsFlag,
          r.roc2 != null && r.roc2 <= -15 ? "⚠️ ROC²↘" : "",
        ].filter(Boolean).join(" · ") || "—";
        lines.push(
          `| **${r.ticker}** | ${r.theme} · ${r.layer} | ${r.px != null ? `$${r.px.toFixed(2)}` : "—"} | ${fmtPct(r.chg)} | ${fmtPct(r.vsSpy)} | ${fmtNum(r.zvr, 1, "×")} | ${r.cr != null ? `${r.cr}%` : "—"} | ${r.rs ?? "—"}/${r.eps ?? "—"} | ${pvCell} | ${flags} |`
        );
      }
      lines.push("");
    }
    if (tmlPulse.health.length) {
      lines.push(
        `- **Healthcare/Biotech TMLs**: ${tmlPulse.health
          .slice(0, 6)
          .map((r) => `**${r.ticker}** (${r.layer}, ${fmtPct(r.chg)}, RS ${r.rs}${r.erTag ? `, ${r.erTag}` : ""})`)
          .join(" · ")}`
      );
    }
    if (topTmlNonHealth.length) {
      lines.push(`- **Quick Copy (TMLs)**: \`${topTmlNonHealth.map((r) => r.ticker).join(",")}\``);
    }
    lines.push("");
  }

  // 1C. 🔥 Cross-Scanner Leaders, Armed 30m Pivots & Specialist Triggers
  const hasCrossSection =
    crossLeaders.nonHealth.length > 0 ||
    crossLeaders.health.length > 0 ||
    crossLeaders.armedPivots.length > 0 ||
    (crossLeaders.vcsCoiled || []).length > 0 ||
    crossLeaders.epDay0.length > 0 ||
    crossLeaders.deReady.length > 0 ||
    crossLeaders.pegWatch.length > 0 ||
    crossLeaders.buyoutPins.length > 0;

  if (hasCrossSection) {
    lines.push("## 1C. 🔥 Cross-Scanner Leaders, Armed 30m Pivots & Specialist Triggers");
    const topCrossNonHealth = crossLeaders.nonHealth.slice(0, 8);
    if (topCrossNonHealth.length) {
      lines.push("| Ticker | Scans (Fam) | Grade / Conf | Px | Chg% | ZVR | CR | RS | Lyr / ROC² | 30m Pivot | Flags |");
      lines.push("|--------|-------------|--------------|---:|-----:|----:|---:|---:|------------|-----------|-------|");
      for (const r of topCrossNonHealth) {
        const sc = scoredByTicker.get(r.ticker);
        const hitsPreview = r.hits.slice(0, 4).join("+") + (r.hits.length > 4 ? `+${r.hits.length - 4}` : "");
        const scansCell = `${r.familyCount}F: ${hitsPreview}`;
        const gradeConf = [
          sc?.grade ? `${sc.grade} ${sc.aPlusScore ?? ""}`.trim() : null,
          r.conviction || null,
          `M${Math.round(r.metaScore)}`,
        ].filter(Boolean).join(" · ");
        const lyrRoc = `${r.layerRs ?? "—"} / ${r.roc2 != null ? fmtSigned(r.roc2, 0) : "—"}`;
        const pvCell = formatPivotCell(r.pivot || pivotByTicker.get(r.ticker), effectiveOrhSet.has(r.ticker));
        const vcsFlag = formatVcsFlag(r.vcs || (vcsByTicker instanceof Map ? vcsByTicker.get(r.ticker) : vcsByTicker?.[r.ticker]));
        const flags = [
          r.nextLeader ? "NextLead" : "",
          vcsFlag,
          r.erTag,
          r.roc2 != null && r.roc2 <= -15 ? "⚠️ ROC²↘" : "",
        ].filter(Boolean).join(" · ") || "—";
        lines.push(
          `| **${r.ticker}** | ${scansCell} | ${gradeConf} | ${r.px != null ? `$${r.px.toFixed(2)}` : "—"} | ${fmtPct(r.chg)} | ${fmtNum(r.zvr, 1, "×")} | ${r.cr != null ? `${r.cr}%` : "—"} | ${r.rs ?? "—"} | ${lyrRoc} | ${pvCell} | ${flags} |`
        );
      }
      lines.push("");
    }
    if (crossLeaders.health.length) {
      lines.push(
        `- **Healthcare/Biotech Cross-Scanner Leaders**: ${crossLeaders.health
          .slice(0, 5)
          .map((r) => `**${r.ticker}** (${r.familyCount}F${r.conviction ? ` ${r.conviction}` : ""}, M${Math.round(r.metaScore)}, ${fmtPct(r.chg)}, RS ${r.rs}${r.erTag ? `, ${r.erTag}` : ""})`)
          .join(" · ")}`
      );
    }
    if (crossLeaders.armedPivots.length) {
      lines.push(
        `- **🎯 Tight Armed / Triggered 30m Pivots (\`<= 2.0%\` risk)**: ${crossLeaders.armedPivots
          .map((p) => {
            const rawPv = pivotByTicker.get(p.ticker);
            const orStatus = rawPv?.orStatus || rawPv?.openingRange?.status || "—";
            const erTxt = p.erTag ? ` · ${p.erTag}` : "";
            return `**${p.ticker}** (${p.badge || p.state} $${p.entry != null ? p.entry.toFixed(2) : "—"} / Stop $${p.stop != null ? p.stop.toFixed(2) : "—"} · ${p.riskPct != null ? `${p.riskPct.toFixed(1)}%` : "—"} · OR ${orStatus}${erTxt})`;
          })
          .join(" · ")}`
      );
    }
    if (crossLeaders.epDay0.length || crossLeaders.deReady.length || crossLeaders.pegWatch.length) {
      if (crossLeaders.epDay0.length) {
        lines.push(
          `- **⚡ Specialist Triggers — Day-0 EP / BGU**: ${crossLeaders.epDay0
            .slice(0, 5)
            .map((e) => `**${e.ticker}** (${e.kind} ${e.status}, Gap ${fmtPct(e.gapPct)}, ZVR ${fmtNum(e.zvr, 1, "×")}, CR ${e.cr ?? "—"}%${e.stop != null ? `, Stop $${e.stop.toFixed(2)}` : ""}${e.erTag ? `, ${e.erTag}` : ""})`)
            .join(" · ")}`
        );
      }
      if (crossLeaders.deReady.length) {
        lines.push(
          `- **⚡ Specialist Triggers — DE-Ready PEG**: ${crossLeaders.deReady
            .map((d) => {
              const pat = d.fullPattern || (d.pattern && d.pattern !== "DE READY" ? d.pattern : "");
              return `**${d.ticker}** (DE-READY${pat ? ` ${pat}` : ""}, Day ${d.daysSince ?? "—"}, Gap ${fmtPct(d.gapPct)}${d.deTrigger != null ? `, Trig $${d.deTrigger.toFixed(2)}` : ""}${d.stop != null ? ` / Stop $${d.stop.toFixed(2)}` : ""}${d.erTag ? `, ${d.erTag}` : ""})`;
            })
            .join(" · ")}`
        );
      } else if (crossLeaders.pegWatch.length) {
        lines.push(
          `- **⚡ Specialist Watch — Consolidating PEGs**: ${crossLeaders.pegWatch
            .slice(0, 3)
            .map((d) => `**${d.ticker}** (${d.pattern}, Day ${d.daysSince ?? "—"}, Gap ${fmtPct(d.gapPct)}, RS ${d.rs ?? "—"}${d.erTag ? `, ${d.erTag}` : ""})`)
            .join(" · ")}`
        );
      }
    }
    if (crossLeaders.buyoutPins.length) {
      const mnaFirst = [...crossLeaders.buyoutPins].sort((a, b) => {
        const aMna = /M&A|buyout/i.test(a.reason || "") ? 1 : 0;
        const bMna = /M&A|buyout/i.test(b.reason || "") ? 1 : 0;
        return bMna - aMna;
      });
      const shown = mnaFirst.slice(0, 8);
      const extra = mnaFirst.length - shown.length;
      lines.push(
        `- **🚫 Quarantined Buyout Pins (Skipped)**: ${shown
          .map((p) => `**${p.ticker}** — ${p.reason}${p.chg != null ? ` (${fmtPct(p.chg)}${p.zvr != null ? `, ZVR ${p.zvr.toFixed(1)}×` : ""})` : ""}`)
          .join(" · ")}${extra > 0 ? ` · _(+${extra} more pinned)_` : ""}`
      );
    }
    if (topCrossNonHealth.length) {
      lines.push(`- **Quick Copy (Cross-Scanner)**: \`${topCrossNonHealth.map((r) => r.ticker).join(",")}\``);
    }
    const topVcsCoiled = (crossLeaders.vcsCoiled || []).slice(0, 8);
    if (topVcsCoiled.length) {
      lines.push("");
      lines.push("### 🗜 VCS 80+ Critical Compression & Coiled Ranges");
      lines.push("| Ticker | VCS | Tight | Struct | 13d Range | Dist to BO | ZVR | RS | Theme · Layer |");
      lines.push("|--------|----:|------:|:------:|-----------|------------|----:|---:|---------------|");
      for (const v of topVcsCoiled) {
        const vcsCell = `${Math.round(v.score)}${v.score >= 80 ? "🟢" : v.score >= 60 ? "🔵" : ""}`;
        const tightCell = `${v.daysTight ?? 0}d`;
        const structCell = v.isHigherLow ? "HL" : "LL";
        const rangeCell =
          v.range?.low != null && v.range?.high != null
            ? `$${v.range.low.toFixed(2)}–$${v.range.high.toFixed(2)}${v.range.pct != null ? ` (${v.range.pct.toFixed(1)}%)` : ""}`
            : "—";
        const distCell = v.breakoutConfirmed
          ? "**⚡ BO CONFIRMED**"
          : v.breakingOut
            ? `**BO**${v.range?.distToBreakoutPct != null ? ` (${fmtPct(v.range.distToBreakoutPct)})` : ""}`
            : v.range?.distToBreakoutPct != null
              ? fmtPct(v.range.distToBreakoutPct)
              : "—";
        const themeLayer = `${v.theme} · ${v.layer}${v.erTag ? ` · ${v.erTag}` : ""}`;
        lines.push(
          `| **${v.ticker}** | ${vcsCell} | ${tightCell} | ${structCell} | ${rangeCell} | ${distCell} | ${fmtNum(v.zvr, 1, "×")} | ${v.rs ?? "—"} | ${themeLayer} |`
        );
      }
      lines.push(`- **Quick Copy (VCS)**: \`${topVcsCoiled.map((v) => v.ticker).join(",")}\``);
    }

    // 🚩 Power Flags On Deck (Next-BB DNA A/A+ High-Tight Coils & Live Breakouts)
    const zvrMapForPf = new Map();
    for (const r of res.allScored || []) {
      if (r?.ticker && typeof r.zvr === "number" && Number.isFinite(r.zvr)) {
        zvrMapForPf.set(r.ticker, r.zvr);
      }
    }
    const powerFlags = buildPowerFlagsList(stockMap, {
      quotes: liveQuotes instanceof Map && liveQuotes.size ? liveQuotes : null,
      zvrByTicker: zvrMapForPf,
      spyChg,
    }).filter((p) => !quarantinedPins.has(p.ticker)).slice(0, 10);
    if (powerFlags.length) {
      lines.push("");
      lines.push("### 🚩 Power Flags On Deck (DNA A/A+ High-Tight Coils · Next-BB Radar)");
      lines.push("| Status | Ticker | DNA | Flag | Px | Chg% | ZVR | CR | vs 20d | Pivot (Dist) | Cap · Size | RS | ER |");
      lines.push("|:------:|--------|:---:|------|---:|-----:|----:|---:|-------:|--------------|------------|---:|---:|");
      for (const p of powerFlags) {
        const pivStr = p.pivotPx != null
          ? `$${p.pivotPx.toFixed(2)}${p.gapToPivotPct != null ? ` (${fmtPct(p.gapToPivotPct)})` : ""}`
          : "—";
        const capStr = p.isMidCap ? `${p.mcapLabel} · **½ Sz**` : `${p.mcapLabel}`;
        lines.push(
          `| ${p.statusLabel} | **${p.ticker}** | ${p.dnaScore} ${p.dnaTier} | ${p.flagTags.join("+")} | $${p.px.toFixed(2)} | ${fmtPct(p.chg)} | ${fmtNum(p.zvr, 1, "×")} | ${p.cr != null ? `${Math.round(p.cr)}%` : "—"} | ${fmtPct(p.priorSma20Pct)} | ${pivStr} | ${capStr} | ${p.rs} | ${p.erDays != null ? `${p.erDays}d` : "—"} |`
        );
      }
      lines.push(`- **Quick Copy (Power Flags)**: \`${powerFlags.map((p) => p.ticker).join(",")}\``);
    }
    lines.push("");
  }

  // Tier-1 Best Setups (5-Point Multi-Screen Confluence)
  const stockMapFromRes = Object.fromEntries(
    (res.allScored || []).map((r) => [r.ticker, { close: r.price, rs_rank: r.rs, eps_rating: r.eps, off_52w_high: r.off52, adr20: r.adr }])
  );
  const effectiveStockMap = Object.keys(stockMap).length ? stockMap : stockMapFromRes;
  const bestSetupsRaw = buildTier1ConfluenceSetups({
    goToAnalysis: res.goToAnalysis,
    presetScreens: res.presetScreens,
    liveLayerHeat: res.liveLayerHeat,
    layers,
    tickerLayer,
    stockMap: effectiveStockMap,
    spyChg,
    orhSet: effectiveOrhSet,
  });
  const tier1Filtered = (bestSetupsRaw.tier1 || []).filter((p) => !quarantinedPins.has(p.ticker));
  const coiledFiltered = (bestSetupsRaw.coiledWatch || []).filter((c) => !quarantinedPins.has(c.ticker));
  const tier1QuickCopy = [...new Set([...tier1Filtered.map((p) => p.ticker), ...coiledFiltered.map((c) => c.ticker)])].join(",");

  if (tier1Filtered.length || coiledFiltered.length) {
    lines.push(`## 🎯 Tier-1 Best Setups (Top ${tier1Filtered.length} Multi-Screen Confluence)`);
    const volConfirmedTickers = [];
    const thinVolTickers = [];
    if (tier1Filtered.length) {
      lines.push("| Score | Ticker | Grade | Screens | Px / Stop | Chg% | vsSPY | ZVR | CR | RS / Lyr / ROC² | Execution Check | Why |");
      lines.push("|:-----:|--------|-------|---------|----------:|-----:|------:|----:|---:|-----------------|-----------------|-----|");
      for (const p of tier1Filtered) {
        const rocStr = p.roc2 != null ? `${fmtSigned(p.roc2, 0)}${p.roc2Mark}` : "—";
        const lm = getLayerMeta(p);
        const layerKey = getLayerKey(p, lm);
        const erTag = formatEarningsTag(p.ticker, layerKey, earningsGuardrails);
        const pv = pivotByTicker.get(p.ticker);
        const scoredRow = scoredByTicker.get(p.ticker) || {};
        const execMeta = { ...(dashMeta[p.ticker] || {}), ...(stockMap[p.ticker] || {}) };
        const exec = evaluateExecutionFlags(
          { ...p, fromOpen: p.fromOpen ?? scoredRow.fromOpen },
          execMeta
        );
        if (exec.volConfirmed) volConfirmedTickers.push(p.ticker);
        else {
          const crNote = p.cr != null && p.cr < 75 ? `, CR ${p.cr}%` : "";
          const gapNote = exec.flags.some((f) => f.code === "GAP_FADE") ? ", GAP FADE" : "";
          thinVolTickers.push(`${p.ticker} (${fmtNum(p.zvr, 1, "×")}${crNote}${gapNote})`);
        }
        const whyParts = [...(p.confluenceTags || [])];
        if (pv && (pv.state === "TRIGGERED" || pv.state === "ARMED")) {
          whyParts.push(formatPivotCell(pv, false));
        }
        if (erTag) whyParts.push(erTag);
        lines.push(
          `| **${p.confluenceScore}/5** | **${p.ticker}** | ${p.grade || ""} ${p.aPlusScore ?? ""} | ${(p.screens || []).join("+")} | ${p.price != null ? `$${p.price.toFixed(2)}` : "—"} / ${p.stopPx != null ? `$${p.stopPx.toFixed(2)}` : "—"} | ${fmtPct(p.chg)} | ${fmtPct(p.vsSpy)} | ${fmtNum(p.zvr, 1, "×")} | ${p.cr != null ? `${p.cr}%` : "—"} | ${p.rs ?? "—"} / ${p.layerRs ?? "—"} / ${rocStr} | ${exec.label} | ${whyParts.join(" · ") || "—"} |`
        );
      }
      lines.push(
        `- **✅ Volume-Confirmed (\`ZVR ≥ 1.3×\`, \`CR ≥ 75%\`)**: ${volConfirmedTickers.length ? volConfirmedTickers.map((t) => `**${t}**`).join(", ") : "_None right now — wait for volume or Power Hour_"}`
      );
      if (thinVolTickers.length) {
        lines.push(
          `- **⚠️ Unconfirmed / Squat Risk (\`ZVR < 1.3×\`, \`CR < 75%\`, or \`GAP FADE\`)**: ${thinVolTickers.join(", ")} — *do not chase morning pops without institutional volume*`
        );
      }
    }
    if (coiledFiltered.length) {
      lines.push(
        `- **⚡ Coiled On Deck**: ${coiledFiltered
          .map((c) => {
            const lm = getLayerMeta(c);
            const erTag = formatEarningsTag(c.ticker, getLayerKey(c, lm), earningsGuardrails);
            return `**${c.ticker}** (${(c.screens || []).join("+")}, RS ${c.rs}, ${fmtPct(c.chg)}, CR ${c.cr ?? "—"}%${erTag ? `, ${erTag}` : ""})`;
          })
          .join(" · ")}`
      );
    }
    if (tier1QuickCopy) {
      lines.push(`- **Quick Copy**: \`${tier1QuickCopy}\``);
    }
    lines.push("");
  }

  // 2. 🔥 Surging Live Layers + (Combined: Leading Themes, Money Flow & Core Focus List)
  const surgingAll = res.liveLayerHeat?.surging || [];
  const surgingNonHealth = surgingAll.filter((r) => !isHealthLayer(r));
  const { leadership: surgingLeadersAll, reliefBounces: surgingReliefAll } = partitionSurgingLayers(surgingNonHealth);
  const surgingLeaders = surgingLeadersAll.slice(0, 8);
  const surgingRelief = surgingReliefAll.slice(0, 6);
  const surgingHealth = surgingAll.filter((r) => isHealthLayer(r)).slice(0, 4);

  if (isCombined) {
    lines.push(`## 2. Leading Themes, Leading Stocks & Surging Live Layers`);
    const tf = res.themeFlow;
    if (tf?.hottest?.length) {
      lines.push("### Today's Intraday Theme Money Flow");
      lines.push("| Theme | Avg Chg% | % Green | BOs | Top Mover |");
      lines.push("|-------|---------:|--------:|----:|-----------|");
      for (const t of tf.hottest) {
        lines.push(`| ${t.theme} | ${fmtPct(t.avgChg, 2)} | ${t.pctGreen}% (${t.count}) | ${t.breakouts || "—"} | ${t.topMover ? `${t.topMover.ticker} ${fmtPct(t.topMover.chg, 1)}` : "—"} |`);
      }
      for (const t of tf.coldest || []) {
        lines.push(`| ❄️ ${t.theme} | ${fmtPct(t.avgChg, 2)} | ${t.pctGreen}% (${t.count}) | ${t.breakouts || "—"} | ${t.topMover ? `${t.topMover.ticker} ${fmtPct(t.topMover.chg, 1)}` : "—"} |`);
      }
      lines.push("");
    }
    const leadLayers = layers.filter((l) => l.st === "lead").sort((a, b) => b.now - a.now);
    const emergLayers = layers
      .filter((l) => l.st === "emerg" && (l.conf?.passed?.length ?? 0) >= 2)
      .sort((a, b) => b.now - a.now);
    const combinedLayers = [...leadLayers, ...emergLayers].slice(0, 15);
    if (combinedLayers.length) {
      lines.push(`### Multi-Week Leading & Emerging Themes (${leadLayers.length} leading · ${emergLayers.length} emerging)`);
      lines.push("| Theme | Layer | Status | Rank | 1W Δ | 1M Δ | Held (20d) | >50d | RS≥80 | Flags |");
      lines.push("|-------|-------|--------|-----:|-----:|-----:|-----------:|-----:|------:|-------|");
      for (const l of combinedLayers) {
        const st = l.st === "lead" ? "🟢 Leading" : "🔵 Emerging";
        const fl = (l.flags || []).map(([k]) => k).join(", ") || "—";
        const w1d = l.now - (l.w1 ?? l.now);
        const m1d = l.now - (l.m1 ?? l.now);
        lines.push(
          `| ${l.theme} | ${l.name} | ${st} | ${l.now} | ${w1d >= 0 ? "+" : ""}${w1d} | ${m1d >= 0 ? "+" : ""}${m1d} | ${l.held ? `${l.held.held}/${l.held.of}` : "—"} | ${l.stats?.a50 ?? "—"}% | ${l.stats?.rs80 ?? "—"}% | ${fl} |`
        );
      }
      lines.push("");
    }
    const themeLeaders = (res.themeLeaders || []).filter((m) => !quarantinedPins.has(m.ticker)).slice(0, 15);
    if (themeLeaders.length) {
      lines.push("### Top Leading Stocks in Leading Themes (Core Focus List)");
      lines.push("| Ticker | Theme · Layer | ADR | Chg% | ZVR | RS | EPS | Off 52wH | Notes |");
      lines.push("|--------|---------------|----:|-----:|----:|---:|----:|---------:|-------|");
      for (const m of themeLeaders) {
        const epsStr = m.eps != null ? `${m.eps}${m.epsAccel ? "▲" : ""}` : "—";
        const notes = [m.isBreakout && "Breakout", !m.isBreakout && m.qualifiesZanger && "ZVR Surge", m.rsl && "RS Line New High"].filter(Boolean).join(", ") || "—";
        lines.push(
          `| **${m.ticker}** ⭐ | ${m.theme} · ${m.layer} | ${m.adr != null ? `${m.adr.toFixed(1)}%` : "—"} | ${fmtPct(m.chg)} | ${m.zvr != null ? `${m.zvr.toFixed(2)}×` : "—"} | ${m.rs ?? "—"} | ${epsStr} | ${fmtPct(m.off52)} | ${notes} |`
        );
      }
      lines.push("");
    }
  } else {
    lines.push(`## 2. 🔥 Surging Live Layers (${surgingAll.length} surging · ${surgingLeadersAll.length} Leadership · ${surgingReliefAll.length} Relief Bounce)`);
  }
  if (isCombined) {
    lines.push(`### 🔥 Surging Live Layers (${surgingAll.length} surging · ${surgingLeadersAll.length} Leadership · ${surgingReliefAll.length} Relief Bounce)`);
  }
  if (surgingLeaders.length) {
    lines.push("### 🔥 True Leadership Surging (`Lyr RS ≥ 50` or `ROC² ≥ +5`)");
    lines.push("| Theme · Layer | Med% | vsSPY | Breadth | Vol× | BO | Lyr RS | ROC² | Top Live Movers |");
    lines.push("|---------------|-----:|------:|--------:|-----:|---:|-------:|-----:|-----------------|");
    for (const r of surgingLeaders) {
      const movers = r.topMovers.map((m) => `${m.t} ${fmtPct(m.chg)}${m.zvr ? ` (${m.zvr.toFixed(1)}×)` : ""}`).join(", ");
      lines.push(
        `| **${r.theme} · ${r.name}** | ${fmtPct(r.medChg)} | ${fmtPct(r.vsSpy)} | ${r.green}/${r.n} (${r.pctGreen}%) | ${fmtNum(r.avgZvr, 1, "×")} | ${r.breakouts || "—"} | ${r.now ?? "—"} | ${r.roc2 != null ? fmtSigned(r.roc2, 0) : "—"} | ${movers || "—"} |`
      );
    }
  } else {
    lines.push("_No true leadership layers (`Lyr RS ≥ 50` or `ROC² ≥ +5`) broadly surging right now._");
  }
  if (surgingRelief.length) {
    lines.push("");
    lines.push(
      `- **↩️ Downtrend Relief Bounces (\`Lyr RS < 50\` & \`ROC² < +5\` — Caution, Not Leadership)**: ${surgingRelief
        .map((r) => `**${r.theme} · ${r.name}** ${fmtPct(r.medChg)} (Lyr RS ${r.now ?? "—"}, ROC² ${r.roc2 != null ? fmtSigned(r.roc2, 0) : "—"}, ${r.green}/${r.n}, ${fmtNum(r.avgZvr, 1, "×")})`)
        .join(" · ")}`
    );
  }
  if (surgingHealth.length) {
    lines.push("");
    lines.push(
      `- **Healthcare Surging**: ${surgingHealth
        .map((r) => `**${r.name}** ${fmtPct(r.medChg)} (${r.green}/${r.n}, ${fmtNum(r.avgZvr, 1, "×")})`)
        .join(" · ")}`
    );
  }
  lines.push("");

  // 3. Druckenmiller ROC² Inflections & Rollovers
  const roc2Rows = layers
    .map((l) => ({ l, d2: computeDruckenmillerRoc2(l) }))
    .filter(({ d2 }) => d2 != null);
  const inflecting = roc2Rows
    .filter(({ l, d2 }) => !isHealthLayer(l) && d2.roc2 > 0 && d2.v1 > 0)
    .sort((a, b) => b.d2.roc2 - a.d2.roc2)
    .slice(0, 6);
  const rollovers = roc2Rows
    .filter(({ d2 }) => d2.roc2 <= -15 && (d2.regime === "rollover" || d2.regime === "falling"))
    .sort((a, b) => a.d2.roc2 - b.d2.roc2)
    .slice(0, 6);

  lines.push("## 3. Druckenmiller ROC² Radar (Inflections vs. Rollovers)");
  if (inflecting.length) {
    lines.push(
      `- **Inflecting / Accelerating**: ${inflecting
        .map(({ l, d2 }) => `**${l.theme} · ${l.name}** (${fmtSigned(d2.roc2, 0)}${d2.mark}, RS ${l.now})`)
        .join(" · ")}`
    );
  }
  if (rollovers.length) {
    lines.push(
      `- **⚠️ Rolling Over (Avoid Pullbacks)**: ${rollovers
        .map(({ l, d2 }) => `${l.theme} · ${l.name} (${fmtSigned(d2.roc2, 0)}${d2.mark}, RS ${l.now})`)
        .join(" · ")}`
    );
  }
  lines.push("");

  // Helper to render preset tables
  const renderTable = (title, picks, { warnRollover = false } = {}) => {
    const cleanPicks = (picks || []).filter((p) => !quarantinedPins.has(p.ticker));
    lines.push(`### ${title}`);
    if (!cleanPicks.length) {
      lines.push("_No setups currently match._");
      lines.push("");
      return;
    }
    lines.push("| Sig | Ticker | Theme · Layer | A+ | Chg% | Opn% | vsSPY | ZVR | CR | RS | Lyr RS / ROC² | Exec | Catalyst |");
    lines.push("|-----|--------|---------------|---:|-----:|-----:|------:|----:|---:|---:|---------------|------|----------|");
    for (const p of cleanPicks) {
      const vsSpy = spyChg != null && typeof p.chg === "number" ? +(p.chg - spyChg).toFixed(1) : null;
      const lm = getLayerMeta(p);
      const layerKey = getLayerKey(p, lm);
      const lyrRs = lm?.l?.now ?? "—";
      const d2 = lm?.d2;
      const rocStr = d2 ? `${fmtSigned(d2.roc2, 0)}${d2.mark}` : "—";
      const rolloverWarn = warnRollover && d2 && d2.roc2 <= -15 && (d2.regime === "rollover" || d2.regime === "falling") ? " ⚠️" : "";
      const pv = pivotByTicker.get(p.ticker);
      const pivotPrefix = formatPivotSigPrefix(pv, effectiveOrhSet.has(p.ticker));
      const baseSig = p.breakoutTypes?.length ? p.breakoutTypes.join("+") : (p.tags?.length ? p.tags.join("·") : p.qualifiesZanger ? "VOL" : "—");
      const execMeta = { ...(dashMeta[p.ticker] || {}), ...(stockMap[p.ticker] || {}) };
      const exec = evaluateExecutionFlags(p, execMeta);
      const erTag = formatEarningsTag(p.ticker, layerKey, earningsGuardrails);
      const baseHl = p.topHeadline ? String(p.topHeadline).slice(0, 60) : "";
      const hl = [erTag, baseHl].filter(Boolean).join(" · ") || "—";
      lines.push(
        `| ${pivotPrefix}${baseSig} | **${p.ticker}**${p.isBreakout ? " 🔥" : ""} | ${p.theme} · ${p.layer} | **${p.grade} ${p.aPlusScore}** | ${fmtPct(p.chg)} | ${fmtPct(p.fromOpen)} | ${fmtPct(vsSpy)} | ${fmtNum(p.zvr, 1, "×")} | ${p.cr != null ? `${p.cr}%` : "—"} | ${p.rs ?? "—"} | ${lyrRs} / ${rocStr}${rolloverWarn} | ${exec.label} | ${hl} |`
      );
    }
    lines.push(`- **Quick Copy**: \`${cleanPicks.map((p) => p.ticker).join(",")}\``);
    lines.push("");
  };

  // 4. Playbook Action Queues
  lines.push("## 4. Actionable Setup Queues");
  const ps = res.presetScreens || {};
  const goTo = res.goToAnalysis;

  if (goTo?.themeClusters?.length) {
    lines.push(
      `- **★ Go-To Theme Clusters**: ${goTo.themeClusters
        .slice(0, 5)
        .map((c) => `**${c.theme}** (${c.count} names, ${c.aPlusACount} A+/A, avg ${fmtPct(c.avgChg)})`)
        .join(" · ")}`
    );
    if (isCombined) {
      for (const c of goTo.themeClusters.slice(0, 4)) {
        const topStr = (c.topTickers || []).slice(0, 5).map((t) => `${t.ticker} (${t.grade} ${t.aPlusScore})`).join(", ");
        lines.push(`  - **${c.theme}**: ${c.aiWhy || c.why}${topStr ? ` — Leaders: ${topStr}` : ""}`);
      }
    }
    lines.push("");
  }

  renderTable(`Tight Bases (2DT) — ${ps.tightBases?.totalMatched ?? 0} matched`, (ps.tightBases?.picks || []).slice(0, 10));
  renderTable(`Early Wakeups — ${ps.early?.totalMatched ?? 0} matched`, (ps.early?.picks || []).slice(0, 10));
  renderTable(
    `★ Go-To Top Leaders — ${goTo?.totalMatched ?? 0} matched (${goTo?.gradeCounts?.["A+"] || 0} A+ · ${goTo?.gradeCounts?.A || 0} A)`,
    (goTo?.leaders || []).slice(0, 10)
  );
  renderTable(
    `Pullback to 50d/8w — ${ps.pullback?.totalMatched ?? 0} matched (⚠️ = rolling-over ROC² layer)`,
    (ps.pullback?.picks || []).slice(0, 10),
    { warnRollover: true }
  );

  // 5. Green-Only vsSPY Outperformers (top 8)
  if (spyChg != null && Array.isArray(res.allScored)) {
    const vsSpyLeaders = res.allScored
      .filter((r) => !quarantinedPins.has(r.ticker) && r.inCoreBase && (r.chg ?? 0) > 0 && (r.chg - spyChg) >= 1.5 && (r.zvr ?? 0) >= 1.2 && (r.cr ?? 0) >= 60)
      .sort((a, b) => (b.chg - spyChg) - (a.chg - spyChg) || (b.zvr ?? 0) - (a.zvr ?? 0))
      .slice(0, 8);
    if (vsSpyLeaders.length) {
      lines.push("## 5. Strongest Green Outperformers vs SPY (Live RS)");
      lines.push(
        vsSpyLeaders
          .map((r) => {
            const lm = getLayerMeta(r);
            const erTag = formatEarningsTag(r.ticker, getLayerKey(r, lm), earningsGuardrails);
            const pv = pivotByTicker.get(r.ticker);
            const pvTag =
              pv?.state === "TRIGGERED" || pv?.state === "ARMED"
                ? ` · **${formatPivotCell(pv, effectiveOrhSet.has(r.ticker))}**`
                : effectiveOrhSet.has(r.ticker)
                  ? " · **30m ORH**"
                  : "";
            const erSuffix = erTag ? ` · ${erTag}` : "";
            return `- **${r.ticker}** (${r.theme} · ${r.layer}): **${fmtPct(r.chg)}** (**${fmtPct(r.chg - spyChg)} vsSPY** · ZVR ${fmtNum(r.zvr, 1, "×")} · CR ${r.cr ?? "—"}% · RS ${r.rs ?? "—"})${pvTag}${erSuffix}`;
          })
          .join("\n")
      );
      lines.push("");
    }
  }

  if (isCombined) {
    const qcParts = [];
    const boTickers = zangerMovers.filter((m) => m.isBreakout).map((m) => m.ticker);
    const allMoverTickers = zangerMovers.map((m) => m.ticker);
    const coreThemeTickers = (res.themeLeaders || []).filter((m) => !quarantinedPins.has(m.ticker)).slice(0, 15).map((m) => m.ticker);
    if (tier1QuickCopy) qcParts.push(`- **Tier-1 + Coiled**: \`${tier1QuickCopy}\``);
    if (boTickers.length) qcParts.push(`- **Zanger Breakouts**: \`${boTickers.join(",")}\``);
    if (allMoverTickers.length) qcParts.push(`- **All Zanger Movers**: \`${allMoverTickers.slice(0, 15).join(",")}\``);
    if (coreThemeTickers.length) qcParts.push(`- **Core Theme Leaders**: \`${coreThemeTickers.join(",")}\``);
    if (tmlPulse.nonHealth.length) qcParts.push(`- **TMLs**: \`${tmlPulse.nonHealth.slice(0, 12).map((r) => r.ticker).join(",")}\``);
    if (crossLeaders.nonHealth.length) qcParts.push(`- **Cross-Scanner**: \`${crossLeaders.nonHealth.slice(0, 8).map((r) => r.ticker).join(",")}\``);
    if (ps.tightBases?.picks?.length) qcParts.push(`- **Tight Bases (2DT)**: \`${ps.tightBases.picks.filter((p) => !quarantinedPins.has(p.ticker)).slice(0, 10).map((p) => p.ticker).join(",")}\``);
    if (ps.early?.picks?.length) qcParts.push(`- **Early Wakeups**: \`${ps.early.picks.filter((p) => !quarantinedPins.has(p.ticker)).slice(0, 10).map((p) => p.ticker).join(",")}\``);
    if (ps.pullback?.picks?.length) qcParts.push(`- **Pullback (50d/8w)**: \`${ps.pullback.picks.filter((p) => !quarantinedPins.has(p.ticker)).slice(0, 10).map((p) => p.ticker).join(",")}\``);
    if (qcParts.length) {
      lines.push("## 6. Quick Copy (TradingView)");
      lines.push(...qcParts);
      lines.push("");
    }
  }

  return lines.join("\n");
}

export async function collectLivePivotAndVcs(res, { offline = false, now = new Date() } = {}) {
  const priceByTicker = new Map();
  const zvrByTicker = new Map();
  for (const [tk, s] of Object.entries(res.stockMap || {})) {
    const px = s?.px_live ?? s?.close ?? s?.price;
    if (typeof px === "number" && Number.isFinite(px) && px > 0) priceByTicker.set(tk, px);
    const rel = s?.rel_volume;
    if (typeof rel === "number" && Number.isFinite(rel) && rel > 0) zvrByTicker.set(tk, rel);
  }
  for (const r of res.allScored || []) {
    if (r?.ticker && typeof r.price === "number" && r.price > 0) priceByTicker.set(r.ticker, r.price);
    if (r?.ticker && typeof r.zvr === "number" && Number.isFinite(r.zvr) && r.zvr > 0) {
      zvrByTicker.set(r.ticker, r.zvr);
    }
  }
  if (res.liveQuotes instanceof Map) {
    for (const [tk, q] of res.liveQuotes.entries()) {
      const px = q?.rthPrice ?? q?.price;
      if (typeof px === "number" && Number.isFinite(px) && px > 0) priceByTicker.set(tk, px);
      const s = res.stockMap?.[tk];
      const liveZvr = s && q?.volume > 0 ? zvrFor(s, q, res.profiles, now) : q?.zvr;
      if (typeof liveZvr === "number" && Number.isFinite(liveZvr) && liveZvr > 0) {
        zvrByTicker.set(tk, liveZvr);
      }
    }
  }

  const pivotCandidates = select30mPivotCandidates(res, now);
  const [{ orhSet, pivotByTicker }, vcsByTicker] = !offline && res._token
    ? await Promise.all([
        fetch30mPivots(pivotCandidates, res._token, {
          priceByTicker,
          stockMap: res.stockMap || {},
        }),
        fetchDailyVcsMap(pivotCandidates, res._token, {
          priceByTicker,
          zvrByTicker,
        }),
      ])
    : [{ orhSet: new Set(), pivotByTicker: new Map() }, new Map()];

  return { orhSet, pivotByTicker, vcsByTicker };
}

async function main() {
  const args = process.argv.slice(2);
  const offline = args.includes("--offline");
  const force = args.includes("--force");
  const noWrite = args.includes("--no-write");
  const requireLive = args.includes("--require-live");
  const combined = args.includes("--combined");
  const now = new Date();
  const pt = getPtClock(now);

  if (!force && !offline) {
    if (pt.weekday === "Sat" || pt.weekday === "Sun" || isUsMarketHoliday(pt.date)) {
      console.log(`ThemePulse Playbook skipped (${pt.pretty}: weekend/US market holiday). Use --force to override.`);
      return;
    }
  }

  const phase = getPlaybookPhase(pt);
  const res = await runZangerScan({ offline, write: false });
  if (requireLive && !res.hasLiveQuotes) {
    console.error(`intraday-playbook: live quotes required but unavailable (${res.mode}). Re-run with network access.`);
    process.exit(2);
  }

  const { orhSet, pivotByTicker, vcsByTicker } = await collectLivePivotAndVcs(res, { offline, now });

  const md = buildMarkdown({
    pt,
    phase,
    res,
    orhSet,
    pivotByTicker,
    vcsByTicker,
    now,
    variant: combined ? "combined" : "playbook",
  });
  if (!noWrite) {
    const reportsDir = path.join(ROOT, "reports");
    fs.mkdirSync(reportsDir, { recursive: true });
    const prefix = combined ? "combined" : "playbook";
    const outPath = path.join(reportsDir, `${prefix}-${pt.date}-${pt.hhmm}-PT.md`);
    fs.writeFileSync(outPath, md, "utf8");
    fs.writeFileSync(path.join(reportsDir, `${prefix}-latest.md`), md, "utf8");
  }

  process.stdout.write(`${md}\n`);
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch((err) => {
    console.error("intraday-playbook error:", err?.message || err);
    process.exit(1);
  });
}
