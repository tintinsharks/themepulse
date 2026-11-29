import test from "node:test";
import assert from "node:assert/strict";
import {
  detectChartPatterns,
  computeIntradayRsImpulse,
} from "../src/lead/patternMath.js";

function makeDate(idx) {
  const base = new Date(Date.UTC(2025, 0, 2));
  base.setUTCDate(base.getUTCDate() + idx);
  return base.toISOString().slice(0, 10);
}

function makeBar(idx, open, high, low, close, volume = 1_000_000) {
  return {
    date: makeDate(idx),
    open,
    high,
    low,
    close,
    volume,
  };
}

/**
 * Linearly interpolate a bar segment from startClose to endClose with controllable
 * spreadPct (half-range around close) and volume.
 */
function pushSegment(bars, count, startPx, endPx, { spreadPct = 0.012, volStart = 1_000_000, volEnd = 1_000_000 } = {}) {
  for (let i = 1; i <= count; i++) {
    const t = i / count;
    const close = startPx + (endPx - startPx) * t;
    const prev = bars.length ? bars[bars.length - 1].close : startPx;
    const open = prev + (close - prev) * 0.25;
    const hi = Math.max(open, close) * (1 + spreadPct);
    const lo = Math.min(open, close) * (1 - spreadPct);
    const vol = Math.round(volStart + (volEnd - volStart) * t);
    bars.push(makeBar(bars.length, open, hi, lo, close, vol));
  }
}

test("detectChartPatterns detects 3-contraction VCP with exact right-side pivot & volume dry-up", () => {
  const bars = [];
  // Prior Stage-2 uptrend: $60 -> $100 over 22 bars
  pushSegment(bars, 22, 60, 99.5, { spreadPct: 0.01, volStart: 1_500_000, volEnd: 2_200_000 });
  // Left base peak at $100.50
  bars.push(makeBar(bars.length, 99.5, 100.5, 98.5, 99.8, 2_100_000));

  // Contraction 1 (~20% pullback): $100.5 -> $80.4 -> rally to $98.5
  pushSegment(bars, 7, 99.8, 81.2, { spreadPct: 0.01, volStart: 1_900_000, volEnd: 1_600_000 });
  bars.push(makeBar(bars.length, 81.2, 82.0, 80.4, 81.5, 1_500_000));
  pushSegment(bars, 7, 81.5, 98.0, { spreadPct: 0.008, volStart: 1_400_000, volEnd: 1_500_000 });
  bars.push(makeBar(bars.length, 98.0, 99.0, 97.2, 98.4, 1_300_000));

  // Contraction 2 (~10.5% pullback): $99.0 -> $88.6 -> rally to $98.8
  pushSegment(bars, 5, 98.4, 89.2, { spreadPct: 0.007, volStart: 1_100_000, volEnd: 950_000 });
  bars.push(makeBar(bars.length, 89.2, 89.8, 88.6, 89.4, 900_000));
  pushSegment(bars, 5, 89.4, 98.4, { spreadPct: 0.006, volStart: 950_000, volEnd: 1_000_000 });
  bars.push(makeBar(bars.length, 98.4, 99.4, 97.8, 98.6, 820_000));

  // Contraction 3 (~4.4% tight pullback): $99.4 -> $95.0 -> tight right edge near $98.5 on light volume
  bars.push(makeBar(bars.length, 98.6, 98.8, 96.4, 96.8, 620_000));
  bars.push(makeBar(bars.length, 96.8, 97.2, 95.0, 95.8, 540_000));
  bars.push(makeBar(bars.length, 95.8, 97.6, 95.6, 97.2, 510_000));
  bars.push(makeBar(bars.length, 97.2, 98.6, 96.9, 98.1, 480_000));
  bars.push(makeBar(bars.length, 98.1, 99.1, 97.6, 98.7, 450_000));

  const res = detectChartPatterns(bars, { rs_rank: 96 });
  assert.ok(res.primary, "expected a primary pattern");
  assert.equal(res.primary.type, "VCP");
  assert.equal(res.primary.shortLabel, "VCP");
  assert.ok(res.contractions.length >= 3, `expected 3 contractions, got ${res.contractions.length}`);
  assert.ok(res.contractions[0].depthPct > res.contractions[1].depthPct);
  assert.ok(res.contractions[1].depthPct >= res.contractions[2].depthPct);
  assert.ok(res.contractions[res.contractions.length - 1].depthPct <= 10);
  assert.equal(res.volDryUp, true);
  assert.equal(res.pivotPx, 99.4);
  assert.equal(res.stopPx, 95.0);
  assert.ok(res.distToPivotPct <= 0 && res.distToPivotPct > -3);
});

test("detectChartPatterns detects HTF (+95% flagpole + 15% tight flag)", () => {
  const bars = [];
  // Base before launch: 12 quiet bars around $20
  pushSegment(bars, 12, 19.8, 20.2, { spreadPct: 0.01, volStart: 800_000, volEnd: 900_000 });
  // Flagpole start low $20.00 -> surge +95% to $39.00 over 18 bars on heavy institutional volume
  bars.push(makeBar(bars.length, 20.1, 21.0, 20.0, 20.8, 2_500_000));
  pushSegment(bars, 17, 20.8, 37.8, { spreadPct: 0.012, volStart: 3_000_000, volEnd: 4_200_000 });
  // Pole peak at $39.00 (+95% from $20.00)
  bars.push(makeBar(bars.length, 38.0, 39.0, 37.6, 38.6, 4_000_000));

  // Shallow ~15% flag over 14 bars (flag high $38.60, flag low $33.20 = 14.9% below $39.00) with contracting range & volume
  const flagCloses = [37.4, 36.2, 34.8, 33.9, 34.6, 35.8, 36.6, 36.1, 35.7, 36.4, 37.1, 37.5, 37.8, 38.1];
  flagCloses.forEach((c, idx) => {
    const spread = idx < 4 ? 0.028 : idx < 9 ? 0.018 : 0.010;
    const hi = idx === 0 ? 38.6 : c * (1 + spread);
    const lo = idx === 3 ? 33.2 : c * (1 - spread);
    const vol = Math.round(1_900_000 - idx * 90_000);
    bars.push(makeBar(bars.length, c * 0.995, hi, lo, c, vol));
  });

  const res = detectChartPatterns(bars, { rs_rank: 99 });
  assert.ok(res.primary, "expected HTF primary pattern");
  assert.equal(res.primary.type, "HTF");
  assert.equal(res.primary.shortLabel, "HTF");
  assert.ok(res.primary.metrics.poleGainPct >= 90, `poleGainPct=${res.primary.metrics.poleGainPct}`);
  assert.ok(res.primary.metrics.depthPct <= 25, `depthPct=${res.primary.metrics.depthPct}`);
  assert.equal(res.volDryUp, true);
  assert.equal(res.pivotPx, 38.6);
  assert.ok(res.stopPx >= 33.2 && res.stopPx < res.pivotPx);
});

test("detectChartPatterns detects FLAT TOP consolidation after impulse pole", () => {
  const bars = [];
  // Prior steady trade around $50 for 12 bars
  pushSegment(bars, 12, 49.5, 50.2, { spreadPct: 0.01, volStart: 900_000, volEnd: 950_000 });
  // Impulse pole: +24% ($50.2 -> $62.2) over 12 bars on strong volume
  pushSegment(bars, 12, 50.2, 62.2, { spreadPct: 0.014, volStart: 2_000_000, volEnd: 2_800_000 });

  // Flat top squeeze: 10 bars knocking against flat $63.00 ceiling with rising lows & compressing range
  const highs =  [63.0, 62.9, 62.8, 63.0, 62.9, 62.95, 62.9, 63.0, 62.95, 62.95];
  const lows =   [59.5, 59.8, 60.1, 60.4, 60.8, 61.1,  61.4, 61.6, 61.8,  62.0];
  const closes = [61.2, 61.0, 61.4, 62.0, 61.8, 62.1,  62.2, 62.5, 62.4,  62.7];
  for (let i = 0; i < highs.length; i++) {
    const vol = Math.round(1_200_000 - i * 65_000);
    bars.push(makeBar(bars.length, closes[i] - 0.2, highs[i], lows[i], closes[i], vol));
  }

  const res = detectChartPatterns(bars);
  assert.ok(res.primary, "expected FLAT TOP primary pattern");
  assert.equal(res.primary.type, "FLAT TOP");
  assert.equal(res.primary.shortLabel, "Flag");
  assert.equal(res.pivotPx, 63.0);
  assert.equal(res.stopPx, 59.5);
  assert.equal(res.volDryUp, true);
  assert.ok(res.distToPivotPct <= 0 && res.distToPivotPct >= -2);
});

test("detectChartPatterns detects BULL FLAG (parallel gentle descending channel in upper half)", () => {
  const bars = [];
  // Prior steady base around $40 for 10 bars
  pushSegment(bars, 10, 39.5, 40.0, { spreadPct: 0.01, volStart: 700_000, volEnd: 750_000 });
  // Impulse pole: +26% ($40.0 -> $50.4) over 14 bars on strong volume
  pushSegment(bars, 14, 40.0, 50.4, { spreadPct: 0.015, volStart: 1_900_000, volEnd: 2_600_000 });

  // 9-bar tight descending bull flag in upper half (pole mid ~$45.2, flag lows >= $46.8)
  const highs =  [51.2, 50.9, 50.5, 50.2, 49.9, 49.6, 49.4, 49.2, 49.1];
  const lows =   [48.6, 48.3, 48.0, 47.8, 47.6, 47.4, 47.4, 47.5, 47.8];
  const closes = [49.4, 49.1, 48.8, 48.6, 48.3, 48.2, 48.4, 48.6, 48.9];
  for (let i = 0; i < highs.length; i++) {
    const vol = Math.round(1_150_000 - i * 70_000);
    bars.push(makeBar(bars.length, closes[i] + 0.1, highs[i], lows[i], closes[i], vol));
  }

  const res = detectChartPatterns(bars);
  assert.ok(res.primary, "expected BULL FLAG primary pattern");
  assert.equal(res.primary.type, "BULL FLAG");
  assert.equal(res.primary.shortLabel, "Flag");
  assert.ok(res.pivotPx >= 49.1 && res.pivotPx <= 51.2, `pivotPx=${res.pivotPx}`);
  assert.equal(res.stopPx, 47.4);
  assert.equal(res.volDryUp, true);
});

test("detectChartPatterns detects CUP & HANDLE (rounded 22% base + upper-half handle)", () => {
  const bars = [];
  // Prior uptrend leading into left rim at $100
  pushSegment(bars, 15, 76, 99.5, { spreadPct: 0.008, volStart: 1_400_000, volEnd: 1_900_000 });
  // Left rim peak at $100.00
  bars.push(makeBar(bars.length, 99.2, 100.0, 98.4, 99.5, 2_000_000));

  // Rounded 34-bar cup: declines smoothly to $78.00 (22% depth), rounds across bottom, recovers to right rim
  const cupLen = 34;
  for (let i = 1; i <= cupLen; i++) {
    // Cosine U-curve: 0 at edges -> 1 at middle -> 0 at right rim
    const phase = (i / (cupLen + 1)) * Math.PI;
    const dip = Math.sin(phase);
    const close = 98.4 - 19.8 * Math.pow(dip, 1.3);
    const hi = close + 0.5;
    const lo = i === Math.round(cupLen / 2) ? 78.0 : close - 0.7;
    const vol = Math.round(1_500_000 - 400_000 * dip);
    bars.push(makeBar(bars.length, close - 0.1, hi, lo, close, vol));
  }
  // Right rim peak at $99.40
  bars.push(makeBar(bars.length, 98.5, 99.4, 98.0, 99.0, 1_550_000));

  // 8-bar handle in upper half (cup mid = $89.00, handle lows >= $93.00, depth ~6.4%) on drying volume
  const hHighs =  [98.8, 97.6, 96.4, 95.6, 95.8, 96.8, 97.5, 98.2];
  const hLows =   [96.6, 95.0, 94.0, 93.0, 93.5, 94.6, 95.8, 96.9];
  const hCloses = [97.1, 95.6, 94.6, 93.8, 94.8, 96.0, 97.0, 97.8];
  for (let i = 0; i < hHighs.length; i++) {
    const vol = Math.round(920_000 - i * 45_000);
    bars.push(makeBar(bars.length, hCloses[i] + 0.1, hHighs[i], hLows[i], hCloses[i], vol));
  }

  const res = detectChartPatterns(bars, { rs_rank: 94 });
  assert.ok(res.primary, "expected CUP & HANDLE primary pattern");
  assert.equal(res.primary.type, "CUP & HANDLE");
  assert.equal(res.primary.shortLabel, "C&H");
  assert.ok(res.primary.metrics.cupDepthPct >= 12 && res.primary.metrics.cupDepthPct <= 35);
  assert.ok(res.primary.metrics.handleDepthPct <= 12);
  assert.equal(res.pivotPx, 98.8);
  assert.equal(res.stopPx, 93.0);
  assert.equal(res.volDryUp, true);
});

test("detectChartPatterns rejects downtrend, choppy whipsaw, and insufficient bars", () => {
  // 1. Insufficient bars (< 25)
  const shortBars = [];
  pushSegment(shortBars, 18, 50, 65, { spreadPct: 0.01 });
  const shortRes = detectChartPatterns(shortBars);
  assert.equal(shortRes.primary, null);
  assert.deepEqual(shortRes.patterns, []);
  assert.equal(shortRes.pivotPx, null);

  // 2. Clear downtrend (steady lower highs & lower lows from $120 down to $68)
  const downBars = [];
  pushSegment(downBars, 20, 120, 96, { spreadPct: 0.015, volStart: 1_500_000, volEnd: 2_000_000 });
  pushSegment(downBars, 8, 96, 104, { spreadPct: 0.012, volStart: 1_200_000, volEnd: 1_100_000 });
  pushSegment(downBars, 20, 104, 78, { spreadPct: 0.018, volStart: 1_800_000, volEnd: 2_400_000 });
  pushSegment(downBars, 8, 78, 84, { spreadPct: 0.015, volStart: 1_300_000, volEnd: 1_200_000 });
  pushSegment(downBars, 14, 84, 68, { spreadPct: 0.02, volStart: 2_000_000, volEnd: 2_600_000 });
  const downRes = detectChartPatterns(downBars);
  assert.equal(downRes.primary, null);
  assert.deepEqual(downRes.patterns, []);

  // 3. Choppy wide whipsaw (expanding ±18% swings on rising volume — no contraction, no tight flag)
  const choppyBars = [];
  const anchors = [100, 82, 104, 80, 105, 79, 106, 81, 103, 82];
  for (let s = 0; s < anchors.length - 1; s++) {
    pushSegment(choppyBars, 6, anchors[s], anchors[s + 1], {
      spreadPct: 0.035,
      volStart: 1_500_000 + s * 150_000,
      volEnd: 1_700_000 + s * 150_000,
    });
  }
  const choppyRes = detectChartPatterns(choppyBars);
  assert.equal(choppyRes.primary, null);
  assert.deepEqual(choppyRes.patterns, []);

  // 4. Null / empty input
  assert.equal(detectChartPatterns(null).primary, null);
  assert.equal(detectChartPatterns([]).primary, null);
});

test("detectChartPatterns rejects broken-low VCP and lower-half Cup & Handle", () => {
  // Collapsing pivot lows should NOT qualify as a VCP
  const brokenVcp = [];
  pushSegment(brokenVcp, 18, 70, 100, { spreadPct: 0.01, volStart: 1_500_000, volEnd: 1_800_000 });
  barsPushPeakTrough(brokenVcp, 100, 88, 97, 1_500_000);
  barsPushPeakTrough(brokenVcp, 97, 83, 94, 1_200_000); // lower low ($83 < $88)
  barsPushPeakTrough(brokenVcp, 94, 79, 86, 1_000_000); // collapsing lower low ($79 < $83)
  const vcpRes = detectChartPatterns(brokenVcp);
  assert.equal(vcpRes.patterns.find((p) => p.type === "VCP"), undefined);

  // Cup with deep handle in the lower half of the cup should NOT qualify as Cup & Handle
  const badHandle = [];
  pushSegment(badHandle, 15, 76, 99.5, { spreadPct: 0.008, volStart: 1_400_000, volEnd: 1_900_000 });
  badHandle.push(makeBar(badHandle.length, 99.2, 100.0, 98.4, 99.5, 2_000_000));
  const cupLen = 30;
  for (let i = 1; i <= cupLen; i++) {
    const phase = (i / (cupLen + 1)) * Math.PI;
    const dip = Math.sin(phase);
    const close = 98.4 - 20.0 * Math.pow(dip, 1.3);
    badHandle.push(makeBar(badHandle.length, close - 0.1, close + 0.5, i === 15 ? 78.0 : close - 0.7, close, 1_200_000));
  }
  badHandle.push(makeBar(badHandle.length, 98.5, 99.4, 98.0, 99.0, 1_400_000));
  // Deep 18% handle plunging into lower half (below cup mid $89)
  pushSegment(badHandle, 8, 98.5, 81.5, { spreadPct: 0.01, volStart: 1_000_000, volEnd: 800_000 });
  const chRes = detectChartPatterns(badHandle);
  assert.equal(chRes.patterns.find((p) => p.type === "CUP & HANDLE"), undefined);
});

function barsPushPeakTrough(bars, startHi, troughLo, endHi, vol) {
  pushSegment(bars, 4, startHi, troughLo + 0.4, { spreadPct: 0.006, volStart: vol, volEnd: vol });
  bars.push(makeBar(bars.length, troughLo + 0.4, troughLo + 0.9, troughLo, troughLo + 0.6, vol));
  pushSegment(bars, 4, troughLo + 0.6, endHi, { spreadPct: 0.006, volStart: vol, volEnd: vol });
}

test("computeIntradayRsImpulse computes spread and ADR-normalized RS impulse accurately", () => {
  // Green leader on red SPY tape
  const r1 = computeIntradayRsImpulse(3.2, -0.8, 4);
  assert.equal(r1.spreadPct, 4);
  assert.equal(r1.impulseAdr, 1);

  // Default ADR = 4 when omitted or null
  const r2 = computeIntradayRsImpulse(2.0, -1.0);
  assert.equal(r2.spreadPct, 3);
  assert.equal(r2.impulseAdr, 0.75);
  const r2b = computeIntradayRsImpulse(2.0, -1.0, null);
  assert.deepEqual(r2b, r2);

  // Low ADR floored at 2
  const r3 = computeIntradayRsImpulse(1.5, -0.5, 1.1);
  assert.equal(r3.spreadPct, 2);
  assert.equal(r3.impulseAdr, 1);

  // Negative impulse (lagging stock on green tape)
  const r4 = computeIntradayRsImpulse(-1.5, 1.0, 5);
  assert.equal(r4.spreadPct, -2.5);
  assert.equal(r4.impulseAdr, -0.5);

  // Missing / non-finite values
  assert.deepEqual(computeIntradayRsImpulse(null, -0.5, 4), { spreadPct: null, impulseAdr: null });
  assert.deepEqual(computeIntradayRsImpulse(2.0, undefined, 4), { spreadPct: null, impulseAdr: null });
  assert.deepEqual(computeIntradayRsImpulse(NaN, 0.2, 4), { spreadPct: null, impulseAdr: null });
});
