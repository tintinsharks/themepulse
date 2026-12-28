import test from "node:test";
import assert from "node:assert/strict";
import { buildShortPutBoard, pickShortPutCandidate } from "../src/lead/shortPutMath.js";

test("pickShortPutCandidate picks exact ~0.20Δ strike in 25–30 DTE and computes ROC, annualized yield, cushion, support & ER safety", () => {
  const bundle = {
    source: "cboe",
    ticker: "CRWD",
    spot: 260,
    iv30: 0.42,
    shortPutChain: {
      date: "2027-01-22",
      dte: 26,
      puts: [
        { sym: "CRWD_220P", strike: 220, bid: 1.85, ask: 2.05, oi: 410, vol: 45, iv: 0.44, delta: -0.11 },
        { sym: "CRWD_230P", strike: 230, bid: 3.90, ask: 4.10, oi: 680, vol: 120, iv: 0.42, delta: -0.202 },
        { sym: "CRWD_240P", strike: 240, bid: 6.40, ask: 6.70, oi: 520, vol: 90, iv: 0.40, delta: -0.31 },
        { sym: "CRWD_270P", strike: 270, bid: 18.0, ask: 18.5, oi: 120, vol: 10, iv: 0.39, delta: -0.62 },
      ],
    },
  };

  const cand = pickShortPutCandidate(bundle, {
    targetDelta: 0.20,
    minDte: 25,
    maxDte: 30,
    sma50: 234,
    ema20: 248,
    earningsDays: 57,
  });

  assert.equal(cand.ticker, "CRWD");
  assert.equal(cand.strike, 230);
  assert.equal(cand.dte, 26);
  assert.equal(cand.inTargetDte, true);
  assert.equal(cand.delta, -0.202);
  assert.equal(cand.mid, 4.0);
  assert.equal(cand.collateral, 23000);
  assert.equal(cand.creditPerContract, 400);
  assert.equal(cand.rocPct, 1.74); // 4 / 230 * 100
  assert.ok(cand.annYieldPct > 24 && cand.annYieldPct < 25); // 1.74 * 365 / 26 = 24.4%
  assert.equal(cand.breakeven, 226);
  assert.equal(cand.below50d, true);
  assert.equal(cand.supportLabel, "Below 50d ✓");
  assert.equal(cand.erBeforeExpiry, false);
  assert.equal(cand.erBufferDays, 31);
  assert.equal(cand.liquid, true);
  assert.equal(cand.neighbors.lower.strike, 220);
  assert.equal(cand.neighbors.higher.strike, 240);
});

test("pickShortPutCandidate computes Black-Scholes delta fallback and flags ER-before-expiry traps", () => {
  const bundle = {
    source: "yahoo",
    ticker: "OKTA",
    spot: 230,
    selected: {
      date: "2027-01-29",
      dte: 30,
      puts: [
        // No delta provided -> must compute Black-Scholes put delta from IV
        { sym: "OKTA_190P", strike: 190, bid: 1.50, ask: 1.70, oi: 200, vol: 40, iv: 0.50 },
        { sym: "OKTA_205P", strike: 205, bid: 4.10, ask: 4.30, oi: 350, vol: 80, iv: 0.48 },
        { sym: "OKTA_220P", strike: 220, bid: 9.20, ask: 9.50, oi: 180, vol: 25, iv: 0.46 },
      ],
    },
  };

  const cand = pickShortPutCandidate(bundle, {
    targetDelta: 0.20,
    minDte: 25,
    maxDte: 30,
    earningsDays: 18, // ER before 30 DTE expiry!
  });

  assert.equal(cand.strike, 205);
  assert.ok(cand.delta < -0.15 && cand.delta > -0.26, `Expected BS delta near -0.20, got ${cand.delta}`);
  assert.equal(cand.erBeforeExpiry, true);
  assert.equal(cand.erBufferDays, -12);
});

test("buildShortPutBoard ranks ER-safe liquid high-yield puts above ER-trap puts", () => {
  const safeBundle = {
    source: "cboe",
    ticker: "SAFE",
    spot: 100,
    shortPutChain: {
      date: "2027-01-22",
      dte: 28,
      puts: [{ sym: "SAFE_88P", strike: 88, bid: 1.70, ask: 1.80, oi: 500, vol: 60, iv: 0.45, delta: -0.20 }],
    },
  };
  const trapBundle = {
    source: "cboe",
    ticker: "TRAP",
    spot: 100,
    shortPutChain: {
      date: "2027-01-22",
      dte: 28,
      puts: [{ sym: "TRAP_85P", strike: 85, bid: 3.10, ask: 3.30, oi: 900, vol: 120, iv: 0.72, delta: -0.20 }],
    },
  };

  const board = buildShortPutBoard([trapBundle, safeBundle], {
    stockMap: {
      SAFE: { ticker: "SAFE", earnings_days: 50, sma50_lvl: 90 },
      TRAP: { ticker: "TRAP", earnings_days: 12, sma50_lvl: 88 },
    },
  });

  assert.equal(board.rows.length, 2);
  assert.equal(board.rows[0].ticker, "SAFE");
  assert.equal(board.rows[1].ticker, "TRAP");
  assert.equal(board.counts.erSafe, 1);
  assert.equal(board.counts.below50d, 2);
  // Default $40K budget: $88P ($8,800 collateral) -> 4 puts ($35,200 used), $175 x 4 = $700 gain
  assert.equal(board.rows[0].contractsAtBudget, 4);
  assert.equal(board.rows[0].sellContracts, 4);
  assert.equal(board.rows[0].exceedsBudget, false);
  assert.equal(board.rows[0].capitalUsed, 35200);
  assert.equal(board.rows[0].totalCreditUsd, 700);
});

test("pickShortPutCandidate flags exceedsBudget when 1 contract collateral exceeds $40K budget", () => {
  const bundle = {
    source: "cboe",
    ticker: "CRWD",
    spot: 500,
    shortPutChain: {
      date: "2027-01-22",
      dte: 28,
      puts: [{ sym: "CRWD_450P", strike: 450, bid: 5.10, ask: 5.30, oi: 400, vol: 50, iv: 0.40, delta: -0.20 }],
    },
  };
  const cand = pickShortPutCandidate(bundle, { budgetUsd: 40000 });
  assert.equal(cand.contractsAtBudget, 0);
  assert.equal(cand.sellContracts, 1);
  assert.equal(cand.exceedsBudget, true);
  assert.equal(cand.capitalUsed, 45000);
  assert.equal(cand.totalCreditUsd, 520);
});
