// api/market-quality.js — Market Quality Terminal scoring engine
// Computes Volatility, Trend, Breadth, Momentum, Macro scores → total 0-100
// Data: FMP live quotes + market_monitor.json + breadth.json + universe_health.json + rs_rotation.json

import { requireAuth } from "./auth.js";
import { applyCors } from "./_lib/cors.js";
import { fetchYahooWithCrumb, createLruCache, _resetYahooCrumbCache } from "./_lib/yahoo.js";

export const config = { maxDuration: 30 };

export const USER_STATE_KEY = "tp_user_state";

// ── FOMC 2026–2027 official schedule (+ Jan 2028 opening meeting) ──
export const FOMC_DATES = [
  // 2026
  "2026-01-28","2026-01-29","2026-03-18","2026-03-19",
  "2026-05-06","2026-05-07","2026-06-17","2026-06-18",
  "2026-07-29","2026-07-30","2026-09-16","2026-09-17",
  "2026-10-28","2026-10-29","2026-12-09","2026-12-10",
  // 2027 (Federal Reserve revised schedule, incl. Jan 2028 first meeting)
  "2027-01-26","2027-01-27","2027-03-16","2027-03-17",
  "2027-04-27","2027-04-28","2027-06-08","2027-06-09",
  "2027-07-27","2027-07-28","2027-09-14","2027-09-15",
  "2027-10-26","2027-10-27","2027-11-16","2027-11-17",
  "2028-01-25","2028-01-26",
];

const SECTOR_ETFS = ["XLK","XLF","XLE","XLV","XLI","XLY","XLP","XLU","XLB","XLRE","XLC"];
const SECTOR_NAMES = {
  XLK:"Technology",XLF:"Financials",XLE:"Energy",XLV:"Health Care",
  XLI:"Industrials",XLY:"Cons Disc",XLP:"Cons Staples",XLU:"Utilities",
  XLB:"Materials",XLRE:"Real Estate",XLC:"Communication"
};

const INDEX_TICKERS = ["SPY","QQQ","DIA","IWM"];

function clamp(v, lo = 0, hi = 100) { return Math.max(lo, Math.min(hi, v)); }
function pct(v, lo, hi) { return clamp(((v - lo) / (hi - lo)) * 100); }

// ── Fetch FMP batch quotes ──
async function fetchQuotes(tickers, apiKey) {
  const url = `https://financialmodelingprep.com/stable/batch-quote?symbols=${tickers.join(",")}&apikey=${apiKey}`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return {};
    const data = await r.json();
    const map = {};
    (Array.isArray(data) ? data : []).forEach(q => { if (q.symbol) map[q.symbol] = q; });
    return map;
  } catch { return {}; }
}

// ── Yahoo Finance v7 live CME futures & DXY (24/5, shared crumb helper) ──
async function fetchYahooLiveQuotes(symbols) {
  try {
    const fields = "symbol,regularMarketPrice,regularMarketChange,regularMarketChangePercent,preMarketPrice,preMarketChangePercent,postMarketPrice,postMarketChangePercent";
    const r = await fetchYahooWithCrumb(
      ({ crumb, host }) =>
        `https://${host}/v7/finance/quote?symbols=${encodeURIComponent(symbols.join(","))}&crumb=${encodeURIComponent(crumb)}&fields=${fields}`,
      { timeoutMs: 7000 }
    );
    if (!r.ok) return {};
    const d = await r.json();
    const out = {};
    for (const q of d?.quoteResponse?.result || []) {
      if (q?.symbol) out[q.symbol] = q;
    }
    return out;
  } catch {
    return {};
  }
}

function isRthNowEt() {
  const et = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
  const day = et.getDay();
  if (day === 0 || day === 6) return false;
  const mins = et.getHours() * 60 + et.getMinutes();
  return mins >= 570 && mins < 960;
}

async function fetchFmpAftermarket(symbols, apiKey) {
  try {
    const url = `https://financialmodelingprep.com/stable/batch-aftermarket-trade?symbols=${symbols.join(",")}&apikey=${apiKey}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return {};
    const data = await r.json();
    const out = {};
    for (const q of Array.isArray(data) ? data : []) {
      if (q?.symbol && q.price > 0) out[q.symbol] = q;
    }
    return out;
  } catch {
    return {};
  }
}

// ── Fetch lightweight JSON from own origin (30s bounded LRU cache) ──
const STATIC_JSON_CACHE_TTL_MS = 30_000;
const _jsonCache = createLruCache(64);
const CBOE_CACHE_TTL_MS = 5 * 60_000;
const _cboeCache = createLruCache(8);
const CBOE_SENTIMENT_SYMBOLS = ["SPY", "QQQ", "IWM"];
const CBOE_OCC_RE = /^([A-Z]+)(\d{6})([CP])(\d{8})$/;

export function _resetMarketQualityCache() {
  _jsonCache.clear();
  _cboeCache.clear();
  _resetYahooCrumbCache();
}

function medianOf(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Pure aggregator for Cboe delayed option chain snapshots (SPY, QQQ, IWM).
 * Computes real exchange Put/Call volume ratio and 25-delta (or ~5% OTM) IV skew in vol points.
 */
export function computeCboeOptionsSentiment(chainList = []) {
  let totalPutVol = 0;
  let totalCallVol = 0;
  const skews = [];
  const symbols = [];

  for (const item of chainList || []) {
    const d = item?.data ?? item;
    if (!d || !Array.isArray(d.options) || d.options.length === 0) continue;
    const spot = finiteNum(d.current_price) ?? finiteNum(d.close);
    let symPutVol = 0;
    let symCallVol = 0;
    const putIvs = [];
    const callIvs = [];

    for (const o of d.options) {
      const m = typeof o?.option === "string" ? o.option.match(CBOE_OCC_RE) : null;
      if (!m) continue;
      const isCall = m[3] === "C";
      const strike = Number(m[4]) / 1000;
      const vol = finiteNum(o.volume) ?? 0;
      if (vol > 0) {
        if (isCall) symCallVol += vol;
        else symPutVol += vol;
      }
      const iv = finiteNum(o.iv);
      if (iv != null && iv > 0.01 && iv < 5) {
        const delta = finiteNum(o.delta);
        const near25d = delta != null
          ? (isCall ? delta >= 0.18 && delta <= 0.32 : delta <= -0.18 && delta >= -0.32)
          : (spot > 0 && (isCall
            ? strike >= spot * 1.03 && strike <= spot * 1.07
            : strike <= spot * 0.97 && strike >= spot * 0.93));
        if (near25d) {
          if (isCall) callIvs.push(iv);
          else putIvs.push(iv);
        }
      }
    }

    if (symPutVol > 0 || symCallVol > 0) {
      totalPutVol += symPutVol;
      totalCallVol += symCallVol;
      if (item?.symbol) symbols.push(item.symbol);
    }
    const pMed = medianOf(putIvs);
    const cMed = medianOf(callIvs);
    if (pMed != null && cMed != null) {
      skews.push((pMed - cMed) * 100);
    }
  }

  if (totalCallVol <= 0 || totalPutVol <= 0) return null;
  const pcVolRatio = Math.round((totalPutVol / totalCallVol) * 100) / 100;
  const ivSkew = skews.length ? Math.round((skews.reduce((a, b) => a + b, 0) / skews.length) * 10) / 10 : null;
  return {
    pcVolRatio,
    ivSkew,
    totalPutVol,
    totalCallVol,
    symbols,
    source: "cboe",
  };
}

async function fetchCboeMarketSentiment() {
  const hit = _cboeCache.get("index_sentiment");
  if (hit !== undefined) return hit;
  try {
    const settled = await Promise.allSettled(
      CBOE_SENTIMENT_SYMBOLS.map(async (sym) => {
        const url = `https://cdn.cboe.com/api/global/delayed_quotes/options/${encodeURIComponent(sym)}.json`;
        const r = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; ThemePulse/1.0)",
            Accept: "application/json",
            Referer: "https://www.cboe.com/",
          },
          signal: AbortSignal.timeout(4000),
        });
        if (!r.ok) return null;
        const json = await r.json();
        return json?.data ? { symbol: sym, data: json.data } : null;
      })
    );
    const chains = settled
      .filter((s) => s.status === "fulfilled" && s.value)
      .map((s) => s.value);
    const sentiment = computeCboeOptionsSentiment(chains);
    _cboeCache.set("index_sentiment", sentiment, sentiment ? CBOE_CACHE_TTL_MS : 60_000);
    return sentiment;
  } catch {
    return null;
  }
}

async function fetchJson(origin, path) {
  const key = `${origin}${path}`;
  const hit = _jsonCache.get(key);
  if (hit !== undefined) {
    return hit;
  }
  try {
    const r = await fetch(key, { headers: { "User-Agent": "ThemePulse-Internal" }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const data = await r.json();
    _jsonCache.set(key, data, STATIC_JSON_CACHE_TTL_MS);
    return data;
  } catch { return null; }
}

function finiteNum(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

// ── Extract real numeric metrics from market_monitor.json ──
// Reads monitor.current first, falling back to monitor.history[history.length - 1]
// when ratio_5d / ratio_10d / t2108 is 0 or null. Never calls parseFloat() on
// monitor.gauges.* schema descriptor objects.
export function extractMonitorMetrics(monitor) {
  const cur = monitor?.current && typeof monitor.current === "object" ? monitor.current : {};
  const history = Array.isArray(monitor?.history) ? monitor.history : [];
  const lastHist = history.length > 0 && history[history.length - 1] && typeof history[history.length - 1] === "object"
    ? history[history.length - 1]
    : {};

  const pick = (key, fallback = null, treatZeroAsMissing = false) => {
    const cVal = finiteNum(cur[key]);
    if (cVal !== null && (!treatZeroAsMissing || cVal > 0)) return cVal;
    const hVal = finiteNum(lastHist[key]);
    if (hVal !== null && (!treatZeroAsMissing || hVal > 0)) return hVal;
    // Only tolerate flat primitive monitor.gauges[key]; skip descriptor objects
    const gRaw = monitor?.gauges?.[key];
    if (typeof gRaw === "number" || typeof gRaw === "string") {
      const gVal = finiteNum(gRaw);
      if (gVal !== null && (!treatZeroAsMissing || gVal > 0)) return gVal;
    }
    return fallback;
  };

  return {
    date: cur.date || lastHist.date || monitor?.date || null,
    up_4pct: pick("up_4pct", 0, false),
    down_4pct: pick("down_4pct", 0, false),
    t2108: pick("t2108", null, true),
    ratio_5d: pick("ratio_5d", null, true),
    ratio_10d: pick("ratio_10d", null, true),
    up_25q: pick("up_25q", 0, false),
    down_25q: pick("down_25q", 0, false),
    up_25m: pick("up_25m", 0, false),
    down_25m: pick("down_25m", 0, false),
    total_stocks: pick("total_stocks", finiteNum(monitor?.total_stocks) ?? 0, true),
  };
}

// ── Scoring functions ──

export function scoreVolatility(vix, cboeSentiment = null) {
  if (!vix) return { score: 50, details: {} };
  const level = vix.price || 20;
  const change = vix.changePercentage || 0;

  // VIX level score: lower = better for swing trading
  let levelScore;
  if (level < 13) levelScore = 100;
  else if (level < 16) levelScore = 85;
  else if (level < 20) levelScore = 70;
  else if (level < 25) levelScore = 45;
  else if (level < 30) levelScore = 20;
  else levelScore = 5;

  // VIX trend: falling = good
  let trendLabel, trendAdj;
  if (change < -3) { trendLabel = "Falling"; trendAdj = 10; }
  else if (change < -0.5) { trendLabel = "Easing"; trendAdj = 5; }
  else if (change < 1) { trendLabel = "Stable"; trendAdj = 0; }
  else if (change < 5) { trendLabel = "Rising"; trendAdj = -10; }
  else { trendLabel = "Spiking"; trendAdj = -20; }

  // VIX 1Y percentile (approximate from level)
  let percentile;
  if (level < 12) percentile = 5;
  else if (level < 14) percentile = 15;
  else if (level < 16) percentile = 25;
  else if (level < 18) percentile = 40;
  else if (level < 20) percentile = 50;
  else if (level < 23) percentile = 65;
  else if (level < 27) percentile = 80;
  else if (level < 35) percentile = 90;
  else percentile = 97;

  // Real Cboe index ETF Put/Call volume ratio (falls back to VIX-regime estimate if Cboe unavailable)
  const hasCboePc = cboeSentiment?.pcVolRatio != null && cboeSentiment.pcVolRatio > 0;
  let putCall, putCallLabel, putCallSource;
  if (hasCboePc) {
    putCall = cboeSentiment.pcVolRatio;
    putCallSource = "cboe";
    if (putCall < 0.85) putCallLabel = "Bullish (Cboe)";
    else if (putCall < 1.10) putCallLabel = "Normal (Cboe)";
    else if (putCall < 1.35) putCallLabel = "Hedging (Cboe)";
    else putCallLabel = "Heavy puts (Cboe)";
  } else {
    putCallSource = "vix_fallback";
    if (level < 16) { putCall = 0.75; putCallLabel = "Normal"; }
    else if (level < 22) { putCall = 0.88; putCallLabel = "Moderate"; }
    else if (level < 28) { putCall = 0.95; putCallLabel = "Fear elevated"; }
    else { putCall = 1.15; putCallLabel = "Extreme fear"; }
  }

  const score = clamp(levelScore + trendAdj);
  const details = {
    vix_level: { value: level.toFixed(2), label: level < 16 ? "Low" : level < 22 ? "Normal" : level < 28 ? "High" : "Extreme" },
    vix_trend: { value: `${change >= 0 ? "+" : ""}${change.toFixed(1)}%`, label: trendLabel },
    vix_1y_pct: { value: `${percentile}th`, label: percentile < 25 ? "Low" : percentile < 50 ? "Normal" : percentile < 75 ? "Elevated" : "High" },
    put_call: { value: putCall.toFixed(2), label: putCallLabel, source: putCallSource },
  };
  if (cboeSentiment?.ivSkew != null && Number.isFinite(cboeSentiment.ivSkew)) {
    const sk = cboeSentiment.ivSkew;
    details.iv_skew = {
      value: `${sk >= 0 ? "+" : ""}${sk.toFixed(1)}pt`,
      label: sk >= 6 ? "Steep put bid" : sk >= 3 ? "Normal skew" : "Flat / call bid",
      source: "cboe",
    };
  }

  return { score, details };
}

function scoreTrend(quotes, monitor) {
  const spy = quotes.SPY || {};
  const qqq = quotes.QQQ || {};
  const indices = monitor?.indices || {};
  const spyMa = indices.SPY || {};
  const qqqMa = indices.QQQ || {};

  let score = 0;
  const details = {};

  // SPX vs 20d
  const above20 = spyMa.above_ema21 ?? (spy.price > (spyMa.ema21 || 0));
  details.spx_vs_20d = { value: above20 ? "Above" : "Below", label: above20 ? "Healthy" : "Weak" };
  if (above20) score += 20;

  // SPX vs 50d
  const above50 = spyMa.above_sma50 ?? true;
  details.spx_vs_50d = { value: above50 ? "Above" : "Below", label: above50 ? "Healthy" : "Weak" };
  if (above50) score += 25;

  // SPX vs 200d
  const above200 = spyMa.above_sma200 ?? true;
  details.spx_vs_200d = { value: above200 ? "Above" : "Intact", label: above200 ? "Intact" : "Broken" };
  if (above200) score += 25;

  // QQQ trend
  const qAbove50 = qqqMa.above_sma50 ?? true;
  const qqqTrendLabel = qAbove50 ? (qqqMa.above_ema21 ? "Strong" : "Above") : "Below";
  details.qqq_trend = { value: `${qAbove50 ? "Above" : "Below"} 50d`, label: qqqTrendLabel };
  if (qAbove50) score += 15;

  // Regime
  const allAbove = above20 && above50 && above200;
  const allBelow = !above20 && !above50;
  let regime;
  if (allAbove) { regime = "Uptrend"; score += 15; }
  else if (allBelow && !above200) { regime = "Downtrend"; }
  else if (!above20 && above50) { regime = "Correcting"; score += 5; }
  else { regime = "Chop"; score += 8; }
  details.regime = { value: regime, label: regime === "Uptrend" ? "Healthy" : regime === "Correcting" ? "Correcting" : regime === "Chop" ? "Mixed" : "Risk-off" };

  return { score: clamp(score), details };
}

export function scoreBreadth(monitor, breadthData, universeHealth = null) {
  const details = {};
  let score = 0;
  const m = extractMonitorMetrics(monitor);

  // Compute breadth from lightweight breadth.json + universe_health.json + monitor
  // (also supports legacy stocks array if passed directly)
  let pctAbove50 = 50, pctAbove200 = 50, pctAbove20 = 50;
  let above50Count = 0, above200Count = 0, advCount = 0, decCount = 0, nhCount = 0, nlCount = 0, total = 0;
  if (breadthData?.stocks?.length > 0) {
    const stocks = breadthData.stocks;
    total = stocks.length;
    above50Count = stocks.filter(s => s.above_50ma === 1 || s.sma50_above === 1).length;
    above200Count = stocks.filter(s => s.above_200ma === 1 || s.sma200_above === 1).length;
    pctAbove50 = Math.round(above50Count / total * 100);
    pctAbove200 = Math.round(above200Count / total * 100);
    pctAbove20 = Math.round(stocks.filter(s => s.sma20_above === 1).length / total * 100);
    advCount = stocks.filter(s => (s.change_pct || 0) > 0).length;
    decCount = total - advCount;
    nhCount = stocks.filter(s => (s.pct_from_high || -999) >= -1).length;
    nlCount = stocks.filter(s => (s.pct_from_high || 0) <= -50).length;
  } else if (breadthData || universeHealth || monitor) {
    const smaGrid = breadthData?.conditions?.sma_grid || {};
    const curB = breadthData?.current || {};
    const adHist = Array.isArray(breadthData?.ad_history) ? breadthData.ad_history : [];
    const lastAd = adHist.length > 0 ? adHist[adHist.length - 1] : null;
    const netHl = breadthData?.conditions?.qulla?.net_hl || null;

    const raw50 = finiteNum(smaGrid.sma50) ?? finiteNum(curB.pct_above_50ema) ?? m.t2108;
    const raw200 = finiteNum(smaGrid.sma200) ?? finiteNum(curB.pct_above_200ema);
    const raw20 = finiteNum(smaGrid.sma20) ?? finiteNum(curB.pct_above_20ema);
    if (raw50 !== null) pctAbove50 = Math.round(raw50);
    if (raw200 !== null) pctAbove200 = Math.round(raw200);
    if (raw20 !== null) pctAbove20 = Math.round(raw20);

    advCount = finiteNum(lastAd?.adv) ?? 0;
    decCount = finiteNum(lastAd?.dec) ?? 0;
    const adTotal = advCount + decCount;
    total = adTotal || finiteNum(universeHealth?.universe) || m.total_stocks || finiteNum(curB.n) || 0;
    nhCount = finiteNum(netHl?.nh) ?? finiteNum(lastAd?.nh) ?? 0;
    nlCount = finiteNum(netHl?.nl) ?? finiteNum(lastAd?.nl) ?? 0;
    above50Count = total > 0 ? Math.round((pctAbove50 / 100) * total) : 0;
    above200Count = total > 0 ? Math.round((pctAbove200 / 100) * total) : 0;
  }

  // % above 50d MA (strongest signal)
  const b50Label = pctAbove50 > 65 ? "Healthy" : pctAbove50 > 50 ? "Weak" : pctAbove50 > 35 ? "Very weak" : "Washout";
  details.pct_above_50d = { value: `${pctAbove50}%`, label: b50Label };
  score += pct(pctAbove50, 20, 80) * 0.35;

  // % above 200d MA
  const b200Label = pctAbove200 > 70 ? "Healthy" : pctAbove200 > 55 ? "Moderate" : "Weak";
  details.pct_above_200d = { value: `${pctAbove200}%`, label: b200Label };
  score += pct(pctAbove200, 30, 85) * 0.30;

  // % above 20d MA
  const b20Label = pctAbove20 > 60 ? "Healthy" : pctAbove20 > 45 ? "Moderate" : "Very weak";
  details.pct_above_20d = { value: `${pctAbove20}%`, label: b20Label };
  score += pct(pctAbove20, 20, 75) * 0.20;

  // NYSE A/D approximation from monitor T2108
  const t2108 = m.t2108 ?? pctAbove50 ?? 50;
  const adLabel = t2108 > 55 ? "Positive" : t2108 > 45 ? "Neutral" : "Negative";
  details.nyse_ad = { value: `${t2108.toFixed(1)}%`, label: adLabel };
  score += pct(t2108, 25, 75) * 0.10;

  // NAS Highs/Lows from monitor 4% up/down movers
  const up4 = m.up_4pct ?? 0;
  const down4 = m.down_4pct ?? 0;
  const hlRatio = down4 > 0 ? (up4 / down4).toFixed(1) : up4 > 0 ? "∞" : "0";
  const hlLabel = (up4 / Math.max(down4, 1)) > 2 ? "Bulls dominate" : (up4 / Math.max(down4, 1)) > 1 ? "Mixed" : "Lows dominate";
  details.nas_highs_lows = { value: `${hlRatio}:1`, label: hlLabel };
  score += pct(up4 / Math.max(down4, 1), 0.3, 3) * 0.05;

  const adTotal = advCount + decCount;
  const advPct = adTotal > 0 ? Math.round(advCount / adTotal * 100) : 50;
  const decPct = adTotal > 0 ? 100 - advPct : 50;
  const nhPct = total > 0 ? Math.round(nhCount / total * 100) : 0;
  const nlPct = total > 0 ? Math.round(nlCount / total * 100) : 0;

  const breadthStats = {
    advancing: { pct: advPct, count: advCount },
    declining: { pct: decPct, count: decCount },
    newHigh: { pct: nhPct, count: nhCount },
    newLow: { pct: nlPct, count: nlCount },
    sma50Above: { pct: pctAbove50, count: above50Count },
    sma50Below: { pct: 100 - pctAbove50, count: total - above50Count },
    sma200Above: { pct: pctAbove200, count: above200Count },
    sma200Below: { pct: 100 - pctAbove200, count: total - above200Count },
  };

  return { score: clamp(Math.round(score)), details, breadthStats };
}

function scoreMomentum(sectorQuotes) {
  const sectors = SECTOR_ETFS.map(tk => ({
    ticker: tk,
    name: SECTOR_NAMES[tk],
    change: sectorQuotes[tk]?.changePercentage ?? 0,
  })).sort((a, b) => b.change - a.change);

  const positive = sectors.filter(s => s.change > 0).length;
  const leader = sectors[0] || { name: "N/A", change: 0 };
  const laggard = sectors[sectors.length - 1] || { name: "N/A", change: 0 };

  // Participation score
  const participationScore = pct(positive, 0, 11) * 0.5;

  // Spread between top 3 and bottom 3
  const top3Avg = sectors.slice(0, 3).reduce((s, x) => s + x.change, 0) / 3;
  const bot3Avg = sectors.slice(-3).reduce((s, x) => s + x.change, 0) / 3;
  const spread = top3Avg - bot3Avg;

  // Leadership quality
  const leadershipScore = leader.change > 0 ? Math.min(leader.change * 10, 25) : 0;

  const score = clamp(Math.round(participationScore + leadershipScore + (positive > 6 ? 25 : positive > 3 ? 15 : 0)));

  return {
    score,
    details: {
      sectors_positive: { value: `${positive}/11`, label: positive > 7 ? "Broad" : positive > 4 ? "Mixed" : "Very thin" },
      leader: { value: leader.name, label: `${leader.change >= 0 ? "+" : ""}${leader.change.toFixed(2)}%` },
      laggard: { value: laggard.name, label: `${laggard.change.toFixed(2)}%` },
      participation: { value: positive > 7 ? "High" : positive > 4 ? "Moderate" : "Low", label: positive > 7 ? "Broad" : "Narrow" },
    },
    sectors,
  };
}

export function scoreMacro(quotes, now = new Date()) {
  let score = 70; // start neutral-positive
  const details = {};

  // FOMC proximity
  const today = now instanceof Date ? now : new Date(now);
  let fomcDays = 999;
  let fomcLabel = "";
  for (const d of FOMC_DATES) {
    const diff = (new Date(d) - today) / 86400000;
    if (diff >= -1 && diff < fomcDays) { fomcDays = diff; }
  }
  if (fomcDays === 999) { fomcLabel = "TBD"; }
  else if (fomcDays <= 0) { fomcLabel = "TODAY"; score -= 20; }
  else if (fomcDays <= 1) { fomcLabel = "Tomorrow"; score -= 15; }
  else if (fomcDays <= 3) { fomcLabel = `${Math.ceil(fomcDays)}d away`; score -= 8; }
  else { fomcLabel = `${Math.ceil(fomcDays)}d away`; }
  const fomcRisk = fomcDays <= 1 ? "Event risk!" : fomcDays <= 3 ? "Caution" : "Clear";
  details.fomc = { value: fomcLabel, label: fomcRisk };

  // 10Y yield (TNX)
  const tnx = quotes["^TNX"] || quotes.TNX || {};
  const yieldVal = tnx.price || 4.0;
  const yieldChg = tnx.changePercentage || 0;
  const yieldTrend = yieldChg > 1 ? "Rising" : yieldChg < -1 ? "Falling" : "Stable";
  details.yield_10y = { value: `${yieldVal.toFixed(2)}%`, label: yieldTrend };
  if (yieldChg > 2) score -= 10;
  else if (yieldChg < -1) score += 5;

  // DXY
  const dxy = quotes.DX || quotes.UUP || {};
  const dxyVal = dxy.price || 100;
  const dxyChg = dxy.changePercentage || 0;
  const dxyTrend = dxyChg > 0.3 ? "Strengthening" : dxyChg < -0.3 ? "Weakening" : "Stable";
  details.dxy = { value: dxyVal.toFixed(2), label: dxyTrend };
  if (dxyChg > 1) score -= 5;

  // Fed stance (hardcoded for current cycle)
  details.fed_stance = { value: "Hold", label: "3.50-3.75%" };

  // Geopolitical (hardcoded — update as needed)
  details.geopolitical = { value: "Moderate", label: "Monitor" };

  return { score: clamp(score), details };
}

export function scoreExecution(monitor) {
  let score = 50;
  const details = {};
  const m = extractMonitorMetrics(monitor);

  // Breakouts working? (up_4pct > 200 = healthy)
  const up4 = m.up_4pct ?? 0;
  const breakouts = up4 > 300 ? "Yes" : up4 > 150 ? "Moderate" : "No";
  const breakoutsLabel = up4 > 300 ? "Healthy" : up4 > 150 ? "Selective" : "Failing";
  details.breakouts_working = { value: breakouts, label: breakoutsLabel };
  if (up4 > 300) score += 15;
  else if (up4 > 150) score += 5;
  else score -= 10;

  // Leaders holding? (ratio_5d > 2 = leaders holding)
  const ratio5d = m.ratio_5d ?? 1;
  const leaders = ratio5d > 2.5 ? "Yes" : ratio5d > 1.5 ? "Moderate" : "No";
  const leadersLabel = ratio5d > 2.5 ? "Strong" : ratio5d > 1.5 ? "Mixed" : "Fading";
  details.leaders_holding = { value: leaders, label: leadersLabel };
  if (ratio5d > 2.5) score += 15;
  else if (ratio5d > 1.5) score += 5;
  else score -= 10;

  // Pullbacks bought? (t2108 > 50 and positive trend)
  const t2108 = m.t2108 ?? 50;
  const pullbacks = t2108 > 55 ? "Yes" : t2108 > 40 ? "Selective" : "No";
  const pullbacksLabel = t2108 > 55 ? "Support" : t2108 > 40 ? "Weak" : "No support";
  details.pullbacks_bought = { value: pullbacks, label: pullbacksLabel };
  if (t2108 > 55) score += 10;
  else if (t2108 < 40) score -= 10;

  // Follow-through (ratio_10d strength)
  const ratio10d = m.ratio_10d ?? 1;
  const followLabel = ratio10d > 2 ? "Strong" : ratio10d > 1.3 ? "Moderate" : "Weak";
  const followConviction = ratio10d > 2 ? "High conviction" : ratio10d > 1.3 ? "Moderate" : "Low conviction";
  details.follow_through = { value: followLabel, label: followConviction };
  if (ratio10d > 2) score += 10;
  else if (ratio10d < 1) score -= 10;

  return { score: clamp(score), details };
}

export function buildQuadrant(monitor, breadthData = null) {
  const m = extractMonitorMetrics(monitor);
  const date = m.date || new Date().toLocaleDateString();

  const up4 = m.up_4pct ?? 0;
  const dn4 = m.down_4pct ?? 0;
  const fallbackT = finiteNum(breadthData?.conditions?.sma_grid?.sma50)
    ?? finiteNum(breadthData?.current?.pct_above_50ema)
    ?? 0;
  const t = Math.round((m.t2108 ?? fallbackT) * 10) / 10;
  const up25q = m.up_25q ?? 0;
  const dn25q = m.down_25q ?? 0;
  const up25m = m.up_25m ?? 0;
  const dn25m = m.down_25m ?? 0;

  // 5d ratio from monitor.current, falling back to monitor.history.at(-1) when 0 or null
  const r5d = m.ratio_5d;

  // Regime: use r5d + t2108 when r5d is available; else fall back to t2108 breadth only
  let regime, regimeColor, regimeScore;
  if (r5d !== null) {
    if (r5d >= 2 && t >= 50) { regime = "AGGRESSIVE"; regimeColor = "#00d26a"; regimeScore = 4; }
    else if (r5d >= 1 && t >= 40) { regime = "BULLISH"; regimeColor = "#00d26a"; regimeScore = 3; }
    else if (r5d >= 0.5 && t >= 30) { regime = "CAUTIOUS"; regimeColor = "#ffa726"; regimeScore = 2; }
    else { regime = "DEFENSIVE"; regimeColor = "#ff4757"; regimeScore = 1; }
  } else {
    if (t >= 60) { regime = "AGGRESSIVE"; regimeColor = "#00d26a"; regimeScore = 4; }
    else if (t >= 45) { regime = "BULLISH"; regimeColor = "#00d26a"; regimeScore = 3; }
    else if (t >= 30) { regime = "CAUTIOUS"; regimeColor = "#ffa726"; regimeScore = 2; }
    else { regime = "DEFENSIVE"; regimeColor = "#ff4757"; regimeScore = 1; }
  }

  return {
    date,
    regime,
    regimeColor,
    regimeScore,
    gauges: [
      { label: "4% Up", value: up4, color: up4 >= 200 ? "#00d26a" : up4 >= 100 ? "#ffa726" : "#ff4757" },
      { label: "4% Dn", value: dn4, color: dn4 <= 100 ? "#00d26a" : dn4 <= 200 ? "#ffa726" : "#ff4757" },
      { label: "5d Ratio", value: r5d !== null ? r5d : "N/A", color: r5d !== null ? (r5d >= 1.5 ? "#00d26a" : r5d >= 0.5 ? "#ffa726" : "#ff4757") : "#888" },
      { label: "T2108", value: t + "%", color: t >= 50 ? "#00d26a" : t >= 30 ? "#ffa726" : "#ff4757" },
      { label: "25%Q↑", value: up25q, color: up25q >= 300 ? "#00d26a" : up25q >= 100 ? "#ffa726" : "#ff4757" },
      { label: "25%Q↓", value: dn25q, color: dn25q <= 200 ? "#00d26a" : dn25q <= 400 ? "#ffa726" : "#ff4757" },
      { label: "25%M↑", value: up25m, color: up25m >= 50 ? "#00d26a" : up25m >= 20 ? "#ffa726" : "#ff4757" },
      { label: "25%M↓", value: dn25m, color: dn25m <= 30 ? "#00d26a" : dn25m <= 80 ? "#ffa726" : "#ff4757" },
    ],
  };
}

function buildThemeHealthFromLightweight(rsRotation, monitor) {
  const themeHealth = [];
  const rsTickerMap = {};

  if (Array.isArray(rsRotation?.layers) && rsRotation.layers.length > 0) {
    const byTheme = new Map();
    for (const layer of rsRotation.layers) {
      const themeName = layer.theme || "Other";
      const count = finiteNum(layer.n) ?? (Array.isArray(layer.holds) ? layer.holds.length : 0);
      if (count <= 0) continue;
      const score = clamp(Math.round(finiteNum(layer.now) ?? 50), 0, 100);
      const pctGreen = clamp(
        Math.round(finiteNum(layer.b20) ?? (layer.regime === "green" ? 70 : layer.regime === "yellow" ? 50 : 25)),
        0,
        100
      );
      const rsDay = Math.round((finiteNum(layer.rsDay) ?? 0) * 100) / 100;
      const rsWk = Math.round((finiteNum(layer.rsWk) ?? 0) * 100) / 100;
      const rsMth = Math.round((finiteNum(layer.rsMth) ?? 0) * 100) / 100;
      const off52 = Math.round((finiteNum(layer.off52) ?? 0) * 10) / 10;

      const subTickers = (Array.isArray(layer.holds) ? layer.holds : [])
        .filter((h) => h && h.t)
        .map((h) => {
          const rs = finiteNum(h.s) ?? 0;
          if (!rsTickerMap[h.t] || rs > rsTickerMap[h.t].rs) {
            rsTickerMap[h.t] = { rs, theme: themeName, subtheme: layer.name || themeName, ret1w: rsWk };
          }
          return {
            ticker: h.t,
            company: "",
            rs,
            chg: rsDay,
            ret1w: rsWk,
            ret1m: rsMth,
            ret3m: 0,
            fromHigh: off52,
          };
        })
        .sort((a, b) => b.rs - a.rs)
        .slice(0, 20);

      const sub = {
        name: layer.name || themeName,
        stockCount: count,
        pctGreen,
        score,
        tickers: subTickers,
      };
      if (!byTheme.has(themeName)) byTheme.set(themeName, []);
      byTheme.get(themeName).push(sub);
    }

    for (const [themeName, subs] of byTheme.entries()) {
      const totalCount = subs.reduce((acc, s) => acc + s.stockCount, 0);
      if (totalCount <= 0) continue;
      const weightedScore = Math.round(
        subs.reduce((acc, s) => acc + s.score * s.stockCount, 0) / totalCount
      );
      const weightedGreen = Math.round(
        subs.reduce((acc, s) => acc + s.pctGreen * s.stockCount, 0) / totalCount
      );
      subs.sort((a, b) => b.score - a.score);
      themeHealth.push({
        theme: themeName,
        stockCount: totalCount,
        pctGreen: clamp(weightedGreen, 0, 100),
        score: clamp(weightedScore, 0, 100),
        subthemes: subs,
      });
    }
    themeHealth.sort((a, b) => b.score - a.score);
    themeHealth.splice(20);
  } else if (monitor?.theme_breadth_history && typeof monitor.theme_breadth_history === "object") {
    for (const [themeName, series] of Object.entries(monitor.theme_breadth_history)) {
      const last = Array.isArray(series) && series.length > 0 ? series[series.length - 1] : null;
      const b = clamp(Math.round(finiteNum(last?.breadth) ?? 0), 0, 100);
      themeHealth.push({
        theme: themeName,
        stockCount: 0,
        pctGreen: b,
        score: b,
        subthemes: [],
      });
    }
    themeHealth.sort((a, b) => b.score - a.score);
    themeHealth.splice(20);
  }

  return { themeHealth, rsTickerMap };
}

function buildTrendSummary(monitor, breadthData) {
  const history = Array.isArray(monitor?.history) ? monitor.history : [];
  const last3 = history.slice(-3).reverse();
  const adHist = Array.isArray(breadthData?.ad_history) ? breadthData.ad_history : [];
  const lastAd = adHist.length > 0 ? adHist[adHist.length - 1] : null;
  const netHl = breadthData?.conditions?.qulla?.net_hl || null;
  const m = extractMonitorMetrics(monitor);

  const nearHigh = finiteNum(netHl?.nh) ?? finiteNum(lastAd?.nh) ?? 0;
  const nearLow = finiteNum(netHl?.nl) ?? finiteNum(lastAd?.nl) ?? 0;
  const nnh = nearHigh - nearLow;
  const pct50 = Math.round(
    finiteNum(breadthData?.conditions?.sma_grid?.sma50)
    ?? finiteNum(breadthData?.current?.pct_above_50ema)
    ?? m.t2108
    ?? 50
  );
  const pct200 = Math.round(
    finiteNum(breadthData?.conditions?.sma_grid?.sma200)
    ?? finiteNum(breadthData?.current?.pct_above_200ema)
    ?? 50
  );

  const status = nnh < 0 ? "DOWN" : nnh > 20 ? "UP" : "FLAT";
  const statusColor = status === "UP" ? "#00d26a" : status === "DOWN" ? "#ff4757" : "#ffa726";
  return {
    status,
    statusColor,
    current: { hi: nearHigh, lo: nearLow, nnh, pct50, pct200 },
    history: last3.map(h => ({
      date: h.date,
      hi: h.up_4pct || 0,
      lo: h.down_4pct || 0,
      nnh: (h.up_4pct || 0) - (h.down_4pct || 0),
      pct50: h.t2108 ? Math.round(h.t2108) : null,
      pct200: null,
    })),
    summary: `NNH ${nnh >= 0 ? "positive" : "negative"}. ${pct50}% above 50MA.`,
  };
}

function generateAnalysis(total, scores, decision) {
  const { volatility, trend, breadth, momentum, macro, execution } = scores;
  const parts = [];

  if (decision === "NO") {
    parts.push(`**AVOID TRADING.** The current environment scores ${total}/100 — well below the 60-point threshold for active swing trading.`);
  } else if (decision === "CAUTION") {
    parts.push(`**SELECTIVE TRADING ONLY.** The environment scores ${total}/100 — in the caution zone. Limit to A+ setups with reduced position sizes.`);
  } else {
    parts.push(`**GREEN LIGHT.** The environment scores ${total}/100 — conditions favor active swing trading with normal position sizing.`);
  }

  // Breadth commentary
  if (breadth.score < 40) {
    const b50 = breadth.details.pct_above_50d?.value || "N/A";
    parts.push(`Market breadth is deteriorating: ${b50} of stocks trade above their 50-day moving average.`);
  } else if (breadth.score > 70) {
    parts.push(`Breadth is healthy and supportive of new positions.`);
  }

  // Volatility
  if (volatility.score < 40) {
    const vl = volatility.details.vix_level?.value || "N/A";
    parts.push(`VIX at ${vl} signals elevated fear and wider stops required.`);
  }

  // Momentum
  const secPos = momentum.details.sectors_positive?.value || "N/A";
  parts.push(`${secPos} sectors are positive — ${momentum.details.leader?.value || "N/A"} leads at ${momentum.details.leader?.label || ""}.`);

  // FOMC
  if (macro.details.fomc?.label === "Event risk!" || macro.details.fomc?.label === "Caution") {
    parts.push(`FOMC rate decision is ${macro.details.fomc?.value} — injecting event risk.`);
  }

  // Suggested action
  if (decision === "NO") {
    parts.push(`Suggested action: Sit on hands. Wait for breadth to improve and VIX to settle before re-engaging. Capital preservation is the priority.`);
  } else if (decision === "CAUTION") {
    parts.push(`Suggested action: Reduce position sizes by 50%. Only take setups with clear institutional-quality bases and volume confirmation.`);
  } else {
    parts.push(`Suggested action: Trade with conviction. Favor momentum leaders in strong themes. Use normal position sizing.`);
  }

  return parts.join(" ");
}

// ── Main handler ──
export default async function handler(req, res) {
  applyCors(req, res, { methods: "GET, OPTIONS" });

  if (req.method === "OPTIONS") return res.status(200).end();
  if (!requireAuth(req, res)) return;
  res.setHeader("Cache-Control", "private, max-age=30");

  try {
    const fmpKey = process.env.FMP_API_KEY;
    if (!fmpKey) return res.status(500).json({ error: "FMP_API_KEY not configured" });

    const origin = `https://${req.headers.host}`;

    // Parallel fetches (lightweight static JSONs cached 30s — never 13 MB dashboard_data.json)
    const [quotes, yhLive, monitor, breadthData, universeHealth, rsRotation, cboeSentiment, userData] = await Promise.all([
      fetchQuotes([...INDEX_TICKERS, ...SECTOR_ETFS, "VIXY", "UUP"], fmpKey),
      fetchYahooLiveQuotes(["ES=F", "NQ=F", "YM=F", "RTY=F", "DX-Y.NYB", "SI=F", "CL=F", "SPY", "QQQ", "DIA", "IWM"]),
      fetchJson(origin, "/market_monitor.json"),
      fetchJson(origin, "/data/breadth.json"),
      fetchJson(origin, "/data/universe_health.json"),
      fetchJson(origin, "/data/rs_rotation.json"),
      fetchCboeMarketSentiment(),
      (async () => {
        // Fetch userdata directly from Upstash Redis (matching api/userdata.js key)
        const upstashUrl = process.env.UPSTASH_REDIS_REST_URL;
        const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;
        if (!upstashUrl || !upstashToken) return { portfolio: [], watchlist: [] };
        try {
          const r = await fetch(upstashUrl, {
            method: "POST",
            headers: { Authorization: `Bearer ${upstashToken}`, "Content-Type": "application/json" },
            body: JSON.stringify(["GET", USER_STATE_KEY]),
            signal: AbortSignal.timeout(8000),
          });
          const result = await r.json();
          return result.result ? JSON.parse(result.result) : { portfolio: [], watchlist: [] };
        } catch { return { portfolio: [], watchlist: [] }; }
      })(),
    ]);

    // Fetch ^VIX and ^TNX via FMP /stable/quote in parallel
    let vixQuote = quotes.VIXY || null;
    let tnxQuote = null;
    const [vixData, tnxData] = await Promise.all([
      fetch(`https://financialmodelingprep.com/stable/quote?symbol=%5EVIX&apikey=${fmpKey}`, { signal: AbortSignal.timeout(8000) })
        .then(r => r.ok ? r.json() : null).catch(() => null),
      fetch(`https://financialmodelingprep.com/stable/quote?symbol=%5ETNX&apikey=${fmpKey}`, { signal: AbortSignal.timeout(8000) })
        .then(r => r.ok ? r.json() : null).catch(() => null),
    ]);
    if (Array.isArray(vixData) && vixData[0]) vixQuote = vixData[0];
    if (Array.isArray(tnxData) && tnxData[0]) tnxQuote = tnxData[0];

    // Score each dimension
    const volatility = scoreVolatility(vixQuote, cboeSentiment);
    const trend = scoreTrend(quotes, monitor);
    const breadth = scoreBreadth(monitor, breadthData, universeHealth);
    const momentum = scoreMomentum(quotes);
    const macro = scoreMacro({ ...quotes, "^TNX": tnxQuote });
    const execution = scoreExecution(monitor);

    // Weighted total
    const total = Math.round(
      volatility.score * 0.25 +
      momentum.score * 0.25 +
      trend.score * 0.20 +
      breadth.score * 0.20 +
      macro.score * 0.10
    );

    // Decision
    let decision, positionSize;
    if (total >= 80) { decision = "YES"; positionSize = "FULL"; }
    else if (total >= 60) { decision = "CAUTION"; positionSize = "REDUCED"; }
    else if (total >= 40) { decision = "NO"; positionSize = "MINIMAL"; }
    else { decision = "NO"; positionSize = "NONE"; }

    const scores = { volatility, trend, breadth, momentum, macro, execution };
    const analysis = generateAnalysis(total, scores, decision);

    // Build themeHealth + ticker metadata from lightweight rs_rotation.json (fallback: monitor)
    const { themeHealth, rsTickerMap } = buildThemeHealthFromLightweight(rsRotation, monitor);

    // Build ticker tape
    const tape = [...INDEX_TICKERS, ...SECTOR_ETFS].map(tk => {
      const q = quotes[tk];
      if (!q) return null;
      return {
        ticker: tk,
        price: q.price?.toFixed(2),
        change: q.changePercentage?.toFixed(2),
      };
    }).filter(Boolean);

    // Add VIX to tape
    if (vixQuote) {
      tape.splice(1, 0, {
        ticker: "VIX",
        price: (vixQuote.price || 0).toFixed(2),
        change: (vixQuote.changePercentage || 0).toFixed(2),
      });
    }
    // Add TNX
    if (tnxQuote) {
      tape.splice(2, 0, {
        ticker: "TNX",
        price: (tnxQuote.price || 0).toFixed(2),
        change: (tnxQuote.changePercentage || 0).toFixed(2),
      });
    }
    // Add DXY (prefer live DX-Y.NYB spot index, fall back to UUP proxy)
    const yhDxy = yhLive?.["DX-Y.NYB"];
    if (yhDxy?.regularMarketPrice > 0) {
      tape.splice(3, 0, {
        ticker: "DXY",
        price: Number(yhDxy.regularMarketPrice).toFixed(2),
        change: Number(yhDxy.regularMarketChangePercent || 0).toFixed(2),
      });
    } else if (quotes.UUP) {
      tape.splice(3, 0, {
        ticker: "DXY",
        price: (quotes.UUP.price || 0).toFixed(2),
        change: (quotes.UUP.changePercentage || 0).toFixed(2),
      });
    }

    // Build pre-market briefing text
    const briefingLines = [];
    // Critical warnings
    if (total < 40) briefingLines.push(`⚠️ TERMINAL SAYS NO (${total}/100) — SIT ON HANDS. Capital preservation mode.`);
    else if (total < 60) briefingLines.push(`⚠️ CAUTION (${total}/100) — Reduce size, be selective.`);
    else briefingLines.push(`✅ TERMINAL SAYS YES (${total}/100) — Full aggression.`);

    // Market status
    const vixLevel = vixQuote?.price?.toFixed(1) || "N/A";
    const b50 = breadth.breadthStats?.sma50Above?.pct ?? "?";
    briefingLines.push(`VIX: ${vixLevel} | Breadth: ${b50}% above 50MA | Position: ${positionSize}`);

    // Top themes
    if (themeHealth.length > 0) {
      const top3 = themeHealth.slice(0, 3).map(t => `${t.theme} (${t.score})`).join(", ");
      briefingLines.push(`Hottest themes: ${top3}`);
    }

    // Top RS leaders from lightweight rs_rotation.json
    const topRsLeaders = Object.entries(rsTickerMap)
      .filter(([, meta]) => meta.rs >= 95)
      .sort((a, b) => b[1].rs - a[1].rs)
      .map(([tk]) => tk);
    if (topRsLeaders.length > 0) {
      briefingLines.push(`★ Top RS leaders (${topRsLeaders.length}): ${topRsLeaders.slice(0, 8).join(", ")}`);
    }

    const briefing = briefingLines.join("\n");

    // Enrich analysis with theme + leader context
    let enrichedAnalysis = analysis;
    if (themeHealth.length > 0) {
      const top3 = themeHealth.slice(0, 3).map(t => `${t.theme} (${t.score})`).join(", ");
      enrichedAnalysis += ` Hottest themes: ${top3}.`;
    }
    const goldLine = briefingLines.find(l => l.startsWith("★"));
    if (goldLine) enrichedAnalysis += ` ${goldLine}.`;

    const epCandidates = [];
    const upcomingEarnings = [];

    // Build portfolio & watchlist live view data using live FMP quotes + rs_rotation metadata
    const portfolioTickers = Array.isArray(userData?.portfolio) ? userData.portfolio : [];
    const watchlistTickers = Array.isArray(userData?.watchlist) ? userData.watchlist : [];

    // Fetch live quotes for portfolio/watchlist tickers not already in quotes
    const liveTickers = [...new Set([...portfolioTickers, ...watchlistTickers])].filter(tk => !quotes[tk]);
    if (liveTickers.length > 0) {
      const liveQuotes = await fetchQuotes(liveTickers, fmpKey);
      Object.assign(quotes, liveQuotes);
    }

    const buildLiveRow = (tk) => {
      const q = quotes[tk];
      const meta = rsTickerMap[tk];
      const rvol = q?.volume && q?.avgVolume ? Math.round((q.volume / q.avgVolume) * 10) / 10 : 0;
      return {
        ticker: tk,
        company: q?.name || "",
        price: q?.price || 0,
        chg: q?.changePercentage ?? 0,
        ret1w: meta?.ret1w || 0,
        rs: meta?.rs || 0,
        theme: meta?.theme || "",
        subtheme: meta?.subtheme || meta?.theme || "",
        rvol,
      };
    };

    const portfolio = portfolioTickers.map(buildLiveRow);
    const watchlist = watchlistTickers.map(buildLiveRow);

    // Group portfolio + watchlist by subtheme
    const allLive = [...portfolio, ...watchlist];
    const liveGroups = {};
    allLive.forEach(s => {
      const theme = s.theme || "Ungrouped";
      const subtheme = s.subtheme || theme;
      if (!liveGroups[subtheme]) liveGroups[subtheme] = { name: subtheme, theme, stocks: [] };
      liveGroups[subtheme].stocks.push(s);
    });
    // Compute group-level metrics
    const liveGrouped = Object.values(liveGroups).map(g => {
      const avgChg = g.stocks.reduce((s, st) => s + (st.chg || 0), 0) / g.stocks.length;
      const avgRvol = g.stocks.reduce((s, st) => s + (st.rvol || 0), 0) / g.stocks.length;
      return { ...g, avgChg: Math.round(avgChg * 100) / 100, avgRvol: Math.round(avgRvol * 10) / 10, count: g.stocks.length };
    }).sort((a, b) => b.avgChg - a.avgChg);

    return res.status(200).json({
      ok: true,
      timestamp: new Date().toISOString(),
      decision,
      total,
      position_size: positionSize,
      scores,
      optionsSentiment: cboeSentiment || null,
      execution,
      analysis: enrichedAnalysis,
      briefing,
      tape,
      sectors: momentum.sectors,
      weights: { volatility: 25, momentum: 25, trend: 20, breadth: 20, macro: 10 },
      breadthStats: breadth.breadthStats,
      themeHealth,
      quadrant: buildQuadrant(monitor, breadthData),
      trend: buildTrendSummary(monitor, breadthData),
      portfolio,
      watchlist,
      liveGrouped,
      epCandidates,
      upcomingEarnings,
      futures: await (async () => {
        // Live 24/5 CME equity index futures (ES/NQ/YM/RTY) + commodities/FX/crypto.
        // Never fall back silently to yesterday's RTH ETF close during premarket/afterhours.
        try {
          const rth = isRthNowEt();
          const fmpExt = !rth ? await fetchFmpAftermarket(INDEX_TICKERS, fmpKey) : {};
          const results = [];

          // 1. Real CME E-mini index futures first (ES=F, NQ=F, YM=F, RTY=F),
          //    falling back to live pre/postmarket ETF quotes outside RTH, or RTH ETF quotes during RTH.
          const indexFutures = [
            ["ES=F", "SPY", "S&P 500"],
            ["NQ=F", "QQQ", "Nasdaq 100"],
            ["YM=F", "DIA", "Dow"],
            ["RTY=F", "IWM", "Russell 2000"],
          ];
          for (const [futSym, etfSym, name] of indexFutures) {
            const fq = yhLive?.[futSym];
            if (fq?.regularMarketPrice > 0 && fq?.regularMarketChangePercent != null) {
              results.push({
                name,
                price: fq.regularMarketPrice,
                change: fq.regularMarketChange ?? null,
                changePct: fq.regularMarketChangePercent,
                source: "futures",
              });
              continue;
            }
            const yEtf = yhLive?.[etfSym];
            const extPx = !rth ? (yEtf?.preMarketPrice ?? yEtf?.postMarketPrice ?? fmpExt?.[etfSym]?.price ?? null) : null;
            const prevClose = quotes[etfSym]?.price ?? quotes[etfSym]?.previousClose ?? null;
            const extPct = !rth
              ? (yEtf?.preMarketChangePercent ?? yEtf?.postMarketChangePercent ?? (extPx && prevClose ? ((extPx - prevClose) / prevClose) * 100 : null))
              : null;
            if (!rth && extPx && extPct != null) {
              results.push({
                name,
                price: extPx,
                change: prevClose ? Math.round((extPx - prevClose) * 100) / 100 : null,
                changePct: Math.round(extPct * 100) / 100,
                source: "ext",
              });
              continue;
            }
            const q = quotes[etfSym];
            if (q && rth) {
              results.push({ name, price: q.price, change: q.change, changePct: q.changePercentage, source: "rth" });
            }
          }

          // 2. 24h commodities / FX / crypto from FMP batch-quote
          const symbols = ["CLUSD", "NGUSD", "GCUSD", "SIUSD", "EURUSD", "USDJPY", "GBPUSD", "BTCUSD"];
          const labels = { CLUSD: "Crude Oil", NGUSD: "Natural Gas", GCUSD: "Gold", SIUSD: "Silver", EURUSD: "EUR/USD", USDJPY: "USD/JPY", GBPUSD: "GBP/USD", BTCUSD: "BTC/USD" };
          const url = `https://financialmodelingprep.com/stable/batch-quote?symbols=${symbols.join(",")}&apikey=${fmpKey}`;
          const seenNames = new Set(results.map((x) => x.name));
          const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
          if (r.ok) {
            const data = await r.json();
            for (const q of Array.isArray(data) ? data : []) {
              const nm = labels[q.symbol] || q.name || q.symbol;
              seenNames.add(nm);
              results.push({
                name: nm,
                price: q.price ?? null,
                change: q.change ?? null,
                changePct: q.changePercentage ?? null,
                source: "24h",
              });
            }
          }
          // Backup Silver / Crude Oil from Yahoo futures if FMP omitted them
          for (const [ySym, nm] of [["SI=F", "Silver"], ["CL=F", "Crude Oil"]]) {
            if (!seenNames.has(nm) && yhLive?.[ySym]?.regularMarketPrice > 0) {
              const fq = yhLive[ySym];
              results.push({
                name: nm,
                price: fq.regularMarketPrice,
                change: fq.regularMarketChange ?? null,
                changePct: fq.regularMarketChangePercent ?? null,
                source: "futures",
              });
            }
          }
          return results;
        } catch { return []; }
      })(),
    });

  } catch (err) {
    console.error("Market quality error:", err);
    return res.status(500).json({ error: err.message });
  }
}
