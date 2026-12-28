import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyMomentumBurstBars,
  getMomentumBurstBarColors,
  MOMENTUM_BURST_TYPES,
} from "../src/lead/momentumBurstMath.js";

function makeBar(open, high, low, close, volume = 500000) {
  return { open, high, low, close, volume };
}

test("classifyMomentumBurstBars detects Bullish 4% Breakout and Dollar Breakout with linked EMA10 > EMA20", () => {
  const ohlc = [
    makeBar(100, 101, 99, 100, 300000),
    makeBar(100, 102, 99.5, 101, 300000), // +1% yesterday (<= 2%), range 2.5
    makeBar(101.2, 106.0, 101.0, 105.5, 600000), // +4.46% vs prevClose, vol > prevVol, range 5.0 >= 2.5, within 10% of high -> bull4
    makeBar(105.5, 106.5, 105.0, 106.0, 300000), // +0.47% yesterday (<= 2%), range 1.5
    makeBar(106.0, 107.6, 105.8, 107.4, 250000), // +1.32% (<4%), +$1.40 from open (>=0.90), range 1.8 >= 1.5, within 11% of high -> bullDollar
  ];
  const ema10 = [100, 101, 103, 104, 105];
  const ema20 = [99, 100, 101, 102, 103]; // ema10 > ema20 throughout

  const res = classifyMomentumBurstBars(ohlc, ema10, ema20);
  assert.equal(res[2], MOMENTUM_BURST_TYPES.BULL_4PCT);
  assert.equal(res[4], MOMENTUM_BURST_TYPES.BULL_DOLLAR);
});

test("classifyMomentumBurstBars enforces Bullish base requirements (close within 30% of high, yest <= 2%, range >= prev, vol >= 100k)", () => {
  const base = [
    makeBar(100, 101, 99, 100, 300000),
    makeBar(100, 102, 99.5, 101, 300000), // +1% yest, range 2.5
  ];
  const ema10 = [101, 102, 103];
  const ema20 = [100, 100, 101];

  // Squatting close (> 30% off high) fails
  const squat = [...base, makeBar(101.2, 110.0, 101.0, 105.5, 600000)];
  assert.equal(classifyMomentumBurstBars(squat, ema10, ema20)[2], null);

  // Low volume (< 100k) fails
  const lowVol = [...base, makeBar(101.2, 106.0, 101.0, 105.5, 90000)];
  assert.equal(classifyMomentumBurstBars(lowVol, ema10, ema20)[2], null);

  // Yesterday already extended (> +2%) fails
  const yestHot = [
    makeBar(100, 101, 99, 100, 300000),
    makeBar(100, 103, 99.5, 102.5, 300000), // +2.5% yesterday
    makeBar(102.6, 108.0, 102.5, 107.5, 600000),
  ];
  assert.equal(classifyMomentumBurstBars(yestHot, ema10, ema20)[2], null);

  // Linked EMA10 < EMA20 blocks bullish burst
  const bearEma10 = [99, 99, 99];
  const bearEma20 = [100, 100, 100];
  const goodBull = [...base, makeBar(101.2, 106.0, 101.0, 105.5, 600000)];
  assert.equal(classifyMomentumBurstBars(goodBull, bearEma10, bearEma20)[2], null);
});

test("classifyMomentumBurstBars detects Bearish 4% Breakdown & Dollar Breakdown and enforces 3-day >= 100k volume + EMA10 < EMA20", () => {
  const ohlc = [
    makeBar(100, 101, 99, 100, 200000),
    makeBar(100, 100.5, 98.5, 99, 250000), // -1% yest (>= -2%), range 2.0
    makeBar(98.5, 99.0, 94.0, 94.5, 500000), // -4.55% vs prev, vol > prev, range 5.0 >= 2.0, within 10% of low -> bear4
    makeBar(94.5, 95.0, 93.5, 94.0, 200000), // -0.53% yest, range 1.5
    makeBar(94.0, 94.2, 92.2, 92.5, 180000), // -1.6% (>-4%), -$1.50 from open (<=-0.90), range 2.0 >= 1.5, within 15% of low -> bearDollar
  ];
  const ema10 = [99, 98, 96, 95, 94];
  const ema20 = [100, 100, 99, 98, 97]; // ema10 < ema20

  const res = classifyMomentumBurstBars(ohlc, ema10, ema20);
  assert.equal(res[2], MOMENTUM_BURST_TYPES.BEAR_4PCT);
  assert.equal(res[4], MOMENTUM_BURST_TYPES.BEAR_DOLLAR);

  // If 2 days ago volume < 100k, bearish 3-day min volume requirement rejects bar 2
  const thin3d = [
    makeBar(100, 101, 99, 100, 50000), // < 100k!
    ohlc[1],
    ohlc[2],
  ];
  assert.equal(classifyMomentumBurstBars(thin3d, ema10, ema20)[2], null);

  // Linked EMA10 > EMA20 blocks bearish burst
  assert.equal(classifyMomentumBurstBars(ohlc, [102, 102, 102, 102, 102], ema20)[2], null);
});

test("getMomentumBurstBarColors maps all 4 burst types and neutral up/down candles", () => {
  const b4 = getMomentumBurstBarColors({ burstType: "bull4", isUp: true });
  const bd = getMomentumBurstBarColors({ burstType: "bullDollar", isUp: true });
  const r4 = getMomentumBurstBarColors({ burstType: "bear4", isUp: false });
  const rd = getMomentumBurstBarColors({ burstType: "bearDollar", isUp: false });
  const nu = getMomentumBurstBarColors({ burstType: null, isUp: true });
  const nd = getMomentumBurstBarColors({ burstType: null, isUp: false });

  assert.equal(b4.solidBurst, true);
  assert.equal(bd.solidBurst, true);
  assert.equal(r4.solidBurst, true);
  assert.equal(rd.solidBurst, true);
  assert.equal(nu.hollow, true);
  assert.equal(nd.hollow, true);
});
