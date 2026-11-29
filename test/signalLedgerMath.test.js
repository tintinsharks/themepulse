import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  LEDGER_VERSION,
  SIGNAL_TYPES,
  REGIMES,
  createEmptyLedger,
  appendDailySignals,
  stampDailyCloses,
  evaluateForwardReturns,
  summarizeAttribution,
  summarizeApexEvidence,
  deriveRegime,
  normalizeSignalType,
  normalizeRegime,
} from "../src/lead/signalLedgerMath.js";

function makeTradingDates(count, startYear = 2026, startMonth = 9, startDay = 1) {
  const dates = [];
  const d = new Date(Date.UTC(startYear, startMonth - 1, startDay));
  while (dates.length < count) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      dates.push(d.toISOString().slice(0, 10));
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return dates;
}

test("appendDailySignals appends all 9 signal types, dedupes (date, ticker, signalType), and retains >16 days of history", () => {
  const dates = makeTradingDates(25);
  let ledger = createEmptyLedger();
  assert.equal(ledger.version, LEDGER_VERSION);

  // Day 0: append all 9 signal types (plus alias variations)
  const day0Signals = [
    { ticker: "nvda", signalType: "ZANGER", entryPx: 140.5, aPlusScore: 88, rs: 97, zvr: 2.6, cr: 86, theme: "AI Infra" },
    { ticker: "NVDA", signalType: "SB4", entryPx: 140.5, rs: 97, zvr: 2.6, cr: 86, theme: "AI Infra" },
    { ticker: "CLS", signalType: "SB$", entryPx: 85.2, rs: 95, zvr: 1.9, cr: 82, theme: "AI Infra" },
    { ticker: "VRT", signalType: "QMAG", entryPx: 112.0, rs: 94, zvr: 1.4, cr: 74, theme: "Power" },
    { ticker: "PLTR", signalType: "NextLeader", entryPx: 62.5, rs: 99, zvr: 1.8, cr: 90, theme: "Software" },
    { ticker: "CRWD", signalType: "blue_dot", entryPx: 340.0, rs: 93, zvr: 1.2, cr: 78, theme: "Cyber" },
    { ticker: "APP", signalType: "EP", entryPx: 290.0, rs: 99, zvr: 4.2, cr: 88, theme: "Adtech" },
    { ticker: "SHOP", signalType: "BGU", entryPx: 110.0, rs: 92, zvr: 2.3, cr: 72, theme: "Ecommerce" },
    { ticker: "RDDT", signalType: "DE READY", entryPx: 125.0, rs: 98, zvr: 1.6, cr: 81, theme: "Social" },
  ];

  const snapBefore = JSON.stringify(ledger);
  ledger = appendDailySignals(ledger, {
    date: dates[0],
    regime: "YES",
    spyClose: 600,
    signals: day0Signals,
  });
  // Original empty ledger must remain unmutated
  assert.equal(snapBefore, JSON.stringify(createEmptyLedger()));
  assert.equal(ledger.entries.length, 9);

  // Verify every canonical signal type is represented
  const presentTypes = new Set(ledger.entries.map((e) => e.signalType));
  for (const st of SIGNAL_TYPES) {
    assert.ok(presentTypes.has(st), `missing canonical signalType ${st}`);
  }

  // Verify exact record schema on NVDA ZANGER
  const nvdaZanger = ledger.entries.find((e) => e.ticker === "NVDA" && e.signalType === "ZANGER");
  assert.deepEqual(nvdaZanger, {
    date: dates[0],
    ticker: "NVDA",
    signalType: "ZANGER",
    entryPx: 140.5,
    spyEntryPx: 600,
    aPlusScore: 88,
    rs: 97,
    zvr: 2.6,
    cr: 86,
    theme: "AI Infra",
    regime: "YES",
    fwd: { d1: null, d5: null, d10: null, d20: null },
    mfe: null,
    mae: null,
    spyExcess5d: null,
  });

  // Re-append duplicate (same date, ticker, signalType) with different price + extra metadata on CLS
  ledger = appendDailySignals(ledger, {
    date: dates[0],
    regime: "YES",
    spyClose: 600,
    signals: [
      { ticker: "NVDA", signalType: "ZANGER", entryPx: 999.99, aPlusScore: 50 },
      { ticker: "CLS", signalType: "SB$", entryPx: 99.0, aPlusScore: 84 },
    ],
  });
  assert.equal(ledger.entries.length, 9);
  const nvdaAfter = ledger.entries.find((e) => e.ticker === "NVDA" && e.signalType === "ZANGER");
  assert.equal(nvdaAfter.entryPx, 140.5); // preserves original entryPx
  assert.equal(nvdaAfter.aPlusScore, 88); // preserves original score
  const clsAfter = ledger.entries.find((e) => e.ticker === "CLS" && e.signalType === "SB$");
  assert.equal(clsAfter.entryPx, 85.2);   // preserves original entryPx
  assert.equal(clsAfter.aPlusScore, 84);  // backfills previously null metadata

  // Append 24 additional trading days (total 25 > 16 carousel cap) — never deletes history
  for (let i = 1; i < dates.length; i++) {
    ledger = appendDailySignals(ledger, {
      date: dates[i],
      regime: i % 3 === 0 ? "NO" : i % 2 === 0 ? "CAUTION" : "YES",
      spyClose: 600 + i,
      signals: [{ ticker: `TK${i}`, signalType: "ZANGER", entryPx: 50 + i, rs: 90 }],
    });
  }
  assert.equal(ledger.entries.length, 9 + 24);
  assert.equal(ledger.tradingDates.length, 25);
  assert.ok(ledger.entries.some((e) => e.date === dates[0] && e.ticker === "NVDA"));
  assert.ok(ledger.entries.some((e) => e.date === dates[24] && e.ticker === "TK24"));
});

test("stampDailyCloses tracks T+1/5/10/20 returns, running MFE/MAE, SPY-excess alpha, and stops after T+20", () => {
  const dates = makeTradingDates(23);
  let ledger = appendDailySignals(null, {
    date: dates[0],
    regime: "YES",
    spyClose: 500,
    signals: [
      { ticker: "AAA", signalType: "ZANGER", entryPx: 100, rs: 96 },
      { ticker: "BBB", signalType: "EP", entryPx: 100, rs: 94 },
    ],
  });

  // Simulate 22 subsequent trading sessions
  for (let offset = 1; offset <= 22; offset++) {
    const dt = dates[offset];
    // AAA: dips to 95 on T+2, spikes to 120 on T+7, finishes T+1=102, T+5=108, T+10=112, T+20=115, T+22=150 (ignored!)
    let aaaClose = 105;
    let aaaHigh = 106;
    let aaaLow = 103;
    if (offset === 1) { aaaClose = 102; aaaHigh = 103; aaaLow = 101; }
    else if (offset === 2) { aaaClose = 97; aaaHigh = 101; aaaLow = 95; }
    else if (offset === 5) { aaaClose = 108; aaaHigh = 109; aaaLow = 106; }
    else if (offset === 7) { aaaClose = 118; aaaHigh = 120; aaaLow = 114; }
    else if (offset === 10) { aaaClose = 112; aaaHigh = 113; aaaLow = 110; }
    else if (offset === 20) { aaaClose = 115; aaaHigh = 116; aaaLow = 113; }
    else if (offset > 20) { aaaClose = 150; aaaHigh = 160; aaaLow = 80; } // beyond T+20 window

    // BBB: steady loser — T+1=98, T+5=92, T+10=90, T+20=88
    let bbbClose = 95;
    if (offset === 1) bbbClose = 98;
    else if (offset === 5) bbbClose = 92;
    else if (offset === 10) bbbClose = 90;
    else if (offset === 20) bbbClose = 88;
    else if (offset > 20) bbbClose = 200; // ignored beyond T+20

    // SPY moves +2% by T+5 (500 -> 510)
    const spyClose = offset === 5 ? 510 : 500 + offset;
    ledger = stampDailyCloses(
      ledger,
      {
        AAA: { close: aaaClose, high: aaaHigh, low: aaaLow },
        BBB: bbbClose,
      },
      spyClose,
      dt
    );
  }

  // Re-running T+5 idempotently does not corrupt tradingDates or T+20
  const beforeRerun = ledger.tradingDates.length;
  ledger = stampDailyCloses(ledger, { AAA: { close: 108, high: 109, low: 106 } }, 510, dates[5]);
  assert.equal(ledger.tradingDates.length, beforeRerun);

  const aaa = ledger.entries.find((e) => e.ticker === "AAA");
  assert.deepEqual(aaa.fwd, { d1: 2, d5: 8, d10: 12, d20: 15 });
  assert.equal(aaa.mfe, 20);  // T+7 high 120 (+20%), NOT T+22 high 160
  assert.equal(aaa.mae, -5);  // T+2 low 95 (-5%), NOT T+22 low 80
  assert.equal(aaa.spyExcess5d, 6); // +8% - +2% = +6%

  const bbb = ledger.entries.find((e) => e.ticker === "BBB");
  assert.deepEqual(bbb.fwd, { d1: -2, d5: -8, d10: -10, d20: -12 });
  assert.equal(bbb.mfe, 0);   // never positive
  assert.equal(bbb.mae, -12); // worst adverse excursion -12%
  assert.equal(bbb.spyExcess5d, -10); // -8% - +2% = -10%
});

test("evaluateForwardReturns evaluates batch OHLC and date-map histories with SPY backfill", () => {
  const dates = makeTradingDates(22);
  const ledger = appendDailySignals(null, {
    date: dates[0],
    regime: "CAUTION",
    spyClose: null, // omitted initially — should backfill from SPY history
    signals: [{ ticker: "MSFT", signalType: "BlueDot", entryPx: 400 }],
  });

  const msftBars = dates.map((d, i) => ({
    date: d,
    close: i === 0 ? 400 : i === 1 ? 404 : i === 5 ? 420 : i === 10 ? 428 : i === 20 ? 440 : 410,
    high: i === 8 ? 448 : 440,
    low: i === 3 ? 388 : 400,
  }));
  const spyMap = Object.fromEntries(dates.map((d, i) => [d, i === 5 ? 515 : 500]));

  const evaluated = evaluateForwardReturns(ledger, { MSFT: msftBars, SPY: spyMap }, dates);
  const row = evaluated.entries[0];
  assert.equal(row.spyEntryPx, 500);
  assert.deepEqual(row.fwd, { d1: 1, d5: 5, d10: 7, d20: 10 });
  assert.equal(row.mfe, 12);  // (448-400)/400 = +12%
  assert.equal(row.mae, -3);  // (388-400)/400 = -3%
  assert.equal(row.spyExcess5d, 2); // +5% - +3% (500->515) = +2%
});

test("summarizeAttribution computes per-signalType and per-regime (YES/CAUTION/NO) edge, expectancy, and minSample gating", () => {
  const dates = makeTradingDates(22);
  let ledger = createEmptyLedger();

  // Regime YES: 2 strong ZANGER winners, 1 small loser
  ledger = appendDailySignals(ledger, {
    date: dates[0],
    regime: "YES",
    spyClose: 500,
    signals: [
      { ticker: "W1", signalType: "ZANGER", entryPx: 100 },
      { ticker: "W2", signalType: "ZANGER", entryPx: 100 },
      { ticker: "L1", signalType: "ZANGER", entryPx: 100 },
      { ticker: "E1", signalType: "EP", entryPx: 100 },
    ],
  });

  // Regime CAUTION: 1 mixed SB4%
  ledger = appendDailySignals(ledger, {
    date: dates[0],
    regime: "CAUTION",
    spyClose: 500,
    signals: [{ ticker: "C1", signalType: "SB4%", entryPx: 100 }],
  });

  // Regime NO: 2 ZANGER losers
  ledger = appendDailySignals(ledger, {
    date: dates[0],
    regime: "NO",
    spyClose: 500,
    signals: [
      { ticker: "N1", signalType: "ZANGER", entryPx: 100 },
      { ticker: "N2", signalType: "ZANGER", entryPx: 100 },
    ],
  });

  // Stamp T+5 and T+20 prices via evaluateForwardReturns
  const mkHist = (d5Px, d20Px, hiPx, loPx) => ({
    [dates[1]]: 100,
    [dates[5]]: d5Px,
    [dates[10]]: d5Px,
    [dates[20]]: d20Px,
    [dates[3]]: { close: loPx, high: hiPx, low: loPx },
  });

  const hist = {
    SPY: { [dates[0]]: 500, [dates[5]]: 505 }, // SPY +1% at T+5
    W1: mkHist(110, 125, 115, 99), // +10% 5d, +25% 20d, SPY excess +9%
    W2: mkHist(106, 115, 112, 98), // +6% 5d, +15% 20d, SPY excess +5%
    L1: mkHist(96, 92, 101, 95),   // -4% 5d, -8% 20d, SPY excess -5%
    E1: mkHist(112, 130, 120, 99), // +12% 5d, +30% 20d, SPY excess +11%
    C1: mkHist(102, 104, 105, 97), // +2% 5d, +4% 20d, SPY excess +1%
    N1: mkHist(94, 88, 100, 92),   // -6% 5d, -12% 20d, SPY excess -7%
    N2: mkHist(98, 95, 101, 96),   // -2% 5d, -5% 20d, SPY excess -3%
  };

  ledger = evaluateForwardReturns(ledger, hist, dates);
  const summary = summarizeAttribution(ledger, { minSample: 1 });

  assert.equal(summary.totalEntries, 7);
  assert.deepEqual(REGIMES, ["YES", "CAUTION", "NO"]);

  // Per-regime YES: W1(+10), W2(+6), L1(-4), E1(+12) -> 3/4 wins = 75%, median 5d = (6+10)/2 = 8%
  assert.equal(summary.byRegime.YES.count, 4);
  assert.equal(summary.byRegime.YES.winRate5d, 75);
  assert.equal(summary.byRegime.YES.medianRet5d, 8);
  assert.equal(summary.byRegime.YES.medianSpyExcess5d, 7); // median of [-5, 5, 9, 11] = 7
  assert.equal(summary.byRegime.YES.expectancy5d, 6);      // (10 + 6 - 4 + 12) / 4 = 6

  // Per-regime NO: N1(-6), N2(-2) -> 0% hit rate, median -4%, expectancy -4%
  assert.equal(summary.byRegime.NO.count, 2);
  assert.equal(summary.byRegime.NO.winRate5d, 0);
  assert.equal(summary.byRegime.NO.medianRet5d, -4);
  assert.equal(summary.byRegime.NO.expectancy5d, -4);

  // Per-regime CAUTION: C1(+2) -> 100% hit rate, median +2%
  assert.equal(summary.byRegime.CAUTION.count, 1);
  assert.equal(summary.byRegime.CAUTION.winRate5d, 100);
  assert.equal(summary.byRegime.CAUTION.medianRet5d, 2);

  // Regime × Signal matrix: ZANGER in YES vs ZANGER in NO
  assert.equal(summary.byRegimeAndSignal.YES.ZANGER.winRate5d, 66.67);
  assert.equal(summary.byRegimeAndSignal.YES.ZANGER.medianRet5d, 6);
  assert.equal(summary.byRegimeAndSignal.NO.ZANGER.winRate5d, 0);
  assert.equal(summary.byRegimeAndSignal.NO.ZANGER.medianRet5d, -4);

  // Per-signal EP beats overall baseline
  assert.equal(summary.bySignal.EP.medianRet5d, 12);
  assert.equal(summary.bySignal.EP.medianRet20d, 30);
  assert.ok(summary.bySignal.EP.edge5d > 0);

  // minSample gating hides metrics when sample < minSample
  const gated = summarizeAttribution(ledger, { minSample: 3 });
  assert.equal(gated.bySignal.EP.medianRet5d, null);
  assert.equal(gated.bySignal.EP.winRate5d, null);
  assert.equal(gated.bySignal.EP.meetsMinSample, false);
  assert.equal(gated.bySignal.ZANGER.meetsMinSample, true);
  assert.equal(gated.bySignal.ZANGER.n5, 5);
});

test("summarizeApexEvidence handles null/empty gracefully and parses real apex_evidence.json & apex_campaigns.json", () => {
  const empty = summarizeApexEvidence(null, null);
  assert.equal(empty.totalTracked, 0);
  assert.equal(empty.hitRate, null);
  assert.equal(empty.medianRet, null);
  assert.deepEqual(empty.campaigns, []);

  // Smoke test on real committed files
  const evPath = path.join(process.cwd(), "public", "data", "apex_evidence.json");
  const campPath = path.join(process.cwd(), "public", "data", "apex_campaigns.json");
  const apexEvidence = JSON.parse(fs.readFileSync(evPath, "utf8"));
  const apexCampaigns = JSON.parse(fs.readFileSync(campPath, "utf8"));

  const res = summarizeApexEvidence(apexEvidence, apexCampaigns);
  assert.equal(res.updated, apexEvidence.updated);
  assert.equal(res.openCount, apexEvidence.open.length);
  assert.equal(res.totalTracked, apexEvidence.open.length + (apexEvidence.closed?.detail?.length || 0));
  assert.ok(res.totalTracked > 0, "expected live tracked Apex campaigns");
  assert.equal(typeof res.hitRate, "number");
  assert.ok(res.hitRate >= 0 && res.hitRate <= 100);
  assert.equal(typeof res.medianRet, "number");
  assert.equal(typeof res.avgPeakRet, "number");
  assert.ok(res.best && res.worst);
  assert.ok(res.best.ret >= res.worst.ret);
  assert.equal(res.cohorts.fromOnDeck.n + res.cohorts.cold.n, res.totalTracked);
  assert.ok(res.byLayer.length > 0);

  // Verify campaign join enriched layer, entryPx, peakPx, and peakRet
  const tgtx = res.campaigns.find((c) => c.ticker === "TGTX");
  assert.ok(tgtx, "expected TGTX in real apex_evidence.json");
  assert.equal(tgtx.layer, apexCampaigns.TGTX.layer);
  assert.equal(tgtx.entryPx, apexCampaigns.TGTX.px);
  assert.equal(tgtx.peakPx, apexCampaigns.TGTX.peak);
  assert.ok(tgtx.peakRet > 0);
});

test("normalizeSignalType, normalizeRegime, and deriveRegime work on aliases and real breadth.json", () => {
  assert.equal(normalizeSignalType("sb4"), "SB4%");
  assert.equal(normalizeSignalType("nextlead"), "NextLead");
  assert.equal(normalizeSignalType("DE READY"), "DE_READY");
  assert.equal(normalizeRegime("GREEN"), "YES");
  assert.equal(normalizeRegime("neutral"), "CAUTION");
  assert.equal(normalizeRegime("CORRECTION"), "NO");

  const breadthPath = path.join(process.cwd(), "public", "data", "breadth.json");
  const zangerPath = path.join(process.cwd(), "public", "data", "briefs", "zanger-latest.json");
  const breadth = JSON.parse(fs.readFileSync(breadthPath, "utf8"));
  const zanger = JSON.parse(fs.readFileSync(zangerPath, "utf8"));

  const reg = deriveRegime({ zangerMarket: zanger.market, breadth });
  assert.ok(REGIMES.includes(reg), `expected YES/CAUTION/NO regime, got ${reg}`);
});
