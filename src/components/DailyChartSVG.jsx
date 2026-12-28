// ──────────────────────────────────────────────────────────────────────────
// DailyChartSVG — inline SVG candlestick chart with MAs, volume overlays,
// pocket pivots, VCP tightness, +4% breakout hatching, dry-up dots, and
// earnings markers.
// ──────────────────────────────────────────────────────────────────────────

import React, { useEffect, useState, useMemo, useCallback } from "react";
import { ohlcStore, computeVcpSeries } from "../ohlcStore.js";
import { useAriaTheme } from "../themeContext.js";
import { computeRvolAtTime, detectRvolAtTimeSurge, formatEtTime } from "../lead/pivot30mMath.js";
import { detectChartPatterns } from "../lead/patternMath.js";
import { analyzeAdxcellenceBars, computeDmiAdx, detectDmiChartSetups } from "../lead/adxcellenceMath.js";
import { computeVcsSeries, analyzeVcsLatest, VCS_COLORS } from "../lead/vcsMath.js";
import { clusterCampaignsByDate, findBarIndexByDate, findMonthBarRange, hasExactTradePins } from "../lead/modelBookMath.js";
import {
  classifyMomentumBurstBars,
  getMomentumBurstBarColors,
  MOMENTUM_BURST_LABELS,
} from "../lead/momentumBurstMath.js";

export { computeVcpSeries };

// Cached daily OHLC fetch (backed by unified bounded LRU ohlcStore).
export async function fetchOhlcBars(ticker) {
  try {
    const bars = await ohlcStore.fetchSingle(ticker, "1d");
    return bars || [];
  } catch {
    return [];
  }
}

// ──────────────────────────────────────────────────────────────────────────
// RS Rotation Board — sector/industry relative-strength rank rotation
// ──────────────────────────────────────────────────────────────────────────
// Reads /data/rs_rotation.json (pipeline 10c_rs_rotation.py). Collapsible.
// SPY daily closes (date -> close), cached once — RS-line denominator (stock / SPY)
// for the IBD-style RS line on the ticker chart.
let _spyClosesCache = null, _spyClosesFetching = false; const _spyClosesListeners = [];
export function useSpyCloses() {
  const [m, setM] = useState(_spyClosesCache);
  useEffect(() => {
    if (_spyClosesCache) { setM(_spyClosesCache); return; }
    if (_spyClosesFetching) { _spyClosesListeners.push(setM); return; }
    _spyClosesFetching = true;
    fetchOhlcBars("SPY").then((bars) => {
      const map = new Map((bars || []).map((b) => [b.date, b.close]));
      _spyClosesCache = map; setM(map);
      _spyClosesListeners.forEach((fn) => fn(map)); _spyClosesListeners.length = 0;
    }).catch(() => { _spyClosesFetching = false; });
  }, []);
  return m;
}

function fmtEtShortDate(dateStr) {
  if (!dateStr) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return `${dateStr.slice(5, 7)}/${dateStr.slice(8, 10)}`;
  return dateStr;
}

function fmtEtBarLabel(bar) {
  if (!bar) return "";
  if (bar.time != null) {
    const et = formatEtTime(bar.time);
    if (et && (et.date || et.hhmm)) {
      const md = fmtEtShortDate(et.date);
      return `${md}${md && et.hhmm ? " " : ""}${et.hhmm || ""} ET`.trim();
    }
  }
  return bar.date || "";
}

// Build pixel-aligned DMI(13,8) + ADX geometry (lines, directional +DI/-DI shaded cloud,
// reference levels, and visible slice for synced crosshair readout).
function buildDmiPaneGeometry({ top, height, start, end, padL, chartRight, bw, gap, dmiSeries, adxAnalysis, dmiSetups }) {
  if (!dmiSeries) return null;
  const pdi = dmiSeries.plusDi.slice(start, end);
  const mdi = dmiSeries.minusDi.slice(start, end);
  const adx = dmiSeries.adx.slice(start, end);
  const len = pdi.length;
  if (!len) return null;

  let maxVal = 38;
  for (let i = 0; i < len; i++) {
    if (pdi[i] != null && pdi[i] > maxVal) maxVal = pdi[i];
    if (mdi[i] != null && mdi[i] > maxVal) maxVal = mdi[i];
    if (adx[i] != null && adx[i] > maxVal) maxVal = adx[i];
  }
  const yMax = Math.min(75, Math.max(40, Math.ceil((maxVal + 4) / 10) * 10));
  const innerTop = top + 14;
  const innerH = Math.max(28, height - 18);
  const xAt = (i) => padL + i * (bw + gap) + bw / 2;
  const yAt = (v) => innerTop + (1 - Math.max(0, Math.min(yMax, v)) / yMax) * innerH;

  const toPath = (arr) => {
    let d = "";
    for (let i = 0; i < len; i++) {
      if (arr[i] == null) continue;
      d += `${d ? "L" : "M"}${xAt(i).toFixed(1)},${yAt(arr[i]).toFixed(1)}`;
    }
    return d;
  };

  // Directional spread cloud polygons between +DI and -DI (green when +DI >= -DI, red otherwise),
  // interpolating exact crossover points so green and red clouds meet cleanly without overlaps.
  const cloudPolys = [];
  let segType = null;
  let segPts = [];
  let prevSample = null;
  const flushSeg = () => {
    if (segType && segPts.length >= 2) {
      const upper = segPts.map((pt) => `${pt.x.toFixed(1)},${pt.yP.toFixed(1)}`).join(" ");
      const lower = [...segPts].reverse().map((pt) => `${pt.x.toFixed(1)},${pt.yM.toFixed(1)}`).join(" ");
      cloudPolys.push({ type: segType, points: `${upper} ${lower}` });
    }
    segPts = [];
  };
  for (let i = 0; i < len; i++) {
    const p = pdi[i];
    const m = mdi[i];
    if (p == null || m == null) {
      flushSeg();
      segType = null;
      prevSample = null;
      continue;
    }
    const t = p >= m ? "bull" : "bear";
    const x = xAt(i);
    const pt = { x, yP: yAt(p), yM: yAt(m) };
    if (segType && t !== segType && prevSample) {
      const d0 = prevSample.p - prevSample.m;
      const d1 = p - m;
      const denom = d0 - d1;
      const frac = Math.abs(denom) > 1e-6 ? Math.max(0, Math.min(1, d0 / denom)) : 0.5;
      const xCross = prevSample.x + frac * (x - prevSample.x);
      const vCross = prevSample.p + frac * (p - prevSample.p);
      const yCross = yAt(vCross);
      const crossPt = { x: xCross, yP: yCross, yM: yCross };
      segPts.push(crossPt);
      flushSeg();
      segType = t;
      segPts = [crossPt, pt];
    } else {
      segType = t;
      segPts.push(pt);
    }
    prevSample = { x, p, m };
  }
  flushSeg();

  let lastIdx = -1;
  for (let i = len - 1; i >= 0; i--) {
    if (adx[i] != null || pdi[i] != null) {
      lastIdx = i;
      break;
    }
  }
  const prevAdx = lastIdx > 0 ? adx[lastIdx - 1] : null;
  const lastAdxVal = lastIdx >= 0 ? adx[lastIdx] : null;

  // Project visible ADXpress ("XP") and ADXtender ("XT") setup markers with horizontal collision guard
  const setupByVisIdx = {};
  const visibleRaw = [];
  if (Array.isArray(dmiSetups) && dmiSetups.length) {
    for (const s of dmiSetups) {
      if (s.index < start || s.index >= end) continue;
      const visIdx = s.index - start;
      const adxVal = adx[visIdx];
      if (adxVal == null) continue;
      const x = xAt(visIdx);
      const adxY = yAt(adxVal);
      const pillW = s.shortTag.length > 2 ? 22 : 18;
      const pillH = 11;
      const preferAbove = adxY - innerTop >= 18;
      const pillCenterY = preferAbove
        ? Math.max(innerTop + pillH / 2 + 1, adxY - 12)
        : Math.min(top + height - pillH / 2 - 2, adxY + 12);
      const maxX = (chartRight ?? (padL + len * (bw + gap))) - pillW / 2 - 2;
      const pillX = Math.max(padL + pillW / 2 + 2, Math.min(maxX, x));
      const marker = {
        ...s,
        visIdx,
        x,
        adxY,
        pillX,
        pillY: pillCenterY,
        pillW,
        pillH,
        color: s.type === "ADXpress" ? "#22c55e" : "#38bdf8",
      };
      setupByVisIdx[visIdx] = marker;
      visibleRaw.push(marker);
    }
  }
  // Keep right-to-left (most recent setups win when zoomed way out) with 24px spacing
  const setupMarkers = [];
  let lastKeptX = Infinity;
  for (let i = visibleRaw.length - 1; i >= 0; i--) {
    const m = visibleRaw[i];
    if (lastKeptX - m.pillX >= 24) {
      setupMarkers.push(m);
      lastKeptX = m.pillX;
    }
  }
  setupMarkers.reverse();

  return {
    top,
    height,
    bottom: top + height,
    innerTop,
    innerH,
    yMax,
    yAt,
    y15: yAt(15),
    y25: yAt(25),
    pdiPath: toPath(pdi),
    mdiPath: toPath(mdi),
    adxPath: toPath(adx),
    cloudPolys,
    pdiVis: pdi,
    mdiVis: mdi,
    adxVis: adx,
    setupMarkers,
    setupByVisIdx,
    lastX: lastIdx >= 0 ? xAt(lastIdx) : null,
    lastAdxY: lastAdxVal != null ? yAt(lastAdxVal) : null,
    lastAdx: lastAdxVal,
    lastAdxRising: lastAdxVal != null && prevAdx != null ? lastAdxVal >= prevAdx : null,
    lastPdi: lastIdx >= 0 ? pdi[lastIdx] : null,
    lastMdi: lastIdx >= 0 ? mdi[lastIdx] : null,
    latest: dmiSeries.latest,
    adxAnalysis,
  };
}

export function DailyChartSVG({
  ohlc,
  quarters,
  height = 400,
  stopLines = [],
  owned = false,
  rsRating = null,
  rsRatingColor = null,
  isIntraday = false,
  defaultDailyBars = 115,
  logScale = !isIntraday,
  onToggleLog = null,
  pivot30 = null,
  showCpr = false,
  showDmi = false,
  stock = null,
  guiraoResistance = null,
  tradeMarkers = null,
  focusCampaignId = null,
  focusWindow = null,
}) {
  const MAX_BARS = 504; // up to 2 years daily
  const defaultBars = isIntraday ? Math.min(ohlc?.length || 65, 65) : defaultDailyBars;   // 5M (115) default, or 3M/8M/15M daily, or ~5d 30m
  const minVisible = isIntraday ? 15 : 25;

  // Visible window: endIdx is always the right edge (exclusive), visibleCount is how many bars to show
  const [visibleCount, setVisibleCount] = useState(() => focusWindow?.visibleCount || defaultBars);
  const [endIdx, setEndIdx] = useState(() => (focusWindow?.endIdx != null ? focusWindow.endIdx : null));
  const svgRef = React.useRef(null);
  const containerRef = React.useRef(null);
  const dragRef = React.useRef(null);
  const pendingVcsRef = React.useRef(0);
  const [containerW, setContainerW] = useState(900);
  const [containerH, setContainerH] = useState(380);
  const [volSubTab, setVolSubTab] = useState(() => (isIntraday ? "rvol" : "vol"));
  const [hoverI, setHoverI] = useState(null); // crosshair bar index (visible window)
  const CH_ARIA = useAriaTheme();
  const [showRS, setShowRS] = useState(() => { try { return localStorage.getItem("tp-chart-rs") !== "0"; } catch { return true; } });
  const [candleStyle, setCandleStyle] = useState(() => {
    try {
      const s = localStorage.getItem("tp-chart-candle-style-v2");
      return s === "burst" || s === "hollow" || s === "solid" ? s : "burst";
    } catch { return "burst"; }
  });
  const benchMap = useSpyCloses();
  const rvolAtTime = useMemo(
    () => (isIntraday && ohlc?.length ? computeRvolAtTime(ohlc) : null),
    [isIntraday, ohlc]
  );
  const rvolSurge = useMemo(
    () => (rvolAtTime ? detectRvolAtTimeSurge(rvolAtTime) : null),
    [rvolAtTime]
  );

  // Geometric pattern & exact pivot detection — Daily (D) charts with >= 25 bars only
  const isDailyBars = useMemo(() => {
    if (isIntraday || !Array.isArray(ohlc) || ohlc.length < 25) return false;
    const gaps = [];
    const from = Math.max(1, ohlc.length - 12);
    for (let i = from; i < ohlc.length; i++) {
      const d1 = ohlc[i - 1]?.date;
      const d2 = ohlc[i]?.date;
      if (d1 && d2) {
        const diff = (Date.parse(`${d2}T00:00:00Z`) - Date.parse(`${d1}T00:00:00Z`)) / 86400000;
        if (Number.isFinite(diff) && diff > 0) gaps.push(diff);
      }
    }
    if (!gaps.length) return true;
    gaps.sort((a, b) => a - b);
    return gaps[Math.floor(gaps.length / 2)] <= 4;
  }, [isIntraday, ohlc]);

  const patternResult = useMemo(
    () => (isDailyBars && ohlc?.length >= 25 ? detectChartPatterns(ohlc, stock) : null),
    [isDailyBars, ohlc, stock]
  );

  // Measure container width + height (chart price panel grows to fill height)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      const h = entries[0]?.contentRect?.height;
      if (w && w > 0) setContainerW(Math.round(w));
      if (h && h > 0) setContainerH(Math.round(h));
    });
    ro.observe(el);
    setContainerW(Math.round(el.offsetWidth) || 900);
    if (el.offsetHeight > 0) setContainerH(Math.round(el.offsetHeight));
    return () => ro.disconnect();
  }, []);

  // Reset view when ticker, timeframe, or trade focusWindow changes
  const focusKey = focusWindow ? `${focusWindow.endIdx}:${focusWindow.visibleCount}:${focusWindow.nonce || 0}` : "";
  useEffect(() => {
    if (focusWindow && Number.isFinite(focusWindow.visibleCount) && focusWindow.visibleCount > 0) {
      setVisibleCount(focusWindow.visibleCount);
      setEndIdx(focusWindow.endIdx != null ? focusWindow.endIdx : null);
    } else {
      setVisibleCount(defaultBars);
      setEndIdx(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ohlc, defaultBars, focusKey]);

  // Default indicator sub-pane to RVol@T on 30m intraday charts, Vol on D/W
  useEffect(() => {
    setVolSubTab((prev) => {
      if (isIntraday) return prev === "rsi" ? "rsi" : "rvol";
      if (pendingVcsRef.current && Date.now() - pendingVcsRef.current < 1000) {
        pendingVcsRef.current = 0;
        return "vcs";
      }
      return prev === "rvol" ? "vol" : prev;
    });
  }, [isIntraday]);

  // External sub-pane sync (e.g., VCS Scanner clicking a ticker switches to "vcs")
  useEffect(() => {
    const onSubTab = (e) => {
      const raw = typeof e?.detail === "string"
        ? e.detail
        : (e?.detail?.tab ?? e?.detail?.subTab ?? e?.detail?.subtab);
      const tab = typeof raw === "string" ? raw.toLowerCase() : "";
      if (tab === "vcs") {
        if (!isIntraday) {
          pendingVcsRef.current = 0;
          setVolSubTab("vcs");
        } else {
          pendingVcsRef.current = Date.now();
        }
      } else if (tab === "vol" || tab === "rsi" || tab === "dmi") {
        pendingVcsRef.current = 0;
        setVolSubTab(tab);
      } else if (tab === "rvol" && isIntraday) {
        pendingVcsRef.current = 0;
        setVolSubTab("rvol");
      }
    };
    window.addEventListener("tp-chart-subtab", onSubTab);
    return () => window.removeEventListener("tp-chart-subtab", onSubTab);
  }, [isIntraday]);

  // Pre-compute MAs and VCP scores on the full dataset (expensive, only when ohlc changes)
  const precomputed = useMemo(() => {
    if (!ohlc || !ohlc.length) return null;
    const calcEMA = (arr, n) => {
      const k = 2 / (n + 1), out = [];
      let prev = null;
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] == null) { out.push(null); continue; }
        if (prev == null) {
          if (i < n - 1) { out.push(null); continue; }
          let s = 0; for (let j = i - n + 1; j <= i; j++) s += arr[j];
          prev = s / n; out.push(prev);
        } else { prev = arr[i] * k + prev * (1 - k); out.push(prev); }
      }
      return out;
    };
    const calcSMA = (arr, n) => {
      const out = [];
      for (let i = 0; i < arr.length; i++) {
        if (i < n - 1) { out.push(null); continue; }
        let s = 0; for (let j = i - n + 1; j <= i; j++) s += arr[j];
        out.push(s / n);
      }
      return out;
    };
    const fullC = ohlc.map(b => b.close), fullH = ohlc.map(b => b.high), fullL = ohlc.map(b => b.low);
    const fullV = ohlc.map(b => b.volume || 0);

    // VCP scores for the full dataset (O(N) sliding window)
    const vcpScores = computeVcpSeries(ohlc);

    // 14-period Wilder RSI
    const rsiVals = new Array(ohlc.length).fill(null);
    if (ohlc.length > 14) {
      const rp = 14;
      let avgG = 0, avgL = 0;
      for (let i = 1; i <= rp; i++) {
        const d = fullC[i] - fullC[i - 1];
        if (d >= 0) avgG += d; else avgL -= d;
      }
      avgG /= rp; avgL /= rp;
      rsiVals[rp] = avgL === 0 ? 100 : avgG === 0 ? 0 : 100 - 100 / (1 + avgG / avgL);
      for (let i = rp + 1; i < ohlc.length; i++) {
        const d = fullC[i] - fullC[i - 1];
        avgG = (avgG * (rp - 1) + Math.max(d, 0)) / rp;
        avgL = (avgL * (rp - 1) + Math.max(-d, 0)) / rp;
        rsiVals[i] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
      }
    }

    // Dr. Charles Schaap Directional Movement (13, 8) + ADX + historical setup markers (XP / XT)
    const dmiSeries = ohlc.length >= 25 ? computeDmiAdx(ohlc, 13, 8) : null;
    const dmiSetups = dmiSeries && ohlc.length >= 30 ? detectDmiChartSetups(ohlc, dmiSeries) : [];
    // Detect daily spacing (~1–3.5 calendar days/bar) so Weekly/30m charts plot native DMI without resampling
    let adxAnalysis = null;
    if (ohlc.length >= 35 && ohlc[0]?.date && ohlc[ohlc.length - 1]?.date) {
      const sampleSpan = Math.min(20, ohlc.length - 1);
      const t0 = Date.parse(`${ohlc[ohlc.length - 1 - sampleSpan].date}T00:00:00Z`);
      const t1 = Date.parse(`${ohlc[ohlc.length - 1].date}T00:00:00Z`);
      const daysPerBar = Number.isFinite(t0) && Number.isFinite(t1) && sampleSpan > 0
        ? (t1 - t0) / (86400000 * sampleSpan)
        : 0;
      if (daysPerBar >= 0.8 && daysPerBar <= 3.5) {
        adxAnalysis = analyzeAdxcellenceBars(ohlc);
      }
    }

    // Volatility Contraction Score (VCS) — non-intraday charts only
    const vcsSeries = !isIntraday ? computeVcsSeries(ohlc) : null;
    const vcsLatest = !isIntraday ? analyzeVcsLatest(ohlc) : null;

    const ema10 = calcEMA(fullC, 10);
    const ema20 = calcEMA(fullC, 20);
    const momentumBursts = !isIntraday ? classifyMomentumBurstBars(ohlc, ema10, ema20, { linkedEma: true }) : null;

    return {
      ema10,
      ema20,
      ema21hi: calcEMA(fullH, 21),
      ema21close: calcEMA(fullC, 21),
      ema21lo: calcEMA(fullL, 21),
      sma20: calcSMA(fullC, 20),
      sma50: calcSMA(fullC, 50),
      ema200: calcEMA(fullC, 200),
      volMA: calcSMA(fullV, 50),
      volMA20: calcSMA(fullV, 20),
      vcpScores,
      rsiVals,
      dmiSeries,
      dmiSetups,
      adxAnalysis,
      vcsSeries,
      vcsLatest,
      momentumBursts,
      totalBars: ohlc.length,
    };
  }, [ohlc, isIntraday]);

  // Render the visible window
  const chartData = useMemo(() => {
    if (!precomputed || !ohlc || !ohlc.length) return null;
    const total = ohlc.length;
    const count = Math.min(visibleCount, total);
    const end = endIdx != null ? Math.min(endIdx, total) : total;
    const start = Math.max(0, end - count);
    const bars = ohlc.slice(start, end);
    if (bars.length === 0) return null;

    const W = containerW;
    const baseH = containerH || height || 515;
    const volH = Math.round(Math.max(88, Math.min(132, baseH * (showDmi ? 0.19 : 0.23))));
    const yAxisW = 56, pad = { l: 4, r: yAxisW, t: 16, b: 0 };
    const volGap = 8;
    const dmiH = showDmi && volSubTab !== "dmi" && precomputed.dmiSeries ? 88 : 0;
    const dmiGap = dmiH > 0 ? 8 : 0;
    // Price panel fills the available container height while reserving exact space
    // for the 1-line legend row + optional RVol@T / VCS readout strip + optional dedicated DMI pane.
    const hasRvolStrip = Boolean(isIntraday && volSubTab === "rvol" && rvolAtTime?.summary);
    const hasVcsStrip = Boolean(!isIntraday && volSubTab === "vcs" && precomputed.vcsSeries?.length);
    const footerReserve = 18 + (hasRvolStrip ? 22 : 0) + (hasVcsStrip ? 22 : 0);
    const priceH = Math.max(170, Math.min(900, baseH - volH - volGap - dmiH - dmiGap - pad.t - pad.b - footerReserve));
    const totalH = priceH + volGap + volH + dmiGap + dmiH + pad.t + pad.b;
    const chartRight = W - pad.r;
    // TradingView-style right-side breathing room (~6.5% of visible bars, 4–9 empty bar slots)
    const rightOffsetBars = Math.max(4, Math.min(9, Math.round(bars.length * 0.065)));
    const barStep = (chartRight - pad.l) / (bars.length + rightOffsetBars);
    // Proportional ~70% body / ~30% whitespace gap so candles never smear together when zoomed in
    const gap = barStep > 1.5
      ? Math.max(0.6, Math.min(barStep * 0.30, barStep - 0.9))
      : Math.max(0.25, barStep - 0.8);
    const bw = Math.max(0.8, barStep - gap);
    const rawMax = Math.max(...bars.map(b => b.high));
    const rawMin = Math.min(...bars.map(b => b.low));
    let pMax = rawMax;
    let pMin = rawMin;

    // Geometric pattern pivot (Daily charts, primary pivot within [-12%, +8%] of latest close)
    // falls back to Guirao resistance pivot when no active pattern pivot applies (never both).
    const latestClose = bars[bars.length - 1]?.close ?? null;
    const rawPrimaryPattern = !isIntraday ? (patternResult?.primary || null) : null;
    const rawPatternPivot = rawPrimaryPattern?.pivotPx ?? null;
    const patternDistPct = (
      typeof rawPatternPivot === "number" &&
      Number.isFinite(rawPatternPivot) &&
      rawPatternPivot > 0 &&
      typeof latestClose === "number" &&
      Number.isFinite(latestClose) &&
      latestClose > 0
    ) ? ((latestClose - rawPatternPivot) / rawPatternPivot) * 100 : null;
    const patternPivot = (
      rawPrimaryPattern &&
      patternDistPct != null &&
      patternDistPct >= -12 &&
      patternDistPct <= 8
    ) ? {
      price: rawPatternPivot,
      shortLabel: rawPrimaryPattern.shortLabel || rawPrimaryPattern.type,
      type: rawPrimaryPattern.type,
      stopPx: rawPrimaryPattern.stopPx ?? null,
      distPct: patternDistPct,
      volDryUp: Boolean(rawPrimaryPattern.volDryUp),
      contractions: rawPrimaryPattern.contractions || [],
    } : null;

    const rawGuiraoPivot = stock?.guirao_resistance ?? guiraoResistance ?? null;
    const guiraoPivot = (
      !isIntraday &&
      patternPivot == null &&
      typeof rawGuiraoPivot === "number" &&
      Number.isFinite(rawGuiraoPivot) &&
      rawGuiraoPivot > 0 &&
      typeof latestClose === "number" &&
      Number.isFinite(latestClose) &&
      latestClose > 0 &&
      Math.abs((rawGuiraoPivot - latestClose) / latestClose) <= 0.15
    ) ? rawGuiraoPivot : null;

    const activePivotPx = patternPivot ? patternPivot.price : guiraoPivot;
    if (activePivotPx != null) {
      if (activePivotPx > pMax && activePivotPx <= rawMax * 1.15) pMax = activePivotPx * 1.015;
      if (activePivotPx < pMin && activePivotPx >= rawMin * 0.85) pMin = Math.max(0.01, activePivotPx * 0.985);
    }

    // In 30m intraday mode, include pivot / OR / CPR levels in y-axis scale
    // ONLY when reasonably close to visible candle highs/lows (within 12%) so
    // a distant R2/S2 or stale level never squashes the candles.
    if (isIntraday) {
      const candidates = [];
      const pv = pivot30?.pivot;
      if (pv && (pv.state === "TRIGGERED" || pv.state === "ARMED" || pv.state === "PULLBACK")) {
        if (pv.entry != null) candidates.push(pv.entry);
        if (pv.stop != null) candidates.push(pv.stop);
        if (pv.target2R != null) candidates.push(pv.target2R);
      }
      if (pivot30?.openingRange) {
        if (pivot30.openingRange.orh != null) candidates.push(pivot30.openingRange.orh);
        if (pivot30.openingRange.orl != null) candidates.push(pivot30.openingRange.orl);
      }
      if (showCpr && pivot30?.floorPivots) {
        const fp = pivot30.floorPivots;
        if (fp.p != null) candidates.push(fp.p);
        if (fp.bc != null) candidates.push(fp.bc);
        if (fp.tc != null) candidates.push(fp.tc);
        if (fp.r1 != null) candidates.push(fp.r1);
        if (fp.s1 != null) candidates.push(fp.s1);
      }
      for (const v of candidates) {
        if (Number.isFinite(v) && v > 0 && v <= rawMax * 1.12 && v >= rawMin * 0.88) {
          if (v > pMax) pMax = v;
          if (v < pMin) pMin = v;
        }
      }
      const padY = (pMax - pMin || rawMax * 0.01) * 0.04;
      pMax += padY;
      pMin = Math.max(0.01, pMin - padY);
    } else if (Array.isArray(tradeMarkers) && tradeMarkers.length > 0) {
      // Reserve crisp vertical breathing room for top campaign brackets and above/below B/+/T/S badges
      const padTop = (pMax - pMin || rawMax * 0.02) * 0.11;
      const padBot = (pMax - pMin || rawMax * 0.02) * 0.09;
      pMax += padTop;
      pMin = Math.max(0.01, pMin - padBot);
    } else if (pMin > 0 && pMax > pMin) {
      // TradingView-style 8% top/bottom vertical scale margins so highs/lows never touch frame edges
      if (logScale) {
        const ratio = Math.max(1.01, pMax / pMin);
        const factor = Math.pow(ratio, 0.08);
        pMax *= factor;
        pMin = Math.max(0.01, pMin / factor);
      } else {
        const padY = (pMax - pMin) * 0.08;
        pMax += padY;
        pMin = Math.max(0.01, pMin - padY);
      }
    }

    const pRange = pMax - pMin || 1;
    const effectiveLog = Boolean(!isIntraday && logScale && pMin > 0 && pMax > pMin);
    const logMin = effectiveLog ? Math.log(pMin) : 0;
    const logMax = effectiveLog ? Math.log(pMax) : 0;
    const logRange = effectiveLog ? (logMax - logMin || 1e-6) : 1;
    const vMax = Math.max(...bars.map(b => b.volume)) || 1;
    const py = effectiveLog
      ? (v) => pad.t + (1 - (Math.log(Math.max(v, 1e-6)) - logMin) / logRange) * priceH
      : (v) => pad.t + (1 - (v - pMin) / pRange) * priceH;
    const volTop = pad.t + priceH + volGap;

    // Sell-discipline violation marker (held names only, daily/weekly only): the most recent bar
    // where price closed below a key MA while still above the 200-day — a leader
    // cracking support. Drawn as a 🔻 above that candle if it's in view.
    let violMarker = null;
    if (!isIntraday && owned && total > 50) {
      const s50 = precomputed.sma50, s20 = precomputed.sma20, e200 = precomputed.ema200;
      const N = total - 1, lastC = ohlc[N].close;
      const above200 = e200[N] != null && lastC > e200[N];
      if (above200) {
        let maArr = null, label = null;
        if (s50[N] != null && lastC < s50[N]) { maArr = s50; label = "50-day"; }
        else if (s20[N] != null && lastC < s20[N]) { maArr = s20; label = "20-day"; }
        if (maArr) {
          let crossFull = -1;
          for (let i = N; i > 0; i--) {
            if (maArr[i] != null && maArr[i - 1] != null && ohlc[i].close < maArr[i] && ohlc[i - 1].close >= maArr[i - 1]) { crossFull = i; break; }
          }
          if (crossFull < 0) crossFull = N;
          const visIdx = crossFull - start;
          if (visIdx >= 0 && visIdx < bars.length) {
            violMarker = { x: pad.l + visIdx * (bw + gap) + bw / 2, y: py(ohlc[crossFull].high) - 6, label };
          }
        }
      }
    }

    // Slice MAs to visible window
    const sliceMA = (ma) => ma.slice(start, end);
    const ema10Src = isIntraday && Array.isArray(pivot30?.ema10) && pivot30.ema10.length === total ? pivot30.ema10 : precomputed.ema10;
    const ema20Src = isIntraday && Array.isArray(pivot30?.ema20) && pivot30.ema20.length === total ? pivot30.ema20 : precomputed.ema20;
    const ema10 = sliceMA(ema10Src);
    const ema20 = sliceMA(ema20Src);
    const ema21hi = sliceMA(precomputed.ema21hi);
    const ema21close = sliceMA(precomputed.ema21close);
    const ema21lo = sliceMA(precomputed.ema21lo);
    const sma50 = sliceMA(precomputed.sma50);
    const ema200 = sliceMA(precomputed.ema200);
    const volMA = sliceMA(precomputed.volMA);
    const volMA20 = sliceMA(precomputed.volMA20);
    const vcpScores = precomputed.vcpScores.slice(start, end);

    const maPoints = (vals) => {
      const pts = [];
      vals.forEach((v, i) => { if (v != null) pts.push(`${pad.l + i * (bw + gap) + bw / 2},${py(v)}`); });
      return pts.length >= 2 ? pts.join(" ") : null;
    };
    const volMaPoints = () => {
      const src = isIntraday ? volMA20 : volMA;
      const pts = [];
      src.forEach((v, i) => { if (v != null) pts.push(`${pad.l + i * (bw + gap) + bw / 2},${volTop + (1 - v / vMax) * volH}`); });
      return pts.length >= 2 ? pts.join(" ") : null;
    };

    const candleElements = [];
    const volElements = [];
    const chLight = CH_ARIA.bg === "#f8f9fc";
    const pvActive = isIntraday ? pivot30?.pivot : null;
    const entryGlobalIdx =
      pvActive?.state === "TRIGGERED" && pvActive.triggerBarIdx != null
        ? pvActive.triggerBarIdx
        : pvActive?.state === "ARMED" && pvActive.pivotBarIdx != null
          ? pvActive.pivotBarIdx
          : null;
    const pivotGlobalIdx = pvActive?.pivotBarIdx ?? null;
    const entryHiColor = pvActive?.state === "TRIGGERED" ? "#22c55e" : "#f59e0b";
    const tvUpColor = chLight ? "#089981" : "#26a69a";
    const tvDownColor = "#f23645";
    const useBurst = !isIntraday && candleStyle === "burst";
    const useHollow = candleStyle === "hollow" || (isIntraday && candleStyle === "burst");
    bars.forEach((b, i) => {
      const gi = start + i;
      const x = pad.l + i * (bw + gap);
      const isUp = b.close >= b.open;
      const prevCloseBar = gi > 0 ? ohlc[gi - 1].close : b.open;
      const isNetUp = b.close >= prevCloseBar;
      const burstType = useBurst ? (precomputed.momentumBursts?.[gi] || null) : null;
      const isEntryBar = isIntraday && entryGlobalIdx != null && gi === entryGlobalIdx;
      const isSetupPivotBar =
        isIntraday &&
        pvActive?.state === "TRIGGERED" &&
        pivotGlobalIdx != null &&
        gi === pivotGlobalIdx &&
        !isEntryBar;
      const bodyTop = py(Math.max(b.open, b.close));
      const bodyBot = py(Math.min(b.open, b.close));
      const bodyH = Math.max(isEntryBar ? 2 : 1.1, bodyBot - bodyTop);
      const hiY = py(b.high);
      const loY = py(b.low);
      const wickX = Math.round(x + bw / 2) + 0.5;

      let bodyFill;
      let bodyStroke;
      let bodyStrokeW;
      let wickColor;
      let bodyOpacity = 1;
      if (useBurst) {
        const mb = getMomentumBurstBarColors({ burstType, isUp, isLight: chLight });
        wickColor = mb.wick;
        if (mb.solidBurst) {
          bodyFill = mb.fill;
          bodyStroke = mb.stroke;
          bodyStrokeW = Math.min(1.1, Math.max(0.75, bw * 0.18));
        } else if (bw >= 2.2) {
          bodyFill = mb.fill;
          bodyStroke = mb.stroke;
          bodyStrokeW = Math.min(1.15, Math.max(0.85, bw * 0.20));
        } else {
          bodyFill = mb.stroke;
          bodyStroke = "none";
          bodyStrokeW = 0;
          bodyOpacity = 0.65;
        }
      } else {
        const candleColor = useHollow ? (isNetUp ? tvUpColor : tvDownColor) : (isUp ? tvUpColor : tvDownColor);
        const isHollowBody = useHollow && isUp && bw >= 2.4;
        wickColor = candleColor;
        bodyFill = isHollowBody ? CH_ARIA.bg : candleColor;
        bodyStroke = isHollowBody ? candleColor : "none";
        bodyStrokeW = isHollowBody ? Math.min(1.25, Math.max(0.95, bw * 0.22)) : 0;
      }

      const wickStroke = isEntryBar ? entryHiColor : wickColor;
      const wickW = isEntryBar ? 1.5 : bw >= 5 ? 1.1 : 1.0;
      const finalStroke = isEntryBar ? entryHiColor : isSetupPivotBar ? "#f59e0b" : bodyStroke;
      const finalStrokeW = isEntryBar ? 1.6 : isSetupPivotBar ? 1.15 : bodyStrokeW;
      // Split upper & lower wicks so they stay razor-sharp and never bisect hollow/translucent candle interiors
      if (bodyTop - hiY > 0.3) {
        candleElements.push(
          <line key={`wu${i}`} x1={wickX} y1={hiY} x2={wickX} y2={bodyTop}
            stroke={wickStroke} strokeWidth={wickW} opacity={isEntryBar ? 1 : (useBurst && !burstType ? 0.78 : 0.94)} />
        );
      }
      if (loY - bodyBot > 0.3) {
        candleElements.push(
          <line key={`wl${i}`} x1={wickX} y1={bodyBot} x2={wickX} y2={loY}
            stroke={wickStroke} strokeWidth={wickW} opacity={isEntryBar ? 1 : (useBurst && !burstType ? 0.78 : 0.94)} />
        );
      }
      candleElements.push(
        <rect key={`b${i}`} x={x} y={bodyTop} width={bw} height={bodyH}
          fill={bodyFill}
          fillOpacity={bodyOpacity}
          rx={0.4}
          stroke={finalStroke}
          strokeWidth={finalStrokeW}
          filter={isEntryBar ? "url(#tpGlow)" : undefined} />
      );
      const vol = b.volume || 0;
      const vh = Math.max(0.5, (vol / vMax) * volH);
      const vy = volTop + volH - vh;
      if (isIntraday) {
        const vColor = isUp ? "#26a69acc" : (chLight ? "#94a3b8cc" : "#f2364599");
        volElements.push(
          <rect key={`v${i}`} x={x} y={vy} width={bw} height={vh}
            fill={isEntryBar ? entryHiColor : vColor}
            stroke={isEntryBar ? entryHiColor : undefined}
            strokeWidth={isEntryBar ? 1.1 : 0}
            opacity={isEntryBar ? 0.96 : 0.80} rx={0.3} />
        );
      } else {
        let vColor;
        if (!isUp) {
          vColor = chLight ? "#94a3b8cc" : "#6b7280cc";
        } else {
          const downVols = [];
          for (let j = gi - 1; j >= 0 && downVols.length < 10; j--) {
            if (ohlc[j].close < ohlc[j].open) downVols.push(ohlc[j].volume || 0);
          }
          if (downVols.length >= 10 && vol > Math.max(...downVols.slice(0, 10))) {
            vColor = "#2563eb";
          } else if (downVols.length >= 5 && vol > Math.max(...downVols.slice(0, 5))) {
            vColor = "#0d9488";
          } else {
            vColor = chLight ? "#64748bcc" : "#ffffffcc";
          }
        }
        volElements.push(
          <rect key={`v${i}`} x={x} y={vy} width={bw} height={vh} fill={vColor} opacity={0.82} rx={0.3} />
        );
        const prevClose = gi > 0 ? ohlc[gi - 1].close : b.open;
        const prevVol = gi > 0 ? (ohlc[gi - 1].volume || 0) : 0;
        const chg = prevClose > 0 ? (b.close - prevClose) / prevClose * 100 : 0;
        if (chg >= 4 && vol > prevVol && vol > 100000) {
          const slope = bw * 0.4;
          for (let dy = 3; dy < vh - 1; dy += 5) {
            const y1 = vy + dy, y2 = y1 - slope;
            if (y2 >= vy) volElements.push(<line key={`bo${i}_${dy}`} x1={x} y1={y1} x2={x + bw} y2={y2} stroke={chLight ? "#a16207" : "#fbbf24"} strokeWidth={0.8} opacity={0.85} />);
          }
        } else if (chg <= -4 && vol > prevVol && vol > 100000) {
          const slope = bw * 0.4;
          for (let dy = 3; dy < vh - 1; dy += 5) {
            const y1 = vy + dy, y2 = y1 + slope;
            if (y2 <= vy + vh) volElements.push(<line key={`bd${i}_${dy}`} x1={x} y1={y1} x2={x + bw} y2={y2} stroke={chLight ? "#b91c1ccc" : "#f8717180"} strokeWidth={0.8} />);
          }
        }
        const vAvg20 = volMA20[i] || 0;
        if (vAvg20 > 0 && vol < vAvg20 * 0.5 && vol > 0) {
          volElements.push(<circle key={`du${i}`} cx={x + bw / 2} cy={vy - 3} r={1.5} fill={chLight ? "#0f766e" : "#2dd4bf"} opacity={0.9} />);
        }
        const vScore = vcpScores[i];
        if (vScore != null && vScore <= 10) {
          volElements.push(<text key={`t${i}`} x={x + bw / 2} y={vy + vh - 1} textAnchor="middle" fontSize={Math.min(bw + 1, 7)} fontWeight={900} fontFamily="monospace" fill={chLight ? "#92400e" : "#fbbf24"} opacity={0.95}>T</text>);
        }
      }
    });

    const erMarkers = [];
    if (!isIntraday && quarters && quarters.length) {
      const barDateIdx = {};
      bars.forEach((b, i) => { barDateIdx[b.date] = i; });
      for (const q of quarters) {
        if (!q.report_date) continue;
        let bestIdx = barDateIdx[q.report_date] ?? -1;
        if (bestIdx < 0) {
          const d = new Date(q.report_date + "T00:00:00");
          for (let j = 1; j <= 5; j++) {
            d.setDate(d.getDate() + 1);
            const ds = d.toISOString().slice(0, 10);
            if (barDateIdx[ds] != null) { bestIdx = barDateIdx[ds]; break; }
          }
        }
        if (bestIdx < 0) continue;
        const x = pad.l + bestIdx * (bw + gap) + bw / 2;
        const ePct = q.eps_yoy != null ? `${q.eps_yoy > 0 ? "+" : ""}${q.eps_yoy.toFixed(0)}%` : "—";
        const sPct = q.sales_yoy != null ? `${q.sales_yoy > 0 ? "+" : ""}${q.sales_yoy.toFixed(0)}%` : "—";
        const dotColor = bars[bestIdx].close >= bars[bestIdx].open ? "#4ade80" : "#f87171";
        erMarkers.push(
          <line key={`erl${q.report_date}`} x1={x} y1={pad.t} x2={x} y2={pad.t + priceH} stroke={dotColor} strokeWidth={0.5} strokeDasharray="2,3" opacity={0.5} />,
          <text key={`ert${q.report_date}`} x={x} y={pad.t + priceH - 10} textAnchor="middle" fontSize={7} fontWeight={700} fill={dotColor} opacity={0.9} fontFamily="ui-monospace,monospace">{q.label || ""}</text>,
          <text key={`ers${q.report_date}`} x={x} y={pad.t + priceH - 2} textAnchor="middle" fontSize={6.5} fontWeight={600} opacity={0.9} fontFamily="ui-monospace,monospace">
            <tspan fill={q.eps_yoy == null ? "#c0c0d8" : q.eps_yoy >= 0 ? (chLight ? "#059669" : "#34d399") : (chLight ? "#dc2626" : "#f87171")}>{ePct}</tspan>
            <tspan fill="#8a8a9a"> | </tspan>
            <tspan fill={q.sales_yoy == null ? "#c0c0d8" : q.sales_yoy >= 0 ? (chLight ? "#059669" : "#34d399") : (chLight ? "#dc2626" : "#f87171")}>{sPct}</tspan>
          </text>
        );
      }
    }

    // Y-axis price ticks — pick ~5-8 clean round values (log-spaced when log scale spans >35%)
    const niceStep = (range) => {
      const rough = range / 6;
      const mag = Math.pow(10, Math.floor(Math.log10(rough)));
      const residual = rough / mag;
      const nice = residual <= 1.5 ? 1 : residual <= 3 ? 2 : residual <= 7 ? 5 : 10;
      return nice * mag;
    };
    const yAxisElements = [];
    const fmtPrice = (v) => v >= 1000 ? v.toFixed(0) : v >= 100 ? v.toFixed(1) : v.toFixed(2);
    const tickVals = [];
    if (effectiveLog && pMax / pMin > 1.35) {
      const minTickGapPx = Math.max(32, priceH / 8);
      const decades = Math.log10(pMax / pMin);
      const mults = decades > 1.5
        ? [1, 2, 3, 5, 7]
        : decades > 0.7
          ? [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8]
          : [1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.8, 2, 2.2, 2.5, 2.8, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5];
      const minExp = Math.floor(Math.log10(pMin));
      const maxExp = Math.ceil(Math.log10(pMax));
      const candidates = [];
      for (let e = minExp; e <= maxExp; e++) {
        const base = Math.pow(10, e);
        for (const m of mults) {
          const val = Number((m * base).toPrecision(6));
          if (val >= pMin && val <= pMax) candidates.push(val);
        }
      }
      let lastY = Infinity;
      for (const v of candidates) {
        const y = py(v);
        if (y < pad.t + 10 || y > pad.t + priceH - 4) continue;
        if (lastY - y < minTickGapPx) continue;
        tickVals.push(v);
        lastY = y;
      }
    } else {
      const step = niceStep(pRange);
      const tickStart = Math.ceil(pMin / step) * step;
      let lastY = Infinity;
      for (let v = tickStart; v <= pMax; v += step) {
        const y = py(v);
        if (y < pad.t + 10 || y > pad.t + priceH - 4) continue;
        if (lastY - y < 24) continue;
        tickVals.push(v);
        lastY = y;
      }
    }
    for (const v of tickVals) {
      const y = py(v);
      yAxisElements.push(
        <line key={`yg${v}`} x1={pad.l} y1={y} x2={chartRight} y2={y} stroke={CH_ARIA.border} strokeWidth={0.5} />,
        <text key={`yl${v}`} x={chartRight + 4} y={y + 3} fontSize={8} fill={CH_ARIA.textMuted} fontFamily="ui-monospace,monospace">${fmtPrice(v)}</text>
      );
    }

    // X-axis labels at the top: ET session dividers for 30m intraday, month labels for D/W
    const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    const xAxisElements = [];
    if (isIntraday) {
      let prevSession = null;
      let lastLabelX = -Infinity;
      bars.forEach((b, i) => {
        const et = b.time != null ? formatEtTime(b.time) : null;
        if (!et || !et.date) return;
        const x = pad.l + i * (bw + gap) + bw / 2;
        if (et.date !== prevSession) {
          const isFirstVisible = prevSession === null;
          prevSession = et.date;
          if (!isFirstVisible) {
            const divX = x - (bw + gap) / 2;
            xAxisElements.push(
              <line key={`sdiv_${et.date}_${i}`} x1={divX} y1={pad.t} x2={divX} y2={pad.t + priceH}
                stroke={CH_ARIA.borderLight || CH_ARIA.border} strokeWidth={0.8} strokeDasharray="3,3" opacity={0.75} />
            );
          }
          if (x < chartRight - 24 && x - lastLabelX >= 36) {
            lastLabelX = x;
            xAxisElements.push(
              <text key={`slbl_${et.date}_${i}`} x={Math.max(pad.l + 2, x)} y={pad.t - 4} fontSize={8} fontWeight={600}
                fill={CH_ARIA.textDim || "#8a8a9a"} fontFamily="ui-monospace,monospace" textAnchor="start">
                {fmtEtShortDate(et.date)}
              </text>
            );
          }
        } else if (et.hhmm === "10:00" || et.hhmm === "13:00") {
          if (x > pad.l + 18 && x < chartRight - 28 && x - lastLabelX >= 52) {
            lastLabelX = x;
            xAxisElements.push(
              <text key={`tlbl_${et.date}_${et.hhmm}_${i}`} x={x} y={pad.t - 4} fontSize={7.5}
                fill={CH_ARIA.textMuted || "#6a6a7a"} fontFamily="ui-monospace,monospace" textAnchor="start" opacity={0.8}>
                {et.hhmm}
              </text>
            );
          }
        }
      });
    } else {
      let prevMonth = null;
      bars.forEach((b, i) => {
        if (!b.date) return;
        const d = new Date(b.date + "T00:00:00");
        const m = d.getMonth();
        const y = d.getFullYear();
        const key = `${y}-${m}`;
        if (key !== prevMonth) {
          prevMonth = key;
          const x = pad.l + i * (bw + gap) + bw / 2;
          if (x > pad.l + 10 && x < chartRight - 20) {
            const label = m === 0 ? `${MONTHS[m]} '${String(y).slice(2)}` : MONTHS[m];
            xAxisElements.push(
              <line key={`xg${key}`} x1={x} y1={pad.t} x2={x} y2={pad.t + priceH} stroke={CH_ARIA.border} strokeWidth={0.5} strokeDasharray="2,4" />,
              <text key={`xl${key}`} x={x} y={pad.t - 4} fontSize={8} fill="#6a6a7a" fontFamily="ui-monospace,monospace" textAnchor="start">{label}</text>
            );
          }
        }
      });
    }

    // ── 30m Intraday Overlays: CPR (behind candles), Entry Bar Band, Opening Range, Pivot marker & lines ──
    const cprElements = [];
    const pivotBgElements = [];
    const orElements = [];
    const pivotElements = [];
    if (isIntraday && pivot30) {
      // 1) Floor Pivot / CPR (only when toggled on)
      if (showCpr && pivot30.floorPivots) {
        const fp = pivot30.floorPivots;
        if (fp.bc != null && fp.tc != null) {
          const hiBand = Math.max(fp.bc, fp.tc);
          const loBand = Math.min(fp.bc, fp.tc);
          if (hiBand >= pMin && loBand <= pMax) {
            const yTop = Math.max(pad.t, py(hiBand));
            const yBot = Math.min(pad.t + priceH, py(loBand));
            const hBand = Math.max(1.5, yBot - yTop);
            cprElements.push(
              <rect key="cpr_band" x={pad.l} y={yTop} width={chartRight - pad.l} height={hBand}
                fill="#818cf8" opacity={chLight ? 0.14 : 0.13} />
            );
            if (fp.tc >= pMin && fp.tc <= pMax) {
              cprElements.push(<line key="cpr_tc" x1={pad.l} y1={py(fp.tc)} x2={chartRight} y2={py(fp.tc)} stroke="#818cf8" strokeWidth={0.6} strokeDasharray="2,3" opacity={0.45} />);
            }
            if (fp.bc >= pMin && fp.bc <= pMax) {
              cprElements.push(<line key="cpr_bc" x1={pad.l} y1={py(fp.bc)} x2={chartRight} y2={py(fp.bc)} stroke="#818cf8" strokeWidth={0.6} strokeDasharray="2,3" opacity={0.45} />);
            }
          }
        }
        const fpLines = [
          { key: "r1", val: fp.r1, label: "R1", color: "#34d399" },
          { key: "p",  val: fp.p,  label: "P",  color: "#a78bfa" },
          { key: "s1", val: fp.s1, label: "S1", color: "#fb7185" },
        ];
        fpLines.forEach(({ key, val, label, color }) => {
          if (val == null || val < pMin || val > pMax) return;
          const ly = py(val);
          cprElements.push(
            <g key={`fp_${key}`}>
              <line x1={pad.l} y1={ly} x2={chartRight} y2={ly} stroke={color} strokeWidth={0.85} strokeDasharray="2,3" opacity={0.68} />
              <text x={pad.l + 4} y={Math.max(pad.t + 8, ly - 2)} fontSize={7} fontWeight={700}
                fontFamily="ui-monospace,monospace" fill={color} opacity={0.9}>
                {label} ${fmtPrice(val)}
              </text>
            </g>
          );
        });
      }

      // 2) Opening Range (ORH / ORL)
      if (pivot30.openingRange) {
        const orng = pivot30.openingRange;
        const visOrIdx = orng.barIdx != null ? orng.barIdx - start : 0;
        if (visOrIdx < bars.length) {
          const x0 = visOrIdx > 0 ? pad.l + visOrIdx * (bw + gap) : pad.l;
          const anchorEnd = chartRight - x0 < 62;
          const lblX = anchorEnd ? chartRight - 3 : x0 + 3;
          const anchor = anchorEnd ? "end" : "start";
          [
            { key: "orh", val: orng.orh, tag: "ORH", above: true },
            { key: "orl", val: orng.orl, tag: "ORL", above: false },
          ].forEach(({ key, val, tag, above }) => {
            if (val == null || val < pMin || val > pMax) return;
            const ly = py(val);
            const txtY = above ? Math.max(pad.t + 8, ly - 3) : Math.min(pad.t + priceH - 2, ly + 8);
            orElements.push(
              <g key={`or_${key}`}>
                <line x1={x0} y1={ly} x2={chartRight} y2={ly} stroke="#22d3ee" strokeWidth={0.95} strokeDasharray="4,3" opacity={0.7} />
                <text x={lblX} y={txtY} textAnchor={anchor} fontSize={7.5} fontWeight={700}
                  fontFamily="ui-monospace,monospace" fill="#22d3ee" opacity={0.9}>
                  {tag} ${fmtPrice(val)}
                </text>
              </g>
            );
          });
        }
      }

      // 3) Entry bar highlight + Pivot candle marker + Entry / Stop / +2R lines with right-edge tags
      const pv = pivot30.pivot;
      if (pv) {
        // Highlight the Entry bar (trigger bar when TRIGGERED; reversal pivot bar when ARMED)
        if (entryGlobalIdx != null) {
          const visEntryIdx = entryGlobalIdx - start;
          if (visEntryIdx >= 0 && visEntryIdx < bars.length) {
            const eb = bars[visEntryIdx];
            const bx0 = pad.l + visEntryIdx * (bw + gap) - Math.max(1.5, gap / 2);
            const bandW = bw + Math.max(3, gap);
            const cx = pad.l + visEntryIdx * (bw + gap) + bw / 2;
            const isTrig = pv.state === "TRIGGERED";
            const hiColor = isTrig ? "#22c55e" : "#f59e0b";
            const badgeText = isTrig ? "ENTRY" : "PIVOT";
            const badgeW = badgeText.length * 4.8 + 8;
            const barTopY = py(eb.high);
            const barBotY = py(eb.low);
            const placeAbove = barTopY - pad.t >= 24;
            const badgeX = Math.max(pad.l + 1, Math.min(chartRight - badgeW - 2, cx - badgeW / 2));
            const badgeY = placeAbove
              ? Math.max(pad.t + 2, barTopY - 21)
              : Math.min(pad.t + priceH - 15, barBotY + 9);
            const arrowPts = placeAbove
              ? `${cx},${barTopY - 3} ${cx - 4},${barTopY - 8.5} ${cx + 4},${barTopY - 8.5}`
              : `${cx},${barBotY + 3} ${cx - 4},${barBotY + 8.5} ${cx + 4},${barBotY + 8.5}`;
            const tipTitle = `${isTrig ? "30m Entry bar" : "30m Pivot setup bar"} (${fmtEtBarLabel(eb)})${pv.entry != null ? ` · Entry $${fmtPrice(pv.entry)}` : ""}${pv.stop != null ? ` · Stop $${fmtPrice(pv.stop)}` : ""}${pv.target2R != null ? ` · +2R $${fmtPrice(pv.target2R)}` : ""}`;

            // Vertical translucent highlight column behind candle & volume bar
            pivotBgElements.push(
              <g key="pv_entry_band">
                <rect x={bx0} y={pad.t} width={bandW} height={volTop + volH - pad.t}
                  fill={hiColor} fillOpacity={chLight ? 0.14 : 0.16} rx={2} />
                <line x1={bx0} y1={pad.t} x2={bx0} y2={volTop + volH}
                  stroke={hiColor} strokeWidth={0.75} strokeDasharray="2,2" opacity={0.55} />
                <line x1={bx0 + bandW} y1={pad.t} x2={bx0 + bandW} y2={volTop + volH}
                  stroke={hiColor} strokeWidth={0.75} strokeDasharray="2,2" opacity={0.55} />
              </g>
            );

            // Foreground ENTRY / PIVOT badge + pointer arrow + trigger price dot
            pivotElements.push(
              <g key="pv_entry_callout">
                <title>{tipTitle}</title>
                <polygon points={arrowPts} fill={hiColor} stroke={CH_ARIA.bg} strokeWidth={0.7} />
                <rect x={badgeX} y={badgeY} width={badgeW} height={12.5} rx={3}
                  fill={hiColor} stroke={CH_ARIA.bg} strokeWidth={0.8} />
                <text x={badgeX + badgeW / 2} y={badgeY + 9} textAnchor="middle"
                  fontSize={7.2} fontWeight={800} fontFamily="ui-monospace,monospace" fill="#06120c">
                  {badgeText}
                </text>
                {pv.entry != null && pv.entry >= pMin && pv.entry <= pMax && (
                  <circle cx={cx} cy={py(pv.entry)} r={3.2}
                    fill={hiColor} stroke={CH_ARIA.bg} strokeWidth={1.1} filter="url(#tpGlow)" />
                )}
              </g>
            );
          }
        }

        // Secondary compact triangle on the setup pivot candle (when TRIGGERED on a later bar, or STOPPED)
        if (pv.pivotBarIdx != null && pv.pivotBarIdx !== entryGlobalIdx) {
          const visIdx = pv.pivotBarIdx - start;
          if (visIdx >= 0 && visIdx < bars.length) {
            const cx = pad.l + visIdx * (bw + gap) + bw / 2;
            const tipY = Math.min(pad.t + priceH - 9, py(bars[visIdx].low) + 4);
            const triColor = pv.state === "STOPPED" ? "#f87171" : "#f59e0b";
            pivotElements.push(
              <polygon key="pv_tri"
                points={`${cx},${tipY} ${cx - 4},${tipY + 7} ${cx + 4},${tipY + 7}`}
                fill={triColor} stroke={CH_ARIA.bg} strokeWidth={0.8}>
                <title>{`30m Pivot candle (${fmtEtBarLabel(bars[visIdx])})${pv.entry != null ? ` · Trigger $${fmtPrice(pv.entry)}` : ""}${pv.stop != null ? ` · Stop $${fmtPrice(pv.stop)}` : ""}`}</title>
              </polygon>
            );
          }
        }

        if (pv.state === "TRIGGERED" || pv.state === "ARMED" || pv.state === "PULLBACK") {
          const anchorIdx = pv.pivotBarIdx != null ? pv.pivotBarIdx - start : (entryGlobalIdx != null ? entryGlobalIdx - start : 0);
          const lineStartX = anchorIdx > 0 && anchorIdx < bars.length
            ? pad.l + anchorIdx * (bw + gap)
            : pad.l;
          const rawLines = [];
          if (pv.entry != null && pv.entry >= pMin && pv.entry <= pMax) {
            rawLines.push({
              key: "ent",
              price: pv.entry,
              y: py(pv.entry),
              tag: `$${fmtPrice(pv.entry)}`,
              tip: `Entry $${fmtPrice(pv.entry)}`,
              color: pv.state === "TRIGGERED" ? "#22c55e" : "#f59e0b",
              dash: "5,3",
              width: 1.3,
            });
          }
          if (pv.stop != null && pv.stop >= pMin && pv.stop <= pMax) {
            rawLines.push({
              key: "stp",
              price: pv.stop,
              y: py(pv.stop),
              tag: `$${fmtPrice(pv.stop)}`,
              tip: `Stop $${fmtPrice(pv.stop)}`,
              color: "#f87171",
              dash: "5,3",
              width: 1.2,
            });
          }
          if (pv.target2R != null && pv.target2R >= pMin && pv.target2R <= pMax) {
            rawLines.push({
              key: "t2r",
              price: pv.target2R,
              y: py(pv.target2R),
              tag: `2R $${fmtPrice(pv.target2R)}`,
              tip: `+2R Target $${fmtPrice(pv.target2R)}`,
              color: "#34d399",
              dash: "2,3",
              width: 1.1,
            });
          }
          // Avoid overlapping right-edge tag pills while keeping lines at exact prices
          rawLines.sort((a, b) => a.y - b.y);
          let lastTagY = -Infinity;
          rawLines.forEach((ln) => {
            const minY = pad.t + 7;
            const maxY = pad.t + priceH - 7;
            let ty = Math.max(minY, Math.min(maxY, ln.y));
            if (ty - lastTagY < 14) ty = Math.min(maxY, lastTagY + 14);
            lastTagY = ty;
            const tagW = ln.tag.length * 4.9 + 8;
            pivotElements.push(
              <g key={`pv_${ln.key}`}>
                <title>{ln.tip}</title>
                <line x1={lineStartX} y1={ln.y} x2={chartRight} y2={ln.y}
                  stroke={ln.color} strokeWidth={ln.width} strokeDasharray={ln.dash} opacity={0.9} />
                <rect x={chartRight - tagW - 2} y={ty - 6.5} width={tagW} height={13} rx={2.5}
                  fill={CH_ARIA.bg} fillOpacity={0.94} stroke={ln.color} strokeWidth={0.85} />
                <text x={chartRight - tagW / 2 - 2} y={ty + 2.7} textAnchor="middle"
                  fontSize={7.5} fontWeight={800} fontFamily="ui-monospace,monospace" fill={ln.color}>
                  {ln.tag}
                </text>
              </g>
            );
          });
        }
      }
    }

    // Crisp dashed pivot line (geometric pattern pivot takes precedence over Guirao resistance; never both)
    let guiraoPivotEl = null;
    if (patternPivot != null && patternPivot.price >= pMin && patternPivot.price <= pMax) {
      const ly = py(patternPivot.price);
      const pvColor =
        patternPivot.shortLabel === "VCP"
          ? (chLight ? "#0284c7" : "#38bdf8")
          : patternPivot.shortLabel === "HTF"
            ? (chLight ? "#7e22ce" : "#c084fc")
            : patternPivot.shortLabel === "Flag"
              ? (chLight ? "#0f766e" : "#2dd4bf")
              : (chLight ? "#b45309" : "#f59e0b");
      const lbl = `${patternPivot.shortLabel} $${patternPivot.price.toFixed(2)}`;
      const lblW = lbl.length * 4.7 + 9;
      const lblY = Math.max(pad.t + 10, Math.min(pad.t + priceH - 4, ly - 3));
      const cStr = patternPivot.contractions.length
        ? ` · ${patternPivot.contractions.map((c) => `${c.depthPct.toFixed(0)}%`).join("→")}`
        : "";
      const tipText = `${patternPivot.type} pivot $${patternPivot.price.toFixed(2)} (${patternPivot.distPct >= 0 ? "+" : ""}${patternPivot.distPct.toFixed(1)}% vs close)${patternPivot.stopPx != null ? ` · Stop $${patternPivot.stopPx.toFixed(2)}` : ""}${cStr}${patternPivot.volDryUp ? " · VolDry" : ""}`;
      guiraoPivotEl = (
        <g key="pattern_pivot">
          <title>{tipText}</title>
          <line x1={pad.l} y1={ly} x2={chartRight} y2={ly}
            stroke={pvColor} strokeWidth={1} strokeDasharray="4,3" opacity={0.72} />
          <rect x={chartRight - lblW - 2} y={lblY - 8.5} width={lblW} height={11} rx={2}
            fill={CH_ARIA.bg} fillOpacity={0.92} stroke={pvColor} strokeWidth={0.7} opacity={0.95} />
          <text x={chartRight - lblW / 2 - 2} y={lblY - 0.8} textAnchor="middle"
            fontSize={7} fontWeight={700} fontFamily="ui-monospace,monospace" fill={pvColor} opacity={0.98}>
            {lbl}
          </text>
        </g>
      );
    } else if (guiraoPivot != null && guiraoPivot >= pMin && guiraoPivot <= pMax) {
      const ly = py(guiraoPivot);
      const pctFromClose = ((guiraoPivot - latestClose) / latestClose) * 100;
      const pvColor = chLight ? "#b45309" : "#f59e0b";
      const lbl = `Pivot $${guiraoPivot.toFixed(2)}`;
      const lblW = lbl.length * 4.7 + 8;
      const lblY = Math.max(pad.t + 10, Math.min(pad.t + priceH - 4, ly - 3));
      guiraoPivotEl = (
        <g key="guirao_pivot">
          <title>{`Guirao resistance pivot $${guiraoPivot.toFixed(2)} (${pctFromClose >= 0 ? "+" : ""}${pctFromClose.toFixed(1)}% vs close)`}</title>
          <line x1={pad.l} y1={ly} x2={chartRight} y2={ly}
            stroke={pvColor} strokeWidth={0.9} strokeDasharray="4,3" opacity={0.62} />
          <rect x={chartRight - lblW - 2} y={lblY - 8.5} width={lblW} height={11} rx={2}
            fill={CH_ARIA.bg} fillOpacity={0.88} stroke={pvColor} strokeWidth={0.6} opacity={0.9} />
          <text x={chartRight - lblW / 2 - 2} y={lblY - 0.8} textAnchor="middle"
            fontSize={7} fontWeight={700} fontFamily="ui-monospace,monospace" fill={pvColor} opacity={0.95}>
            {lbl}
          </text>
        </g>
      );
    }

    // ── 13-Bar VCS Consolidation Range Box & Breakout Trigger on Price Panel ──
    let vcsBoxBgEl = null;
    let vcsBoxFgEl = null;
    const vcsLatest = !isIntraday ? precomputed.vcsLatest : null;
    const vcsBoxActive = Boolean(
      !isIntraday &&
      vcsLatest?.ok &&
      (vcsLatest.score >= 80 || (volSubTab === "vcs" && vcsLatest.score >= 60)) &&
      vcsLatest.range?.high > 0 &&
      vcsLatest.range?.low > 0
    );
    if (vcsBoxActive) {
      const rHi = vcsLatest.range.high;
      const rLo = vcsLatest.range.low;
      if (rHi >= pMin && rHi <= pMax && rLo >= pMin && rLo <= pMax) {
        const boxStartGlobal = Math.max(0, total - Math.min(13, total));
        const visStart = Math.max(0, boxStartGlobal - start);
        const visEnd = Math.min(bars.length - 1, total - 1 - start);
        if (visStart <= visEnd && visEnd >= 0) {
          const isCrit = vcsLatest.score >= 80;
          const bx0 = pad.l + visStart * (bw + gap);
          const bx1 = pad.l + visEnd * (bw + gap) + bw;
          const boxW = Math.max(2, bx1 - bx0);
          const yTop = py(rHi);
          const yBot = py(rLo);
          const boxH = Math.max(2, yBot - yTop);
          const fillCol = isCrit ? "rgba(0,230,118,0.08)" : "rgba(41,98,255,0.07)";
          const strokeCol = isCrit ? VCS_COLORS.high : VCS_COLORS.low;
          const borderCol = isCrit ? "rgba(0,230,118,0.28)" : "rgba(41,98,255,0.28)";
          const rngStr = vcsLatest.range.pct != null ? ` (${vcsLatest.range.pct.toFixed(1)}% rng)` : "";
          const boLbl = `VCS BO $${fmtPrice(rHi)}${rngStr}`;
          const boLblW = boLbl.length * 4.7 + 9;
          const boLblX = Math.max(pad.l + 2, Math.min(chartRight - boLblW - 2, bx0));
          let boLblY = Math.max(pad.t + 10, Math.min(pad.t + priceH - 4, yTop - 3));
          if (activePivotPx != null && activePivotPx >= pMin && activePivotPx <= pMax) {
            const pvY = Math.max(pad.t + 10, Math.min(pad.t + priceH - 4, py(activePivotPx) - 3));
            if (Math.abs(boLblY - pvY) < 13 && boLblX + boLblW > chartRight - 110) {
              boLblY = yTop + 12 <= pad.t + priceH - 2 ? yTop + 12 : Math.max(pad.t + 10, boLblY - 13);
            }
          }
          const tipText = `VCS ${vcsLatest.score.toFixed(1)} ${vcsLatest.label} · ${vcsLatest.daysTight}d tight · ${vcsLatest.isHigherLow ? "HL ✓" : "LL ×0.75"} · 13-bar range $${fmtPrice(rLo)}–$${fmtPrice(rHi)}${rngStr}`;
          vcsBoxBgEl = (
            <rect
              key="vcs_range_box"
              x={bx0}
              y={yTop}
              width={boxW}
              height={boxH}
              fill={fillCol}
              stroke={borderCol}
              strokeWidth={0.75}
              rx={1.5}
            />
          );
          vcsBoxFgEl = (
            <g key="vcs_bo_trigger">
              <title>{tipText}</title>
              <line
                x1={bx0}
                y1={yTop}
                x2={chartRight}
                y2={yTop}
                stroke={strokeCol}
                strokeWidth={1}
                strokeDasharray="4,3"
                opacity={0.78}
              />
              <rect
                x={boLblX}
                y={boLblY - 8.5}
                width={boLblW}
                height={11}
                rx={2}
                fill={CH_ARIA.bg}
                fillOpacity={0.92}
                stroke={strokeCol}
                strokeWidth={0.7}
                opacity={0.95}
              />
              <text
                x={boLblX + boLblW / 2}
                y={boLblY - 0.8}
                textAnchor="middle"
                fontSize={7}
                fontWeight={700}
                fontFamily="ui-monospace,monospace"
                fill={strokeCol}
                opacity={0.98}
              >
                {boLbl}
              </text>
            </g>
          );
        }
      }
    }

    const sepY = pad.t + priceH + volGap / 2;

    // RSI path for the indicator pane
    const rsiSlice = precomputed.rsiVals.slice(start, end);
    let rsiPathD = "", prevNull = true, lastRsiX = null, lastRsiY = null, lastRsi = null;
    for (let i = 0; i < rsiSlice.length; i++) {
      const v = rsiSlice[i];
      if (v == null) { prevNull = true; continue; }
      const rx = pad.l + i * (bw + gap) + bw / 2;
      const ry = volTop + (1 - v / 100) * volH;
      rsiPathD += `${prevNull ? "M" : "L"}${rx.toFixed(1)},${ry.toFixed(1)} `;
      prevNull = false;
      lastRsiX = rx; lastRsiY = ry; lastRsi = v;
    }

    // Gradient fill paths — overbought (above 60) and oversold (below 40)
    const y60 = volTop + (1 - 60 / 100) * volH;
    const y40 = volTop + (1 - 40 / 100) * volH;
    const rsiXOf = (i) => pad.l + i * (bw + gap) + bw / 2;
    // Overbought: trace RSI clamped to [60,100] along top, return along y60
    const obTopPts = rsiSlice.map((v, i) => `${rsiXOf(i).toFixed(1)},${(volTop + (1 - Math.max(v ?? 60, 60) / 100) * volH).toFixed(1)}`);
    const rsiOverboughtPathD = rsiSlice.some(v => v != null && v > 60)
      ? `M${rsiXOf(0).toFixed(1)},${y60.toFixed(1)} ${obTopPts.join(" ")} L${rsiXOf(rsiSlice.length - 1).toFixed(1)},${y60.toFixed(1)} Z`
      : null;
    // Oversold: trace RSI clamped to [0,40] along bottom, return along y40
    const osBottomPts = rsiSlice.map((v, i) => `${rsiXOf(i).toFixed(1)},${(volTop + (1 - Math.min(v ?? 40, 40) / 100) * volH).toFixed(1)}`);
    const rsiOversoldPathD = rsiSlice.some(v => v != null && v < 40)
      ? `M${rsiXOf(0).toFixed(1)},${y40.toFixed(1)} ${osBottomPts.join(" ")} L${rsiXOf(rsiSlice.length - 1).toFixed(1)},${y40.toFixed(1)} Z`
      : null;

    // ── RVol at Time of Day (RVol@T) log2 sub-pane for 30m intraday charts ──
    const rvolSlice = isIntraday && rvolAtTime?.bars?.length ? rvolAtTime.bars.slice(start, end) : null;
    let rvolPane = null;
    if (rvolSlice && rvolSlice.length) {
      let logMin = -1.25;
      let logMax = 2.25;
      for (const rv of rvolSlice) {
        if (rv?.logBar != null) {
          if (rv.logBar > logMax) logMax = Math.min(3.6, rv.logBar + 0.25);
          if (rv.logBar < logMin) logMin = Math.max(-3.1, rv.logBar - 0.15);
        }
        if (rv?.logCum != null) {
          if (rv.logCum > logMax) logMax = Math.min(3.6, rv.logCum + 0.25);
          if (rv.logCum < logMin) logMin = Math.max(-3.1, rv.logCum - 0.15);
        }
      }
      const logSpan = Math.max(0.5, logMax - logMin);
      const rvolY = (lv) => {
        const clamped = Math.max(logMin, Math.min(logMax, lv));
        return volTop + (1 - (clamped - logMin) / logSpan) * volH;
      };
      const y1x = rvolY(0);
      const rvolBarElements = [];
      let rvolCumPathD = "";
      let prevCumNull = true;
      let lastCumX = null, lastCumY = null, lastCumVal = null;

      rvolSlice.forEach((rv, i) => {
        if (!rv || !rv.inScope) { prevCumNull = true; return; }
        const x = pad.l + i * (bw + gap);
        const cx = x + bw / 2;
        if (rv.logBar != null && rv.rvolBar != null) {
          const yVal = rvolY(rv.logBar);
          const yTop = Math.min(y1x, yVal);
          const hBar = Math.max(1, Math.abs(yVal - y1x));
          const gIdx = start + i;
          const inSurgeStreak = Boolean(
            rvolSurge?.active &&
            rvolSurge.streakStartIdx != null &&
            rvolSurge.anchorBarIdx != null &&
            gIdx >= rvolSurge.streakStartIdx &&
            gIdx <= rvolSurge.anchorBarIdx
          );
          const colColor = rv.isUp ? "#22c55e" : "#f87171";
          const colOp = inSurgeStreak ? 1.0 : rv.rvolBar >= 2.0 ? 0.96 : rv.rvolBar >= 1.0 ? 0.65 : 0.28;
          rvolBarElements.push(
            <rect key={`rvb_${i}`} x={x} y={yTop} width={bw} height={hBar}
              fill={colColor} opacity={colOp} rx={0.4}
              stroke={inSurgeStreak ? (rv.isUp ? "#86efac" : "#fca5a5") : "none"}
              strokeWidth={inSurgeStreak ? 1 : 0} />
          );
        }
        if (rv.logCum != null && rv.rvolCum != null) {
          const cy = rvolY(rv.logCum);
          const cmd = prevCumNull || rv.newDay ? "M" : "L";
          rvolCumPathD += `${cmd}${cx.toFixed(1)},${cy.toFixed(1)} `;
          prevCumNull = false;
          lastCumX = cx;
          lastCumY = cy;
          lastCumVal = rv.rvolCum;
        } else {
          prevCumNull = true;
        }
      });

      const refLevels = [
        { mult: 0.5, lv: -1, label: "0.5x", color: "#64748b", dash: "2,3", opacity: 0.35 },
        { mult: 1.0, lv: 0, label: "1x", color: "#94a3b8", dash: "3,2", opacity: 0.65 },
        { mult: 2.0, lv: 1, label: "2x", color: "#22c55e", dash: "2,3", opacity: 0.5 },
        { mult: 4.0, lv: 2, label: "4x", color: "#64748b", dash: "2,3", opacity: 0.35 },
      ].filter((r) => r.lv >= logMin + 0.05 && r.lv <= logMax - 0.05)
        .map((r) => ({ ...r, y: rvolY(r.lv) }));

      rvolPane = {
        rvolBarElements,
        rvolCumPathD,
        lastCumX,
        lastCumY,
        lastCumVal,
        refLevels,
      };
    }

    // ── Volatility Contraction Score (VCS) Histogram sub-pane (0–100) on D/W charts ──
    const vcsSlice = !isIntraday && precomputed.vcsSeries?.length ? precomputed.vcsSeries.slice(start, end) : null;
    let vcsPane = null;
    if (vcsSlice && vcsSlice.length) {
      const vcsY = (sc) => volTop + (1 - Math.max(0, Math.min(100, sc)) / 100) * volH;
      const vcsBarElements = [];
      const barBot = volTop + volH;
      vcsSlice.forEach((v, i) => {
        if (!v) return;
        const sc = v.score ?? 0;
        if (sc <= 0) return;
        const x = pad.l + i * (bw + gap);
        const yTop = vcsY(sc);
        const hBar = Math.max(1, barBot - yTop);
        const op = sc >= 80 ? 0.92 : sc >= 60 ? 0.82 : 0.55;
        vcsBarElements.push(
          <rect
            key={`vcsb_${i}`}
            x={x}
            y={yTop}
            width={bw}
            height={hBar}
            fill={v.color || VCS_COLORS.base}
            opacity={op}
            rx={0.4}
          />
        );
      });
      const lastVcs = vcsSlice[vcsSlice.length - 1] || null;
      const lastVcsScore = lastVcs ? lastVcs.score : null;
      const lastVcsY = lastVcsScore != null ? vcsY(lastVcsScore) : null;
      const lastVcsColor = lastVcs?.color || VCS_COLORS.base;
      vcsPane = {
        vcsBarElements,
        y80: vcsY(80),
        y60: vcsY(60),
        y0: barBot,
        lastVcs,
        lastVcsScore,
        lastVcsY,
        lastVcsColor,
      };
    }

    // ── Mansfield RS oscillator: (stock/SPY) ÷ its own 21-day MA − 1, drawn
    // zero-centered in a bottom band of the price panel. Disabled in intraday mode.
    let rsLinePts = "", rsDots = [], rsCross = [], rsLabelY = null, rsEnd = null, rsBandTop = null, rsBandBot = null, divTint = [], rsPosD = null, rsNegD = null, rsZeroY = null;
    if (!isIntraday && benchMap && benchMap.size) {
      let lastSpy = null;
      const rsRaw = bars.map((b) => {
        const sp = benchMap.get(b.date);
        if (sp != null) lastSpy = sp;
        const use = sp != null ? sp : lastSpy;
        return (use != null && use > 0 && b.close != null) ? b.close / use : null;
      });
      // Mansfield transform: % distance of the RS ratio from its 21d SMA.
      const MW = 21;
      let mSum = 0, mN = 0;
      const osc = rsRaw.map((v, i) => {
        if (v == null) return null;
        mSum += v; mN++;
        if (mN > MW) { const old = rsRaw[i - MW]; if (old != null) { mSum -= old; mN--; } }
        if (mN < MW) return null;
        const ma = mSum / mN;
        return ma > 0 ? (v / ma - 1) * 100 : null;
      });
      const validO = osc.filter((v) => v != null);
      if (validO.length > 2) {
        const amp = Math.max(1, ...validO.map((v) => Math.abs(v))); // symmetric scale keeps zero centered
        const bandBot = pad.t + priceH - 3, bandTop = pad.t + priceH * 0.70;
        const mid = (bandTop + bandBot) / 2, half = (bandBot - bandTop) / 2;
        const rsY = (v) => mid - (v / amp) * half;
        const xC = (i) => pad.l + i * (bw + gap) + bw / 2;
        rsLabelY = bandTop; rsBandTop = bandTop; rsBandBot = bandBot; rsZeroY = mid;
        rsLinePts = osc.map((v, i) => (v == null ? null : `${xC(i).toFixed(1)},${rsY(v).toFixed(1)}`)).filter(Boolean).join(" ");
        for (let i = osc.length - 1; i >= 0; i--) { if (osc[i] != null) { rsEnd = { x: xC(i), y: rsY(osc[i]) }; break; } }
        // Sign fills: area between the osc curve (clamped to one side) and zero.
        let firstO = -1;
        for (let i = 0; i < osc.length; i++) { if (osc[i] != null) { firstO = i; break; } }
        if (firstO >= 0 && rsEnd) {
          const side = (clampFn) => osc.map((v, i) => (v == null ? null : `${xC(i).toFixed(1)},${rsY(clampFn(v)).toFixed(1)}`)).filter(Boolean).join(" L");
          rsPosD = `M${xC(firstO).toFixed(1)},${mid.toFixed(1)} L${side((v) => Math.max(0, v))} L${rsEnd.x.toFixed(1)},${mid.toFixed(1)} Z`;
          rsNegD = `M${xC(firstO).toFixed(1)},${mid.toFixed(1)} L${side((v) => Math.min(0, v))} L${rsEnd.x.toFixed(1)},${mid.toFixed(1)} Z`;
        }
        // Zero-cross turn markers — require ≥3 bars on the prior side so
        // whipsaw flicker around zero doesn't spray arrows.
        let above = 0, below = 0;
        osc.forEach((v, i) => {
          if (v == null) return;
          if (v > 0) {
            if (below >= 3) rsCross.push({ x: xC(i), y: rsY(v), up: true });
            above++; below = 0;
          } else {
            if (above >= 3) rsCross.push({ x: xC(i), y: rsY(v), up: false });
            below++; above = 0;
          }
        });
        // RSNHBP dots (kept from the old line): raw RS at a new visible-window
        // high while price is NOT — relative strength leading price.
        let rsRunMax = -Infinity, pxRunMax = -Infinity;
        rsRaw.forEach((v, i) => {
          const px = bars[i].close;
          const rsNewHigh = v != null && v > rsRunMax + 1e-9 && i >= 10;
          const priceNewHigh = px != null && px > pxRunMax - 1e-9;
          if (rsNewHigh && !priceNewHigh && osc[i] != null) rsDots.push({ x: xC(i), y: rsY(osc[i]), rsnhbp: true });
          if (v != null && v > rsRunMax) rsRunMax = v;
          if (px != null && px > pxRunMax) pxRunMax = px;
        });
        // Slope divergence: over a ~21-bar window compare price % change vs RS
        // % change. Opposite signs (each ≥ 3%) = divergence. Tint the RS band —
        // green = bullish (price down / RS up), amber = bearish (price up / RS down).
        const DW = 21, MINP = 0.03, MINR = 0.03;
        const raw = [];
        let runType = null, runStart = -1;
        for (let i = 0; i < rsRaw.length; i++) {
          let type = null;
          if (i >= DW && rsRaw[i] != null && rsRaw[i - DW] != null && rsRaw[i - DW] > 0) {
            const pSlope = (bars[i].close - bars[i - DW].close) / bars[i - DW].close;
            const rSlope = (rsRaw[i] - rsRaw[i - DW]) / rsRaw[i - DW];
            if (pSlope > MINP && rSlope < -MINR) type = "bear";
            else if (pSlope < -MINP && rSlope > MINR) type = "bull";
          }
          if (type !== runType) {
            if (runType && runStart >= 0) raw.push({ type: runType, from: runStart, to: i - 1 });
            runType = type; runStart = type ? i : -1;
          }
        }
        if (runType && runStart >= 0) raw.push({ type: runType, from: runStart, to: rsRaw.length - 1 });
        // Bridge same-type segments split by brief threshold flicker into one zone.
        const merged = [];
        for (const seg of raw) {
          const last = merged[merged.length - 1];
          if (last && last.type === seg.type && seg.from - last.to <= 5) last.to = seg.to;
          else merged.push({ ...seg });
        }
        divTint = merged.map((m) => ({ x0: xC(m.from) - bw / 2, x1: xC(m.to) + bw / 2, type: m.type }));
      }
    }

    const dmiSubPane = volSubTab === "dmi" && precomputed.dmiSeries
      ? buildDmiPaneGeometry({
          top: volTop,
          height: volH,
          start,
          end,
          padL: pad.l,
          chartRight,
          bw,
          gap,
          dmiSeries: precomputed.dmiSeries,
          adxAnalysis: !isIntraday ? precomputed.adxAnalysis : null,
          dmiSetups: precomputed.dmiSetups,
        })
      : null;

    const dmiBottomPane = dmiH > 0 && precomputed.dmiSeries
      ? buildDmiPaneGeometry({
          top: volTop + volH + dmiGap,
          height: dmiH,
          start,
          end,
          padL: pad.l,
          chartRight,
          bw,
          gap,
          dmiSeries: precomputed.dmiSeries,
          adxAnalysis: !isIntraday ? precomputed.adxAnalysis : null,
          dmiSetups: precomputed.dmiSetups,
        })
      : null;

    // Matching subtle ▲ markers under the exact price candles when DMI is visible
    const activeDmiPane = dmiBottomPane || dmiSubPane;
    const dmiCandleMarkers = activeDmiPane?.setupMarkers?.length
      ? activeDmiPane.setupMarkers.map((m) => {
          const b = bars[m.visIdx];
          if (!b) return null;
          const yLow = Math.min(pad.t + priceH - 6, py(b.low) + 5);
          return {
            key: `dmicm_${m.index}`,
            x: m.x,
            y: yLow,
            color: m.color,
            coiled: m.status === "COILED",
            summary: m.summary,
          };
        }).filter(Boolean)
      : [];

    // ── Model Book Trade Overlays: Date-Clustered Campaigns, Avg Buy/Sell Levels & Crisp B/+/T/S Pins ──
    const tradeBgElements = [];
    const tradeFgElements = [];
    const tradeFillsByVisIdx = {};
    if (!isIntraday && Array.isArray(tradeMarkers) && tradeMarkers.length > 0) {
      const fmtPxT = (v) => (v == null || !Number.isFinite(v) ? "" : v >= 1000 ? v.toFixed(0) : v >= 100 ? v.toFixed(1) : v.toFixed(2));
      const fmtUsdT = (v) => {
        const abs = Math.abs(Number(v) || 0);
        const s = abs >= 1000 ? `${(abs / 1000).toFixed(1)}K` : String(Math.round(abs));
        return `${v >= 0 ? "+" : "-"}$${s}`;
      };
      const fmtMd = (iso) => {
        if (!iso || iso.length < 10) return "";
        const mo = MONTHS[Number(iso.slice(5, 7)) - 1] || iso.slice(5, 7);
        return `${mo} ${Number(iso.slice(8, 10))}`;
      };
      const clampY = (y) => Math.max(pad.t + 12, Math.min(pad.t + priceH - 12, y));
      const inScale = (px) => px != null && Number.isFinite(px) && px >= pMin * 0.92 && px <= pMax * 1.08;
      const strokeBg = CH_ARIA.bg || "#0c0f17";

      // Cluster campaigns chronologically by date; draw non-focused first so focused sits on top
      const clustered = clusterCampaignsByDate(tradeMarkers);
      const orderedClusters = [...clustered].sort((a, b) => {
        const fa = focusCampaignId && a.campaign.id === focusCampaignId ? 1 : 0;
        const fb = focusCampaignId && b.campaign.id === focusCampaignId ? 1 : 0;
        return fa - fb;
      });
      const multiCampaignMode = clustered.length > 1;
      const monthBadgeRow = {};
      let lastBelowX = -Infinity;
      let belowStagger = 0;
      let lastAboveX = -Infinity;
      let aboveStagger = 0;

      for (const cl of orderedClusters) {
        const c = cl.campaign;
        const sum = cl.summary || {};
        const isFocused = !focusCampaignId || c.id === focusCampaignId;
        const pnl = c.pnl != null ? c.pnl : (Number(c.proc) || 0) - (Number(c.cost) || 0);
        const pct = c.pct != null ? c.pct : (c.cost > 0 ? (pnl / c.cost) * 100 : 0);
        const isWin = pnl > 0;
        const isStopViol = c.type !== "O" && pct <= -8;
        const accent = isWin ? "#22c55e" : "#f87171";
        const keyBase = c.id || `${c.m}_${c.t}`;

        if (hasExactTradePins(c)) {
          const rawFills = Array.isArray(c.fills) && c.fills.length
            ? c.fills
            : [
                ...(c.entryDate
                  ? [{ date: c.entryDate, side: c.type === "S" ? "SHORT" : "BUY", role: "entry", qty: c.maxQty || 1, absQty: c.maxQty || 1, price: c.avgEntryPrice }]
                  : []),
                ...(c.exitDate
                  ? [{ date: c.exitDate, side: c.type === "S" ? "COVER" : "SELL", role: "exit", qty: -(c.maxQty || 1), absQty: c.maxQty || 1, price: c.avgExitPrice }]
                  : []),
              ];

          const mappedFills = [];
          for (const f of rawFills) {
            if (!f?.date) continue;
            const matchMode = f.role === "entry" || f.role === "add" ? "exactOrNext" : "exactOrPrev";
            const gIdx = findBarIndexByDate(ohlc, f.date, matchMode);
            if (gIdx < 0) continue;
            mappedFills.push({ ...f, gIdx });
          }
          if (!mappedFills.length) continue;

          const firstG = Math.min(...mappedFills.map((f) => f.gIdx));
          const lastG = Math.max(...mappedFills.map((f) => f.gIdx));
          const entryMapped = mappedFills.filter((f) => f.role === "entry" || f.role === "add");
          const exitMapped = mappedFills.filter((f) => f.role === "trim" || f.role === "exit");

          // Shaded hold-window band, top date-cluster bracket, and Avg Buy / Avg Sell reference levels
          if (lastG >= start && firstG < end) {
            const vLo = Math.max(0, firstG - start);
            const vHi = Math.min(bars.length - 1, lastG - start);
            const x1 = pad.l + vLo * (bw + gap);
            const x2 = pad.l + vHi * (bw + gap) + bw;
            const spanW = Math.max(bw, x2 - x1);

            // Subtle campaign hold shading + crisp vertical start/end campaign separators
            tradeBgElements.push(
              <g key={`tband_${keyBase}`}>
                <rect
                  x={x1}
                  y={pad.t}
                  width={spanW}
                  height={priceH}
                  fill={accent}
                  opacity={isFocused ? (chLight ? 0.1 : 0.085) : 0.04}
                />
                <line
                  x1={x1}
                  y1={pad.t}
                  x2={x1}
                  y2={pad.t + priceH}
                  stroke={accent}
                  strokeWidth={isFocused ? 0.85 : 0.6}
                  strokeDasharray="3,3"
                  opacity={isFocused ? 0.45 : 0.25}
                />
                {lastG > firstG && (
                  <line
                    x1={x2}
                    y1={pad.t}
                    x2={x2}
                    y2={pad.t + priceH}
                    stroke={accent}
                    strokeWidth={isFocused ? 0.85 : 0.6}
                    strokeDasharray="3,3"
                    opacity={isFocused ? 0.45 : 0.25}
                  />
                )}
              </g>
            );

            // Top campaign cluster bracket so separate campaigns are unmistakably distinct
            const bracketY = pad.t + 10 + (multiCampaignMode ? cl.lane * 15 : 0);
            const countChip = sum.buyCount > 1 || sum.sellCount > 1
              ? ` · ${sum.buyCount}B/${sum.sellCount}S`
              : "";
            const dateSpanChip = cl.spanStart === cl.spanEnd
              ? fmtMd(cl.spanStart)
              : `${fmtMd(cl.spanStart)}–${fmtMd(cl.spanEnd)}`;
            const fullClusterLabel = `${c.t} · ${dateSpanChip}${countChip} · ${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
            const compactClusterLabel = `${c.t} ${pct >= 0 ? "+" : ""}${pct.toFixed(0)}%`;
            const clusterTxt = isFocused ? fullClusterLabel : compactClusterLabel;
            const cPillW = Math.min(chartRight - pad.l - 10, clusterTxt.length * 4.8 + 12);
            const cPillX = Math.max(pad.l + cPillW / 2 + 2, Math.min(chartRight - cPillW / 2 - 2, (x1 + x2) / 2));

            tradeFgElements.push(
              <g key={`tbrk_${keyBase}`} opacity={isFocused ? 0.98 : 0.62}>
                <title>{`${c.t} (Campaign #${cl.clusterNo}) · ${cl.spanStart} → ${cl.spanEnd} · ${sum.buyCount} buy${sum.buyCount === 1 ? "" : "s"}, ${sum.sellCount} exit${sum.sellCount === 1 ? "" : "s"} · P&L ${fmtUsdT(pnl)} (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%)`}</title>
                <line
                  x1={x1}
                  y1={bracketY}
                  x2={x2}
                  y2={bracketY}
                  stroke={accent}
                  strokeWidth={isFocused ? 1.8 : 1.1}
                  opacity={0.85}
                />
                <line x1={x1} y1={bracketY - 3} x2={x1} y2={bracketY + 4} stroke={accent} strokeWidth={isFocused ? 1.5 : 1} />
                <line x1={x2} y1={bracketY - 3} x2={x2} y2={bracketY + 4} stroke={accent} strokeWidth={isFocused ? 1.5 : 1} />
                <rect
                  x={cPillX - cPillW / 2}
                  y={bracketY - 6.5}
                  width={cPillW}
                  height={13}
                  rx={3.5}
                  fill={strokeBg}
                  fillOpacity={0.95}
                  stroke={accent}
                  strokeWidth={isFocused ? 1.1 : 0.75}
                />
                <text
                  x={cPillX}
                  y={bracketY + 2.8}
                  textAnchor="middle"
                  fontSize={isFocused ? 7.6 : 6.9}
                  fontWeight={800}
                  fontFamily="ui-monospace,monospace"
                  fill={accent}
                  style={{ userSelect: "none" }}
                >
                  {clusterTxt}
                </text>
              </g>
            );

            // Focused campaign: High-contrast Average Buy & Average Sell price levels + callouts
            if (isFocused) {
              const isOpt = c.type === "O";
              const avgBuyPx = !isOpt && inScale(sum.avgEntryPrice)
                ? sum.avgEntryPrice
                : (!isOpt && inScale(c.avgEntryPrice) ? c.avgEntryPrice : null);
              const avgSellPx = !isOpt && inScale(sum.avgExitPrice)
                ? sum.avgExitPrice
                : (!isOpt && inScale(c.avgExitPrice) ? c.avgExitPrice : null);

              const buyFirstG = entryMapped.length ? Math.min(...entryMapped.map((f) => f.gIdx)) : firstG;
              const sellFirstG = exitMapped.length ? Math.min(...exitMapped.map((f) => f.gIdx)) : lastG;
              const buyX1 = pad.l + Math.max(0, buyFirstG - start) * (bw + gap);
              const sellX1 = pad.l + Math.max(0, sellFirstG - start) * (bw + gap);
              const lineRight = Math.min(chartRight - 4, x2 + 28);
              const lineLeft = Math.max(pad.l + 4, x1 - 24);

              const hasAvgBuy = !isOpt && avgBuyPx != null && !c.carryoverFromPriorYear;
              const hasAvgSell = !isOpt && avgSellPx != null;
              let yBuy = hasAvgBuy ? py(avgBuyPx) : null;
              let ySell = hasAvgSell ? py(avgSellPx) : null;

              // Draw horizontal dashed Average Buy line + subtle -8% stop reference
              if (hasAvgBuy && yBuy != null) {
                const buyCol = c.type === "S" ? "#f59e0b" : "#38bdf8";
                tradeBgElements.push(
                  <line
                    key={`tavgb_${keyBase}`}
                    x1={Math.min(buyX1, lineLeft)}
                    y1={yBuy}
                    x2={lineRight}
                    y2={yBuy}
                    stroke={buyCol}
                    strokeWidth={1.35}
                    strokeDasharray="5,3"
                    opacity={0.85}
                  />
                );
                // -8% hard stop reference line
                const stopRef = c.type === "S" ? avgBuyPx * 1.08 : avgBuyPx * 0.92;
                if (inScale(stopRef)) {
                  const yStp = py(stopRef);
                  tradeBgElements.push(
                    <line
                      key={`tstp8_${keyBase}`}
                      x1={buyX1}
                      y1={yStp}
                      x2={lineRight}
                      y2={yStp}
                      stroke="#f87171"
                      strokeWidth={0.85}
                      strokeDasharray="2,3"
                      opacity={0.55}
                    />,
                    <text
                      key={`tstp8t_${keyBase}`}
                      x={Math.min(chartRight - 18, lineRight + 3)}
                      y={yStp + 2.6}
                      fontSize={7}
                      fontFamily="ui-monospace,monospace"
                      fontWeight={700}
                      fill="#f87171"
                      opacity={0.8}
                    >
                      -8%
                    </text>
                  );
                }
              }

              // Draw horizontal dashed Average Sell line
              if (hasAvgSell && ySell != null) {
                const sellCol = isWin ? "#22c55e" : "#f87171";
                tradeBgElements.push(
                  <line
                    key={`tavgs_${keyBase}`}
                    x1={Math.min(sellX1, x1)}
                    y1={ySell}
                    x2={lineRight}
                    y2={ySell}
                    stroke={sellCol}
                    strokeWidth={1.35}
                    strokeDasharray="5,3"
                    opacity={0.85}
                  />
                );
              }

              // Clean non-overlapping AVG BUY (left-anchored) & AVG SELL (right-anchored) callout pills
              let buyLabelY = yBuy != null ? clampY(yBuy) : null;
              let sellLabelY = ySell != null ? clampY(ySell) : null;

              const buyLabelTxt = hasAvgBuy
                ? `${sum.isMultiBuy ? "AVG " : ""}${c.type === "S" ? "SH" : "BUY"} $${fmtPxT(avgBuyPx)}${sum.isMultiBuy ? ` (${sum.buyCount}×)` : ""}`
                : "";
              const sellLabelTxt = hasAvgSell
                ? `${isStopViol ? "✕ STOP " : sum.isTieredExit ? "AVG " : ""}${!isStopViol ? (c.type === "S" ? "COV " : "SELL ") : ""}$${fmtPxT(avgSellPx)}${sum.isTieredExit ? ` (${sum.sellCount}×)` : ""} ${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`
                : "";

              const bW = buyLabelTxt ? buyLabelTxt.length * 4.8 + 12 : 0;
              const sW = sellLabelTxt ? sellLabelTxt.length * 4.8 + 12 : 0;

              // Place BUY pill to the left of x1 if space permits, else inside left edge; SELL pill to the right of x2
              const bCx = x1 - bW / 2 - 6 >= pad.l + 2
                ? x1 - bW / 2 - 6
                : Math.min(chartRight - bW / 2 - 4, pad.l + bW / 2 + 4);
              const sCx = x2 + sW / 2 + 6 <= chartRight - 2
                ? x2 + sW / 2 + 6
                : Math.max(pad.l + sW / 2 + 4, chartRight - sW / 2 - 4);

              // If horizontally close and vertically colliding, nudge slightly apart
              if (
                buyLabelY != null &&
                sellLabelY != null &&
                Math.abs(bCx - sCx) < (bW + sW) / 2 + 6 &&
                Math.abs(buyLabelY - sellLabelY) < 16
              ) {
                if (buyLabelY <= sellLabelY) {
                  buyLabelY = clampY(buyLabelY - 8);
                  sellLabelY = clampY(sellLabelY + 8);
                } else {
                  sellLabelY = clampY(sellLabelY - 8);
                  buyLabelY = clampY(buyLabelY + 8);
                }
              }

              if (hasAvgBuy && buyLabelY != null) {
                const buyCol = c.type === "S" ? "#f59e0b" : "#38bdf8";
                tradeFgElements.push(
                  <g key={`tavgbl_${keyBase}`}>
                    <rect
                      x={bCx - bW / 2}
                      y={buyLabelY - 7}
                      width={bW}
                      height={14}
                      rx={3.5}
                      fill={strokeBg}
                      fillOpacity={0.96}
                      stroke={buyCol}
                      strokeWidth={1.2}
                    />
                    <text
                      x={bCx}
                      y={buyLabelY + 2.8}
                      textAnchor="middle"
                      fontSize={7.6}
                      fontWeight={800}
                      fontFamily="ui-monospace,monospace"
                      fill={buyCol}
                      style={{ userSelect: "none" }}
                    >
                      {buyLabelTxt}
                    </text>
                  </g>
                );
              }

              if (hasAvgSell && sellLabelY != null) {
                const sellCol = isWin ? "#22c55e" : "#f87171";
                tradeFgElements.push(
                  <g key={`tavgsl_${keyBase}`}>
                    <rect
                      x={sCx - sW / 2}
                      y={sellLabelY - 7}
                      width={sW}
                      height={14}
                      rx={3.5}
                      fill={isStopViol ? "#991b1b" : strokeBg}
                      fillOpacity={0.96}
                      stroke={sellCol}
                      strokeWidth={1.2}
                    />
                    <text
                      x={sCx}
                      y={sellLabelY + 2.8}
                      textAnchor="middle"
                      fontSize={7.6}
                      fontWeight={800}
                      fontFamily="ui-monospace,monospace"
                      fill={isStopViol ? "#ffffff" : sellCol}
                      style={{ userSelect: "none" }}
                    >
                      {sellLabelTxt}
                    </text>
                  </g>
                );
              }
            }
          }

          // Crisp High-Contrast Circular Spot Pins on Every Execution Bar (B / + / T / S)
          mappedFills.forEach((f, fIdx) => {
            if (f.gIdx < start || f.gIdx >= end) return;
            const visIdx = f.gIdx - start;
            const bar = bars[visIdx];
            if (!bar) return;
            const cx = pad.l + visIdx * (bw + gap) + bw / 2;
            const isOpt = c.type === "O";
            const isBelowBar =
              f.side === "BUY" || f.side === "ADD" || f.side === "COVER" || f.side === "COVER_TRIM";
            const isEntry = f.role === "entry";
            const isExit = f.role === "exit";
            const isAdd = f.role === "add";

            let fillCol;
            let txtCol = "#ffffff";
            let glyph;
            if (isEntry) {
              fillCol = c.type === "S" ? "#d97706" : "#16a34a";
              glyph = c.type === "S" ? "SH" : "B";
            } else if (isAdd) {
              fillCol = "#0284c7";
              glyph = "+";
            } else if (isExit) {
              fillCol = isWin ? "#16a34a" : "#dc2626";
              glyph = isStopViol ? "✕" : c.type === "S" ? "C" : "S";
            } else {
              fillCol = "#f59e0b";
              txtCol = "#090d16";
              glyph = "T";
            }

            // Crosshair readout entry
            const shortTag = isEntry
              ? (c.type === "S" ? "SHORT" : "BUY")
              : isAdd
                ? "ADD"
                : isExit
                  ? (isStopViol ? "STOP" : c.type === "S" ? "COVER" : "EXIT")
                  : "TRIM";
            const hoverEntry = `${c.t} ${shortTag}${f.absQty ? ` ${f.absQty}` : ""}${f.price != null ? `@$${fmtPxT(f.price)}` : ""}${isExit ? ` (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%)` : ""}`;
            (tradeFillsByVisIdx[visIdx] ||= []).push({
              text: hoverEntry,
              color: isAdd ? "#38bdf8" : isExit ? accent : isEntry ? "#22c55e" : "#fbbf24",
              focused: isFocused,
            });

            // Non-focused campaigns: keep only Entry & Exit compact dots to avoid clutter
            if (!isFocused && !isEntry && !isExit) return;

            const hasExactDot = !isOpt && f.price != null && inScale(f.price);
            const dotY = hasExactDot ? clampY(py(f.price)) : clampY(py(bar.close));
            const r = isFocused ? (isEntry || isExit ? 7.2 : 5.6) : 4.6;

            // Compute badge center Y with horizontal proximity stagger so adjacent adds/trims never overlap
            let badgeY;
            if (isBelowBar) {
              if (cx - lastBelowX < r * 2 + 2) {
                belowStagger = (belowStagger + 1) % 3;
              } else {
                belowStagger = 0;
              }
              lastBelowX = cx;
              badgeY = Math.min(pad.t + priceH - r - 2, py(bar.low) + r + 8 + belowStagger * (r * 2 + 2));
            } else {
              if (cx - lastAboveX < r * 2 + 2) {
                aboveStagger = (aboveStagger + 1) % 3;
              } else {
                aboveStagger = 0;
              }
              lastAboveX = cx;
              const minTopY = pad.t + (multiCampaignMode ? 38 : 26) + r;
              badgeY = Math.max(minTopY, py(bar.high) - r - 8 - aboveStagger * (r * 2 + 2));
            }

            const pxLabel = f.price != null ? `$${fmtPxT(f.price)}` : "";
            const tip = `${c.t} (Campaign #${cl.clusterNo}) · ${f.date} · ${f.side}${f.absQty ? ` ${f.absQty} sh` : ""}${pxLabel ? ` @ ${pxLabel}` : ""}${isExit ? ` · Avg Entry ${sum.avgEntryPrice != null ? `$${fmtPxT(sum.avgEntryPrice)}` : "—"} → Avg Exit ${sum.avgExitPrice != null ? `$${fmtPxT(sum.avgExitPrice)}` : "—"} · P&L ${fmtUsdT(pnl)} (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%)` : ""}`;

            tradeFgElements.push(
              <g key={`tf_${keyBase}_${fIdx}`} opacity={isFocused ? 1 : 0.62}>
                <title>{tip}</title>
                {/* Crisp leader stem linking badge to exact execution price on the bar */}
                <line
                  x1={cx}
                  y1={badgeY}
                  x2={cx}
                  y2={dotY}
                  stroke={fillCol}
                  strokeWidth={isFocused ? 1.25 : 0.9}
                  strokeDasharray={isAdd || (!isEntry && !isExit) ? "2,2" : undefined}
                  opacity={0.9}
                />
                {/* Exact execution price bullseye dot directly on the candle */}
                <circle
                  cx={cx}
                  cy={dotY}
                  r={isFocused ? (isEntry || isExit ? 3.5 : 2.8) : 2.2}
                  fill={fillCol}
                  stroke="#ffffff"
                  strokeWidth={isFocused ? 1.15 : 0.8}
                />
                {/* High-contrast circular execution badge (B / + / T / S / ✕) */}
                <circle
                  cx={cx}
                  cy={badgeY}
                  r={r}
                  fill={fillCol}
                  stroke={isFocused ? "#ffffff" : strokeBg}
                  strokeWidth={isFocused ? 1.35 : 0.9}
                />
                <text
                  x={cx}
                  y={badgeY + (r >= 7 ? 2.9 : 2.4)}
                  textAnchor="middle"
                  fontSize={glyph.length > 1 ? 6.4 : isFocused ? (isEntry || isExit ? 8.2 : 7.6) : 6.4}
                  fontWeight={900}
                  fontFamily="ui-monospace,monospace"
                  fill={txtCol}
                  style={{ userSelect: "none" }}
                >
                  {glyph}
                </text>
              </g>
            );
          });
        } else {
          // Fallback: Month-window shading (for manually added campaigns without exact dates)
          const mRange = findMonthBarRange(ohlc, c.m, 2026);
          if (!mRange || mRange.last < start || mRange.first >= end) continue;
          const vLo = Math.max(0, mRange.first - start);
          const vHi = Math.min(bars.length - 1, mRange.last - start);
          const x1 = pad.l + vLo * (bw + gap);
          const x2 = pad.l + vHi * (bw + gap) + bw;
          const bandW = Math.max(bw, x2 - x1);
          const rowSlot = monthBadgeRow[c.m] || 0;
          monthBadgeRow[c.m] = rowSlot + 1;
          const badgeY = pad.t + 10 + rowSlot * 14;
          const labelTxt = `${c.m} · ${c.t} ${fmtUsdT(pnl)} (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%)`;
          const pillW = Math.min(chartRight - pad.l - 8, labelTxt.length * 4.7 + 10);
          const pillX = Math.max(pad.l + pillW / 2 + 2, Math.min(chartRight - pillW / 2 - 2, (x1 + x2) / 2));

          tradeBgElements.push(
            <g key={`tm_${keyBase}`}>
              <rect
                x={x1}
                y={pad.t}
                width={bandW}
                height={priceH}
                fill={accent}
                opacity={isFocused ? 0.1 : 0.04}
              />
              {isFocused && (
                <>
                  <line x1={x1} y1={pad.t} x2={x1} y2={pad.t + priceH} stroke={accent} strokeWidth={0.8} strokeDasharray="3,3" opacity={0.55} />
                  <line x1={x2} y1={pad.t} x2={x2} y2={pad.t + priceH} stroke={accent} strokeWidth={0.8} strokeDasharray="3,3" opacity={0.55} />
                </>
              )}
            </g>
          );
          if (isFocused || rowSlot < 2) {
            tradeFgElements.push(
              <g key={`tml_${keyBase}`} opacity={isFocused ? 0.96 : 0.55}>
                <title>{`${labelTxt} — Pin Entry/Exit or import Fidelity CSV for exact arrows`}</title>
                <rect
                  x={pillX - pillW / 2}
                  y={badgeY - 6}
                  width={pillW}
                  height={12}
                  rx={3}
                  fill={strokeBg}
                  fillOpacity={0.92}
                  stroke={accent}
                  strokeWidth={isFocused ? 0.95 : 0.65}
                />
                <text
                  x={pillX}
                  y={badgeY + 2.8}
                  textAnchor="middle"
                  fontSize={7.2}
                  fontWeight={700}
                  fontFamily="ui-monospace,monospace"
                  fill={accent}
                >
                  {labelTxt}
                </text>
              </g>
            );
          }
        }
      }
    }

    const fmtVolTick = (v) => {
      if (!Number.isFinite(v) || v <= 0) return "";
      if (v >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
      if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
      if (v >= 1e3) return `${Math.round(v / 1e3)}K`;
      return String(Math.round(v));
    };
    const volTicks = vMax > 0 ? [
      { y: volTop + 7, label: fmtVolTick(vMax) },
      { y: volTop + volH * 0.5, label: fmtVolTick(vMax * 0.5) },
    ] : [];
    const lastBar = bars.length ? bars[bars.length - 1] : null;
    const prevLastBar = bars.length > 1 ? bars[bars.length - 2] : (start > 0 ? ohlc[start - 1] : null);
    const lastIsUp = lastBar
      ? (useHollow && prevLastBar ? lastBar.close >= prevLastBar.close : lastBar.close >= lastBar.open)
      : true;
    const lastColor = lastIsUp ? tvUpColor : tvDownColor;
    const lastPricePill = lastBar ? {
      x: pad.l + (bars.length - 1) * (bw + gap) + bw / 2,
      y: py(lastBar.close),
      price: lastBar.close,
      label: `$${fmtPrice(lastBar.close)}`,
      color: lastColor,
    } : null;

    return {
      W, totalH, sepY, barCount: bars.length, totalBars: total, chartRight,
      rsLinePts, rsDots, rsCross, rsLabelY, rsEnd, rsBandTop, rsBandBot, divTint, rsPosD, rsNegD, rsZeroY,
      barsVis: bars, bwPx: bw, gapPx: gap, rightOffsetBars,
      burstVis: !isIntraday && precomputed.momentumBursts ? precomputed.momentumBursts.slice(start, end) : null,
      lastDot: lastPricePill ? { x: lastPricePill.x, y: lastPricePill.y, color: lastPricePill.color } : null,
      lastPricePill, volTicks,
      candleElements, volElements, erMarkers, yAxisElements, xAxisElements,
      cprElements, pivotBgElements, orElements, pivotElements, guiraoPivotEl,
      vcsBoxBgEl, vcsBoxFgEl,
      tradeBgElements, tradeFgElements, tradeFillsByVisIdx,
      maEma21hi: isIntraday ? null : maPoints(ema21hi),
      maEma21lo: isIntraday ? null : maPoints(ema21lo),
      maEma21close: isIntraday ? null : maPoints(ema21close),
      maEma10: maPoints(ema10),
      maEma20: isIntraday ? maPoints(ema20) : null,
      maSma50: isIntraday ? null : maPoints(sma50),
      maEma200: isIntraday ? null : maPoints(ema200),
      volMaPts: volMaPoints(),
      startDate: isIntraday ? fmtEtBarLabel(bars[0]) : bars[0]?.date,
      endDate: isIntraday ? fmtEtBarLabel(bars[bars.length - 1]) : bars[bars.length - 1]?.date,
      pMin, pMax, pRange, py, effectiveLog, padT: pad.t, padL: pad.l, priceH, violMarker,
      volTop, volH, y60, y40, rsiPathD, lastRsiX, lastRsiY, lastRsi,
      rsiOverboughtPathD, rsiOversoldPathD, rvolPane, rvolSlice, vcsPane, vcsSlice,
      dmiSubPane, dmiBottomPane, dmiCandleMarkers,
    };
  }, [ohlc, precomputed, quarters, visibleCount, endIdx, containerW, containerH, height, benchMap, owned, CH_ARIA, isIntraday, candleStyle, logScale, pivot30, showCpr, showDmi, rvolAtTime, rvolSurge, volSubTab, stock, guiraoResistance, patternResult, tradeMarkers, focusCampaignId]);

  // Wheel zoom — LightweightCharts style: right edge stays pinned,
  // ~3 bars per wheel tick (deltaY normalized to ±1 for trackpad smoothness)
  const handleWheel = useCallback((e) => {
    e.preventDefault();
    if (!ohlc || !ohlc.length) return;
    // Normalize: mouse wheel gives ±100–120, trackpad gives small floats
    const ticks = Math.sign(e.deltaY) * Math.max(1, Math.min(5, Math.abs(e.deltaY) / 30));
    const delta = Math.round(ticks * 3);
    const maxVis = isIntraday ? Math.max(65, ohlc.length) : MAX_BARS;
    setVisibleCount((prev) => Math.max(minVisible, Math.min(maxVis, prev + delta)));
  }, [ohlc, minVisible, isIntraday]);

  // Drag to pan — LightweightCharts style: drag right = see older data
  const handleMouseDown = useCallback((e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const total = ohlc?.length || 0;
    dragRef.current = { startX: e.clientX, startEndIdx: endIdx != null ? endIdx : total, accumulated: 0 };
    const onMove = (ev) => {
      if (!dragRef.current || !svgRef.current || !ohlc) return;
      const rect = svgRef.current.getBoundingClientRect();
      const t = ohlc.length;
      const vis = Math.max(1, Math.min(visibleCount, t));
      const rightOff = Math.max(4, Math.min(9, Math.round(vis * 0.065)));
      const pxPerBar = Math.max(1, (rect.width - 60) / (vis + rightOff));
      const dx = ev.clientX - dragRef.current.startX;
      const barShift = Math.round(dx / pxPerBar);
      const newEnd = Math.max(vis, Math.min(t, dragRef.current.startEndIdx - barShift));
      setEndIdx(newEnd);
    };
    const onUp = () => {
      dragRef.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, [endIdx, visibleCount, ohlc]);

  // Double-click to reset view (returns to trade focusWindow if provided)
  const handleDblClick = useCallback(() => {
    if (focusWindow && Number.isFinite(focusWindow.visibleCount) && focusWindow.visibleCount > 0) {
      setVisibleCount(focusWindow.visibleCount);
      setEndIdx(focusWindow.endIdx != null ? focusWindow.endIdx : null);
    } else {
      setVisibleCount(defaultBars);
      setEndIdx(null);
    }
  }, [defaultBars, focusWindow]);

  if (!chartData) {
    return (
      <div ref={containerRef} style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "center", justifyContent: "center", height: height || 400, color: CH_ARIA.textMuted, fontSize: 11, fontFamily: "monospace", width: "100%" }}>
        <svg width="120" height="36" viewBox="0 0 120 36" style={{ opacity: 0.35 }}>
          <polyline points="2,28 18,22 32,26 46,14 60,18 74,8 90,13 104,5 118,9" fill="none" stroke={CH_ARIA.textMuted} strokeWidth="1.6" strokeLinecap="round" strokeDasharray="3,3" />
        </svg>
        No chart data
      </div>
    );
  }

  const renderDmiPane = (pane, isDedicated) => {
    if (!pane) return null;
    const { padL, chartRight, bwPx, gapPx } = chartData;
    const sepTop = pane.top;
    const hi = hoverI != null && hoverI < pane.adxVis.length ? hoverI : null;
    const dispAdx = hi != null ? pane.adxVis[hi] : pane.lastAdx;
    const dispPdi = hi != null ? pane.pdiVis[hi] : pane.lastPdi;
    const dispMdi = hi != null ? pane.mdiVis[hi] : pane.lastMdi;
    const prevAdxH = hi != null && hi > 0 ? pane.adxVis[hi - 1] : null;
    const dispRising = hi != null
      ? (dispAdx != null && prevAdxH != null ? dispAdx >= prevAdxH : null)
      : pane.lastAdxRising;
    const adxColor = dispAdx != null && dispAdx >= 25
      ? "#f59e0b"
      : dispAdx != null && dispAdx >= 18
        ? "#fbbf24"
        : "#cbd5e1";
    const hX = hi != null ? padL + hi * (bwPx + gapPx) + bwPx / 2 : null;
    const hAdxY = hi != null && pane.adxVis[hi] != null ? pane.yAt(pane.adxVis[hi]) : null;
    const hPdiY = hi != null && pane.pdiVis[hi] != null ? pane.yAt(pane.pdiVis[hi]) : null;
    const hMdiY = hi != null && pane.mdiVis[hi] != null ? pane.yAt(pane.mdiVis[hi]) : null;
    const liveAdxY = pane.lastAdxY;
    const collides25 = liveAdxY != null && Math.abs(pane.y25 - liveAdxY) < 9;
    const collides15 = liveAdxY != null && Math.abs(pane.y15 - liveAdxY) < 9;
    const headerX = isDedicated ? 4 : (isIntraday ? 114 : 96);
    const headerY = isDedicated ? sepTop + 11 : chartData.sepY + 11;
    const adxSetup = pane.adxAnalysis;
    const primaryType = adxSetup?.primary?.type || null;
    const hoveredSetup = hi != null
      ? (pane.setupByVisIdx?.[hi] || pane.setupByVisIdx?.[hi - 1] || pane.setupByVisIdx?.[hi + 1] || null)
      : null;
    const setupBadge = hoveredSetup
      ? {
          label: `${hoveredSetup.type} ${hoveredSetup.status}${hoveredSetup.stop ? ` · Stop $${hoveredSetup.stop}` : ""}${hoveredSetup.riskPct != null ? ` (-${hoveredSetup.riskPct}%)` : ""}`,
          color: hoveredSetup.color,
        }
      : primaryType === "ADXpress"
        ? { label: `ADXpress ${adxSetup.primary.status === "COILED" ? "COILED" : ""}`.trim(), color: "#22c55e" }
        : primaryType === "ADXtender"
          ? { label: `ADXtender ${adxSetup.primary.status === "COILED" ? "COILED" : ""}`.trim(), color: "#38bdf8" }
          : null;
    const mtfBadge = !hoveredSetup && adxSetup?.isFractal ? (adxSetup.fractalTag || "W→D") : null;
    const badgeStr = hoveredSetup
      ? setupBadge.label
      : [setupBadge?.label, mtfBadge].filter(Boolean).join(" · ");

    return (
      <g key={isDedicated ? "dmi_bottom" : "dmi_sub"}>
        {isDedicated && (
          <>
            <rect
              x={padL}
              y={sepTop}
              width={chartRight - padL}
              height={pane.height}
              fill={CH_ARIA.bgCard}
              opacity={0.35}
            />
            <line
              x1={0}
              y1={sepTop}
              x2={chartRight}
              y2={sepTop}
              stroke={CH_ARIA.borderLight}
              strokeWidth={0.75}
            />
          </>
        )}

        {/* Directional spread cloud (+DI >= -DI green, -DI > +DI red) */}
        {pane.cloudPolys.map((poly, idx) => (
          <polygon
            key={`dmic_${idx}`}
            points={poly.points}
            fill={poly.type === "bull" ? "#22c55e" : "#f87171"}
            fillOpacity={poly.type === "bull" ? 0.14 : 0.12}
          />
        ))}

        {/* Reference thresholds: 25 (active trend) & 15 (low-ADX compression floor) */}
        <line
          x1={padL}
          y1={pane.y25}
          x2={chartRight}
          y2={pane.y25}
          stroke="#f59e0b"
          strokeWidth={0.6}
          strokeDasharray="3,3"
          opacity={0.45}
        />
        <line
          x1={padL}
          y1={pane.y15}
          x2={chartRight}
          y2={pane.y15}
          stroke={CH_ARIA.textMuted}
          strokeWidth={0.5}
          strokeDasharray="2,3"
          opacity={0.4}
        />

        {/* -DI(13) red dashed, +DI(13) green solid, ADX(8) bold amber */}
        {pane.mdiPath && (
          <path
            d={pane.mdiPath}
            fill="none"
            stroke="#f87171"
            strokeWidth={1.0}
            strokeDasharray="2.5,2.5"
            opacity={0.8}
          />
        )}
        {pane.pdiPath && (
          <path
            d={pane.pdiPath}
            fill="none"
            stroke="#22c55e"
            strokeWidth={1.35}
            opacity={0.95}
          />
        )}
        {pane.adxPath && (
          <path
            d={pane.adxPath}
            fill="none"
            stroke="#f59e0b"
            strokeWidth={1.9}
            strokeLinejoin="round"
            opacity={0.98}
          />
        )}

        {/* Latest ADX marker dot + right-axis value labels */}
        {pane.lastX != null && liveAdxY != null && (
          <circle
            cx={pane.lastX}
            cy={liveAdxY}
            r={2.4}
            fill="#f59e0b"
            stroke={CH_ARIA.bg}
            strokeWidth={0.7}
          />
        )}
        {!collides25 && (
          <text
            x={chartRight + 4}
            y={pane.y25 + 2.5}
            fontSize={7}
            fill="#f59e0b"
            fontFamily="ui-monospace,monospace"
            opacity={0.75}
          >
            25
          </text>
        )}
        {!collides15 && (
          <text
            x={chartRight + 4}
            y={pane.y15 + 2.5}
            fontSize={7}
            fill={CH_ARIA.textMuted}
            fontFamily="ui-monospace,monospace"
            opacity={0.75}
          >
            15
          </text>
        )}
        {pane.lastAdx != null && liveAdxY != null && (
          <text
            x={chartRight + 4}
            y={liveAdxY + 2.5}
            fontSize={7.4}
            fontWeight={800}
            fill="#f59e0b"
            fontFamily="ui-monospace,monospace"
          >
            {pane.lastAdx.toFixed(1)}
          </text>
        )}

        {/* Labeled ADXpress (XP) & ADXtender (XT) setup markers directly on the DMI(13,8) pane */}
        {(pane.setupMarkers || []).map((m) => {
          const isHovered = hoveredSetup && hoveredSetup.index === m.index;
          const isCoiled = m.status === "COILED";
          const stemY1 = m.pillY < m.adxY ? m.pillY + m.pillH / 2 : m.pillY - m.pillH / 2;
          return (
            <g key={`dmis_${m.index}`} style={{ cursor: "default" }}>
              <title>{m.summary}</title>
              <line
                x1={m.x}
                y1={pane.innerTop}
                x2={m.x}
                y2={pane.bottom - 2}
                stroke={m.color}
                strokeWidth={isHovered ? 0.9 : 0.6}
                strokeDasharray="2,2"
                opacity={isHovered ? 0.55 : 0.24}
                pointerEvents="none"
              />
              <line
                x1={m.x}
                y1={m.adxY}
                x2={m.pillX}
                y2={stemY1}
                stroke={m.color}
                strokeWidth={0.9}
                opacity={0.85}
                pointerEvents="none"
              />
              <circle
                cx={m.x}
                cy={m.adxY}
                r={isHovered ? 3.2 : 2.3}
                fill={m.color}
                stroke={CH_ARIA.bg}
                strokeWidth={0.7}
                pointerEvents="none"
              />
              <rect
                x={m.pillX - m.pillW / 2}
                y={m.pillY - m.pillH / 2}
                width={m.pillW}
                height={m.pillH}
                rx={2.5}
                fill={CH_ARIA.bg}
                fillOpacity={0.94}
                stroke={m.color}
                strokeWidth={isHovered ? 1.25 : 0.85}
                strokeDasharray={isCoiled ? "2,1.5" : undefined}
              />
              <text
                x={m.pillX}
                y={m.pillY + 2.6}
                textAnchor="middle"
                fontSize={7.1}
                fontWeight={800}
                fontFamily="ui-monospace,monospace"
                fill={m.color}
                style={{ userSelect: "none" }}
                pointerEvents="none"
              >
                {m.shortTag}
              </text>
            </g>
          );
        })}

        {/* Hover-synced curve markers */}
        {hX != null && hMdiY != null && (
          <circle cx={hX} cy={hMdiY} r={2} fill="#f87171" stroke={CH_ARIA.bg} strokeWidth={0.6} pointerEvents="none" />
        )}
        {hX != null && hPdiY != null && (
          <circle cx={hX} cy={hPdiY} r={2.2} fill="#22c55e" stroke={CH_ARIA.bg} strokeWidth={0.6} pointerEvents="none" />
        )}
        {hX != null && hAdxY != null && (
          <circle cx={hX} cy={hAdxY} r={2.6} fill="#f59e0b" stroke={CH_ARIA.bg} strokeWidth={0.7} pointerEvents="none" />
        )}

        {/* Live / hover-synced header readout */}
        <text
          x={headerX}
          y={headerY}
          fontSize={7.8}
          fontFamily="ui-monospace,monospace"
          style={{ userSelect: "none" }}
          pointerEvents="none"
        >
          {isDedicated && (
            <tspan fill="#f59e0b" fontWeight={800}>{"DMI(13,8)  "}</tspan>
          )}
          <tspan fill={CH_ARIA.textMuted}>{"ADX "}</tspan>
          <tspan fill={adxColor} fontWeight={800}>
            {dispAdx != null ? dispAdx.toFixed(1) : "—"}
          </tspan>
          {dispRising != null && (
            <tspan fill={dispRising ? "#22c55e" : "#f87171"} fontWeight={800}>
              {dispRising ? "↑" : "↓"}
            </tspan>
          )}
          <tspan fill={CH_ARIA.textMuted}>{"  +DI "}</tspan>
          <tspan fill="#22c55e" fontWeight={700}>
            {dispPdi != null ? dispPdi.toFixed(1) : "—"}
          </tspan>
          <tspan fill={CH_ARIA.textMuted}>{"  -DI "}</tspan>
          <tspan fill="#f87171" fontWeight={700}>
            {dispMdi != null ? dispMdi.toFixed(1) : "—"}
          </tspan>
        </text>

        {/* Active / hovered ADXpress / ADXtender callout or compact XP/XT legend on right */}
        {badgeStr ? (
          <text
            x={chartRight - 6}
            y={headerY}
            textAnchor="end"
            fontSize={7.6}
            fontWeight={800}
            fontFamily="ui-monospace,monospace"
            fill={setupBadge?.color || "#fbbf24"}
            style={{ userSelect: "none" }}
            pointerEvents="none"
          >
            {badgeStr}
          </text>
        ) : (pane.setupMarkers?.length > 0 && (
          <text
            x={chartRight - 6}
            y={headerY}
            textAnchor="end"
            fontSize={7.2}
            fontFamily="ui-monospace,monospace"
            style={{ userSelect: "none" }}
            pointerEvents="none"
          >
            <tspan fill="#22c55e" fontWeight={800}>XP</tspan>
            <tspan fill={CH_ARIA.textMuted}>{" ADXpress  "}</tspan>
            <tspan fill="#38bdf8" fontWeight={800}>XT</tspan>
            <tspan fill={CH_ARIA.textMuted}>{" ADXtender"}</tspan>
          </text>
        ))}
      </g>
    );
  };

  return (
    <div ref={containerRef} style={{ width: "100%", height: "100%", padding: "0 4px" }}>
      <svg ref={svgRef} width={chartData.W} height={chartData.totalH}
        style={{ display: "block", cursor: dragRef.current ? "grabbing" : "grab" }}
        onWheel={handleWheel} onMouseDown={handleMouseDown} onDoubleClick={handleDblClick}
        onMouseMove={(e) => {
          if (dragRef.current) return;
          const rect = svgRef.current?.getBoundingClientRect();
          if (!rect) return;
          const mx = e.clientX - rect.left;
          const i = Math.floor((mx - chartData.padL) / (chartData.bwPx + chartData.gapPx));
          setHoverI(i >= 0 && i < chartData.barCount ? i : null);
        }}
        onMouseLeave={() => setHoverI(null)}>
        <defs>
          <filter id="tpGlow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="1.6" result="b" />
            <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
          <linearGradient id="rsiObGrad" x1="0" y1={chartData.volTop} x2="0" y2={chartData.y60} gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#4ade80" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#4ade80" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="rsiOsGrad" x1="0" y1={chartData.y40} x2="0" y2={chartData.volTop + chartData.volH} gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#f87171" stopOpacity="0" />
            <stop offset="100%" stopColor="#f87171" stopOpacity="0.45" />
          </linearGradient>
        </defs>
        {chartData.xAxisElements}
        {chartData.yAxisElements}
        {chartData.cprElements}
        {chartData.pivotBgElements}
        {chartData.vcsBoxBgEl}
        {chartData.tradeBgElements}
        <line x1={0} y1={chartData.sepY} x2={chartData.chartRight} y2={chartData.sepY} stroke={CH_ARIA.borderLight} strokeWidth={0.5} />
        <line x1={chartData.chartRight} y1={0} x2={chartData.chartRight} y2={chartData.totalH} stroke={CH_ARIA.borderLight} strokeWidth={0.5} />
        {isIntraday ? (
          <>
            {chartData.maEma10 && <polyline points={chartData.maEma10} fill="none" stroke="#38bdf8" strokeWidth={1.25} />}
            {chartData.maEma20 && <polyline points={chartData.maEma20} fill="none" stroke="#fbbf24" strokeWidth={1.25} />}
          </>
        ) : (
          <>
            {chartData.maEma21hi && <polyline points={chartData.maEma21hi} fill="none" stroke="#80808060" strokeWidth={1} />}
            {chartData.maEma21lo && <polyline points={chartData.maEma21lo} fill="none" stroke="#80808060" strokeWidth={1} />}
            {chartData.maEma21close && <polyline points={chartData.maEma21close} fill="none" stroke="#808080" strokeWidth={1.5} />}
            {chartData.maEma10 && <polyline points={chartData.maEma10} fill="none" stroke="#ff828c" strokeWidth={1} />}
            {chartData.maSma50 && <polyline points={chartData.maSma50} fill="none" stroke="#2dd4bf" strokeWidth={1} strokeDasharray="4,2" />}
            {chartData.maEma200 && <polyline points={chartData.maEma200} fill="none" stroke="#8232c8" strokeWidth={1} />}
          </>
        )}
        {chartData.candleElements}
        {chartData.dmiCandleMarkers?.map((cm) => (
          <polygon
            key={cm.key}
            points={`${cm.x},${cm.y - 2.5} ${cm.x - 3.2},${cm.y + 3} ${cm.x + 3.2},${cm.y + 3}`}
            fill={cm.coiled ? "none" : cm.color}
            stroke={cm.color}
            strokeWidth={cm.coiled ? 1 : 0.6}
            opacity={0.92}
          >
            <title>{cm.summary}</title>
          </polygon>
        ))}
        {chartData.orElements}
        {chartData.pivotElements}
        {chartData.guiraoPivotEl}
        {chartData.vcsBoxFgEl}
        {chartData.tradeFgElements}
        {chartData.lastPricePill && (() => {
          const lp = chartData.lastPricePill;
          const pyClamped = Math.max(chartData.padT + 7, Math.min(chartData.padT + chartData.priceH - 7, lp.y));
          return (
            <g pointerEvents="none">
              <line x1={lp.x} y1={lp.y} x2={chartData.chartRight} y2={lp.y}
                stroke={lp.color} strokeWidth={0.75} strokeDasharray="2.5,2.5" opacity={0.55} />
              <rect x={chartData.chartRight + 2} y={pyClamped - 6.5} width={52} height={13} rx={2.5}
                fill={lp.color} opacity={0.96} />
              <text x={chartData.chartRight + 28} y={pyClamped + 2.8} textAnchor="middle"
                fontSize={7.8} fontWeight={800} fill="#ffffff" fontFamily="ui-monospace,monospace">
                {lp.label}
              </text>
            </g>
          );
        })()}
        {chartData.lastDot && (
          <circle cx={chartData.lastDot.x} cy={chartData.lastDot.y} r={2.6} fill={chartData.lastDot.color} filter="url(#tpGlow)">
            <animate attributeName="opacity" values="1;0.35;1" dur="2.2s" repeatCount="indefinite" />
          </circle>
        )}
        {hoverI != null && chartData.barsVis[hoverI] && (() => {
          const b = chartData.barsVis[hoverI];
          const cx = chartData.padL + hoverI * (chartData.bwPx + chartData.gapPx) + chartData.bwPx / 2;
          const cy = chartData.py(b.close);
          const prev = hoverI > 0 ? chartData.barsVis[hoverI - 1] : null;
          const chg = prev && prev.close ? ((b.close / prev.close - 1) * 100) : null;
          const up = chg == null ? b.close >= b.open : chg >= 0;
          const fmtP = (v) => v >= 1000 ? v.toFixed(0) : v >= 100 ? v.toFixed(1) : v.toFixed(2);
          const fmtV = (v) => v >= 1e9 ? (v / 1e9).toFixed(1) + "B" : v >= 1e6 ? (v / 1e6).toFixed(1) + "M" : v >= 1e3 ? (v / 1e3).toFixed(0) + "K" : String(v || 0);
          const tsLabel = isIntraday ? fmtEtBarLabel(b) : (b.date || "");
          const rvPt = isIntraday ? chartData.rvolSlice?.[hoverI] : null;
          const rvTxt = rvPt && rvPt.rvolBar != null
            ? `  RVol ${rvPt.rvolBar.toFixed(1)}x${rvPt.rvolCum != null ? ` Cum ${rvPt.rvolCum.toFixed(1)}x` : ""}`
            : "";
          const vcsPt = !isIntraday && volSubTab === "vcs" ? chartData.vcsSlice?.[hoverI] : null;
          const vcsTxt = vcsPt != null ? `  VCS ${vcsPt.score.toFixed(1)}` : "";
          const burstType = !isIntraday && candleStyle === "burst" ? (chartData.burstVis?.[hoverI] || null) : null;
          const burstTxt = burstType && MOMENTUM_BURST_LABELS[burstType] ? `  [${MOMENTUM_BURST_LABELS[burstType]}]` : "";
          const burstCol = burstType?.startsWith("bull") ? "#34a853" : "#ef4444";
          const tradeHits = !isIntraday ? (chartData.tradeFillsByVisIdx?.[hoverI] || null) : null;
          const tradeHitLead = tradeHits ? (tradeHits.find((h) => h.focused) || tradeHits[0]) : null;
          const tradeTxt = tradeHits?.length
            ? `  |  ${tradeHits.map((h) => h.text).join(" · ")}`
            : "";
          const txt = `${tsLabel}   O ${fmtP(b.open)}  H ${fmtP(b.high)}  L ${fmtP(b.low)}  C ${fmtP(b.close)}${chg != null ? `  ${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%` : ""}  V ${fmtV(b.volume)}${burstTxt}${rvTxt}${vcsTxt}${tradeTxt}`;
          const tw = Math.min(chartData.chartRight - 8, txt.length * 5.1 + 12);
          const left = cx <= chartData.chartRight / 2;
          const bx = left ? Math.min(cx + 10, chartData.chartRight - tw - 4) : Math.max(4, cx - 10 - tw);
          return (
            <g pointerEvents="none">
              <line x1={cx} y1={chartData.padT} x2={cx} y2={chartData.dmiBottomPane ? chartData.dmiBottomPane.bottom : chartData.volTop + chartData.volH} stroke={CH_ARIA.textDim} strokeWidth={0.7} strokeDasharray="3,3" opacity={0.55} />
              <line x1={chartData.padL} y1={cy} x2={chartData.chartRight} y2={cy} stroke={CH_ARIA.textDim} strokeWidth={0.6} strokeDasharray="3,3" opacity={0.4} />
              <circle cx={cx} cy={cy} r={2.6} fill={up ? "#26a69a" : "#f23645"} stroke={CH_ARIA.bg} strokeWidth={0.8} />
              <rect x={bx} y={chartData.padT + 2} width={tw} height={15} rx={3} fill={CH_ARIA.bg} opacity={0.94} stroke={tradeHitLead ? tradeHitLead.color : burstType ? burstCol : CH_ARIA.borderLight} strokeWidth={tradeHitLead || burstType ? 0.9 : 0.6} />
              <text x={bx + 6} y={chartData.padT + 12.5} fontSize={8} fill={CH_ARIA.text} fontFamily="ui-monospace,monospace">
                {tsLabel}   O {fmtP(b.open)}  H {fmtP(b.high)}  L {fmtP(b.low)}  C <tspan fill={up ? "#26a69a" : "#f23645"} fontWeight="700">{fmtP(b.close)}</tspan>{chg != null ? <tspan fill={up ? "#26a69a" : "#f23645"}>{`  ${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%`}</tspan> : null}  V {fmtV(b.volume)}{burstTxt ? <tspan fill={burstCol} fontWeight="800">{burstTxt}</tspan> : null}{rvPt && rvPt.rvolBar != null ? <tspan fill={rvPt.rvolBar >= 2 ? "#22c55e" : "#fb923c"} fontWeight="700">{rvTxt}</tspan> : null}{vcsPt != null ? <tspan fill={vcsPt.color || VCS_COLORS.base} fontWeight="700">{vcsTxt}</tspan> : null}{tradeTxt ? <tspan fill={tradeHitLead?.color || "#38bdf8"} fontWeight="700">{tradeTxt}</tspan> : null}
              </text>
            </g>
          );
        })()}
        {chartData.violMarker && (
          <text x={chartData.violMarker.x} y={chartData.violMarker.y} textAnchor="middle" fontSize={11} style={{ cursor: "default" }}>
            <title>{`Sell-discipline violation — closed below the ${chartData.violMarker.label} (leader cracking support). Ryan's trailing-stop trigger.`}</title>🔻
          </text>
        )}
        {!isIntraday && showRS && chartData.rsLinePts && (
          <>
            {(chartData.divTint || []).map((d, i) => (
              <rect key={`div${i}`} x={d.x0} y={chartData.rsBandTop} width={Math.max(1, d.x1 - d.x0)} height={(chartData.rsBandBot || 0) - (chartData.rsBandTop || 0)} fill={d.type === "bull" ? "#22c55e" : "#f59e0b"} opacity={0.28}>
                <title>{d.type === "bull" ? "Bullish RS divergence — price down/flat while RS rising (relative strength accumulating)" : "Bearish RS divergence — price rising while RS falling (relative strength deteriorating)"}</title>
              </rect>
            ))}
            {chartData.rsPosD && <path d={chartData.rsPosD} fill="#22c55e" opacity={0.22} />}
            {chartData.rsNegD && <path d={chartData.rsNegD} fill="#ef4444" opacity={0.22} />}
            {chartData.rsZeroY != null && <line x1={chartData.padL} y1={chartData.rsZeroY} x2={chartData.chartRight} y2={chartData.rsZeroY} stroke="#3b82f6" strokeWidth={0.6} strokeDasharray="3 3" opacity={0.5} />}
            <polyline points={chartData.rsLinePts} fill="none" stroke="#3b82f6" strokeWidth={1.2} opacity={0.9} filter="url(#tpGlow)" />
            {(chartData.rsCross || []).map((d, i) => (
              <polygon key={`rsx${i}`}
                points={d.up ? `${d.x - 4},${d.y + 9} ${d.x + 4},${d.y + 9} ${d.x},${d.y + 2}` : `${d.x - 4},${d.y - 9} ${d.x + 4},${d.y - 9} ${d.x},${d.y - 2}`}
                fill={d.up ? "#22c55e" : "#f59e0b"} stroke="#0a0a14" strokeWidth={0.8}>
                <title>{d.up ? "RS turn UP — crossed above its 21d trend: entering outperformance" : "RS turn DOWN — crossed below its 21d trend: losing leadership"}</title>
              </polygon>
            ))}
            {chartData.rsDots.map((d, i) => (
              <circle key={`rsd${i}`} cx={d.x} cy={d.y} r={3.4} fill="#ec4899" stroke="#0a0a14" strokeWidth={0.7}>
                <title>RS New High Before Price (RSNHBP) — relative strength leading price, bullish</title>
              </circle>
            ))}
            {chartData.rsLabelY != null && <text x={chartData.padL + 3} y={chartData.rsLabelY - 2} fontSize={7.5} fill="#3b82f6" fontFamily="ui-monospace,monospace" fontWeight={700} opacity={0.85}>RS TREND (÷21d)<title>Mansfield RS: (stock÷SPY) relative to its own 21-day average. Green fill = in an outperformance trend, red = underperforming. ▲/▼ mark the zero-cross turns; pink dots = RS new high before price.</title></text>}
            {rsRating != null && chartData.rsEnd && (() => {
              const w = rsRating >= 100 ? 21 : 16, bx = chartData.rsEnd.x + 3, by = chartData.rsEnd.y - 6;
              return (
                <g>
                  <rect x={bx} y={by} width={w} height={12} rx={2} fill="#0a0a14" stroke={rsRatingColor || "#3b82f6"} strokeWidth={0.8} opacity={0.96}>
                    <title>RS rating (0-100) — relative strength vs the market, same value as the perf bar</title>
                  </rect>
                  <text x={bx + w / 2} y={by + 9} textAnchor="middle" fontSize={8} fontWeight={800} fill={rsRatingColor || "#3b82f6"} fontFamily="ui-monospace,monospace">{rsRating}</text>
                </g>
              );
            })()}
          </>
        )}
        {!isIntraday && (
          <>
            <text x={chartData.padL + 3} y={10} fontSize={8} fontFamily="ui-monospace,monospace" fontWeight={700}
              fill={showRS ? "#3b82f6" : "#4a4a5a"} style={{ cursor: "pointer" }}
              onClick={() => setShowRS((v) => { const n = !v; try { localStorage.setItem("tp-chart-rs", n ? "1" : "0"); } catch {} return n; })}>
              <title>Toggle the IBD-style RS line (stock ÷ SPY)</title>RS
            </text>
            <text
              x={chartData.chartRight + 4}
              y={10}
              fontSize={7.5}
              fontFamily="ui-monospace,monospace"
              fontWeight={800}
              fill={chartData.effectiveLog ? "#38bdf8" : CH_ARIA.textMuted}
              style={{ cursor: onToggleLog ? "pointer" : "default", userSelect: "none" }}
              onMouseDown={(e) => { if (onToggleLog) e.stopPropagation(); }}
              onClick={() => onToggleLog?.()}
            >
              <title>{chartData.effectiveLog ? "Logarithmic price scale (equal % = equal height) — click to switch to Linear" : "Linear price scale — click to switch to Log"}</title>
              {chartData.effectiveLog ? "LOG" : "LIN"}
            </text>
          </>
        )}
        <text
          x={chartData.chartRight + (isIntraday ? 4 : 28)}
          y={10}
          fontSize={7.5}
          fontFamily="ui-monospace,monospace"
          fontWeight={800}
          fill={candleStyle === "burst" ? "#34a853" : candleStyle === "hollow" ? "#26a69a" : CH_ARIA.textMuted}
          style={{ cursor: "pointer", userSelect: "none" }}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => setCandleStyle((prev) => {
            const next = prev === "burst" ? "hollow" : prev === "hollow" ? "solid" : "burst";
            try { localStorage.setItem("tp-chart-candle-style-v2", next); } catch {}
            return next;
          })}
        >
          <title>{candleStyle === "burst"
            ? "Momentum Burst Bars active (4% BO bright green, $0.90 BO emerald, 4% BD deep red, $0.90 BD crimson · Linked EMA10/20 momentum filter · Calm neutral bars) — click for Hollow Candles"
            : candleStyle === "hollow"
              ? "TradingView Hollow Candles active (color = net change vs prior close, hollow = close ≥ open) — click for Solid"
              : "Solid Candles active — click for Momentum Burst Bars"}</title>
          {candleStyle === "burst" ? "MB" : candleStyle === "hollow" ? "HC" : "SOL"}
        </text>
        {volSubTab === "rvol" && isIntraday && chartData.rvolPane && (() => {
          const { padL, chartRight } = chartData;
          const { rvolBarElements, rvolCumPathD, lastCumX, lastCumY, lastCumVal, refLevels } = chartData.rvolPane;
          return (
            <>
              {refLevels.map((rf) => {
                const collidesLive = lastCumY != null && lastCumVal != null && Math.abs(rf.y - lastCumY) < 9;
                return (
                  <g key={`rvref_${rf.label}`}>
                    <line x1={padL} y1={rf.y} x2={chartRight} y2={rf.y}
                      stroke={rf.color} strokeWidth={rf.mult === 1 ? 0.75 : 0.55}
                      strokeDasharray={rf.dash} opacity={rf.opacity} />
                    {!collidesLive && (
                      <text x={chartRight + 4} y={rf.y + 2.5} fontSize={7}
                        fill={rf.color} fontFamily="ui-monospace,monospace" opacity={0.85}>
                        {rf.label}
                      </text>
                    )}
                  </g>
                );
              })}
              {rvolBarElements}
              {rvolCumPathD && (
                <path d={rvolCumPathD} fill="none" stroke="#fb923c" strokeWidth={1.6} opacity={0.95} />
              )}
              {lastCumX != null && lastCumY != null && (
                <>
                  <circle cx={lastCumX} cy={lastCumY} r={2.3} fill="#fb923c" stroke={CH_ARIA.bg} strokeWidth={0.7} />
                  {lastCumVal != null && (
                    <text x={chartRight + 4} y={lastCumY + 2.5} fontSize={7.2} fontWeight={800}
                      fill="#fb923c" fontFamily="ui-monospace,monospace">
                      {lastCumVal.toFixed(1)}x
                    </text>
                  )}
                </>
              )}
            </>
          );
        })()}
        {volSubTab === "vol" && chartData.volTicks?.map((vt, idx) => (
          <g key={`vt_${idx}`} pointerEvents="none">
            <line x1={chartData.padL} y1={vt.y} x2={chartData.chartRight} y2={vt.y}
              stroke={CH_ARIA.border} strokeWidth={0.45} strokeDasharray="2,4" opacity={0.45} />
            <text x={chartData.chartRight + 4} y={vt.y + 2.5} fontSize={7.2}
              fill={CH_ARIA.textMuted} fontFamily="ui-monospace,monospace" opacity={0.85}>
              {vt.label}
            </text>
          </g>
        ))}
        {volSubTab === "vol" && chartData.volElements}
        {volSubTab === "vol" && chartData.volMaPts && <polyline points={chartData.volMaPts} fill="none" stroke="#f59e0b" strokeWidth={1.25} opacity={0.85} />}
        {volSubTab === "rsi" && (() => {
          const { volTop, volH, chartRight, padL, rsiPathD, lastRsiX, lastRsiY, lastRsi } = chartData;
          const yRef = (v) => volTop + (1 - v / 100) * volH;
          const rsiColor = lastRsi >= 60 ? "#f87171" : lastRsi <= 40 ? "#4ade80" : "#60a5fa";
          return (
            <>
              {chartData.rsiOverboughtPathD && <path d={chartData.rsiOverboughtPathD} fill="url(#rsiObGrad)" />}
              {chartData.rsiOversoldPathD && <path d={chartData.rsiOversoldPathD} fill="url(#rsiOsGrad)" />}
              <line x1={padL} y1={yRef(60)} x2={chartRight} y2={yRef(60)} stroke="#f87171" strokeWidth={0.5} strokeDasharray="3,2" opacity={0.35} />
              <line x1={padL} y1={yRef(50)} x2={chartRight} y2={yRef(50)} stroke="#3a3a4a" strokeWidth={0.5} strokeDasharray="2,3" />
              <line x1={padL} y1={yRef(40)} x2={chartRight} y2={yRef(40)} stroke="#4ade80" strokeWidth={0.5} strokeDasharray="3,2" opacity={0.35} />
              {rsiPathD && <path d={rsiPathD} fill="none" stroke={rsiColor} strokeWidth={1.5} />}
              {lastRsiX != null && <circle cx={lastRsiX} cy={lastRsiY} r={2} fill={rsiColor} />}
              <text x={chartRight + 4} y={yRef(60) + 3} fontSize={7} fill="#f87171" fontFamily="ui-monospace,monospace" opacity={0.7}>60</text>
              <text x={chartRight + 4} y={yRef(50) + 3} fontSize={7} fill="#6a6a7a" fontFamily="ui-monospace,monospace">50</text>
              <text x={chartRight + 4} y={yRef(40) + 3} fontSize={7} fill="#4ade80" fontFamily="ui-monospace,monospace" opacity={0.7}>40</text>
              {lastRsi != null && <text x={chartRight + 4} y={lastRsiY + 3} fontSize={7} fontWeight={700} fill={rsiColor} fontFamily="ui-monospace,monospace">{lastRsi.toFixed(0)}</text>}
            </>
          );
        })()}
        {volSubTab === "dmi" && chartData.dmiSubPane && renderDmiPane(chartData.dmiSubPane, false)}
        {!isIntraday && volSubTab === "vcs" && chartData.vcsPane && (() => {
          const { padL, chartRight, volTop, volH } = chartData;
          const { vcsBarElements, y80, y60, y0, lastVcsScore, lastVcsY, lastVcsColor } = chartData.vcsPane;
          const pillY = lastVcsY != null ? Math.max(volTop + 6.5, Math.min(volTop + volH - 6.5, lastVcsY)) : null;
          const collides = (ry) => pillY != null && Math.abs(ry - pillY) < 10;
          const pillTextColor = lastVcsColor === VCS_COLORS.high ? "#06120c" : "#ffffff";
          return (
            <>
              <line x1={padL} y1={y80} x2={chartRight} y2={y80}
                stroke={VCS_COLORS.high} strokeWidth={0.7} strokeDasharray="2,3" opacity={0.38} />
              <line x1={padL} y1={y60} x2={chartRight} y2={y60}
                stroke="#94a3b8" strokeWidth={0.7} strokeDasharray="2,3" opacity={0.55} />
              {vcsBarElements}
              {!collides(y80) && (
                <text x={chartRight + 4} y={y80 + 2.5} fontSize={7}
                  fill={VCS_COLORS.high} fontFamily="ui-monospace,monospace" opacity={0.78}>
                  80
                </text>
              )}
              {!collides(y60) && (
                <text x={chartRight + 4} y={y60 + 2.5} fontSize={7}
                  fill="#94a3b8" fontFamily="ui-monospace,monospace" opacity={0.85}>
                  60
                </text>
              )}
              {!collides(y0 - 3) && (
                <text x={chartRight + 4} y={y0 - 1} fontSize={7}
                  fill={CH_ARIA.textMuted} fontFamily="ui-monospace,monospace" opacity={0.7}>
                  0
                </text>
              )}
              {lastVcsScore != null && pillY != null && (
                <g>
                  <rect x={chartRight + 2} y={pillY - 6} width={34} height={12} rx={2.5}
                    fill={lastVcsColor} opacity={0.96} />
                  <text x={chartRight + 19} y={pillY + 2.6} textAnchor="middle" fontSize={7.2} fontWeight={800}
                    fill={pillTextColor} fontFamily="ui-monospace,monospace">
                    {lastVcsScore.toFixed(1)}
                  </text>
                </g>
              )}
            </>
          );
        })()}
        {chartData.dmiBottomPane && renderDmiPane(chartData.dmiBottomPane, true)}
        {/* Indicator pane tab toggles (RVol@T on 30m + Vol + RSI + DMI + VCS on D/W) */}
        {isIntraday && (
          <text x={4} y={chartData.sepY + 11} fontSize={8} fontFamily="ui-monospace,monospace" fontWeight={700}
            fill={volSubTab === "rvol" ? "#fb923c" : "#4a4a5a"}
            style={{ cursor: "pointer", userSelect: "none" }}
            onMouseDown={(e) => { e.stopPropagation(); setVolSubTab("rvol"); }}>
            <title>RVol at Time of Day (log2 scale centered on 1×): per-bar columns + orange cumulative RVol line vs prior 20 sessions</title>
            RVol@T
          </text>
        )}
        <text x={isIntraday ? 44 : 4} y={chartData.sepY + 11} fontSize={8} fontFamily="ui-monospace,monospace" fontWeight={700}
          fill={volSubTab === "vol" ? "#0d9163" : "#4a4a5a"}
          style={{ cursor: "pointer", userSelect: "none" }}
          onMouseDown={(e) => { e.stopPropagation(); setVolSubTab("vol"); }}>Vol</text>
        <text x={isIntraday ? 66 : 26} y={chartData.sepY + 11} fontSize={8} fontFamily="ui-monospace,monospace" fontWeight={700}
          fill={volSubTab === "rsi" ? "#60a5fa" : "#4a4a5a"}
          style={{ cursor: "pointer", userSelect: "none" }}
          onMouseDown={(e) => { e.stopPropagation(); setVolSubTab("rsi"); }}>RSI</text>
        {precomputed?.dmiSeries && (
          <text x={isIntraday ? 88 : 48} y={chartData.sepY + 11} fontSize={8} fontFamily="ui-monospace,monospace" fontWeight={700}
            fill={volSubTab === "dmi" ? "#f59e0b" : "#4a4a5a"}
            style={{ cursor: "pointer", userSelect: "none" }}
            onMouseDown={(e) => { e.stopPropagation(); setVolSubTab("dmi"); }}>
            <title>Dr. Charles Schaap DMI(13, 8) + ADX: shaded +DI/-DI directional cloud, bold amber ADX, 15/25 trend thresholds</title>
            DMI
          </text>
        )}
        {!isIntraday && (() => {
          const latestScore = precomputed?.vcsLatest?.ok ? precomputed.vcsLatest.score : null;
          const vcsBtnFill = volSubTab === "vcs"
            ? (latestScore != null && latestScore >= 80
                ? VCS_COLORS.high
                : latestScore != null && latestScore >= 60
                  ? VCS_COLORS.low
                  : "#38bdf8")
            : "#4a4a5a";
          return (
            <text x={precomputed?.dmiSeries ? 70 : 48} y={chartData.sepY + 11} fontSize={8} fontFamily="ui-monospace,monospace" fontWeight={700}
              fill={vcsBtnFill}
              style={{ cursor: "pointer", userSelect: "none" }}
              onMouseDown={(e) => { e.stopPropagation(); setVolSubTab("vcs"); }}>
              <title>Volatility Contraction Score (0–100): ≥80 Critical (#00E676), 60–80 Developing (#2962FF), &lt;60 Expansion</title>
              VCS
            </text>
          );
        })()}
        {chartData.erMarkers}
        {stopLines.map((sl, i) => {
          if (!sl?.price || sl.price <= 0) return null;
          const pMin = chartData.pMin, pMax = chartData.pMax;
          if (sl.price < pMin || sl.price > pMax) return null;
          const y = chartData.py(sl.price);
          const dash = sl.dotted ? "2,3" : sl.dashed ? "5,3" : undefined;
          return (
            <g key={i}>
              <line x1={chartData.padL} y1={y} x2={chartData.chartRight} y2={y}
                stroke={sl.color} strokeWidth={sl.dotted ? 1.6 : 1.5}
                strokeDasharray={dash} strokeLinecap={sl.dotted ? "round" : undefined} opacity={0.9} />
              <text x={chartData.chartRight + 4} y={y + 3} fontSize={7.5} fill={sl.color}
                fontFamily="ui-monospace,monospace" fontWeight={700}
                style={{ paintOrder: "stroke", stroke: CH_ARIA.bgCard, strokeWidth: 3 }}>
                {sl.label} {sl.price.toFixed(2)}
              </text>
            </g>
          );
        })}
      </svg>
      {/* Legend + zoom info */}
      <div style={{ display: "flex", gap: 10, padding: "2px 8px", fontSize: 8, fontFamily: "monospace", color: "#7a7a8a", flexWrap: "wrap", lineHeight: "14px" }}>
        {isIntraday ? (
          <>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <span style={{ color: "#38bdf8", fontWeight: 700 }}>10E</span>
              <span style={{ color: "#5a5a6a" }}>·</span>
              <span style={{ color: "#fbbf24", fontWeight: 700 }}>20E</span>
              <span style={{ color: "#5a5a6a" }}>·</span>
              <span style={{ color: "#fbbf24", opacity: 0.7 }}>Vol20</span>
            </span>
            {chartData.barCount < chartData.totalBars && (
              <span style={{ color: "#5a5a6a" }} title="Double-click to reset view">
                {chartData.startDate} → {chartData.endDate} · {chartData.barCount} bars
              </span>
            )}
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10, marginLeft: "auto" }}>
              <span style={{ color: "#22d3ee" }}>--- ORH/ORL</span>
              <span style={{ color: "#f59e0b" }}>--- ENT</span>
              <span style={{ color: "#f87171" }}>--- STP</span>
              <span style={{ color: "#34d399" }}>··· 2R</span>
              {showCpr && <span style={{ color: "#a78bfa" }}>▓ CPR</span>}
            </span>
          </>
        ) : (
          <>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
              <span style={{ color: "#ff828c" }}>EMA10</span>
              <span style={{ color: "#808080" }}>EMA21</span>
              <span style={{ color: "#2dd4bf" }}>SMA50</span>
              <span style={{ color: "#8232c8" }}>EMA200</span>
              <span style={{ color: "#fbbf24" }}>Vol MA</span>
            </span>
            {chartData.barCount < chartData.totalBars && (
              <span style={{ color: "#5a5a6a" }} title="Double-click to reset view">
                {chartData.startDate} → {chartData.endDate} · {chartData.barCount}d
              </span>
            )}
            {volSubTab !== "vcs" && precomputed?.vcsLatest?.ok && precomputed.vcsLatest.score >= 60 && (() => {
              const vl = precomputed.vcsLatest;
              const isCrit = vl.score >= 80;
              const pillCol = isCrit ? VCS_COLORS.high : VCS_COLORS.low;
              const pillBg = isCrit ? "rgba(0,230,118,0.12)" : "rgba(41,98,255,0.14)";
              const pillBorder = isCrit ? "rgba(0,230,118,0.45)" : "rgba(41,98,255,0.45)";
              const rngStr = vl.range?.pct != null ? ` · Range ${vl.range.pct.toFixed(1)}%` : "";
              const tip = `VCS ${vl.score.toFixed(1)} (${vl.label}) · ${vl.daysTight}d tight · ${vl.isHigherLow ? "HL ✓" : "LL ×0.75"}${rngStr} — click to open VCS sub-pane`;
              return (
                <button
                  type="button"
                  title={tip}
                  onClick={() => setVolSubTab("vcs")}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 3,
                    padding: "0 5px",
                    height: 14,
                    borderRadius: 3,
                    border: `1px solid ${pillBorder}`,
                    background: pillBg,
                    color: pillCol,
                    fontSize: 8,
                    fontWeight: 800,
                    fontFamily: "ui-monospace,monospace",
                    cursor: "pointer",
                    lineHeight: "12px",
                  }}
                >
                  VCS {Math.round(vl.score)}
                </button>
              );
            })()}
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10, marginLeft: "auto" }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}><span style={{ width: 8, height: 8, background: "#2563eb", borderRadius: 1, display: "inline-block" }} />PP 10d</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}><span style={{ width: 8, height: 8, background: "#0d9488", borderRadius: 1, display: "inline-block" }} />PP 5d</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}><span style={{ width: 8, height: 8, background: `repeating-linear-gradient(135deg,transparent,transparent 2px,${CH_ARIA.yellow} 2px,${CH_ARIA.yellow} 3px)`, border: `1px solid ${CH_ARIA.yellow}80`, borderRadius: 1, display: "inline-block" }} />+4% BO</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}><span style={{ width: 8, height: 8, background: "repeating-linear-gradient(45deg,transparent,transparent 2px,#f87171 2px,#f87171 3px)", border: "1px solid #f8717180", borderRadius: 1, display: "inline-block" }} />-4% BD</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}><span style={{ width: 8, height: 8, background: CH_ARIA.glass, color: CH_ARIA.yellow, fontSize: 7, fontWeight: 900, textAlign: "center", lineHeight: "8px", fontFamily: "monospace", border: `1px solid ${CH_ARIA.borderLight}`, borderRadius: 1, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>T</span>Tight</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}><span style={{ width: 8, height: 8, background: `radial-gradient(circle,${CH_ARIA.bg === "#f8f9fc" ? "#0f766e" : "#2dd4bf"} 3px,transparent 3px)`, borderRadius: 1, display: "inline-block" }} />Dry-Up</span>
            </span>
          </>
        )}
      </div>
      {isIntraday && volSubTab === "rvol" && rvolAtTime?.summary && (() => {
        const s = rvolAtTime.summary;
        const pctCol = s.cumPctile == null ? "#94a3b8" : s.cumPctile >= 90 ? "#22c55e" : s.cumPctile >= 70 ? "#4ade80" : s.cumPctile <= 20 ? "#f87171" : "#cbd5e1";
        const barPctCol = s.barsAbovePct != null && s.barsAbovePct >= 60 ? "#22c55e" : "#cbd5e1";
        const upCol = s.upVolPct == null ? "#94a3b8" : s.upVolPct >= 60 ? "#22c55e" : s.upVolPct <= 40 ? "#f87171" : "#cbd5e1";
        const udTxt = s.upVolPct == null
          ? "—"
          : s.upDnRatio === Infinity
            ? `all up (100%)`
            : `${s.upDnRatio.toFixed(1)} (${s.upVolPct}%)`;
        return (
          <div style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 10,
            padding: "2px 8px 5px",
            fontSize: 9,
            fontFamily: "ui-monospace,monospace",
            color: "#8a8a9a",
            borderTop: `1px solid ${CH_ARIA.border}`,
          }}>
            <span style={{ color: "#fb923c", fontWeight: 800 }}>RVol@T</span>
            {rvolSurge?.active && (() => {
              const bull = rvolSurge.direction === "bull";
              const col = bull ? "#22c55e" : "#f87171";
              const barsTxt = rvolSurge.barRvols?.length
                ? rvolSurge.barRvols.map((v) => `${v.toFixed(1)}×`).join(" → ")
                : "";
              return (
                <span
                  title={`RVol@T ${bull ? "Bull Surge" : "Bear Distribution"} (${rvolSurge.strength === "strong" ? "STRONG" : "ACTIVE"}${rvolSurge.stepping ? " · stepping" : ""}) · Cum ${rvolSurge.cumPctileLabel} %ile · ${rvolSurge.streak} ${bull ? "green" : "red"} bar${rvolSurge.streak === 1 ? "" : "s"} in 2–4×${barsTxt ? ` (${barsTxt})` : ""}`}
                  style={{
                    color: col,
                    background: bull ? "rgba(34,197,94,0.16)" : "rgba(248,113,113,0.16)",
                    border: `1px solid ${bull ? "rgba(34,197,94,0.55)" : "rgba(248,113,113,0.55)"}`,
                    borderRadius: 3,
                    padding: "0.5px 4px",
                    fontWeight: 800,
                    letterSpacing: 0.2,
                  }}
                >
                  {bull ? "▲" : "▼"} {rvolSurge.streak}b 2–4×{rvolSurge.stepping ? (bull ? " ↗" : " ↘") : ""} {bull ? "SURGE" : "DISTRIB"}
                </span>
              );
            })()}
            <span title="Cumulative volume so far today ÷ average cumulative volume by this time of day">
              Cum <strong style={{ color: "#fb923c" }}>{s.cumRvol != null ? `${s.cumRvol.toFixed(2)}×` : "—"}</strong>
            </span>
            <span title="Latest 30m bar volume ÷ average volume for this 30m time slot">
              Bar <strong style={{ color: CH_ARIA.text }}>{s.barRvol != null ? `${s.barRvol.toFixed(2)}×` : "—"}</strong>
            </span>
            <span title="Session persistence: number of 30m bars today trading ≥ 1.0× normal volume for their time slot">
              Bars ≥1× <strong style={{ color: barPctCol }}>{s.barsAbove}/{s.barsToday}{s.barsAbovePct != null ? ` (${s.barsAbovePct}%)` : ""}</strong>
            </span>
            <span title="Percentile rank of today's cumulative volume by this time vs prior sessions">
              %ile <strong style={{ color: pctCol }}>{s.cumPctileLabel}</strong>
            </span>
            <span title="Up/down volume ratio on today's above-normal (≥1×) 30m bars (share of volume on up bars in parentheses)">
              Up/Dn <strong style={{ color: upCol }}>{udTxt}</strong>
            </span>
            <span title={`Completed prior sessions averaged (target ${s.lookback})`} style={{ marginLeft: "auto" }}>
              Days <strong style={{ color: s.isShort ? "#fbbf24" : "#94a3b8" }}>{s.daysAvg}{s.isShort ? " (short)" : ""}</strong>
            </span>
          </div>
        );
      })()}
      {!isIntraday && volSubTab === "vcs" && chartData.vcsPane && (() => {
        const v = (hoverI != null ? chartData.vcsSlice?.[hoverI] : null) ?? chartData.vcsPane.lastVcs;
        if (!v) return null;
        const zoneLabel = v.zone === "critical" ? "CRITICAL" : v.zone === "developing" ? "DEVELOPING" : "EXPANSION";
        const scoreCol = v.color || VCS_COLORS.base;
        const hlCol = v.isHigherLow ? VCS_COLORS.high : "#f59e0b";
        const fmtR = (val) => (val != null ? `${val.toFixed(2)}×` : "—");
        const fmtP = (val) => (val >= 1000 ? val.toFixed(0) : val >= 100 ? val.toFixed(1) : val.toFixed(2));
        return (
          <div style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 6,
            padding: "2px 8px 5px",
            fontSize: 9,
            fontFamily: "ui-monospace,monospace",
            color: "#8a8a9a",
            borderTop: `1px solid ${CH_ARIA.border}`,
          }}>
            <span style={{ color: scoreCol, fontWeight: 800 }}>
              VCS {v.score.toFixed(1)} {zoneLabel}
            </span>
            <span style={{ opacity: 0.45 }}>·</span>
            <span title="Consecutive sessions with smoothed physics score ≥ 70">
              <strong style={{ color: v.daysTight >= 3 ? CH_ARIA.text : "#94a3b8" }}>{v.daysTight}d</strong> tight
            </span>
            <span style={{ opacity: 0.45 }}>·</span>
            <span
              title={v.isHigherLow
                ? "Higher-low base structure confirmed (13-bar low ≥ prior 63-bar base low)"
                : "Lower-low base structure — 0.75× VCS score penalty applied"}
              style={{ color: hlCol, fontWeight: 700 }}
            >
              {v.isHigherLow ? "HL ✓" : "LL ×0.75"}
            </span>
            <span style={{ opacity: 0.45 }}>·</span>
            <span title="13d True Range SMA ÷ 63d True Range SMA (lower = tighter bars)">
              ATR <strong style={{ color: CH_ARIA.text }}>{fmtR(v.ratioATR)}</strong>
            </span>
            <span style={{ opacity: 0.45 }}>·</span>
            <span title="13d Close StDev ÷ 63d Close StDev (lower = calmer closes)">
              Std <strong style={{ color: CH_ARIA.text }}>{fmtR(v.ratioStd)}</strong>
            </span>
            <span style={{ opacity: 0.45 }}>·</span>
            <span title="5d Volume SMA ÷ 50d Volume SMA (lower = volume dry-up)">
              Vol <strong style={{ color: CH_ARIA.text }}>{fmtR(v.volRatio)}</strong>
            </span>
            <span style={{ opacity: 0.45 }}>·</span>
            <span title="13d Kaufman efficiency ratio (lower = sideways coil, higher = trending penalty)">
              Eff <strong style={{ color: CH_ARIA.text }}>{v.efficiency != null ? v.efficiency.toFixed(2) : "—"}</strong>
            </span>
            {v.rangePct != null && v.rangeLow != null && v.rangeHigh != null && (
              <span
                title={`13-bar consolidation range: $${fmtP(v.rangeLow)} – $${fmtP(v.rangeHigh)}`}
                style={{ marginLeft: "auto" }}
              >
                Rng <strong style={{ color: v.rangePct <= 6 ? VCS_COLORS.high : CH_ARIA.text }}>{v.rangePct.toFixed(1)}%</strong>
              </span>
            )}
          </div>
        );
      })()}
    </div>
  );
}
