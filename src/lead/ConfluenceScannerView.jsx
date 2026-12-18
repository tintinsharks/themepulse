// ThemePulse Dual-Engine Confluence Scanner view:
// Intersects Theme & Layer Tail-Wind (Leading/Emerging · Druckenmiller ROC² ·
// Surging Layer Flow · Theme Clustering) with Breakout & Setup Engine
// (★ Go-To · Zanger/Stockbee/Qullamaggie BO · Tight Base 2DT · Early · Pullback · A+ Grade).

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
import { CONFLUENCE_MODES } from "./confluenceMath.js";
import { getBlueDotInfo } from "./atrStrengthMath.js";
import { VCS_COLORS } from "./vcsMath.js";

const CONF_ACCENT = "#10b981";

const fmtSignedPct = (v, d = 1) =>
  v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(d)}%`;

function toneColor(tone, A) {
  if (tone === "green") return A.green;
  if (tone === "amber") return "#fbbf24";
  if (tone === "cyan") return A.cyan || "#38bdf8";
  if (tone === "red") return A.red;
  return A.textMuted;
}

function signalStyle(sig, A) {
  if (sig?.id === "vcs_bo") {
    return {
      color: VCS_COLORS.high,
      bg: `${VCS_COLORS.high}26`,
      border: `${VCS_COLORS.high}88`,
    };
  }
  if (sig?.id === "vcs80") {
    return {
      color: VCS_COLORS.high,
      bg: `${VCS_COLORS.high}1d`,
      border: `${VCS_COLORS.high}66`,
    };
  }
  if (sig?.id === "vcs60") {
    return {
      color: VCS_COLORS.low,
      bg: `${VCS_COLORS.low}22`,
      border: `${VCS_COLORS.low}77`,
    };
  }
  const color = toneColor(sig?.tone, A);
  return {
    color,
    bg: `${color}1d`,
    border: `${color}55`,
  };
}

function convictionColor(conviction, A) {
  if (conviction === "APEX") return A.green;
  if (conviction === "HIGH") return "#fbbf24";
  return A.cyan || "#38bdf8";
}

function Pill({ label, color, bg, border, title }) {
  return (
    <span
      title={title}
      style={{
        display: "inline-block",
        padding: "0.5px 4.5px",
        borderRadius: 3,
        fontSize: 9,
        fontWeight: 800,
        fontFamily: MONO,
        color,
        background: bg || `${color}1d`,
        border: `1px solid ${border || `${color}55`}`,
        whiteSpace: "nowrap",
      }}
    >
      {label}
    </span>
  );
}

function ToggleChip({ active, onClick, label, title, accent, A }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      style={{
        background: active ? `${accent}1f` : "transparent",
        border: `1px solid ${active ? accent : A.border}`,
        color: active ? accent : A.textMuted,
        borderRadius: 6,
        padding: "2.5px 8px",
        fontSize: 10.5,
        fontFamily: MONO,
        fontWeight: active ? 700 : 600,
        cursor: "pointer",
        whiteSpace: "nowrap",
      }}
    >
      {active ? `✓ ${label}` : label}
    </button>
  );
}

export function ConfluenceScannerView({
  A,
  mode,
  onMode,
  counts,
  rows,
  clusters = [],
  activeCluster,
  onSelectCluster,
  opts,
  setOpts,
  sort,
  onSort,
  chartTicker,
  onTicker,
  onLayer,
  stockMap,
  wlSet,
  onToggleWatch,
}) {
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
          color: active ? CONF_ACCENT : A.textMuted,
          whiteSpace: "nowrap",
        }}
      >
        {label}{active ? (sort.d === -1 ? " ↓" : " ↑") : ""}
      </th>
    );
  };

  return (
    <div>
      {/* Sub-mode tabs + guardrail toggles */}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6, marginBottom: 8 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
          {CONFLUENCE_MODES.map(([k, label, tip]) => {
            const active = mode === k;
            const n = counts?.[k] ?? 0;
            return (
              <button
                key={k}
                type="button"
                onClick={() => onMode(k)}
                title={tip}
                style={{
                  background: active ? `${CONF_ACCENT}20` : "transparent",
                  border: `1px solid ${active ? CONF_ACCENT : A.border}`,
                  color: active ? CONF_ACCENT : A.textDim,
                  borderRadius: 6,
                  padding: "3px 9px",
                  fontSize: 11,
                  fontWeight: active ? 700 : 600,
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
              >
                <span>{label}</span>
                <span style={{ fontFamily: MONO, fontSize: 10, color: active ? CONF_ACCENT : A.textMuted }}>
                  {n}
                </span>
              </button>
            );
          })}
          {(counts?.vcsCritical ?? 0) > 0 && (
            <span
              title={`${counts.vcsCritical} confluence row${counts.vcsCritical === 1 ? "" : "s"} in Critical VCS compression (≥ 80)`}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "2.5px 7px",
                borderRadius: 6,
                fontSize: 10,
                fontFamily: MONO,
                fontWeight: 700,
                color: VCS_COLORS.high,
                background: `${VCS_COLORS.high}1a`,
                border: `1px solid ${VCS_COLORS.high}66`,
                whiteSpace: "nowrap",
              }}
            >
              <span>🗜 VCS 80+</span>
              <span>{counts.vcsCritical}</span>
            </span>
          )}
        </div>
        <div style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
          <ToggleChip
            active={Boolean(opts?.excludeRollover)}
            onClick={() => setOpts((p) => ({ ...p, excludeRollover: !p.excludeRollover }))}
            label={`No ROC²↘${counts?.rolloverExcluded ? ` (${counts.rolloverExcluded})` : ""}`}
            title="Filter out stocks inside rolling-over / accelerating-down Druckenmiller ROC² layers (≤ -15)"
            accent={CONF_ACCENT}
            A={A}
          />
          <ToggleChip
            active={Boolean(opts?.noHealth)}
            onClick={() => setOpts((p) => ({ ...p, noHealth: !p.noHealth }))}
            label="No Health/Bio"
            title="Exclude Biotech / Healthcare names"
            accent="#fbbf24"
            A={A}
          />
        </div>
      </div>

      {/* Top Confluence Theme/Layer Clusters strip */}
      {clusters.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 5, marginBottom: 8 }}>
          <span style={{ fontSize: 9.5, fontWeight: 700, color: A.textMuted, letterSpacing: 0.4, marginRight: 2 }}>
            HOT CLUSTERS
          </span>
          {clusters.slice(0, 6).map((c) => {
            const active = activeCluster === c.key;
            const rocMark = c.roc2Regime === "inflect" ? "↗" : c.roc2Regime === "accel" ? "+" : "";
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => onSelectCluster(active ? null : c.key)}
                title={`${c.theme} · ${c.layer} — ${c.count} dual-engine setups (${c.apexCount} APEX, ${c.boCount} BO, avg ${c.avgScore}). Tickers: ${c.tickers.join(", ")}. Click to filter.`}
                style={{
                  background: active ? `${CONF_ACCENT}24` : A.bgHover,
                  border: `1px solid ${active ? CONF_ACCENT : A.border}`,
                  color: active ? CONF_ACCENT : A.text,
                  borderRadius: 6,
                  padding: "2.5px 7px",
                  fontSize: 10,
                  fontFamily: MONO,
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <span style={{ fontWeight: 700 }}>{c.layer}</span>
                {rocMark && <span style={{ color: A.green, fontWeight: 800 }}>{rocMark}</span>}
                <span style={{ color: A.textMuted }}>×{c.count}</span>
                {c.apexCount > 0 && (
                  <span style={{ color: A.green, fontWeight: 800, fontSize: 9.5 }}>{c.apexCount}★</span>
                )}
              </button>
            );
          })}
          {activeCluster && (
            <button
              type="button"
              onClick={() => onSelectCluster(null)}
              style={{
                background: "transparent",
                border: "none",
                color: A.textMuted,
                fontSize: 10,
                cursor: "pointer",
                textDecoration: "underline",
              }}
            >
              clear cluster
            </button>
          )}
        </div>
      )}

      {/* Results table */}
      {!rows.length ? (
        <div style={{ fontSize: 11, color: A.textMuted, padding: "8px 2px" }}>
          No stocks match this confluence mode right now.
        </div>
      ) : (
        <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 300px)", overflowY: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
              <tr>
                {col("t", "Ticker", "Ticker symbol", "left")}
                {col("score", "Conf", "Confluence score (0–100) = Theme Tail-Wind (0–45) + Breakout/Setup (0–55)", "left")}
                <th style={{ ...th(A, "left"), padding: "5px 5px", fontSize: 10, whiteSpace: "nowrap" }}>Theme &amp; Layer Tail-Wind</th>
                <th style={{ ...th(A, "left"), padding: "5px 5px", fontSize: 10, whiteSpace: "nowrap" }}>Breakout &amp; Setup Engine</th>
                {col("chg", "Chg%")}
                {col("zvr", "ZVR", "Zanger Volume Ratio vs 10d intraday profile (falls back to EOD RVol)")}
                {col("cr", "CR", "Closing Range % (≥70% institutional close)")}
                {col("rs", "RS", "Relative Strength 1–99")}
                {col("adr", "ADR", "20-day Average Daily Range %")}
                {col("off52", "52wH", "Distance from 52-week high")}
                {col("dv", "$Vol", "Dollar volume")}
                {col("layer", "Layer", "Primary chain layer", "left")}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const s = r.stock || stockMap?.[r.t];
                const isSelected = chartTicker === r.t;
                const inWl = wlSet?.has?.(r.t);
                const convCol = convictionColor(r.conviction, A);
                const twSigs = r.signals.filter((sig) => sig.group === "tailwind");
                const suSigs = r.signals.filter((sig) => sig.group === "setup");

                return (
                  <tr
                    key={r.t}
                    data-nav={r.t}
                    className={isSelected ? "tp-click-row tp-row-active" : "tp-click-row"}
                    onClick={() => onTicker?.(r.t)}
                    style={{
                      cursor: "pointer",
                      background: isSelected ? A.bgHover : "transparent",
                      boxShadow: isSelected ? `inset 2px 0 0 ${CONF_ACCENT}` : "none",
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
                          title={inWl ? `Remove ${r.t} from Watchlist` : `Add ${r.t} to Watchlist`}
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
                        <span style={{ fontFamily: MONO, fontWeight: 700, color: isSelected ? CONF_ACCENT : A.text }}>
                          {r.t}
                        </span>
                        <TierMark t={r.t} A={A} />
                        <RslDot tip={getBlueDotInfo(s).tip} A={A} />
                        <EarningsBadge s={s} A={A} />
                      </div>
                    </td>

                    <td style={std("left", { whiteSpace: "nowrap" })}>
                      <div
                        title={`Score ${r.score}/100 · Tail-Wind ${r.tailwindPts}/45 (${r.tailwindCount} sigs) + Setup ${r.setupPts}/55 (${r.setupCount} sigs)`}
                        style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
                      >
                        <Pill label={r.conviction} color={convCol} />
                        <span style={{ fontFamily: MONO, fontWeight: 800, color: convCol, minWidth: 20 }}>
                          {r.score}
                        </span>
                        <span style={{ fontFamily: MONO, fontSize: 9.5, color: A.textMuted }}>
                          {r.tailwindPts}+{r.setupPts}
                        </span>
                      </div>
                    </td>

                    <td style={std("left")}>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 3 }}>
                        {twSigs.length ? twSigs.map((sig) => (
                          <Pill key={sig.id} label={sig.label} color={toneColor(sig.tone, A)} title={sig.tip} />
                        )) : <span style={{ color: A.textMuted, fontSize: 10 }}>—</span>}
                      </div>
                    </td>

                    <td style={std("left")}>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 3 }}>
                        {suSigs.length ? suSigs.map((sig) => {
                          const st = signalStyle(sig, A);
                          return (
                            <Pill
                              key={sig.id}
                              label={sig.label}
                              color={st.color}
                              bg={st.bg}
                              border={st.border}
                              title={sig.tip}
                            />
                          );
                        }) : <span style={{ color: A.textMuted, fontSize: 10 }}>—</span>}
                      </div>
                    </td>

                    <td style={std("right", { fontFamily: MONO, fontWeight: 600, color: pc(r.chg) })}>
                      {fmtSignedPct(r.chg)}
                    </td>
                    <td style={std("right", { fontFamily: MONO, color: (r.zvr ?? 0) >= 1.5 ? A.green : A.textDim })}>
                      {r.zvr != null && Number.isFinite(r.zvr) ? `${r.zvr.toFixed(1)}x` : "—"}
                    </td>
                    <td style={std("right", { fontFamily: MONO, color: (r.cr ?? 0) >= 70 ? A.green : A.textDim })}>
                      {r.cr != null ? `${Math.round(r.cr)}%` : "—"}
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
                      <LayerLink
                        t={r.t}
                        name={r.layer}
                        st={r.layerSt}
                        onLayer={onLayer}
                        A={A}
                      />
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

export default ConfluenceScannerView;
