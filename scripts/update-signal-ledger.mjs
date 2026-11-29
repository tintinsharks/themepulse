#!/usr/bin/env node
// Persistent Signal Ledger updater (ESM CLI).
// Reads:
//   - public/data/briefs/zanger-latest.json
//   - public/dashboard_data.json
//   - public/data/breadth.json
//   - public/data/signal_ledger.json (if present)
// Appends today's triggered signals (ZANGER, SB4%, SB$, QMAG, NextLead, BlueDot,
// EP, BGU, DE_READY), updates running forward closes/MFE/MAE/SPY-excess for open
// entries using today's closes, and writes public/data/signal_ledger.json.
//
// Usage:
//   node scripts/update-signal-ledger.mjs             # update & write public/data/signal_ledger.json
//   node scripts/update-signal-ledger.mjs --dry-run   # preview changes without writing

import fs from "node:fs";
import path from "node:path";
import {
  LEDGER_VERSION,
  appendDailySignals,
  createEmptyLedger,
  deriveRegime,
  normalizeSignalType,
  stampDailyCloses,
  summarizeAttribution,
} from "../src/lead/signalLedgerMath.js";
import { isOperatingEquity, isStaleBar, scoreAPlusSetup } from "../src/lead/math.js";
import { evalScanHits } from "../src/lead/scannerMath.js";
import { evaluateDay0EpBgu, evaluatePegDeFlags } from "../src/lead/epBguMath.js";

const ROOT = process.cwd();
const ZANGER_PATH = path.join(ROOT, "public", "data", "briefs", "zanger-latest.json");
const DASHBOARD_PATH = path.join(ROOT, "public", "dashboard_data.json");
const BREADTH_PATH = path.join(ROOT, "public", "data", "breadth.json");
const DEFAULT_OUT_PATH = path.join(ROOT, "public", "data", "signal_ledger.json");

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseArgs(argv) {
  const dryRun = argv.includes("--dry-run");
  const outIdx = argv.indexOf("--out");
  const outPath =
    outIdx >= 0 && argv[outIdx + 1]
      ? path.resolve(ROOT, argv[outIdx + 1])
      : DEFAULT_OUT_PATH;
  return { dryRun, outPath };
}

function readJsonOptional(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    console.warn(`Warning: failed to parse ${path.relative(ROOT, filePath)}: ${err.message}`);
    return null;
  }
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function posNum(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function isIsoDate(d) {
  return typeof d === "string" && ISO_DATE_RE.test(d);
}

function primaryThemeOf(s) {
  if (!s) return null;
  if (typeof s.theme === "string" && s.theme.trim()) return s.theme.trim();
  if (Array.isArray(s.themes) && s.themes.length) {
    const first = s.themes[0];
    if (typeof first === "string" && first.trim()) return first.trim();
    if (first && typeof first === "object" && first.theme) return String(first.theme).trim();
  }
  return s.sector ? String(s.sector).trim() : null;
}

function detectDashboardTradingDate(dashboard, breadth) {
  if (isIsoDate(breadth?.date)) return breadth.date;
  const counts = new Map();
  for (const s of Array.isArray(dashboard?.stocks) ? dashboard.stocks : []) {
    if (isIsoDate(s?.last_bar_date)) {
      counts.set(s.last_bar_date, (counts.get(s.last_bar_date) || 0) + 1);
    }
  }
  if (counts.size) {
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0][0];
  }
  if (isIsoDate(dashboard?.date)) return dashboard.date;
  return null;
}

function computeStockAPlusScore(s, breakoutTypes = [], themeCounts = null) {
  if (!s) return null;
  const theme = primaryThemeOf(s);
  const res = scoreAPlusSetup(
    {
      chg: num(s.change_pct),
      cr: num(s.cr_pct),
      rs: num(s.rs_rank),
      adr: num(s.adr20) ?? num(s.adr_pct),
      zvr: num(s.rel_volume),
      emaStack: Boolean(s.ema_stack),
      isFresh: Boolean(s.fresh_leg),
      ppCount: num(s.pp_count_30d) ?? 0,
      breakoutTypes,
      rsl: Boolean(s.rs_line_new_high || (num(s.rsl_hi_ago) != null && s.rsl_hi_ago <= 5)),
      theme,
    },
    { themeClusterCount: theme && themeCounts ? themeCounts.get(theme) || 0 : 0 }
  );
  return res?.score ?? null;
}

function extractZangerSignals(zanger, stockMap) {
  if (!zanger || typeof zanger !== "object") return { date: null, spyClose: null, signals: [] };

  const date =
    (isIsoDate(zanger.pipelineDate) && zanger.pipelineDate) ||
    (isIsoDate(zanger.stamp?.date) && zanger.stamp.date) ||
    (isIsoDate(zanger.clock?.session) && zanger.clock.session) ||
    null;

  const spyIdx = Array.isArray(zanger.market?.indices)
    ? zanger.market.indices.find((idx) => String(idx?.ticker || "").toUpperCase() === "SPY")
    : null;
  const spyClose = posNum(spyIdx?.price);

  const signals = [];
  const pushSig = (mover, rawType) => {
    const ticker = mover?.ticker ? String(mover.ticker).trim().toUpperCase() : "";
    const signalType = normalizeSignalType(rawType);
    const s = stockMap[ticker] || null;
    const entryPx = posNum(mover?.price) ?? posNum(mover?.close) ?? posNum(s?.close);
    if (!ticker || !signalType || entryPx == null) return;
    const aPlusScore =
      num(mover?.aPlusScore) ??
      scoreAPlusSetup({
        chg: num(mover?.chg) ?? num(s?.change_pct),
        fromOpen: num(mover?.fromOpen),
        cr: num(mover?.cr) ?? num(s?.cr_pct),
        rs: num(mover?.rs) ?? num(s?.rs_rank),
        adr: num(mover?.adr) ?? num(s?.adr20),
        zvr: num(mover?.zvr) ?? num(s?.rel_volume),
        emaStack: Boolean(s?.ema_stack),
        isFresh: Boolean(s?.fresh_leg),
        ppCount: num(s?.pp_count_30d) ?? 0,
        breakoutTypes: Array.isArray(mover?.breakoutTypes) ? mover.breakoutTypes : [signalType],
        rsl: Boolean(mover?.rsl),
        layerStatus: mover?.layerStatus || null,
        theme: mover?.theme || primaryThemeOf(s),
      })?.score ??
      null;

    signals.push({
      ticker,
      signalType,
      entryPx,
      aPlusScore,
      rs: num(mover?.rs) ?? num(s?.rs_rank),
      zvr: num(mover?.zvr) ?? num(s?.rel_volume),
      cr: num(mover?.cr) ?? num(s?.cr_pct),
      theme: mover?.theme || primaryThemeOf(s),
    });
  };

  for (const m of Array.isArray(zanger.zangerMovers) ? zanger.zangerMovers : []) {
    const types = Array.isArray(m?.breakoutTypes) ? [...m.breakoutTypes] : [];
    if (m?.qualifiesZanger && !types.some((t) => normalizeSignalType(t) === "ZANGER")) {
      types.push("ZANGER");
    }
    for (const t of types) pushSig(m, t);
  }

  for (const ep of Array.isArray(zanger.epMovers) ? zanger.epMovers : []) {
    pushSig(ep, ep?.type || ep?.kind || "EP");
  }

  for (const r of Array.isArray(zanger.onDeckRsl) ? zanger.onDeckRsl : []) {
    if (r?.rsl) pushSig(r, "BlueDot");
  }

  return { date, spyClose, signals };
}

function extractDashboardSignals(dashboard, dashDate, stockMap) {
  if (!dashboard || typeof dashboard !== "object" || !dashDate) return [];

  const themeCounts = new Map();
  const signals = [];

  const record = (ticker, signalType, meta = {}) => {
    const tk = String(ticker || "").trim().toUpperCase();
    const s = stockMap[tk] || null;
    const entryPx = posNum(meta.entryPx) ?? posNum(s?.close) ?? posNum(s?.price);
    if (!tk || !signalType || entryPx == null) return;
    const theme = meta.theme ?? primaryThemeOf(s);
    if (theme) themeCounts.set(theme, (themeCounts.get(theme) || 0) + 1);
    signals.push({
      ticker: tk,
      signalType,
      entryPx,
      aPlusScore: meta.aPlusScore ?? null,
      rs: meta.rs ?? num(s?.rs_rank),
      zvr: meta.zvr ?? num(s?.rel_volume),
      cr: meta.cr ?? num(s?.cr_pct),
      theme,
      _stock: s,
    });
  };

  // 1. Stockbee 4% & Stockbee $ from momentum_burst
  const mbList = Array.isArray(dashboard.momentum_burst)
    ? dashboard.momentum_burst
    : dashboard.momentum_burst && typeof dashboard.momentum_burst === "object"
      ? Object.values(dashboard.momentum_burst)
      : [];
  for (const m of mbList) {
    if (!m || typeof m !== "object" || !m.ticker) continue;
    const tk = String(m.ticker).trim().toUpperCase();
    const s = stockMap[tk];
    if (s && (!isOperatingEquity(s) || isStaleBar(s, dashDate))) continue;
    if (!s && !m.in_universe) continue;
    const scans = Array.isArray(m.scan) ? m.scan : [];
    const theme = primaryThemeOf(m) ?? primaryThemeOf(s);
    const baseMeta = {
      entryPx: posNum(m.close),
      rs: num(m.rs_rank) ?? num(s?.rs_rank),
      zvr: num(m.vol_ratio) ?? num(s?.rel_volume),
      cr: num(m.close_range) ?? num(s?.cr_pct),
      theme,
    };
    if (scans.includes("4%") || m.type === "pct_breakout") record(tk, "SB4%", baseMeta);
    if (scans.includes("$") || m.type === "dollar_breakout") record(tk, "SB$", baseMeta);
  }

  // 2. Qullamaggie A/A+ setups from qmag_setups
  for (const q of Array.isArray(dashboard.qmag_setups) ? dashboard.qmag_setups : []) {
    if (!q?.ticker) continue;
    const grade = String(q.grade || "").toUpperCase();
    if (grade !== "A+" && grade !== "A") continue;
    const tk = String(q.ticker).trim().toUpperCase();
    const s = stockMap[tk];
    if (!s || !isOperatingEquity(s) || isStaleBar(s, dashDate)) continue;
    record(tk, "QMAG", {
      zvr: num(q.vol_ratio) ?? num(s.rel_volume),
    });
  }

  // 3. NextLead & BlueDot via pure scannerMath.evalScanHits
  for (const s of Object.values(stockMap)) {
    if (!s?.ticker || !isOperatingEquity(s) || isStaleBar(s, dashDate)) continue;
    const hits = evalScanHits(s);
    if (!hits) continue;
    if (hits.nextlead) record(s.ticker, "NextLead");
    if (hits.bluedot) record(s.ticker, "BlueDot");
  }

  // 4. Day-0 EP & BGU via pure epBguMath.evaluateDay0EpBgu
  const epBguRows = evaluateDay0EpBgu({
    stockMap,
    epSignals: Array.isArray(dashboard.ep_signals) ? dashboard.ep_signals : [],
    historicalEarningsMovers: Array.isArray(dashboard.historical_earnings_movers)
      ? dashboard.historical_earnings_movers
      : [],
    passesFilters: (s) => isOperatingEquity(s) && !isStaleBar(s, dashDate),
  });
  for (const row of epBguRows) {
    const sigType = row.kind === "EP" ? "EP" : "BGU";
    record(row.t, sigType, {
      entryPx: row.px,
      rs: row.rs,
      zvr: row.zvr,
      cr: row.cr,
    });
  }

  // 5. Delayed-Entry Ready (DE_READY) via pure epBguMath.evaluatePegDeFlags
  const pegRows = evaluatePegDeFlags({
    stockMap,
    pegSetups: Array.isArray(dashboard.peg_setups) ? dashboard.peg_setups : [],
    epSignals: Array.isArray(dashboard.ep_signals) ? dashboard.ep_signals : [],
    historicalEarningsMovers: Array.isArray(dashboard.historical_earnings_movers)
      ? dashboard.historical_earnings_movers
      : [],
    passesFilters: (s) => isOperatingEquity(s) && !isStaleBar(s, dashDate),
  });
  for (const row of pegRows) {
    if (!row.deReady) continue;
    record(row.t, "DE_READY", {
      entryPx: row.px,
      rs: row.rs,
      zvr: row.zvr,
    });
  }

  // Fill A+ setup score using shared scoreAPlusSetup math and strip private _stock handle.
  return signals.map(({ _stock, ...rest }) => ({
    ...rest,
    aPlusScore: rest.aPlusScore ?? computeStockAPlusScore(_stock, [rest.signalType], themeCounts),
  }));
}

function main() {
  const { dryRun, outPath } = parseArgs(process.argv.slice(2));

  const existing = readJsonOptional(outPath) || createEmptyLedger();
  const zanger = readJsonOptional(ZANGER_PATH);
  const dashboard = readJsonOptional(DASHBOARD_PATH);
  const breadth = readJsonOptional(BREADTH_PATH);

  const stockMap = {};
  const closeMap = {};
  for (const s of Array.isArray(dashboard?.stocks) ? dashboard.stocks : []) {
    if (!s?.ticker) continue;
    const tk = String(s.ticker).trim().toUpperCase();
    stockMap[tk] = s;
    const close = posNum(s.close) ?? posNum(s.price);
    if (close != null) {
      closeMap[tk] = {
        close,
        high: posNum(s.day_high) ?? close,
        low: posNum(s.day_low) ?? close,
      };
    }
  }

  const dashDate = detectDashboardTradingDate(dashboard, breadth);
  const dashSpyClose =
    posNum(breadth?.conditions?.market_gate?.indices?.SPY?.close) ??
    posNum(breadth?.conditions?.index_trends?.SPY?.close) ??
    posNum(stockMap.SPY?.close);
  if (dashSpyClose != null && !closeMap.SPY) {
    closeMap.SPY = { close: dashSpyClose, high: dashSpyClose, low: dashSpyClose };
  }

  const dashRegime = deriveRegime({ breadth });
  const zangerRegime = deriveRegime({ zangerMarket: zanger?.market, breadth });
  const zangerExtracted = extractZangerSignals(zanger, stockMap);
  const dashSignals = extractDashboardSignals(dashboard, dashDate, stockMap);

  const beforeCount = Array.isArray(existing.entries) ? existing.entries.length : 0;
  let next = existing;

  // Apply chronologically so earlier-date Zanger entries get stamped by newer dashboard closes.
  if (zangerExtracted.date && zangerExtracted.signals.length && zangerExtracted.date !== dashDate) {
    if (!dashDate || zangerExtracted.date < dashDate) {
      next = appendDailySignals(next, {
        date: zangerExtracted.date,
        regime: zangerRegime,
        spyClose: zangerExtracted.spyClose ?? dashSpyClose,
        signals: zangerExtracted.signals,
      });
    }
  }

  if (dashDate) {
    // Seed any intermediate NYSE session dates from breadth.history so missed runs never shift T+1/5/10/20 offsets
    const earliestEntryDate = next.entries.length ? next.entries[0].date : null;
    if (earliestEntryDate && Array.isArray(breadth?.history)) {
      const calDates = breadth.history
        .map((h) => h?.date)
        .filter((d) => isIsoDate(d) && d >= earliestEntryDate && d <= dashDate);
      if (calDates.length) {
        const merged = [...new Set([...(next.tradingDates || []), ...calDates])].sort((a, b) =>
          a.localeCompare(b)
        );
        next = { ...next, tradingDates: merged };
      }
    }

    // 1. Stamp today's closes onto all open prior-date ledger entries (T+1/5/10/20, MFE/MAE, SPY alpha)
    next = stampDailyCloses(next, closeMap, dashSpyClose, dashDate);

    // 2. Append today's triggered signals (combining Zanger if same session date)
    const sameDayZanger = zangerExtracted.date === dashDate ? zangerExtracted.signals : [];
    next = appendDailySignals(next, {
      date: dashDate,
      regime: sameDayZanger.length ? zangerRegime : dashRegime,
      spyClose: dashSpyClose ?? zangerExtracted.spyClose,
      signals: [...sameDayZanger, ...dashSignals],
    });
  }

  if (zangerExtracted.date && zangerExtracted.signals.length && dashDate && zangerExtracted.date > dashDate) {
    next = appendDailySignals(next, {
      date: zangerExtracted.date,
      regime: zangerRegime,
      spyClose: zangerExtracted.spyClose ?? dashSpyClose,
      signals: zangerExtracted.signals,
    });
  }

  const afterCount = next.entries.length;
  const added = afterCount - beforeCount;
  const summary = summarizeAttribution(next);
  const countsByType = summary.signals
    .filter((s) => s.count > 0)
    .map((s) => `${s.signalType}:${s.count}`)
    .join(", ");

  if (dryRun) {
    console.log(
      `[dry-run] signal_ledger v${LEDGER_VERSION}: ${beforeCount} -> ${afterCount} entries (+${added}) | tradingDates=${next.tradingDates.length} | dashDate=${dashDate || "—"} (${dashRegime}) | zangerDate=${zangerExtracted.date || "—"}`
    );
    console.log(`[dry-run] breakdown: ${countsByType || "none"}`);
    console.log(`[dry-run] no file written (${path.relative(ROOT, outPath)})`);
    return;
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmpPath = `${outPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, outPath);

  console.log(
    `Updated ${path.relative(ROOT, outPath)} (v${LEDGER_VERSION}): ${beforeCount} -> ${afterCount} entries (+${added}) | tradingDates=${next.tradingDates.length} | regime=${dashRegime}`
  );
  if (countsByType) console.log(`Signals: ${countsByType}`);
}

main();
