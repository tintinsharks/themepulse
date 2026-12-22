#!/usr/bin/env node
// ThemePulse — Stateful 15-Minute Intraday Analyst Runner (All 7 Desk Modules)
//
// Runs live intraday ThemePulse scan + 30m pivots + VCS + My 2026 DNA +
// live ThemePulse portfolio sync (/api/userdata), compares against EVERY prior
// 15-minute checkpoint from today (and yesterday's close), persists the rolling
// JSON/Markdown journal under reports/intraday-journal/, and prints a cumulative
// desk briefing (or 4:05 PM ET Closing-Bell Wrap with --eod) to stdout.
//
// Usage:
//   node scripts/intraday-agent.mjs --require-live           # RTH only (09:30–16:05 ET, Mon–Fri, non-holidays)
//   node scripts/intraday-agent.mjs --require-live --eod     # 4:05 PM ET Closing-Bell Wrap & Tomorrow Game Plan
//   node scripts/intraday-agent.mjs --force                  # run outside RTH (e.g., after-hours test)
//   node scripts/intraday-agent.mjs --note "Thesis..."       # append qualitative desk note for today
//   node scripts/intraday-agent.mjs --add-pos S 34.05 32.50 1000 2026-12-18
//   node scripts/intraday-agent.mjs --close-pos S
//   node scripts/intraday-agent.mjs --positions

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runZangerScan, isUsMarketHoliday } from "./zanger-scan.mjs";
import {
  fetch30mPivots,
  fetchDailyVcsMap,
  select30mPivotCandidates,
} from "./intraday-playbook.mjs";
import { zvrFor } from "../src/lead/math.js";
import {
  buildIntradaySnapshot,
  computeIntradayProgression,
  formatClosingWrapMarkdown,
  formatCumulativeAgentMarkdown,
  getEtClock,
  isRegularMarketHours,
  upsertSessionSnapshot,
} from "../src/lead/intradayAgentMath.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const BASE_URL = (process.env.TP_BASE_URL || "https://themepulse.vercel.app").replace(/\/$/, "");
const JOURNAL_DIR = path.join(ROOT, "reports", "intraday-journal");
const POSITIONS_PATH = path.join(JOURNAL_DIR, "positions.json");

function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function findPriorTradingDayClose(todayDate) {
  try {
    if (!fs.existsSync(JOURNAL_DIR)) return null;
    const files = fs
      .readdirSync(JOURNAL_DIR)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f.slice(0, 10) < todayDate)
      .sort();
    if (!files.length) return null;
    const prev = readJsonSafe(path.join(JOURNAL_DIR, files[files.length - 1]), null);
    if (!prev || !Array.isArray(prev.passes) || !prev.passes.length) return null;
    return prev.passes[prev.passes.length - 1];
  } catch {
    return null;
  }
}

function appendDeskNote(noteText, now = new Date()) {
  const et = getEtClock(now);
  fs.mkdirSync(JOURNAL_DIR, { recursive: true });
  const notesPath = path.join(JOURNAL_DIR, `${et.date}-notes.json`);
  const existing = readJsonSafe(notesPath, []);
  const arr = Array.isArray(existing) ? existing : [];
  arr.push({
    ts: now.toISOString(),
    etTime: et.hhmm,
    text: String(noteText || "").trim(),
  });
  fs.writeFileSync(notesPath, JSON.stringify(arr, null, 2), "utf8");
  console.log(`LOGGED_DESK_NOTE (${et.date} ${et.hhmm} ET): ${noteText}`);
}

function loadLocalPositions() {
  const raw = readJsonSafe(POSITIONS_PATH, []);
  return Array.isArray(raw) ? raw : [];
}

function saveLocalPositions(list) {
  fs.mkdirSync(JOURNAL_DIR, { recursive: true });
  fs.writeFileSync(POSITIONS_PATH, JSON.stringify(list, null, 2), "utf8");
}

function handlePositionCli(args, now) {
  const et = getEtClock(now);
  const addIdx = args.indexOf("--add-pos");
  if (addIdx >= 0) {
    const ticker = String(args[addIdx + 1] || "").trim().toUpperCase();
    const avgEntry = Number(args[addIdx + 2]);
    const stop = Number(args[addIdx + 3]);
    const shares = args[addIdx + 4] ? Number(args[addIdx + 4]) : null;
    const entryDate = args[addIdx + 5] || et.date;
    if (!ticker || !Number.isFinite(avgEntry) || avgEntry <= 0) {
      console.error("Usage: --add-pos <TICKER> <AVG_ENTRY> [STOP] [SHARES] [YYYY-MM-DD]");
      process.exit(1);
    }
    const list = loadLocalPositions().filter((p) => p.ticker !== ticker);
    list.push({
      ticker,
      avgEntry,
      stop: Number.isFinite(stop) && stop > 0 ? stop : null,
      shares: Number.isFinite(shares) && shares > 0 ? shares : null,
      entryDate,
    });
    saveLocalPositions(list);
    console.log(`SAVED_POSITION: ${JSON.stringify(list[list.length - 1])}`);
    return true;
  }

  const closeIdx = args.indexOf("--close-pos");
  if (closeIdx >= 0) {
    const ticker = String(args[closeIdx + 1] || "").trim().toUpperCase();
    const list = loadLocalPositions().filter((p) => p.ticker !== ticker);
    saveLocalPositions(list);
    console.log(`CLOSED_POSITION: ${ticker} (${list.length} remaining in positions.json)`);
    return true;
  }

  if (args.includes("--positions")) {
    console.log(JSON.stringify(loadLocalPositions(), null, 2));
    return true;
  }
  return false;
}

async function fetchRemotePortfolio(token) {
  if (!token) return [];
  try {
    const resp = await fetch(`${BASE_URL}/api/userdata`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) return [];
    const data = await resp.json().catch(() => null);
    return Array.isArray(data?.portfolio) ? data.portfolio : [];
  } catch {
    return [];
  }
}

function mergeOpenPositions(localList, remotePortfolio) {
  // When user has explicitly saved live brokerage positions in positions.json,
  // treat that as the authoritative live book so stale watchlist/portfolio tickers don't pollute alerts.
  if (Array.isArray(localList) && localList.length > 0) {
    return localList
      .filter((l) => l && l.ticker)
      .map((l) => ({ ...l, ticker: String(l.ticker).trim().toUpperCase() }));
  }
  const byTk = new Map();
  for (const r of remotePortfolio || []) {
    const tk = String(typeof r === "string" ? r : r?.ticker || "").trim().toUpperCase();
    if (!tk) continue;
    byTk.set(tk, typeof r === "object" && r ? { ...r, ticker: tk } : { ticker: tk });
  }
  return [...byTk.values()];
}

async function main() {
  const args = process.argv.slice(2);
  const now = new Date();

  const noteIdx = args.indexOf("--note");
  if (noteIdx >= 0) {
    const text = args[noteIdx + 1];
    if (!text) {
      console.error("intraday-agent: --note requires a message string");
      process.exit(1);
    }
    appendDeskNote(text, now);
    return;
  }

  if (handlePositionCli(args, now)) return;

  const offline = args.includes("--offline");
  const force = args.includes("--force");
  const eod = args.includes("--eod");
  const noWrite = args.includes("--no-write");
  const requireLive = args.includes("--require-live");

  const rth = isRegularMarketHours(now, { isHolidayFn: isUsMarketHoliday });
  if (!force && !offline) {
    if (eod) {
      // Allow EOD wrap on weekdays (non-holidays) from 15:55–18:00 ET
      const et = rth.et;
      if (et.weekday === "Sat" || et.weekday === "Sun" || isUsMarketHoliday(et.date)) {
        console.log(`SKIPPED_OUTSIDE_RTH: Weekend/Holiday (${et.pretty})`);
        return;
      }
      if (et.mins < 15 * 60 + 55 || et.mins > 18 * 60) {
        console.log(`SKIPPED_OUTSIDE_RTH: EOD wrap window is 15:55–18:00 ET (now ${et.pretty})`);
        return;
      }
    } else if (!rth.open) {
      console.log(`SKIPPED_OUTSIDE_RTH: ${rth.reason}`);
      return;
    }
  }

  const res = await runZangerScan({ offline, write: false });
  if (requireLive && !res.hasLiveQuotes) {
    console.error(`intraday-agent: live quotes required but unavailable (${res.mode}).`);
    process.exit(2);
  }

  // Load existing session passes early so we carry forward earlier-called tickers for Breakout Scorecard
  const etNow = getEtClock(now);
  const journalPath = path.join(JOURNAL_DIR, `${etNow.date}.json`);
  const existingJournal = readJsonSafe(journalPath, { date: etNow.date, passes: [] });
  const priorPasses = (existingJournal.passes || []).filter((p) => p.etTime !== etNow.hhmm);
  const priorTickerSet = new Set();
  for (const pass of priorPasses) {
    for (const t of pass.trackedTickers || []) {
      if (t?.ticker) priorTickerSet.add(t.ticker);
    }
  }

  // Build freshest live price & ZVR maps for 30m pivots and daily VCS
  const priceByTicker = new Map();
  const zvrByTicker = new Map();
  for (const [tk, s] of Object.entries(res.stockMap || {})) {
    const px = s?.px_live ?? s?.close ?? s?.price;
    if (typeof px === "number" && Number.isFinite(px) && px > 0) priceByTicker.set(tk, px);
    if (typeof s?.rel_volume === "number" && Number.isFinite(s.rel_volume) && s.rel_volume > 0) {
      zvrByTicker.set(tk, s.rel_volume);
    }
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
  const [{ orhSet, pivotByTicker }, vcsByTicker, remotePortfolio] = !offline && res._token
    ? await Promise.all([
        fetch30mPivots(pivotCandidates, res._token, { priceByTicker, stockMap: res.stockMap || {} }),
        fetchDailyVcsMap(pivotCandidates, res._token, { priceByTicker, zvrByTicker }),
        fetchRemotePortfolio(res._token),
      ])
    : [{ orhSet: new Set(), pivotByTicker: new Map() }, new Map(), []];

  const openPositions = mergeOpenPositions(loadLocalPositions(), remotePortfolio);

  const snapshot = buildIntradaySnapshot({
    res,
    orhSet,
    pivotByTicker,
    vcsByTicker,
    extraTickers: [...priorTickerSet],
    now,
  });

  const mdPath = path.join(JOURNAL_DIR, `${snapshot.date}.md`);
  const eodPath = path.join(JOURNAL_DIR, `${snapshot.date}-eod.md`);
  const notesPath = path.join(JOURNAL_DIR, `${snapshot.date}-notes.json`);

  const prevDayClose = findPriorTradingDayClose(snapshot.date);
  const deskNotes = readJsonSafe(notesPath, []);

  const progression = computeIntradayProgression(priorPasses, snapshot, prevDayClose, {
    openPositions,
    liveQuotes: res.liveQuotes || new Map(),
    stockMap: res.stockMap || {},
    pivotByTicker,
    now,
  });
  const updatedJournal = upsertSessionSnapshot(existingJournal, snapshot);
  const md = eod
    ? formatClosingWrapMarkdown({ current: snapshot, progression, history: priorPasses, deskNotes })
    : formatCumulativeAgentMarkdown({ current: snapshot, progression, history: priorPasses, deskNotes });

  if (!noWrite) {
    fs.mkdirSync(JOURNAL_DIR, { recursive: true });
    fs.writeFileSync(journalPath, JSON.stringify(updatedJournal, null, 2), "utf8");
    fs.writeFileSync(eod ? eodPath : mdPath, md, "utf8");
    fs.writeFileSync(path.join(JOURNAL_DIR, "latest.json"), JSON.stringify({ snapshot, progression }, null, 2), "utf8");
    fs.writeFileSync(path.join(JOURNAL_DIR, "latest.md"), md, "utf8");
  }

  process.stdout.write(`${md}\n`);
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch((err) => {
    console.error("intraday-agent error:", err?.message || err);
    process.exit(1);
  });
}
