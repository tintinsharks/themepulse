// ── Post-Exit MFE & Stop-Out Vindication Audit Math ─────────────────────────
//
// Pure analytics module for ThemePulse's Expectancy Post-Exit Audit:
// - Measures +5d / +15d / +30d trading-bar follow-through strictly after exitDate
// - Computes during-hold MAE% and MFE% from daily OHLC bars
// - Classifies Winner exits ("Sold Early", "Optimal Exit", "Solid Exit") and
//   Loser exits ("Vindicated Cut", "Shaken Out", "Sideways / Chop")
// - Aggregates portfolio-level winner/loser diagnostics and runs stop-width
//   sensitivity simulations across -3% .. -7% thresholds using during-hold MAE%

import { rootTickerOf } from "./expectancyMath.js";
import {
  chartTickerOf,
  findBarIndexByDate,
  hydrateBaselineFill,
} from "./modelBookMath.js";

export const POST_EXIT_AUDIT_CACHE_KEY = "tp-post-exit-audit-v1";
export const STOP_WIDTH_THRESHOLDS = [3, 4, 5, 6, 7];

function finiteNum(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function pctDiff(base, val) {
  if (!(base > 0) || !Number.isFinite(val)) return null;
  return ((val - base) / base) * 100;
}

function meanOf(values) {
  if (!values.length) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

/** Normalize daily OHLC bars into chronological (oldest -> newest) order. */
function normalizeBars(bars) {
  if (!Array.isArray(bars) || !bars.length) return [];
  const out = [];
  let sorted = true;
  let prevDate = "";

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!b || !b.date) continue;
    const date = String(b.date).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const close = finiteNum(b.close);
    const high = finiteNum(b.high) ?? close;
    const low = finiteNum(b.low) ?? close;
    const open = finiteNum(b.open) ?? close;
    if (close == null || high == null || low == null) continue;
    if (prevDate && date < prevDate) sorted = false;
    prevDate = date;
    out.push({ date, open, high, low, close });
  }

  if (!sorted) {
    out.sort((a, b) => a.date.localeCompare(b.date));
  }
  return out;
}

function lookupBars(ohlcByTicker, campaignLabel) {
  if (!ohlcByTicker || !campaignLabel) return null;
  const chartSym = chartTickerOf(campaignLabel);
  const rootSym = rootTickerOf(campaignLabel);
  const read = (sym) => {
    if (!sym) return null;
    if (ohlcByTicker instanceof Map) return ohlcByTicker.get(sym) || null;
    return ohlcByTicker[sym] || null;
  };
  return read(chartSym) || (rootSym && rootSym !== chartSym ? read(rootSym) : null);
}

function computeForwardWindow(postBars, horizon, exitPrice, entryPrice) {
  const slice = postBars.slice(0, horizon);
  if (!slice.length || !(exitPrice > 0)) {
    return {
      barsCount: 0,
      maxHighPct: null,
      minLowPct: null,
      closePct: null,
      maxHighVsEntryPct: null,
      maxCloseVsEntryPct: null,
    };
  }

  let maxHigh = -Infinity;
  let minLow = Infinity;
  let maxClose = -Infinity;
  for (let i = 0; i < slice.length; i++) {
    const b = slice[i];
    if (b.high > maxHigh) maxHigh = b.high;
    if (b.low < minLow) minLow = b.low;
    if (b.close > maxClose) maxClose = b.close;
  }
  const endClose = slice[slice.length - 1].close;

  return {
    barsCount: slice.length,
    maxHighPct: pctDiff(exitPrice, maxHigh),
    minLowPct: pctDiff(exitPrice, minLow),
    closePct: pctDiff(exitPrice, endClose),
    maxHighVsEntryPct: entryPrice > 0 ? pctDiff(entryPrice, maxHigh) : null,
    maxCloseVsEntryPct: entryPrice > 0 ? pctDiff(entryPrice, maxClose) : null,
  };
}

function classifyVerdict({
  isWin,
  postBarsCount,
  maxHighPct15,
  maxHighPct30,
  minLowPct15,
  maxHighVsEntry15,
  maxCloseVsEntry15,
}) {
  if (!postBarsCount) {
    return { verdict: "pending", verdictLabel: "Pending (+0d)" };
  }

  if (isWin) {
    const soldEarly =
      (maxHighPct15 != null && maxHighPct15 >= 15) ||
      (maxHighPct30 != null && maxHighPct30 >= 25);
    if (soldEarly) {
      return { verdict: "early", verdictLabel: "Sold Early" };
    }
    const optimal =
      (minLowPct15 != null && minLowPct15 <= -5) ||
      (maxHighPct15 != null && maxHighPct15 < 8);
    if (optimal) {
      return { verdict: "optimal", verdictLabel: "Optimal Exit" };
    }
    return { verdict: "solid", verdictLabel: "Solid Exit" };
  }

  // Losers (pnl <= 0): check "shaken" before "vindicated" so a stop-out that
  // briefly wicked below exit and then surged >= +10% above avgEntryPrice within
  // 15 trading days is surfaced honestly as a shakeout.
  if (maxHighVsEntry15 != null && maxHighVsEntry15 >= 10) {
    return { verdict: "shaken", verdictLabel: "Shaken Out" };
  }
  const droppedFurther = minLowPct15 != null && minLowPct15 <= -3;
  const neverReclaimedPlus8 = maxCloseVsEntry15 != null && maxCloseVsEntry15 < 8;
  if (droppedFurther || neverReclaimedPlus8) {
    return { verdict: "vindicated", verdictLabel: "Vindicated Cut" };
  }
  return { verdict: "chop", verdictLabel: "Sideways / Chop" };
}

/**
 * Analyze a single hydrated campaign against its daily OHLC bars.
 * Computes +5d / +15d / +30d forward post-exit windows strictly after `exitDate`,
 * during-hold `maePct` & `mfePct`, and an execution verdict.
 */
export function analyzeSinglePostExit(campaign, bars) {
  if (!campaign) return null;
  const c = hydrateBaselineFill(campaign);
  const normBars = normalizeBars(bars);
  if (!normBars.length) return null;

  const fills = Array.isArray(c.fills) ? c.fills : [];
  const entryFillDate = fills.find((f) => f && (f.role === "entry" || f.role === "add") && f.date)?.date || null;
  const exitFillDate = fills.length ? fills[fills.length - 1]?.date || null : null;

  const entryDate = c.entryDate ? String(c.entryDate).slice(0, 10) : entryFillDate;
  const exitDate = c.exitDate ? String(c.exitDate).slice(0, 10) : exitFillDate;
  if (!exitDate) return null;

  const exitIdx = findBarIndexByDate(normBars, exitDate, "exactOrPrev");
  if (exitIdx < 0) return null;

  const entryIdx = entryDate ? findBarIndexByDate(normBars, entryDate, "exactOrNext") : -1;

  const cost = Number(c.cost) || 0;
  const proc = Number(c.proc) || 0;
  const pnl = c.pnl != null && Number.isFinite(Number(c.pnl)) ? Number(c.pnl) : proc - cost;
  const pct = c.pct != null && Number.isFinite(Number(c.pct))
    ? Number(c.pct)
    : cost > 0
      ? (pnl / cost) * 100
      : 0;
  const isWin = pnl > 0;

  const rawExitPx = finiteNum(c.avgExitPrice);
  const exitPrice = rawExitPx != null && rawExitPx > 0 ? rawExitPx : normBars[exitIdx].close;
  if (!(exitPrice > 0)) return null;

  const rawEntryPx = finiteNum(c.avgEntryPrice);
  let entryPrice = rawEntryPx != null && rawEntryPx > 0 ? rawEntryPx : null;
  if (entryPrice == null && entryIdx >= 0) {
    entryPrice = normBars[entryIdx].close;
  } else if (entryPrice == null && cost > 0 && finiteNum(c.maxQty) > 0) {
    entryPrice = cost / Number(c.maxQty);
  } else if (entryPrice == null && pct > -99) {
    entryPrice = exitPrice / (1 + pct / 100);
  }

  // During-hold MAE% and MFE% across [entryDate, exitDate] inclusive
  let maePct = null;
  let mfePct = null;
  let tradingDaysHeld = null;
  if (entryIdx >= 0 && entryPrice > 0) {
    const lo = Math.min(entryIdx, exitIdx);
    const hi = Math.max(entryIdx, exitIdx);
    let peakHigh = -Infinity;
    let troughLow = Infinity;
    for (let i = lo; i <= hi; i++) {
      if (normBars[i].high > peakHigh) peakHigh = normBars[i].high;
      if (normBars[i].low < troughLow) troughLow = normBars[i].low;
    }
    mfePct = pctDiff(entryPrice, peakHigh);
    maePct = pctDiff(entryPrice, troughLow);
    tradingDaysHeld = Math.max(1, hi - lo + 1);
  }

  // Forward post-exit bars strictly AFTER exitDate
  const postBars = [];
  for (let i = exitIdx + 1; i < normBars.length; i++) {
    if (normBars[i].date > exitDate) {
      postBars.push(normBars[i]);
    }
  }

  const w5 = computeForwardWindow(postBars, 5, exitPrice, entryPrice);
  const w15 = computeForwardWindow(postBars, 15, exitPrice, entryPrice);
  const w30 = computeForwardWindow(postBars, 30, exitPrice, entryPrice);

  const { verdict, verdictLabel } = classifyVerdict({
    isWin,
    postBarsCount: postBars.length,
    maxHighPct15: w15.maxHighPct,
    maxHighPct30: w30.maxHighPct,
    minLowPct15: w15.minLowPct,
    maxHighVsEntry15: w15.maxHighVsEntryPct,
    maxCloseVsEntry15: w15.maxCloseVsEntryPct,
  });

  const leftOnTable15Dollars =
    isWin && w15.maxHighPct != null && w15.maxHighPct > 0 && proc > 0
      ? (w15.maxHighPct / 100) * proc
      : 0;
  const dropAvoided15Dollars =
    w15.minLowPct != null && w15.minLowPct < 0 && proc > 0
      ? (Math.abs(w15.minLowPct) / 100) * proc
      : 0;

  return {
    id: c.id || null,
    t: c.t || "",
    ticker: chartTickerOf(c.t),
    m: c.m || null,
    type: c.type || "L",
    entryDate: entryDate || null,
    exitDate,
    entryBarDate: entryIdx >= 0 ? normBars[entryIdx].date : null,
    exitBarDate: normBars[exitIdx].date,
    holdDays: c.holdDays ?? null,
    tradingDaysHeld,
    cost,
    proc,
    pnl,
    pct,
    isWin,
    avgEntryPrice: entryPrice,
    avgExitPrice: exitPrice,
    maePct,
    mfePct,
    postBarsCount: postBars.length,
    maxHighPct5: w5.maxHighPct,
    minLowPct5: w5.minLowPct,
    maxHighPct15: w15.maxHighPct,
    minLowPct15: w15.minLowPct,
    closePct15: w15.closePct,
    maxHighPct30: w30.maxHighPct,
    minLowPct30: w30.minLowPct,
    maxHighVsEntry15: w15.maxHighVsEntryPct,
    maxCloseVsEntry15: w15.maxCloseVsEntryPct,
    leftOnTable15Dollars,
    dropAvoided15Dollars,
    verdict,
    verdictLabel,
  };
}

/**
 * Run post-exit audit across all Equity Long campaigns that have OHLC bars in
 * `ohlcByTicker` (resolving chart ticker via `chartTickerOf(c.t)`).
 */
export function aggregatePostExitAudit(campaigns = [], ohlcByTicker = {}) {
  const list = Array.isArray(campaigns) ? campaigns : [];
  const equityLongs = list.filter((c) => c && (c.type == null || c.type === "L"));
  const rows = [];

  for (let i = 0; i < equityLongs.length; i++) {
    const c = equityLongs[i];
    const bars = lookupBars(ohlcByTicker, c.t);
    if (!bars || !bars.length) continue;
    const audited = analyzeSinglePostExit(c, bars);
    if (audited) rows.push(audited);
  }

  const winners = rows.filter((r) => r.isWin);
  const losers = rows.filter((r) => !r.isWin);

  const winnersWithPost = winners.filter((r) => r.maxHighPct15 != null);
  const losersWithPost = losers.filter((r) => r.minLowPct15 != null);

  const optimalCount = winners.filter((r) => r.verdict === "optimal").length;
  const solidCount = winners.filter((r) => r.verdict === "solid").length;
  const earlyCount = winners.filter((r) => r.verdict === "early").length;

  const avgLeftOnTable15Pct = meanOf(winnersWithPost.map((r) => Math.max(0, r.maxHighPct15)));
  const avgDropAvoided15Pct = meanOf(winnersWithPost.map((r) => Math.min(0, r.minLowPct15)));

  const topLeftOnTable = [...winnersWithPost]
    .filter((r) => r.maxHighPct15 > 0)
    .sort((a, b) => (b.maxHighPct15 - a.maxHighPct15) || ((b.maxHighPct30 ?? -Infinity) - (a.maxHighPct30 ?? -Infinity)))
    .slice(0, 8);

  const vindicatedCount = losers.filter((r) => r.verdict === "vindicated").length;
  const shakenCount = losers.filter((r) => r.verdict === "shaken").length;
  const chopCount = losers.filter((r) => r.verdict === "chop").length;

  const vindicationDenom = losersWithPost.length;
  const vindicationRatePct = vindicationDenom > 0 ? (vindicatedCount / vindicationDenom) * 100 : 0;
  const avgFurtherDrop15Pct = meanOf(losersWithPost.map((r) => Math.min(0, r.minLowPct15)));

  const topVindicated = losers
    .filter((r) => r.verdict === "vindicated" && r.minLowPct15 != null)
    .sort((a, b) => a.minLowPct15 - b.minLowPct15)
    .slice(0, 8);

  const topShakenOut = losers
    .filter((r) => r.verdict === "shaken" && r.maxHighVsEntry15 != null)
    .sort((a, b) => b.maxHighVsEntry15 - a.maxHighVsEntry15)
    .slice(0, 8);

  return {
    auditedCount: rows.length,
    totalEligible: equityLongs.length,
    rows,
    winnersSummary: {
      n: winners.length,
      optimalCount,
      solidCount,
      earlyCount,
      avgLeftOnTable15Pct,
      avgDropAvoided15Pct,
      topLeftOnTable,
    },
    losersSummary: {
      n: losers.length,
      vindicatedCount,
      shakenCount,
      chopCount,
      vindicationRatePct,
      avgFurtherDrop15Pct,
      topVindicated,
      topShakenOut,
    },
  };
}

/**
 * Simulate hard % stop widths (default 3%..7%) on audited Equity Long campaigns:
 * - Losers worse than `-stopPct%` have their loss capped at `-stopPct% * cost`
 * - Winners whose during-hold `maePct <= -stopPct%` are marked shaken out and
 *   their win is replaced with `-stopPct% * cost`
 */
export function runStopWidthSensitivity(
  campaigns = [],
  ohlcByTicker = {},
  thresholds = STOP_WIDTH_THRESHOLDS
) {
  const { rows } = aggregatePostExitAudit(campaigns, ohlcByTicker);
  const steps = Array.isArray(thresholds) && thresholds.length
    ? thresholds.map(Number).filter((v) => Number.isFinite(v) && v > 0)
    : STOP_WIDTH_THRESHOLDS;

  const actualNet = rows.reduce((sum, r) => sum + r.pnl, 0);

  return steps.map((stopPct) => {
    let simNet = 0;
    let losersSavedDollars = 0;
    let losersCappedCount = 0;
    let winnersShakenCount = 0;
    let winnersLostDollars = 0;
    const shookOutDetails = [];

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const stopFloor = r.cost > 0 ? -(r.cost * stopPct) / 100 : 0;

      if (!r.isWin) {
        if (r.cost > 0 && r.pnl < stopFloor) {
          losersSavedDollars += stopFloor - r.pnl;
          losersCappedCount += 1;
          simNet += stopFloor;
        } else {
          simNet += r.pnl;
        }
      } else {
        const shakenOut = r.cost > 0 && r.maePct != null && r.maePct <= -stopPct;
        if (shakenOut) {
          const lost = r.pnl - stopFloor;
          winnersShakenCount += 1;
          winnersLostDollars += lost;
          simNet += stopFloor;
          shookOutDetails.push({
            id: r.id,
            t: r.t,
            ticker: r.ticker,
            pnl: r.pnl,
            maePct: r.maePct,
            cost: r.cost,
            stopLossPnl: stopFloor,
            lostDollars: lost,
          });
        } else {
          simNet += r.pnl;
        }
      }
    }

    shookOutDetails.sort((a, b) => b.pnl - a.pnl);
    const shookOutTickers = shookOutDetails.map((d) => d.t);
    const netDelta = simNet - actualNet;

    return {
      stopPct,
      actualNet,
      simNet,
      netDelta,
      losersSavedDollars,
      losersCappedCount,
      winnersShakenCount,
      winnersLostDollars,
      shookOutTickers,
      shookOutDetails,
    };
  });
}
