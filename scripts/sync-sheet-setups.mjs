#!/usr/bin/env node
// ThemePulse Systematic Google Sheet Sync CLI
// Runs ThemePulse's 5-Point Tier-1 Confluence Engine and appends net-new
// Tier-1 Best Setups + Coiled On Deck rows (deduped by YYYY-MM-DD-TICKER)
// into `Playbook Movers Log` (A:AD) and updates `Daily Session Log` (A:M).
//
// Usage:
//   node scripts/sync-sheet-setups.mjs --dry-run
//   node scripts/sync-sheet-setups.mjs --offline --dry-run
//   node scripts/sync-sheet-setups.mjs --window "Intraday Open"
//   npm run sync-sheet

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { runZangerScan } from "./zanger-scan.mjs";

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_SHEET_ID = "1E9Qzmq4pt5V1VFVA8few-OZJfOn6VUeZmGR6BtoRRhY";

export function formatTierLabel(confluenceScore, isCoiledWatch = false) {
  if (isCoiledWatch) return "Coiled Watch";
  if (confluenceScore >= 5) return "T1 (5/5)";
  if (confluenceScore === 4) return "T1 (4/5)";
  return "T2 (3/5)";
}

export function classifyRegime(damagedCount = 0) {
  const n = Number(damagedCount) || 0;
  if (n >= 8) return "Caution (8+ DMG)";
  if (n >= 5) return "Watch (5-7 DMG)";
  return "Clean (0-4 DMG)";
}

export function inferPrimaryPreset(screens = [], isSurgingLayer = false) {
  const set = new Set(screens || []);
  if (set.has("Early")) return "Early";
  if (set.has("Tight Bases")) return "Tight Bases (2DT)";
  if (set.has("Pullback")) return "Pullback (ROC²)";
  if (set.has("Go-To")) return "★ Go-To";
  if (isSurgingLayer) return "Surging Live";
  return "★ Go-To";
}

export function detectEntryWindow(etClock = null) {
  const h = etClock?.hours ?? 16;
  const m = etClock?.minutes ?? 0;
  const mins = h * 60 + m;
  if (mins >= 9 * 60 + 30 && mins < 11 * 60 + 15) return "Intraday Open";
  if (mins >= 11 * 60 + 15 && mins < 14 * 60 + 45) return "Intraday Midday";
  if (mins >= 14 * 60 + 45 && mins < 16 * 60 + 5) return "Power Hour";
  return "EOD Review";
}

export function dedupeNewSetups(existingIds, candidates, dateStr) {
  const seen = new Set(existingIds || []);
  const kept = [];
  for (const c of candidates || []) {
    if (!c?.ticker) continue;
    const id = `${dateStr}-${c.ticker.toUpperCase()}`;
    if (seen.has(id)) continue;
    seen.add(id);
    kept.push(c);
  }
  return kept;
}

export function buildMoversLogRow(rowNum, p, {
  dateStr,
  windowLabel,
  regimeLabel,
  spyRef,
  isCoiledWatch = false,
  defaultTraded = "WATCH",
} = {}) {
  const r = rowNum;
  const screens = Array.isArray(p.screens) ? p.screens : [];
  const tier = formatTierLabel(p.confluenceScore ?? 0, isCoiledWatch);
  const preset = inferPrimaryPreset(screens, Boolean(p.isSurgingLayer));
  const themeLayer = [p.theme, p.layer].filter((x) => x && x !== "—").join(" · ") || "—";
  const tags = Array.isArray(p.confluenceTags) ? p.confluenceTags.join(" · ") : "";
  const refPx = typeof p.price === "number" && Number.isFinite(p.price) ? +p.price.toFixed(2) : "";
  const zvr = typeof p.zvr === "number" && Number.isFinite(p.zvr) ? +p.zvr.toFixed(2) : "";
  const crFrac = typeof p.cr === "number" && Number.isFinite(p.cr) ? +(p.cr / 100).toFixed(4) : "";
  const roc2Val = typeof p.roc2 === "number" && Number.isFinite(p.roc2) ? Math.round(p.roc2) : "";
  const noteParts = [
    isCoiledWatch ? `Coiled On Deck (${screens.join("+")})` : `Tier-1 ${tier} (${screens.join("+")})`,
    p.topHeadline ? String(p.topHeadline).slice(0, 110) : null,
  ].filter(Boolean);

  return [
    `=IF(E${r}="","",TEXT(B${r},"yyyy-mm-dd")&"-"&E${r})`,
    dateStr,
    windowLabel,
    tier,
    p.ticker,
    preset,
    screens.join("+") || preset,
    tags,
    themeLayer,
    p.grade || "B",
    p.rs ?? "",
    p.layerRs ?? "",
    roc2Val,
    regimeLabel,
    refPx,
    zvr,
    crFrac,
    `=IF(ISNUMBER(O${r}),ROUND(O${r}*0.93,2),"")`,
    `=IF(E${r}="","",IFERROR(GOOGLEFINANCE(E${r},"price"),""))`,
    `=IF(OR(NOT(ISNUMBER(S${r})),NOT(ISNUMBER(O${r})),AND(C${r}="EOD Review",WORKDAY(B${r},1)>TODAY())),"",(S${r}-O${r})/O${r})`,
    typeof spyRef === "number" && Number.isFinite(spyRef) ? +spyRef.toFixed(2) : "",
    `=IF(AND(ISNUMBER(T${r}),ISNUMBER(U${r})),T${r}-((GOOGLEFINANCE("SPY","price")-U${r})/U${r}),"")`,
    `=IF(OR(E${r}="",NOT(ISNUMBER(O${r})),NOT(ISNUMBER(T${r}))),"",IF(WORKDAY(B${r},1)>TODAY(),MAX(0,T${r}),IFERROR((MAX(IF(ISNUMBER(S${r}),S${r},0),MAX(INDEX(GOOGLEFINANCE(E${r},"high",WORKDAY(B${r},1),TODAY()),0,2)))-O${r})/O${r},MAX(0,T${r}))))`,
    `=IF(OR(E${r}="",NOT(ISNUMBER(O${r})),NOT(ISNUMBER(T${r}))),"",IF(WORKDAY(B${r},1)>TODAY(),MIN(0,T${r}),IFERROR((MIN(IF(ISNUMBER(S${r}),S${r},999999),MIN(INDEX(GOOGLEFINANCE(E${r},"low",WORKDAY(B${r},1),TODAY()),0,2)))-O${r})/O${r},MIN(0,T${r}))))`,
    `=IF(OR(E${r}="",NOT(ISNUMBER(O${r})),WORKDAY(B${r},1)>TODAY()),"",IFERROR((INDEX(GOOGLEFINANCE(E${r},"close",WORKDAY(B${r},1),WORKDAY(B${r},1)+4),2,2)-O${r})/O${r},""))`,
    `=IF(OR(E${r}="",NOT(ISNUMBER(O${r})),WORKDAY(B${r},5)>TODAY()),"",IFERROR((INDEX(GOOGLEFINANCE(E${r},"close",WORKDAY(B${r},5),WORKDAY(B${r},5)+4),2,2)-O${r})/O${r},""))`,
    `=IF(NOT(ISNUMBER(T${r})),"",IF(AB${r}="YES",-1,T${r}/0.07))`,
    `=IF(NOT(ISNUMBER(X${r})),"",IF(X${r}<=-0.07,"YES","NO"))`,
    defaultTraded,
    noteParts.join(" — "),
  ];
}

export function buildDailySessionRow(scanRes, dateStr) {
  const m = scanRes?.market || {};
  const idx = (tk) => m.indices?.find((x) => x.ticker === tk) || null;
  const spy = idx("SPY");
  const qqq = idx("QQQ");
  const iwm = idx("IWM");
  const vixVal = typeof m.vix === "number" ? m.vix : (m.vix?.price ?? "");
  const dmgN = scanRes?.leaderDamage?.damagedLeaders?.length || 0;
  const regime = classifyRegime(dmgN);

  const surgingTop = (scanRes?.liveLayerHeat?.surging || [])
    .slice(0, 3)
    .map((r) => `${r.theme} · ${r.name} (${r.medChg >= 0 ? "+" : ""}${r.medChg.toFixed(1)}%)`)
    .join(" · ");

  const allLayers = scanRes?.layers || [];
  const infl = allLayers
    .filter((l) => typeof l.roc2 === "number" && l.roc2 >= 20)
    .sort((a, b) => b.roc2 - a.roc2)
    .slice(0, 3)
    .map((l) => `${l.theme} · ${l.name} (+${Math.round(l.roc2)})`)
    .join(" · ");
  const roll = allLayers
    .filter((l) => typeof l.roc2 === "number" && l.roc2 <= -15)
    .sort((a, b) => a.roc2 - b.roc2)
    .slice(0, 3)
    .map((l) => `${l.theme} · ${l.name} (${Math.round(l.roc2)})`)
    .join(" · ");

  const tier1Calls = (scanRes?.bestSetups?.tier1 || [])
    .map((p) => `${p.ticker} (${p.confluenceScore}/5)`)
    .join(", ");

  const pctFrac = (v) => (typeof v === "number" && Number.isFinite(v) ? +(v / 100).toFixed(4) : "");
  const takeaway = `${regime} · ${scanRes?.bestSetups?.tier1?.length || 0} Tier-1 setups · ${scanRes?.zangerMovers?.filter((x) => x.isBreakout).length || 0} breakouts.`;

  return [
    dateStr,
    spy?.price != null ? +spy.price.toFixed(2) : "",
    pctFrac(spy?.change),
    pctFrac(qqq?.change),
    pctFrac(iwm?.change),
    typeof vixVal === "number" && Number.isFinite(vixVal) ? +vixVal.toFixed(1) : "",
    dmgN,
    regime,
    surgingTop || "—",
    infl || "—",
    roll || "—",
    tier1Calls || "None",
    takeaway,
  ];
}

function runGsheets(args) {
  return execFileSync("gsheets", args, { encoding: "utf8" });
}

function readExistingIds(sheetId, tabName) {
  const out = runGsheets(["readonly", "read", sheetId, `${tabName}!A2:A1000`]);
  const ids = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return ids;
}

function parseArgs(argv) {
  const opts = {
    sheetId: DEFAULT_SHEET_ID,
    offline: false,
    dryRun: false,
    window: null,
    includeCoiled: true,
    maxCoiled: 3,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--offline") opts.offline = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--no-coiled") opts.includeCoiled = false;
    else if (a === "--sheet-id" && argv[i + 1]) opts.sheetId = argv[++i];
    else if (a === "--window" && argv[i + 1]) opts.window = argv[++i];
    else if (a === "--max-coiled" && argv[i + 1]) opts.maxCoiled = Number(argv[++i]) || 3;
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const scanRes = await runZangerScan({ offline: opts.offline, noWrite: true, quiet: true });
  const dateStr = scanRes?.clock?.session || scanRes?.pipelineDate || new Date().toISOString().slice(0, 10);
  const windowLabel = opts.window || detectEntryWindow(scanRes?.clock);
  const dmgN = scanRes?.leaderDamage?.damagedLeaders?.length || 0;
  const regimeLabel = classifyRegime(dmgN);

  const spyIdx = scanRes?.market?.indices?.find((i) => i.ticker === "SPY");
  const spyRef = spyIdx?.price ?? scanRes?.stockMap?.SPY?.close ?? null;

  const existingLogIds = readExistingIds(opts.sheetId, "Playbook Movers Log");
  const existingDailyDates = readExistingIds(opts.sheetId, "Daily Session Log");

  const rawCandidates = [
    ...(scanRes?.bestSetups?.tier1 || []).map((p) => ({ ...p, _coiled: false })),
    ...(opts.includeCoiled ? (scanRes?.bestSetups?.coiledWatch || []).slice(0, opts.maxCoiled).map((p) => ({ ...p, _coiled: true })) : []),
  ];

  const netNew = dedupeNewSetups(existingLogIds, rawCandidates, dateStr);
  const startRow = existingLogIds.length + 2;
  const rowsToWrite = netNew.map((p, i) =>
    buildMoversLogRow(startRow + i, p, {
      dateStr,
      windowLabel,
      regimeLabel,
      spyRef,
      isCoiledWatch: Boolean(p._coiled),
    })
  );

  const dailyExistsIdx = existingDailyDates.findIndex((d) => d === dateStr);
  const dailyRowNum = dailyExistsIdx >= 0 ? dailyExistsIdx + 2 : existingDailyDates.length + 2;
  const dailyRow = buildDailySessionRow(scanRes, dateStr);

  console.log(`Sync summary (${dateStr} · ${windowLabel} · ${regimeLabel}):`);
  console.log(`  Existing Movers Log rows : ${existingLogIds.length}`);
  console.log(`  Candidates evaluated     : ${rawCandidates.length} (${rawCandidates.map((c) => c.ticker).join(", ") || "none"})`);
  console.log(`  Net-new rows to append   : ${rowsToWrite.length} (${netNew.map((c) => c.ticker).join(", ") || "0 — all deduped"})`);
  console.log(`  Daily Session Log row    : ${dailyExistsIdx >= 0 ? `update row ${dailyRowNum}` : `append row ${dailyRowNum}`}`);

  if (opts.dryRun) {
    if (rowsToWrite.length) {
      console.log("\nPreview of net-new rows (first 10 cols):");
      for (const r of rowsToWrite) console.log(" ", r.slice(1, 10).join(" | "));
    }
    console.log("\n[dry-run] No changes written to Google Sheet.");
    return;
  }

  const batchOps = [];
  if (rowsToWrite.length) {
    batchOps.push({
      op: "write",
      range: `'Playbook Movers Log'!A${startRow}`,
      data: rowsToWrite,
    });
  }
  batchOps.push({
    op: "write",
    range: `'Daily Session Log'!A${dailyRowNum}`,
    data: [dailyRow],
  });

  const tmpFile = path.join(os.tmpdir(), `tp-sheet-sync-${Date.now()}.json`);
  fs.writeFileSync(tmpFile, JSON.stringify(batchOps, null, 2));
  try {
    const out = runGsheets(["mutate", "batch", opts.sheetId, "-f", tmpFile]);
    console.log(out.trim());
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main().catch((err) => {
    console.error("sync-sheet-setups failed:", err?.message || err);
    process.exit(1);
  });
}
