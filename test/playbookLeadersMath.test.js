import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCrossScannerLeaders,
  buildEarningsGuardrails,
  buildTrueMarketLeadersPulse,
  computePipelineStaleness,
  detectIntradayBuyoutPin,
  formatEarningsTag,
} from "../src/lead/playbookLeadersMath.js";

function makeStock(overrides = {}) {
  return {
    ticker: "NVDA",
    company: "NVIDIA Corp",
    sector: "Technology",
    industry: "Semiconductors",
    close: 120,
    price: 120,
    change_pct: 2.5,
    rel_volume: 1.8,
    closing_range: 82,
    cr_pct: 82,
    market_cap_raw: 80e9,
    avg_dollar_vol_raw: 450e6,
    avg_volume_raw: 3_750_000,
    avg_vol_10d: 3_750_000,
    rs_rank: 96,
    eps_rating: 92,
    eps_accel: true,
    eps_yoy: 65,
    eps_yoy_prev: 42,
    sales_yoy: 48,
    sales_yoy_prev: 35,
    roe: 0.34,
    sma20_lvl: 116,
    sma20_pct: 3.4,
    sma50_lvl: 110,
    sma50_pct: 9.1,
    sma200_lvl: 92,
    sma200_pct: 30.4,
    ema20_lvl: 116.5,
    ema20_pct: 3.0,
    ma8w_lvl: 112,
    pct_from_8w: 7.1,
    ma8w_rising: true,
    above_50ma: true,
    ema_stack: true,
    tt_mask: 0b1111111,
    hi52_lvl: 124,
    off_52w_high: -3.2,
    above_52w_low: 85,
    return_1w: 6,
    return_1m: 18,
    return_3m: 40,
    return_6m: 75,
    return_1y: 95,
    adr20: 4.2,
    adr5: 3.1,
    adr_pct: 4.2,
    pp_count_30d: 3,
    udv20: 1.6,
    pullback_vol_ratio: 0.68,
    base_weeks: 5,
    base_pos_pct: 78,
    two_day_tight: 1,
    consol_valid: true,
    rs_line_new_high: 1,
    rsl_hi_ago: 0,
    nh20: 1,
    shares_float_raw: 45e6,
    insider_own_pct: 12,
    inst_own_pct: 52,
    inst_net_change_pct: 8.5,
    inst_holder_count: 180,
    inst_new_holders: 14,
    inst_current_quarter: "2026Q3",
    last_bar_date: "2026-12-16",
    quarters: [
      { report_date: "2026-11-10", eps: 1.8, eps_yoy: 65, sales_yoy: 48, net_margin: 34 },
      { report_date: "2026-08-10", eps: 1.4, eps_yoy: 42, sales_yoy: 35, net_margin: 31 },
      { report_date: "2026-05-10", eps: 1.1, eps_yoy: 28, sales_yoy: 24, net_margin: 28 },
    ],
    annual: [
      { year: 2022, eps: 1.5 },
      { year: 2023, eps: 2.2 },
      { year: 2024, eps: 3.4 },
      { year: 2025, eps: 5.1 },
    ],
    ...overrides,
  };
}

function makeLayer(overrides = {}) {
  return {
    key: "AI Infra|Compute",
    theme: "AI Infra",
    themeId: "ai_infra",
    name: "Compute",
    st: "lead",
    now: 94,
    w1: 88,
    w2: 86,
    m1: 82,
    dayFlow: { today: 2.4, pctUp: 78, surging: true, surgeScore: 80 },
    ...overrides,
  };
}

// ── 1. computePipelineStaleness ──────────────────────────────────────────────

test("computePipelineStaleness: same day and 1 business day are fresh", () => {
  const sameDay = computePipelineStaleness("2026-12-17T09:15:00", new Date("2026-12-17T16:00:00Z"));
  assert.equal(sameDay.stale, false);
  assert.equal(sameDay.businessDaysOld, 0);
  assert.equal(sameDay.calendarDaysOld, 0);
  assert.equal(sameDay.pipelineDate, "2026-12-17");
  assert.equal(sameDay.label, null);

  const oneBizDay = computePipelineStaleness("2026-12-16", new Date("2026-12-17T16:00:00Z"));
  assert.equal(oneBizDay.stale, false);
  assert.equal(oneBizDay.businessDaysOld, 1);
  assert.equal(oneBizDay.calendarDaysOld, 1);
  assert.equal(oneBizDay.pipelineDate, "2026-12-16");
  assert.equal(oneBizDay.label, null);
});

test("computePipelineStaleness: skips weekends when counting US trading days", () => {
  // Friday 2026-12-04 -> Monday 2026-12-07 is 1 business day (fresh)
  const friToMon = computePipelineStaleness("2026-12-04T21:00:00", new Date("2026-12-07T15:00:00Z"));
  assert.equal(friToMon.stale, false);
  assert.equal(friToMon.businessDaysOld, 1);
  assert.equal(friToMon.calendarDaysOld, 3);
  assert.equal(friToMon.label, null);

  // Friday 2026-12-04 -> Tuesday 2026-12-08 is 2 business days (stale)
  const friToTue = computePipelineStaleness("2026-12-04", new Date("2026-12-08T15:00:00Z"));
  assert.equal(friToTue.stale, true);
  assert.equal(friToTue.businessDaysOld, 2);
  assert.equal(friToTue.calendarDaysOld, 4);
  assert.equal(friToTue.label, "STALE PIPELINE (2 trading days old — 2026-12-04)");

  // Saturday 2026-12-05 -> Thursday 2026-12-17 is 9 business days (Mon-Fri 7..11 + Mon-Thu 14..17)
  const multiWeek = computePipelineStaleness("2026-12-05T10:31:51", new Date("2026-12-17T15:00:00Z"));
  assert.equal(multiWeek.stale, true);
  assert.equal(multiWeek.businessDaysOld, 9);
  assert.equal(multiWeek.calendarDaysOld, 12);
  assert.equal(multiWeek.pipelineDate, "2026-12-05");
  assert.equal(multiWeek.label, "STALE PIPELINE (9 trading days old — 2026-12-05)");
});

test("computePipelineStaleness: converts UTC timestamps to ET and flags invalid/missing dates", () => {
  // 2026-12-17T02:00:00Z is 2026-12-16 21:00 ET
  const utcConverted = computePipelineStaleness("2026-12-17T02:00:00Z", new Date("2026-12-17T16:00:00Z"));
  assert.equal(utcConverted.pipelineDate, "2026-12-16");
  assert.equal(utcConverted.businessDaysOld, 1);
  assert.equal(utcConverted.stale, false);

  for (const bad of [null, undefined, "", "not-a-date", "2026-02-30"]) {
    const res = computePipelineStaleness(bad, new Date("2026-12-17T16:00:00Z"));
    assert.equal(res.stale, true);
    assert.equal(res.pipelineDate, null);
    assert.ok(typeof res.label === "string" && res.label.includes("STALE PIPELINE"));
  }
});

// ── 2. detectIntradayBuyoutPin ───────────────────────────────────────────────

test("detectIntradayBuyoutPin: catches EOD pinReason, intraday M&A headlines, and silent high-vol flat pins", () => {
  // EOD pinReason passthrough
  const eodPinned = detectIntradayBuyoutPin({
    stock: makeStock({ adr20: 0.45, adr5: 0.4, adr_pct: 0.45 }),
  });
  assert.equal(eodPinned.isPin, true);
  assert.match(eodPinned.reason, /ADR/i);

  // Intraday buyout headline via quote.topHeadline + ZVR >= 3
  const headlineZvrPin = detectIntradayBuyoutPin({
    stock: makeStock({ off_52w_high: -18, hi52_lvl: null }),
    quote: { price: 52, topHeadline: "BigCo agrees to acquire TargetCo in $4.2B all-cash deal" },
    zvr: 4.5,
  });
  assert.deepEqual(headlineZvrPin, { isPin: true, reason: "Intraday M&A buyout pin" });

  // Intraday buyout headline via stock._newsPipe + near 52w high (even with lower zvr)
  const newsPipePin = detectIntradayBuyoutPin({
    stock: makeStock({
      close: 98,
      hi52_lvl: 100,
      rel_volume: 1.2,
      _newsPipe: [{ title: "Board signs put option agreement for take-private tender offer" }],
    }),
    zvr: 1.4,
  });
  assert.deepEqual(newsPipePin, { isPin: true, reason: "Intraday M&A buyout pin" });

  // Buyout headline WITHOUT high ZVR or 52wH proximity does NOT trigger false pin
  const distantRumor = detectIntradayBuyoutPin({
    stock: makeStock({ close: 70, hi52_lvl: 100, off_52w_high: -30, rel_volume: 1.1 }),
    headlines: ["Analyst says company could receive a cash offer next year"],
    zvr: 1.2,
  });
  assert.deepEqual(distantRumor, { isPin: false, reason: null });

  // Silent high-vol flat arb pin at 52w high without any headline
  const silentArbPin = detectIntradayBuyoutPin({
    stock: makeStock({ close: 99.5, hi52_lvl: 100 }),
    quote: { price: 99.6, dayHigh: 100.1, dayLow: 98.4, yearHigh: 100.1 },
    zvr: 14.2,
  });
  assert.deepEqual(silentArbPin, {
    isPin: true,
    reason: "Abnormal high-vol flat pin (likely M&A)",
  });

  // High-vol genuine breakout with wide intraday range (> 3.5%) is NOT pinned
  const wideBreakout = detectIntradayBuyoutPin({
    stock: makeStock({ close: 100, hi52_lvl: 100 }),
    quote: { price: 106, dayHigh: 107, dayLow: 100, yearHigh: 107 },
    zvr: 12.0,
    headlines: ["Company beats Q3 earnings and raises full-year guidance"],
  });
  assert.deepEqual(wideBreakout, { isPin: false, reason: null });
});

// ── 3. buildEarningsGuardrails & formatEarningsTag ───────────────────────────

test("buildEarningsGuardrails & formatEarningsTag: tracks ticker & top-3 $10B+ layer peers", () => {
  const memLayer = makeLayer({ key: "AI Infra|Memory + Storage", theme: "AI Infra", name: "Memory + Storage" });
  const stockMap = {
    MU: makeStock({ ticker: "MU", market_cap_raw: 135e9, earnings_days: 1, earnings_display: "Dec 18 AMC" }),
    WDC: makeStock({ ticker: "WDC", market_cap_raw: 28e9, earnings_days: 22 }),
    STX: makeStock({ ticker: "STX", market_cap_raw: 24e9, earnings_days: 3, earnings_display: "Dec 20 BMO" }),
    PSTG: makeStock({ ticker: "PSTG", market_cap_raw: 19e9, earnings_days: 2 }),
    SMAL: makeStock({ ticker: "SMAL", market_cap_raw: 2e9, earnings_days: 0 }),
    TINY: makeStock({ ticker: "TINY", market_cap_raw: 1e9, earnings_days: 1 }),
    SPY: makeStock({ ticker: "SPY", company: "SPDR S&P 500 ETF Trust", earnings_days: 1 }),
    LATE: makeStock({ ticker: "LATE", market_cap_raw: 50e9, earnings_days: 5 }),
    PAST: makeStock({ ticker: "PAST", market_cap_raw: 50e9, earnings_days: -1 }),
  };
  const tickerLayer = {
    MU: memLayer,
    WDC: memLayer,
    STX: memLayer,
    PSTG: memLayer,
    SMAL: memLayer,
    TINY: memLayer,
    LATE: memLayer,
  };

  const guardrails = buildEarningsGuardrails({ stockMap, tickerLayer, maxDays: 3 });

  assert.equal(guardrails.byTicker.has("SPY"), false);
  assert.equal(guardrails.byTicker.has("LATE"), false);
  assert.equal(guardrails.byTicker.has("PAST"), false);
  assert.deepEqual(guardrails.byTicker.get("MU"), { days: 1, display: "Dec 18 AMC" });

  // Layer list capped to top 3 by marketCap descending: MU (135B), STX (24B), PSTG (19B)
  const peers = guardrails.byLayerKey.get("AI Infra|Memory + Storage");
  assert.equal(peers.length, 3);
  assert.deepEqual(
    peers.map((p) => p.ticker),
    ["MU", "STX", "PSTG"]
  );

  // Own ticker ER takes precedence
  assert.equal(formatEarningsTag("MU", "AI Infra|Memory + Storage", guardrails), "⚠️ ER 1d");
  assert.equal(formatEarningsTag("STX", "AI Infra|Memory + Storage", guardrails), "⚠️ ER 3d");

  // Non-reporting peer gets largest $10B+ peer warning
  assert.equal(formatEarningsTag("WDC", "AI Infra|Memory + Storage", guardrails), "⚠️ Peer ER: MU (1d)");

  // Layer with only <$10B peer reporting returns empty tag for others
  const smallLayer = makeLayer({ key: "Niche|SmallCap", theme: "Niche", name: "SmallCap" });
  const smallGuard = buildEarningsGuardrails({
    stockMap: {
      S1: makeStock({ ticker: "S1", market_cap_raw: 4e9, earnings_days: 1 }),
      S2: makeStock({ ticker: "S2", market_cap_raw: 15e9, earnings_days: 30 }),
    },
    tickerLayer: { S1: smallLayer, S2: smallLayer },
  });
  assert.equal(formatEarningsTag("S1", "Niche|SmallCap", smallGuard), "⚠️ ER 1d");
  assert.equal(formatEarningsTag("S2", "Niche|SmallCap", smallGuard), "");
});

// ── 4. buildTrueMarketLeadersPulse ───────────────────────────────────────────

test("buildTrueMarketLeadersPulse: enforces institutional gates, live metrics, sorting, and breadth verdicts", () => {
  const leadLayer = makeLayer({ key: "AI Infra|Compute", theme: "AI Infra", name: "Compute", st: "lead", now: 95, w1: 88, w2: 85 });
  const lagLayer = makeLayer({ key: "Tech|Hardware", theme: "Tech", name: "Hardware", st: "lag", now: 55, w1: 58, w2: 60 });
  const healthLayer = makeLayer({
    key: "Healthcare|Biotech Leaders",
    theme: "Healthcare",
    themeId: "health",
    name: "Biotech Leaders",
    st: "lead",
    now: 91,
    w1: 87,
    w2: 85,
  });

  const stockMap = {
    // Qualifying non-health leader in leading layer
    NVDA: makeStock({ ticker: "NVDA", rs_rank: 96, market_cap_raw: 200e9, avg_dollar_vol_raw: 900e6, earnings_days: 20 }),
    // Qualifying non-health leader in leading layer with higher RS
    AVGO: makeStock({ ticker: "AVGO", rs_rank: 98, market_cap_raw: 180e9, avg_dollar_vol_raw: 600e6, earnings_days: 2 }),
    // Qualifying non-health in lagging layer (higher RS than NVDA, should still sort below leading layer)
    DELL: makeStock({ ticker: "DELL", rs_rank: 99, market_cap_raw: 75e9, avg_dollar_vol_raw: 300e6, earnings_days: 25 }),
    // Qualifying Healthcare TML
    LLY: makeStock({
      ticker: "LLY",
      sector: "Healthcare",
      industry: "Drug Manufacturers",
      rs_rank: 94,
      market_cap_raw: 600e9,
      avg_dollar_vol_raw: 800e6,
    }),
    // Excluded: below $10B market cap
    MIDC: makeStock({ ticker: "MIDC", market_cap_raw: 8e9, avg_dollar_vol_raw: 200e6, rs_rank: 97 }),
    // Excluded: below $100M ADV
    THIN: makeStock({ ticker: "THIN", market_cap_raw: 20e9, avg_dollar_vol_raw: 60e6, rs_rank: 95 }),
    // Excluded: RS < 90
    LOWR: makeStock({ ticker: "LOWR", market_cap_raw: 50e9, avg_dollar_vol_raw: 300e6, rs_rank: 88 }),
    // Excluded: live price falls below 50d SMA
    BRK50: makeStock({ ticker: "BRK50", close: 120, sma50_lvl: 115, above_50ma: true, rs_rank: 95 }),
    // Excluded: >15% off 52w high
    DEEP: makeStock({ ticker: "DEEP", close: 80, hi52_lvl: 100, off_52w_high: -20, rs_rank: 95 }),
    // Excluded: ETF
    SPY: makeStock({ ticker: "SPY", company: "SPDR S&P 500 ETF Trust", market_cap_raw: 500e9, avg_dollar_vol_raw: 20e9, rs_rank: 95 }),
    // Excluded: intraday M&A buyout pin
    PINX: makeStock({
      ticker: "PINX",
      market_cap_raw: 25e9,
      avg_dollar_vol_raw: 250e6,
      rs_rank: 95,
      close: 100,
      hi52_lvl: 100,
    }),
  };

  const tickerLayer = {
    NVDA: leadLayer,
    AVGO: leadLayer,
    DELL: lagLayer,
    LLY: healthLayer,
    PINX: leadLayer,
  };

  const liveQuotes = new Map([
    ["NVDA", { price: 124, change: 3.3, dayHigh: 125, dayLow: 120, volume: 4_500_000 }],
    ["AVGO", { price: 122, change: 1.7, dayHigh: 123, dayLow: 119, volume: 4_000_000 }],
    ["DELL", { price: 121, change: 0.8, dayHigh: 122, dayLow: 118, volume: 3_900_000 }],
    ["LLY", { price: 119, change: -0.9, dayHigh: 121, dayLow: 118.5, volume: 3_000_000 }],
    ["BRK50", { price: 112, change: -6.7, dayHigh: 118, dayLow: 111, volume: 5_000_000 }],
    ["PINX", { price: 100, change: 18.0, dayHigh: 100.5, dayLow: 99.5, volume: 45_000_000, topHeadline: "PE firm agrees to acquire PINX in all-cash buyout" }],
  ]);

  const pivotByTicker = new Map([
    ["NVDA", { state: "ARMED", entry: 124.5, stop: 122.5, riskPct: 1.61, target2R: 128.5, score: 89 }],
  ]);

  const pulse = buildTrueMarketLeadersPulse({
    stockMap,
    liveQuotes,
    tickerLayer,
    layers: [leadLayer, lagLayer, healthLayer],
    pivotByTicker,
    spyChg: 0.5,
    now: new Date("2026-12-17T21:00:00Z"), // post-close so zvr = vol / avg10
  });

  // Only NVDA, AVGO, DELL, LLY qualify
  assert.deepEqual(
    pulse.all.map((r) => r.ticker),
    ["AVGO", "NVDA", "LLY", "DELL"]
  );
  assert.deepEqual(
    pulse.nonHealth.map((r) => r.ticker),
    ["AVGO", "NVDA", "DELL"]
  );
  assert.deepEqual(
    pulse.health.map((r) => r.ticker),
    ["LLY"]
  );
  assert.equal(pulse.quickCopy, "AVGO,NVDA,DELL");

  const nvda = pulse.nonHealth.find((r) => r.ticker === "NVDA");
  assert.equal(nvda.cr, 80); // (124 - 120) / (125 - 120) * 100 = 80
  assert.equal(nvda.vsSpy, 2.8);
  assert.equal(nvda.roc2, 4); // (95-88) - (88-85) = 7 - 3 = 4
  assert.equal(nvda.erTag, "⚠️ Peer ER: AVGO (2d)");
  assert.equal(nvda.pivot.state, "ARMED");
  assert.equal(nvda.buyoutPin.isPin, false);

  // Breadth across all 4: 3/4 green (75%), 3/4 CR>=65 (75%) -> BROAD LEADER STRENGTH
  assert.equal(pulse.breadth.total, 4);
  assert.equal(pulse.breadth.green, 3);
  assert.equal(pulse.breadth.pctGreen, 75);
  assert.equal(pulse.breadth.cr65Count, 3);
  assert.equal(pulse.breadth.pctCr65, 75);
  assert.equal(pulse.breadth.verdict, "BROAD LEADER STRENGTH");
  assert.equal(pulse.nonHealthBreadth.pctGreen, 100);
  assert.equal(pulse.nonHealthBreadth.verdict, "BROAD LEADER STRENGTH");
});

test("buildTrueMarketLeadersPulse: breadth verdicts for MIXED / SELECTIVE and LEADER DISTRIBUTION", () => {
  const mixedMap = {
    A: makeStock({ ticker: "A", change_pct: 1.5, closing_range: 80 }),
    B: makeStock({ ticker: "B", change_pct: -1.2, closing_range: 25 }),
  };
  const mixed = buildTrueMarketLeadersPulse({ stockMap: mixedMap, spyChg: 0 });
  assert.equal(mixed.breadth.pctGreen, 50);
  assert.equal(mixed.breadth.verdict, "MIXED / SELECTIVE");

  const distMap = {
    A: makeStock({ ticker: "A", change_pct: -2.0, closing_range: 20 }),
    B: makeStock({ ticker: "B", change_pct: -1.5, closing_range: 30 }),
    C: makeStock({ ticker: "C", change_pct: 0.4, closing_range: 55 }),
  };
  const dist = buildTrueMarketLeadersPulse({ stockMap: distMap, spyChg: -0.5 });
  assert.equal(dist.breadth.pctGreen, 33);
  assert.equal(dist.breadth.verdict, "LEADER DISTRIBUTION");
});

// ── 5. buildCrossScannerLeaders ──────────────────────────────────────────────

test("buildCrossScannerLeaders: synthesizes 7 scanner families, quarantines buyout pins, ranks metaScore & pivots", () => {
  const hotLayer = makeLayer({
    key: "AI Infra|Compute",
    theme: "AI Infra",
    name: "Compute",
    st: "lead",
    now: 95,
    w1: 87,
    w2: 88, // inflecting up: v1=+8, v0=-1, roc2=+9
    tks: ["NVDA", "AVGO", "AMD", "BUYOUT"],
  });
  const rolloverLayer = makeLayer({
    key: "Consumer|Retail",
    theme: "Consumer",
    name: "Retail",
    st: "weak",
    now: 62,
    w1: 78,
    w2: 72, // v1=-16, v0=+6, roc2=-22 (rolling over < -15)
    dayFlow: { today: -1.2, pctUp: 25, surging: false },
    tks: ["ROLL"],
  });
  const healthLayer = makeLayer({
    key: "Healthcare|Biotech Leaders",
    theme: "Healthcare",
    themeId: "health",
    name: "Biotech Leaders",
    st: "lead",
    now: 92,
    w1: 88,
    w2: 86,
    tks: ["VRTX"],
  });

  const stockMap = {
    // Multi-family APEX leader (Confluence + O'Neil + EliteRS + ClassicMom + 13F + 30mPivot + DE-READY)
    NVDA: makeStock({
      ticker: "NVDA",
      change_pct: 4.5,
      rel_volume: 2.6,
      rs_rank: 97,
      return_1w: 22,
      return_1m: 34,
      return_3m: 75,
      return_6m: 110,
      above_52w_low: 115,
      sma20_pct: 4.0,
      earnings_days: 30,
    }),
    // Same strong fundamentals as NVDA, but imminent earnings (ER <= 3d) -> penalized in metaScore
    AVGO: makeStock({
      ticker: "AVGO",
      change_pct: 4.5,
      rel_volume: 2.6,
      rs_rank: 97,
      return_1w: 22,
      return_1m: 34,
      return_3m: 75,
      return_6m: 110,
      above_52w_low: 115,
      sma20_pct: 4.0,
      earnings_days: 1,
      earnings_display: "Dec 18 AMC",
    }),
    // Third semiconductor peer so O'Neil group index has >= 3 members
    AMD: makeStock({
      ticker: "AMD",
      change_pct: 2.1,
      rel_volume: 1.6,
      rs_rank: 91,
      earnings_days: 35,
    }),
    // Leader stuck in rolling-over ROC² layer (-22)
    ROLL: makeStock({
      ticker: "ROLL",
      industry: "Specialty Retail",
      sector: "Consumer Cyclical",
      rs_rank: 95,
      change_pct: 2.0,
      rel_volume: 1.8,
      earnings_days: 40,
    }),
    // Healthcare leader
    VRTX: makeStock({
      ticker: "VRTX",
      sector: "Healthcare",
      industry: "Biotechnology",
      rs_rank: 95,
      change_pct: 3.5,
      rel_volume: 2.2,
      earnings_days: 30,
    }),
    // Day-0 EP candidate (clean)
    EPWIN: makeStock({
      ticker: "EPWIN",
      industry: "Software",
      close: 55,
      price: 55,
      rs_rank: 91,
      adr20: 4.0,
      earnings_days: 80,
      _newsPipe: [{ title: "EPWIN crushes Q3 estimates and raises FY guidance" }],
    }),
    // PEG Watch (non DE-READY)
    PEGW: makeStock({
      ticker: "PEGW",
      industry: "Software",
      close: 48,
      price: 48,
      rs_rank: 88,
      earnings_days: 70,
    }),
    // Intraday M&A buyout pin — should be QUARANTINED and excluded from ALL leader & EP/pivot tables
    BUYOUT: makeStock({
      ticker: "BUYOUT",
      close: 100,
      price: 100,
      hi52_lvl: 100,
      rs_rank: 96,
      adr20: 3.5,
      earnings_days: 40,
    }),
  };

  const tickerLayer = {
    NVDA: hotLayer,
    AVGO: hotLayer,
    AMD: hotLayer,
    ROLL: rolloverLayer,
    VRTX: healthLayer,
    BUYOUT: hotLayer,
  };

  const liveQuotes = new Map([
    ["NVDA", { price: 124, open: 120, previousClose: 118.6, change: 4.55, dayHigh: 124.5, dayLow: 119.5, volume: 9_800_000 }],
    ["AVGO", { price: 124, open: 120, previousClose: 118.6, change: 4.55, dayHigh: 124.5, dayLow: 119.5, volume: 9_800_000 }],
    ["EPWIN", { price: 62, open: 60.5, previousClose: 55, gap: 10.0, change: 12.7, dayHigh: 63, dayLow: 59.5, volume: 12_000_000 }],
    ["BUYOUT", { price: 114, open: 113.8, previousClose: 100, gap: 13.8, change: 14.0, dayHigh: 114.2, dayLow: 113.5, yearHigh: 114.2, volume: 50_000_000, topHeadline: "MegaCorp agrees to acquire BUYOUT in all-cash tender offer" }],
  ]);

  const epSignals = [
    {
      ticker: "NVDA",
      date: "2026-12-09",
      days_ago: 6,
      gap_pct: 9.2,
      vol_ratio: 3.1,
      consol: { de_ready: true, de_trigger: 123.5, days_since: 6, held_gap: true, gap_hold_score: 5, gap_hold_label: "HELD", vol_contraction: 0.55 },
    },
    {
      ticker: "BUYOUT",
      date: "2026-12-16",
      days_ago: 0,
      gap_pct: 14.0,
      vol_ratio: 13.0,
      consol: { de_ready: true, de_trigger: 113.5, days_since: 1, held_gap: true, gap_hold_score: 5 },
    },
  ];

  const pegSetups = [
    {
      ticker: "PEGW",
      pattern: "Flat Top Squeeze",
      score: 140,
      gap_pct: 11.5,
      gap_date: "2026-12-08",
      days_since: 7,
      retracement: 18,
      vol_contraction: 0.52,
      gap_hold: 4,
      gap_hold_label: "HELD",
      held_gap: true,
      vol_ratio: 2.8,
    },
  ];

  const pivotByTicker = new Map([
    ["NVDA", { state: "TRIGGERED", entry: 122.0, stop: 120.2, riskPct: 1.48, target2R: 125.6, score: 98 }],
    ["AMD", { state: "ARMED", entry: 121.0, stop: 119.9, riskPct: 0.91, target2R: 123.2, score: 87 }],
    // Wide risk (> 2.0%) must be excluded from armedPivots
    ["AVGO", { state: "ARMED", entry: 124.0, stop: 120.5, riskPct: 2.82, target2R: 131.0, score: 88 }],
    // Pinned stock must be excluded from armedPivots
    ["BUYOUT", { state: "TRIGGERED", entry: 113.8, stop: 113.5, riskPct: 0.26, target2R: 114.4, score: 99 }],
  ]);

  const res = buildCrossScannerLeaders({
    stockMap,
    liveQuotes,
    layers: [hotLayer, rolloverLayer, healthLayer],
    tickerLayer,
    epSignals,
    pegSetups,
    pivotByTicker,
    now: new Date("2026-12-17T21:00:00Z"),
  });

  // 1. Buyout pin quarantine
  assert.equal(res.buyoutPins.length, 1);
  assert.equal(res.buyoutPins[0].ticker, "BUYOUT");
  assert.equal(res.buyoutPins[0].reason, "Intraday M&A buyout pin");
  assert.equal(res.nonHealth.some((r) => r.ticker === "BUYOUT"), false);
  assert.equal(res.health.some((r) => r.ticker === "BUYOUT"), false);
  assert.equal(res.epDay0.some((r) => r.ticker === "BUYOUT"), false);
  assert.equal(res.deReady.some((r) => r.ticker === "BUYOUT"), false);
  assert.equal(res.armedPivots.some((r) => r.ticker === "BUYOUT"), false);

  // 2. Multi-family leader NVDA sits at #1 and beats ER-imminent AVGO and rolling-over ROLL
  const nvda = res.nonHealth.find((r) => r.ticker === "NVDA");
  const avgo = res.nonHealth.find((r) => r.ticker === "AVGO");
  const roll = res.nonHealth.find((r) => r.ticker === "ROLL");
  assert.ok(nvda, "NVDA should be in nonHealth leaders");
  assert.ok(avgo, "AVGO should be in nonHealth leaders");
  assert.ok(roll, "ROLL should still surface from non-Confluence scanners");
  assert.equal(res.nonHealth[0].ticker, "NVDA");
  assert.ok(nvda.familyCount >= 5, `expected NVDA >= 5 families, got ${nvda.families.join(",")}`);
  assert.ok(nvda.families.includes("Confluence"));
  assert.ok(nvda.families.includes("O'Neil"));
  assert.ok(nvda.families.includes("EliteRS"));
  assert.ok(nvda.families.includes("13F"));
  assert.ok(nvda.families.includes("30mPivot"));
  assert.ok(nvda.families.includes("EP/PEG"));
  assert.ok(nvda.metaScore > avgo.metaScore, "ER <= 3d penalty should reduce AVGO metaScore below NVDA");
  assert.ok(nvda.metaScore > roll.metaScore, "Rolling-over ROC² < -15 should penalize ROLL below NVDA");
  assert.equal(avgo.erTag, "⚠️ ER 1d");

  // 3. Healthcare separated cleanly
  assert.equal(res.health.some((r) => r.ticker === "VRTX"), true);
  assert.equal(res.nonHealth.some((r) => r.ticker === "VRTX"), false);

  // 4. Day-0 EP, DE-READY, and PEG Watch slices
  assert.equal(res.epDay0.some((r) => r.ticker === "EPWIN"), true);
  assert.equal(res.deReady.some((r) => r.ticker === "NVDA"), true);
  assert.equal(res.pegWatch.some((r) => r.ticker === "PEGW"), true);

  // 5. Armed pivots filtered to riskPct <= 2.0 and sorted by riskPct asc (AMD 0.91 before NVDA 1.48)
  assert.deepEqual(
    res.armedPivots.map((p) => p.ticker),
    ["AMD", "NVDA"]
  );
  assert.equal(res.armedPivots[0].riskPct, 0.91);
  assert.equal(res.armedPivots[1].riskPct, 1.48);

  // 6. Summary counts populated for every family
  assert.ok(res.counts.Confluence >= 1);
  assert.ok(res.counts["O'Neil"] >= 1);
  assert.ok(res.counts.EliteRS >= 1);
  assert.ok(res.counts.ClassicMom >= 1);
  assert.ok(res.counts["EP/PEG"] >= 2);
  assert.ok(res.counts["13F"] >= 1);
  assert.ok(res.counts["30mPivot"] >= 2);
  assert.equal(res.counts.buyoutPins, 1);
});

test("buildCrossScannerLeaders: handles nested analyze30mPivot objects and enforces slice limits (all deReady preserved)", () => {
  const layer = makeLayer({ key: "AI Infra|Optics", theme: "AI Infra", name: "Optics", st: "lead", now: 94, w1: 89, w2: 87 });
  const stockMap = {};
  const tickerLayer = {};
  const epSignals = [];
  const pegSetups = [];
  const pivotByTicker = new Map();

  for (let i = 1; i <= 10; i++) {
    const t = `T${String(i).padStart(2, "0")}`;
    stockMap[t] = makeStock({
      ticker: t,
      rs_rank: 99 - (i % 5),
      change_pct: 3.0,
      rel_volume: 2.0,
      earnings_days: 40,
    });
    tickerLayer[t] = layer;
    epSignals.push({
      ticker: t,
      date: "2026-12-10",
      days_ago: 5,
      gap_pct: 8.5 + i * 0.2,
      vol_ratio: 2.5,
      consol: { de_ready: true, de_trigger: 121, days_since: 5, held_gap: true, gap_hold_score: 5, vol_contraction: 0.5 },
    });
    pivotByTicker.set(t, {
      ok: true,
      trendUp: true,
      aboveVwap: true,
      openingRange: { status: "ORH_BO" },
      pivot: {
        state: "ARMED",
        entry: 121,
        stop: +(121 * (1 - (0.5 + i * 0.1) / 100)).toFixed(2),
        riskPct: +(0.5 + i * 0.1).toFixed(2),
        target2R: 124,
        distToEntryPct: 0.8,
        pullbackVolDry: true,
      },
    });
  }

  for (let i = 1; i <= 7; i++) {
    const t = `P${i}`;
    stockMap[t] = makeStock({ ticker: t, rs_rank: 86, earnings_days: 40 });
    pegSetups.push({
      ticker: t,
      pattern: "PEG Base",
      score: 120 + i,
      gap_pct: 9.0,
      gap_date: "2026-12-09",
      days_since: 6,
      retracement: 20,
      vol_contraction: 0.5,
      gap_hold: 4,
      gap_hold_label: "HELD",
      held_gap: true,
      vol_ratio: 2.5,
    });
  }

  const res = buildCrossScannerLeaders({
    stockMap,
    layers: [layer],
    tickerLayer,
    epSignals,
    pegSetups,
    pivotByTicker,
    now: new Date("2026-12-17T21:00:00Z"),
  });

  assert.equal(res.nonHealth.length, 8);
  assert.equal(res.armedPivots.length, 8);
  assert.equal(res.armedPivots[0].riskPct, 0.6);
  assert.equal(res.armedPivots[0].state, "ARMED");
  assert.ok(res.armedPivots[0].score > 80);
  assert.equal(res.deReady.length, 10, "all non-pinned DE-READY PEGs should be returned");
  assert.equal(res.pegWatch.length, 5, "pegWatch should be capped at top 5");
});

// ── 6. VCS Integration in TML Pulse & Cross-Scanner Leaders ───────────────────

test("buildTrueMarketLeadersPulse: attaches compact vcs payload from vcsByTicker", () => {
  const leadLayer = makeLayer({ key: "AI Infra|Compute", theme: "AI Infra", name: "Compute", st: "lead", now: 95, w1: 89, w2: 86 });
  const stockMap = {
    NVDA: makeStock({ ticker: "NVDA", rs_rank: 97, market_cap_raw: 200e9, avg_dollar_vol_raw: 900e6 }),
    AVGO: makeStock({ ticker: "AVGO", rs_rank: 96, market_cap_raw: 180e9, avg_dollar_vol_raw: 600e6 }),
    DELL: makeStock({ ticker: "DELL", rs_rank: 94, market_cap_raw: 75e9, avg_dollar_vol_raw: 300e6 }),
  };
  const tickerLayer = { NVDA: leadLayer, AVGO: leadLayer, DELL: leadLayer };
  const vcsByTicker = new Map([
    [
      "NVDA",
      {
        ok: true,
        score: 86.2,
        prevScore: 84.0,
        zone: "critical",
        shortLabel: "CRIT",
        daysTight: 5,
        isHigherLow: true,
        range: {
          high: 124.5,
          low: 118.2,
          pct: 5.33,
          distToBreakoutPct: 0.4,
          breakingOut: false,
          breakoutConfirmed: false,
        },
      },
    ],
    ["AVGO", { ok: false, score: 0 }],
  ]);

  const pulse = buildTrueMarketLeadersPulse({
    stockMap,
    tickerLayer,
    layers: [leadLayer],
    vcsByTicker,
    spyChg: 0.4,
  });

  const nvda = pulse.nonHealth.find((r) => r.ticker === "NVDA");
  const avgo = pulse.nonHealth.find((r) => r.ticker === "AVGO");
  const dell = pulse.nonHealth.find((r) => r.ticker === "DELL");

  assert.deepEqual(nvda.vcs, {
    score: 86.2,
    prevScore: 84,
    zone: "critical",
    shortLabel: "CRIT",
    daysTight: 5,
    isHigherLow: true,
    rangeHigh: 124.5,
    rangeLow: 118.2,
    rangePct: 5.33,
    distToBreakoutPct: 0.4,
    breakingOut: false,
    breakoutConfirmed: false,
  });
  assert.equal(avgo.vcs, null);
  assert.equal(dell.vcs, null);
});

test("buildCrossScannerLeaders: integrates vcsByTicker metaScore bonus, vcsCoiled ranking, counts, and buyout quarantine", () => {
  const leadLayer = makeLayer({
    key: "AI Infra|Compute",
    theme: "AI Infra",
    name: "Compute",
    st: "lead",
    now: 94,
    w1: 88,
    w2: 86,
    tks: ["BO1", "CRIT1", "CRIT2", "DEV1", "BASE1", "EXP1", "PINV"],
  });

  const baseOverrides = {
    rs_rank: 95,
    change_pct: 3.0,
    rel_volume: 2.0,
    earnings_days: 30,
  };
  const stockMap = {
    BO1: makeStock({ ...baseOverrides, ticker: "BO1" }),
    CRIT1: makeStock({ ...baseOverrides, ticker: "CRIT1" }),
    CRIT2: makeStock({ ...baseOverrides, ticker: "CRIT2" }),
    DEV1: makeStock({ ...baseOverrides, ticker: "DEV1" }),
    BASE1: makeStock({ ...baseOverrides, ticker: "BASE1" }),
    EXP1: makeStock({ ...baseOverrides, ticker: "EXP1" }),
    PINV: makeStock({
      ...baseOverrides,
      ticker: "PINV",
      close: 100,
      price: 100,
      hi52_lvl: 100,
      off_52w_high: -0.2,
      rel_volume: 12.0,
      _newsPipe: [{ title: "Acquirer agrees to acquire PINV in all-cash buyout" }],
    }),
  };
  const tickerLayer = Object.fromEntries(Object.keys(stockMap).map((t) => [t, leadLayer]));

  const vcsByTicker = new Map([
    [
      "BO1",
      {
        ok: true,
        score: 55,
        prevScore: 78,
        zone: "expansion",
        shortLabel: "EXP",
        daysTight: 4,
        isHigherLow: true,
        range: { high: 118, low: 113, pct: 4.42, distToBreakoutPct: -1.67, breakingOut: true, breakoutConfirmed: true },
      },
    ],
    [
      "CRIT1",
      {
        ok: true,
        score: 88,
        prevScore: 84,
        zone: "critical",
        shortLabel: "CRIT",
        daysTight: 6,
        isHigherLow: true,
        range: { high: 121.5, low: 116.0, pct: 4.74, distToBreakoutPct: 1.25, breakingOut: false, breakoutConfirmed: false },
      },
    ],
    [
      "CRIT2",
      {
        ok: true,
        score: 82,
        prevScore: 80,
        zone: "critical",
        shortLabel: "CRIT",
        daysTight: 2,
        isHigherLow: false,
        range: { high: 122.0, low: 114.0, pct: 7.02, distToBreakoutPct: 1.67, breakingOut: false, breakoutConfirmed: false },
      },
    ],
    [
      "DEV1",
      {
        ok: true,
        score: 68,
        prevScore: 64,
        zone: "developing",
        shortLabel: "DEV",
        daysTight: 0,
        isHigherLow: true,
        range: { high: 123.0, low: 115.0, pct: 6.96, distToBreakoutPct: 2.5, breakingOut: false, breakoutConfirmed: false },
      },
    ],
    [
      "EXP1",
      {
        ok: true,
        score: 42,
        prevScore: 45,
        zone: "expansion",
        shortLabel: "EXP",
        daysTight: 0,
        isHigherLow: true,
        range: { high: 126.0, low: 110.0, pct: 14.55, distToBreakoutPct: 5.0, breakingOut: false, breakoutConfirmed: false },
      },
    ],
    [
      "PINV",
      {
        ok: true,
        score: 95,
        prevScore: 93,
        zone: "critical",
        shortLabel: "CRIT",
        daysTight: 10,
        isHigherLow: true,
        range: { high: 100.2, low: 99.5, pct: 0.7, distToBreakoutPct: 0.2, breakingOut: true, breakoutConfirmed: true },
      },
    ],
  ]);

  const res = buildCrossScannerLeaders({
    stockMap,
    layers: [leadLayer],
    tickerLayer,
    vcsByTicker,
    now: new Date("2026-12-17T21:00:00Z"),
  });

  // Buyout pin quarantined from vcsCoiled & counts
  assert.equal(res.buyoutPins.some((p) => p.ticker === "PINV"), true);
  assert.equal(res.vcsCoiled.some((v) => v.ticker === "PINV"), false);
  assert.equal(res.vcsCoiled.some((v) => v.ticker === "EXP1"), false);

  // Ordering: breakoutConfirmed (BO1) -> score >= 80 by rankScore (CRIT1 > CRIT2) -> developing (DEV1)
  assert.deepEqual(
    res.vcsCoiled.map((v) => v.ticker),
    ["BO1", "CRIT1", "CRIT2", "DEV1"]
  );
  assert.equal(res.vcsCoiled[0].badge, "BO CONFIRMED");
  assert.equal(res.vcsCoiled[0].breakoutConfirmed, true);
  assert.equal(res.vcsCoiled[1].badge, "CRITICAL");
  assert.equal(res.vcsCoiled[2].badge, "CRIT LL");
  assert.equal(res.vcsCoiled[3].badge, "DEVELOPING");
  assert.equal(typeof res.vcsCoiled[1].rankScore, "number");
  assert.equal(res.vcsCoiled[1].theme, "AI Infra");
  assert.equal(res.vcsCoiled[1].layer, "Compute");

  // Counts
  assert.equal(res.counts.vcsCritical, 2);
  assert.equal(res.counts.vcsDeveloping, 1);

  // metaScore confluence bonuses on identical stocks: BO1 (+8) > CRIT1 (+6) > DEV1 (+3) > BASE1 (0) === CRIT2 (LL, 0)
  const byTk = new Map(res.nonHealth.map((r) => [r.ticker, r]));
  const bo1 = byTk.get("BO1");
  const crit1 = byTk.get("CRIT1");
  const crit2 = byTk.get("CRIT2");
  const dev1 = byTk.get("DEV1");
  const base1 = byTk.get("BASE1");

  assert.ok(bo1 && crit1 && crit2 && dev1 && base1);
  assert.equal(+(bo1.metaScore - base1.metaScore).toFixed(1), 8);
  assert.equal(+(crit1.metaScore - base1.metaScore).toFixed(1), 6);
  assert.equal(+(dev1.metaScore - base1.metaScore).toFixed(1), 3);
  assert.equal(+(crit2.metaScore - base1.metaScore).toFixed(1), 0);
  assert.equal(crit1.vcs.score, 88);
  assert.equal(base1.vcs, null);
});

