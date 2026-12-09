import test from "node:test";
import assert from "node:assert/strict";
import {
  formatEtTime,
  computeEmaSeries,
  computeFloorPivots,
  computeOpeningRange,
  computeSessionVwap,
  analyze30mPivot,
  score30mSetup,
  computeRvolAtTime,
  detectRvolAtTimeSurge,
} from "../src/lead/pivot30mMath.js";
import ohlcHandler from "../api/ohlc.js";
import { createToken } from "../api/auth.js";

// Helper: convert "YYYY-MM-DD HH:MM" in EST (-05:00) or EDT (-04:00) to unix seconds.
function etSec(dateStr, hhmm, isEdt = false) {
  const offset = isEdt ? "-04:00" : "-05:00";
  return Math.floor(new Date(`${dateStr}T${hhmm}:00${offset}`).getTime() / 1000);
}

// Helper: generate consecutive 30m RTH bars starting at 09:30 ET on a given EST date.
function makeSessionBars(dateStr, specs, startSlot = 0) {
  const baseSec = etSec(dateStr, "09:30", false);
  return specs.map((s, idx) => ({
    time: baseSec + (startSlot + idx) * 1800,
    open: s.o,
    high: s.h,
    low: s.l,
    close: s.c,
    volume: s.v ?? 100000,
  }));
}

test("formatEtTime converts EST and EDT unix timestamps accurately", () => {
  // EST: 2026-01-15 09:30:00 EST = 14:30:00Z
  const estOpen = Math.floor(new Date("2026-01-15T14:30:00Z").getTime() / 1000);
  assert.deepEqual(formatEtTime(estOpen), {
    date: "2026-01-15",
    hhmm: "09:30",
    hour: 9,
    minute: 30,
    label: "9:30",
  });

  // EDT: 2026-07-15 09:30:00 EDT = 13:30:00Z
  const edtOpen = Math.floor(new Date("2026-07-15T13:30:00Z").getTime() / 1000);
  assert.deepEqual(formatEtTime(edtOpen), {
    date: "2026-07-15",
    hhmm: "09:30",
    hour: 9,
    minute: 30,
    label: "9:30",
  });

  // Afternoon EDT: 2026-07-15 15:30:00 EDT = 19:30:00Z
  const edtClose = Math.floor(new Date("2026-07-15T19:30:00Z").getTime() / 1000);
  assert.deepEqual(formatEtTime(edtClose), {
    date: "2026-07-15",
    hhmm: "15:30",
    hour: 15,
    minute: 30,
    label: "15:30",
  });

  // Invalid inputs return null
  assert.equal(formatEtTime(null), null);
  assert.equal(formatEtTime(undefined), null);
  assert.equal(formatEtTime(NaN), null);
  assert.equal(formatEtTime("2026-01-15"), null);
});

test("computeEmaSeries seeds with SMA and tracks standard EMA", () => {
  assert.deepEqual(computeEmaSeries([], 10), []);
  const shortBars = [{ close: 10 }, { close: 11 }];
  assert.deepEqual(computeEmaSeries(shortBars, 5), [null, null]);

  // Period 3 on closes [10, 11, 12, 15, 18]:
  // seed at idx 2 = (10+11+12)/3 = 11.00
  // k = 2 / (3 + 1) = 0.5
  // idx 3 = 15 * 0.5 + 11 * 0.5 = 13.00
  // idx 4 = 18 * 0.5 + 13 * 0.5 = 15.50
  const bars = [10, 11, 12, 15, 18].map((close) => ({ close }));
  assert.deepEqual(computeEmaSeries(bars, 3), [null, null, 11, 13, 15.5]);
});

test("computeFloorPivots computes CPR/R1/R2/S1/S2, enforces tc >= bc, and classifies bias", () => {
  // Case 1: Close near high (p > bcRaw)
  const bull = computeFloorPivots(110, 100, 108, 109);
  // p = 318/3 = 106, bcRaw = 105, tcRaw = 107 -> bc = 105, tc = 107
  // r1 = 212 - 100 = 112, s1 = 212 - 110 = 102, r2 = 116, s2 = 96
  assert.equal(bull.p, 106);
  assert.equal(bull.bc, 105);
  assert.equal(bull.tc, 107);
  assert.ok(bull.tc >= bull.bc);
  assert.equal(bull.r1, 112);
  assert.equal(bull.s1, 102);
  assert.equal(bull.r2, 116);
  assert.equal(bull.s2, 96);
  assert.equal(bull.bias, "ABOVE_CPR");
  assert.equal(bull.cprWidthPct, 1.89);

  // Inside CPR
  const inside = computeFloorPivots(110, 100, 108, 106);
  assert.equal(inside.bias, "INSIDE_CPR");

  // Below CPR
  const below = computeFloorPivots(110, 100, 108, 104);
  assert.equal(below.bias, "BELOW_CPR");

  // Case 2: Close near low (p < bcRaw -> tcRaw < bcRaw, must still keep tc >= bc)
  const bear = computeFloorPivots(110, 100, 102, 100.5);
  // p = 104, bcRaw = 105, tcRaw = 103 -> bc = 103, tc = 105
  assert.equal(bear.p, 104);
  assert.equal(bear.bc, 103);
  assert.equal(bear.tc, 105);
  assert.ok(bear.tc >= bear.bc);
  assert.equal(bear.bias, "BELOW_CPR");

  // No currentPrice -> null bias
  const noPrice = computeFloorPivots(110, 100, 108);
  assert.equal(noPrice.bias, null);

  // Invalid inputs -> null
  assert.equal(computeFloorPivots(100, 110, 105, 105), null);
  assert.equal(computeFloorPivots(0, 0, 0, 100), null);
});

test("computeOpeningRange classifies ORH_BO, ORL_BD, FAILED_HIGH, FAILED_LOW, and INSIDE", () => {
  // OR bar: high 105, low 100 (mid 102.5, rangePct 5.0)
  const orBar = { o: 101, h: 105, l: 100, c: 104 };

  // ORH_BO
  const boBars = makeSessionBars("2026-11-25", [orBar, { o: 104, h: 107, l: 103.5, c: 106.5 }]);
  const bo = computeOpeningRange(boBars);
  assert.equal(bo.sessionDate, "2026-11-25");
  assert.equal(bo.barIdx, 0);
  assert.equal(bo.orh, 105);
  assert.equal(bo.orl, 100);
  assert.equal(bo.mid, 102.5);
  assert.equal(bo.rangePct, 5);
  assert.equal(bo.status, "ORH_BO");
  assert.equal(bo.label, "ORH BO");

  // ORL_BD
  const bdBars = makeSessionBars("2026-11-25", [orBar, { o: 101, h: 102, l: 98.5, c: 99 }]);
  const bd = computeOpeningRange(bdBars);
  assert.equal(bd.status, "ORL_BD");
  assert.equal(bd.label, "ORL BD");

  // FAILED_HIGH: poked above 105 then closed back inside <= 105
  const fhBars = makeSessionBars("2026-11-25", [orBar, { o: 104, h: 106.2, l: 102, c: 103.5 }]);
  const fh = computeOpeningRange(fhBars);
  assert.equal(fh.status, "FAILED_HIGH");
  assert.equal(fh.label, "FAILED HI");

  // FAILED_LOW: poked below 100 then reclaimed inside >= 100
  const flBars = makeSessionBars("2026-11-25", [orBar, { o: 101, h: 103, l: 99.1, c: 102 }]);
  const fl = computeOpeningRange(flBars);
  assert.equal(fl.status, "FAILED_LOW");
  assert.equal(fl.label, "FAILED LO");

  // INSIDE: never exceeded ORH or ORL
  const inBars = makeSessionBars("2026-11-25", [orBar, { o: 103, h: 104.5, l: 101, c: 103.2 }]);
  const inside = computeOpeningRange(inBars);
  assert.equal(inside.status, "INSIDE");
  assert.equal(inside.label, "INSIDE OR");

  // Live price override triggers ORH_BO even if last bar close was inside
  const liveBo = computeOpeningRange(inBars, 105.5);
  assert.equal(liveBo.status, "ORH_BO");
});

test("analyze30mPivot detects ARMED on last red bar of 3-red pullback (@1ChartMaster style)", () => {
  const day1 = makeSessionBars("2026-11-24", [
    { o: 96, h: 98, l: 95, c: 97.5 },
    { o: 97.5, h: 99.5, l: 97, c: 99 },
    { o: 99, h: 101, l: 98.5, c: 100.5 },
  ]);
  const day2 = makeSessionBars("2026-11-25", [
    { o: 101, h: 106, l: 100.5, c: 105 }, // OR bar (green)
    { o: 105, h: 105.2, l: 103.5, c: 103.8 }, // red 1
    { o: 103.8, h: 104.0, l: 102.2, c: 102.5 }, // red 2
    { o: 102.5, h: 103.0, l: 101.0, c: 101.4 }, // red 3 = pivot bar (entry = 103.0, stop = 101.0)
    { o: 101.5, h: 102.7, l: 101.2, c: 102.6 }, // green inside pause bar (hasn't broken 103.0 yet)
  ]);

  const res = analyze30mPivot([...day1, ...day2], { livePrice: 102.6 });
  assert.equal(res.ok, true);
  assert.equal(res.pivot.state, "ARMED");
  assert.equal(res.pivot.shortLabel, "ARMED");
  assert.equal(res.pivot.label, "BUY > $103.00");
  assert.equal(res.pivot.tone, "amber");
  assert.equal(res.pivot.redCount, 3);
  assert.equal(res.pivot.entry, 103);
  assert.equal(res.pivot.stop, 101);
  assert.equal(res.pivot.riskPct, 1.94);
  assert.equal(res.pivot.target2R, 107);
  assert.equal(res.pivot.target3R, 109);
  assert.equal(res.pivot.pivotBarIdx, 6);
  assert.equal(res.pivot.barsSincePivot, 1);
  assert.equal(res.pivot.triggerBarIdx, null);
  assert.equal(res.pivot.triggerTime, null);
  assert.equal(res.pivot.distToEntryPct, 0.39);
  // Floor pivots derived from day1 (H=101, L=95, C=100.5)
  assert.ok(res.floorPivots);
  assert.equal(res.floorPivots.p, 98.83);
  assert.equal(res.floorPivots.bias, "ABOVE_CPR");
});

test("analyze30mPivot detects TRIGGERED on break of last red bar high with +2R target and live R-multiple", () => {
  const bars = makeSessionBars("2026-11-25", [
    { o: 100, h: 105, l: 99.5, c: 104.5 }, // green
    { o: 104.5, h: 104.6, l: 103.0, c: 103.2 }, // red 1
    { o: 103.2, h: 104.0, l: 102.0, c: 102.2 }, // red 2 = pivot bar (entry = 104.0, stop = 102.0, risk = 2.0)
    { o: 102.3, h: 106.5, l: 102.1, c: 106.0 }, // green breakout trigger bar (breaks above 104.0)
  ]);

  const res = analyze30mPivot(bars, { livePrice: 107.0 });
  assert.equal(res.ok, true);
  assert.equal(res.pivot.state, "TRIGGERED");
  assert.equal(res.pivot.tone, "green");
  assert.equal(res.pivot.entry, 104);
  assert.equal(res.pivot.stop, 102);
  assert.equal(res.pivot.target2R, 108);
  assert.equal(res.pivot.target3R, 110);
  assert.equal(res.pivot.rMultipleNow, 1.5);
  assert.equal(res.pivot.pivotBarIdx, 2);
  assert.equal(res.pivot.triggerBarIdx, 3);
  assert.equal(res.pivot.triggerTime, bars[3].time);
  assert.equal(res.openingRange.status, "ORH_BO");
});

test("analyze30mPivot catches NVDA-style morning 3-red tight pivot and keeps it TRIGGERED (+5.27R) through session close", () => {
  const bars = makeSessionBars("2026-11-25", [
    { o: 144.0, h: 146.0, l: 143.8, c: 145.6 }, // 09:30 green
    { o: 145.6, h: 145.7, l: 143.2, c: 143.5 }, // 10:00 red 1
    { o: 143.5, h: 143.7, l: 142.1, c: 142.3 }, // 10:30 red 2
    { o: 142.3, h: 142.79, l: 141.55, c: 141.9 }, // 11:00 red 3 (tight pivot: Entry 142.79, Stop 141.55, Risk 1.24 / 0.87%)
    { o: 142.0, h: 144.3, l: 141.8, c: 144.1 }, // 11:30 green trigger bar (breaks 142.79)
    { o: 144.1, h: 146.2, l: 144.0, c: 146.0 }, // 12:00
    { o: 146.0, h: 147.8, l: 145.9, c: 147.5 }, // 12:30
    { o: 147.5, h: 148.4, l: 147.3, c: 148.2 }, // 13:00
    { o: 148.2, h: 148.7, l: 148.0, c: 148.5 }, // 13:30
    { o: 148.5, h: 148.9, l: 148.3, c: 148.7 }, // 14:00
    { o: 148.7, h: 149.1, l: 148.5, c: 148.9 }, // 14:30
    { o: 148.9, h: 149.3, l: 148.8, c: 149.1 }, // 15:00
    { o: 149.1, h: 150.37, l: 149.0, c: 149.32 }, // 15:30 close (9 bars after 11:00 pivot)
  ]);

  const res = analyze30mPivot(bars, { livePrice: 149.32 });
  assert.equal(res.ok, true);
  assert.equal(res.pivot.state, "TRIGGERED");
  assert.equal(res.pivot.entry, 142.79);
  assert.equal(res.pivot.stop, 141.55);
  assert.equal(res.pivot.riskPct, 0.87);
  assert.equal(res.pivot.rMultipleNow, 5.27);
  assert.equal(res.pivot.pivotBarIdx, 3);
  assert.equal(res.pivot.triggerBarIdx, 4);
  assert.equal(res.pivot.barsSincePivot, 9);
});

test("analyze30mPivot detects active PULLBACK on wide trailing red selloff vs ARMED on tight trailing red bar", () => {
  // Wide heavy red selloff (last bar range > 2.5% and close far below high) -> PULLBACK
  const wideBars = makeSessionBars("2026-11-25", [
    { o: 100, h: 106, l: 99.5, c: 105.5 },
    { o: 105.5, h: 106.5, l: 105, c: 106.0 },
    { o: 106.0, h: 106.1, l: 103.5, c: 103.8 }, // red 1
    { o: 103.8, h: 104.0, l: 101.2, c: 101.5 }, // red 2
    { o: 101.5, h: 102.5, l: 98.5, c: 99.0 }, // wide red 3 (riskPct 3.9%, dist 3.5%)
  ]);
  const pb = analyze30mPivot(wideBars);
  assert.equal(pb.ok, true);
  assert.equal(pb.pivot.state, "PULLBACK");
  assert.equal(pb.pivot.shortLabel, "PULLBACK");
  assert.equal(pb.pivot.label, "PULLBACK (3 red)");
  assert.equal(pb.pivot.tone, "cyan");
  assert.equal(pb.pivot.redCount, 3);
  assert.equal(pb.pivot.entry, 102.5);
  assert.equal(pb.pivot.stop, 98.5);

  // Tight stabilizing 3rd red bar (riskPct ~0.9%) -> ARMED immediately so buy-stop can be placed
  const tightBars = makeSessionBars("2026-11-25", [
    { o: 144.0, h: 146.0, l: 143.8, c: 145.6 },
    { o: 145.6, h: 145.7, l: 143.2, c: 143.5 },
    { o: 143.5, h: 143.7, l: 142.1, c: 142.3 },
    { o: 142.3, h: 142.79, l: 141.55, c: 141.9 },
  ]);
  const armed = analyze30mPivot(tightBars);
  assert.equal(armed.pivot.state, "ARMED");
  assert.equal(armed.pivot.label, "BUY > $142.79");
  assert.equal(armed.pivot.stop, 141.55);
  assert.equal(armed.pivot.pivotBarIdx, 3);
});

test("analyze30mPivot marks pivot STOPPED when subsequent bar or livePrice breaks stop", () => {
  const bars = makeSessionBars("2026-11-25", [
    { o: 100, h: 105, l: 99.5, c: 104.5 },
    { o: 104.5, h: 104.6, l: 103.0, c: 103.2 }, // red 1
    { o: 103.2, h: 104.0, l: 102.0, c: 102.2 }, // red 2 = pivot bar (entry = 104.0, stop = 102.0)
    { o: 102.3, h: 104.5, l: 102.1, c: 104.2 }, // green breakout bar (triggers above 104.0)
    { o: 104.1, h: 104.2, l: 101.4, c: 101.6 }, // single red bar breaks below stop 102.0
  ]);

  const res = analyze30mPivot(bars);
  assert.equal(res.ok, true);
  assert.equal(res.pivot.state, "STOPPED");
  assert.equal(res.pivot.tone, "red");
  assert.equal(res.pivot.stop, 102);
});

test("analyze30mPivot detects 1-red EMA-touch pullback pivot", () => {
  // Build 10 steady bars around 100 so EMA10 settles near 100.75, then 1 red bar dipping to EMA10.
  const specs = [];
  for (let i = 0; i < 10; i++) {
    const base = 100 + i * 0.1;
    specs.push({ o: base, h: base + 0.4, l: base - 0.1, c: base + 0.3 });
  }
  // Bar 10 is 1 red candle dipping to 100.70 (right into EMA10) with high 101.5.
  specs.push({ o: 101.4, h: 101.5, l: 100.7, c: 100.9 });
  // Bar 11 is green bar holding inside (hasn't broken 101.5 yet -> ARMED; if it broke 101.5 -> TRIGGERED).
  specs.push({ o: 100.95, h: 101.45, l: 100.85, c: 101.4 });

  const bars = makeSessionBars("2026-11-25", specs);
  const res = analyze30mPivot(bars, { livePrice: 101.4 });
  assert.equal(res.ok, true);
  assert.equal(res.pivot.state, "ARMED");
  assert.equal(res.pivot.redCount, 1);
  assert.equal(res.pivot.nearEma, true);
  assert.equal(res.pivot.entry, 101.5);
  assert.equal(res.pivot.stop, 100.7);
});

test("analyze30mPivot handles empty and very short inputs gracefully", () => {
  const empty = analyze30mPivot([]);
  assert.equal(empty.ok, false);
  assert.equal(empty.lastPrice, null);
  assert.equal(empty.pivot.state, "NONE");
  assert.equal(empty.openingRange, null);
  assert.equal(empty.floorPivots, null);
  assert.equal(empty.summary, "No 30m bars available.");

  const nil = analyze30mPivot(null);
  assert.equal(nil.ok, false);
  assert.equal(nil.pivot.state, "NONE");

  const oneBar = analyze30mPivot(makeSessionBars("2026-11-25", [{ o: 50, h: 52, l: 49, c: 51 }]));
  assert.equal(oneBar.ok, true);
  assert.equal(oneBar.lastPrice, 51);
  assert.equal(oneBar.pivot.state, "NONE");
  assert.equal(oneBar.openingRange.status, "INSIDE");
});

test("score30mSetup orders TRIGGERED > ARMED > ORH_BO > PULLBACK > WATCH", () => {
  const triggered = score30mSetup(
    { ok: true, pivot: { state: "TRIGGERED", rMultipleNow: 0.8 }, openingRange: { status: "ORH_BO" } },
    { rs_rank: 92 },
  );
  const armed = score30mSetup(
    { ok: true, pivot: { state: "ARMED", distToEntryPct: 0.9 }, openingRange: { status: "INSIDE" } },
    { rs_rank: 99 },
  );
  const orhBo = score30mSetup(
    { ok: true, pivot: { state: "NONE" }, openingRange: { status: "ORH_BO" } },
    { rs_rank: 98 },
  );
  const pullback = score30mSetup(
    { ok: true, pivot: { state: "PULLBACK" }, openingRange: { status: "INSIDE" } },
    { rs_rank: 97 },
  );
  const watch = score30mSetup(
    { ok: true, pivot: { state: "NONE" }, openingRange: { status: "INSIDE" } },
    { rs_rank: 99 },
  );

  assert.equal(triggered.badge, "TRIGGERED");
  assert.equal(triggered.actionable, true);
  assert.equal(armed.badge, "ARMED");
  assert.equal(armed.actionable, true);
  assert.equal(orhBo.badge, "ORH BO");
  assert.equal(orhBo.actionable, true);
  assert.equal(pullback.badge, "PULLBACK");
  assert.equal(pullback.actionable, true);
  assert.equal(watch.badge, "WATCH");
  assert.equal(watch.actionable, false);

  assert.ok(triggered.score > armed.score, `${triggered.score} > ${armed.score}`);
  assert.ok(armed.score > orhBo.score, `${armed.score} > ${orhBo.score}`);
  assert.ok(orhBo.score > pullback.score, `${orhBo.score} > ${pullback.score}`);
  assert.ok(pullback.score > watch.score, `${pullback.score} > ${watch.score}`);
});

test("computeRvolAtTime computes per-slot RVol, cumulative RVol, percentile rank, and persistence stats", () => {
  // Day 0 (partial first day — PineScript starts daysDone = -1 so day 0 is NOT averaged)
  const day0 = makeSessionBars("2026-11-18", [
    { o: 100, h: 101, l: 99, c: 100.5, v: 9999999 }, // outlier on partial day 0 must be ignored
  ]);
  // Day 1 & Day 2 (completed prior days): slot 0 (9:30) avg = 1000, slot 1 (10:00) avg = 500, slot 2 (10:30) avg = 400
  const day1 = makeSessionBars("2026-11-19", [
    { o: 100, h: 101, l: 99, c: 100.5, v: 800 },
    { o: 100.5, h: 101, l: 100, c: 100.8, v: 400 },
    { o: 100.8, h: 101.2, l: 100.5, c: 101, v: 300 },
  ]);
  const day2 = makeSessionBars("2026-11-20", [
    { o: 101, h: 102, l: 100.5, c: 101.5, v: 1200 },
    { o: 101.5, h: 102, l: 101, c: 101.2, v: 600 },
    { o: 101.2, h: 101.8, l: 101, c: 101.6, v: 500 },
  ]);
  // Day 3 (today):
  //   slot 0: vol 2000 (up) -> barRvol = 2.0x, cum = 2.0x (100th %ile)
  //   slot 1: vol 1000 (down) -> barRvol = 2.0x, cum = 2.0x
  //   slot 2: vol 200 (up) -> barRvol = 0.5x, cum = 3200 / 1900 = 1.68x
  const day3 = makeSessionBars("2026-11-23", [
    { o: 102, h: 104, l: 101.8, c: 103.8, v: 2000 },
    { o: 103.8, h: 104, l: 102.5, c: 102.8, v: 1000 },
    { o: 102.8, h: 103.5, l: 102.7, c: 103.4, v: 200 },
  ]);

  const res = computeRvolAtTime([...day0, ...day1, ...day2, ...day3], { lookback: 20 });
  assert.equal(res.ok, true);
  assert.equal(res.bars[0].rvolBar, null);
  assert.equal(res.bars[1].rvolBar, null);
  assert.equal(res.bars[7].rvolBar, 2);
  assert.equal(res.bars[7].rvolCum, 2);
  assert.equal(Math.round(res.bars[7].logBar * 100) / 100, 1);
  assert.equal(res.bars[8].rvolBar, 2);
  assert.equal(res.bars[8].rvolCum, 2);
  assert.equal(res.bars[9].rvolBar, 0.5);
  assert.equal(Math.round(res.bars[9].logBar * 100) / 100, -1);
  assert.equal(res.bars[9].rvolCum, 1.68);
  assert.equal(res.bars[9].pctRank, 100);

  assert.equal(res.summary.daysAvg, 2);
  assert.equal(res.summary.isShort, true);
  assert.equal(res.summary.barsAbove, 2);
  assert.equal(res.summary.barsToday, 3);
  assert.equal(res.summary.barsAbovePct, 67);
  assert.equal(res.summary.cumRvol, 1.68);
  assert.equal(res.summary.barRvol, 0.5);
  assert.equal(res.summary.cumPctile, 100);
  assert.equal(res.summary.cumPctileLabel, "100th");
  assert.equal(res.summary.upDnRatio, 2);
  assert.equal(res.summary.upVolPct, 67);
});

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (data) => { res.body = data; return res; };
  res.end = () => res;
  return res;
}

test("GET /api/ohlc batch mode enforces auth, dedupes/caps at 24, tolerates errors, and caches", async () => {
  const prevPin = process.env.TP_PIN;
  const prevSecret = process.env.TP_SESSION_SECRET;
  const prevFmp = process.env.FMP_API_KEY;
  const origFetch = globalThis.fetch;

  try {
    process.env.TP_PIN = "2468";
    process.env.TP_SESSION_SECRET = "test-secret";
    process.env.FMP_API_KEY = "dummy-fmp-key";
    const tok = createToken("2468");

    // Unauthenticated batch request must return 401
    const unauthRes = mockRes();
    await ohlcHandler({ method: "GET", query: { tickers: "NVDA,DKS" }, headers: {} }, unauthRes);
    assert.equal(unauthRes.statusCode, 401);
    assert.equal(unauthRes.headers["Cache-Control"], "private, no-store");

    // Mock FMP fetch: count calls, fail one ticker ("BADONE")
    const calls = [];
    globalThis.fetch = async (url) => {
      const m = /symbol=([^&]+)/.exec(url);
      const sym = m ? decodeURIComponent(m[1]) : "";
      calls.push(sym);
      if (sym === "BADONE") {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => [
          { date: "2026-11-25 10:00:00", open: 101, high: 103, low: 100.5, close: 102.5, volume: 50000 },
          { date: "2026-11-25 09:30:00", open: 100, high: 102, low: 99.5, close: 101, volume: 80000 },
        ],
      };
    };

    // 26 unique tickers + duplicate + failing ticker -> capped at 24
    const syms = ["nvda", "NVDA", "BADONE"];
    for (let i = 1; i <= 25; i++) syms.push(`SYM${i}`);
    const batchRes = mockRes();
    await ohlcHandler(
      {
        method: "GET",
        query: { tickers: syms.join(",") },
        headers: { authorization: `Bearer ${tok}` },
      },
      batchRes,
    );

    assert.equal(batchRes.statusCode, 200);
    assert.equal(batchRes.headers["Cache-Control"], "private, max-age=30");
    assert.equal(batchRes.body.ok, true);
    assert.equal(batchRes.body.interval, "30m");
    assert.equal(calls.length, 24, "should cap batch fetch at 24 unique tickers");
    assert.equal(batchRes.body.items.BADONE, undefined, "failed ticker omitted without failing batch");
    assert.equal(batchRes.body.items.NVDA.length, 2);
    assert.ok(batchRes.body.items.NVDA[0].time < batchRes.body.items.NVDA[1].time, "bars sorted oldest -> newest");

    // Second call for NVDA should hit warm 60s cache (0 new fetch calls)
    const callsBefore = calls.length;
    const cachedRes = mockRes();
    await ohlcHandler(
      {
        method: "GET",
        query: { tickers: "NVDA", interval: "30m" },
        headers: { authorization: `Bearer ${tok}` },
      },
      cachedRes,
    );
    assert.equal(cachedRes.statusCode, 200);
    assert.equal(calls.length, callsBefore, "warm cache should avoid re-fetching NVDA");
    assert.equal(cachedRes.body.items.NVDA.length, 2);
  } finally {
    globalThis.fetch = origFetch;
    if (prevPin === undefined) delete process.env.TP_PIN; else process.env.TP_PIN = prevPin;
    if (prevSecret === undefined) delete process.env.TP_SESSION_SECRET; else process.env.TP_SESSION_SECRET = prevSecret;
    if (prevFmp === undefined) delete process.env.FMP_API_KEY; else process.env.FMP_API_KEY = prevFmp;
  }
});

test("analyze30mPivot & score30mSetup reject counter-trend (trendUp === false) dead-cat bounces from ARMED/TRIGGERED", () => {
  // Build 22 bars across 2 days in a steady downtrend so close < EMA20 and EMA10 < EMA20.
  const day1Specs = [];
  for (let i = 0; i < 13; i++) {
    const o = 120 - i * 1.1;
    day1Specs.push({ o, h: o + 0.3, l: o - 1.2, c: o - 1.0, v: 100000 });
  }
  const day2Specs = [];
  for (let i = 0; i < 7; i++) {
    const o = 105 - i * 1.0;
    day2Specs.push({ o, h: o + 0.2, l: o - 1.1, c: o - 0.9, v: 100000 });
  }
  // 2 tight red bars around 98 -> 97 (riskPct ~1.0%), followed by a dead-cat bounce above red-bar high
  // while still well below EMA10 and EMA20.
  const armedDay2 = [
    ...day2Specs,
    { o: 98.0, h: 98.2, l: 97.3, c: 97.5, v: 80000 }, // red 1
    { o: 97.5, h: 97.8, l: 96.9, c: 97.1, v: 70000 }, // red 2 (tight pivot: entry 97.8, stop 96.9)
    { o: 97.2, h: 97.6, l: 97.0, c: 97.5, v: 90000 }, // green inside pause (would be ARMED if trendUp)
  ];
  const trigDay2 = [
    ...day2Specs,
    { o: 98.0, h: 98.2, l: 97.3, c: 97.5, v: 80000 },
    { o: 97.5, h: 97.8, l: 96.9, c: 97.1, v: 70000 },
    { o: 97.2, h: 98.6, l: 97.1, c: 98.4, v: 150000 }, // bounce above 97.8 (would be TRIGGERED if trendUp)
  ];

  const day1 = makeSessionBars("2026-11-24", day1Specs);
  const resArmed = analyze30mPivot([...day1, ...makeSessionBars("2026-11-25", armedDay2)]);
  assert.equal(resArmed.ok, true);
  assert.equal(resArmed.trendUp, false);
  assert.equal(resArmed.pivot.state, "WATCH");
  assert.equal(resArmed.pivot.label, "COUNTER-TREND");
  assert.equal(resArmed.pivot.entry, null);
  const scoredArmed = score30mSetup(resArmed, { rs_rank: 96 });
  assert.equal(scoredArmed.badge, "WATCH");
  assert.equal(scoredArmed.actionable, false);

  const resTrig = analyze30mPivot([...day1, ...makeSessionBars("2026-11-25", trigDay2)]);
  assert.equal(resTrig.ok, true);
  assert.equal(resTrig.trendUp, false);
  assert.equal(resTrig.pivot.state, "WATCH");
  assert.notEqual(resTrig.pivot.state, "TRIGGERED");
  const scoredTrig = score30mSetup(resTrig, { rs_rank: 96 });
  assert.equal(scoredTrig.badge, "WATCH");
  assert.equal(scoredTrig.actionable, false);

  // Direct score30mSetup guard even if a synthetic analysis marks trendUp: false
  const directDowngrade = score30mSetup(
    { ok: true, trendUp: false, pivot: { state: "TRIGGERED", rMultipleNow: 1.1 }, openingRange: { status: "ORH_BO" } },
    { rs_rank: 99 },
  );
  assert.equal(directDowngrade.badge, "WATCH");
  assert.equal(directDowngrade.actionable, false);
});

test("analyze30mPivot enforces bar riskPct bounds across historical indices (i < lastIdx) and scales with adr20", () => {
  // Pivot bar at i = 2 (< lastIdx = 3) has entry = 104.0, stop = 100.8 -> riskPct = 3.08% (> 2.5% default, <= 3.5% cap).
  const bars308 = makeSessionBars("2026-11-25", [
    { o: 100, h: 105.5, l: 99.8, c: 105.0, v: 150000 },
    { o: 105.0, h: 105.1, l: 103.5, c: 103.8, v: 90000 }, // red 1
    { o: 103.8, h: 104.0, l: 100.8, c: 101.5, v: 85000 }, // red 2 = oversized stop (3.08% risk)
    { o: 101.8, h: 106.2, l: 101.6, c: 105.8, v: 160000 }, // breakout bar
  ]);

  // Default maxRiskPct = 2.5% rejects the 3.08% historical stop pivot
  const rejectedDefault = analyze30mPivot(bars308);
  assert.equal(rejectedDefault.ok, true);
  assert.equal(rejectedDefault.pivot.state, "NONE");

  // With adr20 = 5.0 -> maxRiskPct = min(3.5, max(2.5, 3.75)) = 3.5%, so 3.08% is accepted
  const acceptedAdr = analyze30mPivot(bars308, { adr20: 5.0 });
  assert.equal(acceptedAdr.ok, true);
  assert.equal(acceptedAdr.pivot.state, "TRIGGERED");
  assert.equal(acceptedAdr.pivot.riskPct, 3.08);

  // Even with high adr20 (8.0), a 3.85% stop (> 3.5% hard cap) at i < lastIdx is still rejected
  const bars385 = makeSessionBars("2026-11-25", [
    { o: 100, h: 105.5, l: 99.8, c: 105.0, v: 150000 },
    { o: 105.0, h: 105.1, l: 103.5, c: 103.8, v: 90000 },
    { o: 103.8, h: 104.0, l: 100.0, c: 101.2, v: 85000 }, // riskPct = 3.85%
    { o: 101.5, h: 106.0, l: 101.2, c: 105.5, v: 160000 },
  ]);
  const rejectedCap = analyze30mPivot(bars385, { adr20: 8.0 });
  assert.equal(rejectedCap.pivot.state, "NONE");

  // Wide trailing red bar at i === lastIdx must stay PULLBACK even if livePrice pokes above entry
  const trailingWide = makeSessionBars("2026-11-25", [
    { o: 100, h: 105.5, l: 99.8, c: 105.0 },
    { o: 105.0, h: 105.1, l: 103.5, c: 103.8 },
    { o: 103.8, h: 104.0, l: 100.0, c: 101.2 }, // 3.85% risk at lastIdx
  ]);
  const wideLive = analyze30mPivot(trailingWide, { livePrice: 104.5 });
  assert.equal(wideLive.pivot.state, "PULLBACK");
});

test("analyze30mPivot rejects 1-cent low-volume wick fakeout and confirms on close, high-vol/RVol@T, or livePrice", () => {
  const base = [
    { o: 100, h: 105, l: 99.8, c: 104.5, v: 200000 }, // strong up bar (priorUpVol = 200k)
    { o: 104.5, h: 104.6, l: 103.2, c: 103.5, v: 100000 }, // red 1
    { o: 103.5, h: 104.0, l: 102.2, c: 102.6, v: 100000 }, // red 2 (entry = 104.0, stop = 102.2, avgRedVol = 100k)
  ];

  // 1) 1-cent low-volume wick fakeout: pokes to 104.01, closes back at 103.4 on weak 60k vol -> stays ARMED
  const fakeoutBars = makeSessionBars("2026-11-25", [
    ...base,
    { o: 102.7, h: 104.01, l: 102.6, c: 103.4, v: 60000 },
  ]);
  const fakeout = analyze30mPivot(fakeoutBars);
  assert.equal(fakeout.pivot.state, "ARMED");
  assert.equal(fakeout.pivot.pullbackVolDry, true);

  // 2) Same 1-cent wick poke on strong volume (150k >= 1.2 * 100k) -> confirmed TRIGGERED
  const highVolWickBars = makeSessionBars("2026-11-25", [
    ...base,
    { o: 102.7, h: 104.01, l: 102.6, c: 103.4, v: 150000 },
  ]);
  const highVolWick = analyze30mPivot(highVolWickBars);
  assert.equal(highVolWick.pivot.state, "TRIGGERED");
  assert.equal(highVolWick.pivot.triggerBarIdx, 3);

  // 3) Closed-bar break above entry even on lighter volume -> confirmed TRIGGERED
  const closedBreakBars = makeSessionBars("2026-11-25", [
    ...base,
    { o: 102.7, h: 104.4, l: 102.6, c: 104.2, v: 60000 },
  ]);
  const closedBreak = analyze30mPivot(closedBreakBars);
  assert.equal(closedBreak.pivot.state, "TRIGGERED");
  assert.equal(closedBreak.pivot.triggerBarIdx, 3);

  // 4) Weak wick bar + livePrice currently holding above entry -> confirmed TRIGGERED
  const liveHold = analyze30mPivot(fakeoutBars, { livePrice: 104.3 });
  assert.equal(liveHold.pivot.state, "TRIGGERED");

  // 5) Multi-day RVol@T confirmation on wick bar: slot 3 (11:00) historical avg = 1000
  const day0 = makeSessionBars("2026-11-18", [
    { o: 95, h: 96, l: 94.5, c: 95.5, v: 5000 },
  ]);
  const day1 = makeSessionBars("2026-11-19", [
    { o: 96, h: 97, l: 95.8, c: 96.8, v: 1000 },
    { o: 96.8, h: 97.5, l: 96.5, c: 97.2, v: 1000 },
    { o: 97.2, h: 98.0, l: 97.0, c: 97.8, v: 1000 },
    { o: 97.8, h: 98.5, l: 97.6, c: 98.2, v: 1000 },
  ]);
  const day2 = makeSessionBars("2026-11-20", [
    { o: 98.2, h: 99.0, l: 98.0, c: 98.8, v: 1000 },
    { o: 98.8, h: 99.5, l: 98.6, c: 99.2, v: 1000 },
    { o: 99.2, h: 100.0, l: 99.0, c: 99.8, v: 1000 },
    { o: 99.8, h: 100.5, l: 99.6, c: 100.2, v: 1000 },
  ]);
  const todayBase = [
    { o: 100.5, h: 105.0, l: 100.2, c: 104.6, v: 1600 },
    { o: 104.6, h: 104.7, l: 103.3, c: 103.6, v: 700 },
    { o: 103.6, h: 104.0, l: 102.4, c: 102.8, v: 700 },
  ];
  // Low RVol@T wick (v = 800 -> rvolBar = 0.8 < 1.2) rejected even though 800 > 700
  const lowRvolRes = analyze30mPivot([
    ...day0, ...day1, ...day2,
    ...makeSessionBars("2026-11-23", [...todayBase, { o: 102.9, h: 104.05, l: 102.8, c: 103.5, v: 800 }]),
  ]);
  assert.equal(lowRvolRes.pivot.state, "ARMED");

  // High RVol@T wick (v = 1500 -> rvolBar = 1.5 >= 1.2) confirmed
  const highRvolRes = analyze30mPivot([
    ...day0, ...day1, ...day2,
    ...makeSessionBars("2026-11-23", [...todayBase, { o: 102.9, h: 104.05, l: 102.8, c: 103.5, v: 1500 }]),
  ]);
  assert.equal(highRvolRes.pivot.state, "TRIGGERED");
  assert.equal(highRvolRes.pivot.triggerRvol, 1.5);
});

test("computeSessionVwap, analyze30mPivot, and score30mSetup compute session VWAP / VolDry quality boost", () => {
  // Prior day bars must be excluded from today's session VWAP
  const priorDay = makeSessionBars("2026-11-24", [
    { o: 50, h: 52, l: 49, c: 51, v: 999999 },
  ]);
  // Today:
  //   bar 0: tp = (103 + 99 + 101) / 3 = 101, vol = 1000 -> pv = 101000
  //   bar 1: tp = (107 + 101 + 104) / 3 = 104, vol = 3000 -> pv = 312000
  //   VWAP = 413000 / 4000 = 103.25
  const today = makeSessionBars("2026-11-25", [
    { o: 100, h: 103, l: 99, c: 101, v: 1000 },
    { o: 101, h: 107, l: 101, c: 104, v: 3000 },
  ]);

  const vwapAbove = computeSessionVwap([...priorDay, ...today]);
  assert.equal(vwapAbove.sessionVwap, 103.25);
  assert.equal(vwapAbove.aboveVwap, true);

  const vwapBelow = computeSessionVwap([...priorDay, ...today], 102.5);
  assert.equal(vwapBelow.sessionVwap, 103.25);
  assert.equal(vwapBelow.aboveVwap, false);

  const analysis = analyze30mPivot([...priorDay, ...today], { livePrice: 104.0 });
  assert.equal(analysis.sessionVwap, 103.25);
  assert.equal(analysis.aboveVwap, true);

  // score30mSetup rewards pullbackVolDry and aboveVwap with subtle quality bonus
  const baseScore = score30mSetup(
    { ok: true, trendUp: true, aboveVwap: false, pivot: { state: "ARMED", distToEntryPct: 0.8, pullbackVolDry: false } },
    { rs_rank: 95 },
  );
  const dryVwapScore = score30mSetup(
    { ok: true, trendUp: true, aboveVwap: true, pivot: { state: "ARMED", distToEntryPct: 0.8, pullbackVolDry: true } },
    { rs_rank: 95 },
  );
  assert.ok(dryVwapScore.score > baseScore.score, `${dryVwapScore.score} > ${baseScore.score}`);
});

test("detectRvolAtTimeSurge detects bull (green 2x-4x) and bear (red 2x-4x) high cumulative percentile surges", () => {
  // Build 1 partial day0 + 5 completed prior sessions (avg slot vol = 1000 each slot)
  const history = [
    ...makeSessionBars("2026-11-10", [{ o: 100, h: 101, l: 99, c: 100.5, v: 50000 }]),
    ...["2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16", "2026-11-17"].flatMap((d, di) =>
      makeSessionBars(d, [
        { o: 100, h: 101, l: 99, c: 100.5, v: 800 + di * 100 },
        { o: 100.5, h: 101.2, l: 100, c: 100.8, v: 800 + di * 100 },
        { o: 100.8, h: 101.5, l: 100.4, c: 101.1, v: 800 + di * 100 },
        { o: 101.1, h: 101.8, l: 100.8, c: 101.3, v: 800 + di * 100 },
      ])
    ),
  ];

  // 1) Bullish stepping 3-bar green 2x-4x cluster (2.5x -> 3.1x -> 3.8x) at 100th %ile
  const bullToday = makeSessionBars("2026-11-18", [
    { o: 101, h: 102, l: 100.8, c: 101.8, v: 2500 },
    { o: 101.8, h: 103.2, l: 101.7, c: 103.0, v: 3100 },
    { o: 103.0, h: 104.8, l: 102.9, c: 104.6, v: 3800 },
  ]);
  const bullBars = [...history, ...bullToday];
  const bullRvol = computeRvolAtTime(bullBars);
  const bullSurge = detectRvolAtTimeSurge(bullRvol);
  assert.equal(bullSurge.active, true);
  assert.equal(bullSurge.direction, "bull");
  assert.equal(bullSurge.strength, "strong");
  assert.equal(bullSurge.streak, 3);
  assert.equal(bullSurge.stepping, true);
  assert.equal(bullSurge.cumRising, true);
  assert.equal(bullSurge.cumPctile, 100);
  assert.deepEqual(bullSurge.barRvols, [2.5, 3.1, 3.8]);
  assert.equal(bullSurge.upVolPct, 100);
  assert.ok(bullSurge.score > 90, `bullSurge.score=${bullSurge.score}`);

  // Attached automatically onto analyze30mPivot
  const bullPivot = analyze30mPivot(bullBars, { livePrice: 104.6 });
  assert.equal(bullPivot.rvolSurge?.active, true);
  assert.equal(bullPivot.rvolSurge?.direction, "bull");
  assert.equal(bullPivot.rvolSurge?.streak, 3);

  // 2) Opposite condition: Bearish stepping 3-bar red 2x-4x cluster at 100th %ile
  const bearToday = makeSessionBars("2026-11-18", [
    { o: 104.0, h: 104.2, l: 102.5, c: 102.6, v: 2400 },
    { o: 102.6, h: 102.8, l: 100.8, c: 101.0, v: 3000 },
    { o: 101.0, h: 101.2, l: 98.8, c: 99.0, v: 3700 },
  ]);
  const bearPivot = analyze30mPivot([...history, ...bearToday], { livePrice: 99.0 });
  assert.equal(bearPivot.rvolSurge?.active, true);
  assert.equal(bearPivot.rvolSurge?.direction, "bear");
  assert.equal(bearPivot.rvolSurge?.strength, "strong");
  assert.equal(bearPivot.rvolSurge?.streak, 3);
  assert.equal(bearPivot.rvolSurge?.stepping, true);
  assert.equal(bearPivot.rvolSurge?.dnVolPct, 100);
  assert.deepEqual(bearPivot.rvolSurge?.barRvols, [2.4, 3, 3.7]);

  // 3) Newly opened forming quiet bar preserves prior 2x-4x streak, while heavy opposite reversal invalidates it
  const formingToday = [
    ...bullToday,
    ...makeSessionBars("2026-11-18", [{ o: 104.6, h: 104.9, l: 104.4, c: 104.5, v: 400 }], 3),
  ];
  const formingSurge = detectRvolAtTimeSurge(computeRvolAtTime([...history, ...formingToday]));
  assert.equal(formingSurge.active, true);
  assert.equal(formingSurge.direction, "bull");
  assert.equal(formingSurge.streak, 3);

  const reversedToday = [
    ...bullToday,
    ...makeSessionBars("2026-11-18", [{ o: 104.6, h: 104.7, l: 102.0, c: 102.2, v: 1500 }], 3),
  ];
  const reversedSurge = detectRvolAtTimeSurge(computeRvolAtTime([...history, ...reversedToday]));
  assert.equal(reversedSurge.active, false);

  // 4) Rejects climax >4.5x blowoff spikes and low cumulative percentile sessions
  const climaxToday = makeSessionBars("2026-11-18", [
    { o: 101, h: 106, l: 101, c: 105.5, v: 7000 },
  ]);
  assert.equal(detectRvolAtTimeSurge(computeRvolAtTime([...history, ...climaxToday])).active, false);

  const lowPctToday = makeSessionBars("2026-11-18", [
    { o: 101, h: 102, l: 100.8, c: 101.8, v: 500 },
    { o: 101.8, h: 102.2, l: 101.6, c: 102.0, v: 600 },
    { o: 102.0, h: 102.4, l: 101.8, c: 102.2, v: 700 },
  ]);
  assert.equal(detectRvolAtTimeSurge(computeRvolAtTime([...history, ...lowPctToday])).active, false);
});

