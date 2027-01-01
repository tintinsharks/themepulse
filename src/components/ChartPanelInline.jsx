// ──────────────────────────────────────────────────────────────────────────
// ChartPanelInline — ticker chart header, CANSLIM/TT stats bar, inline
// DailyChartSVG, company info & news, earnings history, risk sizing, and
// quarterly/annual fundamentals EarningsBox.
// ──────────────────────────────────────────────────────────────────────────

import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { authFetch } from "../utils.js";
import { createLruCache, ohlcStore } from "../ohlcStore.js";
import { getCachedNews, fetchTickerNews } from "../newsStore.js";
import { useAriaTheme } from "../themeContext.js";
import { useLocalStorageList, useCustomAlerts, formatOrderPlan } from "../hooks/useUserData.js";
import { useLiveQuotes } from "../hooks/useLiveQuotes.js";
import { zvrFor, useRvolProfiles, useJson, TierMark } from "../LeadershipView.jsx";
import {
  computeEmaAtrExtensions,
  computeRiskPosition,
  etClock,
  expectedVolAt,
  rthMinute,
  scoreAPlusSetup,
  scoreZangerCandidate,
  sessionElapsedFrac,
} from "../lead/math.js";
import { analyze30mPivot } from "../lead/pivot30mMath.js";
import { extract13fMetrics, format13fShares } from "../lead/inst13fMath.js";
import { extractOneilProfile, getCachedOneilIndex, resolveGroupScoreOpts } from "../lead/oneilMath.js";
import { computeAtrFromBars, computeAtrFromStock } from "../lead/atrStrengthMath.js";
import { TradeStrikeGuardrailBanner } from "../lead/ExecutionGuardrailUI.jsx";
import { PERSONAL_RISK_RULES, daysSinceLastLoss, evaluateQuickRiskGuardrails } from "../lead/expectancyMath.js";
import {
  evaluatePreTradeChecklist,
  readIntentLog,
  recordTradeIntent,
  saveIntentLog,
} from "../lead/tradeIntentMath.js";
import { ErrorBoundary } from "./ErrorBoundary.jsx";
import { DailyChartSVG } from "./DailyChartSVG.jsx";
import { EarningsBox } from "./EarningsBox.jsx";
import { getCampaignsForTicker, TRADES_UPDATED_EVENT } from "../lead/modelBookMath.js";
import IndustryRankPopover from "../lead/IndustryRankPopover.jsx";
import {
  buildLeaderDossier,
  classifyEmaStack,
  computeFactorScorePercentile,
  computeStopExtMetrics,
  computeTrendEfficiency,
  factorScorePercentileColor,
  rankLiquidLeaders,
} from "../lead/liquidLeaderMath.js";
import LeaderDossierCard from "../lead/LeaderDossierCard.jsx";
import {
  buildStrangleStrikeLadders,
  evaluateCoveredStrangleCampaign,
  evaluateStrangleEligibility,
  listProtectionWings,
} from "../lead/coveredStrangleMath.js";
import { evaluatePowerFlag, buildPowerFlagsList } from "../lead/powerFlagMath.js";
import { evaluateWinnerEdge } from "../lead/powerFlagHistoryMath.js";

const MONO = "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace";

// ── Minervini Trend Template helpers — 7 price criteria arrive from the
// pipeline as a bitmask (tt_mask); the 8th (RS rank ≥ 70) is applied here
// where the cross-sectional rank lives. ttCount → 0-8 or null (no data yet).
const TT_LABELS = [
  "price > 150d & 200d MAs", "150d MA > 200d MA", "200d MA rising ≥1 month",
  "50d > 150d > 200d", "price > 50d MA", "≥30% above 52w low",
  "within 25% of 52w high", "RS rank ≥ 70",
];
export function ttCount(s) {
  if (s?.tt_mask == null) return null;
  let n = 0;
  for (let i = 0; i < 7; i++) if (s.tt_mask & (1 << i)) n++;
  return n + ((s.rs_rank || 0) >= 70 ? 1 : 0);
}
export function ttFails(s) {
  const out = [];
  for (let i = 0; i < 7; i++) if (!(s?.tt_mask & (1 << i))) out.push(TT_LABELS[i]);
  if ((s?.rs_rank || 0) < 70) out.push(TT_LABELS[7]);
  return out;
}

function useRsRotation() { return useJson("/data/rs_rotation.json"); }
// ── useChainLayers: shares useJson's in-memory cache with LeadershipView ──
function useChainLayers() { return useJson("/data/chain_layers.json"); }

// Aria-style colored mini-badge (used in chart header for 9M / VOL / HI / Grade)
const badgeStyle = (color) => ({
  fontSize: 10,
  fontFamily: MONO,
  padding: "0 4px",
  borderRadius: 3,
  fontWeight: 700,
  color,
  border: `1px solid ${color}`,
  background: `${color}26`,
  marginLeft: 3,
});


// ── CANSLIM scorecard helpers ──
// gradeBand maps a numeric value to a letter using descending thresholds
// [A+, A, B, C, D]. Anything below D → F; null/NaN → "—".
const CANSLIM_LETTERS = ["A+", "A", "B", "C", "D", "F"];
function gradeBand(v, t) {
  if (v == null || !Number.isFinite(v)) return "—";
  if (v >= t[0]) return "A+";
  if (v >= t[1]) return "A";
  if (v >= t[2]) return "B";
  if (v >= t[3]) return "C";
  if (v >= t[4]) return "D";
  return "F";
}
function avgLetter(grades) {
  const ord = { "A+": 5, A: 4, B: 3, C: 2, D: 1, F: 0 };
  const nums = grades.map((g) => ord[g]).filter((n) => n != null);
  if (nums.length === 0) return "—";
  const avg = nums.reduce((a, b) => a + b, 0) / nums.length;
  const idx = Math.max(0, Math.min(5, 5 - Math.round(avg)));
  return CANSLIM_LETTERS[idx];
}
// Pre-index industry RS, EPS YoY, and Sales YoY distributions ONCE per
// stockMap object reference so ticker clicks rank in O(log N) instead of
// scanning Object.values(stockMap) (~3k items) 3x on every click.
const _stockRankIndexCache = new WeakMap();

function upperBoundAsc(sortedAsc, target) {
  let lo = 0;
  let hi = sortedAsc.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedAsc[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function getStockRankIndex(stockMap) {
  if (!stockMap || typeof stockMap !== "object") return null;
  let cached = _stockRankIndexCache.get(stockMap);
  if (cached) return cached;
  const industryRs = new Map();
  const epsVals = [];
  const salesVals = [];
  for (const s of Object.values(stockMap)) {
    if (!s) continue;
    if (s.industry && typeof s.rs_rank === "number" && Number.isFinite(s.rs_rank)) {
      let arr = industryRs.get(s.industry);
      if (!arr) {
        arr = [];
        industryRs.set(s.industry, arr);
      }
      arr.push(s.rs_rank);
    }
    if (typeof s.eps_yoy === "number" && Number.isFinite(s.eps_yoy)) {
      epsVals.push(s.eps_yoy);
    }
    if (typeof s.sales_yoy === "number" && Number.isFinite(s.sales_yoy)) {
      salesVals.push(s.sales_yoy);
    }
  }
  const cmpAsc = (a, b) => a - b;
  for (const arr of industryRs.values()) arr.sort(cmpAsc);
  epsVals.sort(cmpAsc);
  salesVals.sort(cmpAsc);
  cached = { industryRs, epsVals, salesVals };
  _stockRankIndexCache.set(stockMap, cached);
  return cached;
}

function rankPctFromSorted(sortedAsc, val, minPeers) {
  if (val == null || !Number.isFinite(val) || !sortedAsc || sortedAsc.length < minPeers) return null;
  const better = sortedAsc.length - upperBoundAsc(sortedAsc, val);
  return Math.round((1 - better / sortedAsc.length) * 100);
}

// Compact CANSLIM composite (letter A+..F) from synchronously-available
// fields — same gradeBand thresholds as the full IBD scorecard, dropping
// the async 12mo-RS and CF-vs-EPS criteria. Used in the chart panel's perf bar.
export function canslimComposite(stockInfo, annuals, stockMap) {
  if (!stockInfo) return "—";
  const epsYoy = stockInfo.eps_yoy ?? null;
  const epsYoyPrev = stockInfo.eps_yoy_prev ?? null;
  const accel = (epsYoy != null && epsYoyPrev != null) ? epsYoy - epsYoyPrev : null;
  let eps5y = null;
  const tryW = (n) => {
    if (!Array.isArray(annuals) || annuals.length < n) return null;
    const a = annuals.slice(-n); const f = a[0]?.eps, l = a[a.length - 1]?.eps;
    if (f == null || l == null || f <= 0 || l <= 0) return null;
    return (Math.pow(l / f, 1 / (a.length - 1)) - 1) * 100;
  };
  for (const n of [5, 4, 3]) { const v = tryW(n); if (v != null) { eps5y = v; break; } }
  if (eps5y == null) eps5y = stockInfo.eps_past_5y ?? null;
  const salesYoy = stockInfo.sales_yoy ?? null;
  const margin = (() => { const m = stockInfo.profit_margin ?? null; return m != null ? (m < 1 ? m * 100 : m) : null; })();
  const roe = (() => { const r = stockInfo.roe ?? null; return r != null ? (Math.abs(r) < 5 ? r * 100 : r) : null; })();
  const instTrans = stockInfo.inst_trans_pct ?? null;
  const pctFromHigh = stockInfo.pct_from_high ?? stockInfo.off_52w_high ?? null;
  const distFromHigh = pctFromHigh != null ? Math.abs(pctFromHigh) : null;
  const industry = stockInfo.industry, myRs = stockInfo.rs_rank;
  const rankIdx = industry && myRs != null ? getStockRankIndex(stockMap) : null;
  const industryPct = rankIdx ? rankPctFromSorted(rankIdx.industryRs.get(industry), myRs, 3) : null;
  return avgLetter([
    gradeBand(epsYoy, [100, 50, 25, 10, 0]),
    gradeBand(accel, [30, 10, 0, -10, -25]),
    gradeBand(eps5y, [40, 25, 15, 10, 0]),
    gradeBand(salesYoy, [40, 25, 15, 10, 0]),
    gradeBand(margin, [25, 18, 12, 7, 2]),
    gradeBand(roe, [30, 17, 12, 8, 0]),
    gradeBand(instTrans, [2, 1, 0.3, 0, -1]),
    gradeBand(distFromHigh != null ? -distFromHigh : null, [-3, -10, -20, -35, -50]),
    gradeBand(industryPct, [95, 85, 70, 50, 30]),
  ]);
}

// Wilder's smoothed ATR — identical to ThinkScript ta.atr / Pine ta.atr.
export function calcWilderATR(bars, period = 14) {
  if (!bars || bars.length < period) return null;
  const tr = bars.map((b, i) =>
    i === 0
      ? b.high - b.low
      : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close))
  );
  let atr = null;
  for (let i = 0; i < tr.length; i++) {
    if (i < period - 1) continue;
    if (i === period - 1) atr = tr.slice(0, period).reduce((s, v) => s + v, 0) / period;
    else atr = (atr * (period - 1) + tr[i]) / period;
  }
  return atr;
}

const VALID_QUICK_STOP_MODES = new Set(["lod", "pdl", "cap5", "atr05", "atr1", "atr2"]);
const QUICK_STOP_DEFS = [
  { id: "lod", label: "LoD", chartLabel: "LoD", color: "#22d3ee", tip: "Low of Day stop (click to toggle dotted line on chart; multi-select supported)" },
  { id: "pdl", label: "Prev L", chartLabel: "PDL", color: "#fb923c", tip: "Prior Day Low stop (click to toggle dotted line on chart; multi-select supported)" },
  { id: "cap5", label: "-5%", chartLabel: "-5%", color: "#f59e0b", tip: "2026 Hard -5.0% stop ceiling (click to toggle dotted line on chart; multi-select supported)" },
  { id: "atr05", label: "0.5×", chartLabel: "0.5×", color: "#f87171", tip: "0.5× ATR stop below entry (click to toggle dotted line on chart; multi-select supported)" },
  { id: "atr1", label: "1×", chartLabel: "1×", color: "#c084fc", tip: "1× ATR stop below entry (click to toggle dotted line on chart; multi-select supported)" },
];
const QUICK_STOP_MAP = Object.fromEntries(QUICK_STOP_DEFS.map((d) => [d.id, d]));

// Risk position-sizing — port of ThinkScript calc_size().
export function calcRiskSize(stopPrice, entryPrice, accountSize, riskPct, maxAllocPct) {
  const dist = entryPrice - stopPrice;
  if (dist <= 0 || entryPrice <= 0) return null;
  const riskUsd = accountSize * (riskPct / 100);
  const maxPosUsd = accountSize * (maxAllocPct / 100);
  const distPct = (dist / entryPrice) * 100;
  const rawShares = Math.floor(riskUsd / dist);
  const rawInvested = rawShares * entryPrice;
  const capped = rawInvested > maxPosUsd;
  const finalShares = capped ? Math.floor(maxPosUsd / entryPrice) : rawShares;
  const actInvested = finalShares * entryPrice;
  const actRisk = finalShares * dist;
  const investedPct = (actInvested / accountSize) * 100;
  return { shares: finalShares, risk: actRisk, investedPct, capped, distPct, stopPrice };
}

const _tickerEarningsCache = createLruCache(150);
const EARNINGS_CACHE_TTL_MS = 5 * 60 * 1000;
const _shortPutChainCache = createLruCache(120);
const SHORT_PUT_CACHE_TTL_MS = 2 * 60 * 1000;
const SHORT_PUT_WINDOWS = {
  "25-30": { min: 25, max: 30 },
  "30-45": { min: 30, max: 45 },
};
const TICKER_DEBOUNCE_MS = 120;
const DAILY_LOOKBACK_PRESETS = [
  { id: "5m", label: "5M", bars: 115, desc: "5.5 months (~115 sessions, TradingView default density)" },
  { id: "8m", label: "8M", bars: 168, desc: "8 months (~168 sessions)" },
  { id: "15m", label: "15M", bars: 315, desc: "15 months (~315 sessions)" },
  { id: "3m", label: "3M", bars: 65, desc: "3 months (~65 sessions)" },
];

export function ChartPanelInline({
  ticker,
  onTickerChange,
  height = 580,
  stockMap,
  tickerLayer = null,
  tiers = null,
}) {
  const ARIA = useAriaTheme();
  // layer membership chips (chain_layers.json — same file the RS Rotation Layers tab uses)
  const chainLayers = useChainLayers();
  const rsRotation = useRsRotation();
  const tickerLayers = useMemo(
    () => (chainLayers || []).filter((e) => Array.isArray(e.tickers) && e.tickers.includes(ticker)),
    [chainLayers, ticker]
  );
  const [tf, setTf] = useState(() => {
    try {
      const saved = localStorage.getItem("themepulse-chart-tf");
      return saved === "30m" || saved === "D" || saved === "W" ? saved : "D";
    } catch {
      return "D";
    }
  });
  const [showCpr, setShowCpr] = useState(false);
  const [logScale, setLogScale] = useState(() => {
    try { return localStorage.getItem("themepulse-chart-log") !== "0"; } catch { return true; }
  });
  const toggleLogScale = useCallback(() => {
    setLogScale((prev) => {
      const next = !prev;
      try { localStorage.setItem("themepulse-chart-log", next ? "1" : "0"); } catch {}
      return next;
    });
  }, []);
  const [showDmi, setShowDmi] = useState(false);
  const toggleShowDmi = useCallback(() => {
    setShowDmi((prev) => !prev);
  }, []);
  const [dailyLookback, setDailyLookback] = useState(() => {
    try {
      const saved = localStorage.getItem("themepulse-chart-lookback-v2");
      return DAILY_LOOKBACK_PRESETS.some((p) => p.id === saved) ? saved : "5m";
    } catch {
      return "5m";
    }
  });
  const dailyLookbackPreset = DAILY_LOOKBACK_PRESETS.find((p) => p.id === dailyLookback) || DAILY_LOOKBACK_PRESETS[0];
  const toggleDailyLookback = useCallback(() => {
    setDailyLookback((prev) => {
      const idx = DAILY_LOOKBACK_PRESETS.findIndex((p) => p.id === prev);
      const next = DAILY_LOOKBACK_PRESETS[(idx + 1) % DAILY_LOOKBACK_PRESETS.length].id;
      try { localStorage.setItem("themepulse-chart-lookback-v2", next); } catch {}
      return next;
    });
  }, []);
  const [showTradeMarkers, setShowTradeMarkers] = useState(() => {
    try { return localStorage.getItem("tp-chart-trade-markers") !== "0"; } catch { return true; }
  });
  const toggleTradeMarkers = useCallback(() => {
    setShowTradeMarkers((prev) => {
      const next = !prev;
      try { localStorage.setItem("tp-chart-trade-markers", next ? "1" : "0"); } catch {}
      return next;
    });
  }, []);
  const [tradeRev, setTradeRev] = useState(0);
  useEffect(() => {
    const bump = () => setTradeRev((v) => v + 1);
    window.addEventListener(TRADES_UPDATED_EVENT, bump);
    return () => window.removeEventListener(TRADES_UPDATED_EVENT, bump);
  }, []);
  const tickerTrades = useMemo(
    () => (ticker ? getCampaignsForTicker(ticker) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ticker, tradeRev]
  );
  useEffect(() => {
    const onChartTf = (e) => {
      const raw = e?.detail;
      const next = raw === "1d" ? "D" : raw === "1wk" ? "W" : raw;
      if (next === "30m" || next === "D" || next === "W") {
        setTf(next);
        try { localStorage.setItem("themepulse-chart-tf", next); } catch {}
      }
    };
    window.addEventListener("tp-chart-tf", onChartTf);
    return () => window.removeEventListener("tp-chart-tf", onChartTf);
  }, []);
  const [tickerInput, setTickerInput] = useState("");
  const tickerInputRef = useRef(null);
  const [rankModal, setRankModal] = useState(null);
  useEffect(() => { setRankModal(null); }, [ticker]);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) return;
      if (!tickerInputRef.current) return;
      e.preventDefault();
      tickerInputRef.current.focus();
      tickerInputRef.current.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // EPS + Revenue bars below the CANSLIM stats row.
  //   quarters: quarterly bars (Finviz FactSet → FMP fallback)
  //   annuals:  annual bars (FMP only)
  const [quarters, setQuarters] = useState([]);
  const [annuals, setAnnuals] = useState([]);
  const [news, setNews] = useState([]);
  const [detailTab, setDetailTab] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-chart-detail-tab-v2");
      return saved === "fundamentals" || saved === "erhist" || saved === "dossier" ? saved : "fundamentals";
    } catch {
      return "fundamentals";
    }
  });
  const [detailsOpen, setDetailsOpen] = useState(() => {
    try { return localStorage.getItem("tp-chart-details-open") !== "0"; } catch { return true; }
  });
  const selectDetailTab = useCallback((next) => {
    setDetailTab(next);
    setDetailsOpen(true);
    try { localStorage.setItem("tp-chart-detail-tab-v2", next); } catch {}
    try { localStorage.setItem("tp-chart-details-open", "1"); } catch {}
  }, []);
  const toggleDetailsOpen = useCallback(() => {
    setDetailsOpen((prev) => {
      const next = !prev;
      try { localStorage.setItem("tp-chart-details-open", next ? "1" : "0"); } catch {}
      return next;
    });
  }, []);
  const [description, setDescription] = useState("");
  const [liveEarningsDate, setLiveEarningsDate] = useState(null);
  const [ohlcState, setOhlcState] = useState({ bars: [], interval: "1d" });
  const [showTrade, setShowTrade] = useState(false);
  const [quickRiskUsd, setQuickRiskUsd] = useState(() => {
    try {
      if (!localStorage.getItem("tp-risk-cal-2026v1")) {
        const prev = Number(localStorage.getItem("tp-quick-risk-usd"));
        if (!Number.isFinite(prev) || prev <= 0 || prev === 500 || prev === 1000) {
          localStorage.setItem("tp-quick-risk-usd", String(PERSONAL_RISK_RULES.defaultRiskUsd));
        }
        localStorage.setItem("tp-risk-cal-2026v1", "1");
      }
      const v = Number(localStorage.getItem("tp-quick-risk-usd"));
      return Number.isFinite(v) && v > 0 ? v : PERSONAL_RISK_RULES.defaultRiskUsd;
    } catch { return PERSONAL_RISK_RULES.defaultRiskUsd; }
  });
  const [quickStopModes, setQuickStopModes] = useState(() => {
    try {
      const savedArr = JSON.parse(localStorage.getItem("tp-quick-stop-modes") || "null");
      if (Array.isArray(savedArr)) {
        return savedArr.filter((m) => VALID_QUICK_STOP_MODES.has(m));
      }
      const m = localStorage.getItem("tp-quick-stop-mode");
      return VALID_QUICK_STOP_MODES.has(m) ? [m] : ["lod"];
    } catch { return ["lod"]; }
  });
  const [quickStopMode, setQuickStopMode] = useState(() => {
    try {
      const m = localStorage.getItem("tp-quick-stop-mode");
      return VALID_QUICK_STOP_MODES.has(m) ? m : "lod";
    } catch { return "lod"; }
  });
  const [plotQuickStop, setPlotQuickStop] = useState(() => {
    try {
      const savedArr = JSON.parse(localStorage.getItem("tp-quick-stop-modes") || "null");
      return Array.isArray(savedArr) && savedArr.length > 0;
    } catch { return false; }
  });
  const toggleQuickStopMode = useCallback((id) => {
    if (!VALID_QUICK_STOP_MODES.has(id)) return;
    setQuickStopModes((prev) => {
      const has = prev.includes(id);
      if (has) {
        const next = prev.filter((x) => x !== id);
        if (next.length > 0) {
          setQuickStopMode((cur) => (cur === id ? next[next.length - 1] : cur));
          setPlotQuickStop(true);
        } else {
          setPlotQuickStop(false);
        }
        return next;
      }
      const next = [...prev, id];
      setQuickStopMode(id);
      setPlotQuickStop(true);
      return next;
    });
  }, []);
  useEffect(() => {
    try { if (quickRiskUsd > 0) localStorage.setItem("tp-quick-risk-usd", String(quickRiskUsd)); } catch {}
  }, [quickRiskUsd]);
  useEffect(() => {
    try { localStorage.setItem("tp-quick-stop-mode", quickStopMode); } catch {}
  }, [quickStopMode]);
  useEffect(() => {
    try { localStorage.setItem("tp-quick-stop-modes", JSON.stringify(quickStopModes)); } catch {}
  }, [quickStopModes]);
  useEffect(() => {
    const onChartStop = (e) => {
      const detail = e?.detail;
      if (!detail || typeof detail !== "object") return;
      if (detail.tf === "30m" || detail.tf === "D" || detail.tf === "W") {
        setTf(detail.tf);
        try { localStorage.setItem("themepulse-chart-tf", detail.tf); } catch {}
      }
      if (VALID_QUICK_STOP_MODES.has(detail.mode)) {
        setQuickStopMode(detail.mode);
        setQuickStopModes((prev) => (prev.includes(detail.mode) ? prev : [...prev, detail.mode]));
      }
      if (typeof detail.plot === "boolean") {
        setPlotQuickStop(detail.plot);
      }
    };
    window.addEventListener("tp-chart-stop", onChartStop);
    return () => window.removeEventListener("tp-chart-stop", onChartStop);
  }, []);
  const [tradeSettings, setTradeSettings] = useState(() => {
    const calibrated = {
      accountSize: PERSONAL_RISK_RULES.accountSize,
      riskPct: PERSONAL_RISK_RULES.riskPct,
      maxAllocPct: PERSONAL_RISK_RULES.maxAllocPct,
      atrLen: 14,
    };
    try {
      if (!localStorage.getItem("tp-risk-settings-cal-2026v1")) {
        const prev = JSON.parse(localStorage.getItem("themepulse-risk-settings") || "null");
        if (!prev || (prev.accountSize === 300000 && prev.riskPct === 1.0 && prev.maxAllocPct === 25.0)) {
          localStorage.setItem("themepulse-risk-settings", JSON.stringify(calibrated));
        }
        localStorage.setItem("tp-risk-settings-cal-2026v1", "1");
      }
      return JSON.parse(localStorage.getItem("themepulse-risk-settings") || "null") || calibrated;
    } catch { return calibrated; }
  });
  useEffect(() => {
    try { localStorage.setItem("themepulse-risk-settings", JSON.stringify(tradeSettings)); } catch {}
  }, [tradeSettings]);
  useEffect(() => {
    if (!ticker) return;
    const orient = (arr) => {
      if (!Array.isArray(arr) || arr.length <= 1) return arr || [];
      return arr[0].year > arr[arr.length - 1].year ? arr.slice().reverse() : arr;
    };
    const apply = (d) => {
      setQuarters(orient(d?.finvizQuarters));
      setAnnuals(orient(d?.finvizAnnual));
      setNews(d?.news || []);
      setDescription(d?.description || "");
      setLiveEarningsDate(d?.earningsDate || null);
    };
    const cached = getCachedNews(ticker);
    if (cached) { apply(cached); return; }
    setLiveEarningsDate(null);
    const ac = new AbortController();
    const tid = setTimeout(() => {
      fetchTickerNews(ticker, { signal: ac.signal })
        .then((d) => {
          if (ac.signal.aborted) return;
          apply(d);
        })
        .catch(() => {
          if (!ac.signal.aborted) {
            setQuarters([]);
            setAnnuals([]);
            setNews([]);
            setDescription("");
          }
        });
    }, TICKER_DEBOUNCE_MS);
    return () => { clearTimeout(tid); ac.abort(); };
  }, [ticker]);

  // Fetch OHLC bars for inline SVG chart (30m / 1d / 1wk)
  const activeInterval = tf === "30m" ? "30m" : tf === "W" ? "1wk" : "1d";
  useEffect(() => {
    if (!ticker) return;
    const interval = activeInterval;
    const cached = ohlcStore.getCached(ticker, interval);
    if (cached) { setOhlcState({ bars: cached, interval }); return; }
    const ac = new AbortController();
    const tid = setTimeout(() => {
      ohlcStore.fetchSingle(ticker, interval, { signal: ac.signal })
        .then((bars) => {
          if (ac.signal.aborted || !bars) return;
          setOhlcState({ bars, interval });
        })
        .catch(() => {});
    }, TICKER_DEBOUNCE_MS);
    return () => { clearTimeout(tid); ac.abort(); };
  }, [ticker, activeInterval]);
  const ohlcBars = useMemo(
    () => (ohlcState.interval === activeInterval ? ohlcState.bars : []),
    [ohlcState, activeInterval]
  );
  // Right pane subtab: 'chart' (intraday OHLC) or 'picks' (agent picks list)

  // Draggable split between daily (left) and intraday (right) panes.
  // Stored as a 0..1 fraction of the chart body width assigned to the LEFT.
  // Default 0.55 ≈ Aria's flex 6/(6+5).


  // Live quote for the active ticker — drives the OHLC + RVol header line
  const tickerList = useMemo(() => (ticker ? [ticker] : []), [ticker]);
  const { quotes } = useLiveQuotes(tickerList, 30000);
  const liveQuote = quotes.get(ticker);
  const stockInfo = useMemo(() => stockMap?.[ticker] || {}, [stockMap, ticker]);
  const avgVol = stockInfo.avg_volume_raw || 0;

  // Aria-faithful OHLC line: O H L C +chg ($abs+%) Vol RV + badges
  const o = liveQuote?.open ?? 0;
  const l = liveQuote?.low ?? 0;
  const c = liveQuote?.price ?? 0;
  const chgPct = liveQuote?.change ?? null;
  const liveVol = liveQuote?.volume || 0;
  const rvol = liveVol && avgVol > 0 ? Math.round((liveVol / avgVol) * 100) / 100 : null;
  const rvolProfiles = useRvolProfiles();
  const zvr = zvrFor(stockInfo.ticker ? stockInfo : { ...stockInfo, ticker }, liveQuote, rvolProfiles);
  const fromOpenPct = o > 0 && c > 0 ? (c / o - 1) * 100 : null;

  // Avg 30d volume (from last 30 completed daily bars when cached/loaded, fallback avg_volume_raw)
  // + Projected full-day volume at current intraday pace (ticker RVol profile → U-shaped RTH curve).
  const avg30Vol = useMemo(() => {
    const dailyBars = ohlcState.interval === "1d"
      ? ohlcState.bars
      : (ohlcStore.getCached(ticker, "1d") || null);
    if (Array.isArray(dailyBars) && dailyBars.length >= 5) {
      const clock = etClock();
      const last = dailyBars[dailyBars.length - 1];
      const end = last?.date === clock.today ? dailyBars.length - 1 : dailyBars.length;
      const slice = dailyBars.slice(Math.max(0, end - 30), end).filter((b) => (b?.volume ?? 0) > 0);
      if (slice.length >= 5) {
        return slice.reduce((acc, b) => acc + b.volume, 0) / slice.length;
      }
    }
    return avgVol > 0 ? avgVol : null;
  }, [ohlcState, ticker, avgVol]);

  const projectedVol = useMemo(() => {
    if (!liveVol || liveVol <= 0) return null;
    const clock = etClock();
    if (!clock.rth) return liveVol;
    const rm = rthMinute();
    const prof = rvolProfiles?.p?.[ticker];
    const expNow = expectedVolAt(prof, rm);
    const expFull = Array.isArray(prof) && prof.length >= 78 ? prof[77] : null;
    if (expNow > 0 && expFull > 0) {
      const frac = Math.min(1, expNow / expFull);
      return frac > 0 ? liveVol / frac : liveVol;
    }
    const frac = sessionElapsedFrac();
    return frac > 0 ? liveVol / frac : liveVol;
  }, [liveVol, rvolProfiles, ticker]);

  const fmtVolShort = (v) => {
    if (v == null || !Number.isFinite(v) || v <= 0) return "\u2014";
    if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
    if (v >= 1e7) return `${(v / 1e6).toFixed(1)}M`;
    if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
    if (v >= 1e3) return `${Math.round(v / 1e3)}K`;
    return String(Math.round(v));
  };

  // 9M badge: today's volume >= 8.9M but avg < 8.9M (unusual institutional)
  const todayVol = avgVol * (rvol || 0);
  const has9M = todayVol >= 8_900_000 && avgVol < 8_900_000;
  const fromHi = stockInfo.off_52w_high;

  // Unified Setup Grade (A+/A/B/C + 0–100) — exact same scoreAPlusSetup formula as Brief/IBD/Go-To Grade columns
  const setupEval = useMemo(() => {
    if (!stockInfo?.ticker) return null;
    const layer = tickerLayer?.[ticker] || null;
    const tier = tiers?.leaders?.has(ticker) ? "lead" : tiers?.emerging?.has(ticker) ? "emerg" : null;
    const scored = scoreZangerCandidate({
      s: stockInfo,
      q: liveQuote || null,
      layer,
      tier,
      profiles: rvolProfiles,
      now: new Date(),
      unfiltered: true,
    });
    if (!scored) return null;
    let themeClusterCount = 0;
    if (scored.theme && scored.theme !== "—" && tickerLayer && stockMap) {
      for (const [t, lObj] of Object.entries(tickerLayer)) {
        if (lObj?.theme !== scored.theme) continue;
        const st = stockMap[t];
        if (st && (st.chg_live ?? st.change_pct ?? 0) > 0) themeClusterCount++;
      }
    }
    const grpOpts = resolveGroupScoreOpts(ticker, { stockMap, rsLayers: rsRotation?.layers, layerObj: layer });
    const ap = scoreAPlusSetup(scored, { themeClusterCount, ...grpOpts });
    return { scored, ap, themeClusterCount };
  }, [stockInfo, ticker, tickerLayer, tiers, liveQuote, rvolProfiles, stockMap, rsRotation]);

  const leaderDossier = useMemo(() => {
    if (!ticker || !stockInfo?.ticker) return null;
    const cachedDaily = ohlcStore.getCached(ticker, "1d");
    const dailyBars =
      tf === "D" && Array.isArray(ohlcBars) && ohlcBars.length >= 10
        ? ohlcBars
        : Array.isArray(cachedDaily) && cachedDaily.length >= 10
          ? cachedDaily
          : null;
    const livePx = liveQuote?.rthPrice ?? liveQuote?.price ?? stockInfo.close ?? stockInfo.price ?? null;
    const eff = computeTrendEfficiency(dailyBars, stockInfo);
    const ema = classifyEmaStack(dailyBars, stockInfo, livePx);
    const L = tickerLayer?.[ticker] || null;
    const mcapB = stockInfo.market_cap_raw ? stockInfo.market_cap_raw / 1e9 : null;
    const advM = stockInfo.avg_dollar_vol_raw ? stockInfo.avg_dollar_vol_raw / 1e6 : null;
    const sc = setupEval?.scored || null;
    const liveChg = sc?.chg ?? liveQuote?.change ?? stockInfo.chg_live ?? stockInfo.change_pct ?? null;
    const qHigh = liveQuote?.high ?? liveQuote?.dayHigh ?? null;
    const qLow = liveQuote?.low ?? liveQuote?.dayLow ?? null;
    const liveCr =
      sc?.cr != null
        ? sc.cr
        : qHigh > qLow && livePx != null
          ? Math.round(((livePx - qLow) / (qHigh - qLow)) * 100)
          : (stockInfo.closing_range ?? stockInfo.cr_pct ?? null);
    const effZvr = sc?.zvr ?? zvr ?? (stockInfo.rel_volume > 0 ? stockInfo.rel_volume : null);
    const singleRanked = rankLiquidLeaders(
      [
        {
          t: ticker,
          stock: stockInfo,
          px: sc?.price ?? livePx,
          chg: liveChg,
          zvr: effZvr,
          cr: liveCr,
          adr: sc?.adr ?? stockInfo.adr20 ?? stockInfo.adr_pct ?? null,
          rs: sc?.rs ?? stockInfo.rs_rank ?? null,
          r3m: stockInfo.return_3m ?? null,
          off52: sc?.off52 ?? stockInfo.off_52w_high ?? stockInfo.pct_from_high ?? null,
          isFresh: Boolean(sc?.isFresh),
          ppCount: sc?.ppCount ?? stockInfo.pp_count_30d ?? null,
          mcapB,
          advM,
          layerObj: L,
          layerRs: sc?.layerRank ?? L?.now ?? null,
          layerSt: L?.st ?? null,
          roc2: L?.roc2 ?? null,
        },
      ],
      { ohlcByTicker: dailyBars ? new Map([[ticker, dailyBars]]) : null }
    );
    const fs = singleRanked.rows[0]?.factorScore || null;
    const stopExt = computeStopExtMetrics({
      px: sc?.price ?? livePx,
      lod: qLow ?? stockInfo.low ?? null,
      sma20Pct: stockInfo.sma20_pct ?? null,
      ema20: ema?.ema20 ?? null,
      adr: sc?.adr ?? stockInfo.adr20 ?? stockInfo.adr_pct ?? null,
      bars: dailyBars,
    });
    const mergedNews =
      news?.length > 0
        ? news.map((a) => ({
            title: a.headline || a.title,
            source: a.source,
            date: a.date,
            url: a.url,
          }))
        : (stockInfo._newsPipe || []);
    return buildLeaderDossier({
      stock: stockInfo,
      tickerLayer: L,
      layers: rsRotation?.layers || [],
      news: mergedNews,
      efficiency: eff,
      emaStack: ema,
      factorScore: fs,
      stopExt,
    });
  }, [ticker, stockInfo, tf, ohlcBars, liveQuote, zvr, tickerLayer, rsRotation, news, setupEval]);

  const factorScoreObj = leaderDossier?.factorScore || null;
  const factorScoreVal = factorScoreObj?.finalScore ?? null;
  const { factorScorePct, factorScoreTotal } = useMemo(() => {
    const res = computeFactorScorePercentile(factorScoreVal, stockMap, tickerLayer);
    return { factorScorePct: res.pct, factorScoreTotal: res.total };
  }, [factorScoreVal, stockMap, tickerLayer]);
  const factorColor = factorScorePercentileColor(factorScoreVal, factorScorePct, ARIA);
  const factorTip = factorScoreObj
    ? [
        `ThemePulse Factor Score ${factorScoreVal.toFixed(1)}/100${factorScorePct != null ? ` (P${factorScorePct} of ${factorScoreTotal.toLocaleString()} stocks)` : ""}`,
        `Tape+RS ${(factorScoreObj.momoRs ?? 0).toFixed(1)}/30 · Eff ${(factorScoreObj.efficiency ?? 0).toFixed(1)}/20 · Inst DNA ${(factorScoreObj.liquidity ?? 0).toFixed(1)}/25 · Theme ${(factorScoreObj.themeBonus ?? 0).toFixed(1)}/25`,
        factorScoreObj.rocPenaltyApplied ? "⚠ ROC² Rollover (Theme Bonus = 0)" : null,
        "Click to view Dossier & 4-pillar bar",
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  const adr = stockInfo.adr20 ?? stockInfo.adr_pct ?? null;
  // Prefer live FMP earnings date over pipeline's stale earnings_days
  const { erDaysRaw, erTimingRaw } = useMemo(() => {
    if (liveEarningsDate?.date) {
      const todayUTC = new Date(Date.UTC(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()));
      const erDate = new Date(`${liveEarningsDate.date}T00:00:00Z`);
      const diffDays = Math.round((erDate - todayUTC) / 86400000);
      const timing = (liveEarningsDate.time || stockInfo.er_timing || "").toUpperCase();
      return { erDaysRaw: diffDays, erTimingRaw: timing };
    }
    return { erDaysRaw: stockInfo.earnings_days ?? null, erTimingRaw: stockInfo.er_timing || "" };
  }, [liveEarningsDate, stockInfo.earnings_days, stockInfo.er_timing]);

  // Live 0.20Δ Short Put lookup (25–30d default, toggleable to 30–45d)
  const [putWindow, setPutWindow] = useState("25-30");
  const [putBudgetK, setPutBudgetK] = useState(40);
  const [shortPutBundle, setShortPutBundle] = useState(null);
  const [shortPutLoading, setShortPutLoading] = useState(false);

  useEffect(() => {
    if (!ticker || detailTab !== "dossier") return;
    const win = SHORT_PUT_WINDOWS[putWindow] || SHORT_PUT_WINDOWS["25-30"];
    const cacheKey = `${ticker}:${win.min}-${win.max}`;
    const cached = _shortPutChainCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < SHORT_PUT_CACHE_TTL_MS) {
      setShortPutBundle(cached.data);
      setShortPutLoading(false);
      return;
    }
    const ac = new AbortController();
    setShortPutBundle(null);
    setShortPutLoading(true);
    const timer = setTimeout(() => {
      authFetch(
        `/api/options?ticker=${encodeURIComponent(ticker)}&swing=0&shortPut=1&putDteMin=${win.min}&putDteMax=${win.max}`,
        { signal: ac.signal }
      )
        .then((r) => (r.ok ? r.json() : null))
        .then((json) => {
          if (ac.signal.aborted) return;
          _shortPutChainCache.set(cacheKey, { data: json, ts: Date.now() });
          setShortPutBundle(json);
          setShortPutLoading(false);
        })
        .catch(() => {
          if (!ac.signal.aborted) {
            setShortPutBundle(null);
            setShortPutLoading(false);
          }
        });
    }, 220);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [ticker, putWindow, detailTab]);

  const stranglePreview = useMemo(() => {
    if (!shortPutBundle || shortPutBundle.ticker !== ticker) return null;
    const chain = shortPutBundle.shortPutChain || shortPutBundle.selected || null;
    const spot =
      (typeof liveQuote?.price === "number" && liveQuote.price > 0 ? liveQuote.price : null) ??
      (typeof liveQuote?.px === "number" && liveQuote.px > 0 ? liveQuote.px : null) ??
      (typeof shortPutBundle.spot === "number" && shortPutBundle.spot > 0 ? shortPutBundle.spot : null) ??
      (typeof stockInfo?.px_live === "number" && stockInfo.px_live > 0 ? stockInfo.px_live : null) ??
      (typeof stockInfo?.close === "number" && stockInfo.close > 0 ? stockInfo.close : null);
    if (!chain || !spot) return null;

    const win = SHORT_PUT_WINDOWS[putWindow] || SHORT_PUT_WINDOWS["25-30"];
    const budgetUsd = putBudgetK * 1000;
    const shares = Math.max(100, Math.round((budgetUsd / spot) / 10) * 10);
    const lots = Math.max(1, Math.floor((shares * 0.7) / 100));
    const techZones = {
      spot,
      ema20: leaderDossier?.emaStack?.ema20 ?? null,
      sma50: leaderDossier?.emaStack?.sma50 ?? null,
      high52w: stockInfo?.high_52w ?? null,
    };

    const ladders = buildStrangleStrikeLadders(chain, {
      spot,
      fallbackIv: shortPutBundle.iv30 ?? null,
      techZones,
    });
    const putContract = ladders.defaultPut || null;
    const callContract = ladders.defaultCall || null;
    if (!putContract && !callContract) return null;

    const putWing = putContract
      ? listProtectionWings(chain, {
          side: "put",
          shortStrike: putContract.strike,
          spot,
          fallbackIv: shortPutBundle.iv30 ?? null,
        }).defaultWing
      : null;

    const evalRes = evaluateCoveredStrangleCampaign({
      ticker,
      spot,
      shares,
      putContract,
      callContract,
      putWingContract: putWing,
      putQty: putContract ? lots : 0,
      callQty: callContract ? lots : 0,
      dte: chain.dte,
      erDays: erDaysRaw,
      techZones,
    });
    if (!evalRes) return null;

    const putSpreadNetMid = putContract
      ? Math.max(0, (putContract.mid || 0) - (putWing?.mid || 0))
      : 0;
    const putSpreadBtc = putSpreadNetMid > 0 ? Math.round(putSpreadNetMid * 50) / 100 : null;
    const callBtc = callContract?.mid > 0 ? Math.round(callContract.mid * 50) / 100 : null;
    const erDays = erDaysRaw != null ? Math.round(erDaysRaw) : null;
    const erBeforeExpiry = erDays != null && erDays >= 0 && erDays <= chain.dte;
    const erBufferDays = erDays != null ? Math.round(erDays - chain.dte) : null;
    const liquid =
      (!putContract || putContract.liquid) &&
      (!callContract || callContract.liquid);

    return {
      ...evalRes,
      expDate: chain.date || "",
      source: shortPutBundle.source || "cboe",
      inTargetDte: chain.dte >= win.min && chain.dte <= win.max,
      putContract,
      callContract,
      putWing,
      putSpreadNetMid,
      putSpreadBtc,
      callBtc,
      erDays,
      erBeforeExpiry,
      erBufferDays,
      liquid,
      putBelow50d: putContract?.below50d ?? null,
    };
  }, [
    shortPutBundle,
    ticker,
    putWindow,
    putBudgetK,
    liveQuote?.price,
    liveQuote?.px,
    stockInfo?.px_live,
    stockInfo?.close,
    stockInfo?.high_52w,
    leaderDossier?.emaStack?.ema20,
    leaderDossier?.emaStack?.sma50,
    erDaysRaw,
  ]);

  // Power Flag ("Next-BB" Radar) + 4-point Winner Edge evaluation for current ticker
  const powerFlagThemeCounts = useMemo(() => {
    if (!stockMap) return {};
    const counts = {};
    const list = buildPowerFlagsList(stockMap);
    for (const pf of list) {
      const th = pf.theme || "";
      counts[th] = (counts[th] || 0) + 1;
    }
    return counts;
  }, [stockMap]);

  const powerFlagInfo = useMemo(() => {
    if (!stockInfo?.ticker) return null;
    const pf = evaluatePowerFlag(stockInfo, liveQuote || null, zvr ?? null);
    if (!pf?.qualifies) return null;
    const counts = { ...powerFlagThemeCounts };
    const th = pf.theme || "";
    if (!counts[th]) counts[th] = 1;
    const edge = evaluateWinnerEdge(pf, stockInfo, counts);
    return {
      ...pf,
      isElite: edge.isElite,
      winnerEdge: edge.score,
      peers: edge.peers,
      edgeTags: edge.tags,
    };
  }, [stockInfo, liveQuote, zvr, powerFlagThemeCounts]);

  const strangleEligibility = useMemo(() => {
    if (!stockInfo?.ticker) return { eligible: false, shortReason: "No Data", reasons: [] };
    const lastLossDaysAgo = daysSinceLastLoss(tickerTrades, etClock().today);
    const spotPx =
      (typeof liveQuote?.rthPrice === "number" && liveQuote.rthPrice > 0 ? liveQuote.rthPrice : null) ??
      (typeof liveQuote?.price === "number" && liveQuote.price > 0 ? liveQuote.price : null) ??
      (typeof stockInfo?.close === "number" && stockInfo.close > 0 ? stockInfo.close : null);
    return evaluateStrangleEligibility(stockInfo, {
      spot: spotPx,
      stranglePreview,
      erDays: erDaysRaw,
      lastLossDaysAgo,
    });
  }, [stockInfo, liveQuote?.rthPrice, liveQuote?.price, stranglePreview, erDaysRaw, tickerTrades]);

  const erCountdown = erDaysRaw != null
    ? (erDaysRaw === 0 ? "TODAY" : erDaysRaw > 0 ? `${erDaysRaw}d` : `${-erDaysRaw}d ago`)
    : "";
  // Next earnings DATE (formatted) + countdown for the thin header bar.
  const nextErDisp = useMemo(() => {
    const raw = liveEarningsDate?.date || stockInfo.earnings_display || null;
    if (!raw) return erCountdown || "";
    const d = new Date(`${raw}T00:00:00Z`);
    const dateStr = isNaN(d.getTime()) ? String(raw) : d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    return erCountdown ? `${dateStr} (${erCountdown})` : dateStr;
  }, [liveEarningsDate, stockInfo.earnings_display, erCountdown]);

  // Layer-regime RS score (holds `s` from rs_rotation.json) — the exact value
  // the LAYER REGIME box shows, distinct from rs_rank. Map ticker -> max s.
  const rsScoreMap = useMemo(() => {
    const m = new Map();
    (rsRotation?.layers || []).forEach((l) => (l.holds || []).forEach((h) => {
      if (h?.t == null || h.s == null) return;
      if (!m.has(h.t) || h.s > m.get(h.t)) m.set(h.t, h.s);
    }));
    return m;
  }, [rsRotation]);
  // RS rating for the chart's end-of-line label — same value + coloring as the perf bar.
  const rsRating = rsScoreMap.get(ticker) ?? stockInfo?.rs_rank ?? null;
  const rsRatingColor = rsRating == null ? ARIA.textMuted : rsRating >= 90 ? ARIA.green : rsRating >= 70 ? ARIA.blue : rsRating >= 50 ? ARIA.yellow : ARIA.textDim;

  // CANSLIM composite + within-sector EPS/Rev growth percentiles for the perf bar.
  const canslimGrade = useMemo(() => canslimComposite(stockInfo, annuals, stockMap), [stockInfo, annuals, stockMap]);
  const rankIndex = useMemo(() => getStockRankIndex(stockMap), [stockMap]);
  const epsPct = useMemo(
    () => (typeof stockInfo.eps_rating === "number" && Number.isFinite(stockInfo.eps_rating)
      ? Math.round(stockInfo.eps_rating)
      : rankPctFromSorted(rankIndex?.epsVals, stockInfo.eps_yoy, 10)),
    [stockInfo.eps_rating, rankIndex, stockInfo.eps_yoy]
  );
  const revPct = useMemo(
    () => rankPctFromSorted(rankIndex?.salesVals, stockInfo.sales_yoy, 10),
    [rankIndex, stockInfo.sales_yoy]
  );

  // 30-Minute Pivot + Opening Range + Floor Pivot / CPR analytics (30m mode only)
  const liveOrStockPrice = liveQuote?.price ?? stockInfo?.price;
  const pivot30 = useMemo(
    () => (tf === "30m" ? analyze30mPivot(ohlcBars, { livePrice: liveOrStockPrice }) : null),
    [tf, ohlcBars, liveOrStockPrice]
  );

  // Risk Management — ATR + 5 stop scenarios (mirrors ThinkScript indicator)
  // Avoid computing daily ATR / EMA extensions on 30m intraday bars; reuse cached 1d bars if available.
  const dailyBarsForMetrics = useMemo(
    () => (tf === "30m" ? (ohlcStore.getCached(ticker, "1d") || []) : ohlcBars),
    [ticker, tf, ohlcBars]
  );
  const dailyATR = useMemo(() => calcWilderATR(dailyBarsForMetrics, tradeSettings.atrLen), [dailyBarsForMetrics, tradeSettings.atrLen]);
  const riskEntry = c > 0 ? c : (dailyBarsForMetrics[dailyBarsForMetrics.length - 1]?.close ?? ohlcBars[ohlcBars.length - 1]?.close ?? null);
  const atrStrength = useMemo(
    () =>
      (dailyBarsForMetrics.length >= 10
        ? computeAtrFromBars(dailyBarsForMetrics, { livePrice: riskEntry })
        : null) || computeAtrFromStock(stockInfo, liveQuote),
    [dailyBarsForMetrics, riskEntry, stockInfo, liveQuote]
  );
  const riskDayLow = l > 0 ? l : (dailyBarsForMetrics[dailyBarsForMetrics.length - 1]?.low ?? null);
  const riskPDL = useMemo(() => {
    if (!dailyBarsForMetrics.length) return null;
    const today = etClock().today;
    const last = dailyBarsForMetrics[dailyBarsForMetrics.length - 1];
    if (last?.date === today && dailyBarsForMetrics.length >= 2) {
      return dailyBarsForMetrics[dailyBarsForMetrics.length - 2]?.low ?? last.low ?? null;
    }
    return last?.low ?? null;
  }, [dailyBarsForMetrics]);
  const emaExt = useMemo(
    () => computeEmaAtrExtensions(dailyBarsForMetrics, riskEntry, dailyATR),
    [dailyBarsForMetrics, riskEntry, dailyATR]
  );
  const quickCalc = useMemo(() => {
    const adrVal = stockInfo.adr20 ?? stockInfo.adr_pct ?? null;
    const use30mPivot = tf === "30m" && pivot30?.ok && pivot30?.pivot?.stop > 0;
    const entryPx = use30mPivot && pivot30.pivot.state === "ARMED" && pivot30.pivot.entry > 0
      ? pivot30.pivot.entry
      : riskEntry;
    const effAtr = dailyATR > 0 ? dailyATR : (riskEntry > 0 && adrVal > 0 ? riskEntry * (adrVal / 100) : null);
    const stopByMode = {
      lod: riskDayLow,
      pdl: riskPDL,
      cap5: riskEntry > 0 ? riskEntry * (1 - PERSONAL_RISK_RULES.maxStopPct / 100) : null,
      atr05: riskEntry > 0 && effAtr > 0 ? riskEntry - effAtr * 0.5 : null,
      atr1: riskEntry > 0 && effAtr > 0 ? riskEntry - effAtr * 1.0 : null,
      atr2: riskEntry > 0 && effAtr > 0 ? riskEntry - effAtr * 2.0 : null,
    };
    const sizeForStop = (sp) => {
      const raw = computeRiskPosition({ entry: entryPx, stop: sp, riskUsd: quickRiskUsd, adrPct: adrVal });
      if (!raw) return { pos: null, cappedPosUsd: false };
      if (raw.positionUsd > PERSONAL_RISK_RULES.maxInitPosUsd && entryPx > 0) {
        const cappedShares = Math.floor(PERSONAL_RISK_RULES.maxInitPosUsd / entryPx);
        return {
          pos: {
            ...raw,
            shares: cappedShares,
            positionUsd: Math.round(cappedShares * entryPx),
            riskUsd: Math.round(cappedShares * raw.riskPerShare),
          },
          cappedPosUsd: true,
        };
      }
      return { pos: raw, cappedPosUsd: false };
    };
    const primaryMode = quickStopModes.includes(quickStopMode)
      ? quickStopMode
      : (quickStopModes[quickStopModes.length - 1] || quickStopMode || "lod");
    const stopPx = use30mPivot
      ? pivot30.pivot.stop
      : (tf === "30m" ? (riskDayLow ?? pivot30?.openingRange?.orl ?? null) : stopByMode[primaryMode]);
    const stopLabel = use30mPivot
      ? "30m Pivot"
      : (tf === "30m" ? "LoD" : ({ lod: "LoD", pdl: "Prev L", cap5: "-5% Cap", atr05: "0.5× ATR", atr1: "1× ATR", atr2: "2× ATR" }[primaryMode] || "LoD"));
    const { pos, cappedPosUsd } = sizeForStop(stopPx);
    const selectedStops = tf === "30m"
      ? []
      : quickStopModes
          .map((id) => {
            const def = QUICK_STOP_MAP[id];
            const px = stopByMode[id];
            if (!def || !(px > 0)) return null;
            const sized = sizeForStop(px);
            return { id, def, stopPx: px, pos: sized.pos, cappedPosUsd: sized.cappedPosUsd };
          })
          .filter(Boolean);
    return {
      use30mPivot,
      entryPx,
      stopPx,
      stopLabel,
      primaryMode,
      adrVal,
      pos,
      cappedPosUsd,
      selectedStops,
      stopAboveEntry: entryPx > 0 && stopPx > 0 && stopPx >= entryPx,
    };
  }, [tf, pivot30, riskEntry, riskDayLow, riskPDL, dailyATR, quickStopMode, quickStopModes, quickRiskUsd, stockInfo.adr20, stockInfo.adr_pct]);

  const riskScenarios = useMemo(() => {
    if (!riskEntry || !dailyATR) return null;
    const { accountSize, riskPct, maxAllocPct } = tradeSettings;
    return {
      tight: calcRiskSize(riskEntry - dailyATR * 0.5, riskEntry, accountSize, riskPct, maxAllocPct),
      base:  calcRiskSize(riskEntry - dailyATR * 1.0, riskEntry, accountSize, riskPct, maxAllocPct),
      cap5:  calcRiskSize(riskEntry * (1 - PERSONAL_RISK_RULES.maxStopPct / 100), riskEntry, accountSize, riskPct, maxAllocPct),
      lod:   riskDayLow ? calcRiskSize(riskDayLow, riskEntry, accountSize, riskPct, maxAllocPct) : null,
      pdl:   riskPDL    ? calcRiskSize(riskPDL,    riskEntry, accountSize, riskPct, maxAllocPct) : null,
    };
  }, [riskEntry, dailyATR, riskDayLow, riskPDL, tradeSettings]);

  // Prior earnings responses — loaded from /api/earnings for chart ER markers, EarningsBox & Earnings History tab
  const [erHist, setErHist] = useState(null);
  useEffect(() => {
    if (!ticker) return;
    const cached = _tickerEarningsCache.get(ticker, EARNINGS_CACHE_TTL_MS);
    if (cached) { setErHist(cached); return; }
    const ac = new AbortController();
    const tid = setTimeout(() => {
      authFetch(`/api/earnings?ticker=${encodeURIComponent(ticker)}`, { signal: ac.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (ac.signal.aborted || !d || !Array.isArray(d.history)) return;
          const entry = { ticker, history: d.history, next: d.next };
          _tickerEarningsCache.set(ticker, entry, EARNINGS_CACHE_TTL_MS);
          setErHist(entry);
        })
        .catch(() => {});
    }, TICKER_DEBOUNCE_MS);
    return () => { clearTimeout(tid); ac.abort(); };
  }, [ticker]);

  // Portfolio/Watchlist via shared cross-component hook (Aria's +WL / +PF)
  const [portfolio, setPortfolio] = useLocalStorageList("themepulse-portfolio");
  const [watchlist, setWatchlist] = useLocalStorageList("themepulse-watchlist");
  const [focus] = useLocalStorageList("themepulse-focus");
  const { alerts: customAlerts, addAlert, removeAlert } = useCustomAlerts();
  const [planCopied, setPlanCopied] = useState(false);
  const planCopyTimerRef = useRef(null);
  const [alertMenuOpen, setAlertMenuOpen] = useState(false);
  const [alertMenuPos, setAlertMenuPos] = useState(null);
  const alertMenuRef = useRef(null);
  useEffect(() => () => {
    if (planCopyTimerRef.current) clearTimeout(planCopyTimerRef.current);
  }, []);
  useEffect(() => {
    setAlertMenuOpen(false);
  }, [ticker]);
  useEffect(() => {
    if (!alertMenuOpen) return;
    const onDown = (e) => {
      if (alertMenuRef.current && !alertMenuRef.current.contains(e.target)) setAlertMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [alertMenuOpen]);

  const tickerAlerts = useMemo(
    () => (customAlerts || []).filter((a) => a.ticker === ticker),
    [customAlerts, ticker]
  );

  const orderPlanText = useMemo(() => {
    if (!quickCalc.pos) return "";
    return formatOrderPlan({
      ticker,
      entry: quickCalc.pos.entry,
      stop: quickCalc.pos.stop,
      riskPct: quickCalc.pos.riskPct,
      shares: quickCalc.pos.shares,
      riskUsd: quickCalc.pos.riskUsd,
      target2R: quickCalc.pos.target2R,
    });
  }, [ticker, quickCalc.pos]);

  const armPresetAlert = useCallback((kind) => {
    if (!ticker) return;
    if (kind === "pivot") {
      const px = (tf === "30m" && pivot30?.pivot?.entry > 0 ? pivot30.pivot.entry : null)
        ?? (stockInfo?.de_ready && stockInfo?.de_trigger > 0 ? stockInfo.de_trigger : null)
        ?? quickCalc.entryPx;
      if (!(px > 0)) return;
      const lvl = Math.round(px * 100) / 100;
      addAlert({
        id: `${ticker}:above:${lvl}`,
        ticker,
        type: "above",
        price: lvl,
        note: tf === "30m" && pivot30?.pivot?.entry > 0 ? "30m Pivot" : stockInfo?.de_ready && stockInfo?.de_trigger > 0 ? "DE Trigger" : "Entry Pivot",
      });
    } else if (kind === "stop") {
      const spx = quickCalc.stopPx;
      if (!(spx > 0)) return;
      const lvl = Math.round(spx * 100) / 100;
      addAlert({
        id: `${ticker}:below:${lvl}`,
        ticker,
        type: "below",
        price: lvl,
        note: `${quickCalc.stopLabel} Stop`,
      });
    } else if (kind === "orh") {
      const orhPx = pivot30?.openingRange?.orh ?? liveQuote?.orh ?? liveQuote?.dayHigh ?? null;
      const lvl = orhPx > 0 ? Math.round(orhPx * 100) / 100 : null;
      addAlert({
        id: `${ticker}:orh:${lvl ?? "live"}`,
        ticker,
        type: "orh",
        price: lvl,
        note: "ORH Break",
      });
    }
  }, [ticker, tf, pivot30, stockInfo, quickCalc, liveQuote, addAlert]);

  const handleQuickAlertClick = useCallback(() => {
    if (tickerAlerts.length > 0) {
      setAlertMenuOpen((prev) => {
        if (!prev && alertMenuRef.current) {
          const r = alertMenuRef.current.getBoundingClientRect();
          setAlertMenuPos({
            top: Math.min(window.innerHeight - 180, r.bottom + 6),
            right: Math.max(12, window.innerWidth - r.right),
          });
        }
        return !prev;
      });
      return;
    }
    if (tf === "30m" && pivot30?.pivot?.entry > 0 && pivot30.pivot.state === "ARMED") {
      armPresetAlert("pivot");
    } else if (tf === "30m" && pivot30?.openingRange?.orh > 0) {
      armPresetAlert("orh");
    } else if (stockInfo?.de_ready && stockInfo?.de_trigger > 0) {
      armPresetAlert("pivot");
    } else if (quickCalc.entryPx > 0) {
      armPresetAlert("pivot");
    } else if (quickCalc.stopPx > 0) {
      armPresetAlert("stop");
    } else {
      armPresetAlert("orh");
    }
  }, [tickerAlerts.length, tf, pivot30, stockInfo, quickCalc, armPresetAlert]);
  const inPF = portfolio.includes(ticker);
  const inWL = watchlist.includes(ticker);
  const inFC = focus.includes(ticker);
  // Pre-buy risk guardrails (earnings runway, 50d/20d extension, intraday fade + 2026 forensic rules)
  const preBuyGuardrails = useMemo(() => {
    const px = quickCalc.entryPx ?? liveQuote?.rthPrice ?? liveQuote?.price ?? stockInfo.close ?? null;
    const adrVal = quickCalc.adrVal ?? stockInfo.adr20 ?? stockInfo.adr_pct ?? null;
    const sma50Lvl = stockInfo.sma50_lvl;
    const sma50Pct = (px > 0 && sma50Lvl > 0)
      ? ((px / sma50Lvl - 1) * 100)
      : (typeof stockInfo.sma50_pct === "number" && Number.isFinite(stockInfo.sma50_pct) ? stockInfo.sma50_pct : null);
    const sma20Lvl = stockInfo.sma20_lvl;
    const sma20Pct = (px > 0 && sma20Lvl > 0)
      ? ((px / sma20Lvl - 1) * 100)
      : (typeof stockInfo.sma20_pct === "number" && Number.isFinite(stockInfo.sma20_pct) ? stockInfo.sma20_pct : null);
    const ext20Adr = (sma20Pct != null && adrVal > 0)
      ? (sma20Pct / Math.max(adrVal, 1.5))
      : (typeof stockInfo.dist_20dma_atrx === "number" && Number.isFinite(stockInfo.dist_20dma_atrx) ? stockInfo.dist_20dma_atrx : null);
    const liveOpen = liveQuote?.open > 0 ? liveQuote.open : null;
    const fromOpen = (px > 0 && liveOpen > 0) ? ((px / liveOpen - 1) * 100) : null;

    const flags = [];
    if (erDaysRaw != null && erDaysRaw >= 0 && erDaysRaw <= 10) {
      const severe = erDaysRaw <= 3;
      flags.push({
        id: "er",
        label: `⚠ ER ${erDaysRaw === 0 ? "TODAY" : `${erDaysRaw}d`}`,
        tone: severe ? "red" : "amber",
        tip: `Earnings in ${erDaysRaw === 0 ? "today" : `${erDaysRaw} calendar days`}${erTimingRaw ? ` (${erTimingRaw})` : ""} — binary gap risk`,
      });
    }
    if (sma50Pct != null && sma50Pct < 0) {
      flags.push({
        id: "below50",
        label: `⚠ <50d (${sma50Pct.toFixed(0)}%)`,
        tone: "red",
        tip: `Trading ${sma50Pct.toFixed(1)}% below 50-day SMA — wait for 50d reclaim`,
      });
    } else if (sma50Pct != null && sma50Pct >= 15) {
      flags.push({
        id: "ext50",
        label: `⚠ 50d +${Math.round(sma50Pct)}%`,
        tone: sma50Pct >= 25 ? "red" : "amber",
        tip: `Extended +${sma50Pct.toFixed(1)}% above 50-day SMA — wait for confirmation or pullback rather than chasing first poke`,
      });
    }
    if (ext20Adr != null && ext20Adr > 2.5) {
      flags.push({
        id: "ext20",
        label: `⚠ 20d ${ext20Adr.toFixed(1)}×`,
        tone: ext20Adr > 3.5 ? "red" : "amber",
        tip: `Stretched +${ext20Adr.toFixed(1)}× ADR above 20-day SMA (> 2.5× buy zone)`,
      });
    }
    if (fromOpen != null && fromOpen <= -0.5) {
      flags.push({
        id: "fade",
        label: `⚠ Opn ${fromOpen.toFixed(1)}%`,
        tone: "amber",
        tip: `Trading ${fromOpen.toFixed(1)}% below today's open — intraday fade, wait for open reclaim`,
      });
    }
    // Merge 2026 forensic personal rules (leveraged ETF ban, 10d cooldown, bleed/churn/2-strike, <$10B cap, <3.5% ADR, 5+ open, >$2K risk, >5% stop, Wed caution)
    const todayStr = etClock().today;
    const dow = todayStr ? new Date(`${todayStr}T12:00:00Z`).getUTCDay() : null;
    const lastLossDaysAgo = daysSinceLastLoss(tickerTrades, todayStr);
    const personal = evaluateQuickRiskGuardrails({
      ticker,
      sector: stockInfo.sector,
      industry: stockInfo.industry,
      riskUsd: quickRiskUsd,
      stopPct: quickCalc.pos?.riskPct ?? null,
      positionUsd: quickCalc.pos?.positionUsd ?? null,
      dow,
      marketCap: stockInfo.market_cap_raw ?? null,
      adrPct: adrVal,
      openPosCount: portfolio.length,
      inPortfolio: inPF,
      lastLossDaysAgo,
    });
    for (const pf of personal.flags) flags.push(pf);
    const cleanTip = [
      "Pre-buy & 2026 forensic guardrails clear",
      personal.strike?.tier === "strike" ? `🎯 ${personal.strike.headline}` : null,
      erDaysRaw != null && erDaysRaw > 10 ? `ER ${erDaysRaw}d` : null,
      sma50Pct != null ? `50d ${sma50Pct >= 0 ? "+" : ""}${sma50Pct.toFixed(1)}%` : null,
      ext20Adr != null ? `20d ${ext20Adr >= 0 ? "+" : ""}${ext20Adr.toFixed(1)}× ADR` : null,
      fromOpen != null ? `Opn ${fromOpen >= 0 ? "+" : ""}${fromOpen.toFixed(1)}%` : null,
    ].filter(Boolean).join(" · ");
    const checklist = evaluatePreTradeChecklist({
      ticker,
      sector: stockInfo.sector,
      industry: stockInfo.industry,
      riskUsd: quickRiskUsd,
      stopPct: quickCalc.pos?.riskPct ?? null,
      positionUsd: quickCalc.pos?.positionUsd ?? null,
      dow,
      marketCap: stockInfo.market_cap_raw ?? null,
      adrPct: adrVal,
      openPosCount: portfolio.length,
      inPortfolio: inPF,
      lastLossDaysAgo,
      preBuyFlags: flags,
    });
    return { flags, cleanTip, hasData: px != null, strike: personal.strike, checklist };
  }, [ticker, stockInfo.sector, stockInfo.industry, stockInfo.market_cap_raw, portfolio.length, inPF, tickerTrades, quickRiskUsd, quickCalc.entryPx, quickCalc.adrVal, quickCalc.pos, liveQuote, stockInfo.close, stockInfo.adr20, stockInfo.adr_pct, stockInfo.sma50_lvl, stockInfo.sma50_pct, stockInfo.sma20_lvl, stockInfo.sma20_pct, stockInfo.dist_20dma_atrx, erDaysRaw, erTimingRaw]);
  const handleCopyPlan = useCallback(() => {
    if (!orderPlanText) return;
    // Log copied pre-trade intent + checklist score locally for Clean vs Override audit
    try {
      const existing = readIntentLog();
      const cl = preBuyGuardrails?.checklist;
      const next = recordTradeIntent(existing, {
        date: etClock().today,
        ticker,
        entry: quickCalc.entryPx,
        stop: quickCalc.pos?.stop ?? quickCalc.stopPx,
        stopPct: quickCalc.pos?.riskPct ?? null,
        shares: quickCalc.pos?.shares ?? 0,
        positionUsd: quickCalc.pos?.positionUsd ?? 0,
        riskUsd: quickCalc.pos?.riskUsd ?? quickRiskUsd,
        stopLabel: quickCalc.stopLabel,
        checklist: cl,
        orderText: orderPlanText,
      });
      saveIntentLog(next);
      window.dispatchEvent(new CustomEvent("tp-intent-updated"));
    } catch { /* ignore storage errors */ }
    const flash = () => {
      setPlanCopied(true);
      if (planCopyTimerRef.current) clearTimeout(planCopyTimerRef.current);
      planCopyTimerRef.current = setTimeout(() => setPlanCopied(false), 1600);
    };
    const fallback = () => {
      try {
        const ta = document.createElement("textarea");
        ta.value = orderPlanText;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        flash();
      } catch { /* ignore */ }
    };
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(orderPlanText).then(flash).catch(fallback);
    } else {
      fallback();
    }
  }, [orderPlanText, preBuyGuardrails, ticker, quickCalc, quickRiskUsd]);
  const toggleWL = useCallback(() => {
    setWatchlist((prev) =>
      prev.includes(ticker) ? prev.filter((x) => x !== ticker) : [...prev, ticker]
    );
  }, [ticker, setWatchlist]);
  const togglePF = useCallback(() => {
    setPortfolio((prev) =>
      prev.includes(ticker) ? prev.filter((x) => x !== ticker) : [...prev, ticker]
    );
  }, [ticker, setPortfolio]);

  const submitTicker = () => {
    const t = tickerInput.trim().toUpperCase();
    if (t) {
      onTickerChange(t);
      setTickerInput("");
    }
  };

  // Quarterly & annual fundamentals grid (shown alongside company description + news)
  const earningsBox = useMemo(() => {
    const normPipelineQ = (arr) =>
      Array.isArray(arr)
        ? arr.map(q => ({
            ...q,
            revenue: q.revenue != null ? q.revenue / 1_000_000 : null,
            revenue_yoy: q.revenue_yoy ?? q.sales_yoy ?? null,
            ocf_ps: null,
            ocf_yoy: null,
          }))
        : [];
    const normPipelineA = (arr) =>
      Array.isArray(arr)
        ? arr.map(q => ({
            ...q,
            label: String(q.year),
            period: "FY",
            revenue: q.revenue != null ? q.revenue / 1_000_000 : null,
            revenue_yoy: q.revenue_yoy ?? q.sales_yoy ?? null,
            net_margin: q.net_margin ?? null,
            ocf_ps: null,
            ocf_yoy: null,
          }))
        : [];
    // Same source of truth as the Earnings History table + chart markers:
    // street-basis actuals from /api/earnings, oldest→newest.
    const erQ = erHist?.ticker === ticker && erHist.history.length
      ? [...erHist.history].reverse().map((q) => ({
          label: q.fiscal_label || (q.date || "").slice(2, 7),
          period: q.fiscal_label ? q.fiscal_label.split("-")[0] : "",
          eps: q.eps_actual,
          eps_yoy: q.eps_yoy_pct,
          revenue: q.revenue_actual != null ? q.revenue_actual / 1e6 : null,
          revenue_yoy: q.revenue_yoy_pct,
          net_margin: q.net_margin_pct,
          gross_margin: q.gross_margin_pct,
        }))
      : null;
    const effectiveQuarters = erQ || (quarters.length > 0 ? quarters : normPipelineQ(stockInfo?.quarters));
    const effectiveAnnuals  = annuals.length  > 0 ? annuals  : normPipelineA(stockInfo?.annual);
    const orderQ = (arr) => {
      const a = [...arr];
      if (a.length > 1 && a.every((q) => q.report_date)) a.sort((x, y) => String(x.report_date).localeCompare(String(y.report_date)));
      return a;
    };
    const qAll = erQ || orderQ(effectiveQuarters);
    const qCols = qAll.slice(-6).map((q) => ({
      _label: q.label || q.period || "",
      eps: q.eps ?? null, eps_yoy: q.eps_yoy ?? null,
      revenue: q.revenue ?? null, revenue_yoy: q.revenue_yoy ?? q.sales_yoy ?? null,
      net_margin: q.net_margin ?? null,
    }));
    const aCols = [...effectiveAnnuals]
      .sort((x, y) => (Number(x.year ?? x.label) || 0) - (Number(y.year ?? y.label) || 0))
      .slice(-6)
      .map((a) => ({
        _label: String(a.year ?? a.label ?? ""),
        eps: a.eps ?? null, eps_yoy: a.eps_yoy ?? null,
        revenue: a.revenue ?? null, revenue_yoy: a.revenue_yoy ?? a.sales_yoy ?? null,
        net_margin: a.net_margin ?? null,
      }));
    let est = null;
    const eEps = stockInfo?.eps_estimated, eRev = stockInfo?.revenue_estimated;
    if (eEps != null || eRev != null) {
      const yAgo = qAll.length >= 4 ? qAll[qAll.length - 4] : null;
      const revM = eRev != null ? eRev / 1e6 : null;
      const yoy = (now, then) => (now != null && then != null && then !== 0 ? ((now - then) / Math.abs(then)) * 100 : null);
      est = {
        _est: true,
        _label: `Est ${String(stockInfo?.earnings_display || "").replace(/^~/, "").split("/").slice(0, 2).join("/")}`.trim(),
        eps: eEps ?? null, eps_yoy: yoy(eEps, yAgo?.eps),
        revenue: revM, revenue_yoy: yoy(revM, yAgo?.revenue),
        net_margin: null,
      };
    }
    if (!qCols.length && !aCols.length) return null;
    return {
      qCols,
      aCols,
      est,
      source: `Quarterly: ${erQ ? "street actuals (adjusted)" : quarters.length > 0 ? "Finviz actuals" : "pipeline data"} · Annual: reported · orange = consensus estimate`,
    };
  }, [erHist, ticker, quarters, annuals, stockInfo]);

  return (
    <div
      style={{
        background: ARIA.bgCard,
        border: `1px solid ${ARIA.border}`,
        borderRadius: 14,
        marginBottom: 8,
        overflow: "hidden",
        flex: 1,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        boxShadow: ARIA.shadow,
      }}
    >
      {/* 1-line 30m Pivot Action Bar (30m mode only) */}
      {tf === "30m" && pivot30?.ok && (() => {
        const pv = pivot30.pivot;
        const orng = pivot30.openingRange;
        const fp = pivot30.floorPivots;
        const fmtPx = (v) => (v == null ? "—" : v >= 1000 ? v.toFixed(0) : v.toFixed(2));
        const toneColor = (tone) => ({
          green: ARIA.green || "#22c55e",
          amber: "#f59e0b",
          cyan: ARIA.cyan || "#22d3ee",
          red: ARIA.red || "#f87171",
          muted: ARIA.textMuted,
        }[tone] || ARIA.textMuted);
        const stColor = toneColor(pv?.tone);
        const orColor = orng?.status === "ORH_BO"
          ? (ARIA.green || "#22c55e")
          : orng?.status === "ORL_BD"
            ? (ARIA.red || "#f87171")
            : (orng?.status === "FAILED_HIGH" || orng?.status === "FAILED_LOW")
              ? "#f59e0b"
              : (ARIA.cyan || "#22d3ee");
        const orTip = orng
          ? `Opening Range (${orng.sessionDate}): ORH $${fmtPx(orng.orh)} · ORL $${fmtPx(orng.orl)}${orng.rangePct != null ? ` (${orng.rangePct.toFixed(1)}% range)` : ""}`
          : "";
        const cprTip = fp
          ? `Floor Pivots (${fp.bias ? fp.bias.replace(/_/g, " ") : "neutral"}): P $${fmtPx(fp.p)} · BC $${fmtPx(fp.bc)}–TC $${fmtPx(fp.tc)} · R1 $${fmtPx(fp.r1)} · S1 $${fmtPx(fp.s1)}${fp.cprWidthPct != null ? ` · width ${fp.cprWidthPct.toFixed(2)}%` : ""}`
          : "Floor Pivots / CPR (requires prior session)";
        return (
          <div style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
            padding: "5px 12px",
            borderBottom: `1px solid ${ARIA.border}`,
            background: ARIA.bgCard,
            flexShrink: 0,
            fontSize: 11,
          }}>
            <span
              title={pivot30.summary}
              style={{
                fontFamily: MONO,
                fontSize: 10.5,
                fontWeight: 800,
                padding: "1px 7px",
                borderRadius: 4,
                color: stColor,
                background: `${stColor}1f`,
                border: `1px solid ${stColor}88`,
                letterSpacing: 0.3,
                whiteSpace: "nowrap",
              }}
            >
              {pv?.label || "NO SETUP"}
            </span>
            {pv?.entry != null && (
              <span style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 10,
                flexWrap: "wrap",
                fontFamily: MONO,
                fontSize: 11,
                fontVariantNumeric: "tabular-nums",
              }}>
                <span style={{ color: ARIA.textDim }}>
                  <span style={{ color: ARIA.textMuted }}>Entry </span>
                  <strong style={{ color: ARIA.text }}>${fmtPx(pv.entry)}</strong>
                </span>
                {pv.stop != null && (
                  <span style={{ color: ARIA.textDim }}>
                    <span style={{ color: ARIA.textMuted }}>Stop </span>
                    <strong style={{ color: ARIA.red || "#f87171" }}>${fmtPx(pv.stop)}</strong>
                    {pv.riskPct != null && (
                      <span style={{ color: ARIA.textMuted }}> (-{Math.abs(pv.riskPct).toFixed(1)}%)</span>
                    )}
                  </span>
                )}
                {pv.target2R != null && (
                  <span style={{ color: ARIA.textDim }}>
                    <span style={{ color: ARIA.textMuted }}>+2R </span>
                    <strong style={{ color: ARIA.green || "#22c55e" }}>${fmtPx(pv.target2R)}</strong>
                  </span>
                )}
                {pv.state === "TRIGGERED" && pv.rMultipleNow != null && (
                  <span
                    title="Current live R-multiple from pivot entry"
                    style={{
                      fontSize: 10,
                      fontWeight: 800,
                      padding: "0 5px",
                      borderRadius: 3,
                      color: pv.rMultipleNow >= 0 ? (ARIA.green || "#22c55e") : (ARIA.red || "#f87171"),
                      background: pv.rMultipleNow >= 0 ? "rgba(34,197,94,0.14)" : "rgba(248,113,113,0.14)",
                      border: `1px solid ${pv.rMultipleNow >= 0 ? "rgba(34,197,94,0.5)" : "rgba(248,113,113,0.5)"}`,
                    }}
                  >
                    {pv.rMultipleNow >= 0 ? "+" : ""}{pv.rMultipleNow.toFixed(1)}R
                  </span>
                )}
              </span>
            )}
            <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              {orng && (
                <span
                  title={orTip}
                  style={{
                    fontFamily: MONO,
                    fontSize: 10,
                    fontWeight: 700,
                    padding: "1px 6px",
                    borderRadius: 4,
                    color: orColor,
                    background: `${orColor}1a`,
                    border: `1px solid ${orColor}70`,
                    whiteSpace: "nowrap",
                  }}
                >
                  {orng.label}
                </span>
              )}
              <button
                type="button"
                onClick={() => setShowCpr((v) => !v)}
                disabled={!fp}
                title={cprTip}
                style={{
                  fontFamily: MONO,
                  fontSize: 10,
                  fontWeight: 700,
                  padding: "1px 7px",
                  borderRadius: 4,
                  cursor: fp ? "pointer" : "default",
                  opacity: fp ? 1 : 0.45,
                  background: showCpr && fp ? "rgba(167,139,250,0.22)" : "transparent",
                  border: `1px solid ${showCpr && fp ? "#a78bfa" : (ARIA.borderLight || ARIA.border)}`,
                  color: showCpr && fp ? "#a78bfa" : ARIA.textDim,
                  whiteSpace: "nowrap",
                }}
              >
                {showCpr && fp ? "CPR ON" : "CPR"}
              </button>
            </div>
          </div>
        );
      })()}

      {/* 1-line Power Flag Banner (when stock qualifies as Next-BB Power Flag) */}
      {powerFlagInfo?.qualifies && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
            padding: "5px 12px",
            borderBottom: `1px solid ${ARIA.border}`,
            background: powerFlagInfo.status === "BREAKING_OUT"
              ? "rgba(34,197,94,0.10)"
              : "rgba(249,115,22,0.09)",
            fontFamily: MONO,
            fontSize: 10.5,
            flexShrink: 0,
          }}
        >
          <span
            title={powerFlagInfo.tip}
            style={{
              padding: "1px 6px",
              borderRadius: 4,
              fontWeight: 800,
              background: powerFlagInfo.status === "BREAKING_OUT" ? "rgba(34,197,94,0.22)" : "rgba(249,115,22,0.22)",
              border: `1px solid ${powerFlagInfo.status === "BREAKING_OUT" ? "#22c55e" : "#f97316"}`,
              color: powerFlagInfo.status === "BREAKING_OUT" ? (ARIA.green || "#22c55e") : "#fb923c",
              whiteSpace: "nowrap",
            }}
          >
            {powerFlagInfo.statusLabel} POWER FLAG
          </span>
          {powerFlagInfo.isElite && (
            <span
              title="Passes 3-factor Elite Winner Edge (RS ≥ 95 · Theme Cluster ≥ 2 · ≥ +15% vs 50d SMA) — 80% WR / +9.5% avg peak"
              style={{
                padding: "1px 6px",
                borderRadius: 4,
                fontWeight: 800,
                background: "rgba(251,191,36,0.18)",
                border: "1px solid rgba(251,191,36,0.55)",
                color: "#fbbf24",
                whiteSpace: "nowrap",
              }}
            >
              ★ ELITE {powerFlagInfo.winnerEdge}/4
            </span>
          )}
          {powerFlagInfo.isMidCap && (
            <span
              title="$5B–$10B mid-cap Power Flag — enforce ½ Size Max"
              style={{
                padding: "1px 5px",
                borderRadius: 4,
                fontWeight: 700,
                background: "rgba(245,158,11,0.15)",
                border: "1px solid rgba(245,158,11,0.45)",
                color: "#f59e0b",
                whiteSpace: "nowrap",
              }}
            >
              ⚠️ ½ Size
            </span>
          )}
          {powerFlagInfo.pivotPx != null && (
            <span style={{ color: ARIA.textDim, whiteSpace: "nowrap" }}>
              Pivot <strong style={{ color: "#fb923c" }}>${powerFlagInfo.pivotPx.toFixed(2)}</strong>
              {powerFlagInfo.gapToPivotPct != null && (
                <span style={{ color: ARIA.textMuted }}>
                  {" "}({powerFlagInfo.gapToPivotPct >= 0 ? "+" : ""}{powerFlagInfo.gapToPivotPct.toFixed(1)}%)
                </span>
              )}
            </span>
          )}
          <span style={{ color: ARIA.textMuted, whiteSpace: "nowrap" }}>
            DNA <strong style={{ color: ARIA.text }}>{powerFlagInfo.dnaScore}</strong> · RS <strong style={{ color: ARIA.text }}>{powerFlagInfo.rs}</strong>
            {powerFlagInfo.peers >= 2 ? ` · ${powerFlagInfo.theme} ×${powerFlagInfo.peers}` : ""}
          </span>
          {(powerFlagInfo.flagTags || []).map((tg) => (
            <span
              key={tg}
              style={{
                padding: "0.5px 5px",
                borderRadius: 3,
                fontSize: 9.5,
                fontWeight: 700,
                background: tg === "EP-FLAG"
                  ? "rgba(168,85,247,0.18)"
                  : tg === "VDU-FLAG"
                    ? "rgba(34,211,238,0.18)"
                    : "rgba(148,163,184,0.14)",
                border: `1px solid ${tg === "EP-FLAG" ? "rgba(192,132,252,0.5)" : tg === "VDU-FLAG" ? "rgba(34,211,238,0.5)" : ARIA.border}`,
                color: tg === "EP-FLAG" ? "#c084fc" : tg === "VDU-FLAG" ? "#22d3ee" : ARIA.textDim,
                whiteSpace: "nowrap",
              }}
            >
              {tg}
            </span>
          ))}
          {strangleEligibility.eligible ? (
            <button
              type="button"
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent("tp-open-strangle", {
                    detail: {
                      ticker,
                      expDate: stranglePreview?.expDate || null,
                      budgetUsd: putBudgetK * 1000,
                      shares: stranglePreview?.shares ?? null,
                      putQty: stranglePreview?.putQty ?? null,
                      callQty: stranglePreview?.callQty ?? null,
                      shortPutStrike: stranglePreview?.putContract?.strike ?? null,
                      longPutStrike: stranglePreview?.putWing?.strike ?? null,
                      shortCallStrike: stranglePreview?.callContract?.strike ?? null,
                      putWingOn: true,
                    },
                  })
                )
              }
              title={`Eligible for 2027 Put-Protected Covered Strangle (A+ Strike Zone · $10B+ · RS ≥ 90 · ADR ≥ 3.5% · ER-Safe · <= $100K cap) — load ${ticker} in Strangle workbench`}
              style={{
                marginLeft: "auto",
                padding: "2px 8px",
                borderRadius: 5,
                fontSize: 10,
                fontWeight: 800,
                cursor: "pointer",
                background: "rgba(56,189,248,0.16)",
                border: "1px solid rgba(56,189,248,0.5)",
                color: "#38bdf8",
                whiteSpace: "nowrap",
              }}
            >
              Load in Strangle →
            </button>
          ) : (
            <span
              title={`Not eligible for Put-Protected Strangle:\n• ${strangleEligibility.reasons.join("\n• ")}`}
              style={{
                marginLeft: "auto",
                padding: "1px 6px",
                borderRadius: 4,
                fontSize: 9.5,
                fontWeight: 700,
                color: ARIA.textMuted,
                border: `1px solid ${ARIA.border}`,
                whiteSpace: "nowrap",
              }}
            >
              Shares Only · {strangleEligibility.shortReason}
            </span>
          )}
        </div>
      )}

      {/* SVG 30m/D/W Chart */}
      <div style={{ height: (tf === "30m" && pivot30?.ok ? 490 : 515) + (showDmi ? 54 : 0), overflow: "hidden", flexShrink: 0 }}>
        <ErrorBoundary>
          <DailyChartSVG
            ohlc={ohlcBars}
            stock={stockInfo}
            quarters={erHist?.ticker === ticker && erHist.history.length
              ? erHist.history.map((q) => ({ report_date: q.date, label: q.fiscal_label || "", eps_yoy: q.eps_yoy_pct, sales_yoy: q.revenue_yoy_pct }))
              : quarters}
            height={height}
            owned={inPF || inFC || inWL}
            rsRating={rsRating}
            rsRatingColor={rsRatingColor}
            isIntraday={tf === "30m"}
            defaultDailyBars={tf === "D" ? dailyLookbackPreset.bars : 115}
            logScale={tf !== "30m" && logScale}
            onToggleLog={tf !== "30m" ? toggleLogScale : null}
            pivot30={tf === "30m" ? pivot30 : null}
            showCpr={tf === "30m" && showCpr}
            showDmi={showDmi}
            tradeMarkers={tf !== "30m" && showTradeMarkers && tickerTrades.length ? tickerTrades : null}
            stopLines={tf === "30m" ? [] : [
              ...(powerFlagInfo?.qualifies && powerFlagInfo.pivotPx > 0 ? [{
                price: powerFlagInfo.pivotPx,
                color: powerFlagInfo.status === "BREAKING_OUT" ? "#22c55e" : "#f97316",
                label: powerFlagInfo.status === "BREAKING_OUT" ? "🚩BO" : "🚩PIV",
                dashed: true,
              }] : []),
              ...(showTrade && riskScenarios ? [
                { price: riskScenarios.tight?.stopPrice, color: "#ef4444", label: "0.5x", dashed: true },
                { price: riskScenarios.base?.stopPrice,  color: "#f97316", label: "1x",   dashed: true },
                { price: riskScenarios.cap5?.stopPrice,  color: "#f59e0b", label: "-5%",  dashed: true },
                { price: riskDayLow,                     color: "#9ca3af", label: "LOD",  dashed: false },
                { price: riskPDL,                        color: "#fb923c", label: "PDL",  dashed: true },
              ] : plotQuickStop && tf !== "30m" && quickCalc.selectedStops.length > 0 ? (
                quickCalc.selectedStops.map((st) => ({
                  price: st.stopPx,
                  color: st.def.color,
                  label: st.def.chartLabel,
                  dotted: true,
                }))
              ) : plotQuickStop && quickCalc.stopPx > 0 ? [
                {
                  price: quickCalc.stopPx,
                  color: "#f87171",
                  label: quickCalc.stopLabel,
                  dotted: true,
                },
              ] : []),
            ].filter(sl => sl.price > 0)}
          />
        </ErrorBoundary>
      </div>

      {/* Compact 1-Line Risk / Shares Calculator — first row directly below the chart */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "4px 12px",
          borderTop: `1px solid ${ARIA.border}`,
          borderBottom: `1px solid ${ARIA.border}`,
          background: ARIA.bgCard,
          flexShrink: 0,
          overflowX: "auto",
          whiteSpace: "nowrap",
          fontFamily: MONO,
          fontSize: 10.5,
          fontVariantNumeric: "tabular-nums",
        }}
      >
        <label style={{ display: "inline-flex", alignItems: "center", gap: 4, color: ARIA.textMuted, flexShrink: 0 }}>
          <span style={{ fontWeight: 700, fontSize: 10 }}>RISK $</span>
          <input
            type="number"
            min="10"
            step="50"
            value={quickRiskUsd}
            onChange={(e) => {
              const v = Number(e.target.value);
              setQuickRiskUsd(Number.isFinite(v) && v >= 0 ? v : 0);
            }}
            aria-label="Dollar risk per trade"
            style={{
              width: 58,
              background: ARIA.bg,
              border: `1px solid ${quickRiskUsd > PERSONAL_RISK_RULES.maxRiskUsd ? (ARIA.red || "#f87171") : ARIA.border}`,
              borderRadius: 4,
              color: quickRiskUsd > PERSONAL_RISK_RULES.maxRiskUsd ? (ARIA.red || "#f87171") : ARIA.text,
              fontFamily: MONO,
              fontSize: 10.5,
              fontWeight: 700,
              padding: "1px 5px",
              outline: "none",
            }}
          />
        </label>
        {tf === "30m" ? (
          <span
            title={quickCalc.use30mPivot ? "Auto-using 30m Pivot last-red-bar Low as stop" : "No active 30m pivot — falling back to today's Low (LoD)"}
            style={{
              fontSize: 10,
              fontWeight: 700,
              padding: "1px 6px",
              borderRadius: 4,
              background: "rgba(16,185,129,0.16)",
              border: "1px solid rgba(16,185,129,0.55)",
              color: "#10b981",
              flexShrink: 0,
            }}
          >
            {quickCalc.stopLabel}
          </span>
        ) : (
          <div style={{ display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
            {QUICK_STOP_DEFS.map((def) => {
              const selected = quickStopModes.includes(def.id);
              const isPrimary = selected && quickCalc.primaryMode === def.id;
              const plotted = selected && plotQuickStop;
              return (
                <button
                  key={def.id}
                  type="button"
                  onClick={() => toggleQuickStopMode(def.id)}
                  title={def.tip}
                  style={{
                    background: plotted ? `${def.color}24` : selected ? `${def.color}16` : "transparent",
                    border: `1px ${plotted ? (isPrimary ? "solid" : "dotted") : "solid"} ${selected ? def.color : ARIA.border}`,
                    color: selected ? def.color : ARIA.textMuted,
                    borderRadius: 4,
                    padding: "1px 5px",
                    fontSize: 10,
                    fontFamily: MONO,
                    fontWeight: selected ? 800 : 600,
                    cursor: "pointer",
                  }}
                >
                  {def.label}
                </button>
              );
            })}
          </div>
        )}
        <span style={{ color: ARIA.border }}>|</span>
        {quickCalc.pos ? (
          <div style={{ display: "inline-flex", alignItems: "center", gap: 9, flexShrink: 0 }}>
            <span title={`Floor($${quickCalc.pos.riskUsd} ÷ $${quickCalc.pos.riskPerShare.toFixed(2)} risk/sh)`}>
              <strong style={{ color: ARIA.cyan || "#22d3ee", fontSize: 11.5 }}>{quickCalc.pos.shares.toLocaleString()} sh</strong>
            </span>
            <span style={{ color: ARIA.textDim }}>
              <span style={{ color: ARIA.textMuted }}>Pos </span>
              <strong style={{ color: quickCalc.cappedPosUsd ? (ARIA.yellow || "#fbbf24") : ARIA.text }}>
                ${quickCalc.pos.positionUsd.toLocaleString()}
              </strong>
              {quickCalc.cappedPosUsd && (
                <span title="Capped at $100K max initial position (2026 rule: scale past $100K only with open profit)" style={{ color: ARIA.yellow || "#fbbf24", fontSize: 9.5, fontWeight: 700 }}> (cap)</span>
              )}
            </span>
            <span style={{ color: ARIA.textDim }}>
              <span style={{ color: ARIA.textMuted }}>Stop </span>
              <strong style={{ color: ARIA.red || "#f87171" }}>${quickCalc.pos.stop.toFixed(2)}</strong>
              <span
                style={{
                  color: quickCalc.pos.riskPct > PERSONAL_RISK_RULES.maxStopPct ? (ARIA.red || "#f87171") : ARIA.textMuted,
                  fontWeight: quickCalc.pos.riskPct > PERSONAL_RISK_RULES.maxStopPct ? 800 : 400,
                }}
              >
                {" "}(-{quickCalc.pos.riskPct.toFixed(1)}%)
              </span>
            </span>
            <span style={{ color: ARIA.textDim }}>
              <span style={{ color: ARIA.textMuted }}>+2R </span>
              <strong style={{ color: ARIA.green || "#22c55e" }}>${quickCalc.pos.target2R.toFixed(2)}</strong>
            </span>
            {quickCalc.pos.exceedsAdr && (
              <span
                title={`Stop distance (${quickCalc.pos.riskPct.toFixed(1)}%) exceeds 1× ADR (${quickCalc.adrVal?.toFixed(1)}%) — ${quickCalc.pos.adrMult.toFixed(2)}× ADR`}
                style={{
                  fontSize: 10,
                  fontWeight: 800,
                  padding: "0 5px",
                  borderRadius: 4,
                  background: "rgba(245,158,11,0.18)",
                  border: "1px solid rgba(245,158,11,0.6)",
                  color: "#f59e0b",
                }}
              >
                ⚠ {quickCalc.pos.adrMult.toFixed(1)}× ADR
              </span>
            )}
          </div>
        ) : (
          <span style={{ color: ARIA.textMuted }}>
            {quickCalc.stopAboveEntry
              ? `Price ($${quickCalc.entryPx?.toFixed(2)}) ≤ ${quickCalc.stopLabel} ($${quickCalc.stopPx?.toFixed(2)})`
              : "Waiting for live price & stop…"}
          </span>
        )}
        {preBuyGuardrails.hasData && (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <span style={{ color: ARIA.border }}>|</span>
            {preBuyGuardrails.flags.length === 0 ? (
              <span
                title={preBuyGuardrails.cleanTip}
                style={{
                  fontSize: 9.5,
                  fontWeight: 800,
                  padding: "0.5px 5px",
                  borderRadius: 4,
                  background: `${ARIA.green}1a`,
                  border: `1px solid ${ARIA.green}55`,
                  color: ARIA.green,
                }}
              >
                ✓ Clean
              </span>
            ) : (
              preBuyGuardrails.flags.map((f) => {
                const c = f.tone === "red" ? (ARIA.red || "#f87171") : "#f59e0b";
                if (f.id === "stopCap" && tf !== "30m") {
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setQuickStopModes((prev) => (prev.includes("cap5") ? prev : [...prev, "cap5"]));
                        setQuickStopMode("cap5");
                        setPlotQuickStop(true);
                      }}
                      title={`${f.tip} — click to add & focus -5.0% ceiling stop`}
                      style={{
                        fontSize: 9.5,
                        fontWeight: 800,
                        padding: "0.5px 5px",
                        borderRadius: 4,
                        background: `${c}1f`,
                        border: `1px solid ${c}88`,
                        color: c,
                        fontFamily: MONO,
                        cursor: "pointer",
                      }}
                    >
                      {f.label} → -5%
                    </button>
                  );
                }
                return (
                  <span
                    key={f.id}
                    title={f.tip}
                    style={{
                      fontSize: 9.5,
                      fontWeight: 800,
                      padding: "0.5px 5px",
                      borderRadius: 4,
                      background: `${c}1f`,
                      border: `1px solid ${c}66`,
                      color: c,
                    }}
                  >
                    {f.label}
                  </span>
                );
              })
            )}
          </span>
        )}
        <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0, position: "relative" }}>
          {(() => {
            const cl = preBuyGuardrails?.checklist;
            const clColor = !cl
              ? (ARIA.borderLight || ARIA.border)
              : cl.tone === "green"
                ? ARIA.green
                : cl.tone === "red"
                  ? (ARIA.red || "#f87171")
                  : (ARIA.yellow || "#f59e0b");
            const clTipLines = cl?.checks
              ? cl.checks.map((c) => `${c.ok ? "✓" : "✕"} ${c.label}: ${c.detail}`).join("\n")
              : "";
            return (
              <button
                type="button"
                onClick={handleCopyPlan}
                disabled={!orderPlanText}
                title={orderPlanText
                  ? `Copy order ticket & log pre-trade intent:\n${orderPlanText}${clTipLines ? `\n\n${clTipLines}` : ""}`
                  : "Waiting for valid entry & stop to format order ticket"}
                style={{
                  background: planCopied ? `${ARIA.green}22` : cl ? `${clColor}16` : "transparent",
                  border: `1px solid ${planCopied ? ARIA.green : clColor}`,
                  color: planCopied ? ARIA.green : cl ? clColor : ARIA.textDim,
                  borderRadius: 4,
                  padding: "1px 6px",
                  fontSize: 10,
                  fontFamily: MONO,
                  fontWeight: 700,
                  cursor: orderPlanText ? "pointer" : "default",
                  opacity: orderPlanText ? 1 : 0.45,
                  whiteSpace: "nowrap",
                }}
              >
                {planCopied ? "✓ Logged & Copied" : cl ? cl.badgeLabel : "Copy Plan"}
              </button>
            );
          })()}
          <span ref={alertMenuRef} style={{ position: "relative", display: "inline-flex" }}>
            <button
              type="button"
              onClick={handleQuickAlertClick}
              title={tickerAlerts.length
                ? `${tickerAlerts.length} custom alert${tickerAlerts.length > 1 ? "s" : ""} armed for ${ticker} — click to manage or add Pivot / Stop / ORH`
                : `1-click arm custom alert for ${ticker} (Pivot / Stop / ORH)`}
              style={{
                background: tickerAlerts.length ? `${ARIA.yellow || "#fbbf24"}22` : "transparent",
                border: `1px solid ${tickerAlerts.length ? (ARIA.yellow || "#fbbf24") : (ARIA.borderLight || ARIA.border)}`,
                color: tickerAlerts.length ? (ARIA.yellow || "#fbbf24") : ARIA.textDim,
                borderRadius: 4,
                padding: "1px 6px",
                fontSize: 10,
                fontFamily: MONO,
                fontWeight: 700,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {tickerAlerts.length ? `🔔 ${tickerAlerts.length}` : "🔔 Alert"}
            </button>
            {alertMenuOpen && (
              <div
                style={{
                  position: "fixed",
                  top: alertMenuPos?.top ?? 120,
                  right: alertMenuPos?.right ?? 24,
                  zIndex: 180,
                  minWidth: 230,
                  background: ARIA.bgCard,
                  border: `1px solid ${ARIA.borderLight || ARIA.border}`,
                  borderRadius: 8,
                  padding: 8,
                  boxShadow: ARIA.shadow,
                  fontFamily: MONO,
                  fontSize: 10,
                  color: ARIA.text,
                  whiteSpace: "normal",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                  <span style={{ fontWeight: 800, color: ARIA.text }}>{ticker} Alerts</span>
                  <button
                    type="button"
                    onClick={() => setAlertMenuOpen(false)}
                    style={{ background: "transparent", border: "none", color: ARIA.textMuted, cursor: "pointer", fontSize: 11, padding: "0 2px" }}
                  >
                    ✕
                  </button>
                </div>
                {tickerAlerts.map((a) => (
                  <div
                    key={a.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 6,
                      padding: "3px 4px",
                      borderRadius: 4,
                      background: ARIA.bgRow,
                      marginBottom: 4,
                    }}
                  >
                    <span style={{ color: a.type === "below" ? ARIA.red : a.type === "orh" ? ARIA.green : ARIA.cyan, fontWeight: 700 }}>
                      {a.type === "above" ? "PIVOT" : a.type === "below" ? "STOP" : "ORH"}
                    </span>
                    <span style={{ color: ARIA.text }}>
                      {a.price != null ? `$${a.price.toFixed(2)}` : "Live ORH"}
                    </span>
                    {a.note && <span style={{ color: ARIA.textMuted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 85 }}>{a.note}</span>}
                    <button
                      type="button"
                      onClick={() => removeAlert(a.id)}
                      title="Remove alert"
                      style={{ background: "transparent", border: "none", color: ARIA.textMuted, cursor: "pointer", fontSize: 10, marginLeft: "auto" }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
                <div style={{ display: "flex", gap: 4, marginTop: 6, paddingTop: 6, borderTop: `1px solid ${ARIA.border}` }}>
                  <button
                    type="button"
                    onClick={() => armPresetAlert("pivot")}
                    disabled={!(quickCalc.entryPx > 0)}
                    style={{ flex: 1, background: "transparent", border: `1px solid ${ARIA.cyan}88`, color: ARIA.cyan, borderRadius: 4, padding: "2px 4px", fontSize: 9.5, fontFamily: MONO, fontWeight: 700, cursor: quickCalc.entryPx > 0 ? "pointer" : "default", opacity: quickCalc.entryPx > 0 ? 1 : 0.45 }}
                  >
                    +Pivot
                  </button>
                  <button
                    type="button"
                    onClick={() => armPresetAlert("stop")}
                    disabled={!(quickCalc.stopPx > 0)}
                    style={{ flex: 1, background: "transparent", border: `1px solid ${ARIA.red}88`, color: ARIA.red, borderRadius: 4, padding: "2px 4px", fontSize: 9.5, fontFamily: MONO, fontWeight: 700, cursor: quickCalc.stopPx > 0 ? "pointer" : "default", opacity: quickCalc.stopPx > 0 ? 1 : 0.45 }}
                  >
                    +Stop
                  </button>
                  <button
                    type="button"
                    onClick={() => armPresetAlert("orh")}
                    style={{ flex: 1, background: "transparent", border: `1px solid ${ARIA.green}88`, color: ARIA.green, borderRadius: 4, padding: "2px 4px", fontSize: 9.5, fontFamily: MONO, fontWeight: 700, cursor: "pointer" }}
                  >
                    +ORH
                  </button>
                </div>
              </div>
            )}
          </span>
        </div>
      </div>

      {/* Multi-stop comparison strip (shown whenever 2+ stops are selected simultaneously) */}
      {tf !== "30m" && quickCalc.selectedStops.length > 1 && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "3px 12px",
            borderBottom: `1px solid ${ARIA.border}`,
            background: ARIA.bg,
            flexShrink: 0,
            overflowX: "auto",
            whiteSpace: "nowrap",
            fontFamily: MONO,
            fontSize: 10,
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {quickCalc.selectedStops.map((st) => {
            const isPrimary = quickCalc.primaryMode === st.id;
            const over5 = st.pos && st.pos.riskPct > PERSONAL_RISK_RULES.maxStopPct;
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => { setQuickStopMode(st.id); setPlotQuickStop(true); }}
                title={`Click to use ${st.def.label} as primary order ticket for Copy Plan`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "1px 7px",
                  borderRadius: 4,
                  background: isPrimary ? `${st.def.color}20` : "transparent",
                  border: `1px solid ${isPrimary ? st.def.color : ARIA.border}`,
                  color: ARIA.textDim,
                  fontFamily: MONO,
                  fontSize: 10,
                  cursor: "pointer",
                }}
              >
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: st.def.color, flexShrink: 0 }} />
                <strong style={{ color: st.def.color }}>{st.def.label}</strong>
                {st.pos ? (
                  <>
                    <span>{st.pos.shares.toLocaleString()} sh</span>
                    <span style={{ color: ARIA.textMuted }}>${Math.round(st.pos.positionUsd / 1000)}k{st.cappedPosUsd ? "*" : ""}</span>
                    <span style={{ color: over5 ? (ARIA.red || "#f87171") : ARIA.text }}>
                      ${st.pos.stop.toFixed(2)} (-{st.pos.riskPct.toFixed(1)}%)
                    </span>
                  </>
                ) : (
                  <span style={{ color: ARIA.textMuted }}>${st.stopPx.toFixed(2)}</span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Risk Management Dashboard (expanded when TRADE is toggled on) */}
      {showTrade && (() => {
        const inputStyle = {
          width: 80, fontSize: 10.5, padding: "2px 5px", background: ARIA.bg,
          border: `1px solid ${ARIA.borderLight || ARIA.border}`, borderRadius: 4, color: ARIA.text,
          fontFamily: MONO, outline: "none",
        };
        const labelStyle = { fontSize: 10, fontWeight: 600, color: ARIA.textMuted, marginRight: 3 };
        const cols = [
          { key: "tight", label: "0.5× ATR" },
          { key: "base",  label: "1× ATR" },
          { key: "cap5",  label: "-5% Cap" },
          { key: "lod",   label: "Day Low" },
          { key: "pdl",   label: "Prev Low" },
        ];
        const atrPct = dailyATR && riskEntry ? ((dailyATR / riskEntry) * 100).toFixed(2) : null;
        const fmtN = (v, dec = 2) => v != null ? v.toFixed(dec) : "—";
        const cellBg = ARIA.bgCard;
        const headBg = ARIA.bgRow;
        const colColors = [ARIA.red, "#ea580c", ARIA.yellow, ARIA.textDim, "#f97316"];
        return (
          <div style={{ borderBottom: `1px solid ${ARIA.border}`, background: ARIA.bgRow, padding: "8px 14px", flexShrink: 0 }}>
            <TradeStrikeGuardrailBanner A={ARIA} sector={stockInfo.sector} industry={stockInfo.industry} ticker={ticker} compact />
            {/* Input row */}
            <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: 10.5, fontFamily: MONO, color: ARIA.green, fontWeight: 700 }}>
                ATR({tradeSettings.atrLen}): ${dailyATR ? dailyATR.toFixed(2) : "—"}{atrPct ? ` (${atrPct}%)` : ""}
              </span>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                <span style={labelStyle}>Acct $</span>
                <input style={inputStyle} type="number" value={tradeSettings.accountSize}
                  onChange={e => setTradeSettings(s => ({ ...s, accountSize: parseFloat(e.target.value) || s.accountSize }))} />
              </label>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                <span style={labelStyle}>Risk %</span>
                <input style={{ ...inputStyle, width: 50 }} type="number" step="0.1" value={tradeSettings.riskPct}
                  onChange={e => setTradeSettings(s => ({ ...s, riskPct: parseFloat(e.target.value) || s.riskPct }))} />
              </label>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                <span style={labelStyle}>Max %</span>
                <input style={{ ...inputStyle, width: 50 }} type="number" step="1" value={tradeSettings.maxAllocPct}
                  onChange={e => setTradeSettings(s => ({ ...s, maxAllocPct: parseFloat(e.target.value) || s.maxAllocPct }))} />
              </label>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                <span style={labelStyle}>ATR Len</span>
                <input style={{ ...inputStyle, width: 45 }} type="number" step="1" value={tradeSettings.atrLen}
                  onChange={e => setTradeSettings(s => ({ ...s, atrLen: parseInt(e.target.value) || s.atrLen }))} />
              </label>
            </div>
            {/* Table */}
            {riskScenarios && (
              <table style={{ width: "100%", borderCollapse: "collapse", fontVariantNumeric: "tabular-nums", fontSize: 10.5 }}>
                <thead>
                  <tr>
                    <th style={{ padding: "3px 8px", background: headBg, color: ARIA.textMuted, textAlign: "left", fontWeight: 600, fontSize: 10, borderBottom: `1px solid ${ARIA.border}` }}></th>
                    {cols.map((col, ci) => (
                      <th key={col.key} style={{ padding: "3px 8px", background: headBg, color: colColors[ci], textAlign: "right", fontWeight: 600, fontSize: 10, borderBottom: `1px solid ${ARIA.border}`, whiteSpace: "nowrap" }}>
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[
                    { row: "Stop $",    fn: s => s ? `$${fmtN(s.stopPrice)}` : "—" },
                    { row: "Shares",    fn: s => s ? `${s.shares}${s.capped ? "*" : ""}` : "—", cappedFn: s => s?.capped },
                    { row: "Dist %",    fn: s => s ? `-${fmtN(s.distPct)}%` : "—" },
                    { row: "Invested",  fn: s => s ? `${fmtN(s.investedPct, 1)}%` : "—" },
                    { row: "Risk $",    fn: s => s ? `$${fmtN(s.risk)}` : "—" },
                  ].map(({ row, fn, cappedFn }) => (
                    <tr key={row}>
                      <td style={{ padding: "3px 8px", background: headBg, color: ARIA.textMuted, fontSize: 10, fontWeight: 600, borderBottom: `1px solid ${ARIA.border}` }}>{row}</td>
                      {cols.map((col, ci) => {
                        const s = riskScenarios[col.key];
                        const isCapped = cappedFn ? cappedFn(s) : false;
                        return (
                          <td key={col.key} style={{
                            padding: "3px 8px", textAlign: "right", borderBottom: `1px solid ${ARIA.border}`,
                            fontFamily: MONO,
                            background: isCapped ? `${ARIA.yellow}22` : cellBg,
                            color: isCapped ? ARIA.yellow : colColors[ci],
                            fontWeight: row === "Stop $" || row === "Shares" ? 700 : 400,
                          }}>
                            {fn(s)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        );
      })()}

      {/* Compact Below-Chart Detail Tab Strip + Active Tab Body */}
      {(() => {
        const oneilIx = getCachedOneilIndex(stockMap);
        const op = extractOneilProfile(stockInfo, oneilIx, liveQuote);
        const inst = extract13fMetrics(stockInfo);
        const isRecentIpo = stockInfo.ipo_date && (op?.isNewAmerica || (Date.now() - new Date(stockInfo.ipo_date).getTime()) < 157788000000);
        const dossierHeadlineCount = leaderDossier?.catalysts?.length || news.length || stockInfo._newsPipe?.length || 0;
        const erHistList = erHist?.ticker === ticker && Array.isArray(erHist.history) ? erHist.history : null;
        const erHistCount = erHistList ? erHistList.length : 0;
        const hasLiveCode33 = Boolean(
          erHistList && erHistList.length >= 4 && [0, 1, 2].every((idx) => {
            const q = erHistList[idx];
            const p = erHistList[idx + 1];
            return p && q.eps_yoy_pct != null && p.eps_yoy_pct != null
              && q.revenue_yoy_pct != null && p.revenue_yoy_pct != null
              && q.net_margin_pct != null && p.net_margin_pct != null
              && q.eps_yoy_pct > p.eps_yoy_pct
              && q.revenue_yoy_pct > p.revenue_yoy_pct
              && q.net_margin_pct > p.net_margin_pct;
          })
        );

        const tabs = [
          {
            id: "fundamentals",
            label: "📊 Fundamentals",
            count: null,
            badge: null,
          },
          {
            id: "dossier",
            label: "🧭 Dossier & Catalysts",
            count: dossierHeadlineCount > 0 ? `(${dossierHeadlineCount})` : null,
            badge: null,
          },
          {
            id: "erhist",
            label: "📅 Earnings History",
            count: erHistCount > 0 ? `(${erHistCount}q)` : null,
            badge: hasLiveCode33 ? "C33" : null,
          },
        ];

        const hasCompactDossierFlags = Boolean(
          stockInfo.ipo_date ||
          description ||
          inst?.insiderCluster ||
          op?.baseOnBase ||
          op?.washOverWarning ||
          (op?.sellFlags && op.sellFlags.length > 0)
        );

        return (
          <>
            {/* Compact Tab Strip */}
            <div
              role="tablist"
              aria-label="Chart detail sections"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 4,
                padding: "4px 10px",
                borderTop: `1px solid ${ARIA.border}`,
                borderBottom: `1px solid ${ARIA.border}`,
                background: ARIA.bgCard,
                flexShrink: 0,
                flexWrap: "nowrap",
                overflowX: "auto",
                whiteSpace: "nowrap",
              }}
            >
              {tabs.map((tab) => {
                const active = detailsOpen && detailTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => selectDetailTab(tab.id)}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      padding: "2px 7px",
                      borderRadius: 5,
                      fontSize: 10,
                      fontWeight: active ? 700 : 600,
                      cursor: "pointer",
                      background: active ? `${ARIA.cyan || ARIA.blue}1c` : "transparent",
                      border: `1px solid ${active ? (ARIA.cyan || ARIA.blue) : "transparent"}`,
                      color: active ? ARIA.text : ARIA.textMuted,
                      transition: "background 120ms ease, color 120ms ease",
                      whiteSpace: "nowrap",
                    }}
                  >
                    <span>{tab.label}</span>
                    {tab.count && (
                      <span style={{ fontFamily: MONO, fontSize: 9.5, color: active ? (ARIA.cyan || ARIA.blue) : ARIA.textMuted, fontWeight: 600 }}>
                        {tab.count}
                      </span>
                    )}
                    {tab.badge && (
                      <span
                        title="Minervini Code 33 active — EPS YoY, Sales YoY & net margin accelerated 3 straight quarters"
                        style={{
                          fontFamily: MONO,
                          fontSize: 8.5,
                          fontWeight: 800,
                          padding: "0 4px",
                          borderRadius: 3,
                          color: ARIA.blue,
                          background: `${ARIA.blue}22`,
                          border: `1px solid ${ARIA.blue}66`,
                        }}
                      >
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}

              <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 3, flexWrap: "nowrap", flexShrink: 0 }}>
                {["30m", "D", "W"].map(tfOpt => (
                  <button key={tfOpt} onClick={() => { setTf(tfOpt); try { localStorage.setItem("themepulse-chart-tf", tfOpt); } catch {} }}
                    style={{ fontSize: 10, padding: "1.5px 6px", borderRadius: 4, cursor: "pointer", background: tf === tfOpt ? "#0d9163" : "transparent", border: "1px solid #0d9163", color: tf === tfOpt ? "#fff" : "#0d9163", fontWeight: 600, minWidth: tfOpt === "30m" ? 28 : 20 }}>
                    {tfOpt}
                  </button>
                ))}
                {tf === "D" && (
                  <button
                    type="button"
                    onClick={toggleDailyLookback}
                    title={`Daily lookback: ${dailyLookbackPreset.desc} — click to cycle 5M / 8M / 15M / 3M`}
                    style={{
                      fontSize: 9.5,
                      fontFamily: MONO,
                      padding: "1.5px 5.5px",
                      borderRadius: 4,
                      cursor: "pointer",
                      background: dailyLookback === "5m" ? "rgba(38,166,154,0.16)" : dailyLookback === "3m" || dailyLookback === "8m" ? "rgba(251,191,36,0.16)" : "transparent",
                      border: `1px solid ${dailyLookback === "5m" ? "#26a69a" : dailyLookback === "3m" || dailyLookback === "8m" ? "#fbbf24" : ARIA.border}`,
                      color: dailyLookback === "5m" ? "#26a69a" : dailyLookback === "3m" || dailyLookback === "8m" ? "#fbbf24" : ARIA.textMuted,
                      fontWeight: 700,
                    }}
                  >
                    {dailyLookbackPreset.label}
                  </button>
                )}
                {tf !== "30m" && (
                  <button
                    type="button"
                    onClick={toggleLogScale}
                    title={logScale ? "Logarithmic scale active on Daily & Weekly (click for Linear)" : "Linear scale active on Daily & Weekly (click for Log)"}
                    style={{
                      fontSize: 9.5,
                      fontFamily: MONO,
                      padding: "1.5px 5.5px",
                      borderRadius: 4,
                      cursor: "pointer",
                      background: logScale ? "rgba(56,189,248,0.16)" : "transparent",
                      border: `1px solid ${logScale ? "#38bdf8" : ARIA.border}`,
                      color: logScale ? "#38bdf8" : ARIA.textMuted,
                      fontWeight: 700,
                    }}
                  >
                    LOG
                  </button>
                )}
                <button
                  type="button"
                  onClick={toggleShowDmi}
                  title={showDmi ? "Hide Dr. Charles Schaap Directional Movement(13,8) + ADX sub-pane" : "Show Dr. Charles Schaap Directional Movement(13,8) + ADX sub-pane (ADXpress / ADXtender)"}
                  style={{
                    fontSize: 9.5,
                    fontFamily: MONO,
                    padding: "1.5px 5.5px",
                    borderRadius: 4,
                    cursor: "pointer",
                    background: showDmi ? "rgba(245,158,11,0.16)" : "transparent",
                    border: `1px solid ${showDmi ? "#f59e0b" : ARIA.border}`,
                    color: showDmi ? "#f59e0b" : ARIA.textMuted,
                    fontWeight: 700,
                  }}
                >
                  DMI
                </button>
                {tf !== "30m" && tickerTrades.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleTradeMarkers}
                    title={showTradeMarkers
                      ? `Hide your ${tickerTrades.length} 2026 entry/exit trade marker${tickerTrades.length === 1 ? "" : "s"} on this chart`
                      : `Show your ${tickerTrades.length} 2026 entry/exit trade marker${tickerTrades.length === 1 ? "" : "s"} on this chart`}
                    style={{
                      fontSize: 9.5,
                      fontFamily: MONO,
                      padding: "1.5px 5.5px",
                      borderRadius: 4,
                      cursor: "pointer",
                      background: showTradeMarkers ? "rgba(34,197,94,0.16)" : "transparent",
                      border: `1px solid ${showTradeMarkers ? "#22c55e" : ARIA.border}`,
                      color: showTradeMarkers ? "#22c55e" : ARIA.textMuted,
                      fontWeight: 700,
                    }}
                  >
                    📍26({tickerTrades.length})
                  </button>
                )}
                <button onClick={() => setShowTrade(prev => !prev)}
                  style={{ fontSize: 10, padding: "1.5px 6px", borderRadius: 4, cursor: "pointer", background: showTrade ? "#0d9163" : "transparent", border: "1px solid #0d9163", color: showTrade ? "#fff" : "#0d9163", fontWeight: 600 }}>
                  TRADE
                </button>
                <button onClick={togglePF} title={inPF ? "Remove from Portfolio" : "Add to Portfolio"} style={{ fontSize: 10, padding: "1.5px 6px", borderRadius: 4, border: `1px solid ${ARIA.yellow}80`, color: inPF ? ARIA.bg : ARIA.yellow, background: inPF ? ARIA.yellow : "transparent", cursor: "pointer", fontWeight: 600 }}>{inPF ? "✓PF" : "+PF"}</button>
                <button onClick={toggleWL} title={inWL ? "Remove from Watchlist" : "Add to Watchlist"} style={{ fontSize: 10, padding: "1.5px 6px", borderRadius: 4, border: `1px solid ${ARIA.green}80`, color: inWL ? ARIA.bg : ARIA.green, background: inWL ? ARIA.green : "transparent", cursor: "pointer", fontWeight: 600 }}>{inWL ? "✓WL" : "+WL"}</button>
                <input ref={tickerInputRef} value={tickerInput} onChange={(e) => setTickerInput(e.target.value.toUpperCase())} onKeyDown={(e) => { if (e.key === "Enter") { submitTicker(); e.currentTarget.blur(); } else if (e.key === "Escape") { e.currentTarget.blur(); } }} placeholder="Ticker (/)" title="Jump to ticker (press /)" style={{ width: 72, fontSize: 10, padding: "1.5px 6px", background: ARIA.bg, border: `1px solid ${ARIA.border}`, borderRadius: 4, color: ARIA.textDim, fontFamily: MONO, textTransform: "uppercase", outline: "none" }} />
                <button
                  type="button"
                  onClick={toggleDetailsOpen}
                  aria-expanded={detailsOpen}
                  title={detailsOpen ? "Collapse details below chart to maximize chart workspace" : "Expand details below chart"}
                  style={{
                    background: "transparent",
                    border: `1px solid ${ARIA.border}`,
                    borderRadius: 4,
                    padding: "1.5px 6px",
                    fontSize: 10,
                    fontFamily: MONO,
                    fontWeight: 600,
                    color: ARIA.textMuted,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {detailsOpen ? "▴" : "▾"}
                </button>
              </div>
            </div>

            {/* Active Tab Content */}
            {detailsOpen && (
              <div style={{ flexShrink: 0, borderBottom: `1px solid ${ARIA.border}` }}>
                {detailTab === "dossier" && (
                  <div style={{ padding: "8px 14px 10px" }}>
                    {hasCompactDossierFlags && (
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          flexWrap: "wrap",
                          fontSize: 10.5,
                          color: ARIA.textDim,
                          marginBottom: 4,
                          lineHeight: 1.4,
                        }}
                      >
                        {stockInfo.ipo_date && (
                          <span
                            title={op?.isNewAmerica ? `O'Neil 'New America' young IPO (${op.ipoAgeLabel} old — 3m–3y sweet spot)` : "IPO Date"}
                            style={{
                              fontFamily: MONO,
                              fontSize: 9.5,
                              fontWeight: 700,
                              color: op?.isNewAmerica ? (ARIA.cyan || "#38bdf8") : isRecentIpo ? ARIA.green : ARIA.textDim,
                              whiteSpace: "nowrap",
                            }}
                          >
                            IPO {stockInfo.ipo_date}{op?.ipoAgeLabel ? ` (${op.ipoAgeLabel})` : ""}
                          </span>
                        )}
                        {inst?.insiderCluster && (
                          <span
                            title={`Form 4 Insider Cluster Buy (${inst.insiderBuyers ?? "multi"} buyers in 90d${inst.insiderBuyUsd ? ` · $${Math.round(inst.insiderBuyUsd / 1e3).toLocaleString()}K` : ""})`}
                            style={{ fontSize: 9, fontFamily: MONO, fontWeight: 800, padding: "0 4px", borderRadius: 3, color: ARIA.cyan || "#22d3ee", background: `${ARIA.cyan || "#22d3ee"}1a`, border: `1px solid ${ARIA.cyan || "#22d3ee"}55`, whiteSpace: "nowrap" }}
                          >
                            INSIDER CLUSTER
                          </span>
                        )}
                        {op?.baseOnBase && (
                          <span
                            title="O'Neil Ch. 15: Base-on-Top-of-a-Base coiled spring"
                            style={{ fontSize: 9, fontFamily: MONO, fontWeight: 800, padding: "0 4px", borderRadius: 3, color: ARIA.cyan || "#38bdf8", background: `${ARIA.cyan || "#38bdf8"}1a`, border: `1px solid ${ARIA.cyan || "#38bdf8"}55`, whiteSpace: "nowrap" }}
                          >
                            BASE-ON-BASE
                          </span>
                        )}
                        {op?.washOverWarning && (
                          <span
                            title="O'Neil Ch. 18 Wash-Over Warning: top leader in this industry group is cracking"
                            style={{ fontSize: 9, fontFamily: MONO, fontWeight: 800, padding: "0 4px", borderRadius: 3, color: "#fbbf24", background: "#fbbf241f", border: "1px solid #fbbf2466", whiteSpace: "nowrap" }}
                          >
                            ⚠ WASH-OVER
                          </span>
                        )}
                        {op?.sellFlags?.slice(0, 2).map((f) => {
                          const fc = f.tone === "red" ? ARIA.red : f.tone === "amber" ? "#fbbf24" : ARIA.green;
                          return (
                            <span
                              key={f.code}
                              title={f.tip}
                              style={{ fontSize: 9, fontFamily: MONO, fontWeight: 800, padding: "0 4px", borderRadius: 3, color: fc, background: `${fc}1f`, border: `1px solid ${fc}55`, whiteSpace: "nowrap" }}
                            >
                              {f.code}
                            </span>
                          );
                        })}
                        {description && (
                          <span
                            title={description}
                            style={{
                              color: ARIA.textMuted,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              flex: "1 1 220px",
                              minWidth: 0,
                            }}
                          >
                            {description}
                          </span>
                        )}
                      </div>
                    )}
                    {leaderDossier ? (
                      <LeaderDossierCard
                        dossier={leaderDossier}
                        A={ARIA}
                        defaultExpanded={true}
                        factorPct={factorScorePct}
                        stranglePreview={stranglePreview}
                        strangleLoading={shortPutLoading}
                        putWindow={putWindow}
                        onPutWindowChange={setPutWindow}
                        putBudgetK={putBudgetK}
                        onPutBudgetChange={setPutBudgetK}
                        onOpenStrangle={() =>
                          window.dispatchEvent(
                            new CustomEvent("tp-open-strangle", {
                              detail: {
                                ticker,
                                expDate: stranglePreview?.expDate || null,
                                budgetK: putBudgetK,
                                shares: stranglePreview?.shares ?? null,
                                putQty: stranglePreview?.putQty ?? null,
                                callQty: stranglePreview?.callQty ?? null,
                                shortPutStrike: stranglePreview?.putContract?.strike ?? null,
                                longPutStrike: stranglePreview?.putWing?.strike ?? null,
                                shortCallStrike: stranglePreview?.callContract?.strike ?? null,
                                ts: Date.now(),
                              },
                            })
                          )
                        }
                        headerLeft={(() => {
                          const oneilIx = getCachedOneilIndex(stockMap);
                          const opTop = extractOneilProfile(stockInfo, oneilIx, liveQuote);
                          const hasInd = Boolean(opTop && opTop.rankInGroup != null && opTop.groupRank != null);
                          const rotLayers = Array.isArray(rsRotation?.layers) ? rsRotation.layers : [];
                          const matchedLayer = (() => {
                            if (!rotLayers.length) return null;
                            const primary = tickerLayers[0];
                            if (primary) {
                              const exact = rotLayers.find((l) => l.name === primary.layer && (!primary.themeId || l.themeId === primary.themeId));
                              if (exact) return exact;
                            }
                            const byHold = rotLayers.filter((l) => Array.isArray(l.holds) && l.holds.some((h) => h.t === ticker));
                            if (byHold.length) {
                              byHold.sort((a, b) => (b.now ?? -1) - (a.now ?? -1));
                              return byHold[0];
                            }
                            return null;
                          })();
                          const peerColor = hasInd && opTop.rankInGroup <= 3 ? ARIA.green : ARIA.textDim;
                          const indColor = hasInd ? (opTop.groupRank >= 75 ? ARIA.green : opTop.groupRank >= 50 ? "#fbbf24" : ARIA.textMuted) : ARIA.textMuted;
                          const layerRs = typeof matchedLayer?.now === "number" ? matchedLayer.now : null;
                          const layerColor = layerRs != null ? (layerRs >= 75 ? ARIA.green : layerRs >= 50 ? "#fbbf24" : ARIA.textMuted) : ARIA.textMuted;
                          const layerKey = matchedLayer ? `${matchedLayer.themeId || matchedLayer.theme || ""}::${matchedLayer.name}` : null;
                          return (
                            <>
                              <img
                                key={ticker}
                                src={`https://images.financialmodelingprep.com/symbol/${ticker}.png`}
                                alt=""
                                onError={(e) => { e.target.style.display = "none"; }}
                                style={{ width: 18, height: 18, borderRadius: 4, background: "#ffffff", objectFit: "contain", padding: 1.5, flexShrink: 0 }}
                              />
                              <span style={{ fontSize: 13, fontWeight: 800, fontFamily: MONO, color: ARIA.text, flexShrink: 0 }}>
                                {ticker}
                              </span>
                              {(hasInd || layerRs != null) && (
                                <span style={{ fontSize: 10, fontFamily: MONO, display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                                  {hasInd && (
                                    <button
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); setRankModal({ tab: "peers", group: opTop.group, layerKey }); }}
                                      title={`Click to view all ${opTop.memberCount} peers in ${opTop.group} (ranked by EPS + RS)`}
                                      style={{
                                        background: opTop.rankInGroup <= 3 ? `${ARIA.green}14` : "transparent",
                                        border: `1px solid ${opTop.rankInGroup <= 3 ? `${ARIA.green}44` : ARIA.border}`,
                                        borderRadius: 4,
                                        padding: "1px 5px",
                                        color: peerColor,
                                        fontWeight: opTop.rankInGroup <= 3 ? 700 : 500,
                                        fontSize: 10,
                                        fontFamily: MONO,
                                        cursor: "pointer",
                                        lineHeight: "14px",
                                      }}
                                    >
                                      #{opTop.rankInGroup} <span style={{ color: ARIA.textMuted, fontWeight: 400 }}>of {opTop.memberCount}</span>
                                    </button>
                                  )}
                                  {hasInd && (
                                    <button
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); setRankModal({ tab: "industries", group: opTop.group, layerKey }); }}
                                      title={`Click to view all industry groups ranked 99→1 · ${opTop.group}: ${opTop.groupRank}/99`}
                                      style={{
                                        background: opTop.groupRank >= 75 ? `${ARIA.green}14` : "transparent",
                                        border: `1px solid ${opTop.groupRank >= 75 ? `${ARIA.green}44` : ARIA.border}`,
                                        borderRadius: 4,
                                        padding: "1px 5px",
                                        display: "inline-flex",
                                        alignItems: "baseline",
                                        gap: 3,
                                        fontSize: 10,
                                        fontFamily: MONO,
                                        cursor: "pointer",
                                        lineHeight: "14px",
                                      }}
                                    >
                                      <span style={{ color: ARIA.textMuted }}>Ind RS</span>
                                      <span style={{ color: indColor, fontWeight: 700 }}>{opTop.groupRank}</span>
                                    </button>
                                  )}
                                  {layerRs != null && (
                                    <button
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); setRankModal({ tab: "layers", group: opTop?.group || null, layerKey }); }}
                                      title={`Click to view all ${rotLayers.length} ThemePulse layers ranked 100→0 · ${matchedLayer.theme ? `${matchedLayer.theme} • ` : ""}${matchedLayer.name}: Layer RS ${layerRs}/100`}
                                      style={{
                                        background: layerRs >= 75 ? `${ARIA.green}14` : "transparent",
                                        border: `1px solid ${layerRs >= 75 ? `${ARIA.green}44` : ARIA.border}`,
                                        borderRadius: 4,
                                        padding: "1px 5px",
                                        display: "inline-flex",
                                        alignItems: "baseline",
                                        gap: 3,
                                        fontSize: 10,
                                        fontFamily: MONO,
                                        cursor: "pointer",
                                        lineHeight: "14px",
                                      }}
                                    >
                                      <span style={{ color: ARIA.textMuted }}>Layer RS</span>
                                      <span style={{ color: layerColor, fontWeight: 700 }}>{layerRs}</span>
                                    </button>
                                  )}
                                </span>
                              )}
                            </>
                          );
                        })()}
                      />
                    ) : (
                      <div style={{ fontSize: 10.5, color: ARIA.textMuted, fontStyle: "italic", padding: "6px 0" }}>
                        Dossier unavailable for {ticker}.
                      </div>
                    )}
                  </div>
                )}

                {detailTab === "fundamentals" && (() => {
                  const csColor = (l) => (l === "A+" || l === "A") ? ARIA.green : l === "B" ? ARIA.blue : l === "C" ? ARIA.yellow : l === "D" ? "#f59e0b" : l === "F" ? ARIA.red : ARIA.textMuted;
                  const pctColor = (v) => v == null ? ARIA.textMuted : v >= 80 ? ARIA.green : v >= 50 ? ARIA.blue : v >= 30 ? ARIA.yellow : ARIA.textDim;
                  const rsRank = rsScoreMap.get(ticker) ?? stockInfo?.rs_rank ?? null;
                  const rsColor = rsRank == null ? ARIA.textMuted : rsRank >= 90 ? ARIA.green : rsRank >= 70 ? ARIA.blue : rsRank >= 50 ? ARIA.yellow : ARIA.textDim;
                  const ext = stockInfo?.dist_20dma_atrx ?? null;
                  const extColor = ext == null ? ARIA.textMuted : Math.abs(ext) <= 2 ? ARIA.green : ARIA.textDim;
                  const baseW = stockInfo?.base_weeks ?? null;
                  const basePos = stockInfo?.base_pos_pct ?? null;
                  const baseColor = !baseW ? ARIA.textMuted : (baseW >= 6 && (basePos == null || basePos >= 50)) ? ARIA.green : baseW >= 3 ? ARIA.blue : ARIA.textDim;
                  const stageClr = !op?.stage ? ARIA.textMuted : op.stage === "1B" ? ARIA.green : op.stage === "2B" ? (ARIA.cyan || "#38bdf8") : op.stage === "3B" ? "#fbbf24" : ARIA.red;

                  const emaItems = [
                    ["10E", emaExt?.ema10, 2.0, 3.5],
                    ["21E", emaExt?.ema21, 2.0, 3.5],
                    ["50E", emaExt?.ema50, 3.5, 5.0],
                  ];
                  const hasEmaExt = emaItems.some(([, v]) => v?.atrX != null);

                  const projMult = projectedVol && avg30Vol ? projectedVol / avg30Vol : null;
                  const projColor = projMult == null ? ARIA.textMuted : projMult >= 2 ? ARIA.purple : projMult >= 1.3 ? ARIA.green : projMult < 0.7 ? ARIA.textMuted : ARIA.textDim;
                  const volDiffers = projectedVol && liveVol && Math.abs(projectedVol - liveVol) / Math.max(liveVol, 1) > 0.04;

                  const netColor = inst?.netPct == null ? ARIA.textMuted : inst.netPct > 0 ? ARIA.green : inst.netPct < 0 ? ARIA.red : ARIA.textDim;
                  const strongNet = inst?.netPct != null && Math.abs(inst.netPct) >= 5;
                  const tip13f = inst ? [
                    inst.netPct != null ? `13F ${inst.quarter || ""} Net % Change: ${inst.netPct > 0 ? "+" : ""}${inst.netPct.toFixed(2)}%` : null,
                    inst.netShares != null ? `Net Shares: ${format13fShares(inst.netShares)}` : null,
                    inst.top10Pct != null ? `Top-10 Concentration: ${inst.top10Pct.toFixed(1)}%` : null,
                    inst.transPct != null ? `Inst Trans: ${inst.transPct > 0 ? "+" : ""}${inst.transPct.toFixed(1)}%` : null,
                    inst.filingDate ? `Latest Filing: ${inst.filingDate}` : null,
                  ].filter(Boolean).join(" · ") : "";
                  const hasFlowPart = Boolean(inst && (inst.netPct != null || inst.holders != null || inst.ownPct != null || inst.udv20 != null || inst.pp30 > 0));
                  const hasStabPart = Boolean(op && op.stabRank != null);

                  const rowStyle = {
                    display: "flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "4px 10px",
                    fontSize: 10,
                    fontFamily: MONO,
                    lineHeight: 1.5,
                    marginBottom: 5,
                  };
                  const sep = <span style={{ color: ARIA.border }}>·</span>;
                  const stat = (label, node, title) => (
                    <span title={title} style={{ display: "inline-flex", alignItems: "baseline", gap: 3, whiteSpace: "nowrap" }}>
                      <span style={{ color: ARIA.textMuted }}>{label}</span>{node}
                    </span>
                  );

                  return (
                    <div style={{ padding: "10px 14px 12px" }}>
                      <div style={{ display: "flex", alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
                        {/* Left column — company header + CANSLIM/structure/13F/O'Neil flags + description */}
                        <div style={{ flex: earningsBox ? "1 1 300px" : "1 1 100%", minWidth: 0 }}>
                          {/* Company Name + Factor Score/Percentile + RS + 52W + Leadership Tier + Action Badges */}
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
                            <span style={{ fontSize: 12, color: ARIA.text, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {stockInfo.company || ticker}
                            </span>
                            {factorScoreVal != null && (
                              <button
                                type="button"
                                onClick={() => selectDetailTab("dossier")}
                                aria-label={`Factor Score ${factorScoreVal.toFixed(1)}${factorScorePct != null ? `, ${factorScorePct}th percentile in ThemePulse` : ""}`}
                                title={factorTip}
                                style={{
                                  fontSize: 10,
                                  fontFamily: MONO,
                                  fontWeight: 800,
                                  padding: "0.5px 6px",
                                  borderRadius: 3,
                                  background: `${factorColor}22`,
                                  border: `1px solid ${factorColor}66`,
                                  color: factorColor,
                                  cursor: "pointer",
                                  lineHeight: "15px",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {factorScoreVal.toFixed(1)}
                                {factorScorePct != null ? ` · P${factorScorePct}` : ""}
                              </button>
                            )}
                            <span style={{ fontSize: 10, fontFamily: MONO, display: "inline-flex", alignItems: "baseline", gap: 3, whiteSpace: "nowrap" }} title="Relative Strength rank (0–99)">
                              <span style={{ color: ARIA.textMuted }}>RS</span>
                              <span style={{ color: rsColor, fontWeight: 700 }}>{rsRank != null ? rsRank : "—"}</span>
                            </span>
                            {fromHi != null && (
                              <span style={{ fontSize: 10, fontFamily: MONO, display: "inline-flex", alignItems: "baseline", gap: 3, whiteSpace: "nowrap" }} title="% off 52-week high">
                                <span style={{ color: ARIA.textMuted }}>52W</span>
                                <span style={{ color: fromHi >= -20 ? ARIA.green : ARIA.textDim, fontWeight: fromHi >= -20 ? 700 : 400 }}>
                                  {fromHi > 0 ? "+" : ""}{fromHi.toFixed(1)}%
                                </span>
                              </span>
                            )}
                            {atrStrength?.horizons && (() => {
                              const h1 = atrStrength.horizons["1m"];
                              const h3 = atrStrength.horizons["3m"];
                              const h6 = atrStrength.horizons["6m"];
                              const h12 = atrStrength.horizons["12m"];
                              const primary = h3?.atrAboveLow ?? h12?.atrAboveLow ?? null;
                              if (primary == null) return null;
                              const pCol = primary >= 6 ? ARIA.green : primary >= 3 ? ARIA.cyan : primary < 1.5 ? ARIA.red : ARIA.textDim;
                              const tip = [
                                `Volatility-Normalized Strength (Wilder ATR14 $${atrStrength.atr?.toFixed(2) ?? "—"} · ${atrStrength.atrPct?.toFixed(1) ?? "—"}%)`,
                                h1 ? `1M Low $${h1.low}: +${h1.atrAboveLow.toFixed(2)} ATR (${h1.atrBelowHigh != null ? `-${h1.atrBelowHigh.toFixed(1)}↓Hi` : "—"})` : null,
                                h3 ? `3M Low $${h3.low}: +${h3.atrAboveLow.toFixed(2)} ATR (${h3.atrBelowHigh != null ? `-${h3.atrBelowHigh.toFixed(1)}↓Hi` : "—"})` : null,
                                h6 ? `6M Low $${h6.low}: +${h6.atrAboveLow.toFixed(2)} ATR (${h6.atrBelowHigh != null ? `-${h6.atrBelowHigh.toFixed(1)}↓Hi` : "—"})` : null,
                                h12 ? `12M Low $${h12.low}: +${h12.atrAboveLow.toFixed(2)} ATR (${h12.atrBelowHigh != null ? `-${h12.atrBelowHigh.toFixed(1)}↓Hi` : "—"})` : null,
                              ].filter(Boolean).join("\n");
                              return (
                                <span
                                  title={tip}
                                  style={{
                                    fontSize: 9.5,
                                    fontFamily: MONO,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 4,
                                    padding: "0.5px 5px",
                                    borderRadius: 4,
                                    background: `${pCol}16`,
                                    border: `1px solid ${pCol}44`,
                                    color: pCol,
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  <span style={{ color: ARIA.textMuted, fontWeight: 700 }}>ATR↑</span>
                                  {h1 && <span>1M <strong>{h1.atrAboveLow.toFixed(1)}</strong></span>}
                                  {h3 && <span>3M <strong>{h3.atrAboveLow.toFixed(1)}</strong></span>}
                                  {h6 && <span>6M <strong>{h6.atrAboveLow.toFixed(1)}</strong></span>}
                                  {h12 && <span>12M <strong>{h12.atrAboveLow.toFixed(1)}</strong></span>}
                                </span>
                              );
                            })()}
                            <TierMark t={ticker} label />
                            {has9M && <span style={badgeStyle("#f59e0b")} title="Unusual institutional volume">9M</span>}
                            {!!stockInfo.two_day_tight && <span style={badgeStyle("#f472b6")} title="2-Days-Tight — last two closes within 1% + narrowing range, above the 50sma. Breakout candidate.">T2</span>}
                            {powerFlagInfo?.qualifies && <span style={badgeStyle(powerFlagInfo.status === "BREAKING_OUT" ? "#22c55e" : "#f97316")} title={powerFlagInfo.tip}>{powerFlagInfo.status === "BREAKING_OUT" ? "🚀🚩" : "🚩"}{powerFlagInfo.isElite ? "★" : ""} PF</span>}
                            {!!stockInfo.de_ready && <span style={badgeStyle("#fb923c")} title={`Delayed Entry ready (2-7d post-gap, tight + narrowing, holding 4-EMA). Entry = break of ${stockInfo.de_trigger ?? "recent highs"}${stockInfo.de_hold ? ` · gap ${stockInfo.de_hold} (${stockInfo.de_hold_score}/5)` : ""}${stockInfo._epq ? ` · EP quality ${stockInfo._epq}` : ""}${stockInfo._newsPipe ? `\nCatalyst: ${stockInfo._newsPipe[0]}` : ""}`}>DE{stockInfo.de_trigger ? ` ${stockInfo.de_trigger}` : ""}{stockInfo.de_hold === "HELD" ? " ✓" : ""}</span>}
                          </div>

                          {/* Line 1: ADR% + Live Tape & Volume */}
                          {(adr != null || liveQuote) && (
                            <div style={rowStyle}>
                              <span title="20-day Average Daily Range %" style={{ whiteSpace: "nowrap" }}>
                                <span style={{ color: ARIA.textMuted }}>ADR </span>
                                <span style={{ color: adr != null && adr >= 4 ? ARIA.cyan : ARIA.textDim, fontWeight: adr != null && adr >= 4 ? 700 : 400 }}>
                                  {adr != null ? `${adr.toFixed(1)}%` : "\u2014"}
                                </span>
                              </span>
                              {liveQuote && (
                                <>
                                  {[
                                    ["Day", chgPct, "Change vs yesterday's close"],
                                    ["Open", fromOpenPct, "Change since today's open"],
                                  ].map(([lbl, v, tip]) => (
                                    <span key={lbl} title={tip} style={{ whiteSpace: "nowrap" }}>
                                      <span style={{ color: ARIA.textMuted }}>{lbl} </span>
                                      <span style={{ color: v == null ? ARIA.textMuted : v >= 0 ? ARIA.green : ARIA.red, fontWeight: 700 }}>
                                        {v == null ? "\u2014" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`}
                                      </span>
                                    </span>
                                  ))}
                                  <span title="ZVR — today's volume ÷ a normal day's volume by this time (1.00× = normal pace)" style={{ whiteSpace: "nowrap" }}>
                                    <span style={{ color: ARIA.textMuted }}>ZVR </span>
                                    <span style={{ color: zvr == null ? ARIA.textMuted : zvr >= 2 ? ARIA.purple : zvr >= 1.3 ? ARIA.green : zvr < 0.7 ? ARIA.textMuted : ARIA.textDim, fontWeight: 700 }}>
                                      {zvr == null ? "\u2014" : `${zvr.toFixed(2)}×`}
                                    </span>
                                  </span>
                                  {(liveVol > 0 || avg30Vol > 0) && (
                                    <>
                                      {sep}
                                      <span title={`Today ${fmtVolShort(liveVol)} · Projected ${fmtVolShort(projectedVol)} · 30d Avg ${fmtVolShort(avg30Vol)}${projMult != null ? ` (${projMult.toFixed(2)}× 30d avg)` : ""}`} style={{ whiteSpace: "nowrap" }}>
                                        <span style={{ color: ARIA.textMuted }}>Vol </span>
                                        <span style={{ color: ARIA.text, fontWeight: 700 }}>{fmtVolShort(liveVol)}</span>
                                        {volDiffers && <span style={{ color: ARIA.textMuted }}> → </span>}
                                        {volDiffers && <span style={{ color: projColor, fontWeight: 700 }}>{fmtVolShort(projectedVol)}</span>}
                                        {projMult != null && (
                                          <span style={{ color: projColor, fontWeight: 700 }}> ({projMult.toFixed(1)}×)</span>
                                        )}
                                      </span>
                                    </>
                                  )}
                                </>
                              )}
                            </div>
                          )}

                          {/* Line 2: ER Date, CAN SLIM, EPS & Rev */}
                          <div style={rowStyle}>
                            {nextErDisp && (
                              <>
                                {stat(
                                  "ER",
                                  <span style={{ color: (erDaysRaw != null && erDaysRaw >= 0 && erDaysRaw <= 21) ? ARIA.red : ARIA.textDim, fontWeight: (erDaysRaw != null && erDaysRaw >= 0 && erDaysRaw <= 21) ? 700 : 600 }}>
                                    {nextErDisp}{erTimingRaw ? ` ${erTimingRaw}` : ""}
                                  </span>,
                                  `Next earnings date${erCountdown ? ` (${erCountdown})` : ""}`
                                )}
                                {sep}
                              </>
                            )}
                            {stat("CANSLIM", <span style={{ color: csColor(canslimGrade), fontWeight: 700 }}>{canslimGrade}</span>, "CANSLIM composite — unweighted average of O'Neil/IBD's gradeable criteria")}
                            {stat(
                              "EPS",
                              <span style={{ color: pctColor(epsPct), fontWeight: 700 }}>
                                {epsPct != null ? `${epsPct}` : "—"}
                                {(stockInfo.eps_accel || op?.isAccelerating) && <span style={{ color: ARIA.green, marginLeft: 1 }}>▲</span>}
                              </span>,
                              stockInfo.eps_tip || `EPS Rating (1–99)${op?.epsYoy != null ? ` · Cur Q EPS YoY ${op.epsYoy > 0 ? "+" : ""}${Math.round(op.epsYoy)}%` : ""}${op?.roePct != null ? ` · ROE ${Math.round(op.roePct)}%` : ""}`
                            )}
                            {stat("Rev", <span style={{ color: pctColor(revPct), fontWeight: 700 }}>{revPct != null ? `${revPct}` : "—"}</span>, "Revenue growth (YoY) percentile vs the full universe")}
                          </div>

                          {/* Line 3: Base Structure & EMA ATR Extension */}
                          <div style={rowStyle}>
                            {stat(
                              "Base",
                              <span style={{ display: "inline-flex", alignItems: "baseline", gap: 4 }}>
                                <span style={{ color: baseColor, fontWeight: 700 }}>{baseW ? `${baseW % 1 === 0 ? baseW : baseW.toFixed(1)}w` : "—"}</span>
                                {op?.stage && <span style={{ color: stageClr, fontWeight: 800 }}>{op.stage}</span>}
                              </span>,
                              `Base duration & O'Neil stage — ${baseW ? `${baseW}w consolidating` : "no active base"}${basePos != null ? ` (${basePos}th %ile of range)` : ""}${op?.stage ? ` · Stage ${op.stage} (${op.isEarlyStage ? "early-stage constructive" : "late-stage caution"})` : ""}`
                            )}
                            {sep}
                            {hasEmaExt ? (
                              <span style={{ display: "inline-flex", alignItems: "baseline", gap: 6, whiteSpace: "nowrap" }}>
                                <span style={{ color: ARIA.textMuted }}>ATR×</span>
                                {emaItems.map(([lbl, v, goodMax, warnMax]) => {
                                  if (v?.atrX == null) return null;
                                  const x = v.atrX;
                                  const c = x < (lbl === "50E" ? 0 : -1.0)
                                    ? ARIA.red
                                    : x <= goodMax
                                    ? ARIA.green
                                    : x <= warnMax
                                    ? "#f59e0b"
                                    : ARIA.red;
                                  const tip = `${lbl.replace("E", " EMA")}: $${v.ema.toFixed(2)} · ${v.pct >= 0 ? "+" : ""}${v.pct.toFixed(1)}% · ${x >= 0 ? "+" : ""}${x.toFixed(1)}× ATR${emaExt?.atr ? ` (14d ATR $${emaExt.atr.toFixed(2)})` : ""}`;
                                  return (
                                    <span key={lbl} title={tip} style={{ display: "inline-flex", alignItems: "baseline", gap: 2 }}>
                                      <span style={{ color: ARIA.textMuted }}>{lbl}</span>
                                      <span style={{ color: c, fontWeight: 700 }}>{x > 0 ? `+${x.toFixed(1)}` : x.toFixed(1)}×</span>
                                    </span>
                                  );
                                })}
                              </span>
                            ) : (
                              stat("Ext", <span style={{ color: extColor, fontWeight: 700 }}>{ext != null ? `${ext.toFixed(1)}×` : "—"}</span>, "Extension from the 20-day MA in ATR multiples.")
                            )}
                          </div>

                          {/* Line 4: Institutional Flow, Group Leadership & Active O'Neil Signals */}
                          {(inst || op) && (
                            <div style={{ ...rowStyle, marginBottom: 8 }}>
                              {inst?.netPct != null && (
                                <span title={tip13f} style={{ whiteSpace: "nowrap" }}>
                                  <span style={{ color: ARIA.textMuted }}>13F </span>
                                  <span
                                    style={{
                                      color: netColor,
                                      fontWeight: 800,
                                      padding: strongNet ? "0 4px" : 0,
                                      borderRadius: 3,
                                      background: strongNet ? `${netColor}1f` : "transparent",
                                      border: strongNet ? `1px solid ${netColor}55` : "none",
                                    }}
                                  >
                                    {inst.netPct > 0 ? "+" : ""}{inst.netPct.toFixed(1)}%
                                  </span>
                                  {inst.quarter && <span style={{ color: ARIA.textMuted, fontSize: 9 }}> ({inst.quarter})</span>}
                                </span>
                              )}
                              {inst?.holders != null && (
                                <span title={`${inst.holders.toLocaleString()} institutional funds holding${inst.newHolders > 0 ? ` · ${inst.newHolders} brand-new positions this quarter` : ""}`} style={{ whiteSpace: "nowrap" }}>
                                  <span style={{ color: ARIA.textMuted }}>Funds </span>
                                  <span style={{ color: ARIA.textDim, fontWeight: 600 }}>{inst.holders.toLocaleString()}</span>
                                  {inst.newHolders > 0 && (
                                    <span style={{ color: ARIA.green, fontWeight: 700 }}> (+{inst.newHolders})</span>
                                  )}
                                </span>
                              )}
                              {inst?.ownPct != null && (
                                <span title={`Institutional ownership: ${inst.ownPct.toFixed(1)}%${inst.transPct != null ? ` · Inst Trans: ${inst.transPct > 0 ? "+" : ""}${inst.transPct.toFixed(1)}%` : ""}`} style={{ whiteSpace: "nowrap" }}>
                                  <span style={{ color: ARIA.textMuted }}>Inst </span>
                                  <span style={{ color: ARIA.textDim, fontWeight: 600 }}>{Math.round(inst.ownPct)}%</span>
                                </span>
                              )}
                              {inst?.udv20 != null && (
                                <span title="20-day Up/Down volume ratio (≥1.4 = tape accumulation, ≤0.7 = distribution)" style={{ whiteSpace: "nowrap" }}>
                                  <span style={{ color: ARIA.textMuted }}>UDV </span>
                                  <span style={{ color: inst.udv20 >= 1.4 ? ARIA.green : inst.udv20 <= 0.7 ? ARIA.red : ARIA.textDim, fontWeight: inst.udv20 >= 1.4 || inst.udv20 <= 0.7 ? 700 : 600 }}>
                                    {inst.udv20.toFixed(2)}×
                                  </span>
                                </span>
                              )}
                              {inst?.pp30 > 0 && (
                                <span title={`${inst.pp30} Pocket Pivots in last 30 sessions`} style={{ whiteSpace: "nowrap" }}>
                                  <span style={{ color: ARIA.textMuted }}>PP </span>
                                  <span style={{ color: inst.pp30 >= 2 ? ARIA.green : ARIA.textDim, fontWeight: 700 }}>{inst.pp30}</span>
                                </span>
                              )}
                              {hasFlowPart && hasStabPart && sep}
                              {op?.stabRank != null && (
                                <span title="5-Year Earnings Stability Rank (1–99; lower = steadier, <25 ideal per O'Neil Ch. 2)" style={{ whiteSpace: "nowrap" }}>
                                  <span style={{ color: ARIA.textMuted }}>Stab </span>
                                  <span style={{ color: op.stabRank <= 25 ? ARIA.green : op.stabRank >= 70 ? "#fbbf24" : ARIA.textDim, fontWeight: op.stabRank <= 25 ? 700 : 600 }}>
                                    {op.stabRank}
                                  </span>
                                </span>
                              )}
                              {inst?.insiderCluster && (
                                <span
                                  title={`Form 4 Insider Cluster Buy (${inst.insiderBuyers ?? "multi"} buyers in 90d${inst.insiderBuyUsd ? ` · $${Math.round(inst.insiderBuyUsd / 1e3).toLocaleString()}K` : ""})`}
                                  style={{ fontSize: 9, fontWeight: 800, padding: "0 4px", borderRadius: 3, color: ARIA.cyan || "#22d3ee", background: `${ARIA.cyan || "#22d3ee"}1a`, border: `1px solid ${ARIA.cyan || "#22d3ee"}55` }}
                                >
                                  INSIDER CLUSTER
                                </span>
                              )}
                              {op?.baseOnBase && (
                                <span
                                  title="O'Neil Ch. 15: Base-on-Top-of-a-Base coiled spring"
                                  style={{ fontSize: 9, fontWeight: 800, padding: "0 4px", borderRadius: 3, color: ARIA.cyan || "#38bdf8", background: `${ARIA.cyan || "#38bdf8"}1a`, border: `1px solid ${ARIA.cyan || "#38bdf8"}55` }}
                                >
                                  BASE-ON-BASE
                                </span>
                              )}
                              {op?.washOverWarning && (
                                <span
                                  title="O'Neil Ch. 18 Wash-Over Warning: top leader in this industry group is cracking"
                                  style={{ fontSize: 9, fontWeight: 800, padding: "0 4px", borderRadius: 3, color: "#fbbf24", background: "#fbbf241f", border: "1px solid #fbbf2466" }}
                                >
                                  ⚠ WASH-OVER
                                </span>
                              )}
                              {op?.sellFlags?.slice(0, 2).map((f) => {
                                const fc = f.tone === "red" ? ARIA.red : f.tone === "amber" ? "#fbbf24" : ARIA.green;
                                return (
                                  <span
                                    key={f.code}
                                    title={f.tip}
                                    style={{ fontSize: 9, fontWeight: 800, padding: "0 4px", borderRadius: 3, color: fc, background: `${fc}1f`, border: `1px solid ${fc}55` }}
                                  >
                                    {f.code}
                                  </span>
                                );
                              })}
                            </div>
                          )}

                          {/* IPO Date + Company Description */}
                          <div style={{ fontSize: 10.5, color: ARIA.textDim, lineHeight: 1.48, paddingTop: 4, borderTop: `1px solid ${ARIA.border}` }}>
                            {stockInfo.ipo_date && (
                              <span
                                title={op?.isNewAmerica ? `O'Neil 'New America' young IPO (${op.ipoAgeLabel} old — 3m–3y sweet spot)` : "IPO Date"}
                                style={{ fontFamily: MONO, fontSize: 10, fontWeight: 700, color: op?.isNewAmerica ? (ARIA.cyan || "#38bdf8") : isRecentIpo ? ARIA.green : ARIA.textDim, marginRight: 6 }}
                              >
                                IPO {stockInfo.ipo_date}{op?.ipoAgeLabel ? ` (${op.ipoAgeLabel})` : ""}{description ? " ·" : ""}
                              </span>
                            )}
                            {description || (!stockInfo.ipo_date && <span style={{ fontSize: 10, color: ARIA.textMuted, fontStyle: "italic" }}>No description available.</span>)}
                          </div>
                        </div>

                        {/* Right column — quarterly & annual fundamentals table */}
                        {earningsBox && (
                          <div style={{ flex: "1.45 1 360px", minWidth: 0 }}>
                            <EarningsBox
                              quarters={earningsBox.qCols}
                              annuals={earningsBox.aCols}
                              est={earningsBox.est}
                              ARIA={ARIA}
                              source={earningsBox.source}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {detailTab === "erhist" && (() => {
                  if (erHist?.ticker !== ticker) {
                    return <div style={{ fontSize: 10.5, color: ARIA.textMuted, fontStyle: "italic", padding: "10px 14px" }}>Loading earnings history…</div>;
                  }
                  if (!erHist.history.length) {
                    return <div style={{ fontSize: 10.5, color: ARIA.textMuted, fontStyle: "italic", padding: "10px 14px" }}>No reported quarters.</div>;
                  }
                  const fmtRev = (v) => v == null ? "—" : v >= 1e9 ? (v / 1e9).toFixed(1) + "B" : (v / 1e6).toFixed(0) + "M";
                  const surpC = (v) => v == null ? ARIA.textMuted : v >= 0 ? ARIA.green : ARIA.red;
                  const rxC = (v) => v == null ? ARIA.textMuted : Math.abs(v) < 2 ? ARIA.textDim : v > 0 ? ARIA.green : ARIA.red;
                  const sp = (v, dec = 1) => v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(dec)}%`;
                  const yoy = (v) => v == null ? "—" : Math.abs(v) >= 1000 ? `${v > 0 ? ">+999" : "<-999"}%` : `${v > 0 ? "+" : ""}${v.toFixed(0)}%`;
                  const qtrTag = (d) => {
                    if (!d) return null;
                    const [y, m] = d.split("-").map(Number);
                    const qEnd = Math.floor((m - 1) / 3);
                    const q = qEnd === 0 ? 4 : qEnd;
                    const yr = qEnd === 0 ? y - 1 : y;
                    return `Q${q} ${String(yr).slice(2)}'`;
                  };
                  const H = erHist.history;
                  const accel = H.map((q, i) => {
                    const p = H[i + 1];
                    return !!(p && q.eps_yoy_pct != null && p.eps_yoy_pct != null && q.revenue_yoy_pct != null && p.revenue_yoy_pct != null && q.net_margin_pct != null && p.net_margin_pct != null
                      && q.eps_yoy_pct > p.eps_yoy_pct && q.revenue_yoy_pct > p.revenue_yoy_pct && q.net_margin_pct > p.net_margin_pct);
                  });
                  const code33 = H.map((_, i) => {
                    for (let k = Math.max(0, i - 2); k <= i; k++) {
                      if (accel[k] && accel[k + 1] && accel[k + 2]) return true;
                    }
                    return false;
                  });
                  const liveCode33 = accel[0] && accel[1] && accel[2];
                  const th = { padding: "4px 6px", fontSize: 10, fontWeight: 600, color: ARIA.textMuted, textTransform: "uppercase", letterSpacing: 0.35, textAlign: "right", borderBottom: `1px solid ${ARIA.border}`, whiteSpace: "nowrap" };
                  const td = { padding: "3px 6px", fontSize: 10, fontFamily: MONO, fontVariantNumeric: "tabular-nums", textAlign: "right", whiteSpace: "nowrap", borderBottom: `1px solid ${ARIA.border}40` };
                  return (
                    <div style={{ padding: "8px 14px 10px", overflowX: "auto" }}>
                      <table style={{ borderCollapse: "collapse", width: "100%" }}>
                        <thead><tr>
                          <th style={{ ...th, textAlign: "left" }}>Qtr</th>
                          <th style={th} title="Reported EPS (surprise vs consensus)">EPS</th>
                          <th style={th} title="EPS growth vs the same quarter a year ago (4 reports back)">YoY</th>
                          <th style={th} title="EPS beat/miss vs consensus estimate">Surp</th>
                          <th style={th} title="Reported revenue (surprise vs consensus)">Sales</th>
                          <th style={th} title="Revenue growth vs the same quarter a year ago">YoY</th>
                          <th style={th} title="Revenue beat/miss vs consensus estimate">Surp</th>
                          <th style={th} title="ADJUSTED net margin for the reported quarter (street-basis EPS × diluted shares / revenue) — one-time GAAP items can't fake acceleration. Minervini Code 33: three straight quarters where EPS YoY, Sales YoY AND net margin all accelerate — those rows glow light blue.">NM%</th>
                          <th style={th} title="Announcement-day close-to-close move (BMO/AMC inferred from which session moved more)">1D</th>
                          <th style={th} title="Close 10 sessions after the pre-ER close vs the pre-ER close — total response incl. drift">10D</th>
                        </tr></thead>
                        <tbody>
                          {liveCode33 ? (
                            <tr><td colSpan={10} style={{ padding: "3px 6px", fontSize: 10, fontWeight: 700, color: ARIA.blue, background: `${ARIA.blue}14`, letterSpacing: 0.3 }} title="EPS YoY, Sales YoY and net margin have ALL accelerated for 3 straight quarters — Minervini's 'hitting on all cylinders' condition">CODE 33 — sales, earnings &amp; margins accelerating 3 straight quarters</td></tr>
                          ) : null}
                          {erHist.history.map((q, qi) => (
                            <tr key={q.date} style={{ background: code33[qi] ? `${ARIA.blue}1f` : "transparent" }} title={code33[qi] ? "Part of a Code 33 run — EPS YoY, Sales YoY and net margin all accelerating for 3+ consecutive quarters" : undefined}>
                              <td style={{ ...td, textAlign: "left", color: ARIA.textDim }}>{q.date?.slice(2)}{(q.fiscal_label || qtrTag(q.date)) ? <span style={{ color: ARIA.textMuted }} title="Company fiscal quarter (matches the chart's ER markers)"> ({q.fiscal_label || qtrTag(q.date)})</span> : null}</td>
                              <td style={{ ...td, color: ARIA.textDim }}>{q.eps_actual != null ? q.eps_actual.toFixed(2) : "—"}</td>
                              <td style={{ ...td, color: surpC(q.eps_yoy_pct), fontWeight: q.eps_yoy_pct != null && q.eps_yoy_pct >= 25 ? 700 : 400 }}>{yoy(q.eps_yoy_pct)}</td>
                              <td style={{ ...td, color: surpC(q.eps_surprise_pct), fontWeight: q.eps_surprise_pct != null && Math.abs(q.eps_surprise_pct) >= 10 ? 700 : 400 }}>{sp(q.eps_surprise_pct)}</td>
                              <td style={{ ...td, color: ARIA.textDim }}>{fmtRev(q.revenue_actual)}</td>
                              <td style={{ ...td, color: surpC(q.revenue_yoy_pct), fontWeight: q.revenue_yoy_pct != null && q.revenue_yoy_pct >= 20 ? 700 : 400 }}>{yoy(q.revenue_yoy_pct)}</td>
                              <td style={{ ...td, color: surpC(q.revenue_surprise_pct), fontWeight: q.revenue_surprise_pct != null && Math.abs(q.revenue_surprise_pct) >= 5 ? 700 : 400 }}>{sp(q.revenue_surprise_pct)}</td>
                              <td style={{ ...td, color: accel[qi] ? ARIA.blue : ARIA.textDim, fontWeight: accel[qi] ? 700 : 400 }}>{q.net_margin_pct != null ? `${q.net_margin_pct.toFixed(1)}%` : "—"}</td>
                              <td style={{ ...td, color: rxC(q.day1_pct), fontWeight: q.day1_pct != null && Math.abs(q.day1_pct) >= 5 ? 700 : 400 }}>{sp(q.day1_pct)}</td>
                              <td style={{ ...td, color: rxC(q.day10_pct), fontWeight: q.day10_pct != null && Math.abs(q.day10_pct) >= 5 ? 700 : 400 }}>{sp(q.day10_pct)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                })()}
              </div>
            )}
          </>
        );
      })()}
      {rankModal && (
        <IndustryRankPopover
          A={ARIA}
          oneilIndex={getCachedOneilIndex(stockMap)}
          stockMap={stockMap}
          tickerLayer={tickerLayer}
          rsLayers={rsRotation?.layers}
          activeTicker={ticker}
          initialGroup={rankModal.group}
          initialLayerKey={rankModal.layerKey || null}
          initialTab={rankModal.tab}
          onClose={() => setRankModal(null)}
          onTicker={onTickerChange}
        />
      )}
    </div>
  );
}
