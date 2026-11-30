import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildBaseQualityRows,
  buildCanslimRows,
  buildGroupLeadersRows,
  buildNewIpoRows,
  buildOneilUniverseIndex,
  buildSupplyDemandRows,
  buildVolRiseRows,
  classifyBaseStructure,
  classifySupplyDemand,
  computeEpsMetrics,
  computeIpoAge,
  computeMarketTopGauge,
  evaluateOneilSellSignals,
  extractOneilProfile,
  getCachedOneilIndex,
  resolveGroupScoreOpts,
} from "../src/lead/oneilMath.js";
import { computePipelineAlpha, scoreAPlusSetup } from "../src/lead/math.js";

test("computeEpsMetrics detects acceleration, ROE normalization, 5Y CAGR, and 2Q EPS deceleration", () => {
  const accelStock = {
    ticker: "ACCEL",
    eps_yoy: 85,
    eps_yoy_prev: 42,
    sales_yoy: 38,
    roe: 0.28,
    quarters: [
      { eps_yoy: 85 },
      { eps_yoy: 42 },
      { eps_yoy: 25 },
    ],
    annual: [
      { year: 2025, eps: 4.0 },
      { year: 2024, eps: 3.1 },
      { year: 2023, eps: 2.3 },
      { year: 2022, eps: 1.7 },
    ],
  };
  const m1 = computeEpsMetrics(accelStock);
  assert.equal(m1.isAccelerating, true);
  assert.equal(m1.twoQDecel, false);
  assert.equal(m1.roePct, 28);
  assert.ok(m1.eps5yCagr > 30, `expected >30% CAGR, got ${m1.eps5yCagr}`);
  assert.ok(m1.rawStability != null && m1.rawStability < 0.2, "steady compounder should have low rawStability");

  const decelStock = {
    ticker: "DECEL",
    eps_yoy: 18,
    eps_yoy_prev: 45,
    quarters: [
      { eps_yoy: 18 },
      { eps_yoy: 45 },
      { eps_yoy: 92 },
    ],
  };
  const m2 = computeEpsMetrics(decelStock);
  assert.equal(m2.twoQDecel, true);
  assert.equal(m2.isAccelerating, false);
});

test("computeIpoAge & buildNewIpoRows surface 3m-3y IPOs exempt from 200d SMA", () => {
  const ref = new Date("2026-11-28T12:00:00Z");
  const youngIpo = {
    ticker: "NEWCO",
    close: 32,
    avg_dollar_vol_raw: 25e6,
    rs_rank: 88,
    off_52w_high: -4.5,
    base_weeks: 5,
    eps_yoy: 65,
    sales_yoy: 48,
    ipo_date: "2025-07-01",
    sma200_pct: null, // Exempt from 200d SMA!
    last_bar_date: "2026-11-28",
  };
  const oldCo = {
    ...youngIpo,
    ticker: "OLDCO",
    ipo_date: "2014-05-01",
  };

  const age = computeIpoAge(youngIpo, ref);
  assert.equal(age.isNewAmerica, true);
  assert.equal(age.ageLabel, "1.4y");

  const ix = buildOneilUniverseIndex([youngIpo, oldCo], ref);
  const res = buildNewIpoRows([youngIpo, oldCo], { index: ix });
  assert.deepEqual(res.rows.map((r) => r.t), ["NEWCO"]);
});

test("classifySupplyDemand & buildSupplyDemandRows catch underowned + insider + tight float and exclude overowned", () => {
  const sweetSpot = {
    ticker: "SWEET",
    close: 42,
    avg_dollar_vol_raw: 30e6,
    rs_rank: 91,
    shares_float_raw: 38e6,
    shares_float: "38.0M",
    insider_own_pct: 16.5,
    inst_own_pct: 44.0,
    inst_net_change_pct: 12.4,
    inst_new_holders: 9,
    pullback_vol_ratio: 0.68,
    udv20: 1.55,
  };
  const crowded = {
    ...sweetSpot,
    ticker: "CROWD",
    inst_own_pct: 94.0,
  };

  assert.equal(classifySupplyDemand(sweetSpot).underownedAccum, true);
  assert.equal(classifySupplyDemand(crowded).instBucket, "OVEROWNED");

  const res = buildSupplyDemandRows([sweetSpot, crowded], { excludeOverowned: true });
  assert.deepEqual(res.rows.map((r) => r.t), ["SWEET"]);
});

test("buildGroupLeadersRows enforces Top-3 per peer-confirmed top-quartile group & flags Wash-Over warnings", () => {
  const make = (ticker, industry, rs, epsYoy, extra = {}) => ({
    ticker,
    industry,
    close: 50,
    avg_dollar_vol_raw: 40e6,
    rs_rank: rs,
    eps_yoy: epsYoy,
    sales_yoy: 25,
    above_50ma: true,
    off_52w_high: -3,
    udv20: 1.2,
    ...extra,
  });

  const stocks = [
    // Leading group (4 members -> only top 3 kept, #1 cracking triggers Wash-Over!)
    make("TOP1", "Semiconductors", 98, 120, { above_50ma: false, off_52w_high: -15, udv20: 0.72 }),
    make("TOP2", "Semiconductors", 95, 80),
    make("TOP3", "Semiconductors", 91, 60),
    make("TOP4", "Semiconductors", 84, 30),
    // Lagging groups so Semiconductors is top-quartile
    make("LAG1", "Coal", 22, -10),
    make("LAG2", "Coal", 28, 5),
    make("LAG3", "Coal", 31, 0),
    make("LAG4", "Paper", 35, 2),
    make("LAG5", "Paper", 40, 4),
    make("LAG6", "Paper", 42, 6),
    make("LAG7", "Tobacco", 45, 5),
    make("LAG8", "Tobacco", 48, 7),
    make("LAG9", "Tobacco", 50, 8),
  ];

  const ix = buildOneilUniverseIndex(stocks);
  const res = buildGroupLeadersRows(stocks, { index: ix, minGroupRank: 75, topN: 3 });
  assert.deepEqual(res.rows.map((r) => r.t), ["TOP1", "TOP2", "TOP3"]);
  assert.equal(res.washOverGroups, 1);
  assert.equal(res.rows[0].washOverWarning, true);
  assert.deepEqual(res.rows[0].crackingLeaders, ["TOP1"]);
});

test("classifyBaseStructure, buildBaseQualityRows & buildVolRiseRows surface Base-on-Base & 52wH vol breakouts", () => {
  const bob = {
    ticker: "SPRING",
    close: 65,
    avg_dollar_vol_raw: 45e6,
    rs_rank: 93,
    above_52w_low: 42,
    sma200_pct: 18,
    return_3m: 26,
    off_52w_high: -3.5,
    base_weeks: 5,
    base_pos_pct: 82,
    pullback_vol_ratio: 0.65,
    rel_volume: 2.3,
    change_pct: 4.2,
    nh20: 1,
  };
  const b = classifyBaseStructure(bob);
  assert.equal(b.stage, "1B");
  assert.equal(b.baseOnBase, true);
  assert.equal(b.volDryUp, true);

  const bases = buildBaseQualityRows([bob], { baseOnBaseOnly: true });
  assert.deepEqual(bases.rows.map((r) => r.t), ["SPRING"]);

  const vol = buildVolRiseRows([bob], { newHighOnly: false });
  assert.equal(vol.rows.length, 1);
  assert.equal(vol.rows[0].volPctRise, 130);
});

test("evaluateOneilSellSignals triggers 8-Week Hold, Climax Top, Below 10w Vol, RS <70, and 2Q Decel", () => {
  const hold8wStock = {
    ticker: "ROCKET",
    rs_rank: 96,
    above_52w_low: 45,
    sma200_pct: 22,
    above_50ma: true,
    return_1m: 28,
    change_pct: 2.0,
  };
  const rHold = evaluateOneilSellSignals(hold8wStock);
  assert.equal(rHold.hold8w, true);
  assert.equal(rHold.severity, "hold");
  assert.ok(rHold.flags.some((f) => f.code === "8WK HOLD"));

  const climaxStock = {
    ticker: "PARAB",
    rs_rank: 99,
    above_52w_low: 260,
    sma200_pct: 85,
    return_1w: 28,
    change_pct: 7.5,
    rel_volume: 2.6,
    above_50ma: true,
  };
  const rClimax = evaluateOneilSellSignals(climaxStock);
  assert.equal(rClimax.severity, "danger");
  assert.ok(rClimax.flags.some((f) => f.code === "CLIMAX TOP"));

  const brokenStock = {
    ticker: "BROKE",
    rs_rank: 62,
    above_50ma: false,
    sma50_pct: -4.2,
    udv20: 0.65,
    quarters: [{ eps_yoy: 10 }, { eps_yoy: 35 }, { eps_yoy: 75 }],
  };
  const rBroken = evaluateOneilSellSignals(brokenStock);
  assert.equal(rBroken.severity, "danger");
  const codes = rBroken.flags.map((f) => f.code);
  assert.ok(codes.includes("BELOW 10W VOL"));
  assert.ok(codes.includes("2Q DECEL"));
  assert.ok(codes.some((c) => c.startsWith("RS ")));
});

test("full O'Neil suite smoke test against public/dashboard_data.json", () => {
  const p = path.resolve(process.cwd(), "public/dashboard_data.json");
  if (!fs.existsSync(p)) return;
  const dash = JSON.parse(fs.readFileSync(p, "utf8"));
  const stocks = Object.values(dash.stocks || {});
  const stockMap = Object.fromEntries(stocks.map((s) => [s.ticker, s]));

  const ix1 = getCachedOneilIndex(stockMap);
  const ix2 = getCachedOneilIndex(stockMap);
  assert.equal(ix1, ix2, "WeakMap cache should return identical index instance");

  const ca = buildCanslimRows(stocks, { index: ix1 });
  const ipo = buildNewIpoRows(stocks, { index: ix1 });
  const sd = buildSupplyDemandRows(stocks, { index: ix1 });
  const grp = buildGroupLeadersRows(stocks, { index: ix1 });
  const bases = buildBaseQualityRows(stocks, { index: ix1 });
  const vol = buildVolRiseRows(stocks, { index: ix1 });
  const gauge = computeMarketTopGauge(stocks);

  assert.ok(ca.rows.length > 20, `expected >20 C+A leaders, got ${ca.rows.length}`);
  assert.ok(ipo.rows.length > 10, `expected >10 New IPOs, got ${ipo.rows.length}`);
  assert.ok(sd.rows.length > 20, `expected >20 S·Supply setups, got ${sd.rows.length}`);
  assert.ok(grp.rows.length > 10, `expected >10 Top-3 group leaders, got ${grp.rows.length}`);
  assert.ok(bases.rows.length > 20, `expected >20 1B/2B bases, got ${bases.rows.length}`);
  assert.ok(vol.rows.length > 10, `expected >10 Vol % Rise setups, got ${vol.rows.length}`);
  assert.ok(gauge && ["HEALTHY", "CAUTION", "WARNING"].includes(gauge.status));

  const prof = extractOneilProfile(ca.rows[0].stock, ix1);
  assert.ok(prof && prof.epsRank != null && prof.stage);
});

test("scoreAPlusSetup incorporates Group Leadership, EPS Quality, Distribution penalty, and True-Leader caps", () => {
  const baseRow = {
    ticker: "LEAD",
    chg: 3.5,
    fromOpen: 2.2,
    zvr: 2.0,
    adr: 4.0,
    cr: 85,
    rs: 92,
    eps: 88,
    epsAccel: true,
    emaStack: true,
    isFresh: true,
    ppCount: 2,
    breakoutTypes: ["SB4%"],
    layerStatus: "lead",
    off52: -3.0,
    below50: false,
  };

  // True O'Neil group leader: Layer RS 95 (+4), Ind RS 92 (+3), #1 of 18 (+3) = +10; EPS 88▲ (+4)
  const trueLeader = scoreAPlusSetup(baseRow, {
    themeClusterCount: 4,
    layerRs: 95,
    indRs: 92,
    rankInGroup: 1,
    memberCount: 18,
    washOverWarning: false,
  });
  assert.equal(trueLeader.groupPts, 10);
  assert.equal(trueLeader.fundPts, 4);
  assert.equal(trueLeader.grade, "A+");
  assert.ok(trueLeader.breakdown && trueLeader.breakdown.score === trueLeader.score);

  // Lone wolf in dead group + bottom half + wash-over -> clamped to -6
  const loneWolf = scoreAPlusSetup(baseRow, {
    themeClusterCount: 1,
    layerRs: 25,
    indRs: 20,
    rankInGroup: 22,
    memberCount: 30,
    washOverWarning: true,
    twoQDecel: true,
  });
  assert.equal(loneWolf.groupPts, -6);
  assert.equal(loneWolf.fundPts, -3);
  assert.ok(trueLeader.score > loneWolf.score + 15);

  // Institutional distribution penalty (-4 on 13F <= -5% or UDV <= 0.72)
  const distAlpha = computePipelineAlpha({ inst_net_change_pct: -8.2 });
  assert.equal(distAlpha.instPts, -4);
  assert.equal(distAlpha.instDist, true);
  const udvDist = computePipelineAlpha({ udv20: 0.65 });
  assert.equal(udvDist.instPts, -4);

  // Below-50d, Deep >25% off 52wH, and RS < 65 laggards are capped at 64 (max B)
  const below50Bounce = scoreAPlusSetup({ ...baseRow, below50: true });
  assert.ok(below50Bounce.score <= 64 && below50Bounce.grade === "B");

  const deepOverhead = scoreAPlusSetup({ ...baseRow, off52: -35 });
  assert.ok(deepOverhead.score <= 64 && deepOverhead.grade === "B");

  const weakRs = scoreAPlusSetup({ ...baseRow, rs: 52 });
  assert.ok(weakRs.score <= 64 && weakRs.grade === "B");

  // resolveGroupScoreOpts resolves layerRs + industry stats cleanly
  const opts = resolveGroupScoreOpts("LEAD", {
    stockMap: { LEAD: { ticker: "LEAD", close: 50, industry: "Semis", rs_rank: 92 } },
    rsLayers: [{ name: "AI Semi", now: 94, holds: [{ t: "LEAD", s: 92 }] }],
  });
  assert.equal(opts.layerRs, 94);
});

test("scoreAPlusSetup applies anti-chase penalties for intraday >1.5x/2.25x ADR and 20d >2.5x/3.5x ADR extension", () => {
  const freshPivot = scoreAPlusSetup({
    ticker: "COIL",
    chg: 4.0, // 1.0x ADR — clean fresh breakout
    fromOpen: 3.2,
    zvr: 2.2,
    adr: 4.0,
    cr: 88,
    rs: 94,
    emaStack: true,
    isFresh: true,
    ext20Adr: 1.2,
    ppCount: 2,
    breakoutTypes: ["SB4%"],
    layerStatus: "lead",
  });
  assert.equal(freshPivot.breakdown.isExtended, false);
  assert.equal(freshPivot.breakdown.penalties.length, 0);

  const chasedIntraday = scoreAPlusSetup({
    ticker: "CHASE",
    chg: 10.0, // 2.5x ADR intraday -> -10 chase risk
    fromOpen: 8.5,
    zvr: 2.2,
    adr: 4.0,
    cr: 88,
    rs: 94,
    emaStack: true,
    isFresh: false,
    ext20Adr: 3.8, // >3.5x ADR above 20d -> -8 extended vs 20d
    ppCount: 2,
    breakoutTypes: ["SB4%"],
    layerStatus: "lead",
  });
  assert.equal(chasedIntraday.breakdown.isExtended, true);
  assert.ok(chasedIntraday.breakdown.penalties.some((p) => p.id === "intradayext" && p.delta === -10));
  assert.ok(chasedIntraday.breakdown.penalties.some((p) => p.id === "ext20" && p.delta === -8));
  assert.ok(freshPivot.score > chasedIntraday.score + 10, `fresh pivot (${freshPivot.score}) should decisively outrank chased extension (${chasedIntraday.score})`);
});
