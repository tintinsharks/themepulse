import test from "node:test";
import assert from "node:assert/strict";
import {
  buildIbdCardMeta,
  buildIbdTechnicalCaption,
  computeAccDisGrade,
  countQtrsEpsAbove15,
  formatIbdDueDate,
  isRecentIpo,
  prepareIbdChartSeries,
  reconcileIbdSessionDiff,
} from "../src/lead/ibdSheetMath.js";
import { getEarningsBadge } from "../src/lead/math.js";

test("computeAccDisGrade grades accumulation/distribution cleanly from udv20 and pocket pivots", () => {
  assert.equal(computeAccDisGrade({ udv20: 2.3, pp_count_30d: 3 }), "A+");
  assert.equal(computeAccDisGrade({ udv20: 1.5, pp_count_30d: 1 }), "A-");
  assert.equal(computeAccDisGrade({ udv20: 1.0, pp_count_30d: 0 }), "B-");
  assert.equal(computeAccDisGrade({ udv20: 0.55, pp_count_30d: 0 }), "D");
  assert.equal(computeAccDisGrade({ udv20: 0.35, pp_count_30d: 0 }), "E");
});

test("countQtrsEpsAbove15, isRecentIpo, and formatIbdDueDate format IBD fundamental flags", () => {
  assert.equal(
    countQtrsEpsAbove15({ quarters: [{ eps_yoy: 45 }, { eps_yoy: 18 }, { eps_yoy: 10 }, { eps_yoy: 22 }] }),
    3
  );
  const now = new Date("2026-11-28T00:00:00Z");
  assert.equal(isRecentIpo("2023-05-01", now), true);
  assert.equal(isRecentIpo("2018-06-21", now), false);
  assert.equal(formatIbdDueDate({ earnings_days: 2, earnings_display: "~11/30/2026" }), "Due in 2d");
  assert.equal(formatIbdDueDate({ earnings_days: 45, earnings_display: "~2/2/2027" }), "Due 2/2");
});

test("buildIbdTechnicalCaption produces crisp IBD callouts for breakouts, extended, and fresh bases", () => {
  const bo = buildIbdTechnicalCaption(
    { breakoutTypes: ["ZANGER"], zvr: 2.3, off52: -1.2, adr: 4.5, ppCount: 3 },
    { sma20_pct: 4.0, earnings_days: 30 }
  );
  assert.match(bo, /Zanger breakout on 2\.3x vol; in buy zone/);
  assert.match(bo, /PP3/);

  const ext = buildIbdTechnicalCaption(
    { breakoutTypes: [], off52: 0, adr: 4.0 },
    { sma20_pct: 12.0, earnings_days: 3 }
  );
  assert.match(ext, /Extended 3\.0x ADR above 20d/);
  assert.match(ext, /ER in 3d/);

  const base = buildIbdTechnicalCaption(
    { breakoutTypes: [], off52: -2.0, adr: 4.0, ppCount: 2 },
    { base_weeks: 6, sma20_pct: 1.5, sma50_pct: 5.0 }
  );
  assert.match(base, /6-week base near 52w high/);
});

test("getEarningsBadge classifies upcoming (<=14d) as red and recent (last 14d) as blue", () => {
  const now = new Date("2026-11-28T12:00:00Z");

  // Upcoming within 2 weeks -> upcoming (red)
  const up = getEarningsBadge({ earnings_days: 2, earnings_display: "11/30/2026", er_timing: "AMC", last_earnings_surprise_date: "2026-08-27" }, now);
  assert.equal(up?.kind, "upcoming");
  assert.equal(up?.label, "ER");
  assert.equal(up?.days, 2);
  assert.match(up?.tip, /in 2d/);

  // Reported within last 2 weeks -> recent (blue), even if stale ~estimated earnings_days is <= 14
  const recent = getEarningsBadge({
    earnings_days: 4,
    earnings_display: "~12/3/2026",
    last_earnings_surprise_date: "2026-11-24",
    last_eps_surprise_pct: 24.03,
  }, now);
  assert.equal(recent?.kind, "recent");
  assert.equal(recent?.label, "ER");
  assert.equal(recent?.days, 4);
  assert.match(recent?.tip, /4d ago/);
  assert.match(recent?.tip, /\+24%/);

  // Outside +/- 14d -> null
  const far = getEarningsBadge({ earnings_days: 30, last_earnings_surprise_date: "2026-10-20" }, now);
  assert.equal(far, null);
});

test("buildIbdCardMeta and prepareIbdChartSeries assemble full card and Daily/Weekly MAs", () => {
  const meta = buildIbdCardMeta({
    rank: 1,
    row: { ticker: "TENB", company: "Tenable", price: 47.21, chg: 3.4, fromOpen: 2.1, aPlusScore: 86, grade: "A+", rs: 99, eps: 96, zvr: 1.8, adr: 4.2, off52: -1.8, ppCount: 2, theme: "Cyber", layer: "Vulnerability" },
    s: {
      shares_float: "102.4M",
      avg_volume: "3.5M",
      avg_dollar_vol: "165M",
      roe: 0.18,
      oper_margin: 0.14,
      eps_this_y: 48,
      quarters: [
        { eps_yoy: 50, sales_yoy: 19 },
        { eps_yoy: 42, sales_yoy: 16 },
      ],
      udv20: 1.9,
      pp_count_30d: 2,
      ipo_date: "2022-07-26",
      earnings_days: 60,
      earnings_display: "~2/5/2027",
    },
    layer: { now: 41, theme: "Cyber", name: "Vulnerability" },
    now: new Date("2026-11-28T00:00:00Z"),
  });

  assert.equal(meta.rank, 1);
  assert.equal(meta.grpRank, 41);
  assert.equal(meta.roePct, 18);
  assert.equal(meta.isIpo5y, true);
  assert.equal(meta.qtrsAbove15, 2);
  assert.equal(meta.dueLabel, "Due 2/5");
  assert.equal(meta.fromOpen, 2.1);
  assert.equal(meta.thrust, 1.5);

  // Generate 90 synthetic daily bars
  const bars = Array.from({ length: 90 }, (_, i) => ({
    date: `2026-08-${String((i % 28) + 1).padStart(2, "0")}`,
    open: 40 + i * 0.1,
    high: 41 + i * 0.1,
    low: 39.5 + i * 0.1,
    close: 40.5 + i * 0.1,
    volume: 1_000_000 + i * 10_000,
  }));

  const daily = prepareIbdChartSeries(bars, false);
  assert.equal(daily.bars.length, 72);
  assert.equal(daily.fastLabel, "21e");
  assert.equal(daily.slowLabel, "50d");
  assert.ok(daily.fastMa.at(-1) > 45);
  assert.ok(daily.slowMa.at(-1) > 44);

  const weekly = prepareIbdChartSeries(bars, true);
  assert.equal(weekly.bars.length, 44);
  assert.equal(weekly.fastLabel, "10w");
  assert.equal(weekly.slowLabel, "40w");
  assert.ok(weekly.fastMa.at(-1) > 45);
});

test("reconcileIbdSessionDiff saves baseline on day 1, preserves it same-day, and highlights new entrants next session", () => {
  const d1 = reconcileIbdSessionDiff({}, { mode: "goto", sessionDate: "2026-11-28", tickers: ["NVDA", "PLTR", "AVGO"] });
  assert.equal(d1.hasBaseline, false);
  assert.equal(d1.newTickers.size, 0);

  const d2 = reconcileIbdSessionDiff(d1.nextStore, { mode: "goto", sessionDate: "2026-11-29", tickers: ["NVDA", "CRDO", "ALAB"] });
  assert.equal(d2.hasBaseline, true);
  assert.equal(d2.prevDate, "2026-11-28");
  assert.deepEqual([...d2.newTickers].sort(), ["ALAB", "CRDO"]);

  const d2Refresh = reconcileIbdSessionDiff(d2.nextStore, { mode: "goto", sessionDate: "2026-11-29", tickers: ["NVDA", "CRDO", "MU"] });
  assert.equal(d2Refresh.prevDate, "2026-11-28");
  assert.deepEqual([...d2Refresh.newTickers].sort(), ["CRDO", "MU"]);
});

test("getEarningsBadge appends avg_er_move historical binary gap risk to upcoming red ER tooltip", () => {
  const b = getEarningsBadge(
    { earnings_days: 4, earnings_display: "Dec 3", er_timing: "AMC", avg_er_move: 9.24 },
    new Date("2026-11-29T12:00:00Z")
  );
  assert.equal(b.kind, "upcoming");
  assert.equal(b.avgMove, 9.2);
  assert.match(b.tip, /Avg ER move ±9\.2%/);
});
