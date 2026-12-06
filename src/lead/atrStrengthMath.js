// Pure Volatility-Normalized Leadership & Group Alpha engine (zero React / DOM deps).
// Inspired by Tobi (@PersistentEdge): "ATR% above 1/3/6/12 month low" — normalizes
// strength by each stock's own volatility (Wilder ATR14) and ranks every member
// within its theme/chain layer to separate true Group Alphas from Weak peers.

import { isHealthcareItem, isOperatingEquity, isStaleBar, pinReason, rsLeads } from "./math.js";

export const ATR_LOOKBACKS = [
  ["1m", "1M", 21],
  ["3m", "3M", 63],
  ["6m", "6M", 126],
  ["12m", "12M", 252],
];

export const ATR_LOOKBACK_MAP = Object.fromEntries(
  ATR_LOOKBACKS.map(([id, label, bars]) => [id, { id, label, bars }])
);

export const ATR_SCAN_MODES = [
  ["bluedot", "🔵 RS × Leaders", "Focus list: RS 🔵 Group Alphas (#1–#3, RS ≥ 90, ≤2 ATR↓Hi) inside strong groups with ≥60% >50d & ≥2 🔵 peers"],
  ["alphas", "👑 Group Leaders", "Top #1–#2 volatility-normalized Group Alphas (RS ≥ 85, ≤2.5 ATR↓Hi) inside Leading/Emerging layers"],
  ["power", "🚀 Tight Power", "Institutional trend perfection: Group Alpha, RS ≥ 90, ≥60% >50d group breadth, ≤1.0 ATR below high"],
  ["weak", "↓ Weak", "Worst laggard (#last, ≤-3 ATR vs med) inside Leading/Emerging layers (avoid / contrast)"],
];

/**
 * Unified RS Blue Dot (RS 🔵) detector.
 * Captures RS line hitting a 52-week high today (or within 5 sessions) or RS leading price
 * while basing off highs. Returns { active, fresh, isBeforePrice, daysAgo, tip }.
 */
export function getBlueDotInfo(s) {
  if (!s) return { active: false, fresh: false, isBeforePrice: false, daysAgo: null, tip: null };
  const leadTip = rsLeads(s);
  const rsNhFlag = s.rs_line_new_high === 1 || s.rs_line_new_high === true;
  const ago = typeof s.rsl_hi_ago === "number" && Number.isFinite(s.rsl_hi_ago) ? s.rsl_hi_ago : null;
  const fresh = Boolean(leadTip) || rsNhFlag || ago === 0;
  const active = fresh || (ago != null && ago >= 0 && ago <= 5);
  if (!active) return { active: false, fresh: false, isBeforePrice: false, daysAgo: ago, tip: null };

  const off = s.off_52w_high ?? s.pct_from_high ?? null;
  const isBeforePrice = Boolean(leadTip) || (off != null && off <= -2);
  const rsStr = s.rs_rank != null ? ` · RS ${s.rs_rank}` : "";
  const offStr = off != null ? ` (${off.toFixed(1)}% off 52wH)` : "";
  const tip = leadTip
    || (fresh
      ? `RS 🔵 52-week RS line high today${offStr}${rsStr}`
      : `RS 🔵 52-week RS line high ${ago}d ago${offStr}${rsStr}`);

  return {
    active: true,
    fresh,
    isBeforePrice,
    daysAgo: ago ?? (fresh ? 0 : null),
    tip,
  };
}

const round2 = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const round1 = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

/**
 * Exact Wilder ATR(period) from chronological daily OHLC bars.
 * Returns { atr, atrPct, close } or null if insufficient bars.
 */
export function computeWilderAtr(bars, period = 14) {
  if (!Array.isArray(bars) || bars.length < 2) return null;
  const n = bars.length;
  const trs = [];
  for (let i = 1; i < n; i++) {
    const cur = bars[i];
    const prev = bars[i - 1];
    const h = Number(cur?.high);
    const l = Number(cur?.low);
    const pc = Number(prev?.close);
    if (!Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(pc) || h < l) continue;
    const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    if (Number.isFinite(tr) && tr >= 0) trs.push(tr);
  }
  if (!trs.length) return null;

  const p = Math.min(period, trs.length);
  let atr = 0;
  for (let i = 0; i < p; i++) atr += trs[i];
  atr /= p;
  for (let i = p; i < trs.length; i++) {
    atr = (atr * (p - 1) + trs[i]) / p;
  }

  const lastClose = Number(bars[n - 1]?.close);
  if (!Number.isFinite(lastClose) || lastClose <= 0 || atr <= 0) return null;
  return {
    atr: round2(atr),
    atrPct: round2((atr / lastClose) * 100),
    close: lastClose,
  };
}

/**
 * Compute exact multi-horizon (1M / 3M / 6M / 12M) ATR-above-low, ATR-below-high,
 * range position, and 1M-vs-3M ATR acceleration directly from daily OHLC bars.
 */
export function computeAtrFromBars(bars, { livePrice = null, period = 14 } = {}) {
  if (!Array.isArray(bars) || bars.length < 5) return null;
  const atrInfo = computeWilderAtr(bars, period);
  if (!atrInfo || !(atrInfo.atr > 0)) return null;

  const px = typeof livePrice === "number" && Number.isFinite(livePrice) && livePrice > 0
    ? livePrice
    : atrInfo.close;
  // Scale ATR proportionally if live price diverged meaningfully from last close,
  // preserving true volatility % while staying anchored to Wilder ATR(14).
  const atrDollar = atrInfo.atr;
  const atrPct = (atrDollar / px) * 100;

  const horizons = {};
  for (const [id, , winBars] of ATR_LOOKBACKS) {
    const slice = bars.slice(-Math.min(winBars, bars.length));
    let low = Infinity;
    let high = -Infinity;
    for (const b of slice) {
      const lo = Number(b?.low ?? b?.close);
      const hi = Number(b?.high ?? b?.close);
      if (Number.isFinite(lo) && lo > 0 && lo < low) low = lo;
      if (Number.isFinite(hi) && hi > high) high = hi;
    }
    if (px < low) low = px;
    if (px > high) high = px;
    if (!Number.isFinite(low) || !Number.isFinite(high) || low <= 0) {
      horizons[id] = null;
      continue;
    }
    const atrAboveLow = Math.max(0, (px - low) / atrDollar);
    const atrBelowHigh = Math.max(0, (high - px) / atrDollar);
    const span = high - low;
    const rangePct = span > 0 ? Math.max(0, Math.min(100, ((px - low) / span) * 100)) : 50;
    const pctAboveLow = ((px / low) - 1) * 100;
    const pctBelowHigh = high > 0 ? ((px / high) - 1) * 100 : 0;

    horizons[id] = {
      atrAboveLow: round2(atrAboveLow),
      atrBelowHigh: round2(atrBelowHigh),
      low: round2(low),
      high: round2(high),
      rangePct: Math.round(rangePct),
      pctAboveLow: round1(pctAboveLow),
      pctBelowHigh: round1(pctBelowHigh),
      barsUsed: slice.length,
      isProxy: false,
    };
  }

  // Velocity: 1M ATR-above-low share of 3M ATR-above-low (measures recent thrust)
  const h1 = horizons["1m"]?.atrAboveLow;
  const h3 = horizons["3m"]?.atrAboveLow;
  const velocity1mVs3m = h1 != null && h3 != null && h3 > 0 ? round2(h1 / h3) : null;

  return {
    price: round2(px),
    atr: atrInfo.atr,
    atrPct: round2(atrPct),
    horizons,
    velocity1mVs3m,
    source: "ohlc",
  };
}

/**
 * Instant zero-API-call ATR-above-low computation from dashboard_data.json stock fields
 * (+ optional live quote). Uses exact pre-baked lo_1m/lo_3m/lo_6m/lo52_lvl + atr14_pct
 * when exported by stock-pipeline; otherwise computes exact 12M from lo52_lvl + adr20
 * and transparent volatility-normalized return proxies for 1M/3M/6M until OHLC loads.
 */
export function computeAtrFromStock(s, q = null) {
  if (!s || typeof s !== "object") return null;
  const px = q?.rthPrice ?? q?.price ?? s.price ?? s.close ?? null;
  if (!(typeof px === "number" && Number.isFinite(px) && px > 0)) return null;

  const atrPct =
    (typeof s.atr14_pct === "number" && Number.isFinite(s.atr14_pct) && s.atr14_pct > 0 ? s.atr14_pct : null) ??
    (typeof s.adr20 === "number" && Number.isFinite(s.adr20) && s.adr20 > 0 ? s.adr20 : null) ??
    (typeof s.adr_pct === "number" && Number.isFinite(s.adr_pct) && s.adr_pct > 0 ? s.adr_pct : null);
  if (!atrPct) return null;

  const atrDollar = px * (atrPct / 100);
  if (!(atrDollar > 0)) return null;

  const hi52 = Math.max(s.hi52_lvl || 0, q?.yearHigh || 0) ||
    (s.off_52w_high != null && s.off_52w_high > -99 ? px / (1 + s.off_52w_high / 100) : null);
  const lo52 = (s.lo52_lvl > 0 ? s.lo52_lvl : null) ??
    (q?.yearLow > 0 ? q.yearLow : null) ??
    (s.above_52w_low != null && s.above_52w_low > -99 ? px / (1 + s.above_52w_low / 100) : null);

  const buildExactHorizon = (lo, hi) => {
    if (!(typeof lo === "number" && Number.isFinite(lo) && lo > 0)) return null;
    const effLo = Math.min(lo, px);
    const effHi = typeof hi === "number" && Number.isFinite(hi) && hi > 0 ? Math.max(hi, px) : null;
    const atrAboveLow = Math.max(0, (px - effLo) / atrDollar);
    const atrBelowHigh = effHi != null ? Math.max(0, (effHi - px) / atrDollar) : null;
    const span = effHi != null ? effHi - effLo : 0;
    const rangePct = span > 0 ? Math.max(0, Math.min(100, ((px - effLo) / span) * 100)) : null;
    return {
      atrAboveLow: round2(atrAboveLow),
      atrBelowHigh: atrBelowHigh != null ? round2(atrBelowHigh) : null,
      low: round2(effLo),
      high: effHi != null ? round2(effHi) : null,
      rangePct: rangePct != null ? Math.round(rangePct) : null,
      pctAboveLow: round1(((px / effLo) - 1) * 100),
      pctBelowHigh: effHi != null ? round1(((px / effHi) - 1) * 100) : null,
      barsUsed: null,
      isProxy: false,
    };
  };

  // Fallback return-normalized proxy when stock-pipeline hasn't exported lo_1m/3m/6m yet
  const buildReturnProxy = (retPct) => {
    if (typeof retPct !== "number" || !Number.isFinite(retPct)) return null;
    const basePx = retPct > -95 ? px / (1 + retPct / 100) : null;
    if (!basePx || basePx <= 0) return null;
    const impliedLo = Math.min(basePx, px);
    const atrAboveLow = Math.max(0, (px - impliedLo) / atrDollar);
    const atrBelowHigh = hi52 ? Math.max(0, (Math.max(hi52, px) - px) / atrDollar) : null;
    return {
      atrAboveLow: round2(atrAboveLow),
      atrBelowHigh: atrBelowHigh != null ? round2(atrBelowHigh) : null,
      low: round2(impliedLo),
      high: hi52 ? round2(Math.max(hi52, px)) : null,
      rangePct: null,
      pctAboveLow: round1(((px / impliedLo) - 1) * 100),
      pctBelowHigh: hi52 ? round1(((px / Math.max(hi52, px)) - 1) * 100) : null,
      barsUsed: null,
      isProxy: true,
    };
  };

  const h12 = buildExactHorizon(lo52, hi52);
  const h6 = buildExactHorizon(s.lo_6m, s.hi_6m ?? hi52) || buildReturnProxy(s.return_6m);
  const h3 = buildExactHorizon(s.lo_3m, s.hi_3m ?? hi52) || buildReturnProxy(s.return_3m);
  const h1 = buildExactHorizon(s.lo_1m, s.hi_1m ?? hi52) || buildReturnProxy(s.return_1m);

  return {
    price: round2(px),
    atr: round2(atrDollar),
    atrPct: round2(atrPct),
    horizons: { "1m": h1, "3m": h3, "6m": h6, "12m": h12 },
    velocity1mVs3m:
      h1?.atrAboveLow != null && h3?.atrAboveLow != null && h3.atrAboveLow > 0
        ? round2(h1.atrAboveLow / h3.atrAboveLow)
        : null,
    source: s.lo_3m != null ? "pipeline" : "stock",
  };
}

function medianOf(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Compute ATR-above-low strength for every member of a group/layer, rank them
 * highest -> lowest, and classify each member as ALPHA | STRONG | INLINE | WEAK
 * relative to the group median & dispersion.
 */
export function rankGroupAtrStrength(
  tickers = [],
  { stockMap = {}, quotes = null, ohlcMap = null, lookback = "3m" } = {}
) {
  const lb = ATR_LOOKBACK_MAP[lookback] ? lookback : "3m";
  const unique = [...new Set((tickers || []).filter(Boolean))];

  const rawRows = [];
  for (const t of unique) {
    const s = stockMap?.[t] || null;
    const q = quotes instanceof Map ? quotes.get(t) : (quotes?.[t] || null);
    const bars = ohlcMap instanceof Map ? ohlcMap.get(t) : (ohlcMap?.[t] || null);
    const livePrice = q?.rthPrice ?? q?.price ?? null;

    const fromBars = Array.isArray(bars) && bars.length >= 10
      ? computeAtrFromBars(bars, { livePrice })
      : null;
    const fromStock = computeAtrFromStock(s, q);
    const metrics = fromBars || fromStock;
    if (!metrics) continue;

    const h = metrics.horizons[lb] || metrics.horizons["12m"] || null;
    if (!h || h.atrAboveLow == null) continue;

    const px = metrics.price;
    const chg = q?.change ?? s?.change_pct ?? null;
    const isPinned = Boolean(s && pinReason(s)) || (metrics.atrPct != null && metrics.atrPct < 1.2);
    const bd = getBlueDotInfo(s);
    const above50d = s?.sma50_pct != null ? s.sma50_pct > 0 : Boolean(s?.above_50ma);

    rawRows.push({
      t,
      ticker: t,
      company: s?.company || "",
      px,
      chg,
      atr: metrics.atr,
      atrPct: metrics.atrPct,
      atrAboveLow: h.atrAboveLow,
      atrBelowHigh: h.atrBelowHigh,
      low: h.low,
      high: h.high,
      rangePct: h.rangePct,
      pctAboveLow: h.pctAboveLow,
      pctBelowHigh: h.pctBelowHigh,
      isProxy: Boolean(h.isProxy),
      isPinned,
      blueDot: bd.active,
      blueDotFresh: bd.fresh,
      blueDotDaysAgo: bd.daysAgo,
      blueDotTip: bd.tip,
      above50d,
      source: metrics.source,
      horizons: metrics.horizons,
      velocity1mVs3m: metrics.velocity1mVs3m,
      rs: s?.rs_rank ?? null,
      eps: s?.eps_rating ?? null,
      adr: s?.adr20 ?? s?.adr_pct ?? metrics.atrPct,
      s50: s?.sma50_pct ?? null,
      off52: s?.off_52w_high ?? null,
      dv: s?.avg_dollar_vol_raw ?? null,
      bars: Array.isArray(bars) ? bars : null,
      stock: s,
    });
  }

  rawRows.sort((a, b) =>
    Number(a.isPinned) - Number(b.isPinned) ||
    b.atrAboveLow - a.atrAboveLow ||
    (a.atrBelowHigh ?? 999) - (b.atrBelowHigh ?? 999) ||
    (b.rs ?? 0) - (a.rs ?? 0) ||
    a.t.localeCompare(b.t)
  );

  // Exclude buyout-pinned / ultra-low-ADR names from group median, spread, and leadership ranks
  // so an M&A arb ticker can never steal #1 ALPHA or distort peer telemetry.
  const eligible = rawRows.filter((r) => !r.isPinned);
  const nElig = eligible.length;
  const n = rawRows.length;
  const baseRows = nElig > 0 ? eligible : rawRows;
  const vals = baseRows.map((r) => r.atrAboveLow);
  const med = medianOf(vals);
  const topVal = vals.length > 0 ? vals[0] : null;
  const botVal = vals.length > 0 ? vals[vals.length - 1] : null;
  const spread = topVal != null && botVal != null ? round2(topVal - botVal) : null;
  const pctAbove3Atr = vals.length > 0 ? Math.round((vals.filter((v) => v >= 3).length / vals.length) * 100) : 0;
  const pctAbove50d = baseRows.length > 0 ? Math.round((baseRows.filter((r) => r.above50d).length / baseRows.length) * 100) : 0;
  const blueDotCount = baseRows.filter((r) => r.blueDot).length;
  const blueDotPct = baseRows.length > 0 ? Math.round((blueDotCount / baseRows.length) * 100) : 0;
  const broadParticipation = pctAbove50d >= 55 || (pctAbove50d >= 50 && pctAbove3Atr >= 60);

  // Assign rank, percentile, delta vs median, and ALPHA / STRONG / INLINE / WEAK role.
  let eligIdx = 0;
  const rows = rawRows.map((r) => {
    const isPinned = r.isPinned;
    const deltaVsMed = med != null ? round2(r.atrAboveLow - med) : null;

    if (isPinned) {
      return {
        ...r,
        groupRank: null,
        groupSize: nElig || n,
        rankPct: null,
        groupMedian: med != null ? round2(med) : null,
        deltaVsMed: null,
        groupPctAbove50d: pctAbove50d,
        groupPctAbove3Atr: pctAbove3Atr,
        groupBlueDotCount: blueDotCount,
        groupBlueDotPct: blueDotPct,
        groupBroadParticipation: broadParticipation,
        role: "INLINE",
      };
    }

    const idx = eligIdx++;
    const groupRank = idx + 1;
    const rankPct = nElig > 1 ? Math.round(((nElig - 1 - idx) / (nElig - 1)) * 100) : 100;

    let role = "INLINE";
    const nearHighOk = r.atrBelowHigh == null || r.atrBelowHigh <= 2.75;
    if (
      nElig >= 2 &&
      (groupRank === 1 || rankPct >= 75) &&
      r.atrAboveLow >= 2.5 &&
      (med == null || r.atrAboveLow >= med * 1.1 || groupRank === 1) &&
      (nearHighOk || groupRank === 1)
    ) {
      role = "ALPHA";
    } else if (
      nElig >= 3 &&
      (rankPct <= 25 || groupRank === nElig) &&
      ((deltaVsMed != null && deltaVsMed <= -1.0) || r.atrAboveLow < 2.0)
    ) {
      role = "WEAK";
    } else if (med != null && r.atrAboveLow >= med && r.atrAboveLow >= 2.0) {
      role = "STRONG";
    }

    return {
      ...r,
      groupRank,
      groupSize: nElig,
      rankPct,
      groupMedian: med != null ? round2(med) : null,
      deltaVsMed,
      groupPctAbove50d: pctAbove50d,
      groupPctAbove3Atr: pctAbove3Atr,
      groupBlueDotCount: blueDotCount,
      groupBlueDotPct: blueDotPct,
      groupBroadParticipation: broadParticipation,
      role,
    };
  });

  const eligibleRows = rows.filter((r) => !r.isPinned);

  return {
    lookback: lb,
    rows,
    summary: {
      count: n,
      eligibleCount: nElig,
      median: med != null ? round2(med) : null,
      top: eligibleRows[0] || rows[0] || null,
      bottom: eligibleRows.length > 1 ? eligibleRows[eligibleRows.length - 1] : n > 1 ? rows[n - 1] : null,
      spread,
      pctAbove3Atr,
      pctAbove50d,
      blueDotCount,
      blueDotPct,
      broadParticipation,
      alphaCount: rows.filter((r) => r.role === "ALPHA").length,
      weakCount: rows.filter((r) => r.role === "WEAK").length,
      ohlcHydratedCount: rows.filter((r) => r.source === "ohlc").length,
    },
  };
}

/**
 * Universe-wide ATR Alpha Scanner: ranks every liquid operating equity within its
 * own chain layer AND globally, producing Group Alphas, Tight Power Leaders, and
 * Weak Peers across the full ThemePulse universe.
 */
export function buildAtrAlphaUniverse({
  stockMap = {},
  layers = [],
  tickerLayer = {},
  quotes = null,
  ohlcMap = null,
  lookback = "12m",
  opts = {},
} = {}) {
  const {
    minDollarVol = 20e6,
    minPrice = 5,
    minAdr = 1.5,
    noHealth = false,
  } = opts;
  const lb = ATR_LOOKBACK_MAP[lookback] ? lookback : "12m";

  let latestBarDate = null;
  for (const s of Object.values(stockMap || {})) {
    const d = s?.last_bar_date;
    if (typeof d === "string" && (!latestBarDate || d > latestBarDate)) latestBarDate = d;
  }

  // Group qualifying tickers by their primary chain layer so every stock gets
  // an exact within-group rank, median, and ALPHA/WEAK classification.
  const byLayerKey = new Map();
  const layerMetaByKey = new Map();
  for (const l of layers || []) {
    if (!l) continue;
    const key = l.key || `${l.themeId}|${l.name}`;
    layerMetaByKey.set(key, l);
  }

  const eligibleTickers = [];
  for (const [ticker, s] of Object.entries(stockMap || {})) {
    if (!isOperatingEquity(s)) continue;
    if (latestBarDate && isStaleBar(s, latestBarDate)) continue;
    if (pinReason(s)) continue;
    const q = quotes instanceof Map ? quotes.get(ticker) : (quotes?.[ticker] || null);
    const px = q?.rthPrice ?? q?.price ?? s.price ?? s.close ?? 0;
    if (px < minPrice) continue;
    if ((s.avg_dollar_vol_raw ?? 0) < minDollarVol) continue;
    const effAdr = s.atr14_pct ?? s.adr20 ?? s.adr_pct ?? 0;
    if (minAdr > 0 && effAdr < minAdr) continue;
    const L = tickerLayer?.[ticker] || null;
    if (noHealth && isHealthcareItem({ theme: L?.theme, themeId: L?.themeId, layer: L?.name, sector: s.sector, industry: s.industry })) {
      continue;
    }
    eligibleTickers.push(ticker);
    const key = L ? (L.key || `${L.themeId}|${L.name}`) : `ind|${s.industry || "Other"}`;
    let bucket = byLayerKey.get(key);
    if (!bucket) {
      bucket = [];
      byLayerKey.set(key, bucket);
    }
    bucket.push(ticker);
  }

  const all = [];
  for (const [layerKey, tks] of byLayerKey.entries()) {
    const L = layerMetaByKey.get(layerKey) || null;
    const ranked = rankGroupAtrStrength(tks, { stockMap, quotes, ohlcMap, lookback: lb });
    const layerSt = L?.st || null;
    const layerRank = L?.now != null ? Math.round(L.now) : null;
    const strongGroup = layerSt === "lead" || layerSt === "emerg" || (layerRank != null && layerRank >= 70);
    for (const r of ranked.rows) {
      const doubleTailwind = Boolean(
        r.blueDot &&
        (r.rs ?? 0) >= 90 &&
        strongGroup &&
        r.groupPctAbove50d >= 60 &&
        r.groupBlueDotCount >= 2 &&
        r.groupSize >= 3 &&
        r.role === "ALPHA" &&
        r.groupRank <= 3 &&
        (r.atrBelowHigh == null || r.atrBelowHigh <= 2.0) &&
        (r.s50 == null || r.s50 >= -2)
      );
      all.push({
        ...r,
        theme: L?.theme || r.stock?.sector || "—",
        layer: L?.name || r.stock?.industry || "—",
        layerKey,
        layerSt,
        layerRank,
        groupSpread: ranked.summary.spread,
        pctAbove3Atr: ranked.summary.pctAbove3Atr,
        pctAbove50d: ranked.summary.pctAbove50d,
        doubleTailwind,
      });
    }
  }

  all.sort((a, b) =>
    b.atrAboveLow - a.atrAboveLow ||
    (a.atrBelowHigh ?? 999) - (b.atrBelowHigh ?? 999) ||
    (b.rs ?? 0) - (a.rs ?? 0) ||
    a.t.localeCompare(b.t)
  );

  // 1. Group Leaders: tight #1/#2 Group Alphas (RS >= 85, <= 2.5 ATR below high) in Leading/Emerging layers
  const alphas = all
    .filter((r) =>
      r.role === "ALPHA" &&
      r.groupRank <= 2 &&
      (r.layerSt === "lead" || r.layerSt === "emerg") &&
      (r.rs ?? 0) >= 85 &&
      (r.atrBelowHigh == null || r.atrBelowHigh <= 2.5) &&
      (r.s50 == null || r.s50 >= -2)
    )
    .sort((a, b) =>
      (b.deltaVsMed ?? 0) - (a.deltaVsMed ?? 0) ||
      b.atrAboveLow - a.atrAboveLow ||
      (b.rs ?? 0) - (a.rs ?? 0)
    );

  // 2. RS 🔵 × Leaders (Focus List): RS Blue Dot Group Alphas (#1-#3, RS >= 90, tight to highs)
  //    inside strong groups with broad participation (>=60% >50d SMA & >=2 RS Blue Dot peers)
  const bluedot = all
    .filter((r) => r.doubleTailwind)
    .sort((a, b) =>
      Number(b.blueDotFresh) - Number(a.blueDotFresh) ||
      (b.rs ?? 0) - (a.rs ?? 0) ||
      b.atrAboveLow - a.atrAboveLow
    );

  // 3. Tight Power Leaders: Group Alpha, RS >= 90, >=60% >50d breadth, pinned within <= 1.0 ATR of high
  const minPowerAtr = lb === "1m" ? 2.5 : lb === "3m" ? 4.5 : lb === "6m" ? 5.5 : 6.0;
  const power = all
    .filter((r) =>
      r.role === "ALPHA" &&
      r.atrAboveLow >= minPowerAtr &&
      r.atrBelowHigh != null &&
      r.atrBelowHigh <= 1.0 &&
      (r.rs ?? 0) >= 90 &&
      r.groupPctAbove50d >= 60
    )
    .sort((a, b) =>
      b.atrAboveLow - a.atrAboveLow ||
      (a.atrBelowHigh ?? 99) - (b.atrBelowHigh ?? 99)
    );

  // 4. Weak Peers: worst laggard (#last, <= -3 ATR vs median) inside Leading/Emerging layers
  const weak = all
    .filter((r) =>
      r.role === "WEAK" &&
      r.groupRank === r.groupSize &&
      r.groupSize >= 5 &&
      (r.layerSt === "lead" || r.layerSt === "emerg") &&
      (r.deltaVsMed ?? 0) <= -3.0
    )
    .sort((a, b) =>
      (a.deltaVsMed ?? 0) - (b.deltaVsMed ?? 0) ||
      a.atrAboveLow - b.atrAboveLow
    );

  return {
    lookback: lb,
    all,
    alphas,
    bluedot,
    power,
    weak,
    counts: {
      alphas: alphas.length,
      bluedot: bluedot.length,
      power: power.length,
      weak: weak.length,
      all: all.length,
    },
  };
}
