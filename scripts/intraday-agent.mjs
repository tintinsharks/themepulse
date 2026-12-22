#!/usr/bin/env node
// ThemePulse — Stateful 15-Minute Intraday Analyst Runner
//
// Runs live intraday ThemePulse scan + 30m pivots + VCS + My 2026 DNA,
// compares against EVERY prior 15-minute checkpoint from today (and yesterday's close),
// persists the rolling JSON/Markdown journal under reports/intraday-journal/,
// and prints a cumulative delta desk briefing to stdout.
//
// Usage:
//   node scripts/intraday-agent.mjs --require-live     # RTH only (09:30–16:05 ET, Mon–Fri, non-holidays)
//   node scripts/intraday-agent.mjs --force            # run outside RTH (e.g., EOD wrap or test)
//   node scripts/intraday-agent.mjs --note "Thesis..." # append a timestamped qualitative desk note for today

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
  formatCumulativeAgentMarkdown,
  getEtClock,
  isRegularMarketHours,
  upsertSessionSnapshot,
} from "../src/lead/intradayAgentMath.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const JOURNAL_DIR = path.join(ROOT, "reports", "intraday-journal");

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

  const offline = args.includes("--offline");
  const force = args.includes("--force");
  const noWrite = args.includes("--no-write");
  const requireLive = args.includes("--require-live");

  const rth = isRegularMarketHours(now, { isHolidayFn: isUsMarketHoliday });
  if (!force && !offline && !rth.open) {
    console.log(`SKIPPED_OUTSIDE_RTH: ${rth.reason}`);
    return;
  }

  const res = await runZangerScan({ offline, write: false });
  if (requireLive && !res.hasLiveQuotes) {
    console.error(`intraday-agent: live quotes required but unavailable (${res.mode}).`);
    process.exit(2);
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
  const [{ orhSet, pivotByTicker }, vcsByTicker] = !offline && res._token
    ? await Promise.all([
        fetch30mPivots(pivotCandidates, res._token, { priceByTicker, stockMap: res.stockMap || {} }),
        fetchDailyVcsMap(pivotCandidates, res._token, { priceByTicker, zvrByTicker }),
      ])
    : [{ orhSet: new Set(), pivotByTicker: new Map() }, new Map()];

  const snapshot = buildIntradaySnapshot({ res, orhSet, pivotByTicker, vcsByTicker, now });
  const journalPath = path.join(JOURNAL_DIR, `${snapshot.date}.json`);
  const mdPath = path.join(JOURNAL_DIR, `${snapshot.date}.md`);
  const notesPath = path.join(JOURNAL_DIR, `${snapshot.date}-notes.json`);

  const existingJournal = readJsonSafe(journalPath, { date: snapshot.date, passes: [] });
  const priorPasses = (existingJournal.passes || []).filter((p) => p.etTime !== snapshot.etTime);
  const prevDayClose = findPriorTradingDayClose(snapshot.date);
  const deskNotes = readJsonSafe(notesPath, []);

  const progression = computeIntradayProgression(priorPasses, snapshot, prevDayClose);
  const updatedJournal = upsertSessionSnapshot(existingJournal, snapshot);
  const md = formatCumulativeAgentMarkdown({
    current: snapshot,
    progression,
    history: priorPasses,
    deskNotes,
  });

  if (!noWrite) {
    fs.mkdirSync(JOURNAL_DIR, { recursive: true });
    fs.writeFileSync(journalPath, JSON.stringify(updatedJournal, null, 2), "utf8");
    fs.writeFileSync(mdPath, md, "utf8");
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
