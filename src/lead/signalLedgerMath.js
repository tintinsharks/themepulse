// Pure persistent signal ledger & regime-conditioned forward-return attribution engine.
// Zero React/DOM dependencies so both browser UI and Node CLI / tests share identical math.

export const LEDGER_VERSION = 1;

export const SIGNAL_TYPES = [
  "ZANGER",
  "SB4%",
  "SB$",
  "QMAG",
  "NextLead",
  "BlueDot",
  "EP",
  "BGU",
  "DE_READY",
];

export const REGIMES = ["YES", "CAUTION", "NO"];

const HORIZON_OFFSETS = [
  ["d1", 1],
  ["d5", 5],
  ["d10", 10],
  ["d20", 20],
];

const MAX_HORIZON = 20;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const SIGNAL_ALIASES = new Map([
  ["ZANGER", "ZANGER"],
  ["SB4%", "SB4%"],
  ["SB4", "SB4%"],
  ["SB_4", "SB4%"],
  ["SB$", "SB$"],
  ["SB_DOLLAR", "SB$"],
  ["QMAG", "QMAG"],
  ["NEXTLEAD", "NextLead"],
  ["NEXT_LEAD", "NextLead"],
  ["NEXTLEADER", "NextLead"],
  ["NEXT_LEADER", "NextLead"],
  ["BLUEDOT", "BlueDot"],
  ["BLUE_DOT", "BlueDot"],
  ["RS_BLUEDOT", "BlueDot"],
  ["EP", "EP"],
  ["BGU", "BGU"],
  ["DE_READY", "DE_READY"],
  ["DE READY", "DE_READY"],
  ["DEREADY", "DE_READY"],
]);

const r2 = (v) => Math.round(v * 100) / 100;

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function posNum(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function isIsoDate(d) {
  return typeof d === "string" && ISO_DATE_RE.test(d);
}

function pctReturn(entryPx, px) {
  if (!(entryPx > 0 && px > 0)) return null;
  return r2(((px - entryPx) / entryPx) * 100);
}

function medianOf(values) {
  if (!values.length) return null;
  const xs = [...values].sort((a, b) => a - b);
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 === 1 ? r2(xs[mid]) : r2((xs[mid - 1] + xs[mid]) / 2);
}

function meanOf(values) {
  if (!values.length) return null;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return r2(sum / values.length);
}

function mergeDates(...lists) {
  const set = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const d of list) {
      if (isIsoDate(d)) set.add(d);
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

export function normalizeSignalType(raw) {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const key = trimmed.toUpperCase();
  if (SIGNAL_ALIASES.has(key)) return SIGNAL_ALIASES.get(key);
  return trimmed;
}

export function normalizeRegime(raw) {
  if (raw == null) return "UNKNOWN";
  const u = String(raw).trim().toUpperCase();
  if (!u) return "UNKNOWN";
  if (
    u === "YES" ||
    u === "GREEN" ||
    u === "UPTREND" ||
    u === "CONFIRMED" ||
    u === "CONFIRMED_UPTREND" ||
    u === "BULL" ||
    u === "RISK_ON" ||
    u === "OFFENSIVE" ||
    u === "FTD"
  ) {
    return "YES";
  }
  if (
    u === "CAUTION" ||
    u === "YELLOW" ||
    u === "NEUTRAL" ||
    u === "SELECTIVE" ||
    u === "RALLY" ||
    u === "RALLY_ATTEMPT" ||
    u === "PRESSURE" ||
    u === "UPTREND_UNDER_PRESSURE" ||
    u === "MIXED" ||
    u === "CHOP"
  ) {
    return "CAUTION";
  }
  if (
    u === "NO" ||
    u === "RED" ||
    u === "CORRECTION" ||
    u === "BEAR" ||
    u === "DEFENSIVE" ||
    u === "RISK_OFF" ||
    u === "DOWNTREND"
  ) {
    return "NO";
  }
  return "UNKNOWN";
}

/**
 * Derive YES / CAUTION / NO market regime from Zanger briefing market block and/or breadth.json.
 */
export function deriveRegime({ zangerMarket = null, breadth = null } = {}) {
  const fromZanger = normalizeRegime(zangerMarket?.decision ?? zangerMarket?.regime);
  if (fromZanger !== "UNKNOWN") return fromZanger;

  const gateState = normalizeRegime(breadth?.conditions?.market_gate?.overall?.state);
  const secondary = normalizeRegime(breadth?.regime?.secondary);
  const primary = normalizeRegime(breadth?.regime?.primary);
  const qulla = normalizeRegime(breadth?.conditions?.qulla?.light);
  const verdict = normalizeRegime(breadth?.conditions?.verdict);

  if (gateState === "NO" && (qulla === "NO" || primary === "NO")) return "NO";
  if (secondary !== "UNKNOWN") return secondary;
  if (gateState !== "UNKNOWN") return gateState;
  if (qulla !== "UNKNOWN") return qulla;
  if (primary !== "UNKNOWN") return primary;
  if (verdict !== "UNKNOWN") return verdict;
  return "UNKNOWN";
}

export function createEmptyLedger() {
  return {
    version: LEDGER_VERSION,
    updated: null,
    tradingDates: [],
    entries: [],
  };
}

function normalizeFwd(rawFwd) {
  return {
    d1: num(rawFwd?.d1),
    d5: num(rawFwd?.d5),
    d10: num(rawFwd?.d10),
    d20: num(rawFwd?.d20),
  };
}

function normalizeExistingEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const date = isIsoDate(raw.date) ? raw.date : null;
  const ticker = raw.ticker ? String(raw.ticker).trim().toUpperCase() : "";
  const signalType = normalizeSignalType(raw.signalType);
  const entryPx = posNum(raw.entryPx);
  if (!date || !ticker || !signalType || entryPx == null) return null;
  return {
    date,
    ticker,
    signalType,
    entryPx: r2(entryPx),
    spyEntryPx: posNum(raw.spyEntryPx) != null ? r2(raw.spyEntryPx) : null,
    aPlusScore: num(raw.aPlusScore) != null ? Math.round(raw.aPlusScore) : null,
    rs: num(raw.rs) != null ? Math.round(raw.rs) : null,
    zvr: num(raw.zvr) != null ? r2(raw.zvr) : null,
    cr: num(raw.cr) != null ? Math.round(raw.cr) : null,
    theme: raw.theme ? String(raw.theme).trim() : null,
    regime: normalizeRegime(raw.regime),
    fwd: normalizeFwd(raw.fwd),
    mfe: num(raw.mfe),
    mae: num(raw.mae),
    spyExcess5d: num(raw.spyExcess5d),
  };
}

function entryKey(date, ticker, signalType) {
  return `${date}|${ticker}|${signalType}`;
}

function sortEntries(entries) {
  return [...entries].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.ticker.localeCompare(b.ticker) ||
      a.signalType.localeCompare(b.signalType)
  );
}

/**
 * Append and deduplicate daily triggered signals into a persistent ledger.
 * Dedupe key: (date, ticker, signalType). Never deletes historical entries.
 */
export function appendDailySignals(existingLedger, { date, regime, spyClose, signals } = {}) {
  const base = existingLedger && typeof existingLedger === "object" ? existingLedger : createEmptyLedger();
  const byKey = new Map();
  const entryDates = [];

  for (const raw of Array.isArray(base.entries) ? base.entries : []) {
    const clean = normalizeExistingEntry(raw);
    if (!clean) continue;
    byKey.set(entryKey(clean.date, clean.ticker, clean.signalType), clean);
    entryDates.push(clean.date);
  }

  const batchDate = isIsoDate(date) ? date : null;
  const batchRegime = normalizeRegime(regime);
  const batchSpy = posNum(spyClose) != null ? r2(spyClose) : null;

  if (batchDate && Array.isArray(signals)) {
    for (const s of signals) {
      if (!s || typeof s !== "object") continue;
      const ticker = s.ticker ? String(s.ticker).trim().toUpperCase() : "";
      const signalType = normalizeSignalType(s.signalType ?? s.type);
      const rawPx = posNum(s.entryPx) ?? posNum(s.price) ?? posNum(s.close);
      if (!ticker || !signalType || rawPx == null) continue;

      const sigDate = isIsoDate(s.date) ? s.date : batchDate;
      const sigRegime = s.regime != null ? normalizeRegime(s.regime) : batchRegime;
      const sigSpy = posNum(s.spyEntryPx) != null ? r2(s.spyEntryPx) : batchSpy;
      const key = entryKey(sigDate, ticker, signalType);

      const prev = byKey.get(key);
      if (prev) {
        // Dedupe: keep established entryPx & forward returns; only backfill missing metadata.
        byKey.set(key, {
          ...prev,
          spyEntryPx: prev.spyEntryPx ?? sigSpy,
          aPlusScore: prev.aPlusScore ?? (num(s.aPlusScore) != null ? Math.round(s.aPlusScore) : null),
          rs: prev.rs ?? (num(s.rs) != null ? Math.round(s.rs) : null),
          zvr: prev.zvr ?? (num(s.zvr) != null ? r2(s.zvr) : null),
          cr: prev.cr ?? (num(s.cr) != null ? Math.round(s.cr) : null),
          theme: prev.theme ?? (s.theme ? String(s.theme).trim() : null),
          regime: prev.regime !== "UNKNOWN" ? prev.regime : sigRegime,
        });
      } else {
        byKey.set(key, {
          date: sigDate,
          ticker,
          signalType,
          entryPx: r2(rawPx),
          spyEntryPx: sigSpy,
          aPlusScore: num(s.aPlusScore) != null ? Math.round(s.aPlusScore) : null,
          rs: num(s.rs) != null ? Math.round(s.rs) : null,
          zvr: num(s.zvr) != null ? r2(s.zvr) : null,
          cr: num(s.cr) != null ? Math.round(s.cr) : null,
          theme: s.theme ? String(s.theme).trim() : null,
          regime: sigRegime,
          fwd: { d1: null, d5: null, d10: null, d20: null },
          mfe: null,
          mae: null,
          spyExcess5d: null,
        });
        entryDates.push(sigDate);
      }
    }
  }

  const tradingDates = mergeDates(base.tradingDates, entryDates, batchDate ? [batchDate] : []);
  const entries = sortEntries([...byKey.values()]);
  const updated = mergeDates([base.updated], tradingDates).slice(-1)[0] ?? null;

  return {
    version: LEDGER_VERSION,
    updated,
    tradingDates,
    entries,
  };
}

function readBarFromCloseEntry(val) {
  if (posNum(val) != null) {
    return { close: val, high: val, low: val };
  }
  if (val && typeof val === "object") {
    const close = posNum(val.close) ?? posNum(val.price) ?? posNum(val.c);
    if (close == null) return null;
    const high = posNum(val.high) ?? posNum(val.dayHigh) ?? posNum(val.h) ?? close;
    const low = posNum(val.low) ?? posNum(val.dayLow) ?? posNum(val.l) ?? close;
    return { close, high: Math.max(high, close), low: Math.min(low, close) };
  }
  return null;
}

function getCloseFromMap(closeMap, ticker) {
  if (!closeMap || !ticker) return null;
  if (closeMap instanceof Map) {
    return readBarFromCloseEntry(closeMap.get(ticker) ?? closeMap.get(ticker.toUpperCase()));
  }
  if (typeof closeMap === "object") {
    return readBarFromCloseEntry(closeMap[ticker] ?? closeMap[ticker.toUpperCase()]);
  }
  return null;
}

/**
 * Lightweight daily updater: stamps today's close onto open ledger entries whose
 * trading-day offset falls on T+1, T+5, T+10, or T+20, and updates running MFE/MAE
 * and 5d SPY-excess alpha. Idempotent if re-run for the same date.
 */
export function stampDailyCloses(ledger, closeMap, spyClose, date) {
  const base = ledger && typeof ledger === "object" ? ledger : createEmptyLedger();
  const baseEntries = (Array.isArray(base.entries) ? base.entries : [])
    .map(normalizeExistingEntry)
    .filter(Boolean);

  if (!isIsoDate(date)) {
    return {
      version: LEDGER_VERSION,
      updated: base.updated ?? null,
      tradingDates: mergeDates(base.tradingDates, baseEntries.map((e) => e.date)),
      entries: sortEntries(baseEntries),
    };
  }

  const tradingDates = mergeDates(base.tradingDates, baseEntries.map((e) => e.date), [date]);
  const dateIdx = tradingDates.indexOf(date);
  const spyBar = getCloseFromMap(closeMap, "SPY");
  const effSpyClose = posNum(spyClose) ?? spyBar?.close ?? null;

  const updatedEntries = baseEntries.map((entry) => {
    if (entry.date >= date) return entry;
    const entryIdx = tradingDates.indexOf(entry.date);
    const offset = entryIdx >= 0 ? dateIdx - entryIdx : tradingDates.filter((d) => d > entry.date && d <= date).length;
    if (offset < 1 || offset > MAX_HORIZON) return entry;

    const bar = getCloseFromMap(closeMap, entry.ticker);
    if (!bar) return entry;

    const closeRet = pctReturn(entry.entryPx, bar.close);
    if (closeRet == null) return entry;

    const favRet = pctReturn(entry.entryPx, bar.high) ?? closeRet;
    const advRet = pctReturn(entry.entryPx, bar.low) ?? closeRet;

    const fwd = { ...entry.fwd };
    let spyExcess5d = entry.spyExcess5d;

    if (offset === 1) fwd.d1 = closeRet;
    if (offset === 5) {
      fwd.d5 = closeRet;
      if (entry.spyEntryPx > 0 && effSpyClose != null) {
        const spyRet = pctReturn(entry.spyEntryPx, effSpyClose);
        if (spyRet != null) spyExcess5d = r2(closeRet - spyRet);
      }
    }
    if (offset === 10) fwd.d10 = closeRet;
    if (offset === 20) fwd.d20 = closeRet;

    const mfe = r2(Math.max(entry.mfe ?? 0, favRet));
    const mae = r2(Math.min(entry.mae ?? 0, advRet));

    return {
      ...entry,
      fwd,
      mfe,
      mae,
      spyExcess5d,
    };
  });

  const updated = mergeDates([base.updated], tradingDates).slice(-1)[0] ?? date;
  return {
    version: LEDGER_VERSION,
    updated,
    tradingDates,
    entries: sortEntries(updatedEntries),
  };
}

function indexPriceHistory(priceHistoryByTicker) {
  const byTicker = new Map();
  const discoveredDates = [];

  if (!priceHistoryByTicker) return { byTicker, discoveredDates };
  const pairs =
    priceHistoryByTicker instanceof Map
      ? [...priceHistoryByTicker.entries()]
      : Object.entries(priceHistoryByTicker);

  for (const [rawTicker, series] of pairs) {
    const ticker = String(rawTicker || "").trim().toUpperCase();
    if (!ticker || !series) continue;
    const dateMap = new Map();

    if (Array.isArray(series)) {
      for (const row of series) {
        if (!row || !isIsoDate(row.date)) continue;
        const bar = readBarFromCloseEntry(row);
        if (bar) {
          dateMap.set(row.date, bar);
          discoveredDates.push(row.date);
        }
      }
    } else if (series instanceof Map) {
      for (const [dt, val] of series.entries()) {
        if (!isIsoDate(dt)) continue;
        const bar = readBarFromCloseEntry(val);
        if (bar) {
          dateMap.set(dt, bar);
          discoveredDates.push(dt);
        }
      }
    } else if (typeof series === "object") {
      for (const [dt, val] of Object.entries(series)) {
        if (!isIsoDate(dt)) continue;
        const bar = readBarFromCloseEntry(val);
        if (bar) {
          dateMap.set(dt, bar);
          discoveredDates.push(dt);
        }
      }
    }

    if (dateMap.size) byTicker.set(ticker, dateMap);
  }

  return { byTicker, discoveredDates };
}

/**
 * Batch forward-return evaluator across multi-day price histories.
 * Stamps T+1, T+5, T+10, T+20 returns, running MFE/MAE across 1..20 sessions,
 * and 5d SPY-excess alpha while preserving previously stamped values if history is partial.
 */
export function evaluateForwardReturns(ledger, priceHistoryByTicker, tradingDates = null) {
  const base = ledger && typeof ledger === "object" ? ledger : createEmptyLedger();
  const baseEntries = (Array.isArray(base.entries) ? base.entries : [])
    .map(normalizeExistingEntry)
    .filter(Boolean);

  const { byTicker, discoveredDates } = indexPriceHistory(priceHistoryByTicker);
  const allDates = mergeDates(
    base.tradingDates,
    baseEntries.map((e) => e.date),
    Array.isArray(tradingDates) ? tradingDates : [],
    discoveredDates
  );
  const spySeries = byTicker.get("SPY") || null;

  const updatedEntries = baseEntries.map((entry) => {
    const series = byTicker.get(entry.ticker);
    if (!series) return entry;

    const entryIdx = allDates.indexOf(entry.date);
    if (entryIdx < 0) return entry;

    const spyEntryPx = entry.spyEntryPx ?? spySeries?.get(entry.date)?.close ?? null;
    const fwd = { ...entry.fwd };
    let spyExcess5d = entry.spyExcess5d;
    let mfe = entry.mfe;
    let mae = entry.mae;

    const maxIdx = Math.min(allDates.length - 1, entryIdx + MAX_HORIZON);
    for (let idx = entryIdx + 1; idx <= maxIdx; idx++) {
      const offset = idx - entryIdx;
      const d = allDates[idx];
      const bar = series.get(d);
      if (!bar) continue;

      const closeRet = pctReturn(entry.entryPx, bar.close);
      if (closeRet == null) continue;

      const favRet = pctReturn(entry.entryPx, bar.high) ?? closeRet;
      const advRet = pctReturn(entry.entryPx, bar.low) ?? closeRet;
      mfe = r2(Math.max(mfe ?? 0, favRet));
      mae = r2(Math.min(mae ?? 0, advRet));

      for (const [key, h] of HORIZON_OFFSETS) {
        if (offset === h) {
          fwd[key] = closeRet;
          if (h === 5 && spyEntryPx > 0) {
            const spyBar = spySeries?.get(d);
            if (spyBar) {
              const spyRet = pctReturn(spyEntryPx, spyBar.close);
              if (spyRet != null) spyExcess5d = r2(closeRet - spyRet);
            }
          }
        }
      }
    }

    return {
      ...entry,
      spyEntryPx: spyEntryPx != null ? r2(spyEntryPx) : null,
      fwd,
      mfe,
      mae,
      spyExcess5d,
    };
  });

  const updated = mergeDates([base.updated], allDates).slice(-1)[0] ?? null;
  return {
    version: LEDGER_VERSION,
    updated,
    tradingDates: allDates,
    entries: sortEntries(updatedEntries),
  };
}

function computeBucketStats(entries, { minSample = 1, baseline = null } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const d1 = [];
  const d5 = [];
  const d10 = [];
  const d20 = [];
  const spyEx5 = [];
  const mfes = [];
  const maes = [];

  for (const e of list) {
    if (num(e?.fwd?.d1) != null) d1.push(e.fwd.d1);
    if (num(e?.fwd?.d5) != null) d5.push(e.fwd.d5);
    if (num(e?.fwd?.d10) != null) d10.push(e.fwd.d10);
    if (num(e?.fwd?.d20) != null) d20.push(e.fwd.d20);
    if (num(e?.spyExcess5d) != null) spyEx5.push(e.spyExcess5d);
    if (num(e?.mfe) != null) mfes.push(e.mfe);
    if (num(e?.mae) != null) maes.push(e.mae);
  }

  const calcExpectancy = (rets) => {
    if (rets.length < minSample) return { winRate: null, avgWin: null, avgLoss: null, expectancy: null };
    const wins = rets.filter((v) => v > 0);
    const losses = rets.filter((v) => v <= 0);
    const pWin = wins.length / rets.length;
    const pLoss = losses.length / rets.length;
    const avgWin = wins.length ? wins.reduce((s, v) => s + v, 0) / wins.length : 0;
    const avgLoss = losses.length ? losses.reduce((s, v) => s + v, 0) / losses.length : 0;
    return {
      winRate: r2(pWin * 100),
      avgWin: wins.length ? r2(avgWin) : null,
      avgLoss: losses.length ? r2(avgLoss) : null,
      expectancy: r2(pWin * avgWin + pLoss * avgLoss),
    };
  };

  const e5 = calcExpectancy(d5);
  const e20 = calcExpectancy(d20);

  const medianRet1d = d1.length >= minSample ? medianOf(d1) : null;
  const medianRet5d = d5.length >= minSample ? medianOf(d5) : null;
  const medianRet10d = d10.length >= minSample ? medianOf(d10) : null;
  const medianRet20d = d20.length >= minSample ? medianOf(d20) : null;
  const medianSpyExcess5d = spyEx5.length >= minSample ? medianOf(spyEx5) : null;
  const avgMfe = mfes.length >= minSample ? meanOf(mfes) : null;
  const avgMae = maes.length >= minSample ? meanOf(maes) : null;

  const edge5d =
    medianRet5d != null && baseline?.medianRet5d != null
      ? r2(medianRet5d - baseline.medianRet5d)
      : null;
  const edge20d =
    medianRet20d != null && baseline?.medianRet20d != null
      ? r2(medianRet20d - baseline.medianRet20d)
      : null;

  return {
    count: list.length,
    n1: d1.length,
    n5: d5.length,
    n10: d10.length,
    n20: d20.length,
    winRate5d: e5.winRate,
    winRate20d: e20.winRate,
    medianRet1d,
    medianRet5d,
    medianRet10d,
    medianRet20d,
    medianSpyExcess5d,
    avgMfe,
    avgMae,
    avgWin5d: e5.avgWin,
    avgLoss5d: e5.avgLoss,
    expectancy5d: e5.expectancy,
    expectancy20d: e20.expectancy,
    expectancy: e5.expectancy ?? e20.expectancy,
    edge5d,
    edge20d,
    meetsMinSample: d5.length >= minSample || d20.length >= minSample,
  };
}

/**
 * Summarize persistent signal ledger attribution:
 *  - Unconditional baseline (`overall`) modeled after signalStudy in src/indicators.js
 *  - Per-signalType hit rates, median T+5 / T+20 returns, SPY-excess alpha, avg MFE/MAE, expectancy, and edge vs baseline
 *  - Per-regime (YES / CAUTION / NO) breakdown and regime × signal matrix
 */
export function summarizeAttribution(ledger, { minSample = 1 } = {}) {
  const entries = (Array.isArray(ledger?.entries) ? ledger.entries : [])
    .map(normalizeExistingEntry)
    .filter(Boolean);
  const safeMin = Math.max(1, Number.isFinite(minSample) ? Math.floor(minSample) : 1);

  const overall = computeBucketStats(entries, { minSample: safeMin });

  // Collect canonical signal types first, plus any custom types present in the ledger.
  const seenTypes = new Set(SIGNAL_TYPES);
  for (const e of entries) seenTypes.add(e.signalType);
  const signalOrder = [...seenTypes];

  const bySignal = {};
  const signals = [];
  for (const sig of signalOrder) {
    const subset = entries.filter((e) => e.signalType === sig);
    const stats = computeBucketStats(subset, { minSample: safeMin, baseline: overall });
    const row = { signalType: sig, ...stats };
    bySignal[sig] = row;
    signals.push(row);
  }

  const byRegime = {};
  const regimes = [];
  const byRegimeAndSignal = {};
  for (const reg of REGIMES) {
    const regEntries = entries.filter((e) => e.regime === reg);
    const stats = computeBucketStats(regEntries, { minSample: safeMin, baseline: overall });
    const row = { regime: reg, ...stats };
    byRegime[reg] = row;
    regimes.push(row);

    const perSig = {};
    for (const sig of signalOrder) {
      const sub = regEntries.filter((e) => e.signalType === sig);
      perSig[sig] = {
        signalType: sig,
        regime: reg,
        ...computeBucketStats(sub, { minSample: safeMin, baseline: stats }),
      };
    }
    byRegimeAndSignal[reg] = perSig;
  }

  const dateSpan = entries.length
    ? { first: entries[0].date, last: entries[entries.length - 1].date }
    : { first: null, last: null };

  return {
    version: ledger?.version ?? LEDGER_VERSION,
    updated: ledger?.updated ?? dateSpan.last,
    totalEntries: entries.length,
    tradingDays: Array.isArray(ledger?.tradingDates) ? ledger.tradingDates.length : 0,
    dateSpan,
    minSample: safeMin,
    overall,
    bySignal,
    signals,
    byRegime,
    regimes,
    byRegimeAndSignal,
  };
}

function summarizeApexCohort(rows) {
  const rets = rows.map((r) => r.ret).filter((v) => num(v) != null);
  const peaks = rows.map((r) => r.peakRet).filter((v) => num(v) != null);
  const wins = rets.filter((v) => v > 0);
  return {
    n: rows.length,
    hitRate: rets.length ? r2((wins.length / rets.length) * 100) : null,
    medianRet: medianOf(rets),
    meanRet: meanOf(rets),
    avgPeakRet: meanOf(peaks),
  };
}

/**
 * Parse public/data/apex_evidence.json & public/data/apex_campaigns.json into a compact
 * attribution summary so existing tracked campaign returns surface immediately on day 1.
 */
export function summarizeApexEvidence(apexEvidenceJson, apexCampaignsJson = null) {
  const ev = apexEvidenceJson && typeof apexEvidenceJson === "object" ? apexEvidenceJson : null;
  const camps = apexCampaignsJson && typeof apexCampaignsJson === "object" ? apexCampaignsJson : {};

  const todayApex = Array.isArray(ev?.todayApex)
    ? ev.todayApex.map((t) => String(t || "").trim().toUpperCase()).filter(Boolean)
    : [];
  const todayOnDeck = Array.isArray(ev?.todayOnDeck)
    ? ev.todayOnDeck.map((t) => String(t || "").trim().toUpperCase()).filter(Boolean)
    : [];
  const todayApexSet = new Set(todayApex);

  const openCampaigns = [];
  const seenOpen = new Set();

  for (const row of Array.isArray(ev?.open) ? ev.open : []) {
    const ticker = row?.t ? String(row.t).trim().toUpperCase() : "";
    if (!ticker || seenOpen.has(ticker)) continue;
    seenOpen.add(ticker);
    const meta = camps[ticker] || {};
    const entryPx = posNum(meta.px);
    const peakPx = posNum(meta.peak);
    const peakRet = entryPx != null && peakPx != null ? pctReturn(entryPx, peakPx) : null;
    const ret = num(row.ret);
    openCampaigns.push({
      ticker,
      status: "open",
      entered: row.entered || meta.entered || null,
      lastSeen: meta.last_seen || null,
      layer: meta.layer || null,
      ondeck: Boolean(row.ondeck ?? meta.ondeck),
      entryPx: entryPx != null ? r2(entryPx) : null,
      peakPx: peakPx != null ? r2(peakPx) : null,
      peakRet,
      ret: ret != null ? r2(ret) : null,
      offPeak: num(row.offPeak) != null ? r2(row.offPeak) : null,
      isTodayApex: todayApexSet.has(ticker),
    });
  }

  // If apex_campaigns.json has entries not listed in apex_evidence.open, include them gracefully.
  if (!ev && Object.keys(camps).length > 0) {
    for (const [rawTk, meta] of Object.entries(camps)) {
      const ticker = String(rawTk || "").trim().toUpperCase();
      if (!ticker || seenOpen.has(ticker) || !meta || typeof meta !== "object") continue;
      seenOpen.add(ticker);
      const entryPx = posNum(meta.px);
      const peakPx = posNum(meta.peak);
      const peakRet = entryPx != null && peakPx != null ? pctReturn(entryPx, peakPx) : null;
      openCampaigns.push({
        ticker,
        status: "open",
        entered: meta.entered || null,
        lastSeen: meta.last_seen || null,
        layer: meta.layer || null,
        ondeck: Boolean(meta.ondeck),
        entryPx: entryPx != null ? r2(entryPx) : null,
        peakPx: peakPx != null ? r2(peakPx) : null,
        peakRet,
        ret: peakRet,
        offPeak: 0,
        isTodayApex: todayApexSet.has(ticker),
      });
    }
  }

  const closedCampaigns = [];
  for (const row of Array.isArray(ev?.closed?.detail) ? ev.closed.detail : []) {
    const ticker = row?.t || row?.ticker ? String(row.t || row.ticker).trim().toUpperCase() : "";
    if (!ticker) continue;
    const meta = camps[ticker] || {};
    const entryPx = posNum(row.px) ?? posNum(meta.px);
    const peakPx = posNum(row.peak) ?? posNum(meta.peak);
    const peakRet =
      num(row.peakRet) ?? (entryPx != null && peakPx != null ? pctReturn(entryPx, peakPx) : null);
    const ret = num(row.ret);
    closedCampaigns.push({
      ticker,
      status: "closed",
      entered: row.entered || meta.entered || null,
      lastSeen: row.exited || row.closed || meta.last_seen || null,
      layer: row.layer || meta.layer || null,
      ondeck: Boolean(row.ondeck ?? meta.ondeck),
      entryPx: entryPx != null ? r2(entryPx) : null,
      peakPx: peakPx != null ? r2(peakPx) : null,
      peakRet: peakRet != null ? r2(peakRet) : null,
      ret: ret != null ? r2(ret) : null,
      offPeak: num(row.offPeak) != null ? r2(row.offPeak) : null,
      isTodayApex: false,
    });
  }

  const campaigns = [...openCampaigns, ...closedCampaigns].sort(
    (a, b) => (b.ret ?? -Infinity) - (a.ret ?? -Infinity) || a.ticker.localeCompare(b.ticker)
  );

  const allStats = summarizeApexCohort(campaigns);
  const fromOnDeckStats = summarizeApexCohort(campaigns.filter((c) => c.ondeck));
  const coldStats = summarizeApexCohort(campaigns.filter((c) => !c.ondeck));
  const openStats = summarizeApexCohort(openCampaigns);
  const closedStats = summarizeApexCohort(closedCampaigns);

  const layerMap = new Map();
  for (const c of campaigns) {
    const key = c.layer || "Unassigned";
    if (!layerMap.has(key)) layerMap.set(key, []);
    layerMap.get(key).push(c);
  }
  const byLayer = [...layerMap.entries()]
    .map(([layer, rows]) => ({
      layer,
      ...summarizeApexCohort(rows),
      tickers: rows.map((r) => r.ticker),
    }))
    .sort((a, b) => (b.medianRet ?? -Infinity) - (a.medianRet ?? -Infinity) || b.n - a.n || a.layer.localeCompare(b.layer));

  const ranked = campaigns.filter((c) => c.ret != null);
  const best = ranked.length ? ranked[0] : null;
  const worst = ranked.length ? ranked[ranked.length - 1] : null;

  return {
    updated: ev?.updated ?? null,
    totalTracked: campaigns.length,
    openCount: openCampaigns.length,
    closedCount: closedCampaigns.length,
    todayApexCount: todayApex.length,
    todayOnDeckCount: todayOnDeck.length,
    todayApex,
    todayOnDeck,
    hitRate: allStats.hitRate,
    medianRet: allStats.medianRet,
    meanRet: allStats.meanRet,
    avgPeakRet: allStats.avgPeakRet,
    cohorts: {
      all: allStats,
      open: openStats,
      closed: closedStats,
      fromOnDeck: fromOnDeckStats,
      cold: coldStats,
    },
    byLayer,
    best,
    worst,
    campaigns,
  };
}
