// ──────────────────────────────────────────────────────────────────────────
// LeadershipView — computes universe themes, layers, tiers, and live RS,
// then renders the active workspace view (BRIEF default, or SCANNER) beside
// the sticky chart panel.
// ──────────────────────────────────────────────────────────────────────────
import React, { useCallback, useEffect, useMemo, useRef, useState, Suspense } from "react";
import { useLocalStorageList } from "./hooks/useUserData.js";
import {
  Card,
  LEAD_INDEXES,
  LayerMembers,
  PEAK_LOOKBACK,
  SPARK_N,
  TierCtx,
  _flags,
  classify,
  computeLayerDayFlow,
  computeTiers,
  layerConfirm,
  layerRanksFrom,
  layerStats,
  rankHeld,
  rankTrend,
  sessionElapsedFrac,
  setFlag,
  useIndexBars,
  useJson,
  useLiveRS,
  withEpsRating,
} from "./lead/core.jsx";
export { LEAD_INDEXES, zvrFor, useRvolProfiles, useJson, TierMark, computeTiers } from "./lead/core.jsx";

function lazyWithReload(load) {
  return React.lazy(() =>
    load()
      .then((mod) => {
        if (!mod || !mod.default) {
          throw new Error("ChunkLoadError: stale lazy module resolved empty");
        }
        return mod;
      })
      .catch((err) => {
        const msg = String(err?.message || err || "");
        const isChunkErr = /dynamically imported module|Importing a module script failed|ChunkLoadError|Failed to fetch|Load failed/i.test(msg);
        if (isChunkErr && typeof window !== "undefined") {
          try {
            const last = Number(sessionStorage.getItem("tp_chunk_reload_at") || 0);
            if (Date.now() - last > 15000) {
              sessionStorage.setItem("tp_chunk_reload_at", String(Date.now()));
              window.location.reload();
              return new Promise(() => {});
            }
          } catch {
            window.location.reload();
            return new Promise(() => {});
          }
        }
        throw err;
      })
  );
}
const BriefPanel = lazyWithReload(() => import("./lead/Brief.jsx"));
const ConfluenceAtlasPanel = lazyWithReload(() => import("./lead/ConfluenceAtlasPanel.jsx"));
const IbdSheetPanel = lazyWithReload(() => import("./lead/IbdSheetView.jsx"));
const QqqPanel = lazyWithReload(() => import("./lead/QqqPanel.jsx"));
const ScannerPanel = lazyWithReload(() => import("./lead/Scanner.jsx"));
const ExpectancyPanel = lazyWithReload(() => import("./lead/ExpectancyPanel.jsx"));
const CoveredStranglePanel = lazyWithReload(() => import("./lead/CoveredStranglePanel.jsx"));
const EarningsCalendarPanel = lazyWithReload(() => import("./lead/EarningsCalendarPanel.jsx"));
const FocusCockpitDrawer = lazyWithReload(() => import("./lead/FocusCockpitDrawer.jsx"));

const SPLIT_STORAGE_KEY = "tp-split-pct";
const SPLIT_MIN = 38;
const SPLIT_MAX = 72;
const SPLIT_DEFAULT = 55;
const SPLIT_PRESETS = [
  { id: "wide-table", label: "Wide Table", pct: 65 },
  { id: "balanced", label: "Balanced", pct: 55 },
  { id: "wide-chart", label: "Wide Chart", pct: 42 },
];
const clampSplit = (v) => Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, Math.round(v * 10) / 10));
const readSavedSplit = () => {
  try {
    const raw = parseFloat(localStorage.getItem(SPLIT_STORAGE_KEY) || "");
    return Number.isFinite(raw) ? clampSplit(raw) : SPLIT_DEFAULT;
  } catch {
    return SPLIT_DEFAULT;
  }
};

export default function LeadershipView({
  ARIA: A,
  stockMap: stockMapIn,
  onTickerClick,
  chartTicker,
  chartSlot,
  indexQuotes,
  pipeline,
  view = "brief",
  portfolio = [],
  setPortfolio,
  watchlist = [],
  setWatchlist,
  cockpitOpen = false,
  cockpitTab = "focus",
  onCloseCockpit,
  stranglePreset = null,
}) {
  const rot = useJson("/data/rs_rotation.json");
  const hist = useJson("/data/rank_history.json");
  const seats = useJson("/data/ticker_seats.json");
  const breadth = useJson("/data/breadth.json");
  const monitor = useJson("/market_monitor.json");
  const idxBars = useIndexBars(LEAD_INDEXES.map((x) => x.t));
  const epsMap = useMemo(() => withEpsRating(stockMapIn), [stockMapIn]);
  const liveRs = useLiveRS(epsMap);
  const stockMap = liveRs.map;
  const [ibdChartOpen, setIbdChartOpen] = useState(false);
  const [expectancyChartOpen, setExpectancyChartOpen] = useState(false);
  const [strangleChartOpen, setStrangleChartOpen] = useState(false);
  const [briefSplitActive, setBriefSplitActive] = useState(() => {
    try { return localStorage.getItem("tp-brief-subtab") === "split"; } catch { return false; }
  });
  const [briefSplitChartOpen, setBriefSplitChartOpen] = useState(false);
  const [mobileChartOpen, setMobileChartOpen] = useState(false);
  const [todayMode, setTodayMode] = useState(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      const qv = (sp.get("view") || "").trim().toLowerCase();
      if (qv === "atlas" || qv === "confluence" || qv === "rotation") return "overview";
      if (qv === "top_setups" || qv === "setups") return "top_setups";
      if (sp.get("preset")) return "deep";
      const saved = localStorage.getItem("tp-today-mode");
      if (saved === "overview" || saved === "deep" || saved === "top_setups") return saved;
    } catch { /* ignore */ }
    return "deep";
  });
  const setTodayTab = useCallback((m) => {
    setTodayMode(m);
    try { localStorage.setItem("tp-today-mode", m); } catch { /* ignore */ }
  }, []);
  const [, setFocus] = useLocalStorageList("themepulse-focus");

  const handleSelectTicker = useCallback((t) => {
    if (!t) return;
    onTickerClick?.(t);
    if (typeof window !== "undefined" && window.matchMedia?.("(max-width: 900px)").matches) {
      setMobileChartOpen(true);
    }
  }, [onTickerClick]);

  useEffect(() => {
    if (!mobileChartOpen || typeof window === "undefined") return;
    const fireResize = () => {
      try {
        const Evt = window.Event || CustomEvent;
        window.dispatchEvent(new Evt("resize"));
      } catch { /* ignore */ }
    };
    const raf = requestAnimationFrame(fireResize);
    const tid = setTimeout(fireResize, 80);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(tid);
    };
  }, [mobileChartOpen, chartTicker]);

  // Keyboard-first chart triage (zero UI chrome):
  //   ↑/↓ or j/k — step next/prev visible [data-nav] row into the chart
  //   1/2/3 — toggle Red / Amber (gold) / Blue flag on chartTicker · 0 clears
  //   w — toggle Watchlist on chartTicker · f — toggle Focus (themepulse-focus)
  //   d/m — switch chart timeframe Daily / 30m via tp-chart-tf event
  //   Escape — close mobile chart drawer when open
  const stocksRef = useRef(null);
  const activeTableRef = useRef(null);
  const navRef = useRef({ chartTicker, onTickerClick, setWatchlist, setFocus, mobileChartOpen });
  navRef.current = { chartTicker, onTickerClick, setWatchlist, setFocus, mobileChartOpen };
  useEffect(() => {
    const NAV_SCOPE_SEL = "table, [data-nav-scope]";
    const NAV_ITEM_SEL = "[data-nav]";
    const isVisibleEl = (el) => {
      if (!el || typeof el.getBoundingClientRect !== "function") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const getVisibleNavItems = (scope) =>
      [...scope.querySelectorAll(NAV_ITEM_SEL)].filter(isVisibleEl);

    const onPointer = (e) => {
      const box = stocksRef.current;
      const target = e.target && typeof e.target.closest === "function" ? e.target : null;
      if (!box || !target || !box.contains(target)) return;
      const scope = target.closest(NAV_SCOPE_SEL);
      if (scope && scope.querySelector(NAV_ITEM_SEL)) {
        activeTableRef.current = scope;
        return;
      }
      const sec = target.closest("[id^='sec-']");
      if (sec) {
        const secScope = [...sec.querySelectorAll(NAV_SCOPE_SEL)].find((s) => s.querySelector(NAV_ITEM_SEL));
        if (secScope) activeTableRef.current = secScope;
      }
    };
    const scrollRowIntoView = (row) => {
      // Scroll inside any overflow-y scroll wrapper first while clearing sticky <thead>.
      let p = row.parentElement;
      while (p && p !== document.body) {
        const oy = window.getComputedStyle(p).overflowY;
        if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight + 2) {
          const pRect = p.getBoundingClientRect();
          const rRect = row.getBoundingClientRect();
          const thead = p.querySelector("thead");
          const headH = thead ? thead.getBoundingClientRect().height : 0;
          if (rRect.top < pRect.top + headH) {
            p.scrollTop -= (pRect.top + headH - rRect.top) + 4;
          } else if (rRect.bottom > pRect.bottom) {
            p.scrollTop += (rRect.bottom - pRect.bottom) + 4;
          }
          // Only scroll outer window if the table container itself is off-screen
          if (pRect.bottom < 80 || pRect.top > window.innerHeight - 80) {
            row.scrollIntoView({ block: "nearest" });
          }
          return;
        }
        p = p.parentElement;
      }
      row.scrollIntoView({ block: "nearest" });
    };
    const pickNavRows = (box, cur) => {
      const activeScope = activeTableRef.current;
      if (activeScope && box.contains(activeScope) && isVisibleEl(activeScope)) {
        const activeRows = getVisibleNavItems(activeScope);
        if (activeRows.length) return activeRows;
      }
      // Otherwise prefer a visible table or [data-nav-scope] in the viewport (preferring one containing cur)
      const scopes = [...box.querySelectorAll(NAV_SCOPE_SEL)]
        .filter(isVisibleEl)
        .map((t) => ({ t, rows: getVisibleNavItems(t) }))
        .filter(({ rows }) => rows.length > 0);
      if (scopes.length >= 1) {
        const vh = window.innerHeight || 800;
        const inView = scopes.filter(({ t }) => {
          const r = t.getBoundingClientRect();
          return r.bottom > 80 && r.top < vh - 80;
        });
        const pool = inView.length ? inView : scopes;
        const withCur = cur ? pool.find(({ rows }) => rows.some((r) => r.dataset.nav === cur)) : null;
        const chosen = withCur || pool[0];
        if (chosen) {
          activeTableRef.current = chosen.t;
          return chosen.rows;
        }
      }
      return getVisibleNavItems(box);
    };
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;

      const {
        chartTicker: cur,
        onTickerClick: go,
        setWatchlist: updateWatchlist,
        setFocus: updateFocus,
        mobileChartOpen: drawerOpen,
      } = navRef.current;

      if (e.key === "Escape" && drawerOpen) {
        e.preventDefault();
        setMobileChartOpen(false);
        return;
      }

      const isStepNext = e.key === "ArrowDown" || (!e.shiftKey && e.key === "j");
      const isStepPrev = e.key === "ArrowUp" || (!e.shiftKey && e.key === "k");
      if (isStepNext || isStepPrev) {
        const box = stocksRef.current;
        if (!box) return;
        const rows = pickNavRows(box, cur);
        if (!rows.length) return;
        e.preventDefault();
        const i = rows.findIndex((r) => r.dataset.nav === cur);
        const j = i < 0 ? (isStepNext ? 0 : rows.length - 1)
          : Math.max(0, Math.min(rows.length - 1, i + (isStepNext ? 1 : -1)));
        if (j === i) return;
        scrollRowIntoView(rows[j]);
        if (rows[j].dataset.navTf) {
          try { window.dispatchEvent(new CustomEvent("tp-chart-tf", { detail: rows[j].dataset.navTf })); } catch { /* ignore */ }
        }
        go(rows[j].dataset.nav);
        return;
      }

      if (e.shiftKey) return;

      if (e.key === "d" || e.key === "m") {
        e.preventDefault();
        try {
          window.dispatchEvent(new CustomEvent("tp-chart-tf", { detail: e.key === "d" ? "D" : "30m" }));
        } catch { /* ignore */ }
        return;
      }

      if (!cur) return;

      if (e.key === "1" || e.key === "2" || e.key === "3" || e.key === "0") {
        e.preventDefault();
        if (e.key === "0") {
          setFlag(cur, null);
        } else {
          const color = e.key === "1" ? "red" : e.key === "2" ? "gold" : "blue";
          const current = _flags.map[cur]?.c || null;
          setFlag(cur, current === color ? null : color);
        }
        return;
      }

      if (e.key === "w" && typeof updateWatchlist === "function") {
        e.preventDefault();
        updateWatchlist((prev) => {
          const list = Array.isArray(prev) ? prev : [];
          return list.includes(cur) ? list.filter((x) => x !== cur) : [...list, cur];
        });
        return;
      }

      if (e.key === "f" && typeof updateFocus === "function") {
        e.preventDefault();
        updateFocus((prev) => {
          const list = Array.isArray(prev) ? prev : [];
          return list.includes(cur) ? list.filter((x) => x !== cur) : [...list, cur];
        });
      }
    };
    window.addEventListener("mousedown", onPointer, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointer, true);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const [expanded, setExpanded] = useState(null);
  const [themeLayer, setThemeLayer] = useState(null);
  const chain = useJson("/data/chain_layers.json");
  const layerBreadth = useJson("/data/layer_breadth.json");

  const members = useMemo(() => {
    const m = {};
    (Array.isArray(chain) ? chain : []).forEach((l) => { m[`${l.themeId}|${l.layer}`] = l.tickers || []; });
    return m;
  }, [chain]);

  const dates = useMemo(() => (hist ? Object.keys(hist).sort() : []), [hist]);

  const isLive = !!liveRs.at;
  const liveRank = useMemo(() => {
    if (!isLive || !rot?.layers) return null;
    const keys = rot.layers.map((l) => `${l.themeId}|${l.name}`);
    const c = layerRanksFrom(keys, members, stockMap, "rs_score_close");
    const v = layerRanksFrom(keys, members, stockMap, "rs_score_live");
    const d = {};
    for (const k of keys) if (c[k] != null && v[k] != null) d[k] = v[k] - c[k];
    return d;
  }, [isLive, rot, members, stockMap]);

  const spyChg = useMemo(() => {
    const q = indexQuotes?.get?.("SPY");
    if (typeof q?.change === "number" && Number.isFinite(q.change)) return q.change;
    const s = stockMap?.SPY;
    if (typeof s?.change_pct === "number" && Number.isFinite(s.change_pct)) return s.change_pct;
    return null;
  }, [indexQuotes, stockMap]);

  const layers = useMemo(() => {
    if (!rot?.layers) return [];
    const sparkDates = dates.slice(-SPARK_N);
    const peakDates = dates.slice(-PEAK_LOOKBACK);
    const volFrac = isLive ? sessionElapsedFrac() : 1;
    return rot.layers.map((l0) => {
      const key = `${l0.themeId}|${l0.name}`;
      const tks = members[key] || (l0.holds || []).map((x) => x.t);
      const dl = liveRank?.[key];
      const l = dl == null ? l0 : { ...l0, now_close: l0.now, now: Math.max(0, Math.min(100, Math.round(l0.now + dl))) };
      const hClose = sparkDates.map((d) => hist?.[d]?.layers?.[key] ?? null);
      const h = dl == null ? hClose : [...hClose.slice(1), l.now];
      const ph0 = peakDates.map((d) => hist?.[d]?.layers?.[key] ?? null);
      const ph = dl == null ? ph0 : [...ph0, l.now];
      const { st, peak } = classify(l, ph.length ? ph : [l.now, l.w1, l.m1]);
      const stats = layerStats(tks, stockMap || {});
      let conf = layerConfirm(layerBreadth?.layers?.[key]);
      if (conf && isLive) {
        const lbRow = layerBreadth?.layers?.[key];
        const arr = lbRow?.l90 || [];
        let i = arr.length - 1; while (i >= 0 && arr[i] == null) i--;
        const p = i - 4 >= 0 ? arr[i - 4] : null;
        const l90 = tks.filter((t) => (stockMap[t]?.rs_rank ?? 0) >= 90).length;
        const l90d = p != null ? l90 - p : null;
        const passed = conf.passed.filter((k) => k !== "leaders").concat(l90d != null && l90d >= 2 ? ["leaders"] : []);
        conf = { ...conf, l90, l90d, passed, l90Live: true };
      }
      const dayFlow = computeLayerDayFlow(tks, stockMap || {}, { isLive, volFrac, spyChg });
      return { ...l, key, hist: h, st, peak, trend: rankTrend(h), held: rankHeld(hClose), stats, conf, today: dayFlow.today, dayFlow, rankLive: dl != null };
    });
  }, [rot, hist, dates, members, stockMap, layerBreadth, liveRank, isLive, spyChg]);

  const themes = useMemo(() => {
    const by = {};
    layers.forEach((l) => { (by[l.themeId] ||= { themeId: l.themeId, theme: l.theme, layers: [] }).layers.push(l); });
    const avg = (arr) => arr.reduce((s, x) => s + x, 0) / (arr.length || 1);
    const meanFinite = (arr) => {
      const v = arr.filter((x) => typeof x === "number" && Number.isFinite(x));
      return v.length ? +(v.reduce((s, x) => s + x, 0) / v.length).toFixed(2) : null;
    };
    const volFrac = isLive ? sessionElapsedFrac() : 1;
    return Object.values(by).map((t) => {
      const L = t.layers;
      const counts = { lead: 0, emerg: 0, weak: 0, brk: 0, lag: 0 };
      L.forEach((l) => counts[l.st]++);
      const now = avg(L.map((l) => l.now)), w1 = avg(L.map((l) => l.w1 ?? l.now)), m1 = avg(L.map((l) => l.m1 ?? l.now));
      const h = L[0].hist.map((_, i) => {
        const v = L.map((l) => l.hist[i]).filter((x) => x != null);
        return v.length ? avg(v) : null;
      });
      const share = (n) => n / L.length;
      let st = "lag";
      if (share(counts.lead) >= 0.5 || (now >= 75 && counts.lead >= 1 && counts.brk === 0)) st = "lead";
      else if (share(counts.brk + counts.weak) >= 0.4 && m1 - now >= 10) st = "brk";
      else if (counts.weak + counts.brk >= 1 && now < m1) st = "weak";
      else if (now - m1 >= 15 && now >= 55) st = "emerg";
      const tks = [...new Set(L.flatMap((l) => members[l.key] || (l.holds || []).map((x) => x.t)))];
      const dayFlow = computeLayerDayFlow(tks, stockMap || {}, { isLive, volFrac, spyChg });
      const heldAvg = avg(L.map((l) => l.held?.held ?? 0));
      const rsDay = meanFinite(L.map((l) => l.rsDay));
      const rsWk = meanFinite(L.map((l) => l.rsWk));
      const rsMth = meanFinite(L.map((l) => l.rsMth));
      const dshift = meanFinite(L.map((l) => l.dshift));
      const persist = meanFinite(L.map((l) => l.persist));
      const streak = Math.max(0, ...L.map((l) => (typeof l.streak === "number" ? l.streak : 0)));
      return {
        ...t,
        counts,
        now,
        w1,
        m1,
        rsDay,
        rsWk,
        rsMth,
        dshift,
        persist,
        streak,
        hist: h,
        st,
        trend: rankTrend(h),
        stats: layerStats(tks, stockMap || {}),
        today: dayFlow.today,
        dayFlow,
        heldAvg,
      };
    }).sort((a, b) => b.now - a.now);
  }, [layers, members, stockMap, isLive, spyChg]);

  // ticker → best layer it sits in (leading layers win ties)
  const tickerLayer = useMemo(() => {
    const rank = { lead: 4, emerg: 2, weak: 1, brk: 0, lag: 0 };
    const m = {};
    layers.forEach((l) => (l.holds || []).forEach(({ t }) => {
      const cur = m[t];
      if (!cur || rank[l.st] > rank[cur.st] || (rank[l.st] === rank[cur.st] && l.now > cur.now)) m[t] = l;
    }));
    return m;
  }, [layers]);

  // EPS position inside the stock's own layer
  const stockMapX = useMemo(() => {
    const out = { ...stockMap };
    for (const [t, l] of Object.entries(tickerLayer)) {
      const s = stockMap[t];
      if (!s || s.eps_rating == null) continue;
      const mem = (members[l.key] || (l.holds || []).map((h) => h.t))
        .filter((x) => stockMap[x]?.eps_rating != null)
        .sort((a, b) => stockMap[b].eps_rating - stockMap[a].eps_rating);
      const pos = mem.indexOf(t) + 1;
      if (pos > 0) {
        out[t] = {
          ...s,
          eps_layer_pos: pos,
          eps_layer_n: mem.length,
          eps_tip: `${s.eps_tip} · #${pos} of ${mem.length} in ${l.name}`,
        };
      }
    }
    return out;
  }, [stockMap, tickerLayer, members]);

  // Leaders breaking down (used by LiveBrief Breakdowns card)
  const brkStocks = useMemo(() => {
    const pm = seats?.persistMap || {};
    const brk = [];
    Object.values(stockMapX || {}).forEach((s) => {
      if (!s?.ticker || (s.avg_dollar_vol_raw ?? 0) < 20e6) return;
      const persist = pm[s.ticker]?.[0] ?? 0;
      if (persist >= 40 && ((s.rs_rank ?? 0) < 70 || (s.sma50_pct ?? 0) <= -8)) {
        const L = tickerLayer[s.ticker];
        brk.push({
          ticker: s.ticker,
          rs: s.rs_rank,
          eps: s.eps_rating ?? null,
          epsTip: s.eps_tip,
          epsAcc: s.eps_accel,
          sma50: s.sma50_pct,
          off: s.off_52w_high,
          r1m: s.return_1m,
          layer: L?.name,
          layerSt: L?.st,
          inLead: L?.st === "lead",
          persist,
        });
      }
    });
    brk.sort((a, b) => b.persist - a.persist || (a.rs ?? 0) - (b.rs ?? 0));
    return brk.slice(0, 60);
  }, [stockMapX, seats, tickerLayer]);

  const tiers = useMemo(() => computeTiers(stockMapX, tickerLayer), [stockMapX, tickerLayer]);

  const showLayer = (l, chart = true) => {
    setExpanded(l.key);
    if (chart) {
      const top = (members[l.key] || (l.holds || []).map((h) => h.t)).filter((t) => stockMap[t])
        .sort((a, b) => (stockMap[b]?.rs_rank ?? 0) - (stockMap[a]?.rs_rank ?? 0))[0];
      if (top) onTickerClick(top);
    }
    setTimeout(() => stocksRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 50);
  };
  const closeLayer = () => setExpanded(null);

  const viewRef = useRef(view);
  useEffect(() => {
    if (viewRef.current !== view) {
      viewRef.current = view;
      setExpanded(null);
    }
  }, [view]);

  const showTheme = (themeId) => {
    const t = themes.find((x) => x.themeId === themeId);
    if (!t) return;
    const tks = [...new Set(t.layers.flatMap((l) => members[l.key] || (l.holds || []).map((h) => h.t)))];
    const pseudo = {
      key: `t:${themeId}`,
      name: t.theme,
      theme: `${t.layers.length} layers`,
      themeId,
      st: t.st,
      now: Math.round(t.now),
      w1: t.w1,
      m1: t.m1,
      stats: t.stats,
      holds: tks.map((x) => ({ t: x })),
    };
    setThemeLayer(pseudo);
    showLayer(pseudo);
  };

  const openLayerEvtRef = useRef(null);
  openLayerEvtRef.current = ({ themeId, layer }) => {
    const key = `${themeId}|${layer}`;
    const match = layers.find((l) => l.key === key);
    if (match) showLayer(match, false);
    else if (themeId) showTheme(themeId);
  };
  useEffect(() => {
    const onOpenLayer = (e) => { if (e?.detail) openLayerEvtRef.current?.(e.detail); };
    window.addEventListener("tp-open-layer", onOpenLayer);
    return () => window.removeEventListener("tp-open-layer", onOpenLayer);
  }, []);

  const shownLayer = expanded
    ? (layers.find((l) => l.key === expanded) || (themeLayer?.key === expanded ? themeLayer : null))
    : null;

  const layerOfTicker = (t) => {
    const l = tickerLayer[t];
    if (!l) return;
    showLayer(l, false);
    handleSelectTicker(t);
  };

  // Sync global CSS variables used by index.html row hover / active highlight
  // rules so both dark and light themes look crisp.
  useEffect(() => {
    if (typeof document === "undefined" || !A) return;
    const root = document.documentElement.style;
    const isLight = A.bg === "#f8f9fc" || /^#?[e-f]/i.test(String(A.bg || ""));
    root.setProperty("--tp-row-hover", isLight ? "rgba(15, 23, 42, 0.055)" : "rgba(255, 255, 255, 0.045)");
    root.setProperty("--tp-row-active-hover", isLight ? "rgba(228, 231, 240, 0.78)" : "rgba(40, 40, 55, 0.65)");
    root.setProperty("--tp-row-active-bar", A.green || "#22c55e");
  }, [A]);

  // Resizable desktop split-pane (feed column % clamped to 38–72%, persisted).
  const [splitPct, setSplitPct] = useState(readSavedSplit);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const splitRowRef = useRef(null);
  const splitPctRef = useRef(splitPct);
  splitPctRef.current = splitPct;
  const dragCleanupRef = useRef(null);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  const applySplitPreset = useCallback((pct) => {
    const clamped = clampSplit(pct);
    setSplitPct(clamped);
    splitPctRef.current = clamped;
    try { localStorage.setItem(SPLIT_STORAGE_KEY, String(clamped)); } catch { /* storage blocked */ }
  }, []);

  const onSplitDragStart = useCallback((e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragCleanupRef.current?.();
    setDraggingSplit(true);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const updateFromClientX = (clientX) => {
      const box = splitRowRef.current;
      if (!box) return;
      const rect = box.getBoundingClientRect();
      if (!rect.width) return;
      const pct = clampSplit(((clientX - rect.left) / rect.width) * 100);
      setSplitPct(pct);
      splitPctRef.current = pct;
    };

    const onMove = (ev) => updateFromClientX(ev.clientX);
    const cleanup = (persist = true) => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      setDraggingSplit(false);
      dragCleanupRef.current = null;
      if (persist) {
        try { localStorage.setItem(SPLIT_STORAGE_KEY, String(splitPctRef.current)); } catch { /* storage blocked */ }
      }
    };
    const onUp = () => cleanup(true);
    dragCleanupRef.current = () => cleanup(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, []);

  const onSplitKeyDown = useCallback((e) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      applySplitPreset(splitPctRef.current - 2);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      applySplitPreset(splitPctRef.current + 2);
    } else if (e.key === "Home") {
      e.preventDefault();
      applySplitPreset(SPLIT_MIN);
    } else if (e.key === "End") {
      e.preventDefault();
      applySplitPreset(SPLIT_MAX);
    }
  }, [applySplitPreset]);

  const isBriefPanelShown = !["ibd", "scanner", "expectancy", "earnings", "qqq", "strangle"].includes(view) && todayMode === "deep";
  const showSideChart = Boolean(chartSlot) && (
    mobileChartOpen ||
    cockpitOpen ||
    (view === "ibd"
      ? ibdChartOpen
      : view === "expectancy"
        ? expectancyChartOpen
        : view === "strangle"
          ? strangleChartOpen
          : (isBriefPanelShown && briefSplitActive)
            ? briefSplitChartOpen
            : true)
  );

  return (
    <TierCtx.Provider value={tiers}>
      <Suspense fallback={<div style={{ padding: 20, fontSize: 11, color: A.textMuted }}>Loading…</div>}>
        <style>{`
          .tp-split-handle {
            flex: 0 0 12px;
            align-self: stretch;
            cursor: col-resize;
            display: flex;
            justify-content: center;
            position: relative;
            user-select: none;
            touch-action: none;
          }
          .tp-split-handle:focus-visible {
            outline: 1px solid ${A.green};
            border-radius: 4px;
          }
          .tp-split-handle .tp-split-rail {
            position: sticky;
            top: calc(50vh - 28px);
            width: 3px;
            height: 56px;
            border-radius: 999px;
            background: ${A.borderLight};
            opacity: 0.65;
            transition: background-color 140ms ease, opacity 140ms ease, height 140ms ease, width 140ms ease;
          }
          .tp-split-handle:hover .tp-split-rail,
          .tp-split-handle[data-dragging="true"] .tp-split-rail {
            background: ${A.green};
            opacity: 1;
            width: 4px;
            height: 76px;
          }
          .tp-split-handle::before {
            content: "";
            position: absolute;
            top: 0;
            bottom: 0;
            left: 50%;
            width: 1px;
            transform: translateX(-0.5px);
            background: transparent;
            transition: background-color 140ms ease;
          }
          .tp-split-handle:hover::before,
          .tp-split-handle[data-dragging="true"]::before {
            background: ${A.borderLight};
          }
          .tp-mobile-chart-fab,
          .tp-mobile-drawer-backdrop,
          .tp-mobile-drawer-head {
            display: none;
          }
          @media (max-width: 900px) {
            .tp-split-presets { display: none !important; }
            .tp-lead-row { flex-direction: column; align-items: stretch !important; gap: 10px !important; }
            .tp-lead-row > div { flex: 1 1 auto !important; width: 100% !important; }
            .tp-split-handle { display: none !important; }
            .tp-lead-chart { display: none !important; }
            .tp-lead-chart.tp-mobile-open {
              display: block !important;
              position: fixed !important;
              top: 0 !important;
              right: 0 !important;
              bottom: 0 !important;
              width: min(96vw, 520px) !important;
              max-width: 100vw !important;
              height: 100dvh !important;
              max-height: 100dvh !important;
              z-index: 61 !important;
              background: ${A.bg};
              border-left: 1px solid ${A.border};
              box-shadow: -8px 0 32px rgba(0, 0, 0, 0.45);
              padding: 10px 10px 24px;
              overflow-y: auto;
              -webkit-overflow-scrolling: touch;
            }
            .tp-mobile-drawer-backdrop { display: block !important; }
            .tp-mobile-drawer-head { display: flex !important; }
            .tp-mobile-chart-fab { display: inline-flex !important; }
            .tp-lead-label { width: 84px !important; }
            .tp-topbar { padding: 8px 12px !important; }
          }
          @media (max-width: 520px) {
            .tp-hide-sm { display: none; }
          }
        `}</style>
        {showSideChart && (
          <div
            className="tp-split-presets"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 8,
              marginBottom: 6,
            }}
          >
            <span
              style={{
                fontSize: 9,
                fontWeight: 700,
                letterSpacing: 0.6,
                textTransform: "uppercase",
                color: A.textMuted,
              }}
            >
              Layout
            </span>
            <div
              role="group"
              aria-label="Split pane width presets"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 2,
                padding: 2,
                borderRadius: 6,
                background: A.bgCard,
                border: `1px solid ${A.border}`,
              }}
            >
              {SPLIT_PRESETS.map((p) => {
                const active = Math.abs(splitPct - p.pct) <= 1;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applySplitPreset(p.pct)}
                    title={`Set feed column to ${p.pct}% / chart to ${100 - p.pct}%`}
                    style={{
                      background: active ? A.bgHover : "transparent",
                      border: `1px solid ${active ? A.green : "transparent"}`,
                      color: active ? A.green : A.textDim,
                      borderRadius: 5,
                      padding: "2px 8px",
                      fontSize: 10,
                      fontWeight: active ? 700 : 600,
                      cursor: "pointer",
                      lineHeight: 1.3,
                      transition: "background-color 140ms ease, border-color 140ms ease, color 140ms ease",
                    }}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
            <span
              title="Feed / Chart width ratio (drag vertical divider between panes to customize)"
              style={{
                fontSize: 10,
                fontFamily: "monospace",
                color: A.textMuted,
                fontVariantNumeric: "tabular-nums",
                minWidth: 38,
                textAlign: "right",
              }}
            >
              {Math.round(splitPct)}/{Math.round(100 - splitPct)}
            </span>
          </div>
        )}
        <div
          ref={splitRowRef}
          style={{
            display: "flex",
            gap: showSideChart ? 0 : 10,
            alignItems: "flex-start",
          }}
          className="tp-lead-row"
        >
          <div
            style={{
              flex: showSideChart ? `0 0 calc(${splitPct}% - 6px)` : "1 1 auto",
              minWidth: 0,
              pointerEvents: draggingSplit ? "none" : undefined,
            }}
            ref={stocksRef}
          >
            {cockpitOpen && (
              <Suspense fallback={null}>
                <FocusCockpitDrawer
                  open={cockpitOpen}
                  inline
                  initialTab={cockpitTab}
                  onClose={onCloseCockpit}
                  ARIA={A}
                  stockMap={stockMapX}
                  tickerLayer={tickerLayer}
                  onTicker={handleSelectTicker}
                  chartTicker={chartTicker}
                  onLayer={layerOfTicker}
                />
              </Suspense>
            )}
            {shownLayer && (
              <Card
                A={A}
                title={`${shownLayer.key.startsWith("t:") ? "Theme" : "Layer"}: ${shownLayer.name}`}
                right={
                  <button
                    type="button"
                    onClick={closeLayer}
                    title="Close this layer"
                    style={{ background: "transparent", border: `1px solid ${A.border}`, color: A.textMuted, borderRadius: 6, padding: "3px 9px", fontSize: 11, cursor: "pointer", transition: "border-color 140ms ease, color 140ms ease" }}
                  >
                    ✕ Close
                  </button>
                }
              >
                <LayerMembers
                  A={A}
                  layer={shownLayer}
                  tickers={members[shownLayer.key] || (shownLayer.holds || []).map((h) => h.t)}
                  stockMap={stockMapX}
                  onTicker={handleSelectTicker}
                  chartTicker={chartTicker}
                />
              </Card>
            )}
            {view === "ibd" ? (
              <IbdSheetPanel
                A={A}
                stockMap={stockMapX}
                tickerLayer={tickerLayer}
                layers={layers}
                themes={themes}
                tiers={tiers}
                indexQuotes={indexQuotes}
                onTicker={handleSelectTicker}
                chartTicker={chartTicker}
                chartOpen={ibdChartOpen}
                onToggleChart={setIbdChartOpen}
              />
            ) : view === "scanner" ? (
              <ScannerPanel
                A={A}
                stockMap={stockMapX}
                pipeline={pipeline}
                onTicker={handleSelectTicker}
                chartTicker={chartTicker}
                tickerLayer={tickerLayer}
                layers={layers}
                tiers={tiers}
                onLayer={layerOfTicker}
                indexQuotes={indexQuotes}
                portfolio={portfolio}
                watchlist={watchlist}
              />
            ) : view === "strangle" ? (
              <CoveredStranglePanel
                A={A}
                stockMap={stockMapX}
                tickerLayer={tickerLayer}
                watchlist={watchlist}
                chartTicker={chartTicker}
                stranglePreset={stranglePreset}
                onTicker={handleSelectTicker}
                chartOpen={strangleChartOpen}
                onToggleChart={setStrangleChartOpen}
              />
            ) : view === "expectancy" ? (
              <ExpectancyPanel
                A={A}
                idxBars={idxBars}
                stockMap={stockMapX}
                onTicker={handleSelectTicker}
                chartOpen={expectancyChartOpen}
                onToggleChart={setExpectancyChartOpen}
              />
            ) : view === "earnings" ? (
              <EarningsCalendarPanel
                A={A}
                stockMap={stockMapX}
                tickerLayer={tickerLayer}
                onTicker={handleSelectTicker}
                chartTicker={chartTicker}
                onLayer={layerOfTicker}
                portfolio={portfolio}
                watchlist={watchlist}
              />
            ) : view === "qqq" ? (
              <QqqPanel
                A={A}
                stockMap={stockMapX}
                tickerLayer={tickerLayer}
                indexQuotes={indexQuotes}
                portfolio={portfolio}
                setPortfolio={setPortfolio}
                watchlist={watchlist}
                setWatchlist={setWatchlist}
                onTicker={handleSelectTicker}
                chartTicker={chartTicker}
              />
            ) : (
              <div>
                <div style={{
                  display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8,
                  marginBottom: 12, paddingBottom: 10, borderBottom: `1px solid ${A.border}`,
                }}>
                  <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    {[
                      ["deep", "🔥 Intraday Movers & Live Brief"],
                      ["top_setups", "🏆 Top Setups"],
                      ["overview", "⚡ Market Health · Money Flow · Confluence"],
                    ].map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setTodayTab(m)}
                        style={{
                          background: todayMode === m ? (A.glowGreen || "rgba(13,145,99,0.14)") : A.bgCard,
                          border: `1px solid ${todayMode === m ? A.green : A.border}`,
                          color: todayMode === m ? A.green : A.textDim,
                          padding: "6px 12px", borderRadius: 7, cursor: "pointer",
                          fontSize: 11.5, fontWeight: 700, letterSpacing: 0.2,
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <span style={{ fontSize: 10.5, fontFamily: "monospace", color: A.textMuted }}>
                    {todayMode === "deep"
                      ? "Intraday Movers, Breakouts, ★ Go-To & Presets"
                      : todayMode === "top_setups"
                        ? "Unified Cross-Scanner Top Setups ($10B+ · ADR ≥ 3.5% · Strike Zone · Real-Candle Score)"
                        : "Traffic-Light Health (All-Mkt + QQQ), 3-Lane Flow & Confluence"}
                  </span>
                </div>
                {todayMode === "overview" ? (
                  <ConfluenceAtlasPanel
                    A={A}
                    themes={themes}
                    layers={layers}
                    stockMap={stockMapX}
                    tickerLayer={tickerLayer}
                    tiers={tiers}
                    members={members}
                    breadth={breadth}
                    monitor={monitor}
                    hist={hist}
                    indexQuotes={indexQuotes}
                    onTicker={handleSelectTicker}
                    chartTicker={chartTicker}
                    onLayer={(l) => showLayer(l)}
                    onTheme={showTheme}
                  />
                ) : todayMode === "top_setups" ? (
                  <ScannerPanel
                    A={A}
                    stockMap={stockMapX}
                    pipeline={pipeline}
                    onTicker={handleSelectTicker}
                    chartTicker={chartTicker}
                    tickerLayer={tickerLayer}
                    layers={layers}
                    tiers={tiers}
                    onLayer={layerOfTicker}
                    indexQuotes={indexQuotes}
                    portfolio={portfolio}
                    watchlist={watchlist}
                    forcedScan="top_setups"
                  />
                ) : (
                  <BriefPanel
                    A={A}
                    themes={themes}
                    layers={layers}
                    stockMap={stockMapX}
                    tickerLayer={tickerLayer}
                    tiers={tiers}
                    members={members}
                    breadth={breadth}
                    monitor={monitor}
                    indexQuotes={indexQuotes}
                    idxBars={idxBars}
                    portfolio={portfolio}
                    setPortfolio={setPortfolio}
                    watchlist={watchlist}
                    setWatchlist={setWatchlist}
                    brk={brkStocks}
                    pipeline={pipeline}
                    dates={dates}
                    theme={null}
                    lb={layerBreadth}
                    onTicker={(t) => {
                      handleSelectTicker(t);
                      if (briefSplitActive && !briefSplitChartOpen) setBriefSplitChartOpen(true);
                    }}
                    chartTicker={chartTicker}
                    onLayer={(l) => showLayer(l)}
                    onTheme={showTheme}
                    layerOfTicker={layerOfTicker}
                    onOpenMarketHealth={() => setTodayTab("overview")}
                    splitChartOpen={briefSplitChartOpen}
                    onToggleSplitChart={setBriefSplitChartOpen}
                    onSplitModeChange={(isSplit) => {
                      setBriefSplitActive(isSplit);
                      if (isSplit) setBriefSplitChartOpen(false);
                    }}
                  />
                )}
              </div>
            )}
          </div>
          {showSideChart && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize feed and chart panels"
              aria-valuenow={Math.round(splitPct)}
              aria-valuemin={SPLIT_MIN}
              aria-valuemax={SPLIT_MAX}
              tabIndex={0}
              data-dragging={draggingSplit ? "true" : "false"}
              className="tp-split-handle"
              title="Drag to resize · Double-click to reset (55%)"
              onMouseDown={onSplitDragStart}
              onDoubleClick={() => applySplitPreset(SPLIT_DEFAULT)}
              onKeyDown={onSplitKeyDown}
            >
              <span className="tp-split-rail" />
            </div>
          )}
          {showSideChart && mobileChartOpen && (
            <div
              className="tp-mobile-drawer-backdrop"
              onClick={() => setMobileChartOpen(false)}
              aria-hidden="true"
              style={{
                position: "fixed",
                inset: 0,
                zIndex: 60,
                background: "rgba(0, 0, 0, 0.52)",
                backdropFilter: "blur(2px)",
              }}
            />
          )}
          {showSideChart && (
            <div
              style={{
                flex: `0 0 calc(${100 - splitPct}% - 6px)`,
                minWidth: 0,
                position: "sticky",
                top: 52,
                maxHeight: "calc(100vh - 56px)",
                overflowY: "auto",
                pointerEvents: draggingSplit ? "none" : undefined,
              }}
              className={mobileChartOpen ? "tp-lead-chart tp-mobile-open" : "tp-lead-chart"}
            >
              <div
                className="tp-mobile-drawer-head"
                style={{
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingBottom: 8,
                  marginBottom: 8,
                  borderBottom: `1px solid ${A.border}`,
                  position: "sticky",
                  top: 0,
                  background: A.bg,
                  zIndex: 2,
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 700, fontFamily: "monospace", color: A.text }}>
                  📈 {chartTicker || "Chart"}
                </span>
                <button
                  type="button"
                  onClick={() => setMobileChartOpen(false)}
                  aria-label="Close chart drawer"
                  style={{
                    background: "transparent",
                    border: `1px solid ${A.border}`,
                    color: A.textDim,
                    borderRadius: 6,
                    padding: "3px 9px",
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  ✕ Close
                </button>
              </div>
              {React.isValidElement(chartSlot)
                ? React.cloneElement(chartSlot, { stockMap: stockMapX, tickerLayer, tiers })
                : chartSlot}
            </div>
          )}
          {showSideChart && !mobileChartOpen && (
            <button
              type="button"
              className="tp-mobile-chart-fab"
              onClick={() => setMobileChartOpen(true)}
              aria-label={`Open chart drawer for ${chartTicker || "ticker"}`}
              style={{
                position: "fixed",
                right: 16,
                bottom: 18,
                zIndex: 45,
                alignItems: "center",
                gap: 6,
                padding: "8px 13px",
                borderRadius: 999,
                background: A.bgCard,
                border: `1px solid ${A.green}`,
                color: A.text,
                fontSize: 12,
                fontWeight: 700,
                fontFamily: "monospace",
                cursor: "pointer",
                boxShadow: "0 6px 20px rgba(0, 0, 0, 0.42)",
                backdropFilter: "blur(10px)",
              }}
            >
              <span>📈 Chart: {chartTicker || "SPY"}</span>
            </button>
          )}
        </div>
      </Suspense>
    </TierCtx.Provider>
  );
}
