import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateWinnerEdge,
  buildDailyPowerFlagSnapshot,
  upsertPowerFlagHistory,
  buildPowerFlagSwimlaneModel,
  sortPowerFlagCopyTickers,
} from "../src/lead/powerFlagHistoryMath.js";
import {
  buildPowerFlagsBriefing,
  buildEmailHtml,
  buildMarkdown,
} from "../scripts/zanger-briefing.mjs";

const makeStock = (overrides = {}) => ({
  ticker: "BB",
  company: "BlackBerry Limited",
  sector: "Technology",
  themes: [{ theme: "CYBER", subtheme: "Other Security" }],
  close: 13.04,
  change_pct: -0.1,
  cr_pct: 45,
  market_cap: "7.6B",
  market_cap_raw: 7.6e9,
  avg_volume_raw: 14.7e6,
  avg_dollar_vol_raw: 190e6,
  adr20: 6.1,
  adr5: 4.4,
  rs_rank: 98,
  rs_line_new_high: true,
  rsl_hi_ago: 0,
  sma20_lvl: 11.42,
  sma20_pct: 14.2,
  ema20_pct: 12.0,
  sma50_lvl: 9.9,
  sma50_pct: 31.7,
  above_50ma: true,
  off_52w_high: -2.6,
  hi52_lvl: 13.62,
  guirao_resistance: 13.62,
  gap_to_res_pct: 4.4,
  two_day_tight: 1,
  ti65: 1.18,
  pp_count_30d: 2,
  rel_volume: 1.3,
  return_6m: 12,
  earnings_days: 79,
  ...overrides,
});

test("evaluateWinnerEdge identifies 4/4 ELITE Power Flag vs lone-wolf slow mover", () => {
  const bb = makeStock();
  const elite = evaluateWinnerEdge(
    { rs: 98, adr: 6.1, theme: "CYBER" },
    bb,
    { CYBER: 4 }
  );
  assert.equal(elite.score, 4);
  assert.equal(elite.isElite, true);
  assert.ok(elite.tags.includes("RS95+"));
  assert.ok(elite.tags.includes("Cluster×4"));
  assert.ok(elite.tags.includes("ADR≥4.5%"));
  assert.ok(elite.tags.includes(">15% 50d"));

  const loneSlow = evaluateWinnerEdge(
    { rs: 88, adr: 3.4, theme: "DEFENSE" },
    { sma50_pct: 10.5 },
    { DEFENSE: 1 }
  );
  assert.equal(loneSlow.score, 0);
  assert.equal(loneSlow.isElite, false);
});

test("buildDailyPowerFlagSnapshot + upsertPowerFlagHistory + SwimlaneModel track BB coil -> breakout -> graduated winner", () => {
  const sPeer = makeStock({ ticker: "S", market_cap: "13.4B", market_cap_raw: 13.4e9, close: 34.83, sma20_lvl: 31.5, sma20_pct: 10.5, hi52_lvl: 35.06, guirao_resistance: 35.06 });

  const d1 = buildDailyPowerFlagSnapshot({
    date: "2026-12-28",
    stocks: [makeStock({ close: 13.04, sma20_pct: 14.2 }), sPeer],
  });
  const d2 = buildDailyPowerFlagSnapshot({
    date: "2026-12-29",
    stocks: [makeStock({ close: 12.95, sma20_pct: 11.7 }), sPeer],
    trackedTickers: new Set(Object.keys(d1.flags)),
  });
  const d3 = buildDailyPowerFlagSnapshot({
    date: "2026-12-30",
    stocks: [
      makeStock({ close: 14.46, change_pct: 11.7, sma20_pct: 22.4, two_day_tight: 0, adr5: 7.5 }),
      { ...sPeer, close: 39.41, change_pct: 7.7, sma20_pct: 21.0 },
    ],
    trackedTickers: new Set(["BB", "S"]),
  });

  let hist = upsertPowerFlagHistory(null, d1);
  hist = upsertPowerFlagHistory(hist, d2);
  hist = upsertPowerFlagHistory(hist, d3);
  assert.equal(hist.days.length, 3);

  const model = buildPowerFlagSwimlaneModel({ history: hist });
  assert.equal(model.days.length, 3);
  const bbRow = model.rows.find((r) => r.ticker === "BB");
  assert.ok(bbRow);
  assert.equal(bbRow.firstInDay, "12/28");
  assert.equal(bbRow.firstInPx, 13.04);
  assert.equal(bbRow.peakGainPct, 10.9);
  assert.equal(bbRow.brokeOut, true);
  assert.equal(bbRow.isElite, true);
  assert.equal(bbRow.maxStreak, 2);
  assert.deepEqual(bbRow.cells.map((c) => c.state), ["COIL", "COIL", "EXT_WIN"]);
});

test("upsertPowerFlagHistory enforces maxDays cap and prunes expired tracked tickers", () => {
  let hist = null;
  for (let i = 1; i <= 5; i++) {
    const tk = i === 1 ? "OLD" : "NEW";
    hist = upsertPowerFlagHistory(
      hist,
      {
        date: `2026-12-0${i}`,
        label: `12/${i}`,
        flags: { [tk]: { st: "COIL", dna: 85, px: 100 } },
        tracked: i > 1 ? { OLD: { st: "OUT", px: 95 } } : {},
      },
      3
    );
  }
  assert.equal(hist.days.length, 3);
  assert.equal(hist.days[0].date, "2026-12-03");
  assert.equal(hist.days[0].tracked.OLD, undefined);
});

test("SwimlaneModel builds Theme Clusters (>=2), Fresh Today flag, and TradingView Copy priority", () => {
  const sPeer = makeStock({ ticker: "S", market_cap: "13.4B", market_cap_raw: 13.4e9, close: 34.83, sma20_lvl: 31.5, sma20_pct: 10.5, hi52_lvl: 35.06, guirao_resistance: 35.06 });
  const freshCyber = makeStock({ ticker: "FTNT", market_cap: "72B", market_cap_raw: 72e9, close: 202.14, sma20_lvl: 173.5, sma20_pct: 16.5, two_day_tight: 0, adr5: 3.5, adr20: 5.24, hi52_lvl: 202.5, guirao_resistance: 204.0, burst20_pct: 27.8, burst20_ago: 12, burst20_pullback: -1.2, pp_count_30d: 3, udv20: 4.1 });

  const d1 = buildDailyPowerFlagSnapshot({ date: "2026-12-28", stocks: [makeStock(), sPeer] });
  const d2 = buildDailyPowerFlagSnapshot({ date: "2026-12-29", stocks: [makeStock(), sPeer, freshCyber], trackedTickers: new Set(["BB", "S"]) });

  let hist = upsertPowerFlagHistory(null, d1);
  hist = upsertPowerFlagHistory(hist, d2);
  const model = buildPowerFlagSwimlaneModel({ history: hist });

  assert.equal(model.themeClusters.length, 1);
  assert.equal(model.themeClusters[0].theme, "CYBER");
  assert.equal(model.themeClusters[0].total, 3);
  assert.equal(model.summary.freshTodayCount, 1);

  const ftnt = model.rows.find((r) => r.ticker === "FTNT");
  assert.equal(ftnt.isFreshToday, true);
  assert.equal(ftnt.hasVduFlag, true);
  assert.equal(ftnt.hasEpFlag, true);

  const copy = sortPowerFlagCopyTickers([
    { ticker: "OLD", activeToday: false, isElite: false, peakGainPct: 2 },
    { ticker: "COIL1", activeStatus: "COIL", activeToday: true, isElite: true, hasEpFlag: true, activeDna: 88 },
    { ticker: "BO1", activeStatus: "BO", activeToday: true, isElite: false, activeDna: 80 },
  ]);
  assert.deepEqual(copy, ["BO1", "COIL1", "OLD"]);
});

test("buildPowerFlagsBriefing renders Power Flags strip in Gmail HTML, Markdown, and Quick Copy", () => {
  const s1 = makeStock({ ticker: "FTNT", market_cap: "72B", market_cap_raw: 72e9, close: 202.14, sma20_lvl: 173.5, sma20_pct: 16.5, two_day_tight: 0, adr5: 3.5, adr20: 5.24, hi52_lvl: 202.5, guirao_resistance: 204.0, burst20_pct: 27.8, burst20_ago: 12, burst20_pullback: -1.2, pp_count_30d: 3, udv20: 4.1 });
  const s2 = makeStock({ ticker: "BB", burst20_pct: 25.6, burst20_ago: 5, burst20_pullback: -4.9, pp_count_30d: 2, udv20: 2.13 });
  const pfs = buildPowerFlagsBriefing({ stockMap: { FTNT: s1, BB: s2 } });
  assert.equal(pfs.length, 2);
  assert.ok(pfs.every((p) => p.isElite));
  assert.ok(pfs.some((p) => p.flagTags.includes("EP-FLAG")));
  assert.ok(pfs.some((p) => p.flagTags.includes("VDU-FLAG")));

  const ctx = {
    stamp: { date: "2026-12-30", hhmm: "0910", pretty: "2026-12-30 09:10 ET" },
    mode: "TEST",
    clock: { session: "Pre-Market", rth: false },
    pipelineDate: "2026-12-29",
    leadingLayers: [],
    emergingLayers: [],
    zangerMovers: [],
    themeLeaders: [],
    headlines: new Map(),
    market: { indices: [], futures: [] },
    phase: { id: "premarket", label: "Pre-Market Focus" },
    delta: null,
    portfolioAlerts: [],
    portfolioEarnings: [],
    epMovers: [],
    themeFlow: null,
    leaderDamage: null,
    onDeckRsl: [],
    powerFlags: pfs,
  };
  const html = buildEmailHtml(ctx);
  assert.match(html, /Power Flags — Next-BB Radar/);
  assert.match(html, /FTNT/);
  assert.match(html, /EP-FLAG/);
  assert.match(html, /VDU-FLAG/);
  assert.match(html, /Power Flags \(★ Elite \/ BO\)/);

  const md = buildMarkdown(ctx);
  assert.match(md, /## 🚩 Power Flags \(Next-BB Radar\)/);
  assert.match(md, /\*\*FTNT\*\*/);
});
