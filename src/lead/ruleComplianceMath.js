// ── Weekly & Monthly Rule-Compliance Grader (Z30-271367 Forensic Engine) ────
//
// Pure audit module that scores every closed campaign chronologically against
// the 8 core 2026 personal risk & discipline rules, compares Clean (0-breach)
// vs. Rule-Breaking trade expectancy, and produces Monthly & ISO-Weekly grades.

import {
  MONTHS,
  PERSONAL_RISK_RULES,
  computeExpectancyStats,
  evaluateSectorStrikeZone,
  isLeveragedOrInverseEtf,
  rootTickerOf,
} from "./expectancyMath.js";

export const COMPLIANCE_RULES = [
  {
    id: "loss_cap",
    label: `Loss <= $${PERSONAL_RISK_RULES.maxRiskUsd.toLocaleString()}`,
    shortLabel: `>$${(PERSONAL_RISK_RULES.maxRiskUsd / 1000).toFixed(0)}K Loss`,
    severity: "high",
    description: `Hard dollar loss ceiling of -$${PERSONAL_RISK_RULES.maxRiskUsd.toLocaleString()} per campaign (saved +$36.4K in 2026).`,
  },
  {
    id: "stop_cap",
    label: `Stop <= -${PERSONAL_RISK_RULES.maxStopPct.toFixed(1)}%`,
    shortLabel: `>-${PERSONAL_RISK_RULES.maxStopPct.toFixed(0)}% Stop`,
    severity: "high",
    description: `Hard -${PERSONAL_RISK_RULES.maxStopPct.toFixed(1)}% equity stop ceiling (saved +$30.7K in 2026).`,
  },
  {
    id: "init_size",
    label: `Capital <= $${(PERSONAL_RISK_RULES.maxInitPosUsd / 1000).toFixed(0)}K`,
    shortLabel: `>$${(PERSONAL_RISK_RULES.maxInitPosUsd / 1000).toFixed(0)}K Size`,
    severity: "high",
    description: `Keep initial entries <= $${(PERSONAL_RISK_RULES.maxInitPosUsd / 1000).toFixed(0)}K and never carry >$${(PERSONAL_RISK_RULES.maxInitPosUsd / 1000).toFixed(0)}K on a losing position.`,
  },
  {
    id: "no_lev_etf",
    label: "No 2×/3× Leveraged or Inverse ETF",
    shortLabel: "2×/3× ETF",
    severity: "high",
    description: "Leveraged & inverse ETFs went 1W/7L (0.08 PF, -$9,916) in 2026 — use defined-risk QQQ puts for hedges.",
  },
  {
    id: "no_bleed_sector",
    label: "No Bleed Sector",
    shortLabel: "Bleed Sector",
    severity: "medium",
    description: "Avoid historical bleed sectors (Basic Materials, Financials, Consumer Defensive, Energy, Utilities).",
  },
  {
    id: "cooldown_10d",
    label: `No <=${PERSONAL_RISK_RULES.stopCooldownDays}d Re-Entry After Loss`,
    shortLabel: `<=${PERSONAL_RISK_RULES.stopCooldownDays}d Cooldown`,
    severity: "high",
    description: `Wait >${PERSONAL_RISK_RULES.stopCooldownDays} calendar days before re-entering a stopped-out ticker (1W/7L, -$10.7K inside ${PERSONAL_RISK_RULES.stopCooldownDays}d).`,
  },
  {
    id: "no_0d_chase",
    label: "No 0-Day Same-Day Losing Chase",
    shortLabel: "0d Chase",
    severity: "medium",
    description: "Same-day equity long round-trip chases went 0W/13L (-$13,240) in 2026.",
  },
  {
    id: "two_strike",
    label: "No 3rd+ 0-Win Repeat Entry",
    shortLabel: "2-Strike",
    severity: "high",
    description: "After 2 consecutive losses with 0 wins on an equity long ticker, enforce a cooldown before a 3rd try.",
  },
];

const RULE_BY_ID = Object.fromEntries(COMPLIANCE_RULES.map((r) => [r.id, r]));

/**
 * Map a 0–100 compliance percentage to a letter grade and semantic UI tone.
 * Thresholds: >=95 A+, >=88 A, >=78 B, >=68 C, >=55 D, else F.
 */
export function gradeComplianceScore(scorePct) {
  if (scorePct == null || !Number.isFinite(Number(scorePct))) {
    return { grade: "—", tone: "muted" };
  }
  const s = Number(scorePct);
  if (s >= 95) return { grade: "A+", tone: "green" };
  if (s >= 88) return { grade: "A", tone: "green" };
  if (s >= 78) return { grade: "B", tone: "cyan" };
  if (s >= 68) return { grade: "C", tone: "amber" };
  if (s >= 55) return { grade: "D", tone: "amber" };
  return { grade: "F", tone: "red" };
}

/** Compute signed calendar days from startIso to endIso ("YYYY-MM-DD"). */
function signedCalendarDays(startIso, endIso) {
  if (!startIso || !endIso) return null;
  const s0 = String(startIso).slice(0, 10);
  const s1 = String(endIso).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s0) || !/^\d{4}-\d{2}-\d{2}$/.test(s1)) return null;
  const t0 = Date.parse(`${s0}T00:00:00Z`);
  const t1 = Date.parse(`${s1}T00:00:00Z`);
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return Math.round((t1 - t0) / 86400000);
}

/** Convert an ISO date string ("YYYY-MM-DD") to an ISO 8601 week key (e.g. "2026-W51"). */
export function toIsoWeek(isoDate) {
  if (!isoDate) return null;
  const s = String(isoDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (!Number.isFinite(d.getTime())) return null;
  const dayNum = d.getUTCDay() || 7; // Mon=1..Sun=7
  d.setUTCDate(d.getUTCDate() + 4 - dayNum); // Thursday determines ISO week-year
  const isoYear = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const weekNo = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${isoYear}-W${String(weekNo).padStart(2, "0")}`;
}

/** Format the Mon–Fri trading date range for an ISO week key (e.g. "2026-W51" -> "Dec 14–18"). */
export function isoWeekDateRange(isoWeek) {
  const m = String(isoWeek || "").match(/^(\d{4})-W(\d{2})$/);
  if (!m) return "";
  const year = Number(m[1]);
  const week = Number(m[2]);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Dow = jan4.getUTCDay() || 7;
  const week1Mon = new Date(jan4.getTime() - (jan4Dow - 1) * 86400000);
  const mon = new Date(week1Mon.getTime() + (week - 1) * 7 * 86400000);
  const fri = new Date(mon.getTime() + 4 * 86400000);
  const mMon = MONTHS[mon.getUTCMonth()];
  const dMon = mon.getUTCDate();
  const mFri = MONTHS[fri.getUTCMonth()];
  const dFri = fri.getUTCDate();
  return mMon === mFri ? `${mMon} ${dMon}–${dFri}` : `${mMon} ${dMon}–${mFri} ${dFri}`;
}

function buildStockLookup(stockMap) {
  if (!stockMap) return {};
  if (Array.isArray(stockMap)) {
    const out = {};
    for (const s of stockMap) {
      if (s && s.ticker) out[String(s.ticker).toUpperCase()] = s;
    }
    return out;
  }
  return stockMap;
}

function resolveInitialEntryUsd(campaign) {
  if (!Array.isArray(campaign.fills) || !campaign.fills.length) return null;
  const entryFill = campaign.fills.find((f) => f && f.role === "entry") || campaign.fills[0];
  if (!entryFill) return null;
  const amt = Math.abs(Number(entryFill.amount));
  if (Number.isFinite(amt) && amt > 0) return amt;
  const px = Number(entryFill.price);
  const qty = Math.abs(Number(entryFill.absQty ?? entryFill.qty));
  if (Number.isFinite(px) && px > 0 && Number.isFinite(qty) && qty > 0) {
    return px * qty;
  }
  return null;
}

function resolveChronoSortKey(campaign) {
  const exit = campaign.exitDate ? String(campaign.exitDate).slice(0, 10) : null;
  const entry = campaign.entryDate ? String(campaign.entryDate).slice(0, 10) : null;
  const moIdx = MONTHS.indexOf(campaign.m);
  const moFallback = `2026-${String((moIdx >= 0 ? moIdx : 11) + 1).padStart(2, "0")}-99`;
  return {
    primary: exit || entry || moFallback,
    secondary: entry || exit || moFallback,
  };
}

function computeTopBreach(items) {
  const counts = {};
  for (const row of items) {
    for (const b of row.breaches) {
      if (!counts[b.id]) {
        counts[b.id] = { id: b.id, label: b.label, count: 0, netPnl: 0 };
      }
      counts[b.id].count += 1;
      counts[b.id].netPnl += row.pnl;
    }
  }
  const list = Object.values(counts);
  if (!list.length) return null;
  list.sort((a, b) => (b.count - a.count) || (a.netPnl - b.netPnl));
  return list[0];
}

function makeBreach(id, detail) {
  const meta = RULE_BY_ID[id];
  return {
    id,
    label: meta.label,
    severity: meta.severity,
    detail,
  };
}

/**
 * Chronologically audit closed campaigns against all 8 personal risk & discipline
 * rules, returning enriched rows, Clean vs. Violated expectancy stats, per-rule
 * dollar impact, Monthly grades (Jan–Dec), and newest-first ISO-Weekly grades.
 */
export function auditCampaignCompliance(campaigns = [], stockMap = {}) {
  const lookup = buildStockLookup(stockMap);
  const list = Array.isArray(campaigns) ? campaigns : [];

  // Sort chronologically by close/exit date (tie-break by entryDate, then original index)
  const indexed = list.map((c, origIdx) => ({
    c,
    origIdx,
    sort: resolveChronoSortKey(c),
  }));
  indexed.sort(
    (a, b) =>
      a.sort.primary.localeCompare(b.sort.primary) ||
      a.sort.secondary.localeCompare(b.sort.secondary) ||
      (a.origIdx - b.origIdx)
  );

  // Per-ticker chronological state for cooldown_10d and two_strike
  const longStreak = {}; // { [baseTicker]: { wins, losses } }
  const eqCooldownState = {}; // { [rootTicker]: { lastLossExitDate } }

  const rows = indexed.map(({ c }) => {
    const cost = Number(c.cost) || 0;
    const proc = Number(c.proc) || 0;
    const pnl = c.pnl != null && Number.isFinite(Number(c.pnl)) ? Number(c.pnl) : proc - cost;
    const pct =
      c.pct != null && Number.isFinite(Number(c.pct))
        ? Number(c.pct)
        : cost > 0
          ? (pnl / cost) * 100
          : 0;
    const type = c.type === "S" || c.type === "O" ? c.type : "L";
    const root = rootTickerOf(c.t) || String(c.t || "").split("#")[0].toUpperCase();
    const baseLong = String(c.t || "").split("#")[0].toUpperCase() || root;
    const entryDate = c.entryDate ? String(c.entryDate).slice(0, 10) : null;
    const exitDate = c.exitDate ? String(c.exitDate).slice(0, 10) : null;
    const holdDays =
      c.holdDays != null && Number.isFinite(Number(c.holdDays))
        ? Number(c.holdDays)
        : entryDate && exitDate
          ? Math.max(0, signedCalendarDays(entryDate, exitDate) ?? 0)
          : null;
    const isoWeek = toIsoWeek(exitDate || entryDate);

    const breaches = [];

    // 1. loss_cap: Hard -$2,000 dollar loss cap across all vehicles
    if (pnl < -PERSONAL_RISK_RULES.maxRiskUsd) {
      breaches.push(
        makeBreach(
          "loss_cap",
          `Loss -$${Math.round(Math.abs(pnl)).toLocaleString()} exceeded -$${PERSONAL_RISK_RULES.maxRiskUsd.toLocaleString()} cap`
        )
      );
    }

    // 2. stop_cap: Hard -5.0% stop ceiling on equities (L/S)
    if (type !== "O" && cost > 0 && pct < -PERSONAL_RISK_RULES.maxStopPct) {
      breaches.push(
        makeBreach(
          "stop_cap",
          `Equity stop ${pct.toFixed(1)}% exceeded -${PERSONAL_RISK_RULES.maxStopPct.toFixed(1)}% ceiling`
        )
      );
    }

    // 3. init_size: Capital <= $100K on losers or oversized initial entries (equities)
    if (type !== "O") {
      const initUsd = resolveInitialEntryUsd(c);
      if (initUsd != null && initUsd > PERSONAL_RISK_RULES.maxInitPosUsd) {
        breaches.push(
          makeBreach(
            "init_size",
            `Initial entry $${Math.round(initUsd).toLocaleString()} exceeded $${(PERSONAL_RISK_RULES.maxInitPosUsd / 1000).toFixed(0)}K cap`
          )
        );
      } else if (pnl <= 0 && cost > PERSONAL_RISK_RULES.maxInitPosUsd) {
        breaches.push(
          makeBreach(
            "init_size",
            `Losing position deployed $${Math.round(cost).toLocaleString()} (>$${(PERSONAL_RISK_RULES.maxInitPosUsd / 1000).toFixed(0)}K cap)`
          )
        );
      }
    }

    // 4. no_lev_etf: Banned 2×/3× leveraged or inverse ETFs
    const isLev = isLeveragedOrInverseEtf(c.t);
    if (isLev) {
      breaches.push(
        makeBreach("no_lev_etf", `Banned 2×/3× leveraged or inverse ETF (${root || c.t})`)
      );
    }

    // 5. no_bleed_sector: Historical bleed sector check via evaluateSectorStrikeZone
    // Pass [] as campaigns so strike-zone evaluation reflects pure sector tier without lookahead
    if (!isLev) {
      const info = lookup[root] || {};
      const sector = c.sector || info.sector;
      const industry = c.industry || info.industry;
      const strike = evaluateSectorStrikeZone({ sector, industry, ticker: root }, []);
      if (strike && strike.tier === "bleed") {
        breaches.push(
          makeBreach(
            "no_bleed_sector",
            `Bleed sector: ${strike.sector} (${strike.pf.toFixed(2)} PF)`
          )
        );
      }
    }

    // 6. cooldown_10d: Re-entry within <=10 calendar days of a prior equity loss on same ticker
    if (type !== "O") {
      const prevEq = eqCooldownState[root];
      if (prevEq?.lastLossExitDate && entryDate && !c.carryoverFromPriorYear) {
        const gapDays = signedCalendarDays(prevEq.lastLossExitDate, entryDate);
        if (
          gapDays != null &&
          gapDays >= 0 &&
          gapDays <= PERSONAL_RISK_RULES.stopCooldownDays
        ) {
          breaches.push(
            makeBreach(
              "cooldown_10d",
              `Re-entered ${root} ${gapDays}d after prior loss exit ${prevEq.lastLossExitDate} (<=${PERSONAL_RISK_RULES.stopCooldownDays}d cooldown)`
            )
          );
        }
      }
      if (pnl <= 0) {
        eqCooldownState[root] = {
          lastLossExitDate: exitDate || entryDate || prevEq?.lastLossExitDate || null,
        };
      } else {
        eqCooldownState[root] = { lastLossExitDate: null };
      }
    }

    // 7. no_0d_chase: 0-day same-day losing chase on equity longs
    if (type === "L" && !c.carryoverFromPriorYear && holdDays === 0 && pnl <= 0) {
      breaches.push(
        makeBreach(
          "no_0d_chase",
          `0-day same-day losing chase on ${c.t} (${entryDate || exitDate || c.m})`
        )
      );
    }

    // 8. two_strike: 3rd+ equity long entry on a 0-win repeat ticker
    if (type === "L") {
      const prev = longStreak[baseLong] || { wins: 0, losses: 0 };
      if (prev.wins === 0 && prev.losses >= 2) {
        breaches.push(
          makeBreach(
            "two_strike",
            `Repeat entry #${prev.losses + 1} on ${baseLong} after ${prev.losses} prior losses (0 wins)`
          )
        );
      }
      longStreak[baseLong] = {
        wins: prev.wins + (pnl > 0 ? 1 : 0),
        losses: prev.losses + (pnl <= 0 ? 1 : 0),
      };
    }

    return {
      ...c,
      cost,
      proc,
      pnl,
      pct,
      holdDays,
      isoWeek,
      breaches,
      compliant: breaches.length === 0,
    };
  });

  // Overall Clean vs. Violated expectancy comparison
  const cleanRows = rows.filter((r) => r.compliant);
  const violatedRows = rows.filter((r) => !r.compliant);
  const n = rows.length;
  const compliantCount = cleanRows.length;
  const violatedCount = violatedRows.length;
  const compliancePct = n ? (compliantCount / n) * 100 : 0;
  const overallGrade = n ? gradeComplianceScore(compliancePct) : { grade: "—", tone: "muted" };

  const overall = {
    n,
    compliantCount,
    violatedCount,
    compliancePct,
    grade: overallGrade.grade,
    tone: overallGrade.tone,
    cleanStats: computeExpectancyStats(cleanRows, false),
    violatedStats: computeExpectancyStats(violatedRows, false),
  };

  // Per-rule breakdown sorted by worst dollar impact (lowest netPnl first)
  const byRule = COMPLIANCE_RULES.map((rule) => {
    const matched = rows.filter((r) => r.breaches.some((b) => b.id === rule.id));
    const breachCount = matched.length;
    const netPnl = matched.reduce((s, r) => s + r.pnl, 0);
    const avgPnl = breachCount ? netPnl / breachCount : 0;
    return {
      id: rule.id,
      label: rule.label,
      shortLabel: rule.shortLabel,
      severity: rule.severity,
      breachCount,
      netPnl,
      avgPnl,
    };
  }).sort((a, b) => (a.netPnl - b.netPnl) || (b.breachCount - a.breachCount));

  // Monthly progression across Jan–Dec
  const byMonth = MONTHS.map((m) => {
    const items = rows.filter((r) => r.m === m);
    const mn = items.length;
    const mCompliant = items.filter((r) => r.compliant).length;
    const mPct = mn ? (mCompliant / mn) * 100 : 0;
    const g = mn ? gradeComplianceScore(mPct) : { grade: "—", tone: "muted" };
    const net = items.reduce((s, r) => s + r.pnl, 0);
    return {
      m,
      n: mn,
      compliantCount: mCompliant,
      violatedCount: mn - mCompliant,
      compliancePct: mPct,
      grade: g.grade,
      tone: g.tone,
      net,
      breachesCount: items.reduce((s, r) => s + r.breaches.length, 0),
      topBreach: computeTopBreach(items),
    };
  });

  // ISO-Weekly breakdown sorted newest-first
  const weekBuckets = {};
  for (const r of rows) {
    if (!r.isoWeek) continue;
    (weekBuckets[r.isoWeek] ||= []).push(r);
  }
  const byWeek = Object.entries(weekBuckets)
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([week, items]) => {
      const wn = items.length;
      const wCompliant = items.filter((r) => r.compliant).length;
      const wPct = wn ? (wCompliant / wn) * 100 : 0;
      const g = gradeComplianceScore(wPct);
      const net = items.reduce((s, r) => s + r.pnl, 0);
      const breachesCount = items.reduce((s, r) => s + r.breaches.length, 0);
      const tickers = items.map((r) => r.t);
      return {
        week,
        dateRange: isoWeekDateRange(week),
        n: wn,
        compliantCount: wCompliant,
        violatedCount: wn - wCompliant,
        compliancePct: wPct,
        grade: g.grade,
        tone: g.tone,
        net,
        breachesCount,
        tickers,
        topBreach: computeTopBreach(items),
      };
    });

  return {
    rows,
    overall,
    byRule,
    byMonth,
    byWeek,
  };
}
