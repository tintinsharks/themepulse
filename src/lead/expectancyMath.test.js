import test from "node:test";
import assert from "node:assert/strict";
import {
  getBaselineCampaigns,
  simulateCampaigns,
  computeExpectancyStats,
  computeMonthlyBreakdown,
  computeDistributionBuckets,
  computeDiagnostics,
  parseFidelityActivityCsv,
  rootTickerOf,
  computeMaxDrawdown,
  buildBenchmarkSeries,
  DEFAULT_STARTING_CAPITAL,
  evaluateSectorStrikeZone,
  evaluateTickerHistory,
  computeSectorScorecard,
  PERSONAL_RISK_RULES,
  isLeveragedOrInverseEtf,
  daysSinceLastLoss,
  evaluateQuickRiskGuardrails,
} from "./expectancyMath.js";
import { scoreWinnerDna, computeFillForensics } from "./winnerDnaMath.js";
import { evalScanHits } from "./scannerMath.js";

test("baseline 2026 Jan–Dec 18 expectancy matches verified Z30-271367 audit", () => {
  const base = getBaselineCampaigns();
  assert.equal(base.length, 253);

  const rows = simulateCampaigns(base);
  const stats = computeExpectancyStats(rows, false);

  assert.equal(stats.n, 253);
  assert.equal(stats.wins, 89);
  assert.equal(stats.losses, 164);
  assert.ok(Math.abs(stats.net - 68391.91) < 0.05, `Expected ~68391.91, got ${stats.net}`);
  assert.ok(Math.abs(stats.winRate - 35.18) < 0.1);
  assert.ok(Math.abs(stats.payoff - 2.45) < 0.02);
  assert.ok(Math.abs(stats.expectancy - 270.32) < 0.1);
});

test("December-only slice shows sharp Avg Loss compression (-$606)", () => {
  const base = getBaselineCampaigns();
  const decRows = simulateCampaigns(base, { vehicle: "Dec" });
  const decStats = computeExpectancyStats(decRows, false);

  assert.equal(decStats.n, 17);
  assert.equal(decStats.wins, 6);
  assert.equal(decStats.losses, 11);
  assert.ok(Math.abs(decStats.net - 2442.70) < 0.05);
  assert.ok(Math.abs(decStats.avgLoss - 606.26) < 0.1);
});

test("What-If Hard $2,000 loss cap & 2-Strike Cooldown lift expectancy", () => {
  const base = getBaselineCampaigns();
  const capped = simulateCampaigns(base, { dolCap: 2000 });
  const actStats = computeExpectancyStats(capped, false);
  const simStats = computeExpectancyStats(capped, true);

  assert.ok(simStats.net > actStats.net + 35000, `Expected >+$35K savings, got ${simStats.net - actStats.net}`);
  assert.ok(simStats.payoff > actStats.payoff + 0.4);

  const cooled = simulateCampaigns(base, { twoStrike: true });
  const coolStats = computeExpectancyStats(cooled, true);
  assert.ok(coolStats.n < 253, "2-strike cooldown should skip repeat 0-win re-entries");
  assert.ok(coolStats.net > actStats.net + 5000, `2-strike cooldown should save >$5K, got ${coolStats.net - actStats.net}`);
});

test("Monthly breakdown, buckets, diagnostics, and root ticker helper", () => {
  const rows = simulateCampaigns(getBaselineCampaigns());
  const monthly = computeMonthlyBreakdown(rows);
  assert.equal(monthly.length, 12);
  assert.equal(monthly[11].m, "Dec");
  assert.equal(monthly[11].n, 17);

  const buckets = computeDistributionBuckets(rows);
  assert.equal(buckets.reduce((a, b) => a + b.n, 0), 253);

  const diag = computeDiagnostics(rows);
  assert.ok(diag.selective.exp > diag.highVol.exp * 3);
  assert.ok(diag.avgWinCapital > diag.avgLossCapital);
  assert.ok(diag.leaks.some((x) => x.ticker === "AXTI" || x.ticker === "LITE"));

  assert.equal(rootTickerOf("SNDK#3"), "SNDK");
  assert.equal(rootTickerOf("QQQ_PUT2"), "QQQ");
});

test("Fidelity Activity CSV parser groups multi-fill campaigns & ignores SPAXX/GME", () => {
  const sampleCsv = [
    "Run Date,Action,Symbol,Description,Type,Price ($),Quantity,Commission ($),Fees ($),Accrued Interest ($),Amount ($),Cash Balance ($),Settlement Date",
    '12/18/2026,YOU SOLD BOX INC CL A (BOX) (Margin),BOX,BOX INC CL A,Margin,45.12,"-950","",0.89,"",42858.36,248731.77,12/21/2026',
    '12/18/2026,YOU BOUGHT BOX INC CL A (BOX) (Margin),BOX,BOX INC CL A,Margin,46.16,350,"","","","-16156",232575.77,12/21/2026',
    '12/17/2026,YOU BOUGHT BOX INC CL A (BOX) (Margin),BOX,BOX INC CL A,Margin,45.33,600,"","","","-27195.01",245654.84,12/18/2026',
    '12/10/2026,YOU SOLD GAMESTOP (GME),GME,GAMESTOP,Margin,22.00,"-1050","","","",23129.37,269930.87,12/11/2026',
    '12/18/2026,YOU BOUGHT SENTINELONE (S),S,SENTINELONE,Margin,34.00,900,"","","","-30645",201930.77,12/21/2026',
    '11/30/2026,REINVESTMENT FIDELITY MONEY MARKET (SPAXX),SPAXX,SPAXX,Cash,1,544.71,"","","","-544.71",108363.26,""',
  ].join("\n");

  const parsed = parseFidelityActivityCsv(sampleCsv);
  assert.equal(parsed.error, null);
  assert.equal(parsed.campaigns.length, 1);
  assert.equal(parsed.campaigns[0].t, "BOX");
  assert.equal(parsed.campaigns[0].m, "Dec");
  assert.equal(parsed.campaigns[0].type, "L");
  assert.ok(Math.abs((parsed.campaigns[0].proc - parsed.campaigns[0].cost) - (-492.65)) < 0.02);
  assert.equal(parsed.openCount, 1); // S still open
});

test("computeMaxDrawdown and buildBenchmarkSeries align SPY/QQQ YTD performance accurately", () => {
  const rows = simulateCampaigns(getBaselineCampaigns());
  const dd = computeMaxDrawdown(rows, { baseCapital: DEFAULT_STARTING_CAPITAL });
  assert.ok(dd.dollars < -10000, `Expected meaningful peak-to-trough drawdown, got ${dd.dollars}`);
  assert.ok(dd.pct < -3 && dd.pct > -20, `Expected drawdown % between -3% and -20%, got ${dd.pct}`);

  const syntheticSpy = [
    { date: "2025-12-31", close: 600 },
    { date: "2026-01-15", close: 612 },
    { date: "2026-01-30", close: 618 },
    { date: "2026-06-30", close: 645 },
    { date: "2026-12-01", close: 678 },
    { date: "2026-12-18", close: 690 },
  ];
  const bench = buildBenchmarkSeries(syntheticSpy, rows, { year: 2026, baseCapital: DEFAULT_STARTING_CAPITAL });
  assert.ok(bench);
  assert.equal(bench.points.length, rows.length + 1);
  assert.equal(bench.points[0].pct, 0);
  assert.ok(Math.abs(bench.ytdPct - 15.0) < 0.01, `Expected +15.0% YTD, got ${bench.ytdPct}`);
  assert.ok(Math.abs(bench.ytdDollars - (0.15 * DEFAULT_STARTING_CAPITAL)) < 1);

  // Sub-slice (Dec Only) anchors to prior-month close (Jun 30 = 645 in synthetic set -> 690 = +6.98%)
  const decRows = simulateCampaigns(getBaselineCampaigns(), { vehicle: "Dec" });
  const decBench = buildBenchmarkSeries(syntheticSpy, decRows, { year: 2026, baseCapital: DEFAULT_STARTING_CAPITAL });
  assert.ok(decBench);
  assert.equal(decBench.points.length, decRows.length + 1);
  assert.equal(decBench.points[0].pct, 0);
  assert.ok(Math.abs(decBench.ytdPct - ((690 / 645 - 1) * 100)) < 0.01);
});

import {
  mergeCampaignsWithFills,
  partitionImportedCsvCampaigns,
  computeTradeFocusWindow,
  computeTradeExcursion,
  hasExactTradePins,
  chartTickerOf,
  getCampaignsForTicker,
  summarizeCampaignFills,
  clusterCampaignsByDate,
} from "./modelBookMath.js";

test("evaluateSectorStrikeZone flags A+ Strike Zone, Healthcare Churn, Bleed Sectors, and 0-win repeat tickers", () => {
  const tech = evaluateSectorStrikeZone({ sector: "Technology", ticker: "SNPS" });
  assert.equal(tech.tier, "strike");
  assert.equal(tech.badge, "A+ STRIKE");

  const cyc = evaluateSectorStrikeZone({ sector: "Consumer Cyclical", ticker: "SN" });
  assert.equal(cyc.tier, "strike");
  assert.ok(cyc.pf > 1.6);

  const hc = evaluateSectorStrikeZone({ sector: "Healthcare", ticker: "HIMS" });
  assert.equal(hc.tier, "dead");
  assert.equal(hc.badge, "2-STRIKE"); // HIMS is also 2x 0-win!

  const mat = evaluateSectorStrikeZone({ sector: "Basic Materials", ticker: "AA" });
  assert.equal(mat.tier, "bleed");
  assert.equal(mat.badge, "BLEED");

  // Tech stock that is a 0-win repeat bleeder gets downgraded to 2-STRIKE warning
  const lite = evaluateSectorStrikeZone({ sector: "Technology", ticker: "LITE" });
  assert.equal(lite.tier, "dead");
  assert.equal(lite.badge, "2-STRIKE");
  assert.equal(lite.tickerHist.wins, 0);
  assert.equal(lite.tickerHist.n, 5);

  const hist = evaluateTickerHistory("SNDK");
  assert.equal(hist.n, 5);
  assert.equal(hist.wins, 3);
  assert.equal(hist.isZeroWinRepeat, false);

  const sc = computeSectorScorecard(simulateCampaigns(getBaselineCampaigns()), {
    SNDK: { sector: "Technology" },
    SN: { sector: "Consumer Cyclical" },
    AA: { sector: "Basic Materials" },
  });
  assert.ok(sc.some((x) => x.sector === "Technology" && x.tier === "strike"));
});

test("evaluateQuickRiskGuardrails enforces 2026 risk, -5% stop, leveraged ETF, and Wed rules", () => {
  assert.equal(PERSONAL_RISK_RULES.defaultRiskUsd, 1500);
  assert.equal(PERSONAL_RISK_RULES.maxRiskUsd, 2000);
  assert.equal(PERSONAL_RISK_RULES.maxStopPct, 5.0);
  assert.equal(isLeveragedOrInverseEtf("SQQQ"), true);
  assert.equal(isLeveragedOrInverseEtf("TRADR2X"), true);
  assert.equal(isLeveragedOrInverseEtf("SN"), false);

  const bad = evaluateQuickRiskGuardrails({
    ticker: "SQQQ",
    sector: "Basic Materials",
    riskUsd: 2500,
    stopPct: 7.0,
    positionUsd: 130000,
    dow: 3,
  });
  const ids = bad.flags.map((f) => f.id);
  assert.ok(ids.includes("levEtf"));
  assert.ok(ids.includes("riskCap"));
  assert.ok(ids.includes("stopCap"));
  assert.ok(ids.includes("posCap"));
  assert.ok(ids.includes("wedCaution"));

  const clean = evaluateQuickRiskGuardrails({
    ticker: "SN",
    sector: "Consumer Cyclical",
    riskUsd: 1500,
    stopPct: 3.4,
    positionUsd: 44000,
    dow: 2,
    marketCap: 35e9,
    adrPct: 4.5,
    openPosCount: 2,
    inPortfolio: false,
    lastLossDaysAgo: null,
  });
  assert.equal(clean.flags.length, 0);
  assert.equal(clean.strike.tier, "strike");

  // Phase 2 forensic flags: <$10B cap, slow ADR, 5+ open positions, <=10d post-loss cooldown
  const p2 = evaluateQuickRiskGuardrails({
    ticker: "BOX",
    sector: "Technology",
    riskUsd: 1500,
    stopPct: 3.0,
    positionUsd: 45000,
    dow: 1,
    marketCap: 4.5e9,
    adrPct: 2.6,
    openPosCount: 6,
    inPortfolio: false,
    lastLossDaysAgo: 2,
  });
  const p2Ids = p2.flags.map((f) => f.id);
  assert.ok(p2Ids.includes("cool10d"));
  assert.ok(p2Ids.includes("smallCap"));
  assert.ok(p2Ids.includes("slowAdr"));
  assert.ok(p2Ids.includes("maxOpen"));

  assert.equal(
    daysSinceLastLoss([{ exitDate: "2026-12-18", cost: 43351, proc: 42858 }], "2026-12-19"),
    1
  );
  assert.equal(
    daysSinceLastLoss([{ exitDate: "2026-12-18", cost: 40000, proc: 45000 }], "2026-12-19"),
    null
  );
});

test("parseFidelityActivityCsv preserves exact dates, VWAP prices, fills, and distinguishes inverse ETFs from short sales", () => {
  const csv = [
    "Run Date,Action,Symbol,Description,Type,Price ($),Quantity,Commission ($),Fees ($),Accrued Interest ($),Amount ($),Cash Balance ($),Settlement Date",
    '12/18/2026,YOU BOUGHT BOX INC CL A (BOX) (Margin),BOX,BOX INC CL A,Margin,46.16,350,"","","","-16156",232575.77,12/21/2026',
    '12/18/2026,YOU SOLD BOX INC CL A (BOX) (Margin),BOX,BOX INC CL A,Margin,45.12,"-950","",0.89,"",42858.36,248731.77,12/21/2026',
    '12/17/2026,YOU BOUGHT BOX INC CL A (BOX) (Margin),BOX,BOX INC CL A,Margin,45.33,459,"","","","-20804.18",224850.66,12/18/2026',
    '12/17/2026,YOU BOUGHT BOX INC CL A (BOX) (Margin),BOX,BOX INC CL A,Margin,45.33,141,"","","","-6390.83",245654.84,12/18/2026',
    '03/19/2026,YOU BOUGHT PROSHARES TR ULTRAPRO SHORT (SQQQ) (Cash),SQQQ,PROSHARES TR ULTRAPRO SHORT,Cash,77.35,1000,"","","","-77350",212231.52,03/20/2026',
    '03/19/2026,YOU SOLD PROSHARES TR ULTRAPRO SHORT (SQQQ) (Cash),SQQQ,PROSHARES TR ULTRAPRO SHORT,Cash,76.00,"-1000","","","",76000,289581.52,03/20/2026',
    '02/05/2026,YOU BOUGHT SHORT COVER DUOLINGO INC (DUOL) (Short),DUOL,DUOLINGO INC,Short,122.10,100,"","","","-12210",211608.37,02/06/2026',
    '02/04/2026,YOU SOLD SHORT SALE DUOLINGO INC (DUOL) (Short),DUOL,DUOLINGO INC,Short,115.15,"-100","","","",11514.50,166938.04,02/05/2026',
  ].join("\n");

  const parsed = parseFidelityActivityCsv(csv);
  assert.equal(parsed.error, null);
  assert.equal(parsed.campaigns.length, 3);

  const duol = parsed.campaigns.find((c) => c.t === "DUOL");
  assert.equal(duol.type, "S");
  assert.equal(duol.entryDate, "2026-02-04");
  assert.equal(duol.exitDate, "2026-02-05");
  assert.equal(duol.holdDays, 1);
  assert.equal(duol.fills[0].side, "SHORT");
  assert.equal(duol.fills[1].side, "COVER");

  const sqqq = parsed.campaigns.find((c) => c.t === "SQQQ");
  assert.equal(sqqq.type, "L"); // Inverse ETF bought long, NOT a short sale!
  assert.equal(sqqq.entryDate, "2026-03-19");
  assert.equal(sqqq.exitDate, "2026-03-19");
  assert.equal(sqqq.fills[0].side, "BUY");
  assert.equal(sqqq.fills[1].side, "SELL");

  const box = parsed.campaigns.find((c) => c.t === "BOX");
  assert.equal(box.type, "L");
  assert.equal(box.entryDate, "2026-12-17");
  assert.equal(box.exitDate, "2026-12-18");
  assert.equal(box.maxQty, 950);
  // Same-day 459 + 141 buy split on 12/17 consolidated into 600 sh entry leg
  assert.equal(box.fills[0].absQty, 600);
  assert.equal(box.fills[0].side, "BUY");
  assert.equal(box.fills[1].side, "ADD");
  assert.equal(box.fills[2].side, "SELL");
});

test("Model Book baseline hydration pins all 253 verified 2026 campaigns without altering P&L", () => {
  const base = getBaselineCampaigns();
  const merged = mergeCampaignsWithFills(base, [], [], {});
  assert.equal(merged.campaigns.length, 253);
  assert.equal(merged.totalWithPins, 253);
  assert.ok(merged.campaigns.every((c) => hasExactTradePins(c)));

  const stats = computeExpectancyStats(simulateCampaigns(merged.campaigns), false);
  assert.ok(Math.abs(stats.net - 68391.91) < 0.05);

  // Ticker lookup + alias resolution
  assert.equal(chartTickerOf("NATGAS_ETF"), "LNGX");
  assert.equal(chartTickerOf("LITE2X_ETF"), "LITX");
  const sndkTrades = getCampaignsForTicker("SNDK", merged.campaigns);
  assert.ok(sndkTrades.length >= 5);

  // Re-importing an existing campaign via CSV does not duplicate it
  const sampleExisting = merged.campaigns.find((c) => c.t === "BOX#2");
  const part = partitionImportedCsvCampaigns(merged.campaigns, [sampleExisting], []);
  assert.equal(part.newCampaigns.length, 0);
});

test("computeTradeFocusWindow and computeTradeExcursion compute MFE, MAE, post-exit, and stop-violation verdicts", () => {
  const bars = [];
  // Build 120 daily trading bars from 2026-01-02 onward
  let d = new Date("2026-01-02T00:00:00Z");
  for (let i = 0; i < 120; i++) {
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
      d = new Date(d.getTime() + 86400000);
    }
    const iso = d.toISOString().slice(0, 10);
    // Uptrend then pullback after bar 60
    const px = i < 60 ? 100 + i * 0.5 : 130 + (i - 60) * 1.0;
    bars.push({
      date: iso,
      open: px - 0.5,
      high: i === 55 ? 145 : px + 1.5,
      low: i === 52 ? 96 : px - 1.5,
      close: px,
      volume: 1_000_000,
    });
    d = new Date(d.getTime() + 86400000);
  }

  const winCampaign = {
    id: "test-win",
    m: "Mar",
    t: "TEST",
    type: "L",
    cost: 10000,
    proc: 12500,
    entryDate: bars[50].date,
    exitDate: bars[58].date,
    avgEntryPrice: 125,
    avgExitPrice: 135,
    fills: [
      { date: bars[50].date, side: "BUY", role: "entry", qty: 80, absQty: 80, price: 125, amount: -10000 },
      { date: bars[58].date, side: "SELL", role: "exit", qty: -80, absQty: 80, price: 135, amount: 12500 },
    ],
  };

  const win = computeTradeFocusWindow(bars, winCampaign, { preBars: 40, postBars: 20 });
  assert.equal(win.mode, "exact");
  assert.equal(win.entryIdx, 50);
  assert.equal(win.exitIdx, 58);
  assert.equal(win.startIdx, 10);
  assert.equal(win.endIdx, 79);

  const exc = computeTradeExcursion(bars, winCampaign);
  assert.equal(exc.mode, "exact");
  assert.equal(exc.tradingDaysHeld, 9);
  assert.equal(exc.mfePrice, 145);
  assert.equal(exc.maePrice, 96);
  assert.ok(exc.mfePct > 15);
  assert.ok(exc.maePct < -20);
  assert.ok(exc.postExitBestPct > 0);
  assert.equal(exc.verdict.label, "Big Leader Winner");

  // Stop violation (>8% loss on equity)
  const violCampaign = { ...winCampaign, id: "test-viol", cost: 10000, proc: 9000 };
  const violExc = computeTradeExcursion(bars, violCampaign);
  assert.equal(violExc.isStopViolation, true);
  assert.equal(violExc.verdict.tone, "violation");
});

test("summarizeCampaignFills and clusterCampaignsByDate separate adjacent campaigns and compute multi-buy/tiered-exit averages", () => {
  const merged = mergeCampaignsWithFills(getBaselineCampaigns(), [], [], {}).campaigns;
  const mrvl2 = merged.find((c) => c.t === "MRVL#2");
  assert.ok(mrvl2);
  const sum = summarizeCampaignFills(mrvl2);
  assert.equal(sum.buyCount, 3);
  assert.equal(sum.addCount, 2);
  assert.equal(sum.sellCount, 6);
  assert.equal(sum.trimCount, 5);
  assert.equal(sum.isMultiBuy, true);
  assert.equal(sum.isTieredExit, true);
  assert.ok(Math.abs(sum.avgEntryPrice - 102.56) < 0.05);
  assert.ok(Math.abs(sum.avgExitPrice - 145.05) < 0.05);

  const sndkAll = getCampaignsForTicker("SNDK", merged).filter((c) => !c.t.startsWith("TRADR"));
  const clusters = clusterCampaignsByDate(sndkAll);
  assert.equal(clusters.length, 5);
  assert.equal(clusters[0].campaign.t, "SNDK#1");
  assert.equal(clusters[1].campaign.t, "SNDK#2");
  // SNDK#1 exited Mar 6, SNDK#2 entered Mar 20 (14d apart -> assigned separate lane so brackets never overlap!)
  assert.equal(clusters[1].gapDaysFromPrev, 14);
  assert.notEqual(clusters[0].lane, clusters[1].lane);
});

test("scoreWinnerDna and evalScanHits.mydna surface A+ 2026 winners and filter historical traps", () => {
  const dnaWinner = {
    ticker: "SNDK",
    close: 185,
    avg_dollar_vol_raw: 420e6,
    adr20: 6.8,
    sector: "Technology",
    themes: [{ theme: "SEMICONDUCTORS", subtheme: "Memory" }],
    sma50_pct: 18,
    sma200_pct: 62,
    ema20_pct: 11.5, // ~1.7x ADR above 21E (sweet spot 1.0-2.8x)
    off_52w_high: -1.8,
    rs_rank: 97,
    return_6m: 145,
    rs_line_new_high: 1,
    rsl_hi_ago: 0,
    pp_count_30d: 3,
    udv20: 1.7,
    change_pct: 4.6,
    rel_volume: 1.8,
  };

  const res = scoreWinnerDna(dnaWinner, null, 1.8);
  assert.equal(res.qualifies, true);
  assert.equal(res.tier, "A+");
  assert.ok(res.score >= 90, `Expected score >= 90, got ${res.score}`);
  assert.ok(res.tags.includes("AT 52wH"));
  assert.ok(res.tags.includes("IN-MOTION"));
  assert.ok(res.tags.includes("RS-DOT"));
  assert.ok(res.tags.includes("A+ SUB"));

  const hits = evalScanHits(dnaWinner, null, 1.8);
  assert.equal(hits.mydna, true);
  assert.equal(hits.mydnaTier, "A+");
  assert.equal(hits.mydnaScore, res.score);

  // Rejects deep off 52wH (>8%)
  const deep = scoreWinnerDna({ ...dnaWinner, off_52w_high: -14.5 }, null, 1.8);
  assert.equal(deep.qualifies, false);

  // Does NOT exclude any sub-themes (e.g. Photonics / Optical Components still qualifies if technical DNA passes)
  const photonics = scoreWinnerDna(
    { ...dnaWinner, ticker: "COHR", themes: [{ theme: "PHOTONICS", subtheme: "Optical Components" }] },
    null,
    1.8
  );
  assert.equal(photonics.qualifies, true);

  // Does NOT exclude 2-strike 0-win repeat tickers (e.g. LITE still qualifies if technical DNA passes)
  const repeat = scoreWinnerDna({ ...dnaWinner, ticker: "LITE", themes: [] }, null, 1.8);
  assert.equal(repeat.qualifies, true);

  // Rejects Bleed / Healthcare churn sector
  const hc = scoreWinnerDna({ ...dnaWinner, ticker: "BIOT", sector: "Healthcare", themes: [] }, null, 1.8);
  assert.equal(hc.qualifies, false);
  assert.match(hc.blockedReason, /Bleed\/churn sector/i);

  // Rejects extreme ADR (>9.5%) or sleepy ADR (<3.0%)
  assert.equal(scoreWinnerDna({ ...dnaWinner, adr20: 11.2 }, null, 1.8).qualifies, false);
  assert.equal(scoreWinnerDna({ ...dnaWinner, adr20: 2.1 }, null, 1.8).qualifies, false);
});

test("computeFillForensics reproduces verified hold-time, pyramiding, tiered-exit, DOW, and re-entry patterns", () => {
  const merged = mergeCampaignsWithFills(getBaselineCampaigns(), [], [], {}).campaigns;
  const f = computeFillForensics(merged);

  assert.ok(f.totalFull >= 240);
  const d0 = f.holdBuckets.find((b) => b.key === "0d");
  const d15 = f.holdBuckets.find((b) => b.key === "15-30d");
  assert.ok(d0 && d0.n >= 10 && d0.winRate === 0 && d0.net < 0);
  assert.ok(d15 && d15.n >= 15 && d15.winRate >= 75 && d15.net > 30000);

  const patient = f.scaling.find((s) => s.key === "patient");
  const early = f.scaling.find((s) => s.key === "early");
  assert.ok(patient && early);
  assert.ok(patient.net > 50000);
  assert.ok(patient.pf > early.pf);

  const tiered = f.exitStyles.find((e) => e.key === "tiered");
  assert.ok(tiered && tiered.net > 100000 && tiered.pf > 2.5);

  const wed = f.dayOfWeek.find((d) => d.day === "Wed");
  const tue = f.dayOfWeek.find((d) => d.day === "Tue");
  assert.ok(wed && wed.net < -10000);
  assert.ok(tue && tue.net > 30000);

  assert.equal(f.reentry.fastAfterLoss.wins, 0);
  assert.ok(f.reentry.fastAfterLoss.net < 0);
});

