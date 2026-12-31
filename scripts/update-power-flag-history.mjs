// Generates and incrementally updates power_flag_history.json (rolling 20 trading days).
// - When run with --backfill, replays recent `Pipeline full` git commits for public/dashboard_data.json
//   so the Swimlane Matrix starts populated with real multi-week history.
// - During `vite build` (via optimize-dashboard-data.mjs), appends/refreshes the latest
//   public/dashboard_data.json day cleanly into dist/data/power_flag_history.json without
//   ever mutating public/dashboard_data.json.

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  MAX_HISTORY_DAYS,
  buildDailyPowerFlagSnapshot,
  upsertPowerFlagHistory,
} from "../src/lead/powerFlagHistoryMath.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function inferSnapshotDate(dash) {
  const sample = (dash?.stocks || []).find((s) => s?.ticker === "SPY" || s?.ticker === "AAPL" || s?.last_bar_date);
  if (sample?.last_bar_date && /^\d{4}-\d{2}-\d{2}/.test(sample.last_bar_date)) {
    return sample.last_bar_date.slice(0, 10);
  }
  return typeof dash?.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(dash.date)
    ? dash.date.slice(0, 10)
    : new Date().toISOString().slice(0, 10);
}

export function backfillFromGit({ maxDays = MAX_HISTORY_DAYS, quiet = false } = {}) {
  let logOut = "";
  try {
    logOut = execFileSync(
      "git",
      ["log", "-n", "120", "--format=%h|%s", "--", "public/dashboard_data.json"],
      { cwd: ROOT, encoding: "utf8" }
    );
  } catch {
    return { updatedAt: new Date().toISOString(), days: [] };
  }

  // Pick the latest commit per trading bar date
  const commits = logOut
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [hash, ...rest] = line.split("|");
      return { hash, msg: rest.join("|") };
    })
    .filter((c) => /Pipeline full/i.test(c.msg))
    .slice(0, 36);

  const byBarDate = new Map();
  for (const c of commits) {
    try {
      const raw = execFileSync("git", ["show", `${c.hash}:public/dashboard_data.json`], {
        cwd: ROOT,
        maxBuffer: 80 * 1024 * 1024,
        encoding: "utf8",
      });
      const dash = JSON.parse(raw);
      const barDate = inferSnapshotDate(dash);
      // Since git log is newest-first, keep the first (latest) commit for each barDate
      if (!byBarDate.has(barDate)) {
        byBarDate.set(barDate, dash);
      }
      if (byBarDate.size >= maxDays) break;
    } catch {
      /* skip unreadable commit */
    }
  }

  const orderedDates = [...byBarDate.keys()].sort().slice(-maxDays);
  let hist = { updatedAt: new Date().toISOString(), days: [] };
  const tracked = new Set();

  for (const dt of orderedDates) {
    const dash = byBarDate.get(dt);
    const snap = buildDailyPowerFlagSnapshot({
      date: dt,
      stocks: dash.stocks || [],
      trackedTickers: tracked,
    });
    for (const tk of Object.keys(snap.flags)) tracked.add(tk);
    hist = upsertPowerFlagHistory(hist, snap, maxDays);
  }
  if (!quiet) {
    console.log(`[power-flag-history] backfilled ${hist.days.length} trading days (${orderedDates[0]} -> ${orderedDates[orderedDates.length - 1]})`);
  }
  return hist;
}

export function updatePowerFlagHistoryFile({
  srcDashPath = path.join(ROOT, "public/dashboard_data.json"),
  seedHistoryPath = path.join(ROOT, "public/data/power_flag_history.json"),
  outPath = path.join(ROOT, "dist/data/power_flag_history.json"),
  backfill = false,
  quiet = false,
} = {}) {
  let hist = null;
  if (backfill) {
    hist = backfillFromGit({ quiet });
  } else if (fs.existsSync(seedHistoryPath)) {
    try {
      hist = JSON.parse(fs.readFileSync(seedHistoryPath, "utf8"));
    } catch {
      hist = null;
    }
  }

  if (fs.existsSync(srcDashPath)) {
    try {
      const dash = JSON.parse(fs.readFileSync(srcDashPath, "utf8"));
      const dt = inferSnapshotDate(dash);
      const tracked = new Set();
      for (const d of hist?.days || []) {
        for (const tk of Object.keys(d.flags || {})) tracked.add(tk);
      }
      const snap = buildDailyPowerFlagSnapshot({
        date: dt,
        stocks: dash.stocks || [],
        trackedTickers: tracked,
      });
      hist = upsertPowerFlagHistory(hist, snap, MAX_HISTORY_DAYS);
    } catch (err) {
      if (!quiet) console.warn(`[power-flag-history] failed reading ${srcDashPath}:`, err.message);
    }
  }

  if (!hist || !hist.days?.length) return null;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(hist));
  if (!quiet) {
    const first = hist.days[0]?.date;
    const last = hist.days[hist.days.length - 1]?.date;
    console.log(`[power-flag-history] wrote ${hist.days.length} days (${first} -> ${last}) to ${path.relative(ROOT, outPath)}`);
  }
  return hist;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = new Set(process.argv.slice(2));
  const backfill = args.has("--backfill");
  const outPublic = path.join(ROOT, "public/data/power_flag_history.json");
  updatePowerFlagHistoryFile({
    backfill,
    outPath: outPublic,
  });
}
