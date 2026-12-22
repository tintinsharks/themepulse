// ── Stateful 15-Minute Intraday Analyst Engine ──────────────────────────────
//
// Pure, deterministic memory & delta engine that turns individual ThemePulse
// snapshots into a cumulative, context-building intraday tape journal:
//   - Regular Trading Hours (RTH) gate: 09:30–16:05 ET, Mon–Fri, non-holidays
//   - Structured per-pass snapshot extraction (indices, Market Gate, Leader Damage,
//     TML breadth, Surging layers, My 2026 DNA hits, 30m pivots, Tier-1 & Go-To queues)
//   - 15-minute & open-to-now deltas (expanding vs fading tape, damage sirens)
//   - Layer rotation streaks (persistent leadership vs newly surging vs fading)
//   - Ticker conviction tracking (building conviction vs newly triggered vs squatting traps)
//   - Cross-day carryover comparison against the prior session's closing snapshot

import { computeDruckenmillerRoc2, zvrFor } from "./math.js";
import { partitionSurgingLayers } from "./executionGuardrails.js";
import { buildTier1ConfluenceSetups } from "./gotoAnalysis.js";
import {
  buildCrossScannerLeaders,
  buildEarningsGuardrails,
  buildTrueMarketLeadersPulse,
  formatEarningsTag,
} from "./playbookLeadersMath.js";
import { scoreWinnerDna } from "./winnerDnaMath.js";

const HEALTH_RE = /\b(health|biotech|pharma|medtech|medical|oncology|genomics|glp-1|therapeutics|hospital|managed care|diagnostics|life sci)/i;
const isHealthLayer = (l) => HEALTH_RE.test(`${l?.theme || ""} ${l?.name || ""}`);

const r1 = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const r2 = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const fmtPct = (v, d = 1) =>
  typeof v === "number" && Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(d)}%` : "—";
const fmtDelta = (v, d = 1, suf = "") =>
  typeof v === "number" && Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(d)}${suf}` : "—";
const fmtNum = (v, d = 1, suf = "") =>
  typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(d)}${suf}` : "—";

export function getEtClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const g = (t) => parts.find((p) => p.type === t)?.value || "";
  const date = `${g("year")}-${g("month")}-${g("day")}`;
  const hour = Number(g("hour"));
  const min = Number(g("minute"));
  const mins = hour * 60 + min;
  const hhmm = `${g("hour")}:${g("minute")}`;
  const pretty = `${g("weekday")} ${date} ${hhmm} ET`;
  return { date, weekday: g("weekday"), hour, min, mins, hhmm, pretty };
}

export function getPtClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const g = (t) => parts.find((p) => p.type === t)?.value || "";
  const date = `${g("year")}-${g("month")}-${g("day")}`;
  const hour = Number(g("hour"));
  const min = Number(g("minute"));
  const mins = hour * 60 + min;
  const hhmm = `${g("hour")}:${g("minute")}`;
  const pretty = `${g("weekday")} ${date} ${hhmm} PT`;
  return { date, weekday: g("weekday"), hour, min, mins, hhmm, pretty };
}

/**
 * Check whether `now` is within US Equity Regular Trading Hours:
 * Mon–Fri, non-holiday, 09:30–16:05 ET (inclusive of close snapshot).
 */
export function isRegularMarketHours(now = new Date(), { isHolidayFn = null } = {}) {
  const et = getEtClock(now);
  if (et.weekday === "Sat" || et.weekday === "Sun") {
    return { open: false, reason: `Weekend (${et.pretty})`, et };
  }
  if (typeof isHolidayFn === "function" && isHolidayFn(et.date)) {
    return { open: false, reason: `US Market Holiday (${et.date})`, et };
  }
  const OPEN_MIN = 9 * 60 + 30; // 09:30 ET
  const CLOSE_MIN = 16 * 60 + 5; // 16:05 ET (allows 4:00 PM ET closing bar)
  if (et.mins < OPEN_MIN) {
    return { open: false, reason: `Pre-market (${et.pretty}; opens 09:30 ET)`, et };
  }
  if (et.mins > CLOSE_MIN) {
    return { open: false, reason: `After-hours (${et.pretty}; closed 16:00 ET)`, et };
  }
  return { open: true, reason: "RTH", et };
}

export function getIntradayPhase(et) {
  if (et.mins < 10 * 60 + 30) {
    return { id: "open-thrust", label: "Opening Thrust (9:30–10:30 ET)" };
  }
  if (et.mins < 12 * 60) {
    return { id: "mid-morning", label: "Mid-Morning Follow-Through (10:30–12:00 ET)" };
  }
  if (et.mins < 14 * 60) {
    return { id: "midday", label: "Midday Rotation Radar (12:00–14:00 ET)" };
  }
  if (et.mins < 15 * 60 + 15) {
    return { id: "afternoon", label: "Afternoon Leaders & Pullbacks (14:00–15:15 ET)" };
  }
  return { id: "power-hour", label: "Power Hour Confirmation (15:15–16:00 ET)" };
}

/**
 * Extract a compact, structured JSON checkpoint from a live ThemePulse playbook run.
 */
export function buildIntradaySnapshot({
  res,
  orhSet = new Set(),
  pivotByTicker = new Map(),
  vcsByTicker = new Map(),
  now = new Date(),
}) {
  const et = getEtClock(now);
  const pt = getPtClock(now);
  const phase = getIntradayPhase(et);
  const stockMap = res?.stockMap || {};
  const liveQuotes = res?.liveQuotes instanceof Map ? res.liveQuotes : new Map();
  const tickerLayer = res?.tickerLayer || {};
  const layers = res?.layers || [];
  const spyChg = typeof res?.spyChg === "number" && Number.isFinite(res.spyChg) ? res.spyChg : null;

  const effectiveOrhSet = new Set(orhSet instanceof Set ? orhSet : []);
  if (pivotByTicker instanceof Map) {
    for (const [tk, pv] of pivotByTicker.entries()) {
      if (pv?.orStatus === "ORH_BO" || pv?.openingRange?.status === "ORH_BO") effectiveOrhSet.add(tk);
    }
  }

  // Indices & Market Gate
  const indices = {};
  for (const idx of res?.market?.indices || []) {
    if (!idx?.ticker) continue;
    indices[idx.ticker] = {
      chg: r2(idx.change),
      cr: idx.cr != null ? Math.round(idx.cr) : null,
      px: r2(idx.price),
      maStatus: idx.maStatus || "",
      belowMajor: /below/i.test(idx.maStatus || ""),
    };
  }
  const mq = res?.market;
  const mm = mq?.monitor || (mq?.decision || mq?.score != null ? mq : null);
  const belowCount = Object.values(indices).filter((x) => x.belowMajor).length;
  const redLight = Boolean(
    (mm?.decision && String(mm.decision).toUpperCase() === "NO") ||
    (typeof mm?.score === "number" && mm.score < 55) ||
    belowCount >= 2
  );

  const marketGate = {
    decision: mm?.decision || "—",
    score: typeof mm?.score === "number" ? Math.round(mm.score) : null,
    regime: mm?.regime || "—",
    size: mm?.positionSize || "—",
    vix: r2(mq?.vix?.price),
    vixChg: r2(mq?.vix?.change),
    tnx: r2(mq?.tnx?.price),
    breakouts: res?.breakoutCount ?? 0,
    movers: res?.moverCount ?? 0,
    redLight,
  };

  // Leader Damage
  const damagedList = (res?.leaderDamage?.damagedLeaders || []).map((d) => ({
    ticker: d.ticker,
    chg: r1(d.chg),
    zvr: r1(d.zvr),
    cr: d.cr != null ? Math.round(d.cr) : null,
  }));

  // Earnings guardrails & TML / Cross-Scanner / Tier-1
  const earningsGuardrails = buildEarningsGuardrails({ stockMap, tickerLayer });
  const tmlPulse = buildTrueMarketLeadersPulse({
    stockMap,
    liveQuotes,
    tickerLayer,
    layers,
    profiles: res?.profiles || null,
    pivotByTicker,
    vcsByTicker,
    spyChg,
    earningsGuardrails,
    now,
  });
  const crossLeaders = buildCrossScannerLeaders({
    stockMap,
    liveQuotes,
    layers,
    tickerLayer,
    tiers: res?.tiers || null,
    profiles: res?.profiles || null,
    themes: res?.themes || [],
    allScored: res?.allScored || null,
    epSignals: res?.epSignals || null,
    pegSetups: res?.pegSetups || null,
    historicalEarningsMovers: res?.historicalEarningsMovers || null,
    pivotByTicker,
    vcsByTicker,
    earningsGuardrails,
    now,
  });
  const quarantinedPins = new Set((crossLeaders.buyoutPins || []).map((p) => p.ticker));

  const bestSetups = buildTier1ConfluenceSetups({
    goToAnalysis: res?.goToAnalysis,
    presetScreens: res?.presetScreens,
    liveLayerHeat: res?.liveLayerHeat,
    layers,
    tickerLayer,
    stockMap,
    spyChg,
    orhSet: effectiveOrhSet,
  });

  // Surging live layers (non-health Leadership vs Relief Bounce)
  const surgingAll = (res?.liveLayerHeat?.surging || []).filter((r) => !isHealthLayer(r));
  const { leadership, reliefBounces } = partitionSurgingLayers(surgingAll);
  const mapLayer = (r, isRelief) => ({
    key: `${r.theme}|${r.name}`,
    theme: r.theme,
    name: r.name,
    medChg: r2(r.medChg),
    vsSpy: r2(r.vsSpy),
    green: r.green,
    n: r.n,
    pctGreen: r.pctGreen,
    avgZvr: r2(r.avgZvr),
    breakouts: r.breakouts || 0,
    lyrRs: r.now ?? null,
    roc2: r.roc2 != null ? Math.round(r.roc2) : null,
    isReliefBounce: isRelief,
    topMovers: (r.topMovers || []).slice(0, 4).map((m) => m.t),
  });
  const surgingLayers = [
    ...leadership.slice(0, 10).map((r) => mapLayer(r, false)),
    ...reliefBounces.slice(0, 5).map((r) => mapLayer(r, true)),
  ];

  // Build unified tracked ticker map across My 2026 DNA, Tier-1, TML, Cross-Scanner, Presets, and Tight Pivots
  const scoredByTicker = new Map();
  for (const r of res?.allScored || []) {
    if (r?.ticker) scoredByTicker.set(r.ticker, r);
  }
  const layerMetaByKey = new Map();
  for (const l of layers) {
    layerMetaByKey.set(`${l.theme}|${l.name}`, { l, d2: computeDruckenmillerRoc2(l) });
  }

  const tracked = new Map();
  const upsertTracked = (tk, queueTag, extra = {}) => {
    if (!tk || quarantinedPins.has(tk)) return;
    const s = stockMap[tk];
    const q = liveQuotes.get(tk);
    const sc = scoredByTicker.get(tk);
    const tl = tickerLayer[tk];
    const px = q?.rthPrice ?? q?.price ?? sc?.price ?? s?.px_live ?? s?.close ?? null;
    const chg = q?.change ?? sc?.chg ?? s?.change_pct ?? null;
    const zvr =
      sc?.zvr ??
      (s && q?.volume > 0 ? zvrFor(s, q, res?.profiles, now) : null) ??
      (s?.rel_volume > 0 ? s.rel_volume : null);
    const cr = sc?.cr ?? (q?.high > q?.low && px != null ? ((px - q.low) / (q.high - q.low)) * 100 : null);
    const pv = pivotByTicker.get(tk);
    const dna = s ? scoreWinnerDna(s, q, zvr) : null;
    const layerKey = tl?.key || (tl?.theme && tl?.name ? `${tl.theme}|${tl.name}` : null);
    const lm = layerKey ? layerMetaByKey.get(layerKey) : null;
    const erTag = formatEarningsTag(tk, layerKey, earningsGuardrails);

    const existing = tracked.get(tk);
    if (existing) {
      if (queueTag && !existing.queues.includes(queueTag)) existing.queues.push(queueTag);
      Object.assign(existing, extra);
      return;
    }

    tracked.set(tk, {
      ticker: tk,
      theme: tl?.theme || sc?.theme || s?.sector || "—",
      layer: tl?.name || sc?.layer || s?.industry || "—",
      px: r2(px),
      chg: r2(chg),
      vsSpy: spyChg != null && chg != null ? r2(chg - spyChg) : null,
      zvr: r2(zvr),
      cr: cr != null ? Math.round(cr) : null,
      rs: s?.rs_rank ?? sc?.rs ?? null,
      roc2: lm?.d2?.roc2 != null ? Math.round(lm.d2.roc2) : null,
      dnaScore: dna?.qualifies ? dna.score : null,
      dnaTier: dna?.qualifies ? dna.tier : null,
      dnaTags: dna?.qualifies ? dna.tags.slice(0, 4) : [],
      pivotState: pv?.state || null,
      pivotEntry: r2(pv?.entry),
      pivotStop: r2(pv?.stop),
      pivotRiskPct: r1(pv?.riskPct),
      orh: effectiveOrhSet.has(tk),
      erTag: erTag || "",
      queues: queueTag ? [queueTag] : [],
      ...extra,
    });
  };

  // 1. Live My 2026 DNA matches (top 20 by score)
  const dnaCandidates = [];
  for (const [tk, s] of Object.entries(stockMap)) {
    if (!s || quarantinedPins.has(tk)) continue;
    const q = liveQuotes.get(tk);
    const zvr = q?.volume > 0 ? zvrFor(s, q, res?.profiles, now) : (s.rel_volume > 0 ? s.rel_volume : null);
    const dna = scoreWinnerDna(s, q, zvr);
    if (dna.qualifies) dnaCandidates.push({ tk, score: dna.score, rs: s.rs_rank || 0 });
  }
  dnaCandidates
    .sort((a, b) => b.score - a.score || b.rs - a.rs)
    .slice(0, 20)
    .forEach(({ tk }) => upsertTracked(tk, "DNA"));

  // 2. Tier-1 Best Setups, TML non-health, Cross-Scanner non-health, Presets, Tight Pivots
  (bestSetups.tier1 || []).slice(0, 12).forEach((p) => upsertTracked(p.ticker, "Tier1"));
  (tmlPulse.nonHealth || []).slice(0, 12).forEach((t) => upsertTracked(t.ticker, "TML"));
  (crossLeaders.nonHealth || []).slice(0, 12).forEach((c) => upsertTracked(c.ticker, "CrossScan"));
  (res?.presetScreens?.tightBases?.picks || []).slice(0, 8).forEach((p) => upsertTracked(p.ticker, "2DT"));
  (res?.presetScreens?.early?.picks || []).slice(0, 8).forEach((p) => upsertTracked(p.ticker, "Early"));
  (res?.goToAnalysis?.leaders || []).slice(0, 8).forEach((p) => upsertTracked(p.ticker, "GoTo"));
  for (const [tk, pv] of pivotByTicker.entries()) {
    if ((pv?.state === "TRIGGERED" || pv?.state === "ARMED") && pv?.riskPct != null && pv.riskPct <= 2.0) {
      upsertTracked(tk, `30m-${pv.state}`);
    }
  }

  return {
    ts: now.toISOString(),
    date: et.date,
    etTime: et.hhmm,
    ptTime: pt.hhmm,
    etMins: et.mins,
    phaseId: phase.id,
    phaseLabel: phase.label,
    mode: res?.mode || "unknown",
    indices,
    marketGate,
    leaderDamage: {
      count: damagedList.length,
      tickers: damagedList.slice(0, 10),
    },
    tmlBreadth: {
      verdict: tmlPulse.breadth.verdict,
      green: tmlPulse.breadth.green,
      total: tmlPulse.breadth.total,
      pctGreen: tmlPulse.breadth.pctGreen,
      pctCr65: tmlPulse.breadth.pctCr65,
      medianVsSpy: r2(tmlPulse.breadth.medianVsSpy),
      nonHealthGreen: tmlPulse.nonHealthBreadth.green,
      nonHealthTotal: tmlPulse.nonHealthBreadth.total,
    },
    surgingLayers,
    trackedTickers: [...tracked.values()],
  };
}

/**
 * Idempotently append or replace a checkpoint in today's journal (dedupes same ET HH:MM).
 */
export function upsertSessionSnapshot(journal, snapshot) {
  const base = Array.isArray(journal?.passes) ? [...journal.passes] : [];
  const idx = base.findIndex((p) => p.etTime === snapshot.etTime && p.date === snapshot.date);
  if (idx >= 0) base[idx] = snapshot;
  else base.push(snapshot);
  base.sort((a, b) => (a.etMins ?? 0) - (b.etMins ?? 0));
  return {
    date: snapshot.date,
    updatedAt: snapshot.ts,
    passCount: base.length,
    passes: base,
  };
}

function classifyTapeTrend(dChg15m, dCr15m, dChgOpen) {
  if (dChg15m == null) return "OPENING";
  if (dChg15m >= 0.15 && (dCr15m == null || dCr15m >= 0)) return "EXPANDING";
  if (dChg15m <= -0.25 && dChgOpen != null && dChgOpen <= -0.3) return "REVERSING";
  if (dChg15m <= -0.15 || (dCr15m != null && dCr15m <= -12)) return "FADING";
  return "HOLDING";
}

/**
 * Compute cumulative intraday deltas & pattern evolution by comparing `current`
 * against all prior 15-minute passes from today (`priorPasses`) and optionally
 * yesterday's final closing checkpoint (`prevDayClose`).
 */
export function computeIntradayProgression(priorPasses = [], current, prevDayClose = null) {
  const history = Array.isArray(priorPasses) ? priorPasses : [];
  const prev = history.length ? history[history.length - 1] : null;
  const first = history.length ? history[0] : null;
  const passNumber = history.length + 1;
  const elapsedMins = first ? Math.max(0, (current.etMins ?? 0) - (first.etMins ?? 0)) : 0;

  // 1. Tape trajectory (SPY / QQQ / IWM / DIA)
  const tapeTrajectory = {};
  for (const sym of ["SPY", "QQQ", "IWM", "DIA"]) {
    const cur = current.indices?.[sym];
    if (!cur) continue;
    const p15 = prev?.indices?.[sym] || null;
    const pOpen = first?.indices?.[sym] || null;
    const dChg15m = p15?.chg != null && cur.chg != null ? r2(cur.chg - p15.chg) : null;
    const dCr15m = p15?.cr != null && cur.cr != null ? Math.round(cur.cr - p15.cr) : null;
    const dChgOpen = pOpen?.chg != null && cur.chg != null ? r2(cur.chg - pOpen.chg) : null;
    const dCrOpen = pOpen?.cr != null && cur.cr != null ? Math.round(cur.cr - pOpen.cr) : null;
    tapeTrajectory[sym] = {
      chg: cur.chg,
      cr: cur.cr,
      openChg: pOpen?.chg ?? cur.chg,
      prevChg: p15?.chg ?? null,
      dChg15m,
      dCr15m,
      dChgOpen,
      dCrOpen,
      maStatus: cur.maStatus,
      trend: classifyTapeTrend(dChg15m, dCr15m, dChgOpen),
    };
  }

  // 2. Risk, Market Gate, Leader Damage & TML Breadth deltas
  const prevDamagedSet = new Set((prev?.leaderDamage?.tickers || []).map((d) => d.ticker));
  const newlyDamaged = prev
    ? (current.leaderDamage?.tickers || []).filter((d) => !prevDamagedSet.has(d.ticker))
    : [];

  const riskDelta = {
    gateScore: current.marketGate?.score ?? null,
    dGate15m:
      prev?.marketGate?.score != null && current.marketGate?.score != null
        ? current.marketGate.score - prev.marketGate.score
        : null,
    dGateOpen:
      first?.marketGate?.score != null && current.marketGate?.score != null
        ? current.marketGate.score - first.marketGate.score
        : null,
    redLight: Boolean(current.marketGate?.redLight),
    damageCount: current.leaderDamage?.count ?? 0,
    dDamage15m:
      prev?.leaderDamage?.count != null
        ? (current.leaderDamage?.count ?? 0) - prev.leaderDamage.count
        : null,
    dDamageOpen:
      first?.leaderDamage?.count != null
        ? (current.leaderDamage?.count ?? 0) - first.leaderDamage.count
        : null,
    damageSiren: (current.leaderDamage?.count ?? 0) >= 8,
    newlyDamaged,
    tmlPctGreen: current.tmlBreadth?.pctGreen ?? null,
    dTmlPctGreen15m:
      prev?.tmlBreadth?.pctGreen != null && current.tmlBreadth?.pctGreen != null
        ? current.tmlBreadth.pctGreen - prev.tmlBreadth.pctGreen
        : null,
    tmlPctCr65: current.tmlBreadth?.pctCr65 ?? null,
    dTmlPctCr65_15m:
      prev?.tmlBreadth?.pctCr65 != null && current.tmlBreadth?.pctCr65 != null
        ? current.tmlBreadth.pctCr65 - prev.tmlBreadth.pctCr65
        : null,
  };

  // 3. Layer Rotation & Persistence
  const prevLayerMap = new Map((prev?.surgingLayers || []).map((l) => [l.key, l]));
  const allPasses = [...history, current];

  const newlySurging = [];
  const persistentLeaders = [];
  for (const curL of current.surgingLayers || []) {
    if (curL.isReliefBounce) continue;
    // Count consecutive trailing streak including current pass
    let streak = 1;
    let firstMed = curL.medChg;
    for (let i = history.length - 1; i >= 0; i--) {
      const hit = (history[i].surgingLayers || []).find((x) => x.key === curL.key && !x.isReliefBounce);
      if (hit) {
        streak += 1;
        firstMed = hit.medChg;
      } else {
        break;
      }
    }
    const prevL = prevLayerMap.get(curL.key);
    const dMed15m = prevL?.medChg != null && curL.medChg != null ? r2(curL.medChg - prevL.medChg) : null;
    if (!prevL && prev) {
      newlySurging.push({ ...curL, streak: 1, dMed15m });
    } else if (streak >= 2) {
      persistentLeaders.push({ ...curL, streak, firstMed, dMed15m });
    }
  }
  persistentLeaders.sort((a, b) => b.streak - a.streak || (b.medChg ?? 0) - (a.medChg ?? 0));

  const curLayerSet = new Set((current.surgingLayers || []).filter((l) => !l.isReliefBounce).map((l) => l.key));
  const fadingLayers = [];
  if (prev) {
    for (const pl of prev.surgingLayers || []) {
      if (pl.isReliefBounce) continue;
      if (!curLayerSet.has(pl.key)) {
        fadingLayers.push({ ...pl, reason: "Dropped off Surging" });
      }
    }
  }

  // 4. Ticker Conviction Evolution (New Triggers, Building Conviction, Squatting Traps, My 2026 DNA)
  const tickerHistoryMap = new Map();
  for (const pass of allPasses) {
    for (const t of pass.trackedTickers || []) {
      if (!tickerHistoryMap.has(t.ticker)) tickerHistoryMap.set(t.ticker, []);
      tickerHistoryMap.get(t.ticker).push({ etTime: pass.etTime, ...t });
    }
  }

  const prevTickerMap = new Map((prev?.trackedTickers || []).map((t) => [t.ticker, t]));
  const seenBeforeToday = new Set();
  for (const pass of history) {
    for (const t of pass.trackedTickers || []) seenBeforeToday.add(t.ticker);
  }

  const newTriggers = [];
  const buildingConviction = [];
  const squattingTraps = [];
  const dnaLiveHits = [];
  const tightPivots = [];

  for (const curT of current.trackedTickers || []) {
    const seq = tickerHistoryMap.get(curT.ticker) || [curT];
    const priorSeq = seq.slice(0, -1);
    const p15 = prevTickerMap.get(curT.ticker) || null;
    const dChg15m = p15?.chg != null && curT.chg != null ? r2(curT.chg - p15.chg) : null;
    const dCr15m = p15?.cr != null && curT.cr != null ? Math.round(curT.cr - p15.cr) : null;
    const dZvr15m = p15?.zvr != null && curT.zvr != null ? r2(curT.zvr - p15.zvr) : null;

    // Peak earlier readings today
    let peakChg = curT.chg ?? -999;
    let peakCr = curT.cr ?? -1;
    let firstChg = seq[0]?.chg ?? curT.chg;
    let firstZvr = seq[0]?.zvr ?? curT.zvr;
    let firstCr = seq[0]?.cr ?? curT.cr;
    for (const ptRow of priorSeq) {
      if (ptRow.chg != null && ptRow.chg > peakChg) peakChg = ptRow.chg;
      if (ptRow.cr != null && ptRow.cr > peakCr) peakCr = ptRow.cr;
    }

    const enriched = {
      ...curT,
      appearances: seq.length,
      firstChg,
      firstZvr,
      firstCr,
      peakChg: r2(peakChg),
      peakCr: peakCr >= 0 ? Math.round(peakCr) : null,
      dChg15m,
      dCr15m,
      dZvr15m,
      isNewToday: history.length > 0 && !seenBeforeToday.has(curT.ticker),
    };

    if (curT.dnaScore != null) dnaLiveHits.push(enriched);

    if (
      (curT.pivotState === "TRIGGERED" || curT.pivotState === "ARMED") &&
      curT.pivotRiskPct != null &&
      curT.pivotRiskPct <= 2.0
    ) {
      tightPivots.push(enriched);
    }

    const isActionableQueue = curT.queues.some((q) =>
      ["DNA", "Tier1", "GoTo", "2DT", "Early", "30m-TRIGGERED", "30m-ARMED"].includes(q)
    );

    // Newly triggered today (Pass 2+)
    if (enriched.isNewToday && isActionableQueue) {
      newTriggers.push(enriched);
    }

    // Squatting / fading trap check (peaked strong earlier today, now fading hard)
    const fadedFromPeakChg = priorSeq.length > 0 && peakChg >= 2.0 && curT.chg != null && curT.chg <= peakChg - 1.5;
    const collapsedCr = priorSeq.length > 0 && peakCr >= 70 && curT.cr != null && curT.cr <= 45;
    if (fadedFromPeakChg || collapsedCr) {
      squattingTraps.push(enriched);
      continue;
    }

    // Building conviction: seen >= 2 passes today, holding strong CR & positive or expanding gains
    if (
      seq.length >= 2 &&
      curT.cr != null &&
      curT.cr >= 70 &&
      curT.chg != null &&
      curT.chg >= 1.0 &&
      (firstChg == null || curT.chg >= firstChg - 0.3) &&
      ((curT.zvr != null && curT.zvr >= 1.2) || (dZvr15m != null && dZvr15m > 0))
    ) {
      buildingConviction.push(enriched);
    }
  }

  buildingConviction.sort((a, b) => b.appearances - a.appearances || (b.dnaScore ?? 0) - (a.dnaScore ?? 0) || (b.chg ?? 0) - (a.chg ?? 0));
  newTriggers.sort((a, b) => (b.dnaScore ?? 0) - (a.dnaScore ?? 0) || (b.zvr ?? 0) - (a.zvr ?? 0) || (b.chg ?? 0) - (a.chg ?? 0));
  squattingTraps.sort((a, b) => ((b.peakChg ?? 0) - (b.chg ?? 0)) - ((a.peakChg ?? 0) - (a.chg ?? 0)));
  dnaLiveHits.sort((a, b) => (b.dnaScore ?? 0) - (a.dnaScore ?? 0) || (b.chg ?? 0) - (a.chg ?? 0));
  tightPivots.sort((a, b) => (a.pivotRiskPct ?? 99) - (b.pivotRiskPct ?? 99));

  // 5. Cross-Day Carryover vs Yesterday's Close
  let crossDayCarryover = null;
  if (prevDayClose?.trackedTickers?.length) {
    const curByTk = new Map((current.trackedTickers || []).map((t) => [t.ticker, t]));
    const yestTop = prevDayClose.trackedTickers
      .filter((t) => (t.chg ?? 0) >= 2.0 && (t.cr ?? 0) >= 70)
      .sort((a, b) => (b.dnaScore ?? 0) - (a.dnaScore ?? 0) || (b.chg ?? 0) - (a.chg ?? 0))
      .slice(0, 10);
    const followThrough = [];
    const day2Fades = [];
    for (const yt of yestTop) {
      const ct = curByTk.get(yt.ticker);
      if (!ct || ct.chg == null) continue;
      if (ct.chg >= 0.5 && (ct.cr == null || ct.cr >= 60)) {
        followThrough.push({ ticker: yt.ticker, yestChg: yt.chg, todayChg: ct.chg, todayCr: ct.cr, todayZvr: ct.zvr });
      } else if (ct.chg <= -1.0 || (ct.cr != null && ct.cr < 35)) {
        day2Fades.push({ ticker: yt.ticker, yestChg: yt.chg, todayChg: ct.chg, todayCr: ct.cr });
      }
    }
    crossDayCarryover = {
      prevDate: prevDayClose.date,
      prevGate: prevDayClose.marketGate?.score ?? null,
      prevDamage: prevDayClose.leaderDamage?.count ?? null,
      followThrough,
      day2Fades,
    };
  }

  return {
    passNumber,
    elapsedMins,
    hasPriorPass: Boolean(prev),
    prevTime: prev?.etTime || null,
    openTime: first?.etTime || current.etTime,
    tapeTrajectory,
    riskDelta,
    layerProgression: { newlySurging, persistentLeaders, fadingLayers },
    tickerProgression: {
      buildingConviction: buildingConviction.slice(0, 10),
      newTriggers: newTriggers.slice(0, 10),
      squattingTraps: squattingTraps.slice(0, 8),
      dnaLiveHits: dnaLiveHits.slice(0, 12),
      tightPivots: tightPivots.slice(0, 8),
    },
    crossDayCarryover,
  };
}

/**
 * Render a concise, cumulative markdown desk briefing showing exact 15-min & open-to-now deltas.
 */
export function formatCumulativeAgentMarkdown({
  current,
  progression,
  history = [],
  deskNotes = [],
}) {
  const lines = [];
  const p = progression;
  const g = current.marketGate || {};
  const rd = p.riskDelta;

  lines.push(`# ThemePulse Stateful Intraday Agent — Pass #${p.passNumber} (${current.etTime} ET / ${current.ptTime} PT)`);
  lines.push(`_${current.date} · ${current.phaseLabel} · Mode: **${current.mode}**${p.hasPriorPass ? ` · Δ vs ${p.prevTime} ET (${p.elapsedMins}m since Open Pass #1)` : " · Session Baseline (Pass #1)"}_`);
  lines.push("");

  // Guardrail sirens first
  const sirens = [];
  if (rd.damageSiren) {
    sirens.push(`🚨 **LEADER DAMAGE SIREN (${rd.damageCount}${rd.dDamage15m != null ? `, ${fmtDelta(rd.dDamage15m, 0)} in 15m` : ""})** — ACTIVE DISTRIBUTION TRAP: freeze new buys & tighten stops`);
  }
  if (rd.redLight) {
    sirens.push(`🔴 **RED LIGHT (${g.decision} ${g.score ?? "—"}/100 · Size: ${g.size})** — NO NEW ENTRIES BEFORE POWER HOUR (\`3:30 PM ET / 12:30 PM PT\`, \`CR ≥ 75%\`, \`ZVR ≥ 1.3×\`)`);
  }
  if (sirens.length) {
    for (const s of sirens) lines.push(`> ${s}`);
    lines.push("");
  }

  // 1. Tape & Regime Trajectory
  lines.push("## 1. Tape & Risk Trajectory (Open → Prev 15m → Now)");
  lines.push("| Index | Open | Prev 15m | Now | Δ15m | CR% (Δ15m) | Trend | MA Status |");
  lines.push("|-------|-----:|---------:|----:|-----:|-----------:|-------|-----------|");
  for (const sym of ["SPY", "QQQ", "IWM", "DIA"]) {
    const t = p.tapeTrajectory[sym];
    if (!t) continue;
    const crStr = t.cr != null ? `${t.cr}%${t.dCr15m != null ? ` (${fmtDelta(t.dCr15m, 0)})` : ""}` : "—";
    lines.push(
      `| **${sym}** | ${fmtPct(t.openChg, 2)} | ${t.prevChg != null ? fmtPct(t.prevChg, 2) : "—"} | **${fmtPct(t.chg, 2)}** | ${t.dChg15m != null ? fmtDelta(t.dChg15m, 2, "%") : "—"} | ${crStr} | **${t.trend}** | ${t.maStatus || "—"} |`
    );
  }
  lines.push("");
  lines.push(
    `- **Market Gate**: **${g.decision}** ${g.score ?? "—"}/100${rd.dGate15m != null ? ` (${fmtDelta(rd.dGate15m, 0)} vs 15m)` : ""} · **VIX** ${fmtNum(g.vix, 2)} (${fmtPct(g.vixChg, 1)}) · **10Y** ${fmtNum(g.tnx, 2, "%")} · **Breakouts**: ${g.breakouts}`
  );
  lines.push(
    `- **TML Breadth (${current.tmlBreadth.verdict})**: ${current.tmlBreadth.green}/${current.tmlBreadth.total} green (**${current.tmlBreadth.pctGreen}%**${rd.dTmlPctGreen15m != null ? `, ${fmtDelta(rd.dTmlPctGreen15m, 0)}% in 15m` : ""}) · **CR ≥ 65%**: **${current.tmlBreadth.pctCr65}%**${rd.dTmlPctCr65_15m != null ? ` (${fmtDelta(rd.dTmlPctCr65_15m, 0)}%)` : ""} · **Med vsSPY**: ${fmtPct(current.tmlBreadth.medianVsSpy, 2)}`
  );
  lines.push(
    `- **Leader Damage**: **${rd.damageCount}**${rd.dDamage15m != null ? ` (${fmtDelta(rd.dDamage15m, 0)} in 15m · ${fmtDelta(rd.dDamageOpen, 0)} since Open)` : ""}${rd.newlyDamaged.length ? ` · **NEW in 15m**: ${rd.newlyDamaged.map((d) => `${d.ticker} ${fmtPct(d.chg)}`).join(", ")}` : ""}`
  );
  lines.push("");

  // 2. Theme & Layer Rotation Evolution
  lines.push("## 2. Theme & Layer Rotation Evolution");
  const { persistentLeaders, newlySurging, fadingLayers } = p.layerProgression;
  if (persistentLeaders.length) {
    lines.push("### 📌 Persistent Leadership Layers (Sustained Institutional Flow)");
    for (const l of persistentLeaders.slice(0, 6)) {
      lines.push(
        `- **${l.theme} · ${l.name}** (**${l.streak} passes**): ${fmtPct(l.firstMed)} → **${fmtPct(l.medChg)}** (${l.dMed15m != null ? `${fmtDelta(l.dMed15m, 2, "%")} in 15m · ` : ""}${l.green}/${l.n} green · ${fmtNum(l.avgZvr, 1, "×")} vol · ROC² ${l.roc2 != null ? fmtDelta(l.roc2, 0) : "—"}) · ${l.topMovers.join(", ")}`
      );
    }
  }
  if (newlySurging.length) {
    lines.push("### 🔥 Newly Surging in Last 15m");
    for (const l of newlySurging.slice(0, 5)) {
      lines.push(
        `- **${l.theme} · ${l.name}**: **${fmtPct(l.medChg)}** (${l.green}/${l.n} green · ${fmtNum(l.avgZvr, 1, "×")} vol · Lyr RS ${l.lyrRs ?? "—"}) · ${l.topMovers.join(", ")}`
      );
    }
  }
  if (fadingLayers.length) {
    lines.push(
      `- **⚠️ Dropped Off Surging (Fading)**: ${fadingLayers.slice(0, 5).map((l) => `${l.theme} · ${l.name} (was ${fmtPct(l.medChg)})`).join(" · ")}`
    );
  }
  if (!persistentLeaders.length && !newlySurging.length) {
    const curLead = (current.surgingLayers || []).filter((l) => !l.isReliefBounce).slice(0, 5);
    if (curLead.length) {
      lines.push(
        `- **Active Surging Leadership (Pass #1 Baseline)**: ${curLead.map((l) => `**${l.theme} · ${l.name}** ${fmtPct(l.medChg)} (${l.green}/${l.n}, ${fmtNum(l.avgZvr, 1, "×")})`).join(" · ")}`
      );
    } else {
      lines.push("- _No true leadership layers broadly surging on this pass._");
    }
  }
  lines.push("");

  // 3. Ticker Conviction Evolution
  const tp = p.tickerProgression;
  lines.push("## 3. Ticker Conviction Evolution (Holding vs. New vs. Squats)");

  if (tp.buildingConviction.length) {
    lines.push("### ✅ Building Conviction (Holding / Expanding Across Multiple Passes)");
    lines.push("| Ticker | Passes | DNA | Path (First → Now) | Δ15m | ZVR | CR% | Pivot / Queues | Layer |");
    lines.push("|--------|-------:|----:|--------------------|-----:|----:|----:|----------------|-------|");
    for (const t of tp.buildingConviction) {
      const dnaCell = t.dnaScore != null ? `${t.dnaScore} ${t.dnaTier}` : "—";
      const pvCell = t.pivotState ? `${t.pivotState} $${t.pivotEntry}/$${t.pivotStop}` : t.queues.slice(0, 3).join(",");
      lines.push(
        `| **${t.ticker}** | ${t.appearances}× | ${dnaCell} | ${fmtPct(t.firstChg)} → **${fmtPct(t.chg)}** | ${t.dChg15m != null ? fmtDelta(t.dChg15m, 1, "%") : "—"} | ${fmtNum(t.zvr, 1, "×")} | ${t.cr ?? "—"}% | ${pvCell} | ${t.theme} · ${t.layer} |`
      );
    }
    lines.push("");
  }

  if (tp.newTriggers.length) {
    lines.push("### 🚀 Newly Triggered / First Appearance This Pass");
    for (const t of tp.newTriggers.slice(0, 6)) {
      const dnaStr = t.dnaScore != null ? ` · **DNA ${t.dnaScore} ${t.dnaTier}**` : "";
      const pvStr = t.pivotState ? ` · **30m ${t.pivotState} $${t.pivotEntry}/$${t.pivotStop} (${t.pivotRiskPct}%)**` : "";
      lines.push(
        `- **${t.ticker}** (${t.theme} · ${t.layer}): **${fmtPct(t.chg)}** (ZVR ${fmtNum(t.zvr, 1, "×")} · CR ${t.cr ?? "—"}% · RS ${t.rs ?? "—"})${dnaStr}${pvStr} · [${t.queues.join(", ")}]${t.erTag ? ` · ${t.erTag}` : ""}`
      );
    }
    lines.push("");
  }

  if (tp.squattingTraps.length) {
    lines.push("### ⚠️ Squatting / Fading Traps Caught vs. Earlier Passes (DO NOT CHASE)");
    for (const t of tp.squattingTraps.slice(0, 6)) {
      lines.push(
        `- **${t.ticker}** (${t.theme}): Peaked **${fmtPct(t.peakChg)}** (CR ${t.peakCr ?? "—"}%) → Now **${fmtPct(t.chg)}** (**CR ${t.cr ?? "—"}%** · ZVR ${fmtNum(t.zvr, 1, "×")})`
      );
    }
    lines.push("");
  }

  // Top live My 2026 DNA & Tight 30m Pivots
  if (tp.dnaLiveHits.length) {
    lines.push("### 🧬 Live My 2026 DNA Leaders");
    lines.push(
      tp.dnaLiveHits
        .slice(0, 8)
        .map((t) => {
          const volTag = (t.zvr ?? 0) >= 1.3 && (t.cr ?? 0) >= 75 ? "✅" : (t.zvr ?? 0) < 1.2 && (t.chg ?? 0) >= 2.5 ? "⚠️THIN" : "";
          return `**${t.ticker}** (${t.dnaScore} ${t.dnaTier}${volTag ? ` ${volTag}` : ""}: ${fmtPct(t.chg)}, ZVR ${fmtNum(t.zvr, 1, "×")}, CR ${t.cr ?? "—"}%${t.appearances > 1 ? `, ${t.appearances}×` : ""})`;
        })
        .join(" · ")
    );
    lines.push("");
  }

  if (tp.tightPivots.length) {
    lines.push(
      `- **🎯 Tight 30m Pivots (≤2% risk)**: ${tp.tightPivots
        .map((t) => `**${t.ticker}** ${t.pivotState} $${t.pivotEntry}/$${t.pivotStop} (${t.pivotRiskPct}%)${t.orh ? " ORH" : ""}${t.erTag ? ` ${t.erTag}` : ""}`)
        .join(" · ")}`
    );
    lines.push("");
  }

  // 4. Cross-Day Carryover
  if (p.crossDayCarryover) {
    const cd = p.crossDayCarryover;
    lines.push(`## 4. Carryover vs. Prior Close (${cd.prevDate})`);
    lines.push(
      `- **Follow-Through**: ${cd.followThrough.length ? cd.followThrough.map((x) => `**${x.ticker}** (yest ${fmtPct(x.yestChg)} → today ${fmtPct(x.todayChg)}, CR ${x.todayCr ?? "—"}%)`).join(" · ") : "None yet"}`
    );
    lines.push(
      `- **Day-2 Fades**: ${cd.day2Fades.length ? cd.day2Fades.map((x) => `**${x.ticker}** (yest ${fmtPct(x.yestChg)} → today ${fmtPct(x.todayChg)})`).join(" · ") : "None"}`
    );
    lines.push("");
  }

  // 5. Rolling Session Timeline (every 15m pass so far today)
  const allPasses = [...history, current];
  lines.push(`## 5. Session Timeline (${allPasses.length} Passes Today)`);
  lines.push("| Pass | ET | SPY (CR) | QQQ (CR) | Gate | Dmg | TML Grn% | Surging Lead | Top DNA / Conv |");
  lines.push("|-----:|----|----------|----------|-----:|----:|---------:|-------------:|----------------|");
  for (let i = 0; i < allPasses.length; i++) {
    const pass = allPasses[i];
    const spy = pass.indices?.SPY;
    const qqq = pass.indices?.QQQ;
    const leadCnt = (pass.surgingLayers || []).filter((l) => !l.isReliefBounce).length;
    const topDna = (pass.trackedTickers || [])
      .filter((t) => t.dnaScore != null)
      .sort((a, b) => (b.dnaScore ?? 0) - (a.dnaScore ?? 0))
      .slice(0, 3)
      .map((t) => `${t.ticker}(${fmtPct(t.chg, 0)})`)
      .join(",");
    lines.push(
      `| #${i + 1} | ${pass.etTime} | ${spy ? `${fmtPct(spy.chg, 1)} (${spy.cr ?? "—"}%)` : "—"} | ${qqq ? `${fmtPct(qqq.chg, 1)} (${qqq.cr ?? "—"}%)` : "—"} | ${pass.marketGate?.score ?? "—"} | ${pass.leaderDamage?.count ?? 0} | ${pass.tmlBreadth?.pctGreen ?? "—"}% | ${leadCnt} | ${topDna || "—"} |`
    );
  }
  lines.push("");

  // 6. Prior Desk Thesis Notes (if any)
  if (Array.isArray(deskNotes) && deskNotes.length) {
    lines.push("## 6. Prior Desk Notes (Building Thesis)");
    for (const n of deskNotes.slice(-6)) {
      lines.push(`- **${n.etTime} ET**: ${n.text}`);
    }
    lines.push("");
  }

  // Quick Copy
  const qc = [
    ...new Set([
      ...tp.buildingConviction.map((t) => t.ticker),
      ...tp.dnaLiveHits.slice(0, 6).map((t) => t.ticker),
      ...tp.tightPivots.slice(0, 4).map((t) => t.ticker),
    ]),
  ].slice(0, 10);
  if (qc.length) {
    lines.push(`**Quick Copy (TV)**: \`${qc.join(",")}\``);
  }

  return lines.join("\n");
}
