// Pure 30-Minute Pivot, Opening Range, and Floor Pivot / CPR analytics.
// Zero React/DOM dependencies — safe for browser, tests, and Node scripts.

const ET_PARTS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function round2(v) {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.round(v * 100) / 100
    : null;
}

/**
 * Convert unix timestamp (seconds) into America/New_York calendar/clock parts.
 * @param {number} unixSec
 * @returns {{ date: string, hhmm: string, hour: number, minute: number, label: string } | null}
 */
export function formatEtTime(unixSec) {
  if (typeof unixSec !== "number" || !Number.isFinite(unixSec)) return null;
  const d = new Date(unixSec * 1000);
  if (Number.isNaN(d.getTime())) return null;

  const parts = ET_PARTS_FMT.formatToParts(d);
  let year = "";
  let month = "";
  let day = "";
  let hourStr = "";
  let minStr = "";

  for (const p of parts) {
    if (p.type === "year") year = p.value;
    else if (p.type === "month") month = p.value;
    else if (p.type === "day") day = p.value;
    else if (p.type === "hour") hourStr = p.value;
    else if (p.type === "minute") minStr = p.value;
  }

  if (!year || !month || !day || !hourStr || !minStr) return null;

  const hour = Number(hourStr) % 24;
  const minute = Number(minStr);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;

  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");

  return {
    date: `${year}-${month}-${day}`,
    hhmm: `${hh}:${mm}`,
    hour,
    minute,
    label: `${hour}:${mm}`,
  };
}

/**
 * Standard EMA on bar.close, seeded by SMA of first `period` bars.
 * Returns an array of length `bars.length` with `null` before `period - 1`.
 * @param {Array<{ close: number }>} bars
 * @param {number} period
 * @returns {Array<number | null>}
 */
export function computeEmaSeries(bars, period) {
  if (!Array.isArray(bars) || bars.length === 0) return [];
  const out = new Array(bars.length).fill(null);
  if (!Number.isInteger(period) || period < 1 || bars.length < period) {
    return out;
  }

  let sum = 0;
  for (let i = 0; i < period; i++) {
    const c = bars[i]?.close;
    if (typeof c !== "number" || !Number.isFinite(c)) return out;
    sum += c;
  }

  let ema = sum / period;
  out[period - 1] = round2(ema);
  const k = 2 / (period + 1);

  for (let i = period; i < bars.length; i++) {
    const c = bars[i]?.close;
    if (typeof c !== "number" || !Number.isFinite(c)) {
      out[i] = null;
      continue;
    }
    ema = c * k + ema * (1 - k);
    out[i] = round2(ema);
  }

  return out;
}

/**
 * Compute Classic Floor Pivots + Central Pivot Range (CPR) from prior session H/L/C.
 * @param {number} high
 * @param {number} low
 * @param {number} close
 * @param {number} [currentPrice]
 */
export function computeFloorPivots(high, low, close, currentPrice) {
  if (
    typeof high !== "number" || !Number.isFinite(high) || high <= 0 ||
    typeof low !== "number" || !Number.isFinite(low) || low <= 0 ||
    typeof close !== "number" || !Number.isFinite(close) || close <= 0 ||
    high < low
  ) {
    return null;
  }

  const pRaw = (high + low + close) / 3;
  const bcRaw = (high + low) / 2;
  const tcRaw = (pRaw - bcRaw) + pRaw;
  const bcNum = Math.min(bcRaw, tcRaw);
  const tcNum = Math.max(bcRaw, tcRaw);
  const r1Num = 2 * pRaw - low;
  const s1Num = 2 * pRaw - high;
  const r2Num = pRaw + (high - low);
  const s2Num = pRaw - (high - low);

  const p = round2(pRaw);
  const bc = round2(bcNum);
  const tc = round2(tcNum);
  const r1 = round2(r1Num);
  const r2 = round2(r2Num);
  const s1 = round2(s1Num);
  const s2 = round2(s2Num);
  const cprWidthPct = pRaw > 0 ? round2(((tcNum - bcNum) / pRaw) * 100) : null;

  let bias = null;
  if (typeof currentPrice === "number" && Number.isFinite(currentPrice)) {
    if (currentPrice > tc) bias = "ABOVE_CPR";
    else if (currentPrice < bc) bias = "BELOW_CPR";
    else bias = "INSIDE_CPR";
  }

  return { p, bc, tc, r1, r2, s1, s2, cprWidthPct, bias };
}

/**
 * Compute 30-minute Opening Range (09:30 ET bar) for the most recent session in bars30m.
 * @param {Array<{ time: number, open: number, high: number, low: number, close: number }>} bars30m
 * @param {number} [livePrice]
 */
export function computeOpeningRange(bars30m, livePrice) {
  if (!Array.isArray(bars30m) || bars30m.length === 0) return null;

  const annotated = [];
  for (let idx = 0; idx < bars30m.length; idx++) {
    const bar = bars30m[idx];
    const et = formatEtTime(bar?.time);
    if (!et) continue;
    annotated.push({ idx, bar, et, mins: et.hour * 60 + et.minute });
  }
  if (annotated.length === 0) return null;

  // Most recent trading session date present in bars30m.
  let sessionDate = annotated[annotated.length - 1].et.date;
  for (const row of annotated) {
    if (row.et.date > sessionDate) sessionDate = row.et.date;
  }

  const sessionBars = annotated.filter((r) => r.et.date === sessionDate);
  // First RTH 30m bar: exact 09:30 ET, or earliest bar between 09:30 and 10:00 ET.
  let openRow = sessionBars.find((r) => r.et.hhmm === "09:30") || null;
  if (!openRow) {
    const windowBars = sessionBars
      .filter((r) => r.mins >= 9 * 60 + 30 && r.mins <= 10 * 60)
      .sort((a, b) => a.mins - b.mins);
    openRow = windowBars[0] || null;
  }
  if (!openRow) return null;

  const orh = round2(openRow.bar.high);
  const orl = round2(openRow.bar.low);
  if (orh == null || orl == null) return null;

  const mid = round2((orh + orl) / 2);
  const rangePct = orl > 0 ? round2(((orh - orl) / orl) * 100) : null;

  const laterBars = sessionBars.filter((r) => r.idx > openRow.idx).map((r) => r.bar);
  const lastSessionBar = sessionBars[sessionBars.length - 1].bar;
  const lastPrice =
    typeof livePrice === "number" && Number.isFinite(livePrice)
      ? livePrice
      : lastSessionBar.close;

  let status = "INSIDE";
  let label = "INSIDE OR";

  if (lastPrice > orh) {
    status = "ORH_BO";
    label = "ORH BO";
  } else if (lastPrice < orl) {
    status = "ORL_BD";
    label = "ORL BD";
  } else if (laterBars.some((b) => b.high > orh) && lastPrice <= orh) {
    status = "FAILED_HIGH";
    label = "FAILED HI";
  } else if (laterBars.some((b) => b.low < orl) && lastPrice >= orl) {
    status = "FAILED_LOW";
    label = "FAILED LO";
  }

  return {
    sessionDate,
    barIdx: openRow.idx,
    orh,
    orl,
    mid,
    rangePct,
    status,
    label,
  };
}

/**
 * Compute intraday session VWAP from today's (most recent session's) 30m bars.
 * @param {Array<{ time: number, open: number, high: number, low: number, close: number, volume?: number }>} bars30m
 * @param {number} [livePrice]
 * @returns {{ sessionVwap: number | null, aboveVwap: boolean | null }}
 */
export function computeSessionVwap(bars30m, livePrice) {
  if (!Array.isArray(bars30m) || bars30m.length === 0) {
    return { sessionVwap: null, aboveVwap: null };
  }

  const annotated = [];
  for (let idx = 0; idx < bars30m.length; idx++) {
    const bar = bars30m[idx];
    const et = formatEtTime(bar?.time);
    if (!et) continue;
    annotated.push({ bar, et, mins: et.hour * 60 + et.minute });
  }
  if (annotated.length === 0) {
    return { sessionVwap: null, aboveVwap: null };
  }

  let sessionDate = annotated[annotated.length - 1].et.date;
  for (const row of annotated) {
    if (row.et.date > sessionDate) sessionDate = row.et.date;
  }

  const sessionAll = annotated.filter((r) => r.et.date === sessionDate);
  const sessionRth = sessionAll.filter((r) => r.mins >= 9 * 60 + 30 && r.mins < 16 * 60);
  const rows = sessionRth.length > 0 ? sessionRth : sessionAll;

  let cumPv = 0;
  let cumVol = 0;
  for (const { bar } of rows) {
    const vol = typeof bar?.volume === "number" && Number.isFinite(bar.volume) && bar.volume > 0
      ? bar.volume
      : 0;
    if (vol <= 0) continue;
    const h = bar.high;
    const l = bar.low;
    const c = bar.close;
    if (
      typeof h !== "number" || !Number.isFinite(h) ||
      typeof l !== "number" || !Number.isFinite(l) ||
      typeof c !== "number" || !Number.isFinite(c)
    ) {
      continue;
    }
    const tp = (h + l + c) / 3;
    cumPv += tp * vol;
    cumVol += vol;
  }

  if (cumVol <= 0) {
    return { sessionVwap: null, aboveVwap: null };
  }

  const sessionVwap = round2(cumPv / cumVol);
  const lastSessionClose = rows[rows.length - 1]?.bar?.close;
  const refPrice =
    typeof livePrice === "number" && Number.isFinite(livePrice)
      ? livePrice
      : lastSessionClose;
  const aboveVwap =
    typeof refPrice === "number" && Number.isFinite(refPrice) && sessionVwap != null
      ? refPrice >= sessionVwap
      : null;

  return { sessionVwap, aboveVwap };
}

function emptyPivot() {
  return {
    state: "NONE",
    label: "NO SETUP",
    shortLabel: "NONE",
    tone: "muted",
    redCount: 0,
    nearEma: false,
    pullbackVolDry: null,
    triggerRvol: null,
    pivotBarIdx: null,
    pivotTime: null,
    triggerBarIdx: null,
    triggerTime: null,
    entry: null,
    stop: null,
    riskPct: null,
    target2R: null,
    target3R: null,
    rMultipleNow: null,
    barsSincePivot: null,
    distToEntryPct: null,
  };
}

function isRedBar(bars, idx) {
  const b = bars[idx];
  if (!b) return false;
  if (b.close < b.open) return true;
  if (b.close === b.open && idx > 0 && bars[idx - 1]) {
    return b.close < bars[idx - 1].close;
  }
  return false;
}

function isBarNearEma(bar, emaVal, tol = 0.006) {
  if (!bar || typeof emaVal !== "number" || !Number.isFinite(emaVal) || emaVal <= 0) {
    return false;
  }
  const upper = emaVal * (1 + tol);
  const lower = emaVal * (1 - tol);
  return (bar.low <= upper && bar.low >= lower) || (bar.low <= emaVal && bar.high >= emaVal);
}

function extractPriorSessionHlc(bars30m) {
  const byDate = new Map();
  for (const bar of bars30m) {
    const et = formatEtTime(bar?.time);
    if (!et) continue;
    let agg = byDate.get(et.date);
    if (!agg) {
      agg = { high: bar.high, low: bar.low, close: bar.close };
      byDate.set(et.date, agg);
    } else {
      if (bar.high > agg.high) agg.high = bar.high;
      if (bar.low < agg.low) agg.low = bar.low;
      agg.close = bar.close;
    }
  }
  const dates = Array.from(byDate.keys()).sort();
  if (dates.length < 2) return null;
  return byDate.get(dates[dates.length - 2]);
}

/**
 * Analyze 30-minute bars for momentum pullback pivots, opening range, and floor pivots.
 * @param {Array<{ time: number, open: number, high: number, low: number, close: number, volume?: number }>} bars30m
 * @param {{ livePrice?: number, priorDailyBar?: { high: number, low: number, close: number }, adr20?: number, maxRiskPct?: number, emaFast?: number, emaSlow?: number, maxWindowBars?: number, maxTriggeredLookback?: number }} [opts]
 */
export function analyze30mPivot(bars30m, opts = {}) {
  if (!Array.isArray(bars30m) || bars30m.length === 0) {
    return {
      ok: false,
      lastPrice: null,
      ema10: [],
      ema20: [],
      trendUp: false,
      sessionVwap: null,
      aboveVwap: null,
      pivot: emptyPivot(),
      openingRange: null,
      floorPivots: null,
      summary: "No 30m bars available.",
    };
  }

  const {
    livePrice,
    priorDailyBar,
    adr20,
    maxRiskPct: maxRiskPctOpt,
    emaFast = 10,
    emaSlow = 20,
    maxWindowBars = 5,
    maxTriggeredLookback = 18,
  } = opts;

  const adr20Val =
    typeof adr20 === "number" && Number.isFinite(adr20) && adr20 > 0
      ? adr20
      : null;
  const maxRiskPct =
    typeof maxRiskPctOpt === "number" && Number.isFinite(maxRiskPctOpt) && maxRiskPctOpt > 0
      ? maxRiskPctOpt
      : adr20Val != null
        ? round2(Math.min(3.5, Math.max(2.5, 0.75 * adr20Val)))
        : 2.5;

  const lastIdx = bars30m.length - 1;
  const lastBar = bars30m[lastIdx];
  const lastPrice =
    typeof livePrice === "number" && Number.isFinite(livePrice)
      ? round2(livePrice)
      : round2(lastBar.close);

  const ema10 = computeEmaSeries(bars30m, emaFast);
  const ema20 = computeEmaSeries(bars30m, emaSlow);

  const latestEma10 = ema10[lastIdx];
  const latestEma20 = ema20[lastIdx];
  const refClose = lastPrice != null ? lastPrice : lastBar.close;
  let trendUp = null;
  if (latestEma20 != null) {
    trendUp =
      refClose >= latestEma20 ||
      (latestEma10 != null && latestEma10 >= latestEma20);
  } else if (latestEma10 != null) {
    trendUp = refClose >= latestEma10;
  }
  const counterTrend = trendUp === false;

  const { sessionVwap, aboveVwap } = computeSessionVwap(bars30m, livePrice);
  const rvolData = computeRvolAtTime(bars30m);

  const priorHlc =
    priorDailyBar &&
    typeof priorDailyBar.high === "number" &&
    typeof priorDailyBar.low === "number" &&
    typeof priorDailyBar.close === "number"
      ? priorDailyBar
      : extractPriorSessionHlc(bars30m);

  const floorPivots = priorHlc
    ? computeFloorPivots(priorHlc.high, priorHlc.low, priorHlc.close, lastPrice)
    : null;

  const openingRange = computeOpeningRange(bars30m, livePrice);

  let pivot = null;
  const minScanIdx = Math.max(0, lastIdx - Math.max(maxWindowBars + 2, maxTriggeredLookback));

  // Scan backward for the most recent valid 30m pullback pivot (@1ChartMaster style):
  // The pivot candle is the LAST RED BAR of a red pullback sequence (≥2 red bars, or ≥1 red bar near 10/20 EMA).
  // Entry triggers on a break above that pivot bar's HIGH; initial stop sits below its LOW.
  // Untriggered ARMED setups expire after maxWindowBars; active TRIGGERED trades stay tracked across the session.
  for (let i = lastIdx; i >= minScanIdx; i--) {
    if (!isRedBar(bars30m, i)) continue;
    // Only evaluate the terminal (last) red bar of a consecutive red sequence.
    if (i < lastIdx && isRedBar(bars30m, i + 1)) continue;

    let redCount = 0;
    for (let k = i; k >= 0; k--) {
      if (isRedBar(bars30m, k)) redCount++;
      else break;
    }
    if (redCount === 0) continue;

    const pbStart = i - redCount + 1;
    let nearEma = false;
    for (let k = pbStart; k <= i; k++) {
      if (
        isBarNearEma(bars30m[k], ema10[k]) ||
        isBarNearEma(bars30m[k], ema20[k]) ||
        isBarNearEma(bars30m[k], ema10[i]) ||
        isBarNearEma(bars30m[k], ema20[i])
      ) {
        nearEma = true;
        break;
      }
    }

    if (!(redCount >= 2 || (redCount >= 1 && nearEma))) continue;

    const entry = round2(bars30m[i].high);
    let stop = round2(bars30m[i].low);
    if (entry != null && (stop == null || entry - stop <= 0)) {
      let minLow = Infinity;
      for (let k = pbStart; k <= i; k++) {
        if (bars30m[k].low < minLow) minLow = bars30m[k].low;
      }
      stop = round2(minLow);
    }
    if (entry == null || stop == null || entry - stop <= 0) continue;

    const risk = entry - stop;
    const riskPct = round2((risk / entry) * 100);
    // Enforce bar risk bounds across historical indices (i < lastIdx) so oversized stops don't slip through
    if (i < lastIdx && riskPct > maxRiskPct) continue;

    const target2R = round2(entry + 2 * risk);
    const target3R = round2(entry + 3 * risk);
    const barsSincePivot = lastIdx - i;
    const distToEntryPct =
      entry != null && lastPrice != null && lastPrice > 0
        ? round2(((entry - lastPrice) / lastPrice) * 100)
        : null;

    // Pullback volume contraction: compare average red-bar volume vs preceding up-leg bars
    let redVolSum = 0;
    let redVolCnt = 0;
    for (let k = pbStart; k <= i; k++) {
      const v = bars30m[k]?.volume;
      if (typeof v === "number" && Number.isFinite(v) && v > 0) {
        redVolSum += v;
        redVolCnt++;
      }
    }
    const avgRedVol = redVolCnt > 0 ? redVolSum / redVolCnt : null;

    let priorUpVolSum = 0;
    let priorUpVolCnt = 0;
    for (let k = pbStart - 1; k >= Math.max(0, pbStart - 3); k--) {
      if (isRedBar(bars30m, k)) break;
      const v = bars30m[k]?.volume;
      if (typeof v === "number" && Number.isFinite(v) && v > 0) {
        priorUpVolSum += v;
        priorUpVolCnt++;
      }
    }
    const priorUpVol = priorUpVolCnt > 0 ? priorUpVolSum / priorUpVolCnt : null;
    const pullbackVolDry =
      avgRedVol != null && priorUpVol != null ? avgRedVol < priorUpVol : null;

    const laterBars = bars30m.slice(i + 1);
    const brokeStop =
      laterBars.some((b) => b.low < stop) || (lastPrice != null && lastPrice < stop);

    // Require closed-bar break (close > entry) OR volume-confirmed intraday break (high > entry with RVol@T >= 1.2x
    // or single-session bar volume >= 1.2x avgRedVol) so 1-cent low-volume wick fakeouts don't trigger prematurely.
    const firstTriggerRel = laterBars.findIndex((b, rel) => {
      if (b.close > entry) return true;
      if (b.high <= entry) return false;
      const gIdx = i + 1 + rel;
      const rvolBar = rvolData.bars[gIdx]?.rvolBar ?? null;
      if (rvolBar != null) return rvolBar >= 1.2;
      if (
        avgRedVol != null &&
        avgRedVol > 0 &&
        typeof b.volume === "number" &&
        Number.isFinite(b.volume) &&
        b.volume > 0
      ) {
        return b.volume >= avgRedVol * 1.2;
      }
      return false;
    });
    const brokeEntry =
      (lastPrice != null && lastPrice > entry) || firstTriggerRel >= 0;

    let state = null;
    let shortLabel = null;
    let label = null;
    let tone = null;
    let rMultipleNow = null;
    let triggerBarIdx = null;
    let triggerTime = null;
    let triggerRvol = null;

    if (i === lastIdx) {
      // Active pullback ending on the current bar
      if (riskPct <= maxRiskPct) {
        if (lastPrice != null && lastPrice > entry) {
          state = "TRIGGERED";
          shortLabel = "TRIGGERED";
          label = "TRIGGERED";
          tone = "green";
          rMultipleNow = round2((lastPrice - entry) / risk);
          triggerBarIdx = lastIdx;
          triggerTime = bars30m[lastIdx]?.time ?? null;
          triggerRvol = rvolData.bars[lastIdx]?.rvolBar ?? null;
        } else if (lastPrice != null && lastPrice < stop) {
          state = "PULLBACK";
          shortLabel = "PULLBACK";
          label = `PULLBACK (${redCount} red)`;
          tone = "cyan";
        } else {
          state = "ARMED";
          shortLabel = "ARMED";
          label = `BUY > $${entry.toFixed(2)}`;
          tone = "amber";
        }
      } else {
        state = "PULLBACK";
        shortLabel = "PULLBACK";
        label = `PULLBACK (${redCount} red)`;
        tone = "cyan";
      }
    } else if (brokeStop) {
      if (barsSincePivot <= maxWindowBars) {
        state = "STOPPED";
        shortLabel = "STOPPED";
        label = "STOPPED";
        tone = "red";
      } else {
        continue;
      }
    } else if (brokeEntry) {
      state = "TRIGGERED";
      shortLabel = "TRIGGERED";
      label = "TRIGGERED";
      tone = "green";
      rMultipleNow = lastPrice != null ? round2((lastPrice - entry) / risk) : null;
      triggerBarIdx = firstTriggerRel >= 0 ? i + 1 + firstTriggerRel : lastIdx;
      triggerTime = bars30m[triggerBarIdx]?.time ?? null;
      triggerRvol = rvolData.bars[triggerBarIdx]?.rvolBar ?? null;
    } else if (barsSincePivot <= maxWindowBars) {
      state = "ARMED";
      shortLabel = "ARMED";
      label = `BUY > $${entry.toFixed(2)}`;
      tone = "amber";
    } else {
      // Stale pivot that never triggered within maxWindowBars
      continue;
    }

    // Counter-trend dead-cat bounce gate: downgrade actionable setups when trendUp === false
    if (
      counterTrend &&
      (state === "TRIGGERED" || state === "ARMED" || state === "PULLBACK")
    ) {
      pivot = {
        ...emptyPivot(),
        state: "WATCH",
        shortLabel: "WATCH",
        label: "COUNTER-TREND",
        tone: "muted",
        redCount,
        nearEma,
        pullbackVolDry,
      };
      break;
    }

    pivot = {
      state,
      label,
      shortLabel,
      tone,
      redCount,
      nearEma,
      pullbackVolDry,
      triggerRvol,
      pivotBarIdx: i,
      pivotTime: bars30m[i].time ?? null,
      triggerBarIdx,
      triggerTime,
      entry,
      stop,
      riskPct,
      target2R,
      target3R,
      rMultipleNow,
      barsSincePivot,
      distToEntryPct,
    };
    break;
  }

  if (!pivot) {
    pivot = emptyPivot();
  }

  let summary = "No active 30m pullback pivot.";
  if (pivot.state === "TRIGGERED") {
    const rTxt =
      pivot.rMultipleNow != null
        ? `${pivot.rMultipleNow >= 0 ? "+" : ""}${pivot.rMultipleNow.toFixed(2)}R, `
        : "";
    summary = `30m pivot triggered above $${pivot.entry.toFixed(2)} (${rTxt}stop $${pivot.stop.toFixed(2)}).`;
  } else if (pivot.state === "ARMED") {
    summary = `30m pivot armed after ${pivot.redCount} red bar${pivot.redCount === 1 ? "" : "s"} — buy > $${pivot.entry.toFixed(2)}, stop $${pivot.stop.toFixed(2)} (-${pivot.riskPct.toFixed(1)}%), +2R $${pivot.target2R.toFixed(2)}.`;
  } else if (pivot.state === "PULLBACK") {
    const emaNote = pivot.nearEma ? " near EMA" : "";
    const trigNote = pivot.entry != null ? ` — watch reversal above $${pivot.entry.toFixed(2)}` : "";
    summary = `Active ${pivot.redCount}-bar 30m pullback${emaNote}${trigNote}.`;
  } else if (pivot.state === "STOPPED") {
    summary = `Recent 30m pivot stopped below $${pivot.stop.toFixed(2)}.`;
  } else if (pivot.state === "WATCH") {
    summary = "Counter-trend (below 10/20 EMA) — 30m pullback setup skipped.";
  } else if (openingRange?.status === "ORH_BO") {
    summary = `Opening range breakout above $${openingRange.orh.toFixed(2)}; no active pullback pivot.`;
  }

  const rvolSurge = detectRvolAtTimeSurge(rvolData);

  return {
    ok: true,
    lastPrice,
    ema10,
    ema20,
    trendUp,
    sessionVwap,
    aboveVwap,
    pivot,
    openingRange,
    floorPivots,
    rvolAtTime: rvolData,
    rvolSurge,
    summary,
  };
}

/**
 * Rank a 30m setup for the Scanner table.
 * @param {ReturnType<typeof analyze30mPivot>} analysis
 * @param {{ rs_rank?: number, rs?: number }} [stock]
 * @returns {{ score: number, badge: string, tone: string, actionable: boolean }}
 */
export function score30mSetup(analysis, stock = {}) {
  const rsRaw =
    typeof stock?.rs_rank === "number" && Number.isFinite(stock.rs_rank)
      ? stock.rs_rank
      : typeof stock?.rs === "number" && Number.isFinite(stock.rs)
        ? stock.rs
        : 0;
  const rs = Math.max(0, Math.min(100, rsRaw));
  const rsBonus = rs / 10;

  if (!analysis || !analysis.ok || analysis.trendUp === false) {
    return {
      score: round2(10 + rsBonus),
      badge: "WATCH",
      tone: "muted",
      actionable: false,
    };
  }

  const p = analysis.pivot;
  const orStatus = analysis.openingRange?.status;
  const volDryBonus = p?.pullbackVolDry === true ? 2.5 : 0;
  const vwapBonus = analysis.aboveVwap === true ? 1.5 : 0;
  const qualBonus = volDryBonus + vwapBonus;

  if (p?.state === "TRIGGERED") {
    const r = p.rMultipleNow;
    if (r != null && r >= 0 && r <= 2.5) {
      return {
        score: round2(90 + rsBonus + qualBonus),
        badge: "TRIGGERED",
        tone: "green",
        actionable: true,
      };
    }
    if (r != null && r < 0) {
      return {
        score: round2(76 + rsBonus * 0.4 + qualBonus),
        badge: "TRIGGERED",
        tone: "green",
        actionable: true,
      };
    }
    return {
      score: round2(62 + rsBonus * 0.5 + qualBonus),
      badge: "TRIGGERED",
      tone: "green",
      actionable: true,
    };
  }

  if (p?.state === "ARMED") {
    const withinRange = p.distToEntryPct != null && p.distToEntryPct <= 2.5;
    if (withinRange) {
      return {
        score: round2(80 + rsBonus * 0.8 + qualBonus),
        badge: "ARMED",
        tone: "amber",
        actionable: true,
      };
    }
    return {
      score: round2(64 + rsBonus * 0.5 + qualBonus),
      badge: "ARMED",
      tone: "amber",
      actionable: true,
    };
  }

  if (orStatus === "ORH_BO") {
    return {
      score: round2(70 + rsBonus * 0.7 + vwapBonus),
      badge: "ORH BO",
      tone: "green",
      actionable: true,
    };
  }

  if (p?.state === "PULLBACK") {
    return {
      score: round2(55 + rsBonus * 0.6 + qualBonus),
      badge: "PULLBACK",
      tone: "cyan",
      actionable: true,
    };
  }

  return {
    score: round2(10 + rsBonus),
    badge: "WATCH",
    tone: "muted",
    actionable: false,
  };
}

function ordinalLabel(p) {
  if (typeof p !== "number" || !Number.isFinite(p)) return "—";
  const v = Math.round(p);
  const mod100 = v % 100;
  const suf =
    mod100 >= 11 && mod100 <= 13
      ? "th"
      : v % 10 === 1
        ? "st"
        : v % 10 === 2
          ? "nd"
          : v % 10 === 3
            ? "rd"
            : "th";
  return `${v}${suf}`;
}

/**
 * RVol at Time of Day (RVol@T) — faithful port of the TradingView PineScript for intraday bars (30m).
 * Compares each bar's volume and cumulative RTH volume at clock slot `s` against the average of the
 * exact same clock slot over the prior `lookback` completed sessions.
 *
 * Uses log2(max(rvol, 0.125)) centered on 1x = 0 so 2x = +1, 4x = +2, 0.5x = -1.
 *
 * @param {Array<{ time: number, open: number, high: number, low: number, close: number, volume?: number }>} bars30m
 * @param {{ lookback?: number, rthOnly?: boolean, hiLvl?: number, slotMin?: number }} [opts]
 */
export function computeRvolAtTime(bars30m, opts = {}) {
  if (!Array.isArray(bars30m) || bars30m.length === 0) {
    return { ok: false, bars: [], summary: null };
  }

  const {
    lookback = 20,
    rthOnly = true,
    hiLvl = 2.0,
    slotMin = 30,
  } = opts;

  const slotsPerDay = Math.ceil(1440 / slotMin);
  const rows = lookback + 1;
  const volM = Array.from({ length: rows }, () => new Float64Array(slotsPerDay));
  const cumM = Array.from({ length: rows }, () => new Float64Array(slotsPerDay));

  let curRow = 0;
  let daysDone = -1; // starts at -1 so a partial first day on the chart is never averaged
  let prevDayKey = null;
  let lastSlot = -1;
  let cumToday = 0;
  let barsToday = 0;
  let barsAbove = 0;
  let upVolHi = 0;
  let totVolHi = 0;

  // Hold the latest in-scope readings so after-hours bars keep displaying RTH persistence stats.
  let lastCum = null;
  let lastBar = null;
  let lastPct = null;
  let lastDaysAvg = 0;
  let lastSessionStats = null;

  const outBars = new Array(bars30m.length);

  for (let i = 0; i < bars30m.length; i++) {
    const b = bars30m[i];
    const et = formatEtTime(b?.time);
    if (!et) {
      outBars[i] = {
        date: null,
        hhmm: null,
        inScope: false,
        newDay: false,
        isUp: false,
        rvolBar: null,
        rvolCum: null,
        logBar: null,
        logCum: null,
        pctRank: null,
      };
      continue;
    }

    const dayKey = et.date;
    const isNewDay = prevDayKey != null && dayKey !== prevDayKey;
    prevDayKey = dayKey;

    if (isNewDay) {
      // Carry prior day's final cumulative volume to the end of its row so short days compare cleanly
      if (lastSlot >= 0 && lastSlot < slotsPerDay - 1) {
        for (let s = lastSlot + 1; s < slotsPerDay; s++) {
          cumM[curRow][s] = cumToday;
        }
      }
      daysDone = Math.min(daysDone + 1, lookback);
      curRow = (curRow + 1) % rows;
      volM[curRow].fill(0);
      cumM[curRow].fill(0);
      lastSlot = -1;
      cumToday = 0;
      barsToday = 0;
      barsAbove = 0;
      upVolHi = 0;
      totVolHi = 0;
    }

    const minOfDay = et.hour * 60 + et.minute;
    const slot = Math.min(Math.floor(minOfDay / slotMin), slotsPerDay - 1);
    const isRth = minOfDay >= 570 && minOfDay < 960; // 09:30 .. 15:59 ET
    const inScope = !rthOnly || isRth;
    const vol = typeof b.volume === "number" && Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 0;
    const isUp = b.close >= b.open;

    if (inScope) {
      if (lastSlot >= 0 && slot - 1 >= lastSlot + 1) {
        for (let s = lastSlot + 1; s < slot; s++) {
          cumM[curRow][s] = cumToday;
        }
      }
      cumToday += vol;
      volM[curRow][slot] = vol;
      cumM[curRow][slot] = cumToday;
      lastSlot = slot;
    }

    const n = Math.max(daysDone, 0);
    let rvolBar = null;
    let rvolCum = null;
    let pctRank = null;

    if (inScope && n > 0) {
      let sb = 0;
      let sc = 0;
      let below = 0;
      for (let k = 1; k <= n; k++) {
        const r = (curRow - k + rows) % rows;
        sb += volM[r][slot];
        const hc = cumM[r][slot];
        sc += hc;
        below += hc < cumToday ? 1 : hc === cumToday ? 0.5 : 0;
      }
      const avgBar = sb / n;
      const avgCum = sc / n;
      rvolBar = avgBar > 0 ? vol / avgBar : null;
      rvolCum = avgCum > 0 ? cumToday / avgCum : null;
      pctRank = (100 * below) / n;
    }

    if (inScope) {
      lastCum = rvolCum;
      lastBar = rvolBar;
      lastPct = pctRank;
      lastDaysAvg = n;
    }

    if (rvolBar != null) {
      barsToday += 1;
      if (rvolBar >= 1.0) {
        barsAbove += 1;
        totVolHi += vol;
        if (isUp) upVolHi += vol;
      }
    }

    if (inScope) {
      lastSessionStats = {
        barsToday,
        barsAbove,
        upVolHi,
        totVolHi,
        daysAvg: n,
      };
    }

    const logBar = rvolBar != null ? Math.log2(Math.max(rvolBar, 0.125)) : null;
    const logCum = rvolCum != null ? Math.log2(Math.max(rvolCum, 0.125)) : null;

    outBars[i] = {
      date: dayKey,
      hhmm: et.hhmm,
      inScope,
      newDay: isNewDay,
      isUp,
      rvolBar: rvolBar != null ? round2(rvolBar) : null,
      rvolCum: rvolCum != null ? round2(rvolCum) : null,
      logBar,
      logCum,
      pctRank: pctRank != null ? round2(pctRank) : null,
    };
  }

  const st = lastSessionStats || { barsToday: 0, barsAbove: 0, upVolHi: 0, totVolHi: 0, daysAvg: lastDaysAvg };
  const barsAbovePct = st.barsToday > 0 ? Math.round((100 * st.barsAbove) / st.barsToday) : null;
  const dnVolHi = st.totVolHi - st.upVolHi;
  const upVolPct = st.totVolHi > 0 ? Math.round((100 * st.upVolHi) / st.totVolHi) : null;
  const upDnRatio =
    st.totVolHi <= 0
      ? null
      : dnVolHi <= 0
        ? Infinity
        : Math.round((st.upVolHi / dnVolHi) * 10) / 10;

  return {
    ok: st.daysAvg > 0,
    bars: outBars,
    summary: {
      cumRvol: lastCum != null ? round2(lastCum) : null,
      barRvol: lastBar != null ? round2(lastBar) : null,
      barsAbove: st.barsAbove,
      barsToday: st.barsToday,
      barsAbovePct,
      cumPctile: lastPct != null ? Math.round(lastPct) : null,
      cumPctileLabel: ordinalLabel(lastPct),
      upVolHi: st.upVolHi,
      dnVolHi,
      upDnRatio,
      upVolPct,
      daysAvg: st.daysAvg,
      lookback,
      isShort: st.daysAvg < lookback,
      hiLvl,
    },
  };
}

/**
 * Detect sustained RVol@T directional accumulation ("bull": green 2x–4x bars at high Cum %ile)
 * or distribution ("bear": red 2x–4x bars at high Cum %ile) on the most recent RTH session.
 *
 * Tolerates a newly opened forming bar at the right edge if the immediately prior bar completed
 * a qualifying 2x–4x surge and the forming bar has not reversed on heavy volume (>= 1.2x).
 *
 * @param {ReturnType<typeof computeRvolAtTime>} rvolData
 * @param {{ minCumPctile?: number, minBarRvol?: number, maxBarRvol?: number, minDays?: number, minDirVolPct?: number }} [opts]
 */
export function detectRvolAtTimeSurge(rvolData, opts = {}) {
  const {
    minCumPctile = 80,
    minBarRvol = 2.0,
    maxBarRvol = 4.5,
    minDays = 3,
    minDirVolPct = 55,
  } = opts;

  const summary = rvolData?.summary || null;
  const upVolPct = summary?.upVolPct ?? null;
  const dnVolPct = upVolPct != null ? 100 - upVolPct : null;
  const base = {
    active: false,
    direction: null,
    strength: null,
    streak: 0,
    sessionZoneBars: 0,
    stepping: false,
    cumRising: false,
    cumPctile: summary?.cumPctile ?? null,
    cumPctileLabel: summary?.cumPctileLabel ?? "—",
    cumRvol: summary?.cumRvol ?? null,
    barRvol: summary?.barRvol ?? null,
    barRvols: [],
    upVolPct,
    dnVolPct,
    daysAvg: summary?.daysAvg ?? 0,
    anchorBarIdx: null,
    streakStartIdx: null,
    score: 0,
  };

  if (!rvolData || !rvolData.ok || !summary || !Array.isArray(rvolData.bars) || !rvolData.bars.length) {
    return base;
  }
  if ((summary.daysAvg ?? 0) < minDays) return base;
  if (summary.cumPctile == null || summary.cumPctile < minCumPctile) return base;

  // Locate the most recent RTH session present in rvolData.bars.
  let latestDate = null;
  for (let i = rvolData.bars.length - 1; i >= 0; i--) {
    const b = rvolData.bars[i];
    if (b?.inScope && b.date) {
      latestDate = b.date;
      break;
    }
  }
  if (!latestDate) return base;

  const todayBars = [];
  for (let i = 0; i < rvolData.bars.length; i++) {
    const b = rvolData.bars[i];
    if (b?.inScope && b.date === latestDate && b.rvolBar != null && b.pctRank != null) {
      todayBars.push({ idx: i, ...b });
    }
  }
  if (!todayBars.length) return base;

  const inZone = (b) => b.rvolBar >= minBarRvol && b.rvolBar <= maxBarRvol;
  const lastPos = todayBars.length - 1;
  const last = todayBars[lastPos];

  let anchorPos = -1;
  if (inZone(last)) {
    anchorPos = lastPos;
  } else if (lastPos >= 1) {
    const prev = todayBars[lastPos - 1];
    const oppositeHeavy = last.isUp !== prev.isUp && last.rvolBar >= 1.2;
    // Allow a brand-new / quiet forming bar while preserving the just-completed 2x-4x surge bar.
    if (inZone(prev) && last.rvolBar < minBarRvol && !oppositeHeavy) {
      anchorPos = lastPos - 1;
    }
  }
  if (anchorPos < 0) return base;

  const anchor = todayBars[anchorPos];
  const wantUp = Boolean(anchor.isUp);
  const direction = wantUp ? "bull" : "bear";

  // Count consecutive same-direction bars in the 2x-4x band ending at anchorPos.
  let streakStartPos = anchorPos;
  while (
    streakStartPos > 0 &&
    Boolean(todayBars[streakStartPos - 1].isUp) === wantUp &&
    inZone(todayBars[streakStartPos - 1])
  ) {
    streakStartPos--;
  }
  const streak = anchorPos - streakStartPos + 1;
  const barRvols = [];
  for (let p = streakStartPos; p <= anchorPos; p++) {
    barRvols.push(todayBars[p].rvolBar);
  }

  let sessionZoneBars = 0;
  for (const b of todayBars) {
    if (Boolean(b.isUp) === wantUp && inZone(b)) sessionZoneBars++;
  }

  const stepping = streak >= 2 && todayBars[anchorPos].rvolBar > todayBars[anchorPos - 1].rvolBar;
  const cumRising =
    anchorPos >= 1 &&
    todayBars[anchorPos].rvolCum != null &&
    todayBars[anchorPos - 1].rvolCum != null &&
    todayBars[anchorPos].rvolCum > todayBars[anchorPos - 1].rvolCum;

  const dirVolPct = wantUp ? upVolPct : dnVolPct;
  if (dirVolPct != null && dirVolPct < minDirVolPct) return base;

  const multiBar = streak >= 2 || sessionZoneBars >= 2;
  const singleBarConfirmed =
    streak === 1 &&
    (todayBars.length <= 2 ||
      (summary.cumPctile >= Math.max(minCumPctile, 85) &&
        (dirVolPct == null || dirVolPct >= 60)));

  if (!multiBar && !singleBarConfirmed) return base;

  const strength = streak >= 2 ? "strong" : "active";
  const pctScore = summary.cumPctile * 0.5;
  const streakScore = Math.min(streak, 4) * 12;
  const stepScore = stepping ? 10 : 0;
  const cumScore = cumRising ? 5 : 0;
  const dirScore = dirVolPct != null ? Math.max(0, (dirVolPct - 50) * 0.2) : 0;
  const depthScore = Math.min(Math.max(anchor.rvolBar - minBarRvol, 0), 2.0) * 3;
  const score = Math.round((pctScore + streakScore + stepScore + cumScore + dirScore + depthScore) * 10) / 10;

  return {
    ...base,
    active: true,
    direction,
    strength,
    streak,
    sessionZoneBars,
    stepping,
    cumRising,
    barRvol: anchor.rvolBar,
    barRvols,
    anchorBarIdx: anchor.idx,
    streakStartIdx: todayBars[streakStartPos].idx,
    score,
  };
}

