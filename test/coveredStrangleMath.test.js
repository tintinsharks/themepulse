import test from "node:test";
import assert from "node:assert/strict";
import {
  SEEDED_ACTIVE_STRANGLES,
  buildStrangleScreenerBoard,
  buildStrangleStrikeLadders,
  computeActiveCampaignLivePnl,
  computeCampaignEjectEstimate,
  computeMaxLossEjectPlan,
  computeRiskBasedStrangleSize,
  evaluateCoveredStrangleCampaign,
  evaluateLayerAndPeerGuardrails,
  evaluateStrangleEligibility,
  extractTechnicalZones,
  listProtectionWings,
  listStrangleExpirations,
  pickDefaultStrangleExpiration,
} from "../src/lead/coveredStrangleMath.js";

function makeSyntheticBars(count = 120, startPx = 220, step = 0.35) {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const close = +(startPx + i * step + Math.sin(i / 5) * 4).toFixed(2);
    bars.push({
      date: `2026-08-${String((i % 28) + 1).padStart(2, "0")}`,
      open: +(close - 1.2).toFixed(2),
      high: +(close + 3.5).toFixed(2),
      low: +(close - 3.8).toFixed(2),
      close,
      volume: 2_500_000,
    });
  }
  return bars;
}

test("extractTechnicalZones computes real 10/20 EMA, 50 SMA, 60d support, 52w high, and ATR14", () => {
  const bars = makeSyntheticBars(120, 220, 0.35);
  const zones = extractTechnicalZones(bars, { ticker: "CRWD" }, 263.5);
  assert.equal(zones.spot, 263.5);
  assert.ok(zones.ema10 > zones.ema20 && zones.ema20 > zones.sma50, "Uptrend MAs should stack 10 > 20 > 50");
  assert.ok(zones.high52w >= zones.high60d && zones.high60d >= zones.high20d);
  assert.ok(zones.low60d <= zones.low20d);
  assert.ok(zones.atr14 > 5 && zones.atr14 < 12);
});

test("listStrangleExpirations and pickDefaultStrangleExpiration prefer ER-safe 21-45 DTE expirations", () => {
  const exps = [
    { unix: 1, date: "2027-01-08", dte: 10 },
    { unix: 2, date: "2027-01-22", dte: 24 },
    { unix: 3, date: "2027-02-19", dte: 52 },
  ];
  const annotated = listStrangleExpirations(exps, { erDays: 45 });
  assert.equal(annotated.length, 2); // 10d filtered out
  assert.equal(annotated[0].erBeforeExpiry, false);
  assert.equal(annotated[0].erBufferDays, 21);
  assert.equal(annotated[1].erBeforeExpiry, true); // 52d > 45d ER
  const best = pickDefaultStrangleExpiration(annotated);
  assert.equal(best.date, "2027-01-22");
});

test("buildStrangleStrikeLadders picks ~0.20Δ Below-50d Put and ~0.18Δ Call with expected move", () => {
  const chain = {
    date: "2027-01-22",
    dte: 24,
    puts: [
      { sym: "P225", strike: 225, bid: 1.8, ask: 2.2, oi: 200, vol: 30, iv: 0.54, delta: -0.12 },
      { sym: "P235", strike: 235, bid: 3.7, ask: 4.1, oi: 520, vol: 90, iv: 0.52, delta: -0.19 },
      { sym: "P245", strike: 245, bid: 6.4, ask: 6.9, oi: 300, vol: 50, iv: 0.50, delta: -0.29 },
    ],
    calls: [
      { sym: "C285", strike: 285, bid: 5.5, ask: 6.2, oi: 180, vol: 40, iv: 0.51, delta: 0.30 },
      { sym: "C295", strike: 295, bid: 3.5, ask: 4.1, oi: 240, vol: 60, iv: 0.51, delta: 0.21 },
      { sym: "C305", strike: 305, bid: 2.2, ask: 2.6, oi: 310, vol: 70, iv: 0.50, delta: 0.16 },
    ],
  };

  const ladders = buildStrangleStrikeLadders(chain, {
    spot: 263,
    techZones: { spot: 263, sma50: 239, ema20: 254, low60d: 226, high20d: 268, high52w: 300 },
  });

  assert.equal(ladders.defaultPut.strike, 235);
  assert.equal(ladders.defaultPut.below50d, true);
  assert.equal(ladders.defaultPut.techTag, "Below 50d ✓");
  // C305 is >= 52wH (300) and within 0.03Δ of 0.18Δ -> snapped cleanly above 52wH
  assert.equal(ladders.defaultCall.strike, 305);
  assert.equal(ladders.defaultCall.techTag, "≥ 52wH ✓");
  assert.ok(ladders.expectedMove > 25 && ladders.expectedMove < 45);
});

test("evaluateCoveredStrangleCampaign reproduces exact CRWD 150sh + 235P + 305C campaign math", () => {
  const res = evaluateCoveredStrangleCampaign({
    ticker: "CRWD",
    spot: 263,
    entryPx: 264.82,
    shares: 150,
    putContract: { strike: 235, mid: 3.89, absDelta: 0.19, iv: 0.52, liquid: true, below50d: true },
    callContract: { strike: 305, mid: 2.36, absDelta: 0.16, iv: 0.51, liquid: true },
    putQty: 1,
    callQty: 1,
    dte: 24,
    erDays: 55,
    maxCapUsd: 100000,
    techZones: { sma50: 239 },
  });

  assert.equal(res.stockCost, 39723);
  assert.equal(res.putCollateral, 23500);
  assert.equal(res.totalMaxCapital, 63223);
  assert.equal(res.withinCap, true);
  assert.equal(res.uncappedShares, 50);
  assert.equal(res.totalCredit, 625);
  assert.equal(res.netBasis, 260.65);
  assert.equal(res.upsideLockedPnl, 4643);
  assert.equal(res.assignedShares, 250);
  assert.equal(res.assignedAvgBasis, 250.39);
  assert.equal(res.probProfitZonePct, 65);
  assert.equal(res.putBtcTarget, 1.95);
  assert.equal(res.callBtcTarget, 1.18);
  assert.ok(res.eject50d.callPnl > 100, "Short call should produce a positive dip cushion at 50d SMA");
  assert.equal(res.payoffPoints.length, 57);
  assert.ok(res.checks.every((c) => c.status === "pass"), "All 6 guardrails should pass on CRWD");
});

test("independent Put Wing only, Call Wing only, and Full Iron Condor wings calculate exact collateral & payoff", () => {
  const chain = {
    dte: 24,
    puts: [
      { strike: 210, bid: 0.74, ask: 0.94, delta: -0.05, oi: 67, iv: 0.55 },
      { strike: 215, bid: 0.92, ask: 1.28, delta: -0.064, oi: 90, iv: 0.54 },
      { strike: 225, bid: 1.74, ask: 2.15, delta: -0.106, oi: 1400, iv: 0.53 },
      { strike: 235, bid: 3.25, ask: 3.85, delta: -0.168, oi: 520, iv: 0.52 },
    ],
    calls: [
      { strike: 305, bid: 2.46, ask: 3.2, delta: 0.169, oi: 207, iv: 0.51 },
      { strike: 320, bid: 0.93, ask: 1.63, delta: 0.095, oi: 48, iv: 0.50 },
      { strike: 330, bid: 0.76, ask: 1.44, delta: 0.064, oi: 551, iv: 0.50 },
    ],
  };

  const pWings = listProtectionWings(chain, { side: "put", shortStrike: 235, spot: 265 });
  const cWings = listProtectionWings(chain, { side: "call", shortStrike: 305, spot: 265 });
  assert.equal(pWings.defaultWing.strike, 215);
  assert.equal(cWings.defaultWing.strike, 330);

  // Put Wing ONLY: frees $21,500 collateral, keeps call untouched
  const putOnly = evaluateCoveredStrangleCampaign({
    ticker: "CRWD",
    spot: 265,
    entryPx: 264.82,
    shares: 150,
    putContract: { strike: 235, mid: 3.89, absDelta: 0.17, iv: 0.52, liquid: true, below50d: true },
    callContract: { strike: 305, mid: 2.36, absDelta: 0.17, iv: 0.51, liquid: true },
    putWingContract: pWings.defaultWing,
    callWingContract: null,
    putQty: 1,
    callQty: 1,
    dte: 24,
    erDays: 55,
  });
  assert.equal(putOnly.structureLabel, "Put-Protected Strangle");
  assert.equal(putOnly.putCollateral, 2000);
  assert.equal(putOnly.collateralFreed, 21500);
  assert.equal(putOnly.totalCredit, 515); // 625 - 110
  assert.equal(putOnly.hasPutWing, true);
  assert.equal(putOnly.hasCallWing, false);

  // Call Wing ONLY: re-opens upside > $330 while keeping cash-secured put
  const callOnly = evaluateCoveredStrangleCampaign({
    ticker: "CRWD",
    spot: 265,
    entryPx: 264.82,
    shares: 150,
    putContract: { strike: 235, mid: 3.89, absDelta: 0.17, iv: 0.52, liquid: true, below50d: true },
    callContract: { strike: 305, mid: 2.36, absDelta: 0.17, iv: 0.51, liquid: true },
    putWingContract: null,
    callWingContract: cWings.defaultWing,
    putQty: 1,
    callQty: 1,
    dte: 24,
    erDays: 55,
  });
  assert.equal(callOnly.structureLabel, "Call-Uncapped Strangle");
  assert.equal(callOnly.putCollateral, 23500);
  assert.equal(callOnly.totalCredit, 515);
  assert.equal(callOnly.hasPutWing, false);
  assert.equal(callOnly.hasCallWing, true);

  // Full Iron Condor (both wings)
  const both = evaluateCoveredStrangleCampaign({
    ticker: "CRWD",
    spot: 265,
    entryPx: 264.82,
    shares: 150,
    putContract: { strike: 235, mid: 3.89, absDelta: 0.17, iv: 0.52, liquid: true, below50d: true },
    callContract: { strike: 305, mid: 2.36, absDelta: 0.17, iv: 0.51, liquid: true },
    putWingContract: pWings.defaultWing,
    callWingContract: cWings.defaultWing,
    putQty: 1,
    callQty: 1,
    dte: 24,
    erDays: 55,
  });
  assert.equal(both.structureLabel, "Shares + Iron Condor");
  assert.equal(both.putCollateral, 2000);
  assert.equal(both.totalCredit, 405);
});

test("computeActiveCampaignLivePnl tracks live CRWD Put-Protected Strangle P&L & 50% GTC targets", () => {
  const crwdPos = SEEDED_ACTIVE_STRANGLES[0];
  const liveChain = {
    date: "2027-01-22",
    dte: 24,
    puts: [
      { strike: 215, bid: 0.90, ask: 1.00 }, // mid 0.95
      { strike: 235, bid: 2.20, ask: 2.40 }, // mid 2.30 -> spread mid 1.35 (<= 1.37 target!)
    ],
    calls: [
      { strike: 305, bid: 1.80, ask: 2.00 }, // mid 1.90
    ],
  };

  const live = computeActiveCampaignLivePnl(crwdPos, { spot: 268.82, chain: liveChain });
  assert.equal(live.totalCreditCollected, 510); // 273.68 + 236.34 = 510.02 -> rounded per-sh 2.74 + 2.36 = 510
  assert.equal(live.stockPnl, 600); // +$4 x 150
  assert.equal(live.livePutSpreadMid, 1.35);
  assert.equal(live.putTargetHit, true);
  assert.equal(live.liveCallSpreadMid, 1.90);
  assert.equal(live.callTargetHit, false);
  assert.equal(live.putCollateral, 2000);
  assert.equal(live.maxCapital, 41723);
  assert.ok(live.totalPnl > 750, `Expected strong positive live total P&L, got ${live.totalPnl}`);

  const eject = computeCampaignEjectEstimate(crwdPos, { ejectPx: 247, currentDte: 24 });
  assert.equal(eject.ejectPx, 247);
  assert.equal(eject.stopShares, 50);
  assert.equal(eject.remainingShares, 100);
  assert.equal(eject.stockPnl, -2467.5);
  assert.equal(eject.checkpoints.length, 3);
  assert.ok(eject.checkpoints[0].callPnl > 140, "Short call should cushion $247 eject");
  assert.ok(eject.checkpoints[0].totalNet > -2700 && eject.checkpoints[0].totalNet < -2200);
});

test("computeRiskBasedStrangleSize enforces $2K risk, 130-sh minimum, 70% runner rule & put-spread risk cap", () => {
  // Sweet spot ($264.82 CRWD): $2K @ -5% -> 150 sh, 1 lot, 50 uncapped
  const crwd = computeRiskBasedStrangleSize({ entryPx: 264.82, stopPct: 5.0, riskUsd: 2000, putSpreadWidth: 20 });
  assert.equal(crwd.eligible, true);
  assert.equal(crwd.shares, 150);
  assert.equal(crwd.lots, 1);
  assert.equal(crwd.uncappedShares, 50);

  // Lower-priced stock ($36.37 S): $2K @ -5% -> 1090 sh, put spread cap limits $5-wide lots to 5x ($2.5K max)
  const s = computeRiskBasedStrangleSize({ entryPx: 36.37, stopPct: 5.0, riskUsd: 2000, putSpreadWidth: 5 });
  assert.equal(s.eligible, true);
  assert.equal(s.shares, 1090);
  assert.equal(s.lots, 5);
  assert.equal(s.uncappedShares, 590);

  // Very high-priced stock ($650): ineligible for 130-sh Covered Strangle -> plain shares sized to $2K risk
  const pricey = computeRiskBasedStrangleSize({ entryPx: 650, stopPct: 5.0, riskUsd: 2000 });
  assert.equal(pricey.eligible, false);
  assert.equal(pricey.lots, 0);
  assert.equal(pricey.shares, 60);
});

test("computeMaxLossEjectPlan solves exact Full Eject price capping total net loss at -$2,000", () => {
  const plan = computeMaxLossEjectPlan({
    entryPx: 264.82,
    shares: 150,
    putContract: { strike: 235, mid: 3.89, iv: 0.56 },
    putWingContract: { strike: 215, mid: 1.16, iv: 0.58 },
    callContract: { strike: 305, mid: 2.36, iv: 0.54 },
    putQty: 1,
    callQty: 1,
    dte: 24,
    maxLossUsd: 2000,
  });
  assert.ok(plan);
  assert.equal(plan.maxLossUsd, 2000);
  assert.ok(plan.ejectPx > 248 && plan.ejectPx < 256, `Expected CRWD -$2K eject near $250-$254, got ${plan.ejectPx}`);
  assert.ok(Math.abs(plan.totalNet - -2000) <= 5, `Expected totalNet ≈ -$2000, got ${plan.totalNet}`);
  assert.ok(plan.callPnl > 0, "Short call should provide positive cushion on drop");
  assert.ok(plan.putPnl < 0, "Put spread should widen early on drop");
});

test("evaluateLayerAndPeerGuardrails flags same-layer correlation & peer bellwether ER before expiry", () => {
  const cyberLayer = {
    key: "Cyber::Platform + Endpoint",
    theme: "Cyber",
    name: "Platform + Endpoint",
    holds: [{ t: "CRWD" }, { t: "OKTA" }, { t: "FTNT" }, { t: "PANW" }],
  };
  const consumerLayer = {
    key: "Consumer::Home + Furnishings",
    theme: "Consumer",
    name: "Home + Furnishings",
    holds: [{ t: "SN" }],
  };
  const tickerLayer = {
    CRWD: cyberLayer,
    OKTA: cyberLayer,
    FTNT: cyberLayer,
    PANW: cyberLayer,
    SN: consumerLayer,
  };
  const stockMap = {
    CRWD: { ticker: "CRWD", market_cap_raw: 267e9, earnings_days: 54 },
    OKTA: { ticker: "OKTA", market_cap_raw: 38e9, earnings_days: 54 },
    FTNT: { ticker: "FTNT", market_cap_raw: 149e9, earnings_days: 27 },
    PANW: { ticker: "PANW", market_cap_raw: 410e9, earnings_days: 69 },
    SN: { ticker: "SN", market_cap_raw: 35e9, earnings_days: 33 },
  };

  // OKTA while holding CRWD on 35 DTE: BOTH same-layer correlated AND FTNT peer ER (27d <= 35d)!
  const okta35 = evaluateLayerAndPeerGuardrails({
    ticker: "OKTA",
    dte: 35,
    stockMap,
    tickerLayer,
    activeTickers: ["CRWD"],
  });
  assert.equal(okta35.isCorrelated, true);
  assert.equal(okta35.sameLayerConflicts[0].ticker, "CRWD");
  assert.equal(okta35.hasPeerErRisk, true);
  assert.equal(okta35.peerErBeforeExpiry[0].ticker, "FTNT");

  // CRWD on 24 DTE: not correlated with itself, and FTNT (27d > 24d) is safely after expiry!
  const crwd24 = evaluateLayerAndPeerGuardrails({
    ticker: "CRWD",
    dte: 24,
    stockMap,
    tickerLayer,
    activeTickers: ["CRWD"],
  });
  assert.equal(crwd24.isCorrelated, false);
  assert.equal(crwd24.hasPeerErRisk, false);
  assert.equal(crwd24.nextPeerEr.ticker, "FTNT");

  // SN while holding CRWD: completely uncorrelated!
  const sn24 = evaluateLayerAndPeerGuardrails({
    ticker: "SN",
    dte: 24,
    stockMap,
    tickerLayer,
    activeTickers: ["CRWD"],
  });
  assert.equal(sn24.isCorrelated, false);
});

test("buildStrangleScreenerBoard ranks clean uncorrelated Put-Protected Strangles ahead of ER-risk names", () => {
  const mkChain = (date, dte) => ({
    date,
    dte,
    puts: [
      { strike: 215, bid: 1.10, ask: 1.22, iv: 0.58, delta: -0.06, oi: 400 },
      { strike: 235, bid: 3.80, ask: 4.00, iv: 0.52, delta: -0.19, oi: 1200 },
    ],
    calls: [
      { strike: 305, bid: 2.30, ask: 2.42, iv: 0.51, delta: 0.17, oi: 900 },
    ],
  });
  const stockMap = {
    SN: { ticker: "SN", company: "SharkNinja", market_cap_raw: 35e9, earnings_days: 45, sma50_lvl: 240 },
    OKTA: { ticker: "OKTA", company: "Okta", market_cap_raw: 38e9, earnings_days: 15, sma50_lvl: 240 },
  };
  const board = buildStrangleScreenerBoard(
    [
      { ticker: "OKTA", spot: 264, iv30: 0.50, shortPutChain: mkChain("2027-01-22", 24) },
      { ticker: "SN", spot: 264, iv30: 0.50, shortPutChain: mkChain("2027-01-22", 24) },
    ],
    { stockMap, tickerLayer: {}, activeTickers: [], minDte: 25, maxDte: 30, budgetUsd: 40000 }
  );
  assert.equal(board.rows.length, 2);
  // SN (ER safe +21d) must outrank OKTA (ER in 15d before 24d exp)
  assert.equal(board.rows[0].ticker, "SN");
  assert.equal(board.rows[0].hasPutWing, true);
  assert.ok(board.rows[0].eject2k && board.rows[0].eject2k.ejectPx > 240);
  assert.equal(board.counts.erSafe, 1);
});

test("evaluateStrangleEligibility enforces all 6 2027 Put-Protected Strangle gates", () => {
  const base = {
    ticker: "PLTR",
    sector: "Technology",
    market_cap: "180B",
    market_cap_raw: 180e9,
    rs_rank: 96,
    adr20: 5.2,
    above_50ma: 1,
    close: 210,
    earnings_days: 38,
  };
  assert.equal(evaluateStrangleEligibility(base).eligible, true);

  // 1. Non-Strike Zone sector
  const badSec = evaluateStrangleEligibility({ ...base, sector: "Industrials" });
  assert.equal(badSec.eligible, false);
  assert.equal(badSec.shortReason, "Industrials");

  // 2. <$10B Cap, RS < 90, ADR < 3.5%, below 50d
  assert.equal(evaluateStrangleEligibility({ ...base, market_cap_raw: 7.6e9 }).shortReason, "<$10B Cap");
  assert.equal(evaluateStrangleEligibility({ ...base, rs_rank: 85 }).eligible, false);
  assert.equal(evaluateStrangleEligibility({ ...base, adr20: 2.8 }).eligible, false);
  assert.equal(evaluateStrangleEligibility({ ...base, above_50ma: 0, sma50_pct: -2 }).shortReason, "< 50d SMA");

  // 3. Price > $650 (breaks 130sh runner affordability within $100K cap)
  assert.equal(evaluateStrangleEligibility({ ...base, close: 720 }).eligible, false);

  // 4. ER < 25d without ER-safe preview
  assert.equal(evaluateStrangleEligibility({ ...base, earnings_days: 18 }).shortReason, "ER 18d");

  // 5. Thin live option chain (e.g. IOT)
  const thin = evaluateStrangleEligibility(base, {
    stranglePreview: { erBeforeExpiry: false, liquid: false, withinCap: true, uncappedShares: 50 },
  });
  assert.equal(thin.eligible, false);
  assert.equal(thin.shortReason, "Thin Opts");

  // 6. 10-day post-loss washout & 2-strike 0-win cooldown
  assert.equal(evaluateStrangleEligibility(base, { lastLossDaysAgo: 4 }).shortReason, "10d Cooldown (4d)");
  assert.equal(evaluateStrangleEligibility({ ...base, ticker: "LITE" }).shortReason, "2-Strike Cooldown");
});
