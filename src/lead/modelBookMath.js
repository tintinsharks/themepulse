// ── Model Book Math, Exact Fill Enrichment & Trade Excursion Analytics ──────
//
// Pure helpers powering ThemePulse's interactive Model Book & chart trade markers:
// - Enriches the 253 verified 2026 baseline campaigns with exact per-fill dates,
//   prices, and legs when a Fidelity Accounts_History.csv is imported (zero dupes)
// - Supports per-trade manual Entry/Exit pinning and persisted study notes/tags
// - Computes chart auto-focus windows (pre-entry base + hold + post-exit)
// - Computes MFE / MAE, post-exit follow-through, and stop-discipline verdicts

import {
  EXTRA_TRADES_STORAGE_KEY,
  MONTHS,
  getBaselineCampaigns,
  normalizeCampaign,
  rootTickerOf,
} from "./expectancyMath.js";
import { BASELINE_2026_FILLS } from "./baseline2026Fills.js";

export const FILL_ENRICHMENT_STORAGE_KEY = "tp-expectancy-fills-v1";
export const MODELBOOK_NOTES_STORAGE_KEY = "tp-modelbook-notes-v1";
export const MODELBOOK_PINS_STORAGE_KEY = "tp-modelbook-pins-v1";
export const TRADES_UPDATED_EVENT = "tp-trades-updated";

export const MODELBOOK_GRADES = ["A+", "A", "B", "C", "F"];

export const MODELBOOK_SETUP_TAGS = [
  "VCP / Tight Base",
  "2DT / Pivot BO",
  "EP / BGU",
  "Pullback 10/21E",
  "Early / Low Cheat",
  "ADXpress / DMI",
  "Leader Press",
  "Index Hedge",
];

export const MODELBOOK_MISTAKE_TAGS = [
  "Chased Extended",
  ">8% Stop Violation",
  "Late Cut / Hope",
  "Weak Tape / Chop",
  "2-Strike / Revenge",
  "Sold Too Early",
  "Oversized",
  "Bleed Sector",
];

const CHART_TICKER_ALIASES = {
  NATGAS: "LNGX",
  LITE2X: "LITX",
  TRADR2X: "SNDK",
  SPACEX: "SPCX",
  SIVERS: "SIVEF",
  QNCCF: "QNC",
};

/** Resolve the best daily OHLC chart ticker for a campaign label (handles ETFs, options, aliases). */
export function chartTickerOf(label) {
  const root = rootTickerOf(label);
  if (!root) return "";
  return CHART_TICKER_ALIASES[root] || root;
}

export function hydrateBaselineFill(campaign) {
  if (!campaign || !campaign.id || hasExactTradePins(campaign)) return campaign;
  const raw = BASELINE_2026_FILLS[campaign.id];
  if (!raw) return campaign;
  const fills = Array.isArray(raw.f)
    ? raw.f.map(([date, side, role, qty, price, amount]) => ({
        date,
        side,
        role,
        qty,
        absQty: Math.abs(Number(qty) || 0),
        price,
        amount,
      }))
    : [];
  return {
    ...campaign,
    ...(raw.en ? { entryDate: raw.en } : {}),
    ...(raw.ex ? { exitDate: raw.ex } : {}),
    ...(raw.hd != null ? { holdDays: raw.hd } : {}),
    ...(raw.q ? { maxQty: raw.q } : {}),
    ...(raw.ep != null ? { avgEntryPrice: raw.ep } : {}),
    ...(raw.xp != null ? { avgExitPrice: raw.xp } : {}),
    ...(raw.co ? { carryoverFromPriorYear: true } : {}),
    fills,
    enrichedFromBaselineFills: true,
  };
}

export function hasExactTradePins(campaign) {
  if (!campaign) return false;
  if (Array.isArray(campaign.fills) && campaign.fills.some((f) => f && f.date)) return true;
  return Boolean((campaign.entryDate && campaign.exitDate) || campaign.exitDate);
}

function monthToNumberStr(m) {
  const idx = MONTHS.indexOf(m);
  if (idx < 0) return null;
  return String(idx + 1).padStart(2, "0");
}

function calendarDaysBetween(startIso, endIso) {
  if (!startIso || !endIso) return null;
  const t0 = Date.parse(`${startIso}T00:00:00Z`);
  const t1 = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return Math.max(0, Math.round((t1 - t0) / 86400000));
}

function buildManualPinOverlay(campaign, pin) {
  if (!pin || (!pin.entryDate && !pin.exitDate)) return campaign;
  const entryDate = pin.entryDate ? String(pin.entryDate).slice(0, 10) : campaign.entryDate || null;
  const exitDate = pin.exitDate ? String(pin.exitDate).slice(0, 10) : campaign.exitDate || entryDate || null;
  const entryPrice = Number(pin.entryPrice);
  const exitPrice = Number(pin.exitPrice);
  const avgEntryPrice = Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : campaign.avgEntryPrice ?? null;
  const avgExitPrice = Number.isFinite(exitPrice) && exitPrice >= 0 ? exitPrice : campaign.avgExitPrice ?? null;
  const isShort = campaign.type === "S";
  const estQty =
    avgEntryPrice && avgEntryPrice > 0 && campaign.cost > 0
      ? Math.max(1, Math.round(campaign.cost / (campaign.type === "O" ? avgEntryPrice * 100 : avgEntryPrice)))
      : campaign.maxQty || null;

  const fills = [];
  if (entryDate) {
    fills.push({
      date: entryDate,
      side: isShort ? "SHORT" : "BUY",
      role: "entry",
      qty: isShort ? -(estQty || 1) : (estQty || 1),
      absQty: estQty || 1,
      price: avgEntryPrice,
      amount: -Math.abs(Number(campaign.cost) || 0),
    });
  }
  if (exitDate) {
    fills.push({
      date: exitDate,
      side: isShort ? "COVER" : "SELL",
      role: "exit",
      qty: isShort ? (estQty || 1) : -(estQty || 1),
      absQty: estQty || 1,
      price: avgExitPrice,
      amount: Math.abs(Number(campaign.proc) || 0),
    });
  }

  return {
    ...campaign,
    entryDate,
    exitDate,
    holdDays: calendarDaysBetween(entryDate, exitDate),
    avgEntryPrice,
    avgExitPrice,
    maxQty: estQty || campaign.maxQty || undefined,
    fills: fills.length ? fills : campaign.fills,
    manualPin: true,
  };
}

function applyCsvFillRecord(campaign, rec) {
  return {
    ...campaign,
    entryDate: rec.entryDate || campaign.entryDate || null,
    exitDate: rec.exitDate || campaign.exitDate || null,
    holdDays: rec.holdDays != null ? rec.holdDays : calendarDaysBetween(rec.entryDate, rec.exitDate),
    maxQty: rec.maxQty || campaign.maxQty || undefined,
    avgEntryPrice: rec.avgEntryPrice != null ? rec.avgEntryPrice : campaign.avgEntryPrice ?? null,
    avgExitPrice: rec.avgExitPrice != null ? rec.avgExitPrice : campaign.avgExitPrice ?? null,
    fills: Array.isArray(rec.fills) && rec.fills.length ? rec.fills : campaign.fills,
    enrichedFromCsv: true,
  };
}

/**
 * Match parsed Fidelity CSV campaigns (with exact fills/dates/prices) 1-to-1
 * onto baseline & extra campaigns without duplicating rows, and apply any
 * per-campaign manual pins.
 */
export function mergeCampaignsWithFills(
  baseline = [],
  extraTrades = [],
  csvFills = [],
  manualPins = {},
  { hydrateBaseline = true } = {}
) {
  const combined = [
    ...(hydrateBaseline ? baseline.map(hydrateBaselineFill) : baseline),
    ...extraTrades,
  ];
  const validFills = Array.isArray(csvFills)
    ? csvFills.filter((f) => f && hasExactTradePins(f))
    : [];
  const usedFillIdx = new Set();

  const matchRecord = (c, predicate) => {
    const cRoot = rootTickerOf(c.t);
    for (let i = 0; i < validFills.length; i++) {
      if (usedFillIdx.has(i)) continue;
      const f = validFills[i];
      if (f.m !== c.m || f.type !== c.type) continue;
      if (rootTickerOf(f.t) !== cRoot) continue;
      if (predicate(c, f)) {
        usedFillIdx.add(i);
        return f;
      }
    }
    return null;
  };

  // Pass 1: exact cash match (within $2 or 0.5%)
  const matchedByIdx = new Array(combined.length).fill(null);
  combined.forEach((c, idx) => {
    if (hasExactTradePins(c)) return;
    const hit = matchRecord(c, (a, b) => {
      const costDiff = Math.abs((a.cost || 0) - (b.cost || 0));
      const procDiff = Math.abs((a.proc || 0) - (b.proc || 0));
      const costTol = Math.max(2.5, (a.cost || 0) * 0.005);
      const procTol = Math.max(2.5, (a.proc || 0) * 0.005);
      return costDiff <= costTol && procDiff <= procTol;
    });
    if (hit) matchedByIdx[idx] = hit;
  });

  // Pass 2: fuzzy cash match (within 5% cost & $30 P&L — covers minor fee differences)
  combined.forEach((c, idx) => {
    if (hasExactTradePins(c) || matchedByIdx[idx]) return;
    const hit = matchRecord(c, (a, b) => {
      const costTol = Math.max(50, (a.cost || 0) * 0.05);
      const pnlA = (a.proc || 0) - (a.cost || 0);
      const pnlB = (b.proc || 0) - (b.cost || 0);
      return Math.abs((a.cost || 0) - (b.cost || 0)) <= costTol && Math.abs(pnlA - pnlB) <= 30;
    });
    if (hit) matchedByIdx[idx] = hit;
  });

  // Pass 3: exact campaign label match in same month (e.g., SNDK#1)
  combined.forEach((c, idx) => {
    if (hasExactTradePins(c) || matchedByIdx[idx]) return;
    const hit = matchRecord(c, (a, b) => a.t === b.t);
    if (hit) matchedByIdx[idx] = hit;
  });

  let enrichedCount = 0;
  let totalWithPins = 0;

  const campaigns = combined.map((c, idx) => {
    let out = c;
    if (matchedByIdx[idx]) {
      out = applyCsvFillRecord(out, matchedByIdx[idx]);
      enrichedCount++;
    }
    const pin = manualPins && c.id ? manualPins[c.id] : null;
    if (pin) {
      out = buildManualPinOverlay(out, pin);
    }
    if (hasExactTradePins(out)) totalWithPins++;
    return out;
  });

  return {
    campaigns,
    enrichedCount,
    totalWithPins,
    unmatchedFills: validFills.filter((_, i) => !usedFillIdx.has(i)),
  };
}

/**
 * Given existing campaigns (baseline + extras) and newly parsed CSV campaigns,
 * returns `{ enrichedCount, newCampaigns, mergedFillRecords }` so importing a
 * Fidelity CSV enriches existing baseline campaigns AND extracts any genuinely
 * new campaigns without duplicating baseline trades.
 */
export function partitionImportedCsvCampaigns(
  existingCampaigns = [],
  parsedCsvCampaigns = [],
  existingFillRecords = []
) {
  const fillSig = (c) =>
    `${c.m}|${rootTickerOf(c.t)}|${c.type}|${c.entryDate || ""}|${c.exitDate || ""}|${Math.round(c.cost)}|${Math.round(c.proc)}`;
  const seenFillSigs = new Set();
  const mergedFillRecords = [];
  for (const rec of [...(existingFillRecords || []), ...(parsedCsvCampaigns || [])]) {
    if (!rec || !hasExactTradePins(rec)) continue;
    const s = fillSig(rec);
    if (seenFillSigs.has(s)) continue;
    seenFillSigs.add(s);
    mergedFillRecords.push(rec);
  }

  // Test-match against existing campaigns to discover which parsed campaigns are truly new
  const { enrichedCount, unmatchedFills } = mergeCampaignsWithFills(
    existingCampaigns,
    [],
    parsedCsvCampaigns,
    {},
    { hydrateBaseline: false }
  );

  // Also avoid duplicating existing campaigns that already had exact pins
  const exactExistingSigs = new Set(existingCampaigns.map(fillSig));
  const looseExistingSigs = new Set(
    existingCampaigns.map(
      (c) => `${c.m}|${rootTickerOf(c.t)}|${c.type}|${Math.round(c.cost)}|${Math.round(c.proc)}`
    )
  );
  const newCampaigns = unmatchedFills.filter((c) => {
    if (exactExistingSigs.has(fillSig(c))) return false;
    const loose = `${c.m}|${rootTickerOf(c.t)}|${c.type}|${Math.round(c.cost)}|${Math.round(c.proc)}`;
    return !looseExistingSigs.has(loose);
  });

  return {
    enrichedCount,
    newCampaigns,
    mergedFillRecords,
  };
}

export function readStoredJson(key, fallback) {
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed != null ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function writeStoredJson(key, value, { notify = false } = {}) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(key, JSON.stringify(value));
    if (notify && typeof window !== "undefined" && typeof window.Event === "function") {
      window.dispatchEvent(new window.Event(TRADES_UPDATED_EVENT));
    }
  } catch {
    /* storage unavailable */
  }
}

export function loadAllEnrichedCampaigns() {
  const baseline = getBaselineCampaigns();
  const rawExtras = readStoredJson(EXTRA_TRADES_STORAGE_KEY, []);
  const extras = Array.isArray(rawExtras)
    ? rawExtras.map((x, i) => normalizeCampaign(x, i, x?.source || "user"))
    : [];
  const rawFills = readStoredJson(FILL_ENRICHMENT_STORAGE_KEY, []);
  const fills = Array.isArray(rawFills) ? rawFills : [];
  const pins = readStoredJson(MODELBOOK_PINS_STORAGE_KEY, {});
  return mergeCampaignsWithFills(baseline, extras, fills, pins).campaigns;
}

/** Return all campaigns belonging to a ticker root, annotated with pnl & pct. */
export function getCampaignsForTicker(ticker, campaigns = null) {
  const sym = chartTickerOf(ticker) || rootTickerOf(ticker);
  if (!sym) return [];
  const list = Array.isArray(campaigns) ? campaigns : loadAllEnrichedCampaigns();
  return list
    .filter((c) => rootTickerOf(c.t) === sym || chartTickerOf(c.t) === sym)
    .map((c) => {
      const pnl = c.pnl != null ? c.pnl : (Number(c.proc) || 0) - (Number(c.cost) || 0);
      const pct = c.pct != null ? c.pct : (c.cost > 0 ? (pnl / c.cost) * 100 : 0);
      return { ...c, pnl, pct };
    });
}

/**
 * Match an ISO date ("YYYY-MM-DD") to an index in oldest→newest daily `bars`.
 * - "exactOrNext": first bar >= isoDate (best for entries)
 * - "exactOrPrev": last bar <= isoDate (best for exits)
 * - "nearest": closest bar by calendar days (within 7 days)
 */
export function findBarIndexByDate(bars, isoDate, mode = "nearest") {
  if (!Array.isArray(bars) || !bars.length || !isoDate) return -1;
  const target = String(isoDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(target)) return -1;

  for (let i = 0; i < bars.length; i++) {
    if (bars[i]?.date === target) return i;
  }

  const targetMs = Date.parse(`${target}T00:00:00Z`);
  if (!Number.isFinite(targetMs)) return -1;

  if (mode === "exactOrNext") {
    for (let i = 0; i < bars.length; i++) {
      if (bars[i]?.date && bars[i].date >= target) {
        const diff = (Date.parse(`${bars[i].date}T00:00:00Z`) - targetMs) / 86400000;
        return diff <= 10 ? i : -1;
      }
    }
    return -1;
  }

  if (mode === "exactOrPrev") {
    for (let i = bars.length - 1; i >= 0; i--) {
      if (bars[i]?.date && bars[i].date <= target) {
        const diff = (targetMs - Date.parse(`${bars[i].date}T00:00:00Z`)) / 86400000;
        return diff <= 10 ? i : -1;
      }
    }
    return -1;
  }

  let bestIdx = -1;
  let bestDiff = Infinity;
  for (let i = 0; i < bars.length; i++) {
    if (!bars[i]?.date) continue;
    const ms = Date.parse(`${bars[i].date}T00:00:00Z`);
    if (!Number.isFinite(ms)) continue;
    const diff = Math.abs(ms - targetMs) / 86400000;
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestDiff <= 10 ? bestIdx : -1;
}

/** Find [firstIdx, lastIdx] of daily bars falling inside a given year + month abbrev ("Jan".."Dec"). */
export function findMonthBarRange(bars, monthAbbrev, year = 2026) {
  if (!Array.isArray(bars) || !bars.length) return null;
  const mm = monthToNumberStr(monthAbbrev);
  if (!mm) return null;
  const prefix = `${year}-${mm}-`;
  let first = -1;
  let last = -1;
  for (let i = 0; i < bars.length; i++) {
    const d = bars[i]?.date;
    if (d && d.startsWith(prefix)) {
      if (first < 0) first = i;
      last = i;
    }
  }
  return first >= 0 ? { first, last } : null;
}

/**
 * Compute ideal chart focus window (`startIdx`, `endIdx`, `visibleCount`) around a
 * campaign so the trader sees the pre-entry base (~45 bars), full hold, and
 * post-exit follow-through (~25 bars).
 */
export function computeTradeFocusWindow(
  bars,
  campaign,
  { preBars = 45, postBars = 25, minBars = 65, year = 2026 } = {}
) {
  if (!Array.isArray(bars) || !bars.length || !campaign) return null;
  const total = bars.length;

  if (hasExactTradePins(campaign)) {
    const firstDate = campaign.entryDate || campaign.fills?.[0]?.date;
    const lastDate = campaign.exitDate || campaign.fills?.[campaign.fills.length - 1]?.date || firstDate;
    const entryIdx = findBarIndexByDate(bars, firstDate, "exactOrNext");
    const exitIdx = findBarIndexByDate(bars, lastDate, "exactOrPrev");
    const anchorA = entryIdx >= 0 ? entryIdx : exitIdx;
    const anchorB = exitIdx >= 0 ? exitIdx : entryIdx;
    if (anchorA >= 0 && anchorB >= 0) {
      const lo = Math.min(anchorA, anchorB);
      const hi = Math.max(anchorA, anchorB);
      let startIdx = Math.max(0, lo - preBars);
      let endIdx = Math.min(total, hi + 1 + postBars);
      if (endIdx - startIdx < minBars) {
        const deficit = minBars - (endIdx - startIdx);
        startIdx = Math.max(0, startIdx - Math.ceil(deficit * 0.65));
        endIdx = Math.min(total, startIdx + minBars);
      }
      return {
        mode: "exact",
        startIdx,
        endIdx,
        visibleCount: Math.max(30, endIdx - startIdx),
        entryIdx: lo,
        exitIdx: hi,
      };
    }
  }

  const mRange = findMonthBarRange(bars, campaign.m, year);
  if (mRange) {
    let startIdx = Math.max(0, mRange.first - preBars);
    let endIdx = Math.min(total, mRange.last + 1 + postBars);
    if (endIdx - startIdx < minBars) {
      startIdx = Math.max(0, startIdx - (minBars - (endIdx - startIdx)));
      endIdx = Math.min(total, startIdx + minBars);
    }
    return {
      mode: "month",
      startIdx,
      endIdx,
      visibleCount: Math.max(30, endIdx - startIdx),
      monthStartIdx: mRange.first,
      monthEndIdx: mRange.last,
    };
  }

  return null;
}

/**
 * Compute post-trade analytics from daily OHLC bars:
 * - When exact dates exist: MFE %, MAE %, Post-Exit 20d Run-Up / Drop %, Trading Days Held,
 *   Entry vs SMA20 & SMA50 %, and Execution Verdict.
 * - When month-only baseline: Month Open/High/Low/Close, Month Return %, and Month Range %.
 */
export function computeTradeExcursion(
  bars,
  campaign,
  { year = 2026, postExitBars = 20 } = {}
) {
  if (!campaign) return null;
  const pnl = campaign.pnl != null ? campaign.pnl : (Number(campaign.proc) || 0) - (Number(campaign.cost) || 0);
  const pct = campaign.pct != null ? campaign.pct : (campaign.cost > 0 ? (pnl / campaign.cost) * 100 : 0);
  const isWin = pnl > 0;
  const isStopViolation = campaign.type !== "O" && pct <= -8;

  const verdict = isWin
    ? pct >= 20
      ? { label: "Big Leader Winner", tone: "win" }
      : pct >= 8
        ? { label: "Solid Winner", tone: "win" }
        : { label: "Small Profit / Trim", tone: "win" }
    : isStopViolation
      ? { label: ">8% Stop Violation", tone: "violation" }
      : pct <= -4
        ? { label: "Stopped Out", tone: "loss" }
        : { label: "Tight Cut / Scratch", tone: "neutral" };

  if (!Array.isArray(bars) || !bars.length) {
    return { mode: "none", pnl, pct, isWin, isStopViolation, verdict };
  }

  if (hasExactTradePins(campaign)) {
    const firstDate = campaign.entryDate || campaign.fills?.[0]?.date;
    const lastDate = campaign.exitDate || campaign.fills?.[campaign.fills.length - 1]?.date || firstDate;
    const entryIdx = findBarIndexByDate(bars, firstDate, "exactOrNext");
    const exitIdx = findBarIndexByDate(bars, lastDate, "exactOrPrev");

    if (entryIdx >= 0 && exitIdx >= 0) {
      const lo = Math.min(entryIdx, exitIdx);
      const hi = Math.max(entryIdx, exitIdx);
      const isShort = campaign.type === "S";
      const isOpt = campaign.type === "O";
      // For options, underlying excursion is anchored to underlying bar close at entry/exit
      const entryRef = !isOpt && campaign.avgEntryPrice > 0 ? campaign.avgEntryPrice : bars[lo].close;
      const exitRef = !isOpt && campaign.avgExitPrice > 0 ? campaign.avgExitPrice : bars[hi].close;

      let peakHigh = -Infinity;
      let troughLow = Infinity;
      for (let i = lo; i <= hi; i++) {
        if (bars[i].high > peakHigh) peakHigh = bars[i].high;
        if (bars[i].low < troughLow) troughLow = bars[i].low;
      }

      const mfePrice = isShort ? troughLow : peakHigh;
      const maePrice = isShort ? peakHigh : troughLow;
      const mfePct =
        entryRef > 0 && Number.isFinite(mfePrice)
          ? isShort
            ? ((entryRef - mfePrice) / entryRef) * 100
            : ((mfePrice - entryRef) / entryRef) * 100
          : null;
      const maePct =
        entryRef > 0 && Number.isFinite(maePrice)
          ? isShort
            ? ((entryRef - maePrice) / entryRef) * 100
            : ((maePrice - entryRef) / entryRef) * 100
          : null;

      // Post-exit follow-through over next N trading sessions
      let postMaxHigh = -Infinity;
      let postMinLow = Infinity;
      const postEnd = Math.min(bars.length - 1, hi + postExitBars);
      for (let i = hi + 1; i <= postEnd; i++) {
        if (bars[i].high > postMaxHigh) postMaxHigh = bars[i].high;
        if (bars[i].low < postMinLow) postMinLow = bars[i].low;
      }
      const hasPost = postEnd > hi && exitRef > 0;
      const postExitBestPct = hasPost
        ? isShort
          ? ((exitRef - postMinLow) / exitRef) * 100
          : ((postMaxHigh - exitRef) / exitRef) * 100
        : null;
      const postExitWorstPct = hasPost
        ? isShort
          ? ((exitRef - postMaxHigh) / exitRef) * 100
          : ((postMinLow - exitRef) / exitRef) * 100
        : null;

      // Entry distance vs SMA20 and SMA50
      const smaAt = (idx, n) => {
        if (idx < n - 1) return null;
        let sum = 0;
        for (let j = idx - n + 1; j <= idx; j++) sum += bars[j].close;
        return sum / n;
      };
      const sma20 = smaAt(lo, 20);
      const sma50 = smaAt(lo, 50);
      const entryVsSma20Pct = sma20 > 0 && entryRef > 0 ? ((entryRef - sma20) / sma20) * 100 : null;
      const entryVsSma50Pct = sma50 > 0 && entryRef > 0 ? ((entryRef - sma50) / sma50) * 100 : null;

      return {
        mode: "exact",
        pnl,
        pct,
        isWin,
        isStopViolation,
        verdict,
        entryIdx: lo,
        exitIdx: hi,
        entryBarDate: bars[lo].date,
        exitBarDate: bars[hi].date,
        tradingDaysHeld: Math.max(1, hi - lo + 1),
        mfePrice: Number.isFinite(mfePrice) ? mfePrice : null,
        maePrice: Number.isFinite(maePrice) ? maePrice : null,
        mfePct,
        maePct,
        postExitBestPct,
        postExitWorstPct,
        postExitBarsChecked: Math.max(0, postEnd - hi),
        entryVsSma20Pct,
        entryVsSma50Pct,
        isUnderlyingRef: isOpt,
      };
    }
  }

  // Month-only fallback summary from daily bars
  const mRange = findMonthBarRange(bars, campaign.m, year);
  if (mRange) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let i = mRange.first; i <= mRange.last; i++) {
      if (bars[i].high > hi) hi = bars[i].high;
      if (bars[i].low < lo) lo = bars[i].low;
    }
    const open = bars[mRange.first].open;
    const close = bars[mRange.last].close;
    const monthReturnPct = open > 0 ? ((close - open) / open) * 100 : null;
    const monthRangePct = lo > 0 ? ((hi - lo) / lo) * 100 : null;
    return {
      mode: "month",
      pnl,
      pct,
      isWin,
      isStopViolation,
      verdict,
      monthStartDate: bars[mRange.first].date,
      monthEndDate: bars[mRange.last].date,
      monthOpen: open,
      monthClose: close,
      monthHigh: hi,
      monthLow: lo,
      monthReturnPct,
      monthRangePct,
    };
  }

  return { mode: "none", pnl, pct, isWin, isStopViolation, verdict };
}

/**
 * Summarize a campaign's entry/add cluster and trim/exit cluster so charts and
 * headers can highlight the exact average buy price, average sell price, and
 * add/trim counts cleanly.
 */
export function summarizeCampaignFills(campaign) {
  if (!campaign) return null;
  const fills = Array.isArray(campaign.fills) ? campaign.fills : [];
  const entryFills = fills.filter((f) => f && (f.role === "entry" || f.role === "add"));
  const exitFills = fills.filter((f) => f && (f.role === "trim" || f.role === "exit"));

  const vwap = (arr) => {
    let sumPx = 0;
    let sumQty = 0;
    for (const f of arr) {
      const q = Math.abs(Number(f.absQty ?? f.qty) || 0);
      if (f.price != null && Number.isFinite(Number(f.price)) && q > 0) {
        sumPx += Number(f.price) * q;
        sumQty += q;
      }
    }
    return sumQty > 0 ? Number((sumPx / sumQty).toFixed(4)) : null;
  };

  const entryDates = entryFills.map((f) => f.date).filter(Boolean).sort();
  const exitDates = exitFills.map((f) => f.date).filter(Boolean).sort();

  const avgEntryPrice = vwap(entryFills) ?? (campaign.avgEntryPrice != null ? Number(campaign.avgEntryPrice) : null);
  const avgExitPrice = vwap(exitFills) ?? (campaign.avgExitPrice != null ? Number(campaign.avgExitPrice) : null);

  return {
    buyCount: entryFills.length || (campaign.entryDate ? 1 : 0),
    addCount: entryFills.filter((f) => f.role === "add").length,
    sellCount: exitFills.length || (campaign.exitDate ? 1 : 0),
    trimCount: exitFills.filter((f) => f.role === "trim").length,
    isMultiBuy: entryFills.length > 1,
    isTieredExit: exitFills.length > 1,
    firstBuyDate: entryDates[0] || campaign.entryDate || null,
    lastBuyDate: entryDates[entryDates.length - 1] || campaign.entryDate || null,
    firstSellDate: exitDates[0] || campaign.exitDate || null,
    lastSellDate: exitDates[exitDates.length - 1] || campaign.exitDate || null,
    avgEntryPrice,
    avgExitPrice,
  };
}

/**
 * Chronologically cluster a ticker's campaigns by date, computing non-overlapping
 * top bracket lanes and inter-campaign calendar gaps so adjacent separate campaigns
 * are unmistakably distinguished from adds/trims inside the same campaign.
 */
export function clusterCampaignsByDate(campaigns = []) {
  if (!Array.isArray(campaigns) || !campaigns.length) return [];
  const monthIdx = (m) => {
    const i = MONTHS.indexOf(m);
    return i >= 0 ? i : 11;
  };
  const startOf = (c) => c.entryDate || c.fills?.[0]?.date || c.exitDate || `2026-${String(monthIdx(c.m) + 1).padStart(2, "0")}-01`;
  const endOf = (c) => c.exitDate || c.fills?.[c.fills.length - 1]?.date || c.entryDate || `2026-${String(monthIdx(c.m) + 1).padStart(2, "0")}-28`;

  const sorted = [...campaigns].sort((a, b) => {
    const sa = startOf(a);
    const sb = startOf(b);
    if (sa !== sb) return sa.localeCompare(sb);
    return endOf(a).localeCompare(endOf(b));
  });

  // Assign non-overlapping header lanes (max 3 lanes cycling) based on date proximity
  const laneEndMs = [];
  let prevEndMs = null;

  return sorted.map((c, idx) => {
    const spanStart = startOf(c);
    const spanEnd = endOf(c);
    const sMs = Date.parse(`${spanStart}T00:00:00Z`);
    const eMs = Date.parse(`${spanEnd}T00:00:00Z`);
    const gapDaysFromPrev =
      prevEndMs != null && Number.isFinite(sMs)
        ? Math.round((sMs - prevEndMs) / 86400000)
        : null;
    if (Number.isFinite(eMs)) {
      prevEndMs = prevEndMs != null ? Math.max(prevEndMs, eMs) : eMs;
    }

    // Need ~18 calendar days buffer between top cluster pills on the same lane
    const bufferMs = 18 * 86400000;
    let lane = 0;
    while (lane < laneEndMs.length && Number.isFinite(sMs) && sMs <= laneEndMs[lane] + bufferMs) {
      lane++;
    }
    laneEndMs[lane] = Number.isFinite(eMs) ? eMs : (Number.isFinite(sMs) ? sMs : 0);

    return {
      campaign: c,
      clusterNo: idx + 1,
      spanStart,
      spanEnd,
      gapDaysFromPrev,
      lane: lane % 3,
      summary: summarizeCampaignFills(c),
    };
  });
}

