// ──────────────────────────────────────────────────────────────────────────
// Volatility Contraction Score (VCS) — 1-for-1 Port of TradingView Pine v6
// Pure JS (zero React / DOM dependencies).
//
// Measures multi-factor volatility compression (True Range SMA ratio,
// population Close StDev ratio, Volume SMA ratio), penalizes directional
// trending via a Kaufman-style efficiency filter, enforces higher-low base
// structure, smooths physics via EMA-3 (SMA-seeded), and rewards multi-day
// tight persistence.
// ──────────────────────────────────────────────────────────────────────────

export const VCS_DEFAULTS = Object.freeze({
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

export const VCS_COLORS = Object.freeze({
  high: "#00E676", // >= thHigh: Critical compression
  low: "#2962FF",  // >= thLow && < thHigh: Developing setup
  base: "#787B86", // < thLow: Expansion phase
});

function toFinite(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toFinitePos(v) {
  const n = toFinite(v);
  return n != null && n > 0 ? n : null;
}

function resolveInt(val, fallback, min) {
  const n = toFinite(val);
  if (n == null) return fallback;
  return Math.max(min, Math.floor(n));
}

function resolveNum(val, fallback, min = -Infinity) {
  const n = toFinite(val);
  if (n == null) return fallback;
  return Math.max(min, n);
}

function resolveConfig(opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  return {
    lenShort: resolveInt(o.lenShort, VCS_DEFAULTS.lenShort, 3),
    lenLong: resolveInt(o.lenLong, VCS_DEFAULTS.lenLong, 20),
    lenVol: resolveInt(o.lenVol, VCS_DEFAULTS.lenVol, 10),
    volShortLen: resolveInt(o.volShortLen, VCS_DEFAULTS.volShortLen, 1),
    sensitivity: resolveNum(o.sensitivity, VCS_DEFAULTS.sensitivity, 0),
    trendPenaltyWeight: resolveNum(o.trendPenaltyWeight, VCS_DEFAULTS.trendPenaltyWeight, 0),
    hlLookback: resolveInt(o.hlLookback, VCS_DEFAULTS.hlLookback, 1),
    penaltyFactor: resolveNum(o.penaltyFactor, VCS_DEFAULTS.penaltyFactor, 0),
    bonusMax: resolveNum(o.bonusMax, VCS_DEFAULTS.bonusMax, 0),
    smoothLen: resolveInt(o.smoothLen, VCS_DEFAULTS.smoothLen, 1),
    tightThreshold: resolveNum(o.tightThreshold, VCS_DEFAULTS.tightThreshold, 0),
    thHigh: resolveNum(o.thHigh, VCS_DEFAULTS.thHigh, 0),
    thLow: resolveNum(o.thLow, VCS_DEFAULTS.thLow, 0),
  };
}

function emptyBar() {
  return {
    score: 0,
    zone: "expansion",
    color: VCS_COLORS.base,
    daysTight: 0,
    isHigherLow: true,
    ratioATR: null,
    ratioStd: null,
    volRatio: null,
    efficiency: null,
    trendFactor: null,
    physicsScore: null,
    smoothPhysics: null,
    consistencyScore: 0,
    rangeHigh: null,
    rangeLow: null,
    rangePct: null,
    lowBase: 0,
  };
}

/**
 * Exact population standard deviation over `arr[endIdx - len + 1 .. endIdx]`,
 * matching Pine Script `ta.stdev(source, length)`.
 */
function stdevPopWindow(arr, prefixSum, endIdx, len) {
  if (len <= 1) return 0;
  const startIdx = endIdx - len + 1;
  const mean = (prefixSum[endIdx + 1] - prefixSum[startIdx]) / len;
  let sumSq = 0;
  for (let k = startIdx; k <= endIdx; k++) {
    const d = arr[k] - mean;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / len);
}

/**
 * Classify a VCS score into its compression zone, labels, and color.
 * @param {number} score
 * @param {{ thHigh?: number, thLow?: number }} [thresholds]
 * @returns {{ zone: "critical"|"developing"|"expansion", label: "CRITICAL"|"DEVELOPING"|"EXPANSION", shortLabel: "CRIT"|"DEV"|"EXP", color: string }}
 */
export function classifyVcsZone(score, thresholds = VCS_DEFAULTS) {
  const thHigh = resolveNum(thresholds?.thHigh, VCS_DEFAULTS.thHigh, 0);
  const thLow = resolveNum(thresholds?.thLow, VCS_DEFAULTS.thLow, 0);
  const s = toFinite(score) ?? 0;

  if (s >= thHigh) {
    return {
      zone: "critical",
      label: "CRITICAL",
      shortLabel: "CRIT",
      color: VCS_COLORS.high,
    };
  }
  if (s >= thLow) {
    return {
      zone: "developing",
      label: "DEVELOPING",
      shortLabel: "DEV",
      color: VCS_COLORS.low,
    };
  }
  return {
    zone: "expansion",
    label: "EXPANSION",
    shortLabel: "EXP",
    color: VCS_COLORS.base,
  };
}

/**
 * Compute the bar-by-bar Volatility Contraction Score (VCS) series aligned
 * 1-for-1 with the input OHLCV array.
 *
 * Accepts standard `{ open, high, low, close, volume }` or shorthand
 * `{ o, h, l, c, v }` bar objects.
 *
 * @param {Array<object>} ohlc
 * @param {Partial<typeof VCS_DEFAULTS>} [opts]
 * @returns {Array<object>}
 */
export function computeVcsSeries(ohlc, opts = {}) {
  if (!Array.isArray(ohlc) || ohlc.length === 0) return [];

  const cfg = resolveConfig(opts);
  const n = ohlc.length;
  const out = new Array(n);

  // Compact arrays for valid bars (equal to `i` when all bars are valid)
  const highArr = new Float64Array(n);
  const lowArr = new Float64Array(n);
  const closeArr = new Float64Array(n);
  const volArr = new Float64Array(n);
  const trArr = new Float64Array(n);

  // Prefix sums for O(1) window sums
  const prefixTR = new Float64Array(n + 1);
  const prefixVol = new Float64Array(n + 1);
  const prefixClose = new Float64Array(n + 1);

  // Monotonic deques (index buffers) for O(1) amortized sliding min/max
  const maxHighQ = new Int32Array(n);
  let maxHighHead = 0;
  let maxHighTail = 0;

  const minLowQ = new Int32Array(n);
  let minLowHead = 0;
  let minLowTail = 0;

  const baseLowQ = new Int32Array(n);
  let baseLowHead = 0;
  let baseLowTail = 0;

  const alpha = 2 / (cfg.smoothLen + 1);
  const weightPhysics = (100.0 - cfg.bonusMax) / 100.0;

  let m = 0; // valid bar index
  let prevClose = null;
  let validPhysicsCount = 0;
  let emaSeedSum = 0;
  let emaVal = 0;
  let prevDaysTight = 0;

  for (let i = 0; i < n; i++) {
    const b = ohlc[i];
    const rawH = b ? toFinite(b.high ?? b.h) : null;
    const rawL = b ? toFinite(b.low ?? b.l) : null;
    const rawC = b ? toFinite(b.close ?? b.c) : null;
    const rawV = b ? toFinite(b.volume ?? b.v) : null;

    let c = rawC;
    if (c == null) {
      if (rawH != null && rawL != null) c = (rawH + rawL) / 2;
      else if (prevClose != null) c = prevClose;
    }

    // Leading invalid bar with no price reference yet — emit safe neutral bar
    if (c == null) {
      out[i] = emptyBar();
      continue;
    }

    let h = rawH != null ? rawH : c;
    let l = rawL != null ? rawL : c;
    if (h < l) {
      const tmp = h;
      h = l;
      l = tmp;
    }
    const v = rawV != null && rawV >= 0 ? rawV : 0;

    highArr[m] = h;
    lowArr[m] = l;
    closeArr[m] = c;
    volArr[m] = v;

    // 1. Adaptive window lengths
    const barCount = m + 1;
    const lenLong = Math.min(barCount, cfg.lenLong);
    const lenShort = Math.min(barCount, cfg.lenShort);
    const lenVol = Math.min(barCount, cfg.lenVol);

    // 2. True Range (ta.tr(true))
    const tr =
      m === 0
        ? h - l
        : Math.max(h - l, Math.abs(h - closeArr[m - 1]), Math.abs(l - closeArr[m - 1]));
    trArr[m] = tr;

    prefixTR[m + 1] = prefixTR[m] + tr;
    prefixVol[m + 1] = prefixVol[m] + v;
    prefixClose[m + 1] = prefixClose[m] + c;

    // 3. A. Price Compression (SMA base)
    const trShortSum = prefixTR[m + 1] - prefixTR[m + 1 - lenShort];
    const trShort = trShortSum / lenShort;
    const trLongAvg = (prefixTR[m + 1] - prefixTR[m + 1 - lenLong]) / lenLong;
    const ratioATR = trShort / Math.max(trLongAvg, 1e-6);

    // 4. B. Price Stability (population StDev)
    const stdShort = stdevPopWindow(closeArr, prefixClose, m, lenShort);
    const stdLongAvg = stdevPopWindow(closeArr, prefixClose, m, lenLong);
    const ratioStd = stdShort / Math.max(stdLongAvg, 1e-6);

    // 5. C. Volume Contraction
    const volAvg = (prefixVol[m + 1] - prefixVol[m + 1 - lenVol]) / lenVol;
    const volShortAvg =
      m >= cfg.volShortLen - 1
        ? (prefixVol[m + 1] - prefixVol[m + 1 - cfg.volShortLen]) / cfg.volShortLen
        : null;
    const volRatio = volShortAvg != null ? volShortAvg / Math.max(volAvg, 1.0) : null;

    // 6. D. Efficiency Filter (Kaufman-style)
    let efficiency = null;
    let trendFactor = null;
    if (m >= cfg.lenShort) {
      const netChange = Math.abs(c - closeArr[m - lenShort]);
      const totalTravel = trShortSum;
      efficiency = netChange / Math.max(totalTravel, 1e-6);
      trendFactor = Math.max(0.0, 1.0 - efficiency * cfg.trendPenaltyWeight);
    }

    // 7. E. Structure Check (Higher Low) & Short-Window Consolidation Range
    const shortStart = m - lenShort + 1;

    // Sliding max of high over [shortStart .. m]
    while (maxHighHead < maxHighTail && maxHighQ[maxHighHead] < shortStart) maxHighHead++;
    while (maxHighTail > maxHighHead && highArr[maxHighQ[maxHighTail - 1]] <= h) maxHighTail--;
    maxHighQ[maxHighTail++] = m;
    const rangeHigh = highArr[maxHighQ[maxHighHead]];

    // Sliding min of low over [shortStart .. m]
    while (minLowHead < minLowTail && minLowQ[minLowHead] < shortStart) minLowHead++;
    while (minLowTail > minLowHead && lowArr[minLowQ[minLowTail - 1]] >= l) minLowTail--;
    minLowQ[minLowTail++] = m;
    const lowRecent = lowArr[minLowQ[minLowHead]];
    const rangeLow = lowRecent;

    const barsBeforeShort = barCount - cfg.lenShort;
    const hasHistory = barsBeforeShort > 0;
    let lowBase = 0;
    let isHigherLow = true;

    if (hasHistory) {
      const baseEnd = m - cfg.lenShort;
      const baseStart = Math.max(0, baseEnd - cfg.hlLookback + 1);
      const baseLowVal = lowArr[baseEnd];

      while (baseLowHead < baseLowTail && baseLowQ[baseLowHead] < baseStart) baseLowHead++;
      while (baseLowTail > baseLowHead && lowArr[baseLowQ[baseLowTail - 1]] >= baseLowVal) {
        baseLowTail--;
      }
      baseLowQ[baseLowTail++] = baseEnd;

      lowBase = lowArr[baseLowQ[baseLowHead]];
      isHigherLow = lowRecent >= lowBase;
    }

    // 8. Score Calculation
    const sAtr = Math.max(0.0, 1.0 - (ratioATR ?? 1.0)) * cfg.sensitivity;
    const sStd = Math.max(0.0, 1.0 - (ratioStd ?? 1.0)) * cfg.sensitivity;
    const sVol = Math.max(0.0, 1.0 - (volRatio ?? 1.0));
    const rawScore = sAtr * 0.4 + sStd * 0.4 + sVol * 0.2;

    let physicsScore = null;
    let smoothPhysics = null;

    if (trendFactor != null) {
      const filteredScore = rawScore * trendFactor;
      physicsScore = Math.min(100, filteredScore * 100);

      validPhysicsCount++;
      if (validPhysicsCount < cfg.smoothLen) {
        emaSeedSum += physicsScore;
      } else if (validPhysicsCount === cfg.smoothLen) {
        emaSeedSum += physicsScore;
        emaVal = emaSeedSum / cfg.smoothLen;
        smoothPhysics = emaVal;
      } else {
        emaVal = alpha * physicsScore + (1 - alpha) * emaVal;
        smoothPhysics = emaVal;
      }
    }

    // 9. Final Output
    const isTight = smoothPhysics != null && smoothPhysics >= cfg.tightThreshold;
    const daysTight = isTight ? prevDaysTight + 1 : 0;
    prevDaysTight = daysTight;

    const weightedPhysicsScore = smoothPhysics != null ? smoothPhysics * weightPhysics : null;
    const consistencyScore = Math.min(cfg.bonusMax, daysTight);
    const totalScore =
      weightedPhysicsScore != null ? weightedPhysicsScore + consistencyScore : null;
    const rawFinal =
      totalScore != null ? (isHigherLow ? totalScore : totalScore * cfg.penaltyFactor) : 0.0;
    const score = Number.isFinite(rawFinal) ? +Math.max(0, Math.min(100, rawFinal)).toFixed(2) : 0;

    const zoneInfo = classifyVcsZone(score, cfg);
    const rangePct =
      rangeLow > 0 ? +(((rangeHigh - rangeLow) / rangeLow) * 100).toFixed(2) : null;

    out[i] = {
      score,
      zone: zoneInfo.zone,
      color: zoneInfo.color,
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
      rangeLow,
      rangePct,
      lowBase,
    };

    prevClose = c;
    m++;
  }

  return out;
}

/**
 * Analyze the latest VCS state of an OHLCV series, with optional live intraday
 * price and ZVR (Zanger Volume Ratio) for breakout & confirmation detection.
 *
 * @param {Array<object>} ohlc
 * @param {{ livePrice?: number|null, liveZvr?: number|null, opts?: Partial<typeof VCS_DEFAULTS> }} [params]
 */
export function analyzeVcsLatest(ohlc, { livePrice = null, liveZvr = null, opts = {} } = {}) {
  const cfg = resolveConfig(opts);
  const series = computeVcsSeries(ohlc, cfg);
  const barCount = series.length;

  if (barCount === 0) {
    const emptyZone = classifyVcsZone(0, cfg);
    return {
      ok: false,
      score: 0,
      prevScore: null,
      delta: null,
      zone: emptyZone.zone,
      label: emptyZone.label,
      shortLabel: emptyZone.shortLabel,
      color: emptyZone.color,
      daysTight: 0,
      isHigherLow: true,
      components: {
        ratioATR: null,
        ratioStd: null,
        volRatio: null,
        efficiency: null,
        trendFactor: null,
        physicsScore: null,
        smoothPhysics: null,
        consistencyScore: 0,
      },
      range: {
        high: null,
        low: null,
        pct: null,
        distToBreakoutPct: null,
        breakingOut: false,
        breakoutConfirmed: false,
      },
      barCount: 0,
      series: [],
    };
  }

  const latest = series[barCount - 1];
  const prev = barCount >= 2 ? series[barCount - 2] : null;
  const ok = latest.smoothPhysics != null;
  const score = latest.score;
  const prevScore = prev ? prev.score : null;
  const delta = prevScore != null ? +(score - prevScore).toFixed(2) : null;
  const zoneInfo = classifyVcsZone(score, cfg);

  // Determine effective price (live intraday price falls back to last valid close)
  let lastClose = null;
  for (let i = ohlc.length - 1; i >= 0; i--) {
    const b = ohlc[i];
    if (!b) continue;
    const c = toFinitePos(b.close ?? b.c);
    if (c != null) {
      lastClose = c;
      break;
    }
    const h = toFinitePos(b.high ?? b.h);
    const l = toFinitePos(b.low ?? b.l);
    if (h != null && l != null) {
      lastClose = (h + l) / 2;
      break;
    }
  }
  const effPrice = toFinitePos(livePrice) ?? lastClose;

  const rangeHigh = latest.rangeHigh;
  const rangeLow = latest.rangeLow;
  const rangePct = latest.rangePct;

  const distToBreakoutPct =
    rangeHigh != null && effPrice != null && effPrice > 0
      ? +(((rangeHigh - effPrice) / effPrice) * 100).toFixed(2)
      : null;

  const breakingOut = Boolean(
    rangeHigh != null &&
      effPrice != null &&
      (effPrice > rangeHigh ||
        (effPrice >= rangeHigh * 0.999 &&
          ((prevScore ?? 0) >= cfg.thLow || score >= cfg.thLow)))
  );

  const effZvr = toFinite(liveZvr) ?? 0;
  const breakoutConfirmed = breakingOut && effZvr >= 1.5;

  return {
    ok,
    score,
    prevScore,
    delta,
    zone: zoneInfo.zone,
    label: zoneInfo.label,
    shortLabel: zoneInfo.shortLabel,
    color: zoneInfo.color,
    daysTight: latest.daysTight,
    isHigherLow: latest.isHigherLow,
    components: {
      ratioATR: latest.ratioATR,
      ratioStd: latest.ratioStd,
      volRatio: latest.volRatio,
      efficiency: latest.efficiency,
      trendFactor: latest.trendFactor,
      physicsScore: latest.physicsScore,
      smoothPhysics: latest.smoothPhysics,
      consistencyScore: latest.consistencyScore,
    },
    range: {
      high: rangeHigh,
      low: rangeLow,
      pct: rangePct,
      distToBreakoutPct,
      breakingOut,
      breakoutConfirmed,
    },
    barCount,
    series,
  };
}

/**
 * Score and badge a VCS candidate for Scanner & Playbook sorting.
 * Rewards high VCS (80+), higher-low structure, multi-day tight persistence,
 * breakout confirmation on ZVR >= 1.5x, high RS, and tight consolidation range.
 *
 * @param {ReturnType<typeof analyzeVcsLatest>|null} vcs
 * @param {object|null} [stock]
 * @param {object|null} [quote]
 * @param {number|null} [zvr]
 * @returns {{ rankScore: number, badge: string, tone: string, actionable: boolean }}
 */
export function scoreVcsCandidate(vcs, stock = null, quote = null, zvr = null) {
  if (!vcs || !vcs.ok) {
    return {
      rankScore: 0,
      badge: "N/A",
      tone: "muted",
      actionable: false,
    };
  }

  const score = toFinite(vcs.score) ?? 0;
  const prevScore = toFinite(vcs.prevScore) ?? 0;
  const daysTight = toFinite(vcs.daysTight) ?? 0;
  const isHigherLow = Boolean(vcs.isHigherLow);
  const range = vcs.range || {};
  const breakingOut = Boolean(range.breakingOut);
  const distToBo = toFinite(range.distToBreakoutPct);
  const rangePct = toFinite(range.pct);

  const effZvr =
    toFinitePos(zvr) ??
    toFinitePos(quote?.zvr) ??
    toFinitePos(stock?.rel_volume) ??
    0;
  const breakoutConfirmed = Boolean(range.breakoutConfirmed) || (breakingOut && effZvr >= 1.5);

  const rs = toFinite(stock?.rs_rank ?? stock?.rs);
  const actionable = score >= 60 || (prevScore >= 75 && breakingOut);

  // Preserve prior coil strength when a stock breaks out and begins expanding
  const effectiveVcs = breakingOut ? Math.max(score, prevScore * 0.95) : score;

  // 1. Base VCS compression (up to 51 pts)
  let raw = effectiveVcs * 0.45;
  if (effectiveVcs >= 80) raw += 6;
  else if (effectiveVcs >= 60) raw += 2;

  // 2. Higher-low structural integrity (+8 / -6 pts)
  raw += isHigherLow ? 8 : -6;

  // 3. Persistence daysTight bonus (up to 10 pts)
  raw += Math.min(10, Math.max(0, daysTight) * 1.25);

  // 4. Breakout & ZVR confirmation (up to 16 pts)
  if (breakoutConfirmed) {
    raw += 16;
  } else if (breakingOut) {
    raw += 8;
  } else if (distToBo != null && distToBo >= 0 && distToBo <= 2.5) {
    raw += 4;
  }

  // 5. Relative strength quality (up to 10 pts)
  if (rs != null) {
    if (rs >= 95) raw += 10;
    else if (rs >= 90) raw += 8;
    else if (rs >= 80) raw += 5;
    else if (rs >= 70) raw += 2;
  }

  // 6. Tight consolidation range (up to 6 pts)
  if (rangePct != null && rangePct > 0) {
    if (rangePct <= 5) raw += 6;
    else if (rangePct <= 8) raw += 4;
    else if (rangePct <= 12) raw += 2;
  }

  const rankScore = +Math.max(0, Math.min(100, raw)).toFixed(1);

  let badge = "EXPANSION";
  let tone = "muted";

  if (breakoutConfirmed) {
    badge = "BO CONFIRMED";
    tone = "green";
  } else if (breakingOut && actionable) {
    badge = "BREAKOUT";
    tone = "green";
  } else if (score >= 80 && isHigherLow) {
    badge = "CRITICAL";
    tone = "green";
  } else if (score >= 80 && !isHigherLow) {
    badge = "CRIT LL";
    tone = "amber";
  } else if (score >= 60) {
    badge = "DEVELOPING";
    tone = "cyan";
  }

  return {
    rankScore,
    badge,
    tone,
    actionable,
  };
}
