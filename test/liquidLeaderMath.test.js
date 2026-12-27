import test from "node:test";
import assert from "node:assert/strict";
import {
  FACTOR_COLORS,
  EMA_TIER_COLORS,
  EMA_PILL_COLORS,
  computeTrendEfficiency,
  classifyEmaStack,
  buildEmaBreadthSeries,
  rankLiquidLeaders,
  buildLeaderDossier,
  computeRankBlendScores,
  applyPinnedRowOrder,
  computeStopExtMetrics,
} from "../src/lead/liquidLeaderMath.js";

/**
 * Generate sequential YYYY-MM-DD weekday dates starting from 2025-01-02.
 */
function makeDates(count, startIso = "2025-01-02") {
  const out = [];
  const d = new Date(`${startIso}T00:00:00Z`);
  while (out.length < count) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) {
      out.push(d.toISOString().slice(0, 10));
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function makeLinearBars({ count = 65, start = 100, step = 1.0, startIso = "2025-01-02" } = {}) {
  const dates = makeDates(count, startIso);
  return dates.map((date, i) => ({
    date,
    close: +(start + i * step).toFixed(4),
  }));
}

function makeChoppyBars({ count = 65, base = 100, amp = 4.0, drift = 0.05, startIso = "2025-01-02" } = {}) {
  const dates = makeDates(count, startIso);
  return dates.map((date, i) => ({
    date,
    close: +(base + i * drift + (i % 2 === 0 ? amp : -amp)).toFixed(4),
  }));
}

test("exported color constants match IronmanSec palette specification", () => {
  assert.deepEqual(FACTOR_COLORS, {
    momoRs: "#38bdf8",
    efficiency: "#a78bfa",
    liquidity: "#fbbf24",
    themeBonus: "#4ade80",
  });
  assert.deepEqual(EMA_TIER_COLORS, {
    Leading: "#4ade80",
    Mediocre: "#94a3b8",
    Lagging: "#f87171",
  });
  assert.deepEqual(EMA_PILL_COLORS, {
    "10": "#a78bfa",
    "20": "#38bdf8",
    "50": "#fbbf24",
  });
});

test("computeTrendEfficiency distinguishes smooth uptrend, choppy trend, and clean downtrend", () => {
  // 1. Smooth monotonic uptrend (65 bars -> 20d + 40d blend)
  const smoothUp = makeLinearBars({ count: 65, start: 100, step: 1.5 });
  const upRes = computeTrendEfficiency(smoothUp);
  assert.equal(upRes.source, "ohlc");
  assert.equal(upRes.direction, "up");
  assert.equal(upRes.ker20, 1);
  assert.equal(upRes.ker40, 1);
  assert.equal(upRes.score, 100);
  assert.equal(upRes.tier, "Smooth");
  assert.equal(upRes.factorPts, 25);

  // 2. Choppy oscillating series -> low KER, Choppy tier
  const choppy = makeChoppyBars({ count: 65, base: 100, amp: 5, drift: 0.05 });
  const chopRes = computeTrendEfficiency(choppy);
  assert.equal(chopRes.source, "ohlc");
  assert.ok(chopRes.ker20 < 0.25, `Expected low ker20 for choppy bars, got ${chopRes.ker20}`);
  assert.ok(chopRes.score < 30, `Expected low score for choppy bars, got ${chopRes.score}`);
  assert.equal(chopRes.tier, "Choppy");
  assert.ok(chopRes.factorPts < 7.5);

  // 3. Clean monotonic downtrend -> capped at <= 40 so downtrends aren't rewarded as leaders
  const smoothDown = makeLinearBars({ count: 65, start: 200, step: -1.5 });
  const downRes = computeTrendEfficiency(smoothDown);
  assert.equal(downRes.source, "ohlc");
  assert.equal(downRes.direction, "down");
  assert.equal(downRes.ker20, 1);
  assert.equal(downRes.ker40, 1);
  assert.ok(downRes.score <= 40, `Expected downtrend score <= 40, got ${downRes.score}`);
  assert.equal(downRes.tier, "Choppy");
  assert.equal(downRes.factorPts, 10);
});

test("computeTrendEfficiency handles 20d-only bars, reverse sorting, shorthand keys, and proxy fallback", () => {
  // 25 bars -> ker20 computed, ker40 null; reverse-ordered with { c, t } epoch seconds
  const baseDates = makeDates(25);
  const reverseShorthand = baseDates
    .map((d, i) => ({
      t: Math.floor(Date.parse(`${d}T00:00:00Z`) / 1000),
      c: 50 + i * 0.8,
    }))
    .reverse();

  const shortRes = computeTrendEfficiency(reverseShorthand);
  assert.equal(shortRes.source, "ohlc");
  assert.equal(shortRes.ker20, 1);
  assert.equal(shortRes.ker40, null);
  assert.equal(shortRes.direction, "up");
  assert.equal(shortRes.score, 100);
  assert.equal(shortRes.tier, "Smooth");

  // Proxy fallback when bars missing/short
  const smoothProxy = computeTrendEfficiency(null, {
    off_52w_high: -2.5,
    return_1m: 22,
    return_3m: 45,
    adr20: 3.5,
    ema_stack: true,
  });
  assert.equal(smoothProxy.source, "proxy");
  assert.equal(smoothProxy.ker20, null);
  assert.equal(smoothProxy.ker40, null);
  assert.equal(smoothProxy.direction, "up");
  assert.ok(smoothProxy.score >= 35 && smoothProxy.score <= 55);
  assert.equal(smoothProxy.tier, "Orderly");

  const weakProxy = computeTrendEfficiency([{ c: 100, d: "2026-01-02" }], {
    off_52w_high: -28,
    return_1m: -12,
    return_3m: -18,
    adr20: 6.0,
    ema_stack: false,
  });
  assert.equal(weakProxy.source, "proxy");
  assert.equal(weakProxy.direction, "down");
  assert.ok(weakProxy.score >= 10 && weakProxy.score <= 28);
  assert.equal(weakProxy.tier, "Choppy");
});

test("classifyEmaStack classifies #1 Leading, #24 Lagging, Mediocre, ema10Up3d, and livePrice override", () => {
  // Steady uptrend -> Price > 10 > 20 > 50 (#1, Leading, ema10Up3d = true)
  const upBars = makeLinearBars({ count: 70, start: 50, step: 1.0 });
  const lead = classifyEmaStack(upBars);
  assert.equal(lead.source, "ohlc");
  assert.equal(lead.tier, "Leading");
  assert.deepEqual(lead.order, ["10", "20", "50"]);
  assert.equal(lead.label, "10>20>50");
  assert.equal(lead.emaRank24, 1);
  assert.equal(lead.ema10Up3d, true);
  assert.ok(lead.price > lead.ema10 && lead.ema10 > lead.ema20 && lead.ema20 > lead.ema50);

  // Steady downtrend -> 50 > 20 > 10 > Price (#24, Lagging, ema10Up3d = false)
  const downBars = makeLinearBars({ count: 70, start: 200, step: -1.0 });
  const lag = classifyEmaStack(downBars);
  assert.equal(lag.source, "ohlc");
  assert.equal(lag.tier, "Lagging");
  assert.deepEqual(lag.order, ["50", "20", "10"]);
  assert.equal(lag.label, "50>20>10");
  assert.equal(lag.emaRank24, 24);
  assert.equal(lag.ema10Up3d, false);
  assert.ok(lag.ema50 > lag.ema20 && lag.ema20 > lag.ema10 && lag.ema10 > lag.price);

  // Sharp pullback after uptrend -> Mediocre (e.g. 20 > 10 > 50 or 20 > 50 > 10)
  const dates = makeDates(75);
  const mixedBars = dates.map((date, i) => {
    const close = i < 65 ? 50 + i * 1.2 : 128 - (i - 64) * 5.0;
    return { date, close };
  });
  const med = classifyEmaStack(mixedBars);
  assert.equal(med.source, "ohlc");
  assert.equal(med.tier, "Mediocre");
  assert.equal(med.ema10Up3d, false);
  assert.ok(med.emaRank24 > 1 && med.emaRank24 < 24);

  // Live price override below EMA50 shifts rank from #1 to #19 (10 > 20 > 50 > Price? Wait: 10>20>50>P)
  const crashLive = classifyEmaStack(upBars, null, 40);
  assert.equal(crashLive.source, "ohlc");
  assert.equal(crashLive.price, 40);
  assert.ok(crashLive.emaRank24 > 1, `Expected live crash to worsen rank, got ${crashLive.emaRank24}`);
});

test("classifyEmaStack maps all 4! = 24 permutations bijectively to ranks 1..24 and supports proxy fallback", () => {
  // Generate all 24 permutations of ["P", "10", "20", "50"] in exact lexicographical order
  const items = ["P", "10", "20", "50"];
  const perms = [];
  function permute(arr, prefix = []) {
    if (arr.length === 0) {
      perms.push(prefix);
      return;
    }
    for (let i = 0; i < arr.length; i++) {
      permute([...arr.slice(0, i), ...arr.slice(i + 1)], [...prefix, arr[i]]);
    }
  }
  permute(items);
  assert.equal(perms.length, 24);

  const values = [400, 300, 200, 100]; // descending levels for positions 0..3
  const seenRanks = new Set();

  perms.forEach((perm, expectedIdx) => {
    const lvl = {};
    perm.forEach((key, pos) => {
      lvl[key] = values[pos];
    });
    const px = lvl["P"];
    const ema8Pct = ((px / lvl["10"]) - 1) * 100;

    const res = classifyEmaStack(null, {
      close: px,
      ema8_pct: ema8Pct,
      ema20_lvl: lvl["20"],
      ema50_lvl: lvl["50"],
    });

    assert.equal(res.source, "proxy");
    assert.equal(res.ema10Up3d, null);
    assert.equal(
      res.emaRank24,
      expectedIdx + 1,
      `Expected perm ${perm.join(">")} to be rank #${expectedIdx + 1}, got #${res.emaRank24}`
    );
    seenRanks.add(res.emaRank24);
  });

  assert.equal(seenRanks.size, 24);

  // Also test proxy fallback using ema20_pct=0 and sma50_lvl
  const zeroPctProxy = classifyEmaStack(null, {
    price: 100,
    ema8_pct: 5, // ema10 = 95.2381
    ema20_pct: 0, // ema20 = 100 (checks falsy 0 bug!)
    sma50_lvl: 90,
  });
  assert.equal(zeroPctProxy.source, "proxy");
  assert.equal(zeroPctProxy.ema20, 100);
  assert.equal(zeroPctProxy.ema50, 90);
  assert.equal(zeroPctProxy.tier, "Mediocre"); // 20 > 10 > 50
  assert.equal(zeroPctProxy.label, "20>10>50");
});

test("buildEmaBreadthSeries computes 100%-summing breadth, aligns QQQ dates, truncates maxDays, and skips short tickers", () => {
  const count = 80;
  const dates = makeDates(count);

  const upBars = makeLinearBars({ count, start: 50, step: 1.0 });
  const downBars = makeLinearBars({ count, start: 200, step: -1.0 });
  // Pullback ticker that turns Mediocre near the end
  const mixedBars = dates.map((date, i) => ({
    date,
    close: i < 68 ? 80 + i * 1.0 : 148 - (i - 67) * 4.5,
  }));
  const tooShort = makeLinearBars({ count: 35, start: 100, step: 1.0 });

  // QQQ covers all dates except the very first date
  const qqqBars = dates.slice(1).map((date, i) => ({
    date,
    close: +(500 + i * 0.5).toFixed(2),
  }));

  const ohlcMap = new Map([
    ["LEAD", upBars],
    ["LAG", downBars],
    ["MED", mixedBars],
    ["SHORT", tooShort],
  ]);

  const full = buildEmaBreadthSeries(ohlcMap, qqqBars, { maxDays: 250 });
  assert.equal(full.tickerCount, 3); // SHORT skipped
  assert.equal(full.series.length, count - 49); // 80 - 49 = 31 days

  for (const pt of full.series) {
    const sum = +(pt.leadingPct + pt.mediocrePct + pt.laggingPct).toFixed(1);
    assert.equal(sum, 100, `Expected breadth sum = 100 on ${pt.date}, got ${sum}`);
    assert.equal(pt.leadingCount + pt.mediocreCount + pt.laggingCount, pt.total);
    assert.ok(pt.qqqClose != null && pt.qqqClose > 500, `Expected aligned QQQ close on ${pt.date}`);
  }

  // On final bar: 1 Leading, 1 Mediocre, 1 Lagging -> 33.3 / 33.3 / 33.4 (sums to 100.0)
  assert.equal(full.latest.date, dates[count - 1]);
  assert.equal(full.latest.leadingCount, 1);
  assert.equal(full.latest.mediocreCount, 1);
  assert.equal(full.latest.laggingCount, 1);
  assert.equal(
    +(full.latest.leadingPct + full.latest.mediocrePct + full.latest.laggingPct).toFixed(1),
    100
  );

  // Verify maxDays lookback truncation + plain-object input support
  const truncated = buildEmaBreadthSeries(
    { LEAD: upBars, LAG: downBars, MED: mixedBars },
    qqqBars,
    { maxDays: 10 }
  );
  assert.equal(truncated.series.length, 10);
  assert.equal(truncated.series[0].date, dates[count - 10]);
  assert.equal(truncated.latest.date, dates[count - 1]);

  // Verify sparse early-date filtering when tickerCount >= 10
  const bigUniverse = {};
  for (let i = 0; i < 10; i++) {
    // 1 ticker has 90 bars starting earlier; 9 tickers have 60 bars starting later
    bigUniverse[`T${i}`] =
      i === 0
        ? makeLinearBars({ count: 90, start: 50, step: 1, startIso: "2024-11-01" })
        : makeLinearBars({ count: 60, start: 50, step: 1, startIso: "2025-01-02" });
  }
  const filtered = buildEmaBreadthSeries(bigUniverse, []);
  assert.equal(filtered.tickerCount, 10);
  assert.ok(
    filtered.series.every((pt) => pt.total >= 4),
    "Expected sparse dates (<40% coverage) to be excluded when tickerCount >= 10"
  );
});

test("rankLiquidLeaders computes Quant vs Final Rank, rankDelta, ROC² <= -15 rollover guardrail, and Lagging haircut", () => {
  const upBars = makeLinearBars({ count: 65, start: 80, step: 1.2 });
  const downBars = makeLinearBars({ count: 65, start: 200, step: -1.2 });
  const ohlcByTicker = new Map([
    ["ROLLOVER", upBars],
    ["THEME_BOOST", upBars],
    ["LAGGING_TRAP", downBars],
  ]);

  const rows = [
    {
      // Highest raw quant score (mega-cap liquid smooth leader), BUT sector rolling over (roc2 = -18 <= -15)
      ticker: "ROLLOVER",
      rs: 99,
      off52: -1,
      r3m: 65,
      advM: 2500,
      mcapB: 300,
      layerRs: 95,
      roc2: -18,
    },
    {
      // Slightly lower raw quant score, BUT strong accelerating theme (layerRs = 92, roc2 = +14)
      ticker: "THEME_BOOST",
      rs: 92,
      off52: -3,
      r3m: 45,
      advM: 400,
      mcapB: 40,
      layerRs: 92,
      roc2: 14,
    },
    {
      // High RS/liquidity/theme on paper, BUT Lagging 50>20>10 EMA stack -> 25% haircut on finalScore
      ticker: "LAGGING_TRAP",
      rs: 95,
      off52: -5,
      r3m: 40,
      advM: 1200,
      mcapB: 100,
      layerRs: 90,
      roc2: 12,
    },
  ];

  const result = rankLiquidLeaders(rows, { ohlcByTicker });
  assert.equal(result.rows.length, 3);

  const byTicker = Object.fromEntries(result.rows.map((r) => [r.ticker, r]));
  const rollover = byTicker.ROLLOVER;
  const boost = byTicker.THEME_BOOST;
  const lagging = byTicker.LAGGING_TRAP;

  // 1. ROLLOVER wins raw Quant Rank #1, but ROC² <= -15 zeroes themeBonusPts
  assert.equal(rollover.factorScore.quantRank, 1);
  assert.equal(rollover.factorScore.themeBonusPts, 0);
  assert.equal(rollover.factorScore.rocPenaltyApplied, true);
  assert.equal(rollover.factorScore.finalScore, rollover.factorScore.quantScore);

  // 2. THEME_BOOST starts at Quant Rank #2, gets +23.4 theme bonus, overtakes ROLLOVER for Final Rank #1
  assert.equal(boost.factorScore.quantRank, 2);
  assert.equal(boost.factorScore.finalRank, 1);
  assert.equal(boost.factorScore.rankDelta, 1); // quantRank(2) - finalRank(1) = +1
  assert.equal(boost.factorScore.rocPenaltyApplied, false);
  assert.ok(boost.factorScore.themeBonusPts > 20);

  // ROLLOVER drops from #1 to #2 -> rankDelta = -1
  assert.equal(rollover.factorScore.finalRank, 2);
  assert.equal(rollover.factorScore.rankDelta, -1);

  // 3. LAGGING_TRAP receives exact 25% haircut on finalScore
  assert.equal(lagging.emaStack.tier, "Lagging");
  assert.equal(lagging.factorScore.laggingHaircutApplied, true);
  const expectedLagFinal = +((lagging.factorScore.quantScore + lagging.factorScore.themeBonusPts) * 0.75).toFixed(2);
  assert.equal(lagging.factorScore.finalScore, expectedLagFinal);
  assert.equal(lagging.factorScore.finalRank, 3);

  // 4. Returned rows are sorted ascending by finalRank
  assert.deepEqual(
    result.rows.map((r) => r.ticker),
    ["THEME_BOOST", "ROLLOVER", "LAGGING_TRAP"]
  );

  // 5. Summary counts & percentages sum to 100
  assert.equal(result.summary.total, 3);
  assert.equal(result.summary.leadingCount, 2);
  assert.equal(result.summary.mediocreCount, 0);
  assert.equal(result.summary.laggingCount, 1);
  assert.equal(
    +(result.summary.leadingPct + result.summary.mediocrePct + result.summary.laggingPct).toFixed(1),
    100
  );
  assert.equal(result.summary.avgEfficiency, 80); // (100 + 100 + 40) / 3 = 80.0
});

test("rankLiquidLeaders rewards live volume-confirmed breakouts over thin-vol squats in unified Tape+RS score", () => {
  const upBars = makeLinearBars({ count: 65, start: 80, step: 1.0 });
  const ohlcByTicker = new Map([
    ["VOL_BO", upBars],
    ["SQUAT", upBars],
  ]);
  const res = rankLiquidLeaders(
    [
      { ticker: "VOL_BO", rs: 95, off52: -2, r3m: 40, chg: 4.5, zvr: 2.2, cr: 90, adr: 4.0, advM: 500, mcapB: 50, layerRs: 95, roc2: 12 },
      { ticker: "SQUAT", rs: 95, off52: -2, r3m: 40, chg: -0.8, zvr: 0.7, cr: 18, adr: 4.0, advM: 500, mcapB: 50, layerRs: 95, roc2: 12 },
    ],
    { ohlcByTicker }
  );
  const byT = Object.fromEntries(res.rows.map((r) => [r.ticker, r]));
  assert.ok(byT.VOL_BO.factorScore.momoRsPts > byT.SQUAT.factorScore.momoRsPts + 8);
  assert.equal(byT.VOL_BO.factorScore.finalRank, 1);
  assert.equal(byT.SQUAT.factorScore.finalRank, 2);
});

test("buildLeaderDossier extracts Direct/Adjacent theme exposures, deduplicates <=6 catalysts, and attaches causationNotice", () => {
  const layers = [
    {
      key: "ai-infra|Optical",
      themeId: "ai-infra",
      theme: "AI Infrastructure",
      name: "Optical",
      now: 94.4,
      w1: 86.0,
      w2: 84.0,
      st: "lead",
      tickers: ["COHR", "LITE"],
    },
    {
      key: "datacenter|Networking",
      themeId: "datacenter",
      theme: "Data Center",
      name: "Networking",
      now: 88.2,
      roc2: 7.5,
      st: "emerg",
      tickers: ["COHR", "ANET"],
    },
  ];

  const stock = {
    ticker: "COHR",
    company: "Coherent Corp.",
    sector: "Technology",
    industry: "Electronic Components",
    market_cap_raw: 18_500_000_000,
    avg_dollar_vol_raw: 320_000_000,
    earnings_days: 19,
    earnings_display: "May 14",
    themes: ["AI Infrastructure", "Data Center", "Photonics"],
    pipelineNews: [
      { title: "Coherent launches 1.6T optical transceiver", source: "PRNewswire", date: "2026-04-12", url: "https://example.com/1" },
      { title: "Duplicate Headline Should Merge", source: "Pipe", date: "2026-04-11" },
      { title: "Pipeline Item 3", source: "Pipe", date: "2026-04-10" },
      { title: "Pipeline Item 4", source: "Pipe", date: "2026-04-09" },
      { title: "Pipeline Item 5", source: "Pipe", date: "2026-04-08" },
    ],
  };

  const news = [
    { headline: "Duplicate Headline Should Merge", publisher: "Reuters", publishedDate: "2026-04-14", link: "https://reuters.com/a" },
    { title: "Live News 2", source: "Bloomberg", date: "2026-04-13", url: "https://bloomberg.com/b" },
    { title: "Live News 3", source: "WSJ", date: "2026-04-13", url: "https://wsj.com/c" },
  ];

  const dossier = buildLeaderDossier({
    stock,
    tickerLayer: { theme: "AI Infrastructure", name: "Optical" },
    layers,
    news,
    efficiency: { score: 82, tier: "Smooth" },
    emaStack: { tier: "Leading", emaRank24: 1 },
    factorScore: { finalScore: 88.5, quantRank: 2, finalRank: 1 },
  });

  assert.equal(dossier.ticker, "COHR");
  assert.equal(dossier.company, "Coherent Corp.");
  assert.equal(dossier.sector, "Technology");
  assert.equal(dossier.industry, "Electronic Components");
  assert.equal(dossier.marketCap, 18_500_000_000);
  assert.equal(dossier.avgDollarVol, 320_000_000);
  assert.equal(dossier.earningsDays, 19);
  assert.equal(dossier.earningsDisplay, "May 14");

  // Primary theme enriched from matching layer (including computed ROC² = (94.4-86)-(86-84) = +6.4)
  assert.deepEqual(dossier.primaryTheme, {
    theme: "AI Infrastructure",
    layer: "Optical",
    layerRank: 94,
    layerSt: "lead",
    roc2: 6.4,
    exposure: "Direct",
  });

  // Secondary themes exclude primary and attach Adjacent exposure + matched layer metrics
  assert.equal(dossier.secondaryThemes.length, 2);
  assert.deepEqual(dossier.secondaryThemes[0], {
    theme: "Data Center",
    layer: "Networking",
    layerRank: 88,
    layerSt: "emerg",
    roc2: 7.5,
    exposure: "Adjacent",
  });
  assert.deepEqual(dossier.secondaryThemes[1], {
    theme: "Photonics",
    layer: "—",
    layerRank: null,
    layerSt: null,
    roc2: null,
    exposure: "Adjacent",
  });

  // Catalysts capped at 6 and deduplicated (prefers `news` entry over duplicate in `pipelineNews`)
  assert.equal(dossier.catalysts.length, 6);
  assert.deepEqual(dossier.catalysts[0], {
    title: "Duplicate Headline Should Merge",
    source: "Reuters",
    date: "2026-04-14",
    url: "https://reuters.com/a",
  });

  // Mandatory causation disclaimer
  assert.equal(dossier.causationNotice, "Price-move causation not verified");
});

test("computeRankBlendScores ranks balanced multi-column leaders ahead of one-dimensional pops and handles ties/missing values", () => {
  const junkPop = { ticker: "JUNK_POP", zvr: 4.5, cr: 15, rs: 32, factorScore: 30 };
  const quietGiant = { ticker: "QUIET_GIANT", zvr: 0.6, cr: 35, rs: 99, factorScore: 86 };
  const trueLeader = { ticker: "TRUE_LEADER", zvr: 2.8, cr: 92, rs: 96, factorScore: 84 };
  const missingRow = { ticker: "MISSING", zvr: 2.8, cr: null, rs: 70, factorScore: 55 };
  const rows = [junkPop, quietGiant, trueLeader, missingRow];

  const scores = computeRankBlendScores(
    rows,
    ["zvr", "cr", "rs", "factorScore"],
    (r, col) => r[col]
  );

  // TRUE_LEADER must beat both JUNK_POP and QUIET_GIANT
  assert.ok(scores.get(trueLeader) > scores.get(quietGiant));
  assert.ok(scores.get(trueLeader) > scores.get(junkPop));
  assert.ok(scores.get(trueLeader) > scores.get(missingRow));
  assert.ok(scores.get(trueLeader) >= 70 && scores.get(trueLeader) <= 100);

  // Tie handling: two identical rows in a 2-row set should receive identical 50.0 scores
  const rowA = { ticker: "A", zvr: 2.0, cr: 80 };
  const rowB = { ticker: "B", zvr: 2.0, cr: 80 };
  const tied = computeRankBlendScores(
    [rowA, rowB],
    ["zvr", "cr"],
    (r, col) => r[col]
  );
  assert.equal(tied.get(rowA), 50);
  assert.equal(tied.get(rowB), 50);

  // Empty cols returns empty map
  assert.equal(computeRankBlendScores(rows, [], (r, col) => r[col]).size, 0);
});

test("rankLiquidLeaders auto-resolves ROC² from layerObj when explicit roc2 is omitted", () => {
  const upBars = makeLinearBars({ count: 65, start: 80, step: 1.0 });
  const ohlcByTicker = new Map([
    ["ACCEL", upBars],
    ["ROLL", upBars],
  ]);
  const res = rankLiquidLeaders(
    [
      // v1 = 94 - 80 = +14, v0 = 80 - 78 = +2 => roc2 = +12 (>= 10 -> +5 boost)
      { ticker: "ACCEL", rs: 92, off52: -3, r3m: 40, advM: 300, mcapB: 25, layerObj: { now: 94, w1: 80, w2: 78 } },
      // v1 = 68 - 88 = -20, v0 = 88 - 86 = +2 => roc2 = -22 (<= -15 -> themeBonusPts = 0)
      { ticker: "ROLL", rs: 92, off52: -3, r3m: 40, advM: 300, mcapB: 25, layerObj: { now: 68, w1: 88, w2: 86 } },
    ],
    { ohlcByTicker }
  );
  const byT = Object.fromEntries(res.rows.map((r) => [r.ticker, r]));
  assert.equal(byT.ACCEL.factorScore.rocPenaltyApplied, false);
  assert.ok(byT.ACCEL.factorScore.themeBonusPts > 23);
  assert.equal(byT.ROLL.factorScore.rocPenaltyApplied, true);
  assert.equal(byT.ROLL.factorScore.themeBonusPts, 0);
});

test("applyPinnedRowOrder keeps frozen order while updating live row values and flagging orderChanged", () => {
  // Live scores changed so B > C > A, plus brand-new D appeared
  const liveRows = [
    { ticker: "B", score: 82 },
    { ticker: "C", score: 74 },
    { ticker: "A", score: 61 },
    { ticker: "D", score: 58 },
  ];
  // User had frozen order ["A", "B", "C", "REMOVED"]
  const res = applyPinnedRowOrder(liveRows, ["A", "B", "C", "REMOVED"]);
  assert.deepEqual(res.rows.map((r) => r.ticker), ["A", "B", "C", "D"]);
  // Live values stay up to date in place
  assert.equal(res.rows[0].score, 61);
  assert.equal(res.rows[1].score, 82);
  assert.equal(res.orderChanged, true);

  // When frozen order already matches live order -> orderChanged = false
  const same = applyPinnedRowOrder(liveRows, ["B", "C", "A", "D"]);
  assert.equal(same.orderChanged, false);

  // When unlocked (null) -> returns liveRows untouched
  const unlocked = applyPinnedRowOrder(liveRows, null);
  assert.deepEqual(unlocked.rows.map((r) => r.ticker), ["B", "C", "A", "D"]);
  assert.equal(unlocked.orderChanged, false);
});

test("computeStopExtMetrics classifies tight buy-zone, wide stop (>5%), extended (>2.2x ADR), and OHLC bar fallback", () => {
  // Tight buy zone: LoD -3.0%, +4% above 20d EMA with 4.0% ADR => +1.0x
  const tight = computeStopExtMetrics({ px: 100, lod: 97, ema20: 96.15, adr: 4.0 });
  assert.equal(tight.lodStopPct, 3.0);
  assert.equal(tight.stopStatus, "tight");
  assert.equal(tight.ext20Adr, 1.0);
  assert.equal(tight.extStatus, "buyzone");
  assert.equal(tight.actionable, true);

  // Wide stop (>5.0% hard cap) -> not actionable
  const wide = computeStopExtMetrics({ px: 100, lod: 93.5, ema20: 98, adr: 4.0 });
  assert.equal(wide.lodStopPct, 6.5);
  assert.equal(wide.stopStatus, "wide");
  assert.equal(wide.actionable, false);

  // Extended (>2.2x ADR above 20d) -> not actionable
  const ext = computeStopExtMetrics({ px: 112, lod: 109, ema20: 100, adr: 4.0 });
  assert.equal(ext.stopStatus, "tight");
  assert.equal(ext.ext20Adr, 3.0);
  assert.equal(ext.extStatus, "extended");
  assert.equal(ext.actionable, false);

  // Fallback to latest OHLC bar low + sma20Pct when live lod & ema20 omitted
  const fromBars = computeStopExtMetrics({
    px: 50,
    sma20Pct: 6.0,
    adr: 5.0,
    bars: [{ close: 49, low: 48 }, { close: 50, low: 47.8 }],
  });
  assert.equal(fromBars.lodPx, 47.8);
  assert.equal(fromBars.lodStopPct, 4.4);
  assert.equal(fromBars.stopStatus, "ok");
  assert.equal(fromBars.ext20Adr, 1.2);
  assert.equal(fromBars.actionable, true);
});
