import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildConfluenceScan,
  filterConfluenceMode,
} from "../src/lead/confluenceMath.js";
import { CONFLUENCE_PRESET } from "../src/lead/gotoAnalysis.js";
import {
  PEAK_LOOKBACK,
  classify,
  computeLayerDayFlow,
  computeTiers,
  withEpsRating,
} from "../src/lead/math.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function makeStock(overrides = {}) {
  return {
    ticker: "NVDA",
    company: "NVIDIA Corp",
    sector: "Technology",
    industry: "Semiconductors",
    price: 150,
    close: 150,
    open: 145,
    high: 152,
    low: 144,
    change_pct: 5.5,
    volume: 60_000_000,
    avg_volume_raw: 25_000_000,
    avg_vol_10d: 25_000_000,
    avg_dollar_vol_raw: 3_500_000_000,
    rel_volume: 2.4,
    adr20: 4.5,
    rs_rank: 96,
    eps_rating: 95,
    eps_accel: true,
    above_50ma: true,
    sma20_pct: 3.2,
    sma50_pct: 8.5,
    sma200_pct: 25.0,
    off_52w_high: -2.0,
    market_cap_raw: 3_000_000_000_000,
    last_bar_date: "2026-12-04",
    two_day_tight: 1,
    ...overrides,
  };
}

test("buildConfluenceScan scores dual-engine APEX setup higher than single-engine or lagging group", () => {
  const leadLayer = {
    key: "ai|Compute Silicon",
    themeId: "ai",
    theme: "AI Infra",
    name: "Compute Silicon",
    st: "lead",
    now: 94,
    w1: 86,
    w2: 90, // v1 = +8, v0 = -4 -> ROC2 = +12 (inflect!)
    today: 2.8,
    dayFlow: { today: 2.8, pctUp: 85, surging: true, surgeScore: 82 },
  };
  const lagLayer = {
    key: "util|Regulated Utilities",
    themeId: "util",
    theme: "Utilities",
    name: "Regulated Utilities",
    st: "lag",
    now: 30,
    w1: 31,
    w2: 32,
    today: 0.1,
    dayFlow: { today: 0.1, pctUp: 50, surging: false, surgeScore: 20 },
  };

  const s1 = makeStock({ ticker: "NVDA" });
  const s2 = makeStock({ ticker: "AVGO", price: 210, close: 210, change_pct: 4.8, two_day_tight: 0 });
  const s3 = makeStock({ ticker: "UTIL1", sector: "Utilities", industry: "Utilities", rs_rank: 72, change_pct: 4.5, two_day_tight: 0 });

  const stockMap = { NVDA: s1, AVGO: s2, UTIL1: s3 };
  const tickerLayer = { NVDA: leadLayer, AVGO: leadLayer, UTIL1: lagLayer };
  const tiers = { leaders: new Set(["NVDA", "AVGO"]), emerging: new Set() };

  const res = buildConfluenceScan({
    stockMap,
    layers: [leadLayer, lagLayer],
    tickerLayer,
    tiers,
    opts: { excludeRollover: true, noHealth: false },
  });

  const nvda = res.rows.find((r) => r.t === "NVDA");
  const avgo = res.rows.find((r) => r.t === "AVGO");
  const util = res.rows.find((r) => r.t === "UTIL1");

  assert.ok(nvda, "NVDA should qualify");
  assert.ok(avgo, "AVGO should qualify");
  assert.equal(nvda.isDualConfluence, true);
  assert.equal(nvda.conviction, "APEX");
  assert.ok(nvda.score >= 70, `Expected NVDA score >= 70, got ${nvda.score}`);
  assert.ok(nvda.tailwindPts > 0 && nvda.setupPts > 0);
  assert.ok(nvda.signals.some((s) => s.id === "LEAD_LAYER"));
  assert.ok(nvda.signals.some((s) => s.id === "ROC2_INFLECT"));
  assert.ok(nvda.signals.some((s) => s.id === "LAYER_FLOW"));
  assert.ok(nvda.signals.some((s) => s.id === "CLUSTER"));

  if (util) {
    assert.ok(nvda.score > util.score, "Dual-engine leader must outscore lagging-group breakout");
    assert.equal(util.isDualConfluence, false);
  }

  assert.equal(res.clusters.length, 1);
  assert.equal(res.clusters[0].layer, "Compute Silicon");
  assert.equal(res.clusters[0].count, 2);
});

test("buildConfluenceScan excludes rolling-over ROC² layers by default and flags/penalizes when included", () => {
  const rolloverLayer = {
    key: "semi|Memory",
    themeId: "semi",
    theme: "Semiconductors",
    name: "Memory",
    st: "weak",
    now: 65,
    w1: 80,
    w2: 75, // v1 = -15, v0 = +5 -> ROC2 = -20 (rollover!)
    today: -0.5,
    dayFlow: { today: -0.5, pctUp: 30, surging: false },
  };
  const s = makeStock({ ticker: "MU" });
  const stockMap = { MU: s };
  const tickerLayer = { MU: rolloverLayer };

  const strict = buildConfluenceScan({
    stockMap,
    layers: [rolloverLayer],
    tickerLayer,
    opts: { excludeRollover: true },
  });
  assert.equal(strict.rows.length, 0);
  assert.equal(strict.counts.rolloverExcluded, 1);

  const permissive = buildConfluenceScan({
    stockMap,
    layers: [rolloverLayer],
    tickerLayer,
    opts: { excludeRollover: false, minScore: 0 },
  });
  assert.equal(permissive.rows.length, 1);
  assert.ok(permissive.rows[0].signals.some((sig) => sig.id === "ROC2_ROLLOVER"));
});

test("filterConfluenceMode filters dual, apex, breakout, coiled, and all accurately", () => {
  const rows = [
    { t: "A", isDualConfluence: true, conviction: "APEX", isBreakout: true, isCoiled: false, tailwindCount: 3 },
    { t: "B", isDualConfluence: true, conviction: "HIGH", isBreakout: false, isCoiled: true, tailwindCount: 2 },
    { t: "C", isDualConfluence: false, conviction: "WATCH", isBreakout: true, isCoiled: false, tailwindCount: 0 },
  ];
  assert.deepEqual(filterConfluenceMode(rows, "dual").map((r) => r.t), ["A", "B"]);
  assert.deepEqual(filterConfluenceMode(rows, "apex").map((r) => r.t), ["A"]);
  assert.deepEqual(filterConfluenceMode(rows, "breakout").map((r) => r.t), ["A"]);
  assert.deepEqual(filterConfluenceMode(rows, "coiled").map((r) => r.t), ["B"]);
  assert.deepEqual(filterConfluenceMode(rows, "all").map((r) => r.t), ["A", "B", "C"]);
});

test("smoke test against real public/dashboard_data.json produces ranked dual-engine confluence setups", () => {
  const dash = JSON.parse(fs.readFileSync(path.join(ROOT, "public/dashboard_data.json"), "utf8"));
  const rot = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/rs_rotation.json"), "utf8"));
  const hist = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/rank_history.json"), "utf8"));
  const chain = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/chain_layers.json"), "utf8"));

  const rawMap = Object.fromEntries(dash.stocks.map((s) => [s.ticker, s]));
  const stockMap = withEpsRating(rawMap);
  const members = Object.fromEntries(chain.map((c) => [`${c.themeId}|${c.layer}`, c.tickers || []]));
  const peakDates = Object.keys(hist).sort().slice(-PEAK_LOOKBACK);
  const layers = rot.layers.map((l) => {
    const key = `${l.themeId}|${l.name}`;
    const tks = members[key] || (l.holds || []).map((x) => x.t);
    const ph = peakDates.map((d) => hist?.[d]?.layers?.[key] ?? null);
    const { st, peak } = classify(l, ph.length ? ph : [l.now, l.w1, l.m1]);
    const dayFlow = computeLayerDayFlow(tks, stockMap, { isLive: false, volFrac: 1 });
    return { ...l, key, tks, hist: ph, st, peak, today: dayFlow.today, dayFlow };
  });
  const tickerLayer = {};
  const stPri = { lead: 3, emerg: 2, weak: 1, lag: 0, brk: -1 };
  for (const l of layers) {
    for (const t of l.tks) {
      const prev = tickerLayer[t];
      if (!prev || stPri[l.st] > stPri[prev.st] || (stPri[l.st] === stPri[prev.st] && l.now > prev.now)) {
        tickerLayer[t] = l;
      }
    }
  }
  const tiers = computeTiers(stockMap, tickerLayer);

  const res = buildConfluenceScan({ stockMap, layers, tickerLayer, tiers, themes: dash.themes || [] });
  assert.ok(res.rows.length > 0, "Expected real data to produce confluence setups");
  assert.ok(res.counts.dual > 0, "Expected dual-engine hits in real data");
  assert.ok(res.clusters.length > 0, "Expected confluence theme/layer clusters in real data");
  for (let i = 1; i < res.rows.length; i++) {
    assert.ok(res.rows[i - 1].score >= res.rows[i].score, "Rows must be sorted by confluence score descending");
  }
  assert.equal(CONFLUENCE_PRESET.onlyConfluence, true);
  assert.deepEqual(CONFLUENCE_PRESET.defaultSort, { k: "confluence", d: -1 });
});

test("buildConfluenceScan scores live vcsByTicker signals (VCS BO, VCS 80+, VCS 65) and qualifies 80+ as coiled", () => {
  const leadLayer = {
    key: "ai|Power Grid",
    themeId: "ai",
    theme: "AI Infra",
    name: "Power Grid",
    st: "lead",
    now: 92,
    w1: 84,
    w2: 88, // ROC2 = +12 (inflect)
    today: 2.0,
    dayFlow: { today: 2.0, pctUp: 80, surging: true, surgeScore: 78 },
  };

  // Quiet leader fixture that does NOT trigger Breakout, GoTo, 2DT, Early, or Pullback on its own,
  // keeping setupPts well below the 55 cap so exact VCS point deltas are verifiable.
  const quietBase = (ticker, extra = {}) => makeStock({
    ticker,
    price: 100,
    close: 100,
    open: 101,
    high: 101.5,
    low: 99,
    change_pct: -0.2,
    rel_volume: 0.85,
    volume: 20_000_000,
    avg_vol_10d: 25_000_000,
    avg_volume_raw: 25_000_000,
    rs_rank: 82,
    eps_rating: 70,
    eps_accel: false,
    sma20_pct: 4.5,
    sma50_pct: 12.0,
    off_52w_high: -14.0,
    two_day_tight: 0,
    ...extra,
  });

  const stockMap = {
    BASE: quietBase("BASE"),
    VBO: quietBase("VBO"),
    V80: quietBase("V80"),
    V65: quietBase("V65"),
    VEXP: quietBase("VEXP"),
  };
  const tickerLayer = {
    BASE: leadLayer,
    VBO: leadLayer,
    V80: leadLayer,
    V65: leadLayer,
    VEXP: leadLayer,
  };

  const vcsByTicker = new Map([
    ["VBO", { ok: true, score: 83.4, isHigherLow: true, daysTight: 6, range: { breakoutConfirmed: true } }],
    ["V80", { ok: true, score: 86.2, isHigherLow: true, daysTight: 8, range: { breakoutConfirmed: false } }],
    ["V65", { ok: true, score: 65.4, isHigherLow: true, daysTight: 2, range: { breakoutConfirmed: false } }],
    ["VEXP", { ok: true, score: 42.0, isHigherLow: true, daysTight: 0, range: { breakoutConfirmed: false } }],
  ]);

  const res = buildConfluenceScan({
    stockMap,
    layers: [leadLayer],
    tickerLayer,
    vcsByTicker,
    opts: { minScore: 0 },
  });

  const byT = Object.fromEntries(res.rows.map((r) => [r.t, r]));
  assert.ok(byT.BASE && byT.VBO && byT.V80 && byT.V65 && byT.VEXP);

  // Baseline without VCS
  assert.equal(byT.BASE.vcsScore, null);
  assert.equal(byT.BASE.vcsZone, null);
  assert.equal(byT.BASE.isCoiled, false);

  // VCS BO: +8 setup pts, green pill "🗜 VCS BO"
  assert.equal(byT.VBO.setupPts, byT.BASE.setupPts + 8);
  assert.equal(byT.VBO.vcsScore, 83.4);
  assert.equal(byT.VBO.vcsZone, "critical");
  const boSig = byT.VBO.signals.find((s) => s.id === "vcs_bo");
  assert.ok(boSig);
  assert.equal(boSig.group, "setup");
  assert.equal(boSig.label, "🗜 VCS BO");
  assert.equal(boSig.tone, "green");
  assert.equal(boSig.pts, 8);

  // VCS 80+: +6 setup pts, green pill "🗜 VCS 80+", qualifies as isCoiled (Pre-Breakout)
  assert.equal(byT.V80.setupPts, byT.BASE.setupPts + 6);
  assert.equal(byT.V80.vcsScore, 86.2);
  assert.equal(byT.V80.vcsZone, "critical");
  assert.equal(byT.V80.isCoiled, true);
  assert.equal(byT.V80.isDualConfluence, true);
  const s80 = byT.V80.signals.find((s) => s.id === "vcs80");
  assert.ok(s80);
  assert.equal(s80.group, "setup");
  assert.equal(s80.label, "🗜 VCS 80+");
  assert.equal(s80.tone, "green");
  assert.equal(s80.pts, 6);
  assert.ok(filterConfluenceMode(res.rows, "coiled").some((r) => r.t === "V80"));

  // VCS 65: +3 setup pts, cyan pill "🗜 VCS 65", NOT coiled
  assert.equal(byT.V65.setupPts, byT.BASE.setupPts + 3);
  assert.equal(byT.V65.vcsScore, 65.4);
  assert.equal(byT.V65.vcsZone, "developing");
  assert.equal(byT.V65.isCoiled, false);
  const s65 = byT.V65.signals.find((s) => s.id === "vcs60");
  assert.ok(s65);
  assert.equal(s65.group, "setup");
  assert.equal(s65.label, "🗜 VCS 65");
  assert.equal(s65.tone, "cyan");
  assert.equal(s65.pts, 3);

  // Expansion (<60): 0 pts, no VCS signal, zone="expansion"
  assert.equal(byT.VEXP.setupPts, byT.BASE.setupPts);
  assert.equal(byT.VEXP.vcsScore, 42);
  assert.equal(byT.VEXP.vcsZone, "expansion");
  assert.equal(byT.VEXP.signals.some((s) => s.id.startsWith("vcs")), false);

  // counts.vcsCritical counts rows with vcsScore >= 80 (VBO + V80)
  assert.equal(res.counts.vcsCritical, 2);
});

test("buildConfluenceScan supports EOD s.vcs_score fallback, plain-object vcsByTicker, and lower-low / buyout-pin safety", () => {
  const leadLayer = {
    key: "ai|Optical",
    themeId: "ai",
    theme: "AI Infra",
    name: "Optical",
    st: "lead",
    now: 90,
    w1: 82,
    w2: 86,
    today: 1.8,
    dayFlow: { today: 1.8, pctUp: 75, surging: true, surgeScore: 72 },
  };

  const makeQuiet = (ticker, extra = {}) => makeStock({
    ticker,
    price: 100,
    close: 100,
    open: 101,
    high: 101.5,
    low: 99,
    change_pct: -0.2,
    rel_volume: 0.85,
    volume: 20_000_000,
    avg_vol_10d: 25_000_000,
    avg_volume_raw: 25_000_000,
    rs_rank: 82,
    eps_rating: 70,
    eps_accel: false,
    sma20_pct: 4.5,
    sma50_pct: 12.0,
    off_52w_high: -14.0,
    two_day_tight: 0,
    ...extra,
  });

  const stockMap = {
    BASE: makeQuiet("BASE"),
    EOD80: makeQuiet("EOD80", { vcs_score: 84 }),
    EOD65: makeQuiet("EOD65", { vcs_score: 68 }),
    LOWLOW: makeQuiet("LOWLOW", { vcs_score: 88 }),
    // Deal-pinned stock (5d ADR < 1.5 near 52w high and < 0.5x normal ADR) with inflated vcs_score
    PINNED: makeQuiet("PINNED", { adr5: 0.9, adr_pct: 4.5, adr20: 4.0, off_52w_high: -0.8, vcs_score: 94 }),
  };

  const tickerLayer = Object.fromEntries(Object.keys(stockMap).map((t) => [t, leadLayer]));

  // Pass pre-scored rows via allScored so PINNED enters buildConfluenceScan directly and tests pinReason(s) guard
  const allScored = Object.values(stockMap).map((s) => ({
    ticker: s.ticker,
    company: s.company,
    theme: leadLayer.theme,
    layer: leadLayer.name,
    price: s.close,
    chg: s.change_pct,
    zvr: s.rel_volume,
    cr: 40,
    rs: s.rs_rank,
    eps: s.eps_rating,
    epsAccel: false,
    adr: s.adr20,
    off52: s.off_52w_high,
    avgDollarVol: s.avg_dollar_vol_raw,
    isBreakout: false,
    breakoutTypes: [],
  }));

  // Plain-object vcsByTicker (not Map) testing lower-low block on LOWLOW & buyout-pin block on PINNED
  const vcsByTicker = {
    LOWLOW: { score: 88, isHigherLow: false, breakoutConfirmed: false },
    PINNED: { score: 94, isHigherLow: true, breakoutConfirmed: true },
  };

  const res = buildConfluenceScan({
    stockMap,
    layers: [leadLayer],
    tickerLayer,
    allScored,
    vcsByTicker,
    opts: { minScore: 0 },
  });

  const byT = Object.fromEntries(res.rows.map((r) => [r.t, r]));

  // EOD fallback: 84 -> +6 pts, vcs80, coiled, critical
  assert.equal(byT.EOD80.setupPts, byT.BASE.setupPts + 6);
  assert.equal(byT.EOD80.vcsScore, 84);
  assert.equal(byT.EOD80.vcsZone, "critical");
  assert.equal(byT.EOD80.isCoiled, true);
  assert.ok(byT.EOD80.signals.some((s) => s.id === "vcs80" && s.label === "🗜 VCS 80+"));

  // EOD fallback: 68 -> +3 pts, vcs60, not coiled, developing
  assert.equal(byT.EOD65.setupPts, byT.BASE.setupPts + 3);
  assert.equal(byT.EOD65.vcsScore, 68);
  assert.equal(byT.EOD65.vcsZone, "developing");
  assert.equal(byT.EOD65.isCoiled, false);
  assert.ok(byT.EOD65.signals.some((s) => s.id === "vcs60" && s.label === "🗜 VCS 68"));

  // Lower-low safety: score 88 with isHigherLow: false gets NO VCS setup points, NO signal, NOT coiled
  assert.equal(byT.LOWLOW.setupPts, byT.BASE.setupPts);
  assert.equal(byT.LOWLOW.vcsScore, 88);
  assert.equal(byT.LOWLOW.vcsZone, "critical");
  assert.equal(byT.LOWLOW.isCoiled, false);
  assert.equal(byT.LOWLOW.signals.some((s) => s.id.startsWith("vcs")), false);

  // Buyout-pin safety: pinReason(s) excludes PINNED from VCS scoring & critical count
  assert.equal(byT.PINNED.setupPts, byT.BASE.setupPts);
  assert.equal(byT.PINNED.vcsScore, null);
  assert.equal(byT.PINNED.vcsZone, null);
  assert.equal(byT.PINNED.isCoiled, false);
  assert.equal(byT.PINNED.signals.some((s) => s.id.startsWith("vcs")), false);

  // counts.vcsCritical includes EOD80 and LOWLOW (vcsScore >= 80), excludes PINNED
  assert.equal(res.counts.vcsCritical, 2);
});
