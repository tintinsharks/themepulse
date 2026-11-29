import test from "node:test";
import assert from "node:assert/strict";
import {
  RISK_FREE_RATE,
  normCdf,
  bsPrice,
  bsGreeks,
  hvFromAdr,
  computeYangZhangHv20,
  estimateSignedFlow,
  computeMultiExpiryGex,
  analyzeOptionChain,
  findSwingCallSetups,
  findDirectionalPlays,
  pickExpirationForHorizon,
  sizePlayForBudget,
  findBestForBudget,
  detectUnusualFlow,
  aggregateMultiTickerScan,
} from "../src/lead/optionsMath.js";

test("bsPrice satisfies put-call parity and bsGreeks have expected signs and bounds", () => {
  assert.ok(Math.abs(normCdf(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(normCdf(1.96) - 0.975002) < 1e-4);

  const S = 100, K = 100, T = 45 / 365, r = RISK_FREE_RATE, iv = 0.35;
  const c = bsPrice(S, K, T, r, iv, "call");
  const p = bsPrice(S, K, T, r, iv, "put");
  // Put-call parity: C - P = S - K * exp(-rT)
  assert.ok(Math.abs((c - p) - (S - K * Math.exp(-r * T))) < 1e-4);

  const cg = bsGreeks(S, K, T, r, iv, "call");
  const pg = bsGreeks(S, K, T, r, iv, "put");
  assert.ok(cg.delta > 0.5 && cg.delta < 0.6);
  assert.ok(pg.delta < -0.4 && pg.delta > -0.5);
  assert.ok(Math.abs((cg.delta - pg.delta) - 1) < 1e-2);
  assert.ok(cg.gamma > 0 && Math.abs(cg.gamma - pg.gamma) < 1e-5);
  assert.ok(cg.theta < 0 && pg.theta < 0);
  assert.ok(cg.vega > 0 && Math.abs(cg.vega - pg.vega) < 1e-3);
});

function buildSampleChain(spot = 100, dte = 38) {
  const strikes = [85, 90, 95, 100, 105, 110, 115];
  const T = dte / 365;
  const calls = strikes.map((k) => {
    const iv = k < spot ? 0.36 : k === spot ? 0.34 : 0.32;
    const theo = bsPrice(spot, k, T, RISK_FREE_RATE, iv, "call");
    const bid = Math.max(0.05, +(theo * 0.98).toFixed(2));
    const ask = +(theo * 1.02 + 0.02).toFixed(2);
    return {
      sym: `TEST261231C${String(k * 1000).padStart(8, "0")}`,
      strike: k,
      bid,
      ask,
      last: theo,
      vol: k === 105 ? 4200 : k === 100 ? 1500 : 300,
      oi: k === 110 ? 9000 : k === 105 ? 1000 : 1200,
      iv,
      itm: k < spot,
    };
  });
  const puts = strikes.map((k) => {
    const iv = k < spot ? 0.39 : k === spot ? 0.35 : 0.33;
    const theo = bsPrice(spot, k, T, RISK_FREE_RATE, iv, "put");
    const bid = Math.max(0.05, +(theo * 0.98).toFixed(2));
    const ask = +(theo * 1.02 + 0.02).toFixed(2);
    return {
      sym: `TEST261231P${String(k * 1000).padStart(8, "0")}`,
      strike: k,
      bid,
      ask,
      last: theo,
      vol: k === 95 ? 800 : 250,
      oi: k === 90 ? 8500 : 1100,
      iv,
      itm: k > spot,
    };
  });
  return { unix: 1798675200, date: "2026-12-31", dte, calls, puts };
}

test("analyzeOptionChain computes ATM IV, Expected Move, Max Pain, OI Walls, GEX, and 25D Skew", () => {
  const chain = buildSampleChain(100, 38);
  const res = analyzeOptionChain(chain, 100, { ticker: "TEST", adr20: 3.0, earningsDays: 14 });
  assert.ok(res);
  assert.equal(res.atmStrike, 100);
  assert.ok(res.atmIv > 0.33 && res.atmIv < 0.36);
  assert.ok(res.hv20 === hvFromAdr(3.0));
  assert.ok(res.ivHvRatio > 0);
  assert.ok(res.expectedMove && res.expectedMove.dollars > 5 && res.expectedMove.dollars < 12);
  assert.equal(res.callWall.strike, 110);
  assert.equal(res.putWall.strike, 90);
  assert.ok(res.maxPain && res.maxPain.strike >= 90 && res.maxPain.strike <= 110);
  assert.ok(res.ivSkew != null && res.ivSkew > 0, `expected positive put skew, got ${res.ivSkew}`);
  assert.equal(res.earningsBeforeExpiry, true);
  assert.equal(res.strikeProfile.length, 7);
});

test("findSwingCallSetups returns curated single calls and bull call spread with earnings flag", () => {
  const chain = buildSampleChain(100, 38);
  const res = analyzeOptionChain(chain, 100, { ticker: "TEST", adr20: 3.0, earningsDays: 14 });
  const setups = findSwingCallSetups(res, { earningsDays: 14 });
  assert.ok(setups.length >= 3);
  const styles = new Set(setups.map((s) => s.style));
  assert.ok(styles.has("Momentum Swing"));
  assert.ok(styles.has("Breakout Call"));
  assert.ok(styles.has("Bull Call Spread"));

  const spread = setups.find((s) => s.kind === "spread");
  assert.ok(spread.shortStrike > spread.strike);
  assert.ok(spread.rr > 0);
  assert.equal(spread.earningsBeforeExpiry, true);
});

test("detectUnusualFlow and aggregateMultiTickerScan surface high Vol/OI sweeps and swing rows", () => {
  const chain = buildSampleChain(100, 38);
  const res = analyzeOptionChain(chain, 100, { ticker: "TEST", adr20: 3.0 });
  const flow = detectUnusualFlow(res);
  assert.ok(flow.length >= 1);
  // 105C had vol=4200 vs oi=1000 => volOi=4.2 => CALL SWEEP
  assert.equal(flow[0].strike, 105);
  assert.equal(flow[0].type, "call");
  assert.equal(flow[0].tag, "CALL SWEEP");

  const agg = aggregateMultiTickerScan(
    [{ ticker: "TEST", spot: 100, changePct: 2.5, selected: chain, swingChain: null }],
    { TEST: { ticker: "TEST", rs_rank: 96, adr20: 3.0, earnings_days: 50 } }
  );
  assert.equal(agg.swingRows.length, 1);
  assert.equal(agg.swingRows[0].rs, 96);
  assert.ok(agg.flowRows.length >= 1);
  assert.equal(agg.tickerSummaries[0].sentiment, "BULLISH");
});

test("findDirectionalPlays recommends outright vs spread cleanly for both bullish and bearish outlooks", () => {
  const chain = buildSampleChain(100, 38);

  // Clean (no ER, cheap IV: adr20=3.5 -> hv20 ~ 0.41 vs atmIv ~ 0.34 -> ivHvRatio < 0.95)
  const cheapBull = analyzeOptionChain(chain, 100, { ticker: "TEST", adr20: 3.5, earningsDays: 60 });
  const bull = findDirectionalPlays(cheapBull, "bullish", { earningsDays: 60 });
  assert.equal(bull.outlook, "bullish");
  assert.equal(bull.bestId, "primary");
  assert.equal(bull.plays.length, 3);
  assert.equal(bull.plays[0].title, "Swing Call");
  assert.equal(bull.plays[0].recommended, true);

  // Bearish with earnings before expiry -> recommends Bear Put Spread
  const bearEr = analyzeOptionChain(chain, 100, { ticker: "TEST", adr20: 3.5, earningsDays: 10 });
  const bear = findDirectionalPlays(bearEr, "bearish", { earningsDays: 10 });
  assert.equal(bear.outlook, "bearish");
  assert.equal(bear.bestId, "spread");
  const spread = bear.plays.find((p) => p.id === "spread");
  assert.equal(spread.title, "Bear Put Spread");
  assert.equal(spread.recommended, true);
  assert.ok(spread.shortStrike < spread.strike);

  // Horizon picker selects short / monthly swing / leaps properly
  const exps = [
    { unix: 1, date: "2026-12-04", dte: 9 },
    { unix: 2, date: "2027-01-08", dte: 44 },
    { unix: 3, date: "2027-01-15", dte: 51 }, // 3rd Friday monthly OPEX
    { unix: 4, date: "2027-06-18", dte: 205 },
  ];
  assert.equal(pickExpirationForHorizon(exps, "short").unix, 1);
  assert.equal(pickExpirationForHorizon(exps, "swing").unix, 3);
  assert.equal(pickExpirationForHorizon(exps, "leaps").unix, 4);
});

test("sizePlayForBudget and findBestForBudget compute max contracts and pick optimal contract within budget", () => {
  const s = sizePlayForBudget({ kind: "single", maxRisk: 620, estGain1Em: 50 }, 2000);
  assert.equal(s.qty, 3);
  assert.equal(s.totalCost, 1860);
  assert.equal(s.leftover, 140);
  assert.equal(s.fits, true);
  assert.equal(s.estProfitDollars, 930);

  const over = sizePlayForBudget({ kind: "single", maxRisk: 2500, estGain1Em: 50 }, 1000);
  assert.equal(over.qty, 0);
  assert.equal(over.fits, false);

  const chain = buildSampleChain(100, 38);
  const res = analyzeOptionChain(chain, 100, { ticker: "TEST", adr20: 3.5, earningsDays: 60 });

  const bullPick = findBestForBudget(res, "bullish", 2000, { earningsDays: 60 });
  assert.ok(bullPick?.best);
  assert.equal(bullPick.best.kind, "single");
  assert.ok(bullPick.best.qty >= 1);
  assert.ok(bullPick.best.totalCost <= 2000);
  assert.equal(bullPick.best.totalCost + bullPick.best.leftover, 2000);
  assert.equal(bullPick.best.type, "call");

  // Even with earnings before expiry, best remains an uncapped outright put when one fits budget
  const bearPick = findBestForBudget(res, "bearish", 2000, { earningsDays: 10 });
  assert.ok(bearPick?.best);
  assert.equal(bearPick.best.kind, "single");
  assert.ok(bearPick.best.qty >= 1);
  assert.ok(bearPick.best.totalCost <= 2000);
  assert.equal(bearPick.best.type, "put");

  // Tiny budget that fits no contract reports minRequired cleanly
  const tiny = findBestForBudget(res, "bullish", 25, { earningsDays: 60 });
  assert.equal(tiny.best, null);
  assert.ok(tiny.minRequired > 25);
});

test("computeYangZhangHv20 handles insufficient bars, constant bars, realistic OHLC, and overnight gap sensitivity", () => {
  // Insufficient / invalid inputs -> null so callers fall back to ADR20 / 1.35
  assert.equal(computeYangZhangHv20(null), null);
  assert.equal(computeYangZhangHv20([]), null);
  const shortBars = Array.from({ length: 20 }, () => ({ open: 100, high: 102, low: 98, close: 101 }));
  assert.equal(computeYangZhangHv20(shortBars), null, "20 bars is insufficient for 20 overnight returns");
  assert.ok(computeYangZhangHv20(shortBars, { window: 19 }) != null, "20 bars suffices for window=19");

  // Constant bars -> exact 0% annualized HV
  const flatBars = Array.from({ length: 25 }, () => ({ open: 100, high: 100, low: 100, close: 100 }));
  assert.equal(computeYangZhangHv20(flatBars), 0);

  // Realistic daily OHLC (~2% intraday swing, mild overnight gaps) in both {open,high,low,close} and {o,h,l,c}
  const realisticLong = [];
  let prevClose = 100;
  for (let i = 0; i < 30; i++) {
    const gap = i % 2 === 0 ? 0.005 : -0.004;
    const body = i % 3 === 0 ? 0.012 : i % 3 === 1 ? -0.011 : 0.004;
    const open = +(prevClose * (1 + gap)).toFixed(4);
    const close = +(open * (1 + body)).toFixed(4);
    const high = +(Math.max(open, close) * 1.009).toFixed(4);
    const low = +(Math.min(open, close) * 0.991).toFixed(4);
    realisticLong.push({ open, high, low, close });
    prevClose = close;
  }
  const realisticShort = realisticLong.map((b) => ({ o: b.open, h: b.high, l: b.low, c: b.close }));
  const yzLong = computeYangZhangHv20(realisticLong);
  const yzShort = computeYangZhangHv20(realisticShort);
  assert.equal(yzLong, yzShort, "short {o,h,l,c} and long {open,high,low,close} shapes must match identically");
  assert.ok(yzLong > 15 && yzLong < 45, `expected realistic annualized HV% in 15..45%, got ${yzLong}`);

  // Gap-sensitive vs close-to-close:
  // Series A has alternating +/-3% overnight gaps that fade back to close=100 every day.
  // Close-to-close volatility is 0%, while Yang-Zhang captures both overnight gaps and intraday range.
  const gappyFlatClose = Array.from({ length: 25 }, (_, i) => {
    const open = i % 2 === 0 ? 103 : 97;
    const close = 100;
    return { open, high: Math.max(open, close) + 0.5, low: Math.min(open, close) - 0.5, close };
  });
  const yzGappy = computeYangZhangHv20(gappyFlatClose);
  assert.ok(yzGappy > 50, `expected high Yang-Zhang HV% on +/-3% gap reversals (close-to-close is 0%), got ${yzGappy}`);

  // Compare same close-to-close path with vs without overnight gaps: Yang-Zhang strictly higher when gappy
  const noGapSameClose = Array.from({ length: 25 }, (_, i) => {
    const prev = i === 0 ? 100 : (i % 2 === 1 ? 101 : 100);
    const close = i % 2 === 0 ? 101 : 100;
    const open = prev;
    return { open, high: Math.max(open, close) + 0.2, low: Math.min(open, close) - 0.2, close };
  });
  const bigGapSameClose = noGapSameClose.map((b, i) => {
    const open = i % 2 === 0 ? b.open * 1.035 : b.open * 0.965;
    return { open, high: Math.max(open, b.close) + 0.2, low: Math.min(open, b.close) - 0.2, close: b.close };
  });
  assert.ok(
    computeYangZhangHv20(bigGapSameClose) > computeYangZhangHv20(noGapSameClose) * 2,
    "Yang-Zhang HV20 must reflect overnight gap risk invisible to close-to-close paths"
  );

  // analyzeOptionChain uses Yang-Zhang when valid ohlcBars supplied, and falls back to hvFromAdr when insufficient
  const chain = buildSampleChain(100, 38);
  const withYz = analyzeOptionChain(chain, 100, { ticker: "TEST", adr20: 3.0, ohlcBars: realisticLong });
  assert.equal(withYz.hv20, Math.round((yzLong / 100) * 1000) / 1000);
  const fallbackAdr = analyzeOptionChain(chain, 100, { ticker: "TEST", adr20: 3.0, ohlcBars: shortBars });
  assert.equal(fallbackAdr.hv20, hvFromAdr(3.0));
});

test("estimateSignedFlow classifies BUY_ASK, SELL_BID, MID, and UNKNOWN using bid/ask spread", () => {
  // Trade at ask -> BUY_ASK, positive signedVol
  const atAsk = estimateSignedFlow({ type: "call", bid: 2.0, ask: 2.2, last: 2.2, vol: 500, oi: 200 });
  assert.equal(atAsk.direction, "BUY_ASK");
  assert.equal(atAsk.signedVol, 500);
  assert.equal(atAsk.volOiRatio, 2.5);
  assert.equal(atAsk.netSentiment, "BULLISH");

  // Trade above ask (sweep) with volume/openInterest aliases
  const aboveAskPut = estimateSignedFlow({ type: "put", bid: 1.5, ask: 1.7, last: 1.75, volume: 300, openInterest: 150 });
  assert.equal(aboveAskPut.direction, "BUY_ASK");
  assert.equal(aboveAskPut.signedVol, 300);
  assert.equal(aboveAskPut.volOiRatio, 2);
  assert.equal(aboveAskPut.netSentiment, "BEARISH");

  // Trade at bid -> SELL_BID, negative signedVol
  const atBid = estimateSignedFlow({ type: "call", bid: 2.0, ask: 2.2, last: 2.0, vol: 400, oi: 800 });
  assert.equal(atBid.direction, "SELL_BID");
  assert.equal(atBid.signedVol, -400);
  assert.equal(atBid.volOiRatio, 0.5);
  assert.equal(atBid.netSentiment, "BEARISH");

  // Trade at mid -> MID, signedVol = 0
  const atMid = estimateSignedFlow({ type: "call", bid: 2.0, ask: 2.2, last: 2.1, vol: 600, oi: 300 });
  assert.equal(atMid.direction, "MID");
  assert.equal(atMid.signedVol, 0);
  assert.equal(atMid.volOiRatio, 2);
  assert.equal(atMid.netSentiment, "NEUTRAL");

  // Mark fallback when last is absent
  const markFallback = estimateSignedFlow({ type: "put", bid: 3.0, ask: 3.4, mark: 3.05, vol: 250, oi: 500 });
  assert.equal(markFallback.direction, "SELL_BID");
  assert.equal(markFallback.signedVol, -250);
  assert.equal(markFallback.netSentiment, "BULLISH");

  // Missing quotes / null contract -> UNKNOWN, signedVol = 0
  const unknown = estimateSignedFlow({ bid: 0, ask: 0, last: 1.5, vol: 100, oi: 100 });
  assert.equal(unknown.direction, "UNKNOWN");
  assert.equal(unknown.signedVol, 0);
  assert.equal(estimateSignedFlow(null).direction, "UNKNOWN");
  assert.equal(estimateSignedFlow(null).signedVol, 0);
});

test("computeMultiExpiryGex aggregates dealer gamma across near + next expiries and flat contract lists", () => {
  assert.equal(computeMultiExpiryGex(null, 100), null);
  assert.equal(computeMultiExpiryGex([], 0), null);

  const nearChain = { ...buildSampleChain(100, 14), date: "2026-12-18" };
  const nextChain = { ...buildSampleChain(100, 42), date: "2027-01-15" };

  const nearOnly = computeMultiExpiryGex([nearChain], 100);
  const nextOnly = computeMultiExpiryGex([nextChain], 100);
  const combined = computeMultiExpiryGex([nearChain, nextChain], 100);

  assert.ok(nearOnly && nextOnly && combined);
  assert.equal(combined.expiryCount, 2);
  assert.equal(combined.expiries[0].expDate, "2026-12-18");
  assert.equal(combined.expiries[1].expDate, "2027-01-15");

  // Combined net/call/put GEX equals sum of individual expiries (within rounding tolerance of ±1)
  assert.ok(Math.abs(combined.netGex - (nearOnly.netGex + nextOnly.netGex)) <= 1);
  assert.ok(Math.abs(combined.callGex - (nearOnly.callGex + nextOnly.callGex)) <= 1);
  assert.ok(Math.abs(combined.putGex - (nearOnly.putGex + nextOnly.putGex)) <= 1);

  // Single-chain GEX matches analyzeOptionChain netGex convention
  const singleAnalysis = analyzeOptionChain(nearChain, 100, { ticker: "TEST" });
  assert.ok(Math.abs(nearOnly.netGex - singleAnalysis.netGex) <= 5);

  // Shared strikes aggregate OI across both expiries
  const strike110 = combined.byStrike.find((r) => r.strike === 110);
  assert.equal(strike110.callOi, 18000);

  // Flat multi-expiry contract array with explicit gamma + gamma flip detection
  const flatContracts = [
    // Below spot: heavy puts -> negative GEX
    { strike: 95, type: "put", oi: 5000, gamma: 0.04, expDate: "2026-12-18", dte: 14 },
    { strike: 95, type: "put", oi: 3000, gamma: 0.025, expDate: "2027-01-15", dte: 42 },
    // Above spot: heavy calls -> positive GEX
    { strike: 105, type: "call", oi: 6000, gamma: 0.04, expDate: "2026-12-18", dte: 14 },
    { strike: 105, type: "call", oi: 4000, gamma: 0.025, expDate: "2027-01-15", dte: 42 },
  ];
  const flatRes = computeMultiExpiryGex(flatContracts, 100);
  assert.equal(flatRes.expiryCount, 2);
  assert.ok(flatRes.callGex > 0);
  assert.ok(flatRes.putGex < 0);
  assert.ok(flatRes.netGex > 0);
  assert.equal(flatRes.regime, "POSITIVE_GAMMA");
  assert.ok(flatRes.gammaFlip > 95 && flatRes.gammaFlip < 105, `expected gammaFlip between 95 and 105, got ${flatRes.gammaFlip}`);
});
