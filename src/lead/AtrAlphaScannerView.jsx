// Universe-wide ATR Alpha & Group Leader vs Weak Scanner View.
// Pairs compact sortable table with 1-click live Multi-Chart Wall (GroupAtrWall)
// hydrated via ohlcStore.fetchBatch for exact Wilder ATR(14) & 1M/3M/6M/12M lows.

import { useEffect, useMemo, useState } from "react";
import { ohlcStore } from "../ohlcStore.js";
import {
  ATR_LOOKBACKS,
  ATR_SCAN_MODES,
  rankGroupAtrStrength,
} from "./atrStrengthMath.js";
import GroupAtrWall from "./GroupAtrWall.jsx";
import {
  EarningsBadge,
  FlagButton,
  LayerLink,
  MONO,
  RslDot,
  TierMark,
  fmtDollarVol,
  td,
  th,
} from "./core.jsx";

const ATR_ACCENT = "#14b8a6";

const fmtSignedPct = (v, d = 1) =>
  v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(d)}%`;

function roleBadge(role, A) {
  if (role === "ALPHA") return { label: "👑 ALPHA", color: A.green };
  if (role === "STRONG") return { label: "STRONG", color: A.cyan || "#38bdf8" };
  if (role === "WEAK") return { label: "↓ WEAK", color: A.red };
  return { label: "INLINE", color: A.textMuted };
}

export function AtrAlphaScannerView({
  A,
  mode,
  onMode,
  lookback,
  onLookback,
  counts,
  rows,
  sort,
  onSort,
  chartTicker,
  onTicker,
  onLayer,
  stockMap,
  quotes,
  wlSet,
  onToggleWatch,
}) {
  const [viewMode, setViewMode] = useState("table"); // "table" | "wall"
  const [ohlcMap, setOhlcMap] = useState(() => new Map());
  const [ohlcLoading, setOhlcLoading] = useState(false);

  const wallTickers = useMemo(() => rows.slice(0, 24).map((r) => r.t), [rows]);
  const wallKey = useMemo(() => wallTickers.join(","), [wallTickers]);

  // Hydrate daily OHLC on demand when Chart Wall is open or non-12M lookback is inspected
  useEffect(() => {
    if (viewMode !== "wall" && lookback === "12m") return undefined;
    const syms = wallKey ? wallKey.split(",").filter(Boolean) : [];
    if (!syms.length) return undefined;

    const seeded = new Map();
    for (const tk of syms) {
      const cached = ohlcStore.getCached(tk, "1d");
      if (Array.isArray(cached) && cached.length) seeded.set(tk, cached);
    }
    setOhlcMap(seeded);

    const ac = new AbortController();
    let alive = true;
    setOhlcLoading(true);
    ohlcStore
      .fetchBatch(syms, "1d", {
        chunkSize: 24,
        concurrency: 2,
        signal: ac.signal,
        onChunk: (patch) => {
          if (!alive || !patch) return;
          setOhlcMap((prev) => {
            const next = new Map(prev);
            for (const [tk, bars] of Object.entries(patch)) {
              if (Array.isArray(bars) && bars.length) next.set(tk, bars);
            }
            return next;
          });
        },
      })
      .then((all) => {
        if (!alive || !all) return;
        setOhlcMap((prev) => {
          const next = new Map(prev);
          for (const [tk, bars] of Object.entries(all)) {
            if (Array.isArray(bars) && bars.length) next.set(tk, bars);
          }
          return next;
        });
      })
      .catch(() => { /* ignore aborts */ })
      .finally(() => {
        if (alive) setOhlcLoading(false);
      });

    return () => {
      alive = false;
      ac.abort();
    };
  }, [wallKey, viewMode, lookback]);

  // Build ranked cohort for Chart Wall using live hydrated OHLC bars
  const wallRanked = useMemo(() => {
    if (viewMode !== "wall") return null;
    const base = rankGroupAtrStrength(wallTickers, { stockMap, quotes, ohlcMap, lookback });
    // Preserve each row's true within-group role & rank from universe analysis where available
    const metaByT = new Map(rows.map((r) => [r.t, r]));
    return {
      ...base,
      rows: base.rows.map((r) => {
        const m = metaByT.get(r.t);
        return m ? { ...r, groupRank: m.groupRank, groupSize: m.groupSize, role: m.role, deltaVsMed: m.deltaVsMed } : r;
      }),
    };
  }, [viewMode, wallTickers, stockMap, quotes, ohlcMap, lookback, rows]);

  const std = (align = "left", extra) => ({ ...td(A, align), padding: "4px 5px", fontSize: 11, ...extra });
  const pc = (v) => (v == null ? A.textMuted : v >= 0 ? A.green : A.red);

  const col = (k, label, tip, align = "right") => {
    const active = sort?.k === k;
    return (
      <th
        onClick={() => onSort(k)}
        title={tip}
        style={{
          ...th(A, align),
          padding: "5px 5px",
          fontSize: 10,
          cursor: "pointer",
          userSelect: "none",
          color: active ? ATR_ACCENT : A.textMuted,
          whiteSpace: "nowrap",
        }}
      >
        {label}{active ? (sort.d === -1 ? " ↓" : " ↑") : ""}
      </th>
    );
  };

  const pillBtn = (active, color) => ({
    background: active ? `${color}20` : "transparent",
    border: `1px solid ${active ? color : A.border}`,
    color: active ? color : A.textDim,
    borderRadius: 6,
    padding: "3px 8px",
    fontSize: 10.5,
    fontFamily: MONO,
    fontWeight: active ? 800 : 600,
    cursor: "pointer",
    whiteSpace: "nowrap",
  });

  return (
    <div>
      {/* Sub-modes + Lookback + Table/Chart Wall switcher */}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6, marginBottom: 8 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
          {ATR_SCAN_MODES.map(([k, label, tip]) => {
            const active = mode === k;
            const colAcc = k === "weak" ? A.red : k === "power" ? "#fbbf24" : k === "bluedot" ? "#38bdf8" : ATR_ACCENT;
            return (
              <button
                key={k}
                type="button"
                onClick={() => onMode(k)}
                title={tip}
                style={{
                  ...pillBtn(active, colAcc),
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
              >
                <span>{label}</span>
                <span style={{ fontSize: 10, opacity: 0.8 }}>{counts?.[k] ?? 0}</span>
              </button>
            );
          })}
        </div>

        <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
          <span style={{ fontSize: 9.5, fontFamily: MONO, color: A.textMuted, fontWeight: 700 }}>LOW</span>
          {ATR_LOOKBACKS.map(([id, label]) => (
            <button key={id} type="button" onClick={() => onLookback(id)} style={pillBtn(lookback === id, A.green)}>
              {label}
            </button>
          ))}
          <span style={{ color: A.border, margin: "0 2px" }}>|</span>
          <button type="button" onClick={() => setViewMode("table")} style={pillBtn(viewMode === "table", A.cyan || "#38bdf8")}>
            Table
          </button>
          <button
            type="button"
            onClick={() => setViewMode("wall")}
            title="Inspect top 24 filtered hits as a live interactive Multi-Chart Wall (candlesticks, EMA20/SMA50, ATR rise ruler)"
            style={pillBtn(viewMode === "wall", A.green)}
          >
            📊 Chart Wall ({Math.min(24, rows.length)})
          </button>
        </div>
      </div>

      {viewMode === "wall" && wallRanked ? (
        <GroupAtrWall
          A={A}
          title={`ATR Alpha · ${mode.toUpperCase()} (${lookback.toUpperCase()})`}
          ranked={wallRanked}
          lookback={lookback}
          onLookback={onLookback}
          loading={ohlcLoading}
          chartTicker={chartTicker}
          onTicker={onTicker}
          wlSet={wlSet}
          onToggleWatch={onToggleWatch}
          defaultCols={3}
          maxCards={24}
        />
      ) : !rows.length ? (
        <div style={{ fontSize: 11, color: A.textMuted, padding: "8px 2px" }}>
          No stocks match this ATR Alpha filter right now.
        </div>
      ) : (
        <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 280px)", overflowY: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
              <tr>
                {col("t", "Ticker", "Ticker symbol (● = RS Blue Dot 52wH)", "left")}
                <th style={{ ...th(A, "left"), padding: "5px 5px", fontSize: 10 }}>Role</th>
                {col("atrAboveLow", `ATR↑${lookback.toUpperCase()}`, `ATR multiples above ${lookback.toUpperCase()} low`)}
                {col("deltaVsMed", "vs Med", "ATR difference vs its own chain-layer median (positive = Group Alpha, negative = Weak peer)")}
                {col("atrBelowHigh", "ATR↓Hi", `ATR multiples below ${lookback.toUpperCase()} high (lower = tighter to highs)`)}
                {col("groupRank", "Grp #", "Rank inside its chain layer by ATR↑Low")}
                {col("groupPctAbove50d", "Grp >50d", "Broad group participation: % of peers above 50d SMA + count of RS 🔵 peers")}
                {col("chg", "Chg%")}
                {col("rs", "RS")}
                {col("adr", "ADR")}
                {col("off52", "52wH")}
                {col("dv", "$Vol")}
                {col("layer", "Layer", "Chain layer", "left")}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 120).map((r) => {
                const s = r.stock || stockMap?.[r.t];
                const isSel = chartTicker === r.t;
                const inWl = wlSet?.has?.(r.t);
                const rb = roleBadge(r.role, A);
                const atrCol = r.role === "ALPHA" ? A.green : r.role === "WEAK" ? A.red : ATR_ACCENT;

                return (
                  <tr
                    key={r.t}
                    data-nav={r.t}
                    className={isSel ? "tp-click-row tp-row-active" : "tp-click-row"}
                    onClick={() => onTicker?.(r.t)}
                    style={{
                      cursor: "pointer",
                      background: isSel ? A.bgHover : "transparent",
                      boxShadow: isSel ? `inset 2px 0 0 ${ATR_ACCENT}` : "none",
                    }}
                  >
                    <td style={std("left", { whiteSpace: "nowrap" })}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleWatch?.(r.t);
                          }}
                          style={{
                            background: inWl ? `${A.cyan || "#38bdf8"}1c` : "transparent",
                            border: `1px solid ${inWl ? `${A.cyan || "#38bdf8"}66` : "transparent"}`,
                            color: inWl ? (A.cyan || "#38bdf8") : A.textMuted,
                            borderRadius: 3,
                            padding: "0 3px",
                            fontSize: 9,
                            fontWeight: inWl ? 800 : 600,
                            fontFamily: MONO,
                            lineHeight: "13px",
                            cursor: "pointer",
                            opacity: inWl ? 1 : 0.45,
                          }}
                        >
                          {inWl ? "W" : "+W"}
                        </button>
                        <FlagButton t={r.t} A={A} />
                        <span style={{ fontFamily: MONO, fontWeight: 700, color: isSel ? ATR_ACCENT : A.text }}>
                          {r.t}
                        </span>
                        <TierMark t={r.t} A={A} />
                        <RslDot tip={r.blueDotTip} A={A} />
                        <EarningsBadge s={s} A={A} />
                      </div>
                    </td>
                    <td style={std("left", { whiteSpace: "nowrap" })}>
                      <span
                        style={{
                          fontFamily: MONO,
                          fontSize: 9,
                          fontWeight: 800,
                          padding: "1px 5px",
                          borderRadius: 3,
                          color: rb.color,
                          background: `${rb.color}1c`,
                          border: `1px solid ${rb.color}55`,
                        }}
                      >
                        {rb.label}
                      </span>
                    </td>
                    <td style={std("right", { fontFamily: MONO, fontWeight: 800, color: atrCol })}>
                      {r.atrAboveLow.toFixed(2)}{r.isProxy ? "~" : ""}
                    </td>
                    <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: (r.deltaVsMed ?? 0) >= 0 ? A.green : A.red })}>
                      {r.deltaVsMed != null ? `${r.deltaVsMed >= 0 ? "+" : ""}${r.deltaVsMed.toFixed(1)}` : "—"}
                    </td>
                    <td style={std("right", { fontFamily: MONO, color: (r.atrBelowHigh ?? 99) <= 1.5 ? A.green : (r.atrBelowHigh ?? 0) >= 4 ? A.red : A.textDim })}>
                      {r.atrBelowHigh != null ? `-${r.atrBelowHigh.toFixed(1)}` : "—"}
                    </td>
                    <td style={std("right", { fontFamily: MONO, color: r.groupRank === 1 ? A.green : A.textMuted })}>
                      {r.groupRank != null ? `#${r.groupRank}/${r.groupSize}` : "PIN"}
                    </td>
                    <td
                      title={`Broad group participation: ${r.groupPctAbove50d ?? "—"}% >50d SMA · ${r.groupPctAbove3Atr ?? "—"}% ≥3 ATR above low · ${r.groupBlueDotCount ?? 0} RS 🔵 peers`}
                      style={std("right", { fontFamily: MONO, whiteSpace: "nowrap", color: (r.groupPctAbove50d ?? 0) >= 60 ? A.green : A.textDim })}
                    >
                      {r.groupPctAbove50d != null ? `${r.groupPctAbove50d}%` : "—"}
                      {(r.groupBlueDotCount ?? 0) > 0 && (
                        <span style={{ color: A.blue || "#3b82f6", marginLeft: 3, fontWeight: 700 }}>
                          ●{r.groupBlueDotCount}
                        </span>
                      )}
                    </td>
                    <td style={std("right", { fontFamily: MONO, fontWeight: 600, color: pc(r.chg) })}>
                      {fmtSignedPct(r.chg)}
                    </td>
                    <td style={std("right", { fontFamily: MONO, fontWeight: (r.rs ?? 0) >= 90 ? 700 : 500, color: (r.rs ?? 0) >= 95 ? "#fbbf24" : A.text })}>
                      {r.rs ?? "—"}
                    </td>
                    <td style={std("right", { fontFamily: MONO, color: A.textDim })}>
                      {r.adr != null ? `${r.adr.toFixed(1)}%` : "—"}
                    </td>
                    <td style={std("right", { fontFamily: MONO, color: (r.off52 ?? -99) >= -10 ? A.green : A.textDim })}>
                      {fmtSignedPct(r.off52, 0)}
                    </td>
                    <td style={std("right", { fontFamily: MONO, color: A.textMuted })}>
                      {fmtDollarVol(r.dv)}
                    </td>
                    <td style={std("left", { maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}>
                      <LayerLink t={r.t} name={r.layer} st={r.layerSt} onLayer={onLayer} A={A} />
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

export default AtrAlphaScannerView;
