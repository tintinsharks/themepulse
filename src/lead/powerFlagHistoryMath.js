// Pure Power Flag Rotation Swimlane & Winner-Edge math engine (DOM-free).
// Combines rolling daily snapshots (/data/power_flag_history.json) with live
// quotes/stockMap to build the day-by-day +IN / -OUT / Breakout matrix and
// score each candidate on the 4 forensic Winner-Separation factors:
//   1. RS >= 95              (50% WR vs 15%)
//   2. Theme Cluster >= 2    (50% WR / +6.7% vs 9% / +1.0%)
//   3. ADR >= 4.5%           (43% WR vs 0% below 4.5%)
//   4. Power Trend >= +15% vs 50d SMA (44% WR vs 18%)
// Passing RS>=95 + Cluster>=2 + vs50d>=15% produced 80% WR / +9.5% avg peak
// vs 11% WR / +1.9% for the rest across Dec 12–31, 2026 snapshots.

import { evaluatePowerFlag, buildPowerFlagsList } from "./powerFlagMath.js";

export const MAX_HISTORY_DAYS = 20;

function toNum(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

export function formatShortDay(isoDate) {
  if (!isoDate || typeof isoDate !== "string") return "";
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return isoDate;
  return `${Number(m[2])}/${Number(m[3])}`;
}

/**
 * Extract the 4-point Winner Edge score for a Power Flag item on a given day.
 * `themeCounts` maps theme -> count of Power Flag peers on the same day.
 */
export function evaluateWinnerEdge(pf, stock, themeCounts = {}) {
  const rs = toNum(pf?.rs) ?? toNum(stock?.rs_rank) ?? 0;
  const adr = toNum(pf?.adr) ?? toNum(stock?.adr20) ?? toNum(stock?.adr_pct) ?? 0;
  const vs50d = toNum(stock?.sma50_pct) ?? toNum(pf?.vs50d) ?? 0;
  const theme = pf?.theme || stock?.themes?.[0]?.theme || stock?.sector || "";
  const peers = themeCounts[theme] || 1;

  const hasRs95 = rs >= 95;
  const hasCluster = peers >= 2;
  const hasFastAdr = adr >= 4.5;
  const hasPower50 = vs50d >= 15;

  const score = (hasRs95 ? 1 : 0) + (hasCluster ? 1 : 0) + (hasFastAdr ? 1 : 0) + (hasPower50 ? 1 : 0);
  // Core 3-factor composite that separated 80% WR / +9.5% vs 11% WR / +1.9%
  const isElite = hasRs95 && hasCluster && hasPower50;
  const tags = [];
  if (hasRs95) tags.push("RS95+");
  if (hasCluster) tags.push(`Cluster×${peers}`);
  if (hasFastAdr) tags.push("ADR≥4.5%");
  if (hasPower50) tags.push(">15% 50d");

  return {
    score,
    maxScore: 4,
    isElite,
    peers,
    rs,
    adr: round1(adr),
    vs50d: round1(vs50d),
    tags,
  };
}

/**
 * Build a single compact daily snapshot record from a dashboard_data stock list.
 * Keeps only qualifying Power Flags + closing price/status for any previously
 * tracked tickers so the JSON stays tiny (~15-25 KB for 20 trading days).
 */
export function buildDailyPowerFlagSnapshot({
  date,
  stocks = [],
  quotes = null,
  zvrByTicker = null,
  trackedTickers = new Set(),
} = {}) {
  const list = buildPowerFlagsList(stocks, { quotes, zvrByTicker });
  const stockMap = new Map();
  for (const s of Array.isArray(stocks) ? stocks : Object.values(stocks || {})) {
    if (s?.ticker) stockMap.set(s.ticker, s);
  }

  const themeCounts = {};
  for (const pf of list) {
    const th = pf.theme || "";
    themeCounts[th] = (themeCounts[th] || 0) + 1;
  }

  const flags = {};
  const nextTracked = new Set(trackedTickers);
  for (const pf of list) {
    nextTracked.add(pf.ticker);
    const s = stockMap.get(pf.ticker);
    const edge = evaluateWinnerEdge(pf, s, themeCounts);
    flags[pf.ticker] = {
      st: pf.status === "BREAKING_OUT" ? "BO" : pf.status === "WAKING_UP" ? "WAKE" : "COIL",
      dna: pf.dnaScore,
      px: round2(pf.px),
      chg: pf.chg != null ? round1(pf.chg) : null,
      cr: pf.cr != null ? Math.round(pf.cr) : null,
      piv: pf.pivotPx != null ? round2(pf.pivotPx) : null,
      gap: pf.gapToPivotPct,
      v20: pf.priorSma20Pct,
      v50: edge.vs50d,
      rs: pf.rs,
      adr: edge.adr,
      cap: pf.mcapLabel,
      mid: pf.isMidCap ? 1 : 0,
      th: pf.theme,
      er: pf.erDays,
      ft: pf.flagTags,
      we: edge.score,
      el: edge.isElite ? 1 : 0,
      cl: edge.peers,
    };
  }

  // Record prices & drop-out reasons for tracked tickers not qualifying today
  const tracked = {};
  for (const tk of nextTracked) {
    if (flags[tk]) continue;
    const s = stockMap.get(tk);
    if (!s) continue;
    const q = quotes instanceof Map ? quotes.get(tk) : quotes?.[tk] ?? null;
    const px = toNum(q?.rthPrice) ?? toNum(q?.price) ?? toNum(s.close) ?? toNum(s.price);
    const chg = toNum(q?.change) ?? toNum(s.change_pct);
    const ev = evaluatePowerFlag(s, q);
    const isExtWin = /Extended/i.test(ev.blockedReason || "") && (toNum(s.sma20_pct) ?? 0) > 15;
    tracked[tk] = {
      st: isExtWin ? "EXT_WIN" : "OUT",
      px: px != null ? round2(px) : null,
      chg: chg != null ? round1(chg) : null,
      rsn: isExtWin ? `Extended (+${round1(s.sma20_pct)}% 20d)` : (ev.blockedReason || "Out"),
      cap: s.market_cap || "",
      mid: (toNum(s.market_cap_raw) ?? 0) < 10e9 ? 1 : 0,
      th: s.themes?.[0]?.theme || s.sector || "",
    };
  }

  return {
    date,
    label: formatShortDay(date),
    flags,
    tracked,
  };
}

/**
 * Upsert a daily snapshot into an existing history object and trim to MAX_HISTORY_DAYS.
 */
export function upsertPowerFlagHistory(existingHistory, newSnapshot, maxDays = MAX_HISTORY_DAYS) {
  const prevDays = Array.isArray(existingHistory?.days) ? existingHistory.days : [];
  const byDate = new Map();
  for (const d of prevDays) {
    if (d?.date) byDate.set(d.date, d);
  }
  if (newSnapshot?.date) {
    byDate.set(newSnapshot.date, newSnapshot);
  }
  const sorted = [...byDate.values()]
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .slice(-Math.max(1, maxDays));

  // Prune tracked entries for tickers that no longer appear in any retained day's flags
  const activeFlagTickers = new Set();
  for (const d of sorted) {
    for (const tk of Object.keys(d.flags || {})) activeFlagTickers.add(tk);
  }
  const prunedDays = sorted.map((d) => {
    const cleanTracked = {};
    for (const [tk, val] of Object.entries(d.tracked || {})) {
      if (activeFlagTickers.has(tk)) cleanTracked[tk] = val;
    }
    return { ...d, tracked: cleanTracked };
  });

  return {
    updatedAt: new Date().toISOString(),
    days: prunedDays,
  };
}

/**
 * Merge historical snapshots with optional live intraday state into the
 * full Swimlane Matrix model ready for React rendering.
 */
export function buildPowerFlagSwimlaneModel({
  history = null,
  stockMap = null,
  liveQuotes = null,
  zvrByTicker = null,
  liveDate = null,
  isLive = false,
} = {}) {
  const baseDays = Array.isArray(history?.days) ? [...history.days] : [];
  const trackedSet = new Set();
  for (const d of baseDays) {
    for (const tk of Object.keys(d.flags || {})) trackedSet.add(tk);
  }

  // Append or refresh the rightmost column with live quotes / current stockMap
  let days = baseDays;
  if (stockMap && Object.keys(stockMap).length > 0) {
    const inferredDate =
      liveDate ||
      Object.values(stockMap).find((s) => s?.last_bar_date)?.last_bar_date ||
      new Date().toISOString().slice(0, 10);
    const liveSnap = buildDailyPowerFlagSnapshot({
      date: inferredDate,
      stocks: Object.values(stockMap),
      quotes: isLive && liveQuotes ? liveQuotes : null,
      zvrByTicker,
      trackedTickers: trackedSet,
    });
    if (isLive) liveSnap.isLive = true;

    const existingIdx = days.findIndex((d) => d.date === inferredDate);
    if (existingIdx >= 0) {
      days = [...days];
      days[existingIdx] = liveSnap;
    } else if (!days.length || inferredDate > days[days.length - 1].date) {
      days = [...days, liveSnap].slice(-MAX_HISTORY_DAYS);
    }
  }

  // Collect all tickers that appeared in flags across the window
  const tickerSet = new Set();
  for (const d of days) {
    for (const tk of Object.keys(d.flags || {})) tickerSet.add(tk);
  }

  const rows = [];
  for (const ticker of tickerSet) {
    let firstInIdx = -1;
    let firstInPx = null;
    let firstInEdge = null;
    let curPx = null;
    let peakPxAfter = null;
    let peakDayAfter = null;
    let theme = "";
    let cap = "";
    let isMidCap = false;
    let brokeOut = false;
    let activeToday = false;
    let activeSnap = null;
    let streak = 0;
    let maxStreak = 0;

    const cells = days.map((d, i) => {
      const f = d.flags?.[ticker] || null;
      const tr = d.tracked?.[ticker] || null;
      if (f) {
        if (firstInIdx === -1) {
          firstInIdx = i;
          firstInPx = f.px;
          firstInEdge = { score: f.we ?? 0, isElite: Boolean(f.el), peers: f.cl ?? 1 };
        }
        if (f.px != null) curPx = f.px;
        if (f.th) theme = f.th;
        if (f.cap) cap = f.cap;
        isMidCap = Boolean(f.mid);
        if (f.st === "BO") brokeOut = true;
        if (i === days.length - 1) {
          activeToday = true;
          activeSnap = f;
        }
        streak += 1;
        if (streak > maxStreak) maxStreak = streak;
        return {
          date: d.date,
          label: d.label || formatShortDay(d.date),
          state: f.st,
          dna: f.dna,
          px: f.px,
          chg: f.chg,
          cr: f.cr,
          pivot: f.piv,
          gap: f.gap,
          vs20d: f.v20,
          vs50d: f.v50,
          rs: f.rs,
          adr: f.adr,
          er: f.er,
          flags: f.ft || [],
          winnerEdge: f.we ?? 0,
          isElite: Boolean(f.el),
          peers: f.cl ?? 1,
        };
      }

      streak = 0;
      if (tr) {
        if (tr.px != null) curPx = tr.px;
        if (!theme && tr.th) theme = tr.th;
        if (!cap && tr.cap) cap = tr.cap;
        if (tr.st === "EXT_WIN") brokeOut = true;
        return {
          date: d.date,
          label: d.label || formatShortDay(d.date),
          state: firstInIdx === -1 ? "PRE" : tr.st,
          px: tr.px,
          chg: tr.chg,
          reason: tr.rsn || "",
        };
      }

      return {
        date: d.date,
        label: d.label || formatShortDay(d.date),
        state: firstInIdx === -1 ? "PRE" : "OUT",
        px: null,
        chg: null,
        reason: "",
      };
    });

    if (firstInIdx !== -1 && firstInPx > 0) {
      for (let j = firstInIdx + 1; j < cells.length; j++) {
        const p = cells[j].px;
        if (p != null && (peakPxAfter == null || p > peakPxAfter)) {
          peakPxAfter = p;
          peakDayAfter = cells[j].label;
        }
      }
    }

    const peakGainPct =
      firstInPx && peakPxAfter ? round1(((peakPxAfter / firstInPx) - 1) * 100) : 0;
    const closeGainPct =
      firstInPx && curPx ? round1(((curPx / firstInPx) - 1) * 100) : 0;

    // Latest Winner Edge (from active day if active today, else from +IN day)
    const latestEdgeScore = activeSnap?.we ?? firstInEdge?.score ?? 0;
    const isElite = Boolean(activeSnap?.el ?? firstInEdge?.isElite);
    const peers = activeSnap?.cl ?? firstInEdge?.peers ?? 1;
    const isFreshToday = Boolean(activeToday && firstInIdx === days.length - 1);
    const activeFlags = Array.isArray(activeSnap?.ft) ? activeSnap.ft : [];
    const hasEpFlag = activeFlags.includes("EP-FLAG") || cells.some((c) => c.flags?.includes("EP-FLAG"));
    const hasVduFlag = activeFlags.includes("VDU-FLAG") || cells.some((c) => c.flags?.includes("VDU-FLAG"));

    rows.push({
      ticker,
      theme,
      cap,
      isMidCap,
      firstInIdx,
      firstInDay: firstInIdx >= 0 ? cells[firstInIdx].label : "",
      firstInDate: firstInIdx >= 0 ? cells[firstInIdx].date : "",
      firstInPx,
      curPx,
      peakGainPct,
      peakDayAfter,
      closeGainPct,
      activeToday,
      isFreshToday,
      activeStatus: activeSnap?.st || null,
      activeDna: activeSnap?.dna ?? null,
      activePivot: activeSnap?.piv ?? null,
      activeGap: activeSnap?.gap ?? null,
      activeEr: activeSnap?.er ?? null,
      activeFlags,
      hasEpFlag,
      hasVduFlag,
      brokeOut,
      maxStreak,
      winnerEdge: latestEdgeScore,
      isElite,
      peers,
      cells,
    });
  }

  rows.sort(
    (a, b) =>
      (b.peakGainPct - a.peakGainPct) ||
      (Number(b.isElite) - Number(a.isElite)) ||
      (b.closeGainPct - a.closeGainPct)
  );

  // Theme Cluster Heat Strip: group themes with >= 2 Power Flags in the rolling window
  const clusterMap = new Map();
  for (const r of rows) {
    const th = r.theme || "";
    if (!th) continue;
    const entry = clusterMap.get(th) || { theme: th, total: 0, active: 0, elite: 0, fresh: 0, tickers: [] };
    entry.total += 1;
    if (r.activeToday) entry.active += 1;
    if (r.isElite) entry.elite += 1;
    if (r.isFreshToday) entry.fresh += 1;
    entry.tickers.push(r.ticker);
    clusterMap.set(th, entry);
  }
  const themeClusters = [...clusterMap.values()]
    .filter((c) => c.total >= 2)
    .sort((a, b) => (b.active - a.active) || (b.elite - a.elite) || (b.total - a.total));

  const winners = rows.filter((r) => r.peakGainPct >= 5);
  const eliteRows = rows.filter((r) => r.isElite);
  const activeRows = rows.filter((r) => r.activeToday);
  const freshRows = rows.filter((r) => r.isFreshToday);
  const epVduRows = rows.filter((r) => r.hasEpFlag || r.hasVduFlag);
  const activeEliteRows = activeRows.filter((r) => r.isElite);
  const avgWinnerPeak = winners.length
    ? round1(winners.reduce((acc, r) => acc + r.peakGainPct, 0) / winners.length)
    : 0;

  return {
    days: days.map((d) => ({ date: d.date, label: d.label || formatShortDay(d.date), isLive: Boolean(d.isLive) })),
    rows,
    themeClusters,
    summary: {
      total: rows.length,
      winnersCount: winners.length,
      avgWinnerPeak,
      eliteCount: eliteRows.length,
      activeCount: activeRows.length,
      freshTodayCount: freshRows.length,
      epVduCount: epVduRows.length,
      activeEliteCount: activeEliteRows.length,
      breakoutsCount: rows.filter((r) => r.brokeOut).length,
    },
  };
}

/**
 * Sort Power Flag swimlane or live rows into TradingView clipboard priority:
 * 🚀 BO -> Active ★ ELITE -> Active EP-FLAG/VDU-FLAG -> Active -> Historical ★ ELITE -> Peak %.
 */
export function sortPowerFlagCopyTickers(rows = []) {
  const statusRank = (r) => {
    const st = r.activeStatus || r.status;
    if (st === "BO" || st === "BREAKING_OUT") return 3;
    if (st === "WAKE" || st === "WAKING_UP") return 2;
    if (st === "COIL" || st === "COILING" || r.activeToday) return 1;
    return 0;
  };
  const hasSpecial = (r) =>
    Boolean(
      r.hasEpFlag ||
      r.hasVduFlag ||
      r.isEpFlag ||
      r.isVduFlag ||
      (r.activeFlags || r.flagTags || []).some((t) => t === "EP-FLAG" || t === "VDU-FLAG")
    );
  const sorted = [...(rows || [])].sort(
    (a, b) =>
      (statusRank(b) - statusRank(a)) ||
      (Number(Boolean(b.isElite)) - Number(Boolean(a.isElite))) ||
      (Number(hasSpecial(b)) - Number(hasSpecial(a))) ||
      ((b.activeDna ?? b.dnaScore ?? 0) - (a.activeDna ?? a.dnaScore ?? 0)) ||
      ((b.peakGainPct ?? 0) - (a.peakGainPct ?? 0))
  );
  return [...new Set(sorted.map((r) => r.ticker).filter(Boolean))];
}
