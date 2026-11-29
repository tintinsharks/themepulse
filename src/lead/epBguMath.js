// Pure Episodic Pivot (EP) / Buyable Gap-Up (BGU) + Post-Earnings Gap (PEG / Delayed-Entry) engine.
// O'Neil, Morales/Kacher, Qullamaggie & Wiedmaier rules — React/DOM-free for Node unit testing.

import { getEarningsBadge, pinReason } from "./math.js";

const EP_QUALITY_RANK = {
  GENUINE: 5,
  ELITE: 4,
  EXPLOSIVE: 4,
  STRONG: 3,
  DECENT: 2,
  WEAK: 1,
};

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * Index historical_earnings_movers by ticker (keeping the freshest / highest-quality row).
 */
export function indexEarningsMovers(historicalEarningsMovers = []) {
  const map = new Map();
  for (const row of historicalEarningsMovers || []) {
    const t = row?.ticker ? String(row.ticker).toUpperCase() : "";
    if (!t) continue;
    const prev = map.get(t);
    if (!prev) {
      map.set(t, row);
      continue;
    }
    const prevDays = num(prev.days_ago) ?? 999;
    const curDays = num(row.days_ago) ?? 999;
    const prevQ = EP_QUALITY_RANK[prev.ep_quality_label] ?? 0;
    const curQ = EP_QUALITY_RANK[row.ep_quality_label] ?? 0;
    if (curDays < prevDays || (curDays === prevDays && curQ > prevQ)) {
      map.set(t, row);
    }
  }
  return map;
}

/**
 * Compute live close range (0-100) from live quote high/low/price, falling back to stock EOD cr_pct.
 */
function computeCloseRange(q, s, epFallbackCr = null) {
  const px = num(q?.rthPrice) ?? num(q?.price);
  const hi = num(q?.dayHigh) ?? num(q?.high);
  const lo = num(q?.dayLow) ?? num(q?.low);
  if (px != null && hi != null && lo != null && hi > lo) {
    return Math.max(0, Math.min(100, Math.round(((px - lo) / (hi - lo)) * 100)));
  }
  return num(epFallbackCr) ?? num(s?.cr_pct);
}

/**
 * Evaluate Day-0 Live Buyable Gap-Ups (BGU) & Episodic Pivots (EP).
 *
 * Rules (O'Neil / Morales-Kacher / Qullamaggie):
 *  - Liquidity & clean tape: price >= $5, avg $vol >= $20M, not buyout-pinned
 *  - Gap threshold: open gap >= max(4%, 0.75 * ADR20)
 *  - Volume surge: ZVR (or RVol) >= 1.5x
 *  - Holding gap: price >= dayLow and close range (CR) >= 50%
 *  - Classification:
 *      EP  = gap >= 8% AND (ZVR >= 2.5x OR fresh earnings/news catalyst)
 *      BGU = passes gap + volume + CR hold
 *  - Hard stop = intraday dayLow; Actionable when risk% to LOD <= max(8%, 1.25 * ADR20).
 *
 * Falls back to fresh pipeline `ep_signals` (days_ago <= 1) when live quotes aren't available
 * (e.g. weekend / after-hours before live open) so the scanner stays useful 24/7.
 */
export function evaluateDay0EpBgu({
  stockMap = {},
  quotes = new Map(),
  epSignals = [],
  historicalEarningsMovers = [],
  zvrOf = null,
  passesFilters = null,
  minDollarVol = 20e6,
  minPrice = 5,
} = {}) {
  const hemMap = indexEarningsMovers(historicalEarningsMovers);
  const epFreshMap = new Map();
  for (const sig of epSignals || []) {
    const t = sig?.ticker ? String(sig.ticker).toUpperCase() : "";
    if (!t) continue;
    const daysAgo = num(sig.days_ago);
    if (daysAgo != null && daysAgo <= 1) {
      const prev = epFreshMap.get(t);
      if (!prev || (num(sig.gap_pct) ?? 0) > (num(prev.gap_pct) ?? 0)) {
        epFreshMap.set(t, sig);
      }
    }
  }

  const out = [];
  for (const s of Object.values(stockMap || {})) {
    if (!s?.ticker) continue;
    if (passesFilters && !passesFilters(s)) continue;
    if (pinReason(s)) continue;

    const t = s.ticker;
    const q = quotes instanceof Map ? quotes.get(t) : quotes?.[t];
    const epSig = epFreshMap.get(t) || null;
    const hem = hemMap.get(t) || null;

    const px = num(q?.rthPrice) ?? num(q?.price) ?? num(s.close) ?? num(s.price);
    if (px == null || px < minPrice) continue;

    const avgVol = num(s.avg_volume_raw) ?? 0;
    const avgDv = num(s.avg_dollar_vol_raw) ?? (avgVol * px);
    if (avgDv < minDollarVol) continue;

    const adr = num(s.adr20) ?? num(s.adr_pct) ?? 4;
    const minGap = Math.max(4, +(0.75 * adr).toFixed(2));

    // Compute live open gap first; fall back to fresh pipeline ep_signals (days_ago <= 1)
    let gapPct = num(q?.gap);
    if (gapPct == null && num(q?.open) > 0 && num(q?.previousClose) > 0) {
      gapPct = +(((q.open - q.previousClose) / q.previousClose) * 100).toFixed(2);
    }
    let isLiveGap = gapPct != null;
    if (gapPct == null && epSig) {
      gapPct = num(epSig.gap_pct);
      isLiveGap = false;
    }
    if (gapPct == null || gapPct < minGap) continue;

    const computedZvr = zvrOf ? num(zvrOf(s, q)) : null;
    const zvr = computedZvr ?? (isLiveGap ? num(s.rel_volume) : (num(epSig?.vol_ratio) ?? num(s.rel_volume)));
    if (zvr == null || zvr < 1.5) continue;

    const chg = num(q?.change) ?? (isLiveGap ? num(s.change_pct) : (num(epSig?.change_pct) ?? num(s.change_pct)));
    if (chg != null && chg <= 0) continue;

    const cr = computeCloseRange(isLiveGap ? q : null, s, epSig?.close_range);
    if (cr != null && cr < 50) continue;

    const dayLow = num(q?.dayLow) ?? num(q?.low) ?? num(s.day_low);
    if (dayLow != null && px < dayLow) continue;

    const stop = dayLow != null && dayLow > 0 && dayLow < px ? +dayLow.toFixed(2) : null;
    const riskPct = stop != null ? +(((px - stop) / px) * 100).toFixed(2) : null;
    const riskAdr = riskPct != null && adr > 0 ? +(riskPct / adr).toFixed(2) : null;
    const maxActionableRisk = Math.max(8, 1.25 * adr);
    const actionable = riskPct != null ? riskPct <= maxActionableRisk : true;

    const erBadge = getEarningsBadge(s);
    const hasFreshEr =
      erBadge?.tone === "recent" ||
      (hem != null && (num(hem.days_ago) ?? 99) <= 2);
    const hasNews = Array.isArray(s._newsPipe) && s._newsPipe.length > 0;
    const hasCatalyst = hasFreshEr || hasNews || Boolean(hem?.genuine_ep);

    const kind = gapPct >= 8 && (zvr >= 2.5 || hasCatalyst) ? "EP" : "BGU";
    const status = actionable ? "ACTIONABLE" : "WAIT 30m";
    const liveVol = num(q?.volume);
    const dv = liveVol && liveVol > 0 ? liveVol * px : avgDv;

    // Composite priority score: Actionable + EP + Gap + ZVR + CR + RS + Quality
    const qBoost = EP_QUALITY_RANK[hem?.ep_quality_label] ?? 0;
    const score =
      (actionable ? 30 : 0) +
      (kind === "EP" ? 20 : 8) +
      Math.min(30, gapPct * 1.1) +
      Math.min(20, zvr * 4) +
      (cr != null ? (cr - 50) * 0.25 : 5) +
      ((num(s.rs_rank) ?? 50) * 0.15) +
      qBoost * 3 +
      (hem?.genuine_ep ? 8 : 0);

    const catalystTip = [
      hasFreshEr ? "Fresh ER catalyst" : null,
      hem?.ep_quality_label ? `EP Quality: ${hem.ep_quality_label}` : null,
      hem?.magna_score != null ? `MAGNA ${hem.magna_score}` : null,
      s.avg_er_move != null ? `Avg ER move ±${Number(s.avg_er_move).toFixed(1)}%` : null,
      s._newsPipe?.[0]?.title || s._newsPipe?.[0] || null,
    ].filter(Boolean).join(" · ");

    out.push({
      t,
      mode: "live",
      kind,
      status,
      actionable,
      isLiveGap,
      score: +score.toFixed(1),
      gapPct: +gapPct.toFixed(1),
      chg: chg != null ? +chg.toFixed(1) : null,
      zvr: +zvr.toFixed(2),
      cr,
      px,
      stop,
      riskPct,
      riskAdr,
      adr: +adr.toFixed(1),
      rs: num(s.rs_rank),
      dv,
      avgDv,
      er: num(s.earnings_days),
      erTip: s.earnings_display || "",
      epQuality: hem?.ep_quality_label || null,
      genuineEp: Boolean(hem?.genuine_ep),
      catalystTip,
    });
  }

  out.sort((a, b) => b.score - a.score || b.gapPct - a.gapPct || a.t.localeCompare(b.t));
  return out;
}

/**
 * Evaluate Days 1-30 Post-Earnings Gap (PEG) & Delayed-Entry (DE) Flag setups.
 *
 * Surfaces pipeline `peg_setups` and consolidating `ep_signals`, enriched with
 * `historical_earnings_movers` quality/MAGNA scores and live quotes.
 * Pins `DE READY` (Wiedmaier delayed-entry trigger) rows at the top.
 */
export function evaluatePegDeFlags({
  stockMap = {},
  quotes = new Map(),
  pegSetups = [],
  epSignals = [],
  historicalEarningsMovers = [],
  zvrOf = null,
  passesFilters = null,
  minDollarVol = 20e6,
  minPrice = 5,
  maxDays = 30,
  maxRetracement = 50,
  maxVolContraction = 0.75,
} = {}) {
  const hemMap = indexEarningsMovers(historicalEarningsMovers);
  const byTicker = new Map();

  // 1. Seed from peg_setups (richer pattern/retracement/vol_contraction scoring)
  for (const p of pegSetups || []) {
    const t = p?.ticker ? String(p.ticker).toUpperCase() : "";
    if (!t) continue;
    const daysSince = num(p.days_since);
    if (daysSince == null || daysSince < 1 || daysSince > maxDays) continue;

    const holdScore = num(p.gap_hold) ?? 0;
    const holdLabel = String(p.gap_hold_label || "").toUpperCase();
    const heldOk = Boolean(p.held_gap) && (holdLabel === "HELD" || holdLabel === "BASING" || holdScore >= 3);
    if (!heldOk) continue;

    const ret = num(p.retracement);
    if (ret != null && ret > maxRetracement) continue;

    const vc = num(p.vol_contraction);
    if (vc != null && vc > maxVolContraction) continue;

    const prev = byTicker.get(t);
    if (!prev || (num(p.score) ?? 0) > (prev.rawScore ?? 0)) {
      byTicker.set(t, {
        source: "peg",
        pattern: p.pattern || "PEG Base",
        rawScore: num(p.score) ?? 0,
        gapPct: num(p.gap_pct),
        gapDate: p.gap_date || null,
        daysSince,
        retracement: ret,
        volContraction: vc,
        gapHold: holdScore,
        gapHoldLabel: holdLabel || (p.held_gap ? "HELD" : ""),
        gapVolRatio: num(p.vol_ratio),
        deReady: false,
        deTrigger: null,
      });
    }
  }

  // 2. Merge / overlay ep_signals (captures DE READY triggers and fresh 1-25d EP flags)
  for (const sig of epSignals || []) {
    const t = sig?.ticker ? String(sig.ticker).toUpperCase() : "";
    if (!t) continue;
    const c = sig?.consol || {};
    const deReady = Boolean(c.de_ready);
    const daysSince = num(c.days_since) ?? num(sig.days_ago);
    if (!deReady && (daysSince == null || daysSince < 1 || daysSince > maxDays)) continue;

    const existing = byTicker.get(t);
    if (existing) {
      if (deReady) {
        existing.deReady = true;
        existing.deTrigger = num(c.de_trigger);
      }
      continue;
    }

    const holdScore = num(c.gap_hold_score) ?? 0;
    const holdLabel = String(c.gap_hold_label || "").toUpperCase();
    const gapPct = num(sig.gap_pct);
    const vc = num(c.vol_contraction);
    const pb = num(c.pullback_pct);
    const heldOk =
      deReady ||
      (Boolean(c.held_gap) &&
        (holdLabel === "HELD" || holdScore >= 3) &&
        (gapPct == null || gapPct >= 5) &&
        (pb == null || Math.abs(pb) <= 15) &&
        (vc == null || vc <= maxVolContraction));
    if (!heldOk) continue;

    byTicker.set(t, {
      source: "ep",
      pattern: deReady ? "DE Ready" : "EP Flag",
      rawScore: (deReady ? 180 : 110) + (gapPct ?? 0) * 1.5 + holdScore * 8,
      gapPct,
      gapDate: sig.date || null,
      daysSince: daysSince ?? 1,
      retracement: pb != null ? +Math.abs(pb).toFixed(1) : null,
      volContraction: vc,
      gapHold: holdScore,
      gapHoldLabel: holdLabel || (c.held_gap ? "HELD" : ""),
      gapVolRatio: num(sig.vol_ratio),
      deReady,
      deTrigger: num(c.de_trigger),
    });
  }

  const out = [];
  for (const [t, rec] of byTicker.entries()) {
    const s = stockMap?.[t];
    if (!s) continue;
    if (passesFilters && !passesFilters(s)) continue;
    if (pinReason(s)) continue;

    const q = quotes instanceof Map ? quotes.get(t) : quotes?.[t];
    const px = num(q?.rthPrice) ?? num(q?.price) ?? num(s.close) ?? num(s.price);
    if (px == null || px < minPrice) continue;

    const avgVol = num(s.avg_volume_raw) ?? 0;
    const avgDv = num(s.avg_dollar_vol_raw) ?? (avgVol * px);
    if (avgDv < minDollarVol) continue;

    const deReady = rec.deReady || Boolean(s.de_ready);
    const deTrigger = rec.deTrigger ?? num(s.de_trigger);
    const distToTriggerPct =
      deTrigger != null && deTrigger > 0 && px > 0
        ? +(((px / deTrigger) - 1) * 100).toFixed(1)
        : null;

    const chg = num(q?.change) ?? num(s.change_pct);
    const zvr = (zvrOf ? num(zvrOf(s, q)) : null) ?? (num(s.rel_volume) > 0 ? +Number(s.rel_volume).toFixed(2) : null);
    const liveVol = num(q?.volume);
    const dv = liveVol && liveVol > 0 ? liveVol * px : avgDv;
    const hem = hemMap.get(t) || null;
    const adr = num(s.adr20) ?? num(s.adr_pct);

    const stop = num(q?.dayLow) ?? num(q?.low) ?? num(s.day_low);
    const riskPct = stop != null && stop > 0 && stop < px
      ? +(((px - stop) / px) * 100).toFixed(1)
      : null;

    const qBoost = EP_QUALITY_RANK[hem?.ep_quality_label] ?? 0;
    const score =
      (deReady ? 1000 : 0) +
      rec.rawScore +
      qBoost * 8 +
      (hem?.genuine_ep ? 15 : 0) +
      ((num(s.rs_rank) ?? 50) * 0.25);

    const shortPattern = deReady
      ? "DE READY"
      : rec.pattern === "Flat Top Squeeze"
        ? "Flat Top"
        : rec.pattern;

    const catalystTip = [
      rec.gapDate ? `Gap ${rec.gapDate}` : null,
      rec.gapVolRatio != null ? `Gap Vol ${rec.gapVolRatio.toFixed(1)}×` : null,
      rec.gapHoldLabel ? `Hold: ${rec.gapHoldLabel} (${rec.gapHold}/5)` : null,
      hem?.ep_quality_label ? `EP Quality: ${hem.ep_quality_label}` : null,
      hem?.magna_score != null ? `MAGNA ${hem.magna_score}` : null,
      s._newsPipe?.[0]?.title || s._newsPipe?.[0] || null,
    ].filter(Boolean).join(" · ");

    out.push({
      t,
      mode: "peg",
      deReady,
      pattern: shortPattern,
      fullPattern: rec.pattern,
      score: +score.toFixed(1),
      gapPct: rec.gapPct != null ? +rec.gapPct.toFixed(1) : null,
      gapDate: rec.gapDate,
      daysSince: rec.daysSince,
      retracement: rec.retracement != null ? +rec.retracement.toFixed(1) : null,
      volContraction: rec.volContraction != null ? +rec.volContraction.toFixed(2) : null,
      gapHold: rec.gapHold,
      gapHoldLabel: rec.gapHoldLabel,
      deTrigger,
      distToTriggerPct,
      px,
      stop: stop != null ? +stop.toFixed(2) : null,
      riskPct,
      chg: chg != null ? +chg.toFixed(1) : null,
      zvr,
      adr: adr != null ? +adr.toFixed(1) : null,
      rs: num(s.rs_rank),
      dv,
      avgDv,
      er: num(s.earnings_days),
      erTip: s.earnings_display || "",
      epQuality: hem?.ep_quality_label || null,
      genuineEp: Boolean(hem?.genuine_ep),
      catalystTip,
    });
  }

  out.sort((a, b) =>
    (b.deReady ? 1 : 0) - (a.deReady ? 1 : 0) ||
    b.score - a.score ||
    (a.daysSince ?? 99) - (b.daysSince ?? 99) ||
    a.t.localeCompare(b.t)
  );
  return out;
}

/**
 * Collect candidate tickers to quote live when the EP / BGU scan is active:
 *  - All liquid PEG & recent EP signal tickers (for live DE trigger / flag monitoring)
 *  - All liquid tickers with recent/imminent earnings or fresh headlines (Day-0 BGU net)
 */
export function collectEpLiveCandidates({
  stockMap = {},
  pegSetups = [],
  epSignals = [],
  historicalEarningsMovers = [],
  passesFilters = null,
  minDollarVol = 20e6,
  minPrice = 5,
} = {}) {
  const set = new Set();
  const addIfLiquid = (t) => {
    const s = stockMap?.[t];
    if (!s || pinReason(s)) return;
    if (passesFilters && !passesFilters(s)) return;
    const px = num(s.close) ?? num(s.price) ?? 0;
    const adv = num(s.avg_dollar_vol_raw) ?? ((num(s.avg_volume_raw) ?? 0) * px);
    if (px >= minPrice && adv >= minDollarVol) set.add(t);
  };

  for (const p of pegSetups || []) {
    if (p?.ticker && (num(p.days_since) ?? 99) <= 30) addIfLiquid(String(p.ticker).toUpperCase());
  }
  for (const sig of epSignals || []) {
    if (sig?.ticker && ((num(sig.days_ago) ?? 99) <= 30 || sig?.consol?.de_ready)) {
      addIfLiquid(String(sig.ticker).toUpperCase());
    }
  }
  for (const h of historicalEarningsMovers || []) {
    if (h?.ticker && (num(h.days_ago) ?? 99) <= 5) addIfLiquid(String(h.ticker).toUpperCase());
  }

  // Also include liquid names reporting earnings right now (0-2d) or with fresh news
  for (const s of Object.values(stockMap || {})) {
    if (!s?.ticker || set.has(s.ticker)) continue;
    const erDays = num(s.earnings_days);
    const badge = getEarningsBadge(s);
    const hasNews = Array.isArray(s._newsPipe) && s._newsPipe.length > 0;
    if ((erDays != null && erDays >= 0 && erDays <= 2) || badge?.tone === "recent" || hasNews) {
      addIfLiquid(s.ticker);
    }
  }

  return [...set];
}
