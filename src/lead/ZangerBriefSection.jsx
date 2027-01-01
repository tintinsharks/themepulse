import { useEffect, useMemo, useRef, useState } from "react";
import {
  AdrFilter,
  Card,
  CopyTickersBtn,
  EarningsBadge,
  EPS_TIP,
  ExtHoursMovers,
  FlagButton,
  IndexSpark,
  LEAD_INDEXES,
  RslDot,
  TierMark,
  closingRange,
  extRows,
  indexStats,
  isHealthcareItem,
  isOperatingEquity,
  pinReason,
  scoreAPlusSetup,
  scoreZangerCandidate,
  statusColor,
  stockThrust,
  td,
  th,
  useFlags,
  useJson,
  useRvolProfiles,
  useScanQuotes,
} from "./core.jsx";
import TmlBriefCard from "./TmlBriefCard.jsx";
import {
  applyPinnedRowOrder,
  computeFactorScorePercentile,
  computeRankBlendScores,
  factorScorePercentileColor,
  rankLiquidLeaders,
} from "./liquidLeaderMath.js";
import { FactorScoreBar } from "./LeaderDossierCard.jsx";
import { ohlcStore } from "../ohlcStore.js";
import { getCachedNews, fetchBatchNews } from "../newsStore.js";
import { useMarketQuality } from "../marketQualityStore.js";
import { filterRecentHeadlines } from "./briefLive.js";
import { evalScanHits } from "./scannerMath.js";
import { analyze30mPivot } from "./pivot30mMath.js";
import { computeIntradayRsImpulse } from "./patternMath.js";
import { computeDruckenmillerRoc2, computeLiveLayerHeat, sessionElapsedFrac } from "./math.js";
import { computeMarketTopGauge, getCachedOneilIndex, resolveGroupScoreOpts } from "./oneilMath.js";
import IndustryRankPopover from "./IndustryRankPopover.jsx";
import {
  ALL_PRESET,
  BREAKOUTS_PRESET,
  CONFLUENCE_PRESET,
  DEFAULT_GOTO_PRESET,
  EARLY_PRESET,
  GOTO_STORAGE_KEY,
  POWER_FLAGS_PRESET,
  PULLBACK_PRESET,
  TIGHT_BASES_PRESET,
  TODAYS_BEST_PRESET,
  buildGoToBriefingAnalysis,
  buildPresetScreensDigest,
  buildTier1ConfluenceSetups,
  isRow2dt,
  isRow8w,
  isRowEarlyWakeup,
  isRowMechanicalLockIn,
  isRowPullback50,
} from "./gotoAnalysis.js";
import { buildConfluenceScan } from "./confluenceMath.js";
import { buildPowerFlagsList } from "./powerFlagMath.js";
import { buildAtrAlphaUniverse, getBlueDotInfo } from "./atrStrengthMath.js";
import BreakoutFollowThroughCard from "./BreakoutFollowThroughCard.jsx";
import SignalAttributionCard from "./SignalAttributionCard.jsx";
import WhyScoredPopover from "./WhyScoredPopover.jsx";
import PowerFlagSwimlane from "./PowerFlagSwimlane.jsx";
import { sortPowerFlagCopyTickers } from "./powerFlagHistoryMath.js";

const BRIEF_DIR = "/data/briefs/";
const MONO = "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace";
const INDEX_TKS = LEAD_INDEXES.map((x) => x.t);
const MACRO_PILL_TKS = ["VIXY", "UUP", "IBIT", "GLD", "SLV", "USO"];
const BARS30_TTL_MS = 2 * 60 * 1000;
const BARS30_ACTIVE_MAX = 120;
const safeUrl = (u) => (typeof u === "string" && /^https?:\/\//i.test(u) ? u : null);

function extractRecentHeadlines(payload, now = new Date()) {
  const raw = (payload?.news || [])
    .map((n) => ({
      title: n.title || n.headline || "",
      source: n.source || "",
      date: n.date || n.time || "",
      url: n.url || "",
    }))
    .filter((n) => n.title);
  return filterRecentHeadlines(raw, now, 14).slice(0, 2);
}

const BO_META = {
  ZANGER: { label: "🔥 ZNG", color: "#fbbf24", tip: "Dan Zanger Breakout: ZVR ≥ 2.0x, up ≥ +3%, CR ≥ 70%, within 10% of 52wH" },
  "SB4%": { label: "⚡ 4%", color: "#4ade80", tip: "Stockbee 4% Momentum Burst: up ≥ +4% on ≥ 1.0x volume, CR ≥ 60%" },
  "SB$": { label: "💵 $BO", color: "#38bdf8", tip: "Stockbee $ Breakout: up ≥ $0.90 (and ≥ +1.5%) on ≥ 1.2x volume, CR ≥ 60%" },
  QMAG: { label: "🚀 QMAG", color: "#c084fc", tip: "Qullamaggie Breakout: prior momentum leader + tight/EMA structure + ≥0.7x ADR thrust on ≥ 1.3x vol" },
};
const BO_KEYS = ["ZANGER", "SB4%", "SB$", "QMAG"];

const BASE_FILTERS = [
  ["all", "🌐", "All Universe", "#e2e8f0", "Entire ThemePulse universe (no base filter applied)"],
  ["core", "📈", ">50d Leaders", "#a78bfa", "Original base: Avg $vol ≥ $20M · above 50d SMA · RS ≥ 70 or Leading/Emerging tier/layer"],
  ["adr5liq", "💧", "ADR 5%+ Liq", "#fb923c", "Mkt cap > $100M · ADR > 5% · Avg vol (10D) > 500K · Price > 200d SMA · 1W $vol > $300M"],
];
const VALID_BASE_FILTERS = new Set(BASE_FILTERS.map(([k]) => k));

const PRESETS_STORAGE_KEY = "tp-brief-presets-v1";
const MOVERS_PAGE_CAP = 60;

// Red-tape / Intraday Relative Strength vs SPY: green stock outperforming SPY by >= 0.4x ADR (red SPY) or >= 0.5x ADR (green SPY)
function isRowVsSpy(r, spyChg) {
  if (!r || typeof r.chg !== "number" || !Number.isFinite(r.chg) || r.chg <= 0) return false;
  if (typeof spyChg !== "number" || !Number.isFinite(spyChg)) return false;
  const { spreadPct, impulseAdr } = computeIntradayRsImpulse(r.chg, spyChg, r.adr);
  if (spreadPct == null || impulseAdr == null) return false;
  return spyChg < 0
    ? (impulseAdr >= 0.4 || spreadPct >= 1.5)
    : (impulseAdr >= 0.5 || spreadPct >= 2.0);
}

function sanitizePresetConfig(raw, fallback = DEFAULT_GOTO_PRESET) {
  if (!raw || typeof raw !== "object") return fallback;
  return {
    catTab: VALID_CAT_TABS.has(raw.catTab) && raw.catTab !== "ext" ? raw.catTab : fallback.catTab,
    baseFilter: VALID_BASE_FILTERS.has(raw.baseFilter) ? raw.baseFilter : fallback.baseFilter,
    boFilter: BO_KEYS.includes(raw.boFilter) ? raw.boFilter : null,
    only9M: Boolean(raw.only9M),
    onlyOrh: Boolean(raw.onlyOrh),
    only30m: Boolean(raw.only30m),
    onlyRvolBull: Boolean(raw.onlyRvolBull),
    onlyRvolBear: Boolean(raw.onlyRvolBear),
    onlyLockIn: Boolean(raw.onlyLockIn),
    onlyNear52w: raw.onlyNear52w == null ? fallback.onlyNear52w : Boolean(raw.onlyNear52w),
    onlyFresh: raw.onlyFresh == null ? fallback.onlyFresh : Boolean(raw.onlyFresh),
    onlyEmaStack: Boolean(raw.onlyEmaStack),
    onlyEarly: Boolean(raw.onlyEarly),
    onlyPullback: Boolean(raw.onlyPullback),
    only2dt: Boolean(raw.only2dt),
    only8w: Boolean(raw.only8w),
    onlyVsSpy: Boolean(raw.onlyVsSpy),
    onlyPp: Boolean(raw.onlyPp),
    onlyConfluence: Boolean(raw.onlyConfluence),
    onlyPowerFlag: Boolean(raw.onlyPowerFlag),
    minDollarVol: typeof raw.minDollarVol === "number" && Number.isFinite(raw.minDollarVol) && raw.minDollarVol >= 0 ? raw.minDollarVol : fallback.minDollarVol,
    noHealth: raw.noHealth == null ? fallback.noHealth : Boolean(raw.noHealth),
    themeFilter: typeof raw.themeFilter === "string" && raw.themeFilter ? raw.themeFilter : null,
    excludedThemes: Array.isArray(raw.excludedThemes)
      ? raw.excludedThemes.filter((x) => typeof x === "string" && x)
      : fallback.excludedThemes,
    minAdr: raw.minAdr === null ? null : (typeof raw.minAdr === "number" && Number.isFinite(raw.minAdr) ? raw.minAdr : fallback.minAdr),
    minZvr: typeof raw.minZvr === "number" && Number.isFinite(raw.minZvr) ? raw.minZvr : 1.0,
    minRs: typeof raw.minRs === "number" && Number.isFinite(raw.minRs) ? raw.minRs : 0,
    epsOnly: Boolean(raw.epsOnly),
    cleanOnly: Boolean(raw.cleanOnly),
  };
}

function loadGotoPreset() {
  try {
    const raw = JSON.parse(localStorage.getItem(GOTO_STORAGE_KEY) || "null");
    return sanitizePresetConfig(raw, DEFAULT_GOTO_PRESET);
  } catch {
    return DEFAULT_GOTO_PRESET;
  }
}

function loadCustomPresets() {
  try {
    const raw = JSON.parse(localStorage.getItem(PRESETS_STORAGE_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((p) => p && typeof p.name === "string" && p.name.trim() && p.config && typeof p.config === "object")
      .slice(0, 10)
      .map((p, idx) => ({
        id: typeof p.id === "string" && p.id ? p.id : `custom-${idx + 1}`,
        name: p.name.trim().slice(0, 28),
        config: sanitizePresetConfig(p.config, { ...DEFAULT_GOTO_PRESET, excludedThemes: [] }),
      }));
  } catch {
    return [];
  }
}

function sameStringSet(setA, arrB) {
  const b = new Set(arrB || []);
  if (setA.size !== b.size) return false;
  for (const x of setA) if (!b.has(x)) return false;
  return true;
}

function matchesPreset(cur, target) {
  if (!cur || !target) return false;
  return (
    cur.catTab === target.catTab &&
    cur.baseFilter === target.baseFilter &&
    cur.boFilter === target.boFilter &&
    cur.only9M === Boolean(target.only9M) &&
    cur.onlyOrh === Boolean(target.onlyOrh) &&
    cur.only30m === Boolean(target.only30m) &&
    cur.onlyRvolBull === Boolean(target.onlyRvolBull) &&
    cur.onlyRvolBear === Boolean(target.onlyRvolBear) &&
    cur.onlyLockIn === Boolean(target.onlyLockIn) &&
    cur.onlyNear52w === Boolean(target.onlyNear52w) &&
    cur.onlyFresh === Boolean(target.onlyFresh) &&
    cur.onlyEmaStack === Boolean(target.onlyEmaStack) &&
    cur.onlyEarly === Boolean(target.onlyEarly) &&
    cur.onlyPullback === Boolean(target.onlyPullback) &&
    cur.only2dt === Boolean(target.only2dt) &&
    cur.only8w === Boolean(target.only8w) &&
    cur.onlyVsSpy === Boolean(target.onlyVsSpy) &&
    cur.onlyPp === Boolean(target.onlyPp) &&
    cur.onlyConfluence === Boolean(target.onlyConfluence) &&
    cur.onlyPowerFlag === Boolean(target.onlyPowerFlag) &&
    cur.minDollarVol === (target.minDollarVol ?? 0) &&
    cur.noHealth === Boolean(target.noHealth) &&
    cur.themeFilter === (target.themeFilter ?? null) &&
    sameStringSet(cur.excludedThemes, target.excludedThemes) &&
    cur.minAdr === (target.minAdr ?? null) &&
    cur.minZvr === (target.minZvr ?? 1.0) &&
    cur.minRs === (target.minRs ?? 0) &&
    cur.epsOnly === Boolean(target.epsOnly) &&
    cur.cleanOnly === Boolean(target.cleanOnly)
  );
}

const CAT_TABS = [
  ["bo", "🔥", "Breakouts", "#fbbf24", "Any of the 4 breakouts: Zanger, Stockbee 4%, Stockbee $, Qullamaggie"],
  ["zanger", "⚡", "All Movers", "#4ade80", "Any breakout OR ZVR ≥ 1.5x volume surge with strong close"],
  ["rsl", "🔵", "RS 🔵 Leaders", "#38bdf8", "RS 🔵 Group Leaders (RS ≥90, #1–#3 ATR Alpha, ≤2 ATR↓Hi) inside strong groups with ≥60% >50d & ≥2 🔵 peers (plus RS leading price)"],
  ["leaders", "⭐", "Core Leaders", "#f59e0b", "RS 90+ Tier Leaders in Leading theme layers"],
  ["all", "📋", "All Stocks", "#94a3b8", "Every stock matching the selected Base filter (including quiet consolidations)"],
  ["ext", "🌙", "Pre/Postmarket", "#c084fc", "Pre-market & after-hours movers with earnings flags and catalysts"],
];

const fmtPct = (v, dg = 1) =>
  typeof v === "number" && Number.isFinite(v) ? `${v > 0 ? "+" : ""}${v.toFixed(dg)}%` : "—";

const fmtVol = (v) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return "—";
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}K`;
  return String(Math.round(v));
};

function ZvrMeter({ zvr, A }) {
  if (zvr == null) return <span style={{ color: A.textMuted }}>—</span>;
  const pct = Math.min(100, Math.round((zvr / 3.5) * 100));
  const color = zvr >= 2.0 ? "#fbbf24" : zvr >= 1.5 ? A.green : A.textDim;
  return (
    <div title={`${zvr.toFixed(2)}x`} style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-end", gap: 2, minWidth: 34 }}>
      <span style={{ color, fontWeight: zvr >= 1.5 ? 800 : 500, fontFamily: MONO, fontSize: 10.5 }}>{zvr.toFixed(1)}x</span>
      <div style={{ width: 32, height: 3, borderRadius: 2, background: A.border, overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", background: color, borderRadius: 2 }} />
      </div>
    </div>
  );
}

function CrMeter({ cr, A }) {
  if (cr == null) return <span style={{ color: A.textMuted }}>—</span>;
  const color = cr >= 75 ? A.green : cr >= 60 ? A.cyan : cr >= 40 ? A.textDim : A.red;
  return (
    <div style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-end", gap: 2, minWidth: 28 }}>
      <span style={{ color, fontWeight: cr >= 70 ? 700 : 400, fontFamily: MONO, fontSize: 10.5 }}>{cr}%</span>
      <div style={{ width: 26, height: 3, borderRadius: 2, background: A.border, position: "relative" }}>
        <div style={{ position: "absolute", left: 0, top: 0, width: `${Math.max(4, Math.min(100, cr))}%`, height: "100%", background: color, borderRadius: 2 }} />
      </div>
    </div>
  );
}

const VALID_CAT_TABS = new Set(["bo", "zanger", "rsl", "leaders", "all", "ext"]);

export default function ZangerBriefSection({
  A,
  stockMap,
  tickerLayer = {},
  layers,
  themes,
  members = {},
  tiers,
  pipeline,
  indexQuotes,
  idxBars = {},
  portfolio = [],
  setPortfolio,
  watchlist = [],
  setWatchlist,
  onTicker,
  chartTicker,
  onLayer,
  onOpenMarketHealth,
  profiles: profilesProp = null,
  onOpenScannerTml = null,
}) {
  const [index, setIndex] = useState(null);
  const [sel, setSel] = useState(null);
  const [snap, setSnap] = useState(null);
  const [err, setErr] = useState(null);
  const [liveOn, setLiveOn] = useState(true);
  const { data: mq } = useMarketQuality(liveOn);
  const [gotoPreset, setGotoPreset] = useState(loadGotoPreset);
  const [customPresets, setCustomPresets] = useState(loadCustomPresets);
  const [presetsMenuOpen, setPresetsMenuOpen] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [presetToast, setPresetToast] = useState("");
  const presetsMenuRef = useRef(null);
  const [whyTicker, setWhyTicker] = useState(null);
  const [showAllMovers, setShowAllMovers] = useState(false);
  const [baseFilter, setBaseFilter] = useState(() => {
    try {
      const savedBase = localStorage.getItem("tp-brief-base");
      if (VALID_BASE_FILTERS.has(savedBase)) return savedBase;
      if (localStorage.getItem("tp-brief-cat") === "adr5liq") return "adr5liq";
    } catch { /* ignore */ }
    return loadGotoPreset().baseFilter;
  });
  const pickBaseFilter = (b) => {
    setBaseFilter(b);
    try { localStorage.setItem("tp-brief-base", b); } catch { /* ignore */ }
  };
  const [catTab, setCatTab] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-brief-cat");
      if (saved === "adr5liq") return "all";
      if (VALID_CAT_TABS.has(saved)) return saved;
    } catch { /* ignore */ }
    return loadGotoPreset().catTab;
  });
  const [boFilter, setBoFilter] = useState(() => loadGotoPreset().boFilter); // null | "ZANGER" | "SB4%" | "SB$" | "QMAG"
  const [only9M, setOnly9M] = useState(() => loadGotoPreset().only9M); // secondary filter: day share volume >= 8.9M
  const [onlyOrh, setOnlyOrh] = useState(() => loadGotoPreset().onlyOrh); // secondary filter: 30m Opening Range High breakout
  const [only30m, setOnly30m] = useState(() => loadGotoPreset().only30m); // secondary filter: triggered 30-Minute Pivot
  const [onlyRvolBull, setOnlyRvolBull] = useState(() => loadGotoPreset().onlyRvolBull); // secondary filter: 30m RVol@T high Cum %ile + green 2x-4x bars
  const [onlyRvolBear, setOnlyRvolBear] = useState(() => loadGotoPreset().onlyRvolBear); // secondary filter: 30m RVol@T high Cum %ile + red 2x-4x bars
  const [onlyLockIn, setOnlyLockIn] = useState(() => loadGotoPreset().onlyLockIn); // 5-rule mechanical Lock-In breakout filter (CR>=75%, ZVR 1.3-8x, Chg>=3%, 2+ BO or ZANGER/QMAG)
  const [onlyNear52w, setOnlyNear52w] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-brief-near52w");
      if (saved === "1" || saved === "0") return saved === "1";
    } catch { /* ignore */ }
    return loadGotoPreset().onlyNear52w;
  }); // secondary filter: within 15% of 52-week high
  const toggleNear52w = () => {
    setOnlyNear52w((prev) => {
      const next = !prev;
      try { localStorage.setItem("tp-brief-near52w", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };
  const [onlyFresh, setOnlyFresh] = useState(() => loadGotoPreset().onlyFresh); // buy-zone: near/above 20d SMA & <= 2x ADR above 20d
  const [onlyEmaStack, setOnlyEmaStack] = useState(() => loadGotoPreset().onlyEmaStack); // bullish 8 > 20 > 50 EMA stack
  const [onlyEarly, setOnlyEarly] = useState(() => loadGotoPreset().onlyEarly); // early wake-up (green/above open, <= 1.15x ADR)
  const [onlyPullback, setOnlyPullback] = useState(() => loadGotoPreset().onlyPullback); // 50d/8w pullback below 20d SMA with dry volume
  const [only2dt, setOnly2dt] = useState(() => Boolean(loadGotoPreset().only2dt)); // 2-Day Tight coil
  const [only8w, setOnly8w] = useState(() => Boolean(loadGotoPreset().only8w)); // 8-Week MA touch / support
  const [onlyVsSpy, setOnlyVsSpy] = useState(() => Boolean(loadGotoPreset().onlyVsSpy)); // Red-tape / intraday outperformance vs SPY
  const [onlyPp, setOnlyPp] = useState(() => loadGotoPreset().onlyPp); // >= 2 pocket pivots in last 30 sessions
  const [onlyConfluence, setOnlyConfluence] = useState(() => Boolean(loadGotoPreset().onlyConfluence)); // dual-engine Theme Tail-Wind x Breakout/Setup confluence
  const [onlyPowerFlag, setOnlyPowerFlag] = useState(() => Boolean(loadGotoPreset().onlyPowerFlag)); // Next-BB Power Flags (DNA A/A+ + 2DT/Antic/tight flag or live BO)
  const [onlyWatchlist, setOnlyWatchlist] = useState(false); // top-level filter to user's Watchlist stalking list
  const [minDollarVol, setMinDollarVol] = useState(() => loadGotoPreset().minDollarVol); // 0 | 20e6 | 50e6 | 100e6
  const [bars30Map, setBars30Map] = useState({});
  const [bars30Loading, setBars30Loading] = useState(false);
  const [bars30Tick, setBars30Tick] = useState(0);
  const [bars1dMap, setBars1dMap] = useState({});
  const [themeFilter, setThemeFilter] = useState(() => loadGotoPreset().themeFilter);
  const [layerFilter, setLayerFilter] = useState(null); // live surging layer key filter (bypasses preset caps on click)
  const [excludedThemes, setExcludedThemes] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-excluded-themes");
      if (saved != null) {
        const raw = JSON.parse(saved);
        return new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === "string" && x) : []);
      }
    } catch { /* ignore */ }
    return new Set(loadGotoPreset().excludedThemes);
  });
  const [themesMenuOpen, setThemesMenuOpen] = useState(false);
  const [themeSearch, setThemeSearch] = useState("");
  const themesMenuRef = useRef(null);
  const saveExcludedThemes = (nextSet) => {
    setExcludedThemes(nextSet);
    try { localStorage.setItem("tp-excluded-themes", JSON.stringify([...nextSet])); } catch { /* ignore */ }
  };
  const toggleExcludedTheme = (name) => {
    const next = new Set(excludedThemes);
    if (next.has(name)) next.delete(name);
    else {
      next.add(name);
      if (themeFilter === name) setThemeFilter(null);
    }
    saveExcludedThemes(next);
  };
  useEffect(() => {
    if (!themesMenuOpen) return undefined;
    const onDown = (e) => {
      if (themesMenuRef.current && !themesMenuRef.current.contains(e.target)) {
        setThemesMenuOpen(false);
      }
    };
    const onKey = (e) => {
      if (e.key === "Escape") setThemesMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [themesMenuOpen]);
  const [minZvr, setMinZvr] = useState(() => loadGotoPreset().minZvr);
  const [minRs, setMinRs] = useState(() => loadGotoPreset().minRs);
  const [minAdr, setMinAdr] = useState(() => loadGotoPreset().minAdr);
  const [noHealth, setNoHealth] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-no-health") ?? localStorage.getItem("tp-no-bio");
      if (saved === "1" || saved === "0") return saved === "1";
    } catch { /* ignore */ }
    return loadGotoPreset().noHealth;
  });
  const toggleNoHealth = () => {
    setNoHealth((prev) => {
      const next = !prev;
      try { localStorage.setItem("tp-no-health", next ? "1" : "0"); } catch { /* ignore */ }
      try { window.dispatchEvent(new CustomEvent("tp-no-health", { detail: next })); } catch { /* ignore */ }
      return next;
    });
  };
  useEffect(() => {
    const onSync = (e) => setNoHealth(Boolean(e?.detail));
    window.addEventListener("tp-no-health", onSync);
    return () => window.removeEventListener("tp-no-health", onSync);
  }, []);
  const [epsOnly, setEpsOnly] = useState(() => loadGotoPreset().epsOnly);
  const [cleanOnly, setCleanOnly] = useState(() => loadGotoPreset().cleanOnly);
  const [instOnly, setInstOnly] = useState(() => {
    try {
      return localStorage.getItem("tp-zanger-inst10b") === "1";
    } catch {
      return false;
    }
  });
  const toggleInstOnly = () => {
    setInstOnly((prev) => {
      const next = !prev;
      try { localStorage.setItem("tp-zanger-inst10b", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [moreControlsOpen, setMoreControlsOpen] = useState(() => {
    try { return localStorage.getItem("tp-zanger-more-controls") === "1"; } catch { return false; }
  });
  const toggleMoreControls = () => {
    setMoreControlsOpen((prev) => {
      const next = !prev;
      try { localStorage.setItem("tp-zanger-more-controls", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };
  const [fullMetrics, setFullMetrics] = useState(() => {
    try { return localStorage.getItem("tp-movers-full-metrics-v2") === "1"; } catch { return false; }
  });
  const [rankModal, setRankModal] = useState(null);
  const openThemeRankModal = (m, tl, tab = "peers") => {
    const layerKey = tl?.themeId && tl?.name ? `${tl.themeId}::${tl.name}` : (m.layer || tl?.name || null);
    const group = stockMap?.[m.ticker]?.industry || null;
    setRankModal({
      ticker: m.ticker,
      group,
      layerKey,
      tab,
      peerScope: "layer",
    });
  };
  const toggleFullMetrics = () => {
    setFullMetrics((v) => {
      const next = !v;
      try { localStorage.setItem("tp-movers-full-metrics-v2", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };

  const flashPresetToast = (msg) => {
    setPresetToast(msg);
    setTimeout(() => setPresetToast(""), 1800);
  };

  useEffect(() => {
    if (!presetsMenuOpen) return undefined;
    const onDown = (e) => {
      if (presetsMenuRef.current && !presetsMenuRef.current.contains(e.target)) {
        setPresetsMenuOpen(false);
      }
    };
    const onKey = (e) => {
      if (e.key === "Escape") setPresetsMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [presetsMenuOpen]);

  const applyGotoPreset = (preset = gotoPreset) => {
    setCatTab(preset.catTab);
    setBaseFilter(preset.baseFilter);
    setBoFilter(preset.boFilter);
    setOnly9M(preset.only9M);
    setOnlyOrh(preset.onlyOrh);
    setOnly30m(preset.only30m);
    setOnlyRvolBull(Boolean(preset.onlyRvolBull));
    setOnlyRvolBear(Boolean(preset.onlyRvolBear));
    setOnlyLockIn(Boolean(preset.onlyLockIn));
    setOnlyNear52w(preset.onlyNear52w);
    setOnlyFresh(Boolean(preset.onlyFresh));
    setOnlyEmaStack(Boolean(preset.onlyEmaStack));
    setOnlyEarly(Boolean(preset.onlyEarly));
    setOnlyPullback(Boolean(preset.onlyPullback));
    setOnly2dt(Boolean(preset.only2dt));
    setOnly8w(Boolean(preset.only8w));
    setOnlyVsSpy(Boolean(preset.onlyVsSpy));
    setOnlyPp(Boolean(preset.onlyPp));
    setOnlyConfluence(Boolean(preset.onlyConfluence));
    setOnlyPowerFlag(Boolean(preset.onlyPowerFlag));
    setOnlyWatchlist(false);
    setMinDollarVol(preset.minDollarVol ?? 0);
    setNoHealth(preset.noHealth);
    setThemeFilter(preset.themeFilter);
    setLayerFilter(null);
    saveExcludedThemes(new Set(preset.excludedThemes || []));
    setMinAdr(preset.minAdr);
    setMinZvr(preset.minZvr);
    setMinRs(preset.minRs);
    setEpsOnly(preset.epsOnly);
    setCleanOnly(preset.cleanOnly);
    setMoverSort(preset.defaultSort || { k: "aplus", d: -1 });
    setShowAllMovers(false);
    try {
      localStorage.setItem("tp-brief-cat", preset.catTab);
      localStorage.setItem("tp-brief-base", preset.baseFilter);
      localStorage.setItem("tp-brief-near52w", preset.onlyNear52w ? "1" : "0");
      localStorage.setItem("tp-no-health", preset.noHealth ? "1" : "0");
      window.dispatchEvent(new CustomEvent("tp-no-health", { detail: preset.noHealth }));
    } catch { /* ignore */ }
  };

  const getCurrentFilterConfig = () => ({
    catTab: catTab === "ext" ? "all" : catTab,
    baseFilter,
    boFilter,
    only9M,
    onlyOrh,
    only30m,
    onlyRvolBull,
    onlyRvolBear,
    onlyLockIn,
    onlyNear52w,
    onlyFresh,
    onlyEmaStack,
    onlyEarly,
    onlyPullback,
    only2dt,
    only8w,
    onlyVsSpy,
    onlyPp,
    onlyConfluence,
    onlyPowerFlag,
    minDollarVol,
    noHealth,
    themeFilter,
    excludedThemes: [...excludedThemes],
    minAdr,
    minZvr,
    minRs,
    epsOnly,
    cleanOnly,
  });

  const saveCurrentAsGoto = () => {
    const next = getCurrentFilterConfig();
    setGotoPreset(next);
    try { localStorage.setItem(GOTO_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    setPresetsMenuOpen(false);
    flashPresetToast("★ Go-To Saved ✓");
  };

  const persistCustomPresets = (nextList) => {
    setCustomPresets(nextList);
    try { localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(nextList)); } catch { /* ignore */ }
  };

  const saveCustomPreset = (rawName) => {
    const trimmed = String(rawName || "").trim().slice(0, 28);
    const name = trimmed || `Custom ${customPresets.length + 1}`;
    const config = getCurrentFilterConfig();
    const existingIdx = customPresets.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
    let nextList;
    if (existingIdx >= 0) {
      nextList = customPresets.map((p, i) => (i === existingIdx ? { ...p, name, config } : p));
    } else {
      const id = `custom-${Date.now().toString(36)}`;
      nextList = [...customPresets.slice(0, 9), { id, name, config }];
    }
    persistCustomPresets(nextList);
    setPresetNameDraft("");
    setPresetsMenuOpen(false);
    flashPresetToast(`Saved "${name}" ✓`);
  };

  const deleteCustomPreset = (id) => {
    persistCustomPresets(customPresets.filter((p) => p.id !== id));
  };

  const currentFilterState = useMemo(() => ({
    catTab,
    baseFilter,
    boFilter,
    only9M,
    onlyOrh,
    only30m,
    onlyRvolBull,
    onlyRvolBear,
    onlyLockIn,
    onlyNear52w,
    onlyFresh,
    onlyEmaStack,
    onlyEarly,
    onlyPullback,
    only2dt,
    only8w,
    onlyVsSpy,
    onlyPp,
    onlyConfluence,
    onlyPowerFlag,
    minDollarVol,
    noHealth,
    themeFilter,
    excludedThemes,
    minAdr,
    minZvr,
    minRs,
    epsOnly,
    cleanOnly,
  }), [
    catTab, baseFilter, boFilter, only9M, onlyOrh, only30m, onlyRvolBull, onlyRvolBear, onlyLockIn, onlyNear52w,
    onlyFresh, onlyEmaStack, onlyEarly, onlyPullback, only2dt, only8w, onlyVsSpy, onlyPp, onlyConfluence, onlyPowerFlag, minDollarVol,
    noHealth, themeFilter, excludedThemes, minAdr, minZvr, minRs, epsOnly, cleanOnly,
  ]);

  const isGotoActive = useMemo(
    () => matchesPreset(currentFilterState, gotoPreset),
    [currentFilterState, gotoPreset]
  );
  const isAllPresetActive = useMemo(
    () => matchesPreset(currentFilterState, ALL_PRESET),
    [currentFilterState]
  );
  const isEarlyPresetActive = useMemo(
    () => matchesPreset(currentFilterState, EARLY_PRESET),
    [currentFilterState]
  );
  const isPullbackPresetActive = useMemo(
    () => matchesPreset(currentFilterState, PULLBACK_PRESET),
    [currentFilterState]
  );
  const isBreakoutsPresetActive = useMemo(
    () => matchesPreset(currentFilterState, BREAKOUTS_PRESET),
    [currentFilterState]
  );
  const isTightBasesPresetActive = useMemo(
    () => matchesPreset(currentFilterState, TIGHT_BASES_PRESET),
    [currentFilterState]
  );
  const isConfluencePresetActive = useMemo(
    () => matchesPreset(currentFilterState, CONFLUENCE_PRESET),
    [currentFilterState]
  );
  const isPowerFlagsPresetActive = useMemo(
    () => matchesPreset(currentFilterState, POWER_FLAGS_PRESET),
    [currentFilterState]
  );
  const isTodaysBestActive = useMemo(
    () => matchesPreset(currentFilterState, TODAYS_BEST_PRESET),
    [currentFilterState]
  );
  const activeCustomPresetId = useMemo(
    () => customPresets.find((p) => matchesPreset(currentFilterState, p.config))?.id || null,
    [currentFilterState, customPresets]
  );

  // Support bookmarkable URL hotlinks (?preset=best|goto|pullback|early|tight|breakouts|confluence|all or #goto)
  useEffect(() => {
    try {
      const qs = new URLSearchParams(window.location.search);
      const pKey = (qs.get("preset") || "").trim().toLowerCase();
      const targetPreset = pKey === "best" || pKey === "today" || pKey === "todays-best"
        ? TODAYS_BEST_PRESET
        : pKey === "goto" || window.location.hash === "#goto"
        ? loadGotoPreset()
        : pKey === "pullback"
          ? PULLBACK_PRESET
          : pKey === "early"
            ? EARLY_PRESET
            : pKey === "tight" || pKey === "tight-bases"
              ? TIGHT_BASES_PRESET
              : pKey === "breakouts" || pKey === "bo"
                ? BREAKOUTS_PRESET
                : pKey === "confluence" || pKey === "conf"
                  ? CONFLUENCE_PRESET
                  : pKey === "power-flags" || pKey === "powerflags" || pKey === "pf"
                    ? POWER_FLAGS_PRESET
                    : pKey === "all"
                    ? ALL_PRESET
                    : null;
      if (targetPreset) {
        applyGotoPreset(targetPreset);
        setTimeout(() => {
          document.getElementById("sec-breakouts")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 120);
      }
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [extrasOpen, setExtrasOpen] = useState(() => {
    try {
      return localStorage.getItem("tp-brief-extras-open") === "1";
    } catch {
      return false;
    }
  });
  const toggleExtras = () => {
    setExtrasOpen((prev) => {
      const next = !prev;
      try { localStorage.setItem("tp-brief-extras-open", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };
  const DEFAULT_BLEND_COLS = ["zvr", "cr", "rs", "factorScore"];
  const BLEND_COL_LABELS = {
    zvr: "ZVR",
    cr: "CR",
    chg: "Chg%",
    fromOpen: "Opn%",
    thrust: "Thrust",
    factorScore: "Score",
    rs: "RS",
    layerRs: "Lyr RS",
    aplus: "A+",
    roc2: "ROC²",
    adr: "ADR",
    vsSpy: "vsSPY",
    eps: "EPS",
    off52: "52wH",
  };
  const [moverSort, setMoverSort] = useState({ k: "factorScore", d: -1, chain: [] });
  const [blendCols, setBlendCols] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-movers-blend-cols-v1");
      if (saved != null) {
        const arr = JSON.parse(saved);
        if (Array.isArray(arr)) {
          return arr.filter((k) => typeof k === "string" && Object.prototype.hasOwnProperty.call(BLEND_COL_LABELS, k));
        }
      }
    } catch { /* ignore */ }
    return DEFAULT_BLEND_COLS;
  });
  useEffect(() => {
    try {
      localStorage.setItem("tp-movers-blend-cols-v1", JSON.stringify(blendCols));
    } catch { /* ignore */ }
  }, [blendCols]);
  const [pinnedOrder, setPinnedOrder] = useState(null);
  const sortFilterSig = `${moverSort.k}|${moverSort.d}|${(moverSort.chain || []).map((c) => `${c.k}:${c.d}`).join(",")}|${blendCols.join(",")}|${catTab}|${baseFilter}|${boFilter || ""}|${instOnly ? 1 : 0}|${noHealth ? 1 : 0}|${themeFilter || ""}|${layerFilter || ""}|${onlyNear52w ? 1 : 0}|${onlyFresh ? 1 : 0}|${onlyEmaStack ? 1 : 0}|${onlyEarly ? 1 : 0}|${onlyPullback ? 1 : 0}|${only2dt ? 1 : 0}|${only8w ? 1 : 0}|${onlyLockIn ? 1 : 0}|${onlyOrh ? 1 : 0}|${only30m ? 1 : 0}|${onlyConfluence ? 1 : 0}|${onlyPowerFlag ? 1 : 0}|${onlyWatchlist ? 1 : 0}|${minZvr}|${minRs}|${minAdr ?? ""}|${minDollarVol}`;
  useEffect(() => {
    setPinnedOrder(null);
  }, [sortFilterSig]);
  const toggleBlendMode = () => {
    setBlendCols((prev) => (prev.length > 0 ? [] : DEFAULT_BLEND_COLS));
  };
  const [flowSort, setFlowSort] = useState({ k: "avgChg", d: -1 });
  const [liveNews, setLiveNews] = useState({});
  const [tapeOpen, setTapeOpen] = useState(false);
  const flags = useFlags();
  const flaggedTickers = useMemo(
    () => Object.entries(flags || {}).filter(([, v]) => v?.c).map(([t]) => t),
    [flags]
  );
  const profiles = useRvolProfiles();

  const openBreadthChart = () => {
    onOpenMarketHealth?.();
  };

  const pfSet = useMemo(() => new Set(portfolio || []), [portfolio]);
  const wlSet = useMemo(() => new Set(watchlist || []), [watchlist]);
  const rsRot = useJson("/data/rs_rotation.json");
  const oneilGauge = useMemo(
    () => computeMarketTopGauge(Object.values(stockMap || {})),
    [stockMap]
  );
  const toggleList = (t, target) => {
    const setter = target === "pf" ? setPortfolio : setWatchlist;
    if (!setter) return;
    setter((prev) => ((prev || []).includes(t) ? prev.filter((x) => x !== t) : [...(prev || []), t]));
  };

  useEffect(() => {
    let live = true;
    fetch(`${BRIEF_DIR}zanger-index.json?t=${Date.now()}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((ix) => {
        if (!live) return;
        const list = Array.isArray(ix?.briefs) ? ix.briefs : [];
        setIndex(list);
        setSel(list[0]?.file || ix?.latest || "zanger-latest.json");
      })
      .catch(() => {
        if (!live) return;
        setIndex([]);
        setSel("zanger-latest.json");
      });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!sel || !/^zanger-[a-z0-9_-]+\.json$/i.test(sel)) return;
    let live = true;
    const isLatest = !index?.length || index[0]?.file === sel || sel === "zanger-latest.json";
    setLiveOn(isLatest);
    fetch(`${BRIEF_DIR}${sel}?t=${Date.now()}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => { if (live) { setSnap(d); setErr(null); } })
      .catch(() => { if (live) setErr("No Zanger briefing published yet."); });
    return () => { live = false; };
  }, [sel, index]);

  // Entire active ThemePulse universe (no hidden base filter — users pick Base via pills)
  const poolTickers = useMemo(() => {
    const out = [];
    for (const [t, s] of Object.entries(stockMap || {})) {
      if (!s?.ticker || !(s.close > 0) || pinReason(s)) continue;
      out.push(t);
    }
    return out;
  }, [stockMap]);

  // Narrow 60s live quote polling to tradeable/relevant tickers (liquid >= $5 & $10M+ avg $vol,
  // or personal lists / snapshot movers / RSL / DE-ready / PEG setups).
  const livePoolTickers = useMemo(() => {
    const out = [];
    for (const t of poolTickers) {
      const s = stockMap?.[t];
      if (!s) continue;
      const px = s.close ?? s.price ?? 0;
      const adv = s.avg_dollar_vol_raw ?? 0;
      if (
        (px >= 5 && adv >= 10e6) ||
        Boolean(s.rsl) ||
        s.rsl_hi_ago === 0 ||
        Boolean(s.de_ready) ||
        s.peg_score != null
      ) {
        out.push(t);
      }
    }
    return out;
  }, [poolTickers, stockMap]);

  const snapMoverTickers = useMemo(() => {
    if (!snap) return [];
    return [
      ...(snap.zangerMovers || []).map((m) => m?.ticker),
      ...(snap.onDeckRsl || []).map((m) => m?.ticker),
      ...(snap.leaderDamage?.damagedLeaders || []).map((m) => m?.ticker),
      ...(snap.epMovers || []).map((m) => m?.ticker),
    ].filter(Boolean);
  }, [snap]);

  const quoteTickers = useMemo(
    () => (liveOn
      ? [...new Set([
          ...INDEX_TKS,
          ...MACRO_PILL_TKS,
          ...livePoolTickers,
          ...snapMoverTickers,
          ...(portfolio || []),
          ...(watchlist || []),
          ...flaggedTickers,
        ].filter(Boolean))]
      : []),
    [liveOn, livePoolTickers, snapMoverTickers, portfolio, watchlist, flaggedTickers]
  );
  const { quotes, at } = useScanQuotes(quoteTickers, liveOn && quoteTickers.length > 0);
  const spyChg = useMemo(() => {
    const qSpy = liveOn ? (quotes.get("SPY") || indexQuotes?.get?.("SPY") || null) : null;
    const raw = qSpy?.change ?? stockMap?.SPY?.change_pct ?? snap?.market?.indices?.find((x) => x?.ticker === "SPY")?.change ?? null;
    return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
  }, [liveOn, quotes, indexQuotes, stockMap, snap]);

  const extMeta = useMemo(() => {
    const pmSnap = pipeline?.last_pm || (pipeline?.pm_sip_movers?.length || pipeline?.pm_earnings_movers?.length
      ? { session: null, earnings: pipeline.pm_earnings_movers, movers: pipeline.pm_sip_movers, top: pipeline.pm_top_movers } : null);
    const ahSnap = pipeline?.last_ah || (pipeline?.ah_sip_movers?.length || pipeline?.ah_earnings_movers?.length
      ? { session: null, earnings: pipeline.ah_earnings_movers, movers: pipeline.ah_sip_movers, top: pipeline.ah_top_movers } : null);
    const pm = extRows(pmSnap, stockMap, tickerLayer, true);
    const ah = extRows(ahSnap, stockMap, tickerLayer, true);
    const tickers = [...new Set([...pm.map((r) => r.t), ...ah.map((r) => r.t)])];
    return { count: tickers.length, pmCount: pm.length, ahCount: ah.length, tickers, tickerSet: new Set(tickers) };
  }, [pipeline, stockMap, tickerLayer]);

  // Live recomputation across the entire ThemePulse universe (Base filters applied via pills)
  const liveComputed = useMemo(() => {
    if (!poolTickers.length) return null;
    const hasLiveQuotes = Boolean(liveOn && quotes && quotes.size > 0);
    if (liveOn && !hasLiveQuotes && snap) return null;
    const now = new Date();
    const snapNewSet = new Set((snap?.zangerMovers || []).filter((m) => m.isNew).map((m) => m.ticker));
    const scored = [];
    for (const t of poolTickers) {
      const s = stockMap?.[t];
      if (!s) continue;
      const q = hasLiveQuotes ? (quotes.get(t) || null) : null;
      const layer = tickerLayer?.[t] || null;
      const tier = tiers?.leaders?.has(t) ? "lead" : tiers?.emerging?.has(t) ? "emerg" : null;
      const res = scoreZangerCandidate({ s, q, layer, tier, profiles, now, unfiltered: true });
      if (res) {
        res.inAdr5Liq = Boolean(evalScanHits(s, q, res.zvr)?.adr5liq);
        if (snapNewSet.has(t)) res.isNew = true;
        scored.push(res);
      }
    }

    const coreScored = scored.filter((r) => r.inCoreBase);
    const movers = coreScored
      .filter((r) => r.qualifiesZanger)
      .sort(
        (a, b) =>
          Number(Boolean(b.isNew)) - Number(Boolean(a.isNew)) ||
          (b.breakoutTypes?.length || 0) - (a.breakoutTypes?.length || 0) ||
          b.score - a.score
      )
      .slice(0, 25);

    const boByTheme = new Map();
    for (const m of movers) {
      if (m.isBreakout && m.theme && m.theme !== "—") {
        boByTheme.set(m.theme, (boByTheme.get(m.theme) || 0) + 1);
      }
    }
    const buckets = new Map();
    for (const [tk, s] of Object.entries(stockMap || {})) {
      if ((s.avg_dollar_vol_raw ?? 0) < 20e6) continue;
      const theme = tickerLayer?.[tk]?.theme;
      if (!theme) continue;
      const q = hasLiveQuotes ? quotes.get(tk) : null;
      const chg = q?.change ?? s.change_pct;
      if (chg == null || !Number.isFinite(chg)) continue;
      let b = buckets.get(theme);
      if (!b) { b = { theme, sum: 0, count: 0, green: 0 }; buckets.set(theme, b); }
      b.sum += chg;
      b.count++;
      if (chg > 0) b.green++;
    }
    const flowRows = [...buckets.values()]
      .filter((b) => b.count >= 4)
      .map((b) => ({
        theme: b.theme,
        avgChg: Math.round((b.sum / b.count) * 100) / 100,
        pctGreen: Math.round((b.green / b.count) * 100),
        count: b.count,
        breakouts: boByTheme.get(b.theme) || 0,
      }))
      .sort((a, b) => b.avgChg - a.avgChg);

    const damagedLeaders = coreScored
      .filter((r) => {
        if (r.rs < 90 && r.tier !== "lead") return false;
        if (r.chg == null || r.chg > -3.0) return false;
        return (r.zvr != null && r.zvr >= 1.5) || (r.cr != null && r.cr <= 30) || r.chg <= -4.5;
      })
      .sort((a, b) => a.chg - b.chg || (b.zvr ?? 0) - (a.zvr ?? 0))
      .slice(0, 8);

    const onDeck = coreScored
      .filter((r) => r.rsl && !r.isBreakout && r.rs >= 85)
      .sort((a, b) => b.rs - a.rs || (b.off52 ?? -99) - (a.off52 ?? -99))
      .slice(0, 8);

    return {
      isLive: hasLiveQuotes,
      allScored: scored,
      movers,
      themeFlow: {
        hottest: flowRows.slice(0, 5),
        coldest: flowRows.length > 5 ? flowRows.slice(-3).reverse() : [],
      },
      damagedLeaders,
      onDeck,
    };
  }, [liveOn, quotes, poolTickers, stockMap, tickerLayer, tiers, profiles, snap]);

  // Live intraday layer rotation heat (recomputes on every 60s quote poll)
  const liveLayerHeat = useMemo(() => {
    if (!layers?.length) return { byKey: new Map(), rows: [], surging: [] };
    const zvrByTicker = new Map();
    const breakoutSet = new Set();
    for (const r of liveComputed?.allScored || []) {
      if (r?.ticker) {
        if (typeof r.zvr === "number" && Number.isFinite(r.zvr) && r.zvr > 0) zvrByTicker.set(r.ticker, r.zvr);
        if (r.isBreakout) breakoutSet.add(r.ticker);
      }
    }
    const isLiveNow = Boolean(liveOn && quotes && quotes.size > 0);
    return computeLiveLayerHeat(layers, members, stockMap, {
      quotes: isLiveNow ? quotes : null,
      zvrByTicker,
      breakoutSet,
      spyChg,
      isLive: isLiveNow,
      volFrac: isLiveNow ? sessionElapsedFrac() : 1,
      excludeLayer: noHealth
        ? (l) => isHealthcareItem({ theme: l.theme, themeId: l.themeId, layer: l.name })
        : null,
    });
  }, [layers, members, stockMap, liveComputed, liveOn, quotes, spyChg, noHealth]);
  const surgingLayersTop = useMemo(() => liveLayerHeat.surging.slice(0, 8), [liveLayerHeat]);

  // Live Dual-Engine Confluence Scan (Theme/Layer Tail-Wind × Breakout/Setup Engine),
  // updated automatically on every 60s live quote refresh.
  const confluenceScan = useMemo(() => {
    const scored = liveComputed?.allScored;
    if (!scored?.length && (!stockMap || !Object.keys(stockMap).length)) {
      return { rows: [], clusters: [], counts: { dual: 0, apex: 0, high: 0, breakout: 0, coiled: 0, all: 0, rolloverExcluded: 0 } };
    }
    return buildConfluenceScan({
      stockMap,
      layers,
      tickerLayer,
      tiers,
      themes,
      allScored: scored?.length ? scored : null,
      opts: { excludeRollover: true, noHealth: false },
    });
  }, [liveComputed?.allScored, stockMap, layers, tickerLayer, tiers, themes]);

  const confluenceByTicker = useMemo(() => {
    const m = new Map();
    for (const r of confluenceScan.rows) m.set(r.t, r);
    return m;
  }, [confluenceScan.rows]);

  // Power Flags ("Next-BB" high-velocity DNA A/A+ tight flags & live breakouts)
  const powerFlagZvrMap = useMemo(() => {
    const m = new Map();
    for (const r of liveComputed?.allScored || []) {
      if (r?.ticker && typeof r.zvr === "number" && Number.isFinite(r.zvr)) {
        m.set(r.ticker, r.zvr);
      }
    }
    return m;
  }, [liveComputed?.allScored]);

  const powerFlagsList = useMemo(() => {
    if (!stockMap || !Object.keys(stockMap).length) return [];
    const spyLive = liveOn && quotes?.get("SPY")?.change != null ? quotes.get("SPY").change : null;
    return buildPowerFlagsList(stockMap, {
      quotes: liveOn && quotes?.size ? quotes : null,
      zvrByTicker: powerFlagZvrMap,
      spyChg: spyLive,
    });
  }, [stockMap, liveOn, quotes, powerFlagZvrMap]);

  const powerFlagByTicker = useMemo(() => {
    const m = new Map();
    for (const p of powerFlagsList) m.set(p.ticker, p);
    return m;
  }, [powerFlagsList]);

  const powerFlagsBoCount = useMemo(
    () => powerFlagsList.filter((p) => p.status === "BREAKING_OUT").length,
    [powerFlagsList]
  );

  const powerFlagsTvTickers = useMemo(
    () => sortPowerFlagCopyTickers(powerFlagsList),
    [powerFlagsList]
  );

  // Focused RS 🔵 × Group Leaders set (same Tier-1 engine as ATR Alpha Studio):
  // RS 🔵 Group Alphas (#1–#3, RS ≥90, ≤2 ATR↓Hi) inside strong groups with ≥60% >50d & ≥2 🔵 peers.
  const atrBlueDotSet = useMemo(() => {
    if (!stockMap || !Object.keys(stockMap).length) return new Set();
    const uni = buildAtrAlphaUniverse({ stockMap, layers, tickerLayer, lookback: "12m" });
    return new Set(uni.bluedot.map((r) => r.t));
  }, [stockMap, layers, tickerLayer]);

  // Institutional True Market Leaders ($10B+ MCap · $100M+ ADV · RS 90+ · >50d SMA · ≤15% off 52wH)
  const tmlInstSet = useMemo(() => {
    const out = new Set();
    const hasLive = Boolean(liveOn && quotes && quotes.size > 0);
    for (const [key, s] of Object.entries(stockMap || {})) {
      if (!s || !isOperatingEquity(s) || pinReason(s)) continue;
      const ticker = s.ticker || key;
      if (!ticker) continue;
      if ((s.market_cap_raw ?? 0) < 10e9) continue;
      if ((s.avg_dollar_vol_raw ?? 0) < 100e6) continue;
      if ((s.rs_rank ?? 0) < 90) continue;
      const q = hasLive ? (quotes.get(ticker) || null) : null;
      const px = q?.rthPrice ?? q?.price ?? s.px_live ?? s.close ?? s.price ?? null;
      const sma50Lvl =
        typeof s.sma50_lvl === "number" && Number.isFinite(s.sma50_lvl) && s.sma50_lvl > 0
          ? s.sma50_lvl
          : (typeof s.close === "number" && s.close > 0 && typeof s.sma50_pct === "number" && Number.isFinite(s.sma50_pct)
            ? s.close / (1 + s.sma50_pct / 100)
            : null);
      const sma50Pct =
        sma50Lvl && typeof px === "number" && px > 0
          ? ((px / sma50Lvl) - 1) * 100
          : (typeof s.sma50_pct === "number" && Number.isFinite(s.sma50_pct) ? s.sma50_pct : null);
      const above50 = sma50Pct != null ? sma50Pct > 0 : Boolean(s.above_50ma);
      if (!above50) continue;
      const hi52 = Math.max(
        typeof s.hi52_lvl === "number" && Number.isFinite(s.hi52_lvl) ? s.hi52_lvl : 0,
        typeof q?.yearHigh === "number" && Number.isFinite(q.yearHigh) ? q.yearHigh : 0
      ) || null;
      const off52 =
        hi52 && typeof px === "number" && px > 0
          ? ((px / hi52) - 1) * 100
          : (typeof s.off_52w_high === "number" && Number.isFinite(s.off_52w_high)
            ? s.off_52w_high
            : (typeof s.pct_from_high === "number" && Number.isFinite(s.pct_from_high) ? s.pct_from_high : null));
      if (off52 == null || off52 < -15) continue;
      out.add(ticker);
    }
    return out;
  }, [stockMap, liveOn, quotes]);

  // On-demand 30m OHLC scan: only fetches 30m bars when ORH, 30m, RVol↑, RVol↓, or Lock-In (Today's Best) is active
  // (up to 120 filtered stocks — 100% of the Go-To / Today's Best pool — with zero background fetch overhead).
  const pivot30Scan = useMemo(() => {
    if (catTab === "ext" || (!onlyOrh && !only30m && !onlyRvolBull && !onlyRvolBear && !onlyLockIn)) {
      return { key: "", total: 0, scanned: 0, cap: BARS30_ACTIVE_MAX };
    }
    const raw = liveComputed ? liveComputed.allScored : [...(snap?.zangerMovers || []), ...(snap?.onDeckRsl || [])];
    const pool = raw.filter((r) => {
      if (baseFilter === "core" && !(r.inCoreBase ?? true)) return false;
      if (baseFilter === "adr5liq" && !r.inAdr5Liq) return false;
      if (catTab === "bo" && !r.isBreakout) return false;
      if (catTab === "zanger" && !r.qualifiesZanger) return false;
      if (catTab === "rsl" && !(r.rsl || atrBlueDotSet.has(r.ticker))) return false;
      if (catTab === "leaders" && !(r.tier === "lead" && r.layerStatus === "lead")) return false;
      if (boFilter && !(r.breakoutTypes || []).includes(boFilter)) return false;
      if (only9M) {
        const v = r?.volume ?? stockMap?.[r?.ticker]?.volume ?? 0;
        if (!r?.is9M && v < 8_900_000) return false;
      }
      if (onlyNear52w && !(typeof r?.off52 === "number" && Number.isFinite(r.off52) && r.off52 >= -15)) return false;
      if (onlyFresh) {
        const s = stockMap?.[r.ticker];
        const fresh = r.isFresh ?? Boolean(s?.sma20_pct != null && s.sma20_pct >= -1.0 && (s.sma20_pct / Math.max(s.adr20 ?? s.adr_pct ?? 4, 1.5)) <= 2.0);
        if (!fresh) return false;
      }
      if (onlyEmaStack && !(r.emaStack ?? Boolean(stockMap?.[r.ticker]?.ema_stack))) return false;
      if (onlyEarly && !isRowEarlyWakeup(r)) return false;
      if (onlyPullback && !isRowPullback50(r, stockMap, tickerLayer)) return false;
      if (only2dt && !isRow2dt(r, stockMap)) return false;
      if (only8w && !isRow8w(r, stockMap)) return false;
      if (onlyLockIn && !isRowMechanicalLockIn(r)) return false;
      if (onlyVsSpy && !isRowVsSpy(r, spyChg)) return false;
      if (onlyPp && (r.ppCount ?? stockMap?.[r.ticker]?.pp_count_30d ?? 0) < 2) return false;
      if (onlyConfluence && !confluenceByTicker.get(r.ticker)?.isDualConfluence) return false;
      if (onlyPowerFlag && !powerFlagByTicker.has(r.ticker)) return false;
      if (minDollarVol > 0 && (r.avgDollarVol ?? stockMap?.[r.ticker]?.avg_dollar_vol_raw ?? 0) < minDollarVol) return false;
      if ((catTab === "zanger" || catTab === "bo" || catTab === "all") && minZvr > 1.0 && (r.zvr ?? 0) < minZvr) return false;
      if (minRs > 0 && (r.rs ?? 0) < minRs) return false;
      if (minAdr != null && (r.adr ?? -1) < minAdr) return false;
      if (noHealth && isHealthcareItem({
        theme: r.theme || tickerLayer?.[r.ticker]?.theme,
        themeId: tickerLayer?.[r.ticker]?.themeId,
        layer: r.layer || tickerLayer?.[r.ticker]?.name,
        sector: stockMap?.[r.ticker]?.sector,
        industry: stockMap?.[r.ticker]?.industry,
      })) return false;
      if (epsOnly && (r.eps ?? 0) < 50) return false;
      if (cleanOnly && ((r.layerFlags?.length ? r.layerFlags : tickerLayer?.[r.ticker]?.flags) || []).some(([k]) => k === "distrib" || k === "exiting")) return false;
      if (instOnly && !tmlInstSet.has(r.ticker) && (stockMap?.[r.ticker]?.market_cap_raw ?? 0) < 10e9) return false;
      if (excludedThemes.size > 0 && r.theme && excludedThemes.has(r.theme)) return false;
      if (themeFilter && r.theme !== themeFilter) return false;
      return true;
    });
    const cap = BARS30_ACTIVE_MAX;
    const bullRank = (r) => {
      const isGreen = (r.chg ?? 0) >= 0 ? 1 : 0;
      const z = typeof r.zvr === "number" && Number.isFinite(r.zvr) ? r.zvr : 0;
      const thr = stockThrust(r.chg, r.zvr, r.adr);
      const posThr = thr != null && thr > 0 ? thr : 0;
      return isGreen * 1000 + z * 25 + posThr * 10;
    };
    const bearRank = (r) => {
      const isRed = (r.chg ?? 0) <= 0 ? 1 : 0;
      const z = typeof r.zvr === "number" && Number.isFinite(r.zvr) ? r.zvr : 0;
      const thr = stockThrust(r.chg, r.zvr, r.adr);
      const negThr = thr != null && thr < 0 ? -thr : 0;
      return isRed * 1000 + z * 25 + negThr * 10;
    };
    let picked;
    if (onlyRvolBull && onlyRvolBear) {
      const half = Math.floor(cap / 2);
      const topBull = pool.slice().sort((a, b) => bullRank(b) - bullRank(a) || (b.rs ?? 0) - (a.rs ?? 0)).slice(0, half);
      const topBear = pool.slice().sort((a, b) => bearRank(b) - bearRank(a) || (b.rs ?? 0) - (a.rs ?? 0)).slice(0, cap - half);
      const seen = new Set();
      picked = [];
      for (const r of [...topBull, ...topBear]) {
        if (!seen.has(r.ticker)) {
          seen.add(r.ticker);
          picked.push(r);
        }
      }
      if (picked.length < cap) {
        const rest = pool
          .filter((r) => !seen.has(r.ticker))
          .sort((a, b) => (b.zvr ?? 0) - (a.zvr ?? 0) || (b.rs ?? 0) - (a.rs ?? 0));
        picked.push(...rest.slice(0, cap - picked.length));
      }
    } else if (onlyRvolBear && !onlyRvolBull) {
      picked = pool
        .slice()
        .sort((a, b) => bearRank(b) - bearRank(a) || (b.rs ?? 0) - (a.rs ?? 0))
        .slice(0, cap);
    } else if (onlyRvolBull && !onlyRvolBear) {
      picked = pool
        .slice()
        .sort((a, b) => bullRank(b) - bullRank(a) || (b.rs ?? 0) - (a.rs ?? 0))
        .slice(0, cap);
    } else {
      picked = pool
        .slice()
        .sort((a, b) => (stockThrust(b.chg, b.zvr, b.adr) ?? -999) - (stockThrust(a.chg, a.zvr, a.adr) ?? -999) || (b.rs ?? 0) - (a.rs ?? 0))
        .slice(0, cap);
    }
    return {
      key: picked.map((r) => r.ticker).join(","),
      total: pool.length,
      scanned: picked.length,
      cap,
    };
  }, [
    catTab,
    atrBlueDotSet,
    baseFilter,
    boFilter,
    only9M,
    onlyNear52w,
    onlyFresh,
    onlyEmaStack,
    onlyEarly,
    onlyPullback,
    only2dt,
    only8w,
    onlyLockIn,
    onlyVsSpy,
    onlyPp,
    onlyConfluence,
    confluenceByTicker,
    onlyPowerFlag,
    powerFlagByTicker,
    minDollarVol,
    onlyOrh,
    only30m,
    onlyRvolBull,
    onlyRvolBear,
    minZvr,
    minRs,
    minAdr,
    noHealth,
    epsOnly,
    cleanOnly,
    instOnly,
    tmlInstSet,
    excludedThemes,
    themeFilter,
    liveComputed,
    snap,
    stockMap,
    tickerLayer,
    spyChg,
  ]);
  const pivot30ScanKey = pivot30Scan.key;

  useEffect(() => {
    if (!liveOn) return undefined;
    const id = setInterval(() => {
      if (!document.hidden) setBars30Tick((n) => n + 1);
    }, BARS30_TTL_MS);
    return () => clearInterval(id);
  }, [liveOn]);

  useEffect(() => {
    if (!pivot30ScanKey) {
      setBars30Loading(false);
      return undefined;
    }
    let alive = true;
    const tickers = pivot30ScanKey.split(",").filter(Boolean);
    const cachedHit = {};
    const missing = [];
    for (const tk of tickers) {
      const hit = ohlcStore.getCached(tk, "30m");
      if (hit) {
        cachedHit[tk] = hit;
      } else {
        missing.push(tk);
      }
    }
    if (Object.keys(cachedHit).length) {
      setBars30Map((prev) => ({ ...prev, ...cachedHit }));
    }
    if (!missing.length) {
      setBars30Loading(false);
      return () => { alive = false; };
    }

    const ac = new AbortController();
    setBars30Loading(true);
    const timerId = setTimeout(() => {
      ohlcStore
        .fetchBatch(missing, "30m", {
          chunkSize: 24,
          concurrency: 2,
          signal: ac.signal,
          onChunk: (batch) => {
            if (!alive || ac.signal.aborted) return;
            setBars30Map((prev) => ({ ...prev, ...batch }));
          },
        })
        .catch(() => {
          // ignore aborted or transient network errors
        })
        .finally(() => {
          if (alive) setBars30Loading(false);
        });
    }, 180);

    return () => {
      alive = false;
      clearTimeout(timerId);
      ac.abort();
    };
  }, [pivot30ScanKey, bars30Tick]);

  // Build the active daily-OHLC hydration pool (up to 96 visible movers + active chartTicker),
  // completely independent of 30m pivot toggles so Intraday Movers Factor Score always uses
  // real 65-day OHLC bars (matching the under-the-chart Leader Dossier 1-for-1).
  const dailyOhlcKey = useMemo(() => {
    const raw = liveComputed ? liveComputed.allScored : [...(snap?.zangerMovers || []), ...(snap?.onDeckRsl || [])];
    const pool = raw.filter((r) => {
      if (!r?.ticker) return false;
      if (baseFilter === "core" && !(r.inCoreBase ?? true)) return false;
      if (baseFilter === "adr5liq" && !r.inAdr5Liq) return false;
      if (catTab === "bo" && !r.isBreakout) return false;
      if (catTab === "zanger" && !r.qualifiesZanger) return false;
      if (catTab === "leaders" && !(r.tier === "lead" && r.layerStatus === "lead")) return false;
      if (instOnly && !tmlInstSet.has(r.ticker) && (stockMap?.[r.ticker]?.market_cap_raw ?? 0) < 10e9) return false;
      if (noHealth && isHealthcareItem({
        theme: r.theme || tickerLayer?.[r.ticker]?.theme,
        themeId: tickerLayer?.[r.ticker]?.themeId,
        layer: r.layer || tickerLayer?.[r.ticker]?.name,
        sector: stockMap?.[r.ticker]?.sector,
        industry: stockMap?.[r.ticker]?.industry,
      })) return false;
      if (themeFilter && r.theme !== themeFilter) return false;
      if (layerFilter && tickerLayer?.[r.ticker]?.key !== layerFilter) return false;
      return true;
    });
    const seen = new Set();
    const out = [];
    const push = (tk) => {
      if (!tk || seen.has(tk) || out.length >= 144) return;
      seen.add(tk);
      out.push(tk);
    };
    if (chartTicker) push(chartTicker);
    for (const tk of wlSet) push(tk);
    // 1. Prioritize top 72 by preliminary Blend (ZVR + CR + RS + Score) so 100% of rows #1-#60
    //    on the default Blend view hydrate real daily OHLC bars immediately.
    const prelimRanked = rankLiquidLeaders(
      pool.map((r) => {
        const s = stockMap?.[r.ticker] || {};
        const tl = tickerLayer?.[r.ticker] || null;
        return {
          t: r.ticker,
          stock: s,
          px: r.price ?? s.close ?? s.price,
          chg: r.chg,
          zvr: r.zvr,
          cr: r.cr,
          adr: r.adr ?? s.adr20 ?? s.adr_pct,
          rs: r.rs ?? s.rs_rank,
          r3m: s.return_3m,
          off52: r.off52 ?? s.off_52w_high ?? s.pct_from_high,
          mcapB: s.market_cap_raw ? s.market_cap_raw / 1e9 : null,
          advM: s.avg_dollar_vol_raw ? s.avg_dollar_vol_raw / 1e6 : null,
          isFresh: r.isFresh,
          ppCount: r.ppCount ?? s.pp_count_30d,
          layerObj: tl,
          layerRs: r.layerRank ?? tl?.now ?? null,
          roc2: computeDruckenmillerRoc2(tl)?.roc2 ?? null,
        };
      })
    );
    const prelimScoreByTk = new Map(prelimRanked.rows.map((rr) => [rr.t, rr.factorScore?.finalScore ?? 0]));
    const prelimBlendMap = computeRankBlendScores(
      pool,
      ["zvr", "cr", "rs", "factorScore"],
      (r, k) => (k === "factorScore" ? (prelimScoreByTk.get(r.ticker) ?? 0) : r[k])
    );
    const byPrelimBlend = pool
      .slice()
      .sort((a, b) => (prelimBlendMap.get(b) ?? -1) - (prelimBlendMap.get(a) ?? -1));
    for (const r of byPrelimBlend.slice(0, 72)) push(r.ticker);
    // 2. Also hydrate top pure Score, ZVR, and RS rows
    for (const r of prelimRanked.rows.slice(0, 48)) push(r.t);
    const byZvr = pool.slice().sort((a, b) => (b.zvr ?? 0) - (a.zvr ?? 0) || (b.rs ?? 0) - (a.rs ?? 0));
    for (const r of byZvr.slice(0, 36)) push(r.ticker);
    return out.join(",");
  }, [liveComputed, snap, baseFilter, catTab, instOnly, tmlInstSet, stockMap, noHealth, tickerLayer, themeFilter, layerFilter, chartTicker, wlSet]);

  // Listen to shared ohlcStore so any 1d bars fetched by ChartPanelInline (or another tab)
  // immediately sync into bars1dMap without waiting or re-fetching.
  useEffect(() => {
    return ohlcStore.subscribe((tk, ival, bars) => {
      if (ival !== "1d" || !Array.isArray(bars) || bars.length < 10) return;
      setBars1dMap((prev) => (prev[tk] === bars ? prev : { ...prev, [tk]: bars }));
    });
  }, []);

  // Hydrate daily (1d) OHLC bars via shared ohlcStore so Intraday Movers Factor Score
  // matches the under-the-chart Dossier Factor Score 1-for-1 (real Kaufman KER + 10/20/50 EMAs).
  useEffect(() => {
    if (!dailyOhlcKey) return undefined;
    const tickers = dailyOhlcKey.split(",").filter(Boolean);
    if (!tickers.length) return undefined;
    let alive = true;
    const cachedHit = {};
    const missing = [];
    for (const tk of tickers) {
      const hit = ohlcStore.getCached(tk, "1d");
      if (hit && hit.length >= 10) {
        cachedHit[tk] = hit;
      } else {
        missing.push(tk);
      }
    }
    if (Object.keys(cachedHit).length) {
      setBars1dMap((prev) => {
        let changed = false;
        for (const [k, v] of Object.entries(cachedHit)) {
          if (prev[k] !== v) {
            changed = true;
            break;
          }
        }
        return changed ? { ...prev, ...cachedHit } : prev;
      });
    }
    if (!missing.length) return () => { alive = false; };

    const ac = new AbortController();
    const timerId = setTimeout(() => {
      ohlcStore
        .fetchBatch(missing, "1d", {
          chunkSize: 24,
          concurrency: 3,
          signal: ac.signal,
          onChunk: (batch) => {
            if (!alive || ac.signal.aborted || !batch) return;
            const valid = {};
            for (const [k, v] of Object.entries(batch)) {
              if (Array.isArray(v) && v.length >= 10) valid[k] = v;
            }
            if (Object.keys(valid).length) {
              setBars1dMap((prev) => ({ ...prev, ...valid }));
            }
          },
        })
        .catch(() => {
          // ignore aborted or transient network errors
        });
    }, 150);

    return () => {
      alive = false;
      clearTimeout(timerId);
      ac.abort();
    };
  }, [dailyOhlcKey]);

  const pivot30ByTicker = useMemo(() => {
    const map = new Map();
    for (const [tk, bars] of Object.entries(bars30Map || {})) {
      if (!Array.isArray(bars) || !bars.length) continue;
      const q = liveOn ? quotes.get(tk) : null;
      const s = stockMap?.[tk];
      const livePrice = q?.rthPrice ?? q?.price ?? s?.price ?? s?.close ?? undefined;
      map.set(tk, analyze30mPivot(bars, { livePrice }));
    }
    return map;
  }, [bars30Map, quotes, stockMap, liveOn]);

  // 5-Point Tier-1 Confluence Engine (matches Gmail brief & Google Sheet 5-point tracker):
  // Scores 0..5 across Group/ROC², Multi-Screen, Tape vs SPY, 30m ORH/Fresh, and Catalyst/Clean ER.
  const tier1Confluence = useMemo(() => {
    const scored = liveComputed?.allScored;
    const orhSet = new Set();
    for (const [tk, p30] of pivot30ByTicker.entries()) {
      if (p30?.openingRange?.status === "ORH_BO") orhSet.add(tk);
    }
    const goToAnalysis = scored?.length
      ? buildGoToBriefingAnalysis({
          allScored: scored,
          stockMap,
          tickerLayer,
          layers,
          themes,
          headlines: snap?.headlines || null,
        })
      : (snap?.goToAnalysis || null);
    const presetScreens = scored?.length
      ? buildPresetScreensDigest({
          allScored: scored,
          stockMap,
          tickerLayer,
          layers,
          themes,
          headlines: snap?.headlines || null,
          maxPicks: 40,
        })
      : (snap?.presetScreens || null);
    if (!goToAnalysis && !presetScreens) {
      return { tier1: [], coiledWatch: [], quickCopy: "", tier1Count: 0, fiveOfFiveCount: 0, fourOfFiveCount: 0 };
    }
    return buildTier1ConfluenceSetups({
      goToAnalysis,
      presetScreens,
      liveLayerHeat,
      layers,
      tickerLayer,
      stockMap,
      spyChg,
      orhSet,
      limit: 200,
      coiledLimit: 60,
    });
  }, [liveComputed?.allScored, pivot30ByTicker, stockMap, tickerLayer, layers, themes, snap?.headlines, snap?.goToAnalysis, snap?.presetScreens, liveLayerHeat, spyChg]);

  const tier1ByTicker = useMemo(() => {
    const m = new Map();
    for (const r of tier1Confluence.tier1 || []) m.set(r.ticker, r);
    for (const r of tier1Confluence.coiledWatch || []) {
      if (!m.has(r.ticker)) m.set(r.ticker, r);
    }
    return m;
  }, [tier1Confluence]);

  // Fetch fresh Finviz headlines via shared newsStore for top 8 live movers (5m LRU cache)
  const top8Key = useMemo(() => {
    const list = liveComputed ? liveComputed.movers : (snap?.zangerMovers || []);
    return list.slice(0, 8).map((m) => m.ticker).join(",");
  }, [liveComputed, snap]);

  useEffect(() => {
    if (!liveOn || !top8Key) return;
    let alive = true;
    const tickers = top8Key.split(",").filter(Boolean);
    const now = new Date();
    const initial = {};
    const toFetch = [];
    for (const tk of tickers) {
      const cached = getCachedNews(tk);
      if (cached) {
        initial[tk] = extractRecentHeadlines(cached, now);
      } else {
        toFetch.push(tk);
      }
    }
    if (Object.keys(initial).length) {
      setLiveNews((prev) => ({ ...prev, ...initial }));
    }
    if (!toFetch.length) return () => { alive = false; };

    const ac = new AbortController();
    fetchBatchNews(toFetch, { concurrency: 4, signal: ac.signal, cache: "no-store" })
      .then((res) => {
        if (!alive || ac.signal.aborted) return;
        const patch = {};
        const stamp = new Date();
        for (const tk of toFetch) {
          patch[tk] = extractRecentHeadlines(res[tk], stamp);
        }
        setLiveNews((prev) => ({ ...prev, ...patch }));
      })
      .catch(() => { /* ignore aborted or transient network errors */ });
    return () => {
      alive = false;
      ac.abort();
    };
  }, [liveOn, top8Key]);

  const pc = (v) => (typeof v !== "number" ? A.textMuted : v >= 0 ? A.green : A.red);
  const rsC = (v) => (v >= 90 ? A.green : v >= 70 ? A.yellow : typeof v === "number" ? A.red : A.textMuted);
  const epsC = (v) => (v >= 80 ? A.green : v >= 50 ? A.yellow : typeof v === "number" ? A.red : A.textMuted);

  const Tk = ({ t, onSelect }) => (
    <span
      onClick={(e) => { e.stopPropagation(); onSelect?.(); onTicker && onTicker(t); }}
      style={{ cursor: "pointer", fontFamily: MONO, fontWeight: 700, color: chartTicker === t ? A.green : A.text }}
    >
      {t}
    </span>
  );

  const picker = (
    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
      <button
        onClick={() => setLiveOn((v) => !v)}
        title={liveOn ? "Recomputing breakouts, indices & flow live every 60s — click for frozen snapshot" : "Showing frozen hourly snapshot — click for live intraday updates"}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 5,
          background: liveOn ? "rgba(34,197,94,0.14)" : "transparent",
          border: `1px solid ${liveOn ? A.green : A.border}`,
          color: liveOn ? A.green : A.textMuted,
          borderRadius: 6,
          padding: "2px 8px",
          fontSize: liveOn ? 10 : 11,
          fontWeight: liveOn ? 700 : 600,
          fontFamily: liveOn ? MONO : "inherit",
          cursor: "pointer",
        }}
      >
        <span className={liveOn && at ? "tp-livedot" : undefined} style={{ width: 6, height: 6, borderRadius: 3, background: liveOn ? A.green : A.textMuted, display: "inline-block" }} />
        {liveOn ? (at ? `LIVE · ${at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}` : "LIVE") : "Snapshot"}
      </button>
    </div>
  );

  const macroPills = useMemo(() => {
    const tapeList = Array.isArray(mq?.tape) ? mq.tape : [];
    const futList = Array.isArray(mq?.futures) && mq.futures.length ? mq.futures : (snap?.market?.futures || []);
    const findTape = (tk) => tapeList.find((x) => x?.ticker === tk);
    const findFut = (re) => futList.find((f) => re.test(String(f?.name || "")));
    const qOf = (tk) => (liveOn ? quotes.get(tk) : null) || stockMap?.[tk] || null;
    const numOr = (v) => {
      const n = Number(v);
      return v != null && v !== "" && Number.isFinite(n) ? n : null;
    };
    const mk = (id, label, chartTk, spotObj, proxyTk, accent, note, invertColor = false) => {
      const q = qOf(proxyTk);
      const spPx = numOr(spotObj?.price);
      const spChg = numOr(spotObj?.changePct ?? spotObj?.change);
      const px = spPx ?? numOr(q?.rthPrice ?? q?.price ?? q?.close);
      const chg = spChg ?? numOr(q?.change ?? q?.change_pct);
      return {
        id,
        label,
        chartTicker: chartTk,
        price: px,
        change: chg,
        accent,
        invertColor,
        tip: `${note}${spPx == null ? ` (${proxyTk} proxy)` : ""} · click to chart ${chartTk}`,
      };
    };
    return [
      mk("vix", "VIX", "VIXY", findTape("VIX") || snap?.market?.vix, "VIXY", "#f472b6", "CBOE Volatility Index", true),
      mk("dxy", "DXY", "UUP", findTape("DXY"), "UUP", "#38bdf8", "US Dollar Index"),
      mk("btc", "BTC", "IBIT", findFut(/btc|bitcoin/i), "IBIT", "#f59e0b", "Bitcoin"),
      mk("gold", "GOLD", "GLD", findFut(/gold/i), "GLD", "#eab308", "Gold"),
      mk("silver", "SILVER", "SLV", findFut(/silver/i), "SLV", "#cbd5e1", "Silver"),
      mk("oil", "OIL", "USO", findFut(/crude|oil|wti/i), "USO", "#fb923c", "WTI Crude Oil"),
    ];
  }, [mq, snap, liveOn, quotes, stockMap]);

  if (err && !snap && !liveComputed) {
    return (
      <div id="sec-breadth" style={{ scrollMarginTop: 96 }}>
        <Card A={A} title="Live Index Tape & Leadership Summary" sub="Auto-updated hourly during market hours + live intraday overlay" right={picker}>
          <div style={{ fontSize: 11, color: A.textMuted }}>{err}</div>
        </Card>
      </div>
    );
  }
  if (!snap && !liveComputed) {
    return (
      <div id="sec-breadth" style={{ scrollMarginTop: 96 }}>
        <Card A={A} title="Live Index Tape & Leadership Summary" right={picker}>
          <div style={{ fontSize: 11, color: A.textMuted }}>Loading latest Zanger briefing…</div>
        </Card>
      </div>
    );
  }

  const baseMkt = snap?.market || {};
  const tapeMap = new Map((mq?.tape || []).filter((x) => x?.ticker).map((x) => [x.ticker, x]));
  const snapIdxMap = new Map((baseMkt.indices || []).filter((x) => x?.ticker).map((x) => [x.ticker, x]));
  const liveIndices = LEAD_INDEXES.map(({ t: ticker, name }) => {
    const snapIdx = snapIdxMap.get(ticker) || {};
    const q = liveOn ? (quotes.get(ticker) || indexQuotes?.get?.(ticker) || null) : null;
    const tp = liveOn ? tapeMap.get(ticker) : null;
    const stats = indexStats(idxBars?.[ticker], q);
    const price = stats?.px ?? q?.rthPrice ?? q?.price ?? (tp?.price != null ? Number(tp.price) : snapIdx.price);
    const change = stats?.day ?? q?.change ?? (tp?.change != null ? Number(tp.change) : snapIdx.change);
    const cr = q ? closingRange(q, null) : snapIdx.cr;
    return { ticker, name, price, change, cr, maStatus: snapIdx.maStatus, stats };
  });
  const readyIndices = liveIndices.filter((x) => x.stats);
  const uptrendCount = readyIndices.filter((x) => x.stats.trend === "Uptrend").length;
  const idxToneC = (tone) => ({ green: A.green, yellow: A.yellow, orange: "#fb923c", red: A.red }[tone] || A.textDim);

  const liveTnx = liveOn && tapeMap.get("TNX")?.price != null
    ? { price: Number(tapeMap.get("TNX").price), change: Number(tapeMap.get("TNX").change) }
    : baseMkt.tnx;
  const liveSectors = liveOn && Array.isArray(mq?.sectors) && mq.sectors.length
    ? {
        positive: mq.sectors.filter((s) => (s.change ?? 0) > 0).length,
        total: mq.sectors.length,
        leaders: mq.sectors.slice(0, 3),
        laggards: mq.sectors.slice(-3).reverse(),
      }
    : baseMkt.sectors;
  const futures = liveOn && Array.isArray(mq?.futures) && mq.futures.length ? mq.futures : (baseMkt.futures || []);

  const dec = (liveOn && mq?.decision) || baseMkt.decision;
  const mktScore = (liveOn && mq?.total != null) ? mq.total : baseMkt.score;
  const posSize = (liveOn && mq?.position_size) || baseMkt.positionSize;
  const decColor = dec === "YES" ? A.green : dec === "CAUTION" ? "#f59e0b" : A.red;

  const movers = liveComputed ? liveComputed.movers : (snap?.zangerMovers || []);
  const universePool = liveComputed ? liveComputed.allScored : [...(snap?.zangerMovers || []), ...(snap?.onDeckRsl || [])];
  const isRowBlueDot = (r) => Boolean(r?.rsl) || atrBlueDotSet.has(r?.ticker);
  const matchesTab = (r) => {
    if (catTab === "bo") return Boolean(r.isBreakout);
    if (catTab === "zanger") return Boolean(r.qualifiesZanger);
    if (catTab === "rsl") return isRowBlueDot(r);
    if (catTab === "leaders") return r.tier === "lead" && r.layerStatus === "lead";
    return true;
  };
  const baseCounts = {
    all: universePool.filter(matchesTab).length,
    core: universePool.filter((r) => (r.inCoreBase ?? true) && matchesTab(r)).length,
    adr5liq: universePool.filter((r) => Boolean(r.inAdr5Liq) && matchesTab(r)).length,
  };
  const allPool = universePool.filter((r) => {
    if (baseFilter === "core") return r.inCoreBase ?? true;
    if (baseFilter === "adr5liq") return Boolean(r.inAdr5Liq);
    return true;
  });
  const bos = allPool.filter((m) => m.isBreakout);
  const catCounts = {
    bo: bos.length,
    zanger: liveComputed
      ? allPool.filter((r) => r.qualifiesZanger).length
      : (snap?.zangerMovers || []).length,
    rsl: allPool.filter(isRowBlueDot).length,
    leaders: allPool.filter((r) => r.tier === "lead" && r.layerStatus === "lead").length,
    all: allPool.length,
    ext: extMeta.count,
  };
  const boTypeCounts = { ZANGER: 0, "SB4%": 0, "SB$": 0, QMAG: 0 };
  for (const r of allPool) {
    for (const k of r.breakoutTypes || []) if (boTypeCounts[k] != null) boTypeCounts[k]++;
  }
  const chipStyle = (active, accent) => ({
    background: active ? `${accent || A.green}22` : "transparent",
    border: `1px solid ${active ? (accent || A.green) : A.border}`,
    color: active ? (accent || A.green) : A.textDim,
    padding: "2px 7px",
    borderRadius: 6,
    cursor: "pointer",
    fontSize: 11,
    fontWeight: active ? 700 : 600,
    whiteSpace: "nowrap",
    flexShrink: 0,
  });
  const pickCatTab = (t) => {
    setCatTab(t);
    if (t !== "bo" && t !== "zanger" && t !== "all") setBoFilter(null);
    try { localStorage.setItem("tp-brief-cat", t); } catch { /* ignore */ }
    setMoverSort({ k: "aplus", d: -1 });
    setShowAllMovers(false);
  };
  const ph = snap?.phase || { id: "midday", label: "INTRADAY UPDATE", subtitle: "", accent: A.green };
  const epMovers = liveOn && Array.isArray(mq?.epCandidates) && mq.epCandidates.length
    ? mq.epCandidates.filter((e) => (e.chg ?? 0) >= 3).slice(0, 6).map((e) => ({
        ticker: e.ticker,
        chg: e.chg,
        volume: e.volume,
        category: e.category || "SIP",
        headline: (e.headlines || [])[0] || "",
      }))
    : (snap?.epMovers || []);
  const themeFlow = liveComputed ? liveComputed.themeFlow : (snap?.themeFlow || {});
  const damagedLeaders = liveComputed ? liveComputed.damagedLeaders : (snap?.leaderDamage?.damagedLeaders || []);
  const onDeck = liveComputed ? liveComputed.onDeck : (snap?.onDeckRsl || []);
  const faded = snap?.delta?.fadedBreakouts || [];
  const headlines = snap?.headlines || {};
  const warnLayers = (layers || []).filter((l) => l.st === "lead" && (l.flags || []).some(([k]) => k === "distrib" || k === "exiting"));

  const onDeckTickers = onDeck.map((r) => r.ticker);

  const cmpSort = (a, b, sortSpec, getVal, tie = (x) => x.ticker || x.theme || "") => {
    const specs = [
      { k: sortSpec.k, d: sortSpec.d },
      ...(Array.isArray(sortSpec.chain) ? sortSpec.chain : []),
    ];
    for (const { k, d } of specs) {
      const va = getVal(a, k);
      const vb = getVal(b, k);
      if (va == null && vb == null) continue;
      if (va == null) return 1;
      if (vb == null) return -1;
      let diff = 0;
      if (typeof va === "string" || typeof vb === "string") {
        diff = String(va).localeCompare(String(vb)) * d;
      } else {
        diff = (va - vb) * d;
      }
      if (diff !== 0) return diff;
    }
    return String(tie(a)).localeCompare(String(tie(b)));
  };

  const makeSortTh = (sortState, setSortState, styleOverride, { blend = false } = {}) => (k, label, align = "right", title, textDefault = false) => {
    const isBlendable = blend && !textDefault && Boolean(BLEND_COL_LABELS[k]);
    const inBlend = isBlendable && blendCols.includes(k);
    const blendActive = blend && blendCols.length > 0;
    const primary = !blendActive && sortState.k === k;
    const active = blendActive ? inBlend : primary;
    const tipText = isBlendable
      ? `${title ? `${title}\n` : ""}${blendActive ? "Blend Mode ON: click to add/remove this column from the equal-weight rank blend" : "Click to sort · Shift+Click (or toggle ⊞ Blend) to rank-blend multiple columns"}`
      : title;
    return (
      <th
        key={k}
        title={tipText}
        onClick={(e) => {
          if (isBlendable && (blendActive || e.shiftKey)) {
            setBlendCols((prev) => {
              if (prev.length === 0) {
                const seed = BLEND_COL_LABELS[sortState.k] && sortState.k !== k ? [sortState.k, k] : [k];
                return seed;
              }
              return prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k];
            });
            return;
          }
          if (blend) setBlendCols([]);
          setSortState((p) => ({ k, d: p.k === k ? -p.d : (textDefault ? 1 : -1), chain: [] }));
        }}
        style={{
          ...th(A, align),
          ...styleOverride,
          cursor: "pointer",
          userSelect: "none",
          color: inBlend ? (A.cyan || "#38bdf8") : active ? A.text : A.textMuted,
        }}
      >
        {label}
        {inBlend ? (
          <span style={{ fontSize: 8, color: A.cyan || "#38bdf8", marginLeft: 3 }}>●</span>
        ) : primary ? (
          sortState.d < 0 ? "▼" : "▲"
        ) : ""}
      </th>
    );
  };

  const moverTh = makeSortTh(
    moverSort,
    setMoverSort,
    fullMetrics ? { padding: "5px 4px", fontSize: 10, letterSpacing: 0.25 } : { padding: "6px 7px", fontSize: 10.5, letterSpacing: 0.3 },
    { blend: true }
  );
  const mtd = (align = "left", extra) => ({
    ...td(A, align),
    ...(fullMetrics ? { padding: "5px 4px", fontSize: 11 } : { padding: "6px 7px", fontSize: 11.5 }),
    ...extra,
  });
  const flowTh = makeSortTh(flowSort, setFlowSort);

  const getRowVol = (r) => {
    const v = r?.volume ?? stockMap?.[r?.ticker]?.volume ?? null;
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
  };
  const isRow9M = (r) => Boolean(r?.is9M || (getRowVol(r) ?? 0) >= 8_900_000);
  const isRowOrh = (r) => {
    if (pivot30ByTicker.get(r?.ticker)?.openingRange?.status === "ORH_BO") return true;
    const q = quotes.get(r?.ticker);
    const px = q?.rthPrice ?? q?.price ?? r?.price;
    return Boolean(q?.orh > 0 && px > q.orh && (q?.change ?? r?.chg ?? 0) > 0);
  };
  const isRow30m = (r) => pivot30ByTicker.get(r?.ticker)?.pivot?.state === "TRIGGERED";
  const getRowRvolSurge = (r) => pivot30ByTicker.get(r?.ticker)?.rvolSurge || null;
  const isRowRvolBull = (r) => {
    const rs = getRowRvolSurge(r);
    return Boolean(rs?.active && rs.direction === "bull");
  };
  const isRowRvolBear = (r) => {
    const rs = getRowRvolSurge(r);
    return Boolean(rs?.active && rs.direction === "bear");
  };
  const any30mFilter = onlyOrh || only30m || onlyRvolBull || onlyRvolBear;
  const toggleRvolBull = () => {
    setOnlyRvolBull((prev) => {
      const next = !prev;
      if (next) setMoverSort({ k: "rvolSurge", d: -1 });
      return next;
    });
  };
  const toggleRvolBear = () => {
    setOnlyRvolBear((prev) => {
      const next = !prev;
      if (next) {
        if (catTab === "bo" || catTab === "zanger") {
          setCatTab("all");
          setBoFilter(null);
          try { localStorage.setItem("tp-brief-cat", "all"); } catch { /* ignore */ }
        }
        setMoverSort({ k: "rvolSurge", d: -1 });
      }
      return next;
    });
  };
  const isRowNear52w = (r) => typeof r?.off52 === "number" && Number.isFinite(r.off52) && r.off52 >= -15;
  const isRowFresh = (r) => {
    if (r?.isFresh != null) return Boolean(r.isFresh);
    const s = stockMap?.[r?.ticker];
    return Boolean(s?.sma20_pct != null && s.sma20_pct >= -1.0 && (s.sma20_pct / Math.max(s.adr20 ?? s.adr_pct ?? 4, 1.5)) <= 2.0);
  };
  const isRowEmaStack = (r) => Boolean(r?.emaStack ?? stockMap?.[r?.ticker]?.ema_stack);
  const getRowPpCount = (r) => r?.ppCount ?? stockMap?.[r?.ticker]?.pp_count_30d ?? 0;
  const getRowAvgDollarVol = (r) => r?.avgDollarVol ?? stockMap?.[r?.ticker]?.avg_dollar_vol_raw ?? 0;
  const isRowInst10b = (r) => {
    const t = r?.ticker;
    if (!t) return false;
    return tmlInstSet.has(t) || (stockMap?.[t]?.market_cap_raw ?? 0) >= 10e9;
  };

  const tabBaseRows = allPool.filter((r) => {
    if (catTab === "bo" && !r.isBreakout) return false;
    if (catTab === "zanger" && !r.qualifiesZanger) return false;
    if (catTab === "rsl" && !isRowBlueDot(r)) return false;
    if (catTab === "leaders" && !(r.tier === "lead" && r.layerStatus === "lead")) return false;
    if (boFilter && !(r.breakoutTypes || []).includes(boFilter)) return false;
    return true;
  });
  const isRowConfluence = (r) => Boolean(
    confluenceByTicker.get(r?.ticker)?.isDualConfluence ||
    (tier1ByTicker.get(r?.ticker)?.confluenceScore ?? 0) >= 3
  );
  const isRow30mLock = (r) => {
    if (!isRowMechanicalLockIn(r)) return false;
    const p30 = pivot30ByTicker.get(r?.ticker);
    if (!p30) return false;
    return Boolean(
      p30.openingRange?.status === "ORH_BO" &&
      p30.aboveVwap === true &&
      p30.rvolSurge?.active &&
      p30.rvolSurge.direction === "bull"
    );
  };
  const passesSyncFilters = (r) => {
    if (only9M && !isRow9M(r)) return false;
    if (onlyNear52w && !isRowNear52w(r)) return false;
    if (onlyFresh && !isRowFresh(r)) return false;
    if (onlyEmaStack && !isRowEmaStack(r)) return false;
    if (onlyEarly && !isRowEarlyWakeup(r)) return false;
    if (onlyPullback && !isRowPullback50(r, stockMap, tickerLayer)) return false;
    if (only2dt && !isRow2dt(r, stockMap)) return false;
    if (only8w && !isRow8w(r, stockMap)) return false;
    if (onlyLockIn && !isRowMechanicalLockIn(r)) return false;
    if (onlyVsSpy && !isRowVsSpy(r, spyChg)) return false;
    if (onlyPp && getRowPpCount(r) < 2) return false;
    if (onlyConfluence && !isRowConfluence(r)) return false;
    if (onlyPowerFlag && !powerFlagByTicker.has(r?.ticker)) return false;
    if (minDollarVol > 0 && getRowAvgDollarVol(r) < minDollarVol) return false;
    if ((catTab === "zanger" || catTab === "bo" || catTab === "all") && minZvr > 1.0 && (r.zvr ?? 0) < minZvr) return false;
    if (minRs > 0 && (r.rs ?? 0) < minRs) return false;
    if (minAdr != null && (r.adr ?? -1) < minAdr) return false;
    if (noHealth && isHealthcareItem({
      theme: r.theme || tickerLayer?.[r.ticker]?.theme,
      themeId: tickerLayer?.[r.ticker]?.themeId,
      layer: r.layer || tickerLayer?.[r.ticker]?.name,
      sector: stockMap?.[r.ticker]?.sector,
      industry: stockMap?.[r.ticker]?.industry,
    })) return false;
    if (epsOnly && (r.eps ?? 0) < 50) return false;
    if (cleanOnly && ((r.layerFlags?.length ? r.layerFlags : tickerLayer?.[r.ticker]?.flags) || []).some(([k]) => k === "distrib" || k === "exiting")) return false;
    if (instOnly && !isRowInst10b(r)) return false;
    return true;
  };
  const syncFilteredNoTheme = tabBaseRows.filter(passesSyncFilters);
  const syncFilteredRows = syncFilteredNoTheme.filter((r) => {
    if (excludedThemes.size > 0 && r.theme && excludedThemes.has(r.theme)) return false;
    if (themeFilter && r.theme !== themeFilter) return false;
    return true;
  });
  const count9M = tabBaseRows.filter(isRow9M).length;
  const countOrh = syncFilteredRows.filter(isRowOrh).length;
  const count30m = syncFilteredRows.filter(isRow30m).length;
  const countRvolBull = syncFilteredRows.filter(isRowRvolBull).length;
  const countRvolBear = syncFilteredRows.filter(isRowRvolBear).length;
  const countLockIn = tabBaseRows.filter(isRowMechanicalLockIn).length;
  const countNear52w = tabBaseRows.filter(isRowNear52w).length;
  const countFresh = tabBaseRows.filter(isRowFresh).length;
  const countEmaStack = tabBaseRows.filter(isRowEmaStack).length;
  const countEarly = tabBaseRows.filter(isRowEarlyWakeup).length;
  const countPullback = tabBaseRows.filter((r) => isRowPullback50(r, stockMap, tickerLayer)).length;
  const count2dt = tabBaseRows.filter((r) => isRow2dt(r, stockMap)).length;
  const count8w = tabBaseRows.filter((r) => isRow8w(r, stockMap)).length;
  const countVsSpy = tabBaseRows.filter((r) => isRowVsSpy(r, spyChg)).length;
  const countConfluence = tabBaseRows.filter(isRowConfluence).length;
  const countPowerFlag = tabBaseRows.filter((r) => powerFlagByTicker.has(r?.ticker)).length;
  const todaysBestCount = universePool.filter((r) => (
    isRowMechanicalLockIn(r) &&
    getRowAvgDollarVol(r) >= TODAYS_BEST_PRESET.minDollarVol &&
    (r.adr ?? -1) >= TODAYS_BEST_PRESET.minAdr &&
    (r.rs ?? 0) >= TODAYS_BEST_PRESET.minRs
  )).length;
  const isPre10amEt = (() => {
    if (!liveComputed?.isLive) return false;
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date());
      const hh = Number(parts.find((p) => p.type === "hour")?.value);
      const mm = Number(parts.find((p) => p.type === "minute")?.value);
      const mins = hh * 60 + mm;
      return mins >= 570 && mins < 600; // 09:30 .. 09:59 ET
    } catch {
      return false;
    }
  })();
  const isRedSpyTape = spyChg != null && spyChg <= -0.25;

  const filteredNoTheme = syncFilteredNoTheme.filter((r) => {
    if (onlyOrh && !isRowOrh(r)) return false;
    if (only30m && !isRow30m(r)) return false;
    if (onlyRvolBull && onlyRvolBear) {
      if (!isRowRvolBull(r) && !isRowRvolBear(r)) return false;
    } else {
      if (onlyRvolBull && !isRowRvolBull(r)) return false;
      if (onlyRvolBear && !isRowRvolBear(r)) return false;
    }
    return true;
  });

  // Cover 100% of themes with >= 1 row in the current filtered table (no lead/emerg or 12-pill cutoff),
  // sorted left-to-right by live Day Thrust descending.
  const topThemes = (() => {
    const themeMeta = new Map();
    for (const t of themes || []) {
      if (t?.theme) themeMeta.set(t.theme, t);
    }
    const buckets = new Map();
    for (const r of filteredNoTheme) {
      const name = r?.theme;
      if (!name || name === "—") continue;
      let b = buckets.get(name);
      if (!b) {
        b = { hits: 0, thrSum: 0, thrN: 0, chgSum: 0, chgN: 0 };
        buckets.set(name, b);
      }
      b.hits += 1;
      const sthr = stockThrust(r.chg, r.zvr, r.adr);
      if (sthr != null && Number.isFinite(sthr)) { b.thrSum += sthr; b.thrN += 1; }
      if (typeof r.chg === "number" && Number.isFinite(r.chg)) { b.chgSum += r.chg; b.chgN += 1; }
    }
    const out = [];
    for (const [name, b] of buckets.entries()) {
      const meta = themeMeta.get(name);
      if (meta) {
        const hasWarn = (meta.layers || []).some((l) => (l.flags || []).some(([k]) => k === "distrib" || k === "exiting"));
        out.push({ ...meta, hits: b.hits, hasWarn });
      } else {
        const fallbackThr = b.thrN > 0 ? Math.round((b.thrSum / b.thrN) * 10) / 10 : null;
        const fallbackToday = b.chgN > 0 ? Math.round((b.chgSum / b.chgN) * 100) / 100 : null;
        out.push({
          theme: name,
          themeId: `sec:${name}`,
          st: "lag",
          now: null,
          today: fallbackToday,
          dayFlow: { thrust: fallbackThr },
          hits: b.hits,
          hasWarn: false,
        });
      }
    }
    out.sort((a, b) => {
      const ta = a.dayFlow?.thrust;
      const tb = b.dayFlow?.thrust;
      if (ta != null && tb != null && tb !== ta) return tb - ta;
      if (ta == null && tb != null) return 1;
      if (ta != null && tb == null) return -1;
      return (b.today ?? -999) - (a.today ?? -999) || (b.hits ?? 0) - (a.hits ?? 0) || (b.now ?? -1) - (a.now ?? -1) || a.theme.localeCompare(b.theme);
    });
    return out;
  })();
  const visibleTopThemes = topThemes.filter((t) => !excludedThemes.has(t.theme));
  const extraThemeChip = themeFilter && !visibleTopThemes.some((t) => t.theme === themeFilter) ? themeFilter : null;

  // Multi-select/deselect theme picker list: all themes in the current table + any currently deselected themes
  const pickerThemes = (() => {
    const seen = new Set(topThemes.map((t) => t.theme));
    const extras = [];
    for (const name of excludedThemes) {
      if (!seen.has(name)) {
        extras.push({ theme: name, themeId: `ex:${name}`, st: "lag", hits: 0, dayFlow: { thrust: null } });
      }
    }
    extras.sort((a, b) => a.theme.localeCompare(b.theme));
    return [...topThemes, ...extras];
  })();
  const hiddenInTableCount = topThemes.filter((t) => excludedThemes.has(t.theme)).length;
  const selectedInTableCount = topThemes.length - hiddenInTableCount;
  const totalExcludedCount = excludedThemes.size;
  const filteredPickerThemes = themeSearch.trim()
    ? pickerThemes.filter((t) => t.theme.toLowerCase().includes(themeSearch.trim().toLowerCase()))
    : pickerThemes;

  const activeLayerMeta = layerFilter ? liveLayerHeat.byKey.get(layerFilter) || null : null;
  const activeLayerTickerSet = layerFilter ? new Set(members?.[layerFilter] || []) : null;

  const filteredRows = onlyWatchlist
    ? allPool.filter((r) => wlSet.has(r.ticker))
    : layerFilter
    ? allPool.filter((r) => {
        const inMembers = activeLayerTickerSet?.size ? activeLayerTickerSet.has(r.ticker) : false;
        const matchName = activeLayerMeta && r.layer === activeLayerMeta.name && (!activeLayerMeta.theme || r.theme === activeLayerMeta.theme);
        if (!inMembers && !matchName) return false;
        if (minDollarVol > 0 && getRowAvgDollarVol(r) < minDollarVol) return false;
        if (noHealth && isHealthcareItem({
          theme: r.theme || tickerLayer?.[r.ticker]?.theme,
          themeId: tickerLayer?.[r.ticker]?.themeId,
          layer: r.layer || tickerLayer?.[r.ticker]?.name,
          sector: stockMap?.[r.ticker]?.sector,
          industry: stockMap?.[r.ticker]?.industry,
        })) return false;
        if (instOnly && !isRowInst10b(r)) return false;
        return true;
      })
    : filteredNoTheme.filter((r) => {
        if (excludedThemes.size > 0 && r.theme && excludedThemes.has(r.theme)) return false;
        if (themeFilter && r.theme !== themeFilter) return false;
        return true;
      });
  const countInst10b = filteredRows.filter(isRowInst10b).length;

  // Actionable-now A+ Setup Score (0–100): 50% live tape (ADR-Thrust + CR + green) + 50% structure (RS + EMA/Fresh + PP/BO + hot theme cluster)
  const themeClusterCounts = new Map();
  for (const r of syncFilteredRows) {
    if ((r.chg ?? 0) > 0 && r.theme && r.theme !== "—") {
      themeClusterCounts.set(r.theme, (themeClusterCounts.get(r.theme) || 0) + 1);
    }
  }
  const aPlusByTicker = new Map();
  for (const r of filteredRows) {
    const clusterN = r.theme ? (themeClusterCounts.get(r.theme) || 0) : 0;
    const grpOpts = resolveGroupScoreOpts(r.ticker, { stockMap, rsLayers: rsRot?.layers, layerObj: tickerLayer?.[r.ticker] });
    aPlusByTicker.set(r.ticker, scoreAPlusSetup(r, { themeClusterCount: clusterN, ...grpOpts }));
  }

  // Unified 4-Pillar Factor Score (Tape+RS /30 · Efficiency /20 · Inst DNA /25 · Theme /25)
  // Uses real daily OHLC bars from shared ohlcStore / bars1dMap so scores match under-the-chart Dossier 1-for-1.
  const factorByTicker = new Map();
  if (filteredRows.length > 0) {
    const ohlcLookup = new Map();
    for (const r of filteredRows) {
      const bars = bars1dMap[r.ticker] || ohlcStore.getCached(r.ticker, "1d");
      if (Array.isArray(bars) && bars.length >= 10) ohlcLookup.set(r.ticker, bars);
    }
    const rankedMovers = rankLiquidLeaders(
      filteredRows.map((r) => {
        const s = stockMap?.[r.ticker] || {};
        const tl = tickerLayer?.[r.ticker] || null;
        return {
          t: r.ticker,
          stock: s,
          px: r.price ?? s.close ?? s.price,
          chg: r.chg,
          zvr: r.zvr,
          cr: r.cr,
          adr: r.adr ?? s.adr20 ?? s.adr_pct,
          rs: r.rs ?? s.rs_rank,
          r3m: s.return_3m,
          off52: r.off52 ?? s.off_52w_high ?? s.pct_from_high,
          mcapB: s.market_cap_raw ? s.market_cap_raw / 1e9 : null,
          advM: s.avg_dollar_vol_raw ? s.avg_dollar_vol_raw / 1e6 : null,
          isFresh: r.isFresh,
          ppCount: r.ppCount ?? s.pp_count_30d,
          layerObj: tl,
          layerRs: r.layerRank ?? tl?.now ?? null,
          roc2: computeDruckenmillerRoc2(tl)?.roc2 ?? null,
        };
      }),
      { ohlcByTicker: ohlcLookup }
    );
    for (const rr of rankedMovers.rows) {
      factorByTicker.set(rr.t, rr.factorScore);
    }
  }

  const getMoverSortVal = (r, k) => {
    if (k === "factorScore") {
      return factorByTicker.get(r.ticker)?.finalScore ?? 0;
    }
    if (k === "bestVol") {
      const apScore = aPlusByTicker.get(r.ticker)?.score ?? 0;
      const rsScore = typeof r.rs === "number" && Number.isFinite(r.rs) ? Math.max(0, Math.min(99, r.rs)) : 0;
      const z = typeof r.zvr === "number" && Number.isFinite(r.zvr) ? r.zvr : 0;
      const zNorm = (Math.min(z, 3.0) / 3.0) * 100;
      const thr = stockThrust(r.chg, r.zvr, r.adr);
      const tNorm =
        thr != null && thr > 0
          ? (Math.min(thr, 4.0) / 4.0) * 100
          : thr != null && thr < 0
            ? Math.max(-25, thr * 10)
            : 0;
      const volBonus = z >= 1.3 && (r.cr ?? 0) >= 75 ? 12 : z < 1.0 ? -12 : 0;
      return apScore * 0.35 + rsScore * 0.25 + zNorm * 0.22 + tNorm * 0.18 + volBonus;
    }
    if (k === "confluence") {
      const cScore = confluenceByTicker.get(r.ticker)?.score ?? 0;
      const t1Score = tier1ByTicker.get(r.ticker)?.confluenceScore ?? 0;
      return cScore > 0 || t1Score > 0 ? cScore * 10 + t1Score : -1;
    }
    if (k === "rvolSurge") {
      const rs = getRowRvolSurge(r);
      return rs?.active ? rs.score : -1;
    }
    if (k === "aplus") return aPlusByTicker.get(r.ticker)?.score ?? 0;
    if (k === "sig") {
      return (r.breakoutTypes?.length || 0) * 10
        + (isRow30mLock(r) ? 8 : 0)
        + (isRow30m(r) ? 6 : 0)
        + (isRowRvolBull(r) || isRowRvolBear(r) ? 5 : 0)
        + (isRowOrh(r) ? 3 : 0)
        + (getRowPpCount(r) >= 2 ? 2 : 0)
        + (r.isNew ? 5 : 0)
        + (r.rsl ? 1 : 0);
    }
    if (k === "theme") return `${r.theme || ""} ${r.layer || ""}`;
    if (k === "layerRs") return r.layerRank ?? tickerLayer?.[r.ticker]?.now ?? null;
    if (k === "roc2") return computeDruckenmillerRoc2(tickerLayer?.[r.ticker])?.roc2 ?? null;
    if (k === "thrust") return stockThrust(r.chg, r.zvr, r.adr);
    if (k === "vsSpy") {
      const imp = computeIntradayRsImpulse(r.chg, spyChg, r.adr).impulseAdr;
      if (imp == null) return null;
      return (r.chg != null && r.chg > 0 ? 1000 : 0) + imp;
    }
    return r[k];
  };

  const blendScores = blendCols.length > 0
    ? computeRankBlendScores(filteredRows, blendCols, getMoverSortVal)
    : null;

  const liveSortedMovers = [...filteredRows].sort((a, b) => {
    if (blendScores) {
      const sa = blendScores.get(a) ?? -1;
      const sb = blendScores.get(b) ?? -1;
      if (sb !== sa) return sb - sa;
      return (factorByTicker.get(b.ticker)?.finalScore ?? 0) - (factorByTicker.get(a.ticker)?.finalScore ?? 0)
        || String(a.ticker).localeCompare(String(b.ticker));
    }
    return cmpSort(a, b, moverSort, getMoverSortVal);
  });
  const { rows: allSortedMovers, orderChanged: moversOrderChanged } = applyPinnedRowOrder(
    liveSortedMovers,
    pinnedOrder,
    (r) => r.ticker
  );
  const lockMoverOrder = () => {
    if (!pinnedOrder && allSortedMovers.length > 1) {
      setPinnedOrder(allSortedMovers.map((r) => r.ticker));
    }
  };
  const sortedMovers = showAllMovers ? allSortedMovers : allSortedMovers.slice(0, MOVERS_PAGE_CAP);

  const whyRow = whyTicker
    ? (allSortedMovers.find((r) => r.ticker === whyTicker) || universePool.find((r) => r.ticker === whyTicker) || null)
    : null;
  const whyClusterCount = whyRow?.theme ? (themeClusterCounts.get(whyRow.theme) || 0) : 0;
  const whyAp = whyRow
    ? (aPlusByTicker.get(whyRow.ticker)
      || scoreAPlusSetup(whyRow, {
        themeClusterCount: whyClusterCount,
        ...resolveGroupScoreOpts(whyRow.ticker, { stockMap, rsLayers: rsRot?.layers, layerObj: tickerLayer?.[whyRow.ticker] }),
      }))
    : null;
  const whyHeadlines = (() => {
    if (!whyRow) return [];
    const now = new Date();
    const hasLive = liveOn && Object.prototype.hasOwnProperty.call(liveNews, whyRow.ticker);
    const liveList = hasLive ? liveNews[whyRow.ticker] : null;
    if (liveList?.length) return liveList;
    const snapList = filterRecentHeadlines(headlines[whyRow.ticker] || [], now, 14);
    if (snapList.length) return snapList;
    return filterRecentHeadlines(
      (whyRow.pipelineNews || []).map((t) => (typeof t === "string" ? { title: t } : t)).filter((x) => x?.title),
      now,
      14
    );
  })();

  const sortedFlow = [...(themeFlow.hottest || []), ...(themeFlow.coldest || [])].sort((a, b) =>
    cmpSort(a, b, flowSort, (r, k) => r[k], (r) => r.theme)
  );

  const showZvrFilter = catTab === "bo" || catTab === "zanger" || catTab === "all";
  const activeFilterCount =
    (showZvrFilter && minZvr > 1.0 ? 1 : 0) +
    (minRs > 0 ? 1 : 0) +
    (minDollarVol > 0 ? 1 : 0) +
    (onlyNear52w ? 1 : 0) +
    (onlyFresh ? 1 : 0) +
    (onlyEmaStack ? 1 : 0) +
    (onlyEarly ? 1 : 0) +
    (onlyPullback ? 1 : 0) +
    (only2dt ? 1 : 0) +
    (onlyConfluence ? 1 : 0) +
    (onlyPowerFlag ? 1 : 0) +
    (only8w ? 1 : 0) +
    (onlyVsSpy ? 1 : 0) +
    (onlyPp ? 1 : 0) +
    (epsOnly ? 1 : 0) +
    (cleanOnly ? 1 : 0);
  const resetSecondaryFilters = () => {
    setMinZvr(1.0);
    setMinRs(0);
    setMinDollarVol(0);
    setOnlyNear52w(false);
    try { localStorage.setItem("tp-brief-near52w", "0"); } catch { /* ignore */ }
    setOnlyFresh(false);
    setOnlyEmaStack(false);
    setOnlyEarly(false);
    setOnlyPullback(false);
    setOnly2dt(false);
    setOnlyConfluence(false);
    setOnlyPowerFlag(false);
    setOnly8w(false);
    setOnlyVsSpy(false);
    setOnlyPp(false);
    setEpsOnly(false);
    setCleanOnly(false);
  };

  const EpCard = epMovers.length > 0 ? (
    <Card A={A} title="EP / Gap-and-Go Movers" sub="High-momentum catalyst gaps ≥ +3%">
      <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
        {epMovers.map((e) => (
          <div key={e.ticker} style={{ fontSize: 11, display: "flex", gap: 6, alignItems: "baseline", flexWrap: "wrap", borderBottom: `1px solid ${A.border}`, paddingBottom: 4 }}>
            <span style={{ fontSize: 10, fontWeight: 800, fontFamily: MONO, padding: "1px 5px", borderRadius: 4, background: e.category === "LAVA" ? "rgba(239,68,68,0.18)" : "rgba(245,158,11,0.18)", color: e.category === "LAVA" ? A.red : "#f59e0b" }}>
              {e.category}
            </span>
            <Tk t={e.ticker} />
            <span style={{ color: A.green, fontFamily: MONO, fontWeight: 700 }}>{fmtPct(e.chg, 1)}</span>
            {e.volume ? <span style={{ color: A.textMuted, fontFamily: MONO, fontSize: 10 }}>vol {fmtVol(e.volume)}</span> : null}
            {e.headline ? <span style={{ color: A.textDim }}>— {e.headline}</span> : null}
          </div>
        ))}
      </div>
    </Card>
  ) : null;

  return (
    <div>
      {/* Unified 2-Column Index Tape / TML Pulse Box (both collapsed by default so Intraday Movers sits at top) */}
      <div id="sec-breadth" style={{ scrollMarginTop: 96 }}>
        <TmlBriefCard
          A={A}
          stockMap={stockMap}
          layers={layers}
          tickerLayer={tickerLayer}
          profiles={profilesProp}
          indexQuotes={indexQuotes}
          chartTicker={chartTicker}
          onTicker={onTicker}
          onLayer={onLayer}
          onOpenScannerTml={onOpenScannerTml}
          leftColumn={
            <>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                  <button
                    type="button"
                    onClick={() => setTapeOpen((v) => !v)}
                    aria-expanded={tapeOpen}
                    title={tapeOpen ? "Collapse Index Tape & Leadership Summary" : "Expand Index Tape & Leadership Summary"}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      background: "none",
                      border: "none",
                      padding: 0,
                      cursor: "pointer",
                      color: A.text,
                      fontWeight: 800,
                      fontSize: 10.5,
                      fontFamily: MONO,
                      letterSpacing: 0.3,
                      whiteSpace: "nowrap",
                    }}
                  >
                    <span style={{ color: A.textMuted, fontSize: 10 }}>{tapeOpen ? "▾" : "▸"}</span>
                    <span>📈 Index Tape</span>
                  </button>
                  {dec && (
                    <span
                      style={{
                        fontSize: 9,
                        fontWeight: 800,
                        fontFamily: MONO,
                        padding: "1px 5.5px",
                        borderRadius: 4,
                        background: `${decColor}20`,
                        border: `1px solid ${decColor}`,
                        color: decColor,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {dec}{mktScore != null ? ` · ${mktScore}` : ""}{posSize ? ` · ${posSize}` : ""}
                    </span>
                  )}
                </div>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                  {onOpenMarketHealth && (
                    <button
                      type="button"
                      onClick={onOpenMarketHealth}
                      style={{
                        fontSize: 9.5,
                        fontWeight: 700,
                        fontFamily: MONO,
                        padding: "1.5px 6px",
                        borderRadius: 4,
                        background: "transparent",
                        border: `1px solid ${A.border}`,
                        color: A.cyan,
                        cursor: "pointer",
                        whiteSpace: "nowrap",
                      }}
                    >
                      Breadth →
                    </button>
                  )}
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
                {liveIndices.length > 0 ? (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, flexWrap: "wrap", fontFamily: MONO, fontSize: 10.5, fontWeight: 700 }}>
                    {liveIndices.filter((x) => x.ticker === "SPY" || x.ticker === "QQQ" || x.ticker === "IWM").map((idx) => (
                      <button
                        key={idx.ticker}
                        type="button"
                        onClick={() => onTicker && onTicker(idx.ticker)}
                        style={{
                          background: A.bgRow || A.bg,
                          border: `1px solid ${A.border}`,
                          borderRadius: 4,
                          padding: "1px 5.5px",
                          cursor: "pointer",
                          fontFamily: MONO,
                          fontSize: 10,
                          color: A.text,
                          whiteSpace: "nowrap",
                        }}
                      >
                        {idx.ticker} <span style={{ color: pc(idx.change) }}>{fmtPct(idx.change, 1)}</span>
                      </button>
                    ))}
                  </span>
                ) : (
                  <span style={{ fontSize: 10, color: A.textMuted, fontFamily: MONO }}>Tape loading…</span>
                )}
                {tapeOpen && picker}
              </div>
            </>
          }
          leftExpanded={tapeOpen ? (
            <>
        {/* Merged Major Indexes Strip (SPY, QQQ, IWM, DIA, MDY, RSP — sparklines, MAs, dist days, CR%) */}
        {liveIndices.length > 0 && (
          <div style={{ marginBottom: 10 }}>
            {readyIndices.length > 0 && (
              <div style={{ fontSize: 11, color: A.textMuted, marginBottom: 6 }}>
                <strong style={{ color: A.text, fontFamily: MONO }}>{uptrendCount} of {readyIndices.length}</strong> major indexes in an uptrend (above rising 21e &gt; 50d &gt; 200d) · line = price, blue = 21e, dashed = 50d
              </div>
            )}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(215px, 1fr))", gap: 8 }}>
              {liveIndices.map((idx) => {
                const s = idx.stats;
                const on = chartTicker === idx.ticker;
                const col = s ? idxToneC(s.tone) : A.border;
                const statCell = (label, v, tip) => (
                  <div key={label} title={tip}>
                    <div style={{ fontSize: 10, color: A.textMuted, letterSpacing: 0.3 }}>{label}</div>
                    <div style={{ fontSize: 11, fontFamily: MONO, fontVariantNumeric: "tabular-nums", color: pc(v) }}>{fmtPct(v, 1)}</div>
                  </div>
                );
                return (
                  <button
                    key={idx.ticker}
                    type="button"
                    className="tp-card-btn"
                    onClick={() => onTicker && onTicker(idx.ticker)}
                    style={{
                      textAlign: "left",
                      cursor: "pointer",
                      background: on ? A.bgHover : A.bg,
                      color: A.text,
                      borderStyle: "solid",
                      borderWidth: "1px 1px 1px 3px",
                      borderColor: `${on ? col : A.border} ${on ? col : A.border} ${on ? col : A.border} ${col}`,
                      borderRadius: 6,
                      padding: "7px 9px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
                      <span style={{ fontWeight: 800, fontFamily: MONO, fontSize: 13 }}>{idx.ticker}</span>
                      <span style={{ color: A.textMuted, fontSize: 10 }}>{idx.name}</span>
                      {s && <span style={{ marginLeft: "auto", fontSize: 10, fontWeight: 700, color: col }}>{s.trend.toUpperCase()}</span>}
                    </div>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 7, marginTop: 2, fontFamily: MONO, fontVariantNumeric: "tabular-nums" }}>
                      <span style={{ fontSize: 15, fontWeight: 700 }}>{typeof idx.price === "number" ? idx.price.toFixed(2) : "—"}</span>
                      <span style={{ fontSize: 13, fontWeight: 700, color: pc(idx.change) }}>{fmtPct(idx.change, 2)}</span>
                      <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "baseline", gap: 6, fontSize: 10 }}>
                        {idx.cr != null && <span style={{ color: idx.cr >= 70 ? A.green : idx.cr <= 30 ? A.red : A.textMuted }}>CR {idx.cr}%</span>}
                        {s && (
                          <span
                            style={{ color: s.dd >= 6 ? A.red : s.dd >= 4 ? A.yellow : A.textMuted, fontWeight: s.dd >= 4 ? 700 : 400 }}
                            title="Distribution days, last 25 sessions (down ≥ 0.2% on higher volume; drops off after a 5% rally)"
                          >
                            {s.dd} dist
                          </span>
                        )}
                      </span>
                    </div>
                    {s ? (
                      <>
                        <div style={{ margin: "4px 0" }}><IndexSpark s={s.spark} A={A} color={col} w={195} h={32} /></div>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 2 }}>
                          {statCell("1W", s.w1)}
                          {statCell("1M", s.m1)}
                          {statCell("YTD", s.ytd)}
                          {statCell("OFF HI", s.off, "Off the 52-week high")}
                          {statCell("21E", s.v21, "Distance from the 21-day EMA")}
                          {statCell(`50D ${s.s50Rising ? "↗" : "↘"}`, s.v50, s.s50Rising ? "50-day rising" : "50-day falling")}
                          {statCell("200D", s.v200, "Distance from the 200-day")}
                        </div>
                      </>
                    ) : (
                      <div style={{ fontSize: 10, color: A.textMuted, marginTop: 4 }}>
                        {idx.maStatus || "Loading index bars…"}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Macro Cross-Asset & Breadth Pills (VIX, DXY, BTC, GOLD, SILVER, OIL, 10Y, >50MA, 4% Movers, T2108) */}
        {(macroPills.length > 0 || liveTnx || baseMkt.breadth?.pctAbove50 != null || (baseMkt.breadth?.up4 != null && baseMkt.breadth?.down4 != null) || baseMkt.breadth?.t2108 != null) && (
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginBottom: 8 }}>
            {macroPills.map((p) => {
              const active = chartTicker === p.chartTicker;
              const isPos = p.invertColor ? p.change <= 0 : p.change >= 0;
              const chgColor = p.change == null ? A.textMuted : isPos ? A.green : A.red;
              const pxStr = p.price == null
                ? null
                : p.price >= 1000
                  ? Math.round(p.price).toLocaleString()
                  : p.price.toFixed(2);
              const chgStr = p.change != null ? `${p.change > 0 ? "+" : ""}${p.change.toFixed(2)}%` : "—";
              return (
                <button
                  key={p.id}
                  type="button"
                  className="tp-card-btn"
                  onClick={() => onTicker && onTicker(p.chartTicker)}
                  title={p.tip}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 11,
                    fontFamily: MONO,
                    fontVariantNumeric: "tabular-nums",
                    padding: "4px 10px",
                    borderRadius: 6,
                    background: active ? `${p.accent}22` : A.bg,
                    border: `1px solid ${active ? p.accent : A.border}`,
                    color: A.text,
                    cursor: onTicker ? "pointer" : "default",
                    whiteSpace: "nowrap",
                  }}
                >
                  <span style={{ color: p.accent, fontWeight: 800 }}>{p.label}</span>
                  {pxStr && <span style={{ color: A.textDim, fontWeight: 600 }}>{pxStr}</span>}
                  <span style={{ color: chgColor, fontWeight: 700 }}>{chgStr}</span>
                </button>
              );
            })}
            {liveTnx && (
              <button
                type="button"
                className="tp-card-btn"
                onClick={() => onTicker && onTicker("TLT")}
                title={`US 10-Year Treasury Yield${liveTnx.change != null ? ` (${fmtPct(liveTnx.change, 2)})` : ""} · click to chart TLT`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 11,
                  fontFamily: MONO,
                  fontVariantNumeric: "tabular-nums",
                  padding: "4px 10px",
                  borderRadius: 6,
                  background: chartTicker === "TLT" ? "rgba(167,139,250,0.16)" : A.bg,
                  border: `1px solid ${chartTicker === "TLT" ? "#a78bfa" : A.border}`,
                  color: A.text,
                  cursor: onTicker ? "pointer" : "default",
                  whiteSpace: "nowrap",
                }}
              >
                <span style={{ color: "#a78bfa", fontWeight: 800 }}>10Y</span>
                <span style={{ color: A.text, fontWeight: 700 }}>{liveTnx.price.toFixed(2)}%</span>
              </button>
            )}
            {baseMkt.breadth?.pctAbove50 != null && (
              <span
                title="% of stocks trading above their 50-day moving average"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 11,
                  fontFamily: MONO,
                  fontVariantNumeric: "tabular-nums",
                  padding: "4px 10px",
                  borderRadius: 6,
                  background: A.bg,
                  border: `1px solid ${A.border}`,
                  color: A.text,
                  whiteSpace: "nowrap",
                }}
              >
                <span style={{ color: A.textMuted, fontWeight: 700 }}>&gt;50MA</span>
                <span style={{ color: baseMkt.breadth.pctAbove50 >= 50 ? A.green : baseMkt.breadth.pctAbove50 <= 30 ? A.red : A.yellow, fontWeight: 700 }}>
                  {baseMkt.breadth.pctAbove50}%
                </span>
              </span>
            )}
            {baseMkt.breadth?.up4 != null && baseMkt.breadth?.down4 != null && (
              <button
                type="button"
                className="tp-pill"
                onClick={() => openBreadthChart("m4", 1)}
                title="Stockbee 4% daily movers (up 4%+ vs down 4%+) — click to view historical chart"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 11,
                  fontFamily: MONO,
                  fontVariantNumeric: "tabular-nums",
                  padding: "4px 10px",
                  borderRadius: 6,
                  background: A.bg,
                  border: `1px solid ${A.border}`,
                  color: A.textDim,
                  whiteSpace: "nowrap",
                  cursor: "pointer",
                }}
              >
                <span style={{ color: A.textMuted, fontWeight: 700 }}>4% Movers</span>
                <span>
                  <strong style={{ color: A.green }}>{baseMkt.breadth.up4}↑</strong>
                  {" / "}
                  <strong style={{ color: A.red }}>{baseMkt.breadth.down4}↓</strong>
                </span>
              </button>
            )}
            {baseMkt.breadth?.t2108 != null && (
              <span
                title="T2108 (% of NYSE stocks above their 40-day MA)"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 11,
                  fontFamily: MONO,
                  fontVariantNumeric: "tabular-nums",
                  padding: "4px 10px",
                  borderRadius: 6,
                  background: A.bg,
                  border: `1px solid ${A.border}`,
                  color: A.text,
                  whiteSpace: "nowrap",
                }}
              >
                <span style={{ color: A.textMuted, fontWeight: 700 }}>T2108</span>
                <span style={{ color: baseMkt.breadth.t2108 >= 60 ? A.green : baseMkt.breadth.t2108 <= 25 ? A.red : A.text, fontWeight: 700 }}>
                  {baseMkt.breadth.t2108}%
                </span>
              </span>
            )}
          </div>
        )}

        {/* Overnight Futures Strip */}
        {futures.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 8, padding: "6px 8px", background: A.bg, border: `1px solid ${A.border}`, borderRadius: 6, fontSize: 10, fontFamily: MONO }}>
            <span style={{ color: A.textMuted, fontWeight: 700 }}>FUTURES:</span>
            {futures.map((f) => (
              <span key={f.name} style={{ color: A.textDim }}>
                <strong style={{ color: A.text }}>{f.name}</strong>{" "}
                <span style={{ color: pc(f.changePct), fontWeight: 700 }}>{fmtPct(f.changePct, 2)}</span>
              </span>
            ))}
          </div>
        )}

        {/* Sector Rotation Strip */}
        {liveSectors && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, fontSize: 11, color: A.textDim, fontFamily: MONO, marginBottom: 6 }}>
            <span>
              Sectors <strong style={{ color: A.text }}>{liveSectors.positive}/{liveSectors.total}</strong> green
              {" · "}Top: <span style={{ color: A.green }}>{liveSectors.leaders.map((s) => `${s.ticker} ${fmtPct(s.change, 1)}`).join(", ")}</span>
              {" · "}Lag: <span style={{ color: A.red }}>{liveSectors.laggards.map((s) => `${s.ticker} ${fmtPct(s.change, 1)}`).join(", ")}</span>
            </span>
          </div>
        )}

        {/* O'Neil Market-Top Defensive Rotation & "Turkeys Flying" Gauge */}
        {oneilGauge && (() => {
          const gauge = oneilGauge;
          const gColor = gauge.status === "WARNING" ? A.red : gauge.status === "CAUTION" ? "#fbbf24" : A.green;
          const gTip = gauge.signals.length
            ? `O'Neil Market-Top Tape Signals: ${gauge.signals.join(" · ")}${gauge.churningLeaders.length ? ` · Churning RS90+: ${gauge.churningLeaders.join(", ")}` : ""}`
            : "O'Neil Market-Top Tape Check: Growth outperforming Defensives, leaders acting constructively";
          return (
            <div
              title={gTip}
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 8,
                fontSize: 10.5,
                fontFamily: MONO,
                padding: "4px 8px",
                marginBottom: 6,
                borderRadius: 6,
                background: `${gColor}12`,
                border: `1px solid ${gColor}44`,
                color: A.textDim,
              }}
            >
              <span style={{ color: gColor, fontWeight: 800 }}>
                O&apos;NEIL TAPE: {gauge.status}
              </span>
              {gauge.defensiveMedianRs != null && gauge.growthMedianRs != null && (
                <span>
                  Def RS <strong style={{ color: gauge.defensiveSpread >= 5 ? "#fbbf24" : A.text }}>{gauge.defensiveMedianRs}</strong>
                  {" vs "}Gro <strong style={{ color: A.text }}>{gauge.growthMedianRs}</strong>
                  {" ("}
                  <span style={{ color: gauge.defensiveSpread > 0 ? "#fbbf24" : A.green, fontWeight: 700 }}>
                    {gauge.defensiveSpread > 0 ? "+" : ""}{gauge.defensiveSpread}
                  </span>
                  {")"}
                </span>
              )}
              {gauge.volGainersTotal >= 5 && (
                <span title={gauge.topTurkeys.length ? `Low-RS / sub-$15 vol gainers: ${gauge.topTurkeys.join(", ")}` : undefined}>
                  Turkeys{" "}
                  <strong style={{ color: gauge.turkeySharePct >= 55 ? A.red : gauge.turkeySharePct >= 42 ? "#fbbf24" : A.green }}>
                    {gauge.turkeySharePct}%
                  </strong>
                  <span style={{ color: A.textMuted }}> ({gauge.turkeyGainers}/{gauge.volGainersTotal})</span>
                </span>
              )}
              {gauge.leadersTotal >= 10 && (
                <span title={gauge.churningLeaders.length ? `RS 90+ leaders stalling on heavy vol: ${gauge.churningLeaders.join(", ")}` : undefined}>
                  RS90+ Churn{" "}
                  <strong style={{ color: gauge.leaderChurnPct >= 22 ? A.red : gauge.leaderChurnPct >= 14 ? "#fbbf24" : A.green }}>
                    {gauge.leaderChurn}/{gauge.leadersTotal}
                  </strong>
                </span>
              )}
            </div>
          );
        })()}

        {/* Market Commentary Bullets */}
        {Array.isArray(baseMkt.commentary) && baseMkt.commentary.length > 0 && (
          <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 11.5, color: A.text, lineHeight: 1.55 }}>
            {baseMkt.commentary.map((c, i) => <li key={i} style={{ marginBottom: 3 }}>{c}</li>)}
          </ul>
        )}
            </>
          ) : null}
        />
      </div>

      {(ph.id === "premarket" || ph.id === "open") && EpCard}

      {/* Breakouts & Volume Movers Table */}
      <div id="sec-breakouts" style={{ scrollMarginTop: 96 }}>
      <Card
        A={A}
        title="Breakouts & Intraday Volume Movers"
        sub={
          catTab === "ext"
            ? `Pre-market (${extMeta.pmCount}) & after-hours (${extMeta.ahCount}) · click any row to chart`
            : `${liveComputed?.isLive ? "Live 60s · " : ""}${baseFilter === "adr5liq" ? "Base: ADR 5%+ Liq · " : baseFilter === "core" ? "Base: >50d Leaders · " : "Entire universe · "}${allSortedMovers.length > sortedMovers.length ? `top ${sortedMovers.length} of ${allSortedMovers.length}` : `${sortedMovers.length} shown`} · click A+ to inspect · click any row to chart`
        }
        right={
          <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => applyGotoPreset(TODAYS_BEST_PRESET)}
              title="1-click Today's Best (5-rule Mechanical Lock-In): Live Breakouts · CR ≥ 75% · ZVR 1.3–8× · Chg ≥ +3% · 2+ BO tags or ZANGER/QMAG · RS ≥ 50 · ADR ≥ 3% · ≥$20M · auto-checks 30m bars for 🔒 LOCK (ORH + VWAP + RVol↑) · ranked by A+ Score · bookmark ?preset=best"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                background: isTodaysBestActive ? "rgba(34,197,94,0.22)" : "rgba(34,197,94,0.08)",
                border: `1px solid ${isTodaysBestActive ? "#22c55e" : "rgba(34,197,94,0.45)"}`,
                color: "#22c55e",
                borderRadius: 6,
                padding: "3px 8px",
                fontSize: 10.5,
                fontWeight: 800,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              <span>🏆 Today&apos;s Best</span>
              {todaysBestCount > 0 && (
                <span style={{ fontFamily: MONO, fontSize: 9.5, opacity: 0.85 }}>
                  {todaysBestCount}
                </span>
              )}
            </button>
            {moreControlsOpen && (
              <>
            <span aria-hidden="true" style={{ width: 1, height: 14, background: A.border, margin: "0 2px" }} />
            <button
              type="button"
              onClick={() => applyGotoPreset(PULLBACK_PRESET)}
              title="[First Hour] 50d/8w Pullback Leaders: >50d Leaders · RS ≥ 85 · ADR ≥ 3.5% · ≥$20M · No Health · Near/below 20d SMA (−12%..+1%, ≤22% off 52wH, dry vol) · excludes rolling-over ROC² layers (≤ −15) · sorted by RS"
              style={{
                display: "inline-flex",
                alignItems: "center",
                background: isPullbackPresetActive ? "rgba(251,146,60,0.18)" : "transparent",
                border: `1px solid ${isPullbackPresetActive ? "#fb923c" : A.border}`,
                color: isPullbackPresetActive ? "#fb923c" : A.textDim,
                borderRadius: 6,
                padding: "3px 7px",
                fontSize: 10.5,
                fontWeight: isPullbackPresetActive ? 800 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              Pullback
            </button>
            <button
              type="button"
              onClick={() => applyGotoPreset(EARLY_PRESET)}
              title="[First Hour] Early Wake-Up: >50d Leaders · RS ≥ 85 · ADR ≥ 3.5% · Fresh + EMA + ≤15% 52wH · Early (green/above open, ≤ 1.15× ADR — no chases) · sorted by RS"
              style={{
                display: "inline-flex",
                alignItems: "center",
                background: isEarlyPresetActive ? "rgba(52,211,153,0.18)" : "transparent",
                border: `1px solid ${isEarlyPresetActive ? "#34d399" : A.border}`,
                color: isEarlyPresetActive ? "#34d399" : A.textDim,
                borderRadius: 6,
                padding: "3px 7px",
                fontSize: 10.5,
                fontWeight: isEarlyPresetActive ? 800 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              Early
            </button>
            <button
              type="button"
              onClick={() => applyGotoPreset(TIGHT_BASES_PRESET)}
              title="[First Hour] Tight Bases: >50d Leaders · 2DT (2-Day Tight coil) · Fresh + EMA Stack · ≤15% 52wH · RS ≥ 80 · ADR ≥ 3.5% · sorted by RS"
              style={{
                display: "inline-flex",
                alignItems: "center",
                background: isTightBasesPresetActive ? `${A.cyan}22` : "transparent",
                border: `1px solid ${isTightBasesPresetActive ? A.cyan : A.border}`,
                color: isTightBasesPresetActive ? A.cyan : A.textDim,
                borderRadius: 6,
                padding: "3px 7px",
                fontSize: 10.5,
                fontWeight: isTightBasesPresetActive ? 800 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              Tight Bases
            </button>
              </>
            )}
            <span aria-hidden="true" style={{ width: 1, height: 14, background: A.border, margin: "0 2px" }} />
            <button
              type="button"
              onClick={() => applyGotoPreset(gotoPreset)}
              title={`[Mid-Day / Power Hour] 1-click Go-To screen (${gotoPreset.catTab === "all" ? "All Stocks" : gotoPreset.catTab} · ${gotoPreset.baseFilter === "all" ? "All Universe" : gotoPreset.baseFilter}${gotoPreset.onlyNear52w ? " · ≤15% 52wH" : ""}${gotoPreset.onlyFresh ? " · Fresh" : ""}${gotoPreset.onlyEmaStack ? " · EMA Stack" : ""}${gotoPreset.minDollarVol ? ` · ≥$${Math.round(gotoPreset.minDollarVol / 1e6)}M` : ""}${gotoPreset.onlyPp ? " · PP≥2" : ""}${gotoPreset.noHealth ? " · No Health" : ""}${gotoPreset.excludedThemes?.length ? ` · ${gotoPreset.excludedThemes.length} themes excluded` : ""}) · bookmark ?preset=goto`}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                background: isGotoActive ? "rgba(251,191,36,0.18)" : "transparent",
                border: `1px solid ${isGotoActive ? "#fbbf24" : A.border}`,
                color: isGotoActive ? "#fbbf24" : A.textDim,
                borderRadius: 6,
                padding: "3px 7px",
                fontSize: 10.5,
                fontWeight: isGotoActive ? 800 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              <span>★ Go-To</span>
            </button>
            <button
              type="button"
              onClick={() => applyGotoPreset(BREAKOUTS_PRESET)}
              title="[Mid-Day / Power Hour] Breakouts: Breakouts tab · ≤15% 52wH · ZVR ≥ 1.5x · RS ≥ 75 · ADR ≥ 3.5% · ≥$20M · No Health"
              style={{
                display: "inline-flex",
                alignItems: "center",
                background: isBreakoutsPresetActive ? `${A.green}22` : "transparent",
                border: `1px solid ${isBreakoutsPresetActive ? A.green : A.border}`,
                color: isBreakoutsPresetActive ? A.green : A.textDim,
                borderRadius: 6,
                padding: "3px 7px",
                fontSize: 10.5,
                fontWeight: isBreakoutsPresetActive ? 800 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              Breakouts
            </button>
            <button
              type="button"
              onClick={() => applyGotoPreset(POWER_FLAGS_PRESET)}
              title={`[Next-BB Power Flags] My 2026 DNA ≥ 75 (A/A+) · $5B+ cap & $75M+ ADV ($10B+ full size, $5–10B ½ size) · ≤+15% prior 20d SMA · ≤8% off 52wH · ER > 10d · 2DT / Anticipation / tight flag or live breakout (${powerFlagsList.length} total${powerFlagsBoCount ? ` · ${powerFlagsBoCount} breaking out live` : ""}) · bookmark ?preset=power-flags`}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                background: isPowerFlagsPresetActive ? "rgba(249,115,22,0.22)" : "transparent",
                border: `1px solid ${isPowerFlagsPresetActive ? "#f97316" : A.border}`,
                color: isPowerFlagsPresetActive ? "#fb923c" : A.textDim,
                borderRadius: 6,
                padding: "3px 7px",
                fontSize: 10.5,
                fontWeight: isPowerFlagsPresetActive ? 800 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              <span>🚩 Power Flags</span>
              {powerFlagsList.length > 0 && (
                <span style={{ fontFamily: MONO, fontSize: 9.5, color: powerFlagsBoCount > 0 ? A.green : undefined, opacity: 0.9 }}>
                  {powerFlagsBoCount > 0 ? `${powerFlagsBoCount}🚀·${powerFlagsList.length}` : powerFlagsList.length}
                </span>
              )}
            </button>
            {moreControlsOpen && (
            <button
              type="button"
              onClick={() => applyGotoPreset(CONFLUENCE_PRESET)}
              title={`[Dual-Engine + 5-Pt Tier-1 Confluence] Theme & Layer Tail-Wind (Leading/Emerging · ROC²↗ · Layer Flow · Cluster, excludes ROC²↘ ≤ −15) × Breakout & Setup Engine (★ Go-To · Zanger/Stockbee/QMAG · 2DT · Early · PB50 · A+) · Dual: ${confluenceScan.counts.apex} APEX · ${confluenceScan.counts.dual} Dual | 5-Pt Tier-1: ${tier1Confluence.fiveOfFiveCount} (5/5) · ${tier1Confluence.fourOfFiveCount} (4/5) · ${tier1Confluence.tier1Count} total · bookmark ?preset=confluence`}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                background: isConfluencePresetActive ? "rgba(16,185,129,0.20)" : "transparent",
                border: `1px solid ${isConfluencePresetActive ? "#10b981" : A.border}`,
                color: isConfluencePresetActive ? "#10b981" : A.textDim,
                borderRadius: 6,
                padding: "3px 7px",
                fontSize: 10.5,
                fontWeight: isConfluencePresetActive ? 800 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              <span>⚡ Confluence</span>
              {confluenceScan.counts.dual > 0 && (
                <span style={{ fontFamily: MONO, fontSize: 9.5, opacity: 0.85 }}>
                  {confluenceScan.counts.apex > 0
                    ? `${confluenceScan.counts.apex}★`
                    : confluenceScan.counts.dual}
                </span>
              )}
            </button>
            )}
            <span aria-hidden="true" style={{ width: 1, height: 14, background: A.border, margin: "0 2px" }} />
            <button
              type="button"
              onClick={() => applyGotoPreset(ALL_PRESET)}
              title="[Theme Squeeze / Full Tape] All Stocks · All Universe · ≥$20M · No Health · ADR ≥ 3% · ZVR Any · RS Any (sort by ZVR or click 9M for beaten-down theme squeezes)"
              style={{
                display: "inline-flex",
                alignItems: "center",
                background: !onlyWatchlist && isAllPresetActive ? "rgba(56,189,248,0.18)" : "transparent",
                border: `1px solid ${!onlyWatchlist && isAllPresetActive ? "#38bdf8" : A.border}`,
                color: !onlyWatchlist && isAllPresetActive ? "#38bdf8" : A.textDim,
                borderRadius: 6,
                padding: "3px 7px",
                fontSize: 10.5,
                fontWeight: !onlyWatchlist && isAllPresetActive ? 800 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              All
            </button>
            <button
              type="button"
              onClick={() => {
                setLayerFilter(null);
                if (catTab === "ext") setCatTab("all");
                setOnlyWatchlist((v) => !v);
              }}
              title="Show only tickers in your Watchlist stalking list (live ZVR, CR, Chg%, Thrust & real-candle Score)"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                background: onlyWatchlist ? "rgba(251,191,36,0.20)" : "transparent",
                border: `1px solid ${onlyWatchlist ? "#fbbf24" : A.border}`,
                color: onlyWatchlist ? "#fbbf24" : A.textDim,
                borderRadius: 6,
                padding: "3px 7px",
                fontSize: 10.5,
                fontWeight: onlyWatchlist ? 800 : 600,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              ★ Watchlist{wlSet.size > 0 ? ` (${wlSet.size})` : ""}
            </button>
            {moreControlsOpen && customPresets.slice(0, 2).map((cp) => {
              const active = activeCustomPresetId === cp.id;
              return (
                <button
                  key={cp.id}
                  type="button"
                  onClick={() => applyGotoPreset(cp.config)}
                  title={`Load saved preset "${cp.name}"`}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    background: active ? `${A.purple || "#a78bfa"}22` : "transparent",
                    border: `1px solid ${active ? (A.purple || "#a78bfa") : A.border}`,
                    color: active ? (A.purple || "#a78bfa") : A.textDim,
                    borderRadius: 6,
                    padding: "3px 7px",
                    fontSize: 10.5,
                    fontWeight: active ? 800 : 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    maxWidth: 110,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {cp.name}
                </button>
              );
            })}
            {moreControlsOpen && catTab !== "ext" && (
              <div ref={presetsMenuRef} style={{ position: "relative", display: "inline-flex" }}>
                <button
                  type="button"
                  onClick={() => setPresetsMenuOpen((v) => !v)}
                  aria-expanded={presetsMenuOpen}
                  title="Save or load custom filter presets"
                  style={{
                    background: presetsMenuOpen || presetToast ? `${A.cyan}1f` : "transparent",
                    border: `1px solid ${presetsMenuOpen || presetToast ? A.cyan : A.border}`,
                    color: presetsMenuOpen || presetToast ? A.cyan : A.textMuted,
                    borderRadius: 6,
                    padding: "3px 7px",
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {presetToast || (customPresets.length > 0 ? `Save / Load (${customPresets.length}) ▾` : "+ Save ▾")}
                </button>
                {presetsMenuOpen && (
                  <div
                    style={{
                      position: "absolute",
                      right: 0,
                      top: "calc(100% + 5px)",
                      zIndex: 45,
                      width: 256,
                      background: A.bgCard,
                      border: `1px solid ${A.borderLight || A.border}`,
                      borderRadius: 8,
                      boxShadow: A.shadow || "0 10px 28px rgba(0,0,0,0.45)",
                      padding: 9,
                      display: "flex",
                      flexDirection: "column",
                      gap: 7,
                    }}
                  >
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        saveCustomPreset(presetNameDraft);
                      }}
                      style={{ display: "flex", gap: 5 }}
                    >
                      <input
                        type="text"
                        value={presetNameDraft}
                        onChange={(e) => setPresetNameDraft(e.target.value)}
                        placeholder={`Preset name (Custom ${customPresets.length + 1})`}
                        maxLength={28}
                        style={{
                          flex: 1,
                          minWidth: 0,
                          background: A.bg,
                          border: `1px solid ${A.border}`,
                          borderRadius: 5,
                          color: A.text,
                          fontSize: 11,
                          padding: "3px 7px",
                          outline: "none",
                        }}
                      />
                      <button
                        type="submit"
                        style={{
                          background: `${A.green}22`,
                          border: `1px solid ${A.green}`,
                          color: A.green,
                          borderRadius: 5,
                          padding: "3px 8px",
                          fontSize: 10.5,
                          fontWeight: 700,
                          cursor: "pointer",
                          whiteSpace: "nowrap",
                        }}
                      >
                        Save
                      </button>
                    </form>
                    <button
                      type="button"
                      onClick={saveCurrentAsGoto}
                      style={{
                        textAlign: "left",
                        background: "transparent",
                        border: `1px solid ${A.border}`,
                        borderRadius: 5,
                        padding: "4px 7px",
                        fontSize: 10.5,
                        fontWeight: 600,
                        color: "#fbbf24",
                        cursor: "pointer",
                      }}
                    >
                      ★ Overwrite Go-To with current filters
                    </button>
                    {customPresets.length > 0 && (
                      <div style={{ borderTop: `1px solid ${A.border}`, paddingTop: 6, display: "flex", flexDirection: "column", gap: 3 }}>
                        <div style={{ fontSize: 9.5, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4, textTransform: "uppercase" }}>
                          Saved Custom Presets
                        </div>
                        {customPresets.map((cp) => {
                          const active = activeCustomPresetId === cp.id;
                          return (
                            <div
                              key={cp.id}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 5,
                                padding: "2px 4px",
                                borderRadius: 5,
                                background: active ? A.bgHover : "transparent",
                              }}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  applyGotoPreset(cp.config);
                                  setPresetsMenuOpen(false);
                                }}
                                style={{
                                  flex: 1,
                                  textAlign: "left",
                                  background: "none",
                                  border: "none",
                                  padding: "2px 2px",
                                  color: active ? (A.purple || "#a78bfa") : A.text,
                                  fontSize: 11,
                                  fontWeight: active ? 700 : 500,
                                  cursor: "pointer",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {cp.name}
                              </button>
                              <button
                                type="button"
                                onClick={() => deleteCustomPreset(cp.id)}
                                title={`Delete preset "${cp.name}"`}
                                aria-label={`Delete preset ${cp.name}`}
                                style={{
                                  background: "none",
                                  border: "none",
                                  color: A.textMuted,
                                  cursor: "pointer",
                                  fontSize: 11,
                                  padding: "1px 4px",
                                }}
                              >
                                ✕
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            <CopyTickersBtn
              A={A}
              tickers={catTab === "ext" ? extMeta.tickers : sortedMovers.map((m) => m.ticker)}
              label="Copy"
            />
            {powerFlagsTvTickers.length > 0 && (
              <CopyTickersBtn
                A={A}
                tickers={powerFlagsTvTickers}
                label="Copy 🚩"
              />
            )}
            <button
              type="button"
              onClick={toggleMoreControls}
              aria-expanded={moreControlsOpen}
              title={moreControlsOpen ? "Hide advanced preset, surging layer, and breakout-type bars" : "Show all advanced presets (Pullback/Early/Tight/Confluence), category counts, Surging Live, and TYPE filters"}
              style={{
                background: moreControlsOpen ? `${A.cyan}1f` : "transparent",
                border: `1px solid ${moreControlsOpen ? A.cyan : A.border}`,
                color: moreControlsOpen ? A.cyan : A.textMuted,
                borderRadius: 6,
                padding: "3px 7px",
                fontSize: 10.5,
                fontWeight: 700,
                fontFamily: MONO,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {moreControlsOpen ? "Less ▴" : "More ▾"}
            </button>
          </div>
        }
      >
        {/* Compact single-row Category Tabs + Base Filters (tucked behind More ▾ by default for calm UI) */}
        {moreControlsOpen && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4, marginBottom: 7 }}>
          {CAT_TABS.map(([id, icon, name, color, tip]) => {
            const active = catTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => pickCatTab(id)}
                title={`${name} — ${tip}`}
                aria-label={`${name} (${catCounts[id]})`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  background: active ? `${color}1f` : A.bg,
                  border: `1px solid ${active ? color : A.border}`,
                  color: active ? color : A.textDim,
                  borderRadius: 6,
                  padding: "3px 7px",
                  fontSize: 11,
                  fontWeight: active ? 700 : 600,
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                <span style={{ lineHeight: 1 }}>{icon}</span>
                <span style={{ opacity: 0.9, fontSize: 10.5, fontFamily: MONO, fontVariantNumeric: "tabular-nums" }}>{catCounts[id]}</span>
              </button>
            );
          })}
          {catTab !== "ext" && (
            <>
              <span aria-hidden="true" style={{ width: 1, height: 16, background: A.border, margin: "0 3px" }} />
              {BASE_FILTERS.map(([id, icon, name, color, tip]) => {
                const active = baseFilter === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => pickBaseFilter(id)}
                    title={`Base: ${name} — ${tip}`}
                    aria-label={`Base: ${name} (${baseCounts[id]})`}
                    style={{
                      ...chipStyle(active, color),
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      padding: "3px 7px",
                    }}
                  >
                    <span style={{ lineHeight: 1 }}>{icon}</span>
                    <span style={{ opacity: 0.85, fontFamily: MONO, fontSize: 10.5, fontVariantNumeric: "tabular-nums" }}>{baseCounts[id]}</span>
                  </button>
                );
              })}
            </>
          )}
        </div>
        )}

        {catTab === "ext" ? (
          <ExtHoursMovers
            A={A}
            pipeline={pipeline}
            stockMap={stockMap}
            tickerLayer={tickerLayer}
            onTicker={onTicker}
            chartTicker={chartTicker}
            onLayer={onLayer}
          />
        ) : (
        <>
        {/* Live Intraday Surging Layers Strip (tucked behind More ▾ by default) */}
        {moreControlsOpen && surgingLayersTop.length > 0 && (
          <div
            style={{
              display: "flex",
              flexWrap: "nowrap",
              alignItems: "center",
              gap: 5,
              overflowX: "auto",
              scrollbarWidth: "thin",
              marginBottom: 6,
              padding: "5px 8px",
              background: "rgba(249,115,22,0.06)",
              border: `1px solid ${layerFilter ? "#fb923c" : "rgba(249,115,22,0.28)"}`,
              borderRadius: 6,
            }}
          >
            <span
              title="Live intraday surging layers ranked by median Chg% vs SPY × % green × ZVR pace + active breakouts (updates every 60s). Click any layer to inspect all its liquid stocks immediately."
              style={{ fontSize: 10, fontWeight: 800, color: "#fb923c", letterSpacing: 0.4, marginRight: 2, flexShrink: 0, whiteSpace: "nowrap" }}
            >
              🔥 SURGING{liveComputed?.isLive ? " LIVE" : ""}
            </span>
            {surgingLayersTop.map((sl) => {
              const active = layerFilter === sl.key;
              const moversTip = sl.topMovers.length
                ? ` · Movers: ${sl.topMovers.map((m) => `${m.t} ${m.chg >= 0 ? "+" : ""}${m.chg}%${m.zvr ? ` (${m.zvr}×)` : ""}`).join(", ")}`
                : "";
              const tip = `${sl.theme} · ${sl.name} · Med ${sl.medChg >= 0 ? "+" : ""}${sl.medChg.toFixed(1)}%${sl.vsSpy != null ? ` (${sl.vsSpy >= 0 ? "+" : ""}${sl.vsSpy.toFixed(1)}% vsSPY)` : ""} · ${sl.green}/${sl.n} green (${sl.pctGreen}%)${sl.avgZvr != null ? ` · Avg ZVR ${sl.avgZvr.toFixed(1)}×` : ""}${sl.breakouts > 0 ? ` · ${sl.breakouts} BO` : ""}${sl.now != null ? ` · Lyr RS ${Math.round(sl.now)}` : ""}${sl.roc2 != null ? ` · ROC² ${sl.roc2 > 0 ? "+" : ""}${sl.roc2}` : ""}${moversTip}. Click to show all liquid stocks in this layer.`;
              return (
                <button
                  key={sl.key}
                  type="button"
                  onClick={() => {
                    if (active) {
                      setLayerFilter(null);
                    } else {
                      setThemeFilter(null);
                      setLayerFilter(sl.key);
                      setShowAllMovers(false);
                    }
                  }}
                  title={tip}
                  style={{
                    ...chipStyle(active, "#fb923c"),
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  <span style={{ fontWeight: active ? 800 : 600 }}>{sl.name}</span>
                  <span style={{ fontFamily: MONO, fontSize: 10, color: active ? "#fff" : A.green, fontWeight: 700 }}>
                    +{sl.medChg.toFixed(1)}%
                  </span>
                  <span style={{ fontFamily: MONO, fontSize: 9.5, opacity: 0.78 }}>
                    {sl.green}/{sl.n}
                  </span>
                  {sl.avgZvr != null && sl.avgZvr >= 1.25 && (
                    <span style={{ fontFamily: MONO, fontSize: 9.5, color: active ? "#fde68a" : (sl.avgZvr >= 1.7 ? "#fbbf24" : A.cyan), fontWeight: 700 }}>
                      {sl.avgZvr.toFixed(1)}×
                    </span>
                  )}
                  {sl.breakouts > 0 && (
                    <span style={{ fontFamily: MONO, fontSize: 9.5, color: active ? "#fde68a" : "#fbbf24", fontWeight: 700 }}>
                      ⚡{sl.breakouts}
                    </span>
                  )}
                </button>
              );
            })}
            {layerFilter && (
              <button
                type="button"
                onClick={() => setLayerFilter(null)}
                title="Clear surging layer filter and return to preset"
                style={{ ...chipStyle(true, A.cyan), marginLeft: "auto", flexShrink: 0, fontFamily: MONO, fontSize: 10 }}
              >
                {activeLayerMeta ? `${activeLayerMeta.name} (${filteredRows.length})` : "Layer"} ✕
              </button>
            )}
          </div>
        )}
        {/* Leading & Emerging Themes Filter Strip (tucked behind More ▾ by default — Themes ▾ dropdown stays visible) */}
        {moreControlsOpen && (visibleTopThemes.length > 0 || extraThemeChip) && (
          <div
            style={{
              display: "flex",
              flexWrap: "nowrap",
              alignItems: "center",
              gap: 5,
              overflowX: "auto",
              scrollbarWidth: "thin",
              marginBottom: 8,
              padding: "5px 8px",
              background: A.bg,
              border: `1px solid ${A.border}`,
              borderRadius: 6,
            }}
          >
            <span
              title="All themes with stocks in the current table, ordered left-to-right by live Day Thrust"
              style={{ fontSize: 10, fontWeight: 700, color: A.textMuted, letterSpacing: 0.5, marginRight: 2, flexShrink: 0 }}
            >
              THEMES
            </span>
            <button onClick={() => { setThemeFilter(null); setLayerFilter(null); }} style={chipStyle(!themeFilter && !layerFilter, A.green)}>All</button>
            {visibleTopThemes.map((t) => {
              const active = themeFilter === t.theme && !layerFilter;
              const c = statusColor(t.st, A);
              const thr = t.dayFlow?.thrust;
              const thrTip = thr != null ? `Day Thrust ${thr > 0 ? "+" : ""}${thr.toFixed(1)}` : null;
              const rankTip = t.now != null ? `rank ${Math.round(t.now)}` : "sector";
              return (
                <button
                  key={t.themeId || t.theme}
                  onClick={() => { setLayerFilter(null); setThemeFilter(active ? null : t.theme); }}
                  title={`${t.theme} · ${[thrTip, rankTip].filter(Boolean).join(" · ")}${t.hasWarn ? " · contains layers with distrib/exiting flags" : ""}`}
                  style={chipStyle(active, c)}
                >
                  {t.theme}
                  <span style={{ opacity: 0.75, marginLeft: 4, fontFamily: MONO }}>{t.hits}</span>
                  {t.hasWarn && <span style={{ color: "#f59e0b", marginLeft: 3 }}>•</span>}
                </button>
              );
            })}
            {extraThemeChip && (
              <button onClick={() => setThemeFilter(null)} style={chipStyle(true, A.cyan)} title="Clear theme filter">
                {extraThemeChip} ✕
              </button>
            )}
          </div>
        )}

        {/* Sub-filters: calm 1-row bar by default; TYPE + 9M + 30m tucked behind More ▾ */}
        <div style={{ marginBottom: 6, paddingBottom: 6, borderBottom: `1px solid ${A.border}` }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            {moreControlsOpen && (showZvrFilter ? (
              <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
                <span style={{ fontSize: 10, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4 }}>TYPE</span>
                <button onClick={() => setBoFilter(null)} style={chipStyle(!boFilter, A.green)}>All</button>
                {BO_KEYS.map((k) => {
                  const bm = BO_META[k];
                  return (
                    <button key={k} onClick={() => setBoFilter(boFilter === k ? null : k)} title={bm.tip} style={{ ...chipStyle(boFilter === k, bm.color), fontFamily: MONO, fontSize: 10.5 }}>
                      {bm.label} <span style={{ opacity: 0.75 }}>{boTypeCounts[k]}</span>
                    </button>
                  );
                })}
                <span style={{ color: A.border, fontSize: 10, userSelect: "none" }}>+</span>
                <button
                  onClick={() => setOnly9M((v) => !v)}
                  title="Secondary filter: ≥ 8.9M shares traded on the day (combines with ZNG / 4% / $BO / QMAG)"
                  style={{ ...chipStyle(only9M, "#f97316"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  9M <span style={{ opacity: 0.75 }}>{count9M}</span>
                </button>
                <button
                  onClick={() => setOnlyOrh((v) => !v)}
                  title="On-demand 30m Opening Range High breakout (price > 9:30–10:00 ET high) · combines with TYPE filters · auto-opens 30m chart"
                  style={{ ...chipStyle(onlyOrh, "#22d3ee"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  ORH{(onlyOrh || countOrh > 0) && <> <span style={{ opacity: 0.75 }}>{countOrh}</span></>}
                </button>
                <button
                  onClick={() => setOnly30m((v) => !v)}
                  title="On-demand Triggered 30-Minute Pivot (broke above last red 30m bar high, not stopped) · combines with TYPE filters · auto-opens 30m chart"
                  style={{ ...chipStyle(only30m, "#10b981"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  30m{(only30m || count30m > 0) && <> <span style={{ opacity: 0.75 }}>{count30m}</span></>}
                </button>
                <button
                  onClick={toggleRvolBull}
                  title="On-demand 30m RVol@T Bull Surge: high Cum %ile (≥80th) + green 2×–4× RVol bars · auto-opens 30m RVol@T chart"
                  style={{ ...chipStyle(onlyRvolBull, "#22c55e"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  RVol↑{(onlyRvolBull || countRvolBull > 0) && <> <span style={{ opacity: 0.75 }}>{countRvolBull}</span></>}
                </button>
                <button
                  onClick={toggleRvolBear}
                  title="On-demand 30m RVol@T Bear Distribution: high Cum %ile (≥80th) + red 2×–4× RVol bars (switches to All Stocks if on Breakouts/All Movers) · auto-opens 30m RVol@T chart"
                  style={{ ...chipStyle(onlyRvolBear, "#f87171"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  RVol↓{(onlyRvolBear || countRvolBear > 0) && <> <span style={{ opacity: 0.75 }}>{countRvolBear}</span></>}
                </button>
                <button
                  onClick={() => setOnlyLockIn((v) => !v)}
                  title="5-Rule Mechanical Lock-In Breakout: CR ≥ 75% · ZVR 1.3–8× · Chg ≥ +3% · 2+ BO tags or ZANGER/QMAG · auto-checks 30m bars for 🔒 LOCK (ORH + VWAP + RVol↑)"
                  style={{ ...chipStyle(onlyLockIn, "#fbbf24"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  🔒 Lock-In <span style={{ opacity: 0.75 }}>{countLockIn}</span>
                </button>
                {onlyLockIn && isPre10amEt && (
                  <span
                    title="First 30 minutes (09:30–10:00 ET) carry higher open-print squat risk — highest close probability begins after 10:00–10:15 ET once 30m ORH sets"
                    style={{ fontSize: 9.5, fontFamily: MONO, color: "#fbbf24", fontWeight: 700 }}
                  >
                    ⏳ &lt;10:00 ET
                  </span>
                )}
                {(isRedSpyTape || onlyVsSpy) && (
                  <button
                    onClick={() => setOnlyVsSpy((v) => !v)}
                    title={isRedSpyTape
                      ? `Red-Tape RS Filter (SPY ${fmtPct(spyChg, 1)}): green stocks outperforming SPY by ≥ 0.4× ADR or +1.5%`
                      : `Intraday RS vs SPY (SPY ${fmtPct(spyChg, 1)}): green stocks outperforming SPY by ≥ 0.5× ADR or +2.0%`}
                    style={{ ...chipStyle(onlyVsSpy, "#22c55e"), fontFamily: MONO, fontSize: 10.5 }}
                  >
                    vs SPY+ <span style={{ opacity: 0.75 }}>{countVsSpy}</span>
                  </button>
                )}
                {bars30Loading ? (
                  <span style={{ fontSize: 9.5, fontFamily: MONO, color: A.textMuted }}>
                    30m… ({pivot30Scan.scanned})
                  </span>
                ) : (any30mFilter || onlyLockIn) && pivot30Scan.total > pivot30Scan.scanned ? (
                  <span
                    title={`Checked 30m intraday bars for the top ${pivot30Scan.scanned} of ${pivot30Scan.total} matching stocks${onlyRvolBear && !onlyRvolBull ? " (ranked by red volume pace)" : onlyRvolBull && onlyRvolBear ? " (60 bull + 60 bear by volume pace)" : onlyRvolBull ? " (ranked by green volume pace)" : " (ranked by live Thrust)"}. Narrow BASE, ADR, or Themes to scan 100%.`}
                    style={{ fontSize: 9.5, fontFamily: MONO, color: A.textMuted }}
                  >
                    top {pivot30Scan.scanned}/{pivot30Scan.total} checked
                  </span>
                ) : null}
              </div>
            ) : (
              <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
                <button
                  onClick={() => setOnly9M((v) => !v)}
                  title="Secondary filter: ≥ 8.9M shares traded on the day"
                  style={{ ...chipStyle(only9M, "#f97316"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  9M <span style={{ opacity: 0.75 }}>{count9M}</span>
                </button>
                <button
                  onClick={() => setOnlyOrh((v) => !v)}
                  title="On-demand 30m Opening Range High breakout (price > 9:30–10:00 ET high) · auto-opens 30m chart"
                  style={{ ...chipStyle(onlyOrh, "#22d3ee"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  ORH{(onlyOrh || countOrh > 0) && <> <span style={{ opacity: 0.75 }}>{countOrh}</span></>}
                </button>
                <button
                  onClick={() => setOnly30m((v) => !v)}
                  title="On-demand Triggered 30-Minute Pivot (broke above last red 30m bar high, not stopped) · auto-opens 30m chart"
                  style={{ ...chipStyle(only30m, "#10b981"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  30m{(only30m || count30m > 0) && <> <span style={{ opacity: 0.75 }}>{count30m}</span></>}
                </button>
                <button
                  onClick={toggleRvolBull}
                  title="On-demand 30m RVol@T Bull Surge: high Cum %ile (≥80th) + green 2×–4× RVol bars · auto-opens 30m RVol@T chart"
                  style={{ ...chipStyle(onlyRvolBull, "#22c55e"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  RVol↑{(onlyRvolBull || countRvolBull > 0) && <> <span style={{ opacity: 0.75 }}>{countRvolBull}</span></>}
                </button>
                <button
                  onClick={toggleRvolBear}
                  title="On-demand 30m RVol@T Bear Distribution: high Cum %ile (≥80th) + red 2×–4× RVol bars · auto-opens 30m RVol@T chart"
                  style={{ ...chipStyle(onlyRvolBear, "#f87171"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  RVol↓{(onlyRvolBear || countRvolBear > 0) && <> <span style={{ opacity: 0.75 }}>{countRvolBear}</span></>}
                </button>
                <button
                  onClick={() => setOnlyLockIn((v) => !v)}
                  title="5-Rule Mechanical Lock-In Breakout: CR ≥ 75% · ZVR 1.3–8× · Chg ≥ +3% · 2+ BO tags or ZANGER/QMAG · auto-checks 30m bars for 🔒 LOCK (ORH + VWAP + RVol↑)"
                  style={{ ...chipStyle(onlyLockIn, "#fbbf24"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  🔒 Lock-In <span style={{ opacity: 0.75 }}>{countLockIn}</span>
                </button>
                {bars30Loading ? (
                  <span style={{ fontSize: 9.5, fontFamily: MONO, color: A.textMuted }}>
                    30m… ({pivot30Scan.scanned})
                  </span>
                ) : (any30mFilter || onlyLockIn) && pivot30Scan.total > pivot30Scan.scanned ? (
                  <span
                    title={`Checked 30m intraday bars for the top ${pivot30Scan.scanned} of ${pivot30Scan.total} matching stocks${onlyRvolBear && !onlyRvolBull ? " (ranked by red volume pace)" : onlyRvolBull && onlyRvolBear ? " (60 bull + 60 bear by volume pace)" : onlyRvolBull ? " (ranked by green volume pace)" : " (ranked by live Thrust)"}. Narrow BASE, ADR, or Themes to scan 100%.`}
                    style={{ fontSize: 9.5, fontFamily: MONO, color: A.textMuted }}
                  >
                    top {pivot30Scan.scanned}/{pivot30Scan.total} checked
                  </span>
                ) : null}
              </div>
            ))}
            {!moreControlsOpen && (layerFilter || themeFilter) && (
              <button
                type="button"
                onClick={() => { setLayerFilter(null); setThemeFilter(null); }}
                style={{ ...chipStyle(true, A.cyan), fontFamily: MONO, fontSize: 10 }}
              >
                {activeLayerMeta ? activeLayerMeta.name : themeFilter} ✕
              </button>
            )}
            <div style={{ marginLeft: moreControlsOpen ? "auto" : 0, display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
              <button
                type="button"
                onClick={() => { setBlendCols([]); setMoverSort({ k: "factorScore", d: -1, chain: [] }); }}
                title="Unified 4-Pillar Score: Tape+RS (/30) · Efficiency (/20) · Inst DNA (/25) · Theme (/25, zeroed on ROC² rollovers)"
                style={{ ...chipStyle(blendCols.length === 0 && moverSort.k === "factorScore", "#22c55e"), fontFamily: MONO, fontSize: 10.5 }}
              >
                ⚡ Top Score
              </button>
              <button
                type="button"
                onClick={toggleBlendMode}
                title={blendCols.length > 0
                  ? `Multi-Column Rank Blend active (${blendCols.map((k) => BLEND_COL_LABELS[k] || k).join(" + ")}): click any column header to add/remove it, or click here to exit`
                  : "Multi-Column Rank Blend: averages each stock's 0–100 percentile rank across every selected column (starts with ZVR + CR + RS + Score; tap any column header to customize)"}
                style={{ ...chipStyle(blendCols.length > 0, A.cyan), fontFamily: MONO, fontSize: 10.5 }}
              >
                {blendCols.length > 0
                  ? `⊞ Blend: ${blendCols.map((k) => BLEND_COL_LABELS[k] || k).join(" + ")} ✕`
                  : "⊞ Blend"}
              </button>
              {moversOrderChanged && (
                <button
                  type="button"
                  onClick={() => setPinnedOrder(null)}
                  title="Row order locked while stepping through charts so tickers don't jump — click to apply latest live sort"
                  style={{ ...chipStyle(true, "#f59e0b"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  ↻ Re-sort
                </button>
              )}
              <button
                type="button"
                onClick={toggleInstOnly}
                title="Filter Intraday Movers to Institutional $10B+ Market Cap & True Market Leaders (2026 audit: $10B+ = +$87.4K vs <$10B = -$32.7K)"
                style={{ ...chipStyle(instOnly, "#fbbf24"), fontFamily: MONO, fontSize: 10.5 }}
              >
                👑 $10B+ / TML ({countInst10b})
              </button>
              {moreControlsOpen && (
              <button
                type="button"
                onClick={() => setMinDollarVol((v) => (v > 0 ? 0 : 20e6))}
                title="Institutional liquidity filter: avg daily $ volume ≥ $20M (pick $50M+ or $100M+ inside Filters)"
                style={{ ...chipStyle(minDollarVol > 0, "#38bdf8"), fontFamily: MONO, fontSize: 10.5 }}
              >
                {minDollarVol >= 100e6 ? "$100M+" : minDollarVol >= 50e6 ? "$50M+" : "$20M+"}
              </button>
              )}
              <button
                type="button"
                onClick={toggleNoHealth}
                title="Exclude all Healthcare stocks (Biotech, Pharma, MedTech, Providers, etc.)"
                style={chipStyle(noHealth, "#f472b6")}
              >
                No Health
              </button>
              <div ref={themesMenuRef} style={{ position: "relative", display: "inline-flex" }}>
                <button
                  type="button"
                  onClick={() => setThemesMenuOpen((v) => !v)}
                  aria-expanded={themesMenuOpen}
                  title="Select or deselect specific themes to include/exclude from this table"
                  style={chipStyle(themesMenuOpen || totalExcludedCount > 0, totalExcludedCount > 0 ? A.cyan : A.text)}
                >
                  Themes
                  {totalExcludedCount > 0 && (
                    <span style={{ fontFamily: MONO, fontSize: 10, marginLeft: 4 }}>
                      {topThemes.length > 0 && hiddenInTableCount > topThemes.length / 2
                        ? `${selectedInTableCount} on`
                        : `${totalExcludedCount} off`}
                    </span>
                  )}
                  {" "}{themesMenuOpen ? "▴" : "▾"}
                </button>
                {themesMenuOpen && (
                  <div
                    style={{
                      position: "absolute",
                      right: 0,
                      top: "calc(100% + 5px)",
                      zIndex: 40,
                      width: 264,
                      background: A.bgCard,
                      border: `1px solid ${A.borderLight || A.border}`,
                      borderRadius: 8,
                      boxShadow: "0 10px 28px rgba(0,0,0,0.45)",
                      padding: 8,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 5, marginBottom: 6 }}>
                      <button
                        type="button"
                        onClick={() => saveExcludedThemes(new Set())}
                        style={{ ...chipStyle(totalExcludedCount === 0, A.green), fontSize: 10, padding: "2px 6px" }}
                      >
                        All
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setThemeFilter(null);
                          saveExcludedThemes(new Set(pickerThemes.map((t) => t.theme)));
                        }}
                        style={{ ...chipStyle(topThemes.length > 0 && selectedInTableCount === 0, "#fb923c"), fontSize: 10, padding: "2px 6px" }}
                      >
                        None
                      </button>
                      <input
                        type="text"
                        value={themeSearch}
                        onChange={(e) => setThemeSearch(e.target.value)}
                        placeholder="Filter themes…"
                        style={{
                          flex: 1,
                          minWidth: 0,
                          background: A.bg,
                          border: `1px solid ${A.border}`,
                          borderRadius: 5,
                          color: A.text,
                          fontSize: 10.5,
                          padding: "2px 6px",
                          outline: "none",
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => setThemesMenuOpen(false)}
                        title="Close"
                        style={{ background: "none", border: "none", color: A.textMuted, cursor: "pointer", fontSize: 11, padding: "0 2px" }}
                      >
                        ✕
                      </button>
                    </div>
                    <div style={{ maxHeight: 260, overflowY: "auto", display: "flex", flexDirection: "column", gap: 2 }}>
                      {filteredPickerThemes.length === 0 ? (
                        <div style={{ fontSize: 10.5, color: A.textMuted, padding: "6px 4px" }}>No matching themes.</div>
                      ) : (
                        filteredPickerThemes.map((t) => {
                          const checked = !excludedThemes.has(t.theme);
                          const c = statusColor(t.st, A);
                          const thr = t.dayFlow?.thrust;
                          return (
                            <label
                              key={t.themeId || t.theme}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 6,
                                padding: "3px 5px",
                                borderRadius: 5,
                                cursor: "pointer",
                                fontSize: 11,
                                color: checked ? A.text : A.textMuted,
                                opacity: checked ? 1 : 0.6,
                                background: checked ? "transparent" : "rgba(255,255,255,0.02)",
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleExcludedTheme(t.theme)}
                                style={{ margin: 0, accentColor: A.green, cursor: "pointer" }}
                              />
                              <span style={{ width: 6, height: 6, borderRadius: 3, background: c || A.textMuted, flexShrink: 0 }} />
                              <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {t.theme}
                              </span>
                              {thr != null && (
                                <span style={{ fontFamily: MONO, fontSize: 9.5, color: thr >= 0 ? A.green : A.red, opacity: 0.85 }}>
                                  {thr > 0 ? "+" : ""}{thr.toFixed(1)}
                                </span>
                              )}
                              <span style={{ fontFamily: MONO, fontSize: 10, color: A.textMuted, minWidth: 16, textAlign: "right" }}>
                                {t.hits}
                              </span>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
              {moreControlsOpen && <AdrFilter A={A} value={minAdr} onChange={setMinAdr} />}
              {filtersOpen && activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={resetSecondaryFilters}
                  style={{
                    background: "none",
                    border: "none",
                    color: A.textMuted,
                    fontSize: 11,
                    fontWeight: 600,
                    textDecoration: "underline",
                    cursor: "pointer",
                    padding: "1px 4px",
                  }}
                >
                  Reset
                </button>
              )}
              {moreControlsOpen && (
              <button
                type="button"
                onClick={toggleFullMetrics}
                title={fullMetrics ? "Switch to streamlined 9-column Clean View (matching Theme & Layer Rotation)" : "Show all 17 institutional columns (Lyr RS, ROC², ADR, Opn%, vsSPY, ZVR/CR meters, EPS, 52wH, PF/WL)"}
                style={chipStyle(fullMetrics, A.cyan)}
              >
                {fullMetrics ? "Clean View" : "Full Metrics"}
              </button>
              )}
              <button
                type="button"
                onClick={() => setFiltersOpen((v) => !v)}
                aria-expanded={filtersOpen}
                title="Toggle setup structure (52wH, Fresh, EMA, Early, PB 50d, 2DT, 8W), ZVR, RS, $Vol, EPS & Clean layers"
                style={chipStyle(filtersOpen || activeFilterCount > 0, activeFilterCount > 0 ? A.cyan : A.text)}
              >
                Filters{activeFilterCount > 0 ? <> · <span style={{ fontFamily: MONO }}>{activeFilterCount}</span></> : ""} {filtersOpen ? "▴" : "▾"}
              </button>
            </div>
          </div>

          {filtersOpen && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 7,
                marginTop: 7,
                padding: "7px 8px",
                background: A.bg,
                border: `1px solid ${A.border}`,
                borderRadius: 6,
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
                <span style={{ fontSize: 10, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4, marginRight: 2 }}>SETUP</span>
                <button
                  onClick={toggleNear52w}
                  title="Within 15% of 52-week high (off 52wH ≥ −15%)"
                  style={{ ...chipStyle(onlyNear52w, "#fbbf24"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  ≤15% 52wH <span style={{ opacity: 0.75 }}>{countNear52w}</span>
                </button>
                <button
                  onClick={() => setOnlyFresh((v) => !v)}
                  title="Fresh / Not Extended: above/near 20d SMA (≥ −1%) and within 2.0× ADR of 20d SMA"
                  style={{ ...chipStyle(onlyFresh, "#34d399"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  Fresh <span style={{ opacity: 0.75 }}>{countFresh}</span>
                </button>
                <button
                  onClick={() => setOnlyEmaStack((v) => !v)}
                  title="Bullish EMA Stack: 8 EMA > 20 EMA > 50 EMA with price above"
                  style={{ ...chipStyle(onlyEmaStack, "#a78bfa"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  EMA <span style={{ opacity: 0.75 }}>{countEmaStack}</span>
                </button>
                <button
                  onClick={() => setOnlyEarly((v) => !v)}
                  title="Early Wake-Up (anti-chase): green/above open intraday and not already extended (≤ 1.15× ADR)"
                  style={{ ...chipStyle(onlyEarly, "#34d399"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  Early <span style={{ opacity: 0.75 }}>{countEarly}</span>
                </button>
                <button
                  onClick={() => setOnlyPullback((v) => !v)}
                  title="50d/8w Pullback: above 50d SMA, price ≥ $5, resting near/below 20d SMA (−12%..+1%), within 22% of 52wH, dry pullback volume (≤ 1.05×)"
                  style={{ ...chipStyle(onlyPullback, "#fb923c"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  PB 50d <span style={{ opacity: 0.75 }}>{countPullback}</span>
                </button>
                <button
                  onClick={() => setOnly2dt((v) => !v)}
                  title="2-Day Tight coil: two consecutive tight closes signaling supply exhaustion"
                  style={{ ...chipStyle(only2dt, "#38bdf8"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  2DT <span style={{ opacity: 0.75 }}>{count2dt}</span>
                </button>
                <button
                  onClick={() => setOnly8w((v) => !v)}
                  title="8-Week MA support: touching, bouncing off, or within −2.5%..+3.5% of the 8-week MA"
                  style={{ ...chipStyle(only8w, "#c084fc"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  8W <span style={{ opacity: 0.75 }}>{count8w}</span>
                </button>
                <button
                  onClick={() => setOnlyVsSpy((v) => !v)}
                  title={`Intraday RS vs SPY${spyChg != null ? ` (SPY ${fmtPct(spyChg, 1)})` : ""}: green stocks outperforming SPY by ≥ ${isRedSpyTape ? "0.4× ADR / +1.5%" : "0.5× ADR / +2.0%"}`}
                  style={{ ...chipStyle(onlyVsSpy, "#22c55e"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  vs SPY+ <span style={{ opacity: 0.75 }}>{countVsSpy}</span>
                </button>
                <button
                  onClick={() => {
                    setOnlyConfluence((v) => {
                      const next = !v;
                      if (next) setMoverSort({ k: "confluence", d: -1 });
                      return next;
                    });
                  }}
                  title="Dual-Engine Confluence: Theme & Layer Tail-Wind (Leading/ROC²/Flow/Cluster, no ROC²↘) × Breakout & Setup Engine (★Go-To/BO/2DT/Early/PB50)"
                  style={{ ...chipStyle(onlyConfluence, "#10b981"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  ⚡ Conf <span style={{ opacity: 0.75 }}>{countConfluence}</span>
                </button>
                <button
                  onClick={() => setOnlyPowerFlag((v) => !v)}
                  title="Power Flags (Next-BB Radar): My 2026 DNA ≥ 75 (A/A+) · $5B+ cap & $75M+ ADV · ≤+15% prior 20d · 2DT / Anticipation / tight flag or live breakout"
                  style={{ ...chipStyle(onlyPowerFlag, "#f97316"), fontFamily: MONO, fontSize: 10.5 }}
                >
                  🚩 PF <span style={{ opacity: 0.75 }}>{countPowerFlag}</span>
                </button>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                {showZvrFilter && (
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <span style={{ fontSize: 10, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4 }}>ZVR</span>
                    {[1.0, 1.5, 2.0, 2.5].map((v) => (
                      <button key={v} onClick={() => setMinZvr(v)} style={{ ...chipStyle(minZvr === v, "#fbbf24"), fontFamily: v === 1.0 ? undefined : MONO }}>{v === 1.0 ? "Any" : `≥${v.toFixed(1)}x`}</button>
                    ))}
                  </div>
                )}
                <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <span style={{ fontSize: 10, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4 }}>RS</span>
                  {[0, 70, 75, 80, 90].map((v) => (
                    <button key={v} onClick={() => setMinRs(v)} style={{ ...chipStyle(minRs === v, A.cyan), fontFamily: v === 0 ? undefined : MONO }}>{v === 0 ? "Any" : `≥${v}`}</button>
                  ))}
                </div>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <span style={{ fontSize: 10, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4 }}>$VOL</span>
                  {[
                    [0, "Any"],
                    [20e6, "≥$20M"],
                    [50e6, "≥$50M"],
                    [100e6, "≥$100M"],
                  ].map(([v, lbl]) => (
                    <button key={v} onClick={() => setMinDollarVol(v)} style={{ ...chipStyle(minDollarVol === v, "#38bdf8"), fontFamily: v === 0 ? undefined : MONO }}>{lbl}</button>
                  ))}
                </div>
                <button onClick={() => setOnlyPp((v) => !v)} style={{ ...chipStyle(onlyPp, "#818cf8"), fontFamily: MONO }} title="Require ≥ 2 institutional Pocket Pivots in the last 30 sessions">PP ≥ 2</button>
                <button onClick={() => setEpsOnly((v) => !v)} style={chipStyle(epsOnly, A.green)} title="Require O'Neil EPS Rating ≥ 50">EPS ≥ 50</button>
                <button onClick={() => setCleanOnly((v) => !v)} style={chipStyle(cleanOnly, A.green)} title="Hide layers with distribution or exiting-leader warnings">Clean layers</button>
              </div>
            </div>
          )}
        </div>

        {onlyPowerFlag && (
          <PowerFlagSwimlane
            A={A}
            stockMap={stockMap}
            quotes={liveOn && quotes?.size ? quotes : null}
            zvrByTicker={powerFlagZvrMap}
            isLive={Boolean(liveOn && quotes?.size)}
            onSelectTicker={onTicker}
            compact
          />
        )}

        {sortedMovers.length === 0 ? (
          <div style={{ fontSize: 11, color: A.textMuted, padding: "8px 0" }}>
            No stocks match the current filters in this tab.
            {catTab !== "leaders" && (
              <>
                {" "}
                <button onClick={() => pickCatTab("leaders")} style={{ background: "none", border: "none", color: A.green, textDecoration: "underline", cursor: "pointer", fontSize: 11, fontWeight: 600 }}>
                  View Core Leaders (<span style={{ fontFamily: MONO }}>{catCounts.leaders}</span>)
                </button>
              </>
            )}
          </div>
        ) : (
          <div style={{ overflowX: "auto", maxHeight: 520, overflowY: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
                {fullMetrics ? (
                <tr>
                  {moverTh("ticker", "Ticker", "left", undefined, true)}
                  {moverTh("theme", "Theme", "left", "Theme & Layer", true)}
                  {moverTh("roc2", "ROC²", "right", "Druckenmiller 2nd Derivative on the stock's layer: (now − w1) − (w1 − w2). ↗ Inflecting Up · ▲ Accelerating · ↘ Rolling Over")}
                  {moverTh("factorScore", "Score", "right", "ThemePulse Factor Score & Percentile (P1–P99: Tape+RS /30 · Efficiency /20 · Inst DNA /25 · Theme /25) — click any badge for breakdown")}
                  {moverTh("thrust", "Thr", "right", "ADR-adjusted Stock Thrust: (Chg% ÷ ADR%) × ZVR")}
                  {moverTh("adr", "ADR")}
                  {moverTh("chg", "Chg%")}
                  {moverTh("fromOpen", "Opn%", "right", "Intraday gain/loss from today's open")}
                  {moverTh("vsSpy", "vsSPY", "right", `Intraday RS Impulse vs SPY${spyChg != null ? ` (SPY ${fmtPct(spyChg, 1)})` : ""}: (Chg% − SPY%) ÷ max(ADR, 2) · sorts by ADR-normalized outperformance`)}
                  {moverTh("zvr", "ZVR", "right", "Pace-adjusted Zanger Volume Ratio vs 10-day intraday volume profile")}
                  {moverTh("cr", "CR", "right", "Closing Range — where price sits in today's low-to-high range")}
                  {moverTh("rs", "RS", "right", "IBD-style Relative Strength rank (0–99)")}
                  {moverTh("layerRs", "Layer RS", "right", "Live Layer RS rank (0–100) of this stock's ThemePulse layer")}
                  {moverTh("eps", "EPS", "right", EPS_TIP)}
                  {moverTh("off52", "52wH", "right", "% off 52-week high")}
                  {(setPortfolio || setWatchlist) && (
                    <th style={{ ...th(A, "right"), padding: "5px 4px", fontSize: 10, letterSpacing: 0.25 }}>List</th>
                  )}
                </tr>
                ) : (
                <tr>
                  {moverTh("ticker", "Ticker", "left", "Stock symbol & company", true)}
                  {moverTh("theme", "Sub-Layer", "left", "Sub-layer name, Live Layer RS (0–100), and today's live peer move (% · green/total · ZVR)", true)}
                  {moverTh("zvr", "ZVR", "right", "Pace-adjusted Zanger Volume Ratio vs 10-day intraday profile (≥1.3× vol confirmed, ≥2.0× institutional surge)")}
                  {moverTh("cr", "CR", "right", "Closing Range — where price sits in today's low-to-high range (≥75% strong close, <25% squat)")}
                  {moverTh("chg", "Chg%", "right", "Session % change vs prior close")}
                  {moverTh("fromOpen", "Opn%", "right", "Intraday gain/loss from today's open (negative = gap fade)")}
                  {moverTh("thrust", "Thrust", "right", "ADR-adjusted Stock Thrust: (Chg% ÷ ADR%) × ZVR — highest-conviction intraday movement")}
                  {moverTh("factorScore", "Score", "left", "Unified 4-Pillar Score & ThemePulse Percentile (P1–P99: Tape+RS /30 · Efficiency /20 · Inst DNA /25 · Theme /25) — click to inspect breakdown")}
                  {moverTh("rs", "RS", "right", "IBD-style Relative Strength rank (0–99)")}
                </tr>
                )}
              </thead>
              <tbody>
                {sortedMovers.map((m) => {
                  const inPf = pfSet.has(m.ticker);
                  const inWl = wlSet.has(m.ticker);
                  const company = m.company || stockMap?.[m.ticker]?.company || "";
                  const tl = tickerLayer?.[m.ticker];
                  const layerSt = m.layerStatus || tl?.st;
                  const dotColor = statusColor(layerSt, A) || A.textMuted;
                  const layerFlagsList = (m.layerFlags?.length ? m.layerFlags : tl?.flags) || [];
                  const warnFlags = layerFlagsList.filter(([k]) => k === "distrib" || k === "exiting");
                  const hasLayerWarn = warnFlags.length > 0;
                  const layerRank = m.layerRank ?? tl?.now ?? null;
                  const layerTip = [
                    `${m.theme || "—"} · ${m.layer || "—"}`,
                    layerRank != null ? `Rank ${Math.round(layerRank)}` : null,
                    ...warnFlags.map(([, msg]) => `⚠ ${msg}`),
                    "Click to inspect Layer Peers, Industries & all Layers",
                  ].filter(Boolean).join(" — ");
                  const p30 = pivot30ByTicker.get(m.ticker);
                  const rowOrh = p30?.openingRange?.status === "ORH_BO";
                  const row30m = p30?.pivot?.state === "TRIGGERED";
                  const rvolS = p30?.rvolSurge?.active ? p30.rvolSurge : null;
                  const rvolIsBull = rvolS?.direction === "bull";
                  const rowLock30m = Boolean(
                    isRowMechanicalLockIn(m) &&
                    rowOrh &&
                    p30?.aboveVwap === true &&
                    rvolS &&
                    rvolIsBull
                  );
                  const rvolBarsTxt = rvolS?.barRvols?.length
                    ? rvolS.barRvols.map((v) => `${v.toFixed(1)}×`).join(" → ")
                    : rvolS?.barRvol != null
                      ? `${rvolS.barRvol.toFixed(1)}×`
                      : "";
                  const open30m = (e) => {
                    e.stopPropagation();
                    onTicker && onTicker(m.ticker);
                    try { window.dispatchEvent(new CustomEvent("tp-chart-tf", { detail: "30m" })); } catch { /* ignore */ }
                  };
                  const orhTip = rowOrh && p30?.openingRange
                    ? `30m ORH Breakout · ORH $${p30.openingRange.orh.toFixed(2)} / ORL $${p30.openingRange.orl.toFixed(2)} — click to open 30m chart`
                    : "";
                  const p30Tip = row30m && p30?.pivot
                    ? `30m Pivot TRIGGERED · Entry $${p30.pivot.entry?.toFixed(2)} · Stop $${p30.pivot.stop?.toFixed(2)}${p30.pivot.riskPct != null ? ` (-${p30.pivot.riskPct.toFixed(1)}%)` : ""}${p30.pivot.target2R != null ? ` · +2R $${p30.pivot.target2R.toFixed(2)}` : ""}${p30.pivot.rMultipleNow != null ? ` · ${p30.pivot.rMultipleNow >= 0 ? "+" : ""}${p30.pivot.rMultipleNow.toFixed(1)}R` : ""} — click to open 30m chart`
                    : "";
                  const rvolTip = rvolS
                    ? `RVol@T ${rvolIsBull ? "Bull Surge" : "Bear Distribution"} (${rvolS.strength === "strong" ? "STRONG" : "ACTIVE"}${rvolS.stepping ? " · stepping" : ""}${rvolS.cumRising ? " · Cum↗" : ""}) · Cum ${rvolS.cumPctileLabel} %ile (${rvolS.cumRvol != null ? `${rvolS.cumRvol.toFixed(1)}×` : "—"}) · ${rvolS.streak} ${rvolIsBull ? "green" : "red"} 30m bar${rvolS.streak === 1 ? "" : "s"} in 2–4× (${rvolBarsTxt}) · ${rvolIsBull ? `Up Vol ${rvolS.upVolPct ?? "—"}%` : `Dn Vol ${rvolS.dnVolPct ?? "—"}%`} · ${rvolS.daysAvg}d avg — click to open 30m RVol@T chart`
                    : "";
                  const lock30mTip = rowLock30m
                    ? `🔒 LOCKED-IN (5-Rule Mechanical + 30m Confirmed): CR ${Math.round(m.cr ?? 0)}% · ZVR ${m.zvr?.toFixed(1)}× · +${m.chg?.toFixed(1)}% · Above 30m ORH · Above VWAP · RVol↑ ${rvolS.cumPctileLabel} %ile (${rvolBarsTxt}) — click to open 30m chart`
                    : "";
                  const cleanAp = aPlusByTicker.get(m.ticker);
                  const cleanFactor = factorByTicker.get(m.ticker);
                  const cleanThr = stockThrust(m.chg, m.zvr, m.adr);
                  const cleanZvr = m.zvr;
                  const cleanZvrColor = cleanZvr == null ? A.textMuted : cleanZvr >= 2.0 ? "#fbbf24" : cleanZvr >= 1.3 ? A.green : A.textMuted;
                  const cleanThrColor = cleanThr == null ? A.textMuted : cleanThr >= 1.5 ? A.green : cleanThr > 0 ? A.text : A.red;
                  const cleanCrColor = m.cr == null ? A.textMuted : m.cr >= 75 ? A.green : m.cr >= 50 ? "#f59e0b" : A.red;

                  if (!fullMetrics) {
                    return (
                      <tr
                        key={m.ticker}
                        data-nav={m.ticker}
                        data-nav-tf={any30mFilter ? "30m" : undefined}
                        className="tp-click-row"
                        onClick={() => {
                          lockMoverOrder();
                          onTicker && onTicker(m.ticker);
                          if (any30mFilter) {
                            try { window.dispatchEvent(new CustomEvent("tp-chart-tf", { detail: "30m" })); } catch { /* ignore */ }
                          }
                        }}
                        style={{
                          cursor: "pointer",
                          background: chartTicker === m.ticker ? A.bgHover : m.isNew ? "rgba(56,189,248,0.06)" : "transparent",
                          boxShadow: chartTicker === m.ticker ? `inset 2px 0 0 ${A.green}` : "none",
                        }}
                      >
                        {/* 1. Ticker (clean — symbol + company + at most 👑/🚩/🔥) */}
                        <td style={mtd("left", { whiteSpace: "nowrap" })}>
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                            <Tk t={m.ticker} onSelect={lockMoverOrder} />
                            {tmlInstSet.has(m.ticker) && (
                              <span title="Institutional True Market Leader ($10B+ · $100M+ ADV · RS 90+ · >50d)" style={{ fontSize: 10, lineHeight: 1 }}>👑</span>
                            )}
                            {(() => {
                              const pf = powerFlagByTicker.get(m.ticker);
                              if (!pf) return null;
                              return (
                                <span
                                  title={pf.tip}
                                  aria-label={`Power Flag ${pf.statusLabel}`}
                                  style={{ fontSize: 10, lineHeight: 1 }}
                                >
                                  {pf.status === "BREAKING_OUT" ? "🚀🚩" : "🚩"}
                                </span>
                              );
                            })()}
                            {m.isBreakout && (
                              <span title={`Breakout (${(m.breakoutTypes || []).join(", ")})`} style={{ fontSize: 10, lineHeight: 1 }}>🔥</span>
                            )}
                          </div>
                          {company && (
                            <div title={company} style={{ fontSize: 9.5, color: A.textMuted, maxWidth: 96, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginTop: 1 }}>
                              {company}
                            </div>
                          )}
                        </td>

                        {/* 2. Sub-Layer (colored structural dot + name + live 1D% pack move; full RS/breadth on hover) */}
                        {(() => {
                          const lKey = tl ? (tl.key || `${tl.themeId}|${tl.name}`) : null;
                          const lHeat = lKey ? (liveLayerHeat.byKey.get(lKey) || null) : null;
                          const subLabel = m.layer || tl?.name || m.theme || "—";
                          const heatChg = lHeat?.medChg ?? null;
                          const heatCol =
                            heatChg == null
                              ? A.textMuted
                              : lHeat?.isSurging || (heatChg >= 0.8 && (lHeat?.pctGreen ?? 0) >= 60)
                                ? A.green
                                : heatChg <= -0.8
                                  ? A.red
                                  : A.textMuted;
                          const fullTip = [
                            `${m.theme || ""}${m.layer ? ` · ${m.layer}` : ""}${layerRank != null ? ` (Layer RS ${Math.round(layerRank)}/100)` : ""}`,
                            lHeat
                              ? `Today: ${lHeat.medChg >= 0 ? "+" : ""}${lHeat.medChg.toFixed(1)}% med · ${lHeat.green}/${lHeat.n} green (${lHeat.pctGreen}%)${lHeat.avgZvr != null ? ` · ${lHeat.avgZvr.toFixed(1)}× ZVR` : ""}${lHeat.isSurging ? " · 🔥 SURGING" : ""}`
                              : null,
                            "Click to view all peers in this sub-layer",
                          ].filter(Boolean).join("\n");
                          return (
                            <td style={mtd("left", { color: A.textDim })}>
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); openThemeRankModal(m, tl, "peers"); }}
                                title={fullTip}
                                style={{
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 5,
                                  background: "transparent",
                                  border: "none",
                                  padding: 0,
                                  margin: 0,
                                  font: "inherit",
                                  color: A.textDim,
                                  cursor: "pointer",
                                  textAlign: "left",
                                  maxWidth: 162,
                                  whiteSpace: "nowrap",
                                }}
                              >
                                <span style={{ width: 6, height: 6, borderRadius: 3, background: dotColor, flexShrink: 0 }} />
                                <span style={{ color: A.text, fontWeight: 600, fontSize: 10.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {subLabel}
                                </span>
                                {heatChg != null && (
                                  <span
                                    style={{
                                      fontFamily: MONO,
                                      fontSize: 9.5,
                                      color: heatCol,
                                      fontWeight: lHeat?.isSurging || Math.abs(heatChg) >= 1 ? 700 : 500,
                                      flexShrink: 0,
                                    }}
                                  >
                                    {heatChg >= 0 ? `+${heatChg.toFixed(1)}%` : `${heatChg.toFixed(1)}%`}
                                    {lHeat?.isSurging ? "🔥" : ""}
                                  </span>
                                )}
                              </button>
                            </td>
                          );
                        })()}

                        {/* 3. ZVR (First sortable live column next to Theme) */}
                        <td
                          title={cleanZvr != null ? `Pace-adjusted ZVR: ${cleanZvr.toFixed(2)}× vs 10d intraday profile` : undefined}
                          style={mtd("right", { fontFamily: MONO, whiteSpace: "nowrap" })}
                        >
                          {cleanZvr != null ? (
                            <span
                              style={{
                                display: "inline-block",
                                padding: cleanZvr >= 1.3 ? "1.5px 5.5px" : "0",
                                borderRadius: 4,
                                fontWeight: cleanZvr >= 1.3 ? 800 : 500,
                                fontSize: 11.5,
                                color: cleanZvrColor,
                                background: cleanZvr >= 1.3 ? `${cleanZvrColor}1a` : "transparent",
                                border: cleanZvr >= 1.3 ? `1px solid ${cleanZvrColor}55` : "1px solid transparent",
                              }}
                            >
                              {cleanZvr.toFixed(1)}×
                            </span>
                          ) : (
                            <span style={{ color: A.textMuted }}>—</span>
                          )}
                        </td>

                        {/* 4. CR% */}
                        <td
                          title={m.cr != null ? `Closing Range: ${Math.round(m.cr)}% of today's low-to-high range` : undefined}
                          style={mtd("right", { fontFamily: MONO, whiteSpace: "nowrap" })}
                        >
                          {m.cr != null ? (
                            <span
                              style={{
                                display: "inline-block",
                                padding: m.cr >= 75 || m.cr < 25 ? "1.5px 5px" : "0",
                                borderRadius: 4,
                                fontWeight: m.cr >= 75 || m.cr < 25 ? 800 : 600,
                                fontSize: 11,
                                color: cleanCrColor,
                                background: m.cr >= 75 ? `${A.green}18` : m.cr < 25 ? `${A.red}18` : "transparent",
                                border: m.cr >= 75 ? `1px solid ${A.green}44` : m.cr < 25 ? `1px solid ${A.red}44` : "1px solid transparent",
                              }}
                            >
                              {Math.round(m.cr)}%
                            </span>
                          ) : (
                            <span style={{ color: A.textMuted }}>—</span>
                          )}
                        </td>

                        {/* 5. Chg% */}
                        <td
                          title={`Session Chg%: ${fmtPct(m.chg, 2)}`}
                          style={mtd("right", { fontFamily: MONO, fontWeight: 700, color: pc(m.chg), whiteSpace: "nowrap" })}
                        >
                          {fmtPct(m.chg, 1)}
                        </td>

                        {/* 6. Opn% */}
                        <td
                          title={m.fromOpen != null ? `From Today's Open: ${fmtPct(m.fromOpen, 2)}` : "From Today's Open unavailable"}
                          style={mtd("right", { fontFamily: MONO, fontWeight: (m.fromOpen ?? 0) >= 1.5 || (m.fromOpen ?? 0) <= -1.5 ? 700 : 500, color: pc(m.fromOpen), whiteSpace: "nowrap" })}
                        >
                          {fmtPct(m.fromOpen, 1)}
                        </td>

                        {/* 7. Thrust */}
                        <td
                          title={cleanThr != null ? `ADR-adjusted Thrust: (${fmtPct(m.chg, 2)} ÷ ${m.adr != null ? `${m.adr.toFixed(1)}%` : "4.0%"} ADR) × ${cleanZvr?.toFixed(2) ?? "—"}× = ${cleanThr > 0 ? "+" : ""}${cleanThr.toFixed(1)}` : undefined}
                          style={mtd("right", { fontFamily: MONO, whiteSpace: "nowrap" })}
                        >
                          {cleanThr != null ? (
                            <span
                              style={{
                                display: "inline-block",
                                padding: cleanThr >= 1.5 ? "1.5px 5.5px" : "0",
                                borderRadius: 4,
                                fontWeight: cleanThr >= 1.5 ? 800 : 600,
                                fontSize: 11.5,
                                color: cleanThrColor,
                                background: cleanThr >= 1.5 ? `${A.green}1a` : "transparent",
                                border: cleanThr >= 1.5 ? `1px solid ${A.green}55` : "1px solid transparent",
                              }}
                            >
                              {cleanThr > 0 ? "+" : ""}{cleanThr.toFixed(1)}
                            </span>
                          ) : (
                            <span style={{ color: A.textMuted }}>—</span>
                          )}
                        </td>

                        {/* 8. Unified 4-Pillar Score + ThemePulse Percentile (matches Fundamentals & Dossier) */}
                        <td
                          onClick={(e) => {
                            if (cleanAp) {
                              e.stopPropagation();
                              setWhyTicker(m.ticker);
                            }
                          }}
                          style={mtd("left", { whiteSpace: "nowrap", cursor: cleanAp ? "pointer" : "default" })}
                        >
                          <FactorScoreBar
                            factorScore={cleanFactor}
                            pct={computeFactorScorePercentile(cleanFactor?.finalScore, stockMap, tickerLayer).pct}
                            A={A}
                            compact
                          />
                        </td>

                        {/* 9. RS */}
                        <td
                          title={m.rs != null ? `RS ${m.rs}/99${m.eps != null ? ` · EPS ${m.eps}` : ""}${m.off52 != null ? ` · ${fmtPct(m.off52, 1)} off 52wH` : ""}` : undefined}
                          style={mtd("right", { fontFamily: MONO, fontWeight: 800, color: rsC(m.rs), whiteSpace: "nowrap" })}
                        >
                          {m.rs ?? "—"}
                        </td>
                      </tr>
                    );
                  }

                  return (
                  <tr
                    key={m.ticker}
                    data-nav={m.ticker}
                    data-nav-tf={any30mFilter ? "30m" : undefined}
                    className="tp-click-row"
                    onClick={() => {
                      lockMoverOrder();
                      onTicker && onTicker(m.ticker);
                      if (any30mFilter) {
                        try { window.dispatchEvent(new CustomEvent("tp-chart-tf", { detail: "30m" })); } catch { /* ignore */ }
                      }
                    }}
                    style={{
                      cursor: "pointer",
                      background: chartTicker === m.ticker ? A.bgHover : m.isNew ? "rgba(56,189,248,0.06)" : "transparent",
                      boxShadow: chartTicker === m.ticker ? `inset 2px 0 0 ${A.green}` : "none",
                    }}
                  >
                    <td style={mtd()}>
                      <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                        <FlagButton t={m.ticker} A={A} />
                        <Tk t={m.ticker} onSelect={lockMoverOrder} />
                        {tmlInstSet.has(m.ticker) && (
                          <span
                            title="Institutional True Market Leader ($10B+ · $100M+ ADV · RS 90+ · >50d)"
                            aria-label="Institutional True Market Leader"
                            style={{ fontSize: 10, lineHeight: 1, marginLeft: 1 }}
                          >
                            👑
                          </span>
                        )}
                        {(() => {
                          const pf = powerFlagByTicker.get(m.ticker);
                          if (!pf) return null;
                          return (
                            <span
                              title={pf.tip}
                              aria-label={`Power Flag ${pf.statusLabel}`}
                              style={{ fontSize: 10, lineHeight: 1, marginLeft: 1 }}
                            >
                              {pf.status === "BREAKING_OUT" ? "🚀🚩" : "🚩"}
                            </span>
                          );
                        })()}
                        {m.isBreakout ? (
                          <span
                            title={`🔥 Breakout (${(m.breakoutTypes || []).join(", ")})`}
                            style={{ fontSize: 10, lineHeight: 1, marginLeft: 1 }}
                          >
                            🔥
                          </span>
                        ) : m.qualifiesZanger ? (
                          <span
                            title="⚡ All Movers — ZVR ≥ 1.5x volume surge with strong close"
                            style={{ fontSize: 10, lineHeight: 1, marginLeft: 1 }}
                          >
                            ⚡
                          </span>
                        ) : null}
                        {rowLock30m && (
                          <span
                            onClick={open30m}
                            title={lock30mTip}
                            style={{ fontSize: 9, fontWeight: 800, fontFamily: MONO, padding: "0.5px 3.5px", lineHeight: 1.15, borderRadius: 3, background: "rgba(251,191,36,0.22)", color: "#fbbf24", border: "1px solid rgba(251,191,36,0.75)", cursor: "pointer", marginLeft: 2, whiteSpace: "nowrap" }}
                          >
                            🔒 LOCK
                          </span>
                        )}
                        {row30m && (
                          <span
                            onClick={open30m}
                            title={p30Tip}
                            style={{ fontSize: 9, fontWeight: 800, fontFamily: MONO, padding: "0.5px 3px", lineHeight: 1.15, borderRadius: 3, background: "rgba(16,185,129,0.18)", color: "#10b981", border: "1px solid rgba(16,185,129,0.65)", cursor: "pointer", marginLeft: 2 }}
                          >
                            30m
                          </span>
                        )}
                        {rowOrh && (
                          <span
                            onClick={open30m}
                            title={orhTip}
                            style={{ fontSize: 9, fontWeight: 800, fontFamily: MONO, padding: "0.5px 3px", lineHeight: 1.15, borderRadius: 3, background: "rgba(34,211,238,0.16)", color: "#22d3ee", border: "1px solid rgba(34,211,238,0.6)", cursor: "pointer", marginLeft: 2 }}
                          >
                            ORH
                          </span>
                        )}
                        {rvolS && (
                          <span
                            onClick={open30m}
                            title={rvolTip}
                            style={{
                              fontSize: 9,
                              fontWeight: 800,
                              fontFamily: MONO,
                              padding: "0.5px 3.5px",
                              lineHeight: 1.15,
                              borderRadius: 3,
                              background: rvolIsBull ? "rgba(34,197,94,0.18)" : "rgba(248,113,113,0.18)",
                              color: rvolIsBull ? "#22c55e" : "#f87171",
                              border: `1px solid ${rvolIsBull ? "rgba(34,197,94,0.65)" : "rgba(248,113,113,0.65)"}`,
                              cursor: "pointer",
                              marginLeft: 2,
                              whiteSpace: "nowrap",
                            }}
                          >
                            {rvolIsBull ? "RVol↑" : "RVol↓"}
                            {rvolS.streak >= 2 ? `${rvolS.streak}b` : ""}
                            {rvolS.stepping ? (rvolIsBull ? "▲" : "▼") : ""}
                            {rvolS.cumPctile != null ? ` ${rvolS.cumPctile}%` : ""}
                          </span>
                        )}
                        <TierMark t={m.ticker} />
                        <RslDot tip={m.rslTip || getBlueDotInfo(stockMap?.[m.ticker]).tip} A={A} />
                        {m.inAdr5Liq && (
                          <span
                            title="💧 ADR 5%+ Liquid — Mkt cap > $100M · ADR > 5% · 10D vol > 500K · > 200d SMA · 1W $vol > $300M"
                            style={{ fontSize: 10, lineHeight: 1, marginLeft: 1 }}
                          >
                            💧
                          </span>
                        )}
                        {extMeta.tickerSet?.has(m.ticker) && (
                          <span
                            title="🌙 Pre/Postmarket Mover"
                            style={{ fontSize: 10, lineHeight: 1, marginLeft: 1 }}
                          >
                            🌙
                          </span>
                        )}
                        <EarningsBadge s={stockMap?.[m.ticker]} />
                      </div>
                      {company && (
                        <div title={company} style={{ fontSize: 10, color: A.textMuted, maxWidth: 92, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {company}
                        </div>
                      )}
                    </td>
                    <td style={mtd("left", { color: A.textDim })}>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); openThemeRankModal(m, tl, "peers"); }}
                        title={layerTip}
                        style={{
                          display: "inline-flex",
                          flexDirection: "column",
                          alignItems: "flex-start",
                          gap: 1,
                          background: "transparent",
                          border: "none",
                          padding: 0,
                          margin: 0,
                          font: "inherit",
                          color: A.textDim,
                          cursor: "pointer",
                          textAlign: "left",
                          maxWidth: 108,
                        }}
                      >
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 4, maxWidth: "100%" }}>
                          <span
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: 3,
                              background: dotColor,
                              flexShrink: 0,
                              display: "inline-block",
                            }}
                          />
                          <strong style={{ color: A.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {m.theme}
                          </strong>
                          {hasLayerWarn && (
                            <span style={{ color: "#f59e0b", fontSize: 11, lineHeight: 1, flexShrink: 0 }} aria-label="Layer warning">
                              ⚠
                            </span>
                          )}
                        </span>
                        {m.layer && (
                          <span style={{ fontSize: 10, color: A.textMuted, paddingLeft: 10, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {m.layer}
                          </span>
                        )}
                      </button>
                    </td>
                    {fullMetrics && (() => {
                      const d2 = computeDruckenmillerRoc2(tl);
                      if (!d2) return <td style={mtd("right", { color: A.textMuted })}>—</td>;
                      const d2Col = d2.regime === "inflect"
                        ? A.cyan
                        : d2.regime === "accel"
                          ? A.green
                          : d2.regime === "rollover" || d2.regime === "falling"
                            ? A.red
                            : d2.regime === "decel"
                              ? A.yellow
                              : A.textDim;
                      const d2Val = `${d2.roc2 > 0 ? "+" : ""}${Number.isInteger(d2.roc2) ? d2.roc2 : d2.roc2.toFixed(1)}`;
                      const d2Bold = Math.abs(d2.roc2) >= 12 || d2.regime === "inflect" || d2.regime === "rollover";
                      return (
                        <td
                          title={d2.tip}
                          style={mtd("right", {
                            color: d2Col,
                            fontWeight: d2Bold ? 700 : 500,
                            whiteSpace: "nowrap",
                          })}
                        >
                          {d2Val}{d2.mark ? <span style={{ fontSize: 9.5, marginLeft: 1 }}>{d2.mark}</span> : null}
                        </td>
                      );
                    })()}
                    {(() => {
                      const ap = aPlusByTicker.get(m.ticker);
                      const fs = factorByTicker.get(m.ticker) || null;
                      const fsVal = typeof fs?.finalScore === "number" && Number.isFinite(fs.finalScore) ? fs.finalScore : null;
                      const fsPctRes = fsVal != null ? computeFactorScorePercentile(fsVal, stockMap, tickerLayer) : { pct: null, total: 0 };
                      const fsPct = fsPctRes.pct;
                      const fsCol = factorScorePercentileColor(fsVal, fsPct, A);
                      const fsTip = fs && fsVal != null
                        ? [
                            `ThemePulse Factor Score ${fsVal.toFixed(1)}/100${fsPct != null ? ` (P${fsPct} of ${fsPctRes.total.toLocaleString()} stocks)` : ""}`,
                            `Tape+RS ${(fs.momoRs ?? 0).toFixed(1)}/30 · Eff ${(fs.efficiency ?? 0).toFixed(1)}/20 · Inst DNA ${(fs.liquidity ?? 0).toFixed(1)}/25 · Theme ${(fs.themeBonus ?? 0).toFixed(1)}/25`,
                            fs.rocPenaltyApplied ? "⚠ ROC² Rollover (Theme Bonus = 0)" : null,
                          ].filter(Boolean).join(" · ")
                        : null;
                      const conf = confluenceByTicker.get(m.ticker);
                      const pf = powerFlagByTicker.get(m.ticker);
                      const t1 = tier1ByTicker.get(m.ticker);
                      const t1Score = t1?.confluenceScore ?? 0;
                      const showT1Badge = Boolean(t1 && ((onlyConfluence && t1Score >= 3) || t1Score >= 4));
                      const t1Color = t1Score >= 5 ? A.green : t1Score === 4 ? "#fbbf24" : "#38bdf8";
                      const t1Tip = t1
                        ? `Tier-1 ${t1Score}/5 (Gmail/Sheet): ${(t1.confluenceTags || []).join(" · ") || "—"}${t1.screens?.length ? ` · Screens: ${t1.screens.join("+")}` : ""}${t1.stopPx != null ? ` · Stop $${t1.stopPx.toFixed(2)}` : ""}`
                        : "";
                      const showConfBadge = Boolean(conf?.isDualConfluence && (onlyConfluence || conf.conviction === "APEX"));
                      const confColor = conf?.conviction === "APEX" ? A.green : conf?.conviction === "HIGH" ? "#fbbf24" : "#38bdf8";
                      const confTip = conf
                        ? `Confluence ${conf.conviction} ${conf.score}/100 (${conf.tailwindPts} TW + ${conf.setupPts} SU) · TW: ${conf.signals.filter((s) => s.group === "tailwind").map((s) => s.label).join(" · ") || "—"} | SU: ${conf.signals.filter((s) => s.group === "setup").map((s) => s.label).join(" · ") || "—"}`
                        : "";
                      const pfTip = pf ? pf.tip : "";
                      const combinedTip = [fsTip, t1Tip || null, confTip || null, pfTip || null].filter(Boolean).join("\n");
                      const fo = typeof m.fromOpen === "number" && Number.isFinite(m.fromOpen) ? m.fromOpen : null;
                      const chgV = typeof m.chg === "number" && Number.isFinite(m.chg) ? m.chg : null;
                      const primaryMove = fo != null && Math.abs(fo) >= 0.25 ? fo : chgV;
                      const moveDir = primaryMove == null || Math.abs(primaryMove) < 0.25 ? 0 : primaryMove > 0 ? 1 : -1;
                      const moveLabel = moveDir > 0
                        ? (fo != null && chgV != null && chgV < 0 ? "Rebounding intraday" : fo != null ? "Moving up intraday" : "Up on session")
                        : moveDir < 0
                          ? (fo != null && chgV != null && chgV > 0 ? "Fading intraday" : fo != null ? "Moving down intraday" : "Down on session")
                          : "Flat intraday";
                      const dirTip = [
                        moveLabel,
                        fo != null ? `Opn ${fmtPct(fo, 1)}` : null,
                        chgV != null ? `Chg ${fmtPct(chgV, 1)}` : null,
                        m.cr != null ? `CR ${m.cr}%` : null,
                      ].filter(Boolean).join(" · ");
                      return (
                        <td
                          onClick={(e) => {
                            if (ap) {
                              e.stopPropagation();
                              setWhyTicker(m.ticker);
                            }
                          }}
                          title={combinedTip ? `${combinedTip}${ap ? " — Click to inspect Why It Scored" : ""}` : undefined}
                          style={mtd("right", { whiteSpace: "nowrap" })}
                        >
                          {fsVal != null ? (
                            <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "flex-end", gap: 4 }}>
                              {showT1Badge && (
                                <span
                                  title={t1Tip}
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    fontFamily: MONO,
                                    fontSize: 9.5,
                                    fontWeight: 800,
                                    padding: "1px 4px",
                                    borderRadius: 4,
                                    color: t1Color,
                                    background: `${t1Color}1f`,
                                    border: `1px solid ${t1Color}66`,
                                  }}
                                >
                                  {t1Score}/5
                                </span>
                              )}
                              {showConfBadge && (
                                <span
                                  title={confTip}
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    fontFamily: MONO,
                                    fontSize: 9.5,
                                    fontWeight: 800,
                                    padding: "1px 4px",
                                    borderRadius: 4,
                                    color: confColor,
                                    background: `${confColor}1c`,
                                    border: `1px solid ${confColor}55`,
                                  }}
                                >
                                  ⚡{conf.score}{conf.conviction === "APEX" ? "★" : ""}
                                </span>
                              )}
                              {pf && (
                                <span
                                  title={pfTip}
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 2,
                                    fontFamily: MONO,
                                    fontSize: 9.5,
                                    fontWeight: 800,
                                    padding: "1px 4px",
                                    borderRadius: 4,
                                    color: pf.status === "BREAKING_OUT" ? A.green : pf.status === "WAKING_UP" ? "#fbbf24" : "#fb923c",
                                    background: pf.status === "BREAKING_OUT" ? "rgba(74,222,128,0.16)" : "rgba(249,115,22,0.16)",
                                    border: `1px solid ${pf.status === "BREAKING_OUT" ? "rgba(74,222,128,0.45)" : "rgba(249,115,22,0.45)"}`,
                                  }}
                                >
                                  {pf.status === "BREAKING_OUT" ? "🚀PF" : "🚩PF"}{pf.dnaScore}
                                  {pf.isMidCap && <span style={{ color: "#fbbf24", fontSize: 8.5 }}>½</span>}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  if (ap) {
                                    e.stopPropagation();
                                    setWhyTicker(m.ticker);
                                  }
                                }}
                                aria-label={`Inspect why ${m.ticker} scored ${fsVal.toFixed(1)}${fsPct != null ? ` P${fsPct}` : ""}`}
                                style={{
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 3,
                                  fontFamily: MONO,
                                  fontSize: 10,
                                  fontWeight: 800,
                                  padding: "1px 5px",
                                  borderRadius: 4,
                                  color: fsCol,
                                  background: `${fsCol}1f`,
                                  border: `1px solid ${fsCol}55`,
                                  cursor: ap ? "pointer" : "default",
                                }}
                              >
                                <span>{fsVal.toFixed(1)}</span>
                                {fsPct != null && <span style={{ opacity: 0.85, fontWeight: 700 }}>· P{fsPct}</span>}
                              </button>
                              <span
                                title={dirTip}
                                aria-label={moveLabel}
                                style={{
                                  display: "inline-block",
                                  width: 9,
                                  textAlign: "center",
                                  fontSize: 9,
                                  lineHeight: 1,
                                  fontWeight: 800,
                                  color: moveDir > 0 ? A.green : moveDir < 0 ? A.red : A.textMuted,
                                  opacity: moveDir === 0 ? 0.35 : 1,
                                }}
                              >
                                {moveDir > 0 ? "▲" : moveDir < 0 ? "▼" : "·"}
                              </span>
                            </span>
                          ) : "—"}
                        </td>
                      );
                    })()}
                    {fullMetrics && (() => {
                      const thr = stockThrust(m.chg, m.zvr, m.adr);
                      const thrTip = [
                        thr != null
                          ? `ADR-adjusted Thrust: (${fmtPct(m.chg, 2)} ÷ ${m.adr != null ? `${m.adr.toFixed(1)}%` : "4.0%"} ADR) × ${m.zvr.toFixed(2)}x = ${thr > 0 ? "+" : ""}${thr.toFixed(1)}`
                          : null,
                        m.score != null ? `Breakout score: ${m.score.toFixed(1)}` : null,
                      ].filter(Boolean).join(" · ");
                      return (
                        <td
                          title={thrTip || undefined}
                          style={mtd("right", {
                            fontFamily: MONO,
                            fontWeight: thr != null && Math.abs(thr) >= 1.5 ? 800 : 500,
                            color: thr == null ? A.textMuted : thr > 0 ? A.green : thr < 0 ? A.red : A.textMuted,
                            whiteSpace: "nowrap",
                          })}
                        >
                          {thr != null ? `${thr > 0 ? "+" : ""}${thr.toFixed(1)}` : "—"}
                        </td>
                      );
                    })()}
                    {fullMetrics && (
                      <td style={mtd("right", { fontFamily: MONO, color: (m.adr ?? 0) >= 4 ? A.cyan : A.textDim, whiteSpace: "nowrap" })}>{m.adr != null ? `${m.adr.toFixed(1)}%` : "—"}</td>
                    )}
                    <td style={mtd("right", { fontFamily: MONO, fontWeight: 700, color: pc(m.chg), whiteSpace: "nowrap" })}>
                      {fmtPct(m.chg, 1)}
                      {m.dollarMove != null && m.dollarMove >= 0.9 && (
                        <span style={{ display: "block", fontSize: 10, fontWeight: 500, color: A.cyan }}>+${m.dollarMove.toFixed(2)}</span>
                      )}
                    </td>
                    {fullMetrics && (
                      <td style={mtd("right", { fontFamily: MONO, color: pc(m.fromOpen), whiteSpace: "nowrap" })}>
                        {fmtPct(m.fromOpen, 1)}
                      </td>
                    )}
                    {fullMetrics && (() => {
                      const imp = computeIntradayRsImpulse(m.chg, spyChg, m.adr);
                      const sp = imp.spreadPct;
                      const ix = imp.impulseAdr;
                      const isGreenDay = (m.chg ?? 0) > 0;
                      const redDayStar = isRedSpyTape && isGreenDay && ix != null && ix >= 0.4;
                      const colr = sp == null
                        ? A.textMuted
                        : redDayStar
                          ? "#fbbf24"
                          : isGreenDay && ix >= 0.5
                            ? A.green
                            : isGreenDay && sp > 0
                              ? A.text
                              : ix <= -0.5
                                ? A.red
                                : A.textMuted;
                      const tip = sp != null
                        ? `Stock ${fmtPct(m.chg, 1)} vs SPY ${fmtPct(spyChg, 1)} = ${fmtPct(sp, 1)} (${ix >= 0 ? "+" : ""}${ix.toFixed(1)}× ADR impulse)${redDayStar ? " · Holding green on red tape" : !isGreenDay && sp > 0 ? " · Negative on day (falling less than SPY)" : ""}`
                        : undefined;
                      return (
                        <td title={tip} style={mtd("right", { fontFamily: MONO, whiteSpace: "nowrap" })}>
                          {sp != null ? (
                            <span style={{ display: "inline-flex", alignItems: "baseline", gap: 3 }}>
                              <span style={{ color: colr, fontWeight: redDayStar || (isGreenDay && (ix ?? 0) >= 0.5) || (ix ?? 0) <= -0.5 ? 700 : 500 }}>
                                {sp > 0 ? "+" : ""}{sp.toFixed(1)}%
                              </span>
                              <span style={{ fontSize: 9, color: isGreenDay && ix >= 0.75 ? "#fbbf24" : A.textMuted, fontWeight: isGreenDay && ix >= 0.75 ? 700 : 400 }}>
                                {ix > 0 ? "+" : ""}{ix.toFixed(1)}×
                              </span>
                            </span>
                          ) : "—"}
                        </td>
                      );
                    })()}
                    {fullMetrics ? (
                      <td style={mtd("right")}><ZvrMeter zvr={m.zvr} A={A} /></td>
                    ) : (
                      <td
                        title={m.zvr != null ? `Pace-adjusted relative volume: ${m.zvr.toFixed(2)}× vs 10-day intraday profile` : undefined}
                        style={mtd("right", {
                          fontFamily: MONO,
                          fontWeight: (m.zvr ?? 0) >= 1.5 ? 700 : 500,
                          color: m.zvr == null ? A.textMuted : m.zvr >= 2.0 ? "#fbbf24" : m.zvr >= 1.5 ? A.green : A.textDim,
                          whiteSpace: "nowrap",
                        })}
                      >
                        {m.zvr != null ? `${m.zvr.toFixed(1)}×` : "—"}
                      </td>
                    )}
                    {!fullMetrics && (() => {
                      const thr = stockThrust(m.chg, m.zvr, m.adr);
                      const thrTip = [
                        thr != null
                          ? `ADR-adjusted Thrust: (${fmtPct(m.chg, 2)} ÷ ${m.adr != null ? `${m.adr.toFixed(1)}%` : "4.0%"} ADR) × ${m.zvr.toFixed(2)}x = ${thr > 0 ? "+" : ""}${thr.toFixed(1)}`
                          : null,
                        m.score != null ? `Breakout score: ${m.score.toFixed(1)}` : null,
                      ].filter(Boolean).join(" · ");
                      return (
                        <td
                          title={thrTip || undefined}
                          style={mtd("right", {
                            fontFamily: MONO,
                            fontWeight: thr != null && Math.abs(thr) >= 1.5 ? 700 : 500,
                            color: thr == null ? A.textMuted : thr > 0 ? A.green : thr < 0 ? A.red : A.textMuted,
                            whiteSpace: "nowrap",
                          })}
                        >
                          {thr != null ? `${thr > 0 ? "+" : ""}${thr.toFixed(1)}` : "—"}
                        </td>
                      );
                    })()}
                    {fullMetrics ? (
                      <td style={mtd("right")}><CrMeter cr={m.cr} A={A} /></td>
                    ) : (
                      <td
                        title={m.cr != null ? `Closing Range: ${m.cr}% of today's low-to-high range` : undefined}
                        style={mtd("right", {
                          fontFamily: MONO,
                          fontWeight: (m.cr ?? 0) >= 75 ? 700 : 500,
                          color: m.cr == null ? A.textMuted : m.cr >= 75 ? A.green : m.cr >= 50 ? "#f59e0b" : A.red,
                          whiteSpace: "nowrap",
                        })}
                      >
                        {m.cr != null ? `${Math.round(m.cr)}%` : "—"}
                      </td>
                    )}
                    {fullMetrics ? (
                      <td style={mtd("right", { fontFamily: MONO, fontWeight: 700, color: rsC(m.rs) })}>{m.rs}</td>
                    ) : (
                      <td
                        title={m.rs != null ? `Relative Strength ${m.rs}/99${m.eps != null ? ` · EPS ${m.eps}` : ""}${m.off52 != null ? ` · ${fmtPct(m.off52, 1)} off 52wH` : ""}` : undefined}
                        style={mtd("right", { whiteSpace: "nowrap" })}
                      >
                        {m.rs != null ? (
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, justifyContent: "flex-end" }}>
                            <div style={{ width: 42, height: 6, background: `${A.border}66`, borderRadius: 3, overflow: "hidden" }}>
                              <div style={{ width: `${Math.max(0, Math.min(100, m.rs))}%`, height: "100%", background: rsC(m.rs), borderRadius: 3 }} />
                            </div>
                            <span style={{ color: rsC(m.rs), fontWeight: 800, fontFamily: MONO, minWidth: 20, textAlign: "right" }}>
                              {m.rs}
                            </span>
                          </div>
                        ) : "—"}
                      </td>
                    )}
                    {fullMetrics ? (
                      <td
                        onClick={(e) => { e.stopPropagation(); openThemeRankModal(m, tl, "layers"); }}
                        title={layerRank != null ? `${m.theme || ""} · ${m.layer || ""}: Live Layer RS ${Math.round(layerRank)}/100 — Click to view all layers ranked 100→0` : undefined}
                        style={mtd("right", {
                          fontFamily: MONO,
                          fontWeight: layerRank != null && layerRank >= 75 ? 800 : 600,
                          color: layerRank == null ? A.textMuted : dotColor,
                          cursor: "pointer",
                        })}
                      >
                        {layerRank != null ? Math.round(layerRank) : "—"}
                      </td>
                    ) : (
                      <td
                        onClick={(e) => { e.stopPropagation(); openThemeRankModal(m, tl, "layers"); }}
                        title={layerRank != null ? `${m.theme || ""} · ${m.layer || ""}: Live Layer RS ${Math.round(layerRank)}/100 — Click to view all layers ranked 100→0` : undefined}
                        style={mtd("right", { whiteSpace: "nowrap", cursor: "pointer" })}
                      >
                        {layerRank != null ? (
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, justifyContent: "flex-end" }}>
                            <div style={{ width: 42, height: 6, background: `${A.border}66`, borderRadius: 3, overflow: "hidden" }}>
                              <div style={{ width: `${Math.max(0, Math.min(100, layerRank))}%`, height: "100%", background: dotColor, borderRadius: 3 }} />
                            </div>
                            <span style={{ color: dotColor, fontWeight: 800, fontFamily: MONO, minWidth: 22, textAlign: "right" }}>
                              {Math.round(layerRank)}
                            </span>
                          </div>
                        ) : "—"}
                      </td>
                    )}
                    {fullMetrics && (
                      <td style={mtd("right", { fontFamily: MONO, color: epsC(m.eps), whiteSpace: "nowrap" })}>{m.eps ?? "—"}{m.epsAccel ? <span style={{ color: A.green, fontSize: 10 }}>▲</span> : null}</td>
                    )}
                    {fullMetrics && (
                      <td style={mtd("right", { fontFamily: MONO, color: (m.off52 ?? -99) >= -5 ? A.green : A.textDim, whiteSpace: "nowrap" })}>{fmtPct(m.off52, 1)}</td>
                    )}
                    {fullMetrics && (setPortfolio || setWatchlist) && (
                      <td style={mtd("right")} onClick={(e) => e.stopPropagation()}>
                        <span style={{ display: "inline-flex", gap: 2 }}>
                          {setPortfolio && (
                            <button
                              title={inPf ? "Remove from Portfolio" : "Add to Portfolio"}
                              onClick={() => toggleList(m.ticker, "pf")}
                              style={{ background: inPf ? `${A.green}22` : "transparent", border: `1px solid ${inPf ? A.green : A.border}`, color: inPf ? A.green : A.textMuted, borderRadius: 3, padding: "1px 3px", fontSize: 10, fontFamily: MONO, fontWeight: inPf ? 700 : 500, cursor: "pointer" }}
                            >
                              PF
                            </button>
                          )}
                          {setWatchlist && (
                            <button
                              title={inWl ? "Remove from Watchlist" : "Add to Watchlist"}
                              onClick={() => toggleList(m.ticker, "wl")}
                              style={{ background: inWl ? `${A.cyan}22` : "transparent", border: `1px solid ${inWl ? A.cyan : A.border}`, color: inWl ? A.cyan : A.textMuted, borderRadius: 3, padding: "1px 3px", fontSize: 10, fontFamily: MONO, fontWeight: inWl ? 700 : 500, cursor: "pointer" }}
                            >
                              WL
                            </button>
                          )}
                        </span>
                      </td>
                    )}
                  </tr>
                );
                })}
              </tbody>
            </table>
          </div>
        )}

        {allSortedMovers.length > MOVERS_PAGE_CAP && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              marginTop: 7,
              paddingTop: 6,
              borderTop: `1px solid ${A.border}`,
              fontSize: 11,
              color: A.textMuted,
            }}
          >
            <span style={{ fontFamily: MONO, fontVariantNumeric: "tabular-nums" }}>
              {showAllMovers
                ? `Showing all ${allSortedMovers.length} matching stocks`
                : `Showing top ${MOVERS_PAGE_CAP} of ${allSortedMovers.length} matching stocks`}
            </span>
            <button
              type="button"
              onClick={() => setShowAllMovers((v) => !v)}
              style={{
                background: showAllMovers ? "transparent" : `${A.cyan}1a`,
                border: `1px solid ${showAllMovers ? A.border : A.cyan}`,
                color: showAllMovers ? A.textDim : A.cyan,
                borderRadius: 6,
                padding: "3px 10px",
                fontSize: 11,
                fontWeight: 700,
                fontFamily: MONO,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {showAllMovers ? `Top ${MOVERS_PAGE_CAP}` : `Show all (${allSortedMovers.length})`}
            </button>
          </div>
        )}

        {faded.length > 0 && (
          <div style={{ marginTop: 8, padding: "6px 10px", background: "rgba(239,68,68,0.1)", border: `1px solid ${A.red}55`, borderRadius: 6, fontSize: 11, color: A.red }}>
            <strong>Faded / Squatted since last hour:</strong>{" "}
            {faded.map((f, i) => (
              <span key={f.ticker}>
                {i > 0 ? " · " : ""}
                <Tk t={f.ticker} /> ({fmtPct(f.chg, 1)}, {f.reason})
              </span>
            ))}
          </div>
        )}

        {/* Catalyst Check */}
        {movers.length > 0 && (
          <div style={{ marginTop: 10, borderTop: `1px solid ${A.border}`, paddingTop: 8 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: A.text, marginBottom: 4 }}>
              Catalyst Check (Top Movers)
              <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 400, color: A.textMuted }}>
                {liveOn ? "live Finviz news · last 14d only" : "snapshot · last 14d only"}
              </span>
            </div>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 11, color: A.textDim, lineHeight: 1.5 }}>
              {movers.slice(0, 8).map((m) => {
                const now = new Date();
                const hasLive = liveOn && Object.prototype.hasOwnProperty.call(liveNews, m.ticker);
                const liveList = hasLive ? liveNews[m.ticker] : null;
                const snapList = filterRecentHeadlines(headlines[m.ticker] || [], now, 14);
                const pipeList = filterRecentHeadlines(m.pipelineNews || [], now, 14).map((t) => ({ title: t }));
                const items = liveList?.length ? liveList : snapList.length ? snapList : pipeList;
                const loadingNews = liveOn && !hasLive && !items.length;
                return (
                  <li key={m.ticker} style={{ marginBottom: 4 }}>
                    <Tk t={m.ticker} /> <span style={{ color: A.textMuted }}>({m.theme}, <span style={{ fontFamily: MONO }}>{fmtPct(m.chg)}</span>, ZVR <span style={{ fontFamily: MONO }}>{m.zvr != null ? `${m.zvr.toFixed(2)}x` : "—"}</span>):</span>{" "}
                    {loadingNews ? (
                      <em style={{ color: A.textMuted }}>Fetching live headlines…</em>
                    ) : items.length ? (
                      items.slice(0, 2).map((h, i) => {
                        const href = safeUrl(h.url);
                        const meta = [h.date, h.source].filter(Boolean).join(" · ");
                        return (
                          <span key={i}>
                            {i > 0 ? " | " : ""}
                            {href ? (
                              <a href={href} target="_blank" rel="noopener noreferrer" style={{ color: A.text, textDecoration: "underline", textDecorationColor: A.border }}>
                                {h.title}
                              </a>
                            ) : (
                              <span style={{ color: A.text }}>{h.title}</span>
                            )}
                            {meta && <span style={{ color: A.textMuted, fontSize: 10 }}> ({meta})</span>}
                          </span>
                        );
                      })
                    ) : (
                      <em style={{ color: A.textMuted }}>No recent catalyst headline (last 14d)</em>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        </>
        )}
      </Card>
      </div>

      <div id="sec-followthrough" style={{ scrollMarginTop: 96 }}>
        <BreakoutFollowThroughCard
          A={A}
          index={index}
          quotes={quotes}
          stockMap={stockMap}
          liveOn={liveOn}
          onTicker={onTicker}
          chartTicker={chartTicker}
        />
        <SignalAttributionCard A={A} onTicker={onTicker} style={{ marginTop: 8, marginBottom: 10 }} />
      </div>

      {ph.id !== "premarket" && ph.id !== "open" && EpCard}

      {/* Consolidated Collapsible Additional Briefing Signals (Theme Flow + Leader Damage + On Deck RSL) */}
      <div
        style={{
          background: A.bgCard,
          border: `1px solid ${A.border}`,
          borderRadius: 8,
          padding: extrasOpen ? "10px 12px" : "8px 12px",
          marginBottom: 10,
        }}
      >
        <div
          role="button"
          tabIndex={0}
          aria-expanded={extrasOpen}
          onClick={toggleExtras}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleExtras(); } }}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
            cursor: "pointer",
            userSelect: "none",
          }}
        >
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, fontWeight: 700, letterSpacing: "-0.01em", color: A.text }}>
              Additional Briefing Signals
            </span>
            <span style={{ fontSize: 11, color: A.textDim }}>
              Theme Flow{sortedFlow.length > 0 ? <> (<span style={{ fontFamily: MONO }}>{sortedFlow.length}</span>)</> : ""}
              {" · "}
              <span style={{ color: damagedLeaders.length > 0 ? A.red : A.green, fontWeight: damagedLeaders.length > 0 ? 700 : 500 }}>
                <span style={{ fontFamily: MONO }}>{damagedLeaders.length}</span> Damaged {damagedLeaders.length === 1 ? "Leader" : "Leaders"}
              </span>
              {" · "}
              <span style={{ color: onDeck.length > 0 ? A.cyan : A.textMuted }}>
                <span style={{ fontFamily: MONO }}>{onDeck.length}</span> On Deck RSL
              </span>
            </span>
          </div>
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: A.textDim,
              border: `1px solid ${A.border}`,
              borderRadius: 6,
              padding: "2px 8px",
            }}
          >
            {extrasOpen ? "Collapse ▴" : "Expand ▾"}
          </span>
        </div>

        {extrasOpen && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 10, marginTop: 10, paddingTop: 10, borderTop: `1px solid ${A.border}` }}>
            {sortedFlow.length > 0 && (
              <div style={{ background: A.bg, border: `1px solid ${A.border}`, borderRadius: 6, padding: "8px 10px" }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: A.text }}>Today&apos;s Theme Money Flow</div>
                  <div style={{ fontSize: 10, color: A.textMuted }}>Click a theme to filter movers above</div>
                </div>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr>
                      {flowTh("theme", "Theme", "left", undefined, true)}
                      {flowTh("avgChg", "Avg")}
                      {flowTh("pctGreen", "% Grn")}
                      {flowTh("breakouts", "BO")}
                    </tr>
                  </thead>
                  <tbody>
                    {sortedFlow.map((t) => {
                      const isCold = (themeFlow.coldest || []).some((c) => c.theme === t.theme);
                      const selected = themeFilter === t.theme;
                      return (
                        <tr
                          key={t.theme}
                          className="tp-click-row"
                          onClick={() => setThemeFilter((cur) => (cur === t.theme ? null : t.theme))}
                          title={selected ? "Click to clear theme filter" : `Filter movers by ${t.theme}`}
                          style={{
                            cursor: "pointer",
                            background: selected ? A.bgHover : "transparent",
                            boxShadow: selected ? `inset 2px 0 0 ${A.cyan}` : "none",
                          }}
                        >
                          <td style={{ ...td(A), fontWeight: selected || !isCold ? 600 : 400, color: selected ? A.cyan : isCold ? A.textDim : A.text }}>{isCold ? `❄️ ${t.theme}` : t.theme}</td>
                          <td style={{ ...td(A, "right"), fontFamily: MONO, fontWeight: 700, color: pc(t.avgChg) }}>{fmtPct(t.avgChg, 2)}</td>
                          <td style={{ ...td(A, "right"), fontFamily: MONO, color: isCold ? A.textMuted : A.textDim }}>{t.pctGreen}%</td>
                          <td style={{ ...td(A, "right"), fontFamily: MONO, color: t.breakouts ? "#fbbf24" : A.textMuted }}>{t.breakouts || "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div style={{ background: A.bg, border: `1px solid ${A.border}`, borderRadius: 6, padding: "8px 10px" }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: A.text }}>Leader Damage Watch</div>
                <div style={{ fontSize: 10, color: A.textMuted }}>RS 90+ leaders hit hard on volume</div>
              </div>
              {!damagedLeaders.length ? (
                <div style={{ fontSize: 11, color: A.green }}>✅ 0 RS 90+ leaders down ≥3% on heavy volume.</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  {damagedLeaders.map((d) => (
                    <div
                      key={d.ticker}
                      className="tp-click-row"
                      onClick={() => onTicker && onTicker(d.ticker)}
                      style={{
                        cursor: "pointer",
                        fontSize: 11,
                        display: "flex",
                        gap: 8,
                        alignItems: "center",
                        borderBottom: `1px solid ${A.border}`,
                        padding: "4px 4px",
                        background: chartTicker === d.ticker ? A.bgHover : "transparent",
                        boxShadow: chartTicker === d.ticker ? `inset 2px 0 0 ${A.green}` : "none",
                      }}
                    >
                      <Tk t={d.ticker} />
                      <span style={{ color: A.textMuted, fontSize: 10, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.theme}</span>
                      <span style={{ marginLeft: "auto", fontFamily: MONO, fontWeight: 700, color: A.red }}>{fmtPct(d.chg, 2)}</span>
                      <span style={{ fontFamily: MONO, fontSize: 10, color: A.textDim }}>{d.zvr != null ? `${d.zvr.toFixed(1)}x` : "—"}</span>
                    </div>
                  ))}
                </div>
              )}
              {warnLayers.length > 0 && (
                <div style={{ marginTop: 6, fontSize: 10, color: "#f59e0b" }}>
                  Distrib/Exiting: {warnLayers.slice(0, 4).map((l) => l.name).join(" · ")}
                </div>
              )}
            </div>

            {onDeck.length > 0 && (
              <div style={{ background: A.bg, border: `1px solid ${A.border}`, borderRadius: 6, padding: "8px 10px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: A.text }}>On Deck (🔵 RSL Basing)</div>
                  <div style={{ fontSize: 10, color: A.textMuted }}>RS-line 52w highs consolidating</div>
                  <div style={{ marginLeft: "auto" }}><CopyTickersBtn A={A} tickers={onDeckTickers} label="Copy" /></div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  {onDeck.map((r) => (
                    <div
                      key={r.ticker}
                      className="tp-click-row"
                      onClick={() => onTicker && onTicker(r.ticker)}
                      style={{
                        cursor: "pointer",
                        fontSize: 11,
                        display: "flex",
                        gap: 8,
                        alignItems: "center",
                        borderBottom: `1px solid ${A.border}`,
                        padding: "4px 4px",
                        background: chartTicker === r.ticker ? A.bgHover : "transparent",
                        boxShadow: chartTicker === r.ticker ? `inset 2px 0 0 ${A.green}` : "none",
                      }}
                    >
                      <Tk t={r.ticker} />
                      <span style={{ color: A.textMuted, fontSize: 10, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.theme}</span>
                      <span style={{ marginLeft: "auto", fontFamily: MONO, color: A.green, fontWeight: 700 }}>RS {r.rs}</span>
                      <span style={{ fontFamily: MONO, fontSize: 10, color: A.textDim }}>{fmtPct(r.off52, 1)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {whyRow && (
        <WhyScoredPopover
          A={A}
          row={whyRow}
          stock={stockMap?.[whyRow.ticker] || null}
          ap={whyAp}
          factorScore={factorByTicker.get(whyRow.ticker) || null}
          factorPct={computeFactorScorePercentile(factorByTicker.get(whyRow.ticker)?.finalScore, stockMap, tickerLayer).pct}
          themeClusterCount={whyClusterCount}
          initialHeadlines={whyHeadlines}
          liveOn={liveOn}
          asOf={at}
          onClose={() => setWhyTicker(null)}
          onTicker={onTicker}
        />
      )}

      {rankModal && (
        <IndustryRankPopover
          A={A}
          oneilIndex={getCachedOneilIndex(stockMap)}
          stockMap={stockMap}
          tickerLayer={tickerLayer}
          rsLayers={layers}
          activeTicker={rankModal.ticker}
          initialGroup={rankModal.group}
          initialLayerKey={rankModal.layerKey}
          initialTab={rankModal.tab}
          initialPeerScope={rankModal.peerScope}
          onClose={() => setRankModal(null)}
          onTicker={onTicker}
        />
      )}
    </div>
  );
}
