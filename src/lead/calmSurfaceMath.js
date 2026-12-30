// Pure math engine for the Calm Options Volatility Surface & Equalizer Payoff visualizer.
// DOM-free so every calculation (color ramps, Greeks backfill, single/spread/campaign
// payoffs, skew smile, term structure, and drag-spread selection) is unit-tested in Node.

import { RISK_FREE_RATE, bsGreeks, computeYangZhangHv20, hvFromAdr } from "./optionsMath.js";

function toNum(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function toPos(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

/**
 * Resolve 20-day annualized realized volatility as a decimal (e.g. 0.36 for 36%).
 * Prefers Yang-Zhang OHLC estimator; falls back to ADR20-derived Parkinson estimate.
 */
export function resolveRealizedVol(bars, adr20 = null) {
  const yzPct = computeYangZhangHv20(bars, { window: 20 });
  if (yzPct != null && yzPct > 2 && yzPct < 300) {
    return round3(yzPct / 100);
  }
  const adrHv = hvFromAdr(adr20);
  if (adrHv != null && adrHv > 0.02 && adrHv < 3) {
    return round3(adrHv);
  }
  return null;
}

/**
 * Pick the primary contract side at strike `k` (OTM side: put below spot, call at/above spot),
 * falling back to whichever side exists, and backfilling Black-Scholes Greeks when absent.
 */
export function resolveSurfaceContract(cell, { spot, dte, fallbackIv = 0.45, forcedSide = null } = {}) {
  if (!cell) return null;
  const k = toPos(cell.k);
  const effSpot = toPos(spot);
  if (!k || !effSpot) return null;

  const preferredSide = forcedSide || (k < effSpot ? "put" : "call");
  const primary = preferredSide === "put" ? cell.p : cell.c;
  const alt = preferredSide === "put" ? cell.c : cell.p;
  const raw = primary || alt;
  const side = primary ? preferredSide : preferredSide === "put" ? "call" : "put";
  if (!raw) return null;

  const iv = toPos(raw.iv) ?? toPos(fallbackIv) ?? 0.45;
  const T = Math.max(1, toNum(dte) ?? 28) / 365;
  const needsBs = raw.d == null || raw.t == null || raw.v == null;
  const bs = needsBs ? bsGreeks(effSpot, k, T, RISK_FREE_RATE, iv, side) : null;

  const delta = toNum(raw.d) ?? bs.delta;
  const theta = toNum(raw.t) ?? bs.theta;
  const vega = toNum(raw.v) ?? bs.vega;
  const mid = toNum(raw.mid) ?? 0;

  return {
    strike: k,
    side,
    mid: round2(mid),
    bid: round2(toNum(raw.bid) ?? 0),
    ask: round2(toNum(raw.ask) ?? 0),
    iv: round3(iv),
    ivPct: round1(iv * 100),
    delta: round2(delta),
    theta: round2(theta),
    vega: round2(vega),
    chg: toNum(raw.chg),
    oi: toNum(raw.oi) ?? 0,
    vol: toNum(raw.vol) ?? 0,
  };
}

/**
 * Compute calm dark-mode RGBA fill for a cell in one of three modes:
 *   - "today": Implied Volatility intensity (cool slate -> cobalt -> luminous sky blue)
 *   - "rich":  IV - HV20 (warm amber/copper = rich to sell; cool cerulean = cheap to buy)
 *   - "skew":  IV - Row ATM IV (warm amber = rich skew wing; cool slate/blue = flat/discount)
 */
export function calmCellColor(mode, value, { minIv = 0.2, maxIv = 0.85 } = {}) {
  if (value == null || !Number.isFinite(value)) {
    return "rgba(51, 65, 85, 0.20)";
  }

  if (mode === "rich" || mode === "skew") {
    // value is in vol points (e.g., +8.5 = 8.5 vol pts above HV/ATM, -6.0 = 6.0 pts below)
    const span = mode === "rich" ? 18 : 12;
    const norm = clamp(value / span, -1, 1);
    if (norm >= 0.06) {
      // Warm amber/copper for rich IV / positive skew (premium selling sweet spot)
      const a = 0.24 + norm * 0.68;
      const g = Math.round(145 - norm * 30);
      return `rgba(234, ${g}, 42, ${a.toFixed(3)})`;
    }
    if (norm <= -0.06) {
      // Cool blue for cheap IV / negative skew (protection buying sweet spot)
      const mag = Math.abs(norm);
      const a = 0.24 + mag * 0.68;
      return `rgba(59, 130, 246, ${a.toFixed(3)})`;
    }
    return "rgba(71, 85, 105, 0.38)";
  }

  // Default "today" mode: calm blue IV heatmap
  const denom = Math.max(0.08, maxIv - minIv);
  const t = clamp((value - minIv) / denom, 0, 1);
  const r = Math.round(30 + t * 38);
  const g = Math.round(64 + t * 88);
  const b = Math.round(138 + t * 112);
  const a = 0.28 + t * 0.66;
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

/**
 * Evaluate a single option or vertical spread across `strikes` for the bottom equalizer bar
 * and 4-metric footer strip (Price/Credit, Delta, Theta, Vega).
 *
 * When dragging across two strikes on the same row:
 *   - If both strikes <= spot (put side): Long lower strike (+), Short higher strike (-) -> Put Credit Spread
 *   - If both strikes >= spot (call side): Long lower strike (+), Short higher strike (-) -> Call Debit Spread
 *     (or if drag went right-to-left on calls, Short lower strike (-) / Long higher strike (+) -> Call Credit Spread)
 */
export function evaluateSurfaceSelection(
  row,
  strikes,
  { spot, colA, colB = null, fallbackIv = 0.45 } = {}
) {
  if (!row || !Array.isArray(strikes) || !strikes.length || !(spot > 0)) return null;
  if (colA == null || colA < 0 || colA >= strikes.length) return null;

  const isSpread = colB != null && colB !== colA && colB >= 0 && colB < strikes.length;

  if (!isSpread) {
    const c = resolveSurfaceContract(row.cells?.[colA], {
      spot,
      dte: row.dte,
      fallbackIv: row.atmIv ?? fallbackIv,
    });
    if (!c) return null;

    const payoffs = strikes.map((px) => {
      const intr = c.side === "put" ? Math.max(0, c.strike - px) : Math.max(0, px - c.strike);
      // Display buyer payoff for single hovered leg (clean standard intuition, matches reference UI)
      return round2(intr - c.mid);
    });

    return {
      kind: "single",
      expDate: row.date,
      dte: row.dte,
      side: c.side,
      title: `${c.strike} ${c.side}`,
      priceLabel: "Price",
      priceValue: c.mid,
      priceFormatted: `$${c.mid.toFixed(2)}`,
      delta: c.delta,
      theta: c.theta,
      vega: c.vega,
      ivPct: c.ivPct,
      strikeA: c.strike,
      strikeB: null,
      colStart: colA,
      colEnd: colA,
      payoffs,
    };
  }

  const loCol = Math.min(colA, colB);
  const hiCol = Math.max(colA, colB);
  const midStrike = (strikes[loCol] + strikes[hiCol]) / 2;
  const side = midStrike < spot ? "put" : "call";

  const cLo = resolveSurfaceContract(row.cells?.[loCol], {
    spot,
    dte: row.dte,
    fallbackIv: row.atmIv ?? fallbackIv,
    forcedSide: side,
  });
  const cHi = resolveSurfaceContract(row.cells?.[hiCol], {
    spot,
    dte: row.dte,
    fallbackIv: row.atmIv ?? fallbackIv,
    forcedSide: side,
  });
  if (!cLo || !cHi) return null;

  // Put side defaults to Put Credit Spread (+lo / -hi) to match Put-Protected Strangle!
  // Call side defaults to Call Credit Spread (-lo / +hi) when dragged right-to-left, or Bull Call Spread (+lo / -hi) left-to-right.
  const isCreditSpread = side === "put" ? true : colA > colB;

  const longLeg = side === "put" ? cLo : isCreditSpread ? cHi : cLo;
  const shortLeg = side === "put" ? cHi : isCreditSpread ? cLo : cHi;

  const net = isCreditSpread
    ? round2(shortLeg.mid - longLeg.mid)
    : round2(longLeg.mid - shortLeg.mid);
  const delta = round2(longLeg.delta - shortLeg.delta);
  const theta = round2(longLeg.theta - shortLeg.theta);
  const vega = round2(longLeg.vega - shortLeg.vega);
  const avgIvPct = round1((longLeg.ivPct + shortLeg.ivPct) / 2);

  const payoffs = strikes.map((px) => {
    const intrLong =
      side === "put" ? Math.max(0, longLeg.strike - px) : Math.max(0, px - longLeg.strike);
    const intrShort =
      side === "put" ? Math.max(0, shortLeg.strike - px) : Math.max(0, px - shortLeg.strike);
    const pnl = (intrLong - longLeg.mid) + (shortLeg.mid - intrShort);
    return round2(pnl);
  });

  return {
    kind: "spread",
    isCreditSpread,
    expDate: row.date,
    dte: row.dte,
    side,
    title: `${cLo.strike} / ${cHi.strike} ${side} ${isCreditSpread ? "credit" : "debit"} spread`,
    priceLabel: isCreditSpread ? "Credit" : "Cost",
    priceValue: net,
    priceFormatted: isCreditSpread ? `+$${Math.max(0, net).toFixed(2)}` : `$${Math.max(0, net).toFixed(2)}`,
    delta,
    theta,
    vega,
    ivPct: avgIvPct,
    longStrike: longLeg.strike,
    shortStrike: shortLeg.strike,
    colStart: loCol,
    colEnd: hiCol,
    leftGlyph: longLeg.strike === cLo.strike ? "+" : "−",
    rightGlyph: shortLeg.strike === cHi.strike ? "−" : "+",
    payoffs,
  };
}

/**
 * Compute full Put-Protected Covered Strangle expiration payoff & net portfolio Greeks
 * aligned to the surface's strike columns.
 */
export function evaluateCampaignOnStrikes(
  row,
  strikes,
  {
    spot,
    entryPx = null,
    shares = 150,
    putQty = 1,
    callQty = 1,
    shortPutStrike = null,
    longPutStrike = null,
    shortCallStrike = null,
    longCallStrike = null,
    fallbackIv = 0.45,
  } = {}
) {
  if (!row || !Array.isArray(strikes) || !strikes.length || !(spot > 0)) return null;
  const effEntry = toPos(entryPx) ?? spot;
  const findLeg = (k, side) => {
    if (!k) return null;
    const idx = strikes.findIndex((s) => Math.abs(s - k) < 0.01);
    if (idx < 0) return null;
    return resolveSurfaceContract(row.cells?.[idx], {
      spot,
      dte: row.dte,
      fallbackIv: row.atmIv ?? fallbackIv,
      forcedSide: side,
    });
  };

  const sp = putQty > 0 ? findLeg(shortPutStrike, "put") : null;
  const lp = putQty > 0 && longPutStrike ? findLeg(longPutStrike, "put") : null;
  const sc = callQty > 0 ? findLeg(shortCallStrike, "call") : null;
  const lc = callQty > 0 && longCallStrike ? findLeg(longCallStrike, "call") : null;

  const netCreditPerShareOpt =
    ((sp ? sp.mid : 0) - (lp ? lp.mid : 0)) * putQty +
    ((sc ? sc.mid : 0) - (lc ? lc.mid : 0)) * callQty;
  const totalCreditUsd = round2(netCreditPerShareOpt * 100);

  // Portfolio Greeks in share-equivalent delta (e.g. 150 sh = +1.50 lots delta)
  const stockDeltaLots = shares / 100;
  const optDeltaLots =
    ((lp ? lp.delta : 0) - (sp ? sp.delta : 0)) * putQty +
    ((lc ? lc.delta : 0) - (sc ? sc.delta : 0)) * callQty;
  const netDelta = round2(stockDeltaLots + optDeltaLots);

  // Daily theta ($/day) and vega ($ per +1% IV)
  const netThetaUsd = round1(
    (((lp ? lp.theta : 0) - (sp ? sp.theta : 0)) * putQty +
      ((lc ? lc.theta : 0) - (sc ? sc.theta : 0)) * callQty) *
      100
  );
  const netVegaUsd = round1(
    (((lp ? lp.vega : 0) - (sp ? sp.vega : 0)) * putQty +
      ((lc ? lc.vega : 0) - (sc ? sc.vega : 0)) * callQty) *
      100
  );

  const payoffs = strikes.map((px) => {
    const stockPnl = (px - effEntry) * shares;
    const spPnl = sp ? (sp.mid - Math.max(0, sp.strike - px)) * 100 * putQty : 0;
    const lpPnl = lp ? (Math.max(0, lp.strike - px) - lp.mid) * 100 * putQty : 0;
    const scPnl = sc ? (sc.mid - Math.max(0, px - sc.strike)) * 100 * callQty : 0;
    const lcPnl = lc ? (Math.max(0, px - lc.strike) - lc.mid) * 100 * callQty : 0;
    return round2(stockPnl + spPnl + lpPnl + scPnl + lcPnl);
  });

  const parts = [];
  if (sp) parts.push(lp ? `+$${lp.strike}/-$${sp.strike}P` : `-$${sp.strike}P`);
  if (sc) parts.push(lc ? `-$${sc.strike}/+$${lc.strike}C` : `-$${sc.strike}C`);

  return {
    kind: "campaign",
    expDate: row.date,
    dte: row.dte,
    title: `${shares}sh · ${parts.join(" · ") || "Stock Only"}`,
    priceLabel: "Net Credit",
    priceValue: totalCreditUsd,
    priceFormatted: `+$${Math.round(totalCreditUsd).toLocaleString()}`,
    delta: netDelta,
    thetaUsd: netThetaUsd,
    vegaUsd: netVegaUsd,
    ivPct: row.atmIv != null ? round1(row.atmIv * 100) : null,
    payoffs,
  };
}

/**
 * Convert an array of numeric values into equalizer stacked-bar counts (0..maxBars)
 * for crisp visual rendering.
 */
export function quantizeEqualizer(values, { maxBars = 6, signed = false } = {}) {
  if (!Array.isArray(values) || !values.length) return [];
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (!nums.length) return values.map(() => ({ bars: 0, sign: 0, value: null }));

  if (signed) {
    const maxAbs = Math.max(1e-6, ...nums.map((v) => Math.abs(v)));
    return values.map((v) => {
      if (v == null || !Number.isFinite(v)) return { bars: 0, sign: 0, value: null };
      if (Math.abs(v) < maxAbs * 0.025) return { bars: 1, sign: v >= 0 ? 1 : -1, value: v };
      const bars = clamp(Math.round((Math.abs(v) / maxAbs) * maxBars), 1, maxBars);
      return { bars, sign: v >= 0 ? 1 : -1, value: v };
    });
  }

  const minV = Math.min(...nums);
  const maxV = Math.max(...nums);
  const span = Math.max(0.03, maxV - minV);
  return values.map((v) => {
    if (v == null || !Number.isFinite(v)) return { bars: 0, sign: 1, value: null };
    const norm = clamp((v - minV) / span, 0, 1);
    // Keep 2..maxBars so even the calmest IV strike shows visible clean bars
    const bars = clamp(Math.round(2 + norm * (maxBars - 2)), 1, maxBars);
    return { bars, sign: 1, value: v };
  });
}

/**
 * Master model builder for `<CalmOptionsSurface />`.
 */
export function buildCalmSurfaceModel(
  surface,
  {
    spot,
    hv20 = null,
    erDays = null,
    mode = "today",
    selectedExpUnix = null,
    fallbackIv = 0.45,
  } = {}
) {
  if (!surface || !Array.isArray(surface.strikes) || !Array.isArray(surface.rows) || !surface.rows.length) {
    return null;
  }
  const effSpot = toPos(spot);
  if (!effSpot) return null;

  const strikes = surface.strikes;
  const effHv = toPos(hv20);

  // Compute global IV min/max across surface for calm blue color scaling
  const allIvs = [];
  for (const r of surface.rows) {
    for (let i = 0; i < strikes.length; i++) {
      const c = resolveSurfaceContract(r.cells?.[i], {
        spot: effSpot,
        dte: r.dte,
        fallbackIv: r.atmIv ?? fallbackIv,
      });
      if (c?.iv != null && c.iv > 0.03 && c.iv < 3.0) allIvs.push(c.iv);
    }
  }
  allIvs.sort((a, b) => a - b);
  const minIv = allIvs.length ? allIvs[Math.floor(allIvs.length * 0.06)] : 0.2;
  const maxIv = allIvs.length ? allIvs[Math.min(allIvs.length - 1, Math.floor(allIvs.length * 0.94))] : 0.8;

  const maxTermIv = Math.max(
    0.2,
    ...surface.rows.map((r) => toPos(r.atmIv) ?? 0.2)
  );

  // Closest strike index to spot
  const atmCol = strikes.reduce(
    (best, k, i) => (Math.abs(k - effSpot) < Math.abs(strikes[best] - effSpot) ? i : best),
    0
  );

  // Build enriched rows
  let erBoundarySet = false;
  const rows = surface.rows.map((r) => {
    const erCrossed = erDays != null && erDays >= 0 && r.dte >= erDays;
    const isFirstPostEr = erCrossed && !erBoundarySet;
    if (isFirstPostEr) erBoundarySet = true;

    const atmIv = toPos(r.atmIv) ?? fallbackIv;
    const cells = strikes.map((k, colIdx) => {
      const contract = resolveSurfaceContract(r.cells?.[colIdx], {
        spot: effSpot,
        dte: r.dte,
        fallbackIv: atmIv,
      });
      if (!contract) {
        return {
          k,
          colIdx,
          contract: null,
          iv: null,
          metricVal: null,
          fill: calmCellColor(mode, null),
        };
      }
      const ivPts = contract.iv * 100;
      const hvPts = effHv != null ? effHv * 100 : null;
      const atmPts = atmIv * 100;
      const metricVal =
        mode === "rich"
          ? hvPts != null
            ? round1(ivPts - hvPts)
            : round1(ivPts - atmPts)
          : mode === "skew"
            ? round1(ivPts - atmPts)
            : contract.iv;

      return {
        k,
        colIdx,
        contract,
        iv: contract.iv,
        ivPct: contract.ivPct,
        metricVal,
        fill: calmCellColor(mode, metricVal, { minIv, maxIv }),
      };
    });

    return {
      ...r,
      atmIv,
      atmIvPct: round1(atmIv * 100),
      termWidthPct: Math.round(clamp((atmIv / maxTermIv) * 100, 14, 100)),
      erCrossed,
      isFirstPostEr,
      cells,
    };
  });

  const activeRowIdx = Math.max(
    0,
    selectedExpUnix != null
      ? rows.findIndex((r) => r.unix === selectedExpUnix)
      : rows.findIndex((r) => r.dte >= 21 && r.dte <= 45)
  );

  return {
    strikes,
    rows,
    activeRowIdx,
    atmCol,
    hv20: effHv,
    hv20Pct: effHv != null ? round1(effHv * 100) : null,
    minIv,
    maxIv,
  };
}
