import test from "node:test";
import assert from "node:assert/strict";
import {
  POST_EXIT_AUDIT_CACHE_KEY,
  STOP_WIDTH_THRESHOLDS,
  analyzeSinglePostExit,
  aggregatePostExitAudit,
  runStopWidthSensitivity,
} from "./postExitAuditMath.js";
import { getBaselineCampaigns } from "./expectancyMath.js";

/** Build synthetic trading-day bars starting from an ISO date (Mon-Fri). */
function buildBars(startIso, specs) {
  const out = [];
  const d = new Date(`${startIso}T00:00:00Z`);
  for (const spec of specs) {
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
      d.setUTCDate(d.getUTCDate() + 1);
    }
    const iso = d.toISOString().slice(0, 10);
    const close = spec.close ?? spec.c ?? 100;
    const open = spec.open ?? spec.o ?? close;
    const high = spec.high ?? spec.h ?? Math.max(open, close);
    const low = spec.low ?? spec.l ?? Math.min(open, close);
    out.push({ date: iso, open, high, low, close });
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function flatBars(count, price, highDelta = 0, lowDelta = 0) {
  return Array.from({ length: count }, () => ({
    open: price,
    high: price + highDelta,
    low: price - lowDelta,
    close: price,
  }));
}

test("exports expected cache key and default stop-width thresholds", () => {
  assert.equal(POST_EXIT_AUDIT_CACHE_KEY, "tp-post-exit-audit-v1");
  assert.deepEqual(STOP_WIDTH_THRESHOLDS, [3, 4, 5, 6, 7]);
});

test("analyzeSinglePostExit classifies Winner verdicts: early (15d & 30d), optimal (drop & stalled), and solid", () => {
  // 1) Winner Sold Early via +15d >= 15%
  // Hold: 3 bars (entry 100, dips to 97 -> -3% MAE, highs to 112 -> +12% MFE, exits at 110)
  // Exit day has an extreme spike high=150 that must NOT leak into post-exit windows.
  const early15Bars = buildBars("2026-03-02", [
    { open: 100, high: 104, low: 97, close: 103 },   // entryDate 2026-03-02
    { open: 103, high: 112, low: 102, close: 111 },  // hold day 2
    { open: 111, high: 150, low: 109, close: 110 },  // exitDate 2026-03-04 (high=150 excluded from post-exit)
    ...flatBars(5, 115, 2, 1),                       // +1..+5d: high 117 (+6.36%), low 114 (+3.64%)
    ...flatBars(10, 126.5, 5.5, 1.5),                // +6..+15d: high 132 (+20%), close 126.5 (+15%)
    ...flatBars(15, 130, 5, 2),                      // +16..+30d: high 135 (+22.73%)
  ]);
  const early15 = analyzeSinglePostExit(
    {
      id: "w-early-15",
      t: "NVDA",
      m: "Mar",
      type: "L",
      entryDate: early15Bars[0].date,
      exitDate: early15Bars[2].date,
      avgEntryPrice: 100,
      avgExitPrice: 110,
      cost: 50000,
      proc: 55000,
    },
    early15Bars
  );
  assert.equal(early15.verdict, "early");
  assert.equal(early15.verdictLabel, "Sold Early");
  assert.ok(Math.abs(early15.maePct - (-3)) < 1e-6);
  assert.ok(Math.abs(early15.mfePct - 50) < 1e-6); // high=150 on exit bar counts during hold
  assert.ok(Math.abs(early15.maxHighPct5 - ((117 - 110) / 110) * 100) < 1e-6);
  assert.ok(Math.abs(early15.maxHighPct15 - 20) < 1e-6);
  assert.ok(Math.abs(early15.closePct15 - 15) < 1e-6);
  assert.ok(Math.abs(early15.maxHighPct30 - ((135 - 110) / 110) * 100) < 1e-6);
  assert.equal(early15.postBarsCount, 30);

  // 2) Winner Sold Early via +30d >= 25% even when +15d < 15%
  const early30Bars = buildBars("2026-03-02", [
    { open: 100, high: 112, low: 99, close: 110 }, // entry + exit same day
    ...flatBars(15, 118, 2, 1),                    // +1..+15d max high 120 (+9.09% < 15%)
    ...flatBars(15, 136, 4, 1),                    // +16..+30d max high 140 (+27.27% >= 25%)
  ]);
  const early30 = analyzeSinglePostExit(
    {
      t: "SNDK#1",
      type: "L",
      entryDate: early30Bars[0].date,
      exitDate: early30Bars[0].date,
      avgEntryPrice: 100,
      avgExitPrice: 110,
      cost: 40000,
      proc: 44000,
    },
    early30Bars
  );
  assert.equal(early30.verdict, "early");
  assert.equal(early30.verdictLabel, "Sold Early");
  assert.ok(early30.maxHighPct15 < 15);
  assert.ok(early30.maxHighPct30 >= 25);

  // 3) Winner Optimal Exit via post-exit drop minLowPct15 <= -5%
  const optDropBars = buildBars("2026-03-02", [
    { open: 100, high: 110, low: 98, close: 109 },
    { open: 109, high: 112, low: 108, close: 110 },
    ...flatBars(15, 104, 15, 10), // high=119 (+8.18%), low=94 (-14.55% <= -5%)
  ]);
  const optDrop = analyzeSinglePostExit(
    {
      t: "MRVL",
      type: "L",
      entryDate: optDropBars[0].date,
      exitDate: optDropBars[1].date,
      avgEntryPrice: 100,
      avgExitPrice: 110,
      cost: 50000,
      proc: 55000,
    },
    optDropBars
  );
  assert.equal(optDrop.verdict, "optimal");
  assert.equal(optDrop.verdictLabel, "Optimal Exit");
  assert.ok(optDrop.minLowPct15 <= -5);

  // 4) Winner Optimal Exit via stalled follow-through (maxHighPct15 < 8%)
  const optStallBars = buildBars("2026-03-02", [
    { open: 100, high: 111, low: 99, close: 110 },
    ...flatBars(15, 112, 3, 2), // high=115 (+4.55% < 8%), low=110 (0%)
  ]);
  const optStall = analyzeSinglePostExit(
    {
      t: "PANW",
      type: "L",
      entryDate: optStallBars[0].date,
      exitDate: optStallBars[0].date,
      avgEntryPrice: 100,
      avgExitPrice: 110,
      cost: 50000,
      proc: 55000,
    },
    optStallBars
  );
  assert.equal(optStall.verdict, "optimal");
  assert.equal(optStall.verdictLabel, "Optimal Exit");

  // 5) Winner Solid Exit (8% <= maxHighPct15 < 15%, maxHighPct30 < 25%, minLowPct15 > -5%)
  const solidBars = buildBars("2026-03-02", [
    { open: 100, high: 111, low: 99, close: 110 },
    ...flatBars(15, 118, 3, 2), // high=121 (+10%), low=116 (+5.45%)
    ...flatBars(15, 120, 4, 2), // high=124 (+12.73% < 25%)
  ]);
  const solid = analyzeSinglePostExit(
    {
      t: "CRWD",
      type: "L",
      entryDate: solidBars[0].date,
      exitDate: solidBars[0].date,
      avgEntryPrice: 100,
      avgExitPrice: 110,
      cost: 50000,
      proc: 55000,
    },
    solidBars
  );
  assert.equal(solid.verdict, "solid");
  assert.equal(solid.verdictLabel, "Solid Exit");
});

test("analyzeSinglePostExit classifies Loser verdicts: vindicated (drop & no-reclaim), shaken, and chop", () => {
  // 1) Vindicated via further drop <= -3% below exitPrice
  const vindDropBars = buildBars("2026-04-01", [
    { open: 100, high: 101, low: 94, close: 95 }, // entry=100, exit=95 (-5%)
    ...flatBars(15, 88, 2, 4),                    // low=84 (-11.58% below exit 95)
  ]);
  const vindDrop = analyzeSinglePostExit(
    {
      t: "AXTI#1",
      type: "L",
      entryDate: vindDropBars[0].date,
      exitDate: vindDropBars[0].date,
      avgEntryPrice: 100,
      avgExitPrice: 95,
      cost: 40000,
      proc: 38000,
    },
    vindDropBars
  );
  assert.equal(vindDrop.verdict, "vindicated");
  assert.equal(vindDrop.verdictLabel, "Vindicated Cut");
  assert.ok(vindDrop.minLowPct15 <= -3);

  // 2) Vindicated via never closing +8% above avgEntryPrice (even without -3% further drop)
  const vindStagnantBars = buildBars("2026-04-01", [
    { open: 100, high: 101, low: 95, close: 96 }, // entry=100, exit=96
    ...flatBars(15, 102, 2, 2),                   // low=100 (> exit), maxClose=102 (+2% < +8%), maxHigh=104 (< +10%)
  ]);
  const vindStagnant = analyzeSinglePostExit(
    {
      t: "LITE#1",
      type: "L",
      entryDate: vindStagnantBars[0].date,
      exitDate: vindStagnantBars[0].date,
      avgEntryPrice: 100,
      avgExitPrice: 96,
      cost: 40000,
      proc: 38400,
    },
    vindStagnantBars
  );
  assert.equal(vindStagnant.verdict, "vindicated");
  assert.equal(vindStagnant.verdictLabel, "Vindicated Cut");

  // 3) Shaken Out via surging >= +10% above avgEntryPrice within 15 trading days
  // Even if day +1 briefly dipped below exit before reversing sharply!
  const shakenBars = buildBars("2026-04-01", [
    { open: 100, high: 101, low: 94.5, close: 95 },
    { open: 95, high: 97, low: 91.5, close: 96 }, // brief -3.68% undercut below 95
    ...flatBars(14, 111, 4, 2),                   // rockets to high=115 (+15% above entry 100)
  ]);
  const shaken = analyzeSinglePostExit(
    {
      t: "MU#1",
      type: "L",
      entryDate: shakenBars[0].date,
      exitDate: shakenBars[0].date,
      avgEntryPrice: 100,
      avgExitPrice: 95,
      cost: 50000,
      proc: 47500,
    },
    shakenBars
  );
  assert.equal(shaken.verdict, "shaken");
  assert.equal(shaken.verdictLabel, "Shaken Out");
  assert.ok(shaken.maxHighVsEntry15 >= 10);

  // 4) Sideways / Chop: never dropped <= -3% below exit, closed >= +8% above entry,
  //    but stayed < +10% high above entry
  const chopBars = buildBars("2026-04-01", [
    { open: 100, high: 101, low: 95, close: 96 },
    ...flatBars(15, 108.5, 1, 2), // low=106.5 (> exit), close=108.5 (+8.5% >= +8%), high=109.5 (+9.5% < +10%)
  ]);
  const chop = analyzeSinglePostExit(
    {
      t: "CRSR#1",
      type: "L",
      entryDate: chopBars[0].date,
      exitDate: chopBars[0].date,
      avgEntryPrice: 100,
      avgExitPrice: 96,
      cost: 30000,
      proc: 28800,
    },
    chopBars
  );
  assert.equal(chop.verdict, "chop");
  assert.equal(chop.verdictLabel, "Sideways / Chop");
});

test("analyzeSinglePostExit handles missing, partial, unsorted, and zero post-exit bars gracefully", () => {
  const camp = {
    t: "TEST",
    type: "L",
    entryDate: "2026-05-04",
    exitDate: "2026-05-06",
    avgEntryPrice: 100,
    avgExitPrice: 105,
    cost: 20000,
    proc: 21000,
  };

  assert.equal(analyzeSinglePostExit(null, []), null);
  assert.equal(analyzeSinglePostExit(camp, []), null);
  assert.equal(analyzeSinglePostExit(camp, null), null);
  assert.equal(analyzeSinglePostExit({ t: "NO_EXIT", cost: 1000, proc: 1100 }, buildBars("2026-05-04", flatBars(5, 100))), null);

  // Partial post-exit bars (only 4 trading days after exitDate)
  const partialBars = buildBars("2026-05-04", [
    { open: 100, high: 103, low: 98, close: 102 },  // 2026-05-04 entry
    { open: 102, high: 106, low: 101, close: 105 }, // 2026-05-05
    { open: 105, high: 106, low: 104, close: 105 }, // 2026-05-06 exit
    { open: 106, high: 110, low: 105, close: 109 }, // +1
    { open: 109, high: 115, low: 108, close: 114 }, // +2
    { open: 114, high: 122, low: 112, close: 120 }, // +3 (+16.19% above 105)
    { open: 120, high: 121, low: 117, close: 119 }, // +4
  ]);
  // Reverse bars to confirm normalization sorts oldest -> newest
  const reversed = [...partialBars].reverse();
  const partial = analyzeSinglePostExit(camp, reversed);
  assert.equal(partial.postBarsCount, 4);
  assert.ok(Math.abs(partial.maxHighPct5 - ((122 - 105) / 105) * 100) < 1e-6);
  assert.equal(partial.maxHighPct15, partial.maxHighPct5);
  assert.equal(partial.maxHighPct30, partial.maxHighPct5);
  assert.ok(Math.abs(partial.closePct15 - ((119 - 105) / 105) * 100) < 1e-6);
  assert.equal(partial.verdict, "early");

  // Zero post-exit bars (exited on the final bar available)
  const zeroPostBars = partialBars.slice(0, 3);
  const pending = analyzeSinglePostExit(camp, zeroPostBars);
  assert.equal(pending.postBarsCount, 0);
  assert.equal(pending.maxHighPct5, null);
  assert.equal(pending.maxHighPct15, null);
  assert.equal(pending.minLowPct15, null);
  assert.equal(pending.closePct15, null);
  assert.ok(Math.abs(pending.maePct - (-2)) < 1e-6);
  assert.equal(pending.verdict, "pending");

  // Baseline raw campaign auto-hydrates via hydrateBaselineFill
  const baseline = getBaselineCampaigns();
  const csiq = baseline.find((c) => c.t === "CSIQ"); // entry 2026-01-02, exit 2026-01-05
  assert.ok(csiq);
  const csiqBars = buildBars("2026-01-02", [
    { open: 25.7, high: 26.0, low: 24.8, close: 25.2 }, // 2026-01-02 (Fri)
    { open: 24.5, high: 24.6, low: 23.5, close: 23.71 }, // 2026-01-05 (Mon)
    ...flatBars(15, 21.0, 0.5, 1.0),                     // drops further
  ]);
  const csiqAudit = analyzeSinglePostExit(csiq, csiqBars);
  assert.ok(csiqAudit);
  assert.equal(csiqAudit.entryDate, "2026-01-02");
  assert.equal(csiqAudit.exitDate, "2026-01-05");
  assert.equal(csiqAudit.verdict, "vindicated");
});

test("aggregatePostExitAudit aggregates Equity Longs only, resolves ticker aliases, and summarizes winners/losers", () => {
  const winEarlyBars = buildBars("2026-03-02", [
    { open: 100, high: 112, low: 98, close: 110 },
    ...flatBars(15, 128, 4, 1), // +20% above 110
  ]);
  const winOptBars = buildBars("2026-03-02", [
    { open: 100, high: 110, low: 99, close: 110 },
    ...flatBars(15, 100, 2, 4), // high=102 (-7.27%), low=96 (-12.73% drop avoided)
  ]);
  const loseVindBars = buildBars("2026-03-02", [
    { open: 100, high: 101, low: 95, close: 95 },
    ...flatBars(15, 84, 2, 4), // low=80 (-15.79% further drop)
  ]);
  const loseShakenBars = buildBars("2026-03-02", [
    { open: 100, high: 101, low: 95, close: 95 },
    ...flatBars(15, 114, 4, 1), // high=118 (+18% above entry 100)
  ]);

  const campaigns = [
    { id: "1", t: "NVDA", type: "L", entryDate: "2026-03-02", exitDate: "2026-03-02", avgEntryPrice: 100, avgExitPrice: 110, cost: 50000, proc: 55000 },
    { id: "2", t: "PANW", type: "L", entryDate: "2026-03-02", exitDate: "2026-03-02", avgEntryPrice: 100, avgExitPrice: 110, cost: 50000, proc: 55000 },
    // Aliased ticker TRADR2X#1 resolves via chartTickerOf -> "SNDK"
    { id: "3", t: "TRADR2X#1", type: "L", entryDate: "2026-03-02", exitDate: "2026-03-02", avgEntryPrice: 100, avgExitPrice: 95, cost: 40000, proc: 38000 },
    { id: "4", t: "MU#2", type: "L", entryDate: "2026-03-02", exitDate: "2026-03-02", avgEntryPrice: 100, avgExitPrice: 95, cost: 40000, proc: 38000 },
    // Missing OHLC bars -> counts in totalEligible but not auditedCount
    { id: "5", t: "NOOHLC", type: "L", entryDate: "2026-03-02", exitDate: "2026-03-02", avgEntryPrice: 50, avgExitPrice: 48, cost: 20000, proc: 19200 },
    // Short & Option -> excluded from Equity Long eligible count
    { id: "6", t: "CRCL", type: "S", entryDate: "2026-03-02", exitDate: "2026-03-02", avgEntryPrice: 50, avgExitPrice: 45, cost: 20000, proc: 22000 },
    { id: "7", t: "QQQ_PUT2", type: "O", entryDate: "2026-03-02", exitDate: "2026-03-02", avgEntryPrice: 5, avgExitPrice: 10, cost: 5000, proc: 10000 },
  ];

  const ohlcByTicker = {
    NVDA: winEarlyBars,
    PANW: winOptBars,
    SNDK: loseVindBars,
    MU: loseShakenBars,
    CRCL: winEarlyBars,
    QQQ: winEarlyBars,
  };

  const agg = aggregatePostExitAudit(campaigns, ohlcByTicker);
  assert.equal(agg.totalEligible, 5);
  assert.equal(agg.auditedCount, 4);
  assert.equal(agg.rows.length, 4);

  // Winners summary
  assert.equal(agg.winnersSummary.n, 2);
  assert.equal(agg.winnersSummary.earlyCount, 1);
  assert.equal(agg.winnersSummary.optimalCount, 1);
  assert.equal(agg.winnersSummary.solidCount, 0);
  // NVDA leftOnTable=20%, PANW leftOnTable=0% (maxHighPct15=-7.27% clamped to 0) -> avg = 10%
  assert.ok(Math.abs(agg.winnersSummary.avgLeftOnTable15Pct - 10) < 1e-6);
  // NVDA dropAvoided=0%, PANW dropAvoided=-12.7273% -> avg = -6.3636%
  assert.ok(Math.abs(agg.winnersSummary.avgDropAvoided15Pct - (-((110 - 96) / 110) * 100 / 2)) < 1e-6);
  assert.equal(agg.winnersSummary.topLeftOnTable.length, 1);
  assert.equal(agg.winnersSummary.topLeftOnTable[0].t, "NVDA");

  // Losers summary
  assert.equal(agg.losersSummary.n, 2);
  assert.equal(agg.losersSummary.vindicatedCount, 1);
  assert.equal(agg.losersSummary.shakenCount, 1);
  assert.equal(agg.losersSummary.chopCount, 0);
  assert.equal(agg.losersSummary.vindicationRatePct, 50);
  assert.equal(agg.losersSummary.topVindicated.length, 1);
  assert.equal(agg.losersSummary.topVindicated[0].t, "TRADR2X#1");
  assert.equal(agg.losersSummary.topShakenOut.length, 1);
  assert.equal(agg.losersSummary.topShakenOut[0].t, "MU#2");
});

test("runStopWidthSensitivity computes exact savings, winner shakeouts, and optimal stop sweet spot", () => {
  // Trade A (Big Winner): cost $100K, proc $125K (+$25K), during-hold MAE = -4.5%
  //   -> Shaken out at 3% and 4%, SURVIVES at 5%, 6%, 7%!
  const barsA = buildBars("2026-05-04", [
    { open: 100, high: 102, low: 95.5, close: 99 },  // MAE = -4.5%
    { open: 99, high: 126, low: 99, close: 125 },    // exits at 125
    ...flatBars(5, 125),
  ]);
  // Trade B (Clean Winner): cost $50K, proc $60K (+$10K), during-hold MAE = -1.5%
  //   -> Survives ALL thresholds (3%..7%)
  const barsB = buildBars("2026-05-04", [
    { open: 100, high: 105, low: 98.5, close: 104 }, // MAE = -1.5%
    { open: 104, high: 121, low: 103, close: 120 },
    ...flatBars(5, 120),
  ]);
  // Trade C (Deep Loser): cost $100K, proc $91K (-$9K / -9%)
  //   -> Capped at every threshold 3%..7%
  const barsC = buildBars("2026-05-04", [
    { open: 100, high: 100.5, low: 90, close: 91 },
    ...flatBars(5, 88),
  ]);
  // Trade D (Moderate Loser): cost $50K, proc $47K (-$3K / -6%)
  //   -> Capped at 3%, 4%, 5%; untouched at 6% and 7%
  const barsD = buildBars("2026-05-04", [
    { open: 100, high: 100, low: 93.5, close: 94 },
    ...flatBars(5, 92),
  ]);

  const campaigns = [
    { id: "A", t: "SNDK#1", type: "L", entryDate: "2026-05-04", exitDate: "2026-05-05", avgEntryPrice: 100, avgExitPrice: 125, cost: 100000, proc: 125000 },
    { id: "B", t: "MRVL#2", type: "L", entryDate: "2026-05-04", exitDate: "2026-05-05", avgEntryPrice: 100, avgExitPrice: 120, cost: 50000, proc: 60000 },
    { id: "C", t: "NOW#1", type: "L", entryDate: "2026-05-04", exitDate: "2026-05-04", avgEntryPrice: 100, avgExitPrice: 91, cost: 100000, proc: 91000 },
    { id: "D", t: "HIMS#1", type: "L", entryDate: "2026-05-04", exitDate: "2026-05-04", avgEntryPrice: 100, avgExitPrice: 94, cost: 50000, proc: 47000 },
    // Option excluded from Equity Long sensitivity
    { id: "E", t: "QQQ_PUT1", type: "O", entryDate: "2026-05-04", exitDate: "2026-05-04", avgEntryPrice: 5, avgExitPrice: 1, cost: 5000, proc: 1000 },
  ];
  const ohlc = { SNDK: barsA, MRVL: barsB, NOW: barsC, HIMS: barsD, QQQ: barsC };

  // Actual Equity Long Net = +25,000 + 10,000 - 9,000 - 3,000 = +23,000
  const results = runStopWidthSensitivity(campaigns, ohlc);
  assert.equal(results.length, 5);
  assert.deepEqual(results.map((r) => r.stopPct), [3, 4, 5, 6, 7]);

  // Verify mathematical invariants at every threshold
  for (const row of results) {
    assert.equal(row.actualNet, 23000);
    assert.ok(Math.abs(row.simNet - (row.actualNet + row.netDelta)) < 1e-6);
    assert.ok(Math.abs(row.netDelta - (row.losersSavedDollars - row.winnersLostDollars)) < 1e-6);
  }

  // At 3%:
  // - Losers saved: C (-9k -> -3k = +6k) + D (-3k -> -1.5k = +1.5k) = +7,500 (2 capped)
  // - Winner A shaken out: +25k replaced with -3k => winnersLostDollars = 28,000 (1 shaken)
  // - netDelta = 7,500 - 28,000 = -20,500
  const r3 = results[0];
  assert.equal(r3.losersCappedCount, 2);
  assert.equal(r3.losersSavedDollars, 7500);
  assert.equal(r3.winnersShakenCount, 1);
  assert.equal(r3.winnersLostDollars, 28000);
  assert.equal(r3.netDelta, -20500);
  assert.deepEqual(r3.shookOutTickers, ["SNDK#1"]);

  // At 4%:
  // - Losers saved: C (+5k) + D (+1k) = +6,000
  // - Winner A still shaken out (-4.5% <= -4%): +25k -> -4k => lost 29,000
  const r4 = results[1];
  assert.equal(r4.winnersShakenCount, 1);
  assert.equal(r4.winnersLostDollars, 29000);
  assert.equal(r4.losersSavedDollars, 6000);
  assert.equal(r4.netDelta, -23000);

  // At 5% (SWEET SPOT!):
  // - Winner A survives (-4.5% > -5%) -> 0 shaken!
  // - Losers saved: C (-9k -> -5k = +4k) + D (-3k -> -2.5k = +500) = +4,500
  // - simNet = 27,500, netDelta = +4,500
  const r5 = results[2];
  assert.equal(r5.winnersShakenCount, 0);
  assert.equal(r5.winnersLostDollars, 0);
  assert.equal(r5.losersCappedCount, 2);
  assert.equal(r5.losersSavedDollars, 4500);
  assert.equal(r5.netDelta, 4500);
  assert.equal(r5.simNet, 27500);
  assert.deepEqual(r5.shookOutTickers, []);

  // At 6%: only C capped (-9k -> -6k = +3k); D is exactly -6% so not worse than -6%
  const r6 = results[3];
  assert.equal(r6.losersCappedCount, 1);
  assert.equal(r6.losersSavedDollars, 3000);
  assert.equal(r6.winnersShakenCount, 0);
  assert.equal(r6.netDelta, 3000);

  // At 7%: only C capped (-9k -> -7k = +2k)
  const r7 = results[4];
  assert.equal(r7.losersCappedCount, 1);
  assert.equal(r7.losersSavedDollars, 2000);
  assert.equal(r7.netDelta, 2000);

  // Confirm 5% is the mathematical peak
  const best = [...results].sort((a, b) => b.netDelta - a.netDelta)[0];
  assert.equal(best.stopPct, 5);
});
