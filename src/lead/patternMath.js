// ──────────────────────────────────────────────────────────────────────────
// Geometric Chart Pattern & Exact Pivot-Price Engine + Intraday RS Impulse
// Pure JS (zero React / DOM dependencies).
// Detects:
//   - VCP (Minervini Volatility Contraction Pattern)
//   - HTF (High Tight Flag / Powerplay)
//   - FLAT TOP / BULL FLAG (ported from scripts/flag_scanner.py)
//   - CUP & HANDLE (O'Neil rounded base + upper-half handle)
// ──────────────────────────────────────────────────────────────────────────

function round2(v) {
  return Math.round(v * 100) / 100;
}

function isFinitePos(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

function meanSlice(arr, start, end) {
  const s = Math.max(0, start);
  const e = Math.min(arr.length, end);
  if (e <= s) return 0;
  let sum = 0;
  for (let i = s; i < e; i++) sum += arr[i];
  return sum / (e - s);
}

function maxSlice(arr, start, end) {
  const s = Math.max(0, start);
  const e = Math.min(arr.length, end);
  if (e <= s) return -Infinity;
  let m = -Infinity;
  for (let i = s; i < e; i++) {
    if (arr[i] > m) m = arr[i];
  }
  return m;
}

function minSlice(arr, start, end) {
  const s = Math.max(0, start);
  const e = Math.min(arr.length, end);
  if (e <= s) return Infinity;
  let m = Infinity;
  for (let i = s; i < e; i++) {
    if (arr[i] < m) m = arr[i];
  }
  return m;
}

function argMaxSlice(arr, start, end) {
  const s = Math.max(0, start);
  const e = Math.min(arr.length, end);
  let bestIdx = -1;
  let bestVal = -Infinity;
  for (let i = s; i < e; i++) {
    if (arr[i] > bestVal) {
      bestVal = arr[i];
      bestIdx = i;
    }
  }
  return bestIdx;
}

function argMinSlice(arr, start, end) {
  const s = Math.max(0, start);
  const e = Math.min(arr.length, end);
  let bestIdx = -1;
  let bestVal = Infinity;
  for (let i = s; i < e; i++) {
    if (arr[i] < bestVal) {
      bestVal = arr[i];
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Ordinary Least Squares linear slope normalized by mean value (% per bar).
 * Direct port of scripts/flag_scanner.py classify_pattern().
 */
function olsSlopePct(values) {
  const n = values.length;
  if (n < 2) return 0;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += values[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  if (!(meanY > 0)) return 0;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - meanX;
    num += dx * (values[i] - meanY);
    den += dx * dx;
  }
  if (den === 0) return 0;
  return ((num / den) / meanY) * 100;
}

function normalizeBars(bars) {
  if (!Array.isArray(bars) || bars.length === 0) return [];
  const out = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!b) continue;
    const high = Number(b.high);
    const low = Number(b.low);
    const close = Number(b.close);
    const open = b.open != null && Number.isFinite(Number(b.open)) ? Number(b.open) : close;
    const volume = b.volume != null && Number.isFinite(Number(b.volume)) && Number(b.volume) >= 0
      ? Number(b.volume)
      : 0;
    if (!isFinitePos(high) || !isFinitePos(low) || !isFinitePos(close) || high < low) continue;
    out.push({ open, high, low, close, volume, date: b.date || null });
  }
  return out;
}

function isDowntrendContext(closes, highs) {
  const n = closes.length;
  const lastClose = closes[n - 1];
  const lbStart = Math.max(0, n - 120);
  const peakHigh = maxSlice(highs, lbStart, n);
  // Reject stocks deep in a bear decline (> 38% below 120-bar peak)
  if (peakHigh > 0 && ((peakHigh - lastClose) / peakHigh) > 0.38) return true;

  if (n >= 50) {
    const sma50 = meanSlice(closes, n - 50, n);
    if (sma50 > 0 && lastClose < sma50 * 0.92) return true;
    if (n >= 65) {
      const sma50Prev = meanSlice(closes, n - 65, n - 15);
      if (sma50Prev > 0 && sma50 < sma50Prev * 0.96 && lastClose < sma50) return true;
    }
  } else if (n >= 25) {
    const sma10 = meanSlice(closes, n - 10, n);
    const sma20 = meanSlice(closes, n - 20, n);
    const earlyAvg = meanSlice(closes, 0, Math.min(10, Math.floor(n / 3)));
    if (earlyAvg > 0 && lastClose < earlyAvg * 0.82 && sma10 < sma20 * 0.97) return true;
  }

  return false;
}

function extractSeries(bars) {
  const n = bars.length;
  const highs = new Array(n);
  const lows = new Array(n);
  const closes = new Array(n);
  const volumes = new Array(n);
  const ranges = new Array(n);
  for (let i = 0; i < n; i++) {
    highs[i] = bars[i].high;
    lows[i] = bars[i].low;
    closes[i] = bars[i].close;
    volumes[i] = bars[i].volume;
    ranges[i] = bars[i].high - bars[i].low;
  }
  return { highs, lows, closes, volumes, ranges, n, lastClose: closes[n - 1] };
}

// ── 1. High Tight Flag (HTF / Powerplay) ──────────────────────────────────
function detectHtf(series, stock) {
  const { highs, lows, closes, volumes, ranges, n, lastClose } = series;
  if (n < 25) return null;

  let best = null;
  const maxFlagBars = Math.min(30, n - 6);

  for (let flagBars = 10; flagBars <= maxFlagBars; flagBars++) {
    const flagStart = n - flagBars;
    const polePeakIdx = flagStart - 1;
    if (polePeakIdx < 4) continue;

    const polePeakHigh = highs[polePeakIdx];
    // polePeakIdx must be the actual flagpole peak (dominant high over prior & flag window)
    if (polePeakHigh < maxSlice(highs, Math.max(0, polePeakIdx - 10), polePeakIdx)) continue;
    const postPeakMax = maxSlice(highs, flagStart, n);
    if (polePeakHigh < postPeakMax * 0.94) continue;

    // Find lowest low within 40 bars prior to polePeakIdx (at least 3 bars of surge)
    const minStart = Math.max(0, polePeakIdx - 40);
    const maxStart = polePeakIdx - 3;
    if (maxStart < minStart) continue;
    const poleStart = argMinSlice(lows, minStart, maxStart + 1);
    if (poleStart < 0) continue;
    const poleLow = lows[poleStart];
    if (!(poleLow > 0)) continue;
    // Reject if a higher peak already existed inside the pole before polePeakIdx
    if (polePeakHigh < maxSlice(highs, poleStart, polePeakIdx) * 0.995) continue;

    const poleSpan = polePeakIdx - poleStart;
    if (poleSpan < 3 || poleSpan > 40) continue;

    const poleGainPct = ((polePeakHigh / poleLow) - 1) * 100;
    if (poleGainPct < 80) continue;

    // Pole must finish strongly (not a single-bar blowoff that collapsed)
    if (closes[polePeakIdx] < poleLow * 1.65) continue;

    const flagHigh = maxSlice(highs, flagStart, n);
    const flagLow = minSlice(lows, flagStart, n);
    const refHigh = Math.max(polePeakHigh, flagHigh);
    if (!(refHigh > 0) || flagHigh <= flagLow) continue;

    const depthPct = ((refHigh - flagLow) / refHigh) * 100;
    if (depthPct > 25 || depthPct < 0.5) continue;

    // Consolidating rather than still surging vertically
    if (flagHigh > polePeakHigh * 1.10) continue;
    if (lastClose < flagLow * 0.99 || ((refHigh - lastClose) / refHigh) * 100 > 25) continue;

    // Contracting range or volume during the flag
    const poleVolAvg = meanSlice(volumes, poleStart, polePeakIdx + 1);
    const flagVolAvg = meanSlice(volumes, flagStart, n);
    const split = Math.max(3, Math.floor(flagBars / 3));
    const earlyFlagVol = meanSlice(volumes, flagStart, flagStart + split);
    const lateFlagVol = meanSlice(volumes, n - split, n);
    const earlyRange = meanSlice(ranges, flagStart, flagStart + split);
    const lateRange = meanSlice(ranges, n - split, n);
    const poleRange = meanSlice(ranges, poleStart, polePeakIdx + 1);
    const flagRange = meanSlice(ranges, flagStart, n);

    const volRatio = poleVolAvg > 0 ? flagVolAvg / poleVolAvg : 1;
    const lateVolRatio = earlyFlagVol > 0 ? lateFlagVol / earlyFlagVol : 1;
    const rangeComp = earlyRange > 0 ? lateRange / earlyRange : 1;
    const vsPoleRange = poleRange > 0 ? flagRange / poleRange : 1;

    const hasContraction =
      volRatio <= 0.85 ||
      lateVolRatio <= 0.85 ||
      rangeComp <= 0.88 ||
      vsPoleRange <= 0.80;
    if (!hasContraction) continue;

    const volDryUp =
      (poleVolAvg > 0 && volRatio <= 0.72) ||
      (earlyFlagVol > 0 && lateVolRatio <= 0.78);

    const pivotPx = round2(flagHigh);
    const recentLow = minSlice(lows, Math.max(flagStart, n - 6), n);
    const rawStop = depthPct <= 16 ? flagLow : Math.max(flagLow, recentLow);
    const stopPx = round2(rawStop < pivotPx ? rawStop : flagLow);
    if (!(pivotPx > stopPx)) continue;

    const distToPivotPct = round2(((lastClose - pivotPx) / pivotPx) * 100);
    if (distToPivotPct < -18 || distToPivotPct > 10) continue;

    const riskPct = round2(((pivotPx - stopPx) / pivotPx) * 100);

    // Specificity-weighted score (HTF is the rarest/highest-conviction pattern)
    let score = 80;
    if (poleGainPct >= 100) score += 5;
    if (depthPct <= 15) score += 5;
    else if (depthPct <= 20) score += 3;
    if (volDryUp) score += 4;
    if (rangeComp <= 0.75) score += 3;
    if (distToPivotPct >= -5 && distToPivotPct <= 3) score += 3;
    if ((stock?.rs_rank ?? 0) >= 90) score += 2;
    score = Math.min(99, round2(score));

    if (!best || score > best.score || (score === best.score && depthPct < best.metrics.depthPct)) {
      best = {
        type: "HTF",
        shortLabel: "HTF",
        score,
        pivotPx,
        stopPx,
        riskPct,
        distToPivotPct,
        volDryUp,
        contractions: [],
        metrics: {
          poleGainPct: round2(poleGainPct),
          poleBars: poleSpan,
          flagBars,
          depthPct: round2(depthPct),
          volRatio: round2(volRatio),
          rangeCompression: round2(rangeComp),
        },
      };
    }
  }

  return best;
}

// ── 2. Minervini VCP (Volatility Contraction Pattern) ─────────────────────
function findSwings(highs, lows, baseStart, radius) {
  const n = highs.length;
  const raw = [{ type: "H", idx: baseStart, px: highs[baseStart] }];

  for (let i = baseStart + 1; i < n; i++) {
    const winStart = Math.max(baseStart, i - radius);
    const winEnd = Math.min(n - 1, i + radius);
    let isHi = true;
    let isLo = true;
    for (let j = winStart; j <= winEnd; j++) {
      if (highs[j] > highs[i]) isHi = false;
      if (lows[j] < lows[i]) isLo = false;
      if (!isHi && !isLo) break;
    }
    if (isHi && !isLo) raw.push({ type: "H", idx: i, px: highs[i] });
    else if (isLo && !isHi) raw.push({ type: "L", idx: i, px: lows[i] });
  }

  // Enforce strict alternation H, L, H, L...
  const alt = [];
  for (let i = 0; i < raw.length; i++) {
    const pt = raw[i];
    if (!alt.length) {
      if (pt.type === "H") alt.push(pt);
      continue;
    }
    const prev = alt[alt.length - 1];
    if (pt.type === prev.type) {
      if (pt.type === "H" && pt.px >= prev.px) alt[alt.length - 1] = pt;
      else if (pt.type === "L" && pt.px <= prev.px) alt[alt.length - 1] = pt;
    } else {
      alt.push(pt);
    }
  }

  // Ensure right-edge final pullback is captured if sequence ends on a High
  if (alt.length && alt[alt.length - 1].type === "H") {
    const lastH = alt[alt.length - 1];
    if (lastH.idx < n - 1) {
      const tIdx = argMinSlice(lows, lastH.idx + 1, n);
      if (tIdx > lastH.idx && lows[tIdx] < lastH.px) {
        alt.push({ type: "L", idx: tIdx, px: lows[tIdx] });
      }
    }
  }

  // Pair into contractions (H_k, L_k)
  const pairs = [];
  for (let i = 0; i + 1 < alt.length; i += 2) {
    const h = alt[i];
    const l = alt[i + 1];
    if (h.type === "H" && l.type === "L" && h.px > l.px) {
      pairs.push({
        peakIdx: h.idx,
        troughIdx: l.idx,
        peakPx: h.px,
        troughPx: l.px,
      });
    }
  }

  // Merge nested downward legs where a minor bounce failed to reclaim 50% and made a lower low
  const merged = [];
  for (let i = 0; i < pairs.length; i++) {
    const cur = pairs[i];
    if (!merged.length) {
      merged.push({ ...cur });
      continue;
    }
    const prev = merged[merged.length - 1];
    const prevDrop = prev.peakPx - prev.troughPx;
    const bounceReclaim = prevDrop > 0 ? (cur.peakPx - prev.troughPx) / prevDrop : 1;
    if (cur.troughPx < prev.troughPx * 0.985 && bounceReclaim < 0.55) {
      prev.troughIdx = cur.troughIdx;
      prev.troughPx = cur.troughPx;
    } else {
      merged.push({ ...cur });
    }
  }

  // Drop tiny sub-1% noise blips in the middle (keep final tight contraction if >= 0.5%)
  return merged.filter((c, idx) => {
    const depth = ((c.peakPx - c.troughPx) / c.peakPx) * 100;
    return idx === merged.length - 1 ? depth >= 0.5 : depth >= 1.5;
  });
}

function detectVcp(series, stock) {
  const { highs, lows, volumes, n, lastClose } = series;
  if (n < 25) return null;

  // Candidate left-side base peaks across recent 90 and 55 bar lookbacks
  const baseCandidates = new Set();
  const c1 = argMaxSlice(highs, Math.max(0, n - 95), Math.max(1, n - 8));
  if (c1 >= 0) baseCandidates.add(c1);
  const c2 = argMaxSlice(highs, Math.max(0, n - 55), Math.max(1, n - 8));
  if (c2 >= 0) baseCandidates.add(c2);

  let best = null;

  for (const baseStart of baseCandidates) {
    if (n - baseStart < 12) continue;

    for (const radius of [2, 3]) {
      const swings = findSwings(highs, lows, baseStart, radius);
      if (swings.length < 2) continue;

      // Test trailing 2, 3, or 4 contractions
      const maxK = Math.min(4, swings.length);
      for (let k = maxK; k >= 2; k--) {
        const seq = swings.slice(swings.length - k);
        const enriched = seq.map((c, idx) => {
          const nextPeak = idx + 1 < seq.length ? seq[idx + 1].peakIdx : n;
          const depthPct = ((c.peakPx - c.troughPx) / c.peakPx) * 100;
          const avgVol = meanSlice(volumes, c.peakIdx, Math.max(c.troughIdx + 1, nextPeak));
          const spanBars = Math.max(1, nextPeak - c.peakIdx);
          return {
            peakIdx: c.peakIdx,
            troughIdx: c.troughIdx,
            peakPx: round2(c.peakPx),
            troughPx: round2(c.troughPx),
            depthPct: round2(depthPct),
            bars: spanBars,
            avgVol,
          };
        });

        const first = enriched[0];
        const last = enriched[enriched.length - 1];

        // First contraction must be a meaningful base pullback (6% - 38%)
        if (first.depthPct < 6 || first.depthPct > 38) continue;

        // Final contraction must be tight (<= 10%)
        if (last.depthPct > 10) continue;

        // Progressive contraction check: C1 > C2 >= C3 ...
        let progressive = true;
        if (k === 2) {
          if (!(enriched[1].depthPct <= enriched[0].depthPct * 0.78)) progressive = false;
        } else {
          if (!(enriched[1].depthPct < enriched[0].depthPct * 0.92)) progressive = false;
          for (let j = 2; j < k; j++) {
            if (enriched[j].depthPct > enriched[j - 1].depthPct * 1.05) {
              progressive = false;
              break;
            }
          }
          if (last.depthPct > first.depthPct * 0.60) progressive = false;
        }
        if (!progressive) continue;

        // Non-collapsing pivot lows: each trough holds near or above prior trough
        let lowsHold = true;
        for (let j = 1; j < k; j++) {
          if (enriched[j].troughPx < enriched[j - 1].troughPx * 0.985) {
            lowsHold = false;
            break;
          }
        }
        if (!lowsHold) continue;

        // Right-side resistance intact (not a fading bear pattern)
        if (last.peakPx < first.peakPx * 0.88) continue;

        // Right-edge bar tightness & non-breakdown
        if (lastClose < last.troughPx * 0.99) continue;
        const tailN = Math.min(5, Math.max(3, n - last.peakIdx));
        const tailHi = maxSlice(highs, n - tailN, n);
        const tailLo = minSlice(lows, n - tailN, n);
        const tailSpreadPct = tailHi > 0 ? ((tailHi - tailLo) / tailHi) * 100 : 100;
        if (tailSpreadPct > 11.5) continue;

        // Declining volume across contractions
        const firstVol = first.avgVol;
        const lastVol = last.avgVol;
        const tailVol = meanSlice(volumes, n - tailN, n);
        const effLastVol = Math.min(lastVol, tailVol > 0 ? tailVol : lastVol);
        const volRatio = firstVol > 0 ? effLastVol / firstVol : 1;
        if (firstVol > 0 && volRatio > 0.92) continue;
        const volDryUp = firstVol > 0 && volRatio <= 0.75;

        // Exact right-side pivot & stop
        const pivotPx = round2(maxSlice(highs, last.peakIdx, n));
        const stopPx = round2(last.troughPx);
        if (!(pivotPx > stopPx)) continue;

        const distToPivotPct = round2(((lastClose - pivotPx) / pivotPx) * 100);
        if (distToPivotPct < -12 || distToPivotPct > 8) continue;
        const riskPct = round2(((pivotPx - stopPx) / pivotPx) * 100);

        let score = 70;
        if (k >= 3) score += 9;
        else score += 3;
        if (last.depthPct <= 5) score += 7;
        else if (last.depthPct <= 7.5) score += 4;
        if (volDryUp) score += 6;
        if (distToPivotPct >= -4 && distToPivotPct <= 2) score += 4;
        if ((stock?.rs_rank ?? 0) >= 90) score += 2;
        score = Math.min(97, round2(score));

        const cleanContractions = enriched.map(({ avgVol: _avgVol, ...rest }) => rest);

        if (!best || score > best.score || (score === best.score && k > best.contractions.length)) {
          best = {
            type: "VCP",
            shortLabel: "VCP",
            score,
            pivotPx,
            stopPx,
            riskPct,
            distToPivotPct,
            volDryUp,
            contractions: cleanContractions,
            metrics: {
              contractionCount: k,
              firstDepthPct: first.depthPct,
              finalDepthPct: last.depthPct,
              volRatio: round2(volRatio),
              baseBars: n - first.peakIdx,
            },
          };
        }
      }
    }
  }

  return best;
}

// ── 3. FLAT TOP / BULL FLAG (ported from scripts/flag_scanner.py) ─────────
function detectFlag(series, stock) {
  const { highs, lows, closes, volumes, ranges, n, lastClose } = series;
  if (n < 20) return null;

  let best = null;
  const maxFlagBars = Math.min(25, n - 5);

  for (let flagBars = 5; flagBars <= maxFlagBars; flagBars++) {
    const flagStart = n - flagBars;
    const poleEnd = flagStart - 1;
    if (poleEnd < 3) continue;

    // Pole must finish on an advancing impulse (do not absorb sideways consolidation bars into the pole)
    if (closes[poleEnd] < closes[poleEnd - 1] * 1.002) continue;
    if (poleEnd >= 2 && closes[poleEnd] < maxSlice(closes, Math.max(0, poleEnd - 3), poleEnd) * 1.005) continue;

    // Find best prior impulse pole (>= +15% in 3-30 bars)
    const maxPoleLen = Math.min(30, poleEnd);
    let bestPole = null;
    for (let poleLen = 3; poleLen <= maxPoleLen; poleLen++) {
      const poleStart = poleEnd - poleLen;
      const startClose = closes[poleStart];
      if (!(startClose > 0)) continue;
      const gainPct = ((closes[poleEnd] / startClose) - 1) * 100;
      if (gainPct < 15) continue;

      // poleEnd must finish at/near the closing high of the pole (don't swallow sideways flag bars)
      const priorPoleCloseMax = maxSlice(closes, poleStart, poleEnd);
      if (closes[poleEnd] < priorPoleCloseMax * 0.998) continue;

      const poleHigh = maxSlice(highs, poleStart, poleEnd + 1);
      const poleLow = minSlice(lows, poleStart, poleEnd + 1);
      // Prefer sharp, well-formed impulse legs (10-30 bars ideal, shorter sharp poles also valid)
      const lenBonus = poleLen >= 10 && poleLen <= 30 ? 4 : 0;
      const rank = gainPct + lenBonus - poleLen * 0.15;
      if (!bestPole || rank > bestPole.rank) {
        bestPole = {
          poleStart,
          poleEnd,
          poleLen,
          gainPct,
          poleHigh,
          poleLow,
          poleVolAvg: meanSlice(volumes, poleStart, poleEnd + 1),
          poleAvgRange: meanSlice(ranges, poleStart, poleEnd + 1),
          rank,
        };
      }
    }
    if (!bestPole) continue;

    const flagHighs = highs.slice(flagStart, n);
    const flagLows = lows.slice(flagStart, n);
    const flagHigh = maxSlice(highs, flagStart, n);
    const flagLow = minSlice(lows, flagStart, n);
    const refHigh = Math.max(bestPole.poleHigh, flagHigh);
    if (!(refHigh > 0) || !(flagHigh > flagLow)) continue;

    // Tight consolidation: max depth <= 15% and width <= 15%
    const depthPct = ((refHigh - flagLow) / refHigh) * 100;
    const widthPct = ((flagHigh - flagLow) / flagHigh) * 100;
    if (depthPct > 15 || widthPct > 15 || widthPct < 0.4) continue;

    // Upper-half consolidation check: flag stays in upper 50% of impulse pole
    const poleMid = bestPole.poleLow + 0.5 * (bestPole.poleHigh - bestPole.poleLow);
    if (flagLow < poleMid) continue;

    // Price holding constructively near resistance
    if (lastClose < flagLow * 0.99) continue;
    const nearHigh = lastClose / flagHigh;
    if (nearHigh < 0.87) continue;

    // Range compression (ported from flag_scanner.py)
    const split = Math.max(2, Math.min(4, Math.floor(flagBars / 2)));
    const earlyRange = meanSlice(ranges, flagStart, flagStart + split);
    const lateRange = meanSlice(ranges, n - split, n);
    const flagAvgRange = meanSlice(ranges, flagStart, n);
    const compression = earlyRange > 0 ? lateRange / earlyRange : 1;
    const vsPoleRange = bestPole.poleAvgRange > 0 ? flagAvgRange / bestPole.poleAvgRange : 1;
    if (compression > 0.98 && vsPoleRange > 0.85) continue;

    // Volume contraction
    const flagVolAvg = meanSlice(volumes, flagStart, n);
    const volContraction = bestPole.poleVolAvg > 0 ? flagVolAvg / bestPole.poleVolAvg : 1;
    const volDryUp = bestPole.poleVolAvg > 0 && volContraction <= 0.75;

    // Linear regression slope classification (exact port from scripts/flag_scanner.py)
    const highSlope = olsSlopePct(flagHighs);
    const lowSlope = olsSlopePct(flagLows);
    const highFlat = Math.abs(highSlope) < 0.20;
    const highDown = highSlope <= -0.20 && highSlope >= -1.80;
    const lowFlat = Math.abs(lowSlope) < 0.20;
    const lowDown = lowSlope <= -0.20;
    const lowUp = lowSlope >= 0.20;

    let type = null;
    if (highFlat && (widthPct < 8 || lowFlat || lowUp)) {
      type = "FLAT TOP";
    } else if (highFlat) {
      type = "FLAT TOP";
    } else if (highDown && (lowDown || lowFlat || widthPct < 10)) {
      type = "BULL FLAG";
    } else {
      continue;
    }

    // Exact resistance pivotPx & protective stopPx
    let pivotPx;
    if (type === "FLAT TOP" || widthPct <= 7) {
      pivotPx = round2(flagHigh);
    } else {
      const halfStart = flagStart + Math.floor(flagBars / 2);
      const upperRail = maxSlice(highs, halfStart, n);
      pivotPx = round2(Math.min(flagHigh, Math.max(upperRail, lastClose)));
    }
    const stopPx = round2(flagLow);
    if (!(pivotPx > stopPx)) continue;

    const distToPivotPct = round2(((lastClose - pivotPx) / pivotPx) * 100);
    if (distToPivotPct < -12 || distToPivotPct > 8) continue;
    const riskPct = round2(((pivotPx - stopPx) / pivotPx) * 100);

    // Composite quality score (calibrated below HTF/VCP/C&H specificity unless ultra-tight)
    const closePos = (lastClose - flagLow) / (flagHigh - flagLow);
    let score = 52;
    score += Math.min(10, bestPole.gainPct * 0.25);
    score += closePos * 5;
    if (widthPct <= 5) score += 6;
    else if (widthPct <= 8) score += 4;
    else if (widthPct <= 11) score += 2;
    if (compression <= 0.70) score += 4;
    else if (compression <= 0.85) score += 2;
    if (volDryUp) score += 4;
    if (type === "FLAT TOP") score += 2;
    if (flagBars >= 5 && flagBars <= 15) score += 2;
    if ((stock?.rs_rank ?? 0) >= 90) score += 1;
    score = Math.min(82, round2(score));

    if (!best || score > best.score) {
      best = {
        type,
        shortLabel: "Flag",
        score,
        pivotPx,
        stopPx,
        riskPct,
        distToPivotPct,
        volDryUp,
        contractions: [],
        metrics: {
          poleGainPct: round2(bestPole.gainPct),
          poleBars: bestPole.poleLen,
          flagBars,
          depthPct: round2(depthPct),
          widthPct: round2(widthPct),
          compression: round2(compression),
          volContraction: round2(volContraction),
          highSlope: round2(highSlope),
          lowSlope: round2(lowSlope),
        },
      };
    }
  }

  return best;
}

// ── 4. Cup & Handle (O'Neil rounded base + upper-half handle) ─────────────
function detectCupAndHandle(series, stock) {
  const { highs, lows, closes, volumes, n, lastClose } = series;
  if (n < 30) return null;

  let best = null;
  const maxHandleLen = Math.min(15, n - 25);

  for (let handleLen = 5; handleLen <= maxHandleLen; handleLen++) {
    const handleStart = n - handleLen;
    // Right rim is immediately before the handle begins
    const rightRimIdx = handleStart - 1;
    if (rightRimIdx < 25) continue;
    const rightRimHigh = highs[rightRimIdx];
    // Right rim must be a local peak at the end of the cup (not mid-handle)
    if (rightRimHigh < maxSlice(highs, Math.max(0, rightRimIdx - 3), rightRimIdx)) continue;

    const handleHigh = maxSlice(highs, handleStart, n);
    const handleLow = minSlice(lows, handleStart, n);
    if (!(handleHigh > handleLow)) continue;

    const handleRefHigh = Math.max(rightRimHigh, handleHigh);
    const handleDepthPct = ((handleRefHigh - handleLow) / handleRefHigh) * 100;
    if (handleDepthPct > 12 || handleDepthPct < 0.5) continue;

    if (lastClose < handleLow * 0.99) continue;

    // Search for the cup's left rim (>= 25 bars before right rim, up to 140 bars)
    const minLeftIdx = Math.max(0, rightRimIdx - 140);
    const maxLeftIdx = rightRimIdx - 25;
    if (maxLeftIdx < minLeftIdx) continue;

    // Evaluate candidate left rims: highest high in the left search region + sub-windows
    const leftCandidates = new Set();
    const lFull = argMaxSlice(highs, minLeftIdx, maxLeftIdx + 1);
    if (lFull >= 0) leftCandidates.add(lFull);
    const midWindowStart = Math.max(minLeftIdx, rightRimIdx - 70);
    if (midWindowStart <= maxLeftIdx) {
      const lMid = argMaxSlice(highs, midWindowStart, maxLeftIdx + 1);
      if (lMid >= 0) leftCandidates.add(lMid);
    }

    for (const leftRimIdx of leftCandidates) {
      const cupLen = rightRimIdx - leftRimIdx;
      if (cupLen < 25) continue;
      const leftRimHigh = highs[leftRimIdx];
      if (!(leftRimHigh > 0)) continue;

      // Left rim must be the cup's dominant ceiling (no massive spike inside the cup)
      const interiorHigh = maxSlice(highs, leftRimIdx + 1, rightRimIdx);
      if (interiorHigh > leftRimHigh * 1.02) continue;

      // Right rim recovers close to left rim (85% - 106%)
      if (rightRimHigh < leftRimHigh * 0.85 || rightRimHigh > leftRimHigh * 1.06) continue;
      if (handleHigh > leftRimHigh * 1.06) continue;

      // Cup bottom inside the cup
      const cupBottomIdx = argMinSlice(lows, leftRimIdx + 2, rightRimIdx - 1);
      if (cupBottomIdx < 0) continue;
      const cupBottom = lows[cupBottomIdx];
      const cupDepthPct = ((leftRimHigh - cupBottom) / leftRimHigh) * 100;
      if (cupDepthPct < 12 || cupDepthPct > 35) continue;

      // Rounded base check: bottom sits in middle zone & multiple bars dwell in lower half
      const bottomRelPos = (cupBottomIdx - leftRimIdx) / cupLen;
      if (bottomRelPos < 0.18 || bottomRelPos > 0.82) continue;

      const cupMid = cupBottom + 0.5 * (Math.max(leftRimHigh, rightRimHigh) - cupBottom);
      let lowerHalfBars = 0;
      for (let i = leftRimIdx + 1; i < rightRimIdx; i++) {
        if (closes[i] <= cupMid * 1.02) lowerHalfBars++;
      }
      if (lowerHalfBars / cupLen < 0.20) continue;

      // Handle must stay in the upper half of the cup base
      if (handleLow < cupMid) continue;

      const cupVolAvg = meanSlice(volumes, leftRimIdx, rightRimIdx + 1);
      const handleVolAvg = meanSlice(volumes, handleStart, n);
      const volRatio = cupVolAvg > 0 ? handleVolAvg / cupVolAvg : 1;
      const volDryUp = cupVolAvg > 0 && volRatio <= 0.85;

      const pivotPx = round2(handleHigh);
      const stopPx = round2(handleLow);
      if (!(pivotPx > stopPx)) continue;

      const distToPivotPct = round2(((lastClose - pivotPx) / pivotPx) * 100);
      if (distToPivotPct < -12 || distToPivotPct > 8) continue;
      const riskPct = round2(((pivotPx - stopPx) / pivotPx) * 100);

      let score = 74;
      if (cupDepthPct >= 15 && cupDepthPct <= 30) score += 5;
      if (bottomRelPos >= 0.30 && bottomRelPos <= 0.70) score += 4;
      if (handleDepthPct <= 8) score += 5;
      else if (handleDepthPct <= 10) score += 3;
      if (volDryUp) score += 5;
      if (distToPivotPct >= -4 && distToPivotPct <= 2) score += 3;
      if ((stock?.rs_rank ?? 0) >= 90) score += 2;
      score = Math.min(96, round2(score));

      if (!best || score > best.score) {
        best = {
          type: "CUP & HANDLE",
          shortLabel: "C&H",
          score,
          pivotPx,
          stopPx,
          riskPct,
          distToPivotPct,
          volDryUp,
          contractions: [],
          metrics: {
            cupBars: cupLen,
            cupDepthPct: round2(cupDepthPct),
            handleBars: handleLen,
            handleDepthPct: round2(handleDepthPct),
            leftRimPx: round2(leftRimHigh),
            rightRimPx: round2(rightRimHigh),
            cupBottomPx: round2(cupBottom),
            volRatio: round2(volRatio),
          },
        };
      }
    }
  }

  return best;
}

/**
 * Detect geometric chart patterns (VCP, HTF, FLAT TOP, BULL FLAG, CUP & HANDLE)
 * and return exact right-side pivot & protective stop prices.
 *
 * @param {Array<{open?:number,high:number,low:number,close:number,volume?:number,date?:string}>} bars
 * @param {object|null} [stock]
 * @returns {{
 *   primary: object|null,
 *   patterns: Array<object>,
 *   pivotPx: number|null,
 *   stopPx: number|null,
 *   distToPivotPct: number|null,
 *   contractions: Array<object>,
 *   volDryUp: boolean
 * }}
 */
export function detectChartPatterns(bars, stock = null) {
  const empty = {
    primary: null,
    patterns: [],
    pivotPx: null,
    stopPx: null,
    distToPivotPct: null,
    contractions: [],
    volDryUp: false,
  };

  const validBars = normalizeBars(bars);
  if (validBars.length < 25) return empty;

  const series = extractSeries(validBars);
  if (isDowntrendContext(series.closes, series.highs)) return empty;

  const patterns = [];
  const htf = detectHtf(series, stock);
  if (htf) patterns.push(htf);

  const vcp = detectVcp(series, stock);
  if (vcp) patterns.push(vcp);

  const ch = detectCupAndHandle(series, stock);
  if (ch) patterns.push(ch);

  const flag = detectFlag(series, stock);
  if (flag) patterns.push(flag);

  if (!patterns.length) return empty;

  const PRIORITY = {
    HTF: 4,
    VCP: 3,
    "CUP & HANDLE": 3,
    "FLAT TOP": 2,
    "BULL FLAG": 1,
  };

  patterns.sort(
    (a, b) =>
      b.score - a.score ||
      (PRIORITY[b.type] || 0) - (PRIORITY[a.type] || 0)
  );

  const primary = patterns[0];
  const contractions =
    primary.contractions?.length
      ? primary.contractions
      : (vcp?.contractions || []);

  return {
    primary,
    patterns,
    pivotPx: primary.pivotPx,
    stopPx: primary.stopPx,
    distToPivotPct: primary.distToPivotPct,
    contractions,
    volDryUp: Boolean(primary.volDryUp),
  };
}

/**
 * Compute ADR-normalized live intraday Relative Strength Impulse vs SPY.
 * Formula: (stockChg - spyChg) / Math.max(adr, 2)
 *
 * @param {number|null|undefined} stockChg - Stock % change today
 * @param {number|null|undefined} spyChg   - SPY % change today
 * @param {number} [adr=4]                 - Stock 20d ADR %
 * @returns {{ spreadPct: number|null, impulseAdr: number|null }}
 */
export function computeIntradayRsImpulse(stockChg, spyChg, adr = 4) {
  if (
    typeof stockChg !== "number" ||
    !Number.isFinite(stockChg) ||
    typeof spyChg !== "number" ||
    !Number.isFinite(spyChg)
  ) {
    return { spreadPct: null, impulseAdr: null };
  }
  const spread = stockChg - spyChg;
  const effAdr = typeof adr === "number" && Number.isFinite(adr) ? adr : 4;
  const denom = Math.max(effAdr, 2);
  return {
    spreadPct: round2(spread),
    impulseAdr: round2(spread / denom),
  };
}
