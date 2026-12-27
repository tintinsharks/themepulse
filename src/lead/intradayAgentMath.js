// ── Stateful 15-Minute Intraday Analyst Engine ──────────────────────────────
//
// Pure, deterministic memory & delta engine that turns individual ThemePulse
// snapshots into a cumulative, context-building intraday tape journal:
//   - Regular Trading Hours (RTH) gate: 09:30–16:05 ET, Mon–Fri, non-holidays
//   - Structured per-pass snapshot extraction (indices, Market Gate, Leader Damage,
//     TML breadth, Surging layers, My 2026 DNA hits, 30m pivots, Tier-1 & Go-To queues)
//   - 15-minute & open-to-now deltas (expanding vs fading tape, damage sirens)
//   - #1 Live Breakout Follow-Through Scorecard ("Are Breakouts Working Today?")
//   - #2 Fresh Breakout Catalyst Queue (flags new >=+3% on ZVR>=1.5x movers for news check)
//   - #3 Ready-to-Execute Z30-271367 Order Tickets ($1,500 risk / $100K cap / -5% stop ceiling)
//   - #4 Stealth Divergence Detector (Stealth Distribution vs. Stealth Accumulation)
//   - #5 Peer Sympathy Cluster Alerts (2+ RS>=85 peers firing in same sub-theme)
//   - #6 Live Open-Position Watchdog (auto-synced ThemePulse portfolio + stop/squat/pyramid rules)
//   - #7 4:05 PM ET Closing-Bell Wrap & Tomorrow Open Game Plan + Smart Noise Control (FULL vs PULSE)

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
const fmtUsd = (v) =>
  typeof v === "number" && Number.isFinite(v)
    ? `${v < 0 ? "-" : ""}$${Math.round(Math.abs(v)).toLocaleString("en-US")}`
    : "—";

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
  const dayOfMonth = Number(g("day"));
  const hour = Number(g("hour"));
  const min = Number(g("minute"));
  const mins = hour * 60 + min;
  const hhmm = `${g("hour")}:${g("minute")}`;
  const pretty = `${g("weekday")} ${date} ${hhmm} ET`;
  return { date, dayOfMonth, weekday: g("weekday"), hour, min, mins, hhmm, pretty };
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
  const OPEN_MIN = 9 * 60 + 30;
  const CLOSE_MIN = 16 * 60 + 5;
  if (et.mins < OPEN_MIN) {
    return { open: false, reason: `Pre-market (${et.pretty}; opens 09:30 ET)`, et };
  }
  if (et.mins > CLOSE_MIN) {
    return { open: false, reason: `After-hours (${et.pretty}; closed 16:00 ET)`, et };
  }
  return { open: true, reason: "RTH", et };
}

export function getIntradayPhase(et) {
  if (et.mins < 10 * 60 + 30) return { id: "open-thrust", label: "Opening Thrust (9:30–10:30 ET)" };
  if (et.mins < 12 * 60) return { id: "mid-morning", label: "Mid-Morning Follow-Through (10:30–12:00 ET)" };
  if (et.mins < 14 * 60) return { id: "midday", label: "Midday Rotation Radar (12:00–14:00 ET)" };
  if (et.mins < 15 * 60 + 15) return { id: "afternoon", label: "Afternoon Leaders & Pullbacks (14:00–15:15 ET)" };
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
  extraTickers = [],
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

  // Unified tracked ticker map across DNA, Tier-1, TML, Cross-Scanner, Presets, Pivots & carried-forward alerts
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
    const lod = q?.low > 0 ? q.low : null;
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
      lod: r2(lod),
      chg: r2(chg),
      vsSpy: spyChg != null && chg != null ? r2(chg - spyChg) : null,
      zvr: r2(zvr),
      cr: cr != null ? Math.round(cr) : null,
      rs: s?.rs_rank ?? sc?.rs ?? null,
      adr: r1(s?.adr20 ?? s?.adr_pct ?? null),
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
  // 3. Keep tracking earlier-flagged tickers so the Breakout Scorecard can grade them even if they fade out
  for (const tk of extraTickers || []) {
    if (tk && !tracked.has(tk)) upsertTracked(tk, "PriorWatch");
  }

  return {
    ts: now.toISOString(),
    date: et.date,
    weekday: et.weekday,
    dayOfMonth: et.dayOfMonth,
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

// ── #1: Live Breakout Follow-Through Scorecard ──────────────────────────────
export function computeBreakoutScorecard(priorPasses = [], current) {
  const history = Array.isArray(priorPasses) ? priorPasses : [];
  if (!history.length || !current) {
    return { total: 0, working: 0, holding: 0, failed: 0, hitRatePct: null, verdict: "BASELINE", items: [] };
  }

  const ACTION_Q = new Set(["DNA", "Tier1", "GoTo", "2DT", "Early", "30m-TRIGGERED", "30m-ARMED"]);
  const firstCallout = new Map();

  for (const pass of history) {
    for (const t of pass.trackedTickers || []) {
      if (!t?.ticker || firstCallout.has(t.ticker) || !(t.px > 0)) continue;
      const inAction = (t.queues || []).some((q) => ACTION_Q.has(q));
      const isBreakoutCall =
        inAction &&
        (t.pivotState === "TRIGGERED" || ((t.chg ?? 0) >= 2.0 && (t.zvr == null || t.zvr >= 1.2) && (t.cr == null || t.cr >= 65)));
      if (isBreakoutCall) {
        firstCallout.set(t.ticker, {
          ticker: t.ticker,
          calledAt: pass.etTime,
          calledPx: t.px,
          calledChg: t.chg,
          theme: t.theme,
          dnaScore: t.dnaScore,
        });
      }
    }
  }

  const curByTk = new Map((current.trackedTickers || []).map((t) => [t.ticker, t]));
  const items = [];
  let working = 0;
  let holding = 0;
  let failed = 0;

  for (const [tk, call] of firstCallout.entries()) {
    const cur = curByTk.get(tk);
    if (!cur || !(cur.px > 0)) continue;
    const sinceCallPct = r2(((cur.px - call.calledPx) / call.calledPx) * 100);
    let status = "HOLDING";
    if (sinceCallPct <= -1.0 || (cur.cr != null && cur.cr < 40)) {
      status = "FAILED";
      failed += 1;
    } else if (sinceCallPct >= 0.5 && (cur.cr == null || cur.cr >= 60)) {
      status = "WORKING";
      working += 1;
    } else {
      holding += 1;
    }
    items.push({
      ticker: tk,
      calledAt: call.calledAt,
      calledPx: call.calledPx,
      nowPx: cur.px,
      sinceCallPct,
      nowChg: cur.chg,
      nowCr: cur.cr,
      nowZvr: cur.zvr,
      status,
    });
  }

  items.sort((a, b) => (b.sinceCallPct ?? 0) - (a.sinceCallPct ?? 0));
  const total = items.length;
  const hitRatePct = total > 0 ? Math.round(((working + holding) / total) * 100) : null;
  let verdict = "BASELINE";
  if (total >= 2) {
    if (failed / total >= 0.5) verdict = "BREAKOUTS BEING SOLD";
    else if ((working + holding) / total >= 0.65 && working >= 1) verdict = "BREAKOUTS WORKING";
    else verdict = "MIXED / SELECTIVE";
  }

  return { total, working, holding, failed, hitRatePct, verdict, items: items.slice(0, 10) };
}

// ── #3: Ready-to-Execute Z30-271367 Order Tickets ───────────────────────────
export function computeOrderTicket(
  t,
  {
    accountRisk = 1500,
    maxInitDollars = 100000,
    maxStopPct = 5.0,
    redLight = false,
    damageSiren = false,
  } = {}
) {
  if (!t || !(t.px > 0)) return null;
  const entry =
    (t.pivotState === "ARMED" || t.pivotState === "TRIGGERED") &&
    t.pivotEntry > 0 &&
    Math.abs((t.pivotEntry - t.px) / t.px) <= 0.03
      ? r2(t.pivotEntry)
      : r2(t.px);

  const ceilingStop = r2(entry * (1 - maxStopPct / 100));
  const candidates = [ceilingStop];
  let stopSource = "-5% Hard Cap";

  if (t.pivotStop > 0 && t.pivotStop < entry && t.pivotStop >= ceilingStop) {
    candidates.push(r2(t.pivotStop));
    stopSource = "30m Pivot Stop";
  }
  if (t.lod > 0 && t.lod < entry && t.lod >= ceilingStop) {
    const lodStop = r2(t.lod * 0.999);
    if (!candidates.includes(lodStop) && lodStop > Math.max(...candidates)) {
      candidates.push(lodStop);
      stopSource = "LoD";
    }
  }

  const stop = Math.max(...candidates);
  const riskPerShare = Math.max(0.01, entry - stop);
  const stopPct = r2((riskPerShare / entry) * 100);
  const sharesByRisk = Math.floor(accountRisk / riskPerShare);
  const sharesByCap = Math.floor(maxInitDollars / entry);
  const shares = Math.max(1, Math.min(sharesByRisk, sharesByCap));
  const positionDollars = Math.round(shares * entry);
  const dollarRisk = Math.round(shares * riskPerShare);
  const target2R = r2(entry + 2 * riskPerShare);

  const gateStatus = damageSiren
    ? "FREEZE (Leader Damage ≥ 8)"
    : redLight
      ? "WATCHLIST ONLY (Red Light — Wait for 3:30 PM ET)"
      : "ACTIONABLE";

  return {
    ticker: t.ticker,
    dnaScore: t.dnaScore,
    dnaTier: t.dnaTier,
    entry,
    stop,
    stopSource,
    stopPct,
    shares,
    positionDollars,
    dollarRisk,
    target2R,
    zvr: t.zvr,
    cr: t.cr,
    erTag: t.erTag || "",
    gateStatus,
  };
}

// ── #4: Stealth Breadth-vs-Index Divergence Detector ────────────────────────
export function detectStealthDivergences(tapeTrajectory, riskDelta, tickerProgression) {
  const alerts = [];
  const spy = tapeTrajectory?.SPY;
  const qqq = tapeTrajectory?.QQQ;
  const idxFlatOrGreen = (spy?.chg != null && spy.chg >= -0.1) || (qqq?.chg != null && qqq.chg >= -0.1);
  const idxBothRed = spy?.chg != null && qqq?.chg != null && spy.chg <= -0.25 && qqq.chg <= -0.25;

  // Stealth Distribution: Indexes flat/green while internals deteriorate underneath
  const crCollapse = riskDelta.dTmlPctCr65_15m != null && riskDelta.dTmlPctCr65_15m <= -12;
  const damageJump = riskDelta.dDamage15m != null && riskDelta.dDamage15m >= 3;
  const hiddenSiren = riskDelta.damageSiren && spy?.chg != null && spy.chg > 0;
  if (idxFlatOrGreen && (crCollapse || damageJump || hiddenSiren)) {
    const reasons = [];
    if (hiddenSiren) reasons.push(`Leader Damage ${riskDelta.damageCount} while SPY ${fmtPct(spy.chg, 2)}`);
    if (damageJump) reasons.push(`Damage jumped ${fmtDelta(riskDelta.dDamage15m, 0)} in 15m`);
    if (crCollapse) reasons.push(`TML CR≥65% dropped ${fmtDelta(riskDelta.dTmlPctCr65_15m, 0)}% in 15m`);
    alerts.push({
      type: "STEALTH_DISTRIBUTION",
      label: "🚨 STEALTH DISTRIBUTION",
      detail: reasons.join(" · "),
    });
  }

  // Stealth Accumulation: Indexes red while leaders expand underneath
  const strongTml =
    (riskDelta.tmlPctGreen != null && riskDelta.tmlPctGreen >= 55) ||
    (riskDelta.dTmlPctGreen15m != null && riskDelta.dTmlPctGreen15m >= 8);
  const volConfirmedDna = (tickerProgression?.dnaLiveHits || []).filter(
    (t) => (t.chg ?? 0) >= 2.0 && (t.zvr ?? 0) >= 1.3 && (t.cr ?? 0) >= 70
  );
  if (idxBothRed && (strongTml || volConfirmedDna.length >= 2)) {
    alerts.push({
      type: "STEALTH_ACCUMULATION",
      label: "🟢 STEALTH ACCUMULATION (Green on Red)",
      detail: `SPY ${fmtPct(spy.chg, 2)} / QQQ ${fmtPct(qqq.chg, 2)} red while TML ${riskDelta.tmlPctGreen ?? "—"}% green & ${volConfirmedDna.length} vol-confirmed DNA leaders (${volConfirmedDna.slice(0, 4).map((t) => t.ticker).join(", ")})`,
    });
  }

  return alerts;
}

// ── #5: Peer Sympathy Cluster Detector (2+ RS>=85 Peers Firing Together) ───
export function detectSympathyClusters(current, priorPasses = []) {
  const bySub = new Map();
  for (const t of current?.trackedTickers || []) {
    if (!t?.theme || !t?.layer || t.layer === "—") continue;
    if ((t.rs ?? 0) < 85 || (t.chg ?? 0) < 2.0) continue;
    if ((t.zvr ?? 0) < 1.15 && (t.cr ?? 0) < 70) continue;
    const key = `${t.theme} · ${t.layer}`;
    if (!bySub.has(key)) bySub.set(key, []);
    bySub.get(key).push(t);
  }

  const prev = priorPasses.length ? priorPasses[priorPasses.length - 1] : null;
  const prevCounts = new Map();
  if (prev) {
    for (const t of prev.trackedTickers || []) {
      if ((t.rs ?? 0) >= 85 && (t.chg ?? 0) >= 2.0) {
        const k = `${t.theme} · ${t.layer}`;
        prevCounts.set(k, (prevCounts.get(k) || 0) + 1);
      }
    }
  }

  const clusters = [];
  for (const [subtheme, members] of bySub.entries()) {
    if (members.length < 2) continue;
    members.sort((a, b) => (b.chg ?? 0) - (a.chg ?? 0));
    const avgChg = r1(members.reduce((s, m) => s + (m.chg || 0), 0) / members.length);
    const prevN = prevCounts.get(subtheme) || 0;
    clusters.push({
      subtheme,
      count: members.length,
      isNewCluster: prev != null && prevN < 2,
      avgChg,
      tickers: members.slice(0, 5).map((m) => ({
        ticker: m.ticker,
        chg: m.chg,
        zvr: m.zvr,
        cr: m.cr,
        dnaScore: m.dnaScore,
      })),
    });
  }
  clusters.sort((a, b) => b.count - a.count || (b.avgChg ?? 0) - (a.avgChg ?? 0));
  return clusters.slice(0, 6);
}

// ── #6: Live Open-Position Watchdog (Z30-271367 Rules) ──────────────────────
export function evaluateOpenPositions(
  positions = [],
  { liveQuotes = new Map(), stockMap = {}, pivotByTicker = new Map(), redLight = false, now = new Date() } = {}
) {
  const list = Array.isArray(positions) ? positions : [];
  const rows = [];
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

  for (const raw of list) {
    const item = typeof raw === "string" ? { ticker: raw } : raw;
    const tk = String(item?.ticker || "").trim().toUpperCase();
    if (!tk) continue;
    const s = stockMap[tk] || {};
    const q = liveQuotes instanceof Map ? liveQuotes.get(tk) : liveQuotes?.[tk];
    const px = r2(q?.rthPrice ?? q?.price ?? s.px_live ?? s.close ?? null);
    const chg = r2(q?.change ?? s.change_pct ?? null);
    const cr = q?.high > q?.low && px != null ? Math.round(((px - q.low) / (q.high - q.low)) * 100) : null;
    const zvr = r2(q?.zvr ?? (s.rel_volume > 0 ? s.rel_volume : null));
    const pv = pivotByTicker instanceof Map ? pivotByTicker.get(tk) : pivotByTicker?.[tk];

    const isOption = item.kind === "option" || Boolean(item.contract);
    const avgEntry = typeof item.avgEntry === "number" && item.avgEntry > 0 ? item.avgEntry : null;
    const stop = typeof item.stop === "number" && item.stop > 0 ? item.stop : null;
    const shares = typeof item.shares === "number" && item.shares > 0 ? item.shares : null;
    const daysHeld = item.entryDate
      ? Math.max(0, Math.round((todayMs - Date.parse(`${String(item.entryDate).slice(0, 10)}T00:00:00Z`)) / 86400000))
      : null;

    const pnlPct = !isOption && avgEntry && px ? r2(((px - avgEntry) / avgEntry) * 100) : null;
    const pnlDollars = !isOption && avgEntry && shares && px ? Math.round((px - avgEntry) * shares) : null;
    const distToStopPct = !isOption && stop && px ? r2(((px - stop) / px) * 100) : null;

    const flags = [];
    let severity = "ok";

    if (isOption) {
      if (item.contract) flags.push(item.contract);
      if (item.note) flags.push(item.note);
      if (item.expiry && item.expiry <= "2026-12-26") {
        flags.push(`⏰ EXP ${item.expiry} (Thu 1:00 PM ET early close)`);
        severity = "warn";
      }
    } else {
      if (stop && px && px <= stop) {
        flags.push(`🚨 STOP BREACHED ($${stop.toFixed(2)}) — CUT IMMEDIATELY`);
        severity = "danger";
      } else if (pnlPct != null && pnlPct <= -4.5) {
        flags.push(`🚨 NEAR -5% HARD CEILING (${fmtPct(pnlPct)})`);
        severity = "danger";
      } else if (pnlDollars != null && pnlDollars <= -1500) {
        flags.push(`🚨 RISK CAP HIT (${fmtUsd(pnlDollars)} vs -$1.5K/-$2K max)`);
        severity = "danger";
      } else if (distToStopPct != null && distToStopPct <= 1.2) {
        flags.push(`⚠️ WITHIN ${distToStopPct.toFixed(1)}% OF STOP ($${stop.toFixed(2)})`);
        severity = "warn";
      }

      if (chg != null && chg <= -3.5 && (cr == null || cr <= 30)) {
        flags.push(`⚠️ HEAVY SELLING (${fmtPct(chg)}, CR ${cr ?? "—"}%)`);
        if (severity === "ok") severity = "warn";
      }

      if (redLight && cr != null && cr < 25) {
        flags.push(`⚠️ RED-LIGHT SQUAT (CR ${cr}% — Cut/Trim Before Close)`);
        if (severity === "ok") severity = "warn";
      }

      const canPyramid =
        (daysHeld != null && daysHeld >= 2 && (pnlPct == null || pnlPct >= 1.5)) ||
        (pnlPct != null && pnlPct >= 3.0);
      if (canPyramid && (cr == null || cr >= 70) && (pv?.state === "TRIGGERED" || pv?.state === "ARMED" || (chg != null && chg >= 2.0))) {
        flags.push(`✅ PATIENT PYRAMID READY (Cushion ${pnlPct != null ? fmtPct(pnlPct) : "active"}${pv?.entry ? ` · 30m $${pv.entry}` : ""})`);
      } else if (daysHeld != null && daysHeld <= 1 && (pnlPct == null || pnlPct < 3.0)) {
        flags.push("🚫 NO PREMATURE ADD (Wait ≥2d or +3% cushion)");
      }
    }

    rows.push({
      ticker: tk,
      isOption,
      contract: item.contract || null,
      px,
      chg,
      cr,
      zvr,
      avgEntry,
      stop,
      shares,
      daysHeld,
      pnlPct,
      pnlDollars,
      distToStopPct,
      severity,
      flags,
    });
  }

  const sevRank = { danger: 3, warn: 2, ok: 1 };
  rows.sort((a, b) => (a.isOption === b.isOption ? 0 : a.isOption ? 1 : -1) || (sevRank[b.severity] - sevRank[a.severity]) || (a.chg ?? 0) - (b.chg ?? 0));
  const equityCount = rows.filter((r) => !r.isOption).length;

  return {
    count: rows.length,
    equityCount,
    overConcurrencyLimit: equityCount >= 5,
    hasDanger: rows.some((r) => r.severity === "danger"),
    hasWarn: rows.some((r) => r.severity === "warn"),
    rows,
  };
}

/**
 * Compute cumulative intraday deltas & all 7 institutional desk intelligence modules.
 */
export function computeIntradayProgression(
  priorPasses = [],
  current,
  prevDayClose = null,
  { openPositions = [], liveQuotes = new Map(), stockMap = {}, pivotByTicker = new Map(), now = new Date() } = {}
) {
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
    redLightFlipped: prev != null && Boolean(prev.marketGate?.redLight) !== Boolean(current.marketGate?.redLight),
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
      if (!curLayerSet.has(pl.key)) fadingLayers.push({ ...pl, reason: "Dropped off Surging" });
    }
  }

  // 4. Ticker Conviction Evolution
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
  const freshCatalystQueue = [];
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

    const isActionableQueue = (curT.queues || []).some((q) =>
      ["DNA", "Tier1", "GoTo", "2DT", "Early", "30m-TRIGGERED", "30m-ARMED"].includes(q)
    );

    if (enriched.isNewToday && isActionableQueue) {
      newTriggers.push(enriched);
    }

    // #2 Fresh Catalyst Queue: first time today surging >= +3% on ZVR >= 1.5x in DNA or 30m Pivot
    const wasAlreadyCatalystSurge = priorSeq.some((r) => (r.chg ?? 0) >= 3.0 && (r.zvr ?? 0) >= 1.5);
    if (
      !wasAlreadyCatalystSurge &&
      (curT.chg ?? 0) >= 3.0 &&
      (curT.zvr ?? 0) >= 1.5 &&
      (curT.dnaScore != null || curT.pivotState === "TRIGGERED" || curT.pivotState === "ARMED" || (curT.queues || []).includes("Tier1"))
    ) {
      freshCatalystQueue.push(enriched);
    }

    // Squatting / fading trap check
    const fadedFromPeakChg = priorSeq.length > 0 && peakChg >= 2.0 && curT.chg != null && curT.chg <= peakChg - 1.5;
    const collapsedCr = priorSeq.length > 0 && peakCr >= 70 && curT.cr != null && curT.cr <= 45;
    if (fadedFromPeakChg || collapsedCr) {
      squattingTraps.push(enriched);
      continue;
    }

    // Building conviction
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
  freshCatalystQueue.sort((a, b) => (b.dnaScore ?? 0) - (a.dnaScore ?? 0) || (b.zvr ?? 0) - (a.zvr ?? 0));
  squattingTraps.sort((a, b) => ((b.peakChg ?? 0) - (b.chg ?? 0)) - ((a.peakChg ?? 0) - (a.chg ?? 0)));
  dnaLiveHits.sort((a, b) => (b.dnaScore ?? 0) - (a.dnaScore ?? 0) || (b.chg ?? 0) - (a.chg ?? 0));
  tightPivots.sort((a, b) => (a.pivotRiskPct ?? 99) - (b.pivotRiskPct ?? 99));

  const tickerProgression = {
    buildingConviction: buildingConviction.slice(0, 10),
    newTriggers: newTriggers.slice(0, 10),
    freshCatalystQueue: freshCatalystQueue.slice(0, 4),
    squattingTraps: squattingTraps.slice(0, 8),
    dnaLiveHits: dnaLiveHits.slice(0, 12),
    tightPivots: tightPivots.slice(0, 8),
  };

  // #1 Breakout Scorecard
  const breakoutScorecard = computeBreakoutScorecard(history, current);

  // #3 Ready-to-Execute Z30-271367 Order Tickets (top 3 volume-confirmed A+ DNA / tight triggered pivots)
  const ticketCandidates = [...buildingConviction, ...dnaLiveHits, ...tightPivots]
    .filter((t, idx, arr) => arr.findIndex((x) => x.ticker === t.ticker) === idx)
    .filter((t) => (t.zvr ?? 0) >= 1.3 && (t.cr ?? 0) >= 70 && ((t.dnaScore ?? 0) >= 80 || t.pivotState === "TRIGGERED"))
    .sort((a, b) => (b.dnaScore ?? 0) - (a.dnaScore ?? 0) || (b.zvr ?? 0) - (a.zvr ?? 0))
    .slice(0, 3);
  const orderTickets = ticketCandidates
    .map((t) =>
      computeOrderTicket(t, {
        redLight: riskDelta.redLight,
        damageSiren: riskDelta.damageSiren,
      })
    )
    .filter(Boolean);

  // #4 Stealth Divergences
  const divergences = detectStealthDivergences(tapeTrajectory, riskDelta, tickerProgression);

  // #5 Peer Sympathy Clusters
  const sympathyClusters = detectSympathyClusters(current, history);

  // #6 Live Open-Positions Watchdog
  const positionWatchdog = evaluateOpenPositions(openPositions, {
    liveQuotes,
    stockMap,
    pivotByTicker,
    redLight: riskDelta.redLight,
    now,
  });

  // Calendar Guardrails (Wednesday Caution + Mid-Month OPEX)
  const calendarFlags = [];
  if (current.weekday === "Wed") {
    calendarFlags.push("⚠️ WEDNESDAY CAUTION (2026: 18.4% WR, -$29.8K) — A+ DNA ≥85 + ZVR ≥1.5× ONLY");
  }
  if (current.dayOfMonth >= 11 && current.dayOfMonth <= 20) {
    calendarFlags.push("⚠️ MID-MONTH OPEX WINDOW (Days 11–20: -$13.3K) — Tighter chop filter");
  }

  // Smart Noise Control: FULL vs PULSE
  const keyCheckpoints = new Set(["09:30", "10:00", "11:30", "13:00", "14:00", "15:30", "15:45", "16:00", "16:05"]);
  const isCheckpoint = passNumber === 1 || keyCheckpoints.has(current.etTime);
  const materialReasons = [];
  if (riskDelta.damageSiren && (passNumber === 1 || (riskDelta.dDamage15m ?? 0) > 0)) materialReasons.push("Leader Damage ≥ 8");
  if ((riskDelta.dDamage15m ?? 0) >= 3) materialReasons.push(`Damage +${riskDelta.dDamage15m} in 15m`);
  if (riskDelta.redLightFlipped) materialReasons.push("Market Gate Red-Light Flip");
  if (divergences.length) materialReasons.push(divergences.map((d) => d.type).join(", "));
  if (freshCatalystQueue.length) materialReasons.push(`Fresh Catalyst BO (${freshCatalystQueue.map((x) => x.ticker).join(",")})`);
  if (newTriggers.some((t) => (t.dnaScore ?? 0) >= 85 && (t.zvr ?? 0) >= 1.3)) materialReasons.push("New A+ DNA Trigger");
  if (squattingTraps.length) materialReasons.push(`Squat Trap (${squattingTraps.slice(0, 2).map((x) => x.ticker).join(",")})`);
  if (sympathyClusters.some((c) => c.isNewCluster)) materialReasons.push("New Sympathy Cluster");
  if (positionWatchdog.hasDanger || positionWatchdog.hasWarn) materialReasons.push("Open-Position Alert");
  const verbosity = isCheckpoint || materialReasons.length > 0 ? "FULL" : "PULSE";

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
    verbosity,
    materialReasons,
    calendarFlags,
    tapeTrajectory,
    riskDelta,
    divergences,
    breakoutScorecard,
    sympathyClusters,
    orderTickets,
    positionWatchdog,
    layerProgression: { newlySurging, persistentLeaders, fadingLayers },
    tickerProgression,
    crossDayCarryover,
  };
}

/**
 * Render a concise, cumulative markdown desk briefing showing all 7 desk intelligence modules.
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

  lines.push(`# ThemePulse Stateful Intraday Agent — Pass #${p.passNumber} (${current.etTime} ET / ${current.ptTime} PT) [${p.verbosity}]`);
  lines.push(
    `_${current.date} (${current.weekday || ""}) · ${current.phaseLabel} · Mode: **${current.mode}**${p.hasPriorPass ? ` · Δ vs ${p.prevTime} ET (${p.elapsedMins}m since Pass #1)` : " · Session Baseline (Pass #1)"}${p.materialReasons.length ? ` · Triggers: **${p.materialReasons.join(" | ")}**` : " · Quiet Interval"}_`
  );
  lines.push("");

  // Guardrail sirens & calendar flags first
  const sirens = [...(p.calendarFlags || [])];
  if (rd.damageSiren) {
    sirens.push(`🚨 **LEADER DAMAGE SIREN (${rd.damageCount}${rd.dDamage15m != null ? `, ${fmtDelta(rd.dDamage15m, 0)} in 15m` : ""})** — ACTIVE DISTRIBUTION TRAP: freeze new buys & tighten stops`);
  }
  if (rd.redLight) {
    sirens.push(`🔴 **RED LIGHT (${g.decision} ${g.score ?? "—"}/100 · Size: ${g.size})** — NO NEW ENTRIES BEFORE POWER HOUR (\`3:30 PM ET / 12:30 PM PT\`, \`CR ≥ 75%\`, \`ZVR ≥ 1.3×\`)`);
  }
  for (const div of p.divergences || []) {
    sirens.push(`**${div.label}**: ${div.detail}`);
  }
  if (sirens.length) {
    for (const s of sirens) lines.push(`> ${s}`);
    lines.push("");
  }

  // Fresh catalyst search cue for the LLM agent (#2)
  if (p.tickerProgression.freshCatalystQueue?.length) {
    lines.push(
      `FRESH_CATALYST_CHECK: ${p.tickerProgression.freshCatalystQueue
        .map((t) => `${t.ticker} (${fmtPct(t.chg)}, ZVR ${fmtNum(t.zvr, 1, "×")}, CR ${t.cr ?? "—"}%)`)
        .join(" · ")}`
    );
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

  // #1 Live Breakout Follow-Through Scorecard
  const sc = p.breakoutScorecard;
  if (sc && sc.total > 0) {
    lines.push(`## 2. Live Breakout Scorecard — **${sc.verdict}** (${sc.working} working · ${sc.holding} holding · ${sc.failed} failed · ${sc.hitRatePct}% holding)`);
    lines.push("| Ticker | Called | Call Px | Now Px | Δ Since Call | CR% | Status |");
    lines.push("|--------|--------|--------:|-------:|-------------:|----:|--------|");
    for (const it of sc.items.slice(0, 6)) {
      const icon = it.status === "WORKING" ? "✅ WORKING" : it.status === "FAILED" ? "❌ FAILED" : "• HOLDING";
      lines.push(
        `| **${it.ticker}** | ${it.calledAt} ET | $${it.calledPx.toFixed(2)} | $${it.nowPx.toFixed(2)} | **${fmtPct(it.sinceCallPct, 1)}** | ${it.nowCr ?? "—"}% | ${icon} |`
      );
    }
    lines.push("");
  }

  // #6 Open-Positions Watchdog
  const pw = p.positionWatchdog;
  if (pw && pw.count > 0) {
    const eqLbl = pw.equityCount != null ? `${pw.equityCount}/5 eq` : `${pw.count} tracked`;
    lines.push(
      `## 3. Open-Positions Watchdog (${eqLbl} · ${pw.count} total${pw.overConcurrencyLimit ? " · ⚠️ MAX 5 CONCURRENCY — ONE-OUT BEFORE ONE-IN" : ""})`
    );
    lines.push("| Ticker | Px | Day% | CR% | Entry / P&L | Stop (Dist) | Coaching Action |");
    lines.push("|--------|---:|-----:|----:|-------------|-------------|-----------------|");
    for (const r of pw.rows.slice(0, 12)) {
      const entryCell = r.isOption
        ? (r.contract || "Option")
        : r.avgEntry
          ? `$${r.avgEntry.toFixed(2)} (${fmtPct(r.pnlPct)}${r.pnlDollars != null ? ` ${fmtUsd(r.pnlDollars)}` : ""})`
          : "Portfolio (no basis)";
      const stopCell = r.stop ? `$${r.stop.toFixed(2)} (${r.distToStopPct != null ? `${r.distToStopPct.toFixed(1)}%` : "—"})` : "—";
      lines.push(
        `| **${r.ticker}** | ${r.px != null ? `$${r.px.toFixed(2)}` : "—"} | ${fmtPct(r.chg)} | ${r.cr ?? "—"}% | ${entryCell} | ${stopCell} | ${r.flags.length ? r.flags.join(" · ") : "Holding clean"} |`
      );
    }
    lines.push("");
  }

  // 4. Theme, Layer Rotation & Peer Sympathy Clusters (#5)
  lines.push("## 4. Theme Rotation & Peer Sympathy Clusters");
  if (p.sympathyClusters?.length) {
    lines.push("### 🔥 Peer Sympathy Clusters (2+ RS ≥ 85 Peers Firing Together)");
    for (const c of p.sympathyClusters) {
      const badge = c.isNewCluster ? "🆕 NEW " : "";
      lines.push(
        `- ${badge}**${c.subtheme}** (${c.count} peers · avg **${fmtPct(c.avgChg)}**): ${c.tickers.map((x) => `**${x.ticker}** ${fmtPct(x.chg)} (${fmtNum(x.zvr, 1, "×")}, CR ${x.cr ?? "—"}%)`).join(" · ")}`
      );
    }
  }
  const { persistentLeaders, newlySurging, fadingLayers } = p.layerProgression;
  if (persistentLeaders.length) {
    lines.push("### 📌 Persistent Leadership Layers");
    for (const l of persistentLeaders.slice(0, 5)) {
      lines.push(
        `- **${l.theme} · ${l.name}** (**${l.streak} passes**): ${fmtPct(l.firstMed)} → **${fmtPct(l.medChg)}** (${l.green}/${l.n} green · ${fmtNum(l.avgZvr, 1, "×")} vol · ROC² ${l.roc2 != null ? fmtDelta(l.roc2, 0) : "—"}) · ${l.topMovers.join(", ")}`
      );
    }
  }
  if (newlySurging.length) {
    lines.push(
      `- **🔥 Newly Surging (15m)**: ${newlySurging.slice(0, 4).map((l) => `**${l.theme} · ${l.name}** ${fmtPct(l.medChg)} (${l.green}/${l.n})`).join(" · ")}`
    );
  }
  if (fadingLayers.length) {
    lines.push(
      `- **⚠️ Dropped Off Surging**: ${fadingLayers.slice(0, 4).map((l) => `${l.theme} · ${l.name}`).join(" · ")}`
    );
  }
  lines.push("");

  // 5. Ticker Conviction & Ready-to-Execute Z30-271367 Order Tickets (#3)
  const tp = p.tickerProgression;
  lines.push("## 5. Ticker Conviction & Z30-271367 Order Tickets");
  if (p.orderTickets?.length) {
    lines.push("### 🎯 Ready-to-Execute Tickets ($1,500 Risk · $100K Cap · -5% Stop Ceiling)");
    lines.push("| Ticker | DNA | Entry | Stop (Src) | Risk% | Shares | Size $ | $ Risk | 2R Target | Gate |");
    lines.push("|--------|----:|------:|------------|------:|-------:|-------:|-------:|----------:|------|");
    for (const tk of p.orderTickets) {
      lines.push(
        `| **${tk.ticker}** | ${tk.dnaScore != null ? `${tk.dnaScore} ${tk.dnaTier}` : "—"} | $${tk.entry.toFixed(2)} | $${tk.stop.toFixed(2)} (${tk.stopSource}) | ${tk.stopPct.toFixed(1)}% | **${tk.shares}** | ${fmtUsd(tk.positionDollars)} | ${fmtUsd(tk.dollarRisk)} | $${tk.target2R.toFixed(2)} | ${tk.gateStatus}${tk.erTag ? ` · ${tk.erTag}` : ""} |`
      );
    }
    lines.push("");
  }

  if (tp.buildingConviction.length) {
    lines.push("### ✅ Building Conviction (Multi-Pass Strength)");
    for (const t of tp.buildingConviction.slice(0, 6)) {
      lines.push(
        `- **${t.ticker}** (${t.appearances}×${t.dnaScore ? ` · DNA ${t.dnaScore} ${t.dnaTier}` : ""}): ${fmtPct(t.firstChg)} → **${fmtPct(t.chg)}** (ZVR ${fmtNum(t.zvr, 1, "×")} · CR ${t.cr ?? "—"}%)${t.pivotState ? ` · ${t.pivotState} $${t.pivotEntry}/$${t.pivotStop}` : ""}`
      );
    }
    lines.push("");
  }

  if (tp.newTriggers.length) {
    lines.push("### 🚀 Newly Triggered This Pass");
    for (const t of tp.newTriggers.slice(0, 5)) {
      lines.push(
        `- **${t.ticker}** (${t.theme} · ${t.layer}): **${fmtPct(t.chg)}** (ZVR ${fmtNum(t.zvr, 1, "×")} · CR ${t.cr ?? "—"}%)${t.dnaScore ? ` · **DNA ${t.dnaScore} ${t.dnaTier}**` : ""}${t.pivotState ? ` · 30m ${t.pivotState} $${t.pivotEntry}/$${t.pivotStop} (${t.pivotRiskPct}%)` : ""}`
      );
    }
    lines.push("");
  }

  if (tp.squattingTraps.length) {
    lines.push("### ⚠️ Squatting / Fading Traps Caught (DO NOT CHASE)");
    for (const t of tp.squattingTraps.slice(0, 5)) {
      lines.push(
        `- **${t.ticker}** (${t.theme}): Peaked **${fmtPct(t.peakChg)}** (CR ${t.peakCr ?? "—"}%) → Now **${fmtPct(t.chg)}** (**CR ${t.cr ?? "—"}%** · ZVR ${fmtNum(t.zvr, 1, "×")})`
      );
    }
    lines.push("");
  }

  if (tp.dnaLiveHits.length) {
    lines.push(
      `- **🧬 Live My 2026 DNA**: ${tp.dnaLiveHits
        .slice(0, 8)
        .map((t) => {
          const volTag = (t.zvr ?? 0) >= 1.3 && (t.cr ?? 0) >= 75 ? "✅" : (t.zvr ?? 0) < 1.2 && (t.chg ?? 0) >= 2.5 ? "⚠️THIN" : "";
          return `**${t.ticker}** (${t.dnaScore} ${t.dnaTier}${volTag ? ` ${volTag}` : ""}: ${fmtPct(t.chg)}, ${fmtNum(t.zvr, 1, "×")}, CR ${t.cr ?? "—"}%)`;
        })
        .join(" · ")}`
    );
    lines.push("");
  }

  // Carryover vs Prior Close
  if (p.crossDayCarryover) {
    const cd = p.crossDayCarryover;
    lines.push(`## 6. Carryover vs. Prior Close (${cd.prevDate})`);
    lines.push(
      `- **Follow-Through**: ${cd.followThrough.length ? cd.followThrough.map((x) => `**${x.ticker}** (${fmtPct(x.yestChg)} → ${fmtPct(x.todayChg)}, CR ${x.todayCr ?? "—"}%)`).join(" · ") : "None yet"}`
    );
    lines.push(
      `- **Day-2 Fades**: ${cd.day2Fades.length ? cd.day2Fades.map((x) => `**${x.ticker}** (${fmtPct(x.yestChg)} → ${fmtPct(x.todayChg)})`).join(" · ") : "None"}`
    );
    lines.push("");
  }

  // Rolling Session Timeline
  const allPasses = [...history, current];
  lines.push(`## 7. Session Timeline (${allPasses.length} Passes Today)`);
  lines.push("| Pass | ET | SPY (CR) | QQQ (CR) | Gate | Dmg | TML Grn% | Surging Lead | Top DNA |");
  lines.push("|-----:|----|----------|----------|-----:|----:|---------:|-------------:|---------|");
  for (let i = Math.max(0, allPasses.length - 8); i < allPasses.length; i++) {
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

  if (Array.isArray(deskNotes) && deskNotes.length) {
    lines.push("## 8. Prior Desk Notes (Building Thesis)");
    for (const n of deskNotes.slice(-6)) {
      lines.push(`- **${n.etTime} ET**: ${n.text}`);
    }
    lines.push("");
  }

  const qc = [
    ...new Set([
      ...p.orderTickets.map((t) => t.ticker),
      ...tp.buildingConviction.map((t) => t.ticker),
      ...tp.dnaLiveHits.slice(0, 6).map((t) => t.ticker),
    ]),
  ].slice(0, 10);
  if (qc.length) lines.push(`**Quick Copy (TV)**: \`${qc.join(",")}\``);

  return lines.join("\n");
}

// ── #7: 4:05 PM ET Closing-Bell Wrap & Tomorrow Open Game Plan ──────────────
export function formatClosingWrapMarkdown({
  current,
  progression,
  history = [],
  deskNotes = [],
}) {
  const lines = [];
  const allPasses = [...history, current];
  const openPass = allPasses[0];
  const peakDamage = Math.max(...allPasses.map((p) => p.leaderDamage?.count ?? 0));
  const spyOpen = openPass?.indices?.SPY?.chg;
  const spyClose = current.indices?.SPY?.chg;
  const qqqOpen = openPass?.indices?.QQQ?.chg;
  const qqqClose = current.indices?.QQQ?.chg;

  lines.push(`# 🔔 ThemePulse Closing-Bell Wrap & Tomorrow Game Plan — ${current.date}`);
  lines.push(`_${allPasses.length} Intraday Passes Logged · Final Gate: **${current.marketGate?.decision} ${current.marketGate?.score ?? "—"}/100** · Leader Damage: **${current.leaderDamage?.count ?? 0}** (Peak ${peakDamage})_`);
  lines.push("");

  lines.push("## 1. Full Session Arc (Open → Close)");
  lines.push(
    `- **SPY**: ${fmtPct(spyOpen, 2)} → **${fmtPct(spyClose, 2)}** (CR ${current.indices?.SPY?.cr ?? "—"}%) · **QQQ**: ${fmtPct(qqqOpen, 2)} → **${fmtPct(qqqClose, 2)}** (CR ${current.indices?.QQQ?.cr ?? "—"}%)`
  );
  lines.push(
    `- **TML Close Breadth (${current.tmlBreadth?.verdict})**: ${current.tmlBreadth?.pctGreen ?? "—"}% green · CR ≥ 65%: ${current.tmlBreadth?.pctCr65 ?? "—"}%`
  );
  const sc = progression.breakoutScorecard;
  if (sc && sc.total > 0) {
    lines.push(
      `- **Intraday Breakout Scorecard**: **${sc.verdict}** — ${sc.working} worked, ${sc.holding} held, ${sc.failed} failed (**${sc.hitRatePct}%** held into close)`
    );
  }
  lines.push("");

  // Tomorrow Open Watchlist (top 5 strong closers CR >= 75%, ZVR >= 1.2x, DNA or TML)
  const tomorrowList = (current.trackedTickers || [])
    .filter((t) => (t.cr ?? 0) >= 75 && (t.chg ?? 0) >= 1.5 && ((t.dnaScore ?? 0) >= 75 || (t.queues || []).includes("TML")))
    .sort((a, b) => (b.dnaScore ?? 0) - (a.dnaScore ?? 0) || (b.zvr ?? 0) - (a.zvr ?? 0) || (b.chg ?? 0) - (a.chg ?? 0))
    .slice(0, 5);

  lines.push("## 2. 🎯 Top 5 Tomorrow Morning Watchlist (Strong Closers CR ≥ 75%)");
  if (tomorrowList.length) {
    lines.push("| Ticker | DNA | Close Px | Day% | ZVR | CR% | Tomorrow Trigger / Stop (-5% cap) | Layer |");
    lines.push("|--------|----:|---------:|-----:|----:|----:|-----------------------------------|-------|");
    for (const t of tomorrowList) {
      const tk = computeOrderTicket(t, {
        redLight: progression.riskDelta.redLight,
        damageSiren: progression.riskDelta.damageSiren,
      });
      const plan = tk ? `Buy >$${tk.entry.toFixed(2)} · Stop $${tk.stop.toFixed(2)} (${tk.stopPct.toFixed(1)}%) · ${tk.shares} sh` : "—";
      lines.push(
        `| **${t.ticker}** | ${t.dnaScore != null ? `${t.dnaScore} ${t.dnaTier}` : "TML"} | $${t.px?.toFixed(2) ?? "—"} | **${fmtPct(t.chg)}** | ${fmtNum(t.zvr, 1, "×")} | ${t.cr}% | ${plan} | ${t.theme} · ${t.layer} |`
      );
    }
    lines.push("");
    lines.push(`**Tomorrow Quick Copy (TV)**: \`${tomorrowList.map((t) => t.ticker).join(",")}\``);
  } else {
    lines.push("_No A+ DNA / TML names closed with CR ≥ 75% and ≥ +1.5% today — stay defensive tomorrow morning._");
  }
  lines.push("");

  // EOD Open-Position Overnight Risk Check
  const pw = progression.positionWatchdog;
  if (pw && pw.count > 0) {
    lines.push("## 3. Overnight Position Risk Check");
    for (const r of pw.rows.slice(0, 10)) {
      lines.push(
        `- **${r.ticker}** (${r.px != null ? `$${r.px.toFixed(2)}` : "—"}, ${fmtPct(r.chg)}, CR ${r.cr ?? "—"}%): ${r.flags.length ? r.flags.join(" · ") : "Clean close"}`
      );
    }
    lines.push("");
  }

  if (deskNotes.length) {
    lines.push("## 4. Today's Evolving Desk Thesis Log");
    for (const n of deskNotes) lines.push(`- **${n.etTime} ET**: ${n.text}`);
    lines.push("");
  }

  return lines.join("\n");
}
