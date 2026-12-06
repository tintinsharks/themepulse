// ThemePulse ATR Alpha & Group Leader vs Weak CLI
// Volatility-normalized strength: ATR multiples above 1M / 3M / 6M / 12M low,
// ranked within every chain layer to separate true Group Alphas from Weak peers.
//
// Usage:
//   node scripts/atr-alpha-scan.mjs                  # Markdown briefing (12M exact from lo52_lvl + adr20)
//   node scripts/atr-alpha-scan.mjs --lb 3m          # 1m | 3m | 6m | 12m (default: 12m)
//   node scripts/atr-alpha-scan.mjs --mode weak      # alphas | power | weak | all (default: alphas)
//   node scripts/atr-alpha-scan.mjs --limit 20       # rows per section (default: 15)
//   node scripts/atr-alpha-scan.mjs --no-health      # exclude Healthcare / Biotech
//   node scripts/atr-alpha-scan.mjs --json           # structured JSON output

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PEAK_LOOKBACK, classify, withEpsRating } from "../src/lead/math.js";
import { buildAtrAlphaUniverse } from "../src/lead/atrStrengthMath.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const readJson = (rel) => {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; }
};

const fmtPct = (v, d = 1) =>
  typeof v === "number" && Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(d)}%` : "—";

function formatTable(title, rows, lb, limit) {
  const lines = [];
  const shown = rows.slice(0, limit);
  lines.push(`## ${title} (${shown.length} of ${rows.length})`);
  if (!shown.length) {
    lines.push("_None matched._", "");
    return lines.join("\n");
  }
  lines.push(`| Role | Ticker | ATR↑${lb.toUpperCase()} | vs Med | ATR↓Hi | Grp # | Grp >50d | Chg% | RS | ADR | 52wH | Layer |`);
  lines.push("|:----:|--------|-----:|-------:|-------:|:-----:|:--------:|-----:|---:|----:|-----:|-------|");
  for (const r of shown) {
    const roleLbl = r.role === "ALPHA" ? "👑 ALPHA" : r.role === "WEAK" ? "↓ WEAK" : r.role;
    const vsMed = r.deltaVsMed != null ? `${r.deltaVsMed >= 0 ? "+" : ""}${r.deltaVsMed.toFixed(1)}` : "—";
    const dHi = r.atrBelowHigh != null ? `-${r.atrBelowHigh.toFixed(1)}` : "—";
    const bdMark = r.blueDot ? " 🔵" : "";
    const grpBreadth = `${r.groupPctAbove50d ?? "—"}%${(r.groupBlueDotCount ?? 0) > 0 ? ` · 🔵${r.groupBlueDotCount}` : ""}`;
    lines.push(
      `| ${roleLbl} | **${r.t}**${bdMark} | **${r.atrAboveLow.toFixed(2)}**${r.isProxy ? "~" : ""} | ${vsMed} | ${dHi} | #${r.groupRank}/${r.groupSize} | ${grpBreadth} | ${fmtPct(r.chg)} | ${r.rs ?? "—"} | ${r.adr != null ? `${r.adr.toFixed(1)}%` : "—"} | ${fmtPct(r.off52, 0)} | ${r.theme} · ${r.layer} |`
    );
  }
  lines.push(`**Quick Copy:** \`${shown.map((r) => r.t).join(",")}\``, "");
  return lines.join("\n");
}

function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const noHealth = args.includes("--no-health");
  const lbIdx = args.indexOf("--lb");
  const lb = lbIdx >= 0 && args[lbIdx + 1] ? args[lbIdx + 1].toLowerCase() : "12m";
  const modeIdx = args.indexOf("--mode");
  const mode = modeIdx >= 0 && args[modeIdx + 1] ? args[modeIdx + 1].toLowerCase() : "summary";
  const limIdx = args.indexOf("--limit");
  const limit = limIdx >= 0 && Number.isFinite(Number(args[limIdx + 1]))
    ? Math.max(1, Math.min(100, Number(args[limIdx + 1])))
    : 15;

  const dash = readJson("public/dashboard_data.json");
  const rot = readJson("public/data/rs_rotation.json");
  const hist = readJson("public/data/rank_history.json") || {};
  const chain = readJson("public/data/chain_layers.json") || [];
  if (!dash?.stocks || !rot?.layers) {
    throw new Error("Missing public/dashboard_data.json or public/data/rs_rotation.json");
  }

  const rawMap = Object.fromEntries(dash.stocks.filter((s) => s?.ticker).map((s) => [s.ticker, s]));
  const stockMap = withEpsRating(rawMap);
  const members = Object.fromEntries(chain.map((c) => [`${c.themeId}|${c.layer}`, c.tickers || []]));
  const peakDates = Object.keys(hist).sort().slice(-PEAK_LOOKBACK);
  const layers = rot.layers.map((l) => {
    const key = `${l.themeId}|${l.name}`;
    const tks = members[key] || (l.holds || []).map((x) => x.t);
    const ph = peakDates.map((d) => hist?.[d]?.layers?.[key] ?? null);
    const { st, peak } = classify(l, ph.length ? ph : [l.now, l.w1, l.m1]);
    return { ...l, key, tks, hist: ph, st, peak };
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

  const res = buildAtrAlphaUniverse({
    stockMap,
    layers,
    tickerLayer,
    lookback: lb,
    opts: { noHealth },
  });

  if (asJson) {
    const strip = (arr) => arr.slice(0, limit).map(({ stock: _s, bars: _b, ...rest }) => rest);
    process.stdout.write(`${JSON.stringify({
      lookback: res.lookback,
      pipelineDate: dash.pipeline_meta?.last_run || "unknown",
      counts: res.counts,
      alphas: strip(res.alphas),
      bluedot: strip(res.bluedot),
      power: strip(res.power),
      weak: strip(res.weak),
    }, null, 2)}\n`);
    return;
  }

  const out = [];
  out.push(`# ThemePulse ATR Alpha Studio (${res.lookback.toUpperCase()} Low)`);
  out.push(`_Pipeline: ${dash.pipeline_meta?.last_run || "unknown"} · ${res.counts.alphas} Group Alphas · ${res.counts.bluedot} RS 🔵 × Group · ${res.counts.power} Tight Power · ${res.counts.weak} Weak Peers · ${res.counts.all} Liquid Equities_`, "");

  if (mode === "summary") {
    out.push(formatTable("🔵 RS × Group Double Tailwind (RS 🔵 Leaders Inside Broadly Participating Strong Groups)", res.bluedot, res.lookback, limit));
    out.push(formatTable("👑 Top Group Alphas (#1–#2 ATR↑Low in Leading/Emerging Layers)", res.alphas, res.lookback, limit));
    out.push(formatTable("🚀 Tight Power Leaders (High ATR↑Low · ≤1.5 ATR Below High)", res.power, res.lookback, Math.min(limit, 12)));
    out.push(formatTable("↓ Top Weak Peers (Worst Laggards Inside Strong Layers — Avoid / Short)", res.weak, res.lookback, Math.min(limit, 12)));
  } else {
    const map = {
      alphas: ["👑 Group Alphas", res.alphas],
      bluedot: ["🔵 RS × Group Double Tailwind", res.bluedot],
      power: ["🚀 Tight Power Leaders", res.power],
      weak: ["↓ Weak Peers", res.weak],
      all: ["All Ranked", res.all],
    };
    const [title, list] = map[mode] || map.alphas;
    out.push(formatTable(title, list, res.lookback, limit));
  }
  process.stdout.write(`${out.join("\n")}\n`);
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) main();
