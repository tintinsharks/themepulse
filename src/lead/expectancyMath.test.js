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
} from "./expectancyMath.js";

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
