// ──────────────────────────────────────────────────────────────────────────
// Liquid Leader Analytics — Pure Math Engine (zero React / DOM dependencies)
//
// IronmanSec-inspired quantitative leadership analytics for ThemePulse:
//   1. Trend Efficiency (Kaufman Efficiency Ratio 20d/40d + proxy fallback)
//   2. Exact 4! = 24-State EMA Alignment (Price, EMA10, EMA20, EMA50)
//   3. Historical EMA Stack Breadth Series (Leading / Mediocre / Lagging vs QQQ)
//   4. 4-Factor Liquid Leader Composite Ranking (Momo/RS, Efficiency, Liquidity,
//      Theme/ROC² Bonus with Rollover & Lagging-EMA Guardrails)
//   5. Leader Dossier Builder (Theme Exposure + Catalysts + Causation Notice)
// ──────────────────────────────────────────────────────────────────────────

export const FACTOR_COLORS = Object.freeze({
  momoRs: "#38bdf8",
  efficiency: "#a78bfa",
  liquidity: "#fbbf24",
  themeBonus: "#4ade80",
});

export const EMA_TIER_COLORS = Object.freeze({
  Leading: "#4ade80",
  Mediocre: "#94a3b8",
  Lagging: "#f87171",
});

export const EMA_PILL_COLORS = Object.freeze({
  "10": "#a78bfa",
  "20": "#38bdf8",
  "50": "#fbbf24",
});

const LEHMER_FACT = [6, 2, 1, 1]; // 3!, 2!, 1!, 0!
const LOG10_25 = Math.log10(25);
const LOG10_2000 = Math.log10(2000);
const LOG10_200 = Math.log10(200);

function toFinite(v) {
  if (v == null || v === "" || typeof v === "boolean") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toFinitePos(v) {
  const n = toFinite(v);
  return n != null && n > 0 ? n : null;
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function round1(v) {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 : null;
}

function round2(v) {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
}

function round4(v) {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10000) / 10000 : null;
}

function getMapOrObj(col, key) {
  if (!col || !key) return null;
  if (col instanceof Map) return col.get(key) ?? null;
  return Object.prototype.hasOwnProperty.call(col, key) ? col[key] : null;
}

/**
 * Normalize a bar's date/timestamp field (`date`, `d`, or `t`) into `YYYY-MM-DD`,
 * or `null` when unavailable.
 */
function normalizeBarDate(bar) {
  if (!bar || typeof bar !== "object") return null;
  const raw = bar.date ?? bar.d ?? bar.t ?? null;
  if (raw == null) return null;

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString().slice(0, 10);
    }
    return null;
  }

  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = Math.abs(raw) > 1e11 ? raw : raw * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }

  return null;
}

/**
 * Extract chronological valid daily `{ date, close }` points from OHLC bars
 * supporting `{ close, date }`, `{ c, d }`, or `{ c, t }`.
 * Sorts oldest -> newest when dates are present.
 */
function extractDailySeries(bars, { requireDate = false } = {}) {
  if (!Array.isArray(bars) || bars.length === 0) return [];

  const points = [];
  let hasAnyDate = false;
  let allDated = true;
  let needsSort = false;
  let prevDate = null;

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!b || typeof b !== "object") continue;
    const close = toFinitePos(b.close ?? b.c);
    if (close == null) continue;

    const date = normalizeBarDate(b);
    if (requireDate && !date) continue;

    if (date) {
      hasAnyDate = true;
      if (prevDate != null && date < prevDate) {
        needsSort = true;
      }
      prevDate = date;
    } else {
      allDated = false;
    }

    points.push({ date, close, idx: i });
  }

  if (needsSort && hasAnyDate) {
    points.sort((a, b) => {
      if (a.date && b.date) {
        const cmp = a.date.localeCompare(b.date);
        if (cmp !== 0) return cmp;
      } else if (a.date) {
        return -1;
      } else if (b.date) {
        return 1;
      }
      return a.idx - b.idx;
    });
  }

  // Deduplicate identical calendar dates when all bars are dated (keep latest bar)
  if (allDated && points.length > 1) {
    const deduped = [];
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      if (deduped.length > 0 && deduped[deduped.length - 1].date === pt.date) {
        deduped[deduped.length - 1] = pt;
      } else {
        deduped.push(pt);
      }
    }
    return deduped;
  }

  return points;
}

/**
 * Compute exact 1-decimal percentages for 3 buckets summing strictly to 100.0
 * using largest-remainder rounding in tenths of a percent.
 */
function pctTriple100(c0, c1, c2) {
  const total = c0 + c1 + c2;
  if (total <= 0) return [0, 0, 0];

  const counts = [c0, c1, c2];
  const raw = counts.map((c) => (c / total) * 1000);
  const floors = raw.map((v) => Math.floor(v));
  let rem = 1000 - (floors[0] + floors[1] + floors[2]);

  const order = [0, 1, 2].sort((a, b) => (raw[b] - floors[b]) - (raw[a] - floors[a]));
  for (let i = 0; i < order.length && rem > 0; i++) {
    floors[order[i]] += 1;
    rem -= 1;
  }

  return [
    +(floors[0] / 10).toFixed(1),
    +(floors[1] / 10).toFixed(1),
    +(floors[2] / 10).toFixed(1),
  ];
}

/**
 * Compute Kaufman Efficiency Ratio over the last `period` steps of `closes`.
 */
function calcKaufmanEr(closes, period) {
  const n = closes.length - 1;
  const start = n - period;
  const netSigned = closes[n] - closes[start];
  const netAbs = Math.abs(netSigned);

  let path = 0;
  for (let i = start + 1; i <= n; i++) {
    path += Math.abs(closes[i] - closes[i - 1]);
  }

  const ker = path > 1e-12 ? clamp(netAbs / path, 0, 1) : 0;
  return { ker, netSigned };
}

/**
 * Compute Trend Efficiency using exact Kaufman Efficiency Ratio (20d/40d blend)
 * from daily OHLC bars, with an instant stock-field proxy fallback when bars
 * are unavailable or too short.
 *
 * @param {Array<object>|null} bars
 * @param {object|null} [stock]
 * @param {{ lookback?: number }} [opts]
 * @returns {{
 *   score: number,
 *   factorPts: number,
 *   ker20: number|null,
 *   ker40: number|null,
 *   direction: "up"|"down"|"flat",
 *   tier: "Smooth"|"Orderly"|"Choppy",
 *   source: "ohlc"|"proxy",
 * }}
 */
export function computeTrendEfficiency(bars, stock = null, { lookback = 20 } = {}) {
  const lb = Math.max(2, Math.floor(toFinite(lookback) ?? 20));
  const series = extractDailySeries(bars);

  if (series.length >= lb + 1) {
    const closes = series.map((p) => p.close);
    const { ker: ker20, netSigned } = calcKaufmanEr(closes, lb);

    let ker40 = null;
    let blended = ker20;
    if (closes.length >= 41) {
      ker40 = calcKaufmanEr(closes, 40).ker;
      blended = 0.65 * ker20 + 0.35 * ker40;
    }

    const direction = netSigned > 0 ? "up" : netSigned < 0 ? "down" : "flat";
    const score =
      direction === "down"
        ? Math.min(40, Math.round(blended * 55))
        : clamp(Math.round(blended * 100), 0, 100);

    const tier = score >= 65 ? "Smooth" : score >= 45 ? "Orderly" : "Choppy";
    const factorPts = +clamp(score * 0.25, 0, 25).toFixed(2);

    return {
      score,
      factorPts,
      ker20: +ker20.toFixed(3),
      ker40: ker40 != null ? +ker40.toFixed(3) : null,
      direction,
      tier,
      source: "ohlc",
    };
  }

  // Proxy fallback from core stock fields when daily OHLC bars are missing or short.
  // Calibrated conservatively to real 20d/40d Kaufman KER medians (~20–45 for typical
  // uptrends, capped at 55) so unhydrated rows never artificially leapfrog real-candle leaders.
  const r1m = toFinite(stock?.return_1m);
  const r3m = toFinite(stock?.return_3m);
  const adr = toFinitePos(stock?.adr20 ?? stock?.adr_pct);
  const off52 = toFinite(stock?.off_52w_high ?? stock?.pct_from_high);
  const emaStackFlag = stock?.ema_stack;

  let raw = 20;
  if (off52 != null) {
    raw += off52 >= -5 ? 8 : off52 >= -12 ? 4 : off52 < -25 ? -6 : 0;
  }
  if (r3m != null && r3m > 0) {
    raw += clamp(r3m / 10, 0, 7);
  }

  // EMA stack alignment bonus / penalty
  if (emaStackFlag === true || emaStackFlag === 1) {
    raw += 8;
  } else if (typeof emaStackFlag === "number" && Number.isFinite(emaStackFlag)) {
    if (emaStackFlag > 0) raw += Math.min(8, emaStackFlag * 2.5);
    else if (emaStackFlag < 0) raw -= 6;
  } else if (typeof emaStackFlag === "string") {
    const lower = emaStackFlag.toLowerCase();
    if (lower.includes("10>20>50") || lower.includes("lead") || lower.includes("bull")) {
      raw += 8;
    } else if (lower.includes("50>20>10") || lower.includes("lag") || lower.includes("bear")) {
      raw -= 6;
    }
  }

  // Return-per-ADR directional consistency
  let direction = "flat";
  if (r1m != null) {
    direction = r1m > 0 ? "up" : r1m < 0 ? "down" : "flat";
    if (r1m > 0) {
      const normMove = adr != null ? r1m / (adr * 4.5) : r1m / 20;
      raw += clamp(normMove * 9, 0, 12);
    } else if (r1m < 0) {
      raw += Math.max(-10, r1m * 0.35);
    }
  }

  let score = Math.round(clamp(raw, 10, 55));
  if (direction === "down") {
    score = Math.min(28, score);
  }

  const tier = score >= 65 ? "Smooth" : score >= 45 ? "Orderly" : "Choppy";
  const factorPts = +clamp(score * 0.25, 0, 25).toFixed(2);

  return {
    score,
    factorPts,
    ker20: null,
    ker40: null,
    direction,
    tier,
    source: "proxy",
  };
}

/**
 * Compute standard SMA-seeded EMA series for `closes` with period `p`.
 * Entries before index `p - 1` are `null`.
 */
function computeEmaSeries(closes, period) {
  const n = closes.length;
  const out = new Array(n).fill(null);
  if (n < period) return out;

  let sum = 0;
  for (let i = 0; i < period; i++) sum += closes[i];
  let ema = sum / period;
  out[period - 1] = ema;

  const k = 2 / (period + 1);
  const oneMinusK = 1 - k;
  for (let i = period; i < n; i++) {
    ema = closes[i] * k + ema * oneMinusK;
    out[i] = ema;
  }
  return out;
}

/**
 * Exact 4! = 24-state EMA alignment classifier for Price, EMA10, EMA20, EMA50.
 *
 * Rank #1 = Price > 10 > 20 > 50 (perfect uptrend)
 * Rank #24 = 50 > 20 > 10 > Price (perfect downtrend)
 *
 * @param {Array<object>|null} bars
 * @param {object|null} [stock]
 * @param {number|null} [livePrice]
 * @returns {{
 *   tier: "Leading"|"Mediocre"|"Lagging",
 *   order: Array<"10"|"20"|"50">,
 *   label: string,
 *   emaRank24: number|null,
 *   ema10Up3d: boolean|null,
 *   ema10: number|null,
 *   ema20: number|null,
 *   ema50: number|null,
 *   price: number|null,
 *   source: "ohlc"|"proxy",
 * }}
 */
export function classifyEmaStack(bars, stock = null, livePrice = null) {
  const series = extractDailySeries(bars);
  const validLive = toFinitePos(livePrice);

  let price = null;
  let ema10 = null;
  let ema20 = null;
  let ema50 = null;
  let ema10Up3d = null;
  let source = "proxy";

  if (series.length >= 50) {
    const closes = series.map((p) => p.close);
    if (validLive != null) {
      closes[closes.length - 1] = validLive;
    }

    const ema10Arr = computeEmaSeries(closes, 10);
    const ema20Arr = computeEmaSeries(closes, 20);
    const ema50Arr = computeEmaSeries(closes, 50);

    const last = closes.length - 1;
    price = closes[last];
    ema10 = ema10Arr[last];
    ema20 = ema20Arr[last];
    ema50 = ema50Arr[last];
    ema10Up3d = ema10Arr[last - 3] != null ? ema10 > ema10Arr[last - 3] : null;
    source = "ohlc";
  } else {
    const px =
      validLive ??
      toFinitePos(stock?.px_live) ??
      toFinitePos(stock?.close) ??
      toFinitePos(stock?.price);
    price = px;

    const fromPct = (pctVal) => {
      const p = toFinite(pctVal);
      if (px == null || p == null) return null;
      const denom = 1 + p / 100;
      return denom > 0 ? px / denom : null;
    };

    ema10 =
      toFinitePos(stock?.ema10_lvl) ??
      fromPct(stock?.ema10_pct) ??
      fromPct(stock?.ema8_pct);

    ema20 =
      toFinitePos(stock?.ema20_lvl) ??
      fromPct(stock?.ema20_pct) ??
      toFinitePos(stock?.sma20_lvl) ??
      fromPct(stock?.sma20_pct);

    ema50 =
      toFinitePos(stock?.ema50_lvl) ??
      fromPct(stock?.ema50_pct) ??
      toFinitePos(stock?.sma50_lvl) ??
      fromPct(stock?.sma50_pct);

    ema10Up3d = null;
    source = "proxy";
  }

  if (price == null || ema10 == null || ema20 == null || ema50 == null) {
    return {
      tier: "Mediocre",
      order: [],
      label: "—",
      emaRank24: null,
      ema10Up3d,
      ema10: round4(ema10),
      ema20: round4(ema20),
      ema50: round4(ema50),
      price: round4(price),
      source,
    };
  }

  // Order the 3 EMAs descending by value (tie-break: 10, 20, 50)
  const emaItems = [
    { key: "10", w: 1, v: ema10 },
    { key: "20", w: 2, v: ema20 },
    { key: "50", w: 3, v: ema50 },
  ].sort((a, b) => b.v - a.v || a.w - b.w);

  const order = emaItems.map((x) => x.key);
  const label = order.join(">");

  let tier = "Mediocre";
  if (ema10 > ema20 && ema20 > ema50) {
    tier = "Leading";
  } else if (ema50 > ema20 && ema20 > ema10) {
    tier = "Lagging";
  }

  // Exact 4! = 24 permutation rank via Lehmer code + 1
  // Priority weights: P=0, 10=1, 20=2, 50=3
  // Sorted descending by value -> ["P","10","20","50"] is #1, ["50","20","10","P"] is #24
  const perm = [
    { w: 0, v: price },
    { w: 1, v: ema10 },
    { w: 2, v: ema20 },
    { w: 3, v: ema50 },
  ]
    .sort((a, b) => b.v - a.v || a.w - b.w)
    .map((x) => x.w);

  let lehmer = 0;
  for (let i = 0; i < 4; i++) {
    let smallerRight = 0;
    for (let j = i + 1; j < 4; j++) {
      if (perm[j] < perm[i]) smallerRight++;
    }
    lehmer += smallerRight * LEHMER_FACT[i];
  }
  const emaRank24 = lehmer + 1;

  return {
    tier,
    order,
    label,
    emaRank24,
    ema10Up3d,
    ema10: round4(ema10),
    ema20: round4(ema20),
    ema50: round4(ema50),
    price: round4(price),
    source,
  };
}

/**
 * Build historical daily EMA stack breadth (Leading / Mediocre / Lagging %)
 * across a universe of tickers in a single O(N) pass per ticker, aligned
 * with QQQ closes by `YYYY-MM-DD`.
 *
 * @param {Map<string, Array<object>>|Record<string, Array<object>>} ohlcByTicker
 * @param {Array<object>} [qqqBars]
 * @param {{ maxDays?: number }} [opts]
 * @returns {{
 *   series: Array<{
 *     date: string,
 *     leadingPct: number,
 *     mediocrePct: number,
 *     laggingPct: number,
 *     leadingCount: number,
 *     mediocreCount: number,
 *     laggingCount: number,
 *     total: number,
 *     qqqClose: number|null,
 *   }>,
 *   latest: object|null,
 *   tickerCount: number,
 * }}
 */
export function buildEmaBreadthSeries(ohlcByTicker, qqqBars = [], { maxDays = 250 } = {}) {
  const entries =
    ohlcByTicker instanceof Map
      ? [...ohlcByTicker.entries()]
      : ohlcByTicker && typeof ohlcByTicker === "object"
        ? Object.entries(ohlcByTicker)
        : [];

  const buckets = new Map();
  let tickerCount = 0;

  const k10 = 2 / 11;
  const k20 = 2 / 21;
  const k50 = 2 / 51;

  for (let e = 0; e < entries.length; e++) {
    const [, bars] = entries[e];
    const pts = extractDailySeries(bars, { requireDate: true });
    if (pts.length < 50) continue;

    tickerCount++;

    let sum10 = 0;
    let sum20 = 0;
    let sum50 = 0;
    let ema10 = 0;
    let ema20 = 0;
    let ema50 = 0;

    for (let i = 0; i < pts.length; i++) {
      const c = pts[i].close;

      if (i < 10) {
        sum10 += c;
        if (i === 9) ema10 = sum10 / 10;
      } else {
        ema10 = c * k10 + ema10 * (1 - k10);
      }

      if (i < 20) {
        sum20 += c;
        if (i === 19) ema20 = sum20 / 20;
      } else {
        ema20 = c * k20 + ema20 * (1 - k20);
      }

      if (i < 50) {
        sum50 += c;
        if (i === 49) ema50 = sum50 / 50;
      } else {
        ema50 = c * k50 + ema50 * (1 - k50);
      }

      if (i >= 49) {
        const date = pts[i].date;
        let bucket = buckets.get(date);
        if (!bucket) {
          bucket = { leadingCount: 0, mediocreCount: 0, laggingCount: 0, total: 0 };
          buckets.set(date, bucket);
        }

        if (ema10 > ema20 && ema20 > ema50) {
          bucket.leadingCount++;
        } else if (ema50 > ema20 && ema20 > ema10) {
          bucket.laggingCount++;
        } else {
          bucket.mediocreCount++;
        }
        bucket.total++;
      }
    }
  }

  // Index QQQ closes by YYYY-MM-DD
  const qqqByDate = new Map();
  const qqqPts = extractDailySeries(qqqBars, { requireDate: true });
  for (let i = 0; i < qqqPts.length; i++) {
    qqqByDate.set(qqqPts[i].date, round2(qqqPts[i].close));
  }

  const minTotal = tickerCount >= 10 ? Math.max(3, Math.floor(tickerCount * 0.4)) : 1;
  const dates = [...buckets.keys()].sort((a, b) => a.localeCompare(b));

  const rawSeries = [];
  for (let i = 0; i < dates.length; i++) {
    const date = dates[i];
    const b = buckets.get(date);
    if (b.total < minTotal) continue;

    const [leadingPct, mediocrePct, laggingPct] = pctTriple100(
      b.leadingCount,
      b.mediocreCount,
      b.laggingCount
    );

    rawSeries.push({
      date,
      leadingPct,
      mediocrePct,
      laggingPct,
      leadingCount: b.leadingCount,
      mediocreCount: b.mediocreCount,
      laggingCount: b.laggingCount,
      total: b.total,
      qqqClose: qqqByDate.has(date) ? qqqByDate.get(date) : null,
    });
  }

  const limit = Math.max(1, Math.floor(toFinite(maxDays) ?? 250));
  const series = rawSeries.length > limit ? rawSeries.slice(-limit) : rawSeries;
  const latest = series.length > 0 ? series[series.length - 1] : null;

  return {
    series,
    latest,
    tickerCount,
  };
}

/**
 * Enrich and rank liquid leader rows with Trend Efficiency, 24-state EMA Stack,
 * and 4-factor Quant vs. Theme-Adjusted composite scores.
 *
 * Guardrails:
 *   - `roc2 <= -15` zeroes `themeBonusPts` (`rocPenaltyApplied = true`) so
 *     rolling-over sectors cannot inflate broken leaders.
 *   - `emaStack.tier === "Lagging"` applies a 25% haircut to `finalScore`.
 *
 * @param {Array<object>} rows
 * @param {{ ohlcByTicker?: Map<string, Array<object>>|Record<string, Array<object>>|null }} [opts]
 * @returns {{
 *   rows: Array<object>,
 *   summary: {
 *     total: number,
 *     leadingCount: number,
 *     mediocreCount: number,
 *     laggingCount: number,
 *     leadingPct: number,
 *     mediocrePct: number,
 *     laggingPct: number,
 *     avgEfficiency: number|null,
 *   },
 * }}
 */
export function rankLiquidLeaders(rows, { ohlcByTicker = null } = {}) {
  const input = Array.isArray(rows) ? rows : [];
  if (input.length === 0) {
    return {
      rows: [],
      summary: {
        total: 0,
        leadingCount: 0,
        mediocreCount: 0,
        laggingCount: 0,
        leadingPct: 0,
        mediocrePct: 0,
        laggingPct: 0,
        avgEfficiency: null,
      },
    };
  }

  const enriched = input.map((row) => {
    const r = row && typeof row === "object" ? row : {};
    const stock = r.stock && typeof r.stock === "object" ? r.stock : r;
    const ticker = r.ticker || r.t || stock.ticker || "";
    const bars = getMapOrObj(ohlcByTicker, ticker);
    const livePrice =
      toFinitePos(r.px) ??
      toFinitePos(r.price) ??
      toFinitePos(stock.px_live) ??
      toFinitePos(stock.close) ??
      toFinitePos(stock.price);

    const efficiency = computeTrendEfficiency(bars, stock);
    const emaStack = classifyEmaStack(bars, stock, livePrice);

    // 1. Tape + RS factor (0..30) — blends structural RS with live ZVR/Thrust/CR when intraday quotes present
    const rs = toFinite(r.rs) ?? toFinite(stock.rs_rank) ?? toFinite(stock.rs);
    const off52 = toFinite(r.off52) ?? toFinite(stock.off_52w_high) ?? toFinite(stock.pct_from_high);
    const r3m = toFinite(r.r3m) ?? toFinite(r.return_3m) ?? toFinite(stock.return_3m) ?? toFinite(stock.r3m);
    const chg = toFinite(r.chg);
    const zvr = toFinite(r.zvr);
    const cr = toFinite(r.cr);
    const adr = toFinitePos(r.adr) ?? toFinitePos(stock.adr20 ?? stock.adr_pct) ?? 4.0;
    const hasLiveTape = chg != null && zvr != null;

    let momoRsPts = 0;
    if (hasLiveTape) {
      const rsPts = rs != null && rs >= 50 ? clamp(((rs - 50) / 49) * 12, 0, 12) : 0;
      const off52Pts = off52 != null && off52 >= -15 ? clamp(((off52 + 15) / 15) * 4, 0, 4) : 0;
      const r3mPts = r3m != null && r3m > 0 ? clamp((r3m / 60) * 2, 0, 2) : 0;

      let liveTapePts = 0;
      const isSquat = chg < -0.5 || (cr != null && cr < 30);
      if (!isSquat) {
        const thrust = (chg / Math.max(adr, 1.5)) * zvr;
        const thrPts = thrust > 0 ? clamp((Math.min(thrust, 3.0) / 3.0) * 6, 0, 6) : 0;
        const volPts = zvr >= 2.0 ? 3 : zvr >= 1.3 ? 2 : zvr >= 1.0 ? 1 : 0;
        const crPts = chg >= 0 && cr != null ? (cr >= 75 ? 3 : cr >= 55 ? 1.5 : 0) : 0;
        liveTapePts = clamp(thrPts + volPts + crPts, 0, 12);
      }
      momoRsPts = +clamp(rsPts + off52Pts + r3mPts + liveTapePts, 0, 30).toFixed(2);
    } else {
      const rsPts = rs != null && rs >= 70 ? clamp(((rs - 70) / 30) * 16, 0, 16) : 0;
      const off52Pts = off52 != null && off52 >= -15 ? clamp(((off52 + 15) / 15) * 8, 0, 8) : 0;
      const r3mPts = r3m != null && r3m > 0 ? clamp((r3m / 60) * 6, 0, 6) : 0;
      momoRsPts = +clamp(rsPts + off52Pts + r3mPts, 0, 30).toFixed(2);
    }

    // 2. Trend Efficiency factor (0..20)
    const efficiencyPts = +clamp(efficiency.score * 0.2, 0, 20).toFixed(2);

    // 3. Institutional DNA factor (0..25): Liquidity (0..15) + Structure/EMA/Fresh/PP (0..10)
    const advM =
      toFinite(r.advM) ??
      (toFinite(stock.avg_dollar_vol_raw) != null ? stock.avg_dollar_vol_raw / 1e6 : null);
    const mcapB =
      toFinite(r.mcapB) ??
      (toFinite(stock.market_cap_raw) != null ? stock.market_cap_raw / 1e9 : null);

    let advPts = 0;
    if (advM != null && advM > 0) {
      if (advM >= 25) {
        advPts = clamp(3 + ((Math.log10(advM) - LOG10_25) / (LOG10_2000 - LOG10_25)) * 6, 3, 9);
      } else {
        advPts = clamp((Math.log10(Math.max(1, advM)) / LOG10_25) * 3, 0, 3);
      }
    }

    let mcapPts = 0;
    if (mcapB != null && mcapB > 0) {
      if (mcapB >= 1) {
        mcapPts = clamp(1.5 + (Math.log10(mcapB) / LOG10_200) * 4.5, 1.5, 6);
      } else {
        mcapPts = clamp(mcapB * 1.5, 0, 1.5);
      }
    }

    const emaPts = emaStack.tier === "Leading" ? 5 : emaStack.tier === "Mediocre" ? 2 : 0;
    const freshPts = (off52 != null && off52 >= -8) || r.isFresh ? 3 : (off52 != null && off52 >= -15 ? 1.5 : 0);
    const ppCount = toFinite(r.ppCount ?? stock.pp_count_30d) ?? 0;
    const ppPts = ppCount >= 2 ? 2 : ppCount >= 1 ? 1 : 0;

    const liquidityPts = +clamp(advPts + mcapPts + emaPts + freshPts + ppPts, 0, 25).toFixed(2);

    // 4. Theme / Layer Bonus (0..25) with ROC² <= -15 Rollover Guardrail
    const layerRs = toFinite(r.layerRs) ?? toFinite(r.layerRank) ?? toFinite(r.layerNow) ?? toFinite(r.layerObj?.now);
    const roc2 = toFinite(r.roc2) ?? toFinite(r.layerRoc2) ?? resolveLayerRoc2(r.layerObj || (typeof r.layer === "object" ? r.layer : null));

    const baseThemePts = layerRs != null ? clamp(layerRs / 100, 0, 1) * 20 : 0;
    let rocBoost = 0;
    if (roc2 != null) {
      if (roc2 >= 10) rocBoost = 5;
      else if (roc2 >= 0) rocBoost = 2.5;
    }

    let rocPenaltyApplied = false;
    let rawThemeBonus = clamp(baseThemePts + rocBoost, 0, 25);
    if (roc2 != null && roc2 <= -15) {
      rawThemeBonus = 0;
      rocPenaltyApplied = true;
    }
    const themeBonusPts = +rawThemeBonus.toFixed(2);

    // Composite Scores
    const quantScore = +clamp(momoRsPts + efficiencyPts + liquidityPts, 0, 75).toFixed(2);
    let rawFinal = clamp(quantScore + themeBonusPts, 0, 100);
    let laggingHaircutApplied = false;
    if (emaStack.tier === "Lagging") {
      rawFinal *= 0.75;
      laggingHaircutApplied = true;
    }
    const finalScore = +clamp(rawFinal, 0, 100).toFixed(2);

    return {
      ...r,
      efficiency,
      emaStack,
      factorScore: {
        momoRsPts,
        efficiencyPts,
        liquidityPts,
        themeBonusPts,
        quantScore,
        finalScore,
        rocPenaltyApplied,
        laggingHaircutApplied,
        quantRank: null,
        finalRank: null,
        rankDelta: null,
      },
      _sortRs: rs ?? -1,
      _sortTicker: String(ticker),
    };
  });

  // Assign Quant Rank (1..N sorted by quantScore desc)
  const byQuant = [...enriched].sort(
    (a, b) =>
      b.factorScore.quantScore - a.factorScore.quantScore ||
      b.factorScore.finalScore - a.factorScore.finalScore ||
      b._sortRs - a._sortRs ||
      a._sortTicker.localeCompare(b._sortTicker)
  );
  byQuant.forEach((item, idx) => {
    item.factorScore.quantRank = idx + 1;
  });

  // Assign Final Rank (1..N sorted by finalScore desc)
  const byFinal = [...enriched].sort(
    (a, b) =>
      b.factorScore.finalScore - a.factorScore.finalScore ||
      b.factorScore.quantScore - a.factorScore.quantScore ||
      b._sortRs - a._sortRs ||
      a._sortTicker.localeCompare(b._sortTicker)
  );
  byFinal.forEach((item, idx) => {
    item.factorScore.finalRank = idx + 1;
    item.factorScore.rankDelta = item.factorScore.quantRank - item.factorScore.finalRank;
  });

  let leadingCount = 0;
  let mediocreCount = 0;
  let laggingCount = 0;
  let effSum = 0;

  const enrichedRows = byFinal.map((item) => {
    const { _sortRs, _sortTicker, ...clean } = item;
    if (clean.emaStack.tier === "Leading") leadingCount++;
    else if (clean.emaStack.tier === "Lagging") laggingCount++;
    else mediocreCount++;

    effSum += clean.efficiency.score;

    return {
      ...clean,
      quantRank: clean.factorScore.quantRank,
      finalRank: clean.factorScore.finalRank,
      rankDelta: clean.factorScore.rankDelta,
    };
  });

  const total = enrichedRows.length;
  const [leadingPct, mediocrePct, laggingPct] = pctTriple100(
    leadingCount,
    mediocreCount,
    laggingCount
  );

  return {
    rows: enrichedRows,
    summary: {
      total,
      leadingCount,
      mediocreCount,
      laggingCount,
      leadingPct,
      mediocrePct,
      laggingPct,
      avgEfficiency: total > 0 ? round1(effSum / total) : null,
    },
  };
}

/**
 * Compute Druckenmiller ROC² for a layer object when `layer.roc2` isn't already attached.
 */
function resolveLayerRoc2(layer) {
  if (!layer || typeof layer !== "object") return null;
  const explicit = toFinite(layer.roc2);
  if (explicit != null) return explicit;

  const now = toFinite(layer.now);
  let w1 = toFinite(layer.w1);
  let w2 = toFinite(layer.w2);
  if ((w1 == null || w2 == null) && Array.isArray(layer.hist) && layer.hist.length >= 11) {
    const clean = layer.hist.filter((v) => typeof v === "number" && Number.isFinite(v));
    if (clean.length >= 11) {
      if (w1 == null) w1 = clean[clean.length - 6];
      if (w2 == null) w2 = clean[clean.length - 11];
    }
  }
  if (now == null || w1 == null || w2 == null) return null;
  const v1 = Math.round((now - w1) * 10) / 10;
  const v0 = Math.round((w1 - w2) * 10) / 10;
  return Math.round((v1 - v0) * 10) / 10;
}

/**
 * Find the best matching layer object from `layers` for a theme string or object.
 */
function matchLayerForTheme(themeRef, layers, ticker = null) {
  if (!Array.isArray(layers) || layers.length === 0 || !themeRef) return null;

  const refObj = typeof themeRef === "object" ? themeRef : null;
  const refTheme = typeof themeRef === "string" ? themeRef.trim() : String(refObj?.theme ?? "").trim();
  const refLayer = refObj ? String(refObj.name ?? refObj.layer ?? "").trim() : "";
  const refKey = refObj ? String(refObj.key ?? "").trim() : "";
  const refThemeId = refObj ? String(refObj.themeId ?? "").trim() : "";

  const norm = (s) => String(s || "").trim().toLowerCase();
  const nTheme = norm(refTheme);
  const nLayer = norm(refLayer);
  const nKey = norm(refKey);
  const nThemeId = norm(refThemeId);

  const candidates = [];
  for (let i = 0; i < layers.length; i++) {
    const L = layers[i];
    if (!L || typeof L !== "object") continue;

    let matchScore = 0;
    if (nKey && norm(L.key) === nKey) matchScore = 100;
    else if (nTheme && nLayer && norm(L.theme) === nTheme && norm(L.name ?? L.layer) === nLayer) matchScore = 95;
    else if (nThemeId && norm(L.themeId) === nThemeId && (!nLayer || norm(L.name ?? L.layer) === nLayer)) matchScore = 90;
    else if (nTheme && norm(L.name ?? L.layer) === nTheme) matchScore = 80;
    else if (nTheme && norm(L.theme) === nTheme) matchScore = 70;
    else if (nTheme && norm(L.themeId) === nTheme) matchScore = 60;

    if (matchScore > 0) {
      const hasTicker =
        ticker &&
        Array.isArray(L.tickers) &&
        L.tickers.includes(ticker);
      candidates.push({
        layer: L,
        matchScore: matchScore + (hasTicker ? 15 : 0),
        now: toFinite(L.now) ?? -1,
      });
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.matchScore - a.matchScore || b.now - a.now);
  return candidates[0].layer;
}

function buildThemeExposure(themeRef, layers, ticker, exposure) {
  if (!themeRef) return null;

  const isObj = typeof themeRef === "object";
  const matched = matchLayerForTheme(themeRef, layers, ticker);
  const merged = matched && isObj ? { ...matched, ...themeRef } : (matched || (isObj ? themeRef : null));

  const theme =
    merged?.theme ||
    (typeof themeRef === "string" ? themeRef.trim() : null) ||
    merged?.themeId ||
    "—";
  const layer =
    merged?.name ||
    merged?.layer ||
    (typeof themeRef === "string" && matched ? matched.name || matched.layer : null) ||
    "—";
  const rawRank = toFinite(merged?.now) ?? toFinite(merged?.layerRank) ?? toFinite(merged?.layerRs);
  const layerRank = rawRank != null ? Math.round(rawRank) : null;
  const layerSt = merged?.st ?? merged?.layerSt ?? null;
  const roc2 = resolveLayerRoc2(merged);

  return {
    theme,
    layer,
    layerRank,
    layerSt,
    roc2,
    exposure,
  };
}

function normalizeCatalyst(item) {
  if (!item) return null;
  if (typeof item === "string") {
    const title = item.trim();
    return title ? { title, source: null, date: null, url: null } : null;
  }
  if (typeof item !== "object") return null;

  const rawTitle = item.title ?? item.headline ?? item.text ?? item.summary ?? "";
  const title = typeof rawTitle === "string" ? rawTitle.trim() : "";
  if (!title) return null;

  const rawSource = item.source ?? item.publisher ?? item.site ?? item.provider ?? null;
  const source = typeof rawSource === "string" && rawSource.trim() ? rawSource.trim() : null;

  const rawDate = item.date ?? item.publishedDate ?? item.published ?? item.datetime ?? item.time ?? null;
  let date = null;
  if (typeof rawDate === "string" && rawDate.trim()) {
    date = rawDate.trim();
  } else if (typeof rawDate === "number" && Number.isFinite(rawDate)) {
    const ms = Math.abs(rawDate) > 1e11 ? rawDate : rawDate * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) date = d.toISOString().slice(0, 10);
  }

  const rawUrl = item.url ?? item.link ?? null;
  const url = typeof rawUrl === "string" && rawUrl.trim() ? rawUrl.trim() : null;

  return { title, source, date, url };
}

/**
 * Build a unified Liquid Leader Dossier containing firmographic metadata,
 * primary & secondary theme exposures (Direct vs Adjacent), quantitative
 * efficiency / EMA stack / factor scores, normalized recent catalysts, and
 * the mandatory non-causation disclaimer.
 *
 * @param {{
 *   stock?: object|null,
 *   tickerLayer?: object|null,
 *   layers?: Array<object>,
 *   news?: Array<object|string>,
 *   efficiency?: object|null,
 *   emaStack?: object|null,
 *   factorScore?: object|null,
 * }} params
 */
export function buildLeaderDossier({
  stock,
  tickerLayer = null,
  layers = [],
  news = [],
  efficiency = null,
  emaStack = null,
  factorScore = null,
  stopExt = null,
} = {}) {
  const s = stock && typeof stock === "object" ? stock : {};
  const ticker = s.ticker || null;
  const stockThemes = Array.isArray(s.themes) ? s.themes.filter(Boolean) : [];

  let primaryTheme = null;
  let secondarySource = [];

  if (tickerLayer) {
    primaryTheme = buildThemeExposure(tickerLayer, layers, ticker, "Direct");
    secondarySource = stockThemes;
  } else if (stockThemes.length > 0) {
    primaryTheme = buildThemeExposure(stockThemes[0], layers, ticker, "Direct");
    secondarySource = stockThemes.slice(1);
  }

  const seenThemeKeys = new Set();
  if (primaryTheme) {
    seenThemeKeys.add(primaryTheme.theme.toLowerCase());
    if (primaryTheme.layer && primaryTheme.layer !== "—") {
      seenThemeKeys.add(`${primaryTheme.theme.toLowerCase()}|${primaryTheme.layer.toLowerCase()}`);
    }
  }

  const secondaryThemes = [];
  for (let i = 0; i < secondarySource.length; i++) {
    const entry = buildThemeExposure(secondarySource[i], layers, ticker, "Adjacent");
    if (!entry) continue;
    const themeKey = entry.theme.toLowerCase();
    const pairKey = `${themeKey}|${String(entry.layer || "—").toLowerCase()}`;
    if (seenThemeKeys.has(pairKey) || (entry.layer === "—" && seenThemeKeys.has(themeKey))) {
      continue;
    }
    if (primaryTheme && themeKey === primaryTheme.theme.toLowerCase() && (entry.layer === "—" || entry.layer.toLowerCase() === String(primaryTheme.layer || "").toLowerCase())) {
      continue;
    }
    seenThemeKeys.add(pairKey);
    seenThemeKeys.add(themeKey);
    secondaryThemes.push(entry);
  }

  // Normalize & deduplicate up to 6 recent catalysts from `news` and `stock.pipelineNews`
  const rawNews = [
    ...(Array.isArray(news) ? news : []),
    ...(Array.isArray(s.pipelineNews) ? s.pipelineNews : []),
    ...(Array.isArray(s._newsPipe) ? s._newsPipe : []),
  ];
  const catalysts = [];
  const seenTitles = new Set();
  for (let i = 0; i < rawNews.length && catalysts.length < 6; i++) {
    const cat = normalizeCatalyst(rawNews[i]);
    if (!cat) continue;
    const key = cat.title.toLowerCase();
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);
    catalysts.push(cat);
  }

  const earningsDisplay =
    typeof s.earnings_display === "string" && s.earnings_display.trim()
      ? s.earnings_display.trim()
      : typeof s.earningsDisplay === "string" && s.earningsDisplay.trim()
        ? s.earningsDisplay.trim()
        : null;

  return {
    ticker,
    company: s.company || s.name || "",
    sector: s.sector || null,
    industry: s.industry || null,
    marketCap: toFinite(s.market_cap_raw) ?? toFinite(s.marketCap) ?? null,
    avgDollarVol: toFinite(s.avg_dollar_vol_raw) ?? toFinite(s.avgDollarVol) ?? null,
    earningsDays: toFinite(s.earnings_days) ?? toFinite(s.earningsDays) ?? null,
    earningsDisplay,
    primaryTheme,
    secondaryThemes,
    efficiency,
    emaStack,
    factorScore,
    stopExt,
    catalysts,
    causationNotice: "Price-move causation not verified",
  };
}

/**
 * Multi-Column Equal-Weight Rank Blend:
 * Computes each row's 0–100 percentile rank on every selected numeric column
 * (handling exact ties with average rank; missing values score 0) and returns
 * a Map<row, avgPercentile> so every selected column contributes equally.
 *
 * @param {Array<object>} rows
 * @param {Array<string|{ k: string, d?: number }>} cols
 * @param {(row: object, key: string) => number|null|undefined} getVal
 * @returns {Map<object, number>}
 */
export function computeRankBlendScores(rows, cols, getVal) {
  const out = new Map();
  const list = Array.isArray(rows) ? rows : [];
  const specs = (Array.isArray(cols) ? cols : [])
    .map((c) => (typeof c === "string" ? { k: c, d: -1 } : { k: c?.k, d: c?.d ?? -1 }))
    .filter((c) => Boolean(c.k));

  if (list.length === 0 || specs.length === 0) return out;

  const sums = new Map();
  for (const r of list) sums.set(r, 0);

  for (const { k, d } of specs) {
    const valid = [];
    for (const r of list) {
      const v = toFinite(getVal(r, k));
      if (v != null) valid.push({ r, v });
    }
    const n = valid.length;
    if (n === 0) continue;
    if (n === 1) {
      sums.set(valid[0].r, (sums.get(valid[0].r) || 0) + 100);
      continue;
    }
    // Sort ascending so higher index = higher value; invert when d === 1 (lower is better)
    valid.sort((a, b) => (d === 1 ? b.v - a.v : a.v - b.v));

    let i = 0;
    while (i < n) {
      let j = i;
      while (j + 1 < n && valid[j + 1].v === valid[i].v) j++;
      const avgRank = (i + j) / 2;
      const pct = (avgRank / (n - 1)) * 100;
      for (let t = i; t <= j; t++) {
        sums.set(valid[t].r, (sums.get(valid[t].r) || 0) + pct);
      }
      i = j + 1;
    }
  }

  for (const r of list) {
    out.set(r, +(sums.get(r) / specs.length).toFixed(1));
  }
  return out;
}

/**
 * Preserve a frozen row order while still displaying each row's latest live values
 * (quotes, scores, OHLC efficiency). New tickers entering the list append at the end
 * in their live order; removed tickers drop out cleanly.
 *
 * @param {Array<object>} liveRows
 * @param {Array<string>|null|undefined} pinnedTickers
 * @param {(row: object) => string|null|undefined} [getTicker]
 * @returns {{ rows: Array<object>, orderChanged: boolean }}
 */
export function applyPinnedRowOrder(
  liveRows,
  pinnedTickers,
  getTicker = (r) => r?.ticker ?? r?.t
) {
  const list = Array.isArray(liveRows) ? liveRows : [];
  if (!Array.isArray(pinnedTickers) || pinnedTickers.length === 0 || list.length <= 1) {
    return { rows: list, orderChanged: false };
  }
  const byTicker = new Map();
  for (const r of list) {
    const tk = getTicker(r);
    if (tk != null && !byTicker.has(tk)) byTicker.set(tk, r);
  }
  const ordered = [];
  const placed = new Set();
  for (const tk of pinnedTickers) {
    const row = byTicker.get(tk);
    if (row) {
      ordered.push(row);
      placed.add(tk);
    }
  }
  for (const r of list) {
    const tk = getTicker(r);
    if (!placed.has(tk)) ordered.push(r);
  }
  let orderChanged = false;
  for (let i = 0; i < ordered.length; i++) {
    if (getTicker(ordered[i]) !== getTicker(list[i])) {
      orderChanged = true;
      break;
    }
  }
  return { rows: ordered, orderChanged };
}

/**
 * Compute intraday LoD stop distance (%) and 20d MA extension (× ADR) for
 * instant buy-zone vs. wide-stop / extended triage (AGENTS.md -5.0% hard stop cap).
 *
 * @param {{
 *   px?: number|null,
 *   lod?: number|null,
 *   sma20Pct?: number|null,
 *   ema20?: number|null,
 *   adr?: number|null,
 *   bars?: Array<object>|null,
 * }} params
 */
export function computeStopExtMetrics({
  px = null,
  lod = null,
  sma20Pct = null,
  ema20 = null,
  adr = null,
  bars = null,
} = {}) {
  const price = toFinitePos(px);
  const lastBar = Array.isArray(bars) && bars.length > 0 ? bars[bars.length - 1] : null;
  const barLow = toFinitePos(lastBar?.low ?? lastBar?.l);
  const lodPx = toFinitePos(lod) ?? barLow ?? null;

  let lodStopPct = null;
  if (price != null && lodPx != null && lodPx <= price * 1.002) {
    lodStopPct = round1(Math.max(0, ((price - lodPx) / price) * 100));
  }

  let ext20Pct = null;
  const e20 = toFinitePos(ema20);
  if (price != null && e20 != null) {
    ext20Pct = round1(((price - e20) / e20) * 100);
  } else {
    const s20 = toFinite(sma20Pct);
    if (s20 != null) ext20Pct = round1(s20);
  }

  const effAdr = Math.max(toFinitePos(adr) ?? 4.0, 1.5);
  const ext20Adr = ext20Pct != null ? round1(ext20Pct / effAdr) : null;

  let stopStatus = "unknown";
  if (lodStopPct != null) {
    if (lodStopPct <= 3.5) stopStatus = "tight";
    else if (lodStopPct <= 5.0) stopStatus = "ok";
    else stopStatus = "wide";
  }

  let extStatus = "unknown";
  if (ext20Adr != null) {
    if (ext20Adr < -0.5) extStatus = "below";
    else if (ext20Adr <= 1.5) extStatus = "buyzone";
    else if (ext20Adr <= 2.2) extStatus = "ok";
    else extStatus = "extended";
  }

  const stopOk = lodStopPct == null || lodStopPct <= 5.0;
  const extOk = ext20Adr == null || (ext20Adr >= -0.5 && ext20Adr <= 2.0);
  const actionable = (lodStopPct != null || ext20Adr != null) && stopOk && extOk;

  return {
    lodPx,
    lodStopPct,
    ext20Pct,
    ext20Adr,
    stopStatus,
    extStatus,
    actionable,
  };
}

// Pre-compute ThemePulse universe Factor Score distribution ONCE per (stockMap, tickerLayer)
// so Intraday Movers, Chart Fundamentals, and Leader Dossier share the exact same O(log N)
// ThemePulse-wide percentile (P1–P99).
const _universeFactorScoreDist = new WeakMap();

function upperBoundAsc(sortedAsc, target) {
  let lo = 0;
  let hi = sortedAsc.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedAsc[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function getUniverseFactorScoreDist(stockMap, tickerLayer = null) {
  if (!stockMap || typeof stockMap !== "object") return null;
  const prev = _universeFactorScoreDist.get(stockMap);
  if (prev && prev.tickerLayer === tickerLayer) return prev.sorted;
  const rows = [];
  for (const s of Object.values(stockMap)) {
    if (!s?.ticker) continue;
    const L = tickerLayer?.[s.ticker] || null;
    rows.push({
      t: s.ticker,
      stock: s,
      px: s.px_live ?? s.close ?? s.price ?? null,
      chg: s.chg_live ?? s.change_pct ?? null,
      zvr: s.rel_volume > 0 ? s.rel_volume : null,
      cr: s.closing_range ?? s.cr_pct ?? null,
      adr: s.adr20 ?? s.adr_pct ?? null,
      rs: s.rs_rank ?? null,
      r3m: s.return_3m ?? null,
      off52: s.off_52w_high ?? s.pct_from_high ?? null,
      ppCount: s.pp_count_30d ?? null,
      mcapB: s.market_cap_raw ? s.market_cap_raw / 1e9 : null,
      advM: s.avg_dollar_vol_raw ? s.avg_dollar_vol_raw / 1e6 : null,
      layerObj: L,
      layerRs: L?.now ?? null,
      layerSt: L?.st ?? null,
      roc2: L?.roc2 ?? null,
    });
  }
  const ranked = rankLiquidLeaders(rows);
  const sorted = ranked.rows
    .map((r) => r.factorScore?.finalScore)
    .filter((v) => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);
  _universeFactorScoreDist.set(stockMap, { tickerLayer, sorted });
  return sorted;
}

export function computeFactorScorePercentile(score, stockMap, tickerLayer = null) {
  if (typeof score !== "number" || !Number.isFinite(score)) {
    return { pct: null, total: 0 };
  }
  const sorted = getUniverseFactorScoreDist(stockMap, tickerLayer);
  if (!sorted || sorted.length < 10) return { pct: null, total: sorted?.length || 0 };
  const better = sorted.length - upperBoundAsc(sorted, score);
  const raw = Math.round((1 - better / sorted.length) * 100);
  return {
    pct: Math.min(99, Math.max(1, raw)),
    total: sorted.length,
  };
}

export function factorScorePercentileColor(score, pct, A = {}) {
  if (typeof pct === "number" && Number.isFinite(pct)) {
    if (pct >= 90) return A.green || "#4ade80";
    if (pct >= 75) return A.cyan || "#38bdf8";
    if (pct >= 50) return "#fbbf24";
    if (pct < 30) return A.red || "#f87171";
    return A.textDim || "#cbd5e1";
  }
  if (typeof score !== "number" || !Number.isFinite(score)) return A.textMuted || "#94a3b8";
  if (score >= 70) return A.green || "#4ade80";
  if (score >= 55) return A.cyan || "#38bdf8";
  if (score >= 40) return "#fbbf24";
  return A.textMuted || "#94a3b8";
}

export function evaluateStockFactorScore({
  s,
  q = null,
  layer = null,
  stockMap = null,
  tickerLayer = null,
  bars = null,
  zvr = null,
} = {}) {
  if (!s?.ticker) return null;
  const L = layer || tickerLayer?.[s.ticker] || null;
  const livePx = q?.price ?? q?.last ?? s.px_live ?? s.close ?? s.price ?? null;
  const liveChg = q?.changePct ?? q?.chgPct ?? s.chg_live ?? s.change_pct ?? null;
  const qHigh = q?.high ?? q?.dayHigh ?? null;
  const qLow = q?.low ?? q?.dayLow ?? null;
  const liveCr =
    qHigh != null && qLow != null && qHigh > qLow && livePx != null
      ? Math.round(((livePx - qLow) / (qHigh - qLow)) * 100)
      : (s.closing_range ?? s.cr_pct ?? null);
  const effZvr =
    zvr != null && Number.isFinite(zvr) && zvr > 0
      ? zvr
      : (q?.zvr > 0 ? q.zvr : (s.rel_volume > 0 ? s.rel_volume : null));
  const mcapB = s.market_cap_raw ? s.market_cap_raw / 1e9 : null;
  const advM = s.avg_dollar_vol_raw ? s.avg_dollar_vol_raw / 1e6 : null;
  const singleRanked = rankLiquidLeaders(
    [
      {
        t: s.ticker,
        stock: s,
        px: livePx,
        chg: liveChg,
        zvr: effZvr,
        cr: liveCr,
        adr: s.adr20 ?? s.adr_pct ?? null,
        rs: s.rs_rank ?? null,
        r3m: s.return_3m ?? null,
        off52: s.off_52w_high ?? s.pct_from_high ?? null,
        ppCount: s.pp_count_30d ?? null,
        mcapB,
        advM,
        layerObj: L,
        layerRs: L?.now ?? null,
        layerSt: L?.st ?? null,
        roc2: L?.roc2 ?? null,
      },
    ],
    { ohlcByTicker: Array.isArray(bars) && bars.length ? new Map([[s.ticker, bars]]) : null }
  );
  const factorScore = singleRanked.rows[0]?.factorScore || null;
  const score = factorScore?.finalScore ?? null;
  if (typeof score !== "number" || !Number.isFinite(score)) return null;
  const { pct, total } = computeFactorScorePercentile(score, stockMap, tickerLayer);
  const tip = [
    `ThemePulse Factor Score ${score.toFixed(1)}/100${pct != null ? ` (P${pct} of ${total.toLocaleString()} stocks)` : ""}`,
    `Tape+RS ${(factorScore.momoRs ?? 0).toFixed(1)}/30 · Eff ${(factorScore.efficiency ?? 0).toFixed(1)}/20 · Inst DNA ${(factorScore.liquidity ?? 0).toFixed(1)}/25 · Theme ${(factorScore.themeBonus ?? 0).toFixed(1)}/25`,
    factorScore.rocPenaltyApplied ? "⚠ ROC² Rollover (Theme Bonus = 0)" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return { factorScore, score, pct, total, tip };
}
