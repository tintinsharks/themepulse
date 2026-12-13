#!/usr/bin/env node
// ThemePulse — Intraday Playbook Runner (5 Pacific Time Checkpoints)
//
// Executes the complete ThemePulse intraday playbook against live quotes:
//   1. Tape & Risk Guardrail (SPY/QQQ/IWM, VIX/10Y/WTI, Leader Damage alarm)
//   2. 🔥 Surging Live Layers (computeLiveLayerHeat — spots intraday rotations before EOD)
//   3. Druckenmiller ROC² Inflections & Rollovers (flags consumer/housing traps)
//   4. Tuned Preset Queues (Tight Bases 2DT, Early, ★ Go-To, Pullback w/ ROC² warning)
//   5. Live 30m ORH Breakout Tags & Green-Only vsSPY Outperformers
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
import { computeDruckenmillerRoc2 } from "../src/lead/math.js";
import { buildTier1ConfluenceSetups } from "../src/lead/gotoAnalysis.js";
import { analyze30mPivot } from "../src/lead/pivot30mMath.js";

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

function getPtClock(now = new Date()) {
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

function getPlaybookPhase(pt) {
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

async function fetch30mOrhSet(tickers, token, priceByTicker) {
  const orhSet = new Set();
  if (!token || !tickers.length) return orhSet;
  const list = [...new Set(tickers)].slice(0, 24);
  try {
    const r = await fetch(
      `${BASE_URL}/api/ohlc?tickers=${encodeURIComponent(list.join(","))}&interval=30m&range=5d`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!r.ok) return orhSet;
    const d = await r.json().catch(() => null);
    const byTk = d?.tickers || d?.data || {};
    for (const tk of list) {
      const entry = byTk[tk];
      const bars = Array.isArray(entry) ? entry : entry?.bars;
      if (!Array.isArray(bars) || !bars.length) continue;
      const pv = analyze30mPivot(bars, { livePrice: priceByTicker.get(tk) });
      if (pv?.openingRange?.status === "ORH_BO") orhSet.add(tk);
    }
  } catch { /* non-fatal */ }
  return orhSet;
}

function loadDashboardMeta() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, "public/dashboard_data.json"), "utf8"));
    return Object.fromEntries((raw.stocks || []).map((s) => [s.ticker, s]));
  } catch {
    return {};
  }
}

/**
 * Deterministic squat / chase risk auditor (internalized from Dec 11 SG post-mortem):
 * Flags light-volume pops, extended thin bases, negative-margin turnaround beta, and chasing without vol.
 */
function evaluateExecutionFlags(row, meta = {}) {
  const flags = [];
  const chg = typeof row.chg === "number" ? row.chg : null;
  const zvr = typeof row.zvr === "number" ? row.zvr : null;
  const cr = typeof row.cr === "number" ? row.cr : null;
  const run90 = typeof meta.price_pct_90d === "number" ? meta.price_pct_90d : null;
  const baseWks = typeof meta.base_weeks === "number" ? meta.base_weeks : null;
  const consolValid = Boolean(meta.consol_valid);
  const negMargin = typeof meta.profit_margin === "number" && meta.profit_margin < 0;

  if (chg != null && chg >= 2.5 && (zvr == null || zvr < 1.2)) {
    flags.push("⚠️ THIN VOL");
  }
  if (chg != null && chg >= 4.0 && (zvr == null || zvr < 1.5)) {
    flags.push("⚠️ CHASE");
  }
  if (cr != null && cr < 65) {
    flags.push(`⚠️ WEAK CR (${cr}%)`);
  }
  if (run90 != null && run90 >= 90 && (baseWks == null || baseWks < 3) && !consolValid) {
    flags.push("⚠️ EXT/THIN BASE");
  }
  if (negMargin) {
    flags.push("⚠️ UNPROFITABLE");
  }
  if (typeof meta.dvol_wow_chg === "number" && meta.dvol_wow_chg <= -25) {
    flags.push("⚠️ VOL DRY");
  }

  const volConfirmed = zvr != null && zvr >= 1.3 && (cr == null || cr >= 75) && !flags.includes("⚠️ THIN VOL");
  return {
    flags,
    volConfirmed,
    label: volConfirmed && flags.length === 0
      ? "✅ VOL OK"
      : volConfirmed
        ? `✅ VOL · ${flags.join(" ")}`
        : flags.length
          ? flags.join(" ")
          : (cr != null && cr < 75 ? `⏳ CR ${cr}%` : "⏳ WAIT VOL"),
  };
}

function buildMarkdown({ pt, phase, res, orhSet }) {
  const lines = [];
  const dashMeta = loadDashboardMeta();
  const spyChg = typeof res.spyChg === "number" && Number.isFinite(res.spyChg) ? res.spyChg : null;
  const layerByNameTheme = new Map();
  for (const l of res.layers || []) {
    const d2 = computeDruckenmillerRoc2(l);
    layerByNameTheme.set(`${l.theme}|${l.name}`, { l, d2 });
  }
  const getLayerMeta = (row) => {
    const k = `${row.theme}|${row.layer}`;
    const hit = layerByNameTheme.get(k);
    if (hit) return hit;
    const tl = res.tickerLayer?.[row.ticker];
    if (tl) return { l: tl, d2: computeDruckenmillerRoc2(tl) };
    return null;
  };

  lines.push(`# ThemePulse Intraday Playbook — ${phase.title}`);
  lines.push(`_${pt.pretty} · ET: ${res.stamp?.pretty || ""} · Mode: **${res.mode}** · Pipeline: ${res.pipelineDate}_`);
  lines.push("");
  lines.push(`> **Phase Focus**: ${phase.focus}`);
  lines.push("");

  // 1. Tape & Risk Guardrail
  lines.push("## 1. Market Tape & Risk Guardrail");
  const idxs = res.market?.indices || [];
  if (idxs.length) {
    const idxStr = idxs
      .map((i) => `**${i.ticker}** ${fmtPct(i.change)} (CR ${i.cr != null ? `${i.cr}%` : "—"}${i.maStatus ? ` · ${i.maStatus}` : ""})`)
      .join(" · ");
    lines.push(`- **Indices**: ${idxStr}`);
  }
  const mq = res.market;
  const mm = mq?.monitor || (mq?.decision || mq?.score != null ? mq : null);
  const belowMajorMas = idxs.length > 0 && idxs.filter((i) => /below/i.test(i.maStatus || "")).length >= 2;
  const isRedLight = Boolean(
    (mm?.decision && String(mm.decision).toUpperCase() === "NO") ||
    (typeof mm?.score === "number" && mm.score < 55) ||
    belowMajorMas
  );
  if (mm) {
    const vixStr = mq?.vix?.price != null ? ` · **VIX** ${mq.vix.price.toFixed(2)} (${fmtPct(mq.vix.change)})` : "";
    const tnxStr = mq?.tnx?.price != null ? ` · **10Y** ${mq.tnx.price.toFixed(2)}%` : "";
    const gateTag = isRedLight ? " 🔴 **RED LIGHT — WAIT FOR POWER HOUR (`CR ≥ 75%`, `ZVR ≥ 1.3×`) / NO MORNING CHASING**" : "";
    lines.push(
      `- **Market Gate**: **${mm.decision || "—"}** (${mm.score ?? "—"}/100 · ${mm.regime || "—"} · Size: ${mm.positionSize || "—"})${vixStr}${tnxStr} · **Breakouts**: ${res.breakoutCount ?? 0} · **All Movers**: ${res.moverCount ?? 0}${gateTag}`
    );
  } else if (isRedLight) {
    lines.push(`- **Market Gate**: 🔴 **RED LIGHT (Major Indexes Below 50d/200d)** — WAIT FOR POWER HOUR (\`CR ≥ 75%\`, \`ZVR ≥ 1.3×\`) / NO MORNING CHASING`);
  }
  const damaged = res.leaderDamage?.damagedLeaders || [];
  if (damaged.length) {
    const alarm = damaged.length >= 8 ? " 🚨 **ELEVATED DISTRIBUTION — TIGHTEN STOPS / AVOID CHASING**" : "";
    lines.push(
      `- **Leader Damage (${damaged.length})**${alarm}: ${damaged
        .slice(0, 6)
        .map((d) => `**${d.ticker}** ${fmtPct(d.chg)} (ZVR ${fmtNum(d.zvr, 1, "x")}, CR ${d.cr ?? "—"}%)`)
        .join(", ")}`
    );
  } else {
    lines.push("- **Leader Damage**: **0** (clean tape — no institutional distribution)");
  }
  lines.push("");

  // 1b. 🎯 Tier-1 Best Setups (5-Point Multi-Screen Confluence)
  const stockMapFromRes = Object.fromEntries((res.allScored || []).map((r) => [r.ticker, { close: r.price, rs_rank: r.rs, eps_rating: r.eps, off_52w_high: r.off52, adr20: r.adr }]));
  const bestSetups = buildTier1ConfluenceSetups({
    goToAnalysis: res.goToAnalysis,
    presetScreens: res.presetScreens,
    liveLayerHeat: res.liveLayerHeat,
    layers: res.layers,
    tickerLayer: res.tickerLayer,
    stockMap: stockMapFromRes,
    spyChg,
    orhSet,
  });
  if (bestSetups.tier1.length || bestSetups.coiledWatch.length) {
    lines.push(`## 🎯 Tier-1 Best Setups (Top ${bestSetups.tier1.length} Multi-Screen Confluence)`);
    const volConfirmedTickers = [];
    const thinVolTickers = [];
    if (bestSetups.tier1.length) {
      lines.push("| Score | Ticker | Grade | Screens | Px / Stop | Chg% | vsSPY | ZVR | CR | RS / Lyr / ROC² | Execution Check | Why |");
      lines.push("|:-----:|--------|-------|---------|----------:|-----:|------:|----:|---:|-----------------|-----------------|-----|");
      for (const p of bestSetups.tier1) {
        const rocStr = p.roc2 != null ? `${fmtSigned(p.roc2, 0)}${p.roc2Mark}` : "—";
        const exec = evaluateExecutionFlags(p, dashMeta[p.ticker] || {});
        if (exec.volConfirmed) volConfirmedTickers.push(p.ticker);
        else {
          const crNote = p.cr != null && p.cr < 75 ? `, CR ${p.cr}%` : "";
          thinVolTickers.push(`${p.ticker} (${fmtNum(p.zvr, 1, "×")}${crNote})`);
        }
        lines.push(
          `| **${p.confluenceScore}/5** | **${p.ticker}** | ${p.grade || ""} ${p.aPlusScore ?? ""} | ${(p.screens || []).join("+")} | ${p.price != null ? `$${p.price.toFixed(2)}` : "—"} / ${p.stopPx != null ? `$${p.stopPx.toFixed(2)}` : "—"} | ${fmtPct(p.chg)} | ${fmtPct(p.vsSpy)} | ${fmtNum(p.zvr, 1, "×")} | ${p.cr != null ? `${p.cr}%` : "—"} | ${p.rs ?? "—"} / ${p.layerRs ?? "—"} / ${rocStr} | ${exec.label} | ${(p.confluenceTags || []).join(" · ")} |`
        );
      }
      lines.push(`- **✅ Volume-Confirmed (\`ZVR ≥ 1.3×\`, \`CR ≥ 75%\`)**: ${volConfirmedTickers.length ? volConfirmedTickers.map((t) => `**${t}**`).join(", ") : "_None right now — wait for volume or Power Hour_"}`);
      if (thinVolTickers.length) {
        lines.push(`- **⚠️ Unconfirmed / Squat Risk (\`ZVR < 1.3×\` or \`CR < 75%\`)**: ${thinVolTickers.join(", ")} — *do not chase morning pops without institutional volume*`);
      }
    }
    if (bestSetups.coiledWatch.length) {
      lines.push(`- **⚡ Coiled On Deck**: ${bestSetups.coiledWatch.map((c) => `**${c.ticker}** (${(c.screens || []).join("+")}, RS ${c.rs}, ${fmtPct(c.chg)}, CR ${c.cr ?? "—"}%)`).join(" · ")}`);
    }
    if (bestSetups.quickCopy) {
      lines.push(`- **Quick Copy**: \`${bestSetups.quickCopy}\``);
    }
    lines.push("");
  }

  // 2. 🔥 Surging Live Layers
  const surgingAll = res.liveLayerHeat?.surging || [];
  const surgingExHealth = surgingAll.filter((r) => !isHealthLayer(r)).slice(0, 8);
  const surgingHealth = surgingAll.filter((r) => isHealthLayer(r)).slice(0, 4);

  lines.push(`## 2. 🔥 Surging Live Layers (${surgingAll.length} surging now)`);
  if (surgingExHealth.length) {
    lines.push("| Theme · Layer | Med% | vsSPY | Breadth | Vol× | BO | Lyr RS | ROC² | Top Live Movers |");
    lines.push("|---------------|-----:|------:|--------:|-----:|---:|-------:|-----:|-----------------|");
    for (const r of surgingExHealth) {
      const movers = r.topMovers.map((m) => `${m.t} ${fmtPct(m.chg)}${m.zvr ? ` (${m.zvr.toFixed(1)}×)` : ""}`).join(", ");
      lines.push(
        `| **${r.theme} · ${r.name}** | ${fmtPct(r.medChg)} | ${fmtPct(r.vsSpy)} | ${r.green}/${r.n} (${r.pctGreen}%) | ${fmtNum(r.avgZvr, 1, "×")} | ${r.breakouts || "—"} | ${r.now ?? "—"} | ${r.roc2 != null ? fmtSigned(r.roc2, 0) : "—"} | ${movers || "—"} |`
      );
    }
  } else {
    lines.push("_No non-Healthcare layers broadly surging right now._");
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
  const roc2Rows = (res.layers || [])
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
    lines.push(`### ${title}`);
    if (!picks?.length) {
      lines.push("_No setups currently match._");
      lines.push("");
      return;
    }
    lines.push("| Sig | Ticker | Theme · Layer | A+ | Chg% | Opn% | vsSPY | ZVR | CR | RS | Lyr RS / ROC² | Exec | Catalyst |");
    lines.push("|-----|--------|---------------|---:|-----:|-----:|------:|----:|---:|---:|---------------|------|----------|");
    for (const p of picks) {
      const vsSpy = spyChg != null && typeof p.chg === "number" ? +(p.chg - spyChg).toFixed(1) : null;
      const lm = getLayerMeta(p);
      const lyrRs = lm?.l?.now ?? "—";
      const d2 = lm?.d2;
      const rocStr = d2 ? `${fmtSigned(d2.roc2, 0)}${d2.mark}` : "—";
      const rolloverWarn = warnRollover && d2 && d2.roc2 <= -15 && (d2.regime === "rollover" || d2.regime === "falling") ? " ⚠️" : "";
      const orhTag = orhSet.has(p.ticker) ? "ORH " : "";
      const baseSig = p.breakoutTypes?.length ? p.breakoutTypes.join("+") : (p.tags?.length ? p.tags.join("·") : p.qualifiesZanger ? "VOL" : "—");
      const exec = evaluateExecutionFlags(p, dashMeta[p.ticker] || {});
      const hl = p.topHeadline ? String(p.topHeadline).slice(0, 60) : "—";
      lines.push(
        `| ${orhTag}${baseSig} | **${p.ticker}**${p.isBreakout ? " 🔥" : ""} | ${p.theme} · ${p.layer} | **${p.grade} ${p.aPlusScore}** | ${fmtPct(p.chg)} | ${fmtPct(p.fromOpen)} | ${fmtPct(vsSpy)} | ${fmtNum(p.zvr, 1, "×")} | ${p.cr != null ? `${p.cr}%` : "—"} | ${p.rs ?? "—"} | ${lyrRs} / ${rocStr}${rolloverWarn} | ${exec.label} | ${hl} |`
      );
    }
    lines.push(`- **Quick Copy**: \`${picks.map((p) => p.ticker).join(",")}\``);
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
      .filter((r) => r.inCoreBase && (r.chg ?? 0) > 0 && (r.chg - spyChg) >= 1.5 && (r.zvr ?? 0) >= 1.2 && (r.cr ?? 0) >= 60)
      .sort((a, b) => (b.chg - spyChg) - (a.chg - spyChg) || (b.zvr ?? 0) - (a.zvr ?? 0))
      .slice(0, 8);
    if (vsSpyLeaders.length) {
      lines.push("## 5. Strongest Green Outperformers vs SPY (Live RS)");
      lines.push(
        vsSpyLeaders
          .map(
            (r) =>
              `- **${r.ticker}** (${r.theme} · ${r.layer}): **${fmtPct(r.chg)}** (**${fmtPct(r.chg - spyChg)} vsSPY** · ZVR ${fmtNum(r.zvr, 1, "×")} · CR ${r.cr ?? "—"}% · RS ${r.rs ?? "—"})${orhSet.has(r.ticker) ? " · **30m ORH**" : ""}`
          )
          .join("\n")
      );
      lines.push("");
    }
  }

  return lines.join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const offline = args.includes("--offline");
  const force = args.includes("--force");
  const noWrite = args.includes("--no-write");
  const requireLive = args.includes("--require-live");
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

  // Fetch 30m ORH breakouts for top candidates when live RTH & authenticated
  const priceByTicker = new Map();
  for (const r of res.allScored || []) {
    if (r?.ticker && r.price > 0) priceByTicker.set(r.ticker, r.price);
  }
  const orhCandidates = [
    ...(res.presetScreens?.tightBases?.picks || []).slice(0, 8).map((p) => p.ticker),
    ...(res.presetScreens?.early?.picks || []).slice(0, 8).map((p) => p.ticker),
    ...(res.goToAnalysis?.leaders || []).slice(0, 8).map((p) => p.ticker),
  ];
  const orhSet = !offline && res._token && res.clock?.rth
    ? await fetch30mOrhSet(orhCandidates, res._token, priceByTicker)
    : new Set();

  const md = buildMarkdown({ pt, phase, res, orhSet });
  if (!noWrite) {
    const reportsDir = path.join(ROOT, "reports");
    fs.mkdirSync(reportsDir, { recursive: true });
    const outPath = path.join(reportsDir, `playbook-${pt.date}-${pt.hhmm}-PT.md`);
    fs.writeFileSync(outPath, md, "utf8");
    fs.writeFileSync(path.join(reportsDir, "playbook-latest.md"), md, "utf8");
  }

  process.stdout.write(`${md}\n`);
}

main().catch((err) => {
  console.error("intraday-playbook error:", err?.message || err);
  process.exit(1);
});
