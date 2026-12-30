// api/options.js — Live Options Chain & Multi-Ticker Flow/Call Scanner
//
// Primary data source: Cboe CDN options JSON (exchange-computed Greeks, all
// expirations in one fast request, no crumb rate limits).
// Automatic fallback: Yahoo Finance v7 options API (query1/query2 crumb).
//
// Routes:
//   GET /api/options?ticker=QQQ[&date=UNIX][&swing=1][&shortPut=1&putDteMin=25&putDteMax=30]
//       → Single-ticker full option chain (plus optional 25–65 DTE swing expiry / short-put expiry)
//   GET /api/options?mode=scan&tickers=NVDA,PLTR,...[&shortPut=1&putDteMin=25&putDteMax=30]
//       → Batched multi-ticker scan (near-term flow + swing call / short-put chains)

import { requireAuth } from "./auth.js";
import { applyCors } from "./_lib/cors.js";
import { createLruCache, fetchYahooWithCrumb, YAHOO_USER_AGENT } from "./_lib/yahoo.js";
import { fetchSchwabOptionsFull } from "./_lib/schwab.js";
import { RISK_FREE_RATE, bsGreeks, bsPrice } from "../src/lead/optionsMath.js";

export const config = { maxDuration: 25 };

const UA = YAHOO_USER_AGENT;

// ── Warm bounded LRU caches (module-level across warm Vercel invocations) ────
const _schwabFullCache = createLruCache(250);
const _nasdaqFullCache = createLruCache(250);
const _cboeFullCache = createLruCache(250);
const _yahooCache = createLruCache(250);
const CHAIN_TTL_MS = 45 * 1000;
const SCAN_TTL_MS = 60 * 1000;

function cacheGet(cache, key) {
  return cache.get(key) ?? null;
}

function cacheSet(cache, key, data, ttlMs = CHAIN_TTL_MS) {
  cache.set(key, data, ttlMs);
}

function unixToIso(unix) {
  if (!unix || !Number.isFinite(unix)) return null;
  return new Date(unix * 1000).toISOString().slice(0, 10);
}

function isoToUnix(iso) {
  if (!iso) return null;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function calcDte(unix, nowMs = Date.now()) {
  if (!unix || !Number.isFinite(unix)) return 0;
  const expCloseMs = unix * 1000 + 20 * 3600 * 1000;
  return Math.max(0, Math.round((expCloseMs - nowMs) / (24 * 3600 * 1000)));
}

// Parse standard OCC symbol: NVDA261211P00130000 -> { expIso, expUnix, type, strike }
function parseOcc(sym) {
  const m = String(sym || "").match(/^([A-Z0-9.]+?)(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
  if (!m) return null;
  const expIso = `20${m[2]}-${m[3]}-${m[4]}`;
  return {
    expIso,
    expUnix: isoToUnix(expIso),
    type: m[5] === "C" ? "call" : "put",
    strike: Number(m[6]) / 1000,
  };
}

function isMonthlyOpex(iso) {
  if (!iso || iso.length < 10) return false;
  const dt = new Date(`${iso}T12:00:00Z`);
  return dt.getUTCDay() === 5 && dt.getUTCDate() >= 15 && dt.getUTCDate() <= 21;
}

// Pick best swing expiration in the 24–70 DTE sweet spot, strongly preferring
// monthly OPEX (3rd Friday, far higher liquidity/strikes than far weeklies).
function pickSwingExpiration(expirations, excludeUnix = null) {
  if (!Array.isArray(expirations) || !expirations.length) return null;
  const inBand = expirations.filter((e) => e.dte >= 24 && e.dte <= 70);
  const monthlyInBand = inBand.filter((e) => isMonthlyOpex(e.date));
  const pool = monthlyInBand.length
    ? monthlyInBand
    : inBand.length
      ? inBand
      : expirations.filter((e) => e.dte >= 14 && e.dte <= 100);
  if (!pool.length) return null;
  const best = [...pool].sort((a, b) => Math.abs(a.dte - 45) - Math.abs(b.dte - 45))[0];
  if (!best || best.unix === excludeUnix) return null;
  return best;
}

// Pick best short-put expiration inside [minDte, maxDte] (default 25–30 DTE).
// Prefers monthly OPEX when multiple expirations fall inside the window,
// otherwise picks the expiration closest to the window midpoint.
function pickShortPutExpiration(expirations, { minDte = 25, maxDte = 30 } = {}) {
  if (!Array.isArray(expirations) || !expirations.length) return null;
  const mid = (minDte + maxDte) / 2;
  const inBand = expirations.filter((e) => e.dte >= minDte && e.dte <= maxDte);
  const monthlyInBand = inBand.filter((e) => isMonthlyOpex(e.date));
  const widened = expirations.filter(
    (e) => e.dte >= Math.max(14, minDte - 8) && e.dte <= maxDte + 15
  );
  const pool = monthlyInBand.length
    ? monthlyInBand
    : inBand.length
      ? inBand
      : widened.length
        ? widened
        : expirations.filter((e) => e.dte >= 10 && e.dte <= 90);
  if (!pool.length) return null;
  return [...pool].sort((a, b) => Math.abs(a.dte - mid) - Math.abs(b.dte - mid))[0];
}

function compactChainForScan(chain, spot) {
  if (!chain || !spot) return chain;
  const keep = (arr) =>
    arr.filter((c) => {
      const moneyness = Math.abs(c.strike - spot) / spot;
      return moneyness <= 0.25 || c.vol >= 100 || c.oi >= 500;
    });
  return {
    ...chain,
    calls: keep(chain.calls),
    puts: keep(chain.puts),
  };
}

// Short-put / Strangle compact slice: retains OTM puts up to 42% below spot (covering
// both 0.20Δ short put and 0.06Δ long put wing) and optionally OTM calls up to +42%
// above spot when `includeCalls` is true for batch Put-Protected Strangle scanning.
function compactShortPutChain(chain, spot, { includeCalls = false } = {}) {
  if (!chain || !spot) return chain;
  const puts = (chain.puts || []).filter((c) => {
    const ratio = c.strike / spot;
    return ratio >= 0.58 && ratio <= 1.05;
  });
  const calls = includeCalls
    ? (chain.calls || []).filter((c) => {
        const ratio = c.strike / spot;
        return ratio >= 0.98 && ratio <= 1.42;
      })
    : [];
  return {
    ...chain,
    calls,
    puts,
  };
}

// ── Primary Source #1: Nasdaq OPRA Live Options API (real-time NBBO, all exps) ──
function parseNasdaqNum(raw) {
  if (raw == null) return null;
  const s = String(raw).replace(/[$,%\s,]/g, "").trim();
  if (!s || s === "--" || s === "N/A") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseNasdaqExpiryDate(label) {
  if (!label) return null;
  const ms = Date.parse(`${String(label).trim()} 00:00:00 UTC`);
  if (!Number.isFinite(ms)) return null;
  const iso = new Date(ms).toISOString().slice(0, 10);
  return { iso, unix: Math.floor(ms / 1000) };
}

function solveImpliedVol(price, S, K, T, type) {
  if (!(price > 0 && S > 0 && K > 0 && T > 0)) return null;
  const intr = type === "call" ? Math.max(0, S - K) : Math.max(0, K - S);
  if (price <= intr + 0.005) return null;
  let lo = 0.04;
  let hi = 3.5;
  if (bsPrice(S, K, T, RISK_FREE_RATE, hi, type) < price) return null;
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2;
    const val = bsPrice(S, K, T, RISK_FREE_RATE, mid, type);
    if (val < price) lo = mid;
    else hi = mid;
  }
  const iv = (lo + hi) / 2;
  return iv >= 0.04 && iv <= 3.4 ? Math.round(iv * 10000) / 10000 : null;
}

async function fetchNasdaqRaw(ticker, assetClass, timeoutMs = 5500) {
  const url = `https://api.nasdaq.com/api/quote/${encodeURIComponent(ticker)}/option-chain?assetclass=${assetClass}&limit=2500&fromdate=all&todate=undefined&excode=oprac&callput=callput&money=all&type=all`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "application/json, text/plain, */*",
      Referer: "https://www.nasdaq.com/",
      Origin: "https://www.nasdaq.com",
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) return null;
  const json = await resp.json();
  const rows = json?.data?.table?.rows;
  if (!Array.isArray(rows) || !rows.length) return null;
  return json.data;
}

async function fetchNasdaqFull(ticker, ttlMs = CHAIN_TTL_MS, { bypassCache = false, timeoutMs = 5500 } = {}) {
  if (!bypassCache) {
    const cached = cacheGet(_nasdaqFullCache, ticker);
    if (cached) return cached;
  }

  let data = await fetchNasdaqRaw(ticker, "stocks", timeoutMs);
  if (!data) data = await fetchNasdaqRaw(ticker, "etf", timeoutMs);
  if (!data) return null;

  const lastTradeStr = String(data.lastTrade || "");
  const spotMatch = lastTradeStr.match(/\$([0-9,]+(?:\.[0-9]+)?)/);
  const spot = spotMatch ? parseNasdaqNum(spotMatch[1]) : null;
  if (!(spot > 0)) return null;

  const nowMs = Date.now();
  const byExp = new Map();
  let curExp = null;

  for (const r of data.table?.rows || []) {
    if (r.expirygroup) {
      curExp = parseNasdaqExpiryDate(r.expirygroup);
      continue;
    }
    if (!curExp || !curExp.unix) continue;
    const expCloseMs = curExp.unix * 1000 + 21 * 3600 * 1000;
    if (expCloseMs < nowMs) continue;

    const strike = parseNasdaqNum(r.strike);
    if (!(strike > 0)) continue;

    let bucket = byExp.get(curExp.unix);
    if (!bucket) {
      bucket = {
        unix: curExp.unix,
        date: curExp.iso,
        dte: calcDte(curExp.unix, nowMs),
        calls: [],
        puts: [],
      };
      byExp.set(curExp.unix, bucket);
    }

    const T = Math.max(0.5, bucket.dte) / 365;
    const inIvBand = strike / spot >= 0.55 && strike / spot <= 1.55;

    const buildLeg = (type) => {
      const pfx = type === "call" ? "c" : "p";
      const bid = parseNasdaqNum(r[`${pfx}_Bid`]) ?? 0;
      const ask = parseNasdaqNum(r[`${pfx}_Ask`]) ?? 0;
      const last = parseNasdaqNum(r[`${pfx}_Last`]) ?? 0;
      const vol = parseNasdaqNum(r[`${pfx}_Volume`]) ?? 0;
      const oi = parseNasdaqNum(r[`${pfx}_Openinterest`]) ?? 0;
      const chg = parseNasdaqNum(r[`${pfx}_Change`]);
      if (bid === 0 && ask === 0 && last === 0 && oi === 0) return null;

      const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : last > 0 ? last : ask || bid;
      const iv = inIvBand && mid > 0 ? solveImpliedVol(mid, spot, strike, T, type) : null;
      const g = iv != null ? bsGreeks(spot, strike, T, RISK_FREE_RATE, iv, type) : null;

      return {
        sym: `${ticker.toUpperCase()}${curExp.iso.replace(/-/g, "").slice(2)}${type === "call" ? "C" : "P"}${String(Math.round(strike * 1000)).padStart(8, "0")}`,
        strike,
        bid,
        ask,
        last,
        chg,
        chgPct: null,
        vol,
        oi,
        iv,
        delta: g ? g.delta : null,
        gamma: g ? g.gamma : null,
        theta: g ? g.theta : null,
        vega: g ? g.vega : null,
        itm: type === "call" ? strike < spot : strike > spot,
        exp: curExp.unix,
      };
    };

    const cLeg = buildLeg("call");
    const pLeg = buildLeg("put");
    if (cLeg) bucket.calls.push(cLeg);
    if (pLeg) bucket.puts.push(pLeg);
  }

  const expirations = [...byExp.values()]
    .filter((b) => b.calls.length || b.puts.length)
    .sort((a, b) => a.unix - b.unix)
    .map((b) => {
      b.calls.sort((x, y) => x.strike - y.strike);
      b.puts.sort((x, y) => x.strike - y.strike);
      return { unix: b.unix, date: b.date, dte: b.dte };
    });

  if (!expirations.length) return null;

  // Estimate iv30 from ATM options of expiration closest to 30 DTE
  const exp30 = [...expirations].sort((a, b) => Math.abs(a.dte - 30) - Math.abs(b.dte - 30))[0];
  const ch30 = exp30 ? byExp.get(exp30.unix) : null;
  const atmIvs = ch30
    ? [...ch30.calls, ...ch30.puts]
        .filter((x) => x.iv != null && x.iv > 0.04)
        .sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot))
        .slice(0, 4)
        .map((x) => x.iv)
    : [];
  const iv30 = atmIvs.length
    ? Math.round((atmIvs.reduce((s, v) => s + v, 0) / atmIvs.length) * 10000) / 10000
    : null;

  const full = {
    source: "nasdaq",
    ticker: ticker.toUpperCase(),
    name: "",
    spot,
    changePct: null,
    prevClose: null,
    iv30,
    stale: false,
    staleAsOf: null,
    expirations,
    byExp,
    asOf: new Date().toISOString(),
  };
  cacheSet(_nasdaqFullCache, ticker, full, ttlMs);
  return full;
}

// ── Secondary Source #2: Cboe Delayed/Live Options CDN ───────────────────────
async function fetchCboeFull(ticker, ttlMs = CHAIN_TTL_MS, { bypassCache = false } = {}) {
  if (!bypassCache) {
    const cached = cacheGet(_cboeFullCache, ticker);
    if (cached) return cached;
  }

  // Cboe uses _SPX / _VIX for indexes, plain ticker for stocks/ETFs
  const clean = ticker.replace(/^\^/, "_");
  const url = `https://cdn.cboe.com/api/global/delayed_quotes/options/${encodeURIComponent(clean)}.json`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "application/json",
      Referer: "https://www.cboe.com/",
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!resp.ok) return null;
  const json = await resp.json();
  const d = json?.data;
  if (!d || !Array.isArray(d.options) || !d.options.length) return null;

  const spot =
    (Number.isFinite(d.current_price) && d.current_price > 0 ? d.current_price : null) ??
    (Number.isFinite(d.close) && d.close > 0 ? d.close : null);
  if (!spot) return null;

  const prevClose = Number.isFinite(d.prev_day_close) && d.prev_day_close > 0 ? d.prev_day_close : null;
  const changePct =
    Number.isFinite(d.percent_change)
      ? d.percent_change
      : prevClose
        ? Math.round(((spot / prevClose) - 1) * 10000) / 100
        : null;

  const nowMs = Date.now();
  const byExp = new Map(); // expUnix -> { unix, date, dte, calls, puts }
  let stale = false;
  let staleAsOf = null;

  // Detect frozen Cboe CDN timestamps (> 4 days old)
  const rawTs = d.timestamp || d.last_trade_time || null;
  if (rawTs) {
    const parsedTs = Date.parse(String(rawTs).replace(" ", "T") + (String(rawTs).includes("Z") ? "" : "Z"));
    if (Number.isFinite(parsedTs) && nowMs - parsedTs > 4 * 24 * 3600 * 1000) {
      stale = true;
      staleAsOf = String(rawTs).slice(0, 10);
    }
  }

  for (const o of d.options) {
    const parsed = parseOcc(o.option);
    if (!parsed || !parsed.expUnix) continue;
    // Purge already-expired option dates (past market close on expiration day)
    const expCloseMs = parsed.expUnix * 1000 + 21 * 3600 * 1000;
    if (expCloseMs < nowMs) {
      // If an expiration > 18h in the past is still in Cboe's file, the whole Cboe CDN file is frozen/stale
      if (nowMs - expCloseMs > 18 * 3600 * 1000) {
        stale = true;
        if (!staleAsOf || parsed.expIso > staleAsOf) staleAsOf = parsed.expIso;
      }
      continue;
    }
    let bucket = byExp.get(parsed.expUnix);
    if (!bucket) {
      bucket = {
        unix: parsed.expUnix,
        date: parsed.expIso,
        dte: calcDte(parsed.expUnix, nowMs),
        calls: [],
        puts: [],
      };
      byExp.set(parsed.expUnix, bucket);
    }
    const isCall = parsed.type === "call";
    const row = {
      sym: o.option || "",
      strike: parsed.strike,
      bid: Number.isFinite(o.bid) ? o.bid : 0,
      ask: Number.isFinite(o.ask) ? o.ask : 0,
      last: Number.isFinite(o.last_trade_price) ? o.last_trade_price : 0,
      chg: Number.isFinite(o.change) ? o.change : null,
      chgPct: Number.isFinite(o.percent_change) ? o.percent_change : null,
      vol: Number.isFinite(o.volume) ? o.volume : 0,
      oi: Number.isFinite(o.open_interest) ? o.open_interest : 0,
      iv: Number.isFinite(o.iv) && o.iv > 0 ? o.iv : null,
      delta: Number.isFinite(o.delta) ? Math.round(o.delta * 1000) / 1000 : null,
      gamma: Number.isFinite(o.gamma) ? Math.round(o.gamma * 100000) / 100000 : null,
      theta: Number.isFinite(o.theta) ? Math.round(o.theta * 1000) / 1000 : null,
      vega: Number.isFinite(o.vega) ? Math.round(o.vega * 1000) / 1000 : null,
      itm: isCall ? parsed.strike < spot : parsed.strike > spot,
      exp: parsed.expUnix,
    };
    if (isCall) bucket.calls.push(row);
    else bucket.puts.push(row);
  }

  const expirations = [...byExp.values()]
    .sort((a, b) => a.unix - b.unix)
    .map((b) => {
      b.calls.sort((x, y) => x.strike - y.strike);
      b.puts.sort((x, y) => x.strike - y.strike);
      return { unix: b.unix, date: b.date, dte: b.dte };
    });

  if (!expirations.length) return null;

  const full = {
    source: "cboe",
    ticker: ticker.toUpperCase(),
    name: d.name || "",
    spot,
    changePct,
    prevClose,
    iv30: Number.isFinite(d.iv30) ? d.iv30 : null,
    stale,
    staleAsOf,
    expirations,
    byExp,
    asOf: new Date().toISOString(),
  };
  cacheSet(_cboeFullCache, ticker, full, ttlMs);
  return full;
}

function contractMidPrice(c) {
  if (!c) return 0;
  const bid = Number.isFinite(c.bid) && c.bid > 0 ? c.bid : 0;
  const ask = Number.isFinite(c.ask) && c.ask > 0 ? c.ask : 0;
  if (bid > 0 && ask > 0) return Math.round(((bid + ask) / 2) * 100) / 100;
  if (Number.isFinite(c.last) && c.last > 0) return Math.round(c.last * 100) / 100;
  return Math.round((ask || bid || 0) * 100) / 100;
}

// Pick up to `maxExps` well-spaced expirations across the volatility term structure
// (all near-term weeklies/monthlies up to ~95 DTE + quarterly/LEAP anchors).
function pickSurfaceExpirations(expirations, maxExps = 10) {
  if (!Array.isArray(expirations) || !expirations.length) return [];
  const valid = expirations.filter((e) => e && Number.isFinite(e.unix) && e.dte >= 1);
  if (valid.length <= maxExps) return valid;

  const picked = [];
  const seen = new Set();
  const add = (e) => {
    if (!e || seen.has(e.unix)) return;
    seen.add(e.unix);
    picked.push(e);
  };

  // Up to 5 nearest expirations (weeklies + near monthlies)
  for (const e of valid.slice(0, 5)) add(e);
  // Monthly OPEX anchors up to ~120 DTE
  for (const e of valid) {
    if (picked.length >= maxExps - 2) break;
    if (e.dte <= 125 && isMonthlyOpex(e.date)) add(e);
  }
  // Spread remaining slots across far-dated expirations
  const far = valid.filter((e) => !seen.has(e.unix));
  const rem = maxExps - picked.length;
  if (rem > 0 && far.length) {
    for (let i = 0; i < rem; i++) {
      const idx = rem === 1
        ? Math.floor(far.length / 2)
        : Math.min(far.length - 1, Math.round((i / (rem - 1)) * (far.length - 1)));
      add(far[idx]);
    }
  }
  return picked.sort((a, b) => a.unix - b.unix).slice(0, maxExps);
}

// Build a compact multi-expiration volatility surface (expirations × ~21 common strikes)
// from an already-fetched Cboe full chain (zero extra network calls).
function buildSurfaceFromChains(chains, spot, { maxCols = 22 } = {}) {
  if (!Array.isArray(chains) || !chains.length || !(spot > 0)) return null;

  // Gather candidate strikes within [-30%, +34%] of spot across chains, ranked by frequency
  const freq = new Map();
  for (const ch of chains) {
    const seenInRow = new Set();
    for (const c of [...(ch.puts || []), ...(ch.calls || [])]) {
      if (!Number.isFinite(c?.strike) || c.strike <= 0) continue;
      const ratio = c.strike / spot;
      if (ratio < 0.68 || ratio > 1.36) continue;
      if (seenInRow.has(c.strike)) continue;
      seenInRow.add(c.strike);
      freq.set(c.strike, (freq.get(c.strike) || 0) + 1);
    }
  }
  if (!freq.size) return null;

  // Prefer strikes appearing in multiple expirations (or all strikes if only 1–2 expirations)
  const minCount = chains.length >= 4 ? Math.max(2, Math.floor(chains.length * 0.45)) : 1;
  let candidates = [...freq.entries()]
    .filter(([, cnt]) => cnt >= minCount)
    .map(([k]) => k)
    .sort((a, b) => a - b);
  if (candidates.length < 10) {
    candidates = [...freq.keys()].sort((a, b) => a - b);
  }

  // Downsample evenly around spot to at most `maxCols` columns while keeping ATM strike
  let strikes = candidates;
  if (candidates.length > maxCols) {
    const atmIdx = candidates.reduce(
      (best, k, i) => (Math.abs(k - spot) < Math.abs(candidates[best] - spot) ? i : best),
      0
    );
    const chosenIdx = new Set([atmIdx, 0, candidates.length - 1]);
    const step = (candidates.length - 1) / (maxCols - 1);
    for (let i = 0; i < maxCols; i++) {
      chosenIdx.add(Math.min(candidates.length - 1, Math.round(i * step)));
    }
    strikes = [...chosenIdx]
      .sort((a, b) => a - b)
      .slice(0, maxCols)
      .map((i) => candidates[i]);
  }

  const slimSide = (c) => {
    if (!c) return null;
    const mid = contractMidPrice(c);
    return {
      mid,
      bid: c.bid || 0,
      ask: c.ask || 0,
      iv: Number.isFinite(c.iv) && c.iv > 0 ? Math.round(c.iv * 10000) / 10000 : null,
      d: Number.isFinite(c.delta) ? c.delta : null,
      t: Number.isFinite(c.theta) ? c.theta : null,
      v: Number.isFinite(c.vega) ? c.vega : null,
      chg: Number.isFinite(c.chg) ? Math.round(c.chg * 100) / 100 : null,
      oi: c.oi || 0,
      vol: c.vol || 0,
    };
  };

  const rows = chains.map((ch) => {
    const putMap = new Map((ch.puts || []).map((c) => [c.strike, c]));
    const callMap = new Map((ch.calls || []).map((c) => [c.strike, c]));

    // Estimate ATM IV from the two strikes closest to spot
    const atmCandidates = [...(ch.calls || []), ...(ch.puts || [])]
      .filter((c) => Number.isFinite(c.iv) && c.iv > 0.02 && c.iv < 4)
      .sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot))
      .slice(0, 4);
    const atmIv = atmCandidates.length
      ? Math.round(
          (atmCandidates.reduce((s, c) => s + c.iv, 0) / atmCandidates.length) * 10000
        ) / 10000
      : null;

    const cells = strikes.map((k) => {
      const p = slimSide(putMap.get(k));
      const c = slimSide(callMap.get(k));
      if (!p && !c) return null;
      return { k, p, c };
    });

    return {
      unix: ch.unix,
      date: ch.date,
      dte: ch.dte,
      isMonthly: isMonthlyOpex(ch.date),
      atmIv,
      cells,
    };
  });

  return { strikes, rows };
}

function sliceCboeBundle(
  full,
  {
    dateUnix = null,
    wantSwing = true,
    wantShortPut = false,
    wantStrangle = false,
    wantSurface = false,
    putDteMin = 25,
    putDteMax = 30,
    compact = false,
  } = {}
) {
  const targetExp = (dateUnix && full.byExp.has(dateUnix) ? full.byExp.get(dateUnix) : null)
    || full.byExp.get(full.expirations[0].unix);
  if (!targetExp) return null;

  let swingExp = null;
  if (wantSwing && !(targetExp.dte >= 24 && targetExp.dte <= 70)) {
    const sw = pickSwingExpiration(full.expirations, targetExp.unix);
    if (sw) swingExp = full.byExp.get(sw.unix) || null;
  }

  let shortPutExp = null;
  if (wantShortPut) {
    const sp = pickShortPutExpiration(full.expirations, { minDte: putDteMin, maxDte: putDteMax });
    if (sp) shortPutExp = full.byExp.get(sp.unix) || null;
  }

  let surface = null;
  if (wantSurface) {
    const surfExps = pickSurfaceExpirations(full.expirations, 10);
    // Ensure currently selected expiry is always included in the surface matrix
    if (targetExp && !surfExps.some((e) => e.unix === targetExp.unix)) {
      surfExps.push({ unix: targetExp.unix, date: targetExp.date, dte: targetExp.dte });
      surfExps.sort((a, b) => a.unix - b.unix);
    }
    const surfChains = surfExps.map((e) => full.byExp.get(e.unix)).filter(Boolean);
    surface = buildSurfaceFromChains(surfChains, full.spot, { maxCols: 22 });
  }

  return {
    source: full.source || "cboe",
    ticker: full.ticker,
    name: full.name,
    spot: full.spot,
    changePct: full.changePct,
    prevClose: full.prevClose,
    iv30: full.iv30,
    stale: Boolean(full.stale),
    staleAsOf: full.staleAsOf || null,
    expirations: full.expirations,
    selected: compact ? compactChainForScan(targetExp, full.spot) : targetExp,
    swingChain: swingExp ? (compact ? compactChainForScan(swingExp, full.spot) : swingExp) : null,
    shortPutChain: shortPutExp
      ? (compact ? compactShortPutChain(shortPutExp, full.spot, { includeCalls: wantStrangle }) : shortPutExp)
      : null,
    surface,
    asOf: full.asOf,
  };
}

// ── Secondary Fallback: Yahoo Finance v7 Options (shared crumb helper) ───────
function slimYahooContract(c) {
  return {
    sym: c.contractSymbol || "",
    strike: Number.isFinite(c.strike) ? c.strike : null,
    bid: Number.isFinite(c.bid) ? c.bid : 0,
    ask: Number.isFinite(c.ask) ? c.ask : 0,
    last: Number.isFinite(c.lastPrice) ? c.lastPrice : 0,
    chg: Number.isFinite(c.change) ? c.change : null,
    chgPct: Number.isFinite(c.percentChange) ? c.percentChange : null,
    vol: Number.isFinite(c.volume) ? c.volume : 0,
    oi: Number.isFinite(c.openInterest) ? c.openInterest : 0,
    iv: Number.isFinite(c.impliedVolatility) ? c.impliedVolatility : null,
    itm: Boolean(c.inTheMoney),
    exp: c.expiration || null,
  };
}

async function fetchYahooOptionsRaw(ticker, dateUnix = null) {
  const resp = await fetchYahooWithCrumb(
    ({ crumb, host }) => {
      const qs = new URLSearchParams({ crumb });
      if (dateUnix) qs.set("date", String(dateUnix));
      return `https://${host}/v7/finance/options/${encodeURIComponent(ticker)}?${qs.toString()}`;
    },
    { timeoutMs: 9000 }
  );
  if (!resp.ok) throw new Error(`Yahoo options ${ticker} HTTP ${resp.status}`);
  const json = await resp.json();
  return json?.optionChain?.result?.[0] || null;
}

function normalizeYahooResult(raw, nowMs = Date.now()) {
  if (!raw) return null;
  const q = raw.quote || {};
  const spot =
    (Number.isFinite(q.regularMarketPrice) && q.regularMarketPrice > 0 ? q.regularMarketPrice : null) ??
    (Number.isFinite(q.postMarketPrice) && q.postMarketPrice > 0 ? q.postMarketPrice : null) ??
    (Number.isFinite(q.preMarketPrice) && q.preMarketPrice > 0 ? q.preMarketPrice : null);
  const expirations = (raw.expirationDates || [])
    .filter((u) => Number.isFinite(u) && u * 1000 + 21 * 3600 * 1000 >= nowMs)
    .map((u) => ({ unix: u, date: unixToIso(u), dte: calcDte(u, nowMs) }));
  const opt = raw.options?.[0] || {};
  const selUnix = opt.expirationDate || expirations[0]?.unix || null;
  return {
    source: "yahoo",
    ticker: (raw.underlyingSymbol || q.symbol || "").toUpperCase(),
    name: q.shortName || q.longName || "",
    spot,
    changePct: Number.isFinite(q.regularMarketChangePercent) ? q.regularMarketChangePercent : null,
    prevClose: Number.isFinite(q.regularMarketPreviousClose) ? q.regularMarketPreviousClose : null,
    expirations,
    chain: {
      unix: selUnix,
      date: unixToIso(selUnix),
      dte: calcDte(selUnix, nowMs),
      calls: (opt.calls || []).map(slimYahooContract).filter((c) => c.strike != null),
      puts: (opt.puts || []).map(slimYahooContract).filter((c) => c.strike != null),
    },
  };
}

async function fetchYahooBundle(
  ticker,
  {
    dateUnix = null,
    wantSwing = true,
    wantShortPut = false,
    wantStrangle = false,
    wantSurface = false,
    putDteMin = 25,
    putDteMax = 30,
    compact = false,
  } = {}
) {
  const key = `${ticker}|${dateUnix || "near"}|${wantSwing ? 1 : 0}|${wantShortPut ? `${putDteMin}-${putDteMax}` : 0}|${wantStrangle ? 1 : 0}|${wantSurface ? 1 : 0}|${compact ? 1 : 0}`;
  const cached = cacheGet(_yahooCache, key);
  if (cached) return cached;

  const raw = await fetchYahooOptionsRaw(ticker, dateUnix);
  const base = normalizeYahooResult(raw);
  if (!base || !base.spot) return null;

  let swingChain = null;
  if (wantSwing && !((base.chain?.dte ?? 0) >= 24 && (base.chain?.dte ?? 0) <= 70)) {
    const target = pickSwingExpiration(base.expirations, base.chain?.unix);
    if (target) {
      try {
        const sRaw = await fetchYahooOptionsRaw(ticker, target.unix);
        const sNorm = normalizeYahooResult(sRaw);
        if (sNorm?.chain) swingChain = sNorm.chain;
      } catch { /* ignore */ }
    }
  }

  let shortPutChain = null;
  if (wantShortPut) {
    const spTarget = pickShortPutExpiration(base.expirations, { minDte: putDteMin, maxDte: putDteMax });
    if (spTarget) {
      if (spTarget.unix === base.chain?.unix) {
        shortPutChain = base.chain;
      } else if (spTarget.unix === swingChain?.unix) {
        shortPutChain = swingChain;
      } else {
        try {
          const spRaw = await fetchYahooOptionsRaw(ticker, spTarget.unix);
          const spNorm = normalizeYahooResult(spRaw);
          if (spNorm?.chain) shortPutChain = spNorm.chain;
        } catch { /* ignore */ }
      }
    }
  }

  let surface = null;
  if (wantSurface) {
    const uniq = [];
    const seen = new Set();
    for (const ch of [base.chain, shortPutChain, swingChain]) {
      if (ch && ch.unix && !seen.has(ch.unix)) {
        seen.add(ch.unix);
        uniq.push(ch);
      }
    }
    uniq.sort((a, b) => a.unix - b.unix);
    surface = buildSurfaceFromChains(uniq, base.spot, { maxCols: 22 });
  }

  const payload = {
    source: "yahoo",
    ticker: base.ticker,
    name: base.name,
    spot: base.spot,
    changePct: base.changePct,
    prevClose: base.prevClose,
    expirations: base.expirations,
    selected: compact ? compactChainForScan(base.chain, base.spot) : base.chain,
    swingChain: swingChain ? (compact ? compactChainForScan(swingChain, base.spot) : swingChain) : null,
    shortPutChain: shortPutChain
      ? (compact ? compactShortPutChain(shortPutChain, base.spot, { includeCalls: wantStrangle }) : shortPutChain)
      : null,
    surface,
    asOf: new Date().toISOString(),
  };
  cacheSet(_yahooCache, key, payload, compact ? SCAN_TTL_MS : CHAIN_TTL_MS);
  return payload;
}

// ── Tier-0 Primary Source: Charles Schwab Market Data Production (real-time OPRA + Greeks) ──
async function fetchSchwabCached(ticker, ttlMs = CHAIN_TTL_MS, { bypassCache = false, timeoutMs = 8000 } = {}) {
  if (!bypassCache) {
    const cached = cacheGet(_schwabFullCache, ticker);
    if (cached) return cached;
  }
  const full = await fetchSchwabOptionsFull(ticker, { timeoutMs });
  if (full) cacheSet(_schwabFullCache, ticker, full, ttlMs);
  return full;
}

// ── Unified Fetch:
//   - Tier 0 (always first when connected): Charles Schwab real-time OPRA + Greeks (120 req/min)
//   - Single-ticker fallback: Nasdaq OPRA live → fresh Cboe → Yahoo v7
//   - Batch Screener fallback: Fresh Cboe CDN → Nasdaq only on stale/missing → Yahoo v7
async function fetchTickerBundle(ticker, opts = {}) {
  const isBatch = Boolean(opts.compact);
  const ttl = isBatch ? SCAN_TTL_MS : CHAIN_TTL_MS;
  const bypassCache = Boolean(opts.bypassCache);

  // 0. Charles Schwab Market Data Production (official live OPRA NBBO + thinkorswim Greeks)
  try {
    const schFull = await fetchSchwabCached(ticker, ttl, {
      bypassCache,
      timeoutMs: isBatch ? 6500 : 8000,
    });
    if (schFull) return sliceCboeBundle(schFull, opts);
  } catch { /* fall through to public fallbacks */ }

  if (isBatch) {
    let cboeFull = null;
    try {
      cboeFull = await fetchCboeFull(ticker, ttl, { bypassCache });
      if (cboeFull && !cboeFull.stale) return sliceCboeBundle(cboeFull, opts);
    } catch { /* fall through to Nasdaq */ }

    try {
      const nqFull = await fetchNasdaqFull(ticker, ttl, { bypassCache, timeoutMs: 4500 });
      if (nqFull) return sliceCboeBundle(nqFull, opts);
    } catch { /* fall through to Yahoo */ }

    try {
      const yBundle = await fetchYahooBundle(ticker, opts);
      if (yBundle) return yBundle;
    } catch { /* fall back to stale-tagged Cboe */ }

    if (cboeFull) return sliceCboeBundle(cboeFull, opts);
    return null;
  }

  // Single-ticker view: Nasdaq OPRA live first (5.5s fast failover)
  try {
    const nqFull = await fetchNasdaqFull(ticker, ttl, { bypassCache, timeoutMs: 5500 });
    if (nqFull) return sliceCboeBundle(nqFull, opts);
  } catch { /* fall through to Cboe */ }

  let cboeFull = null;
  try {
    cboeFull = await fetchCboeFull(ticker, ttl, { bypassCache });
    if (cboeFull && !cboeFull.stale) return sliceCboeBundle(cboeFull, opts);
  } catch { /* fall through to Yahoo */ }

  try {
    const yBundle = await fetchYahooBundle(ticker, opts);
    if (yBundle) return yBundle;
  } catch { /* fall back to stale-tagged Cboe if Yahoo rate-limited */ }

  if (cboeFull) return sliceCboeBundle(cboeFull, opts);
  return null;
}

async function runPool(items, concurrency, fn) {
  const out = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const cur = idx++;
      try {
        out[cur] = await fn(items[cur]);
      } catch {
        out[cur] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: "GET, OPTIONS" });
  if (req.method === "OPTIONS") return res.status(200).end();
  if (!requireAuth(req, res)) return;

  const {
    mode,
    ticker: tickerRaw,
    date: dateRaw,
    tickers: tickersRaw,
    swing,
    shortPut,
    strangle: strangleRaw,
    surface: surfaceRaw,
    nocache: nocacheRaw,
    putDteMin: putDteMinRaw,
    putDteMax: putDteMaxRaw,
  } = req.query || {};

  const wantShortPut = shortPut === "1" || shortPut === "true";
  const wantStrangle = strangleRaw === "1" || strangleRaw === "true";
  const wantSurface = surfaceRaw === "1" || surfaceRaw === "true";
  const bypassCache = nocacheRaw === "1" || nocacheRaw === "true";
  const parsedMin = Number(putDteMinRaw);
  const parsedMax = Number(putDteMaxRaw);
  const putDteMin = Number.isFinite(parsedMin) && parsedMin >= 7 && parsedMin <= 90 ? Math.round(parsedMin) : 25;
  const putDteMax =
    Number.isFinite(parsedMax) && parsedMax >= putDteMin && parsedMax <= 120
      ? Math.round(parsedMax)
      : Math.max(putDteMin + 5, 30);

  // ── Route 1: Multi-ticker batch scan (Swing Call / Short Put / Unusual Flow) ──
  if (mode === "scan") {
    const list = String(tickersRaw || "")
      .split(",")
      .map((t) => t.trim().toUpperCase())
      .filter((t) => /^[A-Z0-9.-]{1,10}$/.test(t));
    const unique = [...new Set(list)].slice(0, 24);
    if (!unique.length) {
      return res.status(400).json({ error: "tickers query param required (comma-separated, up to 24)" });
    }
    try {
      const results = await runPool(unique, 6, (t) =>
        fetchTickerBundle(t, {
          wantSwing: swing !== "0",
          wantShortPut: wantShortPut || wantStrangle,
          wantStrangle,
          putDteMin,
          putDteMax,
          compact: true,
        })
      );
      res.setHeader("Cache-Control", "private, max-age=30");
      return res.status(200).json({
        items: results.filter(Boolean),
        requested: unique.length,
        asOf: new Date().toISOString(),
      });
    } catch (e) {
      return res.status(502).json({ error: e.message || "Options batch scan failed" });
    }
  }

  // ── Route 2: Single-ticker full option chain ─────────────────────────────
  const ticker = String(tickerRaw || "").trim().toUpperCase();
  if (!ticker || !/^[A-Z0-9.-]{1,10}$/.test(ticker)) {
    return res.status(400).json({ error: "Valid ticker query param required" });
  }
  const dateUnix = dateRaw && /^\d{9,12}$/.test(String(dateRaw)) ? Number(dateRaw) : null;
  const wantSwing = swing !== "0";

  try {
    const bundle = await fetchTickerBundle(ticker, {
      dateUnix,
      wantSwing,
      wantShortPut,
      wantSurface,
      bypassCache,
      putDteMin,
      putDteMax,
      compact: false,
    });
    if (!bundle) {
      return res.status(404).json({ error: `No options chain available for ${ticker}` });
    }
    res.setHeader("Cache-Control", bypassCache ? "private, no-store" : "private, max-age=30");
    return res.status(200).json(bundle);
  } catch (e) {
    return res.status(502).json({ error: e.message || `Options lookup failed for ${ticker}` });
  }
}
