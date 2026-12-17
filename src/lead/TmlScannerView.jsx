// ThemePulse True Market Leaders (👑 TML) Scanner View:
// Dedicated institutional ($10B+ MCap · $100M+ ADV · RS 90+) and High-Beta
// ($1B–$10B · $25M+ ADV · RS 95+) market leaders scanner with live breadth pulse,
// interactive leading theme cluster chips, Druckenmiller ROC² badges, earnings
// guardrails, and cross-scanner 30m Pivot / VCS overlays.

import {
  EarningsBadge,
  EPS_TIP,
  FlagButton,
  LayerLink,
  MONO,
  RslDot,
  SetupGradePill,
  TierMark,
  td,
  th,
} from "./core.jsx";
import { VCS_COLORS } from "./vcsMath.js";

const TML_ACCENT = "#fbbf24";

const TML_SCOPE_ITEMS = [
  [
    "inst",
    "👑 Institutional TML ($10B+ · $100M+ ADV · RS 90+)",
    "Institutional True Market Leaders: MCap ≥ $10B, ADV ≥ $100M, RS ≥ 90, above 50d SMA, within 15% of 52w high, non-pinned operating equities",
  ],
  [
    "mid",
    "🚀 High-Beta Leaders ($1B–$10B · $25M+ ADV · RS 95+)",
    "High-Beta Market Leaders: MCap $1B–$10B, ADV ≥ $25M, RS ≥ 95, above 50d SMA, within 12% of 52w high, non-pinned operating equities",
  ],
  [
    "all",
    "All Market Leaders",
    "Combined Institutional TML ($10B+) + High-Beta Leaders ($1B–$10B)",
  ],
];

const ASC_DEFAULT_KEYS = new Set(["t", "layer", "flagsText"]);

function fmtMcap(mcapB) {
  if (mcapB == null || !Number.isFinite(mcapB)) return "—";
  if (mcapB >= 1000) return `$${(mcapB / 1000).toFixed(2)}T`;
  if (mcapB >= 100) return `$${Math.round(mcapB)}B`;
  return `$${mcapB.toFixed(1)}B`;
}

function fmtAdv(advM) {
  if (advM == null || !Number.isFinite(advM)) return "—";
  if (advM >= 1000) return `$${(advM / 1000).toFixed(1)}B`;
  return `$${Math.round(advM)}M`;
}

function fmtPx(v) {
  return v == null || !Number.isFinite(v) ? "—" : `$${v.toFixed(2)}`;
}

function fmtSignedPct(v, d = 1) {
  return v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(d)}%`;
}

function verdictMeta(verdict, A) {
  if (verdict === "BROAD LEADER STRENGTH") {
    return {
      color: A.green,
      bg: `${A.green}1f`,
      border: `${A.green}66`,
    };
  }
  if (verdict === "MIXED / SELECTIVE") {
    return {
      color: "#fbbf24",
      bg: "#fbbf241f",
      border: "#fbbf2466",
    };
  }
  return {
    color: A.red,
    bg: `${A.red}1f`,
    border: `${A.red}66`,
  };
}

function pctTone(pct, A) {
  if (pct == null || !Number.isFinite(pct)) return A.textMuted;
  if (pct >= 65) return A.green;
  if (pct >= 45) return "#fbbf24";
  return A.red;
}

function WatchMiniBtn({ t, active, onToggle, A }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle?.(t);
      }}
      title={active ? `In Watchlist — click to remove ${t}` : `Add ${t} to Watchlist`}
      aria-label={active ? `Remove ${t} from watchlist` : `Add ${t} to watchlist`}
      style={{
        background: active ? `${A.cyan || "#38bdf8"}1c` : "transparent",
        border: `1px solid ${active ? `${A.cyan || "#38bdf8"}66` : "transparent"}`,
        color: active ? (A.cyan || "#38bdf8") : A.textMuted,
        borderRadius: 3,
        padding: "0 3px",
        fontSize: 9,
        fontWeight: active ? 800 : 600,
        fontFamily: MONO,
        lineHeight: "13px",
        cursor: "pointer",
        opacity: active ? 1 : 0.45,
        marginRight: 2,
      }}
    >
      {active ? "✓W" : "+W"}
    </button>
  );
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
        background: `${color}1d`,
        border: `1px solid ${color}55`,
        whiteSpace: "nowrap",
        lineHeight: "13px",
      }}
    >
      {label}
    </span>
  );
}

function QuickTogglePill({ active, onClick, label, title, accent, A }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      style={{
        background: active ? `${accent}1f` : "transparent",
        border: `1px solid ${active ? accent : A.border}`,
        color: active ? accent : A.textDim,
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

export function TmlScannerView({
  A,
  scope = "inst",
  onScope,
  counts,
  breadth,
  nonHealthBreadth,
  greenOnly = false,
  onToggleGreenOnly,
  cr65Only = false,
  onToggleCr65Only,
  hideEr3d = false,
  onToggleHideEr3d,
  themeClusters = [],
  totalClusterRows = 0,
  activeTheme = null,
  onSelectTheme,
  rows = [],
  sort,
  setSort,
  chartTicker,
  onRowClick,
  onLayer,
  onInspectGrade,
  stockMap,
  wlSet,
  onToggleWatch,
}) {
  const std = (align = "left", extra) => ({ ...td(A, align), padding: "4.5px 5px", fontSize: 11, ...extra });
  const pc = (v) => (v == null ? A.textMuted : v >= 0 ? A.green : A.red);

  const handleSort = (k) => {
    if (!setSort) return;
    setSort((prev) => ({
      k,
      d: prev?.k === k ? -prev.d : (ASC_DEFAULT_KEYS.has(k) ? 1 : -1),
    }));
  };

  const col = (k, label, tip, align = "right") => {
    const active = sort?.k === k;
    return (
      <th
        key={k}
        onClick={() => handleSort(k)}
        title={tip}
        style={{
          ...th(A, align),
          padding: "5px 5px",
          fontSize: 10,
          cursor: "pointer",
          userSelect: "none",
          color: active ? TML_ACCENT : A.textMuted,
          whiteSpace: "nowrap",
        }}
      >
        {label}{active ? (sort.d === -1 ? " ▼" : " ▲") : ""}
      </th>
    );
  };

  const br = breadth || {
    total: 0,
    green: 0,
    pctGreen: 0,
    pctCr65: 0,
    medianVsSpy: null,
    verdict: "LEADER DISTRIBUTION",
  };
  const nhBr = nonHealthBreadth || { total: 0, green: 0, pctGreen: 0 };
  const vStyle = verdictMeta(br.verdict, A);
  const topClusters = (themeClusters || []).slice(0, 6);
  const activeInTop = !activeTheme || topClusters.some((c) => c.theme === activeTheme);
  const hasQuickFilters = greenOnly || cr65Only || hideEr3d || Boolean(activeTheme);

  return (
    <div>
      {/* Top TML Live Breadth Strip */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "6px 12px",
          padding: "6px 10px",
          marginBottom: 8,
          borderRadius: 8,
          background: A.bgHover || "rgba(148,163,184,0.06)",
          border: `1px solid ${br.total > 0 ? vStyle.border : A.border}`,
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span
            style={{
              fontSize: 9.5,
              fontWeight: 800,
              letterSpacing: 0.5,
              color: TML_ACCENT,
              fontFamily: MONO,
            }}
          >
            TML LIVE BREADTH
          </span>
          <span
            title="Broad Leader Strength: ≥65% green & ≥50% CR ≥65% · Mixed/Selective: 45–64% green · Leader Distribution: <45% green"
            style={{
              display: "inline-block",
              padding: "1.5px 7px",
              borderRadius: 4,
              fontSize: 10,
              fontWeight: 800,
              letterSpacing: 0.3,
              fontFamily: MONO,
              color: br.total > 0 ? vStyle.color : A.textMuted,
              background: br.total > 0 ? vStyle.bg : "transparent",
              border: `1px solid ${br.total > 0 ? vStyle.border : A.border}`,
              whiteSpace: "nowrap",
            }}
          >
            {br.total > 0 ? br.verdict : "NO LEADERS"}
          </span>
        </div>

        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "4px 10px",
            fontFamily: MONO,
            fontSize: 10.5,
            color: A.textDim,
          }}
        >
          <span>
            Green:{" "}
            <strong style={{ color: pctTone(br.pctGreen, A) }}>
              {br.green}/{br.total} ({br.pctGreen}%)
            </strong>
          </span>
          <span style={{ color: A.textMuted }}>·</span>
          <span>
            CR ≥ 65%:{" "}
            <strong style={{ color: br.pctCr65 >= 50 ? A.green : br.pctCr65 >= 35 ? "#fbbf24" : A.red }}>
              {br.pctCr65}%
            </strong>
          </span>
          <span style={{ color: A.textMuted }}>·</span>
          <span>
            Med vsSPY:{" "}
            <strong style={{ color: pc(br.medianVsSpy) }}>
              {fmtSignedPct(br.medianVsSpy, 1)}
            </strong>
          </span>
          <span style={{ color: A.textMuted }}>·</span>
          <span>
            Non-Health:{" "}
            <strong style={{ color: pctTone(nhBr.pctGreen, A) }}>
              {nhBr.green}/{nhBr.total} ({nhBr.pctGreen}%)
            </strong>
          </span>
        </div>
      </div>

      {/* Control Strip: Tier Scope Pills + Quick Toggle Pills */}
      <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 8 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 6,
          }}
        >
          <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
            {TML_SCOPE_ITEMS.map(([k, label, tip]) => {
              const active = scope === k;
              const cnt = counts?.[k] ?? 0;
              return (
                <button
                  key={k}
                  type="button"
                  title={tip}
                  onClick={() => onScope?.(k)}
                  style={{
                    background: active ? `${TML_ACCENT}1f` : "transparent",
                    border: `1px solid ${active ? TML_ACCENT : A.border}`,
                    color: active ? TML_ACCENT : A.textDim,
                    borderRadius: 12,
                    padding: "2.5px 9px",
                    fontSize: 10.5,
                    fontWeight: active ? 700 : 600,
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                >
                  <span>{label}</span>
                  <span style={{ fontFamily: MONO, fontSize: 10, color: active ? TML_ACCENT : A.textMuted }}>
                    {cnt}
                  </span>
                </button>
              );
            })}
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
            <QuickTogglePill
              active={greenOnly}
              onClick={onToggleGreenOnly}
              label="Green Only"
              title="Show only stocks trading positive on the session (Chg% > 0)"
              accent={A.green}
              A={A}
            />
            <QuickTogglePill
              active={cr65Only}
              onClick={onToggleCr65Only}
              label="CR ≥ 65%"
              title="Show only stocks holding in the upper 35% of their intraday/daily range (CR ≥ 65%)"
              accent={A.cyan || "#38bdf8"}
              A={A}
            />
            <QuickTogglePill
              active={hideEr3d}
              onClick={onToggleHideEr3d}
              label="Hide ER ≤3d"
              title="Hide stocks reporting earnings within 3 calendar days (own ER ≤ 3d)"
              accent="#fbbf24"
              A={A}
            />
          </div>
        </div>

        {/* Interactive Leading Theme Cluster Chips */}
        {topClusters.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
            <span style={{ fontSize: 9.5, fontWeight: 700, color: A.textMuted, letterSpacing: 0.45, marginRight: 2 }}>
              THEMES
            </span>
            <button
              type="button"
              onClick={() => onSelectTheme?.(null)}
              title="Show all themes in the current TML scope"
              style={{
                background: !activeTheme ? `${TML_ACCENT}24` : A.bgHover,
                border: `1px solid ${!activeTheme ? TML_ACCENT : A.border}`,
                color: !activeTheme ? TML_ACCENT : A.textDim,
                borderRadius: 6,
                padding: "2px 7.5px",
                fontSize: 10,
                fontFamily: MONO,
                fontWeight: !activeTheme ? 700 : 600,
                cursor: "pointer",
              }}
            >
              All ({totalClusterRows})
            </button>
            {topClusters.map((c) => {
              const active = activeTheme === c.theme;
              return (
                <button
                  key={c.theme}
                  type="button"
                  onClick={() => onSelectTheme?.(active ? null : c.theme)}
                  title={`${c.theme}: ${c.count} market leader${c.count === 1 ? "" : "s"} (${c.greenCount} green) · click to filter`}
                  style={{
                    background: active ? `${TML_ACCENT}24` : A.bgHover,
                    border: `1px solid ${active ? TML_ACCENT : A.border}`,
                    color: active ? TML_ACCENT : A.text,
                    borderRadius: 6,
                    padding: "2px 7.5px",
                    fontSize: 10,
                    fontFamily: MONO,
                    fontWeight: active ? 700 : 600,
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <span>{c.theme}</span>
                  <span style={{ color: active ? TML_ACCENT : A.textMuted }}>({c.count})</span>
                </button>
              );
            })}
            {!activeInTop && activeTheme && (
              <button
                type="button"
                onClick={() => onSelectTheme?.(null)}
                style={{
                  background: `${TML_ACCENT}24`,
                  border: `1px solid ${TML_ACCENT}`,
                  color: TML_ACCENT,
                  borderRadius: 6,
                  padding: "2px 7.5px",
                  fontSize: 10,
                  fontFamily: MONO,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                {activeTheme} ×
              </button>
            )}
          </div>
        )}
      </div>

      {/* Table or Empty State */}
      {!rows.length ? (
        <div
          style={{
            fontSize: 11,
            color: A.textMuted,
            padding: "8px 2px",
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <span>No True Market Leaders match the current scope and filters.</span>
          {hasQuickFilters && (
            <button
              type="button"
              onClick={() => {
                if (greenOnly) onToggleGreenOnly?.();
                if (cr65Only) onToggleCr65Only?.();
                if (hideEr3d) onToggleHideEr3d?.();
                if (activeTheme) onSelectTheme?.(null);
              }}
              style={{
                background: "transparent",
                border: `1px solid ${TML_ACCENT}`,
                color: TML_ACCENT,
                borderRadius: 6,
                padding: "2px 8px",
                fontSize: 10.5,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Clear TML Filters
            </button>
          )}
          {scope !== "all" && (counts?.all ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => onScope?.("all")}
              style={{
                background: "transparent",
                border: `1px solid ${A.border}`,
                color: A.textDim,
                borderRadius: 6,
                padding: "2px 8px",
                fontSize: 10.5,
                cursor: "pointer",
              }}
            >
              Show All Market Leaders ({counts?.all})
            </button>
          )}
        </div>
      ) : (
        <div style={{ overflowX: "auto", maxHeight: "calc(100vh - 320px)", overflowY: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead style={{ position: "sticky", top: 0, background: A.bgCard, zIndex: 1 }}>
              <tr>
                {col("t", "Ticker", "Sort by ticker", "left")}
                {col("mcapB", "MCap", "Market Capitalization ($B / $T)")}
                {col("advM", "ADV", "Average Daily Dollar Volume ($M / $B)")}
                {col("px", "Px", "Live or last close price")}
                {col("chg", "Chg%", "Live or session % change")}
                {col("vsSpy", "vsSPY", "Relative session % spread vs SPY (Chg% − SPY%)")}
                {col("zvr", "ZVR", "Zanger Volume Ratio vs 10d intraday profile (falls back to EOD RVol)")}
                {col("cr", "CR%", "Closing / intraday range % (green ≥65%, red <35%)")}
                {col("rs", "RS", "Relative Strength rank (1–99)")}
                {col("eps", "EPS", EPS_TIP)}
                {col("r3m", "3M%", "3-month price return %")}
                {col("off52", "Off 52wH", "% distance from 52-week high")}
                {col("layer", "Layer", "ThemePulse layer, LEAD/EMERG status, and Druckenmiller ROC²", "left")}
                {col("flagsText", "Flags", "Imminent Earnings / Peer ER, ROC² rollover, 30m Pivot, and VCS signals", "left")}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const on = chartTicker === r.t;
                const s = r.s || stockMap?.[r.t];
                const isOwnEr = Boolean(r.erTag && r.erTag.startsWith("⚠️ ER "));
                const isRocRollover = r.roc2 != null && r.roc2 <= -15;
                const rocColor =
                  r.roc2 == null
                    ? A.textMuted
                    : r.roc2 >= 10
                      ? A.green
                      : r.roc2 <= -25
                        ? A.red
                        : r.roc2 <= -15
                          ? "#fbbf24"
                          : A.textDim;
                const showPivotFlag =
                  r.pivot &&
                  (r.pivot.actionable ||
                    r.pivot.state === "TRIGGERED" ||
                    r.pivot.state === "ARMED" ||
                    r.pivot.orStatus === "ORH_BO");
                const pivotColor =
                  r.pivot?.state === "TRIGGERED" || r.pivot?.orStatus === "ORH_BO"
                    ? A.green
                    : r.pivot?.state === "ARMED"
                      ? "#fbbf24"
                      : (A.cyan || "#38bdf8");
                const showVcsFlag = r.vcs && (r.vcs.score >= 60 || r.vcs.breakingOut);
                const vcsColor =
                  r.vcs && (r.vcs.score >= 80 || r.vcs.breakingOut)
                    ? VCS_COLORS.high
                    : VCS_COLORS.low;
                const hasAnyFlag = Boolean(r.erTag || isRocRollover || showPivotFlag || showVcsFlag);

                return (
                  <tr
                    key={r.t}
                    data-nav={r.t}
                    data-nav-tf="D"
                    className={on ? "tp-click-row tp-row-active" : "tp-click-row"}
                    onClick={() => onRowClick?.(r)}
                    style={{
                      cursor: "pointer",
                      background: on ? A.bgHover : "transparent",
                      boxShadow: on ? `inset 2px 0 0 ${TML_ACCENT}` : "none",
                    }}
                  >
                    {/* Ticker */}
                    <td style={std("left", { whiteSpace: "nowrap" })}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                        <WatchMiniBtn
                          t={r.t}
                          active={wlSet?.has?.(r.t)}
                          onToggle={onToggleWatch}
                          A={A}
                        />
                        <FlagButton t={r.t} A={A} />
                        <span
                          title={r.company ? `${r.t} — ${r.company}` : r.t}
                          style={{ color: on ? TML_ACCENT : A.text, fontWeight: 700, fontFamily: MONO }}
                        >
                          {r.t}
                        </span>
                        {scope === "all" && (
                          <span
                            title={r.tier === "inst" ? "Institutional TML ($10B+)" : "High-Beta Leader ($1B–$10B)"}
                            style={{ fontSize: 9.5, lineHeight: 1 }}
                          >
                            {r.tier === "inst" ? "👑" : "🚀"}
                          </span>
                        )}
                        {r.srcTag ? (
                          <span
                            title={r.srcTag === "P" ? "In Portfolio" : "In Watchlist"}
                            style={{
                              fontSize: 9,
                              fontWeight: 800,
                              fontFamily: MONO,
                              color: r.srcTag === "P" ? "#fbbf24" : (A.cyan || "#38bdf8"),
                              border: `1px solid ${r.srcTag === "P" ? "#fbbf2455" : `${A.cyan || "#38bdf8"}55`}`,
                              borderRadius: 3,
                              padding: "0 3px",
                              lineHeight: "13px",
                            }}
                          >
                            {r.srcTag}
                          </span>
                        ) : null}
                        <TierMark t={r.t} />
                        <SetupGradePill A={A} evalObj={r.gradeEval} onInspect={onInspectGrade} />
                        <EarningsBadge s={s} />
                        <RslDot tip={r.rsl} A={A} />
                      </div>
                    </td>

                    {/* MCap */}
                    <td
                      title={r.tier === "inst" ? "Institutional TML ($10B+)" : "High-Beta Leader ($1B–$10B)"}
                      style={std("right", {
                        fontFamily: MONO,
                        color: (r.mcapB ?? 0) >= 50 ? A.text : A.textDim,
                        fontWeight: (r.mcapB ?? 0) >= 100 ? 700 : 500,
                        whiteSpace: "nowrap",
                      })}
                    >
                      {fmtMcap(r.mcapB)}
                    </td>

                    {/* ADV */}
                    <td
                      style={std("right", {
                        fontFamily: MONO,
                        color: (r.advM ?? 0) >= 500 ? A.text : A.textDim,
                        fontWeight: (r.advM ?? 0) >= 500 ? 600 : 400,
                        whiteSpace: "nowrap",
                      })}
                    >
                      {fmtAdv(r.advM)}
                    </td>

                    {/* Px */}
                    <td style={std("right", { fontFamily: MONO, color: A.text, whiteSpace: "nowrap" })}>
                      {fmtPx(r.px)}
                    </td>

                    {/* Chg% */}
                    <td
                      style={std("right", {
                        fontFamily: MONO,
                        fontWeight: 700,
                        color: pc(r.chg),
                        whiteSpace: "nowrap",
                      })}
                    >
                      {fmtSignedPct(r.chg, 1)}
                    </td>

                    {/* vsSPY */}
                    <td
                      style={std("right", {
                        fontFamily: MONO,
                        fontWeight: r.vsSpy != null && Math.abs(r.vsSpy) >= 1 ? 700 : 500,
                        color: pc(r.vsSpy),
                        whiteSpace: "nowrap",
                      })}
                    >
                      {fmtSignedPct(r.vsSpy, 1)}
                    </td>

                    {/* ZVR */}
                    <td
                      style={std("right", {
                        fontFamily: MONO,
                        color:
                          r.zvr == null
                            ? A.textMuted
                            : r.zvr >= 2
                              ? "#fbbf24"
                              : r.zvr >= 1.5
                                ? A.green
                                : A.textDim,
                        fontWeight: (r.zvr ?? 0) >= 1.5 ? 700 : 400,
                        whiteSpace: "nowrap",
                      })}
                    >
                      {r.zvr != null ? `${r.zvr.toFixed(1)}×` : "—"}
                    </td>

                    {/* CR% */}
                    <td style={std("right", { fontFamily: MONO, whiteSpace: "nowrap" })}>
                      {r.cr == null ? (
                        <span style={{ color: A.textMuted }}>—</span>
                      ) : r.cr >= 65 ? (
                        <span
                          style={{
                            color: A.green,
                            fontWeight: 700,
                            background: `${A.green}18`,
                            border: `1px solid ${A.green}44`,
                            borderRadius: 3,
                            padding: "0.5px 4px",
                          }}
                        >
                          {r.cr}%
                        </span>
                      ) : r.cr < 35 ? (
                        <span
                          style={{
                            color: A.red,
                            fontWeight: 700,
                            background: `${A.red}18`,
                            border: `1px solid ${A.red}44`,
                            borderRadius: 3,
                            padding: "0.5px 4px",
                          }}
                        >
                          {r.cr}%
                        </span>
                      ) : (
                        <span style={{ color: A.textDim }}>{r.cr}%</span>
                      )}
                    </td>

                    {/* RS */}
                    <td
                      style={std("right", {
                        fontFamily: MONO,
                        fontWeight: 700,
                        color: r.rs >= 95 ? "#fbbf24" : r.rs >= 90 ? A.green : r.rs != null ? A.yellow : A.textMuted,
                      })}
                    >
                      {r.rs ?? "—"}
                    </td>

                    {/* EPS */}
                    <td
                      title={r.epsTip || ""}
                      style={std("right", {
                        fontFamily: MONO,
                        color:
                          r.eps >= 80
                            ? A.green
                            : r.eps >= 50
                              ? A.yellow
                              : r.eps != null
                                ? A.red
                                : A.textMuted,
                        whiteSpace: "nowrap",
                      })}
                    >
                      {r.eps ?? "—"}
                      {r.epsAcc ? <span style={{ color: A.green, fontSize: 10 }}>▲</span> : null}
                    </td>

                    {/* 3M% */}
                    <td
                      style={std("right", {
                        fontFamily: MONO,
                        color: pc(r.r3m),
                        whiteSpace: "nowrap",
                      })}
                    >
                      {fmtSignedPct(r.r3m, 0)}
                    </td>

                    {/* Off 52wH */}
                    <td
                      style={std("right", {
                        fontFamily: MONO,
                        color: (r.off52 ?? -99) >= -5 ? A.green : A.textDim,
                        fontWeight: (r.off52 ?? -99) >= -3 ? 700 : 400,
                        whiteSpace: "nowrap",
                      })}
                    >
                      {fmtSignedPct(r.off52, 1)}
                    </td>

                    {/* Layer + LEAD/EMERG + ROC² */}
                    <td style={std("left", { whiteSpace: "nowrap" })}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <span
                          style={{
                            fontSize: 10.5,
                            maxWidth: 135,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            display: "inline-block",
                          }}
                        >
                          <LayerLink r={r} A={A} onLayer={onLayer} />
                        </span>
                        {r.layerSt === "lead" ? (
                          <Pill label="LEAD" color={A.green} title="Leading ThemePulse layer" />
                        ) : r.layerSt === "emerg" ? (
                          <Pill label="EMERG" color={A.cyan || "#38bdf8"} title="Emerging ThemePulse layer" />
                        ) : null}
                        {r.roc2 != null && (
                          <Pill
                            label={`ROC² ${r.roc2 > 0 ? "+" : ""}${Math.round(r.roc2)}`}
                            color={rocColor}
                            title={`Druckenmiller ROC² (layer momentum acceleration): ${r.roc2 > 0 ? "+" : ""}${Math.round(r.roc2)} (≥+10 accelerating, ≤-15 rolling over)`}
                          />
                        )}
                      </div>
                    </td>

                    {/* Flags */}
                    <td style={std("left", { whiteSpace: "nowrap" })}>
                      {!hasAnyFlag ? (
                        <span style={{ color: A.textMuted, fontFamily: MONO }}>—</span>
                      ) : (
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexWrap: "nowrap" }}>
                          {r.erTag && (
                            <Pill
                              label={r.erTag}
                              color={isOwnEr ? A.red : "#fbbf24"}
                              title={isOwnEr ? "Stock reports earnings within 3 days" : "Major $10B+ layer peer reports earnings within 3 days"}
                            />
                          )}
                          {isRocRollover && (
                            <Pill
                              label="⚠️ ROC²↘"
                              color={r.roc2 <= -25 ? A.red : "#fbbf24"}
                              title={`Layer ROC² rolling over (${Math.round(r.roc2)}) — watch for leader distribution`}
                            />
                          )}
                          {showPivotFlag && (
                            <Pill
                              label={`30m ${r.pivot.badge || r.pivot.state}`}
                              color={pivotColor}
                              title={`30m Pivot: ${r.pivot.badge || r.pivot.state}${r.pivot.entry != null ? ` · Entry $${r.pivot.entry.toFixed(2)}` : ""}${r.pivot.riskPct != null ? ` · Risk -${Math.abs(r.pivot.riskPct).toFixed(1)}%` : ""}`}
                            />
                          )}
                          {showVcsFlag && (
                            <Pill
                              label={`VCS ${Math.round(r.vcs.score)}${r.vcs.breakingOut ? " BO" : ""}`}
                              color={vcsColor}
                              title={`Volatility Contraction Score ${r.vcs.score.toFixed(0)} (${r.vcs.shortLabel || r.vcs.zone})${r.vcs.daysTight ? ` · ${r.vcs.daysTight}d tight` : ""}`}
                            />
                          )}
                        </div>
                      )}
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

export default TmlScannerView;
