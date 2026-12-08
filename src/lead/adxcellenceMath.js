// Pure Dr. Charles Schaap ADXcellence Engine (zero React / DOM deps).
// Implements the two core momentum patterns across Daily & Weekly timeframes:
//   1. ADXpress™  — Early momentum emergence (20d high, +DMI > 25, ADX > 15 rising, 2-5 bar pause near 5/10 SMA, pivot reversal up)
//   2. ADXtender™ — Trend continuation pullback (prior ADX > 25, retrace near 20 EMA, ADX cools, -DMI never crosses +DMI, pivot reversal up)
// Plus Multi-Timeframe Fractal Alignment (e.g., Weekly ADXpress -> Daily ADXtender)
// using exact Wilder Directional Movement (13, 8) on daily OHLC bars + resampled weekly bars.

import { isHealthcareItem, isOperatingEquity, isStaleBar, pinReason } from "./math.js";
import { getBlueDotInfo } from "./atrStrengthMath.js";

export const ADX_MODES = [
  ["all", "All Setups", "Both ADXpress (early emergence) & ADXtender (20 EMA continuation) setups"],
  ["adxpress", "🚀 ADXpress", "Early momentum emergence: 20d high, +DMI > 25, ADX > 15 rising, 2–5 bar pause near 5/10 SMA"],
  ["adxtender", "🎯 ADXtender", "Trend continuation: prior ADX > 25, 20 EMA pullback as ADX cools, +DMI stays > -DMI, reversal up"],
  ["fractal", "⚡ W→D Fractal", "Multi-timeframe alignment: Weekly ADXpress / rising trend presenting as Daily ADXtender or ADXpress"],
];

const round2 = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const round1 = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

function computeSma(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function computeEma(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

/**
 * Exact Wilder Directional Movement & ADX matching Dr. Charles Schaap's ADXcellence:
 * Directional Movement(13, 8) — 13-period +DMI / -DMI, 8-period smoothed ADX.
 */
export function computeDmiAdx(bars, diPeriod = 13, adxPeriod = 8) {
  if (!Array.isArray(bars) || bars.length < diPeriod + adxPeriod + 2) return null;
  const n = bars.length;
  const plusDi = new Array(n).fill(null);
  const minusDi = new Array(n).fill(null);
  const adx = new Array(n).fill(null);
  const atr = new Array(n).fill(null);

  const trs = new Array(n).fill(0);
  const pDms = new Array(n).fill(0);
  const mDms = new Array(n).fill(0);

  for (let i = 1; i < n; i++) {
    const h = Number(bars[i]?.high);
    const l = Number(bars[i]?.low);
    const ph = Number(bars[i - 1]?.high);
    const pl = Number(bars[i - 1]?.low);
    const pc = Number(bars[i - 1]?.close);
    if (!Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(pc)) continue;

    trs[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    const upMove = h - ph;
    const dnMove = pl - l;
    pDms[i] = upMove > dnMove && upMove > 0 ? upMove : 0;
    mDms[i] = dnMove > upMove && dnMove > 0 ? dnMove : 0;
  }

  let smTr = 0;
  let smPlus = 0;
  let smMinus = 0;
  for (let i = 1; i <= diPeriod; i++) {
    smTr += trs[i];
    smPlus += pDms[i];
    smMinus += mDms[i];
  }

  const dxArr = new Array(n).fill(null);
  const calcDi = (i) => {
    atr[i] = smTr / diPeriod;
    if (smTr <= 0) {
      plusDi[i] = 0;
      minusDi[i] = 0;
      dxArr[i] = 0;
      return;
    }
    const p = (smPlus / smTr) * 100;
    const m = (smMinus / smTr) * 100;
    plusDi[i] = p;
    minusDi[i] = m;
    const denom = p + m;
    dxArr[i] = denom > 0 ? (Math.abs(p - m) / denom) * 100 : 0;
  };

  calcDi(diPeriod);
  for (let i = diPeriod + 1; i < n; i++) {
    smTr = smTr - smTr / diPeriod + trs[i];
    smPlus = smPlus - smPlus / diPeriod + pDms[i];
    smMinus = smMinus - smMinus / diPeriod + mDms[i];
    calcDi(i);
  }

  // Smooth DX over adxPeriod using Wilder smoothing
  const adxStart = diPeriod + adxPeriod - 1;
  if (adxStart >= n) return null;
  let dxSum = 0;
  for (let i = diPeriod; i <= adxStart; i++) dxSum += dxArr[i] ?? 0;
  let curAdx = dxSum / adxPeriod;
  adx[adxStart] = curAdx;
  for (let i = adxStart + 1; i < n; i++) {
    curAdx = (curAdx * (adxPeriod - 1) + (dxArr[i] ?? 0)) / adxPeriod;
    adx[i] = curAdx;
  }

  const last = n - 1;
  const prev = last - 1;
  return {
    diPeriod,
    adxPeriod,
    plusDi,
    minusDi,
    adx,
    atr,
    latest: {
      plusDi: round1(plusDi[last]),
      minusDi: round1(minusDi[last]),
      adx: round1(adx[last]),
      atr: round2(atr[last]),
      adxSlope: adx[last] != null && adx[prev] != null ? round1(adx[last] - adx[prev]) : null,
      plusDiSlope: plusDi[last] != null && plusDi[prev] != null ? round1(plusDi[last] - plusDi[prev]) : null,
      bullish: plusDi[last] != null && minusDi[last] != null && plusDi[last] > minusDi[last],
    },
  };
}

/**
 * Resample chronological daily OHLCV bars into ISO-week (Mon-Fri) Weekly bars
 * so Weekly ADXpress / ADXtender can be computed with zero extra API calls.
 */
export function resampleDailyToWeekly(dailyBars) {
  if (!Array.isArray(dailyBars) || dailyBars.length < 5) return [];
  const weeks = [];
  let curKey = null;
  let curBar = null;

  for (const b of dailyBars) {
    const rawDate = String(b?.date || "").slice(0, 10);
    if (rawDate.length < 10) continue;
    const dt = new Date(`${rawDate}T00:00:00Z`);
    if (Number.isNaN(dt.getTime())) continue;
    // Monday-anchored UTC week key
    const day = dt.getUTCDay();
    const diffToMon = (day + 6) % 7;
    const mon = new Date(dt.getTime() - diffToMon * 86400000);
    const key = mon.toISOString().slice(0, 10);

    const o = Number(b.open ?? b.close);
    const h = Number(b.high ?? b.close);
    const l = Number(b.low ?? b.close);
    const c = Number(b.close);
    const v = Number(b.volume) || 0;
    if (!Number.isFinite(c) || c <= 0) continue;

    if (key !== curKey) {
      if (curBar) weeks.push(curBar);
      curKey = key;
      curBar = { date: rawDate, weekStart: key, open: o, high: h, low: l, close: c, volume: v };
    } else {
      curBar.date = rawDate;
      if (h > curBar.high) curBar.high = h;
      if (l < curBar.low) curBar.low = l;
      curBar.close = c;
      curBar.volume += v;
    }
  }
  if (curBar) weeks.push(curBar);
  return weeks;
}

function buildBarEvalContext(bars, dmiIn = null) {
  if (!Array.isArray(bars) || bars.length < 30) return null;
  const dmi = dmiIn || computeDmiAdx(bars, 13, 8);
  if (!dmi) return null;
  const closes = bars.map((b) => Number(b.close));
  const highs = bars.map((b) => Number(b.high));
  const lows = bars.map((b) => Number(b.low));
  return {
    bars,
    dmi,
    closes,
    highs,
    lows,
    sma5: computeSma(closes, 5),
    sma10: computeSma(closes, 10),
    ema20: computeEma(closes, 20),
    sma50: computeSma(closes, 50),
  };
}

function evaluateAdxpressAt(ctx, last) {
  if (!ctx || last < 29 || last >= ctx.bars.length) return null;
  const { dmi, closes, highs, lows, sma5, sma10, sma50 } = ctx;

  const curClose = closes[last];
  const curHigh = highs[last];
  const curLow = lows[last];
  const curAtr = dmi.atr[last] || curClose * 0.025;
  const curAdx = dmi.adx[last];
  const curPdi = dmi.plusDi[last];
  const curMdi = dmi.minusDi[last];
  if (curAdx == null || curPdi == null || curMdi == null || !(curClose > 0)) return null;

  // Rule 1: Price made a 20-bar high within the last 1..6 bars (fresh range breakout)
  let breakoutIdx = -1;
  for (let i = last; i >= Math.max(20, last - 6); i--) {
    let prior20Hi = -Infinity;
    for (let j = i - 20; j < i; j++) {
      if (highs[j] > prior20Hi) prior20Hi = highs[j];
    }
    if (highs[i] >= prior20Hi * 0.998) {
      breakoutIdx = i;
      break;
    }
  }
  const r1 = breakoutIdx >= 0;

  // Rule 2: +DMI > -DMI AND +DMI made a recent surge/crossover high (10-bar high in last 8 bars)
  let pdiSurge = false;
  for (let i = last; i >= Math.max(15, last - 8); i--) {
    const p = dmi.plusDi[i];
    const m = dmi.minusDi[i];
    if (p == null || m == null || p <= m) continue;
    let priorHi = -Infinity;
    for (let j = Math.max(13, i - 10); j < i; j++) {
      if ((dmi.plusDi[j] ?? -Infinity) > priorHi) priorHi = dmi.plusDi[j];
    }
    if (p >= priorHi * 0.99) {
      pdiSurge = true;
      break;
    }
  }
  const r2 = curPdi > curMdi && pdiSurge;

  // Rule 3: +DMI pivot low / pause floor stays > 25 (rejects weak <25 false starts)
  const pauseStart = Math.max(breakoutIdx >= 0 ? breakoutIdx : last - 4, last - 5);
  let minPausePdi = Infinity;
  for (let i = pauseStart; i <= last; i++) {
    if (dmi.plusDi[i] != null && dmi.plusDi[i] < minPausePdi) minPausePdi = dmi.plusDi[i];
  }
  const r3 = curPdi > 25 && minPausePdi >= 24.0;

  // Rule 4: ADX > 15 and rising (exact Schaap Rule 4)
  const adxPrev2 = dmi.adx[last - 2] ?? dmi.adx[last - 1];
  const adxRising = adxPrev2 != null && curAdx > adxPrev2 - 0.15 && curAdx >= (dmi.adx[last - 3] ?? 0);
  const r4 = curAdx > 15 && adxRising;

  // Rule 5: 2-to-5 bar pause near 5 or 10 SMA (measure pause pivot low proximity to 5/10 SMA)
  const pauseBars = Math.max(1, last - (breakoutIdx >= 0 ? breakoutIdx : last - 2));
  const winStart5 = Math.max(0, last - Math.min(5, Math.max(2, pauseBars)));
  let minPauseDist5or10 = Infinity;
  for (let i = winStart5; i <= last; i++) {
    const r5i = sma5[i];
    const r10i = sma10[i];
    const atrI = dmi.atr[i] || curAtr;
    if (atrI > 0) {
      if (r5i != null) minPauseDist5or10 = Math.min(minPauseDist5or10, Math.abs(lows[i] - r5i) / atrI);
      if (r10i != null) minPauseDist5or10 = Math.min(minPauseDist5or10, Math.abs(lows[i] - r10i) / atrI);
    }
  }
  const ref10 = sma10[last];
  const extFrom10Atr = ref10 != null && curAtr > 0 ? (curClose - ref10) / curAtr : 99;
  const near5or10 = minPauseDist5or10 <= 1.35 && extFrom10Atr <= 3.1 && extFrom10Atr >= -0.75;
  const above50 = sma50[last] == null || curClose >= sma50[last] * 0.99;
  const r5 = near5or10 && above50 && pauseBars <= 6;

  // Rule 6: Pivot low reversal (up) — TRIGGERED vs COILED
  const winStart = Math.max(0, last - Math.min(5, Math.max(2, pauseBars)));
  let pivotLow = Infinity;
  let pauseHigh = -Infinity;
  for (let i = winStart; i <= last; i++) {
    if (lows[i] < pivotLow) pivotLow = lows[i];
    if (i < last && highs[i] > pauseHigh) pauseHigh = highs[i];
  }
  const barRange = Math.max(curHigh - curLow, 1e-6);
  const closePos = (curClose - curLow) / barRange;
  const greenReversal = curClose > closes[last - 1] && closePos >= 0.55 && curHigh >= highs[last - 1];
  const pdiTurningUp = dmi.plusDi[last - 1] != null && curPdi >= dmi.plusDi[last - 1] - 0.2;
  const triggered = greenReversal && pdiTurningUp;

  const trigger = round2(triggered ? curClose : Math.max(pauseHigh, curHigh));
  const stop = round2(Math.min(pivotLow, curLow) * 0.998);
  const riskPct = trigger > 0 && stop > 0 && trigger > stop ? round1(((trigger - stop) / trigger) * 100) : null;
  const r6 = triggered || (riskPct != null && riskPct <= 9.5);

  const rules = [
    { id: 1, ok: r1, label: "20-bar high", detail: r1 ? `Breakout ${last - breakoutIdx} bar(s) ago` : "No 20-bar high in last 6 bars" },
    { id: 2, ok: r2, label: "+DMI crossover high", detail: `+DI ${round1(curPdi)} vs -DI ${round1(curMdi)}` },
    { id: 3, ok: r3, label: "+DMI pivot > 25", detail: `Pause +DI floor ${round1(minPausePdi)}` },
    { id: 4, ok: r4, label: "ADX > 15 & rising", detail: `ADX ${round1(curAdx)} (${adxRising ? "rising" : "flat/falling"})` },
    { id: 5, ok: r5, label: "2–5 bar pause near 5/10 SMA", detail: `${pauseBars}d pause · ${round1(extFrom10Atr)}× ATR vs 10 SMA` },
    { id: 6, ok: triggered, label: "Pivot low reversal up", detail: triggered ? "Triggered reversal up" : `Coiled · trigger $${trigger}` },
  ];

  const rulesPassed = rules.filter((x) => x.ok).length;
  // Must satisfy core directional rules (r1, r2, r3, r4, r5) and reasonable risk (< 10%)
  const matched = r1 && r2 && r3 && r4 && r5 && r6 && (riskPct == null || riskPct <= 10.5);
  const status = triggered ? "TRIGGERED" : "COILED";
  const score = Math.min(
    100,
    Math.round(
      rulesPassed * 13 +
      (triggered ? 12 : 4) +
      (curPdi >= 30 ? 6 : 0) +
      (curAdx >= 18 && curAdx <= 32 ? 6 : 2) +
      (riskPct != null && riskPct <= 5.5 ? 6 : 0)
    )
  );

  return {
    type: "ADXpress",
    matched,
    status,
    rulesPassed,
    rules,
    trigger,
    stop,
    riskPct,
    adx: round1(curAdx),
    plusDi: round1(curPdi),
    minusDi: round1(curMdi),
    pauseBars,
    score,
  };
}

/**
 * Dr. Charles Schaap ADXpress™ Long Setup (Early Momentum Emergence):
 * 1. Price makes a 20-bar high (within last 1-6 bars)
 * 2. +DMI makes a crossover high (+DMI > -DMI & local high)
 * 3. +DMI pivot low / floor stays above 25 (rejects <25 false starts)
 * 4. ADX is above 15 and rising
 * 5. Price makes a 2-to-5 bar pause near the 5 or 10 SMA
 * 6. Trigger on pivot low reversal (up), stop below pause pivot low
 */
export function evaluateAdxpress(bars, dmiIn = null) {
  const ctx = buildBarEvalContext(bars, dmiIn);
  if (!ctx) return null;
  return evaluateAdxpressAt(ctx, bars.length - 1);
}

function evaluateAdxtenderAt(ctx, last) {
  if (!ctx || last < 34 || last >= ctx.bars.length) return null;
  const { dmi, closes, highs, lows, ema20, sma50 } = ctx;

  const curClose = closes[last];
  const curHigh = highs[last];
  const curLow = lows[last];
  const curAtr = dmi.atr[last] || curClose * 0.025;
  const curAdx = dmi.adx[last];
  const curPdi = dmi.plusDi[last];
  const curMdi = dmi.minusDi[last];
  const curEma20 = ema20[last];
  if (curAdx == null || curPdi == null || curMdi == null || curEma20 == null || !(curClose > 0)) return null;

  // Rule 1: Prior swing high within last 2..16 bars with peak ADX > 25
  const lookStart = Math.max(20, last - 16);
  let swingHi = -Infinity;
  let swingHiIdx = -1;
  let peakAdx = -Infinity;
  for (let i = lookStart; i <= last - 2; i++) {
    if (highs[i] > swingHi) {
      swingHi = highs[i];
      swingHiIdx = i;
    }
    if ((dmi.adx[i] ?? -Infinity) > peakAdx) peakAdx = dmi.adx[i];
  }
  const pullbackBars = swingHiIdx >= 0 ? last - swingHiIdx : 0;
  // Confirm swing high was a meaningful local high (at least 15-bar high)
  let wasNewHigh = false;
  if (swingHiIdx >= 15) {
    let prev15Hi = -Infinity;
    for (let j = swingHiIdx - 15; j < swingHiIdx; j++) {
      if (highs[j] > prev15Hi) prev15Hi = highs[j];
    }
    wasNewHigh = swingHi >= prev15Hi * 0.995;
  }
  const r1 = wasNewHigh && peakAdx > 25 && pullbackBars >= 2 && pullbackBars <= 15;

  // Rule 2: Price retraced down near the 20 EMA (touched or within ~1.4 ATR of 20 EMA, holding above 50 SMA)
  let pbPivotLow = Infinity;
  let closestEma20Atr = Infinity;
  for (let i = Math.max(swingHiIdx + 1, last - 8); i <= last; i++) {
    if (lows[i] < pbPivotLow) pbPivotLow = lows[i];
    if (ema20[i] != null && curAtr > 0) {
      const d = Math.abs(lows[i] - ema20[i]) / curAtr;
      if (d < closestEma20Atr) closestEma20Atr = d;
    }
  }
  const dist20EmaAtr = curAtr > 0 ? (curClose - curEma20) / curAtr : 99;
  const above50 = sma50[last] == null || curClose >= sma50[last] * 0.985;
  const retracePct = swingHi > 0 ? ((curClose / swingHi) - 1) * 100 : 0;
  const r2 = closestEma20Atr <= 1.25 && dist20EmaAtr >= -1.2 && dist20EmaAtr <= 1.85 && above50 && retracePct <= -0.5;

  // Rule 3: ADX turned down during the retracement (cooled from peakAdx)
  const r3 = peakAdx > 25 && curAdx < peakAdx - 1.0 && curAdx >= 14;

  // Rule 4: -DMI did NOT cross +DMI at any bar during the retracement
  let noCross = curPdi > curMdi;
  if (swingHiIdx >= 0) {
    for (let i = swingHiIdx; i <= last; i++) {
      const p = dmi.plusDi[i];
      const m = dmi.minusDi[i];
      if (p != null && m != null && m >= p) {
        noCross = false;
        break;
      }
    }
  }
  const r4 = noCross;

  // Rule 5: Pivot low reversal (up) and +DMI turning up / making local high
  const barRange = Math.max(curHigh - curLow, 1e-6);
  const closePos = (curClose - curLow) / barRange;
  const prevPdi = dmi.plusDi[last - 1];
  const pdiUp = prevPdi != null && curPdi > prevPdi;
  const priceUp = curClose > closes[last - 1] && closePos >= 0.55 && curClose >= curEma20 * 0.992;
  const triggered = priceUp && pdiUp;

  // Rule 6: Stop-loss below the pullback pivot low
  const trigger = round2(triggered ? curClose : curHigh);
  const stop = round2(Math.min(pbPivotLow, curLow) * 0.998);
  const riskPct = trigger > 0 && stop > 0 && trigger > stop ? round1(((trigger - stop) / trigger) * 100) : null;
  const r6 = riskPct != null && riskPct <= 9.5;

  const rules = [
    { id: 1, ok: r1, label: "New high + ADX > 25", detail: `Peak ADX ${round1(peakAdx)} (${pullbackBars} bars ago)` },
    { id: 2, ok: r2, label: "Retrace near 20 EMA", detail: `${round1(dist20EmaAtr)}× ATR vs 20 EMA (${round1(retracePct)}% off hi)` },
    { id: 3, ok: r3, label: "ADX turns down on pullback", detail: `ADX ${round1(peakAdx)} → ${round1(curAdx)}` },
    { id: 4, ok: r4, label: "-DMI never crossed +DMI", detail: noCross ? `+DI ${round1(curPdi)} stayed > -DI ${round1(curMdi)}` : "-DI crossed +DI during pullback" },
    { id: 5, ok: triggered, label: "Pivot reversal + +DMI up", detail: triggered ? "Reversal up + +DI curling up" : `Coiled at 20 EMA · trigger $${trigger}` },
    { id: 6, ok: r6, label: "Stop below pivot low", detail: `Stop $${stop} (${riskPct ?? "—"}% risk)` },
  ];

  const rulesPassed = rules.filter((x) => x.ok).length;
  const matched = r1 && r2 && r3 && r4 && r6;
  const status = triggered ? "TRIGGERED" : "COILED";
  const score = Math.min(
    100,
    Math.round(
      rulesPassed * 13 +
      (triggered ? 12 : 4) +
      (peakAdx >= 30 ? 6 : 2) +
      (curPdi >= 25 ? 5 : 0) +
      (riskPct != null && riskPct <= 5.5 ? 5 : 0)
    )
  );

  return {
    type: "ADXtender",
    matched,
    status,
    rulesPassed,
    rules,
    trigger,
    stop,
    riskPct,
    adx: round1(curAdx),
    peakAdx: round1(peakAdx),
    plusDi: round1(curPdi),
    minusDi: round1(curMdi),
    pullbackBars,
    dist20EmaAtr: round1(dist20EmaAtr),
    score,
  };
}

/**
 * Dr. Charles Schaap ADXtender™ Long Setup (Pullback Continuation in Established Trend):
 * 1. Price makes a new high and ADX rises above 25 (established power trend)
 * 2. Price retraces down near the 20 EMA
 * 3. ADX turns down during the price retracement
 * 4. -DMI does NOT cross +DMI on the retracement
 * 5. Enter long on pivot low reversal (up) + +DMI turning up / new high
 * 6. Stop-loss below the pullback price pivot low
 */
export function evaluateAdxtender(bars, dmiIn = null) {
  if (!Array.isArray(bars) || bars.length < 35) return null;
  const ctx = buildBarEvalContext(bars, dmiIn);
  if (!ctx) return null;
  return evaluateAdxtenderAt(ctx, bars.length - 1);
}

/**
 * Fast O(N) historical scanner for labeling Dr. Charles Schaap setups directly on the DMI(13,8) chart.
 * Emits debounced TRIGGERED ADXpress ("XP") and ADXtender ("XT") entry markers across the series,
 * plus live COILED ("XP*" / "XT*") markers on the latest 2 bars so emerging setups are visible immediately.
 */
export function detectDmiChartSetups(bars, dmiIn = null, { cooldownBars = 6 } = {}) {
  const ctx = buildBarEvalContext(bars, dmiIn);
  if (!ctx) return [];
  const n = bars.length;
  const out = [];
  const lastIdxByType = { ADXpress: -999, ADXtender: -999 };

  for (let i = 29; i < n; i++) {
    const isLiveEdge = i >= n - 2;
    const p = evaluateAdxpressAt(ctx, i);
    const t = i >= 34 ? evaluateAdxtenderAt(ctx, i) : null;

    const candidates = [];
    if (p?.matched && (p.status === "TRIGGERED" || isLiveEdge)) candidates.push(p);
    if (t?.matched && (t.status === "TRIGGERED" || isLiveEdge)) candidates.push(t);
    if (!candidates.length) continue;

    candidates.sort((a, b) =>
      Number(b.status === "TRIGGERED") - Number(a.status === "TRIGGERED") ||
      b.score - a.score
    );
    const pick = candidates[0];
    const prevSameIdx = lastIdxByType[pick.type];

    // If a COILED setup at n-2 upgrades to TRIGGERED at n-1, replace the coiled marker with the trigger bar
    if (i - prevSameIdx <= cooldownBars) {
      const prevEntry = out.length && out[out.length - 1].type === pick.type ? out[out.length - 1] : null;
      if (prevEntry && prevEntry.status === "COILED" && pick.status === "TRIGGERED") {
        out.pop();
      } else {
        continue;
      }
    }

    lastIdxByType[pick.type] = i;
    const isPress = pick.type === "ADXpress";
    const baseTag = isPress ? "XP" : "XT";
    const shortTag = pick.status === "TRIGGERED" ? baseTag : `${baseTag}*`;
    const dateLabel = bars[i]?.date || "";
    const riskTxt = pick.riskPct != null ? ` (-${pick.riskPct}%)` : "";
    const summary = isPress
      ? `ADXpress ${pick.status} (${dateLabel}) · Early momentum emergence: ADX ${pick.adx}↑, +DI ${pick.plusDi}, -DI ${pick.minusDi} · Trig $${pick.trigger} / Stop $${pick.stop}${riskTxt}`
      : `ADXtender ${pick.status} (${dateLabel}) · 20 EMA pullback continuation: Peak ADX ${pick.peakAdx}→${pick.adx}, +DI ${pick.plusDi} > -DI ${pick.minusDi} · Trig $${pick.trigger} / Stop $${pick.stop}${riskTxt}`;

    out.push({
      index: i,
      date: dateLabel,
      type: pick.type,
      shortTag,
      status: pick.status,
      score: pick.score,
      trigger: pick.trigger,
      stop: pick.stop,
      riskPct: pick.riskPct,
      adx: pick.adx,
      peakAdx: pick.peakAdx ?? null,
      plusDi: pick.plusDi,
      minusDi: pick.minusDi,
      summary,
    });
  }

  return out;
}

/**
 * Full Multi-Timeframe ADXcellence Analyzer on daily OHLC bars:
 * Computes Daily DMI(13,8) + Weekly resampled DMI(13,8) and detects
 * ADXpress, ADXtender, and Weekly -> Daily Fractal Alignment.
 */
export function analyzeAdxcellenceBars(dailyBars) {
  if (!Array.isArray(dailyBars) || dailyBars.length < 35) return null;
  const dmiDaily = computeDmiAdx(dailyBars, 13, 8);
  if (!dmiDaily) return null;

  const dPress = evaluateAdxpress(dailyBars, dmiDaily);
  const dTend = evaluateAdxtender(dailyBars, dmiDaily);

  // Weekly fractal evaluation (zero extra network calls!)
  const weeklyBars = resampleDailyToWeekly(dailyBars);
  const dmiWeekly = weeklyBars.length >= 25 ? computeDmiAdx(weeklyBars, 13, 8) : null;
  const wPress = dmiWeekly ? evaluateAdxpress(weeklyBars, dmiWeekly) : null;
  const wTend = dmiWeekly ? evaluateAdxtender(weeklyBars, dmiWeekly) : null;

  const weeklyTrendUp = Boolean(
    dmiWeekly?.latest?.bullish &&
    (dmiWeekly.latest.adx ?? 0) > 15 &&
    (dmiWeekly.latest.plusDi ?? 0) >= 22
  );
  const weeklyRising = Boolean(weeklyTrendUp && (dmiWeekly.latest.adxSlope ?? 0) >= -0.1);

  // Pick primary daily setup (prefer matched triggered > matched coiled > highest rulesPassed)
  let primary = null;
  const candidates = [dPress, dTend].filter(Boolean);
  const matchedDaily = candidates.filter((c) => c.matched);
  if (matchedDaily.length === 1) {
    primary = matchedDaily[0];
  } else if (matchedDaily.length > 1) {
    primary = matchedDaily.sort((a, b) =>
      Number(b.status === "TRIGGERED") - Number(a.status === "TRIGGERED") ||
      b.score - a.score
    )[0];
  }

  // Fractal Multi-Timeframe alignment detection:
  // "A weekly ADXpress may present itself as a daily ADXtender."
  let fractalTag = null;
  let fractalDetail = null;
  if (wPress?.matched && dTend?.matched) {
    fractalTag = "W-ADXpress → D-ADXtender";
    fractalDetail = `Weekly ADXpress (W-ADX ${wPress.adx}, +DI ${wPress.plusDi}) aligned with Daily ADXtender pullback to 20 EMA`;
  } else if (wPress?.matched && dPress?.matched) {
    fractalTag = "W×D ADXpress";
    fractalDetail = `Synchronized Weekly + Daily ADXpress momentum emergence`;
  } else if (wTend?.matched && (dTend?.matched || dPress?.matched)) {
    fractalTag = `W-ADXtender → D-${primary.type}`;
    fractalDetail = `Weekly ADXtender continuation aligned with Daily ${primary.type}`;
  } else if (weeklyRising && primary?.matched) {
    fractalTag = `W-Trend → D-${primary.type}`;
    fractalDetail = `Rising Weekly DMI trend (W-ADX ${dmiWeekly.latest.adx}↗, +DI ${dmiWeekly.latest.plusDi}) backing Daily ${primary.type}`;
  } else if (wPress?.matched) {
    fractalTag = "W-ADXpress";
    fractalDetail = `Weekly ADXpress emergence (W-ADX ${wPress.adx}, +DI ${wPress.plusDi})`;
  }

  return {
    source: "ohlc",
    dailyDmi: dmiDaily.latest,
    weeklyDmi: dmiWeekly?.latest || null,
    dailyAdxpress: dPress,
    dailyAdxtender: dTend,
    weeklyAdxpress: wPress,
    weeklyAdxtender: wTend,
    primary,
    isFractal: Boolean(fractalTag),
    fractalTag,
    fractalDetail,
  };
}

/**
 * Fast zero-OHLC pre-screen proxy for instant rendering & candidate selection
 * across the broader liquid momentum universe (RS >= 70, $20M+ $vol, >50d SMA)
 * before exact daily OHLC bars stream in via ohlcStore.fetchBatch.
 */
export function evaluateAdxcellenceProxy(s) {
  if (!s) return null;
  const close = s.close ?? s.price ?? 0;
  if (!(close > 0)) return null;
  const off52 = s.off_52w_high ?? s.pct_from_high ?? -99;
  const e8 = s.ema8_pct ?? null;
  const e20 = s.ema20_pct ?? s.sma20_pct ?? null;
  const s50 = s.sma50_pct ?? null;
  const adr = s.adr20 ?? s.adr_pct ?? 3.0;
  const rs = s.rs_rank ?? 0;
  const ti65 = s.ti65 ?? 1.0;
  const pvr = s.pullback_vol_ratio ?? null;
  const chg = s.change_pct ?? 0;

  // Proxy ADXpress: fresh 20d high (or within 2.5% of 52wH) + tight constructive pause near 8 EMA + rising momentum
  const pressHigh = s.nh20 === 1 || off52 >= -2.5;
  const pressPause = e8 != null && e8 >= -1.0 && e8 <= Math.min(3.0, adr * 0.95);
  const pressTight = Boolean(s.two_day_tight) || (s.adr5 != null && adr > 0 && s.adr5 <= adr * 0.9);
  const pressMatch = pressHigh && pressPause && pressTight && (s50 == null || s50 >= 0) && (ti65 >= 1.02 || Boolean(s.ema_stack));

  // Proxy ADXtender: established trend (ti65 >= 1.05 or ema_stack + return_3m >= 15) pulling back near 20 EMA
  const strongPrior = (ti65 >= 1.05 || (Boolean(s.ema_stack) && (s.return_3m ?? 0) >= 15)) && off52 >= -18 && off52 <= -2.0;
  const nearEma20 = e20 != null && e20 >= -2.5 && e20 <= Math.max(2.5, adr * 0.85);
  const lightPbVol = pvr == null || pvr <= 1.05;
  const tendMatch = strongPrior && nearEma20 && (s50 == null || s50 >= -1.0) && lightPbVol;

  if (!pressMatch && !tendMatch) return null;

  // Prefer ADXtender if pulled back > 2.5% from highs near 20 EMA, else ADXpress
  const isTend = tendMatch && (!pressMatch || (off52 <= -3.0 && nearEma20));
  const type = isTend ? "ADXtender" : "ADXpress";
  const triggered = chg >= 1.0 && (s.rel_volume ?? 0) >= 1.0;
  const stopEst = round2(close * (1 - Math.min(0.08, Math.max(0.025, (adr * 1.15) / 100))));
  const triggerEst = round2(close);
  const riskPct = triggerEst > 0 && stopEst > 0 ? round1(((triggerEst - stopEst) / triggerEst) * 100) : null;
  const score = Math.min(
    88,
    Math.round(
      52 +
      (rs >= 90 ? 12 : rs >= 80 ? 7 : 3) +
      (triggered ? 8 : 0) +
      (pressTight ? 6 : 0) +
      (Boolean(s.ema_stack) ? 5 : 0) +
      (pvr != null && pvr <= 0.85 ? 5 : 0)
    )
  );

  return {
    source: "proxy",
    type,
    matched: true,
    status: triggered ? "TRIGGERED" : "COILED",
    rulesPassed: triggered ? 5 : 4,
    rules: [
      { id: 0, ok: true, label: "Pre-screen proxy", detail: "Hydrating daily OHLC for exact Wilder DMI(13,8) + Weekly fractal check…" },
    ],
    trigger: triggerEst,
    stop: stopEst,
    riskPct,
    adx: null,
    plusDi: null,
    minusDi: null,
    score,
    isFractal: false,
    fractalTag: null,
    fractalDetail: null,
  };
}

/**
 * Universe-wide ADXcellence Scanner:
 * Broader liquid momentum universe (RS >= 70, $20M+ $vol, >= $5, > 50d SMA)
 * to catch early ADXpress turns before RS reaches 85 AND clean ADXtender 20 EMA pullbacks.
 * Upgrades seamlessly from proxy -> exact Wilder DMI(13,8) Daily + Weekly as ohlcMap hydrates.
 */
export function buildAdxcellenceUniverse({
  stockMap = {},
  layers = [],
  tickerLayer = {},
  quotes = null,
  ohlcMap = null,
  opts = {},
} = {}) {
  const minRs = opts.minRs ?? 70;
  const minDollarVol = opts.minDollarVol ?? 20e6;
  const minPrice = opts.minPrice ?? 5;
  const noHealth = Boolean(opts.noHealth);

  let latestBarDate = null;
  for (const s of Object.values(stockMap || {})) {
    const d = s?.last_bar_date;
    if (typeof d === "string" && (!latestBarDate || d > latestBarDate)) latestBarDate = d;
  }

  const layerByKey = new Map();
  for (const l of layers || []) {
    if (!l) continue;
    layerByKey.set(l.key || `${l.themeId}|${l.name}`, l);
  }

  const all = [];
  const candidatesToHydrate = [];

  for (const [ticker, s] of Object.entries(stockMap || {})) {
    if (!isOperatingEquity(s)) continue;
    if (latestBarDate && isStaleBar(s, latestBarDate)) continue;
    if (pinReason(s)) continue;

    const q = quotes instanceof Map ? quotes.get(ticker) : (quotes?.[ticker] || null);
    const px = q?.rthPrice ?? q?.price ?? s.price ?? s.close ?? 0;
    if (px < minPrice) continue;
    if ((s.avg_dollar_vol_raw ?? 0) < minDollarVol) continue;
    const rs = s.rs_rank ?? 0;
    if (rs < minRs) continue;
    const s50 = s.sma50_pct ?? (s.above_50ma ? 1 : -5);
    if (s50 < -1.5) continue;

    const L = tickerLayer?.[ticker] || null;
    if (noHealth && isHealthcareItem({ theme: L?.theme, themeId: L?.themeId, layer: L?.name, sector: s.sector, industry: s.industry })) {
      continue;
    }

    const bars = ohlcMap instanceof Map ? ohlcMap.get(ticker) : (ohlcMap?.[ticker] || null);
    const proxy = evaluateAdxcellenceProxy(s);
    let setup = null;
    let source = "proxy";
    let dailyDmi = null;
    let weeklyDmi = null;
    let isFractal = false;
    let fractalTag = null;
    let fractalDetail = null;

    if (Array.isArray(bars) && bars.length >= 35) {
      const exact = analyzeAdxcellenceBars(bars);
      if (exact?.primary?.matched) {
        setup = exact.primary;
        source = "ohlc";
        dailyDmi = exact.dailyDmi;
        weeklyDmi = exact.weeklyDmi;
        isFractal = exact.isFractal;
        fractalTag = exact.fractalTag;
        fractalDetail = exact.fractalDetail;
      } else {
        // Hydrated OHLC confirmed it does NOT meet Schaap DMI(13,8) criteria -> drop proxy false positive
        continue;
      }
    } else if (proxy) {
      setup = proxy;
      candidatesToHydrate.push({ t: ticker, score: proxy.score, rs });
    } else {
      continue;
    }

    const bd = getBlueDotInfo(s);
    const chg = q?.change ?? s.change_pct ?? null;
    const lObj = L ? (layerByKey.get(L.key || `${L.themeId}|${L.name}`) || L) : null;

    // Slight boost for fractal W->D alignment, strong layer, and RS Blue Dot
    const finalScore = Math.min(
      100,
      setup.score +
      (isFractal ? 8 : 0) +
      (bd.active ? 5 : 0) +
      (lObj?.st === "lead" ? 4 : lObj?.st === "emerg" ? 2 : 0)
    );

    all.push({
      t: ticker,
      ticker,
      company: s.company || "",
      px: round2(px),
      chg,
      rs,
      eps: s.eps_rating ?? null,
      adr: s.adr20 ?? s.adr_pct ?? null,
      off52: s.off_52w_high ?? s.pct_from_high ?? null,
      dv: s.avg_dollar_vol_raw ?? null,
      blueDot: bd.active,
      blueDotTip: bd.tip,
      theme: lObj?.theme || s.sector || "—",
      layer: lObj?.name || s.industry || "—",
      layerKey: lObj ? (lObj.key || `${lObj.themeId}|${lObj.name}`) : null,
      layerSt: lObj?.st || null,
      source,
      type: setup.type, // "ADXpress" | "ADXtender"
      status: setup.status, // "TRIGGERED" | "COILED"
      rulesPassed: setup.rulesPassed,
      rules: setup.rules,
      trigger: setup.trigger,
      stop: setup.stop,
      riskPct: setup.riskPct,
      adx: setup.adx ?? dailyDmi?.adx ?? null,
      plusDi: setup.plusDi ?? dailyDmi?.plusDi ?? null,
      minusDi: setup.minusDi ?? dailyDmi?.minusDi ?? null,
      weeklyAdx: weeklyDmi?.adx ?? null,
      weeklyPlusDi: weeklyDmi?.plusDi ?? null,
      isFractal,
      fractalTag,
      fractalDetail,
      score: finalScore,
      stock: s,
    });
  }

  all.sort((a, b) =>
    Number(b.source === "ohlc") - Number(a.source === "ohlc") ||
    Number(b.isFractal) - Number(a.isFractal) ||
    Number(b.status === "TRIGGERED") - Number(a.status === "TRIGGERED") ||
    b.score - a.score ||
    (b.rs ?? 0) - (a.rs ?? 0) ||
    a.t.localeCompare(b.t)
  );

  candidatesToHydrate.sort((a, b) => b.score - a.score || b.rs - a.rs);

  const adxpress = all.filter((r) => r.type === "ADXpress");
  const adxtender = all.filter((r) => r.type === "ADXtender");
  const fractal = all.filter((r) => r.isFractal);

  return {
    all,
    adxpress,
    adxtender,
    fractal,
    hydrateTickers: candidatesToHydrate.slice(0, 72).map((x) => x.t),
    counts: {
      all: all.length,
      adxpress: adxpress.length,
      adxtender: adxtender.length,
      fractal: fractal.length,
      verified: all.filter((r) => r.source === "ohlc").length,
    },
  };
}
