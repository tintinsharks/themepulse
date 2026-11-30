import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import marketQualityHandler, {
  config,
  USER_STATE_KEY,
  FOMC_DATES,
  extractMonitorMetrics,
  scoreBreadth,
  scoreExecution,
  scoreMacro,
  scoreVolatility,
  computeCboeOptionsSentiment,
  buildQuadrant,
  _resetMarketQualityCache,
} from "../api/market-quality.js";
import { createToken } from "../api/auth.js";

const ROOT = process.cwd();
const REAL_MONITOR = JSON.parse(fs.readFileSync(path.join(ROOT, "public/market_monitor.json"), "utf8"));
const REAL_BREADTH = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/breadth.json"), "utf8"));
const REAL_UNIVERSE = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/universe_health.json"), "utf8"));
const REAL_RS_ROTATION = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/rs_rotation.json"), "utf8"));

// Deterministic frozen fixtures mirroring the real public/*.json schema so daily
// pipeline refreshes never cause false CI failures on snapshot counts.
const FIXTURE_MONITOR = {
  current: {
    date: "2026-11-27",
    up_4pct: 86,
    down_4pct: 9,
    up_25q: 197,
    down_25q: 809,
    up_25m: 136,
    down_25m: 397,
    up_50m: 28,
    down_50m: 25,
    up_13_34d: 737,
    down_13_34d: 1064,
    t2108: 45.9,
    total_stocks: 4387,
    ratio_5d: 0,
    ratio_10d: 0,
  },
  gauges: REAL_MONITOR.gauges,
  history: [
    {
      date: "2026-11-27",
      up_4pct: 86,
      down_4pct: 9,
      t2108: 45.9,
      total_stocks: 4387,
      ratio_5d: 9.56,
      ratio_10d: 9.56,
    },
  ],
};

const FIXTURE_BREADTH = {
  current: {
    pct_above_20ema: 50.3,
    pct_above_50ema: 48,
    pct_above_200ema: 53,
    pct_10_over_20: 39,
    n: 300,
  },
  conditions: {
    sma_grid: { sma20: 50.3, sma50: 49, sma200: 53 },
    qulla: { net_hl: { nh: 256, nl: 84 } },
  },
  ad_history: [{ date: "2026-11-27", adv: 2445, dec: 448, nh: 256, nl: 84 }],
};

const FIXTURE_UNIVERSE = { universe: 2893 };

const FIXTURE_RS_ROTATION = {
  layers: [
    {
      theme: "Cyber",
      name: "Platform + Endpoint",
      st: "lead",
      now: 88,
      holds: [
        { t: "OKTA", s: 98 },
        { t: "CRWD", s: 86 },
      ],
    },
  ],
};

function mockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    ended: false,
    setHeader(k, v) { headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    end() { this.ended = true; return this; },
  };
}

test("config.maxDuration aligns with vercel.json (30s) and Upstash key is tp_user_state", () => {
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8"));
  assert.equal(config.maxDuration, 30);
  assert.equal(config.maxDuration, vercel.functions["api/market-quality.js"].maxDuration);
  assert.equal(USER_STATE_KEY, "tp_user_state");
});

test("extractMonitorMetrics reads monitor.current, falls back to history.at(-1) on 0/null ratios, and ignores gauges descriptors", () => {
  // Fixture matches real market_monitor.json shape: current.ratio_5d=0, current.ratio_10d=0, history[-1]=9.56, gauges={label,type,...}
  const m = extractMonitorMetrics(FIXTURE_MONITOR);
  assert.equal(m.up_4pct, 86);
  assert.equal(m.down_4pct, 9);
  assert.equal(m.t2108, 45.9);
  assert.equal(m.ratio_5d, 9.56);
  assert.equal(m.ratio_10d, 9.56);
  assert.equal(Number.isNaN(m.t2108), false);
  assert.equal(Number.isNaN(m.ratio_5d), false);
  assert.equal(Number.isNaN(m.ratio_10d), false);

  // Live public/market_monitor.json smoke check (invariants only — immune to daily market moves)
  const mReal = extractMonitorMetrics(REAL_MONITOR);
  assert.equal(typeof mReal.up_4pct, "number");
  assert.equal(typeof mReal.down_4pct, "number");
  assert.equal(Number.isNaN(mReal.t2108), false);
  assert.equal(Number.isNaN(mReal.ratio_5d), false);
  assert.equal(Number.isNaN(mReal.ratio_10d), false);

  // Null in current falls back to history.at(-1)
  const mNull = extractMonitorMetrics({
    current: { up_4pct: 120, down_4pct: 30, t2108: null, ratio_5d: null, ratio_10d: null },
    gauges: REAL_MONITOR.gauges,
    history: [{ date: "2026-11-26", t2108: 52.4, ratio_5d: 2.35, ratio_10d: 1.85 }],
  });
  assert.equal(mNull.t2108, 52.4);
  assert.equal(mNull.ratio_5d, 2.35);
  assert.equal(mNull.ratio_10d, 1.85);

  // Positive current takes precedence over history.at(-1)
  const mCur = extractMonitorMetrics({
    current: { up_4pct: 320, down_4pct: 40, t2108: 61.2, ratio_5d: 3.4, ratio_10d: 2.7 },
    gauges: REAL_MONITOR.gauges,
    history: [{ date: "2026-11-26", t2108: 52.4, ratio_5d: 1.1, ratio_10d: 1.0 }],
  });
  assert.equal(mCur.ratio_5d, 3.4);
  assert.equal(mCur.ratio_10d, 2.7);
  assert.equal(mCur.t2108, 61.2);

  // Descriptor-only gauges with empty current/history must never produce NaN
  const mDescOnly = extractMonitorMetrics({ gauges: REAL_MONITOR.gauges });
  assert.equal(mDescOnly.up_4pct, 0);
  assert.equal(mDescOnly.down_4pct, 0);
  assert.equal(mDescOnly.t2108, null);
  assert.equal(mDescOnly.ratio_5d, null);
  assert.equal(mDescOnly.ratio_10d, null);
});

test("scoreBreadth, scoreExecution, and buildQuadrant use monitor metrics and avoid false DEFENSIVE", () => {
  const breadth = scoreBreadth(FIXTURE_MONITOR, FIXTURE_BREADTH, FIXTURE_UNIVERSE);
  assert.equal(Number.isFinite(breadth.score), true);
  assert.equal(breadth.details.nyse_ad.value, "45.9%");
  assert.equal(breadth.details.nas_highs_lows.value, "9.6:1");
  assert.equal(breadth.details.nas_highs_lows.label, "Bulls dominate");
  assert.equal(breadth.breadthStats.advancing.count, 2445);
  assert.equal(breadth.breadthStats.declining.count, 448);
  assert.equal(breadth.breadthStats.newHigh.count, 256);
  assert.equal(breadth.breadthStats.newLow.count, 84);
  assert.equal(breadth.breadthStats.sma50Above.pct, 49);

  const exec = scoreExecution(FIXTURE_MONITOR);
  assert.equal(exec.details.leaders_holding.value, "Yes");
  assert.equal(exec.details.leaders_holding.label, "Strong");
  assert.equal(exec.details.follow_through.value, "Strong");
  assert.equal(exec.details.follow_through.label, "High conviction");
  assert.equal(exec.details.pullbacks_bought.value, "Selective");
  assert.equal(exec.score, 65);

  // Quadrant must recover ratio_5d=9.56 from history and NOT emit false DEFENSIVE
  const quad = buildQuadrant(FIXTURE_MONITOR, FIXTURE_BREADTH);
  assert.equal(quad.regime, "BULLISH");
  assert.equal(quad.regimeScore, 3);
  const r5Gauge = quad.gauges.find((g) => g.label === "5d Ratio");
  assert.equal(r5Gauge.value, 9.56);
  assert.equal(r5Gauge.color, "#00d26a");
  const t2108Gauge = quad.gauges.find((g) => g.label === "T2108");
  assert.equal(t2108Gauge.value, "45.9%");

  // Live public/*.json schema smoke check (invariants only)
  const realBreadth = scoreBreadth(REAL_MONITOR, REAL_BREADTH, REAL_UNIVERSE);
  assert.ok(Number.isFinite(realBreadth.score) && realBreadth.score >= 0 && realBreadth.score <= 100);
  const realExec = scoreExecution(REAL_MONITOR);
  assert.ok(Number.isFinite(realExec.score) && realExec.score >= 0 && realExec.score <= 100);
  const realQuad = buildQuadrant(REAL_MONITOR, REAL_BREADTH);
  assert.ok(["AGGRESSIVE", "BULLISH", "SELECTIVE", "DEFENSIVE"].includes(realQuad.regime));
  assert.ok(Array.isArray(REAL_RS_ROTATION.layers) && REAL_RS_ROTATION.layers.length > 0);

  // Genuine weak tape still classifies as DEFENSIVE
  const weakQuad = buildQuadrant({
    current: { up_4pct: 20, down_4pct: 400, t2108: 22.5, ratio_5d: 0.25 },
    gauges: REAL_MONITOR.gauges,
    history: [],
  });
  assert.equal(weakQuad.regime, "DEFENSIVE");
  assert.equal(weakQuad.regimeScore, 1);

  // Strong tape classifies as AGGRESSIVE
  const strongQuad = buildQuadrant({
    current: { up_4pct: 420, down_4pct: 30, t2108: 62.0, ratio_5d: 3.2 },
    gauges: REAL_MONITOR.gauges,
    history: [],
  });
  assert.equal(strongQuad.regime, "AGGRESSIVE");
  assert.equal(strongQuad.regimeScore, 4);
});

test("FOMC_DATES covers 2027 and scoreMacro computes accurate proximity across 2026-2027", () => {
  const dates2027 = FOMC_DATES.filter((d) => d.startsWith("2027-"));
  assert.ok(dates2027.length >= 16, "expected 8 two-day FOMC meetings in 2027");

  // Post Dec-10-2026: previously returned 999d away; now resolves to Jan 26, 2027
  const dec2026 = scoreMacro({}, new Date("2026-12-15T12:00:00Z"));
  assert.notEqual(dec2026.details.fomc.value, "999d away");
  assert.equal(dec2026.details.fomc.value, "42d away");
  assert.equal(dec2026.details.fomc.label, "Clear");

  // On a 2027 FOMC day
  const mid2027 = scoreMacro({}, new Date("2027-07-27T12:00:00Z"));
  assert.equal(mid2027.details.fomc.value, "TODAY");
  assert.equal(mid2027.details.fomc.label, "Event risk!");

  // Late Dec 2027 rolls cleanly to Jan 2028 opening meeting
  const dec2027 = scoreMacro({}, new Date("2027-12-01T12:00:00Z"));
  assert.notEqual(dec2027.details.fomc.value, "999d away");
  assert.equal(dec2027.details.fomc.value, "55d away");
});

test("handler never fetches dashboard_data.json, uses tp_user_state, caches lightweight JSON for 30s, and returns full schema", async () => {
  _resetMarketQualityCache();
  const prevEnv = {
    FMP_API_KEY: process.env.FMP_API_KEY,
    TP_PIN: process.env.TP_PIN,
    TP_SESSION_SECRET: process.env.TP_SESSION_SECRET,
    UPSTASH_REDIS_REST_URL: process.env.UPSTASH_REDIS_REST_URL,
    UPSTASH_REDIS_REST_TOKEN: process.env.UPSTASH_REDIS_REST_TOKEN,
  };
  const prevFetch = globalThis.fetch;

  process.env.FMP_API_KEY = "test-fmp-key";
  process.env.TP_PIN = "1234";
  process.env.TP_SESSION_SECRET = "test-secret-market-quality";
  process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
  process.env.UPSTASH_REDIS_REST_TOKEN = "test-redis-token";

  const fetchedUrls = [];
  const redisBodies = [];

  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    fetchedUrls.push(u);
    if (u.includes("dashboard_data.json")) {
      throw new Error("Must never self-fetch 13 MB dashboard_data.json!");
    }
    if (u === "https://redis.test") {
      redisBodies.push(JSON.parse(opts.body));
      return {
        ok: true,
        async json() {
          return { result: JSON.stringify({ portfolio: ["OKTA"], watchlist: ["CRWD"] }) };
        },
      };
    }
    if (u.endsWith("/market_monitor.json")) {
      return { ok: true, async json() { return FIXTURE_MONITOR; } };
    }
    if (u.endsWith("/data/breadth.json")) {
      return { ok: true, async json() { return FIXTURE_BREADTH; } };
    }
    if (u.endsWith("/data/universe_health.json")) {
      return { ok: true, async json() { return FIXTURE_UNIVERSE; } };
    }
    if (u.endsWith("/data/rs_rotation.json")) {
      return { ok: true, async json() { return FIXTURE_RS_ROTATION; } };
    }
    if (u.includes("financialmodelingprep.com/stable/quote?symbol=%5EVIX")) {
      return { ok: true, async json() { return [{ symbol: "^VIX", price: 18.5, changePercentage: -3.2 }]; } };
    }
    if (u.includes("financialmodelingprep.com/stable/quote?symbol=%5ETNX")) {
      return { ok: true, async json() { return [{ symbol: "^TNX", price: 4.32, changePercentage: -0.5 }]; } };
    }
    if (u.includes("financialmodelingprep.com/stable/batch-quote")) {
      return {
        ok: true,
        async json() {
          return [
            { symbol: "SPY", name: "SPDR S&P 500", price: 728.32, change: 4.2, changePercentage: 0.58 },
            { symbol: "QQQ", name: "Invesco QQQ", price: 650.99, change: 3.1, changePercentage: 0.48 },
            { symbol: "DIA", name: "SPDR Dow", price: 507.6, change: 1.5, changePercentage: 0.30 },
            { symbol: "IWM", name: "iShares Russell 2000", price: 273.79, change: 2.0, changePercentage: 0.74 },
            { symbol: "XLK", price: 240, changePercentage: 1.1 },
            { symbol: "XLF", price: 52, changePercentage: 0.4 },
            { symbol: "OKTA", name: "Okta Inc.", price: 112.5, changePercentage: 3.4, volume: 2200000, avgVolume: 1100000 },
            { symbol: "CRWD", name: "CrowdStrike", price: 390.0, changePercentage: 1.9, volume: 1800000, avgVolume: 1500000 },
          ];
        },
      };
    }
    return { ok: false, status: 404, async json() { return null; } };
  };

  try {
    const token = createToken(process.env.TP_PIN);
    const makeReq = () => ({
      method: "GET",
      headers: { host: "themepulse.test", authorization: `Bearer ${token}` },
    });

    const res1 = mockRes();
    await marketQualityHandler(makeReq(), res1);
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.body.ok, true);
    assert.equal(res1.body.quadrant.regime, "BULLISH");
    assert.equal(res1.body.execution.score, 65);
    assert.equal(res1.body.breadthStats.advancing.count, 2445);
    assert.ok(res1.body.themeHealth.length > 0);
    assert.equal(res1.body.trend.current.hi, 256);
    assert.equal(res1.body.trend.current.lo, 84);
    assert.equal(res1.body.portfolio.length, 1);
    assert.equal(res1.body.portfolio[0].ticker, "OKTA");
    assert.equal(res1.body.portfolio[0].rs, 98);
    assert.equal(res1.body.portfolio[0].theme, "Cyber");
    assert.equal(res1.body.watchlist[0].ticker, "CRWD");
    assert.ok(res1.body.tape.find((t) => t.ticker === "VIX")?.price === "18.50");
    assert.ok(res1.body.tape.find((t) => t.ticker === "TNX")?.price === "4.32");

    // Verify Upstash key is tp_user_state (not tp_userdata)
    assert.deepEqual(redisBodies[0], ["GET", "tp_user_state"]);

    // Verify dashboard_data.json was NEVER fetched
    assert.equal(fetchedUrls.some((u) => u.includes("dashboard_data.json")), false);

    // Count lightweight JSON fetches after 1st request
    const countStatic = (suffix) => fetchedUrls.filter((u) => u.endsWith(suffix)).length;
    assert.equal(countStatic("/market_monitor.json"), 1);
    assert.equal(countStatic("/data/breadth.json"), 1);
    assert.equal(countStatic("/data/universe_health.json"), 1);
    assert.equal(countStatic("/data/rs_rotation.json"), 1);

    // Second request within 30s must hit in-memory cache for static JSONs
    const res2 = mockRes();
    await marketQualityHandler(makeReq(), res2);
    assert.equal(res2.statusCode, 200);
    assert.equal(countStatic("/market_monitor.json"), 1);
    assert.equal(countStatic("/data/breadth.json"), 1);
    assert.equal(countStatic("/data/universe_health.json"), 1);
    assert.equal(countStatic("/data/rs_rotation.json"), 1);
  } finally {
    globalThis.fetch = prevFetch;
    _resetMarketQualityCache();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("computeCboeOptionsSentiment & scoreVolatility compute real Cboe P/C and 25d IV skew with VIX fallback", () => {
  const sentiment = computeCboeOptionsSentiment([
    {
      symbol: "SPY",
      data: {
        current_price: 600,
        options: [
          { option: "SPY261218P00570000", volume: 12000, iv: 0.24, delta: -0.25 },
          { option: "SPY261218C00630000", volume: 10000, iv: 0.18, delta: 0.25 },
        ],
      },
    },
    {
      symbol: "QQQ",
      data: {
        current_price: 500,
        options: [
          { option: "QQQ261218P00475000", volume: 6000, iv: 0.28, delta: -0.24 },
          { option: "QQQ261218C00525000", volume: 5000, iv: 0.23, delta: 0.26 },
        ],
      },
    },
  ]);

  assert.ok(sentiment);
  assert.equal(sentiment.source, "cboe");
  assert.equal(sentiment.pcVolRatio, 1.2); // 18000 / 15000
  assert.equal(sentiment.ivSkew, 5.5); // avg(6.0, 5.0)
  assert.deepEqual(sentiment.symbols, ["SPY", "QQQ"]);

  const vWithCboe = scoreVolatility({ price: 15.2, changePercentage: -1.2 }, sentiment);
  assert.equal(vWithCboe.details.put_call.value, "1.20");
  assert.equal(vWithCboe.details.put_call.source, "cboe");
  assert.equal(vWithCboe.details.iv_skew.value, "+5.5pt");

  const vFallback = scoreVolatility({ price: 15.2, changePercentage: -1.2 }, null);
  assert.equal(vFallback.details.put_call.value, "0.75");
  assert.equal(vFallback.details.put_call.source, "vix_fallback");
  assert.equal(vFallback.details.iv_skew, undefined);
});
