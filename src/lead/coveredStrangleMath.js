// Pure Covered Strangle Studio math engine (DOM-free for direct Node testing).
// Combines real daily OHLC technical levels (10/20 EMA, 50/200 SMA, 20d/60d/52w
// support & resistance, ATR14, ±1σ expected move) with live Cboe/Yahoo option
// chains to target optimal short put & short call strikes on top of equity shares.

import {
  RISK_FREE_RATE,
  bsGreeks,
  bsPrice,
  contractMid,
  contractSpreadPct,
} from "./optionsMath.js";

const TWO_STRIKE_COOLDOWN = new Set(["AXTI", "LITE", "CRSR", "MU", "HIMS"]);
const STRANGLE_STRIKE_SECTORS = new Set([
  "Technology",
  "Consumer Cyclical",
  "Communication Services",
]);

function toNum(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function toPos(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function isMonthlyOpex(iso) {
  if (!iso || iso.length < 10) return false;
  const dt = new Date(`${iso}T12:00:00Z`);
  return dt.getUTCDay() === 5 && dt.getUTCDate() >= 15 && dt.getUTCDate() <= 21;
}

/**
 * Compute SMA array (null before period-1).
 */
export function computeSmaSeries(values, period) {
  const n = values.length;
  const out = new Array(n).fill(null);
  if (n < period || period < 1) return out;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/**
 * Compute standard SMA-seeded EMA array (null before period-1).
 */
export function computeEmaSeries(values, period) {
  const n = values.length;
  const out = new Array(n).fill(null);
  if (n < period || period < 1) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  const k = 2 / (period + 1);
  for (let i = period; i < n; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

/**
 * Extract daily technical levels & moving average series from OHLC bars + pipeline stock fallback.
 */
export function extractTechnicalZones(bars, stock = null, livePx = null) {
  const clean = Array.isArray(bars)
    ? bars
        .map((b) => ({
          date: b.date || b.t || "",
          open: toPos(b.open ?? b.o),
          high: toPos(b.high ?? b.h),
          low: toPos(b.low ?? b.l),
          close: toPos(b.close ?? b.c),
          volume: toNum(b.volume ?? b.v) ?? 0,
        }))
        .filter((b) => b.close != null && b.high != null && b.low != null)
    : [];

  const closes = clean.map((b) => b.close);
  const lastClose = closes.length ? closes[closes.length - 1] : null;
  const spot = toPos(livePx) ?? lastClose ?? toPos(stock?.px_live) ?? toPos(stock?.close) ?? null;

  const ema10Series = computeEmaSeries(closes, 10);
  const ema20Series = computeEmaSeries(closes, 20);
  const sma50Series = computeSmaSeries(closes, 50);
  const sma200Series = computeSmaSeries(closes, 200);

  const lastIdx = clean.length - 1;
  const fromPct = (pct) => {
    const p = toNum(pct);
    return spot != null && p != null && 1 + p / 100 > 0 ? spot / (1 + p / 100) : null;
  };

  const ema10 = (lastIdx >= 0 ? ema10Series[lastIdx] : null) ?? toPos(stock?.ema10_lvl) ?? fromPct(stock?.ema10_pct);
  const ema20 = (lastIdx >= 0 ? ema20Series[lastIdx] : null) ?? toPos(stock?.ema20_lvl) ?? fromPct(stock?.sma20_pct);
  const sma50 = (lastIdx >= 0 ? sma50Series[lastIdx] : null) ?? toPos(stock?.sma50_lvl) ?? fromPct(stock?.sma50_pct);
  const sma200 = (lastIdx >= 0 ? sma200Series[lastIdx] : null) ?? toPos(stock?.sma200_lvl) ?? fromPct(stock?.sma200_pct);

  const slice20 = clean.slice(-20);
  const slice60 = clean.slice(-60);
  const slice252 = clean.slice(-252);

  const high20d = slice20.length ? Math.max(...slice20.map((b) => b.high)) : null;
  const low20d = slice20.length ? Math.min(...slice20.map((b) => b.low)) : null;
  const high60d = slice60.length ? Math.max(...slice60.map((b) => b.high)) : null;
  const low60d = slice60.length ? Math.min(...slice60.map((b) => b.low)) : null;
  const high52w =
    (slice252.length ? Math.max(...slice252.map((b) => b.high)) : null) ??
    toPos(stock?.high_52w) ??
    (spot != null && toNum(stock?.off_52w_high) != null && 1 + stock.off_52w_high / 100 > 0
      ? spot / (1 + stock.off_52w_high / 100)
      : null);

  // ATR14 from OHLC (or fallback from ADR20)
  let atr14 = null;
  if (clean.length >= 15) {
    let sumTr = 0;
    const recent = clean.slice(-15);
    for (let i = 1; i < recent.length; i++) {
      const cur = recent[i];
      const prevC = recent[i - 1].close;
      const tr = Math.max(cur.high - cur.low, Math.abs(cur.high - prevC), Math.abs(cur.low - prevC));
      sumTr += tr;
    }
    atr14 = round2(sumTr / (recent.length - 1));
  } else if (spot != null && toPos(stock?.adr20 ?? stock?.adr_pct)) {
    atr14 = round2((spot * (stock.adr20 ?? stock.adr_pct)) / 100);
  }
  const atrPct = atr14 != null && spot ? round1((atr14 / spot) * 100) : toNum(stock?.adr20 ?? stock?.adr_pct);

  return {
    spot: spot != null ? round2(spot) : null,
    bars: clean,
    ema10Series,
    ema20Series,
    sma50Series,
    sma200Series,
    ema10: ema10 != null ? round2(ema10) : null,
    ema20: ema20 != null ? round2(ema20) : null,
    sma50: sma50 != null ? round2(sma50) : null,
    sma200: sma200 != null ? round2(sma200) : null,
    high20d: high20d != null ? round2(high20d) : null,
    low20d: low20d != null ? round2(low20d) : null,
    high60d: high60d != null ? round2(high60d) : null,
    low60d: low60d != null ? round2(low60d) : null,
    high52w: high52w != null ? round2(high52w) : null,
    atr14,
    atrPct,
  };
}

/**
 * Filter & annotate expirations in the 14–65 DTE income window with ER-safety flags.
 */
export function listStrangleExpirations(expirations, { erDays = null, minDte = 14, maxDte = 65 } = {}) {
  if (!Array.isArray(expirations)) return [];
  const effEr = toNum(erDays);
  const inRange = expirations.filter((e) => e && toNum(e.dte) != null && e.dte >= minDte && e.dte <= maxDte);
  const pool = inRange.length ? inRange : expirations.filter((e) => e && toNum(e.dte) >= 7 && e.dte <= 95);
  return pool.map((e) => {
    const erBeforeExpiry = effEr != null && effEr >= 0 && effEr <= e.dte;
    const erBufferDays = effEr != null ? Math.round(effEr - e.dte) : null;
    return {
      ...e,
      isMonthly: isMonthlyOpex(e.date),
      inSweetSpot: e.dte >= 21 && e.dte <= 45,
      erBeforeExpiry,
      erBufferDays,
    };
  });
}

/**
 * Pick best default expiration (prefers ER-safe 22–38 DTE, then monthly OPEX).
 */
export function pickDefaultStrangleExpiration(annotatedExps, { targetDte = 28 } = {}) {
  if (!Array.isArray(annotatedExps) || !annotatedExps.length) return null;
  const erSafe = annotatedExps.filter((e) => !e.erBeforeExpiry);
  const safeSweet = erSafe.filter((e) => e.inSweetSpot);
  const sweet = annotatedExps.filter((e) => e.inSweetSpot);
  const pool = safeSweet.length ? safeSweet : erSafe.length ? erSafe : sweet.length ? sweet : annotatedExps;
  return [...pool].sort((a, b) => Math.abs(a.dte - targetDte) - Math.abs(b.dte - targetDte))[0];
}

function resolveDelta(contract, type, { spot, dte, fallbackIv }) {
  const raw = toNum(contract?.delta);
  if (type === "put" && raw != null && raw < 0 && raw > -1) return Math.round(raw * 1000) / 1000;
  if (type === "call" && raw != null && raw > 0 && raw < 1) return Math.round(raw * 1000) / 1000;
  const iv = toPos(contract?.iv) ?? toPos(fallbackIv) ?? 0.42;
  if (!(spot > 0 && contract?.strike > 0)) return null;
  const T = Math.max(dte || 1, 1) / 365;
  return bsGreeks(spot, contract.strike, T, RISK_FREE_RATE, iv, type).delta;
}

/**
 * Build interactive OTM Put & Call strike ladders annotated with technical alignment badges
 * and pick smart defaults aligned to ~0.20Δ Put (preferring Below 50d) and ~0.18Δ Call.
 */
export function buildStrangleStrikeLadders(
  chain,
  {
    spot,
    fallbackIv = null,
    techZones = null,
    targetPutDelta = 0.20,
    targetCallDelta = 0.18,
  } = {}
) {
  const effSpot = toPos(spot) ?? toPos(techZones?.spot);
  if (!chain || !effSpot) {
    return {
      puts: [],
      calls: [],
      defaultPut: null,
      defaultCall: null,
      expectedMove: null,
      expectedMovePct: null,
      atmIv: null,
    };
  }
  const dte = Math.max(1, toNum(chain.dte) ?? 28);
  const sma50 = toPos(techZones?.sma50);
  const ema20 = toPos(techZones?.ema20);
  const low60d = toPos(techZones?.low60d);
  const high20d = toPos(techZones?.high20d);
  const high52w = toPos(techZones?.high52w);

  // Estimate ATM IV for ±1σ expected move cone
  const allWithIv = [...(chain.puts || []), ...(chain.calls || [])]
    .filter((c) => toPos(c?.strike) && toPos(c?.iv))
    .sort((a, b) => Math.abs(a.strike - effSpot) - Math.abs(b.strike - effSpot));
  const atmIv = toPos(allWithIv[0]?.iv) ?? toPos(fallbackIv) ?? 0.42;
  const expectedMove = round2(effSpot * atmIv * Math.sqrt(dte / 365));
  const expectedMovePct = round1((expectedMove / effSpot) * 100);
  const lower1Sigma = effSpot - expectedMove;
  const upper1Sigma = effSpot + expectedMove;

  const enrich = (arr, type) => {
    const out = [];
    for (const c of arr || []) {
      const k = toPos(c?.strike);
      if (!k) continue;
      if (type === "put" && k >= effSpot) continue;
      if (type === "call" && k <= effSpot) continue;
      const delta = resolveDelta(c, type, { spot: effSpot, dte, fallbackIv: atmIv });
      if (delta == null) continue;
      const absDelta = round2(Math.abs(delta));
      if (absDelta < 0.06 || absDelta > 0.42) continue;

      const bid = toNum(c.bid) != null && c.bid >= 0 ? round2(c.bid) : 0;
      const ask = toNum(c.ask) != null && c.ask >= 0 ? round2(c.ask) : 0;
      const mid = contractMid(c);
      const spreadPct = contractSpreadPct(c);
      const oi = toNum(c.oi) ?? 0;
      const vol = toNum(c.vol) ?? 0;
      const iv = toPos(c.iv) ?? atmIv;
      const otmPct = round1((Math.abs(k - effSpot) / effSpot) * 100);
      const rocPct = mid > 0 ? round2((mid / (type === "put" ? k : effSpot)) * 100) : 0;
      const annYieldPct = dte > 0 && rocPct > 0 ? round1(rocPct * (365 / dte)) : 0;
      const liquid = bid > 0 && (spreadPct == null || spreadPct <= 14) && (oi >= 20 || vol >= 10);

      let techTag = null;
      let techTone = "muted";
      if (type === "put") {
        if (low60d != null && k <= low60d * 1.015) {
          techTag = "≤ 60d Sup ✓";
          techTone = "green";
        } else if (sma50 != null && k <= sma50) {
          techTag = "Below 50d ✓";
          techTone = "green";
        } else if (k <= lower1Sigma) {
          techTag = "< -1σ EM";
          techTone = "cyan";
        } else if (ema20 != null && k <= ema20) {
          techTag = "Below 20d";
          techTone = "cyan";
        } else {
          techTag = "Above 20d";
          techTone = "amber";
        }
      } else {
        if (high52w != null && k >= high52w * 0.995) {
          techTag = "≥ 52wH ✓";
          techTone = "green";
        } else if (k >= upper1Sigma) {
          techTag = "> +1σ EM ✓";
          techTone = "green";
        } else if (high20d != null && k >= high20d * 1.02) {
          techTag = "> 20d High";
          techTone = "cyan";
        } else {
          techTag = "Tight Cap";
          techTone = "amber";
        }
      }

      out.push({
        type,
        sym: c.sym || "",
        strike: k,
        delta,
        absDelta,
        bid,
        ask,
        mid,
        spreadPct,
        oi,
        vol,
        iv,
        ivPct: round1(iv * 100),
        otmPct,
        rocPct,
        annYieldPct,
        liquid,
        below50d: sma50 != null ? k <= sma50 : null,
        above52wH: high52w != null ? k >= high52w * 0.995 : null,
        techTag,
        techTone,
      });
    }
    // Puts descending (closest to spot first), Calls ascending (closest to spot first)
    return out.sort((a, b) => (type === "put" ? b.strike - a.strike : a.strike - b.strike));
  };

  const puts = enrich(chain.puts, "put");
  const calls = enrich(chain.calls, "call");

  const pickBest = (list, targetDelta, preferFn) => {
    if (!list.length) return null;
    const priced = list.filter((x) => x.mid > 0);
    const pool = priced.length ? priced : list;
    return [...pool].sort((a, b) => {
      const da = Math.abs(a.absDelta - targetDelta);
      const db = Math.abs(b.absDelta - targetDelta);
      // Allow a 0.03Δ tolerance to snap onto a technically superior strike (e.g., Below 50d / Above 52wH)
      if (Math.abs(da - db) <= 0.03) {
        const pa = preferFn(a) ? 1 : 0;
        const pb = preferFn(b) ? 1 : 0;
        if (pa !== pb) return pb - pa;
        if (a.liquid !== b.liquid) return a.liquid ? -1 : 1;
        return b.oi - a.oi;
      }
      return da - db;
    })[0];
  };

  const defaultPut = pickBest(puts, targetPutDelta, (p) => p.below50d === true);
  const defaultCall = pickBest(calls, targetCallDelta, (c) => c.above52wH === true || c.strike >= upper1Sigma);

  return {
    puts,
    calls,
    defaultPut,
    defaultCall,
    expectedMove,
    expectedMovePct,
    lower1Sigma: round2(lower1Sigma),
    upper1Sigma: round2(upper1Sigma),
    atmIv: round1(atmIv * 100),
  };
}

/**
 * List protective wing strikes (Long Put below shortPutStrike, or Long Call above shortCallStrike)
 * down to 0.02Δ and pick a clean default (~$15–$25 wide / ~0.05–0.08Δ) to cap spread risk or
 * re-open upside while keeping most of the strangle credit.
 */
export function listProtectionWings(
  chain,
  { side = "put", shortStrike = null, spot = null, fallbackIv = null } = {}
) {
  const effSpot = toPos(spot);
  const effShort = toPos(shortStrike);
  if (!chain || !effSpot || !effShort) return { wings: [], defaultWing: null };

  const dte = Math.max(1, toNum(chain.dte) ?? 28);
  const rawList = side === "put" ? chain.puts || [] : chain.calls || [];
  const wings = [];

  for (const c of rawList) {
    const k = toPos(c?.strike);
    if (!k) continue;
    if (side === "put" && k >= effShort) continue;
    if (side === "call" && k <= effShort) continue;
    // Keep reasonable wing widths (2% to 22% away from short strike)
    const widthPct = (Math.abs(k - effShort) / effSpot) * 100;
    if (widthPct < 1.5 || widthPct > 24) continue;
    const delta = resolveDelta(c, side, { spot: effSpot, dte, fallbackIv });
    if (delta == null) continue;
    const absDelta = round2(Math.abs(delta));
    if (absDelta < 0.015 || absDelta > 0.25) continue;

    const bid = toNum(c.bid) != null && c.bid >= 0 ? round2(c.bid) : 0;
    const ask = toNum(c.ask) != null && c.ask >= 0 ? round2(c.ask) : 0;
    const mid = contractMid(c);
    if (mid <= 0) continue;
    const spreadPct = contractSpreadPct(c);
    const oi = toNum(c.oi) ?? 0;
    const iv = toPos(c.iv) ?? toPos(fallbackIv) ?? 0.48;
    const width = round2(Math.abs(k - effShort));

    wings.push({
      type: side,
      sym: c.sym || "",
      strike: k,
      width,
      delta,
      absDelta,
      bid,
      ask,
      mid,
      spreadPct,
      oi,
      iv,
    });
  }

  wings.sort((a, b) => (side === "put" ? b.strike - a.strike : a.strike - b.strike));

  // Default wing targets ~0.065Δ (roughly 7-10% below short put / above short call)
  const targetWingDelta = 0.065;
  const defaultWing = wings.length
    ? [...wings].sort(
        (a, b) =>
          Math.abs(a.absDelta - targetWingDelta) - Math.abs(b.absDelta - targetWingDelta) ||
          b.oi - a.oi
      )[0]
    : null;

  return { wings: wings.slice(0, 8), defaultWing };
}

/**
 * Evaluate a complete Covered Strangle (or Put-Wing / Call-Wing / Iron Condor) Campaign:
 *   Long `shares` @ `entryPx` + Short `putQty`x Put (+ optional Long Put Wing)
 *                             + Short `callQty`x Call (+ optional Long Call Wing)
 */
export const SEEDED_ACTIVE_STRANGLES = [
  {
    id: "CRWD-2027-01-22",
    ticker: "CRWD",
    entryDate: "2026-12-29",
    shares: 150,
    entryPx: 264.82,
    stopPx: 251.11,
    stopShares: 50,
    defensePx: 247.0,
    expDate: "2027-01-22",
    putQty: 1,
    callQty: 1,
    shortPutStrike: 235,
    shortPutFill: 3.8934,
    longPutStrike: 215,
    longPutFill: 1.1566,
    shortCallStrike: 305,
    shortCallFill: 2.3634,
    longCallStrike: null,
    longCallFill: null,
    putBtcTarget: 1.37,
    callBtcTarget: 1.18,
  },
];

/**
 * Compute live mark-to-market P&L and 50% GTC profit-capture progress for an active
 * Covered Strangle / Put-Protected Strangle campaign against current live quotes.
 */
export function computeActiveCampaignLivePnl(pos, { spot = null, chain = null } = {}) {
  if (!pos || !pos.ticker) return null;
  const effSpot = toPos(spot);
  const shares = Math.max(0, Number(pos.shares) || 0);
  const entryPx = toPos(pos.entryPx) ?? effSpot;
  const pQty = Math.max(0, Number(pos.putQty) || 0);
  const cQty = Math.max(0, Number(pos.callQty) || 0);

  const findMid = (side, strike) => {
    if (!chain || !toPos(strike)) return null;
    const arr = side === "put" ? chain.puts || [] : chain.calls || [];
    const hit = arr.find((c) => Math.abs((c?.strike ?? 0) - strike) < 0.005);
    return hit ? contractMid(hit) : null;
  };

  const stockPnl = effSpot != null && entryPx != null ? round2((effSpot - entryPx) * shares) : null;
  const stockPnlPct =
    effSpot != null && entryPx != null && entryPx > 0 ? round2(((effSpot - entryPx) / entryPx) * 100) : null;

  const spFill = toNum(pos.shortPutFill) ?? 0;
  const lpFill = toNum(pos.longPutFill) ?? 0;
  const scFill = toNum(pos.shortCallFill) ?? 0;
  const lcFill = toNum(pos.longCallFill) ?? 0;

  const hasPutWing = Boolean(toPos(pos.longPutStrike) && pQty > 0);
  const hasCallWing = Boolean(toPos(pos.longCallStrike) && cQty > 0);

  const putNetCreditPerSh = pQty > 0 ? round2(spFill - (hasPutWing ? lpFill : 0)) : 0;
  const callNetCreditPerSh = cQty > 0 ? round2(scFill - (hasCallWing ? lcFill : 0)) : 0;
  const totalCreditCollected = round2((putNetCreditPerSh * pQty + callNetCreditPerSh * cQty) * 100);
  const netBasis = shares > 0 && entryPx != null ? round2(entryPx - totalCreditCollected / shares) : entryPx;

  const liveSpMid = pQty > 0 ? findMid("put", pos.shortPutStrike) : null;
  const liveLpMid = hasPutWing ? findMid("put", pos.longPutStrike) : null;
  const liveScMid = cQty > 0 ? findMid("call", pos.shortCallStrike) : null;
  const liveLcMid = hasCallWing ? findMid("call", pos.longCallStrike) : null;

  const livePutSpreadMid =
    pQty > 0 && liveSpMid != null && (!hasPutWing || liveLpMid != null)
      ? round2(Math.max(0, liveSpMid - (hasPutWing ? liveLpMid : 0)))
      : null;
  const liveCallSpreadMid =
    cQty > 0 && liveScMid != null && (!hasCallWing || liveLcMid != null)
      ? round2(Math.max(0, liveScMid - (hasCallWing ? liveLcMid : 0)))
      : null;

  const putLegPnl =
    livePutSpreadMid != null ? round2((putNetCreditPerSh - livePutSpreadMid) * 100 * pQty) : null;
  const callLegPnl =
    liveCallSpreadMid != null ? round2((callNetCreditPerSh - liveCallSpreadMid) * 100 * cQty) : null;

  const putPctCaptured =
    livePutSpreadMid != null && putNetCreditPerSh > 0
      ? round1(((putNetCreditPerSh - livePutSpreadMid) / putNetCreditPerSh) * 100)
      : null;
  const callPctCaptured =
    liveCallSpreadMid != null && callNetCreditPerSh > 0
      ? round1(((callNetCreditPerSh - liveCallSpreadMid) / callNetCreditPerSh) * 100)
      : null;

  const optionPnl =
    putLegPnl != null || callLegPnl != null ? round2((putLegPnl ?? 0) + (callLegPnl ?? 0)) : null;
  const totalPnl =
    stockPnl != null && optionPnl != null
      ? round2(stockPnl + optionPnl)
      : stockPnl != null
        ? stockPnl
        : optionPnl;

  const putCollateral =
    pQty > 0 && toPos(pos.shortPutStrike)
      ? hasPutWing
        ? round2((pos.shortPutStrike - pos.longPutStrike) * 100 * pQty)
        : round2(pos.shortPutStrike * 100 * pQty)
      : 0;
  const maxCapital = round2(shares * (entryPx ?? 0) + putCollateral);

  return {
    ticker: pos.ticker,
    spot: effSpot,
    entryPx,
    shares,
    netBasis,
    totalCreditCollected,
    putNetCreditPerSh,
    callNetCreditPerSh,
    livePutSpreadMid,
    liveCallSpreadMid,
    stockPnl,
    stockPnlPct,
    putLegPnl,
    callLegPnl,
    optionPnl,
    totalPnl,
    putPctCaptured,
    callPctCaptured,
    putCollateral,
    maxCapital,
    putTargetHit: livePutSpreadMid != null && pos.putBtcTarget != null && livePutSpreadMid <= pos.putBtcTarget,
    callTargetHit: liveCallSpreadMid != null && pos.callBtcTarget != null && liveCallSpreadMid <= pos.callBtcTarget,
  };
}

/**
 * Estimate full-campaign exit P&L if underlying hits `ejectPx` (accounting for any
 * partial hard stop on uncapped shares first, plus Black-Scholes marks on put spread
 * & short call across 3 remaining-DTE checkpoints).
 */
export function computeCampaignEjectEstimate(
  pos,
  { ejectPx = null, currentDte = 24, ivPut = 0.56, ivCall = 0.54 } = {}
) {
  if (!pos) return null;
  const effEject = toPos(ejectPx) ?? toPos(pos.defensePx);
  const entryPx = toPos(pos.entryPx);
  const shares = Math.max(0, Number(pos.shares) || 0);
  if (!effEject || !entryPx) return null;

  const stopPx = toPos(pos.stopPx);
  const stopSh =
    stopPx != null && stopPx > effEject
      ? Math.min(shares, Math.max(0, Number(pos.stopShares) || 0))
      : 0;
  const remSh = Math.max(0, shares - stopSh);
  const stockPnl = round2((stopSh > 0 ? (stopPx - entryPx) * stopSh : 0) + (effEject - entryPx) * remSh);

  const pQty = Math.max(0, Number(pos.putQty) || 0);
  const cQty = Math.max(0, Number(pos.callQty) || 0);
  const spK = toPos(pos.shortPutStrike);
  const lpK = toPos(pos.longPutStrike);
  const scK = toPos(pos.shortCallStrike);
  const lcK = toPos(pos.longCallStrike);
  const hasPutWing = Boolean(lpK && pQty > 0);
  const hasCallWing = Boolean(lcK && cQty > 0);

  const putNetFill = pQty > 0 ? (toNum(pos.shortPutFill) ?? 0) - (hasPutWing ? toNum(pos.longPutFill) ?? 0 : 0) : 0;
  const callNetFill = cQty > 0 ? (toNum(pos.shortCallFill) ?? 0) - (hasCallWing ? toNum(pos.longCallFill) ?? 0 : 0) : 0;

  const effCurDte = Math.max(2, Math.round(toNum(currentDte) ?? 24));
  const rawDtes = [
    Math.max(2, effCurDte - 4),
    Math.max(2, Math.round(effCurDte * 0.58)),
    Math.min(7, Math.max(1, effCurDte - 1)),
  ];
  const dteList = [...new Set(rawDtes)].sort((a, b) => b - a);

  const checkpoints = dteList.map((dte) => {
    const T = Math.max(dte, 1) / 365;
    const pShortMark = spK && pQty > 0 ? bsPrice(effEject, spK, T, RISK_FREE_RATE, ivPut, "put") : 0;
    const pLongMark = hasPutWing ? bsPrice(effEject, lpK, T, RISK_FREE_RATE, ivPut + 0.02, "put") : 0;
    const putSpreadMark = round2(Math.max(0, pShortMark - pLongMark));
    const putSpreadPnl = pQty > 0 ? round2((putNetFill - putSpreadMark) * 100 * pQty) : 0;

    const cShortMark = scK && cQty > 0 ? bsPrice(effEject, scK, T, RISK_FREE_RATE, ivCall, "call") : 0;
    const cLongMark = hasCallWing ? bsPrice(effEject, lcK, T, RISK_FREE_RATE, ivCall + 0.02, "call") : 0;
    const callMark = round2(Math.max(0, cShortMark - cLongMark));
    const callPnl = cQty > 0 ? round2((callNetFill - callMark) * 100 * cQty) : 0;

    return {
      dte,
      putSpreadMark,
      putSpreadPnl,
      callMark,
      callPnl,
      totalNet: round2(stockPnl + putSpreadPnl + callPnl),
    };
  });

  return {
    ejectPx: effEject,
    stopPx: stopSh > 0 ? stopPx : null,
    stopShares: stopSh,
    remainingShares: remSh,
    stockPnl,
    checkpoints,
  };
}

export function evaluateCoveredStrangleCampaign({
  ticker = "",
  spot,
  entryPx = null,
  shares = 150,
  putContract = null,
  callContract = null,
  putWingContract = null,
  callWingContract = null,
  putQty = 1,
  callQty = 1,
  dte = 28,
  erDays = null,
  maxCapUsd = 100000,
  techZones = null,
} = {}) {
  const effSpot = toPos(spot);
  const effEntry = toPos(entryPx) ?? effSpot;
  const effShares = Math.max(0, Math.round(Number(shares) || 0));
  const pQty = Math.max(0, Math.round(Number(putQty) || 0));
  const cQty = Math.max(0, Math.round(Number(callQty) || 0));
  const effDte = Math.max(1, toNum(dte) ?? 28);

  if (!effSpot || !effEntry) return null;

  const pMid = putContract ? toNum(putContract.mid) ?? 0 : 0;
  const cMid = callContract ? toNum(callContract.mid) ?? 0 : 0;
  const pStrike = putContract ? toPos(putContract.strike) : null;
  const cStrike = callContract ? toPos(callContract.strike) : null;

  const hasPutWing = Boolean(
    putWingContract && pQty > 0 && pStrike != null && toPos(putWingContract.strike) < pStrike
  );
  const hasCallWing = Boolean(
    callWingContract && cQty > 0 && cStrike != null && toPos(callWingContract.strike) > cStrike
  );
  const pWingStrike = hasPutWing ? toPos(putWingContract.strike) : null;
  const cWingStrike = hasCallWing ? toPos(callWingContract.strike) : null;
  const pWingMid = hasPutWing ? toNum(putWingContract.mid) ?? 0 : 0;
  const cWingMid = hasCallWing ? toNum(callWingContract.mid) ?? 0 : 0;

  const stockCost = round2(effShares * effEntry);
  const nakedPutCollateral = pStrike != null && pQty > 0 ? round2(pStrike * 100 * pQty) : 0;
  const putSpreadWidth = hasPutWing ? round2(pStrike - pWingStrike) : null;
  const putCollateral = hasPutWing
    ? round2(putSpreadWidth * 100 * pQty)
    : nakedPutCollateral;
  const collateralFreed = hasPutWing ? round2(nakedPutCollateral - putCollateral) : 0;
  const totalMaxCapital = round2(stockCost + putCollateral);
  const withinCap = totalMaxCapital <= maxCapUsd;

  const coveredShares = Math.min(effShares, cQty * 100);
  const uncappedShares = Math.max(0, effShares - cQty * 100);
  const nakedCallContracts = Math.max(0, cQty - Math.floor(effShares / 100));

  const putGrossCredit = round2(pMid * 100 * pQty);
  const callGrossCredit = round2(cMid * 100 * cQty);
  const putWingCost = hasPutWing ? round2(pWingMid * 100 * pQty) : 0;
  const callWingCost = hasCallWing ? round2(cWingMid * 100 * cQty) : 0;
  const putCredit = round2(putGrossCredit - putWingCost);
  const callCredit = round2(callGrossCredit - callWingCost);
  const totalCredit = round2(putCredit + callCredit);
  const creditPerShare = effShares > 0 ? round2(totalCredit / effShares) : 0;
  const netBasis = effShares > 0 ? round2(effEntry - creditPerShare) : effEntry;

  const structureLabel =
    hasPutWing && hasCallWing
      ? "Shares + Iron Condor"
      : hasPutWing
        ? "Put-Protected Strangle"
        : hasCallWing
          ? "Call-Uncapped Strangle"
          : "Covered Strangle";

  const rocOnStockPct = stockCost > 0 ? round2((totalCredit / stockCost) * 100) : 0;
  const annYieldStockPct = stockCost > 0 ? round1(rocOnStockPct * (365 / effDte)) : 0;
  const rocOnMaxCapPct = totalMaxCapital > 0 ? round2((totalCredit / totalMaxCapital) * 100) : 0;
  const annYieldMaxCapPct = totalMaxCapital > 0 ? round1(rocOnMaxCapPct * (365 / effDte)) : 0;

  // Probability of staying between putStrike and callStrike (approximated via |putDelta| & callDelta)
  const pAbsDelta = putContract && pQty > 0 ? toNum(putContract.absDelta) ?? 0 : 0;
  const cAbsDelta = callContract && cQty > 0 ? toNum(callContract.absDelta) ?? 0 : 0;
  const probProfitZonePct = Math.max(5, Math.min(95, Math.round((1 - pAbsDelta - cAbsDelta) * 100)));

  // Scenario 1: Sideways (putStrike <= S_T <= callStrike)
  const sidewaysCredit = totalCredit;

  // Scenario 2: Upside Rip (S_T >= callStrike)
  const upsideCalledStockPnl =
    cStrike != null && coveredShares > 0 ? round2((cStrike - effEntry) * coveredShares) : 0;
  const upsideLockedPnl = round2(upsideCalledStockPnl + totalCredit);
  const upsideUncappedAtStrikePnl =
    cStrike != null && uncappedShares > 0 ? round2((cStrike - effEntry) * uncappedShares) : 0;
  const upsideTotalAtCallStrikePnl = round2(upsideLockedPnl + upsideUncappedAtStrikePnl);

  // Scenario 3: Downside (Assignment for short put, or Max Put-Spread Loss when Put Wing is active)
  const assignedShares = hasPutWing ? effShares : effShares + pQty * 100;
  const assignedAvgBasis = hasPutWing
    ? netBasis
    : assignedShares > 0
      ? round2((stockCost + nakedPutCollateral - totalCredit) / assignedShares)
      : null;
  const downsideCushionPct =
    assignedAvgBasis != null ? round1(((effSpot - assignedAvgBasis) / effSpot) * 100) : null;
  const maxPutSpreadLoss = hasPutWing ? round2(putCollateral - putCredit) : null;

  // Mid-campaign 50d SMA Eject Estimate (Black-Scholes mark at dte/2 if spot hits SMA 50)
  const sma50 = toPos(techZones?.sma50);
  let eject50d = null;
  if (sma50 != null) {
    const remT = Math.max(effDte * 0.5, 2) / 365;
    const stockPnlAt50d = round2((sma50 - effEntry) * effShares);
    const estCallMark =
      cStrike != null && cQty > 0
        ? bsPrice(sma50, cStrike, remT, RISK_FREE_RATE, toPos(callContract?.iv) ?? 0.45, "call")
        : 0;
    const estCallWingMark = hasCallWing
      ? bsPrice(sma50, cWingStrike, remT, RISK_FREE_RATE, toPos(callWingContract?.iv) ?? 0.47, "call")
      : 0;
    const estPutMark =
      pStrike != null && pQty > 0
        ? bsPrice(sma50, pStrike, remT, RISK_FREE_RATE, toPos(putContract?.iv) ?? 0.48, "put")
        : 0;
    const estPutWingMark = hasPutWing
      ? bsPrice(sma50, pWingStrike, remT, RISK_FREE_RATE, toPos(putWingContract?.iv) ?? 0.50, "put")
      : 0;
    const callPnlAt50d =
      cQty > 0
        ? round2(((cMid - estCallMark) + (hasCallWing ? estCallWingMark - cWingMid : 0)) * 100 * cQty)
        : 0;
    const putPnlAt50d =
      pQty > 0
        ? round2(((pMid - estPutMark) + (hasPutWing ? estPutWingMark - pWingMid : 0)) * 100 * pQty)
        : 0;
    eject50d = {
      level: sma50,
      distPct: round1(((sma50 - effSpot) / effSpot) * 100),
      stockPnl: stockPnlAt50d,
      callPnl: callPnlAt50d,
      putPnl: putPnlAt50d,
      netPnl: round2(stockPnlAt50d + callPnlAt50d + putPnlAt50d),
    };
  }

  // Exact -$2,000 Max-Loss Full Campaign Eject Price (evaluated conservatively early at dte-4
  // before theta helps, accounting for stock + put spread mark + short call profit cushion)
  const eject2k = computeMaxLossEjectPlan({
    entryPx: effEntry,
    shares: effShares,
    putContract,
    callContract,
    putWingContract: hasPutWing ? putWingContract : null,
    callWingContract: hasCallWing ? callWingContract : null,
    putQty: pQty,
    callQty: cQty,
    dte: effDte,
    maxLossUsd: 2000,
  });

  // Expiration Payoff Curve (Covered Strangle / Wings vs Plain Stock) from -32% to +38% of spot
  const minPx = round2(effSpot * 0.68);
  const maxPx = round2(effSpot * 1.38);
  const steps = 56;
  const payoffPoints = [];
  for (let i = 0; i <= steps; i++) {
    const px = round2(minPx + ((maxPx - minPx) * i) / steps);
    const stockPnl = (px - effEntry) * effShares;
    const putShortPayoff = pStrike != null && pQty > 0 ? (pMid - Math.max(0, pStrike - px)) * 100 * pQty : 0;
    const putWingPayoff = hasPutWing ? (Math.max(0, pWingStrike - px) - pWingMid) * 100 * pQty : 0;
    const callShortPayoff = cStrike != null && cQty > 0 ? (cMid - Math.max(0, px - cStrike)) * 100 * cQty : 0;
    const callWingPayoff = hasCallWing ? (Math.max(0, px - cWingStrike) - cWingMid) * 100 * cQty : 0;
    payoffPoints.push({
      px,
      stockPnl: round2(stockPnl),
      stranglePnl: round2(stockPnl + putShortPayoff + putWingPayoff + callShortPayoff + callWingPayoff),
    });
  }

  // Guardrail checks aligned to AGENTS.md
  const effEr = toNum(erDays);
  const erBeforeExpiry = effEr != null && effEr >= 0 && effEr <= effDte;
  const onCooldown = TWO_STRIKE_COOLDOWN.has(String(ticker || "").toUpperCase());
  const putBelow50d = putContract?.below50d ?? null;
  const spreadsOk =
    (!putContract || pQty === 0 || putContract.liquid) &&
    (!callContract || cQty === 0 || callContract.liquid);

  const checks = [
    {
      id: "er",
      label: erBeforeExpiry
        ? `ER in ${Math.round(effEr)}d (crosses ${effDte}d exp)`
        : effEr != null
          ? `ER Safe (+${Math.round(effEr - effDte)}d buffer)`
          : "ER date unverified",
      status: erBeforeExpiry ? "fail" : effEr != null ? "pass" : "warn",
    },
    {
      id: "cap",
      label: hasPutWing
        ? `Max Capital $${(totalMaxCapital / 1000).toFixed(1)}K (Put Wing frees $${(collateralFreed / 1000).toFixed(1)}K)`
        : withinCap
          ? `Max Capital $${(totalMaxCapital / 1000).toFixed(1)}K ≤ $${Math.round(maxCapUsd / 1000)}K`
          : `Max Capital $${(totalMaxCapital / 1000).toFixed(1)}K > $${Math.round(maxCapUsd / 1000)}K cap`,
      status: withinCap ? "pass" : "fail",
    },
    {
      id: "support",
      label:
        pQty === 0
          ? "No short put active"
          : hasPutWing
            ? `Put Spread $${pWingStrike}/$${pStrike} ($${(putCollateral / 1000).toFixed(1)}K max risk)`
            : putBelow50d === true
              ? `Put $${pStrike} seated Below 50d SMA`
              : putBelow50d === false
                ? `Put $${pStrike} is Above 50d SMA`
                : "50d SMA unavailable",
      status: pQty === 0 || hasPutWing || putBelow50d === true ? "pass" : "warn",
    },
    {
      id: "runner",
      label:
        nakedCallContracts > 0
          ? `${nakedCallContracts}× UNCOVERED call (add shares)`
          : hasCallWing
            ? `${uncappedShares} uncapped sh + re-uncapped > $${cWingStrike}`
            : uncappedShares > 0
              ? `${uncappedShares} uncapped runner shares`
              : "0 uncapped shares (100% capped)",
      status: nakedCallContracts > 0 ? "fail" : uncappedShares > 0 || hasCallWing ? "pass" : "warn",
    },
    {
      id: "liq",
      label: spreadsOk ? "Liquid option spreads" : "Wide bid-ask / thin OI on a leg",
      status: spreadsOk ? "pass" : "warn",
    },
    {
      id: "eject2k",
      label: eject2k
        ? eject2k.tightWarning
          ? `-$2K Eject $${eject2k.ejectPx.toFixed(2)} (${eject2k.distPct.toFixed(1)}%) — tight room, reduce shares`
          : `-$2K Hard Eject $${eject2k.ejectPx.toFixed(2)} (${eject2k.distPct.toFixed(1)}%) caps max loss`
        : "Unable to solve -$2K eject",
      status: !eject2k ? "warn" : eject2k.tightWarning ? "warn" : "pass",
    },
    {
      id: "cooldown",
      label: onCooldown ? `${ticker} on 30d 2-Strike Cooldown` : "Clear of 2-Strike Cooldown",
      status: onCooldown ? "fail" : "pass",
    },
  ];

  return {
    ticker,
    structureLabel,
    spot: effSpot,
    entryPx: effEntry,
    shares: effShares,
    putQty: pQty,
    callQty: cQty,
    dte: effDte,
    stockCost,
    putCollateral,
    collateralFreed,
    hasPutWing,
    hasCallWing,
    putWingStrike: pWingStrike,
    callWingStrike: cWingStrike,
    putWingCost,
    callWingCost,
    putSpreadWidth,
    maxPutSpreadLoss,
    totalMaxCapital,
    withinCap,
    coveredShares,
    uncappedShares,
    nakedCallContracts,
    putStrike: pStrike,
    callStrike: cStrike,
    putCredit,
    callCredit,
    totalCredit,
    creditPerShare,
    netBasis,
    rocOnStockPct,
    annYieldStockPct,
    rocOnMaxCapPct,
    annYieldMaxCapPct,
    probProfitZonePct,
    sidewaysCredit,
    upsideCalledStockPnl,
    upsideLockedPnl,
    upsideUncappedAtStrikePnl,
    upsideTotalAtCallStrikePnl,
    assignedShares,
    assignedAvgBasis,
    downsideCushionPct,
    eject50d,
    eject2k,
    putBtcTarget: pMid > 0 ? round2(pMid * 0.5) : null,
    callBtcTarget: cMid > 0 ? round2(cMid * 0.5) : null,
    payoffPoints,
    checks,
  };
}

/**
 * Risk-first Put-Protected Covered Strangle position sizer (AGENTS.md Z30-271367):
 *   1. Sizes shares from `riskUsd / (entryPx - ejectPx)` (default -5.0% hard stop ceiling),
 *      capped at `maxStockUsd` ($70K default, ≤$100K total max capital).
 *   2. Enforces 130-share minimum for Covered Strangle eligibility (100 covered + 30 uncapped).
 *      Flags high-priced stocks (>$540) as plain-shares / standalone put-spread candidates.
 *   3. Sets Put/Call contract lots via the 70% runner rule: `max(1, floor(shares * 0.70 / 100))`,
 *      capped so total put-spread width stays ≤ `maxPutRiskUsd` ($2,500 default) when known.
 */
export function computeRiskBasedStrangleSize({
  entryPx,
  ejectPx = null,
  stopPct = 5.0,
  riskUsd = 2000,
  maxStockUsd = 70000,
  maxCapUsd = 100000,
  putSpreadWidth = null,
  maxPutRiskUsd = 2500,
} = {}) {
  const px = toPos(entryPx);
  if (!px) return null;

  const effRisk = Math.max(250, toPos(riskUsd) ?? 2000);
  const effStopPct = Math.max(1.5, Math.min(8.0, toPos(stopPct) ?? 5.0));
  const rawEject = toPos(ejectPx);
  const effEject = rawEject && rawEject < px ? rawEject : round2(px * (1 - effStopPct / 100));
  const riskPerShare = px - effEject;
  if (!(riskPerShare > 0)) return null;

  const riskShares = Math.floor(effRisk / riskPerShare);
  const capShares = Math.floor(maxStockUsd / px);
  const rawShares = Math.min(riskShares, capShares);
  const roundedShares = Math.floor(rawShares / 10) * 10;

  // Ineligible if stock price is too high to hold >= 130 shares inside risk & capital guardrails
  if (roundedShares < 130) {
    const minShCost = round2(130 * px);
    const minShRisk = round2(130 * riskPerShare);
    const neededStopPct = round1(((effRisk / 130) / px) * 100);
    // Allow 130-share stretch if cost <= maxStockUsd and risk is within 1.35x (e.g. $300-$420 leaders with tighter eject)
    if (minShCost <= maxStockUsd && minShRisk <= effRisk * 1.35) {
      const lots = 1;
      const spreadCap = putSpreadWidth > 0 ? round2(putSpreadWidth * 100 * lots) : 0;
      return {
        eligible: true,
        tightStopRequired: true,
        shares: 130,
        lots,
        coveredShares: 100,
        uncappedShares: 30,
        stockCost: minShCost,
        totalMaxCapital: round2(minShCost + spreadCap),
        ejectPx: round2(px * (1 - Math.max(2.0, neededStopPct) / 100)),
        stopPct: Math.max(2.0, neededStopPct),
        estRiskUsd: effRisk,
        note: `130 sh min · tighten eject to -${Math.max(2.0, neededStopPct).toFixed(1)}% for $${effRisk.toLocaleString()} risk`,
      };
    }
    const plainShares = Math.max(10, roundedShares || Math.floor(effRisk / riskPerShare));
    return {
      eligible: false,
      tightStopRequired: false,
      shares: plainShares,
      lots: 0,
      coveredShares: 0,
      uncappedShares: plainShares,
      stockCost: round2(plainShares * px),
      totalMaxCapital: round2(plainShares * px),
      ejectPx: round2(effEject),
      stopPct: round1((riskPerShare / px) * 100),
      estRiskUsd: round2(plainShares * riskPerShare),
      note: `$${px.toFixed(0)} too high for 130-sh strangle (needs $${(minShCost / 1000).toFixed(0)}K) — use ${plainShares} plain shares or put spread only`,
    };
  }

  const lotsByRunner = Math.max(1, Math.floor((roundedShares * 0.7) / 100));
  const width = toPos(putSpreadWidth);
  const lotsByPutRisk = width ? Math.max(1, Math.floor(maxPutRiskUsd / (width * 100))) : lotsByRunner;
  let lots = Math.min(lotsByRunner, lotsByPutRisk);
  if (width) {
    while (lots > 1 && roundedShares * px + width * 100 * lots > maxCapUsd) {
      lots -= 1;
    }
  }

  const coveredShares = lots * 100;
  const uncappedShares = Math.max(0, roundedShares - coveredShares);
  const stockCost = round2(roundedShares * px);
  const putCollateral = width ? round2(width * 100 * lots) : 0;

  return {
    eligible: true,
    tightStopRequired: false,
    shares: roundedShares,
    lots,
    coveredShares,
    uncappedShares,
    stockCost,
    totalMaxCapital: round2(stockCost + putCollateral),
    ejectPx: round2(effEject),
    stopPct: round1((riskPerShare / px) * 100),
    estRiskUsd: round2(roundedShares * riskPerShare),
    note: `${roundedShares} sh ($${(stockCost / 1000).toFixed(1)}K) · ${lots}× lots · ${uncappedShares} uncapped · $${Math.round(roundedShares * riskPerShare).toLocaleString()} @ -${round1((riskPerShare / px) * 100)}%`,
  };
}

/**
 * Solve for the exact underlying Full Campaign Eject price that strictly caps total net
 * campaign loss (Stock + Put Spread Mark + Short Call Cushion) at `-maxLossUsd` (default -$2,000),
 * evaluated conservatively early in the campaign (`remDte = max(1, dte - 4)` before theta helps).
 */
export function computeMaxLossEjectPlan({
  entryPx,
  shares = 150,
  putContract = null,
  callContract = null,
  putWingContract = null,
  callWingContract = null,
  putQty = 1,
  callQty = 1,
  dte = 28,
  maxLossUsd = 2000,
} = {}) {
  const effEntry = toPos(entryPx);
  const effShares = Math.max(0, Number(shares) || 0);
  const pQty = Math.max(0, Number(putQty) || 0);
  const cQty = Math.max(0, Number(callQty) || 0);
  const targetLoss = -Math.abs(toPos(maxLossUsd) ?? 2000);
  if (!effEntry || (effShares === 0 && pQty === 0)) return null;

  const effDte = Math.max(2, Math.round(toNum(dte) ?? 28));
  // Conservative early-drop DTE (4 days after entry — minimal theta decay)
  const remDte = Math.max(1, effDte - 4);
  const remT = remDte / 365;

  const pStrike = putContract ? toPos(putContract.strike) : null;
  const pMid = putContract ? toNum(putContract.mid) ?? 0 : 0;
  const pIv = toPos(putContract?.iv) ?? 0.50;
  const hasPutWing = Boolean(putWingContract && pQty > 0 && pStrike && toPos(putWingContract.strike) < pStrike);
  const pwStrike = hasPutWing ? toPos(putWingContract.strike) : null;
  const pwMid = hasPutWing ? toNum(putWingContract.mid) ?? 0 : 0;
  const pwIv = hasPutWing ? toPos(putWingContract?.iv) ?? pIv + 0.02 : pIv + 0.02;

  const cStrike = callContract ? toPos(callContract.strike) : null;
  const cMid = callContract ? toNum(callContract.mid) ?? 0 : 0;
  const cIv = toPos(callContract?.iv) ?? 0.48;
  const hasCallWing = Boolean(callWingContract && cQty > 0 && cStrike && toPos(callWingContract.strike) > cStrike);
  const cwStrike = hasCallWing ? toPos(callWingContract.strike) : null;
  const cwMid = hasCallWing ? toNum(callWingContract.mid) ?? 0 : 0;
  const cwIv = hasCallWing ? toPos(callWingContract?.iv) ?? cIv + 0.02 : cIv + 0.02;

  const evalAt = (px) => {
    const stockPnl = (px - effEntry) * effShares;
    let putPnl = 0;
    if (pStrike && pQty > 0) {
      const pMark = bsPrice(px, pStrike, remT, RISK_FREE_RATE, pIv, "put");
      const pwMark = hasPutWing ? bsPrice(px, pwStrike, remT, RISK_FREE_RATE, pwIv, "put") : 0;
      putPnl = ((pMid - pMark) + (hasPutWing ? pwMark - pwMid : 0)) * 100 * pQty;
    }
    let callPnl = 0;
    if (cStrike && cQty > 0) {
      const cMark = bsPrice(px, cStrike, remT, RISK_FREE_RATE, cIv, "call");
      const cwMark = hasCallWing ? bsPrice(px, cwStrike, remT, RISK_FREE_RATE, cwIv, "call") : 0;
      callPnl = ((cMid - cMark) + (hasCallWing ? cwMark - cwMid : 0)) * 100 * cQty;
    }
    return {
      stockPnl: round2(stockPnl),
      putPnl: round2(putPnl),
      callPnl: round2(callPnl),
      totalNet: round2(stockPnl + putPnl + callPnl),
    };
  };

  // Binary search for exact px in [0.15 * entry, entry] where evalAt(px).totalNet === targetLoss
  let lo = effEntry * 0.15;
  let hi = effEntry;
  if (evalAt(lo).totalNet > targetLoss) {
    // Even an -85% crash loses less than $2,000 (very small position)
    const floor = evalAt(lo);
    return {
      maxLossUsd: Math.abs(targetLoss),
      ejectPx: round2(lo),
      distPct: round1(((lo - effEntry) / effEntry) * 100),
      remDte,
      ...floor,
      uncappedStopPx: round2(effEntry * 0.95),
      tightWarning: false,
    };
  }

  for (let i = 0; i < 34; i++) {
    const mid = (lo + hi) / 2;
    if (evalAt(mid).totalNet < targetLoss) lo = mid;
    else hi = mid;
  }

  const ejectPx = round2((lo + hi) / 2);
  const distPct = round1(((ejectPx - effEntry) / effEntry) * 100);
  const snap = evalAt(ejectPx);
  // Suggested broker stop on uncapped shares sits ~1% above ejectPx (or -4% max)
  const uncappedStopPx = round2(Math.min(effEntry * 0.985, ejectPx * 1.012));

  return {
    maxLossUsd: Math.abs(targetLoss),
    ejectPx,
    distPct,
    remDte,
    ...snap,
    uncappedStopPx,
    tightWarning: Math.abs(distPct) < 2.8,
  };
}

/**
 * Evaluate AGENTS.md Guardrail #1 (Same-Layer Correlation & Peer-Bellwether Earnings Radar):
 *   - Flags if `ticker` sits in the same sub-layer (hard conflict) or same parent theme (soft conflict)
 *     as any already-active Put-Protected Strangle ticker (e.g., OKTA/S while holding CRWD).
 *   - Scans top institutional ($10B+ or largest 5) peers in the same ThemePulse layer and flags
 *     any peer reporting earnings before expiration (`peer.earnings_days <= dte`).
 */
export function evaluateLayerAndPeerGuardrails({
  ticker = "",
  dte = 28,
  stockMap = {},
  tickerLayer = {},
  activeTickers = [],
} = {}) {
  const tk = String(ticker || "").trim().toUpperCase();
  const effDte = Math.max(1, Math.round(toNum(dte) ?? 28));
  const layer = tickerLayer?.[tk] || null;
  const layerKey = layer?.key || (layer?.name ? `${layer.theme || ""}::${layer.name}` : null);
  const layerName = layer?.name || null;
  const themeName = layer?.theme || stockMap?.[tk]?.sector || null;

  const sameLayerConflicts = [];
  const sameThemeConflicts = [];
  for (const rawAct of activeTickers || []) {
    const act = String(rawAct || "").trim().toUpperCase();
    if (!act || act === tk) continue;
    const actLayer = tickerLayer?.[act] || null;
    const actKey = actLayer?.key || (actLayer?.name ? `${actLayer.theme || ""}::${actLayer.name}` : null);
    if (layerKey && actKey && layerKey === actKey) {
      sameLayerConflicts.push({ ticker: act, layerName: actLayer?.name || layerName });
    } else if (
      layer?.theme &&
      actLayer?.theme &&
      layer.theme === actLayer.theme
    ) {
      sameThemeConflicts.push({ ticker: act, theme: actLayer.theme, layerName: actLayer?.name || "" });
    }
  }

  // Gather peers in the exact same ThemePulse sub-layer
  const peerSet = new Set();
  if (Array.isArray(layer?.holds)) {
    for (const h of layer.holds) {
      if (h?.t && h.t !== tk) peerSet.add(h.t);
    }
  }
  if (layerKey && tickerLayer) {
    for (const [sym, lObj] of Object.entries(tickerLayer)) {
      if (sym === tk || !lObj) continue;
      const k = lObj.key || (lObj.name ? `${lObj.theme || ""}::${lObj.name}` : null);
      if (k === layerKey) peerSet.add(sym);
    }
  }

  const allPeers = [...peerSet]
    .map((sym) => {
      const s = stockMap?.[sym];
      if (!s) return null;
      const mcap = toNum(s.market_cap_raw) ?? 0;
      const erD = toNum(s.earnings_days);
      return {
        ticker: sym,
        mcap,
        mcapB: mcap > 0 ? round1(mcap / 1e9) : null,
        erDays: erD != null ? Math.round(erD) : null,
        erDisplay: s.earnings_display || null,
      };
    })
    .filter((p) => p && p.erDays != null && p.erDays >= 0);

  // Focus on institutional bellwethers ($10B+ or top 4 largest peers in the layer)
  const bigPeers = allPeers.filter((p) => p.mcap >= 10e9);
  const bellwethers = (bigPeers.length ? bigPeers : allPeers)
    .sort((a, b) => b.mcap - a.mcap)
    .slice(0, 6);

  const peerErBeforeExpiry = bellwethers
    .filter((p) => p.erDays <= effDte)
    .sort((a, b) => a.erDays - b.erDays || b.mcap - a.mcap);

  const nextPeerEr = bellwethers
    .filter((p) => p.erDays > effDte)
    .sort((a, b) => a.erDays - b.erDays)[0] || null;

  return {
    layerName,
    themeName,
    sameLayerConflicts,
    sameThemeConflicts,
    isCorrelated: sameLayerConflicts.length > 0,
    peerErBeforeExpiry,
    nextPeerEr,
    hasPeerErRisk: peerErBeforeExpiry.length > 0,
  };
}

/**
 * Build ranked "Best Put-Protected Covered Strangles" screener board from batched
 * `/api/options?mode=scan&shortPut=1&strangle=1` results.
 */
export function buildStrangleScreenerBoard(
  bundles,
  {
    stockMap = {},
    tickerLayer = {},
    rowByTicker = null,
    activeTickers = [],
    minDte = 25,
    maxDte = 30,
    budgetUsd = 40000,
  } = {}
) {
  const rows = [];
  for (const b of bundles || []) {
    if (!b?.ticker) continue;
    const tk = b.ticker;
    const chain = b.shortPutChain || b.selected || null;
    const s = stockMap?.[tk] || null;
    const topRow = rowByTicker?.get?.(tk) || null;
    const spot = toPos(b.spot) ?? toPos(s?.px_live) ?? toPos(s?.close);
    if (!chain || !spot) continue;

    const ema20 = toPos(s?.ema20_lvl) ?? (toNum(s?.sma20_pct) != null ? spot / (1 + s.sma20_pct / 100) : null);
    const sma50 = toPos(s?.sma50_lvl) ?? (toNum(s?.sma50_pct) != null ? spot / (1 + s.sma50_pct / 100) : null);
    const techZones = { spot, ema20, sma50, high52w: toPos(s?.high_52w) };

    const ladders = buildStrangleStrikeLadders(chain, {
      spot,
      fallbackIv: b.iv30 ?? null,
      techZones,
    });
    const putContract = ladders.defaultPut || null;
    const callContract = ladders.defaultCall || null;
    if (!putContract || !callContract) continue;

    const putWing = listProtectionWings(chain, {
      side: "put",
      shortStrike: putContract.strike,
      spot,
      fallbackIv: b.iv30 ?? null,
    }).defaultWing;

    const shares = Math.max(100, Math.round((budgetUsd / spot) / 10) * 10);
    const lotsByRunner = Math.max(1, Math.floor((shares * 0.7) / 100));
    const spreadW = putWing && putContract.strike > putWing.strike ? putContract.strike - putWing.strike : null;
    const maxByPutRisk = spreadW ? Math.max(1, Math.floor(2500 / (spreadW * 100))) : lotsByRunner;
    const lots = Math.min(lotsByRunner, maxByPutRisk);

    const erDaysRaw = toNum(s?.earnings_days);
    const evalRes = evaluateCoveredStrangleCampaign({
      ticker: tk,
      spot,
      shares,
      putContract,
      callContract,
      putWingContract: putWing,
      putQty: lots,
      callQty: lots,
      dte: chain.dte,
      erDays: erDaysRaw,
      techZones,
    });
    if (!evalRes) continue;

    const guard = evaluateLayerAndPeerGuardrails({
      ticker: tk,
      dte: chain.dte,
      stockMap,
      tickerLayer,
      activeTickers,
    });

    const erDays = erDaysRaw != null ? Math.round(erDaysRaw) : null;
    const erBeforeExpiry = erDays != null && erDays >= 0 && erDays <= chain.dte;
    const erBufferDays = erDays != null ? Math.round(erDays - chain.dte) : null;
    const putBelow50d = putContract.below50d === true;
    const liquid = Boolean(putContract.liquid && callContract.liquid);
    const ejectRoomOk = Boolean(evalRes.eject2k && !evalRes.eject2k.tightWarning);
    const isActive = activeTickers.includes(tk);

    // Composite score: prioritize ER-safe, peer-ER-safe, uncorrelated, within cap, clean -$2K eject room, then annualized yield
    let rankScore = evalRes.annYieldMaxCapPct;
    if (erBeforeExpiry) rankScore -= 60;
    if (guard.hasPeerErRisk) rankScore -= 25;
    if (guard.isCorrelated) rankScore -= 18;
    if (!evalRes.withinCap) rankScore -= 40;
    if (!ejectRoomOk) rankScore -= 12;
    if (putBelow50d) rankScore += 6;
    if (!liquid) rankScore -= 10;

    rows.push({
      ticker: tk,
      company: s?.company || s?.name || b.name || "",
      theme: guard.layerName ? `${guard.themeName ? `${guard.themeName} · ` : ""}${guard.layerName}` : (topRow?.theme || s?.sector || "—"),
      spot,
      expDate: chain.date || "",
      dte: chain.dte,
      inTargetDte: chain.dte >= minDte && chain.dte <= maxDte,
      shares: evalRes.shares,
      uncappedShares: evalRes.uncappedShares,
      lots,
      putContract,
      putWing,
      callContract,
      hasPutWing: evalRes.hasPutWing,
      putCredit: evalRes.putCredit,
      callCredit: evalRes.callCredit,
      totalCredit: evalRes.totalCredit,
      rocOnMaxCapPct: evalRes.rocOnMaxCapPct,
      annYieldMaxCapPct: evalRes.annYieldMaxCapPct,
      stockCost: evalRes.stockCost,
      putCollateral: evalRes.putCollateral,
      collateralFreed: evalRes.collateralFreed,
      totalMaxCapital: evalRes.totalMaxCapital,
      withinCap: evalRes.withinCap,
      probProfitZonePct: evalRes.probProfitZonePct,
      netBasis: evalRes.netBasis,
      eject2k: evalRes.eject2k,
      ejectRoomOk,
      putBelow50d,
      liquid,
      erDays,
      erBeforeExpiry,
      erBufferDays,
      guard,
      isActive,
      rankScore: round1(rankScore),
    });
  }

  rows.sort((a, b) => b.rankScore - a.rankScore || b.annYieldMaxCapPct - a.annYieldMaxCapPct);

  const counts = {
    total: rows.length,
    erSafe: rows.filter((r) => !r.erBeforeExpiry && !r.guard.hasPeerErRisk).length,
    uncorrelated: rows.filter((r) => !r.guard.isCorrelated).length,
    below50d: rows.filter((r) => r.putBelow50d).length,
  };

  return { rows, counts };
}

/**
 * Evaluate whether a ticker qualifies for a 2027 Put-Protected Covered Strangle
 * campaign under all 6 personal guardrails (AGENTS.md §4):
 *   1. A+ Strike Zone sector (Technology, Consumer Cyclical, Communication Services)
 *   2. $10B+ cap · RS >= 90 · ADR >= 3.5% · above 50d SMA
 *   3. Uncapped runner affordability (130+ shares + spread <= $100K max cap; px <= $650)
 *   4. ER-Safe for 21-35 DTE (ER >= 25d, or verified !erBeforeExpiry when chain loaded)
 *   5. Liquid options chain (when stranglePreview loaded, require liquid === true)
 *   6. Clear of 10-day post-loss washout & 2-strike 0-win cooldown
 */
export function evaluateStrangleEligibility(
  stock,
  {
    spot = null,
    stranglePreview = null,
    erDays = null,
    lastLossDaysAgo = null,
    maxSharePx = 650,
    minErDays = 25,
    minMcapUsd = 10e9,
    minRs = 90,
    minAdr = 3.5,
  } = {}
) {
  if (!stock || !stock.ticker) {
    return { eligible: false, shortReason: "No Data", reasons: ["Missing stock data"] };
  }
  const sym = String(stock.ticker).toUpperCase();
  const reasons = [];
  let shortReason = null;
  const fail = (shortLabel, detail) => {
    if (!shortReason) shortReason = shortLabel;
    reasons.push(detail);
  };

  if (TWO_STRIKE_COOLDOWN.has(sym)) {
    fail("2-Strike Cooldown", `${sym} is on 30d 2-strike 0-win cooldown`);
  }
  if (lastLossDaysAgo != null && lastLossDaysAgo >= 0 && lastLossDaysAgo <= 10) {
    fail(`10d Cooldown (${lastLossDaysAgo}d)`, `Stopped out ${lastLossDaysAgo}d ago — 10-day post-loss washout active`);
  }

  const mcap = toNum(stock.market_cap_raw) ?? 0;
  if (mcap < minMcapUsd) {
    fail("<$10B Cap", `Market cap ${stock.market_cap || "<$10B"} is below $10B institutional minimum`);
  }

  const sector = stock.sector || "";
  if (!STRANGLE_STRIKE_SECTORS.has(sector)) {
    fail(sector || "Non-Strike Sector", `Sector "${sector || "Unknown"}" is outside A+ Strike Zones (Tech / Cons Cyc / Comm Svcs)`);
  }

  const rs = toNum(stock.rs_rank) ?? 0;
  if (rs < minRs) {
    fail(`RS ${rs} < ${minRs}`, `RS ${rs} is below ${minRs} leader threshold`);
  }

  const adr = toNum(stock.adr20) ?? toNum(stock.adr_pct);
  if (adr != null && adr < minAdr) {
    fail(`ADR ${adr.toFixed(1)}%`, `ADR ${adr.toFixed(1)}% < ${minAdr}% (too slow for premium yield)`);
  }

  const above50 = stock.above_50ma === 1 || stock.above_50ma === true || (toNum(stock.sma50_pct) ?? -1) >= 0;
  if (!above50) {
    fail("< 50d SMA", "Trading below 50d SMA");
  }

  const px = toPos(spot) ?? toPos(stock.px_live) ?? toPos(stock.close) ?? toPos(stock.price);
  if (px != null && px > maxSharePx) {
    fail(`Px $${Math.round(px)} > $${maxSharePx}`, `130+ runner shares @ $${px.toFixed(0)} exceeds $100K max capital ceiling`);
  }

  const effEr = toNum(erDays) ?? toNum(stock.earnings_days);
  if (stranglePreview) {
    if (stranglePreview.erBeforeExpiry) {
      fail(`ER ${stranglePreview.erDays ?? effEr ?? "?"}d`, "Earnings falls before target 21–35 DTE expiration");
    }
    if (stranglePreview.liquid === false) {
      fail("Thin Opts", "Live option chain has wide bid-ask spreads or thin open interest");
    }
    if (stranglePreview.withinCap === false) {
      fail(">$100K Cap", `Total campaign max capital ($${Math.round(stranglePreview.totalMaxCapital).toLocaleString()}) exceeds $100K cap`);
    }
    if ((stranglePreview.uncappedShares ?? 0) < 30) {
      fail("<30 Runners", `Only ${stranglePreview.uncappedShares ?? 0} uncapped runner shares (need 30+)`);
    }
  } else if (effEr != null && effEr >= 0 && effEr < minErDays) {
    fail(`ER ${Math.round(effEr)}d`, `Earnings in ${Math.round(effEr)}d — too close for a 21–35 DTE ER-safe strangle`);
  }

  return {
    eligible: reasons.length === 0,
    shortReason: shortReason || null,
    reasons,
  };
}
