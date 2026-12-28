import test from "node:test";
import assert from "node:assert/strict";
import { THEME_HEAT_COLORS, buildThemeHeatBoard } from "../src/lead/themeHeatMath.js";

function makeStock(overrides = {}) {
  return {
    ticker: "AAA",
    company: "Test Corp",
    sector: "Technology",
    industry: "Software",
    close: 100,
    change_pct: 1.5,
    return_1w: 6.5,
    return_1m: 18.0,
    return_3m: 35.0,
    rs_rank: 95,
    adr20: 4.5,
    above_50ma: true,
    sma50_pct: 8.0,
    sma20_pct: 3.0,
    ema_stack: true,
    off_52w_high: -2.0,
    avg_dollar_vol_raw: 350e6,
    market_cap_raw: 45e9,
    dvol_ratio_5_20: 1.35,
    rel_volume: 1.5,
    cr_pct: 82,
    ...overrides,
  };
}

test("THEME_HEAT_COLORS exports cyan/purple/gold 3-pillar palette", () => {
  assert.deepEqual(THEME_HEAT_COLORS, {
    turnover: "#38bdf8",
    breadth: "#a78bfa",
    momentum: "#fbbf24",
  });
});

test("buildThemeHeatBoard ranks strong broad inflecting theme #1 above rolling-over theme and singletons", () => {
  const stockMap = {
    PANW: makeStock({ ticker: "PANW", change_pct: 1.8, return_1w: 9.5, return_1m: 26, avg_dollar_vol_raw: 900e6, rel_volume: 1.8 }),
    CRWD: makeStock({ ticker: "CRWD", change_pct: 1.4, return_1w: 8.2, return_1m: 22, avg_dollar_vol_raw: 750e6, rel_volume: 1.6 }),
    OKTA: makeStock({ ticker: "OKTA", change_pct: 0.9, return_1w: 7.0, return_1m: 19, avg_dollar_vol_raw: 300e6, rel_volume: 1.4 }),
    // Rolling-over optical theme: negative 1D/5D, 0/2 advancing 5D, ROC² <= -15
    LITE: makeStock({ ticker: "LITE", change_pct: -2.4, return_1w: -9.5, return_1m: 12, above_50ma: false, sma50_pct: -4, rel_volume: 0.9, dvol_ratio_5_20: 0.85 }),
    COHR: makeStock({ ticker: "COHR", change_pct: -1.9, return_1w: -7.2, return_1m: 10, above_50ma: false, sma50_pct: -3, rel_volume: 0.85, dvol_ratio_5_20: 0.8 }),
    // Singleton reference theme
    SOLO: makeStock({ ticker: "SOLO", change_pct: 3.0, return_1w: 12.0, return_1m: 30, avg_dollar_vol_raw: 600e6 }),
  };

  const layers = [
    {
      key: "cyber|Platform + Endpoint",
      themeId: "cyber",
      theme: "Cyber",
      name: "Platform + Endpoint",
      now: 98,
      w1: 84,
      w2: 82, // v1=+14, v0=+2 -> roc2 = +12 (inflecting!)
      st: "lead",
      holds: [{ t: "PANW" }, { t: "CRWD" }, { t: "OKTA" }],
    },
    {
      key: "ai-infra|Optical",
      themeId: "ai-infra",
      theme: "AI Infra",
      name: "Optical",
      now: 66,
      w1: 86,
      w2: 85, // v1=-20, v0=+1 -> roc2 = -21 (rollover!)
      st: "weak",
      holds: [{ t: "LITE" }, { t: "COHR" }],
    },
    {
      key: "niche|Solo",
      themeId: "niche",
      theme: "Niche",
      name: "Solo",
      now: 92,
      w1: 88,
      w2: 86,
      st: "lead",
      holds: [{ t: "SOLO" }],
    },
  ];

  const board = buildThemeHeatBoard({ layers, stockMap });
  assert.equal(board.cards.length, 3);

  // Cyber #1, Optical #2, Singleton pushed to #3
  assert.equal(board.cards[0].name, "Cyber · Platform + Endpoint");
  assert.equal(board.cards[0].rank, 1);
  assert.equal(board.cards[0].adv5d, 3);
  assert.equal(board.cards[0].stockCount, 3);
  assert.equal(board.cards[0].isInflecting, true);
  assert.equal(board.cards[0].isRollover, false);
  assert.ok(board.cards[0].score > 75);
  assert.equal(
    +(board.cards[0].turnoverPts + board.cards[0].breadthPts + board.cards[0].momentumPts).toFixed(2),
    board.cards[0].score
  );

  // Optical flagged as rollover with 0/2 advancing 5D
  assert.equal(board.cards[1].name, "AI Infra · Optical");
  assert.equal(board.cards[1].adv5d, 0);
  assert.equal(board.cards[1].isRollover, true);
  assert.ok(board.cards[1].score < board.cards[0].score - 20);

  // Singleton tagged and sorted below multi-stock themes
  assert.equal(board.cards[2].isSingleton, true);
  assert.equal(board.cards[2].rank, 3);

  // Emerging / inflecting banner picks up Cyber
  assert.equal(board.emerging.length, 1);
  assert.equal(board.emerging[0].id, "cyber|Platform + Endpoint");
});

test("buildThemeHeatBoard supports macro theme roll-up granularity", () => {
  const stockMap = {
    PANW: makeStock({ ticker: "PANW" }),
    NET: makeStock({ ticker: "NET" }),
  };
  const layers = [
    { key: "cyber|Platform", themeId: "cyber", theme: "Cyber", name: "Platform", now: 98, w1: 95, w2: 94, st: "lead", holds: [{ t: "PANW" }] },
    { key: "cyber|Cloud", themeId: "cyber", theme: "Cyber", name: "Cloud", now: 94, w1: 92, w2: 90, st: "lead", holds: [{ t: "NET" }] },
  ];
  const board = buildThemeHeatBoard({ layers, stockMap, granularity: "themes" });
  assert.equal(board.cards.length, 1);
  assert.equal(board.cards[0].name, "Cyber");
  assert.equal(board.cards[0].stockCount, 2);
  assert.equal(board.cards[0].isSingleton, false);
});

test("buildThemeHeatBoard todayScore ranks Day-1 live surge above quiet multi-week leader", () => {
  const stockMap = {
    // Quiet leader: strong 20D/5D, flat/red today on light volume
    QUIET1: makeStock({ ticker: "QUIET1", change_pct: -0.4, return_1w: 9, return_1m: 28, rel_volume: 0.7, cr_pct: 35 }),
    QUIET2: makeStock({ ticker: "QUIET2", change_pct: -0.2, return_1w: 8, return_1m: 25, rel_volume: 0.8, cr_pct: 40 }),
    // Day-1 wake-up: negative 5D, surging +4% today on 2x ZVR with CR 88%
    WAKE1: makeStock({ ticker: "WAKE1", change_pct: 4.2, return_1w: -1.5, return_1m: 4, rel_volume: 2.1, cr_pct: 88 }),
    WAKE2: makeStock({ ticker: "WAKE2", change_pct: 3.6, return_1w: -0.8, return_1m: 5, rel_volume: 1.8, cr_pct: 84 }),
  };
  const layers = [
    { key: "l1", themeId: "t1", theme: "Leader", name: "Quiet Leader", now: 98, w1: 95, w2: 92, st: "lead", holds: [{ t: "QUIET1" }, { t: "QUIET2" }] },
    { key: "l2", themeId: "t2", theme: "Wakeup", name: "Day-1 Surge", now: 65, w1: 60, w2: 60, st: "lag", holds: [{ t: "WAKE1" }, { t: "WAKE2" }] },
  ];
  const board = buildThemeHeatBoard({ layers, stockMap });
  const quiet = board.cards.find((c) => c.id === "l1");
  const wake = board.cards.find((c) => c.id === "l2");
  // Multi-week Heat Score favors Quiet Leader, while todayScore strongly favors Day-1 Surge
  assert.ok(quiet.score > wake.score);
  assert.ok(wake.todayScore > quiet.todayScore);
  assert.equal(wake.volMoversToday, 2);
  assert.equal(wake.green1d, 2);
});
