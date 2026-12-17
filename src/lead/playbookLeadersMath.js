// Pure intraday playbook & cross-scanner leader analytics (zero React / zero DOM).
// Synthesizes pipeline staleness, intraday M&A buyout pin detection, earnings guardrails,
// institutional True Market Leaders (TML) breadth pulse, and multi-family cross-scanner
// leader rankings across Confluence, O'Neil, Elite RS, Classic Momentum, EP/PEG, 13F,
// and 30m Pivots.

import {
  closingRange,
  computeDruckenmillerRoc2,
  isHealthcareItem,
  isOperatingEquity,
  pinReason,
  zvrFor,
} from "./math.js";
import { CLASSIC_SCANS, ELITE_RS_SCANS, evalScanHits } from "./scannerMath.js";
import { buildConfluenceScan } from "./confluenceMath.js";
import {
  buildBaseQualityRows,
  buildCanslimRows,
  buildGroupLeadersRows,
  buildNewIpoRows,
  buildOneilUniverseIndex,
  buildSupplyDemandRows,
  buildVolRiseRows,
} from "./oneilMath.js";
import { evaluateDay0EpBgu, evaluatePegDeFlags } from "./epBguMath.js";
import { build13fRows } from "./inst13fMath.js";
import { score30mSetup } from "./pivot30mMath.js";
import { classifyVcsZone, scoreVcsCandidate } from "./vcsMath.js";

const ET_DATE_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const BUYOUT_HEADLINE_RE =
  /\b(all[- ]cash|cash offer|buyout|put option agreement|agrees to acquire|to acquire|definitive (merger )?agreement|take[- ]private|tender offer)\b/i;

const LAYER_ST_PRIORITY = {
  lead: 3,
  emerg: 2,
  weak: 1,
  lag: 0,
  brk: -1,
};

const ELITE_SCAN_KEYS = new Set(ELITE_RS_SCANS.map(([k]) => k));
const CLASSIC_SCAN_KEYS = new Set(CLASSIC_SCANS.map(([k]) => k));

const ELITE_HIT_LABELS = {
  nextlead: "NextLead",
  rs95: "RS95",
  bluedot: "BlueDot",
  resil: "Resil",
  rsvol: "RSVol",
  grnred: "GrnRed",
};

const CLASSIC_HIT_LABELS = {
  m1w: "Mom1W",
  m1m: "Mom1M",
  m3m: "Mom3M",
  m6m: "Mom6M",
  strong: "Strongest",
  s20: "20%Study",
  antic: "Antic",
  hot: "Hottest",
  liquid: "LiqLead",
  adr5liq: "ADR5Liq",
};

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function round1(v) {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 : null;
}

function round2(v) {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
}

function medianOf(vals) {
  const clean = vals.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const mid = clean.length >> 1;
  const med = clean.length % 2 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
  return round2(med);
}

function getMapOrObj(col, key) {
  if (!col || !key) return null;
  if (col instanceof Map) return col.get(key) ?? null;
  return Object.prototype.hasOwnProperty.call(col, key) ? col[key] : null;
}

function formatEtYmd(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const parts = ET_DATE_FMT.formatToParts(date);
  let y = "";
  let m = "";
  let d = "";
  for (const p of parts) {
    if (p.type === "year") y = p.value;
    else if (p.type === "month") m = p.value;
    else if (p.type === "day") d = p.value;
  }
  return y && m && d ? `${y}-${m}-${d}` : null;
}

function parseYmdToUtcMs(ymd) {
  if (typeof ymd !== "string") return null;
  const match = ymd.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt.getTime();
}

function parsePipelineYmd(input) {
  if (!input) return null;
  if (input instanceof Date) {
    return formatEtYmd(input);
  }
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Explicit timezone offset or UTC 'Z': convert into America/New_York calendar date
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const dt = new Date(trimmed);
    return Number.isNaN(dt.getTime()) ? null : formatEtYmd(dt);
  }

  // Date-only or local ISO timestamp without offset: validate literal YYYY-MM-DD prefix
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})(?:$|T|\s)/);
  if (!match) return null;
  const ymd = match[1];
  return parseYmdToUtcMs(ymd) != null ? ymd : null;
}

function layerKeyFor(layerObj, fallbackTheme = null, fallbackLayer = null) {
  if (layerObj && typeof layerObj === "object") {
    if (typeof layerObj.key === "string" && layerObj.key.trim()) return layerObj.key.trim();
    if (layerObj.theme && layerObj.name) return `${layerObj.theme}|${layerObj.name}`;
    if (layerObj.themeId && layerObj.name) return `${layerObj.themeId}|${layerObj.name}`;
  }
  if (fallbackTheme && fallbackLayer && fallbackTheme !== "—" && fallbackLayer !== "—") {
    return `${fallbackTheme}|${fallbackLayer}`;
  }
  return null;
}

function resolvePrice(stock, quote) {
  return (
    num(quote?.rthPrice) ??
    num(quote?.price) ??
    num(stock?.px_live) ??
    num(stock?.close) ??
    num(stock?.price)
  );
}

function resolveChangePct(stock, quote, px) {
  const qChg = num(quote?.change);
  if (qChg != null) return qChg;
  const prevClose = num(quote?.previousClose);
  if (prevClose != null && prevClose > 0 && px != null && px > 0) {
    return +(((px / prevClose) - 1) * 100).toFixed(2);
  }
  return num(stock?.chg_live) ?? num(stock?.change_pct);
}

function resolveOff52(stock, quote, px) {
  const hi52 = Math.max(num(stock?.hi52_lvl) || 0, num(quote?.yearHigh) || 0) || null;
  if (hi52 && px != null && px > 0) {
    return ((px / hi52) - 1) * 100;
  }
  return num(stock?.off_52w_high) ?? num(stock?.pct_from_high);
}

function resolveZvr(stock, quote, profiles, now) {
  if (quote && num(quote.volume) > 0) {
    const computed = zvrFor(stock, quote, profiles, now);
    if (num(computed) != null) return round2(computed);
  }
  const rel = num(stock?.rel_volume);
  return rel != null && rel > 0 ? round2(rel) : null;
}

function resolveCloseRange(stock, quote, px) {
  if (quote) {
    const hi = num(quote.dayHigh) ?? num(quote.high);
    const lo = num(quote.dayLow) ?? num(quote.low);
    if (px != null && hi != null && lo != null && hi > lo) {
      return Math.max(0, Math.min(100, Math.round(((px - lo) / (hi - lo)) * 100)));
    }
  }
  const direct = num(stock?.closing_range) ?? num(stock?.cr_pct);
  if (direct != null) return Math.max(0, Math.min(100, Math.round(direct)));
  return closingRange(null, stock);
}

function extractHeadlineText(item) {
  if (!item) return null;
  if (typeof item === "string") return item.trim() || null;
  if (typeof item === "object") {
    const raw = item.title ?? item.headline ?? item.text ?? null;
    return typeof raw === "string" && raw.trim() ? raw.trim() : null;
  }
  return null;
}

function buildLayerFallbackMap(layers = []) {
  const map = new Map();
  for (const l of Array.isArray(layers) ? layers : []) {
    if (!l || typeof l !== "object") continue;
    const tks = Array.isArray(l.tks)
      ? l.tks
      : Array.isArray(l.holds)
        ? l.holds.map((h) => h?.t).filter(Boolean)
        : [];
    const pri = LAYER_ST_PRIORITY[l.st] ?? 0;
    for (const t of tks) {
      const prev = map.get(t);
      const prevPri = prev ? (LAYER_ST_PRIORITY[prev.st] ?? 0) : -99;
      if (!prev || pri > prevPri || (pri === prevPri && (num(l.now) ?? 0) > (num(prev.now) ?? 0))) {
        map.set(t, l);
      }
    }
  }
  return map;
}

function normalizePivotEntry(raw, stock = null) {
  if (!raw || typeof raw !== "object") return null;
  const analysis = raw.analysis && typeof raw.analysis === "object" ? raw.analysis : raw;
  const p = analysis.pivot && typeof analysis.pivot === "object" ? analysis.pivot : raw;

  const state = p?.state ?? raw.state ?? null;
  const orStatus = analysis.openingRange?.status ?? raw.orStatus ?? null;
  const entry = num(p?.entry ?? raw.entry);
  const stop = num(p?.stop ?? raw.stop);
  const riskPct = num(p?.riskPct ?? raw.riskPct);
  const target2R = num(p?.target2R ?? raw.target2R);
  const distToEntryPct = num(p?.distToEntryPct ?? raw.distToEntryPct);

  let score = null;
  let badge = raw.badge ?? null;
  let actionable = typeof raw.actionable === "boolean" ? raw.actionable : null;

  if (typeof raw.score === "number" && Number.isFinite(raw.score)) {
    score = raw.score;
  } else if (raw.score && typeof raw.score === "object" && num(raw.score.score) != null) {
    score = raw.score.score;
    badge = badge ?? raw.score.badge ?? null;
    if (actionable == null && typeof raw.score.actionable === "boolean") {
      actionable = raw.score.actionable;
    }
  } else if (analysis.ok === true) {
    const scored = score30mSetup(analysis, stock || {});
    score = scored.score;
    badge = badge ?? scored.badge;
    if (actionable == null) actionable = scored.actionable;
  }

  if (actionable == null) {
    const trendBlocked = analysis.ok === false || analysis.trendUp === false;
    actionable = !trendBlocked && (state === "ARMED" || state === "TRIGGERED" || orStatus === "ORH_BO");
  }

  if (score == null) {
    const rs = num(stock?.rs_rank) ?? 0;
    if (state === "TRIGGERED") score = round2(90 + rs / 10);
    else if (state === "ARMED") score = round2(80 + (rs / 10) * 0.8);
    else if (orStatus === "ORH_BO") score = round2(70 + (rs / 10) * 0.7);
    else score = round2(10 + rs / 10);
  }

  return {
    state,
    badge: badge || state || (orStatus === "ORH_BO" ? "ORH BO" : null),
    orStatus,
    entry: entry != null ? round2(entry) : null,
    stop: stop != null ? round2(stop) : null,
    riskPct: riskPct != null ? round2(riskPct) : null,
    target2R: target2R != null ? round2(target2R) : null,
    distToEntryPct: distToEntryPct != null ? round2(distToEntryPct) : null,
    score: round2(score),
    actionable: Boolean(actionable),
  };
}

function normalizeVcsEntry(raw, zvr = null) {
  if (!raw || typeof raw !== "object" || raw.ok === false) return null;
  const score = num(raw.score);
  if (score == null) return null;
  const zoneInfo = classifyVcsZone(score);
  const rangeHigh = num(raw.range?.high ?? raw.rangeHigh);
  const rangeLow = num(raw.range?.low ?? raw.rangeLow);
  const rangePct = num(raw.range?.pct ?? raw.rangePct);
  const distToBreakoutPct = num(raw.range?.distToBreakoutPct ?? raw.distToBreakoutPct);
  const breakingOut = Boolean(raw.range?.breakingOut ?? raw.breakingOut);
  const breakoutConfirmed =
    Boolean(raw.range?.breakoutConfirmed ?? raw.breakoutConfirmed) ||
    (breakingOut && (num(zvr) ?? 0) >= 1.5);

  return {
    score: round2(score),
    prevScore: num(raw.prevScore) != null ? round2(num(raw.prevScore)) : null,
    zone: raw.zone || zoneInfo.zone,
    shortLabel: raw.shortLabel || zoneInfo.shortLabel,
    daysTight: num(raw.daysTight) ?? 0,
    isHigherLow: raw.isHigherLow !== false,
    rangeHigh: rangeHigh != null ? round2(rangeHigh) : null,
    rangeLow: rangeLow != null ? round2(rangeLow) : null,
    rangePct: rangePct != null ? round2(rangePct) : null,
    distToBreakoutPct: distToBreakoutPct != null ? round2(distToBreakoutPct) : null,
    breakingOut,
    breakoutConfirmed,
  };
}

/**
 * 1. Compute US weekday (Mon–Fri) pipeline staleness against `now` in America/New_York.
 */
export function computePipelineStaleness(pipelineLastRun, now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowYmd = formatEtYmd(nowDate);
  const pipelineDate = parsePipelineYmd(pipelineLastRun);

  if (!pipelineDate || !nowYmd) {
    return {
      stale: true,
      businessDaysOld: null,
      calendarDaysOld: null,
      pipelineDate: null,
      label: "STALE PIPELINE (missing or invalid date)",
    };
  }

  const pipeMs = parseYmdToUtcMs(pipelineDate);
  const nowMs = parseYmdToUtcMs(nowYmd);
  if (pipeMs == null || nowMs == null) {
    return {
      stale: true,
      businessDaysOld: null,
      calendarDaysOld: null,
      pipelineDate: null,
      label: "STALE PIPELINE (missing or invalid date)",
    };
  }

  const rawCalDays = Math.round((nowMs - pipeMs) / 86400000);
  const calendarDaysOld = Math.max(0, rawCalDays);

  let businessDaysOld = 0;
  if (nowMs > pipeMs) {
    for (let t = pipeMs + 86400000; t <= nowMs; t += 86400000) {
      const dow = new Date(t).getUTCDay();
      if (dow >= 1 && dow <= 5) businessDaysOld++;
    }
  }

  const stale = businessDaysOld >= 2;
  const label = stale
    ? `STALE PIPELINE (${businessDaysOld} trading days old — ${pipelineDate})`
    : null;

  return {
    stale,
    businessDaysOld,
    calendarDaysOld,
    pipelineDate,
    label,
  };
}

/**
 * 2. Detect both EOD deal-pins (via `pinReason`) and fresh intraday M&A buyout pins.
 */
export function detectIntradayBuyoutPin({ stock, quote = null, zvr = null, headlines = [] } = {}) {
  const eodPin = pinReason(stock);
  if (eodPin) {
    return { isPin: true, reason: eodPin };
  }

  const px = resolvePrice(stock, quote);
  const off52 = resolveOff52(stock, quote, px);
  const effHeadlineZvr = num(zvr) ?? num(stock?.rel_volume) ?? 0;

  // Gather candidate headline strings from explicit headlines, stock._newsPipe, and quote.topHeadline
  const headlineTexts = [];
  if (Array.isArray(headlines)) {
    for (const h of headlines) {
      const txt = extractHeadlineText(h);
      if (txt) headlineTexts.push(txt);
    }
  }
  if (Array.isArray(stock?._newsPipe)) {
    for (const h of stock._newsPipe) {
      const txt = extractHeadlineText(h);
      if (txt) headlineTexts.push(txt);
    }
  }
  if (Array.isArray(stock?.pipelineNews)) {
    for (const h of stock.pipelineNews) {
      const txt = extractHeadlineText(h);
      if (txt) headlineTexts.push(txt);
    }
  }
  const topHeadline = extractHeadlineText(quote?.topHeadline);
  if (topHeadline) headlineTexts.push(topHeadline);

  const hasBuyoutHeadline = headlineTexts.some((txt) => BUYOUT_HEADLINE_RE.test(txt));
  if (hasBuyoutHeadline && (effHeadlineZvr >= 3 || Math.abs(off52 ?? 99) <= 5)) {
    return { isPin: true, reason: "Intraday M&A buyout pin" };
  }

  // Fallback without headline: massive volume flat arb pin right at the 52w high
  const high = num(quote?.dayHigh) ?? num(quote?.high) ?? num(stock?.day_high);
  const low = num(quote?.dayLow) ?? num(quote?.low) ?? num(stock?.day_low);
  const intradayZvr = num(zvr) ?? 0;
  if (
    intradayZvr >= 10 &&
    off52 != null &&
    off52 >= -1.5 &&
    px != null &&
    px > 0 &&
    high != null &&
    low != null &&
    high >= low
  ) {
    const intradayRangePct = ((high - low) / px) * 100;
    if (intradayRangePct <= 3.5) {
      return { isPin: true, reason: "Abnormal high-vol flat pin (likely M&A)" };
    }
  }

  return { isPin: false, reason: null };
}

/**
 * 3. Build imminent earnings guardrails indexed by ticker and by layerKey (top 3 peers by market cap).
 */
export function buildEarningsGuardrails({ stockMap = {}, tickerLayer = {}, maxDays = 3 } = {}) {
  const byTicker = new Map();
  const rawByLayerKey = new Map();

  const entries = stockMap instanceof Map
    ? [...stockMap.entries()]
    : Object.entries(stockMap || {});

  for (const [key, s] of entries) {
    if (!s || !isOperatingEquity(s)) continue;
    const ticker = s.ticker || key;
    const erDays = num(s.earnings_days);
    if (erDays == null || erDays < 0 || erDays > maxDays) continue;

    const days = Math.round(erDays);
    const display = typeof s.earnings_display === "string" ? s.earnings_display.trim() : "";
    const marketCap = num(s.market_cap_raw) ?? 0;

    byTicker.set(ticker, { days, display });

    const L = tickerLayer?.[ticker] || null;
    const primaryKey = layerKeyFor(L);
    const altKey = L?.theme && L?.name ? `${L.theme}|${L.name}` : null;
    const keysToIndex = [];
    if (primaryKey) keysToIndex.push(primaryKey);
    if (altKey && altKey !== primaryKey) keysToIndex.push(altKey);

    for (const lk of keysToIndex) {
      if (!rawByLayerKey.has(lk)) rawByLayerKey.set(lk, []);
      rawByLayerKey.get(lk).push({ ticker, days, display, marketCap });
    }
  }

  const byLayerKey = new Map();
  for (const [lk, list] of rawByLayerKey.entries()) {
    list.sort((a, b) => b.marketCap - a.marketCap || a.days - b.days || a.ticker.localeCompare(b.ticker));
    byLayerKey.set(lk, list.slice(0, 3));
  }

  return { byTicker, byLayerKey };
}

/**
 * Format concise earnings guardrail tag for a ticker or its major ($10B+) layer peer.
 */
export function formatEarningsTag(ticker, layerKey, guardrails) {
  if (!ticker || !guardrails) return "";
  const own = guardrails.byTicker?.get(ticker);
  if (own) {
    return `⚠️ ER ${own.days}d`;
  }
  if (layerKey) {
    const peers = guardrails.byLayerKey?.get(layerKey) || [];
    const majorPeer = peers.find((p) => p.ticker !== ticker && (p.marketCap ?? 0) >= 10e9);
    if (majorPeer) {
      return `⚠️ Peer ER: ${majorPeer.ticker} (${majorPeer.days}d)`;
    }
  }
  return "";
}

function computeTmlBreadth(rows) {
  const total = rows.length;
  let green = 0;
  let cr65Count = 0;
  const chgs = [];
  const vsSpys = [];

  for (const r of rows) {
    if (r.chg != null) {
      chgs.push(r.chg);
      if (r.chg > 0) green++;
    }
    if (r.vsSpy != null) vsSpys.push(r.vsSpy);
    if (r.cr != null && r.cr >= 65) cr65Count++;
  }

  const pctGreen = total > 0 ? Math.round((green / total) * 100) : 0;
  const pctCr65 = total > 0 ? Math.round((cr65Count / total) * 100) : 0;
  const medianChg = medianOf(chgs);
  const medianVsSpy = medianOf(vsSpys);

  let verdict = "LEADER DISTRIBUTION";
  if (pctGreen >= 65 && pctCr65 >= 50) verdict = "BROAD LEADER STRENGTH";
  else if (pctGreen >= 45) verdict = "MIXED / SELECTIVE";

  return {
    total,
    green,
    pctGreen,
    cr65Count,
    pctCr65,
    medianChg,
    medianVsSpy,
    verdict,
  };
}

/**
 * 4. Institutional True Market Leaders (TML) Pulse & Breadth Verdict.
 */
export function buildTrueMarketLeadersPulse({
  stockMap = {},
  liveQuotes = new Map(),
  tickerLayer = {},
  layers = [],
  profiles = null,
  pivotByTicker = new Map(),
  vcsByTicker = new Map(),
  spyChg = null,
  earningsGuardrails = null,
  now = new Date(),
} = {}) {
  const guardrails = earningsGuardrails || buildEarningsGuardrails({ stockMap, tickerLayer });
  const layerFallback = buildLayerFallbackMap(layers);
  const spyValid = num(spyChg);
  const all = [];

  const entries = stockMap instanceof Map
    ? [...stockMap.entries()]
    : Object.entries(stockMap || {});

  for (const [key, s] of entries) {
    if (!s || !isOperatingEquity(s)) continue;
    const ticker = s.ticker || key;

    const mcap = num(s.market_cap_raw) ?? 0;
    const adv = num(s.avg_dollar_vol_raw) ?? 0;
    const rs = num(s.rs_rank) ?? 0;
    if (mcap < 10e9 || adv < 100e6 || rs < 90) continue;

    const q = getMapOrObj(liveQuotes, ticker);
    const px = resolvePrice(s, q);
    if (px == null || px <= 0) continue;

    const sma50Lvl =
      num(s.sma50_lvl) ??
      (num(s.close) > 0 && num(s.sma50_pct) != null ? s.close / (1 + s.sma50_pct / 100) : null);
    const sma50Pct = sma50Lvl ? ((px / sma50Lvl) - 1) * 100 : num(s.sma50_pct);
    const above50 = sma50Pct != null ? sma50Pct > 0 : Boolean(s.above_50ma);
    if (!above50) continue;

    const off52 = resolveOff52(s, q, px);
    if (off52 == null || off52 < -15) continue;

    const zvr = resolveZvr(s, q, profiles, now);
    const buyoutPin = detectIntradayBuyoutPin({ stock: s, quote: q, zvr });
    if (buyoutPin.isPin) continue;

    const chg = resolveChangePct(s, q, px);
    const vsSpy = chg != null && spyValid != null ? round2(chg - spyValid) : null;
    const cr = resolveCloseRange(s, q, px);

    const L = tickerLayer?.[ticker] || layerFallback.get(ticker) || null;
    const theme = L?.theme || s.sector || "—";
    const layer = L?.name || s.industry || "—";
    const layerKey = layerKeyFor(L, theme, layer);
    const layerSt = L?.st || null;
    const layerRs = num(L?.now) != null ? Math.round(L.now) : null;
    const roc2 = computeDruckenmillerRoc2(L)?.roc2 ?? null;
    const isHealth = isHealthcareItem({
      theme,
      themeId: L?.themeId,
      layer,
      sector: s.sector,
      industry: s.industry,
    });
    const rawPivot = getMapOrObj(pivotByTicker, ticker);
    const pivot = normalizePivotEntry(rawPivot, s);
    const rawVcs = getMapOrObj(vcsByTicker, ticker);
    const vcs = normalizeVcsEntry(rawVcs, zvr);
    const erTag = formatEarningsTag(ticker, layerKey, guardrails);

    all.push({
      ticker,
      company: s.company || "",
      px: round2(px),
      chg: chg != null ? round2(chg) : null,
      vsSpy,
      zvr,
      cr,
      rs,
      eps: num(s.eps_rating),
      off52: round1(off52),
      mcapB: round1(mcap / 1e9),
      advM: Math.round(adv / 1e6),
      theme,
      layer,
      layerKey,
      layerSt,
      layerRs,
      roc2,
      isHealth,
      pivot,
      vcs,
      erTag,
      buyoutPin,
    });
  }

  all.sort((a, b) => {
    const priA = LAYER_ST_PRIORITY[a.layerSt] ?? 0;
    const priB = LAYER_ST_PRIORITY[b.layerSt] ?? 0;
    if (priB !== priA) return priB - priA;
    if (b.rs !== a.rs) return b.rs - a.rs;
    const relA = a.vsSpy ?? a.chg ?? -999;
    const relB = b.vsSpy ?? b.chg ?? -999;
    if (relB !== relA) return relB - relA;
    return a.ticker.localeCompare(b.ticker);
  });

  const nonHealthAll = all.filter((r) => !r.isHealth);
  const healthAll = all.filter((r) => r.isHealth);

  const breadth = computeTmlBreadth(all);
  const nonHealthBreadth = computeTmlBreadth(nonHealthAll);
  const nonHealth = nonHealthAll.slice(0, 15);
  const health = healthAll.slice(0, 6);
  const quickCopy = nonHealth.map((r) => r.ticker).join(",");

  return {
    breadth,
    nonHealthBreadth,
    nonHealth,
    health,
    all,
    quickCopy,
  };
}

/**
 * 5. Cross-Scanner Leader Synthesis across Confluence, O'Neil, EliteRS, ClassicMom,
 *    EP/PEG, 13F, and 30mPivot, with intraday M&A buyout pin quarantine.
 */
export function buildCrossScannerLeaders({
  stockMap = {},
  liveQuotes = new Map(),
  layers = [],
  tickerLayer = {},
  tiers = null,
  profiles = null,
  themes = [],
  allScored = null,
  epSignals = null,
  pegSetups = null,
  historicalEarningsMovers = null,
  pivotByTicker = new Map(),
  vcsByTicker = new Map(),
  earningsGuardrails = null,
  now = new Date(),
} = {}) {
  const guardrails = earningsGuardrails || buildEarningsGuardrails({ stockMap, tickerLayer });
  const layerFallback = buildLayerFallbackMap(layers);

  const stockEntries = stockMap instanceof Map
    ? [...stockMap.entries()]
    : Object.entries(stockMap || {});
  const stockObj = stockMap instanceof Map ? Object.fromEntries(stockEntries) : (stockMap || {});
  const operatingStocks = stockEntries
    .map(([k, s]) => (s && !s.ticker ? { ...s, ticker: k } : s))
    .filter((s) => s && isOperatingEquity(s));

  const rvolFn = (s, q) => resolveZvr(s, q, profiles, now);

  // 1. Pre-detect & quarantine all EOD / intraday M&A buyout pins
  const pinnedSet = new Set();
  const buyoutPins = [];
  const zvrByTicker = new Map();

  for (const s of operatingStocks) {
    const t = s.ticker;
    const q = getMapOrObj(liveQuotes, t);
    const px = resolvePrice(s, q);
    const chg = resolveChangePct(s, q, px);
    const zvr = resolveZvr(s, q, profiles, now);
    zvrByTicker.set(t, zvr);

    const pin = detectIntradayBuyoutPin({ stock: s, quote: q, zvr });
    if (pin.isPin) {
      pinnedSet.add(t);
      buyoutPins.push({
        ticker: t,
        reason: pin.reason,
        chg: chg != null ? round2(chg) : null,
        zvr,
      });
    }
  }
  buyoutPins.sort(
    (a, b) =>
      (b.zvr ?? 0) - (a.zvr ?? 0) ||
      Math.abs(b.chg ?? 0) - Math.abs(a.chg ?? 0) ||
      a.ticker.localeCompare(b.ticker)
  );

  // Helper to accumulate per-ticker family & individual hit memberships
  const ledger = new Map();
  const ensure = (ticker) => {
    let rec = ledger.get(ticker);
    if (!rec) {
      rec = {
        ticker,
        families: new Set(),
        hits: new Set(),
        conviction: null,
        confluenceScore: null,
        nextLeader: false,
        pivot: null,
      };
      ledger.set(ticker, rec);
    }
    return rec;
  };
  const recordHit = (ticker, family, hitLabel) => {
    if (!ticker || pinnedSet.has(ticker)) return;
    const s = stockObj[ticker];
    if (!s || !isOperatingEquity(s)) return;
    const rec = ensure(ticker);
    rec.families.add(family);
    if (hitLabel) rec.hits.add(hitLabel);
  };

  // 2. Confluence Engine
  const confluence = buildConfluenceScan({
    stockMap: stockObj,
    layers,
    tickerLayer,
    tiers,
    quotes: liveQuotes,
    profiles,
    themes,
    allScored,
    now,
  });
  for (const r of confluence.rows || []) {
    if (pinnedSet.has(r.t)) continue;
    recordHit(r.t, "Confluence", r.conviction || "CONF");
    const rec = ledger.get(r.t);
    if (rec) {
      rec.conviction = r.conviction;
      rec.confluenceScore = r.score;
      if (r.isBreakout) rec.hits.add("Breakout");
      if (r.isGoTo) rec.hits.add("GoTo");
    }
  }

  // 3. Elite RS + Classic Momentum (`evalScanHits`)
  for (const s of operatingStocks) {
    const t = s.ticker;
    if (pinnedSet.has(t)) continue;
    const q = getMapOrObj(liveQuotes, t);
    const zvr = zvrByTicker.get(t) ?? null;
    const hits = evalScanHits(s, q, zvr);
    if (!hits) continue;
    for (const key of Object.keys(hits)) {
      if (!hits[key]) continue;
      if (ELITE_SCAN_KEYS.has(key)) {
        recordHit(t, "EliteRS", ELITE_HIT_LABELS[key] || key);
        if (key === "nextlead") {
          const rec = ledger.get(t);
          if (rec) rec.nextLeader = true;
        }
      } else if (CLASSIC_SCAN_KEYS.has(key)) {
        recordHit(t, "ClassicMom", CLASSIC_HIT_LABELS[key] || key);
      }
    }
  }

  // 4. O'Neil Suite (6 scanners)
  const oneilIndex = buildOneilUniverseIndex(operatingStocks, now);
  const notPinnedPred = (s) => !pinnedSet.has(s.ticker);

  const canslim = buildCanslimRows(operatingStocks, {
    index: oneilIndex,
    quotes: liveQuotes,
    rvolFn,
    predicate: notPinnedPred,
  });
  for (const r of canslim.rows) recordHit(r.t, "O'Neil", "CANSLIM");

  const bases = buildBaseQualityRows(operatingStocks, {
    index: oneilIndex,
    quotes: liveQuotes,
    rvolFn,
    predicate: notPinnedPred,
  });
  for (const r of bases.rows) recordHit(r.t, "O'Neil", r.baseOnBase ? "BaseOnBase" : `Base${r.stage}`);

  const supply = buildSupplyDemandRows(operatingStocks, {
    quotes: liveQuotes,
    rvolFn,
    predicate: notPinnedPred,
  });
  for (const r of supply.rows) recordHit(r.t, "O'Neil", "Supply");

  const groups = buildGroupLeadersRows(operatingStocks, {
    index: oneilIndex,
    quotes: liveQuotes,
    rvolFn,
    predicate: notPinnedPred,
  });
  for (const r of groups.rows) recordHit(r.t, "O'Neil", "Top3Group");

  const ipos = buildNewIpoRows(operatingStocks, {
    index: oneilIndex,
    quotes: liveQuotes,
    rvolFn,
    predicate: notPinnedPred,
  });
  for (const r of ipos.rows) recordHit(r.t, "O'Neil", "NewIPO");

  const volRise = buildVolRiseRows(operatingStocks, {
    index: oneilIndex,
    quotes: liveQuotes,
    rvolFn,
    predicate: notPinnedPred,
  });
  for (const r of volRise.rows) recordHit(r.t, "O'Neil", "VolRise");

  // 5. EP / BGU (Day-0) & PEG / DE-READY Flags
  const epDay0Raw = evaluateDay0EpBgu({
    stockMap: stockObj,
    quotes: liveQuotes,
    epSignals: epSignals || [],
    historicalEarningsMovers: historicalEarningsMovers || [],
    zvrOf: rvolFn,
    passesFilters: notPinnedPred,
  });
  const epDay0Clean = [];
  for (const r of epDay0Raw) {
    if (pinnedSet.has(r.t)) continue;
    recordHit(r.t, "EP/PEG", r.kind === "EP" ? "Day0-EP" : "Day0-BGU");
    const s = stockObj[r.t];
    const L = tickerLayer?.[r.t] || layerFallback.get(r.t) || null;
    const theme = L?.theme || s?.sector || "—";
    const layer = L?.name || s?.industry || "—";
    const layerKey = layerKeyFor(L, theme, layer);
    epDay0Clean.push({
      ...r,
      ticker: r.t,
      theme,
      layer,
      layerKey,
      isHealth: isHealthcareItem({ theme, themeId: L?.themeId, layer, sector: s?.sector, industry: s?.industry }),
      erTag: formatEarningsTag(r.t, layerKey, guardrails),
    });
  }

  const pegRaw = evaluatePegDeFlags({
    stockMap: stockObj,
    quotes: liveQuotes,
    pegSetups: pegSetups || [],
    epSignals: epSignals || [],
    historicalEarningsMovers: historicalEarningsMovers || [],
    zvrOf: rvolFn,
    passesFilters: notPinnedPred,
  });
  const deReady = [];
  const pegWatchAll = [];
  for (const r of pegRaw) {
    if (pinnedSet.has(r.t)) continue;
    recordHit(r.t, "EP/PEG", r.deReady ? "DE-READY" : "PEG");
    const s = stockObj[r.t];
    const L = tickerLayer?.[r.t] || layerFallback.get(r.t) || null;
    const theme = L?.theme || s?.sector || "—";
    const layer = L?.name || s?.industry || "—";
    const layerKey = layerKeyFor(L, theme, layer);
    const enriched = {
      ...r,
      ticker: r.t,
      theme,
      layer,
      layerKey,
      isHealth: isHealthcareItem({ theme, themeId: L?.themeId, layer, sector: s?.sector, industry: s?.industry }),
      erTag: formatEarningsTag(r.t, layerKey, guardrails),
    };
    if (r.deReady) deReady.push(enriched);
    else pegWatchAll.push(enriched);
  }

  // 6. SEC 13F Institutional Accumulation (Leaders Only)
  const inst13f = build13fRows(operatingStocks, {
    direction: "up",
    leadersOnly: true,
    predicate: notPinnedPred,
  });
  for (const r of inst13f.rows) {
    recordHit(r.ticker, "13F", r.netPct >= 5 ? "13F++" : "13F+");
  }

  // 7. 30m Pivot Integration
  const pivotEntries = pivotByTicker instanceof Map
    ? [...pivotByTicker.entries()]
    : Object.entries(pivotByTicker || {});
  const armedPivotsAll = [];

  for (const [ticker, rawPv] of pivotEntries) {
    if (!ticker || pinnedSet.has(ticker)) continue;
    const s = stockObj[ticker];
    if (!s || !isOperatingEquity(s)) continue;

    const pv = normalizePivotEntry(rawPv, s);
    if (!pv) continue;

    const isArmedOrTriggered = pv.state === "ARMED" || pv.state === "TRIGGERED";
    const isOrh = pv.orStatus === "ORH_BO";
    if (pv.actionable && (isArmedOrTriggered || isOrh)) {
      const label = pv.state === "TRIGGERED" ? "30m-TRIG" : pv.state === "ARMED" ? "30m-ARMED" : "30m-ORH";
      recordHit(ticker, "30mPivot", label);
      const rec = ledger.get(ticker);
      if (rec) rec.pivot = pv;
    }

    if (pv.actionable && isArmedOrTriggered && pv.riskPct != null && pv.riskPct <= 2.0) {
      const q = getMapOrObj(liveQuotes, ticker);
      const px = resolvePrice(s, q);
      const chg = resolveChangePct(s, q, px);
      const zvr = zvrByTicker.get(ticker) ?? resolveZvr(s, q, profiles, now);
      const L = tickerLayer?.[ticker] || layerFallback.get(ticker) || null;
      const theme = L?.theme || s.sector || "—";
      const layer = L?.name || s.industry || "—";
      const layerKey = layerKeyFor(L, theme, layer);
      const rec = ledger.get(ticker);
      armedPivotsAll.push({
        ticker,
        state: pv.state,
        badge: pv.badge,
        entry: pv.entry,
        stop: pv.stop,
        riskPct: pv.riskPct,
        target2R: pv.target2R,
        score: pv.score ?? 0,
        px: round2(px),
        chg: chg != null ? round2(chg) : null,
        zvr,
        rs: num(s.rs_rank),
        theme,
        layer,
        layerKey,
        isHealth: isHealthcareItem({ theme, themeId: L?.themeId, layer, sector: s.sector, industry: s.industry }),
        erTag: formatEarningsTag(ticker, layerKey, guardrails),
        families: rec ? [...rec.families] : ["30mPivot"],
        familyCount: rec ? rec.families.size : 1,
      });
    }
  }

  armedPivotsAll.sort(
    (a, b) =>
      (a.riskPct ?? 99) - (b.riskPct ?? 99) ||
      (b.score ?? 0) - (a.score ?? 0) ||
      (b.rs ?? 0) - (a.rs ?? 0) ||
      a.ticker.localeCompare(b.ticker)
  );

  // 7B. Volatility Contraction Score (VCS) Critical Compression & Coiled Ranges
  const vcsEntries = vcsByTicker instanceof Map
    ? [...vcsByTicker.entries()]
    : Object.entries(vcsByTicker || {});
  const vcsCoiledAll = [];
  let vcsCriticalCount = 0;
  let vcsDevelopingCount = 0;

  for (const [ticker, rawVcs] of vcsEntries) {
    if (!ticker || pinnedSet.has(ticker)) continue;
    const s = stockObj[ticker];
    if (!s || !isOperatingEquity(s)) continue;
    if (!rawVcs || !rawVcs.ok) continue;

    const score = num(rawVcs.score) ?? 0;
    const prevScore = num(rawVcs.prevScore);
    const breakingOut = Boolean(rawVcs.range?.breakingOut ?? rawVcs.breakingOut);
    if (score >= 80) vcsCriticalCount++;
    else if (score >= 60) vcsDevelopingCount++;

    if (!(score >= 60 || ((prevScore ?? 0) >= 75 && breakingOut))) continue;

    const q = getMapOrObj(liveQuotes, ticker);
    const px = resolvePrice(s, q);
    const chg = resolveChangePct(s, q, px);
    const zvr = zvrByTicker.get(ticker) ?? resolveZvr(s, q, profiles, now);
    const rs = num(s.rs_rank);
    const L = tickerLayer?.[ticker] || layerFallback.get(ticker) || null;
    const theme = L?.theme || s.sector || "—";
    const layer = L?.name || s.industry || "—";
    const layerKey = layerKeyFor(L, theme, layer);
    const roc2 = computeDruckenmillerRoc2(L)?.roc2 ?? null;
    const erTag = formatEarningsTag(ticker, layerKey, guardrails);
    const scoredVcs = scoreVcsCandidate(rawVcs, s, q, zvr);
    const breakoutConfirmed =
      Boolean(rawVcs.range?.breakoutConfirmed ?? rawVcs.breakoutConfirmed) ||
      (breakingOut && (zvr ?? 0) >= 1.5);
    const zoneInfo = classifyVcsZone(score);
    const rangeHigh = num(rawVcs.range?.high ?? rawVcs.rangeHigh);
    const rangeLow = num(rawVcs.range?.low ?? rawVcs.rangeLow);
    const rangePct = num(rawVcs.range?.pct ?? rawVcs.rangePct);
    const distToBreakoutPct = num(rawVcs.range?.distToBreakoutPct ?? rawVcs.distToBreakoutPct);

    vcsCoiledAll.push({
      ticker,
      px: round2(px),
      chg: chg != null ? round2(chg) : null,
      zvr,
      rs,
      theme,
      layer,
      layerKey,
      roc2,
      isHealth: isHealthcareItem({ theme, themeId: L?.themeId, layer, sector: s.sector, industry: s.industry }),
      erTag,
      score: round2(score),
      prevScore: prevScore != null ? round2(prevScore) : null,
      zone: rawVcs.zone || zoneInfo.zone,
      shortLabel: rawVcs.shortLabel || zoneInfo.shortLabel,
      daysTight: num(rawVcs.daysTight) ?? 0,
      isHigherLow: rawVcs.isHigherLow !== false,
      range: {
        high: rangeHigh != null ? round2(rangeHigh) : null,
        low: rangeLow != null ? round2(rangeLow) : null,
        pct: rangePct != null ? round2(rangePct) : null,
        distToBreakoutPct: distToBreakoutPct != null ? round2(distToBreakoutPct) : null,
        breakingOut,
        breakoutConfirmed,
      },
      breakingOut,
      breakoutConfirmed,
      rankScore: scoredVcs.rankScore,
      badge: scoredVcs.badge,
    });
  }

  vcsCoiledAll.sort(
    (a, b) =>
      (b.breakoutConfirmed ? 1 : 0) - (a.breakoutConfirmed ? 1 : 0) ||
      (b.score >= 80 ? 1 : 0) - (a.score >= 80 ? 1 : 0) ||
      (b.rankScore ?? 0) - (a.rankScore ?? 0) ||
      (b.score ?? 0) - (a.score ?? 0) ||
      a.ticker.localeCompare(b.ticker)
  );

  // 8. Compute composite metaScore across all qualifying cross-scanner tickers
  const familyCounts = {
    Confluence: 0,
    "O'Neil": 0,
    EliteRS: 0,
    ClassicMom: 0,
    "EP/PEG": 0,
    "13F": 0,
    "30mPivot": 0,
  };

  const scoredLeaders = [];
  for (const rec of ledger.values()) {
    const t = rec.ticker;
    if (pinnedSet.has(t)) continue;
    const s = stockObj[t];
    if (!s) continue;

    for (const fam of rec.families) {
      if (Object.prototype.hasOwnProperty.call(familyCounts, fam)) {
        familyCounts[fam]++;
      }
    }

    const q = getMapOrObj(liveQuotes, t);
    const px = resolvePrice(s, q);
    const chg = resolveChangePct(s, q, px);
    const zvr = zvrByTicker.get(t) ?? resolveZvr(s, q, profiles, now);
    const cr = resolveCloseRange(s, q, px);
    const off52 = resolveOff52(s, q, px);
    const rs = num(s.rs_rank) ?? 0;
    const eps = num(s.eps_rating);
    const adr = num(s.adr20) ?? num(s.adr_pct);
    const mcap = num(s.market_cap_raw) ?? 0;
    const adv = num(s.avg_dollar_vol_raw) ?? 0;

    const L = tickerLayer?.[t] || layerFallback.get(t) || null;
    const theme = L?.theme || s.sector || "—";
    const layer = L?.name || s.industry || "—";
    const layerKey = layerKeyFor(L, theme, layer);
    const layerSt = L?.st || null;
    const layerRs = num(L?.now) != null ? Math.round(L.now) : null;
    const roc2 = computeDruckenmillerRoc2(L)?.roc2 ?? null;
    const isHealth = isHealthcareItem({
      theme,
      themeId: L?.themeId,
      layer,
      sector: s.sector,
      industry: s.industry,
    });
    const erDays = num(s.earnings_days);
    const erTag = formatEarningsTag(t, layerKey, guardrails);
    const rawVcs = getMapOrObj(vcsByTicker, t);
    const vcs = normalizeVcsEntry(rawVcs, zvr);

    const families = [...rec.families];
    const familyCount = families.length;
    const hits = [...rec.hits];
    const hitCount = hits.length;

    let meta = 0;
    // Multi-family confluence & hit breadth
    meta += familyCount * 14;
    meta += Math.min(18, hitCount * 2.5);

    // Confluence conviction
    if (rec.conviction === "APEX") meta += 18;
    else if (rec.conviction === "HIGH") meta += 10;
    else if (rec.conviction === "WATCH") meta += 4;

    // Next Leaders bonus
    if (rec.nextLeader) meta += 10;

    // Layer leadership & Druckenmiller ROC²
    if (layerSt === "lead") meta += 8;
    else if (layerSt === "emerg") meta += 4;

    if (roc2 != null) {
      if (roc2 > 0) meta += Math.min(10, Math.max(3, Math.round(roc2 * 0.5)));
      else if (roc2 < -15) meta -= 18;
      else if (roc2 <= -8) meta -= 6;
    }

    // Tight location & base/pivot proximity
    if (off52 != null) {
      if (off52 >= -5) meta += 6;
      else if (off52 >= -12) meta += 3;
      else if (off52 <= -25) meta -= 6;
    }
    const tightLocation =
      s.two_day_tight === 1 ||
      Boolean(s.consol_valid) ||
      Boolean(rec.pivot && (rec.pivot.state === "ARMED" || rec.pivot.state === "TRIGGERED") && rec.pivot.riskPct != null && rec.pivot.riskPct <= 2.0);
    if (tightLocation) meta += 6;

    // Volatility Contraction Score (VCS) confluence bonus
    if (vcs) {
      if (vcs.breakoutConfirmed) meta += 8;
      else if (vcs.score >= 80 && vcs.isHigherLow) meta += 6;
      else if (vcs.score >= 60 && vcs.isHigherLow) meta += 3;
    }

    // RS quality
    if (rs >= 95) meta += 6;
    else if (rs >= 90) meta += 4;
    else if (rs >= 80) meta += 2;

    // Earnings guardrail penalty
    if (erDays != null && erDays >= 0 && erDays <= 3) {
      meta -= 15;
    } else if (erTag.startsWith("⚠️ Peer ER")) {
      meta -= 4;
    }

    const metaScore = Math.max(0, round1(meta));

    scoredLeaders.push({
      ticker: t,
      company: s.company || "",
      px: round2(px),
      chg: chg != null ? round2(chg) : null,
      zvr,
      cr,
      rs,
      eps,
      off52: round1(off52),
      adr: round1(adr),
      mcapB: mcap > 0 ? round1(mcap / 1e9) : null,
      advM: adv > 0 ? Math.round(adv / 1e6) : null,
      theme,
      layer,
      layerKey,
      layerSt,
      layerRs,
      roc2,
      isHealth,
      conviction: rec.conviction,
      confluenceScore: rec.confluenceScore,
      nextLeader: rec.nextLeader,
      pivot: rec.pivot,
      vcs,
      erDays: erDays != null ? Math.round(erDays) : null,
      erTag,
      families,
      familyCount,
      hits,
      hitCount,
      metaScore,
    });
  }

  scoredLeaders.sort(
    (a, b) =>
      b.metaScore - a.metaScore ||
      b.familyCount - a.familyCount ||
      b.hitCount - a.hitCount ||
      (b.rs ?? 0) - (a.rs ?? 0) ||
      a.ticker.localeCompare(b.ticker)
  );

  const nonHealth = scoredLeaders.filter((r) => !r.isHealth).slice(0, 8);
  const health = scoredLeaders.filter((r) => r.isHealth).slice(0, 5);

  return {
    nonHealth,
    health,
    epDay0: epDay0Clean.slice(0, 6),
    deReady,
    pegWatch: pegWatchAll.slice(0, 5),
    armedPivots: armedPivotsAll.slice(0, 8),
    vcsCoiled: vcsCoiledAll.slice(0, 10),
    buyoutPins,
    counts: {
      ...familyCounts,
      totalUnique: scoredLeaders.length,
      buyoutPins: buyoutPins.length,
      epDay0: epDay0Clean.length,
      deReady: deReady.length,
      armedPivots: armedPivotsAll.length,
      vcsCritical: vcsCriticalCount,
      vcsDeveloping: vcsDevelopingCount,
    },
  };
}
