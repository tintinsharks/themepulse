// IronmanSec-inspired Theme Heat Board + Drill-Down (List & Top-5 Overlay Chart)
// Replaces the legacy Theme Rotation table with an instant, live 3-pillar card grid:
//   Cyan: Turnover (/45) · Purple: Breadth (/25) · Gold: Momentum (/30)
// Enhanced with live intraday 1D/ZVR overlay, Druckenmiller ROC² inflection/rollover tags,
// direct chart & Leader Dossier clicks on every ticker chip, and Watchlist starring.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CopyTickersBtn,
  MONO,
  td,
  th,
  useRvolProfiles,
  useScanQuotes,
} from "./core.jsx";
import { EmaStackPill, FactorScoreBar } from "./LeaderDossierCard.jsx";
import { computeFactorScorePercentile } from "./liquidLeaderMath.js";
import { THEME_HEAT_COLORS, buildThemeHeatBoard } from "./themeHeatMath.js";
import { ohlcStore } from "../ohlcStore.js";

const OVERLAY_PALETTE = ["#38bdf8", "#4ade80", "#fbbf24", "#a78bfa", "#f472b6"];

function fmtSigned(v, dec = 2) {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(dec)}%`;
}

function fmtPx(v) {
  if (v == null || !Number.isFinite(v)) return "—";
  return `$${v.toFixed(2)}`;
}

// Scroll a card smoothly inside its nearest scrollable column (e.g. Split View's
// sticky middle pane) without jerking the outer page / left Intraday Movers column,
// clearing any frozen toolbar pinned at the top of that column.
function scrollCardIntoNearestContainer(el, topClearance = 0) {
  if (!el) return;
  let parent = el.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const style = window.getComputedStyle(parent);
    const overflowY = style.overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && parent.scrollHeight > parent.clientHeight + 4) {
      const elRect = el.getBoundingClientRect();
      const pRect = parent.getBoundingClientRect();
      const topOffset = elRect.top - pRect.top + parent.scrollTop - topClearance - 10;
      parent.scrollTo({ top: Math.max(0, topOffset), behavior: "smooth" });
      return;
    }
    parent = parent.parentElement;
  }
  el.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

/**
 * Normalized Top-5 Relative Performance Overlay SVG Chart for Theme Drill-Down.
 */
function ThemeOverlayChart({ stocks, ohlcMap, loading, winDays, A }) {
  const [hidden, setHidden] = useState(() => new Set());
  const topStocks = useMemo(() => (stocks || []).slice(0, 10), [stocks]);
  const top5Tickers = useMemo(() => new Set(topStocks.slice(0, 5).map((s) => s.t)), [topStocks]);

  const seriesData = useMemo(() => {
    const series = [];
    for (let idx = 0; idx < topStocks.length; idx++) {
      const s = topStocks[idx];
      const bars = ohlcMap.get(s.t);
      if (!Array.isArray(bars) || bars.length < 5) continue;
      const sliced = bars.slice(-winDays);
      const base = sliced[0]?.close;
      if (!base || base <= 0) continue;
      const pts = sliced.map((b, i) => ({
        i,
        date: b.date || "",
        pct: ((b.close - base) / base) * 100,
      }));
      series.push({
        t: s.t,
        pts,
        lastPct: pts[pts.length - 1]?.pct ?? 0,
        isTop5: top5Tickers.has(s.t),
        color: idx < OVERLAY_PALETTE.length ? OVERLAY_PALETTE[idx] : "#64748b",
      });
    }
    return series;
  }, [topStocks, ohlcMap, winDays, top5Tickers]);

  const visible = seriesData.filter((s) => !hidden.has(s.t));
  const toggleLine = (t) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });
  };

  const border = A.border || "rgba(148,163,184,0.2)";
  const text = A.text || "#f8fafc";
  const textMuted = A.textMuted || "#94a3b8";

  if (!seriesData.length) {
    return (
      <div
        style={{
          padding: "28px 16px",
          textAlign: "center",
          fontFamily: MONO,
          fontSize: 11.5,
          color: textMuted,
          borderRadius: 8,
          border: `1px dashed ${border}`,
        }}
      >
        {loading ? "Loading daily OHLC bars for theme overlay…" : "No OHLC history available for overlay."}
      </div>
    );
  }

  let minY = -2;
  let maxY = 2;
  let maxLen = 2;
  for (const s of visible.length ? visible : seriesData) {
    if (s.pts.length > maxLen) maxLen = s.pts.length;
    for (const p of s.pts) {
      if (p.pct < minY) minY = p.pct;
      if (p.pct > maxY) maxY = p.pct;
    }
  }
  const padY = Math.max(2, (maxY - minY) * 0.08);
  minY -= padY;
  maxY += padY;
  const spanY = Math.max(1, maxY - minY);

  const W = 760;
  const H = 250;
  const pad = { l: 42, r: 58, t: 14, b: 22 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const sx = (i, len) => pad.l + (len <= 1 ? 0 : (i / (len - 1)) * plotW);
  const sy = (v) => pad.t + (1 - (v - minY) / spanY) * plotH;
  const zeroY = sy(0);

  const ticks = [maxY, (maxY + 0) / 2, 0, minY].filter(
    (v, i, arr) => arr.findIndex((x) => Math.abs(x - v) < spanY * 0.12) === i
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
        <span style={{ fontSize: 10.5, color: textMuted }}>
          Top 5 by Factor Score highlighted; click legend chips to toggle lines.
        </span>
        <div style={{ display: "inline-flex", flexWrap: "wrap", gap: 4 }}>
          {seriesData.map((s) => {
            const off = hidden.has(s.t);
            return (
              <button
                key={s.t}
                type="button"
                onClick={() => toggleLine(s.t)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "2px 6px",
                  borderRadius: 5,
                  fontFamily: MONO,
                  fontSize: 10,
                  fontWeight: s.isTop5 ? 700 : 500,
                  cursor: "pointer",
                  opacity: off ? 0.35 : 1,
                  background: off ? "transparent" : `${s.color}18`,
                  border: `1px solid ${off ? border : `${s.color}66`}`,
                  color: off ? textMuted : text,
                }}
              >
                <span style={{ width: 7, height: 2.5, borderRadius: 2, background: s.color }} />
                <span>{s.t}</span>
                <span style={{ color: s.lastPct >= 0 ? "#4ade80" : "#f87171" }}>
                  {fmtSigned(s.lastPct, 1)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: "100%", height: "auto", display: "block", background: A.bg || "#0b1120", borderRadius: 8, border: `1px solid ${border}` }}
      >
        {ticks.map((tv) => {
          const y = sy(tv);
          return (
            <g key={tv.toFixed(1)}>
              <line
                x1={pad.l}
                x2={W - pad.r}
                y1={y}
                y2={y}
                stroke={Math.abs(tv) < 0.01 ? "rgba(148,163,184,0.45)" : "rgba(148,163,184,0.12)"}
                strokeDasharray={Math.abs(tv) < 0.01 ? "3,3" : undefined}
              />
              <text
                x={pad.l - 6}
                y={y + 3}
                textAnchor="end"
                fontSize={9}
                fontFamily={MONO}
                fill={textMuted}
              >
                {tv >= 0 ? `+${Math.round(tv)}%` : `${Math.round(tv)}%`}
              </text>
            </g>
          );
        })}

        {/* Zero line */}
        {zeroY >= pad.t && zeroY <= H - pad.b && (
          <line x1={pad.l} x2={W - pad.r} y1={zeroY} y2={zeroY} stroke="rgba(148,163,184,0.4)" strokeDasharray="3,3" />
        )}

        {/* Dimmed secondary lines first, Top 5 on top */}
        {[...visible]
          .sort((a, b) => Number(a.isTop5) - Number(b.isTop5))
          .map((s) => {
            const d = s.pts
              .map((p, i) => `${i === 0 ? "M" : "L"}${sx(i, s.pts.length).toFixed(1)},${sy(p.pct).toFixed(1)}`)
              .join(" ");
            const last = s.pts[s.pts.length - 1];
            const lx = sx(s.pts.length - 1, s.pts.length);
            const ly = sy(last.pct);
            return (
              <g key={s.t}>
                <path
                  d={d}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={s.isTop5 ? 2 : 1.1}
                  opacity={s.isTop5 ? 0.95 : 0.32}
                />
                {s.isTop5 && (
                  <text
                    x={lx + 4}
                    y={ly + 3}
                    fontSize={9}
                    fontFamily={MONO}
                    fontWeight={700}
                    fill={s.color}
                  >
                    {s.t}
                  </text>
                )}
              </g>
            );
          })}
      </svg>
    </div>
  );
}

export function ThemeHeatView({
  A = {},
  layers = [],
  themes = [],
  members = {},
  stockMap = {},
  watchlist = [],
  setWatchlist = null,
  chartTicker = null,
  onTicker,
  focusTarget = null,
  stickyTop = 0,
}) {
  const [search, setSearch] = useState("");
  const [granularity, setGranularity] = useState("layers"); // "layers" | "themes"
  const [sortMode, setSortMode] = useState("heat"); // "heat" | "today"
  const [filterMode, setFilterMode] = useState("all"); // "all" | "inflecting" | "broad"
  const [noHealth, setNoHealth] = useState(() => {
    try { return localStorage.getItem("tp-no-health") === "1"; } catch { return false; }
  });
  const [selectedId, setSelectedId] = useState(null);
  const [drillMode, setDrillMode] = useState("list"); // "list" | "overlay"
  const [overlayWin, setOverlayWin] = useState(60); // 60 | 120
  const [drillOhlcMap, setDrillOhlcMap] = useState(() => new Map());
  const [drillOhlcLoading, setDrillOhlcLoading] = useState(false);
  const [focusedCardId, setFocusedCardId] = useState(null);
  const [pendingScroll, setPendingScroll] = useState(null);
  const cardRefs = useRef(new Map());
  const toolbarRef = useRef(null);

  const profiles = useRvolProfiles();
  const wlSet = useMemo(() => new Set(Array.isArray(watchlist) ? watchlist : []), [watchlist]);

  // Live quote overlay for top leading/emerging layer constituents (capped at 120 tickers for light polling)
  const quoteTickers = useMemo(() => {
    const out = [];
    const seen = new Set();
    const sorted = [...(layers || [])].sort((a, b) => (b.now ?? -1) - (a.now ?? -1));
    for (const l of sorted) {
      const key = l.key || (l.themeId && l.name ? `${l.themeId}|${l.name}` : null);
      const mem = (key && members?.[key]) || (l.holds || []).map((h) => h?.t ?? h).filter(Boolean);
      for (const raw of mem) {
        const tk = typeof raw === "string" ? raw : raw?.t;
        if (!tk || seen.has(tk)) continue;
        seen.add(tk);
        out.push(tk);
        if (out.length >= 120) return out;
      }
    }
    return out;
  }, [layers, members]);

  const { quotes } = useScanQuotes(quoteTickers, quoteTickers.length > 0);

  const board = useMemo(
    () =>
      buildThemeHeatBoard({
        layers,
        themes,
        members,
        stockMap,
        quotes,
        profiles,
        ohlcByTicker: drillOhlcMap,
        granularity,
      }),
    [layers, themes, members, stockMap, quotes, profiles, drillOhlcMap, granularity]
  );

  const selectedCard = useMemo(
    () => (selectedId ? board.cards.find((c) => c.id === selectedId) || null : null),
    [selectedId, board.cards]
  );

  // Hydrate daily OHLC for selected drill-down theme (powers exact Factor Score + Overlay chart)
  const drillKey = selectedCard ? selectedCard.tickers.slice(0, 24).join(",") : "";
  useEffect(() => {
    if (!drillKey) return undefined;
    const list = drillKey.split(",").filter(Boolean);
    if (!list.length) return undefined;
    let alive = true;
    const seed = new Map();
    const missing = [];
    for (const tk of list) {
      const hit = ohlcStore.getCached(tk, "1d");
      if (Array.isArray(hit) && hit.length >= 10) seed.set(tk, hit);
      else missing.push(tk);
    }
    if (seed.size) {
      setDrillOhlcMap((prev) => {
        const next = new Map(prev);
        for (const [k, v] of seed.entries()) next.set(k, v);
        return next;
      });
    }
    if (!missing.length) {
      setDrillOhlcLoading(false);
      return () => { alive = false; };
    }
    const ctrl = new AbortController();
    setDrillOhlcLoading(true);
    ohlcStore
      .fetchBatch(missing, "1d", {
        chunkSize: 24,
        concurrency: 2,
        signal: ctrl.signal,
        onChunk: (patch) => {
          if (!alive || !patch) return;
          setDrillOhlcMap((prev) => {
            const next = new Map(prev);
            for (const [k, v] of Object.entries(patch)) {
              if (Array.isArray(v) && v.length >= 10) next.set(k, v);
            }
            return next;
          });
        },
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setDrillOhlcLoading(false);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [drillKey]);

  const toggleWatch = (t) => {
    if (!setWatchlist || !t) return;
    setWatchlist((prev) => {
      const list = Array.isArray(prev) ? prev : [];
      return list.includes(t) ? list.filter((x) => x !== t) : [...list, t];
    });
  };

  const normQ = search.trim().toLowerCase();
  const visibleCards = useMemo(() => {
    const filtered = board.cards.filter((c) => {
      if (noHealth && c.isHealth) return false;
      if (filterMode === "inflecting" && !c.isInflecting) return false;
      if (filterMode === "broad" && (c.isSingleton || c.pctAdv5d < 60)) return false;
      if (normQ) {
        const hay = `${c.name} ${c.theme} ${c.layer || ""} ${c.tickers.join(" ")}`.toLowerCase();
        if (!hay.includes(normQ)) return false;
      }
      return true;
    });
    if (sortMode === "today") {
      return [...filtered].sort(
        (a, b) =>
          Number(a.isSingleton) - Number(b.isSingleton) ||
          (b.todayScore ?? -999) - (a.todayScore ?? -999) ||
          (b.avg1d ?? -999) - (a.avg1d ?? -999) ||
          (b.medZvr ?? 0) - (a.medZvr ?? 0) ||
          b.score - a.score
      );
    }
    return filtered;
  }, [board.cards, noHealth, filterMode, normQ, sortMode]);

  // Split View sync: clicking a ticker in Intraday Movers scrolls the Theme Heat
  // column straight to that ticker's primary sub-layer/theme card and highlights it.
  const focusNonce = focusTarget?.nonce ?? null;
  const focusTicker = focusTarget?.ticker ?? null;
  const focusLayerName = focusTarget?.layerName ?? null;
  const focusThemeId = focusTarget?.themeId ?? null;
  const focusThemeName = focusTarget?.themeName ?? null;

  useEffect(() => {
    if (!focusNonce || !focusTicker || !board.cards.length) return;
    let match = null;
    if (granularity === "layers" && focusLayerName) {
      match =
        board.cards.find(
          (c) =>
            c.layer === focusLayerName &&
            ((focusThemeId && c.themeId === focusThemeId) ||
              (focusThemeName && c.theme === focusThemeName))
        ) || board.cards.find((c) => c.layer === focusLayerName);
    } else if (granularity === "themes" && (focusThemeId || focusThemeName)) {
      match = board.cards.find(
        (c) =>
          (focusThemeId && c.themeId === focusThemeId) ||
          (focusThemeName && c.theme === focusThemeName)
      );
    }
    if (!match) {
      match = board.cards.find((c) => c.tickers.includes(focusTicker)) || null;
    }
    if (!match) return;

    // Return to card grid if a different theme drill-down is open
    if (selectedId && selectedId !== match.id) setSelectedId(null);
    // Relax only filters that would hide the target card
    if (noHealth && match.isHealth) setNoHealth(false);
    if (filterMode === "inflecting" && !match.isInflecting) setFilterMode("all");
    if (filterMode === "broad" && (match.isSingleton || match.pctAdv5d < 60)) setFilterMode("all");
    if (normQ) {
      const hay = `${match.name} ${match.theme} ${match.layer || ""} ${match.tickers.join(" ")}`.toLowerCase();
      if (!hay.includes(normQ)) setSearch("");
    }

    setFocusedCardId(match.id);
    setPendingScroll({ id: match.id, nonce: focusNonce });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNonce, focusTicker, focusLayerName, focusThemeId, focusThemeName, granularity]);

  useEffect(() => {
    if (!pendingScroll?.id || selectedId) return undefined;
    const raf = window.requestAnimationFrame(() => {
      const el = cardRefs.current.get(pendingScroll.id);
      if (el) {
        const clearance = toolbarRef.current?.offsetHeight || 0;
        scrollCardIntoNearestContainer(el, clearance);
        setPendingScroll(null);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [pendingScroll, selectedId, visibleCards]);

  const bgCard = A.bgCard || "#0f172a";
  const bgRow = A.bgRow || "rgba(15,23,42,0.75)";
  const bgHover = A.bgHover || "rgba(148,163,184,0.08)";
  const border = A.border || "rgba(148,163,184,0.2)";
  const text = A.text || "#f8fafc";
  const textDim = A.textDim || "#cbd5e1";
  const textMuted = A.textMuted || "#94a3b8";
  const green = A.green || "#4ade80";
  const red = A.red || "#f87171";
  const cyan = A.cyan || "#38bdf8";
  const gold = "#fbbf24";

  const pillBtn = (active, accent) => ({
    background: active ? `${accent}20` : "transparent",
    border: `1px solid ${active ? `${accent}88` : border}`,
    color: active ? accent : textDim,
    borderRadius: 6,
    padding: "3px 9px",
    fontSize: 10.5,
    fontFamily: MONO,
    fontWeight: active ? 700 : 600,
    cursor: "pointer",
    whiteSpace: "nowrap",
  });

  // ── Drill-Down View for a Single Selected Theme ──────────────────────────
  if (selectedCard) {
    const c = selectedCard;
    return (
      <div
        style={{
          background: bgCard,
          border: `1px solid ${border}`,
          borderRadius: 10,
          padding: "12px 14px",
        }}
      >
        {/* Drill-Down Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            paddingBottom: 10,
            marginBottom: 10,
            borderBottom: `1px solid ${border}`,
          }}
        >
          <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              style={{
                background: bgHover,
                border: `1px solid ${border}`,
                color: text,
                borderRadius: 6,
                padding: "3px 9px",
                fontSize: 11,
                fontFamily: MONO,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              ← All themes
            </button>
            <span style={{ fontSize: 14, fontWeight: 800, color: text }}>
              #{c.rank} {c.name}
            </span>
            <span style={{ fontFamily: MONO, fontSize: 11.5, color: cyan, fontWeight: 800 }}>
              {c.score.toFixed(1)}<span style={{ color: textMuted, fontWeight: 500 }}>/100</span>
            </span>
            <span style={{ fontFamily: MONO, fontSize: 10.5, color: textMuted }}>
              · {c.stockCount} stock{c.stockCount === 1 ? "" : "s"} · Adv 5D {c.adv5d}/{c.stockCount}
            </span>
            {c.roc2 != null && (c.isInflecting || c.isRollover) && (
              <span
                title={c.roc2Tip || undefined}
                style={{
                  fontFamily: MONO,
                  fontSize: 10,
                  fontWeight: 800,
                  padding: "1px 6px",
                  borderRadius: 4,
                  color: c.isRollover ? red : green,
                  background: c.isRollover ? "rgba(248,113,113,0.16)" : "rgba(74,222,128,0.16)",
                  border: `1px solid ${c.isRollover ? "rgba(248,113,113,0.5)" : "rgba(74,222,128,0.5)"}`,
                }}
              >
                {c.isRollover ? `⚠ ROC² ${Math.round(c.roc2)}↘` : `ROC² +${Math.round(c.roc2)}↗`}
              </span>
            )}
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <div
              style={{
                display: "inline-flex",
                background: A.bg || "#0b1120",
                border: `1px solid ${border}`,
                borderRadius: 6,
                padding: 2,
                gap: 2,
              }}
            >
              <button type="button" onClick={() => setDrillMode("list")} style={pillBtn(drillMode === "list", cyan)}>
                List
              </button>
              <button type="button" onClick={() => setDrillMode("overlay")} style={pillBtn(drillMode === "overlay", "#a78bfa")}>
                Overlay
              </button>
            </div>
            {drillMode === "overlay" && (
              <div style={{ display: "inline-flex", gap: 3 }}>
                {[60, 120].map((w) => (
                  <button key={w} type="button" onClick={() => setOverlayWin(w)} style={pillBtn(overlayWin === w, gold)}>
                    {w}D
                  </button>
                ))}
              </div>
            )}
            <CopyTickersBtn A={A} tickers={c.tickers} label="Copy TV" />
          </div>
        </div>

        {/* 3-Pillar Heat Summary Bar */}
        <div style={{ marginBottom: 12 }}>
          <div
            style={{
              display: "flex",
              height: 7,
              width: "100%",
              borderRadius: 4,
              overflow: "hidden",
              background: "rgba(148,163,184,0.14)",
              marginBottom: 5,
            }}
          >
            <div style={{ width: `${c.turnoverPts}%`, background: THEME_HEAT_COLORS.turnover }} />
            <div style={{ width: `${c.breadthPts}%`, background: THEME_HEAT_COLORS.breadth }} />
            <div style={{ width: `${c.momentumPts}%`, background: THEME_HEAT_COLORS.momentum }} />
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 14px", fontFamily: MONO, fontSize: 10.5, color: textDim }}>
            <span><strong style={{ color: THEME_HEAT_COLORS.turnover }}>Turnover</strong> {c.turnoverPts.toFixed(1)}/45</span>
            <span><strong style={{ color: THEME_HEAT_COLORS.breadth }}>Breadth</strong> {c.breadthPts.toFixed(1)}/25</span>
            <span><strong style={{ color: THEME_HEAT_COLORS.momentum }}>Momentum</strong> {c.momentumPts.toFixed(1)}/30</span>
            <span>1D <strong style={{ color: (c.avg1d ?? 0) >= 0 ? green : red }}>{fmtSigned(c.avg1d, 2)}</strong></span>
            <span>5D <strong style={{ color: (c.avg5d ?? 0) >= 0 ? green : red }}>{fmtSigned(c.avg5d, 2)}</strong></span>
            <span>20D <strong style={{ color: (c.avg20d ?? 0) >= 0 ? green : red }}>{fmtSigned(c.avg20d, 2)}</strong></span>
            <span>Green 1D: <strong style={{ color: text }}>{c.green1d}/{c.stockCount}</strong></span>
            <span>Adv 5D: <strong style={{ color: text }}>{c.adv5d}/{c.stockCount}</strong></span>
          </div>
        </div>

        {drillMode === "overlay" ? (
          <ThemeOverlayChart
            stocks={c.stocks}
            ohlcMap={drillOhlcMap}
            loading={drillOhlcLoading}
            winDays={overlayWin}
            A={A}
          />
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={th(A, "right")}>#</th>
                  <th style={th(A, "left")}>Ticker</th>
                  <th style={th(A, "left")}>Score</th>
                  <th style={th(A, "right")}>Close</th>
                  <th style={th(A, "right")}>1D</th>
                  <th style={th(A, "right")}>5D</th>
                  <th style={th(A, "right")}>20D</th>
                  <th style={th(A, "right")}>ZVR · CR</th>
                  <th style={th(A, "right")}>Stop · Ext</th>
                  <th style={th(A, "left")}>EMA</th>
                </tr>
              </thead>
              <tbody>
                {c.stocks.map((s, idx) => {
                  const selected = chartTicker === s.t;
                  const watched = wlSet.has(s.t);
                  const se = s.stopExt;
                  const stopCol = se?.stopStatus === "tight" ? green : se?.stopStatus === "ok" ? cyan : se?.stopStatus === "wide" ? red : textMuted;
                  const extCol = se?.extStatus === "buyzone" ? green : se?.extStatus === "ok" ? gold : se?.extStatus === "extended" ? red : textMuted;
                  return (
                    <tr
                      key={s.t}
                      data-nav={s.t}
                      className={selected ? "tp-click-row tp-row-active" : "tp-click-row"}
                      onClick={() => onTicker?.(s.t)}
                      style={{
                        cursor: "pointer",
                        background: selected ? bgHover : "transparent",
                        boxShadow: selected ? `inset 2px 0 0 ${green}` : "none",
                      }}
                    >
                      <td style={td(A, "right", { fontFamily: MONO, fontSize: 10.5, color: textMuted })}>{idx + 1}</td>
                      <td style={td(A, "left")}>
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                          {setWatchlist && (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); toggleWatch(s.t); }}
                              title={watched ? "Remove from Watchlist" : "Add to Watchlist"}
                              style={{
                                background: "none",
                                border: "none",
                                padding: 0,
                                cursor: "pointer",
                                fontSize: 11.5,
                                color: watched ? gold : textMuted,
                                opacity: watched ? 1 : 0.45,
                              }}
                            >
                              {watched ? "★" : "☆"}
                            </button>
                          )}
                          <div>
                            <div style={{ fontFamily: MONO, fontWeight: 800, fontSize: 12, color: selected ? green : text }}>
                              {s.t}
                            </div>
                            {s.company && (
                              <div style={{ fontSize: 9.5, color: textMuted, maxWidth: 145, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {s.company}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td style={td(A, "left")}>
                        <FactorScoreBar
                          factorScore={s.factorScore}
                          pct={computeFactorScorePercentile(s.factorScore?.finalScore, stockMap).pct}
                          A={A}
                          compact
                        />
                      </td>
                      <td style={td(A, "right", { fontFamily: MONO, fontSize: 11, color: text })}>{fmtPx(s.px)}</td>
                      <td style={td(A, "right", { fontFamily: MONO, fontSize: 11, fontWeight: 700, color: (s.ret1d ?? 0) >= 0 ? green : red })}>
                        {fmtSigned(s.ret1d, 1)}
                      </td>
                      <td style={td(A, "right", { fontFamily: MONO, fontSize: 11, fontWeight: 600, color: (s.ret5d ?? 0) >= 0 ? green : red })}>
                        {fmtSigned(s.ret5d, 1)}
                      </td>
                      <td style={td(A, "right", { fontFamily: MONO, fontSize: 11, fontWeight: 600, color: (s.ret20d ?? 0) >= 0 ? green : red })}>
                        {fmtSigned(s.ret20d, 1)}
                      </td>
                      <td style={td(A, "right", { fontFamily: MONO, fontSize: 10.5, whiteSpace: "nowrap", color: (s.zvr ?? 0) >= 1.3 && (s.cr ?? 0) >= 75 ? green : textDim })}>
                        {s.zvr != null ? `${s.zvr.toFixed(1)}×` : "—"} · {s.cr != null ? `${Math.round(s.cr)}%` : "—"}
                      </td>
                      <td style={td(A, "right", { fontFamily: MONO, fontSize: 10, whiteSpace: "nowrap", lineHeight: "13px" })}>
                        <div style={{ color: stopCol, fontWeight: 700 }}>{se?.lodStopPct != null ? `-${se.lodStopPct.toFixed(1)}%` : "—"}</div>
                        <div style={{ color: extCol }}>{se?.ext20Adr != null ? `${se.ext20Adr >= 0 ? "+" : ""}${se.ext20Adr.toFixed(1)}×` : "—"}</div>
                      </td>
                      <td style={td(A, "left")}>
                        <EmaStackPill emaStack={s.emaStack} A={A} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  // ── Main 3-Column Theme Heat Card Grid ───────────────────────────────────
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* Sticky Top Toolbar (stays frozen when scrolling or auto-scrolling to a theme) */}
      <div
        ref={toolbarRef}
        style={{
          position: "sticky",
          top: stickyTop,
          zIndex: 6,
          background: A.bg || "#0b1120",
          padding: "4px 0 8px",
          marginBottom: -2,
          borderBottom: `1px solid ${border}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search theme, layer, or ticker…"
            style={{
              width: 215,
              padding: "5px 10px",
              borderRadius: 7,
              border: `1px solid ${search ? cyan : border}`,
              background: bgCard,
              color: text,
              fontSize: 11.5,
              fontFamily: MONO,
              outline: "none",
            }}
          />
          <div
            role="group"
            aria-label="Sort Theme Heat"
            style={{
              display: "inline-flex",
              background: bgCard,
              border: `1px solid ${border}`,
              borderRadius: 6,
              padding: 1.5,
              gap: 1.5,
            }}
          >
            <button type="button" onClick={() => setSortMode("heat")} style={pillBtn(sortMode === "heat", cyan)}>
              Heat Score
            </button>
            <button
              type="button"
              onClick={() => setSortMode("today")}
              title="Sort by live intraday flow (1D% × ZVR × % Green Today + vol-confirmed movers)"
              style={pillBtn(sortMode === "today", "#fb923c")}
            >
              ⚡ Moving Today
            </button>
          </div>
          <button type="button" onClick={() => setFilterMode("all")} style={pillBtn(filterMode === "all", cyan)}>
            All ({board.counts.multiStock})
          </button>
          <button type="button" onClick={() => setFilterMode("inflecting")} style={pillBtn(filterMode === "inflecting", green)}>
            🔥 Inflecting ({board.counts.inflecting})
          </button>
          <button type="button" onClick={() => setFilterMode("broad")} style={pillBtn(filterMode === "broad", "#a78bfa")}>
            Broad 5D ≥60% ({board.counts.broad})
          </button>
          <button
            type="button"
            onClick={() => setNoHealth((v) => !v)}
            style={pillBtn(noHealth, "#f472b6")}
          >
            No Health
          </button>
          <div
            style={{
              display: "inline-flex",
              background: bgCard,
              border: `1px solid ${border}`,
              borderRadius: 6,
              padding: 1.5,
              gap: 1.5,
            }}
          >
            <button type="button" onClick={() => setGranularity("layers")} style={pillBtn(granularity === "layers", gold)}>
              Layers
            </button>
            <button type="button" onClick={() => setGranularity("themes")} style={pillBtn(granularity === "themes", gold)}>
              Themes
            </button>
          </div>
        </div>

        <span style={{ fontFamily: MONO, fontSize: 10.5, color: textMuted }}>
          {visibleCards.length} {granularity === "themes" ? "themes" : "layers"} · {board.counts.inflecting} inflecting
        </span>
      </div>

      {/* Emerging / Inflecting Themes Banner (Live Druckenmiller ROC²) */}
      {!normQ && filterMode === "all" && board.emerging.length > 0 && (
        <div
          style={{
            background: bgCard,
            border: `1px solid ${border}`,
            borderRadius: 9,
            padding: "9px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          <div style={{ fontFamily: MONO, fontSize: 9.5, fontWeight: 800, letterSpacing: 0.7, color: textMuted, textTransform: "uppercase" }}>
            Inflecting / Emerging Themes (Live ROC² Acceleration)
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px", alignItems: "center" }}>
            {board.emerging.map((e) => (
              <div
                key={e.id}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 6,
                  padding: "3px 8px",
                  borderRadius: 6,
                  background: "rgba(74,222,128,0.08)",
                  border: "1px solid rgba(74,222,128,0.32)",
                }}
              >
                <button
                  type="button"
                  onClick={() => setSelectedId(e.id)}
                  style={{
                    background: "none",
                    border: "none",
                    padding: 0,
                    cursor: "pointer",
                    color: text,
                    fontSize: 11.5,
                    fontWeight: 700,
                  }}
                >
                  #{e.rank} {e.name}
                </button>
                <span style={{ fontFamily: MONO, fontSize: 10, fontWeight: 800, color: green }}>
                  {e.roc2 != null ? `ROC² +${Math.round(e.roc2)}↗` : "EMERG"} · 5D {e.adv5d}/{e.stockCount}
                </span>
                {e.tickers.slice(0, 4).map((tk) => (
                  <button
                    key={tk}
                    type="button"
                    onClick={() => onTicker?.(tk)}
                    style={{
                      background: bgRow,
                      border: `1px solid ${chartTicker === tk ? green : border}`,
                      color: chartTicker === tk ? green : textDim,
                      borderRadius: 4,
                      padding: "1px 5px",
                      fontSize: 10,
                      fontFamily: MONO,
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    {tk}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 3-Column Theme Heat Card Grid */}
      {visibleCards.length === 0 ? (
        <div
          style={{
            padding: "28px 16px",
            textAlign: "center",
            color: textMuted,
            fontSize: 12,
            borderRadius: 9,
            border: `1px dashed ${border}`,
          }}
        >
          No themes match your current search/filter.
        </div>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(295px, 1fr))",
            gap: 10,
          }}
        >
          {visibleCards.map((c, idx) => {
            const displayRank = sortMode === "today" ? idx + 1 : c.rank;
            const advCol = c.pctAdv5d >= 70 ? green : c.pctAdv5d >= 45 ? textDim : red;
            const todayCol = c.pctGreen1d >= 70 ? green : c.pctGreen1d >= 45 ? textDim : red;
            const orderedStocks = sortMode === "today"
              ? [...c.stocks].sort(
                  (a, b) =>
                    ((b.ret1d ?? -99) * Math.min(b.zvr ?? 1, 3)) - ((a.ret1d ?? -99) * Math.min(a.zvr ?? 1, 3)) ||
                    (b.ret1d ?? -99) - (a.ret1d ?? -99)
                )
              : c.stocks;
            const visibleChips = (() => {
              const top12 = orderedStocks.slice(0, 12);
              if (chartTicker && !top12.some((s) => s.t === chartTicker)) {
                const hit = orderedStocks.find((s) => s.t === chartTicker);
                if (hit) return [hit, ...top12.slice(0, 11)];
              }
              return top12;
            })();
            const isFocusedCard =
              focusedCardId === c.id && (!chartTicker || c.tickers.includes(chartTicker));
            return (
              <div
                key={c.id}
                ref={(el) => {
                  if (el) cardRefs.current.set(c.id, el);
                  else cardRefs.current.delete(c.id);
                }}
                onClick={() => setSelectedId(c.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedId(c.id);
                  }
                }}
                style={{
                  background: isFocusedCard ? "rgba(74,222,128,0.06)" : bgCard,
                  border: `1px solid ${
                    isFocusedCard
                      ? green
                      : c.isRollover
                        ? "rgba(248,113,113,0.38)"
                        : c.isInflecting
                          ? "rgba(74,222,128,0.38)"
                          : border
                  }`,
                  boxShadow: isFocusedCard ? `0 0 0 1px ${green}55, 0 0 18px rgba(74,222,128,0.16)` : "none",
                  borderRadius: 10,
                  padding: "11px 13px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 7,
                  cursor: "pointer",
                  opacity: c.isSingleton ? 0.72 : 1,
                  transition: "border-color 140ms ease, background-color 140ms ease, box-shadow 180ms ease",
                }}
              >
                {/* Header: #Rank Name (left) + Score /100 (right) */}
                <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: text, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    <span style={{ fontFamily: MONO, color: displayRank <= 5 ? (sortMode === "today" ? "#fb923c" : cyan) : textMuted, marginRight: 5 }}>
                      #{displayRank}
                    </span>
                    {c.name}
                  </div>
                  <div style={{ display: "inline-flex", alignItems: "baseline", gap: 3, flexShrink: 0, fontFamily: MONO }}>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: c.score >= 70 ? text : textDim }}>
                      {c.score.toFixed(1)}
                    </span>
                    <span style={{ fontSize: 9.5, color: textMuted }}>/100</span>
                  </div>
                </div>

                {/* 3-Segment Stacked Color Progress Bar (Turnover /45 · Breadth /25 · Momentum /30) */}
                <div
                  title={`Turnover ${c.turnoverPts.toFixed(1)}/45 · Breadth ${c.breadthPts.toFixed(1)}/25 · Momentum ${c.momentumPts.toFixed(1)}/30`}
                  style={{
                    display: "flex",
                    width: "100%",
                    height: 6,
                    borderRadius: 4,
                    overflow: "hidden",
                    background: "rgba(148,163,184,0.14)",
                  }}
                >
                  <div style={{ width: `${c.turnoverPts}%`, height: "100%", background: THEME_HEAT_COLORS.turnover }} />
                  <div style={{ width: `${c.breadthPts}%`, height: "100%", background: THEME_HEAT_COLORS.breadth }} />
                  <div style={{ width: `${c.momentumPts}%`, height: "100%", background: THEME_HEAT_COLORS.momentum }} />
                </div>

                {/* Metric Row 1: Subscores */}
                <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 10px", fontFamily: MONO, fontSize: 10, color: textMuted }}>
                  <span>Turnover <strong style={{ color: textDim }}>{c.turnoverPts.toFixed(1)}/45</strong></span>
                  <span>Breadth <strong style={{ color: textDim }}>{c.breadthPts.toFixed(1)}/25</strong></span>
                  <span>Momentum <strong style={{ color: textDim }}>{c.momentumPts.toFixed(1)}/30</strong></span>
                </div>

                {/* Metric Row 2: Stock count + 1D / 5D / 20D */}
                <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 9px", fontFamily: MONO, fontSize: 10.5, color: textMuted }}>
                  <span>{c.stockCount} stock{c.stockCount === 1 ? "" : "s"}</span>
                  <span>1D <strong style={{ color: (c.avg1d ?? 0) >= 0 ? green : red }}>{fmtSigned(c.avg1d, 1)}</strong></span>
                  <span>5D <strong style={{ color: (c.avg5d ?? 0) >= 0 ? green : red }}>{fmtSigned(c.avg5d, 1)}</strong></span>
                  <span>20D <strong style={{ color: (c.avg20d ?? 0) >= 0 ? green : red }}>{fmtSigned(c.avg20d, 1)}</strong></span>
                </div>

                {/* Metric Row 3: Today 1D + Advancing 5D + Live ZVR + ROC² tag */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6, fontFamily: MONO, fontSize: 10, color: textMuted }}>
                  <span style={{ display: "inline-flex", flexWrap: "wrap", gap: "2px 8px" }}>
                    <span>Today: <strong style={{ color: todayCol }}>{c.green1d}/{c.stockCount}</strong></span>
                    <span>5D: <strong style={{ color: advCol }}>{c.adv5d}/{c.stockCount}</strong></span>
                    {c.medZvr != null && (
                      <span>
                        ZVR <strong style={{ color: c.medZvr >= 1.3 ? green : textDim }}>{c.medZvr.toFixed(1)}×</strong>
                      </span>
                    )}
                  </span>
                  {c.isSingleton ? (
                    <span style={{ fontSize: 9, padding: "1px 5px", borderRadius: 4, border: `1px solid ${border}`, color: textMuted }}>
                      Single-stock — ref only
                    </span>
                  ) : c.isRollover ? (
                    <span
                      title={c.roc2Tip || undefined}
                      style={{ fontSize: 9.5, fontWeight: 800, padding: "0.5px 5px", borderRadius: 4, color: red, background: "rgba(248,113,113,0.15)", border: "1px solid rgba(248,113,113,0.45)" }}
                    >
                      ⚠ ROC² {Math.round(c.roc2)}↘
                    </span>
                  ) : c.isInflecting ? (
                    <span
                      title={c.roc2Tip || undefined}
                      style={{ fontSize: 9.5, fontWeight: 800, padding: "0.5px 5px", borderRadius: 4, color: green, background: "rgba(74,222,128,0.15)", border: "1px solid rgba(74,222,128,0.45)" }}
                    >
                      {c.roc2 != null ? `ROC² +${Math.round(c.roc2)}↗` : "EMERG ↗"}
                    </span>
                  ) : null}
                </div>

                {/* Constituent Ticker Chips (with inline 1D% on movers) */}
                <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 2 }}>
                  {visibleChips.map((s) => {
                    const isActive = chartTicker === s.t;
                    const isWatched = wlSet.has(s.t);
                    const chg1d = s.ret1d;
                    const hotLive = chg1d != null && chg1d > 0 && (s.zvr ?? 0) >= 1.3;
                    const showMovePct =
                      chg1d != null &&
                      (Math.abs(chg1d) >= 2.0 || (chg1d >= 1.5 && (s.zvr ?? 0) >= 1.3));
                    const pctCol = chg1d != null && chg1d >= 0 ? green : red;
                    return (
                      <button
                        key={s.t}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onTicker?.(s.t);
                        }}
                        title={`${s.t}${s.company ? ` — ${s.company}` : ""} · Score ${s.factorScore?.finalScore?.toFixed(1) ?? "—"} · 1D ${fmtSigned(chg1d, 1)} · 5D ${fmtSigned(s.ret5d, 1)} · ZVR ${s.zvr != null ? `${s.zvr.toFixed(1)}×` : "—"}`}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                          padding: "2px 6px",
                          borderRadius: 5,
                          fontFamily: MONO,
                          fontSize: 10.5,
                          fontWeight: 700,
                          cursor: "pointer",
                          background: isActive
                            ? `${green}24`
                            : hotLive
                              ? "rgba(74,222,128,0.11)"
                              : showMovePct && chg1d < -2
                                ? "rgba(248,113,113,0.09)"
                                : bgRow,
                          border: `1px solid ${isActive ? green : hotLive ? "rgba(74,222,128,0.45)" : showMovePct && chg1d < -2 ? "rgba(248,113,113,0.35)" : border}`,
                          color: isActive ? green : text,
                        }}
                      >
                        {isWatched ? <span style={{ color: gold }}>★</span> : null}
                        <span>{s.t}</span>
                        {showMovePct && (
                          <span style={{ fontSize: 9.5, fontWeight: 700, color: pctCol }}>
                            {chg1d >= 0 ? `+${chg1d.toFixed(1)}%` : `${chg1d.toFixed(1)}%`}
                          </span>
                        )}
                      </button>
                    );
                  })}
                  {c.stocks.length > 12 && (
                    <span style={{ fontFamily: MONO, fontSize: 10, color: textMuted, alignSelf: "center", paddingLeft: 2 }}>
                      +{c.stocks.length - 12}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default ThemeHeatView;
