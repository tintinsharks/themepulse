import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeWilderAtr,
  computeAtrFromBars,
  computeAtrFromStock,
  rankGroupAtrStrength,
  buildAtrAlphaUniverse,
} from "../src/lead/atrStrengthMath.js";
import { PEAK_LOOKBACK, classify, withEpsRating } from "../src/lead/math.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function makeTrendBars({ count = 130, startPx = 100, dailyStep = 0.5, range = 2.0 }) {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const close = Math.max(2, startPx + i * dailyStep);
    bars.push({
      date: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
      open: close - dailyStep * 0.5,
      high: close + range * 0.5,
      low: Math.max(1, close - range * 0.5),
      close,
      volume: 1_000_000,
    });
  }
  return bars;
}

test("computeWilderAtr and computeAtrFromBars compute exact multi-horizon ATR↑Low and ATR↓High", () => {
  const bars = makeTrendBars({ count: 140, startPx: 100, dailyStep: 0.5, range: 2.0 });
  const wAtr = computeWilderAtr(bars, 14);
  assert.ok(wAtr && Math.abs(wAtr.atr - 2.0) < 0.05, `Expected Wilder ATR ~2.0, got ${wAtr?.atr}`);

  const m = computeAtrFromBars(bars);
  assert.equal(m.source, "ohlc");
  assert.ok(m.horizons["1m"].atrAboveLow > 4.0);
  assert.ok(m.horizons["3m"].atrAboveLow > m.horizons["1m"].atrAboveLow);
  assert.ok(m.horizons["6m"].atrAboveLow > m.horizons["3m"].atrAboveLow);
  // Steady uptrend closing right near high -> atrBelowHigh <= 1.0
  assert.ok(m.horizons["3m"].atrBelowHigh <= 1.0);
  assert.equal(m.horizons["3m"].isProxy, false);
});

test("rankGroupAtrStrength separates true volatility-normalized Group Alpha from noisy/lagging Weak peer", () => {
  // Alpha: smooth steady leader (+40% on tight 2% range -> high ATR↑Low)
  const alphaBars = makeTrendBars({ count: 80, startPx: 100, dailyStep: 0.5, range: 2.0 });
  // Mid1 & Mid2: moderate climb
  const mid1Bars = makeTrendBars({ count: 80, startPx: 100, dailyStep: 0.25, range: 3.0 });
  const mid2Bars = makeTrendBars({ count: 80, startPx: 100, dailyStep: 0.20, range: 3.0 });
  // Weak peer: flat / slightly drifting lower on choppy range -> tiny ATR↑Low
  const weakBars = makeTrendBars({ count: 80, startPx: 100, dailyStep: -0.1, range: 4.0 });

  const ohlcMap = new Map([
    ["ALPHA", alphaBars],
    ["MID1", mid1Bars],
    ["MID2", mid2Bars],
    ["WEAK", weakBars],
  ]);
  const stockMap = {
    ALPHA: { ticker: "ALPHA", close: 139.5, adr20: 2.0, rs_rank: 96, avg_dollar_vol_raw: 100e6 },
    MID1: { ticker: "MID1", close: 119.75, adr20: 3.0, rs_rank: 80, avg_dollar_vol_raw: 100e6 },
    MID2: { ticker: "MID2", close: 115.8, adr20: 3.0, rs_rank: 75, avg_dollar_vol_raw: 100e6 },
    WEAK: { ticker: "WEAK", close: 92.1, adr20: 4.0, rs_rank: 25, avg_dollar_vol_raw: 100e6 },
  };

  const ranked = rankGroupAtrStrength(["WEAK", "MID2", "ALPHA", "MID1"], {
    stockMap,
    ohlcMap,
    lookback: "3m",
  });

  assert.equal(ranked.rows[0].t, "ALPHA");
  assert.equal(ranked.rows[0].role, "ALPHA");
  assert.equal(ranked.rows[0].groupRank, 1);
  assert.ok(ranked.rows[0].deltaVsMed > 5);

  const weak = ranked.rows[ranked.rows.length - 1];
  assert.equal(weak.t, "WEAK");
  assert.equal(weak.role, "WEAK");
  assert.equal(weak.groupRank, 4);
  assert.ok(weak.deltaVsMed < -1);
  assert.ok(ranked.summary.spread > 10);
});

test("computeAtrFromStock computes exact 12M from lo52_lvl + adr20 and respects future pipeline lo_1m/3m/6m fields", () => {
  const s = {
    ticker: "TEST",
    close: 120,
    lo52_lvl: 80,
    hi52_lvl: 124,
    adr20: 4.0, // $4.80 ATR proxy
    lo_3m: 96,
    atr14_pct: 4.0,
  };
  const m = computeAtrFromStock(s);
  // 12M: (120 - 80) / 4.80 = 8.33 ATR; 3M: (120 - 96) / 4.80 = 5.00 ATR
  assert.equal(m.horizons["12m"].atrAboveLow, 8.33);
  assert.equal(m.horizons["12m"].isProxy, false);
  assert.equal(m.horizons["3m"].atrAboveLow, 5);
  assert.equal(m.horizons["3m"].isProxy, false);
});

test("buyout-pinned and ultra-low-ADR stocks cannot steal Group Alpha crowns or pollute universe scan", () => {
  const pinnedStock = {
    ticker: "PINNED",
    close: 100,
    lo52_lvl: 50,
    hi52_lvl: 100.2,
    adr20: 0.25, // buyout arb range -> would otherwise explode to 200 ATR
    rs_rank: 85,
    avg_dollar_vol_raw: 120e6,
  };
  const realAlpha = {
    ticker: "LEADER",
    close: 150,
    lo52_lvl: 80,
    hi52_lvl: 152,
    adr20: 3.5, // $5.25 ATR -> 13.33 ATR above low
    rs_rank: 96,
    avg_dollar_vol_raw: 150e6,
  };
  const midStock = {
    ticker: "MID",
    close: 110,
    lo52_lvl: 85,
    hi52_lvl: 120,
    adr20: 3.0,
    rs_rank: 72,
    avg_dollar_vol_raw: 80e6,
  };
  const weakStock = {
    ticker: "LAGGARD",
    close: 82,
    lo52_lvl: 78,
    hi52_lvl: 130,
    adr20: 4.0,
    rs_rank: 20,
    avg_dollar_vol_raw: 80e6,
  };
  const stockMap = {
    PINNED: pinnedStock,
    LEADER: realAlpha,
    MID: midStock,
    LAGGARD: weakStock,
  };

  const ranked = rankGroupAtrStrength(["PINNED", "LEADER", "MID", "LAGGARD"], {
    stockMap,
    lookback: "12m",
  });
  const pinRow = ranked.rows.find((r) => r.t === "PINNED");
  const leaderRow = ranked.rows.find((r) => r.t === "LEADER");
  assert.equal(pinRow.isPinned, true);
  assert.notEqual(pinRow.role, "ALPHA");
  assert.equal(leaderRow.role, "ALPHA");

  const layer = { key: "T|L", name: "Test Layer", themeName: "Test", st: "lead", now: 92, tks: ["PINNED", "LEADER", "MID", "LAGGARD"] };
  const tickerLayer = Object.fromEntries(layer.tks.map((t) => [t, layer]));
  const uni = buildAtrAlphaUniverse({ stockMap, layers: [layer], tickerLayer, lookback: "12m" });
  assert.ok(!uni.all.some((r) => r.t === "PINNED"), "PINNED should be excluded by minAdr/pinReason guardrail");
  assert.ok(uni.alphas.some((r) => r.t === "LEADER"), "LEADER should be crowned Group Alpha");
});

test("smoke test: buildAtrAlphaUniverse ranks real public/dashboard_data.json cleanly into Alphas, Power, and Weak", () => {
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
    return { ...l, key, tks, hist: ph, st, peak };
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

  const res = buildAtrAlphaUniverse({ stockMap, layers, tickerLayer, lookback: "12m" });
  assert.ok(res.all.length > 500, `Expected >500 ranked liquid equities, got ${res.all.length}`);
  assert.ok(res.alphas.length >= 10 && res.alphas.length <= 60, `Expected focused 10-60 Group Leaders, got ${res.alphas.length}`);
  // Daily market regimes vary (narrow/consolidation sessions can produce fewer RS Blue Dots or Tight Power leaders).
  assert.ok(res.bluedot.length >= 1 && res.bluedot.length <= 60, `Expected focused 1-60 RS Blue Dot × Leaders, got ${res.bluedot.length}`);
  assert.ok(res.power.length >= 5 && res.power.length <= 80, `Expected focused 5-80 Tight Power leaders, got ${res.power.length}`);
  assert.ok(res.weak.length >= 5 && res.weak.length <= 50, `Expected focused 5-50 Weak peers, got ${res.weak.length}`);
  for (let i = 1; i < res.all.length; i++) {
    assert.ok(res.all[i - 1].atrAboveLow >= res.all[i].atrAboveLow);
  }
});

test("RS Blue Dot × Group Double Tailwind stacks broad participation groups and rejects lone blue dots in weak/narrow groups", () => {
  const mk = (t, close, lo, hi, rs, s50, rslAgo) => ({
    ticker: t,
    close,
    lo52_lvl: lo,
    hi52_lvl: hi,
    adr20: 3.0,
    rs_rank: rs,
    sma50_pct: s50,
    rsl_hi_ago: rslAgo,
    avg_dollar_vol_raw: 100e6,
  });

  // Strong, broadly participating group (3/3 above 50d SMA, 2 RS Blue Dots)
  const stockMap = {
    BD_STRONG: mk("BD_STRONG", 150, 90, 152, 96, 12, 0),
    PEER_A: mk("PEER_A", 130, 95, 134, 88, 8, 2),
    PEER_B: mk("PEER_B", 118, 95, 124, 78, 5, 25),
    // Weak/narrow group (only 1/3 above 50d SMA, lagging layer) -> swimming upstream!
    BD_LONE: mk("BD_LONE", 140, 100, 144, 93, 9, 0),
    LAG_A: mk("LAG_A", 80, 78, 120, 22, -12, 90),
    LAG_B: mk("LAG_B", 76, 74, 118, 18, -15, 110),
  };

  const strongLayer = { key: "T|STRONG", name: "Strong Group", theme: "AI", st: "lead", now: 92, tks: ["BD_STRONG", "PEER_A", "PEER_B"] };
  const weakLayer = { key: "T|WEAK", name: "Weak Group", theme: "Old", st: "lag", now: 20, tks: ["BD_LONE", "LAG_A", "LAG_B"] };
  const tickerLayer = {
    BD_STRONG: strongLayer, PEER_A: strongLayer, PEER_B: strongLayer,
    BD_LONE: weakLayer, LAG_A: weakLayer, LAG_B: weakLayer,
  };

  const res = buildAtrAlphaUniverse({
    stockMap,
    layers: [strongLayer, weakLayer],
    tickerLayer,
    lookback: "12m",
  });

  const bdRow = res.bluedot.find((r) => r.t === "BD_STRONG");
  assert.ok(bdRow, "BD_STRONG should qualify for RS 🔵 × Group Double Tailwind");
  assert.equal(bdRow.blueDot, true);
  assert.equal(bdRow.groupPctAbove50d, 100);
  assert.equal(bdRow.groupBlueDotCount, 2);
  assert.ok(!res.bluedot.some((r) => r.t === "BD_LONE"), "Lone RS 🔵 inside a weak/narrow lagging group must be filtered out");
});
