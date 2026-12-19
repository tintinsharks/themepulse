// ── Market-Regime Entry Autopsy Engine ──────────────────────────────────────
//
// Pure math module mapping dated trading campaigns onto point-in-time QQQ trend
// (EMA10 / EMA21 / SMA50) and Nasdaq-100 breadth (% above 20d/50d/200d) regimes.
// Kept React/DOM-free so it can be unit-tested directly under Node.

import { computeExpectancyStats, computeMaxDrawdown } from "./expectancyMath.js";
import { ema, sma } from "./math.js";

export const DEFAULT_REGIME_LOOKBACK_DAYS = 4;
export const BREADTH_P20_STRONG_THRESHOLD = 50;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function toIsoDate(val) {
  if (!val) return null;
  const s = String(val).trim().slice(0, 10);
  return ISO_DATE_RE.test(s) ? s : null;
}

function shiftIsoDateDays(isoDate, deltaDays) {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms + deltaDays * 86400000);
  const yr = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dy = String(d.getUTCDate()).padStart(2, "0");
  return `${yr}-${mo}-${dy}`;
}

function toFiniteOrNull(val) {
  if (val == null || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/**
 * Classify point-in-time market regime into a 3-state traffic light:
 * - "green":  QQQ above 21 EMA AND breadth p20 >= 50%
 * - "red":    QQQ below 21 EMA AND breadth p20 < 50%
 * - "yellow": mixed (either above 21 EMA with weak breadth, or below 21 EMA with strong breadth)
 */
export function classifyTrafficLight(above21, p20) {
  if (above21 === null || above21 === undefined || p20 === null || !Number.isFinite(p20)) {
    return null;
  }
  if (above21 && p20 >= BREADTH_P20_STRONG_THRESHOLD) return "green";
  if (!above21 && p20 < BREADTH_P20_STRONG_THRESHOLD) return "red";
  return "yellow";
}

/**
 * Compute chronological daily EMA10, EMA21, SMA50 on QQQ closes and return a
 * Map keyed by "YYYY-MM-DD" with trend flags, breadth metrics, and trafficLight.
 *
 * Accepts either the `history` array directly or the `{ history: [...] }` payload
 * from `public/data/qqq_breadth_history.json`.
 */
export function buildQqqRegimeLookup(history = []) {
  const rawList = Array.isArray(history)
    ? history
    : Array.isArray(history?.history)
      ? history.history
      : [];

  // Normalize, filter valid bars, sort chronologically, and deduplicate by date
  const byDate = new Map();
  for (const row of rawList) {
    if (!row) continue;
    const date = toIsoDate(row.date);
    const qqq = toFiniteOrNull(row.qqq);
    if (!date || qqq === null || qqq <= 0) continue;
    byDate.set(date, {
      date,
      qqq,
      p20: toFiniteOrNull(row.p20),
      p50: toFiniteOrNull(row.p50),
      p200: toFiniteOrNull(row.p200),
      adv: toFiniteOrNull(row.adv),
      dec: toFiniteOrNull(row.dec),
    });
  }

  const ordered = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const closes = ordered.map((r) => r.qqq);
  const ema10Series = ema(closes, 10);
  const ema21Series = ema(closes, 21);
  const sma50Series = sma(closes, 50);

  const lookup = new Map();
  for (let i = 0; i < ordered.length; i++) {
    const row = ordered[i];
    const ema10 = ema10Series[i];
    const ema21 = ema21Series[i];
    const sma50 = sma50Series[i];
    const above10 = ema10 != null ? row.qqq > ema10 : null;
    const above21 = ema21 != null ? row.qqq > ema21 : null;
    const above50 = sma50 != null ? row.qqq > sma50 : null;
    const trafficLight = classifyTrafficLight(above21, row.p20);

    lookup.set(row.date, {
      date: row.date,
      qqq: row.qqq,
      ema10,
      ema21,
      sma50,
      above10,
      above21,
      above50,
      p20: row.p20,
      p50: row.p50,
      p200: row.p200,
      trafficLight,
    });
  }

  return lookup;
}

/**
 * Look up the market regime for `isoDate`, falling back to the nearest prior
 * trading day within `maxLookbackDays` calendar days (default: 4) for weekends
 * or market holidays. Accepts a Map or plain object keyed by "YYYY-MM-DD".
 */
export function lookupQqqRegime(
  regimeLookup,
  isoDate,
  maxLookbackDays = DEFAULT_REGIME_LOOKBACK_DAYS
) {
  if (!regimeLookup) return null;
  const target = toIsoDate(isoDate);
  if (!target) return null;

  const isMap = regimeLookup instanceof Map;
  const read = (d) => (isMap ? regimeLookup.get(d) : regimeLookup[d]) || null;

  const exact = read(target);
  if (exact) return exact;

  const limit = Math.max(0, Math.floor(Number(maxLookbackDays) || 0));
  for (let offset = 1; offset <= limit; offset++) {
    const prior = shiftIsoDateDays(target, -offset);
    if (!prior) break;
    const hit = read(prior);
    if (hit) return hit;
  }

  return null;
}

function summarizeRegimeSlice(rows) {
  const eqLongRows = rows.filter((r) => r.type === "L");
  const eqShortRows = rows.filter((r) => r.type === "S");
  const optionRows = rows.filter((r) => r.type === "O");
  return {
    all: computeExpectancyStats(rows, false),
    eqLong: computeExpectancyStats(eqLongRows, false),
    eqShort: computeExpectancyStats(eqShortRows, false),
    options: computeExpectancyStats(optionRows, false),
  };
}

function resolveCampaignEntryDate(campaign) {
  if (!campaign) return null;
  const direct = toIsoDate(campaign.entryDate);
  if (direct) return direct;
  if (!campaign.carryoverFromPriorYear && Array.isArray(campaign.fills)) {
    const entryFill = campaign.fills.find((f) => f && f.role === "entry" && f.date);
    if (entryFill) return toIsoDate(entryFill.date);
  }
  return null;
}

function normalizeCampaignRow(campaign) {
  const cost = Number(campaign.cost) || 0;
  const proc = Number(campaign.proc) || 0;
  const pnl = Number.isFinite(Number(campaign.pnl)) ? Number(campaign.pnl) : proc - cost;
  const pct = Number.isFinite(Number(campaign.pct))
    ? Number(campaign.pct)
    : cost > 0
      ? (pnl / cost) * 100
      : 0;
  return { ...campaign, cost, proc, pnl, pct };
}

/**
 * Run Market-Regime Entry Autopsy across all dated campaigns against point-in-time
 * QQQ EMA21 / SMA50, Nasdaq-100 breadth (p20), and 3-state Traffic Light regimes,
 * plus exact Equity-Long What-If regime filter simulations.
 */
export function computeRegimeAutopsy(
  campaigns = [],
  qqqHistory = [],
  { maxLookbackDays = DEFAULT_REGIME_LOOKBACK_DAYS } = {}
) {
  const regimeLookup =
    qqqHistory instanceof Map ? qqqHistory : buildQqqRegimeLookup(qqqHistory);
  const list = Array.isArray(campaigns) ? campaigns : [];

  const matchedRows = [];
  const unmatchedRows = [];

  for (const raw of list) {
    if (!raw) continue;
    const row = normalizeCampaignRow(raw);
    const entryDate = resolveCampaignEntryDate(row);
    const regime = entryDate
      ? lookupQqqRegime(regimeLookup, entryDate, maxLookbackDays)
      : null;

    if (regime) {
      matchedRows.push({
        ...row,
        entryDate,
        regime,
        regimeDate: regime.date,
        regimeExactMatch: regime.date === entryDate,
      });
    } else {
      unmatchedRows.push({
        ...row,
        entryDate,
        regime: null,
      });
    }
  }

  const byQqq21 = {
    above21: summarizeRegimeSlice(matchedRows.filter((r) => r.regime.above21 === true)),
    below21: summarizeRegimeSlice(matchedRows.filter((r) => r.regime.above21 === false)),
  };

  const byQqq50 = {
    above50: summarizeRegimeSlice(matchedRows.filter((r) => r.regime.above50 === true)),
    below50: summarizeRegimeSlice(matchedRows.filter((r) => r.regime.above50 === false)),
  };

  const byBreadthP20 = {
    strong: summarizeRegimeSlice(
      matchedRows.filter(
        (r) => r.regime.p20 != null && r.regime.p20 >= BREADTH_P20_STRONG_THRESHOLD
      )
    ),
    weak: summarizeRegimeSlice(
      matchedRows.filter(
        (r) => r.regime.p20 != null && r.regime.p20 < BREADTH_P20_STRONG_THRESHOLD
      )
    ),
  };

  const byTrafficLight = {
    green: summarizeRegimeSlice(matchedRows.filter((r) => r.regime.trafficLight === "green")),
    yellow: summarizeRegimeSlice(matchedRows.filter((r) => r.regime.trafficLight === "yellow")),
    red: summarizeRegimeSlice(matchedRows.filter((r) => r.regime.trafficLight === "red")),
  };

  // Exact What-If Regime Simulations on dated Equity Longs
  const eqLongRows = matchedRows.filter((r) => r.type === "L");
  const actualStats = computeExpectancyStats(eqLongRows, false);
  const actualDd = computeMaxDrawdown(eqLongRows, { useSim: false });

  const runEqLongSimulation = (label, mapFn) => {
    let affectedCount = 0;
    let skippedCount = 0;
    const simRows = eqLongRows.map((r) => {
      const { spnl, skipped, affected } = mapFn(r);
      if (affected) affectedCount++;
      if (skipped) skippedCount++;
      return {
        ...r,
        spnl,
        spct: r.cost > 0 ? (spnl / r.cost) * 100 : 0,
        skipped,
      };
    });

    const stats = computeExpectancyStats(simRows, true);
    const maxDrawdown = computeMaxDrawdown(simRows, { useSim: true });

    return {
      label,
      ...stats,
      affectedCount,
      skippedCount,
      deltaNet: stats.net - actualStats.net,
      deltaWinRate: stats.winRate - actualStats.winRate,
      deltaPayoff: stats.payoff - actualStats.payoff,
      deltaExpectancy: stats.expectancy - actualStats.expectancy,
      deltaProfitFactor: stats.profitFactor - actualStats.profitFactor,
      maxDrawdown,
      deltaMaxDrawdown: maxDrawdown.dollars - actualDd.dollars,
    };
  };

  const regimeSimulation = {
    actual: {
      label: "Actual Equity Longs",
      ...actualStats,
      affectedCount: 0,
      skippedCount: 0,
      deltaNet: 0,
      deltaWinRate: 0,
      deltaPayoff: 0,
      deltaExpectancy: 0,
      deltaProfitFactor: 0,
      maxDrawdown: actualDd,
      deltaMaxDrawdown: 0,
    },
    skipRedEqLong: runEqLongSimulation("Skip Red Traffic-Light Eq Longs", (r) => {
      const isRed = r.regime.trafficLight === "red";
      return { spnl: isRed ? 0 : r.pnl, skipped: isRed, affected: isRed };
    }),
    skipBelow21EqLong: runEqLongSimulation("Skip QQQ < 21 EMA Eq Longs", (r) => {
      const isBelow21 = r.regime.above21 === false;
      return { spnl: isBelow21 ? 0 : r.pnl, skipped: isBelow21, affected: isBelow21 };
    }),
    halfRiskBelow21: runEqLongSimulation("Half-Risk (0.5x) QQQ < 21 EMA Eq Longs", (r) => {
      const isBelow21 = r.regime.above21 === false;
      return { spnl: isBelow21 ? r.pnl * 0.5 : r.pnl, skipped: false, affected: isBelow21 };
    }),
  };

  return {
    matchedCount: matchedRows.length,
    unmatchedCount: unmatchedRows.length,
    totalCount: matchedRows.length + unmatchedRows.length,
    byQqq21,
    byQqq50,
    byBreadthP20,
    byTrafficLight,
    regimeSimulation,
    matchedRows,
    unmatchedRows,
  };
}
