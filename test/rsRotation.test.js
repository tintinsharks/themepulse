import test from "node:test";
import assert from "node:assert/strict";
import {
  RS_W,
  rsScore,
  computeLayerDayFlow,
  computeDruckenmillerRoc2,
  computeLiveLayerHeat,
  computeTiers,
  scoreZangerCandidate,
  scoreAPlusSetup,
  smoothEmaSeries,
} from "../src/lead/math.js";
import { scoreNextLeader } from "../src/lead/nextLeadersMath.js";
import {
  DEFAULT_GOTO_EXCLUDED,
  DEFAULT_GOTO_PRESET,
  resolveExcludedThemes,
  filterGoToCandidates,
  buildGoToBriefingAnalysis,
  isRowPullback50,
  isLayerRoc2Rollover,
} from "../src/lead/gotoAnalysis.js";

const SAT = new Date("2026-11-21T18:00:00Z");

test("RS_W rebalances from 1m whipsaw toward 3m/6m persistence", () => {
  assert.deepEqual(RS_W, [
    ["return_3m", 0.35],
    ["return_6m", 0.25],
    ["return_1m", 0.20],
    ["return_1y", 0.20],
  ]);
  const weightSum = RS_W.reduce((s, [, w]) => s + w, 0);
  assert.ok(Math.abs(weightSum - 1.0) < 1e-12);

  // Sustained 3m/6m leader outranks a 1m whipsaw spike with the same arithmetic mean return
  const persistent = rsScore({ return_1m: 5, return_3m: 35, return_6m: 45, return_1y: 35 }, 1);
  const whipsaw = rsScore({ return_1m: 45, return_3m: 15, return_6m: 25, return_1y: 35 }, 1);
  assert.ok(persistent > whipsaw, `expected persistent (${persistent}) > whipsaw (${whipsaw})`);
  assert.ok(Math.abs(rsScore({ return_1m: 10, return_3m: 20, return_6m: 30, return_1y: 40 }, 1) - 24.5) < 1e-9);
});

test("computeLayerDayFlow computes medRvol, excessChg, and dispersion while resisting mega-cap skew", () => {
  // 4 regular members at 1.0x RVOL ($20M avgDv) + 1 mega-cap (NVDA) at 4.0x RVOL ($10B avgDv)
  const sm = {
    S1: { close: 20, change_pct: 1.0, avg_dollar_vol_raw: 20e6, rel_volume: 1.0 },
    S2: { close: 25, change_pct: 1.5, avg_dollar_vol_raw: 20e6, rel_volume: 1.1 },
    S3: { close: 30, change_pct: 2.0, avg_dollar_vol_raw: 20e6, rel_volume: 0.9 },
    S4: { close: 40, change_pct: 2.5, avg_dollar_vol_raw: 20e6, rel_volume: 1.0 },
    NVDA: { close: 140, change_pct: 7.0, avg_dollar_vol_raw: 10e9, rel_volume: 4.0 },
  };
  const flow = computeLayerDayFlow(["S1", "S2", "S3", "S4", "NVDA"], sm, { isLive: false, spyChg: 0.8 });

  // Legacy fields preserved
  assert.equal(flow.today, 2.0);
  assert.equal(flow.green, 5);
  assert.equal(flow.n, 5);
  assert.equal(flow.pctGreen, 100);
  assert.ok(flow.rvol > 3.9, `aggregate dollar-weighted rvol should reflect mega-cap skew, got ${flow.rvol}`);

  // New fields: median member RVOL stays ~1.0x despite NVDA 4.0x skew
  assert.equal(flow.medRvol, 1.0);
  // SPY-excess return: 2.0 - 0.8 = +1.2%
  assert.equal(flow.excessChg, 1.2);
  // Leader vs median dispersion: 7.0 - 2.0 = +5.0%
  assert.equal(flow.dispersion, 5.0);

  // Without spyChg, excessChg is null
  const noSpy = computeLayerDayFlow(["S1", "S2", "S3", "S4", "NVDA"], sm, { isLive: false });
  assert.equal(noSpy.excessChg, null);
  assert.equal(noSpy.medRvol, 1.0);
  assert.equal(noSpy.dispersion, 5.0);

  // Live intraday pace-adjusted medRvol
  const liveMap = {
    A: { close: 100, px_live: 104, vol_live: 10e6, chg_live: 4.0, avg_dollar_vol_raw: 1e9 }, // 1.04B / 0.5B = 2.08x
    B: { close: 50, px_live: 51, vol_live: 5e6, chg_live: 2.0, avg_dollar_vol_raw: 5e8 },    // 0.255B / 0.25B = 1.02x
    C: { close: 50, px_live: 50, vol_live: 5e6, chg_live: 0.0, avg_dollar_vol_raw: 5e8 },    // 0.25B / 0.25B = 1.00x
  };
  const liveFlow = computeLayerDayFlow(["A", "B", "C"], liveMap, { isLive: true, volFrac: 0.5, spyChg: -0.5 });
  assert.equal(liveFlow.medRvol, 1.02);
  assert.equal(liveFlow.excessChg, 2.5);
  assert.equal(liveFlow.dispersion, 2.0);
});

test("negative-backtest emerg boost is removed in computeTiers, scoreZangerCandidate, scoreAPlusSetup, and scoreNextLeader", () => {
  // 1. computeTiers: RS 82 near high qualifies for emerging tier ONLY in a `lead` layer, NOT `emerg`
  const stockMap = {
    IN_LEAD: { ticker: "IN_LEAD", close: 50, avg_dollar_vol_raw: 50e6, above_50ma: true, rs_rank: 82, off_52w_high: -4, adr20: 4 },
    IN_EMERG: { ticker: "IN_EMERG", close: 50, avg_dollar_vol_raw: 50e6, above_50ma: true, rs_rank: 82, off_52w_high: -4, adr20: 4 },
  };
  const tiers = computeTiers(stockMap, {
    IN_LEAD: { st: "lead" },
    IN_EMERG: { st: "emerg" },
  });
  assert.equal(tiers.emerging.has("IN_LEAD"), true);
  assert.equal(tiers.emerging.has("IN_EMERG"), false);

  // 2. scoreZangerCandidate: `emerg` gets 0 layer pts (same as `lag`) while `lead` keeps +15 pts
  const baseStock = {
    ticker: "ACME",
    company: "Acme Corp",
    avg_dollar_vol_raw: 80e6,
    avg_vol_10d: 1_000_000,
    above_50ma: true,
    rs_rank: 84,
    eps_rating: 80,
    adr20: 4.5,
    off_52w_high: -3.0,
  };
  const q = { price: 50, previousClose: 48.2, dayHigh: 50.2, dayLow: 48.0, change: 3.7, volume: 2_400_000 };

  const inLead = scoreZangerCandidate({ s: baseStock, q, layer: { theme: "Cyber", name: "Ops", st: "lead", now: 92 }, tier: null, profiles: null, now: SAT });
  const inEmerg = scoreZangerCandidate({ s: baseStock, q, layer: { theme: "Cyber", name: "Ops", st: "emerg", now: 78 }, tier: null, profiles: null, now: SAT });
  const inLag = scoreZangerCandidate({ s: baseStock, q, layer: { theme: "Cyber", name: "Ops", st: "lag", now: 40 }, tier: null, profiles: null, now: SAT });

  assert.equal(inEmerg.score, inLag.score, "emerg layer must not receive positive score boost over lag");
  assert.ok(inLead.score - inEmerg.score >= 15, `lead should beat emerg by at least 15 pts (got ${inLead.score} vs ${inEmerg.score})`);
  assert.equal(inLead.breakoutTypes.includes("ZANGER"), true);
  assert.equal(inEmerg.breakoutTypes.includes("ZANGER"), false, "emerg layer should not satisfy Zanger inStrongLayer requirement for RS < 90");

  // 3. scoreAPlusSetup: `emerg` gets 0 layer pts (same as `lag`) while `lead` gets +3 pts
  const rowBase = { ticker: "ACME", chg: 3.5, fromOpen: 2.5, zvr: 2.0, adr: 4.0, cr: 85, rs: 85, emaStack: true, isFresh: true, ppCount: 2, breakoutTypes: [] };
  const apLead = scoreAPlusSetup({ ...rowBase, layerStatus: "lead" });
  const apEmerg = scoreAPlusSetup({ ...rowBase, layerStatus: "emerg" });
  const apLag = scoreAPlusSetup({ ...rowBase, layerStatus: "lag" });
  assert.equal(apEmerg.score, apLag.score);
  assert.equal(apLead.score - apEmerg.score, 3);

  // 4. scoreNextLeader: `emerg` (even with now >= 75) gets no groupLeading boost; `lead` keeps +3 pts
  const nlStock = {
    ticker: "NEXT",
    close: 42.5,
    avg_dollar_vol_raw: 65e6,
    adr20: 4.5,
    adr5: 3.1,
    off_52w_high: -4.2,
    sma20_pct: 2.1,
    tt_mask: 127,
    rs_rank: 90,
    eps_rating: 85,
    base_weeks: 5,
    base_pos_pct: 75,
    pullback_vol_ratio: 0.70,
    pp_count_30d: 2,
    udv20: 1.4,
  };
  const nlLead = scoreNextLeader({}, nlStock, { now: 90, st: "lead" }, SAT);
  const nlEmerg = scoreNextLeader({}, nlStock, { now: 78, st: "emerg" }, SAT);
  const nlLag = scoreNextLeader({}, nlStock, { now: 40, st: "lag" }, SAT);

  assert.equal(nlLead.details.groupLeading, true);
  assert.equal(nlEmerg.details.groupLeading, false);
  assert.equal(nlLag.details.groupLeading, false);
  assert.equal(nlEmerg.score, nlLag.score);
  assert.equal(nlLead.score - nlEmerg.score, 3);
});

test("resolveExcludedThemes dynamically un-excludes leading / RS>=85 cyclical themes and respects dynamicRotation flag", () => {
  // Energy achieves `lead` status, Industrials achieves median RS >= 85, Materials is only `emerg` with RS 74
  const themes = [
    { theme: "Energy", st: "lead", now: 91, stats: { rsMed: 82 } },
    { theme: "Industrials", st: "weak", now: 82, stats: { rsMed: 86 } },
    { theme: "Materials", st: "emerg", now: 76, stats: { rsMed: 74 } },
    { theme: "Financials", st: "lead", now: 89, stats: { rsMed: 84 } },
  ];

  const { excluded, unexcluded } = resolveExcludedThemes(DEFAULT_GOTO_PRESET, { themes });
  assert.equal(excluded.has("Energy"), false);
  assert.equal(excluded.has("Industrials"), false);
  assert.equal(excluded.has("Financials"), false);
  assert.equal(excluded.has("Financial Services"), false, "Financial Services alias should un-exclude with Financials");
  assert.equal(excluded.has("Materials"), true, "unconfirmed emerg Materials with RS < 85 stays excluded");
  assert.equal(excluded.has("Utilities"), true);
  assert.ok(unexcluded.includes("Energy"));
  assert.ok(unexcluded.includes("Industrials"));

  // Layer-only signal (e.g. Defense or Materials layers achieving median RS >= 85)
  const customPreset = { ...DEFAULT_GOTO_PRESET, excludedThemes: [...DEFAULT_GOTO_EXCLUDED, "Defense"] };
  const fromLayers = resolveExcludedThemes(customPreset, {
    layers: [
      { theme: "Defense", name: "Aerospace + Defense", st: "lead", now: 93, stats: { rsMed: 88 } },
      { theme: "Materials", name: "Copper", st: "lead", now: 90, stats: { rsMed: 87 } },
    ],
  });
  assert.equal(fromLayers.excluded.has("Defense"), false);
  assert.equal(fromLayers.excluded.has("Materials"), false);
  assert.equal(fromLayers.excluded.has("Basic Materials"), false);

  // Opt-out via preset.dynamicRotation === false keeps all exclusions intact
  const staticRes = resolveExcludedThemes({ ...DEFAULT_GOTO_PRESET, dynamicRotation: false }, { themes });
  assert.equal(staticRes.excluded.has("Energy"), true);
  assert.equal(staticRes.excluded.has("Industrials"), true);
  assert.deepEqual(staticRes.unexcluded, []);

  // Integration with filterGoToCandidates & buildGoToBriefingAnalysis
  const candidates = [
    { ticker: "VLO", theme: "Energy", layer: "Refining", layerStatus: "lead", off52: -3, isFresh: true, avgDollarVol: 400e6, adr: 4.2, chg: 4.5, fromOpen: 3.1, zvr: 2.3, cr: 92, rs: 91, breakoutTypes: ["SB4%"], isBreakout: true, qualifiesZanger: true },
    { ticker: "NEE", theme: "Utilities", layer: "Power", layerStatus: "lag", off52: -4, isFresh: true, avgDollarVol: 250e6, adr: 4.0, chg: 3.0, fromOpen: 2.0, zvr: 1.8, cr: 88, rs: 78, breakoutTypes: [], isBreakout: false, qualifiesZanger: false },
  ];

  // Without rotation metadata -> Energy excluded as before
  assert.deepEqual(filterGoToCandidates(candidates, { preset: DEFAULT_GOTO_PRESET }).map((r) => r.ticker), []);
  // With Energy leading -> VLO admitted while lagging Utilities stays excluded
  assert.deepEqual(filterGoToCandidates(candidates, { preset: DEFAULT_GOTO_PRESET, themes }).map((r) => r.ticker), ["VLO"]);

  const analysis = buildGoToBriefingAnalysis({ allScored: candidates, preset: DEFAULT_GOTO_PRESET, themes });
  assert.deepEqual(analysis.leaders.map((r) => r.ticker), ["VLO"]);
  assert.ok(analysis.unexcludedThemes.includes("Energy"));
});

test("smoothEmaSeries dampens single-day small-layer breadth whipsaw", () => {
  // 4-stock layer alternating 50% / 75% every day (25-pt raw whipsaw)
  const raw = [50, 75, 50, 75, 50, 75, 50];
  const sm = smoothEmaSeries(raw, 5);
  assert.equal(sm.length, raw.length);
  assert.equal(sm[0], null);
  assert.equal(sm[3], null);
  assert.ok(sm[4] != null && sm[5] != null && sm[6] != null);
  // Single-day EMA step should be far smaller than the raw 25-point swing
  assert.ok(Math.abs(sm[5] - sm[4]) < 10, `expected smoothed swing < 10 pts, got ${Math.abs(sm[5] - sm[4])}`);
  assert.ok(Math.abs(sm[6] - sm[5]) < 10, `expected smoothed swing < 10 pts, got ${Math.abs(sm[6] - sm[5])}`);
});

test("computeDruckenmillerRoc2 computes 2nd derivative (acceleration) and regime classifications", () => {
  // Inflecting up: w2 62 -> w1 51 (-11) -> now 82 (+31) => ROC² = +42
  const inflect = computeDruckenmillerRoc2({ now: 82, w1: 51, w2: 62 });
  assert.equal(inflect.v0, -11);
  assert.equal(inflect.v1, 31);
  assert.equal(inflect.roc2, 42);
  assert.equal(inflect.regime, "inflect");
  assert.equal(inflect.mark, "↗");

  // Accelerating: w2 38 -> w1 51 (+13) -> now 85 (+34) => ROC² = +21
  const accel = computeDruckenmillerRoc2({ now: 85, w1: 51, w2: 38 });
  assert.equal(accel.roc2, 21);
  assert.equal(accel.regime, "accel");
  assert.equal(accel.mark, "▲");

  // Rolling over: w2 76 -> w1 83 (+7) -> now 52 (-31) => ROC² = -38
  const rollover = computeDruckenmillerRoc2({ now: 52, w1: 83, w2: 76 });
  assert.equal(rollover.roc2, -38);
  assert.equal(rollover.regime, "rollover");
  assert.equal(rollover.mark, "↘");

  // Falling back to hist when w2 is omitted
  const hist = [40, 41, 42, 43, 44, 50, 52, 55, 58, 60, 75];
  const fromHist = computeDruckenmillerRoc2({ now: 75, hist });
  assert.equal(fromHist.w2, 40);
  assert.equal(fromHist.w1, 50);
  assert.equal(fromHist.roc2, 15);
  assert.equal(fromHist.regime, "accel");
});

test("computeLiveLayerHeat detects broad live intraday surges and resists 1-stock outliers", () => {
  const layers = [
    { key: "energy|Oil Majors", themeId: "energy", theme: "Energy", name: "Oil Majors", st: "emerg", now: 64, w1: 48, w2: 52 },
    { key: "biotech|Fluke", themeId: "biotech", theme: "Healthcare", name: "Fluke", st: "lag", now: 40, w1: 40, w2: 40 },
    { key: "cons|Weak", themeId: "cons", theme: "Consumer", name: "Weak", st: "brk", now: 28, w1: 50, w2: 48 },
  ];
  const members = {
    "energy|Oil Majors": ["XOM", "CVX", "COP", "OXY"],
    "biotech|Fluke": ["F1", "F2", "F3", "F4"],
    "cons|Weak": ["W1", "W2", "W3"],
  };
  const stockMap = {
    XOM: { close: 110, change_pct: 0.1, avg_dollar_vol_raw: 800e6, avg_vol_10d: 10e6 },
    CVX: { close: 155, change_pct: 0.2, avg_dollar_vol_raw: 700e6, avg_vol_10d: 8e6 },
    COP: { close: 105, change_pct: -0.3, avg_dollar_vol_raw: 500e6, avg_vol_10d: 6e6 },
    OXY: { close: 55, change_pct: 0.0, avg_dollar_vol_raw: 300e6, avg_vol_10d: 5e6 },
    F1: { close: 20, change_pct: 0.0, avg_dollar_vol_raw: 50e6, avg_vol_10d: 2e6 },
    F2: { close: 20, change_pct: 0.0, avg_dollar_vol_raw: 50e6, avg_vol_10d: 2e6 },
    F3: { close: 20, change_pct: 0.0, avg_dollar_vol_raw: 50e6, avg_vol_10d: 2e6 },
    F4: { close: 20, change_pct: 0.0, avg_dollar_vol_raw: 50e6, avg_vol_10d: 2e6 },
    W1: { close: 40, change_pct: -2.0, avg_dollar_vol_raw: 80e6, avg_vol_10d: 2e6 },
    W2: { close: 40, change_pct: -1.5, avg_dollar_vol_raw: 80e6, avg_vol_10d: 2e6 },
    W3: { close: 40, change_pct: -0.5, avg_dollar_vol_raw: 80e6, avg_vol_10d: 2e6 },
  };
  // Intraday live quotes: Oil Majors broadly surging on 2x ZVR; Fluke has 1 stock +35% and 3 red!
  const quotes = new Map([
    ["XOM", { price: 113, change: 2.8, volume: 10e6 }],
    ["CVX", { price: 158, change: 2.2, volume: 8e6 }],
    ["COP", { price: 108, change: 3.1, volume: 6e6 }],
    ["OXY", { price: 56, change: 1.8, volume: 5e6 }],
    ["F1", { price: 27, change: 35.0, volume: 20e6 }],
    ["F2", { price: 19.8, change: -1.0, volume: 1e6 }],
    ["F3", { price: 19.7, change: -1.5, volume: 1e6 }],
    ["F4", { price: 19.9, change: -0.5, volume: 1e6 }],
  ]);
  const zvrByTicker = new Map([
    ["XOM", 2.1], ["CVX", 1.9], ["COP", 2.4], ["OXY", 1.6],
  ]);
  const breakoutSet = new Set(["XOM", "COP"]);

  const res = computeLiveLayerHeat(layers, members, stockMap, {
    quotes,
    zvrByTicker,
    breakoutSet,
    spyChg: -0.3,
    isLive: true,
    volFrac: 0.5,
  });

  // Only Oil Majors should qualify as surging; Fluke's 1-stock outlier has median -0.75% and 25% green
  assert.equal(res.surging.length, 1);
  assert.equal(res.surging[0].key, "energy|Oil Majors");
  assert.equal(res.surging[0].medChg, 2.5);
  assert.equal(res.surging[0].vsSpy, 2.8);
  assert.equal(res.surging[0].pctGreen, 100);
  assert.equal(res.surging[0].avgZvr, 2.0);
  assert.equal(res.surging[0].breakouts, 2);
  assert.equal(res.surging[0].hasLive, true);
  assert.deepEqual(res.surging[0].topMovers.map((m) => m.t), ["COP", "XOM", "CVX"]);

  const fluke = res.byKey.get("biotech|Fluke");
  assert.equal(fluke.isSurging, false);
  assert.equal(fluke.pctGreen, 25);
});

test("isRowPullback50 excludes rolling-over ROC² layers (<= -15) while keeping healthy pullbacks", () => {
  const stockMap = {
    RGR: { close: 45, above_50ma: true, sma20_pct: -0.2, off_52w_high: -6, pullback_vol_ratio: 0.85 },
    ASO: { close: 55, above_50ma: true, sma20_pct: -1.1, off_52w_high: -9, pullback_vol_ratio: 0.90 },
  };
  const tickerLayer = {
    // Healthy Defense layer: w2 64 -> w1 66 (+2) -> now 73 (+7) => ROC² = +5 (accel)
    RGR: { now: 73, w1: 66, w2: 64 },
    // Rolling-over Retail layer: w2 82 -> w1 86 (+4) -> now 64 (-22) => ROC² = -26 (rollover)
    ASO: { now: 64, w1: 86, w2: 82 },
  };
  assert.equal(isLayerRoc2Rollover(tickerLayer.RGR), false);
  assert.equal(isLayerRoc2Rollover(tickerLayer.ASO), true);
  assert.equal(isRowPullback50({ ticker: "RGR", price: 45 }, stockMap, tickerLayer), true);
  assert.equal(isRowPullback50({ ticker: "ASO", price: 55 }, stockMap, tickerLayer), false);
});
