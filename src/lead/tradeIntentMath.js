// ── Pre-Trade Checklist Score & Trade Intent Log Engine ─────────────────────
//
// Pure math + localStorage persistence + Fidelity campaign reconciliation for
// ThemePulse's 7-point Pre-Trade Checklist (aligned with AGENTS.md & the 2026
// Z30-271367 forensic audit). Zero React/DOM dependencies — shared across UI
// (ChartPanelInline, ExpectancyPanel) and Node unit tests.

import {
  PERSONAL_RISK_RULES,
  evaluateQuickRiskGuardrails,
  evaluateSectorStrikeZone,
  isLeveragedOrInverseEtf,
  rootTickerOf,
  computeExpectancyStats,
} from "./expectancyMath.js";

export const TRADE_INTENT_LOG_KEY = "tp-trade-intent-log-v1";
export const MAX_INTENT_LOG_ENTRIES = 250;

const DEDUP_WINDOW_MS = 2 * 60 * 1000;
const RECONCILE_MAX_DAYS = 3;
const INDEX_ETF_SET = new Set(["QQQ", "SPY", "IWM", "DIA", "TQQQ", "SQQQ"]);
const TAPE_TIMING_FLAG_IDS = new Set(["er", "below50", "ext20", "fade", "gap_fade"]);

function toFiniteNum(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function calendarDaysDelta(fromIso, toIso) {
  if (typeof fromIso !== "string" || typeof toIso !== "string") return null;
  const a = fromIso.trim().slice(0, 10);
  const b = toIso.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) return null;
  const t0 = Date.parse(`${a}T12:00:00Z`);
  const t1 = Date.parse(`${b}T12:00:00Z`);
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return Math.round((t1 - t0) / 86400000);
}

function fmtUsd(v) {
  return `$${Math.round(Math.abs(v)).toLocaleString("en-US")}`;
}

function getStorage(customStorage) {
  if (customStorage && typeof customStorage.getItem === "function" && typeof customStorage.setItem === "function") {
    return customStorage;
  }
  if (
    typeof window !== "undefined" &&
    window &&
    window.localStorage &&
    typeof window.localStorage.getItem === "function" &&
    typeof window.localStorage.setItem === "function"
  ) {
    return window.localStorage;
  }
  return null;
}

/**
 * Evaluate the 7 crisp, binary Pre-Trade Checklist rules aligned with AGENTS.md:
 *   1. vehicle     — No 2×/3× Leveraged/Inverse ETF
 *   2. sector      — A+ Strike Zone / non-bleed sector (fails on bleed or HC churn)
 *   3. cooldown    — Clear of 10d post-loss washout & 2-strike 0-win cooldown
 *   4. stop_risk   — Risk <= $2,000 AND Stop <= -5.0%
 *   5. sizing      — Position <= $100K initial cap & Portfolio < 5 open (unless already held)
 *   6. dna         — Liquid Leader DNA ($10B+ cap & ADR >= 3.5%, or index ETF)
 *   7. tape_timing — Clean technicals/timing (no ER <= 10d, no <50d, no >2.5x 20d ext, no intraday fade, no Wed caution)
 */
export function evaluatePreTradeChecklist({
  ticker,
  sector,
  industry,
  riskUsd = 0,
  stopPct = null,
  positionUsd = null,
  dow = null,
  marketCap = null,
  adrPct = null,
  openPosCount = null,
  inPortfolio = false,
  lastLossDaysAgo = null,
  preBuyFlags = [],
  campaigns = null,
} = {}) {
  const sym = rootTickerOf(ticker);
  const isLev = isLeveragedOrInverseEtf(sym);
  const isIndexEtf = INDEX_ETF_SET.has(sym);

  const riskNum = toFiniteNum(riskUsd);
  const rawStopNum = toFiniteNum(stopPct);
  const stopAbs = rawStopNum != null ? Math.abs(rawStopNum) : null;
  const posNum = toFiniteNum(positionUsd);
  const capNum = toFiniteNum(marketCap);
  const adrNum = toFiniteNum(adrPct);
  const openNum = toFiniteNum(openPosCount);
  const lossDays = toFiniteNum(lastLossDaysAgo);
  const dowNum = toFiniteNum(dow);
  const extFlags = Array.isArray(preBuyFlags) ? preBuyFlags.filter(Boolean) : [];

  // Reuse expectancyMath guardrails so numeric thresholds stay single-sourced.
  const quick = evaluateQuickRiskGuardrails({
    ticker: sym,
    sector,
    industry,
    riskUsd: riskNum ?? 0,
    stopPct: stopAbs,
    positionUsd: posNum,
    dow: dowNum,
    marketCap: capNum,
    adrPct: adrNum,
    openPosCount: openNum,
    inPortfolio: Boolean(inPortfolio),
    lastLossDaysAgo: lossDays,
  });
  const quickById = new Map(quick.flags.map((f) => [f.id, f]));

  // Evaluate pure sector (without conflating 2-strike repeat ticker history into sector)
  // and full ticker strike profile (including optional custom campaigns for testing).
  const fullStrike = campaigns
    ? evaluateSectorStrikeZone({ sector, industry, ticker: sym }, campaigns)
    : quick.strike;
  const pureSector = isIndexEtf
    ? evaluateSectorStrikeZone({ ticker: sym }, campaigns)
    : evaluateSectorStrikeZone({ sector, industry }, campaigns);

  // 1. Vehicle: No 2x/3x Leveraged/Inverse ETF
  const vehicleOk = !isLev && !quickById.has("levEtf");
  const vehicleCheck = {
    id: "vehicle",
    label: "Clean Vehicle (No 2×/3× ETF)",
    ok: vehicleOk,
    hard: true,
    detail: vehicleOk
      ? (sym ? `${sym} — standard unlevered vehicle` : "No leveraged/inverse ETF")
      : `${sym || "ETF"} banned (2026: 1W/7L, 0.08 PF, -$9,916) — use QQQ puts for hedges`,
  };

  // 2. Sector: A+ Strike Zone / non-bleed sector (fails on bleed or HC churn)
  const sectorTier = pureSector?.tier || null;
  const isBleed = sectorTier === "bleed";
  const isHcChurn = sectorTier === "dead";
  const sectorOk = !isBleed && !isHcChurn;
  let sectorDetail = "Sector unverified — no bleed flag";
  if (pureSector) {
    if (isBleed) {
      sectorDetail = `${pureSector.badge} · ${pureSector.sector} (${pureSector.pf?.toFixed?.(2) ?? "0.00"} PF) — skip or pilot only`;
    } else if (isHcChurn) {
      sectorDetail = `${pureSector.badge} · ${pureSector.sector} (${pureSector.pf?.toFixed?.(2) ?? "1.04"} PF, -$1,832 avg loss) — half size max`;
    } else {
      sectorDetail = `${pureSector.badge} · ${pureSector.sector}${Number.isFinite(pureSector.pf) ? ` (${pureSector.pf.toFixed(2)} PF)` : ""}`;
    }
  }
  const sectorCheck = {
    id: "sector",
    label: "Sector Strike Zone",
    ok: sectorOk,
    hard: isBleed,
    detail: sectorDetail,
  };

  // 3. Cooldown: Clear of 10d post-loss washout & 2-strike 0-win cooldown
  const cool10dFail = quickById.has("cool10d");
  const tickerHist = fullStrike?.tickerHist || null;
  const twoStrikeFail = Boolean(tickerHist?.isZeroWinRepeat);
  const cooldownOk = !cool10dFail && !twoStrikeFail;
  const coolReasons = [];
  if (cool10dFail) {
    coolReasons.push(`Stopped out ${lossDays}d ago (≤${PERSONAL_RISK_RULES.stopCooldownDays}d washout: 1W/7L, 0.07 PF)`);
  }
  if (twoStrikeFail) {
    coolReasons.push(`2-Strike 0-Win (${sym}: ${tickerHist.n}× · 0W · -${fmtUsd(tickerHist.net)} YTD)`);
  }
  const cooldownCheck = {
    id: "cooldown",
    label: "Cooldown Clear (10d / 2-Strike)",
    ok: cooldownOk,
    hard: true,
    detail: cooldownOk
      ? (lossDays != null ? `Last loss ${lossDays}d ago (>10d) · No 2-strike block` : "Clear of 10d washout & 2-strike 0-win cooldown")
      : coolReasons.join(" · "),
  };

  // 4. Stop & Risk: Risk <= $2,000 AND Stop <= -5.0%
  const riskFail = quickById.has("riskCap");
  const stopFail = quickById.has("stopCap");
  const stopRiskOk = !riskFail && !stopFail;
  const stopRiskIssues = [];
  if (riskFail) {
    stopRiskIssues.push(`Risk ${fmtUsd(riskNum)} > ${fmtUsd(PERSONAL_RISK_RULES.maxRiskUsd)} ceiling`);
  }
  if (stopFail) {
    stopRiskIssues.push(`Stop -${stopAbs.toFixed(1)}% > -${PERSONAL_RISK_RULES.maxStopPct.toFixed(1)}% ceiling`);
  }
  const stopRiskPassParts = [];
  if (riskNum != null && riskNum > 0) stopRiskPassParts.push(`Risk ${fmtUsd(riskNum)} (≤$2K)`);
  if (stopAbs != null && stopAbs > 0) stopRiskPassParts.push(`Stop -${stopAbs.toFixed(1)}% (≤-5%)`);
  const stopRiskCheck = {
    id: "stop_risk",
    label: "Risk ≤ $2K & Stop ≤ -5%",
    ok: stopRiskOk,
    hard: true,
    detail: stopRiskOk
      ? (stopRiskPassParts.length ? stopRiskPassParts.join(" · ") : "Within $2,000 risk & -5.0% stop ceilings")
      : stopRiskIssues.join(" · "),
  };

  // 5. Sizing & Concurrency: Position <= $100K initial cap & Portfolio < 5 open (unless already held)
  const posFail = quickById.has("posCap");
  const openFail = quickById.has("maxOpen");
  const sizingOk = !posFail && !openFail;
  const sizingIssues = [];
  if (posFail) {
    sizingIssues.push(`Position ${fmtUsd(posNum)} > $100K initial cap`);
  }
  if (openFail) {
    sizingIssues.push(`${openNum} open positions (max ${PERSONAL_RISK_RULES.maxConcurrentPos} — one-out before one-in)`);
  }
  const sizingPassParts = [];
  if (posNum != null && posNum > 0) sizingPassParts.push(`Size ${fmtUsd(posNum)} (≤$100K)`);
  if (inPortfolio) {
    sizingPassParts.push("Already in portfolio");
  } else if (openNum != null) {
    sizingPassParts.push(`${openNum}/${PERSONAL_RISK_RULES.maxConcurrentPos} open`);
  }
  const sizingCheck = {
    id: "sizing",
    label: "Size ≤ $100K & < 5 Open",
    ok: sizingOk,
    hard: openFail && openNum >= 6,
    detail: sizingOk
      ? (sizingPassParts.length ? sizingPassParts.join(" · ") : "Within $100K cap & 5-position limit")
      : sizingIssues.join(" · "),
  };

  // 6. Liquid Leader DNA: $10B+ cap & ADR >= 3.5% (or index ETF)
  const capFail = quickById.has("smallCap");
  const adrFail = quickById.has("slowAdr");
  const dnaOk = isIndexEtf || (!capFail && !adrFail);
  const dnaIssues = [];
  if (!isIndexEtf && capFail) {
    dnaIssues.push(`Cap $${(capNum / 1e9).toFixed(1)}B < $10B sweet spot`);
  }
  if (!isIndexEtf && adrFail) {
    dnaIssues.push(`ADR ${adrNum.toFixed(1)}% < ${PERSONAL_RISK_RULES.minAdrPct}% min`);
  }
  let dnaDetail;
  if (isIndexEtf) {
    dnaDetail = `Index ETF (${sym}) — liquid institutional vehicle`;
  } else if (dnaOk) {
    const parts = [];
    if (capNum != null && capNum > 0) parts.push(`Cap $${(capNum / 1e9).toFixed(1)}B`);
    if (adrNum != null && adrNum > 0) parts.push(`ADR ${adrNum.toFixed(1)}%`);
    dnaDetail = parts.length ? `${parts.join(" · ")} — liquid leader DNA` : "No cap/ADR liquidity flags";
  } else {
    dnaDetail = dnaIssues.join(" · ");
  }
  const dnaCheck = {
    id: "dna",
    label: "Liquid Leader DNA ($10B+ / 3.5% ADR)",
    ok: dnaOk,
    hard: false,
    detail: dnaDetail,
  };

  // 7. Tape & Timing: no ER <= 10d, no <50d, no >2.5x 20d ext, no intraday fade, no Wed caution
  const timingFlags = [];
  let timingHasHard = false;
  for (const f of extFlags) {
    const rawId = String(f.id || f.code || "").trim().toLowerCase();
    if (TAPE_TIMING_FLAG_IDS.has(rawId)) {
      timingFlags.push(f.label || rawId.toUpperCase());
      if (f.tone === "red" || rawId === "below50" || rawId === "gap_fade") {
        timingHasHard = true;
      }
    }
  }
  const wedFail = quickById.has("wedCaution") || (
    dowNum == null && extFlags.some((f) => String(f.id || "").toLowerCase() === "wedcaution")
  );
  if (wedFail) {
    timingFlags.push("⚠ WED 18% WR");
  }
  const tapeTimingOk = timingFlags.length === 0;
  const tapeTimingCheck = {
    id: "tape_timing",
    label: "Clean Technicals & Timing",
    ok: tapeTimingOk,
    hard: timingHasHard,
    detail: tapeTimingOk
      ? "Clear of ER ≤10d, <50d, >2.5× 20d ext, fade & Wed caution"
      : timingFlags.join(" · "),
  };

  const checks = [
    vehicleCheck,
    sectorCheck,
    cooldownCheck,
    stopRiskCheck,
    sizingCheck,
    dnaCheck,
    tapeTimingCheck,
  ];

  const total = checks.length;
  const passed = checks.filter((c) => c.ok).length;
  const failedCount = total - passed;
  const hardFails = checks.filter((c) => !c.ok && c.hard).length;
  const softFails = checks.filter((c) => !c.ok && !c.hard).length;
  const scorePct = Math.round((passed / total) * 100);

  let grade;
  if (failedCount === 0) grade = "A+";
  else if (failedCount === 1 && hardFails === 0) grade = "B+";
  else if ((failedCount === 1 && hardFails === 1) || (failedCount === 2 && hardFails === 0)) grade = "C";
  else if (passed >= 4) grade = "D";
  else grade = "F";

  const tone =
    failedCount === 0
      ? "green"
      : (hardFails > 0 || failedCount >= 2)
        ? "red"
        : "amber";

  const flagWord = failedCount === 1 ? "Flag" : "Flags";
  const badgeLabel =
    failedCount === 0
      ? `✓ ${total}/${total} Plan`
      : tone === "red"
        ? `🚫 ${failedCount} ${flagWord}`
        : `⚠ ${failedCount} ${flagWord}`;

  return {
    passed,
    total,
    failedCount,
    hardFails,
    softFails,
    scorePct,
    grade,
    tone,
    badgeLabel,
    checks,
  };
}

/**
 * Safely read logged trade intents from localStorage (returns [] in Node or on parse error).
 */
export function readIntentLog(storage = null) {
  const store = getStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(TRADE_INTENT_LOG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Safely persist trade intents to localStorage (capped at MAX_INTENT_LOG_ENTRIES).
 */
export function saveIntentLog(entries, storage = null) {
  const store = getStorage(storage);
  if (!store) return false;
  const safeList = Array.isArray(entries) ? entries.slice(0, MAX_INTENT_LOG_ENTRIES) : [];
  try {
    store.setItem(TRADE_INTENT_LOG_KEY, JSON.stringify(safeList));
    return true;
  } catch {
    return false;
  }
}

/**
 * Prepend a new trade intent entry, deduplicating if an existing entry has the
 * same root ticker + date + entry price within 2 minutes, and capping length at
 * MAX_INTENT_LOG_ENTRIES. Pure (never mutates `existing`).
 */
export function recordTradeIntent(existing = [], draft = null) {
  const list = Array.isArray(existing) ? existing : [];
  if (!draft || typeof draft !== "object") {
    return list.slice(0, MAX_INTENT_LOG_ENTRIES);
  }
  const ticker = rootTickerOf(draft.ticker);
  if (!ticker) {
    return list.slice(0, MAX_INTENT_LOG_ENTRIES);
  }

  const ts = toFiniteNum(draft.ts) ?? Date.now();
  const date =
    typeof draft.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(draft.date.trim())
      ? draft.date.trim().slice(0, 10)
      : new Date(ts).toISOString().slice(0, 10);

  const entryNum = toFiniteNum(draft.entry);
  const stopNum = toFiniteNum(draft.stop);
  let stopPctNum = toFiniteNum(draft.stopPct);
  if (stopPctNum == null && entryNum != null && entryNum > 0 && stopNum != null && stopNum > 0) {
    stopPctNum = Number((Math.abs((entryNum - stopNum) / entryNum) * 100).toFixed(2));
  } else if (stopPctNum != null) {
    stopPctNum = Number(Math.abs(stopPctNum).toFixed(2));
  }
  const sharesNum = toFiniteNum(draft.shares);
  const posNum = toFiniteNum(draft.positionUsd);
  const riskNum = toFiniteNum(draft.riskUsd);

  const cl = draft.checklist && typeof draft.checklist === "object" ? draft.checklist : null;
  const failedIds = Array.isArray(draft.failedIds)
    ? draft.failedIds.map(String)
    : Array.isArray(cl?.checks)
      ? cl.checks.filter((c) => !c.ok).map((c) => c.id)
      : [];
  const failedLabels = Array.isArray(draft.failedLabels)
    ? draft.failedLabels.map(String)
    : Array.isArray(cl?.checks)
      ? cl.checks.filter((c) => !c.ok).map((c) => c.label)
      : [];

  const total = toFiniteNum(draft.total) ?? toFiniteNum(cl?.total) ?? 7;
  const passed = toFiniteNum(draft.passed) ?? toFiniteNum(cl?.passed) ?? Math.max(0, total - failedIds.length);
  const tone =
    draft.tone ||
    cl?.tone ||
    (failedIds.length === 0 ? "green" : failedIds.length >= 2 ? "red" : "amber");

  const nextEntry = {
    id: draft.id || `intent-${ts}-${ticker}`,
    ts,
    date,
    ticker,
    entry: entryNum != null ? Number(entryNum.toFixed(4)) : null,
    stop: stopNum != null ? Number(stopNum.toFixed(4)) : null,
    stopPct: stopPctNum,
    shares: sharesNum != null ? Math.round(sharesNum) : null,
    positionUsd: posNum != null ? Number(posNum.toFixed(2)) : null,
    riskUsd: riskNum != null ? Number(riskNum.toFixed(2)) : null,
    stopLabel: draft.stopLabel ? String(draft.stopLabel) : "",
    passed,
    total,
    tone,
    failedIds,
    failedLabels,
    orderText: draft.orderText ? String(draft.orderText) : "",
  };

  const sameEntry = (a, b) => {
    const an = toFiniteNum(a);
    const bn = toFiniteNum(b);
    if (an == null && bn == null) return true;
    if (an == null || bn == null) return false;
    return Math.abs(an - bn) < 0.005;
  };

  const deduped = list.filter((prev) => {
    if (!prev || typeof prev !== "object") return false;
    const prevSym = rootTickerOf(prev.ticker);
    const prevTs = toFiniteNum(prev.ts);
    const isDup =
      prevSym === ticker &&
      prev.date === date &&
      sameEntry(prev.entry, nextEntry.entry) &&
      prevTs != null &&
      Math.abs(ts - prevTs) <= DEDUP_WINDOW_MS;
    return !isDup;
  });

  return [nextEntry, ...deduped].slice(0, MAX_INTENT_LOG_ENTRIES);
}

/**
 * Reconcile logged pre-trade intents against closed Fidelity campaigns.
 * Matches each intent to any closed campaign on the same root ticker whose
 * `entryDate` falls within 0..3 calendar days of `intent.date` (one-to-one,
 * preferring smallest day delta and closest entry price to avoid double-counting),
 * and compares `cleanIntents` (failedIds.length === 0) vs `overrideIntents`
 * (failedIds.length > 0).
 */
export function reconcileIntentsWithCampaigns(intents = [], campaigns = []) {
  const intentList = Array.isArray(intents) ? intents.filter((x) => x && typeof x === "object") : [];
  const campList = Array.isArray(campaigns) ? campaigns.filter((c) => c && typeof c === "object") : [];

  // Normalize campaigns with explicit pnl & root ticker so computeExpectancyStats works on raw or simulated campaigns.
  const normCampaigns = campList.map((c, idx) => {
    const cost = toFiniteNum(c.cost) ?? 0;
    const proc = toFiniteNum(c.proc) ?? 0;
    const pnl = toFiniteNum(c.pnl) ?? Number((proc - cost).toFixed(2));
    const pct = toFiniteNum(c.pct) ?? (cost > 0 ? (pnl / cost) * 100 : 0);
    return {
      ...c,
      _key: c.id || `camp-${idx}-${c.t || c.ticker || "x"}-${c.entryDate || ""}`,
      _sym: rootTickerOf(c.t || c.ticker),
      cost,
      proc,
      pnl,
      pct,
    };
  });

  // Build all valid (intentIdx, campIdx) candidate matches where 0 <= diffDays <= 3.
  const candidates = [];
  intentList.forEach((intent, iIdx) => {
    const sym = rootTickerOf(intent.ticker);
    if (!sym || !intent.date) return;
    const intentPx = toFiniteNum(intent.entry);
    normCampaigns.forEach((camp, cIdx) => {
      if (!camp._sym || camp._sym !== sym || !camp.entryDate) return;
      const diffDays = calendarDaysDelta(intent.date, camp.entryDate);
      if (diffDays == null || diffDays < 0 || diffDays > RECONCILE_MAX_DAYS) return;
      const campPx = toFiniteNum(camp.avgEntryPrice);
      const pxDiff = (intentPx != null && campPx != null) ? Math.abs(intentPx - campPx) : Number.POSITIVE_INFINITY;
      candidates.push({
        iIdx,
        cIdx,
        diffDays,
        pxDiff,
        ts: toFiniteNum(intent.ts) ?? 0,
      });
    });
  });

  // Greedy optimal one-to-one pairing: smallest calendar-day gap first, then closest entry price, then newest intent.
  candidates.sort(
    (a, b) =>
      (a.diffDays - b.diffDays) ||
      (a.pxDiff - b.pxDiff) ||
      (b.ts - a.ts) ||
      (a.iIdx - b.iIdx)
  );

  const matchedByIntent = new Map();
  const usedCampaigns = new Set();
  for (const cand of candidates) {
    if (matchedByIntent.has(cand.iIdx) || usedCampaigns.has(cand.cIdx)) continue;
    matchedByIntent.set(cand.iIdx, { camp: normCampaigns[cand.cIdx], diffDays: cand.diffDays });
    usedCampaigns.add(cand.cIdx);
  }

  const matches = intentList.map((intent, iIdx) => {
    const failedIds = Array.isArray(intent.failedIds) ? intent.failedIds : [];
    const isClean = failedIds.length === 0;
    const hit = matchedByIntent.get(iIdx) || null;
    const campaign = hit
      ? (() => {
          const { _key: _k, _sym: _s, ...cleanCamp } = hit.camp;
          return cleanCamp;
        })()
      : null;
    return {
      intent,
      isClean,
      isOverride: !isClean,
      matched: Boolean(hit),
      diffDays: hit ? hit.diffDays : null,
      campaign,
      pnl: campaign ? campaign.pnl : null,
      pct: campaign ? campaign.pct : null,
    };
  });

  const cleanAll = matches.filter((m) => m.isClean);
  const overrideAll = matches.filter((m) => m.isOverride);
  const cleanMatchedRows = cleanAll.filter((m) => m.matched).map((m) => m.campaign);
  const overrideMatchedRows = overrideAll.filter((m) => m.matched).map((m) => m.campaign);

  const cleanStats = computeExpectancyStats(cleanMatchedRows, false);
  const overrideStats = computeExpectancyStats(overrideMatchedRows, false);

  // Per-flag override attribution so the user can see which overridden rule leaks the most.
  const flagBuckets = {};
  for (const m of overrideAll) {
    const ids = Array.isArray(m.intent.failedIds) ? m.intent.failedIds : [];
    for (const fid of ids) {
      const b = (flagBuckets[fid] ||= { logged: 0, rows: [] });
      b.logged += 1;
      if (m.matched && m.campaign) b.rows.push(m.campaign);
    }
  }
  const byFlagId = {};
  for (const [fid, b] of Object.entries(flagBuckets)) {
    byFlagId[fid] = {
      id: fid,
      logged: b.logged,
      matched: b.rows.length,
      ...computeExpectancyStats(b.rows, false),
    };
  }

  const matchedCount = cleanMatchedRows.length + overrideMatchedRows.length;

  return {
    totalIntents: matches.length,
    matchedCount,
    unmatchedCount: matches.length - matchedCount,
    cleanIntents: {
      logged: cleanAll.length,
      matched: cleanMatchedRows.length,
      ...cleanStats,
    },
    overrideIntents: {
      logged: overrideAll.length,
      matched: overrideMatchedRows.length,
      ...overrideStats,
    },
    edgeDelta: {
      expectancy: cleanStats.expectancy - overrideStats.expectancy,
      winRate: cleanStats.winRate - overrideStats.winRate,
      net: cleanStats.net - overrideStats.net,
      profitFactor: cleanStats.profitFactor - overrideStats.profitFactor,
    },
    matches,
    byFlagId,
  };
}
