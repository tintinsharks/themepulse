// ──────────────────────────────────────────────────────────────────────────
// FocusCockpitDrawer — Slide-over execution cockpit closing the loop:
//   Focus ⚡   (live ⚡FC list + LOD Stop/Risk + Copy Plan + Alert + flag highlight)
//   Flagged ⚑  (review flagged tickers by color or all, grouped/flat + ⚡FC promote)
//   Lists      (Portfolio & Watchlist with flag-color highlight & filter)
//   Alerts     (Armed custom Pivot / Stop / ORH alerts + Web Audio chime toggle)
//   Journal    (Schwab Realized Gain/Loss CSV import + Minervini post-analysis)
// ──────────────────────────────────────────────────────────────────────────

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useAriaTheme } from "../themeContext.js";
import {
  useLocalStorageList,
  useCustomAlerts,
  useJournalTrades,
  formatOrderPlan,
} from "../hooks/useUserData.js";
import { parseSchwabAllRealized, summarizePostAnalysis } from "../wheelTrades.js";
import {
  isAlertAudioEnabled,
  setAlertAudioEnabled,
  playAlertChime,
} from "../components/TradeAlerts.jsx";
import {
  CopyTickersBtn,
  EPS_TIP,
  EarningsBadge,
  FLAG_ORDER,
  FlagButton,
  FlaggedTab,
  LayerLink,
  MONO,
  SetupGradePill,
  TierCtx,
  TierMark,
  WatchlistPortfolioTab,
  closingRange,
  computeRiskPosition,
  etClock,
  evalSetupGrade,
  expectedVolAt,
  flagHex,
  readZvrSnap,
  rthMinute,
  sessionElapsedFrac,
  stockThrust,
  td,
  th,
  useFlags,
  useJson,
  useRvolProfiles,
  useScanQuotes,
  zvrFor,
} from "./core.jsx";
import WhyScoredPopover from "./WhyScoredPopover.jsx";
import {
  filterByFlag,
  flagRowHighlight,
  getFlagColor,
  resolveLayerName,
  summarizeFlagCounts,
} from "./cockpitFlagsMath.js";
import {
  evaluateOneilSellSignals,
  getCachedOneilIndex,
} from "./oneilMath.js";
import { evaluateExecutionFlags } from "./executionGuardrails.js";
import {
  ConfirmedOnlyBtn,
  ExecFlagBadge,
  MarketGuardrailBanner,
  SectorStrikePill,
} from "./ExecutionGuardrailUI.jsx";

function copyText(text, onDone) {
  if (!text) return;
  const fallback = () => {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      onDone?.();
    } catch { /* ignore */ }
  };
  if (navigator?.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => onDone?.()).catch(fallback);
  } else {
    fallback();
  }
}

const fmtPx = (v) => (v == null || !Number.isFinite(v) ? "—" : v >= 1000 ? `$${v.toFixed(0)}` : `$${v.toFixed(2)}`);
const fmtPct = (v, dec = 1) => (v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(dec)}%`);
const fmtUsd = (v, signed = true) => {
  if (v == null || !Number.isFinite(v)) return "—";
  const sign = signed ? (v > 0 ? "+" : v < 0 ? "-" : "") : (v < 0 ? "-" : "");
  return `${sign}$${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 2 })}`;
};

// Compact shared flag-color filter bar for Cockpit tabs (Focus, Alerts)
function FlagFilterBar({ A, totalCount, counts, value, onChange }) {
  if (!counts?.total) return null;
  const pills = [
    [null, "All", totalCount, null],
    ["flagged", "⚑ Flagged", counts.total, A.gold || "#e3b341"],
    ...FLAG_ORDER.map((c) => [c, c[0].toUpperCase() + c.slice(1), counts[c], flagHex(c, A)]),
  ];
  return (
    <div style={{ display: "flex", gap: 5, alignItems: "center", marginBottom: 8, flexWrap: "wrap" }}>
      <span style={{ fontSize: 10, fontFamily: MONO, color: A.textMuted, textTransform: "uppercase", letterSpacing: 0.4 }}>
        Flags:
      </span>
      {pills.map(([k, label, n, hex]) => {
        if (k && k !== "flagged" && n === 0 && value !== k) return null;
        const on = value === k;
        return (
          <button
            key={k || "all-flags"}
            type="button"
            onClick={() => onChange(on && k ? null : k)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              background: on ? (hex ? `${hex}22` : A.bgHover) : "transparent",
              border: `1px solid ${on ? (hex || A.borderLight || A.border) : A.border}`,
              color: on && hex ? hex : A.textDim,
              borderRadius: 5,
              padding: "2px 7px",
              fontSize: 10.5,
              fontWeight: on ? 700 : 600,
              cursor: "pointer",
            }}
          >
            {k && k !== "flagged" && <span style={{ width: 7, height: 7, borderRadius: "50%", background: hex }} />}
            {label} <span style={{ fontFamily: MONO, fontSize: 9.5, opacity: 0.85 }}>{n}</span>
          </button>
        );
      })}
    </div>
  );
}

// ── Tab 1: Focus ⚡ ──────────────────────────────────────────────────────────
function FocusTab({ A, stockMap, tickerLayer, onTicker, chartTicker, onLayer, active, onInspectGrade }) {
  const [focus, setFocus] = useLocalStorageList("themepulse-focus");
  const tiers = useContext(TierCtx);
  const flags = useFlags();
  const [flagFilter, setFlagFilter] = useState(null);
  const [confirmedOnly, setConfirmedOnly] = useState(false);
  const { alerts: customAlerts, addAlert, removeAlert } = useCustomAlerts();
  const profiles = useRvolProfiles();
  const rsRot = useJson("/data/rs_rotation.json");
  const { quotes, at } = useScanQuotes(focus, active);
  const [sort, setSort] = useState({ k: "thrust", d: -1 });
  const [input, setInput] = useState("");
  const [copiedTicker, setCopiedTicker] = useState(null);
  const copyTimerRef = useRef(null);
  const [riskUsd, setRiskUsd] = useState(() => {
    try {
      const v = Number(localStorage.getItem("tp-quick-risk-usd"));
      return Number.isFinite(v) && v > 0 ? v : 1500;
    } catch {
      return 1500;
    }
  });

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const updateRiskUsd = (val) => {
    const n = Number(val);
    const clean = Number.isFinite(n) && n >= 0 ? n : 0;
    setRiskUsd(clean);
    if (clean > 0) {
      try { localStorage.setItem("tp-quick-risk-usd", String(clean)); } catch { /* noop */ }
    }
  };

  const addFocusTickers = (e) => {
    e.preventDefault();
    const list = [...new Set(
      String(input || "")
        .toUpperCase()
        .split(/[\s,;]+/)
        .map((s) => s.replace(/[^A-Z0-9.-]/g, ""))
        .filter((s) => s.length >= 1 && s.length <= 8)
    )];
    if (!list.length) return;
    setFocus((prev) => {
      const seen = new Set(prev || []);
      const next = [...(prev || [])];
      for (const t of list) if (!seen.has(t)) { seen.add(t); next.push(t); }
      return next;
    });
    setInput("");
  };

  const removeFocus = (t) => {
    setFocus((prev) => (prev || []).filter((x) => x !== t));
  };

  const alertsByTicker = useMemo(() => {
    const m = new Map();
    for (const a of customAlerts || []) {
      if (!m.has(a.ticker)) m.set(a.ticker, []);
      m.get(a.ticker).push(a);
    }
    return m;
  }, [customAlerts]);

  const focusFlagCounts = useMemo(
    () => summarizeFlagCounts(flags, focus),
    [flags, focus]
  );

  const clock = etClock();
  const snap = useMemo(() => { if (clock.rth) return null; void quotes; return readZvrSnap(); }, [clock.rth, quotes]);
  const snapOk = !clock.rth && snap?.date === clock.session && snap?.z;
  const frac = sessionElapsedFrac();
  const rm = rthMinute();

  const rows = useMemo(() => {
    const oneilIx = getCachedOneilIndex(stockMap);
    return (focus || []).map((t) => {
      const s = stockMap?.[t] || {};
      const q = quotes.get(t);
      const L = tickerLayer?.[t];
      const c0 = s.close || s.price;
      const px = q?.rthPrice ?? q?.price ?? s.px_live ?? c0 ?? null;
      const hiLvl = s.hi52_lvl ?? (c0 && s.off_52w_high != null ? c0 / (1 + s.off_52w_high / 100) : null);
      const hi = Math.max(hiLvl || 0, q?.yearHigh || 0) || null;
      const avg10 = (s.last_bar_date && s.last_bar_date === clock.session && s.avg_vol_10d_prior) || s.avg_vol_10d || s.avg_volume_raw;
      let zvr = null;
      if (snapOk && snap.z[t] != null) zvr = snap.z[t];
      else if (q?.volume != null) {
        const exp = expectedVolAt(profiles?.p?.[t], rm);
        zvr = exp ? +(q.volume / exp).toFixed(2) : avg10 ? +(q.volume / (avg10 * frac)).toFixed(2) : null;
      }
      if (zvr == null) {
        zvr = zvrFor(s.ticker ? s : { ...s, ticker: t }, q, profiles) ?? (s.rel_volume > 0 ? s.rel_volume : null);
      }
      const chg = q?.change ?? (q?.previousClose && px ? (px / q.previousClose - 1) * 100 : s.chg_live ?? s.change_pct ?? null);
      const adr = s.adr20 ?? s.adr_pct ?? null;
      const rs = s.rs_rank ?? null;
      const lod = q?.dayLow ?? q?.low ?? s.day_low ?? null;
      const pos = px > 0 && lod > 0 && lod < px
        ? computeRiskPosition({ entry: px, stop: lod, riskUsd: riskUsd || 1500, adrPct: adr })
        : null;
      const plan = pos
        ? formatOrderPlan({
            ticker: t,
            entry: pos.entry,
            stop: pos.stop,
            riskPct: pos.riskPct,
            shares: pos.shares,
            riskUsd: pos.riskUsd,
            target2R: pos.target2R,
          })
        : "";
      const oneil = s.ticker ? evaluateOneilSellSignals(s, q, oneilIx) : { flags: [], severity: "ok", hold8w: false };
      const gradeEval = evalSetupGrade({ s, q, layer: L, tiers, profiles, stockMap, tickerLayer, rsLayers: rsRot?.layers });
      const flagColor = getFlagColor(flags, t);
      const fromOpen = q?.open && px ? (px / q.open - 1) * 100 : null;
      const cr = closingRange(q, s);
      const exec = evaluateExecutionFlags(
        { chg, zvr, cr, fromOpen, open: q?.open, price: px, prevClose: q?.previousClose ?? c0 },
        s
      );
      return {
        t, s, q, px, chg, zvr, rs, adr, lod, pos, plan,
        riskPct: pos?.riskPct ?? null,
        flagColor,
        flag: flagColor ? FLAG_ORDER.indexOf(flagColor) : FLAG_ORDER.length,
        gradeEval,
        gradeScore: gradeEval?.score ?? null,
        exec,
        execRank: exec.sortRank,
        thrust: stockThrust(chg, zvr, adr),
        fromOpen,
        cr,
        offHi: hi && px ? (px / hi - 1) * 100 : (s.off_52w_high ?? null),
        eps: s.eps_rating ?? null,
        epsTip: s.eps_tip,
        epsAcc: s.eps_accel,
        layer: resolveLayerName(L, s),
        layerSt: L?.st || null,
        armed: alertsByTicker.get(t) || [],
        oneil,
      };
    });
  }, [focus, stockMap, tickerLayer, tiers, quotes, profiles, rsRot, riskUsd, alertsByTicker, flags, clock.session, snapOk, snap, rm, frac]);

  const confirmedCount = useMemo(
    () => rows.filter((r) => r.exec?.isCleanConfirmed).length,
    [rows]
  );

  const visibleRows = useMemo(() => {
    const byFlag = filterByFlag(rows, flags, flagFilter, (r) => r.t);
    const filtered = confirmedOnly ? byFlag.filter((r) => r.exec?.isCleanConfirmed) : byFlag;
    const { k, d } = sort;
    return [...filtered].sort((a, b) => {
      const x = a[k], y = b[k];
      if (x == null && y == null) return a.t.localeCompare(b.t);
      if (x == null) return 1;
      if (y == null) return -1;
      if (typeof x === "string" || typeof y === "string") {
        return (String(x).localeCompare(String(y)) * d) || a.t.localeCompare(b.t);
      }
      return ((x - y) * d) || a.t.localeCompare(b.t);
    });
  }, [rows, flags, flagFilter, confirmedOnly, sort]);

  const handleCopy = (row) => {
    if (!row.plan) return;
    copyText(row.plan, () => {
      setCopiedTicker(row.t);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedTicker(null), 1500);
    });
  };

  const handleToggleAlert = (row) => {
    if (row.armed.length > 0) {
      row.armed.forEach((a) => removeAlert(a.id));
      return;
    }
    const target = row.s?.de_ready && row.s?.de_trigger > 0
      ? row.s.de_trigger
      : (row.px > 0 ? Math.round(row.px * 100) / 100 : null);
    if (target != null) {
      addAlert({
        id: `${row.t}:above:${target}`,
        ticker: row.t,
        type: "above",
        price: target,
        note: row.s?.de_ready && row.s?.de_trigger > 0 ? "DE Trigger" : "Focus Pivot",
      });
    } else {
      addAlert({ id: `${row.t}:orh:live`, ticker: row.t, type: "orh", price: null, note: "ORH Break" });
    }
  };

  const thCompact = (align = "left") => ({ ...th(A, align), padding: "5px 6px" });
  const tdCompact = (align = "left") => ({ ...td(A, align), padding: "5px 6px", fontSize: 11.5 });
  const col = (k, label, align = "right", title) => (
    <th
      style={{ ...thCompact(align), cursor: "pointer", userSelect: "none", color: sort.k === k ? A.text : A.textMuted }}
      title={title}
      onClick={() => setSort((p) => ({
        k,
        d: p.k === k ? -p.d : (k === "flag" || k === "layer" || k === "riskPct" ? 1 : -1),
      }))}
    >
      {label}{sort.k === k ? (sort.d < 0 ? " ▼" : " ▲") : ""}
    </th>
  );

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        <form onSubmit={addFocusTickers} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Add to Focus (NVDA, CLS)…"
            style={{
              background: A.bg,
              border: `1px solid ${A.border}`,
              borderRadius: 5,
              padding: "3px 8px",
              fontSize: 11,
              fontFamily: MONO,
              color: A.text,
              width: 175,
              outline: "none",
            }}
          />
          <button
            type="submit"
            style={{
              background: `${A.cyan}1f`,
              border: `1px solid ${A.cyan}`,
              color: A.cyan,
              borderRadius: 5,
              padding: "3px 8px",
              fontSize: 10.5,
              fontWeight: 700,
              fontFamily: MONO,
              cursor: "pointer",
            }}
          >
            ⚡ Add
          </button>
        </form>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10.5, fontFamily: MONO, color: A.textMuted }}>
          <span>RISK $</span>
          <input
            type="number"
            min="10"
            step="50"
            value={riskUsd}
            onChange={(e) => updateRiskUsd(e.target.value)}
            style={{
              width: 58,
              background: A.bg,
              border: `1px solid ${A.border}`,
              borderRadius: 4,
              padding: "2px 5px",
              fontSize: 10.5,
              fontFamily: MONO,
              color: A.text,
              fontWeight: 700,
              outline: "none",
            }}
          />
        </label>
        <ConfirmedOnlyBtn
          A={A}
          active={confirmedOnly}
          count={confirmedCount}
          total={rows.length}
          onToggle={() => setConfirmedOnly((v) => !v)}
        />
        <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6 }}>
          <CopyTickersBtn tickers={visibleRows.map((r) => r.t)} A={A} label="Copy List" />
          {at && focus.length > 0 && (
            <span style={{ fontSize: 10, color: A.textMuted, fontFamily: MONO }}>
              {at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
        </span>
      </div>

      <FlagFilterBar
        A={A}
        totalCount={rows.length}
        counts={focusFlagCounts}
        value={flagFilter}
        onChange={setFlagFilter}
      />

      {visibleRows.length === 0 ? (
        <div style={{ fontSize: 11.5, color: A.textMuted, padding: "18px 8px", textAlign: "center", border: `1px dashed ${A.border}`, borderRadius: 8 }}>
          {rows.length > 0
            ? confirmedOnly
              ? "No Focus tickers pass Confirmed Only (ZVR ≥ 1.3×, CR ≥ 75%, no squat/gap-fade flags) right now."
              : "No Focus tickers match that flag filter."
            : <>No Focus names yet. Click <strong style={{ color: A.cyan }}>⚡FC</strong> in any chart header or add tickers above to track your high-priority execution setups live.</>}
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead style={{ background: A.bgCard || A.bg }}>
              <tr>
                {col("flag", "Ticker", "left", "Click to group by flag colour")}
                {col("zvr", "ZVR", "right", "Relative volume at time: today's volume ÷ the stock's average volume by this time of day. 1.00 = normal pace. After hours: the last value from the session")}
                {col("gradeScore", "Score", "left", "ThemePulse Factor Score & Percentile (P1–P99) — click any badge for breakdown")}
                {col("execRank", "Exec", "left", "Intraday Execution Guardrail (VOL OK vs GAP FADE / THIN VOL / CHASE / WEAK CR) — click to sort cleanest first")}
                {col("chg", "Chg")}
                {col("thrust", "Thrust", "right", "ADR-adjusted Stock Thrust: (Chg% ÷ ADR%) × ZVR")}
                {col("fromOpen", "From open")}
                {col("cr", "CR%", "right", "Closing Range — where price sits in today's low-to-high range")}
                {col("adr", "ADR")}
                {col("offHi", "Off high")}
                {col("rs", "RS")}
                {col("eps", "EPS", "right", EPS_TIP)}
                {col("layer", "Layer", "left", "Sort by Theme / Industry Layer")}
                {col("riskPct", "LOD / Risk%", "right", "Today's Low (LOD) stop and distance from current price — click to sort by tightest risk%")}
                <th style={thCompact("right")}>Act</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((r) => {
                const isSelected = chartTicker === r.t;
                const isCopied = copiedTicker === r.t;
                const cHex = r.flagColor ? flagHex(r.flagColor, A) : null;
                const hl = flagRowHighlight(cHex, { selected: isSelected, selectedAccent: A.cyan, hoverBg: A.bgHover });
                return (
                  <tr
                    key={r.t}
                    data-nav={r.t}
                    className={isSelected ? "tp-click-row tp-row-active" : "tp-click-row"}
                    onClick={() => onTicker?.(r.t)}
                    style={{
                      cursor: "pointer",
                      background: hl.background,
                      boxShadow: hl.boxShadow,
                    }}
                  >
                    <td style={tdCompact()}>
                      <FlagButton t={r.t} A={A} />
                      <span style={{ color: A.text, fontWeight: 700, fontFamily: MONO }}>{r.t}</span>
                      <TierMark t={r.t} />
                      <EarningsBadge s={r.s} />
                      {r.oneil?.flags?.slice(0, 2).map((f) => {
                        const fc = f.tone === "red" ? A.red : f.tone === "amber" ? "#fbbf24" : A.green;
                        return (
                          <span
                            key={f.code}
                            title={f.tip}
                            style={{
                              marginLeft: 4,
                              padding: "0.5px 4px",
                              borderRadius: 3,
                              fontSize: 9,
                              fontWeight: 800,
                              fontFamily: MONO,
                              color: fc,
                              background: `${fc}1f`,
                              border: `1px solid ${fc}55`,
                              whiteSpace: "nowrap",
                            }}
                          >
                            {f.code}
                          </span>
                        );
                      })}
                    </td>
                    <td style={{ ...tdCompact("right"), color: r.zvr >= 1.5 ? A.green : r.zvr >= 1 ? A.text : A.textMuted, fontWeight: r.zvr >= 1.5 ? 700 : 400 }}>
                      {r.zvr == null ? "—" : r.zvr.toFixed(2)}
                    </td>
                    <td style={tdCompact("left")}>
                      <SetupGradePill A={A} evalObj={r.gradeEval} onInspect={onInspectGrade} />
                    </td>
                    <td style={tdCompact("left")}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <ExecFlagBadge A={A} exec={r.exec} />
                        <SectorStrikePill A={A} sector={r.s?.sector} industry={r.s?.industry} ticker={r.t} hideNeutral />
                      </div>
                    </td>
                    <td title={r.px != null ? `Price ${fmtPx(r.px)}` : ""} style={{ ...tdCompact("right"), color: (r.chg ?? 0) >= 0 ? A.green : A.red, fontWeight: 600 }}>
                      {fmtPct(r.chg, 2)}
                    </td>
                    <td style={{ ...tdCompact("right"), color: r.thrust == null ? A.textMuted : r.thrust > 0 ? A.green : r.thrust < 0 ? A.red : A.textMuted, fontWeight: r.thrust != null && Math.abs(r.thrust) >= 1.5 ? 700 : 500, fontFamily: MONO }}>
                      {r.thrust != null ? `${r.thrust > 0 ? "+" : ""}${r.thrust.toFixed(1)}` : "—"}
                    </td>
                    <td style={{ ...tdCompact("right"), color: (r.fromOpen ?? 0) >= 0 ? A.green : A.red, fontWeight: 700 }}>
                      {fmtPct(r.fromOpen, 2)}
                    </td>
                    <td style={{ ...tdCompact("right"), color: r.cr == null ? A.textMuted : r.cr >= 75 ? A.green : r.cr >= 50 ? A.yellow : A.red, fontWeight: 600 }}>
                      {r.cr == null ? "—" : `${r.cr}%`}
                    </td>
                    <td style={tdCompact("right")}>
                      {r.adr == null ? "—" : `${r.adr.toFixed(1)}%`}
                    </td>
                    <td style={tdCompact("right")}>
                      {fmtPct(r.offHi, 1)}
                    </td>
                    <td style={{ ...tdCompact("right"), color: r.rs >= 90 ? A.green : r.rs >= 70 ? A.yellow : r.rs != null ? A.red : A.textMuted }}>
                      {r.rs ?? "—"}
                    </td>
                    <td title={r.epsTip || ""} style={{ ...tdCompact("right"), color: r.eps >= 80 ? A.green : r.eps >= 50 ? A.yellow : r.eps != null ? A.red : A.textMuted }}>
                      {r.eps ?? "—"}{r.epsAcc ? <span style={{ color: A.green, fontSize: 9.5 }}>▲</span> : null}
                    </td>
                    <td style={{ ...tdCompact(), fontSize: 11, maxWidth: 130, overflow: "hidden", textOverflow: "ellipsis" }}>
                      <LayerLink r={r} A={A} onLayer={onLayer} />
                    </td>
                    <td style={{ ...tdCompact("right"), whiteSpace: "nowrap" }}>
                      {r.pos ? (
                        <span title={`Price ${fmtPx(r.px)} · LOD $${r.pos.stop.toFixed(2)} · ${r.pos.shares} sh ($${r.pos.positionUsd.toLocaleString()}) · +2R $${r.pos.target2R.toFixed(2)}`}>
                          <span style={{ color: A.textDim }}>{fmtPx(r.pos.stop)}</span>{" "}
                          <span style={{ color: r.pos.exceedsAdr ? A.yellow : A.red, fontWeight: 700 }}>
                            -{r.pos.riskPct.toFixed(1)}%
                          </span>
                        </span>
                      ) : r.lod > 0 ? (
                        <span style={{ color: A.textMuted }}>{fmtPx(r.lod)}</span>
                      ) : "—"}
                    </td>
                    <td style={tdCompact("right")} onClick={(e) => e.stopPropagation()}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <button
                          type="button"
                          onClick={() => handleCopy(r)}
                          disabled={!r.plan}
                          title={r.plan || "Need price > LOD to format plan"}
                          style={{
                            background: isCopied ? `${A.green}22` : "transparent",
                            border: `1px solid ${isCopied ? A.green : A.borderLight || A.border}`,
                            color: isCopied ? A.green : A.textDim,
                            borderRadius: 4,
                            padding: "1px 6px",
                            fontSize: 10,
                            fontFamily: MONO,
                            fontWeight: 700,
                            cursor: r.plan ? "pointer" : "default",
                            opacity: r.plan ? 1 : 0.4,
                          }}
                        >
                          {isCopied ? "✓" : "Copy Plan"}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleAlert(r)}
                          title={r.armed.length ? `${r.armed.length} alert armed — click to disarm` : `Arm quick pivot alert for ${r.t}`}
                          style={{
                            background: r.armed.length ? `${A.yellow}22` : "transparent",
                            border: `1px solid ${r.armed.length ? A.yellow : A.borderLight || A.border}`,
                            color: r.armed.length ? A.yellow : A.textMuted,
                            borderRadius: 4,
                            padding: "1px 5px",
                            fontSize: 10,
                            fontFamily: MONO,
                            fontWeight: 700,
                            cursor: "pointer",
                          }}
                        >
                          {r.armed.length ? `🔔 ${r.armed.length}` : "🔔"}
                        </button>
                        <button
                          type="button"
                          onClick={() => removeFocus(r.t)}
                          title={`Remove ${r.t} from Focus`}
                          style={{
                            background: "transparent",
                            border: "none",
                            color: A.textMuted,
                            cursor: "pointer",
                            fontSize: 11,
                            padding: "0 3px",
                          }}
                        >
                          ✕
                        </button>
                      </span>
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

// ── Tab 2: Lists (Portfolio & Watchlist + O'Neil Sell-Rule & 8-Week Hold Monitor) ──
function ListsTab({ A, stockMap, tickerLayer, onTicker, chartTicker, onLayer, onInspectGrade }) {
  const [portfolio, setPortfolio] = useLocalStorageList("themepulse-portfolio");
  const [watchlist, setWatchlist] = useLocalStorageList("themepulse-watchlist");

  const oneilAlerts = useMemo(() => {
    const oneilIx = getCachedOneilIndex(stockMap);
    const out = [];
    const seen = new Set();
    const scanList = (list, bucket) => {
      for (const raw of list || []) {
        const t = String(raw || "").trim().toUpperCase();
        if (!t || seen.has(t)) continue;
        seen.add(t);
        const s = stockMap?.[t];
        if (!s) continue;
        const res = evaluateOneilSellSignals(s, null, oneilIx);
        if (res.flags.length > 0) {
          out.push({ t, bucket, flags: res.flags, severity: res.severity });
        }
      }
    };
    scanList(portfolio, "PORT");
    scanList(watchlist, "WATCH");
    const ord = { danger: 3, warn: 2, hold: 1, ok: 0 };
    out.sort((a, b) => (ord[b.severity] - ord[a.severity]) || (a.bucket === "PORT" ? -1 : 1) || a.t.localeCompare(b.t));
    return out;
  }, [portfolio, watchlist, stockMap]);

  return (
    <div>
      {oneilAlerts.length > 0 && (
        <div
          style={{
            marginBottom: 10,
            padding: "7px 9px",
            borderRadius: 7,
            background: A.bgRow,
            border: `1px solid ${A.border}`,
          }}
        >
          <div style={{ fontSize: 10, fontFamily: MONO, fontWeight: 800, color: "#fbbf24", letterSpacing: 0.4, marginBottom: 6 }}>
            O&apos;NEIL SELL-RULE &amp; 8-WEEK HOLD MONITOR ({oneilAlerts.length})
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {oneilAlerts.map((item) => {
              const f0 = item.flags[0];
              const fc = f0.tone === "red" ? A.red : f0.tone === "amber" ? "#fbbf24" : A.green;
              const isSel = chartTicker === item.t;
              return (
                <button
                  key={item.t}
                  type="button"
                  onClick={() => onTicker?.(item.t)}
                  title={item.flags.map((f) => `${f.code}: ${f.tip}`).join("\n")}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    padding: "2.5px 7px",
                    borderRadius: 5,
                    fontSize: 10.5,
                    fontFamily: MONO,
                    background: isSel ? `${fc}28` : `${fc}14`,
                    border: `1px solid ${isSel ? fc : `${fc}55`}`,
                    color: A.text,
                    cursor: "pointer",
                  }}
                >
                  <span style={{ fontSize: 8.5, color: A.textMuted, fontWeight: 700 }}>{item.bucket}</span>
                  <span style={{ fontWeight: 800 }}>{item.t}</span>
                  {item.flags.slice(0, 2).map((f) => {
                    const c = f.tone === "red" ? A.red : f.tone === "amber" ? "#fbbf24" : A.green;
                    return (
                      <span key={f.code} style={{ color: c, fontWeight: 800, fontSize: 9.5 }}>
                        {f.code}
                      </span>
                    );
                  })}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <WatchlistPortfolioTab
        A={A}
        stockMap={stockMap}
        tickerLayer={tickerLayer}
        onTicker={onTicker}
        chartTicker={chartTicker}
        onLayer={onLayer}
        portfolio={portfolio}
        setPortfolio={setPortfolio}
        watchlist={watchlist}
        setWatchlist={setWatchlist}
        fullHeight
        onInspectGrade={onInspectGrade}
      />
    </div>
  );
}

// ── Tab 3: Alerts (Custom Pivot / Stop / ORH + Audio Toggle) ─────────────────
function AlertsTab({ A, stockMap, tickerLayer, onTicker, chartTicker, active, onInspectGrade }) {
  const { alerts, addAlert, removeAlert, clearAlerts } = useCustomAlerts();
  const tiers = useContext(TierCtx);
  const profiles = useRvolProfiles();
  const rsRot = useJson("/data/rs_rotation.json");
  const flags = useFlags();
  const [flagFilter, setFlagFilter] = useState(null);
  const [ticker, setTicker] = useState(chartTicker || "");
  const [type, setType] = useState("above");
  const [price, setPrice] = useState("");
  const [note, setNote] = useState("");
  const [audioOn, setAudioOn] = useState(isAlertAudioEnabled);

  useEffect(() => {
    if (chartTicker && !ticker) setTicker(chartTicker);
  }, [chartTicker, ticker]);

  useEffect(() => {
    const onAudio = (e) => {
      if (typeof e?.detail === "boolean") setAudioOn(e.detail);
      else setAudioOn(isAlertAudioEnabled());
    };
    window.addEventListener("tp-alerts-audio-changed", onAudio);
    return () => window.removeEventListener("tp-alerts-audio-changed", onAudio);
  }, []);

  const tickers = useMemo(() => [...new Set((alerts || []).map((a) => a.ticker))], [alerts]);
  const alertFlagCounts = useMemo(
    () => summarizeFlagCounts(flags, tickers),
    [flags, tickers]
  );
  const visibleAlerts = useMemo(
    () => filterByFlag(alerts, flags, flagFilter, (a) => a.ticker),
    [alerts, flags, flagFilter]
  );
  const { quotes } = useScanQuotes(tickers, active);

  const toggleAudio = () => {
    const next = !audioOn;
    setAudioOn(next);
    setAlertAudioEnabled(next);
    if (next) playAlertChime();
  };

  const onSubmit = (e) => {
    e.preventDefault();
    const sym = String(ticker || "").trim().toUpperCase();
    if (!sym) return;
    const pNum = price !== "" ? Number(price) : null;
    if (type !== "orh" && !(pNum > 0)) return;
    const lvl = pNum > 0 ? Math.round(pNum * 100) / 100 : null;
    addAlert({
      id: `${sym}:${type}:${lvl ?? "live"}`,
      ticker: sym,
      type,
      price: lvl,
      note: note.trim(),
    });
    setPrice("");
    setNote("");
  };

  const typeMeta = {
    above: { label: "Above Pivot", badge: "PIVOT", color: A.cyan },
    below: { label: "Below Stop", badge: "STOP", color: A.red },
    orh: { label: "ORH Break", badge: "ORH", color: A.green },
  };

  const fieldStyle = {
    background: A.bg,
    border: `1px solid ${A.border}`,
    borderRadius: 5,
    padding: "4px 7px",
    fontSize: 11,
    fontFamily: MONO,
    color: A.text,
    outline: "none",
  };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 11, color: A.textMuted }}>
          Polled every 60s during RTH alongside Portfolio, Focus &amp; Watchlist.
        </span>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            onClick={toggleAudio}
            style={{
              background: audioOn ? `${A.cyan}1f` : "transparent",
              border: `1px solid ${audioOn ? A.cyan : A.border}`,
              color: audioOn ? A.cyan : A.textMuted,
              borderRadius: 5,
              padding: "3px 8px",
              fontSize: 10.5,
              fontFamily: MONO,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            {audioOn ? "🔊 Audio Ping ON" : "🔇 Audio Ping OFF"}
          </button>
          {alerts.length > 0 && (
            <button
              type="button"
              onClick={() => clearAlerts()}
              style={{
                background: "transparent",
                border: `1px solid ${A.border}`,
                color: A.textMuted,
                borderRadius: 5,
                padding: "3px 8px",
                fontSize: 10.5,
                fontFamily: MONO,
                cursor: "pointer",
              }}
            >
              Clear All
            </button>
          )}
        </div>
      </div>

      <form
        onSubmit={onSubmit}
        style={{
          display: "flex",
          gap: 6,
          flexWrap: "wrap",
          alignItems: "center",
          padding: 8,
          borderRadius: 8,
          background: A.bgRow,
          border: `1px solid ${A.border}`,
          marginBottom: 12,
        }}
      >
        <input
          value={ticker}
          onChange={(e) => setTicker(e.target.value.toUpperCase())}
          placeholder="TICKER"
          style={{ ...fieldStyle, width: 76, textTransform: "uppercase", fontWeight: 700 }}
        />
        <select
          value={type}
          onChange={(e) => setType(e.target.value)}
          style={{ ...fieldStyle, cursor: "pointer" }}
        >
          <option value="above">Above Pivot</option>
          <option value="below">Below Stop</option>
          <option value="orh">ORH Break</option>
        </select>
        <input
          type="number"
          step="0.01"
          min="0"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          placeholder={type === "orh" ? "ORH $ (opt)" : "Price $"}
          style={{ ...fieldStyle, width: 92 }}
        />
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Note (optional)"
          style={{ ...fieldStyle, flex: "1 1 120px", minWidth: 100 }}
        />
        <button
          type="submit"
          style={{
            background: `${A.green}22`,
            border: `1px solid ${A.green}`,
            color: A.green,
            borderRadius: 5,
            padding: "4px 10px",
            fontSize: 11,
            fontFamily: MONO,
            fontWeight: 700,
            cursor: "pointer",
          }}
        >
          + Arm
        </button>
      </form>

      <FlagFilterBar
        A={A}
        totalCount={alerts.length}
        counts={alertFlagCounts}
        value={flagFilter}
        onChange={setFlagFilter}
      />

      {visibleAlerts.length === 0 ? (
        <div style={{ fontSize: 11.5, color: A.textMuted, padding: "18px 8px", textAlign: "center", border: `1px dashed ${A.border}`, borderRadius: 8 }}>
          {alerts.length > 0
            ? "No armed alerts match that flag filter."
            : <>No armed custom alerts. Use the form above or click <strong style={{ color: A.yellow }}>🔔 Alert</strong> in the chart risk bar.</>}
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={th(A, "left")} title="ThemePulse Factor Score & Percentile (P1–P99) — click any badge for breakdown">Score</th>
                <th style={th(A, "left")}>Ticker</th>
                <th style={th(A, "left")}>Trigger</th>
                <th style={th(A, "right")}>Target</th>
                <th style={th(A, "right")}>Live</th>
                <th style={th(A, "right")}>Dist</th>
                <th style={th(A, "left")}>Note</th>
                <th style={th(A, "right")}></th>
              </tr>
            </thead>
            <tbody>
              {visibleAlerts.map((a) => {
                const m = typeMeta[a.type] || typeMeta.above;
                const q = quotes.get(a.ticker);
                const st = stockMap?.[a.ticker];
                const livePx = q?.rthPrice ?? q?.price ?? st?.px_live ?? st?.close ?? null;
                const targetPx = a.type === "orh" ? (q?.orh ?? a.price) : a.price;
                const distPct = livePx > 0 && targetPx > 0 ? ((targetPx / livePx) - 1) * 100 : null;
                const flagC = getFlagColor(flags, a.ticker);
                const cHex = flagC ? flagHex(flagC, A) : null;
                const isSel = chartTicker === a.ticker;
                const hl = flagRowHighlight(cHex, { selected: isSel, selectedAccent: A.yellow, hoverBg: A.bgHover });
                const gradeEval = evalSetupGrade({ s: st, q, layer: tickerLayer?.[a.ticker], tiers, profiles, stockMap, tickerLayer, rsLayers: rsRot?.layers });
                return (
                  <tr
                    key={a.id}
                    data-nav={a.ticker}
                    onClick={() => onTicker?.(a.ticker)}
                    style={{
                      cursor: "pointer",
                      background: hl.background,
                      boxShadow: hl.boxShadow,
                    }}
                  >
                    <td style={td(A)}>
                      <SetupGradePill A={A} evalObj={gradeEval} onInspect={onInspectGrade} />
                    </td>
                    <td style={{ ...td(A), fontFamily: MONO, fontWeight: 700, color: A.text }}>
                      <FlagButton t={a.ticker} A={A} />
                      {a.ticker}
                    </td>
                    <td style={td(A)}>
                      <span
                        style={{
                          fontSize: 9.5,
                          fontWeight: 800,
                          fontFamily: MONO,
                          padding: "1px 5px",
                          borderRadius: 3,
                          color: m.color,
                          background: `${m.color}1f`,
                          border: `1px solid ${m.color}66`,
                        }}
                      >
                        {m.badge}
                      </span>
                    </td>
                    <td style={{ ...td(A, "right"), color: A.text, fontWeight: 700 }}>
                      {targetPx != null ? fmtPx(targetPx) : "Live ORH"}
                    </td>
                    <td style={{ ...td(A, "right"), color: A.textDim }}>
                      {fmtPx(livePx)}
                    </td>
                    <td style={{ ...td(A, "right"), color: distPct == null ? A.textMuted : Math.abs(distPct) <= 1 ? A.yellow : A.textDim }}>
                      {fmtPct(distPct, 1)}
                    </td>
                    <td style={{ ...td(A), color: A.textMuted, maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {a.note || "—"}
                    </td>
                    <td style={td(A, "right")} onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => removeAlert(a.id)}
                        title="Delete alert"
                        style={{ background: "transparent", border: "none", color: A.textMuted, cursor: "pointer", fontSize: 11 }}
                      >
                        ✕
                      </button>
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

// ── Tab 4: Journal (Schwab CSV → Minervini Post-Analysis) ────────────────────
function JournalTab({ A, onTicker, chartTicker }) {
  const { allTrades, importTrades, clearJournal } = useJournalTrades();
  const flags = useFlags();
  const [filter, setFilter] = useState("all"); // "all" | "stock" | "option"
  const [csvOpen, setCsvOpen] = useState(() => allTrades.length === 0);
  const [csvText, setCsvText] = useState("");
  const [status, setStatus] = useState(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef(null);

  const runImport = useCallback((raw) => {
    const parsed = parseSchwabAllRealized(raw);
    if (!parsed.trades.length) {
      setStatus({ ok: false, text: parsed.errors[0] || "No closed stock or option rows found." });
      return;
    }
    const res = importTrades(parsed.trades);
    setStatus({
      ok: true,
      text: `Imported ${res.added} new (${parsed.stockCount} stocks, ${parsed.optionCount} options)${res.enriched ? ` · ${res.enriched} enriched` : ""}${res.duplicates ? ` · ${res.duplicates} dupes skipped` : ""}`,
    });
    setCsvText("");
    setCsvOpen(false);
  }, [importTrades]);

  const onDropFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => runImport(String(reader.result || ""));
    reader.readAsText(file);
  };

  const kpi = useMemo(
    () => summarizePostAnalysis(allTrades, { assetType: filter }),
    [allTrades, filter]
  );
  const counts = useMemo(() => {
    let stocks = 0;
    let options = 0;
    for (const t of allTrades) {
      if (t.assetType === "stock") stocks++;
      else options++;
    }
    return { all: allTrades.length, stock: stocks, option: options };
  }, [allTrades]);

  const kpiTile = (label, value, color, tip) => (
    <div
      key={label}
      title={tip}
      style={{
        flex: "1 1 82px",
        minWidth: 78,
        padding: "6px 7px",
        borderRadius: 6,
        background: A.bgRow,
        border: `1px solid ${A.border}`,
      }}
    >
      <div style={{ fontSize: 9, fontWeight: 700, color: A.textMuted, textTransform: "uppercase", letterSpacing: 0.4 }}>
        {label}
      </div>
      <div style={{ fontSize: 12, fontWeight: 800, fontFamily: MONO, color: color || A.text, marginTop: 2, fontVariantNumeric: "tabular-nums" }}>
        {value}
      </div>
    </div>
  );

  return (
    <div>
      {/* Compact 1-row Minervini Post-Analysis KPI strip */}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        {kpiTile(
          "Win%",
          kpi.winRatePct != null ? `${kpi.winRatePct.toFixed(1)}%` : "—",
          kpi.winRatePct == null ? A.textMuted : kpi.winRatePct >= 45 ? A.green : kpi.winRatePct >= 35 ? A.yellow : A.red,
          `Batting Avg: ${kpi.wins}W / ${kpi.losses}L${kpi.breakevens ? ` / ${kpi.breakevens}BE` : ""} (${kpi.count} closed trades)`
        )}
        {kpiTile(
          "Avg W / L",
          kpi.avgGainPct != null || kpi.avgLossPct != null
            ? `${kpi.avgGainPct != null ? `+${kpi.avgGainPct.toFixed(1)}` : "—"} / ${kpi.avgLossPct != null ? kpi.avgLossPct.toFixed(1) : "—"}%`
            : "—",
          A.text,
          `Avg Win ${fmtPct(kpi.avgGainPct)} (${fmtUsd(kpi.avgGainUsd)}) · Avg Loss ${fmtPct(kpi.avgLossPct)} (${fmtUsd(kpi.avgLossUsd)})`
        )}
        {kpiTile(
          "G/L Ratio",
          kpi.gainLossRatio != null ? `${kpi.gainLossRatio.toFixed(2)}×` : "—",
          kpi.gainLossRatio == null ? A.textMuted : kpi.gainLossRatio >= 2 ? A.green : kpi.gainLossRatio >= 1.2 ? A.yellow : A.red,
          `Avg Gain % ÷ |Avg Loss %| · Profit Factor: ${kpi.profitFactor != null ? kpi.profitFactor.toFixed(2) : "—"}`
        )}
        {kpiTile(
          "Expectancy",
          kpi.expectancyPct != null ? fmtPct(kpi.expectancyPct, 2) : fmtUsd(kpi.expectancyUsd),
          kpi.expectancyPct == null ? A.textMuted : kpi.expectancyPct > 0 ? A.green : A.red,
          `Expected return per trade: ${fmtPct(kpi.expectancyPct, 2)} (${fmtUsd(kpi.expectancyUsd)}/trade) · Net P&L ${fmtUsd(kpi.totalRealized)}`
        )}
        {kpiTile(
          ">8% Drag",
          kpi.stopViolationCount > 0 ? `-${fmtUsd(kpi.stopDragUsd, false)}` : "Clean ✓",
          kpi.stopViolationCount > 0 ? A.red : A.green,
          kpi.stopViolationCount > 0
            ? `${kpi.stopViolationCount} loss${kpi.stopViolationCount > 1 ? "es" : ""} exceeded -8% stop cap, dragging P&L by ${fmtUsd(kpi.stopDragUsd, false)} (${kpi.stopDragPct > 0 ? `+${kpi.stopDragPct.toFixed(2)}%` : ""}/trade). Capped Net P&L: ${fmtUsd(kpi.hypotheticalRealizedUsd)}`
            : "Zero losses exceeded Minervini's 8% hard stop cap."
        )}
        {kpiTile(
          "Hold W/L",
          kpi.medianHoldWinDays != null || kpi.medianHoldLossDays != null
            ? `${kpi.medianHoldWinDays ?? "—"}d / ${kpi.medianHoldLossDays ?? "—"}d`
            : "—",
          kpi.medianHoldWinDays != null && kpi.medianHoldLossDays != null && kpi.medianHoldWinDays >= kpi.medianHoldLossDays ? A.green : A.textDim,
          `Median hold days: Winners ${kpi.medianHoldWinDays ?? "—"}d (avg ${kpi.avgHoldWinDays ?? "—"}d) vs Losers ${kpi.medianHoldLossDays ?? "—"}d (avg ${kpi.avgHoldLossDays ?? "—"}d)`
        )}
      </div>

      {/* Controls + filter pills */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
        {[
          ["all", "All", counts.all],
          ["stock", "Stocks", counts.stock],
          ["option", "Options", counts.option],
        ].map(([k, label, n]) => {
          const on = filter === k;
          return (
            <button
              key={k}
              type="button"
              onClick={() => setFilter(k)}
              style={{
                background: on ? A.bgHover : "transparent",
                border: `1px solid ${on ? A.borderLight || A.border : A.border}`,
                color: on ? A.text : A.textMuted,
                borderRadius: 5,
                padding: "2px 8px",
                fontSize: 10.5,
                fontWeight: on ? 700 : 600,
                cursor: "pointer",
              }}
            >
              {label} <span style={{ fontFamily: MONO, fontSize: 10, color: A.textMuted }}>{n}</span>
            </button>
          );
        })}
        <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6 }}>
          {kpi.count > 0 && (
            <span style={{ fontSize: 11, fontFamily: MONO, fontWeight: 700, color: kpi.totalRealized >= 0 ? A.green : A.red }}>
              Net {fmtUsd(kpi.totalRealized)}
            </span>
          )}
          <button
            type="button"
            onClick={() => setCsvOpen((v) => !v)}
            style={{
              background: csvOpen ? `${A.cyan}1f` : "transparent",
              border: `1px solid ${csvOpen ? A.cyan : A.borderLight || A.border}`,
              color: csvOpen ? A.cyan : A.textDim,
              borderRadius: 5,
              padding: "2px 8px",
              fontSize: 10.5,
              fontFamily: MONO,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            {csvOpen ? "Hide CSV" : "+ Import Schwab CSV"}
          </button>
          {counts.all > 0 && (
            <button
              type="button"
              onClick={() => {
                if (confirm("Clear synced journal trades across devices?")) {
                  clearJournal(filter);
                  setStatus(null);
                }
              }}
              style={{
                background: "transparent",
                border: `1px solid ${A.border}`,
                color: A.textMuted,
                borderRadius: 5,
                padding: "2px 7px",
                fontSize: 10,
                fontFamily: MONO,
                cursor: "pointer",
              }}
            >
              Clear
            </button>
          )}
        </span>
      </div>

      {status && (
        <div
          style={{
            fontSize: 10.5,
            fontFamily: MONO,
            padding: "5px 8px",
            borderRadius: 6,
            marginBottom: 8,
            color: status.ok ? A.green : A.red,
            background: status.ok ? `${A.green}14` : `${A.red}14`,
            border: `1px solid ${status.ok ? A.green : A.red}44`,
          }}
        >
          {status.text}
        </div>
      )}

      {/* Paste / Drop Schwab Realized Gain/Loss CSV */}
      {csvOpen && (
        <div
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const f = e.dataTransfer?.files?.[0];
            if (f) onDropFile(f);
          }}
          style={{
            padding: 10,
            borderRadius: 8,
            marginBottom: 10,
            background: dragging ? A.bgHover : A.bgRow,
            border: `1px dashed ${dragging ? A.cyan : A.borderLight || A.border}`,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
            <span style={{ fontSize: 10.5, color: A.textDim, fontWeight: 600 }}>
              Paste or drop Schwab Realized Gain/Loss CSV (parses both Stocks &amp; Options)
            </span>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              style={{
                background: "transparent",
                border: `1px solid ${A.borderLight || A.border}`,
                color: A.textDim,
                borderRadius: 4,
                padding: "2px 7px",
                fontSize: 10,
                fontFamily: MONO,
                cursor: "pointer",
              }}
            >
              Choose .csv
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.txt,text/csv"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onDropFile(f);
                e.target.value = "";
              }}
            />
          </div>
          <textarea
            rows={4}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder={'Symbol,Name,Opened Date,Closed Date,Quantity,Proceeds,Cost Basis\n"NVDA","NVIDIA CORP",04/01/2026,04/12/2026,100,"$14,800.00","$13,000.00"'}
            style={{
              width: "100%",
              boxSizing: "border-box",
              background: A.bg,
              border: `1px solid ${A.border}`,
              borderRadius: 5,
              padding: 7,
              color: A.text,
              fontFamily: MONO,
              fontSize: 10.5,
              outline: "none",
              resize: "vertical",
            }}
          />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 6 }}>
            <button
              type="button"
              disabled={!csvText.trim()}
              onClick={() => runImport(csvText)}
              style={{
                background: csvText.trim() ? `${A.green}22` : "transparent",
                border: `1px solid ${csvText.trim() ? A.green : A.border}`,
                color: csvText.trim() ? A.green : A.textMuted,
                borderRadius: 5,
                padding: "3px 10px",
                fontSize: 10.5,
                fontFamily: MONO,
                fontWeight: 700,
                cursor: csvText.trim() ? "pointer" : "default",
              }}
            >
              Import CSV
            </button>
          </div>
        </div>
      )}

      {/* Filterable closed trades table */}
      {kpi.trades.length === 0 ? (
        <div style={{ fontSize: 11.5, color: A.textMuted, padding: "14px 8px", textAlign: "center" }}>
          No closed trades in this view yet. Import a Schwab Realized Gain/Loss CSV above to compute Minervini post-analysis KPIs.
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead style={{ background: A.bgCard }}>
              <tr>
                <th style={th(A, "left")}>Closed</th>
                <th style={th(A, "left")}>Ticker</th>
                <th style={th(A, "left")}>Type</th>
                <th style={th(A, "right")}>Qty</th>
                <th style={th(A, "right")}>Basis</th>
                <th style={th(A, "right")}>P&amp;L $</th>
                <th style={th(A, "right")}>P&amp;L %</th>
                <th style={th(A, "right")}>Hold</th>
              </tr>
            </thead>
            <tbody>
              {kpi.trades.map((t, idx) => {
                const flagC = getFlagColor(flags, t.underlying);
                const cHex = flagC ? flagHex(flagC, A) : null;
                const isSel = chartTicker === t.underlying;
                const hl = flagRowHighlight(cHex, { selected: isSel, selectedAccent: A.blue, hoverBg: A.bgHover });
                return (
                <tr
                  key={`${t.symbol}-${t.closed || ""}-${t.realized}-${idx}`}
                  data-nav={t.underlying}
                  onClick={() => onTicker?.(t.underlying)}
                  style={{ cursor: "pointer", background: hl.background, boxShadow: hl.boxShadow }}
                >
                  <td style={{ ...td(A), fontFamily: MONO, fontSize: 11, color: A.textMuted }}>
                    {t.closed || "—"}
                  </td>
                  <td style={{ ...td(A), fontFamily: MONO, fontWeight: 700, color: A.text }}>
                    {cHex && (
                      <span
                        title={`Flagged ${flagC}`}
                        style={{ display: "inline-block", width: 7, height: 7, borderRadius: "50%", background: cHex, marginRight: 5, verticalAlign: "middle" }}
                      />
                    )}
                    {t.underlying}
                  </td>
                  <td style={td(A)}>
                    <span
                      style={{
                        fontSize: 9.5,
                        fontFamily: MONO,
                        fontWeight: 700,
                        padding: "1px 4px",
                        borderRadius: 3,
                        color: t.assetType === "stock" ? A.cyan : A.purple || A.blue,
                        background: `${t.assetType === "stock" ? A.cyan : (A.purple || A.blue)}1a`,
                        border: `1px solid ${(t.assetType === "stock" ? A.cyan : (A.purple || A.blue))}55`,
                      }}
                    >
                      {t.assetType === "stock" ? (t.short ? "STK-S" : "STK") : `${t.short ? "S-" : ""}${t.type || "OPT"}`}
                    </span>
                  </td>
                  <td style={{ ...td(A, "right"), color: A.textDim }}>
                    {t.assetType === "stock" ? (t.shares ?? "—") : (t.contracts != null ? `${t.contracts}c` : "—")}
                  </td>
                  <td style={{ ...td(A, "right"), color: A.textDim }}>
                    {t.basis != null ? fmtUsd(t.basis, false) : "—"}
                  </td>
                  <td style={{ ...td(A, "right"), fontWeight: 700, color: t.realized > 0 ? A.green : t.realized < 0 ? A.red : A.textMuted }}>
                    {fmtUsd(t.realized)}
                  </td>
                  <td style={{ ...td(A, "right"), fontWeight: 700, color: t.gainPct == null ? A.textMuted : t.exceeds8PctStop ? A.red : t.gainPct > 0 ? A.green : A.red }}>
                    {t.exceeds8PctStop ? (
                      <span
                        title="Exceeded Minervini's 8% max stop rule"
                        style={{
                          padding: "1px 4px",
                          borderRadius: 3,
                          background: `${A.red}22`,
                          border: `1px solid ${A.red}66`,
                          color: A.red,
                        }}
                      >
                        {fmtPct(t.gainPct)}
                      </span>
                    ) : fmtPct(t.gainPct)}
                  </td>
                  <td style={{ ...td(A, "right"), color: A.textMuted }}>
                    {t.daysHeld != null ? `${t.daysHeld}d` : "—"}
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

// ── Main Slide-Down Left-Column Panel (or Slide-Over Drawer fallback) ────────
if (typeof document !== "undefined" && !document.getElementById("tp-cockpit-anim-css")) {
  const st = document.createElement("style");
  st.id = "tp-cockpit-anim-css";
  st.textContent = `@keyframes tpCockpitSlideDown { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: translateY(0); } }`;
  document.head.appendChild(st);
}

export function FocusCockpitDrawer({
  open = false,
  inline = false,
  onClose,
  initialTab = "focus",
  ARIA: AriaProp,
  stockMap = {},
  tickerLayer = {},
  onTicker,
  chartTicker,
  onLayer,
}) {
  const ctxAria = useAriaTheme();
  const A = AriaProp || ctxAria;
  const [tab, setTab] = useState(initialTab);
  const [whyEval, setWhyEval] = useState(null);
  const [focus, setFocus] = useLocalStorageList("themepulse-focus");
  const [portfolio] = useLocalStorageList("themepulse-portfolio");
  const [watchlist] = useLocalStorageList("themepulse-watchlist");
  const { alerts: customAlerts } = useCustomAlerts();
  const { allTrades } = useJournalTrades();
  const flags = useFlags();
  const latestBrief = useJson("/data/briefs/zanger-latest.json");
  const breadth = useJson("/data/breadth.json");
  const drawerRef = useRef(null);
  const navRef = useRef({ chartTicker, onTicker, onClose });
  navRef.current = { chartTicker, onTicker, onClose };

  const flagCounts = useMemo(() => summarizeFlagCounts(flags), [flags]);

  useEffect(() => {
    if (open && initialTab) setTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") {
        navRef.current.onClose?.();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const el = e.target;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      const isNext = e.key === "ArrowDown" || e.key === "j";
      const isPrev = e.key === "ArrowUp" || e.key === "k";
      if (!isNext && !isPrev) return;
      const box = drawerRef.current;
      if (!box) return;
      const rows = [...box.querySelectorAll("tr[data-nav]")];
      if (!rows.length) return;
      e.preventDefault();
      e.stopPropagation();
      const cur = navRef.current.chartTicker;
      const i = rows.findIndex((r) => r.dataset.nav === cur);
      const j = i < 0
        ? (isNext ? 0 : rows.length - 1)
        : Math.max(0, Math.min(rows.length - 1, i + (isNext ? 1 : -1)));
      if (j === i) return;
      rows[j].scrollIntoView({ block: "nearest" });
      navRef.current.onTicker?.(rows[j].dataset.nav);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  if (!open) return null;

  const tabs = [
    { id: "focus", label: "Focus ⚡", count: focus.length, accent: A.cyan },
    { id: "flagged", label: "Flagged ⚑", count: flagCounts.total, accent: A.gold || "#e3b341", flagDots: true },
    { id: "lists", label: "Lists", count: portfolio.length + watchlist.length, accent: A.green },
    { id: "alerts", label: "Alerts", count: customAlerts.length, accent: A.yellow },
    { id: "journal", label: "Journal", count: allTrades.length, accent: A.blue },
  ];

  const headerEl = (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "10px 14px",
        borderBottom: `1px solid ${A.border}`,
        background: A.bgCardGlass || A.bgCard,
        borderRadius: inline ? "9px 9px 0 0" : 0,
        flexShrink: 0,
        flexWrap: "wrap",
      }}
    >
      <span style={{ fontSize: 13, fontWeight: 800, letterSpacing: "-0.01em", color: A.text, marginRight: 6 }}>
        ⚡ Cockpit
      </span>
      <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
        {tabs.map((t) => {
          const on = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              title={t.flagDots && flagCounts.total > 0
                ? `Flagged tickers — Red ${flagCounts.red} · Blue ${flagCounts.blue} · Gold ${flagCounts.gold}`
                : undefined}
              style={{
                background: on ? `${t.accent}1f` : "transparent",
                border: `1px solid ${on ? t.accent : A.border}`,
                color: on ? t.accent : A.textDim,
                borderRadius: 6,
                padding: "4px 10px",
                fontSize: 11.5,
                fontWeight: on ? 800 : 600,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
              }}
            >
              <span>{t.label}</span>
              {t.flagDots && flagCounts.total > 0 ? (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontFamily: MONO, fontSize: 10 }}>
                  {FLAG_ORDER.map((c) => flagCounts[c] > 0 ? (
                    <span key={c} style={{ display: "inline-flex", alignItems: "center", gap: 2, color: flagHex(c, A), fontWeight: 700 }}>
                      <span style={{ width: 6, height: 6, borderRadius: "50%", background: flagHex(c, A) }} />
                      {flagCounts[c]}
                    </span>
                  ) : null)}
                </span>
              ) : (
                <span style={{ fontFamily: MONO, fontSize: 10, opacity: 0.85 }}>{t.count}</span>
              )}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        onClick={() => onClose?.()}
        aria-label="Close cockpit"
        title="Collapse Cockpit (Esc)"
        style={{
          marginLeft: "auto",
          background: "transparent",
          border: `1px solid ${A.border}`,
          color: A.textMuted,
          borderRadius: 6,
          padding: "3px 8px",
          fontSize: 12,
          cursor: "pointer",
        }}
      >
        ✕
      </button>
    </div>
  );

  const bodyEl = (
    <div style={inline ? { padding: "12px 14px 18px" } : { flex: 1, overflowY: "auto", padding: "12px 14px 44px" }}>
      <MarketGuardrailBanner A={A} brief={latestBrief} breadth={breadth} compact />
      {tab === "focus" && (
        <FocusTab
          A={A}
          stockMap={stockMap}
          tickerLayer={tickerLayer}
          onTicker={onTicker}
          chartTicker={chartTicker}
          onLayer={onLayer}
          active={open && tab === "focus"}
          onInspectGrade={setWhyEval}
        />
      )}
      {tab === "flagged" && (
        <div>
          <div style={{ fontSize: 10.5, color: A.textMuted, marginBottom: 8, fontFamily: MONO }}>
            Review by color or all · ↑/↓ or j/k steps through rows · 1 Red · 2 Gold · 3 Blue · 0 Clear
          </div>
          <FlaggedTab
            A={A}
            stockMap={stockMap}
            tickerLayer={tickerLayer}
            onTicker={onTicker}
            chartTicker={chartTicker}
            onLayer={onLayer}
            focus={focus}
            setFocus={setFocus}
            fullHeight
            onInspectGrade={setWhyEval}
          />
        </div>
      )}
      {tab === "lists" && (
        <ListsTab
          A={A}
          stockMap={stockMap}
          tickerLayer={tickerLayer}
          onTicker={onTicker}
          chartTicker={chartTicker}
          onLayer={onLayer}
          onInspectGrade={setWhyEval}
        />
      )}
      {tab === "alerts" && (
        <AlertsTab
          A={A}
          stockMap={stockMap}
          tickerLayer={tickerLayer}
          onTicker={onTicker}
          chartTicker={chartTicker}
          active={open && tab === "alerts"}
          onInspectGrade={setWhyEval}
        />
      )}
      {tab === "journal" && (
        <JournalTab A={A} onTicker={onTicker} chartTicker={chartTicker} />
      )}
      {whyEval?.scored && (
        <WhyScoredPopover
          A={A}
          row={whyEval.scored}
          stock={whyEval.stock}
          ap={whyEval.ap}
          factorScore={whyEval.factorScore}
          factorPct={whyEval.factorPct}
          factorTip={whyEval.factorTip}
          themeClusterCount={whyEval.themeClusterCount}
          liveOn
          onClose={() => setWhyEval(null)}
          onTicker={onTicker}
        />
      )}
    </div>
  );

  if (inline) {
    return (
      <section
        ref={drawerRef}
        aria-label="Focus Execution Cockpit"
        style={{
          width: "100%",
          marginBottom: 14,
          background: A.bgCard,
          color: A.text,
          border: `1px solid ${A.borderLight || A.border}`,
          borderTop: `2px solid ${A.cyan}`,
          borderRadius: 10,
          boxShadow: A.shadow || "0 6px 24px rgba(0, 0, 0, 0.3)",
          animation: "tpCockpitSlideDown 170ms ease-out",
        }}
      >
        {headerEl}
        {bodyEl}
      </section>
    );
  }

  return (
    <div
      role="dialog"
      aria-label="Focus Execution Cockpit"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 200,
        display: "flex",
        justifyContent: "flex-end",
        background: "rgba(0, 0, 0, 0.45)",
        backdropFilter: "blur(2px)",
      }}
      onClick={() => onClose?.()}
    >
      <div
        ref={drawerRef}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(980px, 96vw)",
          height: "100vh",
          background: A.bgCard,
          color: A.text,
          borderLeft: `1px solid ${A.borderLight || A.border}`,
          boxShadow: A.shadow || "-8px 0 32px rgba(0, 0, 0, 0.45)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {headerEl}
        {bodyEl}
      </div>
    </div>
  );
}

export default FocusCockpitDrawer;
