// ──────────────────────────────────────────────────────────────────────────
// ThemePulse — Confluence & Market Rotation Atlas (?view=atlas)
// Live, auto-updating visual map of market breadth waves, Druckenmiller ROC²
// 4-quadrant rotation, day-by-day layer RS heatmap, and daily 5-point setups.
// ──────────────────────────────────────────────────────────────────────────
import { useEffect, useMemo, useRef, useState } from "react";
import { FONT_MONO, FONT_SANS } from "../styles.js";
import {
  buildBreadthWaveSeries,
  buildQqqBreadthWaveSeries,
  diagnoseMarketPosture,
  buildRoc2QuadrantData,
  buildThemeTrajectoryFlow,
  buildDayByDayLayerHeatmap,
  buildLiveAtlasConfluence,
  selectDailyBriefIndexEntries,
  normalizeHistoricalDaySetups,
} from "./atlasMath.js";

const fmtPct = (v, d = 1) =>
  typeof v === "number" && Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(d)}%` : "—";

function cellHeatBg(rank, isLight) {
  if (rank == null) return "transparent";
  if (rank >= 90) return isLight ? "rgba(5,150,105,0.22)" : "rgba(52,211,153,0.26)";
  if (rank >= 75) return isLight ? "rgba(16,185,129,0.13)" : "rgba(52,211,153,0.14)";
  if (rank >= 55) return isLight ? "rgba(14,165,233,0.10)" : "rgba(56,189,248,0.10)";
  if (rank >= 35) return isLight ? "rgba(245,158,11,0.10)" : "rgba(251,191,36,0.09)";
  return isLight ? "rgba(220,38,38,0.14)" : "rgba(248,113,113,0.16)";
}

export default function ConfluenceAtlasPanel({
  A,
  themes = [],
  layers = [],
  stockMap = {},
  tickerLayer = {},
  tiers = {},
  members = {},
  breadth = null,
  hist = null,
  indexQuotes = null,
  onTicker,
  chartTicker,
  onLayer,
}) {
  const isLight = A.bg === "#f8f9fc";
  const [breadthDays, setBreadthDays] = useState(15);
  const [hoverBreadthIdx, setHoverBreadthIdx] = useState(-1);
  const [hoverQqqIdx, setHoverQqqIdx] = useState(-1);
  const [qqqBreadthRaw, setQqqBreadthRaw] = useState(null);
  const [qFilter, setQFilter] = useState("all");
  const [moneyFlowView, setMoneyFlowView] = useState("board");
  const [excludeHealth, setExcludeHealth] = useState(true);
  const [hoverRocKey, setHoverRocKey] = useState(null);
  const [selectedRocKey, setSelectedRocKey] = useState(null);
  const [heatMode, setHeatMode] = useState("risers");
  const [selectedDay, setSelectedDay] = useState("LIVE");
  const [copiedQc, setCopiedQc] = useState(false);

  // Lazy-loaded daily brief & zanger history for day-by-day confluence archive
  const [dayEntries, setDayEntries] = useState([]);
  const [dayCache, setDayCache] = useState({});
  const [dayLoading, setDayLoading] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([
      fetch("/data/briefs/brief-index.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("/data/briefs/zanger-index.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("/data/qqq_breadth_history.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([bIdx, zIdx, qHist]) => {
      if (!alive) return;
      setDayEntries(selectDailyBriefIndexEntries(bIdx, zIdx, 6));
      if (qHist) setQqqBreadthRaw(qHist);
    });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (selectedDay === "LIVE" || dayCache[selectedDay]) return;
    const entry = dayEntries.find((d) => d.date === selectedDay);
    if (!entry) return;
    let alive = true;
    setDayLoading(true);
    Promise.all([
      entry.zangerFile ? fetch(`/data/briefs/${entry.zangerFile}`, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null) : Promise.resolve(null),
      entry.briefFile ? fetch(`/data/briefs/${entry.briefFile}`, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null) : Promise.resolve(null),
    ]).then(([zSnap, bSnap]) => {
      if (!alive) return;
      setDayCache((prev) => ({ ...prev, [selectedDay]: { zSnap, bSnap } }));
      setDayLoading(false);
    });
    return () => { alive = false; };
  }, [selectedDay, dayEntries, dayCache]);

  const spyChg = useMemo(() => {
    const iq = indexQuotes?.SPY?.change ?? stockMap?.SPY?.change ?? null;
    return typeof iq === "number" && Number.isFinite(iq) ? iq : null;
  }, [indexQuotes, stockMap]);

  const breadthSeries = useMemo(() => buildBreadthWaveSeries(breadth, breadthDays), [breadth, breadthDays]);
  const qqqSeries = useMemo(() => buildQqqBreadthWaveSeries(qqqBreadthRaw, breadthDays), [qqqBreadthRaw, breadthDays]);

  const liveConfluence = useMemo(
    () => buildLiveAtlasConfluence({ stockMap, layers, themes, tickerLayer, tiers, members, spyChg }),
    [stockMap, layers, themes, tickerLayer, tiers, members, spyChg]
  );

  const damagedCount = liveConfluence.damagedLeaders.length;
  const posture = useMemo(() => diagnoseMarketPosture(breadthSeries, damagedCount), [breadthSeries, damagedCount]);

  const rocData = useMemo(() => buildRoc2QuadrantData(layers, { excludeHealth }), [layers, excludeHealth]);
  const rocFiltered = useMemo(
    () => rocData.filter((l) => qFilter === "all" || l.quad === qFilter),
    [rocData, qFilter]
  );

  const topInflect = useMemo(() => rocData.filter((l) => l.roc2 >= 20).slice(0, 5), [rocData]);
  const topCrown = useMemo(
    () => [...rocData].filter((l) => l.now >= 85 && l.roc2 > -15).sort((a, b) => b.now - a.now || b.roc2 - a.roc2).slice(0, 5),
    [rocData]
  );
  const topRollover = useMemo(
    () => [...rocData].filter((l) => l.roc2 <= -15).sort((a, b) => a.roc2 - b.roc2).slice(0, 5),
    [rocData]
  );

  const breadthMetrics = useMemo(() => {
    if (!breadthSeries.length) return null;
    const cur = breadthSeries[breadthSeries.length - 1];
    const ref5 = breadthSeries[Math.max(0, breadthSeries.length - 6)];
    const delta = (k) => (cur?.[k] != null && ref5?.[k] != null ? +(cur[k] - ref5[k]).toFixed(1) : null);
    return {
      cur,
      d5p20: delta("p20"),
      d5p1020: delta("p1020"),
      d5p50: delta("p50"),
    };
  }, [breadthSeries]);

  const heatmap = useMemo(
    () => buildDayByDayLayerHeatmap(hist, layers, { days: 8, excludeHealth, mode: heatMode, limit: 12 }),
    [hist, layers, excludeHealth, heatMode]
  );

  const themeFlow = useMemo(() => buildThemeTrajectoryFlow(layers).slice(0, 12), [layers]);

  const activeDaySnapshot = useMemo(() => {
    if (selectedDay === "LIVE") return null;
    const cached = dayCache[selectedDay];
    if (!cached) return null;
    return normalizeHistoricalDaySetups({
      date: selectedDay,
      zangerSnap: cached.zSnap,
      briefSnap: cached.bSnap,
      stockMap,
    });
  }, [selectedDay, dayCache, stockMap]);

  // ── Canvas 1: Market Breadth & Regime Wave ──
  const breadthRef = useRef(null);
  useEffect(() => {
    const canvas = breadthRef.current;
    if (!canvas || !breadthSeries.length) return;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth || 440;
      const h = 175;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const ctx = canvas.getContext("2d");
      ctx.scale(dpr, dpr);

      const pad = { l: 34, r: 14, t: 18, b: 26 };
      const cw = w - pad.l - pad.r;
      const ch = h - pad.t - pad.b;
      const xAt = (i) => pad.l + (breadthSeries.length <= 1 ? cw / 2 : (i / (breadthSeries.length - 1)) * cw);
      const yAt = (v) => pad.t + ch - ((Math.max(0, Math.min(85, v)) / 85) * ch);

      // Grid lines
      ctx.strokeStyle = A.border;
      ctx.lineWidth = 1;
      [20, 40, 60, 80].forEach((val) => {
        const y = yAt(val);
        ctx.beginPath();
        ctx.setLineDash([3, 3]);
        ctx.moveTo(pad.l, y);
        ctx.lineTo(w - pad.r, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = A.textMuted;
        ctx.font = `10px ${FONT_MONO}`;
        ctx.textAlign = "right";
        ctx.fillText(`${val}%`, pad.l - 5, y + 3);
      });

      const lines = [
        { key: "p50", color: A.yellow, width: 1.8, dash: [4, 3] },
        { key: "p1020", color: A.cyan, width: 2.3, dash: [] },
        { key: "p20", color: A.green, width: 2.6, dash: [] },
      ];
      for (const ln of lines) {
        ctx.beginPath();
        ctx.strokeStyle = ln.color;
        ctx.lineWidth = ln.width;
        ctx.setLineDash(ln.dash);
        let started = false;
        breadthSeries.forEach((d, i) => {
          if (d[ln.key] == null) return;
          const x = xAt(i), y = yAt(d[ln.key]);
          if (!started) { ctx.moveTo(x, y); started = true; }
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.setLineDash([]);

        breadthSeries.forEach((d, i) => {
          if (d[ln.key] == null) return;
          ctx.beginPath();
          ctx.fillStyle = ln.color;
          ctx.arc(xAt(i), yAt(d[ln.key]), i === hoverBreadthIdx ? 4.5 : 2.3, 0, Math.PI * 2);
          ctx.fill();
        });
      }

      // X axis labels
      ctx.fillStyle = A.textMuted;
      ctx.font = `10px ${FONT_MONO}`;
      ctx.textAlign = "center";
      const step = Math.max(1, Math.floor(breadthSeries.length / 5));
      breadthSeries.forEach((d, i) => {
        if (i === 0 || i === breadthSeries.length - 1 || i % step === 0) {
          ctx.fillText(d.shortDate, xAt(i), h - 8);
        }
      });

      if (hoverBreadthIdx >= 0 && hoverBreadthIdx < breadthSeries.length) {
        const hx = xAt(hoverBreadthIdx);
        ctx.beginPath();
        ctx.strokeStyle = A.text;
        ctx.globalAlpha = 0.28;
        ctx.moveTo(hx, pad.t);
        ctx.lineTo(hx, pad.t + ch);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    };
    draw();
    window.addEventListener("resize", draw);
    return () => window.removeEventListener("resize", draw);
  }, [breadthSeries, hoverBreadthIdx, A]);

  // ── Canvas 1b: QQQ (Nasdaq-100) Internals Plot ──
  const qqqRef = useRef(null);
  useEffect(() => {
    const canvas = qqqRef.current;
    if (!canvas || !qqqSeries.length) return;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth || 440;
      const h = 145;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const ctx = canvas.getContext("2d");
      ctx.scale(dpr, dpr);

      const pad = { l: 34, r: 14, t: 14, b: 24 };
      const cw = w - pad.l - pad.r;
      const ch = h - pad.t - pad.b;
      const xAt = (i) => pad.l + (qqqSeries.length <= 1 ? cw / 2 : (i / (qqqSeries.length - 1)) * cw);
      const yAt = (v) => pad.t + ch - ((Math.max(0, Math.min(100, v)) / 100) * ch);

      ctx.strokeStyle = A.border;
      ctx.lineWidth = 1;
      [25, 50, 75].forEach((val) => {
        const y = yAt(val);
        ctx.beginPath();
        ctx.setLineDash([3, 3]);
        ctx.moveTo(pad.l, y);
        ctx.lineTo(w - pad.r, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = A.textMuted;
        ctx.font = `10px ${FONT_MONO}`;
        ctx.textAlign = "right";
        ctx.fillText(`${val}%`, pad.l - 5, y + 3);
      });

      const lines = [
        { key: "p200", color: A.cyan, width: 1.8, dash: [2, 2] },
        { key: "p50", color: A.yellow, width: 1.9, dash: [4, 3] },
        { key: "p20", color: A.green, width: 2.5, dash: [] },
      ];
      for (const ln of lines) {
        ctx.beginPath();
        ctx.strokeStyle = ln.color;
        ctx.lineWidth = ln.width;
        ctx.setLineDash(ln.dash);
        let started = false;
        qqqSeries.forEach((d, i) => {
          if (d[ln.key] == null) return;
          const x = xAt(i), y = yAt(d[ln.key]);
          if (!started) { ctx.moveTo(x, y); started = true; }
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.setLineDash([]);

        qqqSeries.forEach((d, i) => {
          if (d[ln.key] == null) return;
          ctx.beginPath();
          ctx.fillStyle = ln.color;
          ctx.arc(xAt(i), yAt(d[ln.key]), i === hoverQqqIdx ? 4.3 : 2.1, 0, Math.PI * 2);
          ctx.fill();
        });
      }

      ctx.fillStyle = A.textMuted;
      ctx.font = `10px ${FONT_MONO}`;
      ctx.textAlign = "center";
      const step = Math.max(1, Math.floor(qqqSeries.length / 5));
      qqqSeries.forEach((d, i) => {
        if (i === 0 || i === qqqSeries.length - 1 || i % step === 0) {
          ctx.fillText(d.shortDate, xAt(i), h - 7);
        }
      });

      if (hoverQqqIdx >= 0 && hoverQqqIdx < qqqSeries.length) {
        const hx = xAt(hoverQqqIdx);
        ctx.beginPath();
        ctx.strokeStyle = A.text;
        ctx.globalAlpha = 0.28;
        ctx.moveTo(hx, pad.t);
        ctx.lineTo(hx, pad.t + ch);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    };
    draw();
    window.addEventListener("resize", draw);
    return () => window.removeEventListener("resize", draw);
  }, [qqqSeries, hoverQqqIdx, A]);

  // ── Canvas 2: Druckenmiller ROC² 4-Quadrant Map (only draws when Map view is open) ──
  const rocRef = useRef(null);
  const rocNodesRef = useRef([]);
  useEffect(() => {
    if (moneyFlowView !== "map") return;
    const canvas = rocRef.current;
    if (!canvas) return;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth || 520;
      const h = 255;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const ctx = canvas.getContext("2d");
      ctx.scale(dpr, dpr);

      const pad = { l: 40, r: 16, t: 20, b: 26 };
      const cw = w - pad.l - pad.r;
      const ch = h - pad.t - pad.b;
      const xAt = (rs) => pad.l + (Math.max(5, Math.min(102, rs)) - 5) / 97 * cw;
      const yAt = (roc) => pad.t + ch - ((Math.max(-75, Math.min(80, roc)) + 75) / 155) * ch;

      const xMid = xAt(70);
      const yZero = yAt(0);

      // 4 quadrant washes
      ctx.fillStyle = isLight ? "rgba(5,150,105,0.06)" : "rgba(52,211,153,0.07)";
      ctx.fillRect(xMid, pad.t, w - pad.r - xMid, yZero - pad.t);
      ctx.fillStyle = isLight ? "rgba(8,145,178,0.06)" : "rgba(34,211,238,0.07)";
      ctx.fillRect(pad.l, pad.t, xMid - pad.l, yZero - pad.t);
      ctx.fillStyle = isLight ? "rgba(217,119,6,0.05)" : "rgba(251,191,36,0.06)";
      ctx.fillRect(xMid, yZero, w - pad.r - xMid, pad.t + ch - yZero);
      ctx.fillStyle = isLight ? "rgba(220,38,38,0.06)" : "rgba(248,113,113,0.07)";
      ctx.fillRect(pad.l, yZero, xMid - pad.l, pad.t + ch - yZero);

      // Dividers
      ctx.strokeStyle = A.borderLight;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.l, yZero); ctx.lineTo(w - pad.r, yZero);
      ctx.moveTo(xMid, pad.t); ctx.lineTo(xMid, pad.t + ch);
      ctx.stroke();

      ctx.font = `700 9.5px ${FONT_MONO}`;
      ctx.fillStyle = A.cyan; ctx.textAlign = "left";
      ctx.fillText("🚀 INFLECTING (NEW MONEY)", pad.l + 5, pad.t + 12);
      ctx.fillStyle = A.green; ctx.textAlign = "right";
      ctx.fillText("🏆 CROWN LEADERS", w - pad.r - 5, pad.t + 12);
      ctx.fillStyle = A.red; ctx.textAlign = "left";
      ctx.fillText("⚠️ ROLLOVER (AVOID)", pad.l + 5, pad.t + ch - 5);
      ctx.fillStyle = A.yellow; ctx.textAlign = "right";
      ctx.fillText("COOLING LEADERS", w - pad.r - 5, pad.t + ch - 5);

      ctx.fillStyle = A.textMuted;
      ctx.font = `9.5px ${FONT_MONO}`;
      ctx.textAlign = "center";
      [20, 40, 60, 80, 100].forEach((v) => ctx.fillText(`${v}`, xAt(v), h - 8));
      ctx.textAlign = "right";
      [-60, -30, 0, 30, 60].forEach((v) => ctx.fillText(`${v > 0 ? "+" : ""}${v}`, pad.l - 5, yAt(v) + 3));

      const colorFor = (q) => (q === "crown" ? A.green : q === "inflect" ? A.cyan : q === "rollover" ? A.red : A.yellow);
      const activeKey = hoverRocKey || selectedRocKey;

      // Velocity tails (1W -> Now)
      for (const l of rocFiltered) {
        const x1 = xAt(l.w1), x2 = xAt(l.now), y = yAt(l.roc2);
        if (Math.abs(x2 - x1) < 3) continue;
        ctx.beginPath();
        ctx.strokeStyle = colorFor(l.quad);
        ctx.globalAlpha = activeKey === l.key ? 0.9 : 0.3;
        ctx.lineWidth = activeKey === l.key ? 2.4 : 1.3;
        ctx.moveTo(x1, y);
        ctx.lineTo(x2, y);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // Nodes & top outlier labels
      const nodes = [];
      const topLabelKeys = new Set([
        ...rocFiltered.filter((l) => l.roc2 >= 30).slice(0, 6).map((l) => l.key),
        ...rocFiltered.filter((l) => l.now >= 92).slice(0, 5).map((l) => l.key),
        ...rocFiltered.filter((l) => l.roc2 <= -35).slice(0, 4).map((l) => l.key),
      ]);
      for (const l of rocFiltered) {
        const x = xAt(l.now), y = yAt(l.roc2);
        const isHot = activeKey === l.key;
        const r = isHot ? 8 : (l.roc2 >= 35 || l.now >= 95 || l.roc2 <= -40 ? 6 : 4.5);
        const col = colorFor(l.quad);
        nodes.push({ l, x, y, r });

        ctx.beginPath();
        ctx.fillStyle = col;
        ctx.globalAlpha = isHot ? 1 : 0.82;
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        if (isHot) {
          ctx.strokeStyle = A.text;
          ctx.lineWidth = 1.8;
          ctx.stroke();
        }
        if (isHot || topLabelKeys.has(l.key) || rocFiltered.length <= 14) {
          ctx.fillStyle = isHot ? A.text : A.textMuted;
          ctx.font = `${isHot ? "700" : "500"} 9.5px ${FONT_SANS}`;
          ctx.textAlign = x > w - 120 ? "right" : "left";
          ctx.fillText(l.name, x > w - 120 ? x - r - 4 : x + r + 4, y + 3);
        }
      }
      rocNodesRef.current = nodes;
    };
    draw();
    window.addEventListener("resize", draw);
    return () => window.removeEventListener("resize", draw);
  }, [moneyFlowView, rocFiltered, hoverRocKey, selectedRocKey, A, isLight]);

  const activeRocItem = useMemo(
    () => rocData.find((l) => l.key === (hoverRocKey || selectedRocKey)) || topInflect[0] || null,
    [rocData, hoverRocKey, selectedRocKey, topInflect]
  );

  const lastBreadth = breadthSeries[hoverBreadthIdx >= 0 ? hoverBreadthIdx : breadthSeries.length - 1] || null;
  const lastQqq = qqqSeries[hoverQqqIdx >= 0 ? hoverQqqIdx : qqqSeries.length - 1] || null;

  const postureColor = posture.tone === "good" ? A.green : posture.tone === "warn" ? A.yellow : posture.tone === "bad" ? A.red : A.cyan;

  const cardStyle = {
    background: A.bgCard,
    border: `1px solid ${A.border}`,
    borderRadius: 10,
    padding: "14px 16px",
    boxShadow: A.shadow,
  };

  const pillBtn = (active, accent = A.green) => ({
    background: active ? `${accent}22` : "transparent",
    border: `1px solid ${active ? accent : A.border}`,
    color: active ? accent : A.textDim,
    padding: "3px 9px",
    borderRadius: 6,
    cursor: "pointer",
    fontFamily: FONT_MONO,
    fontSize: 11,
    fontWeight: 600,
  });

  const handleCopyQc = () => {
    const str = liveConfluence.bestSetups?.quickCopy || "";
    if (!str) return;
    try {
      navigator.clipboard?.writeText(str);
      setCopiedQc(true);
      setTimeout(() => setCopiedQc(false), 1600);
    } catch { /* ignore */ }
  };

  const renderDots = (n) => (
    <span style={{ display: "inline-flex", gap: 2, marginTop: 3 }}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span
          key={i}
          style={{
            width: 6,
            height: 6,
            borderRadius: "50%",
            background: i <= n ? (n >= 5 ? A.yellow : A.green) : A.borderLight,
          }}
        />
      ))}
    </span>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, fontFamily: FONT_SANS, color: A.text }}>

      {/* ── 1. LIVE MARKET POSTURE & ROTATION VERDICT ── */}
      <div style={cardStyle}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <div>
            <div style={{ fontSize: 10.5, fontFamily: FONT_MONO, color: A.textMuted, textTransform: "uppercase", letterSpacing: 0.8 }}>
              Live Confluence &amp; Market Rotation Atlas
            </div>
            <div style={{ fontSize: 16, fontWeight: 800, marginTop: 2 }}>
              Where Capital Is Moving — Day by Day
            </div>
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{
              padding: "4px 10px", borderRadius: 6, fontSize: 11, fontFamily: FONT_MONO, fontWeight: 800,
              background: `${postureColor}20`, border: `1px solid ${postureColor}66`, color: postureColor,
            }}>
              {posture.label}
            </span>
            {lastBreadth?.p1020 != null && (
              <span style={{
                padding: "4px 9px", borderRadius: 6, fontSize: 11, fontFamily: FONT_MONO, fontWeight: 700,
                background: `${A.cyan}18`, border: `1px solid ${A.cyan}55`, color: A.cyan,
              }}>
                10/20 EMA: {lastBreadth.p1020}%
              </span>
            )}
          </div>
        </div>
        <div style={{ fontSize: 12, color: A.textDim, marginTop: 6, lineHeight: 1.45 }}>
          {posture.summary}
        </div>

        {/* 4 Summary Tiles */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", gap: 8, marginTop: 12 }}>
          <div style={{ padding: "9px 11px", borderRadius: 8, background: A.bgRow, border: `1px solid ${A.border}` }}>
            <div style={{ fontSize: 10.5, color: A.textMuted }}>Breadth Snapshot</div>
            <div style={{ fontSize: 14, fontWeight: 800, fontFamily: FONT_MONO, marginTop: 2, color: A.green }}>
              {lastBreadth?.p20 != null ? `${lastBreadth.p20}% >20d` : "—"}
            </div>
            <div style={{ fontSize: 10.5, fontFamily: FONT_MONO, color: A.textMuted, marginTop: 2 }}>
              &gt;50d: {lastBreadth?.p50 ?? "—"}% · NH/NL: {lastBreadth?.nh ?? "—"}/{lastBreadth?.nl ?? "—"}
            </div>
          </div>
          <div style={{ padding: "9px 11px", borderRadius: 8, background: A.bgRow, border: `1px solid ${A.border}` }}>
            <div style={{ fontSize: 10.5, color: A.textMuted }}>🚀 Capital Inflecting (ROC²↗)</div>
            <div style={{ fontSize: 12, fontWeight: 700, marginTop: 3, color: A.cyan }}>
              {topInflect.slice(0, 2).map((l) => `${l.name} (+${l.roc2})`).join(" · ") || "—"}
            </div>
            <div style={{ fontSize: 10.5, color: A.textMuted, marginTop: 2 }}>
              {topInflect.slice(2, 4).map((l) => `${l.name} (+${l.roc2})`).join(" · ") || "Scanning layers"}
            </div>
          </div>
          <div style={{ padding: "9px 11px", borderRadius: 8, background: A.bgRow, border: `1px solid ${A.border}` }}>
            <div style={{ fontSize: 10.5, color: A.textMuted }}>⚠️ Capital Exiting (ROC²↘)</div>
            <div style={{ fontSize: 12, fontWeight: 700, marginTop: 3, color: A.red }}>
              {topRollover.slice(0, 2).map((l) => `${l.name} (${l.roc2})`).join(" · ") || "None"}
            </div>
            <div style={{ fontSize: 10.5, color: A.textMuted, marginTop: 2 }}>
              Auto-excluded from Tier-1 &amp; Pullbacks
            </div>
          </div>
          <div style={{ padding: "9px 11px", borderRadius: 8, background: A.bgRow, border: `1px solid ${A.border}` }}>
            <div style={{ fontSize: 10.5, color: A.textMuted }}>Live Tier-1 Confluence</div>
            <div style={{ fontSize: 14, fontWeight: 800, fontFamily: FONT_MONO, marginTop: 2, color: A.yellow }}>
              {liveConfluence.bestSetups.fiveOfFiveCount} at 5/5 · {liveConfluence.bestSetups.fourOfFiveCount} at 4/5
            </div>
            <div style={{ fontSize: 10.5, fontFamily: FONT_MONO, color: A.textMuted, marginTop: 2 }}>
              {liveConfluence.bestSetups.coiledWatch.length} Coiled · {damagedCount} Damaged Leaders
            </div>
          </div>
        </div>
      </div>

      {/* ── 2. BOX 1 (MARKET HEALTH TRAFFIC LIGHT) + BOX 2 (WHERE MONEY IS MOVING) ── */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 14 }}>

        {/* BOX 1: MARKET HEALTH — GAS PEDAL OR BRAKES? */}
        <div style={cardStyle}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 800 }}>1. Market Health — Gas Pedal or Brakes?</div>
              <div style={{ fontSize: 11, color: A.textMuted }}>
                % of all stocks in healthy trends (not just SPY/QQQ)
              </div>
            </div>
            <div style={{ display: "flex", gap: 4 }}>
              {[10, 20, 40].map((d) => (
                <button key={d} type="button" onClick={() => setBreadthDays(d)} style={pillBtn(breadthDays === d, A.cyan)}>
                  {d}D
                </button>
              ))}
            </div>
          </div>

          {/* Traffic Light Action Call */}
          <div style={{
            padding: "8px 11px", borderRadius: 7, marginBottom: 10,
            background: `${postureColor}16`, border: `1px solid ${postureColor}55`,
            display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6,
          }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: postureColor }}>
              {posture.tone === "good" ? "🟢 GREEN LIGHT — Press Breakouts"
                : posture.tone === "warn" ? "🟡 YELLOW LIGHT — Selective Rotation (Don't Chase)"
                  : posture.tone === "bad" ? "🔴 RED LIGHT — Defensive (Protect Cash)"
                    : "🔵 MIXED TAPE — Stay Selective"}
            </div>
            <span style={{ fontSize: 10.5, fontFamily: FONT_MONO, color: A.textDim }}>
              {lastBreadth?.nh != null ? `${lastBreadth.nh} New Highs vs ${lastBreadth.nl} Lows` : ""}
            </span>
          </div>

          {/* 3 Plain-English Trend Meters */}
          {breadthMetrics && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginBottom: 10 }}>
              {[
                { label: "Short-Term Heat", sub: "Above 20-day avg", val: breadthMetrics.cur.p20, d5: breadthMetrics.d5p20, color: A.green },
                { label: "Uptrend Structure", sub: "10/20 EMA rising", val: breadthMetrics.cur.p1020, d5: breadthMetrics.d5p1020, color: A.cyan },
                { label: "Medium-Term", sub: "Above 50-day avg", val: breadthMetrics.cur.p50, d5: breadthMetrics.d5p50, color: A.yellow },
              ].map((m) => (
                <div key={m.label} style={{ padding: "8px 9px", borderRadius: 7, background: A.bgRow, border: `1px solid ${A.border}` }}>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: A.text }}>{m.label}</div>
                  <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginTop: 3 }}>
                    <span style={{ fontSize: 15, fontWeight: 800, fontFamily: FONT_MONO, color: m.color }}>
                      {m.val != null ? `${m.val}%` : "—"}
                    </span>
                    {m.d5 != null && (
                      <span style={{ fontSize: 10, fontFamily: FONT_MONO, fontWeight: 700, color: m.d5 >= 0 ? A.green : A.red }}>
                        {m.d5 >= 0 ? `↗ +${m.d5}` : `↘ ${m.d5}`}
                      </span>
                    )}
                  </div>
                  <div style={{ height: 4, borderRadius: 99, background: A.bgCard, marginTop: 5, overflow: "hidden" }}>
                    <div style={{ width: `${Math.max(4, Math.min(100, m.val ?? 0))}%`, height: "100%", background: m.color, borderRadius: 99 }} />
                  </div>
                  <div style={{ fontSize: 9.5, color: A.textMuted, marginTop: 3 }}>{m.sub}</div>
                </div>
              ))}
            </div>
          )}

          <canvas
            ref={breadthRef}
            height={175}
            style={{ width: "100%", display: "block", cursor: "crosshair" }}
            onMouseMove={(e) => {
              if (!breadthSeries.length) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - 34) / Math.max(1, rect.width - 48)));
              setHoverBreadthIdx(Math.round(ratio * (breadthSeries.length - 1)));
            }}
            onMouseLeave={() => setHoverBreadthIdx(-1)}
          />
          <div style={{
            marginTop: 6, padding: "6px 10px", borderRadius: 6, background: A.bgRow, border: `1px solid ${A.border}`,
            fontSize: 10.5, fontFamily: FONT_MONO, color: A.textDim, display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6,
          }}>
            {lastBreadth ? (
              <>
                <span>
                  <strong style={{ color: A.text }}>All Mkt {lastBreadth.date}</strong> · Heat <strong style={{ color: A.green }}>{lastBreadth.p20}%</strong> · Uptrend <strong style={{ color: A.cyan }}>{lastBreadth.p1020}%</strong> · 50d <strong style={{ color: A.yellow }}>{lastBreadth.p50}%</strong>
                </span>
                <span style={{ color: A.textMuted }}>Hover to scrub</span>
              </>
            ) : <span>Loading market health history…</span>}
          </div>

          {/* Matching QQQ (Nasdaq-100) Internals Plot */}
          {qqqSeries.length > 0 && (
            <div style={{ marginTop: 12, paddingTop: 10, borderTop: `1px solid ${A.border}` }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6, marginBottom: 4 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <button
                    type="button"
                    onClick={() => onTicker?.("QQQ")}
                    style={{
                      background: chartTicker === "QQQ" ? A.glowGreen : A.bgRow,
                      border: `1px solid ${chartTicker === "QQQ" ? A.green : A.borderLight}`,
                      color: A.text, borderRadius: 5, padding: "2px 7px", fontSize: 11, fontFamily: FONT_MONO, fontWeight: 800, cursor: "pointer",
                    }}
                  >
                    QQQ {lastQqq?.qqq != null ? `$${lastQqq.qqq.toFixed(2)}` : ""}
                  </button>
                  <span style={{ fontSize: 11, fontWeight: 700, color: A.textDim }}>Nasdaq-100 Internals</span>
                </div>
                <div style={{ fontSize: 10, fontFamily: FONT_MONO, color: A.textMuted, display: "flex", gap: 8 }}>
                  <span style={{ color: A.green }}>● &gt;20d</span>
                  <span style={{ color: A.yellow }}>● &gt;50d</span>
                  <span style={{ color: A.cyan }}>● &gt;200d</span>
                </div>
              </div>
              <canvas
                ref={qqqRef}
                height={145}
                style={{ width: "100%", display: "block", cursor: "crosshair" }}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - 34) / Math.max(1, rect.width - 48)));
                  setHoverQqqIdx(Math.round(ratio * (qqqSeries.length - 1)));
                }}
                onMouseLeave={() => setHoverQqqIdx(-1)}
              />
              <div style={{
                marginTop: 5, padding: "5px 10px", borderRadius: 6, background: A.bgRow, border: `1px solid ${A.border}`,
                fontSize: 10.5, fontFamily: FONT_MONO, color: A.textDim, display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6,
              }}>
                {lastQqq && (
                  <>
                    <span>
                      <strong style={{ color: A.text }}>QQQ {lastQqq.date}</strong> · &gt;20d <strong style={{ color: A.green }}>{lastQqq.p20}%</strong> · &gt;50d <strong style={{ color: A.yellow }}>{lastQqq.p50}%</strong> · &gt;200d <strong style={{ color: A.cyan }}>{lastQqq.p200}%</strong>
                    </span>
                    <span>
                      Adv/Dec: <strong style={{ color: (lastQqq.adv ?? 0) >= (lastQqq.dec ?? 0) ? A.green : A.red }}>{lastQqq.adv ?? "—"}/{lastQqq.dec ?? "—"}</strong>
                    </span>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* BOX 2: WHERE MONEY IS MOVING RIGHT NOW (3-LANE BOARD + OPTIONAL QUADRANT MAP) */}
        <div style={cardStyle}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 800 }}>2. Where Money Is Moving Right Now</div>
              <div style={{ fontSize: 11, color: A.textMuted }}>
                Groups gaining institutional inflows vs. groups being sold · Click any ticker to chart
              </div>
            </div>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
              <button type="button" onClick={() => setMoneyFlowView("board")} style={pillBtn(moneyFlowView === "board", A.green)}>
                3-Lane Board
              </button>
              <button type="button" onClick={() => setMoneyFlowView("map")} style={pillBtn(moneyFlowView === "map", A.cyan)}>
                ROC² Map
              </button>
              <button type="button" onClick={() => setExcludeHealth((v) => !v)} style={pillBtn(excludeHealth, A.yellow)} title="Toggle Healthcare/Biotech groups">
                {excludeHealth ? "No HC" : "+HC"}
              </button>
            </div>
          </div>

          {moneyFlowView === "board" ? (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", gap: 8 }}>
              {/* Lane 1: Rushing In Now */}
              <div style={{ padding: "9px 10px", borderRadius: 8, background: A.bgRow, border: `1px solid ${A.cyan}44` }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: A.cyan, marginBottom: 6 }}>
                  🚀 Rushing In Now
                  <div style={{ fontSize: 9.5, fontWeight: 500, color: A.textMuted }}>Next-wave groups waking up fast</div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                  {topInflect.map((l) => (
                    <div key={l.key} style={{ paddingBottom: 6, borderBottom: `1px solid ${A.border}` }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 4, fontSize: 11 }}>
                        <button type="button" onClick={() => onLayer?.(l.layerObj)} style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: A.text, fontWeight: 700, textAlign: "left", fontSize: 11 }}>
                          {l.name}
                        </button>
                        <span style={{ fontFamily: FONT_MONO, fontSize: 10, fontWeight: 800, color: A.cyan, whiteSpace: "nowrap" }}>
                          {l.w1}→{l.now}
                        </span>
                      </div>
                      <div style={{ display: "flex", gap: 3, flexWrap: "wrap", marginTop: 4 }}>
                        {l.topTickers.slice(0, 3).map((tk) => (
                          <button
                            key={tk}
                            type="button"
                            onClick={() => onTicker?.(tk)}
                            style={{
                              background: chartTicker === tk ? A.glowGreen : A.bgCard,
                              border: `1px solid ${chartTicker === tk ? A.green : A.borderLight}`,
                              color: A.text, borderRadius: 4, padding: "1px 5px", fontSize: 10, fontFamily: FONT_MONO, fontWeight: 700, cursor: "pointer",
                            }}
                          >
                            {tk}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                  {!topInflect.length && <div style={{ fontSize: 11, color: A.textMuted }}>No strong inflections today.</div>}
                </div>
              </div>

              {/* Lane 2: Holding #1 Leadership */}
              <div style={{ padding: "9px 10px", borderRadius: 8, background: A.bgRow, border: `1px solid ${A.green}44` }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: A.green, marginBottom: 6 }}>
                  🏆 Holding #1 Leadership
                  <div style={{ fontSize: 9.5, fontWeight: 500, color: A.textMuted }}>Strongest groups still attracting bids</div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                  {topCrown.map((l) => (
                    <div key={l.key} style={{ paddingBottom: 6, borderBottom: `1px solid ${A.border}` }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 4, fontSize: 11 }}>
                        <button type="button" onClick={() => onLayer?.(l.layerObj)} style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: A.text, fontWeight: 700, textAlign: "left", fontSize: 11 }}>
                          {l.name}
                        </button>
                        <span style={{ fontFamily: FONT_MONO, fontSize: 10, fontWeight: 800, color: A.green, whiteSpace: "nowrap" }}>
                          RS {l.now}
                        </span>
                      </div>
                      <div style={{ display: "flex", gap: 3, flexWrap: "wrap", marginTop: 4 }}>
                        {l.topTickers.slice(0, 3).map((tk) => (
                          <button
                            key={tk}
                            type="button"
                            onClick={() => onTicker?.(tk)}
                            style={{
                              background: chartTicker === tk ? A.glowGreen : A.bgCard,
                              border: `1px solid ${chartTicker === tk ? A.green : A.borderLight}`,
                              color: A.text, borderRadius: 4, padding: "1px 5px", fontSize: 10, fontFamily: FONT_MONO, fontWeight: 700, cursor: "pointer",
                            }}
                          >
                            {tk}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Lane 3: Money Leaving (Avoid Traps) */}
              <div style={{ padding: "9px 10px", borderRadius: 8, background: A.bgRow, border: `1px solid ${A.red}44` }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: A.red, marginBottom: 6 }}>
                  🔴 Money Leaving (Avoid)
                  <div style={{ fontSize: 9.5, fontWeight: 500, color: A.textMuted }}>Trap zone — skip pullbacks here</div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                  {topRollover.map((l) => (
                    <div key={l.key} style={{ paddingBottom: 6, borderBottom: `1px solid ${A.border}` }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 4, fontSize: 11 }}>
                        <button type="button" onClick={() => onLayer?.(l.layerObj)} style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: A.text, fontWeight: 700, textAlign: "left", fontSize: 11 }}>
                          {l.name}
                        </button>
                        <span style={{ fontFamily: FONT_MONO, fontSize: 10, fontWeight: 800, color: A.red, whiteSpace: "nowrap" }}>
                          {l.w1}→{l.now}
                        </span>
                      </div>
                      <div style={{ fontSize: 9.5, fontFamily: FONT_MONO, color: A.textMuted, marginTop: 3 }}>
                        {l.theme} · Drop {l.now - l.w1} this wk
                      </div>
                    </div>
                  ))}
                  {!topRollover.length && <div style={{ fontSize: 11, color: A.textMuted }}>No major rollovers detected.</div>}
                </div>
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginBottom: 6 }}>
                {[
                  ["all", "All"],
                  ["inflect", "🚀 Rushing In"],
                  ["crown", "🏆 Crown"],
                  ["rollover", "🔴 Leaving"],
                ].map(([id, lbl]) => (
                  <button key={id} type="button" onClick={() => setQFilter(id)} style={pillBtn(qFilter === id, id === "rollover" ? A.red : id === "inflect" ? A.cyan : A.green)}>
                    {lbl}
                  </button>
                ))}
              </div>
              <canvas
                ref={rocRef}
                height={245}
                style={{ width: "100%", display: "block", cursor: "pointer" }}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
                  let best = null, bestD = 22;
                  for (const n of rocNodesRef.current) {
                    const d = Math.hypot(n.x - mx, n.y - my);
                    if (d < bestD) { bestD = d; best = n.l.key; }
                  }
                  if (best !== hoverRocKey) setHoverRocKey(best);
                }}
                onMouseLeave={() => setHoverRocKey(null)}
                onClick={() => {
                  if (hoverRocKey) setSelectedRocKey(hoverRocKey);
                }}
              />
              <div style={{
                marginTop: 8, padding: "7px 10px", borderRadius: 6, background: A.bgRow, border: `1px solid ${A.border}`,
                fontSize: 11, fontFamily: FONT_MONO, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6,
              }}>
                {activeRocItem ? (
                  <>
                    <span style={{ color: A.textDim }}>
                      <strong style={{ color: A.text }}>{activeRocItem.theme} · {activeRocItem.name}</strong> · RS {activeRocItem.w1}→<strong style={{ color: A.text }}>{activeRocItem.now}</strong>
                    </span>
                    <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
                      {activeRocItem.topTickers.map((tk) => (
                        <button
                          key={tk}
                          type="button"
                          onClick={() => onTicker?.(tk)}
                          style={{
                            background: chartTicker === tk ? A.glowGreen : A.bgCard,
                            border: `1px solid ${chartTicker === tk ? A.green : A.borderLight}`,
                            color: A.text, borderRadius: 4, padding: "1px 6px", fontSize: 10.5, fontFamily: FONT_MONO, fontWeight: 700, cursor: "pointer",
                          }}
                        >
                          {tk}
                        </button>
                      ))}
                    </span>
                  </>
                ) : <span style={{ color: A.textMuted }}>Hover or click any group dot</span>}
              </div>
            </>
          )}
        </div>
      </div>

      {/* ── 3. DAY-BY-DAY LAYER RS HEATMAP (rank_history.json) ── */}
      {heatmap.dates.length > 0 && (
        <div style={cardStyle}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 800 }}>3. Day-by-Day Layer RS Migration Heatmap</div>
              <div style={{ fontSize: 11, color: A.textMuted }}>Exact daily RS ranks from rank_history.json — spot institutional rotation waves as they form</div>
            </div>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
              {[
                ["risers", "🚀 Fastest Risers (5D)"],
                ["leaders", "🏆 Top Leaders (RS)"],
                ["faders", "⚠️ Fastest Faders (5D)"],
              ].map(([m, lbl]) => (
                <button key={m} type="button" onClick={() => setHeatMode(m)} style={pillBtn(heatMode === m, m === "faders" ? A.red : m === "risers" ? A.cyan : A.green)}>
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${A.borderLight}`, color: A.textMuted, fontFamily: FONT_MONO, fontSize: 10 }}>
                  <th style={{ padding: "5px 6px", textAlign: "left" }}>Theme · Layer</th>
                  {heatmap.dates.map((d) => (
                    <th key={d} style={{ padding: "5px 4px", textAlign: "center" }}>{d.slice(5)}</th>
                  ))}
                  <th style={{ padding: "5px 6px", textAlign: "right" }}>5D Δ</th>
                  <th style={{ padding: "5px 6px", textAlign: "right" }}>ROC²</th>
                  <th style={{ padding: "5px 6px", textAlign: "left" }}>Leaders</th>
                </tr>
              </thead>
              <tbody>
                {heatmap.rows.map((r) => (
                  <tr key={r.key} style={{ borderBottom: `1px solid ${A.border}` }}>
                    <td style={{ padding: "5px 6px", whiteSpace: "nowrap" }}>
                      <button
                        type="button"
                        onClick={() => onLayer?.(r.layerObj)}
                        style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: A.text, fontWeight: 700, fontSize: 11.5, textAlign: "left" }}
                      >
                        {r.theme} <span style={{ fontWeight: 400, color: A.textMuted }}>· {r.name}</span>
                      </button>
                    </td>
                    {r.ranks.map((rk, i) => (
                      <td
                        key={heatmap.dates[i]}
                        style={{
                          padding: "4px 5px", textAlign: "center", fontFamily: FONT_MONO, fontSize: 11,
                          fontWeight: i === r.ranks.length - 1 ? 800 : 500,
                          background: cellHeatBg(rk, isLight),
                          color: rk != null && rk >= 85 ? A.green : rk != null && rk <= 35 ? A.red : A.text,
                        }}
                      >
                        {rk ?? "—"}
                      </td>
                    ))}
                    <td style={{
                      padding: "5px 6px", textAlign: "right", fontFamily: FONT_MONO, fontWeight: 800,
                      color: r.delta5d >= 10 ? A.green : r.delta5d <= -10 ? A.red : A.textDim,
                    }}>
                      {r.delta5d > 0 ? `+${r.delta5d}` : r.delta5d}
                    </td>
                    <td style={{
                      padding: "5px 6px", textAlign: "right", fontFamily: FONT_MONO, fontWeight: 700,
                      color: r.roc2 >= 20 ? A.cyan : r.roc2 <= -15 ? A.red : A.textMuted,
                    }}>
                      {r.roc2 > 0 ? `+${r.roc2}` : r.roc2}
                    </td>
                    <td style={{ padding: "5px 6px", whiteSpace: "nowrap" }}>
                      {r.topTickers.map((tk) => (
                        <button
                          key={tk}
                          type="button"
                          onClick={() => onTicker?.(tk)}
                          style={{
                            marginRight: 4, background: chartTicker === tk ? A.glowGreen : A.bgRow,
                            border: `1px solid ${chartTicker === tk ? A.green : A.border}`,
                            color: A.text, borderRadius: 4, padding: "1px 5px", fontSize: 10.5, fontFamily: FONT_MONO, fontWeight: 700, cursor: "pointer",
                          }}
                        >
                          {tk}
                        </button>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── 4. LIVE & DAY-BY-DAY 5-POINT CONFLUENCE TRACKER ── */}
      <div style={cardStyle}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 800 }}>🎯 4. Day-by-Day 5-Point Confluence Tracker</div>
            <div style={{ fontSize: 11, color: A.textMuted }}>
              Live multi-screen overlap engine + archived daily briefs with live return since entry
            </div>
          </div>
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            <button type="button" onClick={() => setSelectedDay("LIVE")} style={pillBtn(selectedDay === "LIVE", A.green)}>
              ● LIVE ({liveConfluence.bestSetups.tier1.length})
            </button>
            {dayEntries.map((d) => (
              <button key={d.date} type="button" onClick={() => setSelectedDay(d.date)} style={pillBtn(selectedDay === d.date, A.cyan)}>
                {d.date.slice(5)}
              </button>
            ))}
          </div>
        </div>

        {selectedDay === "LIVE" ? (
          <>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${A.borderLight}`, color: A.textMuted, fontFamily: FONT_MONO, fontSize: 10 }}>
                    <th style={{ padding: "6px", textAlign: "left" }}>Score</th>
                    <th style={{ padding: "6px", textAlign: "left" }}>Ticker · Theme · Layer</th>
                    <th style={{ padding: "6px", textAlign: "left" }}>Screens &amp; Why</th>
                    <th style={{ padding: "6px", textAlign: "right" }}>Px / Stop (-7%)</th>
                    <th style={{ padding: "6px", textAlign: "right" }}>Chg / vsSPY</th>
                    <th style={{ padding: "6px", textAlign: "right" }}>ZVR / CR</th>
                    <th style={{ padding: "6px", textAlign: "right" }}>RS / Lyr / ROC²</th>
                  </tr>
                </thead>
                <tbody>
                  {liveConfluence.bestSetups.tier1.map((p) => (
                    <tr
                      key={p.ticker}
                      onClick={() => onTicker?.(p.ticker)}
                      style={{
                        borderBottom: `1px solid ${A.border}`, cursor: "pointer",
                        background: chartTicker === p.ticker ? A.glowGreen : "transparent",
                      }}
                    >
                      <td style={{ padding: "7px 6px", verticalAlign: "top" }}>
                        <div style={{
                          display: "inline-block", padding: "2px 6px", borderRadius: 4, fontFamily: FONT_MONO, fontSize: 11, fontWeight: 800,
                          background: p.confluenceScore >= 5 ? `${A.yellow}22` : `${A.green}20`,
                          border: `1px solid ${p.confluenceScore >= 5 ? A.yellow : A.green}66`,
                          color: p.confluenceScore >= 5 ? A.yellow : A.green,
                        }}>
                          {p.confluenceScore >= 5 ? "🏆" : "🔥"} {p.confluenceScore}/5
                        </div>
                        <div>{renderDots(p.confluenceScore)}</div>
                      </td>
                      <td style={{ padding: "7px 6px", verticalAlign: "top" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <strong style={{ fontFamily: FONT_MONO, fontSize: 13 }}>{p.ticker}</strong>
                          <span style={{ fontSize: 10, fontFamily: FONT_MONO, fontWeight: 700, padding: "1px 5px", borderRadius: 4, background: A.bgRow, border: `1px solid ${A.borderLight}`, color: A.green }}>
                            {p.grade} {p.aPlusScore}
                          </span>
                        </div>
                        <div style={{ fontSize: 11, color: A.textMuted, marginTop: 2 }}>{p.theme} · {p.layer}</div>
                      </td>
                      <td style={{ padding: "7px 6px", verticalAlign: "top" }}>
                        <div style={{ fontSize: 11, fontWeight: 700, color: A.green }}>{(p.screens || []).join(" · ")}</div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 3, marginTop: 3 }}>
                          {(p.confluenceTags || []).map((tg) => (
                            <span key={tg} style={{ fontSize: 9.5, fontFamily: FONT_MONO, fontWeight: 700, padding: "1px 4px", borderRadius: 3, background: A.bgRow, border: `1px solid ${A.border}`, color: A.textDim }}>
                              {tg}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td style={{ padding: "7px 6px", textAlign: "right", fontFamily: FONT_MONO, whiteSpace: "nowrap" }}>
                        <div style={{ fontWeight: 800 }}>{p.price != null ? `$${p.price.toFixed(2)}` : "—"}</div>
                        <div style={{ fontSize: 10, color: A.textMuted }}>Stop {p.stopPx != null ? `$${p.stopPx.toFixed(2)}` : "—"}</div>
                      </td>
                      <td style={{ padding: "7px 6px", textAlign: "right", fontFamily: FONT_MONO, whiteSpace: "nowrap" }}>
                        <div style={{ fontWeight: 800, color: (p.chg ?? 0) >= 0 ? A.green : A.red }}>{fmtPct(p.chg, 1)}</div>
                        <div style={{ fontSize: 10, color: A.textMuted }}>{p.vsSpy != null ? `${fmtPct(p.vsSpy, 1)} SPY` : "—"}</div>
                      </td>
                      <td style={{ padding: "7px 6px", textAlign: "right", fontFamily: FONT_MONO, whiteSpace: "nowrap" }}>
                        <div style={{ fontWeight: 700, color: (p.zvr ?? 0) >= 2 ? A.yellow : A.text }}>{p.zvr != null ? `${p.zvr.toFixed(1)}×` : "—"}</div>
                        <div style={{ fontSize: 10, color: (p.cr ?? 0) >= 75 ? A.green : A.textMuted }}>CR {p.cr ?? "—"}%</div>
                      </td>
                      <td style={{ padding: "7px 6px", textAlign: "right", fontFamily: FONT_MONO, whiteSpace: "nowrap" }}>
                        <div style={{ fontWeight: 700 }}>RS {p.rs ?? "—"}</div>
                        <div style={{ fontSize: 10, color: (p.roc2 ?? 0) > 0 ? A.cyan : A.textMuted }}>
                          Lyr {p.layerRs ?? "—"} · {p.roc2 != null ? `${p.roc2 > 0 ? "+" : ""}${p.roc2}` : "—"}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!liveConfluence.bestSetups.tier1.length && (
                    <tr>
                      <td colSpan={7} style={{ padding: 14, textAlign: "center", color: A.textMuted }}>
                        No stocks currently score 3+/5 green confluence — check Coiled On Deck below.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {liveConfluence.bestSetups.coiledWatch.length > 0 && (
              <div style={{ marginTop: 10, padding: "8px 10px", borderRadius: 6, background: A.bgRow, border: `1px dashed ${A.borderLight}`, fontSize: 11.5, display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                <strong style={{ color: A.cyan }}>⚡ Coiled On Deck:</strong>
                {liveConfluence.bestSetups.coiledWatch.map((c) => (
                  <button
                    key={c.ticker}
                    type="button"
                    onClick={() => onTicker?.(c.ticker)}
                    style={{
                      background: chartTicker === c.ticker ? A.glowGreen : A.bgCard,
                      border: `1px solid ${chartTicker === c.ticker ? A.green : A.border}`,
                      color: A.text, borderRadius: 5, padding: "2px 7px", fontSize: 11, fontFamily: FONT_MONO, cursor: "pointer",
                    }}
                  >
                    <strong>{c.ticker}</strong> <span style={{ color: A.textMuted }}>({(c.screens || []).join("+")} · RS {c.rs})</span>
                  </button>
                ))}
              </div>
            )}

            {liveConfluence.bestSetups.quickCopy && (
              <div style={{ marginTop: 8, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "6px 10px", borderRadius: 6, background: A.bgRow, border: `1px solid ${A.border}`, fontSize: 11, fontFamily: FONT_MONO }}>
                <span style={{ color: A.textDim }}>
                  <strong style={{ color: A.green }}>Quick Copy:</strong> {liveConfluence.bestSetups.quickCopy}
                </span>
                <button type="button" onClick={handleCopyQc} style={pillBtn(copiedQc, A.green)}>
                  {copiedQc ? "Copied ✓" : "Copy"}
                </button>
              </div>
            )}
          </>
        ) : dayLoading ? (
          <div style={{ padding: 16, fontSize: 12, color: A.textMuted, fontFamily: FONT_MONO }}>Loading {selectedDay} snapshot…</div>
        ) : activeDaySnapshot ? (
          <>
            <div style={{ padding: "8px 10px", borderRadius: 6, background: A.bgRow, border: `1px solid ${A.border}`, marginBottom: 10, fontSize: 11.5 }}>
              <div style={{ fontWeight: 700, color: A.text }}>{activeDaySnapshot.headline}</div>
              <div style={{ fontSize: 11, color: A.textMuted, marginTop: 2, fontFamily: FONT_MONO }}>
                Regime: {activeDaySnapshot.regime}
                {activeDaySnapshot.damagedCount != null ? ` · ${activeDaySnapshot.damagedCount} Damaged Leaders` : ""}
              </div>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${A.borderLight}`, color: A.textMuted, fontFamily: FONT_MONO, fontSize: 10 }}>
                    <th style={{ padding: "6px", textAlign: "left" }}>Tier</th>
                    <th style={{ padding: "6px", textAlign: "left" }}>Ticker · Theme · Layer</th>
                    <th style={{ padding: "6px", textAlign: "left" }}>Setup</th>
                    <th style={{ padding: "6px", textAlign: "right" }}>Ref / Stop</th>
                    <th style={{ padding: "6px", textAlign: "right" }}>Now</th>
                    <th style={{ padding: "6px", textAlign: "right" }}>Live Ret</th>
                    <th style={{ padding: "6px", textAlign: "right" }}>R-Mult</th>
                  </tr>
                </thead>
                <tbody>
                  {activeDaySnapshot.setups.map((s) => (
                    <tr
                      key={s.ticker}
                      onClick={() => onTicker?.(s.ticker)}
                      style={{
                        borderBottom: `1px solid ${A.border}`, cursor: "pointer",
                        background: chartTicker === s.ticker ? A.glowGreen : "transparent",
                      }}
                    >
                      <td style={{ padding: "7px 6px", fontFamily: FONT_MONO, fontWeight: 700, whiteSpace: "nowrap" }}>
                        <span style={{ color: s.score >= 5 ? A.yellow : A.green }}>{s.tier}</span>
                        <div>{renderDots(s.score)}</div>
                      </td>
                      <td style={{ padding: "7px 6px" }}>
                        <strong style={{ fontFamily: FONT_MONO, fontSize: 12.5 }}>{s.ticker}</strong>{" "}
                        <span style={{ fontSize: 10.5, color: A.textMuted }}>{s.theme} · {s.layer}</span>
                      </td>
                      <td style={{ padding: "7px 6px", fontSize: 11, color: A.textDim }}>
                        <div>{s.screens}</div>
                        <div style={{ fontSize: 10, fontFamily: FONT_MONO, color: A.textMuted }}>{s.tags.join(" · ")}</div>
                      </td>
                      <td style={{ padding: "7px 6px", textAlign: "right", fontFamily: FONT_MONO, whiteSpace: "nowrap" }}>
                        <div>{s.refPx != null ? `$${s.refPx.toFixed(2)}` : "—"}</div>
                        <div style={{ fontSize: 10, color: A.textMuted }}>{s.stopPx != null ? `-$${s.stopPx.toFixed(2)}` : "—"}</div>
                      </td>
                      <td style={{ padding: "7px 6px", textAlign: "right", fontFamily: FONT_MONO }}>
                        {s.curPx != null ? `$${s.curPx.toFixed(2)}` : "—"}
                      </td>
                      <td style={{ padding: "7px 6px", textAlign: "right", fontFamily: FONT_MONO, fontWeight: 800, color: s.retPct == null ? A.textMuted : s.retPct >= 0 ? A.green : A.red }}>
                        {fmtPct(s.retPct, 2)}
                      </td>
                      <td style={{ padding: "7px 6px", textAlign: "right", fontFamily: FONT_MONO, fontWeight: 700, color: s.rMult == null ? A.textMuted : s.rMult >= 1 ? A.green : s.rMult < 0 ? A.red : A.text }}>
                        {s.rMult != null ? `${s.rMult >= 0 ? "+" : ""}${s.rMult.toFixed(2)}R` : "—"}
                      </td>
                    </tr>
                  ))}
                  {!activeDaySnapshot.setups.length && (
                    <tr>
                      <td colSpan={7} style={{ padding: 14, textAlign: "center", color: A.textMuted }}>
                        No focus/confluence setups recorded in this snapshot.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <div style={{ padding: 14, fontSize: 12, color: A.textMuted }}>Select a session date above.</div>
        )}
      </div>

      {/* ── 5. MULTI-WEEK THEME ROTATION FLOW (1M -> 2W -> 1W -> NOW) ── */}
      <div style={cardStyle}>
        <div style={{ fontSize: 13.5, fontWeight: 800, marginBottom: 4 }}>5. Multi-Week Theme Rotation Flow (1M → 2W → 1W → Now)</div>
        <div style={{ fontSize: 11, color: A.textMuted, marginBottom: 10 }}>
          Average RS across all layers in each theme — shows structural capital migration
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 10 }}>
          {themeFlow.map((t) => {
            const barCol = t.roc2 >= 7 ? A.green : t.roc2 <= -14 ? A.red : A.cyan;
            return (
              <div key={t.theme} style={{ padding: "8px 10px", borderRadius: 7, background: A.bgRow, border: `1px solid ${A.border}` }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 6 }}>
                  <strong style={{ fontSize: 12 }}>{t.theme}</strong>
                  <span style={{ fontSize: 10.5, fontFamily: FONT_MONO, color: A.textDim }}>
                    {t.m1}→{t.w1}→<strong style={{ color: A.text }}>{t.now}</strong>{" "}
                    <span style={{ color: t.d1m >= 0 ? A.green : A.red, fontWeight: 700 }}>({t.d1m >= 0 ? "+" : ""}{t.d1m})</span>
                  </span>
                </div>
                <div style={{ height: 5, borderRadius: 999, background: A.bgCard, marginTop: 6, overflow: "hidden" }}>
                  <div style={{ width: `${Math.max(4, Math.min(100, t.now))}%`, height: "100%", background: barCol, borderRadius: 999 }} />
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: A.textMuted, marginTop: 4, fontFamily: FONT_MONO }}>
                  <span>{t.leadNote}</span>
                  <span style={{ color: barCol, fontWeight: 700 }}>ROC² {t.roc2 > 0 ? "+" : ""}{t.roc2}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

    </div>
  );
}
