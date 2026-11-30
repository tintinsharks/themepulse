// O'Neil CAN SLIM 6-mode Scanner view:
//   C+A Leaders · New IPOs · S · Supply · Top-3 Groups · 1B/2B Bases · Vol % Rise
// Clean, compact, sortable tables with live quote overlay, Flag/Watch/+W, and Copy TV sync.

import {
  EarningsBadge,
  FlagButton,
  LayerLink,
  MONO,
  RslDot,
  TierMark,
  td,
  th,
} from "./core.jsx";
import { ONEIL_MODES } from "./oneilMath.js";

const ONEIL_ACCENT = "#f59e0b";

const fmtSignedPct = (v, d = 1) =>
  v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(d)}%`;

const fmtIntPct = (v) =>
  v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${Math.round(v)}%`;

function stageColor(stage, A) {
  if (stage === "1B") return A.green;
  if (stage === "2B") return A.cyan || "#38bdf8";
  if (stage === "3B") return "#fbbf24";
  return A.red;
}

function Pill({ label, color, title }) {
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
        background: `${color}1f`,
        border: `1px solid ${color}55`,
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

export function OneilScannerView({
  A,
  mode,
  onMode,
  modeCounts,
  rows,
  decelExcluded = 0,
  washOverGroups = 0,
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
    const active = sort.k === k;
    return (
      <th
        key={k}
        title={tip}
        onClick={() => onSort(k)}
        style={{
          ...th(A, align),
          cursor: "pointer",
          userSelect: "none",
          color: active ? A.text : A.textMuted,
          padding: "5px 5px",
          fontSize: 10,
          whiteSpace: "nowrap",
        }}
      >
        {label}
        {active ? (sort.d === -1 ? " ↓" : " ↑") : ""}
      </th>
    );
  };

  const renderTickerCell = (r, extraBadges = null) => {
    const on = chartTicker === r.t;
    const isWatch = wlSet?.has(r.t);
    return (
      <td style={std()}>
        <div style={{ display: "flex", alignItems: "center", gap: 3, flexWrap: "nowrap" }}>
          <FlagButton t={r.t} A={A} />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleWatch?.(r.t);
            }}
            title={isWatch ? `In Watchlist — click to remove ${r.t}` : `Add ${r.t} to Watchlist`}
            style={{
              background: isWatch ? `${A.cyan || "#38bdf8"}1c` : "transparent",
              border: `1px solid ${isWatch ? `${A.cyan || "#38bdf8"}66` : "transparent"}`,
              color: isWatch ? (A.cyan || "#38bdf8") : A.textMuted,
              borderRadius: 3,
              padding: "0 3px",
              fontSize: 9,
              fontWeight: isWatch ? 800 : 600,
              fontFamily: MONO,
              lineHeight: "13px",
              cursor: "pointer",
              opacity: isWatch ? 1 : 0.45,
            }}
          >
            {isWatch ? "✓W" : "+W"}
          </button>
          <span style={{ color: on ? A.green : A.text, fontWeight: 700, fontFamily: MONO }}>{r.t}</span>
          <TierMark t={r.t} />
          <EarningsBadge s={stockMap?.[r.t]} />
          <RslDot tip={r.rsl} A={A} />
          {extraBadges}
        </div>
      </td>
    );
  };

  return (
    <div>
      {/* O'Neil 6-mode sub-tab strip */}
      <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap", marginBottom: 7 }}>
        {ONEIL_MODES.map(([k, label, tip]) => {
          const active = mode === k;
          const cnt = modeCounts?.[k] ?? 0;
          return (
            <button
              key={k}
              type="button"
              onClick={() => onMode(k)}
              title={tip}
              style={{
                background: active ? `${ONEIL_ACCENT}1f` : "transparent",
                border: `1px solid ${active ? ONEIL_ACCENT : A.border}`,
                color: active ? ONEIL_ACCENT : A.textDim,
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
              <span style={{ fontFamily: MONO, fontSize: 10, opacity: 0.85 }}>{cnt}</span>
            </button>
          );
        })}

        {/* Mode-specific inline precision toggles */}
        <div style={{ display: "inline-flex", alignItems: "center", gap: 5, marginLeft: "auto", flexWrap: "wrap" }}>
          {mode === "canslim" && (
            <>
              <ToggleChip
                A={A}
                accent={A.green}
                active={opts.hideDecel}
                onClick={() => setOpts((p) => ({ ...p, hideDecel: !p.hideDecel }))}
                label={`Hide 2Q Decel${decelExcluded > 0 ? ` (${decelExcluded})` : ""}`}
                title="O'Neil Rule #15: exclude stocks with two consecutive quarters of EPS deceleration"
              />
              <ToggleChip
                A={A}
                accent={A.cyan || "#38bdf8"}
                active={opts.requireAccel}
                onClick={() => setOpts((p) => ({ ...p, requireAccel: !p.requireAccel }))}
                label="EPS Accel ▲"
                title="Require Current Q EPS YoY > Prior Q EPS YoY"
              />
              <ToggleChip
                A={A}
                accent="#a78bfa"
                active={opts.requireRoe17}
                onClick={() => setOpts((p) => ({ ...p, requireRoe17: !p.requireRoe17 }))}
                label="ROE ≥17%"
                title="O'Neil Ch. 2: require Return on Equity ≥ 17%"
              />
            </>
          )}
          {mode === "supply" && (
            <ToggleChip
              A={A}
              accent={A.green}
              active={opts.excludeOverowned}
              onClick={() => setOpts((p) => ({ ...p, excludeOverowned: !p.excludeOverowned }))}
              label="Excl Overowned ≥85%"
              title="O'Neil Ch. 6: exclude crowded 'Favorite 50' stocks with ≥85% institutional ownership"
            />
          )}
          {mode === "groups" && washOverGroups > 0 && (
            <Pill
              label={`⚠ ${washOverGroups} WASH-OVER`}
              color="#fbbf24"
              title="O'Neil Ch. 18: #1 or #2 leader in these groups is cracking below 50d on distribution — watch for group wash-over"
            />
          )}
          {mode === "bases" && (
            <ToggleChip
              A={A}
              accent={A.cyan || "#38bdf8"}
              active={opts.baseOnBaseOnly}
              onClick={() => setOpts((p) => ({ ...p, baseOnBaseOnly: !p.baseOnBaseOnly }))}
              label="Base-on-Base Only"
              title="O'Neil Ch. 15: coiled springs holding tight right above a prior breakout"
            />
          )}
          {mode === "volrise" && (
            <ToggleChip
              A={A}
              accent={A.green}
              active={opts.newHighOnly}
              onClick={() => setOpts((p) => ({ ...p, newHighOnly: !p.newHighOnly }))}
              label="New 52w High Only"
              title="O'Neil Ch. 3 & 16: initial breakout to new 52w high on ≥+50% volume"
            />
          )}
        </div>
      </div>

      {!rows.length ? (
        <div style={{ fontSize: 11, color: A.textMuted, padding: "8px 2px" }}>
          No operating equities match this O&apos;Neil screen right now.
        </div>
      ) : (
        <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 295px)", overflowY: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
              {mode === "canslim" && (
                <tr>
                  {col("t", "Ticker", "Sort by ticker", "left")}
                  {col("score", "O'Neil", "Composite CAN SLIM C+A score (0–100)")}
                  {col("epsRank", "EPS Rk", "Cross-sectional EPS Rank (1–99)")}
                  {col("epsYoy", "EPS Q%", "Current quarter EPS YoY% (▲ = accelerating vs prior Q)")}
                  {col("salesYoy", "Sales%", "Current quarter Sales YoY% confirmation")}
                  {col("roePct", "ROE%", "Return on Equity (O'Neil ideal ≥ 17%)")}
                  {col("stabRank", "Stab", "5Y Earnings Stability Rank (1–99; lower = steadier, <25 ideal)")}
                  {col("stage", "Stage", "Base stage (1B/2B early vs 3B/4B+ late)")}
                  {col("rs", "RS")}
                  {col("chg", "Chg%")}
                  {col("layer", "Layer", "ThemePulse layer / industry", "left")}
                </tr>
              )}
              {mode === "ipo" && (
                <tr>
                  {col("t", "Ticker", "Sort by ticker", "left")}
                  {col("ageYears", "IPO Age", "Time since IPO (O'Neil New America: 3m–3y)")}
                  {col("score", "Score", "New America IPO base score")}
                  {col("offHigh", "52wH", "% off 52-week high")}
                  {col("baseWeeks", "BaseW", "Base duration in weeks")}
                  {col("epsYoy", "EPS Q%", "Current quarter EPS YoY%")}
                  {col("salesYoy", "Sales%", "Current quarter Sales YoY%")}
                  {col("instOwnPct", "Inst%", "Institutional ownership %")}
                  {col("rs", "RS")}
                  {col("chg", "Chg%")}
                  {col("layer", "Layer", "ThemePulse layer / industry", "left")}
                </tr>
              )}
              {mode === "supply" && (
                <tr>
                  {col("t", "Ticker", "Sort by ticker", "left")}
                  {col("score", "S-Score", "Supply & Demand composite score")}
                  {col("instOwnPct", "Inst%", "Institutional ownership (15–68% = Underowned Sweet Spot)")}
                  {col("instNetPct", "13F%", "QoQ 13F Net % share change")}
                  {col("insiderOwnPct", "Insdr%", "Insider ownership % (O'Neil entrepreneurial ≥ 10%)")}
                  {col("floatRaw", "Float", "Tradeable share float")}
                  {col("pbVol", "DryUp", "Pullback volume ratio (<0.78× = volume dry-up)")}
                  {col("udv20", "UDV", "20-day Up/Down volume ratio")}
                  {col("rs", "RS")}
                  {col("chg", "Chg%")}
                  {col("layer", "Layer", "ThemePulse layer / industry", "left")}
                </tr>
              )}
              {mode === "groups" && (
                <tr>
                  {col("t", "Ticker", "Sort by ticker", "left")}
                  {col("groupRank", "Grp Rk", "Industry Group RS Percentile (Top Quartile ≥ 75)")}
                  {col("rankInGroup", "#InGrp", "Rank inside industry by EPS Rank + RS Rank (Top 3 only)")}
                  {col("combined", "EPS+RS", "Combined O'Neil EPS Rank + RS Rank")}
                  {col("epsRank", "EPS Rk", "Cross-sectional EPS Rank (1–99)")}
                  {col("rs", "RS")}
                  {col("epsYoy", "EPS Q%", "Current quarter EPS YoY%")}
                  {col("stage", "Stage", "Base stage")}
                  {col("chg", "Chg%")}
                  {col("group", "Leading Industry", "Peer-confirmed leading industry group", "left")}
                </tr>
              )}
              {mode === "bases" && (
                <tr>
                  {col("t", "Ticker", "Sort by ticker", "left")}
                  {col("score", "Base", "Base quality & coiled-spring score")}
                  {col("stage", "Stage", "Early-stage base (1B / 2B)")}
                  {col("baseWeeks", "Weeks", "Base duration in weeks")}
                  {col("basePos", "Pos%", "Position within base range (≥60% = upper half / tight handle)")}
                  {col("offHigh", "52wH", "% off 52-week high (≥-10% = minimal overhead supply)")}
                  {col("pbVol", "DryUp", "Pullback volume ratio (<0.78× = dry-up)")}
                  {col("epsRank", "EPS Rk", "Cross-sectional EPS Rank")}
                  {col("rs", "RS")}
                  {col("chg", "Chg%")}
                  {col("layer", "Layer", "ThemePulse layer / industry", "left")}
                </tr>
              )}
              {mode === "volrise" && (
                <tr>
                  {col("t", "Ticker", "Sort by ticker", "left")}
                  {col("volPctRise", "Vol +%", "% rise in volume above average (IBD Greatest % Rise in Volume)")}
                  {col("chg", "Chg%")}
                  {col("px", "Price", "Must be ≥ $12 operating equity")}
                  {col("offHigh", "52wH", "% off 52-week high")}
                  {col("stage", "Stage", "Base stage")}
                  {col("udv20", "UDV", "20-day Up/Down volume ratio")}
                  {col("epsRank", "EPS Rk", "Cross-sectional EPS Rank")}
                  {col("rs", "RS")}
                  {col("layer", "Layer", "ThemePulse layer / industry", "left")}
                </tr>
              )}
            </thead>
            <tbody>
              {rows.map((r) => {
                const on = chartTicker === r.t;
                const rowStyle = {
                  cursor: "pointer",
                  background: on ? A.bgHover : "transparent",
                  boxShadow: on ? `inset 2px 0 0 ${ONEIL_ACCENT}` : "none",
                };

                if (mode === "canslim") {
                  return (
                    <tr key={r.t} data-nav={r.t} className={on ? "tp-click-row tp-row-active" : "tp-click-row"} onClick={() => onTicker(r.t)} style={rowStyle}>
                      {renderTickerCell(
                        r,
                        <>
                          {r.twoQDecel && <Pill label="2Q DECEL" color={A.red} title="Two consecutive quarters of EPS deceleration" />}
                          {r.baseOnBase && <Pill label="BoB" color={A.cyan || "#38bdf8"} title="Base-on-Top-of-a-Base coiled spring" />}
                          {r.washOverWarning && <Pill label="⚠ GRP" color="#fbbf24" title="Group Wash-Over warning: top peer cracking" />}
                        </>
                      )}
                      <td style={std("right", { fontFamily: MONO, fontWeight: 800, color: r.score >= 75 ? A.green : ONEIL_ACCENT })}>{r.score}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.epsRank >= 80 ? A.green : A.textDim })}>{r.epsRank}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.epsYoy >= 50 ? A.green : A.text, whiteSpace: "nowrap" })} title={r.epsYoyPrev != null ? `Prior Q EPS YoY: ${fmtIntPct(r.epsYoyPrev)}` : undefined}>
                        {fmtIntPct(r.epsYoy)}{r.isAccelerating && <span style={{ color: A.green, marginLeft: 2 }}>▲</span>}
                      </td>
                      <td style={std("right", { fontFamily: MONO, color: (r.salesYoy ?? 0) >= 25 ? A.green : A.textDim, whiteSpace: "nowrap" })}>{fmtIntPct(r.salesYoy)}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: (r.roePct ?? 0) >= 17 ? 700 : 400, color: (r.roePct ?? 0) >= 17 ? A.green : A.textMuted })}>{r.roePct != null ? `${Math.round(r.roePct)}%` : "—"}</td>
                      <td style={std("right", { fontFamily: MONO, color: r.stabRank == null ? A.textMuted : r.stabRank <= 25 ? A.green : r.stabRank >= 70 ? "#fbbf24" : A.textDim })} title="Lower = steadier 5Y earnings (O'Neil <25 ideal)">{r.stabRank ?? "—"}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: stageColor(r.stage, A) })}>{r.stage}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.rs >= 90 ? A.green : A.yellow })}>{r.rs}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: pc(r.chg), whiteSpace: "nowrap" })}>{fmtSignedPct(r.chg, 1)}</td>
                      <td style={std("left", { fontSize: 10.5, maxWidth: 140, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}><LayerLink r={r} A={A} onLayer={onLayer} /></td>
                    </tr>
                  );
                }

                if (mode === "ipo") {
                  return (
                    <tr key={r.t} data-nav={r.t} className={on ? "tp-click-row tp-row-active" : "tp-click-row"} onClick={() => onTicker(r.t)} style={rowStyle}>
                      {renderTickerCell(
                        r,
                        <>
                          {r.baseOnBase && <Pill label="BoB" color={A.cyan || "#38bdf8"} title="Base-on-Base" />}
                          {r.volDryUp && <Pill label="DRY" color={A.green} title="Volume dry-up inside base" />}
                        </>
                      )}
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: A.cyan || "#38bdf8", whiteSpace: "nowrap" })} title={`IPO Date: ${r.ipoDate}`}>{r.ageLabel}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 800, color: r.score >= 70 ? A.green : ONEIL_ACCENT })}>{r.score}</td>
                      <td style={std("right", { fontFamily: MONO, color: (r.offHigh ?? -99) >= -8 ? A.green : A.textDim, whiteSpace: "nowrap" })}>{fmtSignedPct(r.offHigh, 1)}</td>
                      <td style={std("right", { fontFamily: MONO, color: r.baseWeeks >= 4 ? A.text : A.textMuted })}>{r.baseWeeks > 0 ? `${r.baseWeeks.toFixed(0)}w` : "—"}</td>
                      <td style={std("right", { fontFamily: MONO, color: (r.epsYoy ?? 0) >= 25 ? A.green : A.textDim })}>{fmtIntPct(r.epsYoy)}</td>
                      <td style={std("right", { fontFamily: MONO, color: (r.salesYoy ?? 0) >= 25 ? A.green : A.textDim })}>{fmtIntPct(r.salesYoy)}</td>
                      <td style={std("right", { fontFamily: MONO, color: A.textDim })}>{r.instOwnPct != null ? `${Math.round(r.instOwnPct)}%` : "—"}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.rs >= 90 ? A.green : r.rs >= 70 ? A.yellow : A.textDim })}>{r.rs}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: pc(r.chg), whiteSpace: "nowrap" })}>{fmtSignedPct(r.chg, 1)}</td>
                      <td style={std("left", { fontSize: 10.5, maxWidth: 140, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}><LayerLink r={r} A={A} onLayer={onLayer} /></td>
                    </tr>
                  );
                }

                if (mode === "supply") {
                  return (
                    <tr key={r.t} data-nav={r.t} className={on ? "tp-click-row tp-row-active" : "tp-click-row"} onClick={() => onTicker(r.t)} style={rowStyle}>
                      {renderTickerCell(
                        r,
                        <>
                          {r.insiderCluster && <Pill label="INSIDER" color={A.cyan || "#22d3ee"} title="Form 4 Insider Cluster Buy" />}
                          {r.instBucket === "UNDEROWNED" && <Pill label="UNDEROWNED" color={A.green} title="Underowned Institutional Sweet Spot (15%–68%)" />}
                        </>
                      )}
                      <td style={std("right", { fontFamily: MONO, fontWeight: 800, color: r.score >= 70 ? A.green : ONEIL_ACCENT })}>{r.score}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: r.instBucket === "UNDEROWNED" ? 700 : 400, color: r.instBucket === "UNDEROWNED" ? A.green : r.instBucket === "OVEROWNED" ? A.red : A.textDim })}>{r.instOwnPct != null ? `${r.instOwnPct.toFixed(0)}%` : "—"}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.instNetPct == null ? A.textMuted : r.instNetPct > 0 ? A.green : A.red })}>{r.instNetPct != null ? fmtSignedPct(r.instNetPct, 1) : "—"}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: (r.insiderOwnPct ?? 0) >= 10 ? 700 : 400, color: (r.insiderOwnPct ?? 0) >= 10 ? A.cyan || "#38bdf8" : A.textMuted })}>{r.insiderOwnPct != null ? `${r.insiderOwnPct.toFixed(1)}%` : "—"}</td>
                      <td style={std("right", { fontFamily: MONO, color: (r.floatRaw ?? 9e9) <= 50e6 ? A.green : A.textDim })}>{r.floatFmt || "—"}</td>
                      <td style={std("right", { fontFamily: MONO, color: r.pbVol != null && r.pbVol <= 0.78 ? A.green : A.textMuted })}>{r.pbVol != null ? `${r.pbVol.toFixed(2)}×` : "—"}</td>
                      <td style={std("right", { fontFamily: MONO, color: (r.udv20 ?? 0) >= 1.4 ? A.green : A.textDim })}>{r.udv20 != null ? `${r.udv20.toFixed(2)}×` : "—"}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.rs >= 90 ? A.green : A.yellow })}>{r.rs}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: pc(r.chg), whiteSpace: "nowrap" })}>{fmtSignedPct(r.chg, 1)}</td>
                      <td style={std("left", { fontSize: 10.5, maxWidth: 135, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}><LayerLink r={r} A={A} onLayer={onLayer} /></td>
                    </tr>
                  );
                }

                if (mode === "groups") {
                  return (
                    <tr key={r.t} data-nav={r.t} className={on ? "tp-click-row tp-row-active" : "tp-click-row"} onClick={() => onTicker(r.t)} style={rowStyle}>
                      {renderTickerCell(
                        r,
                        <>
                          {r.twoQDecel && <Pill label="2Q DECEL" color={A.red} title="2-Quarter EPS Deceleration" />}
                          {r.washOverWarning && (
                            <Pill
                              label="⚠ WASH-OVER"
                              color="#fbbf24"
                              title={`Group leader cracking (${(r.crackingLeaders || []).join(", ")}) — O'Neil Ch. 18 wash-over caution`}
                            />
                          )}
                        </>
                      )}
                      <td style={std("right", { fontFamily: MONO, fontWeight: 800, color: r.groupRank >= 90 ? A.green : ONEIL_ACCENT })}>{r.groupRank}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.rankInGroup === 1 ? A.green : A.text })} title={`#${r.rankInGroup} of ${r.memberCount} peers (${r.strongPeerCount} strong peers confirmed)`}>
                        #{r.rankInGroup}/{r.memberCount}
                      </td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 800, color: r.combined >= 170 ? A.green : A.text })}>{r.combined}</td>
                      <td style={std("right", { fontFamily: MONO, color: r.epsRank >= 80 ? A.green : A.textDim })}>{r.epsRank}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.rs >= 90 ? A.green : A.yellow })}>{r.rs}</td>
                      <td style={std("right", { fontFamily: MONO, color: (r.epsYoy ?? 0) >= 25 ? A.green : A.textDim })}>{fmtIntPct(r.epsYoy)}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: stageColor(r.stage, A) })}>{r.stage}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: pc(r.chg), whiteSpace: "nowrap" })}>{fmtSignedPct(r.chg, 1)}</td>
                      <td style={std("left", { fontSize: 10.5, maxWidth: 165, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: A.textDim })} title={`${r.group} (Group Rank ${r.groupRank} · ${r.strongPeerCount} confirmed peers)`}>
                        {r.group}
                      </td>
                    </tr>
                  );
                }

                if (mode === "bases") {
                  return (
                    <tr key={r.t} data-nav={r.t} className={on ? "tp-click-row tp-row-active" : "tp-click-row"} onClick={() => onTicker(r.t)} style={rowStyle}>
                      {renderTickerCell(
                        r,
                        <>
                          {r.baseOnBase && <Pill label="BASE-ON-BASE" color={A.cyan || "#38bdf8"} title="O'Neil Ch. 15: coiled spring base-on-top-of-a-base" />}
                          {r.volDryUp && <Pill label="DRY" color={A.green} title="Volume dry-up / 2-day tight / high VCS" />}
                        </>
                      )}
                      <td style={std("right", { fontFamily: MONO, fontWeight: 800, color: r.score >= 75 ? A.green : ONEIL_ACCENT })}>{r.score}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 800, color: stageColor(r.stage, A) })}>{r.stage}</td>
                      <td style={std("right", { fontFamily: MONO, color: A.text })}>{r.baseWeeks > 0 ? `${r.baseWeeks.toFixed(0)}w` : "Tight"}</td>
                      <td style={std("right", { fontFamily: MONO, color: (r.basePos ?? 0) >= 70 ? A.green : A.textDim })}>{r.basePos != null ? `${Math.round(r.basePos)}%` : "—"}</td>
                      <td style={std("right", { fontFamily: MONO, color: (r.offHigh ?? -99) >= -6 ? A.green : A.textDim, whiteSpace: "nowrap" })}>{fmtSignedPct(r.offHigh, 1)}</td>
                      <td style={std("right", { fontFamily: MONO, color: r.pbVol != null && r.pbVol <= 0.78 ? A.green : A.textMuted })}>{r.pbVol != null ? `${r.pbVol.toFixed(2)}×` : "—"}</td>
                      <td style={std("right", { fontFamily: MONO, color: (r.epsRank ?? 0) >= 80 ? A.green : A.textDim })}>{r.epsRank ?? "—"}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.rs >= 90 ? A.green : A.yellow })}>{r.rs}</td>
                      <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: pc(r.chg), whiteSpace: "nowrap" })}>{fmtSignedPct(r.chg, 1)}</td>
                      <td style={std("left", { fontSize: 10.5, maxWidth: 135, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}><LayerLink r={r} A={A} onLayer={onLayer} /></td>
                    </tr>
                  );
                }

                // mode === "volrise"
                return (
                  <tr key={r.t} data-nav={r.t} className={on ? "tp-click-row tp-row-active" : "tp-click-row"} onClick={() => onTicker(r.t)} style={rowStyle}>
                    {renderTickerCell(
                      r,
                      r.isNew52wBreakout ? <Pill label="NEW 52W HI" color={A.green} title="Initial breakout to new 52-week high on ≥+50% volume" /> : null
                    )}
                    <td style={std("right", { fontFamily: MONO, fontWeight: 800, color: r.volPctRise >= 150 ? "#fbbf24" : A.green, whiteSpace: "nowrap" })}>
                      +{r.volPctRise}%
                    </td>
                    <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: pc(r.chg), whiteSpace: "nowrap" })}>{fmtSignedPct(r.chg, 1)}</td>
                    <td style={std("right", { fontFamily: MONO, color: A.textDim })}>${r.px.toFixed(2)}</td>
                    <td style={std("right", { fontFamily: MONO, color: (r.offHigh ?? -99) >= -3 ? A.green : A.textDim, whiteSpace: "nowrap" })}>{fmtSignedPct(r.offHigh, 1)}</td>
                    <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: stageColor(r.stage, A) })}>{r.stage}</td>
                    <td style={std("right", { fontFamily: MONO, color: (r.udv20 ?? 0) >= 1.4 ? A.green : A.textDim })}>{r.udv20 != null ? `${r.udv20.toFixed(2)}×` : "—"}</td>
                    <td style={std("right", { fontFamily: MONO, color: (r.epsRank ?? 0) >= 80 ? A.green : A.textDim })}>{r.epsRank ?? "—"}</td>
                    <td style={std("right", { fontFamily: MONO, fontWeight: 700, color: r.rs >= 90 ? A.green : A.yellow })}>{r.rs}</td>
                    <td style={std("left", { fontSize: 10.5, maxWidth: 140, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}><LayerLink r={r} A={A} onLayer={onLayer} /></td>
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

export default OneilScannerView;
