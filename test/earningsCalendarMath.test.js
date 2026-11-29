import test from "node:test";
import assert from "node:assert/strict";
import {
  buildEarningsCalendarRows,
  filterEarningsRows,
  getTradingWeekRange,
  groupEarningsByDay,
  normalizeErTiming,
} from "../src/lead/earningsCalendarMath.js";

test("getTradingWeekRange computes Mon-Fri for weekdays and advances to upcoming Mon-Fri on weekends", () => {
  // Wednesday 2026-12-02 -> Mon Nov 30 .. Fri Dec 4
  const wed = getTradingWeekRange(new Date("2026-12-02T15:00:00Z"), 0);
  assert.equal(wed.from, "2026-11-30");
  assert.equal(wed.to, "2026-12-04");
  assert.equal(wed.days.length, 5);
  assert.equal(wed.days[2].isToday, true);

  // Sunday 2026-11-29 -> automatically opens upcoming Mon Nov 30 .. Fri Dec 4
  const sun = getTradingWeekRange(new Date("2026-11-29T18:00:00Z"), 0);
  assert.equal(sun.from, "2026-11-30");
  assert.equal(sun.to, "2026-12-04");

  // Next week offset (+1) -> Mon Dec 7 .. Fri Dec 11
  const next = getTradingWeekRange(new Date("2026-11-29T18:00:00Z"), 1);
  assert.equal(next.from, "2026-12-07");
  assert.equal(next.to, "2026-12-11");
});

test("normalizeErTiming normalizes BMO, AMC, and TBD variants cleanly", () => {
  assert.equal(normalizeErTiming("bmo"), "BMO");
  assert.equal(normalizeErTiming("Before Market Open"), "BMO");
  assert.equal(normalizeErTiming("amc"), "AMC");
  assert.equal(normalizeErTiming("After Close"), "AMC");
  assert.equal(normalizeErTiming(""), "TBD");
  assert.equal(normalizeErTiming(null), "TBD");
});

test("buildEarningsCalendarRows merges FMP events with stockMap, backfills missing stockMap ERs, and filters ETFs", () => {
  const stockMap = {
    CRM: { ticker: "CRM", company: "Salesforce", close: 320, rs_rank: 88, eps_rating: 91, avg_dollar_vol_raw: 1.8e9, avg_er_move: 7.4, er_timing: "AMC" },
    CRWD: { ticker: "CRWD", company: "CrowdStrike", close: 350, rs_rank: 94, eps_rating: 96, avg_dollar_vol_raw: 1.2e9, avg_er_move: 9.8, earnings_days: 3, er_timing: "AMC" },
    TINY: { ticker: "TINY", company: "Micro Corp", close: 2, rs_rank: 20, avg_dollar_vol_raw: 500e3 },
    SPY: { ticker: "SPY", company: "SPDR S&P 500 ETF Trust", close: 600, rs_rank: 50, avg_dollar_vol_raw: 30e9 },
  };
  const tickerLayer = {
    CRM: { theme: "AI Software", name: "Enterprise SaaS", st: "lead" },
    CRWD: { theme: "Cybersecurity", name: "Endpoint Security", st: "lead" },
  };

  const rows = buildEarningsCalendarRows({
    fmpEvents: [
      { ticker: "CRM", date: "2026-12-02", timing: "", eps_estimate: 2.5, eps_actual: 2.75 },
      { ticker: "TINY", date: "2026-12-01", timing: "bmo", eps_estimate: 0.05 },
      { ticker: "SPY", date: "2026-12-01", timing: "bmo" }, // ETF filtered out
      { ticker: "EXTRN", date: "2026-12-03", timing: "amc", eps_estimate: 1.1 }, // outside stockMap
    ],
    stockMap,
    tickerLayer,
    from: "2026-11-30",
    to: "2026-12-04",
    todayIso: "2026-11-29",
    portfolioSet: new Set(["CRWD"]),
    watchlistSet: new Set(["CRM"]),
  });

  // SPY excluded, CRWD backfilled at 2026-11-29 + 3d = 2026-12-02
  assert.deepEqual(rows.map((r) => r.ticker).sort(), ["CRM", "CRWD", "EXTRN", "TINY"]);

  const crm = rows.find((r) => r.ticker === "CRM");
  assert.equal(crm.timing, "AMC"); // inherited from stockMap when FMP blank
  assert.equal(crm.epsSurprisePct, 10);
  assert.equal(crm.avgErMove, 7.4);
  assert.equal(crm.inWatchlist, true);
  assert.equal(crm.isLeader, true);

  const crwd = rows.find((r) => r.ticker === "CRWD");
  assert.equal(crwd.date, "2026-12-02");
  assert.equal(crwd.inPortfolio, true);
  assert.ok(crwd.priorityScore > crm.priorityScore);

  const leadersOnly = filterEarningsRows(rows, { scope: "leaders" });
  assert.deepEqual(leadersOnly.map((r) => r.ticker).sort(), ["CRM", "CRWD"]);

  const personalOnly = filterEarningsRows(rows, { scope: "personal" });
  assert.deepEqual(personalOnly.map((r) => r.ticker).sort(), ["CRM", "CRWD"]);

  const week = getTradingWeekRange(new Date("2026-11-29T18:00:00Z"), 0);
  const grouped = groupEarningsByDay(week.days, leadersOnly);
  const wedBucket = grouped.find((g) => g.iso === "2026-12-02");
  assert.equal(wedBucket.AMC.length, 2);
  assert.equal(wedBucket.AMC[0].ticker, "CRWD"); // Portfolio pinned above Watchlist
});
