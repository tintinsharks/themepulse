import test from "node:test";
import assert from "node:assert/strict";
import {
  VOL_PROFILE,
  volProfileFracAt,
  sessionElapsedFrac,
  computeOpeningBellSafeZvr,
  zvrFor,
  computePipelineAlpha,
  scoreZangerCandidate,
  scoreAPlusSetup,
} from "../src/lead/math.js";
import { _volCurve, _cumVolFrac, projectedRVol } from "../src/utils.js";
import {
  scanMomentumBursts,
  syncOrhCache,
  _resetLiveState,
} from "../api/live.js";

const sat = new Date("2026-11-21T18:00:00Z"); // Off-hours Saturday ET
const layer = { theme: "AI Infra", name: "Compute Silicon", st: "lead", now: 95 };

function baseStock(overrides = {}) {
  return {
    ticker: "NVDA",
    company: "NVIDIA Corporation",
    sector: "Technology",
    industry: "Semiconductors",
    close: 100,
    last_bar_date: "2026-11-20",
    avg_dollar_vol_raw: 500e6,
    avg_vol_10d: 1_000_000,
    above_50ma: true,
    rs_rank: 92,
    eps_rating: 85,
    adr20: 4.0,
    off_52w_high: -3.0,
    ema_stack: true,
    sma20_pct: 2.0,
    pp_count_30d: 2,
    ...overrides,
  };
}

function baseQuote(overrides = {}) {
  return {
    price: 104,
    previousClose: 100,
    open: 101,
    dayHigh: 104.5,
    dayLow: 100.5,
    change: 4.0,
    volume: 2_200_000,
    ...overrides,
  };
}

test("Guirao pivot clearance rewards +5 pts on ZVR >= 1.5 while overhead resistance deducts -4 pts", () => {
  const neutral = scoreZangerCandidate({
    s: baseStock(),
    q: baseQuote(),
    layer,
    tier: "lead",
    profiles: null,
    now: sat,
  });

  // Clearing guirao_resistance ($102) at $104 (+1.96% above pivot) on ZVR 2.2 -> +5 pts
  const cleared = scoreZangerCandidate({
    s: baseStock({ guirao_resistance: 102, guirao_setup: true, consol_valid: true }),
    q: baseQuote({ price: 104 }),
    layer,
    tier: "lead",
    profiles: null,
    now: sat,
  });
  assert.equal(cleared.pivotCleared, true);
  assert.equal(cleared.overheadResistance, false);
  assert.equal(cleared.alphaPts, 5);
  assert.equal(Math.round((cleared.score - neutral.score) * 10) / 10, 5.0);

  // Consolidating base high within [-1%, 0%] on high ZVR -> +5 pts
  const baseBreak = scoreZangerCandidate({
    s: baseStock({ guirao_resistance: 104.8, consol_valid: true }),
    q: baseQuote({ price: 104 }), // -0.76% vs base high
    layer,
    tier: "lead",
    profiles: null,
    now: sat,
  });
  assert.equal(baseBreak.pivotCleared, true);
  assert.equal(baseBreak.alphaPts, 5);

  // Breaking directly into overhead resistance ($106 -> -1.89% below resistance) -> -4 pts
  const overhead = scoreZangerCandidate({
    s: baseStock({ guirao_resistance: 106, consol_valid: false }),
    q: baseQuote({ price: 104 }),
    layer,
    tier: "lead",
    profiles: null,
    now: sat,
  });
  assert.equal(overhead.pivotCleared, false);
  assert.equal(overhead.overheadResistance, true);
  assert.equal(overhead.alphaPts, -4);
  assert.equal(Math.round((overhead.score - neutral.score) * 10) / 10, -4.0);

  // Extended > +4% above pivot ($95 -> +9.47%) -> 0 pivot pts
  const extended = scoreZangerCandidate({
    s: baseStock({ guirao_resistance: 95 }),
    q: baseQuote({ price: 104 }),
    layer,
    tier: "lead",
    profiles: null,
    now: sat,
  });
  assert.equal(extended.pivotCleared, false);
  assert.equal(extended.overheadResistance, false);
  assert.equal(extended.alphaPts, 0);

  // Low ZVR (< 1.5) does not earn clearance bonus
  const lowZvrAlpha = computePipelineAlpha(
    { guirao_resistance: 102, consol_valid: true },
    { px: 104, zvr: 1.2, chg: 3.0 }
  );
  assert.equal(lowZvrAlpha.pivotPts, 0);

  // scoreAPlusSetup reflects pivot clearance vs overhead resistance directly
  const baseRow = {
    ticker: "TST",
    chg: 3.0,
    fromOpen: 2.0,
    zvr: 1.8,
    adr: 4.0,
    cr: 80,
    rs: 82,
    emaStack: false,
    isFresh: true,
    ppCount: 1,
    breakoutTypes: [],
    layerStatus: "emerg",
  };
  const apNeutral = scoreAPlusSetup(baseRow);
  const apClear = scoreAPlusSetup({ ...baseRow, gap_to_res_pct: 1.5, guirao_setup: true });
  const apOverhead = scoreAPlusSetup({ ...baseRow, gap_to_res_pct: -2.0 });
  assert.equal(apClear.alphaPts, 5);
  assert.equal(apClear.score - apNeutral.score, 5);
  assert.equal(apOverhead.alphaPts, -4);
  assert.equal(apOverhead.score - apNeutral.score, -4);
});

test("PEAD double-beat, insider/inst accumulation, short-squeeze fuel, and framework_score confluence", () => {
  // Single beat (EPS only) -> 0 PEAD pts
  const epsOnly = computePipelineAlpha({ last_eps_surprise_pct: 20, last_revenue_surprise_pct: -1 });
  assert.equal(epsOnly.peadPts, 0);

  // Double-beat without streak -> +4 pts
  const doubleBeat = computePipelineAlpha({ last_eps_surprise_pct: 18, last_revenue_surprise_pct: 4.2, positive_surprise_streak: 1 });
  assert.equal(doubleBeat.peadPts, 4);
  assert.equal(doubleBeat.peadDoubleBeat, true);

  // Double-beat + streak >= 2 -> +6 pts
  const streakBeat = computePipelineAlpha({ last_eps_surprise_pct: 18, last_revenue_surprise_pct: 4.2, positive_surprise_streak: 3 });
  assert.equal(streakBeat.peadPts, 6);

  // Insider cluster buy OR inst_net_change_pct >= 5 -> +3 pts (capped at 3)
  assert.equal(computePipelineAlpha({ insider_cluster_buy: true }).instPts, 3);
  assert.equal(computePipelineAlpha({ inst_net_change_pct: 6.5 }).instPts, 3);
  assert.equal(computePipelineAlpha({ insider_cluster_buy: true, inst_net_change_pct: 12 }).instPts, 3);
  assert.equal(computePipelineAlpha({ inst_net_change_pct: 4.9 }).instPts, 0);

  // Short squeeze fuel: requires short_float >= 10, zvr >= 2.0, AND breakout
  assert.equal(computePipelineAlpha({ short_float: 14.5 }, { zvr: 2.2, isBreakout: true }).squeezePts, 3);
  assert.equal(computePipelineAlpha({ short_float: 14.5 }, { zvr: 1.8, isBreakout: true }).squeezePts, 0);
  assert.equal(computePipelineAlpha({ short_float: 14.5 }, { zvr: 2.5, isBreakout: false }).squeezePts, 0);
  assert.equal(computePipelineAlpha({ short_float: 9.5 }, { zvr: 2.5, isBreakout: true }).squeezePts, 0);

  // Framework score >= 75 -> +3 pts
  assert.equal(computePipelineAlpha({ framework_score: 75 }).frameworkPts, 3);
  assert.equal(computePipelineAlpha({ framework_score: 74.9 }).frameworkPts, 0);

  // Full confluence in scoreZangerCandidate + scoreAPlusSetup clamping to 0..100
  const stacked = scoreZangerCandidate({
    s: baseStock({
      guirao_resistance: 102,
      consol_valid: true,
      last_eps_surprise_pct: 32,
      last_revenue_surprise_pct: 7.5,
      positive_surprise_streak: 4,
      insider_cluster_buy: true,
      short_float: 16.2,
      framework_score: 88,
    }),
    q: baseQuote({ price: 104, volume: 2_500_000 }),
    layer,
    tier: "lead",
    profiles: null,
    now: sat,
  });
  assert.equal(stacked.alphaPts, 5 + 6 + 3 + 3 + 3); // 20 pts max bounded confluence

  const ap = scoreAPlusSetup(stacked, { themeClusterCount: 6 });
  assert.equal(ap.score, 100);
  assert.equal(ap.grade, "A+");
  assert.ok(ap.tip.includes("Alpha +20"));
});

test("isStockbeeDollar rejects gap-and-fade when q.open > px while preserving prevClose fallback", () => {
  // Gap-and-fade: gapped up to $106 from $100 prevClose, faded to $104 (+$4 vs prevClose, -$2 vs open)
  const gapFade = scoreZangerCandidate({
    s: baseStock({ rs_rank: 85 }),
    q: {
      price: 104.0,
      previousClose: 100.0,
      open: 106.0,
      dayHigh: 106.2,
      dayLow: 102.0, // CR = 48? Let's keep CR >= 60 so only intraday body filters SB$
      change: 4.0,
      volume: 1_500_000,
    },
    layer,
    tier: null,
    profiles: null,
    now: sat,
  });
  assert.equal(gapFade.breakoutTypes.includes("SB$"), false);

  // Even with high CR (e.g. opened at 105, dipped to 100, bounced to 104.2 -> CR 84%, chg +4.2%): still fading below open
  const gapFadeHighCr = scoreZangerCandidate({
    s: baseStock({ rs_rank: 85 }),
    q: {
      price: 104.2,
      previousClose: 100.0,
      open: 105.0,
      dayHigh: 105.0,
      dayLow: 100.0,
      change: 4.2,
      volume: 1_500_000,
    },
    layer,
    tier: null,
    profiles: null,
    now: sat,
  });
  assert.equal(gapFadeHighCr.cr, 84);
  assert.equal(gapFadeHighCr.breakoutTypes.includes("SB$"), false);

  // Real intraday expansion (open 101 -> px 103.0, intraday body +$2.00 >= $0.90) -> passes SB$
  const realIntraday = scoreZangerCandidate({
    s: baseStock({ rs_rank: 85 }),
    q: {
      price: 103.0,
      previousClose: 100.0,
      open: 101.0,
      dayHigh: 103.2,
      dayLow: 100.8,
      change: 3.0,
      volume: 1_500_000,
    },
    layer,
    tier: null,
    profiles: null,
    now: sat,
  });
  assert.equal(realIntraday.breakoutTypes.includes("SB$"), true);

  // Fallback when q.open is absent -> prevClose-only still passes SB$
  const noOpen = scoreZangerCandidate({
    s: baseStock({ rs_rank: 85 }),
    q: {
      price: 102.5,
      previousClose: 100.0,
      dayHigh: 102.8,
      dayLow: 99.8,
      change: 2.5,
      volume: 1_500_000,
    },
    layer,
    tier: null,
    profiles: null,
    now: sat,
  });
  assert.equal(noOpen.breakoutTypes.includes("SB$"), true);
});

test("scoreAPlusSetup deducts -8 gap-fade penalty when chg > 0 and fromOpen < -1.0", () => {
  const baseRow = {
    ticker: "GAPF",
    chg: 3.0,
    zvr: 2.0,
    adr: 4.0,
    cr: 65,
    rs: 88,
    emaStack: true,
    isFresh: true,
    ppCount: 2,
    breakoutTypes: [],
    layerStatus: "lead",
  };
  // Flat vs open (fromOpen = -0.5, NOT < -1.0): greenPts gives +4 (chg>0) + 0 (fromOpen<=0)
  const mildFade = scoreAPlusSetup({ ...baseRow, fromOpen: -0.5 }, { themeClusterCount: 3 });
  // Gap-and-fade (fromOpen = -1.5 < -1.0): same tapePts & structPts, minus exact -8 gap-fade penalty
  const hardFade = scoreAPlusSetup({ ...baseRow, fromOpen: -1.5 }, { themeClusterCount: 3 });
  assert.equal(mildFade.tapePts, hardFade.tapePts);
  assert.equal(mildFade.structPts, hardFade.structPts);
  assert.equal(mildFade.score - hardFade.score, 8);
  assert.ok(hardFade.tip.includes("Gap-fade -8"));
});

test("open-bell ZVR warmup guard dampens first-5-min distortion without altering >= 9:35 ET or off-hours", () => {
  // Minute 1 (9:31 AM ET): tiny $200K opening print with fake 10x raw ZVR -> dampened well below 1.5x
  const tinyOpen = computeOpeningBellSafeZvr(10.0, {
    mins: 1,
    intradayDollarVol: 200_000,
    avgDollarVol: 100e6,
  });
  assert.ok(tinyOpen < 1.0, `expected tiny open-bell print dampened < 1.0x, got ${tinyOpen}`);

  // Minute 2 (9:32 AM ET): liquid $25M print with 12x raw ZVR -> capped smoothly at 2.5x
  const liquidOpen = computeOpeningBellSafeZvr(12.0, {
    mins: 2,
    intradayDollarVol: 25_000_000,
    avgDollarVol: 500e6,
  });
  assert.equal(liquidOpen, 2.5);

  // Minute 5+ (9:35 AM ET): completely uncapped
  assert.equal(computeOpeningBellSafeZvr(12.0, { mins: 5, intradayDollarVol: 200_000 }), 12.0);

  // Integration through zvrFor at 9:31 AM EST (Monday 2026-11-23T14:31:00Z) vs 10:30 AM EST (15:30:00Z)
  const openBell = new Date("2026-11-23T14:31:00Z"); // 09:31 EST (m = 1)
  const midMorning = new Date("2026-11-23T15:30:00Z"); // 10:30 EST (m = 60, frac = 0.21)
  const stock = { ticker: "OPEN", avg_vol_10d: 1_000_000, avg_dollar_vol_raw: 100e6, close: 10 };
  const zOpen = zvrFor(stock, { price: 10, volume: 25_000 }, null, openBell); // $250K < $1.5M minDv
  assert.ok(zOpen < 1.0, `expected 9:31 AM thin print ZVR < 1.0, got ${zOpen}`);

  const zMid = zvrFor(stock, { price: 10, volume: 420_000 }, null, midMorning); // 420k / (1M * 0.21) = 2.0
  assert.ok(Math.abs(zMid - 2.0) < 1e-6, `expected 10:30 AM ZVR ~2.0, got ${zMid}`);
});

test("unified _cumVolFrac, _volCurve, and projectedRVol delegate to canonical VOL_PROFILE / sessionElapsedFrac", () => {
  assert.strictEqual(_volCurve, VOL_PROFILE);
  for (const m of [-10, 0, 5, 15, 30, 60, 120, 180, 270, 360, 390, 420]) {
    assert.equal(_cumVolFrac(m), volProfileFracAt(m));
  }
  // At 10:00 AM EST (Monday 2026-11-23T15:00:00Z), m = 30 -> frac = 0.13
  const tenAmEst = new Date("2026-11-23T15:00:00Z");
  assert.equal(sessionElapsedFrac(tenAmEst), 0.13);
  assert.ok(Math.abs(projectedRVol(0.26, tenAmEst) - 2.0) < 1e-9);
  // Off-hours Saturday: returns raw RVol untouched
  assert.equal(projectedRVol(1.75, sat), 1.75);
});

test("scanMomentumBursts normalizes vol_ratio by sessionElapsedFrac during RTH", () => {
  const quote = {
    symbol: "NVDA",
    price: 105,
    open: 102,
    dayHigh: 105.5,
    dayLow: 101.5,
    volume: 520_000,
    previousClose: 100,
    avgVolume: 2_000_000,
  };
  // 10:00 AM EST (m = 30 -> sessionElapsedFrac = 0.13): 520K / (2M * 0.13) = 2.0x pace!
  const tenAmEst = new Date("2026-11-23T15:00:00Z");
  const rthHits = scanMomentumBursts([quote], tenAmEst);
  assert.equal(rthHits.length, 1);
  assert.deepEqual(rthHits[0].scan, ["$", "4%"]);
  assert.equal(rthHits[0].vol_ratio, 2.0);

  // Off-hours Saturday (sessionElapsedFrac = 1.0): raw 520K / 2M = 0.26
  const offHits = scanMomentumBursts([quote], sat);
  assert.equal(offHits.length, 1);
  assert.equal(offHits[0].vol_ratio, 0.26);
});

test("syncOrhCache persists tp_orh:YYYY-MM-DD to Upstash Redis during 9:30-9:40 ET and hydrates after cold start", async () => {
  _resetLiveState();
  const prevFetch = globalThis.fetch;
  const prevUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevTok = process.env.UPSTASH_REDIS_REST_TOKEN;
  const store = new Map();
  const cmds = [];

  globalThis.fetch = async (url, opts) => {
    if (String(url) === "https://redis.test") {
      const body = JSON.parse(opts.body);
      cmds.push(body);
      const [op, key, val] = body;
      if (op === "GET") {
        return { ok: true, status: 200, json: async () => ({ result: store.get(key) ?? null }) };
      }
      if (op === "SET") {
        store.set(key, val);
        return { ok: true, status: 200, json: async () => ({ result: "OK" }) };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  try {
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
    process.env.UPSTASH_REDIS_REST_TOKEN = "test-token";

    // 1. 09:35 EST Monday 2026-11-23: captures dayHigh and persists to tp_orh:2026-11-23 with 24h TTL
    const openWindow = new Date("2026-11-23T14:35:00Z");
    const u1 = [{ ticker: "NVDA", open: 140, high: 143.5 }];
    const r1 = await syncOrhCache(u1, openWindow);
    assert.equal(r1.etDate, "2026-11-23");
    assert.equal(r1.updated, true);
    assert.equal(u1[0].orh, 143.5);
    assert.ok(
      cmds.some((c) => c[0] === "SET" && c[1] === "tp_orh:2026-11-23" && c[3] === "EX" && c[4] === 86400),
      "expected SET tp_orh:2026-11-23 with 24h TTL"
    );

    // 2. Simulate serverless cold start at 11:00 EST (after 9:40 window): hydrates from Redis!
    _resetLiveState();
    const midDay = new Date("2026-11-23T16:00:00Z");
    const u2 = [{ ticker: "NVDA", open: 140, high: 148.0 }];
    const r2 = await syncOrhCache(u2, midDay);
    assert.equal(r2.size, 1);
    assert.equal(u2[0].orh, 143.5, "cold start should hydrate 9:30-9:40 ORH (143.5) instead of falling back to open (140)");
  } finally {
    globalThis.fetch = prevFetch;
    if (prevUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL; else process.env.UPSTASH_REDIS_REST_URL = prevUrl;
    if (prevTok === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN; else process.env.UPSTASH_REDIS_REST_TOKEN = prevTok;
    _resetLiveState();
  }
});
