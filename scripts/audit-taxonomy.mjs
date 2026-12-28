#!/usr/bin/env node
// Audit (and optionally prune) public/data/chain_taxonomy.json against the live
// universe in public/dashboard_data.json.
//
// Usage:
//   node scripts/audit-taxonomy.mjs             # read-only report
//   node scripts/audit-taxonomy.mjs --prune-dead # remove dead/duplicate curated tickers

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isOperatingEquity } from "../src/lead/math.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const isEtfLayer = (entry) => /\betfs?\b/i.test(String(entry?.layer || ""));

export function auditTaxonomy(taxonomy, dashboard) {
  const stocks = Array.isArray(dashboard?.stocks) ? dashboard.stocks : [];
  const stockByTicker = new Map();
  for (const s of stocks) {
    if (s && s.ticker) stockByTicker.set(s.ticker, s);
  }

  const drawer = Array.isArray(taxonomy?.drawer) ? taxonomy.drawer : [];
  const industryMap = taxonomy?.industryMap || {};
  const layersBackedByIndustry = new Set();
  for (const target of Object.values(industryMap)) {
    if (Array.isArray(target) && target.length >= 2) {
      layersBackedByIndustry.add(`${target[0]}/${target[1]}`);
    } else if (typeof target === "string") {
      layersBackedByIndustry.add(target);
    }
  }

  const deadCurated = [];
  const dupWithinLayer = [];
  const thinLayers = [];
  const curatedLiveSet = new Set();
  const layerLiveSets = [];

  for (const entry of drawer) {
    const label = `${entry.theme || "?"}/${entry.layer || "?"}`;
    const tickers = Array.isArray(entry.tickers) ? entry.tickers : [];
    const etfLayer = isEtfLayer(entry);
    const seen = new Set();
    const live = [];
    for (const t of tickers) {
      if (seen.has(t)) {
        dupWithinLayer.push(`${label}:${t}`);
        continue;
      }
      seen.add(t);
      if (stockByTicker.has(t)) {
        live.push(t);
        curatedLiveSet.add(t);
      } else if (!etfLayer) {
        deadCurated.push({ theme: entry.theme, layer: entry.layer, ticker: t, key: `${entry.layer}:${t}` });
      }
    }
    const backed = layersBackedByIndustry.has(label) || layersBackedByIndustry.has(entry.layer);
    if (!etfLayer && !backed && live.length < 5) {
      thinLayers.push({ label, count: live.length, tickers: live });
    }
    if (!etfLayer) layerLiveSets.push({ label, set: new Set(live) });
  }

  // Near-duplicate layer pairs (>= 80% overlap relative to the smaller layer).
  const nearDuplicates = [];
  for (let i = 0; i < layerLiveSets.length; i++) {
    for (let j = i + 1; j < layerLiveSets.length; j++) {
      const a = layerLiveSets[i];
      const b = layerLiveSets[j];
      const minSize = Math.min(a.set.size, b.set.size);
      if (minSize === 0) continue;
      let shared = 0;
      for (const t of a.set) if (b.set.has(t)) shared++;
      const overlap = shared / minSize;
      if (overlap >= 0.8) {
        nearDuplicates.push({
          a: a.label,
          aCount: a.set.size,
          b: b.label,
          bCount: b.set.size,
          shared,
          overlapPct: Math.round(overlap * 100),
        });
      }
    }
  }

  // Unplaced liquid operating equities (>=$10M/day ADV and not in curated layers or mapped industry).
  const mappedIndustries = new Set(Object.keys(industryMap));
  const unplacedLiquid = [];
  for (const s of stocks) {
    if (!isOperatingEquity(s)) continue;
    const adv = s.avg_dollar_vol_raw ?? ((s.avg_volume_raw ?? 0) * (s.close || s.price || 0));
    if (adv < 10e6) continue;
    if (curatedLiveSet.has(s.ticker)) continue;
    if (s.industry && mappedIndustries.has(s.industry)) continue;
    unplacedLiquid.push({
      ticker: s.ticker,
      company: s.company || "",
      industry: s.industry || "",
      advM: +(adv / 1e6).toFixed(1),
      rs: s.rs_rank ?? null,
    });
  }
  unplacedLiquid.sort((a, b) => b.advM - a.advM);

  return {
    layerCount: drawer.length,
    universeCount: stocks.length,
    deadCurated,
    dupWithinLayer,
    thinLayers,
    nearDuplicates,
    unplacedLiquid,
  };
}

export function pruneDeadCurated(taxonomy, dashboard) {
  const stockSet = new Set((dashboard?.stocks || []).map((s) => s?.ticker).filter(Boolean));
  let removed = 0;
  let deduped = 0;
  const nextDrawer = (taxonomy.drawer || []).map((entry) => {
    const etfLayer = isEtfLayer(entry);
    const seen = new Set();
    const nextTickers = [];
    for (const t of entry.tickers || []) {
      if (seen.has(t)) {
        deduped++;
        continue;
      }
      seen.add(t);
      if (!etfLayer && !stockSet.has(t)) {
        removed++;
        continue;
      }
      nextTickers.push(t);
    }
    return { ...entry, tickers: nextTickers };
  });
  return {
    taxonomy: {
      ...taxonomy,
      drawer: nextDrawer,
      generated: new Date().toISOString().slice(0, 10),
    },
    removed,
    deduped,
  };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const prune = process.argv.includes("--prune-dead");
  const taxPath = path.join(ROOT, "public/data/chain_taxonomy.json");
  const dashPath = path.join(ROOT, "public/dashboard_data.json");

  const tax = JSON.parse(fs.readFileSync(taxPath, "utf8"));
  const dash = JSON.parse(fs.readFileSync(dashPath, "utf8"));

  if (prune) {
    const { taxonomy: cleaned, removed, deduped } = pruneDeadCurated(tax, dash);
    if (removed > 0 || deduped > 0) {
      fs.writeFileSync(taxPath, JSON.stringify(cleaned));
      console.log(`Pruned ${removed} dead curated tickers and ${deduped} duplicates from ${taxPath}`);
    } else {
      console.log(`No dead curated tickers or duplicates to prune in ${taxPath}`);
    }
  }

  const freshTax = prune ? JSON.parse(fs.readFileSync(taxPath, "utf8")) : tax;
  const report = auditTaxonomy(freshTax, dash);
  console.log(`Taxonomy audit (${report.layerCount} drawer layers vs ${report.universeCount} universe stocks):`);
  console.log(`  Dead curated tickers:     ${report.deadCurated.length}`);
  if (report.deadCurated.length) {
    console.log("   ", report.deadCurated.map((d) => d.key).join(", "));
  }
  console.log(`  Duplicate layer entries:  ${report.dupWithinLayer.length}`);
  console.log(`  Near-duplicate pairs:     ${report.nearDuplicates.length}`);
  for (const p of report.nearDuplicates) {
    console.log(`    ~${p.overlapPct}%  ${p.a} (${p.aCount})  ~  ${p.b} (${p.bCount})`);
  }
  console.log(`  Thin layers (<5 live):    ${report.thinLayers.length}`);
  for (const t of report.thinLayers) {
    console.log(`    ${t.label} [${t.count}]: ${t.tickers.join(", ")}`);
  }
  console.log(`  Unplaced liquid equities: ${report.unplacedLiquid.length}`);
  for (const u of report.unplacedLiquid.slice(0, 10)) {
    console.log(`    ${u.ticker} (${u.company}) — $${u.advM}M/d | ${u.industry || "no industry"} | RS ${u.rs ?? "—"}`);
  }
}
