import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildTopSetups,
  STRIKE_SECTORS,
  TWO_STRIKE_BAN,
} from "../src/lead/topSetupsMath.js";

function makeDailyBars({ count = 65, startPrice = 100, step = 1.2, wobble = 0 } = {}) {
  const bars = [];
  let px = startPrice;
  const baseMs = Date.UTC(2026, 0, 2);
  for (let i = 0; i < count; i++) {
    const d = new Date(baseMs + i * 86400000).toISOString().slice(0, 10);
    const delta = step + (wobble ? (i % 2 === 0 ? wobble : -wobble) : 0);
    px = Math.max(5, +(px + delta).toFixed(2));
    bars.push({ date: d, close: px });
  }
  return bars;
}

function makeStock(overrides = {}) {
  return {
    ticker: "NVDA",
    company: "NVIDIA Corp",
    sector: "Technology",
    market_cap_raw: 120e9,
    avg_dollar_vol_raw: 650e6,
    adr20: 4.6,
    rs_rank: 96,
    return_3m: 42,
    off_52w_high: -2.5,
    earnings_days: 35,
    close: 145,
    price: 145,
    change_pct: 2.4,
    rel_volume: 1.6,
    cr_pct: 84,
    themes: ["AI Compute"],
    ema10_lvl: 142,
    ema20_lvl: 138,
    ema50_lvl: 128,
    ...overrides,
  };
}

function makeLayer(overrides = {}) {
  return {
    name: "AI Compute",
    theme: "AI Infrastructure",
    st: "lead",
    now: 94,
    w1: 90,
    w2: 88,
    ...overrides,
  };
}

describe("topSetupsMath — exports & constants", () => {
  it("exports canonical TWO_STRIKE_BAN and STRIKE_SECTORS sets", () => {
    for (const sym of ["AXTI", "LITE", "CRSR", "MU", "HIMS"]) {
      assert.equal(TWO_STRIKE_BAN.has(sym), true);
    }
    for (const sec of ["Technology", "Consumer Cyclical", "Communication Services"]) {
      assert.equal(STRIKE_SECTORS.has(sec), true);
    }
    assert.equal(STRIKE_SECTORS.has("Basic Materials"), false);
  });
});

describe("topSetupsMath — multi-scan counting across 3 modes", () => {
  it("counts hits across Leaders, Entry Setups, and Momentum modes and filters out non-operating / pinned stocks", () => {
    const stockMap = {
      NVDA: makeStock({ ticker: "NVDA" }),
      APEX1: makeStock({ ticker: "APEX1", company: "Apex Solo Inc" }),
      MYDNA1: makeStock({ ticker: "MYDNA1", company: "MyDna Solo Inc" }),
      SOLO1: makeStock({ ticker: "SOLO1", company: "Single Scan Only", change_pct: 0.4, rel_volume: 0.9 }),
      PINNED: makeStock({ ticker: "PINNED", adr20: 0.4, adr5: 0.4 }),
      QQQ: makeStock({ ticker: "QQQ", is_etf: true, asset_type: "ETF" }),
    };

    const res = buildTopSetups({
      stockMap,
      tickerLayer: {
        NVDA: makeLayer(),
        APEX1: makeLayer(),
        MYDNA1: makeLayer(),
      },
      pre: {
        NVDA: { mydna: true, mydnaTier: "A+", nextlead: true, s20: true, m3m: "L", adr5liq: true, grnred: true },
        MYDNA1: { mydna: true, mydnaTier: "A+" },
        SOLO1: { nextlead: true },
        PINNED: { mydna: true, nextlead: true, s20: true },
        QQQ: { mydna: true, nextlead: true, s20: true },
      },
      tmlSet: new Set(["NVDA", "PINNED", "QQQ"]),
      confluenceRows: [
        { t: "NVDA", conviction: "APEX", score: 86 },
        { t: "APEX1", conviction: "APEX", score: 82 },
      ],
      atrSet: new Set(["NVDA"]),
      oneilSets: { canslim: new Set(["NVDA"]), bases: new Set(["NVDA"]) },
      adxMap: new Map([["NVDA", { score: 80 }]]),
      pivotMap: new Map([["NVDA", { state: "TRIGGERED" }]]),
      epSet: new Set(["NVDA"]),
      vcsMap: new Map([["NVDA", { score: 84 }]]),
      ohlcByTicker: {
        NVDA: makeDailyBars({ startPrice: 80, step: 1.1 }),
      },
    });

    // PINNED (buyout-pinned), QQQ (ETF), and SOLO1 (only 1 non-exception scan) are excluded
    const tickers = res.allRows.map((r) => r.t);
    assert.equal(tickers.includes("PINNED"), false);
    assert.equal(tickers.includes("QQQ"), false);
    assert.equal(tickers.includes("SOLO1"), false);

    // APEX solo & My 2026 DNA A+ solo qualify via exception gate
    assert.equal(tickers.includes("APEX1"), true);
    assert.equal(tickers.includes("MYDNA1"), true);

    // NVDA hits all 15 distinct cross-scanner buckets across all 3 modes:
    // Leaders (6): mydna, tml, confluence, atralpha, nextlead, oneil
    // Entry (5): adxcellence, pivot30, epbgu, s20, vcs
    // Momentum (4): momentum(m1m/3m/6m), adr5liq, grnred, mover
    const nvda = res.allRows.find((r) => r.t === "NVDA");
    assert.ok(nvda);
    assert.equal(nvda.scanCount, 15);
    assert.equal(nvda.modesHit, 3);
    assert.equal(nvda.isLiveMover, true);
    assert.ok(nvda.scanKeys.includes("mover"));
    assert.equal(nvda.dnaPass, true);
    assert.equal(nvda.emaStack.tier, "Leading");
    assert.equal(nvda.volConfirmed, true);
    assert.ok(nvda.factorScore.finalScore > 75);
    assert.equal(res.counts.total, 3);
    assert.equal(res.counts.dna, 3);
    assert.equal(res.counts.movingToday, 3);
    assert.equal(res.counts.dnaMovingToday, 3);
    assert.deepEqual(res.themes, ["AI Infrastructure"]);
  });
});

describe("topSetupsMath — strict AGENTS.md Institutional DNA guardrails", () => {
  it("blocks <$10B, ADR <3.5%, non-strike sectors, ER <= 10d, 2-strike bans, ROC² <= -15, and Lagging EMA", () => {
    const stockMap = {
      GOOD: makeStock({ ticker: "GOOD" }),
      SMALL: makeStock({ ticker: "SMALL", market_cap_raw: 4.5e9 }),
      SLOW: makeStock({ ticker: "SLOW", adr20: 2.4 }),
      MATL: makeStock({ ticker: "MATL", sector: "Basic Materials" }),
      HEALTH: makeStock({ ticker: "HEALTH", sector: "Healthcare" }),
      ERNEAR: makeStock({ ticker: "ERNEAR", earnings_days: 7 }),
      MU: makeStock({ ticker: "MU" }),
      LITE: makeStock({ ticker: "LITE" }),
      ROLL: makeStock({ ticker: "ROLL" }),
      LAGGING: makeStock({
        ticker: "LAGGING",
        close: 70,
        price: 70,
        ema10_lvl: 74,
        ema20_lvl: 82,
        ema50_lvl: 95,
      }),
    };

    const allTickers = Object.keys(stockMap);
    const pre = {};
    for (const t of allTickers) {
      pre[t] = { nextlead: true, grnred: true };
    }

    const res = buildTopSetups({
      stockMap,
      pre,
      tmlSet: new Set(allTickers),
      tickerLayer: {
        GOOD: makeLayer({ now: 92, w1: 88, w2: 86 }),
        ROLL: makeLayer({ name: "Rolling Theme", now: 60, w1: 72, w2: 68 }), // v1 = -12, v0 = +4 => roc2 = -16
      },
      ohlcByTicker: {
        GOOD: makeDailyBars({ startPrice: 90, step: 1.0 }),
        LAGGING: makeDailyBars({ startPrice: 160, step: -1.3 }),
      },
    });

    const byT = Object.fromEntries(res.allRows.map((r) => [r.t, r]));

    assert.equal(byT.GOOD.dnaPass, true);
    assert.deepEqual(byT.GOOD.dnaBlockers, []);

    assert.equal(byT.SMALL.dnaPass, false);
    assert.ok(byT.SMALL.dnaBlockers.includes("<$10B"));

    assert.equal(byT.SLOW.dnaPass, false);
    assert.ok(byT.SLOW.dnaBlockers.includes("ADR <3.5%"));

    assert.equal(byT.MATL.dnaPass, false);
    assert.ok(byT.MATL.dnaBlockers.includes("Basic Materials"));

    assert.equal(byT.HEALTH.dnaPass, false);
    assert.ok(byT.HEALTH.dnaBlockers.includes("Healthcare"));

    assert.equal(byT.ERNEAR.dnaPass, false);
    assert.ok(byT.ERNEAR.dnaBlockers.includes("ER ≤10d"));

    assert.equal(byT.MU.dnaPass, false);
    assert.ok(byT.MU.dnaBlockers.includes("2-Strike Ban"));

    assert.equal(byT.LITE.dnaPass, false);
    assert.ok(byT.LITE.dnaBlockers.includes("2-Strike Ban"));

    assert.equal(byT.ROLL.dnaPass, false);
    assert.ok(byT.ROLL.dnaBlockers.includes("ROC²↘"));

    assert.equal(byT.LAGGING.dnaPass, false);
    assert.equal(byT.LAGGING.emaStack.tier, "Lagging");
    assert.ok(byT.LAGGING.dnaBlockers.includes("Lagging EMA"));

    // Only GOOD passes strict DNA
    assert.deepEqual(res.dnaRows.map((r) => r.t), ["GOOD"]);
    assert.equal(res.counts.dna, 1);
    assert.equal(res.counts.total, allTickers.length);
  });
});

describe("topSetupsMath — primaryTrigger strict priority order", () => {
  it("resolves ER 0..5d > 30m TRIG/ORH_BO > Live BO > 30m ARMED > DE-PEG/EP > VCS 80+ > ROC²↘ > VOL OK > null", () => {
    const stockMap = {
      P1_ER: makeStock({ ticker: "P1_ER", earnings_days: 3, rel_volume: 2.0, cr_pct: 92 }),
      P2_TRIG: makeStock({ ticker: "P2_TRIG", earnings_days: 20, rel_volume: 2.0, cr_pct: 92 }),
      P2_ORH: makeStock({ ticker: "P2_ORH", earnings_days: 20, rel_volume: 2.0, cr_pct: 92 }),
      P2B_BO: makeStock({
        ticker: "P2B_BO",
        earnings_days: 20,
        above_50ma: true,
        avg_vol_10d: 1_000_000,
        change_pct: 4.8,
        rel_volume: 2.4,
        cr_pct: 90,
        off_52w_high: -2.0,
      }),
      P3_ARM: makeStock({ ticker: "P3_ARM", earnings_days: 20, rel_volume: 2.0, cr_pct: 92 }),
      P4_EP: makeStock({ ticker: "P4_EP", earnings_days: 20, rel_volume: 2.0, cr_pct: 92 }),
      P5_VCS: makeStock({ ticker: "P5_VCS", earnings_days: 20, rel_volume: 2.0, cr_pct: 92 }),
      P6_ROC: makeStock({ ticker: "P6_ROC", earnings_days: 20, rel_volume: 2.0, cr_pct: 92 }),
      P7_VOL: makeStock({ ticker: "P7_VOL", earnings_days: 20, rel_volume: 1.5, cr_pct: 80 }),
      P8_NONE: makeStock({ ticker: "P8_NONE", earnings_days: 20, rel_volume: 0.9, cr_pct: 55 }),
    };

    const all = Object.keys(stockMap);
    const pre = Object.fromEntries(all.map((t) => [t, { nextlead: true, s20: true }]));

    const res = buildTopSetups({
      stockMap,
      pre,
      tmlSet: new Set(all),
      // Give higher-priority candidates lower triggers too so we verify override order
      pivotMap: new Map([
        ["P1_ER", { state: "TRIGGERED" }],
        ["P2_TRIG", { state: "TRIGGERED" }],
        ["P2_ORH", { openingRange: { status: "ORH_BO" } }],
        ["P2B_BO", { state: "ARMED" }],
        ["P3_ARM", { state: "ARMED" }],
      ]),
      epSet: new Set(["P1_ER", "P2_TRIG", "P2B_BO", "P3_ARM", "P4_EP"]),
      vcsMap: new Map([
        ["P1_ER", { score: 88 }],
        ["P4_EP", { score: 85 }],
        ["P5_VCS", { score: 82 }],
        ["P6_ROC", { score: 70 }], // < 80, so ROC² rollover wins
      ]),
      tickerLayer: {
        P2B_BO: makeLayer(),
        P6_ROC: makeLayer({ name: "Rollover", now: 55, w1: 70, w2: 68 }), // v1=-15, v0=+2 => roc2=-17
      },
    });

    const byT = Object.fromEntries(res.allRows.map((r) => [r.t, r]));

    assert.equal(byT.P1_ER.primaryTrigger.label, "⚠️ ER 3d");
    assert.equal(byT.P1_ER.primaryTrigger.tone, "red");

    assert.equal(byT.P2_TRIG.primaryTrigger.label, "30m TRIG");
    assert.equal(byT.P2_TRIG.primaryTrigger.tone, "green");

    assert.equal(byT.P2_ORH.primaryTrigger.label, "30m TRIG");
    assert.equal(byT.P2_ORH.primaryTrigger.tone, "green");

    assert.equal(byT.P2B_BO.isBreakout, true);
    assert.equal(byT.P2B_BO.primaryTrigger.label, "🔥 ZANGER+SB4%");
    assert.equal(byT.P2B_BO.primaryTrigger.tone, "green");

    assert.equal(byT.P3_ARM.primaryTrigger.label, "30m ARMED");
    assert.equal(byT.P3_ARM.primaryTrigger.tone, "amber");

    assert.equal(byT.P4_EP.primaryTrigger.label, "DE-PEG / EP");
    assert.equal(byT.P4_EP.primaryTrigger.tone, "cyan");

    assert.equal(byT.P5_VCS.primaryTrigger.label, "VCS 80+");
    assert.equal(byT.P5_VCS.primaryTrigger.tone, "green");

    assert.equal(byT.P6_ROC.primaryTrigger.label, "⚠️ ROC²↘");
    assert.equal(byT.P6_ROC.primaryTrigger.tone, "red");

    assert.equal(byT.P7_VOL.primaryTrigger.label, "✅ VOL OK");
    assert.equal(byT.P7_VOL.primaryTrigger.tone, "green");

    assert.equal(byT.P8_NONE.primaryTrigger, null);
  });
});

describe("topSetupsMath — composite ranking order", () => {
  it("ranks multi-mode institutional confirmed setups cleanly above small-cap unconfirmed noise", () => {
    const stockMap = {
      INST_LEADER: makeStock({
        ticker: "INST_LEADER",
        market_cap_raw: 180e9,
        avg_dollar_vol_raw: 900e6,
        rs_rank: 98,
        return_3m: 58,
        off_52w_high: -1.0,
        rel_volume: 1.9,
        cr_pct: 91,
      }),
      MID_PARTIAL: makeStock({
        ticker: "MID_PARTIAL",
        market_cap_raw: 22e9,
        avg_dollar_vol_raw: 140e6,
        rs_rank: 91,
        return_3m: 24,
        off_52w_high: -5.5,
        rel_volume: 1.1,
        cr_pct: 62,
      }),
      SMALL_NOISE: makeStock({
        ticker: "SMALL_NOISE",
        sector: "Basic Materials",
        market_cap_raw: 1.2e9,
        avg_dollar_vol_raw: 15e6,
        adr20: 5.5,
        rs_rank: 78,
        return_3m: 12,
        off_52w_high: -14,
        rel_volume: 0.7,
        cr_pct: 32,
      }),
    };

    const res = buildTopSetups({
      stockMap,
      tickerLayer: {
        INST_LEADER: makeLayer({ now: 96, w1: 91, w2: 88 }),
        MID_PARTIAL: makeLayer({ now: 82, w1: 80, w2: 79 }),
        SMALL_NOISE: makeLayer({ name: "Metals", theme: "Commodities", st: "weak", now: 45, w1: 50, w2: 48 }),
      },
      pre: {
        INST_LEADER: { mydna: true, mydnaTier: "A+", nextlead: true, s20: true, m3m: "L", grnred: true },
        MID_PARTIAL: { nextlead: true, s20: true },
        SMALL_NOISE: { s20: true, adr5liq: true },
      },
      tmlSet: new Set(["INST_LEADER", "MID_PARTIAL"]),
      pivotMap: new Map([["INST_LEADER", { state: "TRIGGERED" }]]),
      ohlcByTicker: {
        INST_LEADER: makeDailyBars({ startPrice: 80, step: 1.4 }),
        MID_PARTIAL: makeDailyBars({ startPrice: 80, step: 0.6, wobble: 0.4 }),
        SMALL_NOISE: makeDailyBars({ startPrice: 40, step: 0.1, wobble: 1.2 }),
      },
    });

    assert.deepEqual(
      res.allRows.map((r) => r.t),
      ["INST_LEADER", "MID_PARTIAL", "SMALL_NOISE"],
    );
    assert.equal(res.allRows[0].rank, 1);
    assert.ok(res.allRows[0].rankScore > res.allRows[1].rankScore);
    assert.ok(res.allRows[1].rankScore > res.allRows[2].rankScore);
    assert.equal(res.allRows[0].dnaPass, true);
    assert.equal(res.allRows[2].dnaPass, false);
  });
});

describe("topSetupsMath — live intraday movers & Zanger/Stockbee breakouts", () => {
  it("auto-discovers fresh Zanger/Stockbee breakouts even with 0 other scans, counts movingToday, and ranks them #1 by moverScore", () => {
    const stockMap = {
      // 0 other scans — pure live Zanger + SB4% + SB$ breakout (DNA pass)
      HPQ_BO: makeStock({
        ticker: "HPQ_BO",
        company: "HP Breakout Co",
        above_50ma: true,
        avg_vol_10d: 1_000_000,
        market_cap_raw: 32e9,
        adr20: 4.1,
        rs_rank: 92,
        off_52w_high: -1.5,
        close: 42,
        price: 42,
        change_pct: 5.4,
        rel_volume: 2.6,
        cr_pct: 91,
      }),
      // 0 other scans — Stockbee 4% breakout (<$10B so non-DNA, still discovered)
      MGNI_BO: makeStock({
        ticker: "MGNI_BO",
        company: "Magnite Breakout",
        above_50ma: true,
        avg_vol_10d: 1_000_000,
        market_cap_raw: 3.2e9,
        avg_dollar_vol_raw: 45e6,
        adr20: 5.2,
        rs_rank: 78,
        off_52w_high: -12,
        close: 16,
        price: 16,
        change_pct: 4.5,
        rel_volume: 1.4,
        cr_pct: 82,
      }),
      // 0 other scans — ZVR >= 1.3x green surge (not a formal breakout, still isLiveMover)
      SURGE1: makeStock({
        ticker: "SURGE1",
        company: "Green Surge Corp",
        above_50ma: false,
        market_cap_raw: 45e9,
        adr20: 4.0,
        rs_rank: 86,
        change_pct: 2.1,
        rel_volume: 1.55,
        cr_pct: 78,
      }),
      // Multi-scan coiled leader that is quiet today (not moving today)
      COILED: makeStock({
        ticker: "COILED",
        company: "Coiled Multi-Scan Leader",
        above_50ma: true,
        market_cap_raw: 180e9,
        adr20: 4.4,
        rs_rank: 97,
        change_pct: 0.3,
        rel_volume: 0.85,
        cr_pct: 52,
      }),
      // Quiet 0-scan stock — must NOT be included
      QUIET0: makeStock({
        ticker: "QUIET0",
        company: "Quiet Unscanned",
        above_50ma: true,
        change_pct: 0.5,
        rel_volume: 0.9,
        cr_pct: 55,
      }),
    };

    const res = buildTopSetups({
      stockMap,
      tickerLayer: {
        HPQ_BO: makeLayer({ now: 95 }),
        MGNI_BO: makeLayer({ name: "AdTech", theme: "Digital Media", st: "emerg", now: 76 }),
        SURGE1: makeLayer({ now: 90 }),
        COILED: makeLayer({ now: 96 }),
      },
      // Only COILED has multi-scan hits; HPQ_BO, MGNI_BO, SURGE1 have 0 other scans!
      pre: {
        COILED: { mydna: true, mydnaTier: "A+", nextlead: true, s20: true, m3m: "L", grnred: true },
      },
      tmlSet: new Set(["COILED"]),
      vcsMap: new Map([["COILED", { score: 85 }]]),
      ohlcByTicker: {
        HPQ_BO: makeDailyBars({ startPrice: 30, step: 0.25 }),
        COILED: makeDailyBars({ startPrice: 90, step: 1.2 }),
      },
    });

    const tickers = res.allRows.map((r) => r.t);
    assert.equal(tickers.includes("HPQ_BO"), true);
    assert.equal(tickers.includes("MGNI_BO"), true);
    assert.equal(tickers.includes("SURGE1"), true);
    assert.equal(tickers.includes("COILED"), true);
    assert.equal(tickers.includes("QUIET0"), false);

    const byT = Object.fromEntries(res.allRows.map((r) => [r.t, r]));

    // Zanger + SB4% + SB$ breakout discovered with 0 prior scans
    assert.equal(byT.HPQ_BO.isLiveMover, true);
    assert.equal(byT.HPQ_BO.isBreakout, true);
    assert.ok(byT.HPQ_BO.breakoutTypes.includes("ZANGER"));
    assert.ok(byT.HPQ_BO.breakoutTypes.includes("SB4%"));
    assert.ok(byT.HPQ_BO.breakoutTypes.includes("SB$"));
    assert.deepEqual(byT.HPQ_BO.scanKeys, ["mover"]);
    assert.ok(byT.HPQ_BO.scans[0].startsWith("🔥 "));
    assert.equal(byT.HPQ_BO.primaryTrigger.label, "🔥 ZANGER+SB4%");
    assert.equal(byT.HPQ_BO.primaryTrigger.tone, "green");
    assert.equal(byT.HPQ_BO.dnaPass, true);

    // Stockbee 4% breakout (<$10B -> allRows only, not dnaRows)
    assert.equal(byT.MGNI_BO.isLiveMover, true);
    assert.equal(byT.MGNI_BO.isBreakout, true);
    assert.deepEqual(byT.MGNI_BO.breakoutTypes, ["SB4%"]);
    assert.equal(byT.MGNI_BO.primaryTrigger.label, "🔥 SB4%");
    assert.equal(byT.MGNI_BO.dnaPass, false);

    // Non-breakout green surge mover
    assert.equal(byT.SURGE1.isLiveMover, true);
    assert.equal(byT.SURGE1.isBreakout, false);
    assert.deepEqual(byT.SURGE1.breakoutTypes, []);
    assert.equal(byT.SURGE1.scans[0], "🔥 MOVER");
    assert.equal(byT.SURGE1.dnaPass, true);

    // Coiled quiet leader is NOT a live mover
    assert.equal(byT.COILED.isLiveMover, false);
    assert.equal(byT.COILED.isBreakout, false);
    assert.equal(byT.COILED.primaryTrigger.label, "VCS 80+");

    // Counts reflect movingToday (3 total: HPQ_BO, MGNI_BO, SURGE1) and dnaMovingToday (2: HPQ_BO, SURGE1)
    assert.equal(res.counts.movingToday, 3);
    assert.equal(res.counts.dnaMovingToday, 2);

    // Sorting by moverScore puts live breakouts first, then non-breakout surge, then quiet coiled leader
    const byLiveAction = [...res.allRows].sort((a, b) => b.moverScore - a.moverScore);
    assert.deepEqual(
      byLiveAction.map((r) => r.t),
      ["HPQ_BO", "MGNI_BO", "SURGE1", "COILED"],
    );
  });

  it("handles object-shaped stock.themes entries without throwing localeCompare errors", () => {
    const stockMap = {
      OBJ1: makeStock({
        ticker: "OBJ1",
        themes: [{ theme: "AI Infra", name: "Optical" }],
        change_pct: 5.1,
        rel_volume: 1.9,
        cr_pct: 84,
      }),
      OBJ2: makeStock({
        ticker: "OBJ2",
        themes: [{ label: "Cyber" }],
        change_pct: 4.6,
        rel_volume: 1.6,
        cr_pct: 80,
      }),
    };
    const res = buildTopSetups({ stockMap, tickerLayer: {} });
    assert.deepEqual(res.themes, ["AI Infra", "Cyber"]);
  });
});
