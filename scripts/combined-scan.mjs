#!/usr/bin/env node
// ThemePulse — Unified 15-Minute Combined Scan Runner
//
// Combines into ONE scan result (single quote + OHLC fetch):
//   1. Platform Overview, Futures/Macro, Market Gate, Breadth, Leader Damage & Broker-Verified Positions
//   2. Dan Zanger Breakouts, Intraday Volume Movers, Catalyst Check & EP Movers
//   3. Leading Themes & Layers, Theme Money Flow, Top Leading Stocks & Surging Live Layers
//   4. Intraday Playbook Analysis (TML Pulse, Cross-Scanner, 30m Pivots, VCS, Tier-1, Queues)
//   5. Consolidated Quick Copy (TradingView)
//
// Usage:
//   node scripts/combined-scan.mjs                       # live if TP_PIN set, skips holidays/weekends
//   node scripts/combined-scan.mjs --require-live        # exit 2 if live quotes unavailable
//   node scripts/combined-scan.mjs --market-hours-only   # skip outside Mon-Fri RTH (incl. NYSE 1:00 PM ET half-days)
//   node scripts/combined-scan.mjs --force               # run even outside market hours / holidays
//   node scripts/combined-scan.mjs --offline             # local EOD pipeline fallback (no network)
//   node scripts/combined-scan.mjs --no-write            # stdout only
//   node scripts/combined-scan.mjs --positions-file <p>  # override broker positions JSON (default reports/active-positions.json)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runZangerScan, isUsMarketHoliday } from "./zanger-scan.mjs";
import {
  buildMarkdown,
  collectLivePivotAndVcs,
  evaluateScanExecutionGate,
  getPlaybookPhase,
  getPtClock,
} from "./intraday-playbook.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const DEFAULT_TWO_STRIKE_COOLDOWN = ["AXTI", "LITE", "CRSR", "MU", "HIMS"];
const DEFAULT_MAX_CONCURRENT_POS = 5;
const WASHOUT_COOLDOWN_DAYS = 10;

function getEtClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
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
  return {
    date,
    weekday: g("weekday"),
    hour,
    min,
    mins: hour * 60 + min,
    pretty: `${date} ${g("hour")}:${g("minute")} ET`,
  };
}

/**
 * Returns true on NYSE 1:00 PM ET (10:00 AM PT) early-close half-days:
 * - Day after Thanksgiving (Friday after 4th Thursday of November)
 * - Christmas Eve (Dec 24) when Mon-Thu and not a full holiday
 * - Day before Independence Day (Jul 3) when Mon-Thu and not a full holiday
 */
export function isUsMarketHalfDay(etDateStr) {
  if (!etDateStr || typeof etDateStr !== "string") return false;
  const m = etDateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0=Sun..6=Sat
  if (dow === 0 || dow === 6) return false;
  if (isUsMarketHoliday(etDateStr)) return false;

  // Day after Thanksgiving (Friday, Nov 23..29)
  if (month === 11 && dow === 5 && day >= 23 && day <= 29) return true;
  // Christmas Eve (Dec 24, Mon-Thu)
  if (month === 12 && day === 24 && dow >= 1 && dow <= 4) return true;
  // Day before July 4 (Jul 3, Mon-Thu)
  if (month === 7 && day === 3 && dow >= 1 && dow <= 4) return true;

  return false;
}

/**
 * Checks whether the current timestamp falls inside the RTH combined scan window:
 * Mon-Fri, non-NYSE-holiday, 09:28-16:05 ET (or 09:28-13:05 ET on NYSE half-days).
 */
export function isCombinedMarketWindow(now = new Date()) {
  const et = getEtClock(now);
  if (et.weekday === "Sat" || et.weekday === "Sun") {
    return { open: false, reason: "weekend", halfDay: false, et: et.pretty, date: et.date };
  }
  if (isUsMarketHoliday(et.date)) {
    return { open: false, reason: "us_market_holiday", halfDay: false, et: et.pretty, date: et.date };
  }
  const halfDay = isUsMarketHalfDay(et.date);
  const closeMins = halfDay ? 13 * 60 + 5 : 16 * 60 + 5;
  if (et.mins >= 9 * 60 + 28 && et.mins <= closeMins) {
    return {
      open: true,
      reason: halfDay ? "rth_half_day" : "rth_window",
      halfDay,
      closeEt: halfDay ? "13:00 ET" : "16:00 ET",
      et: et.pretty,
      date: et.date,
    };
  }
  if (halfDay && et.mins > closeMins) {
    return {
      open: false,
      reason: "half_day_closed",
      halfDay: true,
      closeEt: "13:00 ET",
      et: et.pretty,
      date: et.date,
    };
  }
  return { open: false, reason: "outside_market_hours", halfDay, et: et.pretty, date: et.date };
}

/**
 * Loads broker-verified active positions & cooldowns from reports/active-positions.json.
 */
export function loadBrokerLedger(filePath) {
  const fallback = {
    synced: false,
    asOf: null,
    account: "Z30-271367",
    accountTotal: null,
    cash: null,
    cashPct: null,
    maxConcurrentPositions: DEFAULT_MAX_CONCURRENT_POS,
    positions: [],
    options: [],
    recentStopOuts: [],
    twoStrikeCooldown: [...DEFAULT_TWO_STRIKE_COOLDOWN],
  };
  if (!filePath || !fs.existsSync(filePath)) return fallback;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const positions = Array.isArray(raw?.positions)
      ? raw.positions
          .filter((p) => p && p.ticker)
          .map((p) => ({
            ticker: String(p.ticker).toUpperCase().trim(),
            shares: typeof p.shares === "number" && Number.isFinite(p.shares) ? p.shares : null,
            avgCost: typeof p.avgCost === "number" && Number.isFinite(p.avgCost) ? p.avgCost : null,
            stop: typeof p.stop === "number" && Number.isFinite(p.stop) ? p.stop : null,
            entryDate: p.entryDate || null,
            notes: p.notes || "",
          }))
      : [];
    const options = Array.isArray(raw?.options)
      ? raw.options
          .filter((o) => o && (o.underlying || o.ticker))
          .map((o) => ({
            underlying: String(o.underlying || o.ticker).toUpperCase().trim(),
            contract: o.contract || `${String(o.underlying || o.ticker).toUpperCase()} ${o.expiry || ""} ${o.strike ?? ""} ${o.type || ""}`.trim(),
            type: String(o.type || "").toUpperCase() || null,
            strike: typeof o.strike === "number" && Number.isFinite(o.strike) ? o.strike : null,
            expiry: o.expiry ? String(o.expiry).slice(0, 10) : null,
            contracts: typeof o.contracts === "number" && Number.isFinite(o.contracts) ? o.contracts : null,
            avgCost: typeof o.avgCost === "number" && Number.isFinite(o.avgCost) ? o.avgCost : null,
            costBasis: typeof o.costBasis === "number" && Number.isFinite(o.costBasis) ? o.costBasis : null,
            lastPrice: typeof o.lastPrice === "number" && Number.isFinite(o.lastPrice) ? o.lastPrice : null,
            currentValue: typeof o.currentValue === "number" && Number.isFinite(o.currentValue) ? o.currentValue : null,
            totalPnl: typeof o.totalPnl === "number" && Number.isFinite(o.totalPnl) ? o.totalPnl : null,
            totalPnlPct: typeof o.totalPnlPct === "number" && Number.isFinite(o.totalPnlPct) ? o.totalPnlPct : null,
          }))
      : [];
    const recentStopOuts = Array.isArray(raw?.recentStopOuts)
      ? raw.recentStopOuts
          .filter((s) => s && s.ticker && s.exitDate)
          .map((s) => ({
            ticker: String(s.ticker).toUpperCase().trim(),
            exitDate: String(s.exitDate).slice(0, 10),
            pnl: typeof s.pnl === "number" && Number.isFinite(s.pnl) ? s.pnl : null,
            reason: s.reason || "stop",
          }))
      : [];
    const twoStrikeCooldown = [
      ...new Set(
        (Array.isArray(raw?.twoStrikeCooldown) ? raw.twoStrikeCooldown : DEFAULT_TWO_STRIKE_COOLDOWN)
          .map((t) => String(t || "").toUpperCase().trim())
          .filter(Boolean)
      ),
    ];
    return {
      synced: Boolean(raw?.synced ?? raw?.asOf != null),
      asOf: raw?.asOf || null,
      account: raw?.account || "Z30-271367",
      accountTotal: typeof raw?.accountTotal === "number" && Number.isFinite(raw.accountTotal) ? raw.accountTotal : null,
      cash: typeof raw?.cash === "number" && Number.isFinite(raw.cash) ? raw.cash : null,
      cashPct: typeof raw?.cashPct === "number" && Number.isFinite(raw.cashPct) ? raw.cashPct : null,
      maxConcurrentPositions:
        typeof raw?.maxConcurrentPositions === "number" && raw.maxConcurrentPositions > 0
          ? raw.maxConcurrentPositions
          : DEFAULT_MAX_CONCURRENT_POS,
      positions,
      options,
      recentStopOuts,
      twoStrikeCooldown,
    };
  } catch {
    return fallback;
  }
}

function daysBetweenDates(fromYmd, toYmd) {
  const a = Date.parse(`${fromYmd}T00:00:00Z`);
  const b = Date.parse(`${toYmd}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

/**
 * Evaluates live P&L, stop proximity, earnings risk, 5-position cap, and 10d/2-strike cooldowns.
 */
export function evaluateBrokerPositions(
  ledger,
  { liveQuotes = new Map(), stockMap = {}, now = new Date(), isRedLight = false, halfDay = false } = {}
) {
  const safe = ledger || loadBrokerLedger(null);
  const etNow = getEtClock(now);
  const todayEt = etNow.date;
  const closeMins = halfDay ? 13 * 60 : 16 * 60;
  const inEodWindow = etNow.mins >= closeMins - 30 && etNow.mins <= closeMins + 15;
  const getQuote = (tk) => (liveQuotes instanceof Map ? liveQuotes.get(tk) : liveQuotes?.[tk]) || null;

  const rows = (safe.positions || []).map((p) => {
    const q = getQuote(p.ticker);
    const s = stockMap?.[p.ticker] || {};
    const livePrice = q?.rthPrice ?? q?.price ?? s.px_live ?? s.close ?? s.price ?? null;
    const dayChg = q?.change ?? s.change_pct ?? null;
    const hi = q?.dayHigh ?? s.dayHigh ?? null;
    const lo = q?.dayLow ?? s.dayLow ?? null;
    const cr = livePrice != null && hi != null && lo != null && hi > lo ? Math.round(((livePrice - lo) / (hi - lo)) * 100) : null;
    const pnlPct = livePrice != null && p.avgCost > 0 ? ((livePrice / p.avgCost) - 1) * 100 : null;
    const pnlUsd = livePrice != null && p.avgCost > 0 && p.shares > 0 ? (livePrice - p.avgCost) * p.shares : null;
    const distToStopPct = livePrice != null && p.stop > 0 ? ((livePrice - p.stop) / livePrice) * 100 : null;
    const earningsDays = typeof s.earnings_days === "number" && Number.isFinite(s.earnings_days) ? s.earnings_days : null;
    const daysHeld = p.entryDate ? daysBetweenDates(p.entryDate, todayEt) : null;
    const isFastFailureZone = daysHeld == null || (daysHeld >= 0 && daysHeld <= 5);

    const alerts = [];
    if (livePrice != null && p.stop > 0 && livePrice <= p.stop) {
      alerts.push("🚨 STOP BREACHED");
    } else if (distToStopPct != null && distToStopPct > 0 && distToStopPct <= 1.5) {
      alerts.push(`⚠️ NEAR STOP (${distToStopPct.toFixed(1)}%)`);
    }
    if (pnlPct != null && pnlPct <= -5.0) {
      alerts.push("🛑 >5% LOSS CAP");
    }
    if (dayChg != null && dayChg <= -3.0) {
      alerts.push("🔻 HEAVY SELL");
    }
    if (isRedLight && isFastFailureZone && cr != null && cr < 25) {
      alerts.push(inEodWindow ? `🚨 CUT EOD SQUAT (CR ${cr}% < 25%)` : `⚠️ RED-LIGHT SQUAT (CR ${cr}% < 25%)`);
    } else if (cr != null && cr <= 30 && dayChg != null && dayChg < 0) {
      alerts.push(`⚠️ WEAK CR (${cr}%)`);
    }
    if (earningsDays != null && earningsDays >= 0 && earningsDays <= 10) {
      alerts.push(`📅 ER ${earningsDays === 0 ? "Today" : `${earningsDays}d`}`);
    }

    return {
      ...p,
      livePrice,
      dayChg,
      cr,
      pnlPct,
      pnlUsd,
      distToStopPct,
      earningsDays,
      daysHeld,
      alerts,
    };
  });

  const optionRows = (safe.options || []).map((o) => {
    const q = getQuote(o.underlying);
    const s = stockMap?.[o.underlying] || {};
    const underlyingPx = q?.rthPrice ?? q?.price ?? s.px_live ?? s.close ?? s.price ?? null;
    const underlyingChg = q?.change ?? s.change_pct ?? null;
    const dte = o.expiry ? daysBetweenDates(todayEt, o.expiry) : null;
    const earningsDays = typeof s.earnings_days === "number" && Number.isFinite(s.earnings_days) ? s.earnings_days : null;
    let moneynessPct = null;
    if (underlyingPx != null && o.strike > 0) {
      moneynessPct =
        o.type === "PUT"
          ? ((o.strike - underlyingPx) / underlyingPx) * 100
          : ((underlyingPx - o.strike) / o.strike) * 100;
    }
    const alerts = [];
    if (dte != null && dte < 0) alerts.push("⌛ EXPIRED");
    else if (dte === 0) alerts.push("⏰ EXPIRES TODAY (0 DTE)");
    else if (dte != null && dte <= 7) alerts.push(`⚠️ ${dte} DTE`);
    if (earningsDays != null && dte != null && earningsDays >= 0 && earningsDays <= dte) {
      alerts.push(`📅 ER in ${earningsDays}d`);
    }
    if (underlyingChg != null && ((o.type === "CALL" && underlyingChg <= -3.0) || (o.type === "PUT" && underlyingChg >= 3.0))) {
      alerts.push("🔻 ADVERSE MOVE");
    }
    return {
      ...o,
      underlyingPx,
      underlyingChg,
      dte,
      moneynessPct,
      earningsDays,
      alerts,
    };
  });

  const washoutCooldowns = (safe.recentStopOuts || [])
    .map((s) => {
      const daysAgo = daysBetweenDates(s.exitDate, todayEt);
      if (daysAgo == null || daysAgo < 0 || daysAgo > WASHOUT_COOLDOWN_DAYS) return null;
      return {
        ticker: s.ticker,
        exitDate: s.exitDate,
        daysAgo,
        daysRemaining: Math.max(1, WASHOUT_COOLDOWN_DAYS - daysAgo),
      };
    })
    .filter(Boolean);

  const openCount = rows.length;
  const maxPos = safe.maxConcurrentPositions || DEFAULT_MAX_CONCURRENT_POS;

  return {
    synced: safe.synced,
    asOf: safe.asOf,
    account: safe.account || "Z30-271367",
    accountTotal: safe.accountTotal ?? null,
    cash: safe.cash ?? null,
    cashPct: safe.cashPct ?? null,
    openCount,
    maxPos,
    atCap: openCount >= maxPos,
    slotsRemaining: Math.max(0, maxPos - openCount),
    rows,
    optionRows,
    washoutCooldowns,
    twoStrikeCooldown: safe.twoStrikeCooldown || [],
    hasAlert: rows.some((r) => r.alerts.length > 0) || optionRows.some((o) => o.alerts.length > 0),
  };
}

function parseArgs(argv) {
  let stateFile = null;
  let positionsFile = null;
  const flags = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--state-file" && argv[i + 1]) stateFile = argv[++i];
    else if (a.startsWith("--state-file=")) stateFile = a.slice("--state-file=".length);
    else if (a === "--positions-file" && argv[i + 1]) positionsFile = argv[++i];
    else if (a.startsWith("--positions-file=")) positionsFile = a.slice("--positions-file=".length);
    else flags.add(a);
  }
  return { flags, stateFile, positionsFile };
}

async function main() {
  const { flags, stateFile: argStateFile, positionsFile: argPositionsFile } = parseArgs(process.argv.slice(2));
  const offline = flags.has("--offline");
  const force = flags.has("--force");
  const noWrite = flags.has("--no-write");
  const requireLive = flags.has("--require-live");
  const marketHoursOnly = flags.has("--market-hours-only");
  const now = new Date();
  const pt = getPtClock(now);
  const win = isCombinedMarketWindow(now);

  if (!force && !offline) {
    if (marketHoursOnly) {
      if (!win.open) {
        console.log(`ThemePulse Combined Scan skipped (${win.reason} at ${win.et} / ${pt.pretty}). Use --force to override.`);
        return;
      }
    } else if (pt.weekday === "Sat" || pt.weekday === "Sun" || isUsMarketHoliday(pt.date)) {
      console.log(`ThemePulse Combined Scan skipped (${pt.pretty}: weekend/US market holiday). Use --force to override.`);
      return;
    }
  }

  const reportsDir = path.join(ROOT, "reports");
  const resolvedStateFile = argStateFile || (!noWrite ? path.join(reportsDir, ".combined-state.json") : null);
  const resolvedPositionsFile = argPositionsFile || path.join(reportsDir, "active-positions.json");
  const brokerLedger = loadBrokerLedger(resolvedPositionsFile);
  const brokerTickers = [
    ...new Set([
      ...brokerLedger.positions.map((p) => p.ticker),
      ...brokerLedger.options.map((o) => o.underlying),
    ]),
  ];

  const phase = getPlaybookPhase(pt);
  const res = await runZangerScan({
    offline,
    write: false,
    stateFile: resolvedStateFile,
    now,
    extraTickers: brokerTickers,
  });
  if (requireLive && !res.hasLiveQuotes) {
    console.error(`combined-scan: live quotes required but unavailable (${res.mode}). Re-run with network access.`);
    process.exit(2);
  }

  const execGate = evaluateScanExecutionGate(res, { halfDay: win.halfDay });
  const brokerState = evaluateBrokerPositions(brokerLedger, {
    liveQuotes: res.liveQuotes,
    stockMap: res.stockMap,
    now,
    isRedLight: execGate.isRedLight,
    halfDay: win.halfDay,
  });

  const { orhSet, pivotByTicker, vcsByTicker } = await collectLivePivotAndVcs(res, { offline, now });
  const md = buildMarkdown({
    pt,
    phase,
    res,
    orhSet,
    pivotByTicker,
    vcsByTicker,
    now,
    variant: "combined",
    brokerState,
    halfDay: win.halfDay,
  });

  if (!noWrite) {
    fs.mkdirSync(reportsDir, { recursive: true });
    const outPath = path.join(reportsDir, `combined-${pt.date}-${pt.hhmm}-PT.md`);
    fs.writeFileSync(outPath, md, "utf8");
    fs.writeFileSync(path.join(reportsDir, "combined-latest.md"), md, "utf8");
  }

  process.stdout.write(`${md}\n`);
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch((err) => {
    console.error("combined-scan error:", err?.message || err);
    process.exit(1);
  });
}
