// ──────────────────────────────────────────────────────────────────────────
// Momentum Burst Bar Coloring (Stockbee 4% / $0.90 Bullish & Bearish Combos)
// with Linked 10/20 EMA Momentum Filter.
// ──────────────────────────────────────────────────────────────────────────

export const MOMENTUM_BURST_TYPES = {
  BULL_4PCT: "bull4",
  BULL_DOLLAR: "bullDollar",
  BEAR_4PCT: "bear4",
  BEAR_DOLLAR: "bearDollar",
};

export const MOMENTUM_BURST_LABELS = {
  bull4: "4% BO",
  bullDollar: "$ BO",
  bear4: "4% BD",
  bearDollar: "$ BD",
};

/**
 * Classify each OHLC bar for Bullish / Bearish Momentum Burst bar coloring.
 *
 * Bullish Combination (Base Requirements):
 * - close > prevClose
 * - close > open
 * - close within 30% of high: (high - close) / (high - low) <= 0.30
 * - today's range >= yesterday's range
 * - yesterday's move <= +2%
 * - volume >= 100,000
 *   - 4% Breakout: pctFromPrevClose >= 4% && volume > prevVolume
 *   - Dollar Breakout: (close - open) >= 0.90
 *
 * Bearish Combination (Base Requirements):
 * - close < prevClose
 * - close < open
 * - close within 30% of low: (close - low) / (high - low) <= 0.30
 * - today's range >= yesterday's range
 * - yesterday's move >= -2%
 * - min volume for each of last 3 days >= 100,000
 *   - 4% Breakdown: pctFromPrevClose <= -4% && volume > prevVolume
 *   - Dollar Breakdown: (close - open) <= -0.90
 *
 * Linked Momentum Filter (10/20 EMA):
 * - When both ema10[i] and ema20[i] exist:
 *   - Bullish bursts require ema10[i] > ema20[i]
 *   - Bearish bursts require ema10[i] < ema20[i]
 */
export function classifyMomentumBurstBars(
  ohlc,
  ema10 = null,
  ema20 = null,
  { linkedEma = true } = {}
) {
  if (!Array.isArray(ohlc) || ohlc.length === 0) return [];
  const n = ohlc.length;
  const out = new Array(n).fill(null);

  for (let i = 1; i < n; i++) {
    const b = ohlc[i];
    const p1 = ohlc[i - 1];
    const p2 = i >= 2 ? ohlc[i - 2] : null;
    if (!b || !p1) continue;

    const open = b.open;
    const high = b.high;
    const low = b.low;
    const close = b.close;
    const vol = b.volume || 0;
    const prevClose = p1.close;
    const prevVol = p1.volume || 0;
    if (
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      !Number.isFinite(prevClose) ||
      prevClose <= 0
    ) {
      continue;
    }

    const rangeToday = high - low;
    const rangePrev = p1.high - p1.low;
    if (!(rangeToday > 0) || !(rangeToday >= rangePrev)) continue;

    const yestMovePct =
      p2 && Number.isFinite(p2.close) && p2.close > 0
        ? ((prevClose - p2.close) / p2.close) * 100
        : 0;
    const pctFromYest = ((close - prevClose) / prevClose) * 100;
    const dollarFromOpen = close - open;

    const e10 = Array.isArray(ema10) ? ema10[i] : null;
    const e20 = Array.isArray(ema20) ? ema20[i] : null;
    const hasEma =
      linkedEma &&
      typeof e10 === "number" &&
      Number.isFinite(e10) &&
      typeof e20 === "number" &&
      Number.isFinite(e20);

    // Bullish Combination
    const bullEmaOk = !hasEma || e10 > e20;
    if (
      bullEmaOk &&
      close > prevClose &&
      close > open &&
      (high - close) / rangeToday <= 0.30 &&
      yestMovePct <= 2.0 &&
      vol >= 100000
    ) {
      if (pctFromYest >= 4.0 && vol > prevVol) {
        out[i] = MOMENTUM_BURST_TYPES.BULL_4PCT;
        continue;
      }
      if (dollarFromOpen >= 0.9) {
        out[i] = MOMENTUM_BURST_TYPES.BULL_DOLLAR;
        continue;
      }
    }

    // Bearish Combination
    const bearEmaOk = !hasEma || e10 < e20;
    const vol3dMinOk =
      vol >= 100000 &&
      prevVol >= 100000 &&
      (p2 ? (p2.volume || 0) >= 100000 : true);
    if (
      bearEmaOk &&
      close < prevClose &&
      close < open &&
      (close - low) / rangeToday <= 0.30 &&
      yestMovePct >= -2.0 &&
      vol3dMinOk
    ) {
      if (pctFromYest <= -4.0 && vol > prevVol) {
        out[i] = MOMENTUM_BURST_TYPES.BEAR_4PCT;
        continue;
      }
      if (dollarFromOpen <= -0.9) {
        out[i] = MOMENTUM_BURST_TYPES.BEAR_DOLLAR;
        continue;
      }
    }
  }

  return out;
}

/**
 * Resolve fill, stroke, and wick colors for Momentum Burst bar coloring
 * (matching the user's TradingView Momentum Burst indicator palette).
 */
export function getMomentumBurstBarColors({ burstType, isUp, isLight = false }) {
  if (burstType === MOMENTUM_BURST_TYPES.BULL_4PCT) {
    const col = isLight ? "#16a34a" : "#34a853";
    return { fill: col, stroke: col, wick: col, hollow: false, solidBurst: true };
  }
  if (burstType === MOMENTUM_BURST_TYPES.BULL_DOLLAR) {
    const stroke = isLight ? "#15803d" : "#2e9e4f";
    const fill = isLight ? "rgba(22, 163, 74, 0.42)" : "rgba(46, 158, 79, 0.46)";
    return { fill, stroke, wick: stroke, hollow: false, solidBurst: true };
  }
  if (burstType === MOMENTUM_BURST_TYPES.BEAR_4PCT) {
    const col = isLight ? "#b91c1c" : "#991b26";
    const wick = isLight ? "#b91c1c" : "#dc2626";
    return { fill: col, stroke: wick, wick, hollow: false, solidBurst: true };
  }
  if (burstType === MOMENTUM_BURST_TYPES.BEAR_DOLLAR) {
    const stroke = isLight ? "#dc2626" : "#c53030";
    const fill = isLight ? "rgba(185, 28, 28, 0.38)" : "rgba(185, 28, 44, 0.50)";
    return { fill, stroke, wick: stroke, hollow: false, solidBurst: true };
  }
  // Neutral bar — calm subtle tinted hollow/translucent candles so Momentum Bursts pop
  if (isUp) {
    const stroke = isLight ? "#0f766e" : "#26a69a";
    const fill = isLight ? "rgba(15, 118, 110, 0.14)" : "rgba(38, 166, 154, 0.15)";
    return { fill, stroke, wick: stroke, hollow: true, solidBurst: false };
  }
  const stroke = isLight ? "#dc2626" : "#d94854";
  const fill = isLight ? "rgba(220, 38, 38, 0.16)" : "rgba(217, 72, 84, 0.18)";
  return { fill, stroke, wick: stroke, hollow: true, solidBurst: false };
}
