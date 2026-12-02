import { useMemo, useState } from "react";
import { LayerMembers, LayerTable, MONO, STATUS, isHealthcareItem, statusColor } from "./core.jsx";
import { smoothEmaSeries } from "./math.js";
import { getQuad } from "../utils.js";

// ── Rotation (Themes card, second tab) ───────────────────────────────────
// Bars answer "what is rotating in / out right now": smoothed 5-session EMA
// breadth (% above 50d/20d/200d) or RS rank change over the chosen period,
// diverging from zero, with multi-timeframe RS velocity (1D / 1W / 1M),
// dShift, persistence/streak, and RRG quadrant (Leading / Improving /
// Weakening / Lagging via getQuad). Lines answer "how did it unfold": history
// for up to six picked layers/themes.
const ROT_HUES_DARK = ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#9085e9"];
const ROT_HUES_LIGHT = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#6250d6"];
const isLightBg = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) > 150;
};

const QUAD_ORDER = ["STRONG", "IMPROVING", "WEAKENING", "WEAK"];
const QUAD_META = {
  STRONG:    { label: "Leading",   short: "Lead", hint: "Weekly & monthly RS both positive (Leading quadrant)" },
  IMPROVING: { label: "Improving", short: "Impr", hint: "Weekly RS positive while monthly RS negative (Improving rotation)" },
  WEAKENING: { label: "Weakening", short: "Weak", hint: "Monthly RS positive while weekly RS negative (Weakening momentum)" },
  WEAK:      { label: "Lagging",   short: "Lag",  hint: "Weekly & monthly RS both negative (Lagging quadrant)" },
};

const quadColor = (q, A) => ({
  STRONG: A.green,
  IMPROVING: A.cyan || A.blue,
  WEAKENING: A.yellow,
  WEAK: A.red,
}[q] || A.textMuted);

const meanFinite = (vals) => {
  const v = vals.filter((x) => typeof x === "number" && Number.isFinite(x));
  return v.length ? +(v.reduce((s, x) => s + x, 0) / v.length).toFixed(2) : null;
};

const fmtSigned = (v, digits = 1) => {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}`;
};

function computeQuad(rsWk, rsMth, now, m1) {
  if (typeof rsWk === "number" && Number.isFinite(rsWk) && typeof rsMth === "number" && Number.isFinite(rsMth)) {
    return getQuad(50 + rsWk, 50 + rsMth);
  }
  return getQuad(now ?? 50, m1 ?? 50);
}

const LAYER_STATUS_TABS = [
  ["all", "All"],
  ["lead", "Leading"],
  ["emerg", "Emerging"],
  ["weak", "Weakening"],
  ["brk", "Breaking Down"],
];

function RotationView({ A, layers, themes, dates, theme, onLayer, onTheme, lb, stockMap = {}, members = null, onTicker, chartTicker }) {
  const [viewMode, setViewMode] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-rot-view-mode");
      if (saved === "strongest" || saved === "flow") return saved;
    } catch { /* ignore */ }
    return "strongest";
  });
  const setMode = (m) => {
    setViewMode(m);
    try { localStorage.setItem("tp-rot-view-mode", m); } catch { /* ignore */ }
  };

  // Strongest Layers (All 161 ranked 100->0 by live Layer RS) state
  const [statusFilter, setStatusFilter] = useState("all");
  const [themePick, setThemePick] = useState("");
  const [layerQuery, setLayerQuery] = useState("");
  const [noHealth, setNoHealth] = useState(() => {
    try { return localStorage.getItem("tp-no-health") === "1"; } catch { return false; }
  });
  const toggleNoHealth = () => {
    setNoHealth((prev) => {
      const next = !prev;
      try { localStorage.setItem("tp-no-health", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };
  const [layerSort, setLayerSort] = useState({ k: "rank", d: "desc" });
  const [expandedLayerKey, setExpandedLayerKey] = useState(null);
  const toggleInlineLayer = (l) => {
    if (!l?.key) return;
    setExpandedLayerKey((cur) => (cur === l.key ? null : l.key));
  };

  const baseLayers = useMemo(() => {
    const list = (layers || []).filter((l) => {
      if (theme && l.themeId !== theme) return false;
      if (themePick && l.theme !== themePick) return false;
      if (noHealth && isHealthcareItem({ theme: l.theme, themeId: l.themeId, layer: l.name })) return false;
      return true;
    });
    return [...list].sort((a, b) => (b.now ?? -1) - (a.now ?? -1) || (b.stats?.rsMed ?? -1) - (a.stats?.rsMed ?? -1) || (a.name || "").localeCompare(b.name || ""));
  }, [layers, theme, themePick, noHealth]);

  const themeChoices = useMemo(() => {
    const counts = new Map();
    for (const l of layers || []) {
      if (!l?.theme) continue;
      counts.set(l.theme, (counts.get(l.theme) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [layers]);

  const statusCounts = useMemo(() => {
    const c = { all: baseLayers.length, lead: 0, emerg: 0, weak: 0, brk: 0 };
    for (const l of baseLayers) {
      if (c[l.st] != null) c[l.st]++;
    }
    return c;
  }, [baseLayers]);

  const strongestRows = useMemo(() => {
    const q = layerQuery.trim().toLowerCase();
    return baseLayers.filter((l) => {
      if (statusFilter !== "all" && l.st !== statusFilter) return false;
      if (!q) return true;
      const tks = members?.[l.key] || (l.holds || []).map((h) => h.t);
      const hay = `${l.name || ""} ${l.theme || ""} ${tks.join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [baseLayers, statusFilter, layerQuery, members]);

  // Default to smoothed 5-session EMA % above 50-day breadth so small layers
  // don't whipsaw daily bars while still showing real participation thrusts.
  const [measure, setMeasure] = useState(() => {
    try {
      const saved = localStorage.getItem("tp-rot-measure");
      if (saved === "rs" || saved === "20" || saved === "50" || saved === "200") return saved;
    } catch { /* ignore */ }
    return "50";
  });
  const [period, setPeriod] = useState(() => {
    try { return localStorage.getItem("tp-rot-period") || "w1"; } catch { return "w1"; }
  });
  const [group, setGroup] = useState("layers");
  const [quadFilter, setQuadFilter] = useState("ALL");
  const [showAll, setShowAll] = useState(false);
  const [picked, setPicked] = useState(null);   // keys on the line chart; null = auto
  const [hover, setHover] = useState(null);
  const setP = (p) => { setPeriod(p); try { localStorage.setItem("tp-rot-period", p); } catch { /* */ } };
  const setM = (m) => { setMeasure(m); setPicked(null); try { localStorage.setItem("tp-rot-measure", m); } catch { /* */ } };
  const breadthOn = measure !== "rs" && Boolean(lb?.layers || lb?.themes);
  const hues = isLightBg(A.bg) ? ROT_HUES_LIGHT : ROT_HUES_DARK;

  const allItems = useMemo(() => {
    const back = { d1: 1, w1: 5, m1: 21 }[period] || 5;
    // 5-session EMA smoothed breadth series: last valid value = now, `back` sessions earlier = base
    const fromSeries = (raw) => {
      if (!Array.isArray(raw) || !raw.length) return null;
      const h = smoothEmaSeries(raw, 5);
      let iNow = -1;
      for (let i = h.length - 1; i >= 0; i--) {
        if (h[i] != null) { iNow = i; break; }
      }
      if (iNow < 0) return null;
      const iB = iNow - back;
      let base = iB >= 0 ? h[iB] : null;
      if (base == null) {
        for (let i = 0; i < iNow; i++) {
          if (h[i] != null) { base = h[i]; break; }
        }
      }
      return { now: h[iNow], base, hist: h };
    };
    const src = group === "themes"
      ? (themes || []).map((t) => {
          const L = t.layers || [];
          const b = breadthOn ? fromSeries(lb?.themes?.[t.themeId]?.[`a${measure}`]) : null;
          const rsDay = t.rsDay ?? meanFinite(L.map((l) => l.rsDay));
          const rsWk = t.rsWk ?? meanFinite(L.map((l) => l.rsWk));
          const rsMth = t.rsMth ?? meanFinite(L.map((l) => l.rsMth));
          const dshift = t.dshift ?? meanFinite(L.map((l) => l.dshift));
          const persist = t.persist ?? meanFinite(L.map((l) => l.persist));
          const streak = t.streak ?? Math.max(0, ...L.map((l) => (typeof l.streak === "number" ? l.streak : 0)));
          const quad = computeQuad(rsWk, rsMth, t.now, t.m1);
          return {
            key: `t:${t.themeId}`,
            name: t.theme,
            sub: `${L.length} layers`,
            st: t.st,
            ref: t,
            rsDay,
            rsWk,
            rsMth,
            dshift,
            persist,
            streak,
            quad,
            ...(breadthOn
              ? (b || { now: null, base: null, hist: [] })
              : {
                  now: t.now,
                  hist: t.hist || [],
                  base: period === "d1" ? (t.hist || []).filter((x) => x != null).slice(-2)[0] : t[period],
                }),
          };
        })
      : (layers || []).filter((l) => !theme || l.themeId === theme).map((l) => {
          const b = breadthOn ? fromSeries(lb?.layers?.[l.key]?.[`a${measure}`]) : null;
          const rsDay = typeof l.rsDay === "number" && Number.isFinite(l.rsDay) ? l.rsDay : null;
          const rsWk = typeof l.rsWk === "number" && Number.isFinite(l.rsWk) ? l.rsWk : null;
          const rsMth = typeof l.rsMth === "number" && Number.isFinite(l.rsMth) ? l.rsMth : null;
          const dshift = typeof l.dshift === "number" && Number.isFinite(l.dshift) ? l.dshift : null;
          const persist = typeof l.persist === "number" && Number.isFinite(l.persist) ? l.persist : null;
          const streak = typeof l.streak === "number" && Number.isFinite(l.streak) ? l.streak : 0;
          const quad = computeQuad(rsWk, rsMth, l.now, l.m1);
          return {
            key: l.key,
            name: l.name,
            sub: l.theme,
            st: l.st,
            ref: l,
            rsDay,
            rsWk,
            rsMth,
            dshift,
            persist,
            streak,
            quad,
            ...(breadthOn
              ? (b || { now: null, base: null, hist: [] })
              : { now: l.now, hist: l.hist || [], base: l[period] }),
          };
        });
    return src
      .filter((x) => x.base != null && x.now != null)
      .map((x) => ({ ...x, d: +(x.now - x.base).toFixed(1) }))
      .sort((a, b) => b.d - a.d || (b.rsWk ?? -999) - (a.rsWk ?? -999) || b.now - a.now);
  }, [group, themes, layers, theme, period, breadthOn, measure, lb]);

  const quadCounts = useMemo(() => {
    const c = { STRONG: 0, IMPROVING: 0, WEAKENING: 0, WEAK: 0 };
    for (const x of allItems) {
      if (c[x.quad] != null) c[x.quad]++;
    }
    return c;
  }, [allItems]);

  const items = useMemo(
    () => (quadFilter === "ALL" ? allItems : allItems.filter((x) => x.quad === quadFilter)),
    [allItems, quadFilter]
  );

  const unit = breadthOn ? "%" : "";
  const what = breadthOn ? `% above ${measure}d (5d EMA)` : "RS rank";

  const N = showAll ? items.length : 12;
  const ins = items.filter((x) => x.d > 0).slice(0, N);
  const outs = items.filter((x) => x.d < 0).slice(-N);
  const maxAbs = Math.max(10, ...items.map((x) => Math.abs(x.d)));

  const autoPick = useMemo(
    () => [...items.slice(0, 3), ...items.slice(-3).reverse()].filter((x) => x.d !== 0).map((x) => x.key),
    [items]
  );
  const lineKeys = (picked ?? autoPick).filter((k) => items.some((x) => x.key === k)).slice(0, 6);
  const lineItems = lineKeys.map((k) => items.find((x) => x.key === k)).filter(Boolean);
  const open = (x) => (group === "themes" ? onTheme?.(x.ref.themeId, true) : onLayer?.(x.ref));
  const toggle = (k) => {
    const cur = picked ?? autoPick;
    setPicked(cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k].slice(-6));
  };

  const periodLabel = { d1: "1 day", w1: "1 week", m1: "1 month" }[period] || "1 week";
  const Pill = ({ on, onClick, children, title, accent }) => (
    <button
      type="button"
      onClick={onClick}
      title={title}
      style={{
        background: on ? A.bgHover : "transparent",
        border: `1px solid ${on ? (accent || A.textDim) : A.border}`,
        color: on ? (accent || A.text) : A.textDim,
        borderRadius: 4,
        padding: "2px 8px",
        fontSize: 11,
        fontWeight: 600,
        cursor: "pointer",
      }}
    >
      {children}
    </button>
  );

  const velTone = (v) => (v == null ? A.textMuted : v > 0 ? A.green : v < 0 ? A.red : A.textMuted);

  const Bar = (x) => {
    const w = (Math.abs(x.d) / maxAbs) * 50;
    const up = x.d > 0;
    const onLine = lineKeys.includes(x.key);
    const isLayerRow = group === "layers" && Boolean(x.ref?.key);
    const isExpanded = isLayerRow && expandedLayerKey === x.ref.key;
    const qm = QUAD_META[x.quad] || QUAD_META.WEAK;
    const qc = quadColor(x.quad, A);
    const velTip = `RS Vel: 1D ${fmtSigned(x.rsDay)}% · 1W ${fmtSigned(x.rsWk)}% · 1M ${fmtSigned(x.rsMth)}%`;
    const metaTip = [
      x.dshift != null ? `dShift ${fmtSigned(x.dshift)}` : null,
      x.persist != null ? `Persist ${Math.round(x.persist)}%` : null,
      x.streak > 0 ? `Streak ${x.streak}d` : null,
    ].filter(Boolean).join(" · ");
    return (
      <div key={x.key}>
      <div
        title={`${x.name} · ${x.sub} — ${qm.label} quadrant · ${what} ${Math.round(x.base)}${unit} → ${Math.round(x.now)}${unit} (${up ? "+" : ""}${Math.round(x.d)}) over ${periodLabel} · ${STATUS[x.st]?.label || ""}\n${velTip}${metaTip ? `\n${metaTip}` : ""}\n${isLayerRow ? "Click: expand tickers below · click bar: toggle on line chart" : "Click: add to / remove from the line chart · double-click: open"}`}
        onClick={() => (isLayerRow ? toggleInlineLayer(x.ref) : toggle(x.key))}
        onDoubleClick={() => open(x)}
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(130px, 34%) 1fr auto 64px",
          alignItems: "center",
          gap: 8,
          padding: "2px 0",
          cursor: "pointer",
          background: isExpanded || onLine ? A.bgHover : "transparent",
          borderRadius: 3,
        }}
      >
        <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 11, color: A.text, display: "flex", alignItems: "center", gap: 4 }}>
          {isLayerRow && (
            <span style={{ color: isExpanded ? statusColor(x.st, A) : A.textMuted, fontSize: 10, fontFamily: MONO, flexShrink: 0 }}>
              {isExpanded ? "▾" : "▸"}
            </span>
          )}
          {onLine && <span style={{ display: "inline-block", width: 7, height: 7, borderRadius: 2, flexShrink: 0, background: hues[lineKeys.indexOf(x.key)] }} />}
          <span
            title={qm.hint}
            style={{
              fontSize: 9,
              fontWeight: 700,
              fontFamily: MONO,
              color: qc,
              border: `1px solid ${qc}66`,
              borderRadius: 3,
              padding: "0 3px",
              lineHeight: 1.35,
              flexShrink: 0,
            }}
          >
            {qm.short}
          </span>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
            {x.name}{" "}
            {group === "layers" && <span style={{ color: A.textMuted, fontSize: 10 }}>{x.sub}</span>}
          </span>
          {x.streak >= 5 && (
            <span
              title={`Leading streak: ${x.streak} consecutive sessions${x.persist != null ? ` · ${Math.round(x.persist)}% quarter persistence` : ""}`}
              style={{ fontSize: 9, fontFamily: MONO, color: A.green, opacity: 0.85, flexShrink: 0 }}
            >
              {x.streak}d
            </span>
          )}
        </div>
        <div
          onClick={isLayerRow ? (e) => { e.stopPropagation(); toggle(x.key); } : undefined}
          title={isLayerRow ? "Click bar to toggle on history line chart" : undefined}
          style={{ position: "relative", height: 14 }}
        >
          <div style={{ position: "absolute", left: "50%", top: -2, bottom: -2, width: 1, background: A.border }} />
          <div
            style={{
              position: "absolute",
              top: 2,
              height: 10,
              background: up ? A.green : A.red,
              left: up ? "50%" : `${50 - w}%`,
              width: `${Math.max(w, 0.6)}%`,
              borderRadius: up ? "0 4px 4px 0" : "4px 0 0 4px",
            }}
          />
        </div>
        <div
          className="tp-hide-sm"
          title={`${velTip}${metaTip ? ` · ${metaTip}` : ""}`}
          style={{
            fontSize: 10,
            fontFamily: MONO,
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
            color: A.textMuted,
            display: "flex",
            alignItems: "center",
            gap: 4,
          }}
        >
          <span style={{ color: velTone(x.rsDay), minWidth: 32, textAlign: "right" }}>{fmtSigned(x.rsDay)}</span>
          <span style={{ opacity: 0.35 }}>/</span>
          <span style={{ color: velTone(x.rsWk), minWidth: 34, textAlign: "right", fontWeight: 600 }}>{fmtSigned(x.rsWk)}</span>
          <span style={{ opacity: 0.35 }}>/</span>
          <span style={{ color: velTone(x.rsMth), minWidth: 36, textAlign: "right" }}>{fmtSigned(x.rsMth)}</span>
          {x.persist != null && (
            <span
              title={`Quarter persistence: ${Math.round(x.persist)}%${x.dshift != null ? ` · dShift ${fmtSigned(x.dshift)}` : ""}`}
              style={{ color: x.persist >= 50 ? A.green : A.textMuted, fontSize: 9.5, minWidth: 26, textAlign: "right" }}
            >
              {Math.round(x.persist)}%
            </span>
          )}
        </div>
        <div style={{ fontSize: 11, textAlign: "right", fontFamily: MONO, fontVariantNumeric: "tabular-nums", color: A.textDim, whiteSpace: "nowrap" }}>
          <span style={{ color: A.text, fontWeight: 700 }}>{up ? "+" : ""}{Math.round(x.d)}</span>{" "}
          <span style={{ color: A.textMuted }}>→{Math.round(x.now)}{unit}</span>
        </div>
      </div>
      {isExpanded && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            margin: "4px 0 8px",
            padding: "8px 10px 10px 12px",
            background: A.bg,
            border: `1px solid ${A.border}`,
            borderLeft: `3px solid ${statusColor(x.st, A)}`,
            borderRadius: 6,
          }}
        >
          <LayerMembers
            A={A}
            layer={x.ref}
            tickers={members?.[x.ref.key] || (x.ref.holds || []).map((h) => h.t)}
            stockMap={stockMap}
            onTicker={onTicker}
            chartTicker={chartTicker}
            maxHeight={320}
            onClose={() => setExpandedLayerKey(null)}
          />
        </div>
      )}
      </div>
    );
  };

  // ── line chart (SVG, 0-100 scale) ──
  const W = 640, H = 200, padL = 28, padR = 120, padT = 8, padB = 20;
  const n = Math.max(...lineItems.map((x) => (x.hist || []).length), 2);
  const X = (i) => padL + (i / (n - 1)) * (W - padL - padR);
  const Y = (v) => padT + (1 - v / 100) * (H - padT - padB);
  const path = (h) => (h || []).map((v, i) => (v == null ? null : `${X(i)},${Y(v)}`)).filter(Boolean).map((p, i) => (i ? "L" : "M") + p).join(" ");
  const rawDates = breadthOn && lb?.dates ? lb.dates : (dates || []);
  const sd = rawDates.slice(-n);
  // de-collide end labels
  const ends = lineItems.map((x, i) => ({ i, y: Y([...(x.hist || [])].reverse().find((v) => v != null) ?? 0) })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 11) ends[k].y = ends[k - 1].y + 11;
  const endY = Object.fromEntries(ends.map((e) => [e.i, e.y]));

  return (
    <div>
      {/* Top view switcher: Strongest Layers (100->0 live Layer RS) vs Rotating In / Out */}
      <div style={{ display: "flex", gap: 6, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", marginBottom: 10, paddingBottom: 8, borderBottom: `1px solid ${A.border}` }}>
        <div style={{ display: "inline-flex", gap: 5, alignItems: "center", flexWrap: "wrap" }}>
          <Pill
            on={viewMode === "strongest"}
            accent="#fbbf24"
            onClick={() => setMode("strongest")}
            title={`All ${(layers || []).length} ThemePulse layers ranked 100→0 by live Layer RS`}
          >
            Strongest Layers ({(layers || []).length})
          </Pill>
          <Pill
            on={viewMode === "flow"}
            accent={A.cyan || A.blue}
            onClick={() => setMode("flow")}
            title="Diverging 1D / 1W / 1M breadth & RS rank rotation bars + 20-session history chart"
          >
            Rotating In / Out
          </Pill>
        </div>
        <span style={{ fontSize: 10.5, color: A.textMuted }}>
          {viewMode === "strongest"
            ? `All ${(layers || []).length} ThemePulse layers ranked 100→0 by live Layer RS · click any layer to expand its tickers`
            : "Click a layer row to expand its tickers · click a bar to compare on the chart"}
        </span>
      </div>

      {viewMode === "strongest" ? (
        <div>
          <div style={{ display: "flex", gap: 5, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
            {LAYER_STATUS_TABS.map(([k, lbl]) => {
              const acc = k === "all" ? A.text : statusColor(k, A);
              return (
                <Pill
                  key={k}
                  on={statusFilter === k}
                  accent={acc}
                  onClick={() => setStatusFilter(k)}
                  title={k === "all" ? "Show all layers ranked 100→0 by live Layer RS" : STATUS[k]?.hint}
                >
                  {lbl} {statusCounts[k] ?? 0}
                </Pill>
              );
            })}
            <Pill
              on={noHealth}
              accent="#f472b6"
              onClick={toggleNoHealth}
              title="Hide Healthcare layers (Biotech, Pharma, MedTech, Providers)"
            >
              No Health
            </Pill>
            {!theme && themeChoices.length > 0 && (
              <select
                aria-label="Filter by theme"
                value={themePick}
                onChange={(e) => setThemePick(e.target.value)}
                style={{
                  background: A.bg,
                  color: themePick ? A.text : A.textDim,
                  border: `1px solid ${themePick ? (A.cyan || A.border) : A.border}`,
                  borderRadius: 4,
                  padding: "2px 6px",
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                <option value="">All Themes ({themeChoices.length})</option>
                {themeChoices.map(([tName, cnt]) => (
                  <option key={tName} value={tName}>{tName} ({cnt})</option>
                ))}
              </select>
            )}
            <input
              type="search"
              value={layerQuery}
              onChange={(e) => setLayerQuery(e.target.value)}
              placeholder="Search layer, theme, or ticker…"
              aria-label="Search layer, theme, or ticker"
              style={{
                marginLeft: "auto",
                minWidth: 185,
                background: A.bg,
                color: A.text,
                border: `1px solid ${A.border}`,
                borderRadius: 4,
                padding: "3px 8px",
                fontSize: 11,
                fontFamily: MONO,
                outline: "none",
              }}
            />
          </div>
          <LayerTable
            rows={strongestRows}
            A={A}
            onTicker={onTicker}
            chartTicker={chartTicker}
            stockMap={stockMap}
            showPeak={statusFilter === "weak" || statusFilter === "brk"}
            members={members}
            expanded={expandedLayerKey}
            onToggle={toggleInlineLayer}
            sort={layerSort}
            onSort={setLayerSort}
            inlineExpand
            maxHeight={expandedLayerKey ? 720 : 620}
          />
        </div>
      ) : (
      <>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginBottom: 6 }}>
        <span style={{ fontSize: 10, color: A.textMuted }}>Measure</span>
        {[
          ["50", "% > 50d", "5-session EMA smoothed % of members above 50-day SMA"],
          ["20", "% > 20d", "5-session EMA smoothed % of members above 20-day SMA"],
          ["200", "% > 200d", "5-session EMA smoothed % of members above 200-day SMA"],
          ["rs", "RS Rank", "Raw 0–100 layer/theme RS rank"],
        ].map(([k, l, tip]) => (
          <Pill key={k} on={measure === k} onClick={() => setM(k)} title={tip}>{l}</Pill>
        ))}
        <span style={{ width: 6 }} />
        <span style={{ fontSize: 10, color: A.textMuted }}>Over</span>
        {[["d1", "1D"], ["w1", "1W"], ["m1", "1M"]].map(([k, l]) => <Pill key={k} on={period === k} onClick={() => setP(k)}>{l}</Pill>)}
        <span style={{ width: 6 }} />
        <Pill on={group === "layers"} onClick={() => { setGroup("layers"); setPicked(null); }}>Layers</Pill>
        <Pill on={group === "themes"} onClick={() => { setGroup("themes"); setPicked(null); }}>Themes</Pill>
        <span style={{ width: 6 }} />
        <Pill on={showAll} onClick={() => setShowAll((v) => !v)} title="Show every layer, not just the 12 biggest each way">{showAll ? "Top 12" : "All"}</Pill>
        {theme && group === "layers" && <span style={{ fontSize: 10, color: A.textMuted }}>· filtered to the selected theme</span>}
      </div>

      <div style={{ display: "flex", gap: 5, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
        <span style={{ fontSize: 10, color: A.textMuted }}>Quadrant</span>
        <Pill on={quadFilter === "ALL"} onClick={() => { setQuadFilter("ALL"); setPicked(null); }}>
          All {allItems.length}
        </Pill>
        {QUAD_ORDER.map((q) => (
          <Pill
            key={q}
            on={quadFilter === q}
            accent={quadColor(q, A)}
            title={QUAD_META[q].hint}
            onClick={() => { setQuadFilter(quadFilter === q ? "ALL" : q); setPicked(null); }}
          >
            {QUAD_META[q].label} {quadCounts[q]}
          </Pill>
        ))}
        <span className="tp-hide-sm" style={{ marginLeft: "auto", fontSize: 9.5, fontFamily: MONO, color: A.textMuted }}>
          RS Vel: 1D / 1W / 1M · Persist
        </span>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 2 }}>
        <div style={{ fontSize: 10, fontWeight: 700, color: A.green, letterSpacing: 0.3, margin: "2px 0" }}>
          ROTATING IN · {breadthOn ? `${what}, pts gained` : "rank gained"} over {periodLabel}
        </div>
        {ins.length ? ins.map(Bar) : <div style={{ fontSize: 11, color: A.textMuted }}>None.</div>}
        <div style={{ fontSize: 10, fontWeight: 700, color: A.red, letterSpacing: 0.3, margin: "8px 0 2px" }}>
          ROTATING OUT · {breadthOn ? `${what}, pts lost` : "rank lost"} over {periodLabel}
        </div>
        {outs.length ? outs.map(Bar) : <div style={{ fontSize: 11, color: A.textMuted }}>None.</div>}
      </div>
      <div style={{ fontSize: 10, color: A.textMuted, margin: "6px 0 10px" }}>
        Bar = change in {what} {breadthOn ? "(5-session EMA percentage points)" : "(0–100)"} · badge = RRG quadrant (1W vs 1M RS) · click a bar to add it to the lines below · double-click a bar or click a line&apos;s name to show its stocks
      </div>

      {lineItems.length > 0 && (
        <div style={{ position: "relative" }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: A.text, marginBottom: 4 }}>
            {breadthOn ? `${what} · ` : "Rank history · "}last {n} sessions
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 4 }}>
            {lineItems.map((x, i) => (
              <span key={x.key} style={{ fontSize: 10, color: A.textDim }}>
                <span style={{ display: "inline-block", width: 10, height: 2, verticalAlign: "middle", marginRight: 4, background: hues[i] }} />
                <span onClick={() => open(x)} title={`Show the stocks in ${x.name}`} style={{ cursor: "pointer", textDecoration: "underline dotted", textUnderlineOffset: 2 }}>{x.name}</span>
                <span onClick={() => toggle(x.key)} title="Remove from the chart" style={{ cursor: "pointer", marginLeft: 3, color: A.textMuted }}>✕</span>
              </span>
            ))}
          </div>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            style={{ width: "100%", height: "auto", display: "block" }}
            onMouseMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const px = ((e.clientX - r.left) / r.width) * W;
              const i = Math.round(((px - padL) / (W - padL - padR)) * (n - 1));
              setHover(i >= 0 && i < n ? i : null);
            }}
            onMouseLeave={() => setHover(null)}
          >
            {(breadthOn ? [0, 25, 50, 75, 100] : [0, 25, 50, 75, 88, 100]).map((v) => (
              <g key={v}>
                <line
                  x1={padL}
                  x2={W - padR}
                  y1={Y(v)}
                  y2={Y(v)}
                  stroke={v === 88 ? A.green : A.border}
                  strokeOpacity={v === 88 ? 0.5 : 1}
                  strokeDasharray={v === 88 ? "3 3" : undefined}
                  strokeWidth={1}
                />
                <text x={padL - 4} y={Y(v) + 3} fontSize="9" textAnchor="end" fill={A.textMuted}>{v}</text>
              </g>
            ))}
            {!breadthOn && <text x={W - padR + 2} y={Y(88) - 2} fontSize="8" fill={A.textMuted}>lead ≥ 88</text>}
            {sd[0] && <text x={padL} y={H - 4} fontSize="9" fill={A.textMuted}>{sd[0]}</text>}
            {sd[n - 1] && <text x={W - padR} y={H - 4} fontSize="9" textAnchor="end" fill={A.textMuted}>{sd[n - 1]}</text>}
            {lineItems.map((x, i) => (
              <g key={x.key}>
                <path d={path(x.hist)} fill="none" stroke={hues[i]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                <text
                  x={W - padR + 6}
                  y={endY[i] + 3}
                  fontSize="10"
                  fill={A.textDim}
                  onClick={() => open(x)}
                  style={{ cursor: "pointer", textDecoration: "underline dotted" }}
                >
                  <title>{`Show the stocks in ${x.name}`}</title>
                  <tspan fill={hues[i]}>●</tspan> {x.name.length > 16 ? x.name.slice(0, 15) + "…" : x.name} {Math.round(x.now)}{unit}
                </text>
              </g>
            ))}
            {hover != null && (
              <g>
                <line x1={X(hover)} x2={X(hover)} y1={padT} y2={H - padB} stroke={A.textMuted} strokeWidth={1} />
                {lineItems.map((x, i) => x.hist?.[hover] != null && (
                  <circle key={x.key} cx={X(hover)} cy={Y(x.hist[hover])} r={4} fill={hues[i]} stroke={A.bgCard} strokeWidth={2} />
                ))}
              </g>
            )}
          </svg>
          {hover != null && (
            <div
              style={{
                position: "absolute",
                top: 40,
                left: `${Math.min(70, (X(hover) / W) * 100 + 2)}%`,
                background: A.bgCard,
                border: `1px solid ${A.border}`,
                borderRadius: 6,
                padding: "5px 8px",
                fontSize: 10,
                color: A.text,
                pointerEvents: "none",
                whiteSpace: "nowrap",
                boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
              }}
            >
              <div style={{ color: A.textMuted, marginBottom: 2 }}>{sd[hover]}</div>
              {lineItems.map((x, i) => (
                <div key={x.key}>
                  <span style={{ color: hues[i] }}>●</span> {x.name}{" "}
                  <b>{x.hist?.[hover] != null ? `${Math.round(x.hist[hover])}${unit}` : "—"}</b>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      </>
      )}
    </div>
  );
}

export default RotationView;
