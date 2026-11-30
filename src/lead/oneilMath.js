// Pure O'Neil (How to Make Money in Stocks) analytics engine:
// 1. C+A CAN SLIM Composite + EPS Rank + 5Y Earnings Stability Rank + 2Q Deceleration Guard
// 2. "New America" Young IPO Bases (3m–3y, exempt from 200d SMA)
// 3. "S" Tight Supply + Entrepreneurial Insiders + Underowned Institutional Sweet Spot
// 4. Top 2–3 in Leading Industry + Peer Confirmation ("No Lone Wolf") + Group "Wash-Over" Warning
// 5. Base Stage (1B/2B vs 3B/4B+), Base-on-Base, & IBD "Greatest % Rise in Volume" ($12+)
// 6. Market-Top "Defensive Rotation & Turkeys Flying" Gauge
// 7. O'Neil Sell-Rule, Climax-Top & 8-Week Hold Monitor

import { isOperatingEquity } from "./math.js";

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export const ONEIL_MODES = [
  ["canslim", "C+A Leaders", "Current & Annual EPS/Sales acceleration + ROE ≥17% + 2Q decel guard"],
  ["ipo", "New IPOs", "Young IPOs (3m–3y) forming first/second bases — exempt from 200d SMA"],
  ["supply", "S · Supply", "Tight float + entrepreneurial insiders (≥10%) + underowned inst (15–65%) + dry-up"],
  ["groups", "Top-3 Groups", "Top 2–3 leaders (EPS+RS) in top-quartile groups with peer confirmation"],
  ["bases", "1B/2B Bases", "Early-stage bases (1B/2B) & Base-on-Base coiled springs near highs"],
  ["volrise", "Vol % Rise", "IBD Greatest % Rise in Volume ($12+ breakouts & initial 52w highs on ≥+50% vol)"],
];

const DEFENSIVE_SECTORS = new Set(["Utilities", "Consumer Defensive"]);
const DEFENSIVE_INDUSTRY_RE = /\b(gold|utilities|grocery|packaged foods|household|tobacco|beverages\s*-\s*non-alcoholic|discount stores|confectioners)\b/i;
const GROWTH_SECTORS = new Set(["Technology", "Industrials", "Consumer Cyclical", "Communication Services"]);

/**
 * Normalizes ROE from yfinance decimal (0.24) or percentage (24) into percentage points.
 */
export function normalizeRoePct(roe) {
  const r = num(roe);
  if (r == null) return null;
  // yfinance returnOnEquity is stored as decimal (e.g. 0.24 = 24%, 1.4 = 140%)
  // Match ChartPanelInline convention while clamping absurd near-zero equity artifacts
  const pct = Math.abs(r) <= 5 ? r * 100 : r;
  return Math.max(-500, Math.min(500, +pct.toFixed(1)));
}

/**
 * Computes 3–5 year annual EPS CAGR (%) from stock.annual (newest-first or chronological).
 */
export function computeAnnualEpsCagr(stock) {
  const annual = Array.isArray(stock?.annual) ? stock.annual : [];
  const valid = annual
    .filter((a) => a && typeof a.year === "number" && num(a.eps) != null)
    .slice()
    .sort((a, b) => a.year - b.year);

  for (const span of [5, 4, 3]) {
    if (valid.length >= span) {
      const slice = valid.slice(-span);
      const first = slice[0].eps;
      const last = slice[slice.length - 1].eps;
      const years = slice[slice.length - 1].year - slice[0].year;
      if (first > 0 && last > 0 && years >= 2) {
        return +((Math.pow(last / first, 1 / years) - 1) * 100).toFixed(1);
      }
    }
  }
  return num(stock?.eps_past_5y);
}

/**
 * Computes raw 3–5 year EPS stability dispersion (lower = steadier growth, O'Neil Ch. 2 p. 16).
 * Returns null if fewer than 3 annual EPS points or non-positive average EPS.
 */
export function computeRawEpsStability(stock) {
  const annual = Array.isArray(stock?.annual) ? stock.annual : [];
  const valid = annual
    .filter((a) => a && typeof a.year === "number" && num(a.eps) != null)
    .slice()
    .sort((a, b) => a.year - b.year)
    .slice(-5);

  if (valid.length < 3) return null;
  const epsVals = valid.map((a) => a.eps);
  const mean = epsVals.reduce((acc, v) => acc + v, 0) / epsVals.length;
  if (mean <= 0) return null;

  // Linear trend residuals normalized by mean EPS (lower = smoother compounding line)
  const n = epsVals.length;
  const xMean = (n - 1) / 2;
  let numSum = 0;
  let denSum = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - xMean;
    numSum += dx * (epsVals[i] - mean);
    denSum += dx * dx;
  }
  const slope = denSum > 0 ? numSum / denSum : 0;
  const intercept = mean - slope * xMean;

  let sqErr = 0;
  let negCount = 0;
  for (let i = 0; i < n; i++) {
    if (epsVals[i] <= 0) negCount++;
    const pred = intercept + slope * i;
    const err = epsVals[i] - pred;
    sqErr += err * err;
  }
  const rmse = Math.sqrt(sqErr / n);
  // Penalize negative EPS years and downward trend slopes
  const slopePenalty = slope < 0 ? Math.abs(slope / mean) * 1.5 : 0;
  const lossPenalty = negCount * 0.6;
  return +(rmse / Math.max(mean, 0.25) + slopePenalty + lossPenalty).toFixed(4);
}

/**
 * Extracts C + A fundamental metrics including 2-Quarter EPS Deceleration Guard.
 */
export function computeEpsMetrics(stock) {
  const quarters = Array.isArray(stock?.quarters) ? stock.quarters : [];
  // quarters in dashboard_data.json are newest-first (Q2-26, Q1-26, Q4-25...)
  const qEpsYoy = quarters.map((q) => num(q?.eps_yoy)).filter((v) => v != null);

  const epsYoy = num(stock?.eps_yoy) ?? qEpsYoy[0] ?? null;
  const epsYoyPrev = num(stock?.eps_yoy_prev) ?? qEpsYoy[1] ?? null;
  const epsYoyPrev2 = qEpsYoy[2] ?? null;

  const salesYoy = num(stock?.sales_yoy);
  const salesYoyPrev = num(stock?.sales_yoy_prev);
  const eps5yCagr = computeAnnualEpsCagr(stock);
  const roePct = normalizeRoePct(stock?.roe);
  const rawStability = computeRawEpsStability(stock);

  const epsAccel = epsYoy != null && epsYoyPrev != null ? +(epsYoy - epsYoyPrev).toFixed(1) : null;
  const salesAccel = salesYoy != null && salesYoyPrev != null ? +(salesYoy - salesYoyPrev).toFixed(1) : null;
  const isAccelerating = epsYoy != null && epsYoyPrev != null && epsYoy > epsYoyPrev && epsYoy >= 20;

  // O'Neil Ch. 1 / Ch. 10 Rule #15: Two consecutive quarters of material EPS deceleration
  let twoQDecel = false;
  if (epsYoy != null && epsYoyPrev != null && epsYoyPrev2 != null) {
    const twoDrops = epsYoy < epsYoyPrev && epsYoyPrev < epsYoyPrev2;
    const dropFromPeak = epsYoyPrev2 > 0 ? (epsYoyPrev2 - epsYoy) / Math.max(epsYoyPrev2, 10) : 0;
    if (twoDrops && (dropFromPeak >= 0.35 || epsYoy < 20)) {
      twoQDecel = true;
    }
  } else if (epsYoy != null && epsYoyPrev != null && epsYoyPrev >= 45 && epsYoy < epsYoyPrev * 0.35 && epsYoy < 20) {
    // Sharp cliff drop when 3rd quarter isn't available
    twoQDecel = true;
  }

  return {
    epsYoy,
    epsYoyPrev,
    epsYoyPrev2,
    epsAccel,
    isAccelerating,
    twoQDecel,
    salesYoy,
    salesYoyPrev,
    salesAccel,
    eps5yCagr,
    roePct,
    rawStability,
    surpriseStreak: num(stock?.positive_surprise_streak) ?? 0,
    avgEpsSurprise4q: num(stock?.avg_eps_surprise_pct_4q),
    avgRevSurprise4q: num(stock?.avg_revenue_surprise_pct_4q),
  };
}

/**
 * Resolves a deterministic reference Date from the dataset (latest last_bar_date) or fallback now.
 */
export function resolveDatasetDate(stocks, fallbackDate = null) {
  if (fallbackDate) {
    const dt = fallbackDate instanceof Date ? fallbackDate : new Date(fallbackDate);
    if (!Number.isNaN(dt.getTime())) return dt;
  }
  let maxStr = "";
  for (const s of Array.isArray(stocks) ? stocks : []) {
    if (typeof s?.last_bar_date === "string" && s.last_bar_date > maxStr) {
      maxStr = s.last_bar_date;
    }
  }
  if (maxStr) {
    const dt = new Date(`${maxStr}T12:00:00Z`);
    if (!Number.isNaN(dt.getTime())) return dt;
  }
  return new Date();
}

/**
 * Computes IPO age and "New America" (3m–3y) eligibility.
 */
export function computeIpoAge(stock, refDate) {
  if (!stock?.ipo_date || typeof stock.ipo_date !== "string") {
    return { ipoDate: null, ageYears: null, ageMonths: null, ageLabel: null, isNewAmerica: false };
  }
  const dt = new Date(`${stock.ipo_date}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) {
    return { ipoDate: null, ageYears: null, ageMonths: null, ageLabel: null, isNewAmerica: false };
  }
  const ref = refDate instanceof Date ? refDate : new Date(refDate || Date.now());
  const diffDays = (ref.getTime() - dt.getTime()) / (1000 * 60 * 60 * 24);
  if (diffDays < 0) {
    return { ipoDate: stock.ipo_date, ageYears: 0, ageMonths: 0, ageLabel: "NEW", isNewAmerica: false };
  }
  const ageYears = +(diffDays / 365.25).toFixed(2);
  const ageMonths = Math.round(diffDays / 30.4375);
  const ageLabel = ageYears < 1 ? `${Math.max(1, ageMonths)}m` : `${ageYears.toFixed(1)}y`;
  const isNewAmerica = ageYears >= 0.2 && ageYears <= 3.0;
  return { ipoDate: stock.ipo_date, ageYears, ageMonths, ageLabel, isNewAmerica };
}

/**
 * Classifies O'Neil base stage (1B/2B early vs 3B/4B+ late), Base-on-Base,
 * upper-half handle tightness, overhead supply, and volume dry-up.
 */
export function classifyBaseStructure(stock) {
  const aboveLow = num(stock?.above_52w_low);
  const sma200Pct = num(stock?.sma200_pct);
  const ret1y = num(stock?.return_1y);
  const ret3m = num(stock?.return_3m);
  const offHigh = num(stock?.off_52w_high);
  const baseWeeks = num(stock?.base_weeks) ?? 0;
  const basePos = num(stock?.base_pos_pct);
  const pbVol = num(stock?.pullback_vol_ratio);
  const vcs = num(stock?.vcs_score);
  const tight2d = Boolean(stock?.two_day_tight);
  const consolValid = Boolean(stock?.consol_valid);

  // Stage estimation based on run from 52w low, 1Y return, and 200d SMA extension
  let stage = "1B";
  if ((aboveLow != null && aboveLow >= 200) || ((sma200Pct ?? 0) >= 65 && (ret1y ?? 0) >= 140)) {
    stage = "4B+";
  } else if ((aboveLow != null && aboveLow >= 120) || ((sma200Pct ?? 0) >= 45 && (ret1y ?? 0) >= 90)) {
    stage = "3B";
  } else if ((aboveLow != null && aboveLow >= 55) || (sma200Pct ?? 0) >= 24) {
    stage = "2B";
  }

  const isEarlyStage = stage === "1B" || stage === "2B";
  const isLateStage = stage === "3B" || stage === "4B+";
  const upperHalfBase = basePos != null && basePos >= 60;
  const overheadClear = offHigh != null && offHigh >= -10;
  const volDryUp = (pbVol != null && pbVol <= 0.78) || tight2d || (vcs != null && vcs >= 65);

  // O'Neil Ch. 15 p. 169: Base-on-Top-of-a-Base ("coiled spring" holding tight above prior breakout)
  const baseOnBase =
    (ret3m != null && ret3m >= 15) &&
    (offHigh != null && offHigh >= -12) &&
    (baseWeeks >= 3 || consolValid) &&
    (upperHalfBase || basePos == null) &&
    (volDryUp || (pbVol != null && pbVol <= 0.92));

  return {
    stage,
    isEarlyStage,
    isLateStage,
    baseWeeks,
    basePos,
    upperHalfBase,
    overheadClear,
    volDryUp,
    consolValid,
    tight2d,
    vcs,
    pbVol,
    baseOnBase,
  };
}

/**
 * Classifies O'Neil "S" (Supply & Demand) + Underowned Institutional Sweet Spot.
 */
export function classifySupplyDemand(stock) {
  const floatRaw = num(stock?.shares_float_raw);
  const insiderOwnPct = num(stock?.insider_own_pct);
  const insiderCluster = stock?.insider_cluster_buy === true;
  const instOwnPct = num(stock?.inst_own_pct);
  const instNetPct = num(stock?.inst_net_change_pct);
  const instNewHolders = num(stock?.inst_new_holders) ?? 0;
  const udv20 = num(stock?.udv20);

  const smallFloat = floatRaw != null && floatRaw > 0 && floatRaw <= 50e6;
  const tightFloat = floatRaw != null && floatRaw > 0 && floatRaw <= 120e6;
  const entrepreneurial = (insiderOwnPct != null && insiderOwnPct >= 10) || insiderCluster;

  let instBucket = "UNKNOWN";
  if (instOwnPct != null) {
    if (instOwnPct >= 85) instBucket = "OVEROWNED";
    else if (instOwnPct >= 15 && instOwnPct <= 68) instBucket = "UNDEROWNED";
    else if (instOwnPct < 15) instBucket = "LIGHT";
    else instBucket = "CORE";
  }

  const underownedAccum =
    instBucket === "UNDEROWNED" &&
    ((instNetPct != null && instNetPct > 0) || instNewHolders >= 3 || (udv20 != null && udv20 >= 1.25));

  return {
    floatRaw,
    floatFmt: stock?.shares_float || null,
    smallFloat,
    tightFloat,
    insiderOwnPct,
    insiderCluster,
    entrepreneurial,
    instOwnPct,
    instNetPct,
    instNewHolders,
    instBucket,
    underownedAccum,
    udv20,
  };
}

/**
 * Converts a map of ticker -> numeric value into 1–99 percentile ranks.
 * If invert === true, lower raw values receive lower ranks (1 = best stability, O'Neil convention).
 */
function buildPercentileRanks(entries, invert = false) {
  const sorted = entries
    .filter(([, v]) => typeof v === "number" && Number.isFinite(v))
    .slice()
    .sort((a, b) => (invert ? a[1] - b[1] : a[1] - b[1]));

  const out = new Map();
  const n = sorted.length;
  if (!n) return out;
  for (let i = 0; i < n; i++) {
    const pct = n === 1 ? 50 : i / (n - 1);
    const rank = invert
      ? Math.max(1, Math.min(99, Math.round(1 + pct * 98))) // lowest dispersion -> 1 (best)
      : Math.max(1, Math.min(99, Math.round(1 + pct * 98))); // highest EPS score -> 99 (best)
    out.set(sorted[i][0], rank);
  }
  return out;
}

/**
 * Resolves the industry / peer group key for O'Neil's Leading Industry analysis.
 */
function groupKeyFor(s) {
  if (typeof s?.industry === "string" && s.industry.trim()) return s.industry.trim();
  const t0 = Array.isArray(s?.themes) ? s.themes[0] : null;
  if (typeof t0 === "string" && t0.trim()) return t0.trim();
  if (t0 && typeof t0.subtheme === "string" && t0.subtheme.trim()) return t0.subtheme.trim();
  if (t0 && typeof t0.theme === "string" && t0.theme.trim()) return t0.theme.trim();
  return null;
}

/**
 * Builds the cross-sectional O'Neil universe index once per stocks array:
 *  - EPS Rank (1–99, higher = better)
 *  - 5Y Earnings Stability Rank (1–99, lower = steadier)
 *  - Industry Group Rank (1–99), Top-3 leaders per group, Peer Confirmation, & Wash-Over Warnings
 */
export function buildOneilUniverseIndex(stocks, refDate = null) {
  const list = Array.isArray(stocks) ? stocks : Object.values(stocks || {});
  const resolvedRef = resolveDatasetDate(list, refDate);
  const eqs = list.filter((s) => s?.ticker && isOperatingEquity(s));

  const epsCompositeEntries = [];
  const stabilityEntries = [];
  const metricsByTicker = new Map();

  for (const s of eqs) {
    const m = computeEpsMetrics(s);
    metricsByTicker.set(s.ticker, m);

    // Weighted EPS Rank raw score: 45% Current Q EPS YoY + 25% Prior Q + 30% 3-5Y CAGR (clamped to prevent outlier skew)
    const clamp = (v, lo = -100, hi = 250) => Math.max(lo, Math.min(hi, v));
    const parts = [];
    if (m.epsYoy != null) parts.push([clamp(m.epsYoy), 0.45]);
    if (m.epsYoyPrev != null) parts.push([clamp(m.epsYoyPrev), 0.25]);
    if (m.eps5yCagr != null) parts.push([clamp(m.eps5yCagr, -60, 150), 0.30]);
    if (parts.length > 0) {
      const wSum = parts.reduce((a, [, w]) => a + w, 0);
      const raw = parts.reduce((a, [v, w]) => a + v * w, 0) / wSum;
      epsCompositeEntries.push([s.ticker, raw]);
    }
    if (m.rawStability != null) {
      stabilityEntries.push([s.ticker, m.rawStability]);
    }
  }

  const computedEpsRanks = buildPercentileRanks(epsCompositeEntries, false);
  const epsRankByTicker = new Map();
  for (const s of eqs) {
    // Prefer the canonical IBD-style eps_rating from withEpsRating(stockMap) so
    // Chart Panel EPS, Scanner/Table EPS columns, and O'Neil EPS Rk match 1-to-1.
    const canonical = num(s.eps_rating);
    if (canonical != null) epsRankByTicker.set(s.ticker, Math.round(canonical));
    else if (computedEpsRanks.has(s.ticker)) epsRankByTicker.set(s.ticker, computedEpsRanks.get(s.ticker));
  }
  const stabilityRankByTicker = buildPercentileRanks(stabilityEntries, true);

  // Industry group aggregation (O'Neil Ch. 16 p. 195 & Ch. 18)
  const membersByGroup = new Map();
  for (const s of eqs) {
    const g = groupKeyFor(s);
    if (!g) continue;
    if (!membersByGroup.has(g)) membersByGroup.set(g, []);
    membersByGroup.get(g).push(s);
  }

  const groupRawEntries = [];
  const rawGroupInfo = new Map();

  for (const [group, members] of membersByGroup.entries()) {
    if (members.length < 3) continue;
    const rsVals = members.map((s) => num(s.rs_rank)).filter((v) => v != null).sort((a, b) => a - b);
    if (rsVals.length < 3) continue;
    const medianRs = rsVals[Math.floor(rsVals.length / 2)];
    const top3AvgRs = rsVals.slice(-Math.min(3, rsVals.length)).reduce((a, b) => a + b, 0) / Math.min(3, rsVals.length);
    const groupScore = medianRs * 0.65 + top3AvgRs * 0.35;
    groupRawEntries.push([group, groupScore]);

    // Rank members inside the group by O'Neil EPS Rank + RS Rank
    const ranked = members
      .map((s) => {
        const epsRank = epsRankByTicker.get(s.ticker) ?? 50;
        const rs = num(s.rs_rank) ?? 0;
        const m = metricsByTicker.get(s.ticker);
        return {
          stock: s,
          ticker: s.ticker,
          epsRank,
          rs,
          combined: epsRank + rs,
          epsYoy: m?.epsYoy ?? null,
        };
      })
      .sort((a, b) => b.combined - a.combined || b.rs - a.rs || a.ticker.localeCompare(b.ticker));

    const strongPeers = ranked.filter((r) => r.rs >= 75 && ((r.epsYoy ?? -99) >= 15 || r.epsRank >= 70));
    const peerConfirmed = strongPeers.length >= 2;

    // Wash-Over Warning (Ch. 18 p. 221-223): check if #1 or #2 leader in the group is cracking
    const top2 = ranked.slice(0, 2);
    const crackingLeaders = top2
      .filter(({ stock }) => {
        const below50 = stock.above_50ma === false || (num(stock.sma50_pct) ?? 0) < -3;
        const offHigh = num(stock.off_52w_high) ?? 0;
        const weakVol = (num(stock.udv20) ?? 1) < 0.85;
        return below50 && offHigh <= -12 && weakVol;
      })
      .map((r) => r.ticker);

    const rankInGroup = new Map();
    ranked.forEach((r, idx) => rankInGroup.set(r.ticker, idx + 1));

    rawGroupInfo.set(group, {
      group,
      memberCount: members.length,
      medianRs: +medianRs.toFixed(1),
      top3Tickers: ranked.slice(0, 3).map((r) => r.ticker),
      ranked,
      rankInGroup,
      strongPeerCount: strongPeers.length,
      peerConfirmed,
      washOverWarning: crackingLeaders.length > 0,
      crackingLeaders,
    });
  }

  const groupRankMap = buildPercentileRanks(groupRawEntries, false);
  const groupStatsByName = new Map();
  const groupByTicker = new Map();

  for (const [group, info] of rawGroupInfo.entries()) {
    const groupRank = groupRankMap.get(group) ?? 50;
    const full = { ...info, groupRank };
    groupStatsByName.set(group, full);
    for (const r of info.ranked) {
      groupByTicker.set(r.ticker, {
        group,
        groupRank,
        rankInGroup: info.rankInGroup.get(r.ticker),
        memberCount: info.memberCount,
        peerConfirmed: info.peerConfirmed,
        strongPeerCount: info.strongPeerCount,
        washOverWarning: info.washOverWarning,
        crackingLeaders: info.crackingLeaders,
      });
    }
  }

  return {
    refDate: resolvedRef,
    metricsByTicker,
    epsRankByTicker,
    stabilityRankByTicker,
    groupStatsByName,
    groupByTicker,
  };
}

const _oneilIndexCache = new WeakMap();

/**
 * WeakMap-cached universe index keyed by stockMap object reference so Chart,
 * Scanner, and Cockpit share O(1) lookups without recomputing on ticker clicks.
 */
export function getCachedOneilIndex(stockMap) {
  if (!stockMap || typeof stockMap !== "object") return null;
  let cached = _oneilIndexCache.get(stockMap);
  if (!cached) {
    cached = buildOneilUniverseIndex(Object.values(stockMap));
    _oneilIndexCache.set(stockMap, cached);
  }
  return cached;
}

const _layerRsMapCache = new WeakMap();

/**
 * WeakMap-cached lookup of ticker -> highest matching Layer RS object from rs_rotation.json layers.
 */
export function getCachedLayerRsMap(rsLayers) {
  if (!Array.isArray(rsLayers) || !rsLayers.length) return null;
  let cached = _layerRsMapCache.get(rsLayers);
  if (!cached) {
    cached = new Map();
    for (const l of rsLayers) {
      if (!l || typeof l.now !== "number") continue;
      for (const h of Array.isArray(l.holds) ? l.holds : []) {
        if (!h?.t) continue;
        const prev = cached.get(h.t);
        if (!prev || l.now > prev.now) cached.set(h.t, l);
      }
    }
    _layerRsMapCache.set(rsLayers, cached);
  }
  return cached;
}

/**
 * Resolves the unified Group Leadership & 2Q Decel context for scoreAPlusSetup()
 * from stockMap (WeakMap-cached O'Neil index), optional rsRotation layers, and tickerLayer.
 */
export function resolveGroupScoreOpts(ticker, { stockMap = null, rsLayers = null, layerObj = null } = {}) {
  if (!ticker) return {};
  const ix = getCachedOneilIndex(stockMap);
  const grp = ix?.groupByTicker?.get(ticker) || null;
  const m = ix?.metricsByTicker?.get(ticker) || null;
  const layerMap = getCachedLayerRsMap(rsLayers);
  const matchedLayer = layerMap?.get(ticker) || null;
  const layerRs = typeof matchedLayer?.now === "number"
    ? matchedLayer.now
    : (typeof layerObj?.now === "number" ? layerObj.now : null);
  return {
    layerRs,
    indRs: grp?.groupRank ?? null,
    rankInGroup: grp?.rankInGroup ?? null,
    memberCount: grp?.memberCount ?? null,
    washOverWarning: Boolean(grp?.washOverWarning),
    twoQDecel: Boolean(m?.twoQDecel),
  };
}

/**
 * Resolves live price, % change, and relative volume for a stock given optional live quotes + profiles.
 */
function liveSnapshot(stock, quotes, rvolFn) {
  const q = quotes?.get?.(stock.ticker) ?? quotes?.[stock.ticker] ?? null;
  const px = num(q?.rthPrice) ?? num(q?.price) ?? num(stock.px_live) ?? num(stock.close) ?? num(stock.price) ?? 0;
  const chg = num(q?.change) ?? (q?.previousClose && px ? +((px / q.previousClose - 1) * 100).toFixed(2) : num(stock.chg_live) ?? num(stock.change_pct));
  const zvr = typeof rvolFn === "function" ? rvolFn(stock, q) : null;
  const rvol = num(zvr) ?? num(stock.rel_volume);
  const adv = num(stock.avg_dollar_vol_raw) ?? 0;
  return { q, px, chg, rvol, adv };
}

/**
 * #1: True CAN SLIM "C + A" Leaders (with 2-Quarter Deceleration Guard)
 */
export function buildCanslimRows(stocks, { index = null, quotes = null, rvolFn = null, predicate = null, hideDecel = true, requireAccel = false, requireRoe17 = false } = {}) {
  const list = Array.isArray(stocks) ? stocks : Object.values(stocks || {});
  const ix = index || buildOneilUniverseIndex(list);
  const rows = [];
  let decelExcluded = 0;

  for (const s of list) {
    if (!s?.ticker || !isOperatingEquity(s)) continue;
    if (predicate && !predicate(s)) continue;
    const { px, chg, rvol, adv } = liveSnapshot(s, quotes, rvolFn);
    const rs = num(s.rs_rank) ?? 0;
    if (px < 10 || adv < 10e6 || rs < 80) continue;

    const m = ix.metricsByTicker.get(s.ticker) || computeEpsMetrics(s);
    if (m.epsYoy == null || m.epsYoy < 25) continue;
    // Sales confirmation >= 15% (or explosive >= 50% EPS turnaround)
    if ((m.salesYoy == null || m.salesYoy < 15) && m.epsYoy < 50) continue;

    if (m.twoQDecel) {
      decelExcluded++;
      if (hideDecel) continue;
    }
    if (requireAccel && !m.isAccelerating) continue;
    if (requireRoe17 && (m.roePct == null || m.roePct < 17)) continue;

    const epsRank = ix.epsRankByTicker.get(s.ticker) ?? 50;
    const stabRank = ix.stabilityRankByTicker.get(s.ticker) ?? null;
    const base = classifyBaseStructure(s);
    const sd = classifySupplyDemand(s);
    const grp = ix.groupByTicker.get(s.ticker) || null;

    // Composite O'Neil C+A score (0–100)
    let score = 0;
    score += Math.min(30, epsRank * 0.30);
    score += Math.min(25, rs * 0.25);
    if (m.isAccelerating) score += 10;
    if ((m.salesYoy ?? 0) >= 25) score += 8;
    else if ((m.salesYoy ?? 0) >= 15) score += 4;
    if ((m.roePct ?? 0) >= 17) score += 8;
    if ((m.eps5yCagr ?? 0) >= 20) score += 6;
    if (stabRank != null && stabRank <= 25) score += 5;
    if (base.isEarlyStage) score += 4;
    if (sd.underownedAccum || (sd.instNetPct ?? 0) >= 3) score += 4;
    if (m.twoQDecel) score -= 18;
    if (base.stage === "4B+") score -= 8;

    rows.push({
      stock: s,
      t: s.ticker,
      px,
      chg,
      rvol,
      rs,
      epsRank,
      stabRank,
      epsYoy: m.epsYoy,
      epsYoyPrev: m.epsYoyPrev,
      epsAccel: m.epsAccel,
      isAccelerating: m.isAccelerating,
      twoQDecel: m.twoQDecel,
      salesYoy: m.salesYoy,
      eps5yCagr: m.eps5yCagr,
      roePct: m.roePct,
      surpriseStreak: m.surpriseStreak,
      stage: base.stage,
      baseOnBase: base.baseOnBase,
      instNetPct: sd.instNetPct,
      groupRank: grp?.groupRank ?? null,
      rankInGroup: grp?.rankInGroup ?? null,
      washOverWarning: grp?.washOverWarning ?? false,
      score: Math.max(0, Math.min(100, Math.round(score))),
    });
  }

  rows.sort((a, b) => b.score - a.score || b.epsRank - a.epsRank || b.rs - a.rs || a.t.localeCompare(b.t));
  return { rows, decelExcluded };
}

/**
 * #2: "New America" Young IPO Bases (3m–3y, exempt from 200d SMA & 1Y RS hurdles)
 */
export function buildNewIpoRows(stocks, { index = null, quotes = null, rvolFn = null, predicate = null, maxYears = 3.0 } = {}) {
  const list = Array.isArray(stocks) ? stocks : Object.values(stocks || {});
  const ix = index || buildOneilUniverseIndex(list);
  const rows = [];

  for (const s of list) {
    if (!s?.ticker || !isOperatingEquity(s)) continue;
    if (predicate && !predicate(s)) continue;
    const ipo = computeIpoAge(s, ix.refDate);
    if (ipo.ageYears == null || ipo.ageYears < 0.15 || ipo.ageYears > maxYears) continue;

    const { px, chg, rvol, adv } = liveSnapshot(s, quotes, rvolFn);
    if (px < 8 || adv < 5e6) continue;

    const rs = num(s.rs_rank) ?? 0;
    const offHigh = num(s.off_52w_high);
    const m = ix.metricsByTicker.get(s.ticker) || computeEpsMetrics(s);
    const base = classifyBaseStructure(s);

    // Exempt from 200d SMA: require constructive proximity to high OR RS >= 70 OR strong revenue/EPS growth
    const nearHigh = offHigh != null && offHigh >= -25;
    const hasGrowth = (m.salesYoy ?? -99) >= 20 || (m.epsYoy ?? -99) >= 25;
    if (!nearHigh && rs < 70) continue;
    if (rs < 60 && !hasGrowth) continue;

    let score = 0;
    score += Math.min(35, rs * 0.35);
    if (offHigh != null && offHigh >= -10) score += 20;
    else if (offHigh != null && offHigh >= -18) score += 12;
    if ((m.salesYoy ?? 0) >= 30) score += 14;
    else if ((m.salesYoy ?? 0) >= 15) score += 8;
    if ((m.epsYoy ?? 0) >= 25) score += 12;
    if (base.baseWeeks >= 3 || base.consolValid) score += 10;
    if (base.volDryUp) score += 6;
    if (s.rs_line_new_high) score += 6;
    if (m.twoQDecel) score -= 12;

    rows.push({
      stock: s,
      t: s.ticker,
      px,
      chg,
      rvol,
      rs,
      ipoDate: ipo.ipoDate,
      ageYears: ipo.ageYears,
      ageLabel: ipo.ageLabel,
      offHigh,
      baseWeeks: base.baseWeeks,
      stage: base.stage,
      baseOnBase: base.baseOnBase,
      volDryUp: base.volDryUp,
      epsYoy: m.epsYoy,
      salesYoy: m.salesYoy,
      epsRank: ix.epsRankByTicker.get(s.ticker) ?? null,
      instOwnPct: num(s.inst_own_pct),
      instNetPct: num(s.inst_net_change_pct),
      score: Math.max(0, Math.min(100, Math.round(score))),
    });
  }

  rows.sort((a, b) => b.score - a.score || b.rs - a.rs || a.t.localeCompare(b.t));
  return { rows };
}

/**
 * #3: "S" = Tight Supply + Entrepreneurial Insiders + Underowned Institutional Sweet Spot
 */
export function buildSupplyDemandRows(stocks, { quotes = null, rvolFn = null, predicate = null, excludeOverowned = true } = {}) {
  const list = Array.isArray(stocks) ? stocks : Object.values(stocks || {});
  const rows = [];

  for (const s of list) {
    if (!s?.ticker || !isOperatingEquity(s)) continue;
    if (predicate && !predicate(s)) continue;
    const { px, chg, rvol, adv } = liveSnapshot(s, quotes, rvolFn);
    const rs = num(s.rs_rank) ?? 0;
    if (px < 10 || adv < 10e6 || rs < 75) continue;

    const sd = classifySupplyDemand(s);
    const base = classifyBaseStructure(s);
    if (excludeOverowned && sd.instBucket === "OVEROWNED") continue;

    const hits = [];
    if (sd.underownedAccum) hits.push("UNDEROWNED+");
    else if (sd.instBucket === "UNDEROWNED") hits.push("UNDEROWNED");
    if (sd.insiderCluster) hits.push("INSIDER BUY");
    else if (sd.entrepreneurial) hits.push("INSIDER ≥10%");
    if (sd.smallFloat) hits.push("SMALL FLOAT");
    else if (sd.tightFloat) hits.push("TIGHT FLOAT");
    if (base.volDryUp) hits.push("VOL DRY-UP");

    // Require at least 2 supply/demand edges (or Underowned + Accumulation)
    if (hits.length < 2 && !sd.underownedAccum) continue;

    let score = Math.min(30, rs * 0.30);
    if (sd.underownedAccum) score += 24;
    else if (sd.instBucket === "UNDEROWNED") score += 12;
    if (sd.insiderCluster) score += 18;
    else if (sd.entrepreneurial) score += 12;
    if (sd.smallFloat) score += 12;
    else if (sd.tightFloat) score += 7;
    if (base.volDryUp) score += 10;
    if ((sd.udv20 ?? 0) >= 1.4) score += 8;
    if ((sd.instNetPct ?? 0) >= 5) score += 8;

    rows.push({
      stock: s,
      t: s.ticker,
      px,
      chg,
      rvol,
      rs,
      floatRaw: sd.floatRaw,
      floatFmt: sd.floatFmt,
      insiderOwnPct: sd.insiderOwnPct,
      insiderCluster: sd.insiderCluster,
      instOwnPct: sd.instOwnPct,
      instBucket: sd.instBucket,
      instNetPct: sd.instNetPct,
      instNewHolders: sd.instNewHolders,
      pbVol: base.pbVol,
      udv20: sd.udv20,
      volDryUp: base.volDryUp,
      hits,
      score: Math.max(0, Math.min(100, Math.round(score))),
    });
  }

  rows.sort((a, b) => b.score - a.score || b.rs - a.rs || a.t.localeCompare(b.t));
  return { rows };
}

/**
 * #4: Top 2–3 in Leading Industry (Top Quartile) + Peer Confirmation + Wash-Over Warning
 */
export function buildGroupLeadersRows(stocks, { index = null, quotes = null, rvolFn = null, predicate = null, minGroupRank = 75, topN = 3 } = {}) {
  const list = Array.isArray(stocks) ? stocks : Object.values(stocks || {});
  const ix = index || buildOneilUniverseIndex(list);
  const rows = [];
  let washOverGroups = 0;

  for (const grp of ix.groupStatsByName.values()) {
    if (grp.groupRank < minGroupRank) continue;
    if (!grp.peerConfirmed) continue; // No lone wolves!
    if (grp.washOverWarning) washOverGroups++;

    const leaders = grp.ranked.slice(0, topN);
    for (let i = 0; i < leaders.length; i++) {
      const { stock: s, epsRank, rs, combined } = leaders[i];
      if (predicate && !predicate(s)) continue;
      const { px, chg, rvol, adv } = liveSnapshot(s, quotes, rvolFn);
      if (px < 10 || adv < 10e6 || rs < 75) continue;

      const m = ix.metricsByTicker.get(s.ticker) || computeEpsMetrics(s);
      const base = classifyBaseStructure(s);

      rows.push({
        stock: s,
        t: s.ticker,
        px,
        chg,
        rvol,
        rs,
        epsRank,
        combined,
        epsYoy: m.epsYoy,
        salesYoy: m.salesYoy,
        twoQDecel: m.twoQDecel,
        group: grp.group,
        groupRank: grp.groupRank,
        rankInGroup: i + 1,
        memberCount: grp.memberCount,
        strongPeerCount: grp.strongPeerCount,
        washOverWarning: grp.washOverWarning,
        crackingLeaders: grp.crackingLeaders,
        stage: base.stage,
        score: Math.round(grp.groupRank * 0.35 + (combined / 2) * 0.65),
      });
    }
  }

  rows.sort((a, b) => b.groupRank - a.groupRank || a.rankInGroup - b.rankInGroup || b.combined - a.combined);
  return { rows, washOverGroups };
}

/**
 * #5A: Early-Stage Proper Bases (1B/2B) & Base-on-Top-of-a-Base Coiled Springs
 */
export function buildBaseQualityRows(stocks, { index = null, quotes = null, rvolFn = null, predicate = null, baseOnBaseOnly = false } = {}) {
  const list = Array.isArray(stocks) ? stocks : Object.values(stocks || {});
  const ix = index || buildOneilUniverseIndex(list);
  const rows = [];

  for (const s of list) {
    if (!s?.ticker || !isOperatingEquity(s)) continue;
    if (predicate && !predicate(s)) continue;
    const { px, chg, rvol, adv } = liveSnapshot(s, quotes, rvolFn);
    const rs = num(s.rs_rank) ?? 0;
    const offHigh = num(s.off_52w_high);
    if (px < 10 || adv < 10e6 || rs < 80) continue;
    if (offHigh == null || offHigh < -15) continue;

    const base = classifyBaseStructure(s);
    if (!base.isEarlyStage) continue;
    const hasBase = base.baseOnBase || base.baseWeeks >= 4 || base.consolValid;
    if (!hasBase) continue;
    if (baseOnBaseOnly && !base.baseOnBase) continue;

    const m = ix.metricsByTicker.get(s.ticker) || computeEpsMetrics(s);
    const epsRank = ix.epsRankByTicker.get(s.ticker) ?? null;

    let score = Math.min(30, rs * 0.30);
    if (base.baseOnBase) score += 24;
    if (base.stage === "1B") score += 12;
    else score += 6;
    if (base.upperHalfBase) score += 10;
    if (base.overheadClear) score += 8;
    if (base.volDryUp) score += 10;
    if (s.rs_line_new_high) score += 8;
    if (epsRank != null && epsRank >= 75) score += 6;
    if (m.twoQDecel) score -= 12;

    rows.push({
      stock: s,
      t: s.ticker,
      px,
      chg,
      rvol,
      rs,
      epsRank,
      offHigh,
      stage: base.stage,
      baseWeeks: base.baseWeeks,
      basePos: base.basePos,
      baseOnBase: base.baseOnBase,
      upperHalfBase: base.upperHalfBase,
      overheadClear: base.overheadClear,
      volDryUp: base.volDryUp,
      pbVol: base.pbVol,
      vcs: base.vcs,
      gapToRes: num(s.gap_to_res_pct),
      score: Math.max(0, Math.min(100, Math.round(score))),
    });
  }

  rows.sort((a, b) => b.score - a.score || Number(b.baseOnBase) - Number(a.baseOnBase) || b.rs - a.rs);
  return { rows };
}

/**
 * #5B: IBD "Greatest % Rise in Volume" ($12+ Operating Equities) + Initial 52w High on >= +50% Vol
 */
export function buildVolRiseRows(stocks, { index = null, quotes = null, rvolFn = null, predicate = null, newHighOnly = false } = {}) {
  const list = Array.isArray(stocks) ? stocks : Object.values(stocks || {});
  const ix = index || buildOneilUniverseIndex(list);
  const rows = [];

  for (const s of list) {
    if (!s?.ticker || !isOperatingEquity(s)) continue;
    if (predicate && !predicate(s)) continue;
    const { px, chg, rvol, adv } = liveSnapshot(s, quotes, rvolFn);
    const rs = num(s.rs_rank) ?? 0;
    if (px < 12 || adv < 10e6 || rs < 70) continue;
    if (rvol == null || rvol < 1.5) continue;
    if (chg == null || chg < 1.0) continue;

    const volPctRise = Math.round((rvol - 1) * 100);
    const offHigh = num(s.off_52w_high);
    const isNew52wBreakout = Boolean(s.nh20) && (offHigh != null && offHigh >= -2.5);
    if (newHighOnly && !isNew52wBreakout) continue;

    const base = classifyBaseStructure(s);
    const epsRank = ix.epsRankByTicker.get(s.ticker) ?? null;

    let score = Math.min(40, volPctRise * 0.22);
    score += Math.min(25, rs * 0.25);
    if (isNew52wBreakout) score += 20;
    if (base.isEarlyStage) score += 8;
    if (s.rs_line_new_high) score += 7;
    if (epsRank != null && epsRank >= 75) score += 6;

    rows.push({
      stock: s,
      t: s.ticker,
      px,
      chg,
      rvol,
      volPctRise,
      rs,
      epsRank,
      offHigh,
      isNew52wBreakout,
      stage: base.stage,
      udv20: num(s.udv20),
      score: Math.max(0, Math.min(100, Math.round(score))),
    });
  }

  rows.sort((a, b) => b.volPctRise - a.volPctRise || Number(b.isNew52wBreakout) - Number(a.isNew52wBreakout) || b.rs - a.rs);
  return { rows };
}

/**
 * Safeguard #1: O'Neil Market-Top "Defensive Rotation & Turkeys Flying" Gauge (Ch. 7, Ch. 17–18)
 */
export function computeMarketTopGauge(stocks, quotes = null, rvolFn = null) {
  const list = (Array.isArray(stocks) ? stocks : Object.values(stocks || {})).filter(
    (s) => s?.ticker && isOperatingEquity(s)
  );
  if (list.length < 50) {
    return null;
  }

  const defRs = [];
  const groRs = [];
  let defNearHigh = 0;
  let defCount = 0;

  let volGainersTotal = 0;
  let turkeyGainers = 0;
  let leadersTotal = 0;
  let leaderChurn = 0;
  const topTurkeys = [];
  const churningLeaders = [];

  for (const s of list) {
    const rs = num(s.rs_rank);
    const offHigh = num(s.off_52w_high);
    const { px, chg, rvol, adv } = liveSnapshot(s, quotes, rvolFn);
    if (adv < 5e6) continue;

    const isDef = DEFENSIVE_SECTORS.has(s.sector) || DEFENSIVE_INDUSTRY_RE.test(s.industry || "");
    const isGro = !isDef && GROWTH_SECTORS.has(s.sector);

    if (isDef && rs != null) {
      defRs.push(rs);
      defCount++;
      if (offHigh != null && offHigh >= -5) defNearHigh++;
    } else if (isGro && rs != null) {
      groRs.push(rs);
    }

    // "Turkeys Flying": high-volume daily gainers dominated by low-RS (<60) or sub-$15 laggards
    if (chg != null && chg >= 2.5 && rvol != null && rvol >= 1.4) {
      volGainersTotal++;
      if ((rs != null && rs < 60) || px < 15) {
        turkeyGainers++;
        if (topTurkeys.length < 5) topTurkeys.push(s.ticker);
      }
    }

    // Leader Stalling / Churning: RS 90+ leaders on heavy volume (>=1.3x) that stall or reverse
    if (rs != null && rs >= 90 && px >= 12) {
      leadersTotal++;
      const cr = num(s.cr_pct);
      const stalled = rvol != null && rvol >= 1.3 && ((chg != null && chg <= 0.3) || (cr != null && cr <= 35));
      if (stalled) {
        leaderChurn++;
        if (churningLeaders.length < 5) churningLeaders.push(s.ticker);
      }
    }
  }

  const median = (arr) => {
    if (!arr.length) return null;
    const sorted = arr.slice().sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };

  const defensiveMedianRs = median(defRs);
  const growthMedianRs = median(groRs);
  const defensiveSpread =
    defensiveMedianRs != null && growthMedianRs != null
      ? +(defensiveMedianRs - growthMedianRs).toFixed(1)
      : null;
  const defensiveNearHighPct = defCount > 0 ? Math.round((defNearHigh / defCount) * 100) : 0;
  const turkeySharePct = volGainersTotal >= 5 ? Math.round((turkeyGainers / volGainersTotal) * 100) : 0;
  const leaderChurnPct = leadersTotal >= 10 ? Math.round((leaderChurn / leadersTotal) * 100) : 0;

  const signals = [];
  let riskScore = 0;

  if (defensiveSpread != null && defensiveSpread >= 6) {
    riskScore += 35;
    signals.push(`Defensives leading Growth (+${defensiveSpread} RS spread)`);
  } else if (defensiveMedianRs != null && defensiveMedianRs >= 55) {
    riskScore += 20;
    signals.push(`Defensives in top half (med RS ${defensiveMedianRs})`);
  }

  if (defensiveNearHighPct >= 30) {
    riskScore += 15;
    signals.push(`${defensiveNearHighPct}% defensive names within 5% of 52wH`);
  }

  if (volGainersTotal >= 8 && turkeySharePct >= 55) {
    riskScore += 30;
    signals.push(`Turkeys flying: ${turkeySharePct}% of vol gainers are low-RS/<$15`);
  } else if (volGainersTotal >= 8 && turkeySharePct >= 42) {
    riskScore += 15;
    signals.push(`Laggard volume creep: ${turkeySharePct}% low-RS/<$15 gainers`);
  }

  if (leadersTotal >= 15 && leaderChurnPct >= 22) {
    riskScore += 25;
    signals.push(`Leader churn: ${leaderChurn}/${leadersTotal} RS 90+ stalling on heavy vol`);
  } else if (leadersTotal >= 15 && leaderChurnPct >= 14) {
    riskScore += 12;
    signals.push(`${leaderChurn} RS 90+ leaders stalling on heavy vol`);
  }

  const status = riskScore >= 55 ? "WARNING" : riskScore >= 25 ? "CAUTION" : "HEALTHY";

  return {
    status,
    riskScore: Math.min(100, riskScore),
    defensiveMedianRs,
    growthMedianRs,
    defensiveSpread,
    defensiveNearHighPct,
    volGainersTotal,
    turkeyGainers,
    turkeySharePct,
    leadersTotal,
    leaderChurn,
    leaderChurnPct,
    topTurkeys,
    churningLeaders,
    signals,
  };
}

/**
 * Safeguard #2: O'Neil Sell-Rule, Climax-Top & 8-Week Hold Monitor (Ch. 9–10)
 */
export function evaluateOneilSellSignals(stock, quote = null, index = null) {
  if (!stock || typeof stock !== "object") return { flags: [], severity: "ok", hold8w: false };

  const m = index?.metricsByTicker?.get(stock.ticker) || computeEpsMetrics(stock);
  const base = classifyBaseStructure(stock);
  const px = num(quote?.rthPrice) ?? num(quote?.price) ?? num(stock.px_live) ?? num(stock.close) ?? num(stock.price);
  const chg = num(quote?.change) ?? num(stock.chg_live) ?? num(stock.change_pct);
  const rvol = num(stock.rel_volume);
  const rs = num(stock.rs_rank);
  const sma200Pct = num(stock.sma200_pct);
  const sma50Pct = num(stock.sma50_pct);
  const dist50Atr = num(stock.dist_50sma_atrx);
  const ret1w = num(stock.return_1w);
  const ret1m = num(stock.return_1m);
  const udv20 = num(stock.udv20);
  const offHigh = num(stock.off_52w_high);

  const flags = [];

  // 1. Climax Top (Ch. 10): Parabolic >70% above 200d SMA with exhaustion surge
  if (
    (sma200Pct != null && sma200Pct >= 70) &&
    ((chg != null && chg >= 5 && (rvol ?? 0) >= 1.8) || (ret1w ?? 0) >= 22 || (dist50Atr ?? 0) >= 6)
  ) {
    flags.push({
      code: "CLIMAX TOP",
      tone: "red",
      priority: 100,
      tip: `Climax-top zone: +${sma200Pct.toFixed(0)}% above 200d SMA with parabolic surge — O'Neil rule: consider selling into strength`,
    });
  }

  // 2. Break below 10-week (50d) MA on heavy volume (Ch. 10)
  const below50 = stock.above_50ma === false || (sma50Pct != null && sma50Pct < -1.5);
  const heavySellVol = (udv20 != null && udv20 <= 0.78) || (chg != null && chg <= -2 && (rvol ?? 0) >= 1.4);
  if (below50 && heavySellVol) {
    flags.push({
      code: "BELOW 10W VOL",
      tone: "red",
      priority: 90,
      tip: `Below 50d/10w MA (${sma50Pct != null ? `${sma50Pct.toFixed(1)}%` : ""}) with institutional distribution (UDV ${udv20 != null ? `${udv20.toFixed(2)}×` : "weak"})`,
    });
  }

  // 3. Hard -8% drawdown warning off recent highs on heavy volume
  if (offHigh != null && offHigh <= -8 && offHigh >= -18 && chg != null && chg <= -3 && (rvol ?? 0) >= 1.5) {
    flags.push({
      code: "-8% RULE",
      tone: "red",
      priority: 85,
      tip: `Down ${offHigh.toFixed(1)}% off 52w high with heavy selling today (${chg.toFixed(1)}% on ${rvol.toFixed(1)}× vol) — enforce O'Neil 7–8% max loss rule`,
    });
  }

  // 4. RS Rank broke below 70 (Ch. 5 & Ch. 10)
  if (rs != null && rs < 70) {
    flags.push({
      code: `RS ${rs} <70`,
      tone: "amber",
      priority: 70,
      tip: `Relative Strength dropped to ${rs} (<70) — stock is no longer a market leader`,
    });
  }

  // 5. 2-Quarter EPS Deceleration Warning (Ch. 1 & Ch. 10 Rule #15)
  if (m.twoQDecel) {
    flags.push({
      code: "2Q DECEL",
      tone: "amber",
      priority: 65,
      tip: `EPS YoY decelerated two straight quarters (${m.epsYoyPrev2 != null ? `${m.epsYoyPrev2}% → ` : ""}${m.epsYoyPrev}% → ${m.epsYoy}%)`,
    });
  }

  // 6. Late-Stage 4B+ Caution (Ch. 10 Rule #30)
  if (base.stage === "4B+" && !flags.some((f) => f.code === "CLIMAX TOP")) {
    flags.push({
      code: "LATE 4B+",
      tone: "amber",
      priority: 50,
      tip: `Late-stage 4B+ structure (+${stock.above_52w_low ?? "?"}% off 52w low) — high breakout failure risk`,
    });
  }

  // 7. 8-Week Hold Rule (Ch. 9 — positive hold signal: +20% surge within 1–3 weeks from early base)
  const hold8w =
    base.isEarlyStage &&
    !below50 &&
    (rs ?? 0) >= 85 &&
    ((ret1m != null && ret1m >= 20 && ret1m <= 65) || (ret1w != null && ret1w >= 18)) &&
    !flags.some((f) => f.tone === "red");

  if (hold8w) {
    flags.push({
      code: "8WK HOLD",
      tone: "green",
      priority: 60,
      tip: `Fast +20% power move from ${base.stage} base (${ret1m != null ? `+${ret1m.toFixed(0)}% 1M` : `+${ret1w.toFixed(0)}% 1W`}) — O'Neil 8-Week Hold Rule: sit tight, don't sell early`,
    });
  }

  flags.sort((a, b) => b.priority - a.priority);
  const severity = flags.some((f) => f.tone === "red")
    ? "danger"
    : flags.some((f) => f.tone === "amber")
      ? "warn"
      : hold8w
        ? "hold"
        : "ok";

  return { flags, severity, hold8w, stage: base.stage, px };
}

/**
 * Compact single-stock O'Neil summary for ChartPanelInline readout.
 */
export function extractOneilProfile(stock, index = null, quote = null) {
  if (!stock || !stock.ticker) return null;
  const m = index?.metricsByTicker?.get(stock.ticker) || computeEpsMetrics(stock);
  const epsRank = index?.epsRankByTicker?.get(stock.ticker) ?? null;
  const stabRank = index?.stabilityRankByTicker?.get(stock.ticker) ?? null;
  const grp = index?.groupByTicker?.get(stock.ticker) || null;
  const base = classifyBaseStructure(stock);
  const sd = classifySupplyDemand(stock);
  const ipo = computeIpoAge(stock, index?.refDate);
  const sell = evaluateOneilSellSignals(stock, quote, index);

  return {
    epsRank,
    stabRank,
    epsYoy: m.epsYoy,
    epsAccel: m.epsAccel,
    isAccelerating: m.isAccelerating,
    twoQDecel: m.twoQDecel,
    roePct: m.roePct,
    stage: base.stage,
    isEarlyStage: base.isEarlyStage,
    baseOnBase: base.baseOnBase,
    volDryUp: base.volDryUp,
    ipoAgeLabel: ipo.isNewAmerica ? ipo.ageLabel : null,
    isNewAmerica: ipo.isNewAmerica,
    insiderOwnPct: sd.insiderOwnPct,
    instBucket: sd.instBucket,
    group: grp?.group || null,
    groupRank: grp?.groupRank ?? null,
    rankInGroup: grp?.rankInGroup ?? null,
    memberCount: grp?.memberCount ?? null,
    washOverWarning: grp?.washOverWarning ?? false,
    sellFlags: sell.flags,
    severity: sell.severity,
    hold8w: sell.hold8w,
  };
}
