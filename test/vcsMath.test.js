import test from "node:test";
import assert from "node:assert/strict";
import {
  VCS_DEFAULTS,
  VCS_COLORS,
  classifyVcsZone,
  computeVcsSeries,
  analyzeVcsLatest,
  scoreVcsCandidate,
} from "../src/lead/vcsMath.js";

/**
 * Direct naive O(N * L) reference implementation straight from the Pine v6 spec
 * used to cross-check the fast sliding-window implementation bar-by-bar.
 */
function referenceVcsSeries(ohlc, opts = {}) {
  const cfg = { ...VCS_DEFAULTS, ...opts };
  const n = ohlc.length;
  const high = ohlc.map((b) => b.high);
  const low = ohlc.map((b) => b.low);
  const close = ohlc.map((b) => b.close);
  const vol = ohlc.map((b) => b.volume ?? 0);
  const tr = [];
  const out = [];

  const sma = (arr, end, len) => {
    let s = 0;
    for (let k = end - len + 1; k <= end; k++) s += arr[k];
    return s / len;
  };
  const stdevPop = (arr, end, len) => {
    const mean = sma(arr, end, len);
    let sq = 0;
    for (let k = end - len + 1; k <= end; k++) {
      const d = arr[k] - mean;
      sq += d * d;
    }
    return Math.sqrt(sq / len);
  };

  const alpha = 2 / (cfg.smoothLen + 1);
  const validPhys = [];
  let ema = null;
  let prevDaysTight = 0;

  for (let i = 0; i < n; i++) {
    const barCount = i + 1;
    const lenLong = Math.min(barCount, cfg.lenLong);
    const lenShort = Math.min(barCount, cfg.lenShort);
    const lenVol = Math.min(barCount, cfg.lenVol);

    tr[i] =
      i === 0
        ? high[0] - low[0]
        : Math.max(
            high[i] - low[i],
            Math.abs(high[i] - close[i - 1]),
            Math.abs(low[i] - close[i - 1])
          );

    const trShort = sma(tr, i, lenShort);
    const trLongAvg = sma(tr, i, lenLong);
    const ratioATR = trShort / Math.max(trLongAvg, 1e-6);

    const stdShort = stdevPop(close, i, lenShort);
    const stdLongAvg = stdevPop(close, i, lenLong);
    const ratioStd = stdShort / Math.max(stdLongAvg, 1e-6);

    const volAvg = sma(vol, i, lenVol);
    const volShortAvg = i >= cfg.volShortLen - 1 ? sma(vol, i, cfg.volShortLen) : null;
    const volRatio = volShortAvg != null ? volShortAvg / Math.max(volAvg, 1.0) : null;

    let efficiency = null;
    let trendFactor = null;
    if (i >= cfg.lenShort) {
      const netChange = Math.abs(close[i] - close[i - lenShort]);
      let totalTravel = 0;
      for (let k = i - lenShort + 1; k <= i; k++) totalTravel += tr[k];
      efficiency = netChange / Math.max(totalTravel, 1e-6);
      trendFactor = Math.max(0.0, 1.0 - efficiency * cfg.trendPenaltyWeight);
    }

    let lowRecent = Infinity;
    let rangeHigh = -Infinity;
    for (let k = i - lenShort + 1; k <= i; k++) {
      if (low[k] < lowRecent) lowRecent = low[k];
      if (high[k] > rangeHigh) rangeHigh = high[k];
    }

    const barsBeforeShort = barCount - cfg.lenShort;
    const hasHistory = barsBeforeShort > 0;
    let lowBase = 0;
    let isHigherLow = true;
    if (hasHistory) {
      const baseEnd = i - cfg.lenShort;
      const baseStart = Math.max(0, baseEnd - cfg.hlLookback + 1);
      lowBase = Infinity;
      for (let k = baseStart; k <= baseEnd; k++) {
        if (low[k] < lowBase) lowBase = low[k];
      }
      isHigherLow = lowRecent >= lowBase;
    }

    const sAtr = Math.max(0.0, 1.0 - (ratioATR ?? 1.0)) * cfg.sensitivity;
    const sStd = Math.max(0.0, 1.0 - (ratioStd ?? 1.0)) * cfg.sensitivity;
    const sVol = Math.max(0.0, 1.0 - (volRatio ?? 1.0));
    const rawScore = sAtr * 0.4 + sStd * 0.4 + sVol * 0.2;

    let physicsScore = null;
    let smoothPhysics = null;
    if (trendFactor != null) {
      physicsScore = Math.min(100, rawScore * trendFactor * 100);
      validPhys.push(physicsScore);
      if (validPhys.length === cfg.smoothLen) {
        ema = validPhys.reduce((a, b) => a + b, 0) / cfg.smoothLen;
        smoothPhysics = ema;
      } else if (validPhys.length > cfg.smoothLen) {
        ema = alpha * physicsScore + (1 - alpha) * ema;
        smoothPhysics = ema;
      }
    }

    const isTight = smoothPhysics != null && smoothPhysics >= cfg.tightThreshold;
    const daysTight = isTight ? prevDaysTight + 1 : 0;
    prevDaysTight = daysTight;

    const weightPhysics = (100.0 - cfg.bonusMax) / 100.0;
    const weightedPhysicsScore = smoothPhysics != null ? smoothPhysics * weightPhysics : null;
    const consistencyScore = Math.min(cfg.bonusMax, daysTight);
    const totalScore = weightedPhysicsScore != null ? weightedPhysicsScore + consistencyScore : null;
    const rawFinal = totalScore != null ? (isHigherLow ? totalScore : totalScore * cfg.penaltyFactor) : 0.0;
    const score = Number.isFinite(rawFinal) ? +Math.max(0, Math.min(100, rawFinal)).toFixed(2) : 0;

    out.push({
      score,
      daysTight,
      isHigherLow,
      ratioATR,
      ratioStd,
      volRatio,
      efficiency,
      trendFactor,
      physicsScore,
      smoothPhysics,
      consistencyScore,
      rangeHigh,
      rangeLow: lowRecent,
      rangePct: lowRecent > 0 ? +(((rangeHigh - lowRecent) / lowRecent) * 100).toFixed(2) : null,
      lowBase,
    });
  }
  return out;
}

/**
 * Build a synthetic VCP (Volatility Contraction Pattern) series:
 * - Phase 1 (wide volatile base, bars 0..59): wide swings + high volume
 * - Phase 2 (tight higher-low coil, bars 60..84): tiny swings + dried-up volume
 */
function makeVcpBars({ wideBars = 60, tightBars = 25, baseCenter = 100, coilCenter = 104 } = {}) {
  const bars = [];
  for (let i = 0; i < wideBars; i++) {
    const wave = Math.sin(i * 0.65) * 6.5;
    const close = +(baseCenter + wave).toFixed(2);
    const high = +(close + 3.8).toFixed(2);
    const low = +(close - 3.8).toFixed(2);
    const open = +(close - (i % 2 === 0 ? 1.2 : -1.2)).toFixed(2);
    const volume = 2_000_000 + (i % 5) * 150_000;
    bars.push({ open, high, low, close, volume });
  }
  for (let i = 0; i < tightBars; i++) {
    // Oscillates tightly around coilCenter (netChange stays near 0 -> low efficiency)
    const jitter = (i % 2 === 0 ? 0.15 : -0.15);
    const close = +(coilCenter + jitter).toFixed(2);
    const high = +(close + 0.35).toFixed(2);
    const low = +(close - 0.35).toFixed(2);
    const open = +(close - jitter * 0.5).toFixed(2);
    const volume = 400_000; // 80% volume contraction
    bars.push({ open, high, low, close, volume });
  }
  return bars;
}

function assertClose(actual, expected, eps = 1e-9, msg = "") {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${msg} expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`
  );
}

test("VCS_DEFAULTS, VCS_COLORS, and classifyVcsZone match TradingView Pine v6 spec", () => {
  assert.deepEqual(VCS_DEFAULTS, {
    lenShort: 13,
    lenLong: 63,
    lenVol: 50,
    volShortLen: 5,
    sensitivity: 2.0,
    trendPenaltyWeight: 1.0,
    hlLookback: 63,
    penaltyFactor: 0.75,
    bonusMax: 15,
    smoothLen: 3,
    tightThreshold: 70,
    thHigh: 80,
    thLow: 60,
  });

  assert.deepEqual(VCS_COLORS, {
    high: "#00E676",
    low: "#2962FF",
    base: "#787B86",
  });

  assert.deepEqual(classifyVcsZone(80), {
    zone: "critical",
    label: "CRITICAL",
    shortLabel: "CRIT",
    color: "#00E676",
  });
  assert.deepEqual(classifyVcsZone(95.4), {
    zone: "critical",
    label: "CRITICAL",
    shortLabel: "CRIT",
    color: "#00E676",
  });
  assert.deepEqual(classifyVcsZone(79.99), {
    zone: "developing",
    label: "DEVELOPING",
    shortLabel: "DEV",
    color: "#2962FF",
  });
  assert.deepEqual(classifyVcsZone(60), {
    zone: "developing",
    label: "DEVELOPING",
    shortLabel: "DEV",
    color: "#2962FF",
  });
  assert.deepEqual(classifyVcsZone(59.99), {
    zone: "expansion",
    label: "EXPANSION",
    shortLabel: "EXP",
    color: "#787B86",
  });

  // Custom thresholds
  assert.equal(classifyVcsZone(72, { thHigh: 70, thLow: 50 }).zone, "critical");
  assert.equal(classifyVcsZone(55, { thHigh: 70, thLow: 50 }).zone, "developing");
  assert.equal(classifyVcsZone(49, { thHigh: 70, thLow: 50 }).zone, "expansion");
});

test("exact numerical parity with Pine v6 reference across TR, ATR ratio, pop StDev, Vol ratio, efficiency, EMA-3, and daysTight", () => {
  // Multi-regime bars with gaps, oscillations, compression, and expansion
  const bars = [];
  let price = 100;
  for (let i = 0; i < 120; i++) {
    let delta;
    let spread;
    let vol;
    if (i < 45) {
      // Volatile phase with occasional gaps
      delta = Math.sin(i * 0.9) * 4.2 + (i % 7 === 0 ? 3.5 : 0);
      spread = 3.0 + (i % 4) * 0.7;
      vol = 1_800_000 + (i % 6) * 200_000;
    } else if (i < 75) {
      // Tight VCP coil -> triggers smoothPhysics >= 70 & daysTight buildup
      delta = i % 2 === 0 ? 0.15 : -0.15;
      spread = 0.25;
      vol = 350_000;
    } else if (i < 95) {
      // Sudden expansion break -> resets daysTight back to 0
      delta = 2.8;
      spread = 3.5;
      vol = 3_200_000;
    } else {
      // Second contraction
      delta = i % 2 === 0 ? 0.2 : -0.2;
      spread = 0.4;
      vol = 500_000;
    }
    price = Math.max(20, +(price + delta).toFixed(2));
    const high = +(price + spread).toFixed(2);
    const low = +(price - spread * 0.8).toFixed(2);
    bars.push({ open: price, high, low, close: price, volume: vol });
  }

  const actual = computeVcsSeries(bars);
  const expected = referenceVcsSeries(bars);

  assert.equal(actual.length, bars.length);

  for (let i = 0; i < bars.length; i++) {
    const a = actual[i];
    const e = expected[i];

    assert.equal(a.score, e.score, `bar ${i} score`);
    assert.equal(a.daysTight, e.daysTight, `bar ${i} daysTight`);
    assert.equal(a.isHigherLow, e.isHigherLow, `bar ${i} isHigherLow`);
    assert.equal(a.consistencyScore, e.consistencyScore, `bar ${i} consistencyScore`);
    assertClose(a.ratioATR, e.ratioATR, 1e-10, `bar ${i} ratioATR`);
    assertClose(a.ratioStd, e.ratioStd, 1e-10, `bar ${i} ratioStd`);
    assertClose(a.rangeHigh, e.rangeHigh, 1e-10, `bar ${i} rangeHigh`);
    assertClose(a.rangeLow, e.rangeLow, 1e-10, `bar ${i} rangeLow`);
    assert.equal(a.rangePct, e.rangePct, `bar ${i} rangePct`);
    assertClose(a.lowBase, e.lowBase, 1e-10, `bar ${i} lowBase`);

    if (e.volRatio == null) assert.equal(a.volRatio, null, `bar ${i} volRatio null`);
    else assertClose(a.volRatio, e.volRatio, 1e-10, `bar ${i} volRatio`);

    if (e.efficiency == null) assert.equal(a.efficiency, null, `bar ${i} efficiency null`);
    else assertClose(a.efficiency, e.efficiency, 1e-10, `bar ${i} efficiency`);

    if (e.trendFactor == null) assert.equal(a.trendFactor, null, `bar ${i} trendFactor null`);
    else assertClose(a.trendFactor, e.trendFactor, 1e-10, `bar ${i} trendFactor`);

    if (e.physicsScore == null) assert.equal(a.physicsScore, null, `bar ${i} physicsScore null`);
    else assertClose(a.physicsScore, e.physicsScore, 1e-10, `bar ${i} physicsScore`);

    if (e.smoothPhysics == null) assert.equal(a.smoothPhysics, null, `bar ${i} smoothPhysics null`);
    else assertClose(a.smoothPhysics, e.smoothPhysics, 1e-10, `bar ${i} smoothPhysics`);
  }

  // Verify exact warmup boundaries under defaults (lenShort=13, volShortLen=5, smoothLen=3)
  assert.equal(actual[3].volRatio, null);
  assert.notEqual(actual[4].volRatio, null);

  assert.equal(actual[12].efficiency, null);
  assert.equal(actual[12].physicsScore, null);
  assert.equal(actual[12].lowBase, 0);
  assert.equal(actual[12].isHigherLow, true);

  assert.notEqual(actual[13].efficiency, null);
  assert.notEqual(actual[13].physicsScore, null);
  assert.equal(actual[13].smoothPhysics, null);
  assert.equal(actual[14].smoothPhysics, null);
  assert.notEqual(actual[15].smoothPhysics, null);

  // Verify exact SMA-seeded EMA-3 at i=15 and EMA step at i=16
  const seedExpected = (actual[13].physicsScore + actual[14].physicsScore + actual[15].physicsScore) / 3;
  assertClose(actual[15].smoothPhysics, seedExpected, 1e-12, "EMA-3 SMA seed at i=15");
  const ema16Expected = 0.5 * actual[16].physicsScore + 0.5 * actual[15].smoothPhysics;
  assertClose(actual[16].smoothPhysics, ema16Expected, 1e-12, "EMA-3 step at i=16");

  // Verify daysTight builds up during the tight phase, caps consistencyScore at 15, and resets on expansion
  const maxDaysTight = Math.max(...actual.map((b) => b.daysTight));
  assert.ok(maxDaysTight >= 16, `expected daysTight >= 16 during coil, got ${maxDaysTight}`);
  const cappedBar = actual.find((b) => b.daysTight >= 16);
  assert.equal(cappedBar.consistencyScore, 15, "consistencyScore caps at bonusMax=15");
  assert.equal(actual[90].daysTight, 0, "daysTight resets to 0 during expansion");
});

test("hand-verified population StDev (divide by N, not N-1) and gap True Range", () => {
  // 20 bars: first 15 have alternating closes 100 / 110 with wide range, last 5 tighter
  const bars = [];
  for (let i = 0; i < 20; i++) {
    if (i === 0) {
      bars.push({ open: 100, high: 102, low: 98, close: 100, volume: 1000 }); // TR = 4
    } else if (i === 1) {
      // Gap up: prevClose = 100, low = 105, high = 107 -> TR = max(2, |107-100|, |105-100|) = 7
      bars.push({ open: 105, high: 107, low: 105, close: 106, volume: 1000 });
    } else if (i === 2) {
      // Gap down: prevClose = 106, high = 101, low = 99 -> TR = max(2, |101-106|, |99-106|) = 7
      bars.push({ open: 100, high: 101, low: 99, close: 100, volume: 1000 });
    } else {
      bars.push({ open: 100, high: 101, low: 99, close: 100, volume: 1000 });
    }
  }

  // Use custom lenShort=3, lenLong=20 to check exact TR & population StDev at bar 2 and bar 19
  const series = computeVcsSeries(bars, { lenShort: 3, lenLong: 20 });

  // At i=2: lenShort = 3, lenLong = 3 -> tr = [4, 7, 7], SMA(tr,3) = 6, ratioATR = 1.0
  assertClose(series[2].ratioATR, 1.0, 1e-12);
  // At i=19: last 3 bars have tr = [2, 2, 2] -> trShort = 2;
  // all 20 bars have tr = [4, 7, 7, 2*17] = 52 -> trLongAvg = 52 / 20 = 2.6
  assertClose(series[19].ratioATR, 2 / 2.6, 1e-12, "exact gap-aware TR ratio");

  // Check exact population StDev ratio on a 20-bar array with known closes
  const stdBars = [];
  for (let i = 0; i < 20; i++) {
    const close = i < 17 ? (i % 2 === 0 ? 100 : 110) : (i === 17 ? 104 : i === 18 ? 105 : 106);
    stdBars.push({ open: close, high: close + 1, low: close - 1, close, volume: 1000 });
  }
  const s2 = computeVcsSeries(stdBars, { lenShort: 3, lenLong: 20 });
  // Last 3 closes: [104, 105, 106], mean=105, pop stdev = sqrt((1+0+1)/3) = sqrt(2/3)
  const expectedStdShort = Math.sqrt(2 / 3);
  const closes20 = stdBars.map((b) => b.close);
  const mean20 = closes20.reduce((a, b) => a + b, 0) / 20;
  const expectedStdLong = Math.sqrt(closes20.reduce((a, x) => a + (x - mean20) ** 2, 0) / 20);
  assertClose(s2[19].ratioStd, expectedStdShort / expectedStdLong, 1e-12, "exact pop stdev ratio");
});

test("tightening synthetic VCP base reaches 80+ Critical compression (#00E676)", () => {
  const bars = makeVcpBars({ wideBars: 60, tightBars: 25, baseCenter: 100, coilCenter: 104 });
  const analysis = analyzeVcsLatest(bars);

  assert.equal(analysis.ok, true);
  assert.ok(analysis.score >= 80, `expected VCP score >= 80, got ${analysis.score}`);
  assert.equal(analysis.zone, "critical");
  assert.equal(analysis.label, "CRITICAL");
  assert.equal(analysis.shortLabel, "CRIT");
  assert.equal(analysis.color, "#00E676");
  assert.equal(analysis.isHigherLow, true);
  assert.ok(analysis.daysTight >= 5, `expected daysTight >= 5, got ${analysis.daysTight}`);
  assert.ok(analysis.components.ratioATR < 0.35);
  assert.ok(analysis.components.ratioStd < 0.35);
  assert.ok(analysis.components.volRatio < 0.5);
  assert.ok(analysis.range.pct < 2.0);
});

test("lower-low structure applies exact 0.75x penalty (isHigherLow === false)", () => {
  // Build 76 bars (indices 0..75):
  // - Bars 0..62: volatile wide base with lows >= 95 (except optional bar 5 dip)
  // - Bars 63..75 (13 bars = lenShort): tight coil centered at 92 (lows ~91.5)
  // At i = 75:
  //   lenLong = 63 covers [13..75] (excludes bar 5)
  //   lenVol  = 50 covers [26..75] (excludes bar 5)
  //   hlLookback = 63 covers base [0..62] (INCLUDES bar 5)
  // So changing ONLY bar 5's low flips isHigherLow while keeping physicsScore
  // and smoothPhysics bit-for-bit identical at i = 75!
  const buildSeries = (bar5Low) => {
    const bars = [];
    for (let i = 0; i < 63; i++) {
      const wave = Math.sin(i * 0.7) * 3.0;
      const close = +(102 + wave).toFixed(2);
      const high = +(close + 3.5).toFixed(2);
      const low = i === 5 ? bar5Low : +(close - 3.0).toFixed(2); // >= 96 when i !== 5
      bars.push({ open: close, high, low, close, volume: 2_000_000 });
    }
    for (let i = 0; i < 13; i++) {
      const jitter = i % 2 === 0 ? 0.12 : -0.12;
      const close = +(92 + jitter).toFixed(2);
      const high = +(close + 0.3).toFixed(2);
      const low = +(close - 0.3).toFixed(2);
      bars.push({ open: close, high, low, close, volume: 400_000 });
    }
    return bars;
  };

  const llBars = buildSeries(98);
  const hlLast = computeVcsSeries(buildSeries(85)).at(-1); // lowBase = 85 <= 91.58 -> higher low
  const llLast = computeVcsSeries(llBars).at(-1);          // lowBase >= 96 > 91.58 -> lower low
  const llNoPenalty = computeVcsSeries(llBars, { penaltyFactor: 1.0 }).at(-1);

  assert.equal(hlLast.isHigherLow, true);
  assert.equal(llLast.isHigherLow, false);
  assert.ok(llLast.rangeLow < llLast.lowBase, "lower-low coil low must be below lowBase");
  assertClose(llLast.physicsScore, hlLast.physicsScore, 1e-12, "identical physicsScore at i=75");

  // Verify exact 0.75x penalty on totalScore
  const weightPhysics = (100 - VCS_DEFAULTS.bonusMax) / 100;
  const totalScore = llLast.smoothPhysics * weightPhysics + llLast.consistencyScore;
  const expectedPenalized = +Math.max(0, Math.min(100, totalScore * 0.75)).toFixed(2);
  assert.equal(llLast.score, expectedPenalized, "exact 0.75x lower-low penalty");
  assert.ok(totalScore > 50, `expected meaningful totalScore before penalty, got ${totalScore}`);
  assert.equal(llLast.score, +(llNoPenalty.score * 0.75).toFixed(2), "exact 0.75x vs penaltyFactor=1.0");
  assertClose(llLast.score, +(hlLast.score * 0.75).toFixed(2), 0.02, "lower-low score is ~0.75x higher-low score");
});

test("strong directional trend is penalized by Kaufman efficiency filter (trendFactor drops toward 0)", () => {
  // Phase 1: volatile sideways base (60 bars), Phase 2: smooth steady directional grind up (20 bars)
  // Even though per-bar TR is smaller than Phase 1, directional efficiency is ~1.0 -> trendFactor -> 0
  const bars = [];
  for (let i = 0; i < 60; i++) {
    const close = 100 + Math.sin(i * 0.7) * 6;
    bars.push({ open: close, high: close + 4, low: close - 4, close, volume: 2_000_000 });
  }
  let p = 100;
  for (let i = 0; i < 20; i++) {
    // Pure linear stair-step with almost zero intrabar noise: netChange ~= totalTravel
    p += 1.0;
    bars.push({ open: p - 0.9, high: p + 0.05, low: p - 0.95, close: p, volume: 500_000 });
  }

  const last = computeVcsSeries(bars).at(-1);
  assert.ok(last.efficiency > 0.9, `expected efficiency > 0.9 in linear trend, got ${last.efficiency}`);
  assert.ok(last.trendFactor < 0.1, `expected trendFactor < 0.1 in linear trend, got ${last.trendFactor}`);
  assert.ok(last.score < 20, `expected strong directional trend VCS < 20, got ${last.score}`);
  assert.equal(last.zone, "expansion");
});

test("analyzeVcsLatest breakout detection and ZVR >= 1.5x confirmation", () => {
  const bars = makeVcpBars({ wideBars: 60, tightBars: 25, baseCenter: 100, coilCenter: 104 });
  const baseAnalysis = analyzeVcsLatest(bars);
  const rangeHigh = baseAnalysis.range.high;

  // 1. Price still inside range -> not breaking out, positive distToBreakoutPct
  const inside = analyzeVcsLatest(bars, { livePrice: rangeHigh - 0.5, liveZvr: 2.2 });
  assert.ok(inside.range.distToBreakoutPct > 0);
  assert.equal(inside.range.breakingOut, false);
  assert.equal(inside.range.breakoutConfirmed, false);

  // 2. Price clears rangeHigh on weak volume (ZVR = 1.2) -> breakingOut true, breakoutConfirmed false
  const unconfirmed = analyzeVcsLatest(bars, { livePrice: rangeHigh + 0.6, liveZvr: 1.2 });
  assert.ok(unconfirmed.range.distToBreakoutPct < 0, "negative distToBreakoutPct above rangeHigh");
  assert.equal(unconfirmed.range.breakingOut, true);
  assert.equal(unconfirmed.range.breakoutConfirmed, false);

  // 3. Price clears rangeHigh on ZVR >= 1.5x -> breakoutConfirmed true
  const confirmed = analyzeVcsLatest(bars, { livePrice: rangeHigh + 0.6, liveZvr: 1.5 });
  assert.ok(confirmed.range.distToBreakoutPct < 0);
  assert.equal(confirmed.range.breakingOut, true);
  assert.equal(confirmed.range.breakoutConfirmed, true);

  // 4. Right at rangeHigh * 0.9995 while VCS >= 60 -> breakingOut true
  const rightAtPivot = analyzeVcsLatest(bars, { livePrice: rangeHigh * 0.9995, liveZvr: 1.8 });
  assert.equal(rightAtPivot.range.breakingOut, true);
  assert.equal(rightAtPivot.range.breakoutConfirmed, true);

  // 5. Right at rangeHigh * 0.9995 while VCS < 60 and prevScore < 60 -> NOT breaking out
  const trendBars = [];
  for (let i = 0; i < 40; i++) {
    const close = 50 + i * 1.5;
    trendBars.push({ open: close - 1, high: close + 0.2, low: close - 1.2, close, volume: 1_000_000 });
  }
  const lowVcsBase = analyzeVcsLatest(trendBars);
  assert.ok(lowVcsBase.score < 60 && lowVcsBase.prevScore < 60);
  const notBreaking = analyzeVcsLatest(trendBars, { livePrice: lowVcsBase.range.high * 0.9995, liveZvr: 2.0 });
  assert.equal(notBreaking.range.breakingOut, false);
  assert.equal(notBreaking.range.breakoutConfirmed, false);
});

test("scoreVcsCandidate ranks setups properly and sets actionable rules accurately", () => {
  const mkVcs = (overrides = {}) => ({
    ok: true,
    score: 85,
    prevScore: 84,
    delta: 1,
    zone: "critical",
    label: "CRITICAL",
    shortLabel: "CRIT",
    color: VCS_COLORS.high,
    daysTight: 6,
    isHigherLow: true,
    components: {},
    range: {
      high: 105,
      low: 100,
      pct: 5.0,
      distToBreakoutPct: 1.0,
      breakingOut: false,
      breakoutConfirmed: false,
    },
    barCount: 85,
    series: [],
    ...overrides,
  });

  const leader = { rs_rank: 96, rel_volume: 1.1 };
  const laggard = { rs_rank: 55, rel_volume: 0.9 };

  // Confirmed breakout from critical coil outranks non-breakout coil
  const boConfirmed = scoreVcsCandidate(
    mkVcs({ range: { high: 105, low: 100, pct: 4.5, distToBreakoutPct: -1.2, breakingOut: true, breakoutConfirmed: true } }),
    leader,
    null,
    2.1
  );
  const coilReady = scoreVcsCandidate(mkVcs(), leader, null, 0.8);
  const coilLowerLow = scoreVcsCandidate(mkVcs({ isHigherLow: false }), leader, null, 0.8);
  const coilLowRs = scoreVcsCandidate(mkVcs(), laggard, null, 0.8);
  const coilWideRange = scoreVcsCandidate(
    mkVcs({ range: { high: 120, low: 100, pct: 20, distToBreakoutPct: 5, breakingOut: false, breakoutConfirmed: false } }),
    leader,
    null,
    0.8
  );
  const coilFreshTight = scoreVcsCandidate(mkVcs({ daysTight: 0 }), leader, null, 0.8);
  const developing = scoreVcsCandidate(mkVcs({ score: 66, prevScore: 62, daysTight: 0 }), leader, null, 0.9);
  const expansion = scoreVcsCandidate(mkVcs({ score: 35, prevScore: 40, daysTight: 0 }), leader, null, 0.9);

  assert.equal(boConfirmed.actionable, true);
  assert.equal(boConfirmed.badge, "BO CONFIRMED");
  assert.equal(boConfirmed.tone, "green");

  assert.ok(boConfirmed.rankScore > coilReady.rankScore, "confirmed BO > coiled base");
  assert.ok(coilReady.rankScore > coilLowerLow.rankScore, "higher-low > lower-low");
  assert.ok(coilReady.rankScore > coilLowRs.rankScore, "high RS > low RS");
  assert.ok(coilReady.rankScore > coilWideRange.rankScore, "tight range > wide range");
  assert.ok(coilReady.rankScore > coilFreshTight.rankScore, "daysTight > 0 beats 0");
  assert.ok(coilReady.rankScore > developing.rankScore, "80+ critical > developing");
  assert.ok(developing.rankScore > expansion.rankScore, "developing > expansion");

  assert.equal(developing.actionable, true);
  assert.equal(expansion.actionable, false);

  // Post-breakout expansion bar where current score dipped < 60, but prevScore >= 75 && breakingOut -> actionable: true!
  const postBreakout = scoreVcsCandidate(
    mkVcs({
      score: 54,
      prevScore: 78,
      daysTight: 0,
      range: { high: 105, low: 100, pct: 5, distToBreakoutPct: -1.5, breakingOut: true, breakoutConfirmed: true },
    }),
    leader,
    null,
    1.9
  );
  assert.equal(postBreakout.actionable, true);
  assert.equal(postBreakout.badge, "BO CONFIRMED");

  // Not ok / null VCS -> safe non-actionable fallback
  assert.deepEqual(scoreVcsCandidate(null), {
    rankScore: 0,
    badge: "N/A",
    tone: "muted",
    actionable: false,
  });
  assert.equal(scoreVcsCandidate({ ok: false }).actionable, false);
});

test("edge cases: empty array, < 15 bars, zero volume, null/NaN fields, shorthand OHLC", () => {
  // 1. Empty / non-array
  assert.deepEqual(computeVcsSeries([]), []);
  assert.deepEqual(computeVcsSeries(null), []);
  const emptyLatest = analyzeVcsLatest([]);
  assert.equal(emptyLatest.ok, false);
  assert.equal(emptyLatest.score, 0);
  assert.equal(emptyLatest.barCount, 0);

  // 2. Short history (< 15 bars -> EMA-3 not seeded yet -> ok: false, score: 0)
  const short14 = makeVcpBars({ wideBars: 14, tightBars: 0 });
  const shortAnalysis = analyzeVcsLatest(short14);
  assert.equal(shortAnalysis.ok, false);
  assert.equal(shortAnalysis.score, 0);
  assert.equal(shortAnalysis.components.smoothPhysics, null);
  assert.equal(shortAnalysis.barCount, 14);
  assert.equal(shortAnalysis.series.length, 14);

  // 3. Zero volume across all bars (no NaN / divide-by-zero)
  const zeroVolBars = makeVcpBars({ wideBars: 50, tightBars: 20 }).map((b) => ({
    ...b,
    volume: 0,
  }));
  const zvSeries = computeVcsSeries(zeroVolBars);
  assert.equal(zvSeries.length, zeroVolBars.length);
  for (let i = 0; i < zvSeries.length; i++) {
    assert.ok(Number.isFinite(zvSeries[i].score), `bar ${i} finite score`);
    if (i >= 4) assert.equal(zvSeries[i].volRatio, 0);
  }

  // 4. Null / NaN fields & inverted high/low & shorthand keys
  const messyBars = [
    null,
    { open: NaN, high: NaN, low: NaN, close: NaN, volume: NaN },
    ...makeVcpBars({ wideBars: 30, tightBars: 20 }).map((b, idx) => {
      if (idx === 10) return { o: b.open, h: b.low, l: b.high, c: b.close, v: null }; // inverted h/l + shorthand + null vol
      if (idx === 20) return null; // interior null bar
      if (idx === 25) return { high: NaN, low: NaN, close: b.close, volume: -500 }; // NaN h/l + negative vol
      return { o: b.open, h: b.high, l: b.low, c: b.close, v: b.volume };
    }),
  ];

  const messySeries = computeVcsSeries(messyBars);
  assert.equal(messySeries.length, messyBars.length, "output remains aligned with messy input");
  for (let i = 0; i < messySeries.length; i++) {
    const b = messySeries[i];
    assert.ok(Number.isFinite(b.score), `messy bar ${i} score finite`);
    assert.ok(b.score >= 0 && b.score <= 100, `messy bar ${i} score in [0, 100]`);
    for (const [k, v] of Object.entries(b)) {
      if (typeof v === "number") {
        assert.ok(Number.isFinite(v), `messy bar ${i}.${k} is finite (got ${v})`);
      }
    }
  }
  const messyLatest = analyzeVcsLatest(messyBars);
  assert.equal(messyLatest.ok, true);
  assert.ok(Number.isFinite(messyLatest.score));
});

test("performance benchmark: 500 bars executes in < 20ms", () => {
  const bars = [];
  let p = 100;
  for (let i = 0; i < 500; i++) {
    const amp = i % 80 < 55 ? 3.5 : 0.35;
    p = Math.max(10, p + Math.sin(i * 0.37) * amp);
    bars.push({
      open: p,
      high: p + amp * 0.9,
      low: p - amp * 0.9,
      close: p,
      volume: i % 80 < 55 ? 2_000_000 : 400_000,
    });
  }

  // Warmup once
  computeVcsSeries(bars);

  const t0 = performance.now();
  const series = computeVcsSeries(bars);
  const elapsedMs = performance.now() - t0;

  assert.equal(series.length, 500);
  assert.ok(elapsedMs < 20, `expected 500 bars < 20ms, took ${elapsedMs.toFixed(2)}ms`);
});
