// Pure Earnings Calendar math — week range navigation, BMO/AMC normalization,
// FMP + pipeline stockMap enrichment, filtering, and Mon-Fri grid grouping.
// React/DOM-free for direct Node unit testing.

import { isOperatingEquity } from "./math.js";

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function pad2(n) {
  return String(n).padStart(2, "0");
}

export function toIsoDateUtc(d) {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function parseIsoDateUtc(iso) {
  if (typeof iso !== "string") return null;
  const m = iso.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function addDaysIso(iso, deltaDays) {
  const d = parseIsoDateUtc(iso);
  if (!d) return iso;
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return toIsoDateUtc(d);
}

/**
 * Get today's YYYY-MM-DD in America/New_York timezone.
 */
export function getEtTodayIso(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch { /* fallback to UTC */ }
  return toIsoDateUtc(now);
}

/**
 * Compute Mon-Fri ISO range for a given week offset from the anchor week.
 * On Saturday/Sunday, weekOffset = 0 automatically advances to the upcoming Mon-Fri
 * so weekend planners immediately see next week's actionable earnings slate.
 */
export function getTradingWeekRange(now = new Date(), weekOffset = 0) {
  const todayIso = getEtTodayIso(now);
  const d = parseIsoDateUtc(todayIso);
  const dow = d.getUTCDay(); // 0=Sun .. 6=Sat
  // Shift to Monday of the relevant trading week
  let mondayShift;
  if (dow === 6) mondayShift = 2;      // Sat -> next Mon
  else if (dow === 0) mondayShift = 1; // Sun -> next Mon
  else mondayShift = 1 - dow;          // Mon..Fri -> this Mon

  const monday = new Date(d.getTime());
  monday.setUTCDate(monday.getUTCDate() + mondayShift + weekOffset * 7);

  const days = [];
  for (let i = 0; i < 5; i++) {
    const cur = new Date(monday.getTime());
    cur.setUTCDate(monday.getUTCDate() + i);
    const iso = toIsoDateUtc(cur);
    days.push({
      iso,
      dowLabel: DAYS_SHORT[cur.getUTCDay()],
      shortLabel: `${MONTHS_SHORT[cur.getUTCMonth()]} ${cur.getUTCDate()}`,
      isToday: iso === todayIso,
      isPast: iso < todayIso,
    });
  }

  return {
    from: days[0].iso,
    to: days[4].iso,
    todayIso,
    days,
    label: `${days[0].dowLabel} ${days[0].shortLabel} – ${days[4].dowLabel} ${days[4].shortLabel}, ${days[4].iso.slice(0, 4)}`,
  };
}

/**
 * Normalize BMO / AMC / TBD timing strings across FMP + pipeline schemas.
 */
export function normalizeErTiming(raw) {
  if (!raw || typeof raw !== "string") return "TBD";
  const s = raw.trim().toLowerCase();
  if (!s || s === "—" || s === "-" || s === "tbd" || s === "unknown") return "TBD";
  if (s === "bmo" || s.includes("before") || s.includes("pre")) return "BMO";
  if (s === "amc" || s.includes("after") || s.includes("post")) return "AMC";
  return "TBD";
}

/**
 * Merge live FMP `/api/earnings?from=...&to=...` events with pipeline `stockMap` metadata
 * and backfill any `stockMap` stocks whose `earnings_days` falls inside `[from, to]`.
 */
export function buildEarningsCalendarRows({
  fmpEvents = [],
  stockMap = {},
  tickerLayer = {},
  from,
  to,
  todayIso = getEtTodayIso(),
  portfolioSet = new Set(),
  watchlistSet = new Set(),
  focusSet = new Set(),
  flaggedSet = new Set(),
} = {}) {
  const byKey = new Map();

  const enrich = (ticker, date, rawEvent = {}) => {
    const t = String(ticker || "").trim().toUpperCase();
    if (!t || !date) return null;
    const s = stockMap?.[t] || null;
    if (s && !isOperatingEquity(s)) return null;

    const L = tickerLayer?.[t] || null;
    const timingRaw = rawEvent.timing || s?.er_timing || "";
    const timing = normalizeErTiming(timingRaw);

    const epsEst = rawEvent.eps_estimate ?? s?.eps_estimated ?? null;
    const epsAct = rawEvent.eps_actual ?? null;
    const epsSurprisePct =
      typeof epsAct === "number" && Number.isFinite(epsAct) &&
      typeof epsEst === "number" && Number.isFinite(epsEst) && Math.abs(epsEst) > 1e-6
        ? +(((epsAct - epsEst) / Math.abs(epsEst)) * 100).toFixed(1)
        : null;

    const revEst = rawEvent.revenue_estimate ?? null;
    const revAct = rawEvent.revenue_actual ?? null;

    const avgDv = s?.avg_dollar_vol_raw ?? (s?.avg_volume_raw && s?.close ? s.avg_volume_raw * s.close : 0);
    const rs = typeof s?.rs_rank === "number" && Number.isFinite(s.rs_rank) ? s.rs_rank : null;
    const epsRating = typeof s?.eps_rating === "number" && Number.isFinite(s.eps_rating) ? s.eps_rating : null;
    const avgErMove = typeof s?.avg_er_move === "number" && Number.isFinite(s.avg_er_move) && s.avg_er_move > 0
      ? +s.avg_er_move.toFixed(1)
      : null;

    const inPortfolio = portfolioSet.has(t);
    const inWatchlist = watchlistSet.has(t);
    const inFocus = focusSet.has(t);
    const isFlagged = flaggedSet.has(t);
    const isPersonal = inPortfolio || inWatchlist || inFocus || isFlagged;

    // Leader quality: personal OR liquid RS/growth leader
    const isLeader = isPersonal || (Boolean(s) && avgDv >= 20e6 && ((rs ?? 0) >= 70 || avgDv >= 150e6));
    const isLiquid = isPersonal || (Boolean(s) && avgDv >= 5e6);

    const priorityScore =
      (inPortfolio ? 1000 : 0) +
      (inFocus ? 600 : 0) +
      (inWatchlist || isFlagged ? 400 : 0) +
      (rs ?? 0) * 2 +
      Math.min(100, Math.log10(Math.max(1, avgDv / 1e6)) * 35) +
      (epsRating ?? 0) * 0.5;

    return {
      ticker: t,
      date,
      timing,
      company: s?.company || "",
      inUniverse: Boolean(s),
      isLeader,
      isLiquid,
      isPersonal,
      inPortfolio,
      inWatchlist,
      inFocus,
      isFlagged,
      rs,
      epsRating,
      epsEst,
      epsAct,
      epsSurprisePct,
      revEst,
      revAct,
      avgErMove,
      price: s?.close ?? s?.price ?? null,
      chg: s?.change_pct ?? null,
      adr: s?.adr20 ?? s?.adr_pct ?? null,
      avgDv,
      theme: L?.theme || s?.sector || "",
      layer: L?.name || s?.industry || "",
      layerSt: L?.st || null,
      priorityScore: +priorityScore.toFixed(1),
    };
  };

  // 1. Seed from FMP date-range events
  for (const ev of fmpEvents || []) {
    const t = String(ev?.ticker || ev?.symbol || "").trim().toUpperCase();
    const dt = typeof ev?.date === "string" ? ev.date.slice(0, 10) : "";
    if (!t || !dt) continue;
    if (from && dt < from) continue;
    if (to && dt > to) continue;
    const row = enrich(t, dt, ev);
    if (row) byKey.set(`${t}|${dt}`, row);
  }

  // 2. Backfill from stockMap when earnings_days falls within [from, to] and ticker not yet in calendar
  const seenTickers = new Set([...byKey.values()].map((r) => r.ticker));
  if (from && to && todayIso) {
    for (const s of Object.values(stockMap || {})) {
      if (!s?.ticker || seenTickers.has(s.ticker)) continue;
      if (!isOperatingEquity(s)) continue;
      const days = typeof s.earnings_days === "number" && Number.isFinite(s.earnings_days)
        ? Math.round(s.earnings_days)
        : null;
      if (days == null || days < 0 || days > 45) continue;
      const estDate = addDaysIso(todayIso, days);
      if (estDate >= from && estDate <= to) {
        const row = enrich(s.ticker, estDate, { timing: s.er_timing || "" });
        if (row) {
          byKey.set(`${row.ticker}|${estDate}`, row);
          seenTickers.add(row.ticker);
        }
      }
    }
  }

  const rows = [...byKey.values()];
  rows.sort((a, b) =>
    a.date.localeCompare(b.date) ||
    (a.timing === b.timing ? 0 : a.timing === "BMO" ? -1 : b.timing === "BMO" ? 1 : a.timing === "AMC" ? -1 : 1) ||
    b.priorityScore - a.priorityScore ||
    a.ticker.localeCompare(b.ticker)
  );
  return rows;
}

/**
 * Filter earnings calendar rows by scope, timing, theme, and search query.
 */
export function filterEarningsRows(rows = [], { scope = "leaders", timing = "ALL", theme = "", query = "" } = {}) {
  const q = String(query || "").trim().toUpperCase();
  return (rows || []).filter((r) => {
    if (scope === "personal" && !r.isPersonal) return false;
    if (scope === "leaders" && !r.isLeader) return false;
    if (scope === "liquid" && !r.isLiquid) return false;
    if (timing !== "ALL" && r.timing !== timing) return false;
    if (theme && r.theme !== theme) return false;
    if (q) {
      const hitT = r.ticker.includes(q);
      const hitC = (r.company || "").toUpperCase().includes(q);
      const hitL = (r.layer || "").toUpperCase().includes(q);
      if (!hitT && !hitC && !hitL) return false;
    }
    return true;
  });
}

/**
 * Group filtered earnings rows into a 5-day Mon-Fri structure split by BMO / AMC / TBD.
 */
export function groupEarningsByDay(days = [], rows = []) {
  const byIso = new Map();
  for (const d of days) {
    byIso.set(d.iso, { ...d, BMO: [], AMC: [], TBD: [], total: 0 });
  }
  for (const r of rows) {
    const bucket = byIso.get(r.date);
    if (!bucket) continue;
    const slot = r.timing === "BMO" ? "BMO" : r.timing === "AMC" ? "AMC" : "TBD";
    bucket[slot].push(r);
    bucket.total++;
  }
  for (const bucket of byIso.values()) {
    for (const slot of ["BMO", "AMC", "TBD"]) {
      bucket[slot].sort((a, b) => b.priorityScore - a.priorityScore || a.ticker.localeCompare(b.ticker));
    }
  }
  return days.map((d) => byIso.get(d.iso));
}
