#!/usr/bin/env node
// ThemePulse Dual-Engine Confluence Scan CLI
// Intersects Theme & Layer Tail-Wind (Leading/Emerging · Druckenmiller ROC² ·
// Surging Layer Flow · Theme Clustering) with Breakout & Setup Engine
// (★ Go-To · Zanger/Stockbee/Qullamaggie BO · Tight Bases 2DT · Early · Pullback · A+).
//
// Usage:
//   node scripts/confluence-scan.mjs                    # Markdown report (live quotes if TP_PIN set, else EOD)
//   node scripts/confluence-scan.mjs --offline          # force EOD pipeline data (no network calls)
//   node scripts/confluence-scan.mjs --mode apex        # dual | apex | breakout | coiled | all (default: dual)
//   node scripts/confluence-scan.mjs --limit 20         # max rows to print (default: 20)
//   node scripts/confluence-scan.mjs --no-health        # exclude Healthcare / Biotech
//   node scripts/confluence-scan.mjs --include-rollover # keep ROC² rollover layers (with -15 penalty)
//   node scripts/confluence-scan.mjs --json             # structured JSON output

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PEAK_LOOKBACK,
  classify,
  computeLayerDayFlow,
  computeTiers,
  layerConfirm,
  layerFlags,
  layerStats,
  rankHeld,
  rankTrend,
  withEpsRating,
} from "../src/lead/math.js";
import { buildConfluenceScan, filterConfluenceMode } from "../src/lead/confluenceMath.js";
import { loadPipelineBundle } from "./pipeline-loader.mjs";
import { runZangerScan } from "./zanger-scan.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadEnvLocal() {
  if (process.env.TP_PIN) return;
  const envPath = path.join(ROOT, ".env.local");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]]) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const fmtPct = (v, d = 1) =>
  typeof v === "number" && Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(d)}%` : "—";

async function buildContext({ offline = false } = {}) {
  const { dash, rot, hist, chain, lb, profiles, pipelineDate, pipelineSource } =
    await loadPipelineBundle({
      root: ROOT,
      baseUrl: process.env.TP_BASE_URL || "https://themepulse.vercel.app",
      offline,
    });

  const rawMap = {};
  for (const s of dash.stocks) {
    if (s?.ticker) rawMap[s.ticker] = s;
  }
  const stockMap = withEpsRating(rawMap);

  const members = {};
  for (const c of Array.isArray(chain) ? chain : []) {
    members[`${c.themeId}|${c.layer}`] = c.tickers || [];
  }

  const dates = Object.keys(hist).sort();
  const peakDates = dates.slice(-PEAK_LOOKBACK);
  const layers = rot.layers.map((l) => {
    const key = `${l.themeId}|${l.name}`;
    const tks = members[key] || (l.holds || []).map((x) => x.t);
    const ph = peakDates.map((d) => hist?.[d]?.layers?.[key] ?? null);
    const { st, peak } = classify(l, ph.length ? ph : [l.now, l.w1, l.m1]);
    const stats = layerStats(tks, stockMap);
    const conf = layerConfirm(lb?.layers?.[key]);
    const held = rankHeld(ph);
    const trend = rankTrend(ph);
    const dayFlow = computeLayerDayFlow(tks, stockMap, { isLive: false, volFrac: 1 });
    const row = { ...l, key, tks, hist: ph, st, peak, stats, conf, held, trend, today: dayFlow.today, dayFlow };
    row.flags = layerFlags(row);
    return row;
  });

  const tickerLayer = {};
  const stPri = { lead: 3, emerg: 2, weak: 1, lag: 0, brk: -1 };
  for (const l of layers) {
    for (const t of l.tks) {
      const prev = tickerLayer[t];
      if (!prev || stPri[l.st] > stPri[prev.st] || (stPri[l.st] === stPri[prev.st] && l.now > prev.now)) {
        tickerLayer[t] = l;
      }
    }
  }

  const tiers = computeTiers(stockMap, tickerLayer);
  return {
    stockMap,
    layers,
    tickerLayer,
    tiers,
    profiles,
    themes: dash.themes || [],
    pipelineDate: pipelineDate || dash.pipeline_meta?.last_run || dash.generated || "unknown",
    pipelineSource,
  };
}

function formatMarkdown({ scan, rows, mode, pipelineDate, dataMode, limit }) {
  const lines = [];
  lines.push(`# ThemePulse Confluence Scan (${mode.toUpperCase()})`);
  lines.push(
    `_Data: ${dataMode} · Pipeline: ${pipelineDate} · ` +
    `${scan.counts.apex} APEX · ${scan.counts.high} HIGH · ${scan.counts.dual} Dual Engine · ` +
    `${scan.counts.breakout} Breakouts · ${scan.counts.coiled} Pre-Breakout` +
    `${scan.counts.rolloverExcluded ? ` · ${scan.counts.rolloverExcluded} ROC²↘ filtered` : ""}_`
  );
  lines.push("");

  if (scan.clusters.length) {
    lines.push("## Hot Confluence Clusters (Theme · Layer)");
    lines.push("| Theme · Layer | St | Rank | ROC² | Flow | Dual | APEX | BO | Tickers |");
    lines.push("|---------------|:--:|-----:|-----:|-----:|-----:|-----:|---:|---------|");
    for (const c of scan.clusters.slice(0, 8)) {
      const rocTxt = c.roc2 != null
        ? `${c.roc2Regime === "inflect" ? "↗" : c.roc2 > 0 ? "+" : ""}${Math.round(c.roc2)}`
        : "—";
      lines.push(
        `| **${c.theme}** · ${c.layer} | ${(c.layerSt || "—").toUpperCase()} | ${c.layerRank ?? "—"} | ${rocTxt} | ${fmtPct(c.layerFlowPct)} | ${c.count} | ${c.apexCount} | ${c.boCount} | ${c.tickers.slice(0, 8).join(", ")} |`
      );
    }
    lines.push("");
  }

  const shown = rows.slice(0, limit);
  lines.push(`## Top Confluence Setups (${shown.length} of ${rows.length})`);
  if (!shown.length) {
    lines.push("_No stocks match the selected confluence mode._");
    return `${lines.join("\n")}\n`;
  }

  lines.push("| Tier | Ticker | Conf (TW+SU) | Tail-Wind Signals | Setup Signals | Chg% | ZVR | CR | RS | ADR | 52wH | Layer |");
  lines.push("|:----:|--------|:------------:|-------------------|---------------|-----:|----:|---:|---:|----:|-----:|-------|");
  for (const r of shown) {
    const tw = r.signals.filter((s) => s.group === "tailwind").map((s) => s.label).join(" · ") || "—";
    const su = r.signals.filter((s) => s.group === "setup").map((s) => s.label).join(" · ") || "—";
    lines.push(
      `| **${r.conviction}** | **${r.t}** | **${r.score}** (${r.tailwindPts}+${r.setupPts}) | ${tw} | ${su} | ${fmtPct(r.chg)} | ${r.zvr != null ? `${r.zvr.toFixed(1)}x` : "—"} | ${r.cr != null ? `${Math.round(r.cr)}%` : "—"} | ${r.rs ?? "—"} | ${r.adr != null ? `${r.adr.toFixed(1)}%` : "—"} | ${fmtPct(r.off52, 0)} | ${r.theme} · ${r.layer} |`
    );
  }
  lines.push("");
  lines.push(`**Quick Copy (TradingView):** \`${shown.map((r) => r.t).join(",")}\``);
  return `${lines.join("\n")}\n`;
}

async function main() {
  loadEnvLocal();
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const offline = args.includes("--offline");
  const noHealth = args.includes("--no-health");
  const includeRollover = args.includes("--include-rollover");

  const modeIdx = args.indexOf("--mode");
  const mode = modeIdx >= 0 && args[modeIdx + 1] ? args[modeIdx + 1].toLowerCase() : "dual";
  const limIdx = args.indexOf("--limit");
  const limit = limIdx >= 0 && Number.isFinite(Number(args[limIdx + 1]))
    ? Math.max(1, Math.min(100, Number(args[limIdx + 1])))
    : 20;

  let scan;
  let pipelineDate = "unknown";
  let dataMode = "EOD";

  const opts = { excludeRollover: !includeRollover, noHealth };

  if (!offline && process.env.TP_PIN) {
    // Reuse fresh pipeline bundle & live quote hydration from zanger-scan when TP_PIN is configured.
    const zRes = await runZangerScan({ offline: false, write: false });
    scan = buildConfluenceScan({
      stockMap: zRes.stockMap,
      layers: zRes.layers,
      tickerLayer: zRes.tickerLayer,
      tiers: zRes.tiers,
      profiles: zRes.profiles,
      themes: zRes.themes,
      allScored: zRes.allScored,
      opts,
    });
    pipelineDate = zRes.pipelineLastRun || zRes.pipelineDate || "unknown";
    const liveCount = zRes.liveQuotes?.size || 0;
    dataMode = liveCount > 0 ? `LIVE (${liveCount} quotes)` : `EOD (${zRes.pipelineSource || "local"})`;
  } else {
    const ctx = await buildContext({ offline });
    scan = buildConfluenceScan({
      stockMap: ctx.stockMap,
      layers: ctx.layers,
      tickerLayer: ctx.tickerLayer,
      tiers: ctx.tiers,
      profiles: ctx.profiles,
      themes: ctx.themes,
      opts,
    });
    pipelineDate = ctx.pipelineDate;
    dataMode = ctx.pipelineSource === "remote" ? "EOD (remote)" : "EOD";
  }

  const rows = filterConfluenceMode(scan.rows, mode);
  if (asJson) {
    const out = {
      mode,
      dataMode,
      pipelineDate,
      counts: scan.counts,
      clusters: scan.clusters.slice(0, 10),
      quickCopy: rows.slice(0, limit).map((r) => r.t).join(","),
      rows: rows.slice(0, limit).map(({ stock: _stock, ...rest }) => rest),
    };
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  } else {
    process.stdout.write(formatMarkdown({ scan, rows, mode, pipelineDate, dataMode, limit }));
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch((err) => {
    console.error("confluence-scan error:", err?.message || err);
    process.exit(1);
  });
}
