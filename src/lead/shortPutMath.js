// Pure 0.20Δ Short Put (25–30 DTE / 30–45 DTE) finder & screener math.
// Uses Cboe exchange-computed put deltas when present, with Black-Scholes
// fallback from optionsMath.js when Yahoo chains omit Greeks.
// DOM-free so it can be unit-tested directly under Node.

import { RISK_FREE_RATE, bsGreeks, contractMid } from "./optionsMath.js";

function toFinite(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function toFinitePos(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

/**
 * Resolve the put delta for a contract (negative number, e.g. -0.20).
 * Prefers exchange-computed Cboe delta; falls back to Black-Scholes using contract IV or iv30.
 */
export function resolvePutDelta(contract, { spot, dte, fallbackIv = null } = {}) {
  const raw = toFinite(contract?.delta);
  if (raw != null && raw < 0 && raw > -1) return Math.round(raw * 1000) / 1000;
  // Some feeds report unsigned put delta; only flip if strike < spot
  if (raw != null && raw > 0 && raw < 0.5 && spot > 0 && contract?.strike < spot) {
    return -Math.round(raw * 1000) / 1000;
  }
  const iv = toFinitePos(contract?.iv) ?? toFinitePos(fallbackIv) ?? 0.4;
  if (!(spot > 0 && contract?.strike > 0)) return null;
  const T = Math.max(dte || 1, 1) / 365;
  return bsGreeks(spot, contract.strike, T, RISK_FREE_RATE, iv, "put").delta;
}

function selectBestChain(bundle, { minDte = 25, maxDte = 30 } = {}) {
  if (!bundle || typeof bundle !== "object") return null;
  const mid = (minDte + maxDte) / 2;
  const candidates = [bundle.shortPutChain, bundle.selected, bundle.swingChain].filter(
    (c) => c && Array.isArray(c.puts) && c.puts.length > 0 && toFinite(c.dte) != null
  );
  if (!candidates.length) return null;
  // Prefer chain explicitly inside [minDte, maxDte], otherwise closest to target midpoint
  const inBand = candidates.filter((c) => c.dte >= minDte && c.dte <= maxDte);
  const pool = inBand.length ? inBand : candidates;
  return [...pool].sort((a, b) => Math.abs(a.dte - mid) - Math.abs(b.dte - mid))[0];
}

function buildContractMetrics(c, { spot, dte, expDate, minDte, maxDte, fallbackIv, ema20, sma50, erDays, budgetUsd }) {
  const strike = toFinitePos(c?.strike);
  if (!strike || !(spot > 0)) return null;

  const delta = resolvePutDelta(c, { spot, dte, fallbackIv });
  if (delta == null) return null;

  const bid = toFinite(c.bid) != null && c.bid >= 0 ? round2(c.bid) : 0;
  const ask = toFinite(c.ask) != null && c.ask >= 0 ? round2(c.ask) : 0;
  const mid = contractMid(c);
  const spreadPct = bid > 0 && ask >= bid && mid > 0 ? round1(((ask - bid) / mid) * 100) : null;
  const oi = toFinite(c.oi) ?? 0;
  const vol = toFinite(c.vol) ?? 0;
  const iv = toFinitePos(c.iv) ?? toFinitePos(fallbackIv);
  const ivPct = iv != null ? round1(iv * 100) : null;

  const collateral = round2(strike * 100);
  const creditPerContract = round2(mid * 100);
  const rocPct = mid > 0 ? round2((mid / strike) * 100) : 0;
  const annYieldPct = dte > 0 && rocPct > 0 ? round1(rocPct * (365 / dte)) : 0;
  const breakeven = round2(strike - mid);
  const otmPct = round1(((spot - strike) / spot) * 100);
  const cushionPct = round1(((spot - breakeven) / spot) * 100);

  const effSma50 = toFinitePos(sma50);
  const effEma20 = toFinitePos(ema20);
  const below50d = effSma50 != null ? strike <= effSma50 : null;
  const below20d = effEma20 != null ? strike <= effEma20 : null;
  const supportLabel =
    below50d === true
      ? "Below 50d ✓"
      : below20d === true
        ? "Below 20d"
        : effSma50 != null || effEma20 != null
          ? "Above 20d"
          : "—";

  const erBeforeExpiry = erDays != null && erDays >= 0 && erDays <= dte;
  const erBufferDays = erDays != null ? Math.round(erDays - dte) : null;
  const liquid = bid > 0 && (spreadPct == null || spreadPct <= 12) && (oi >= 25 || vol >= 10);
  const inTargetDte = dte >= minDte && dte <= maxDte;
  const effBudget = toFinitePos(budgetUsd) ?? 40000;
  const contractsAtBudget = collateral > 0 ? Math.floor(effBudget / collateral) : 0;
  const sellContracts = Math.max(1, contractsAtBudget);
  const exceedsBudget = contractsAtBudget === 0;
  const capitalUsed = round2(sellContracts * collateral);
  const totalCreditUsd = round2(sellContracts * creditPerContract);

  return {
    sym: c.sym || "",
    expDate: expDate || null,
    dte,
    inTargetDte,
    strike,
    delta,
    absDelta: round2(Math.abs(delta)),
    bid,
    ask,
    mid,
    spreadPct,
    oi,
    vol,
    ivPct,
    collateral,
    creditPerContract,
    rocPct,
    annYieldPct,
    breakeven,
    otmPct,
    cushionPct,
    below50d,
    below20d,
    supportLabel,
    erDays: erDays != null ? Math.round(erDays) : null,
    erBeforeExpiry,
    erBufferDays,
    liquid,
    budgetUsd: effBudget,
    contractsAtBudget,
    sellContracts,
    exceedsBudget,
    capitalUsed,
    totalCreditUsd,
    maxContracts: sellContracts,
  };
}

/**
 * Pick the best ~0.20Δ short put in [minDte, maxDte] from an /api/options bundle.
 */
export function pickShortPutCandidate(
  bundle,
  {
    targetDelta = 0.20,
    minDte = 25,
    maxDte = 30,
    stock = null,
    ema20 = null,
    sma50 = null,
    earningsDays = null,
    budgetUsd = 40000,
    maxAllocUsd = null,
  } = {}
) {
  const effBudget = toFinitePos(maxAllocUsd) ?? toFinitePos(budgetUsd) ?? 40000;
  if (!bundle) return null;
  const spot = toFinitePos(bundle.spot) ?? toFinitePos(stock?.px_live) ?? toFinitePos(stock?.close);
  if (!spot) return null;

  const chain = selectBestChain(bundle, { minDte, maxDte });
  if (!chain) return null;

  const dte = toFinite(chain.dte) ?? 0;
  const expDate = chain.date || null;
  const effEma20 = toFinitePos(ema20) ?? toFinitePos(stock?.ema20_lvl) ?? (
    toFinite(stock?.ema20_pct) != null ? spot / (1 + stock.ema20_pct / 100) : null
  );
  const effSma50 = toFinitePos(sma50) ?? toFinitePos(stock?.sma50_lvl) ?? toFinitePos(stock?.ema50_lvl) ?? (
    toFinite(stock?.sma50_pct) != null ? spot / (1 + stock.sma50_pct / 100) : null
  );
  const erDays = toFinite(earningsDays) ?? toFinite(stock?.earnings_days);

  const enriched = [];
  for (const c of chain.puts || []) {
    const k = toFinitePos(c?.strike);
    if (!k || k >= spot) continue; // OTM puts only
    const m = buildContractMetrics(c, {
      spot,
      dte,
      expDate,
      minDte,
      maxDte,
      fallbackIv: bundle.iv30,
      ema20: effEma20,
      sma50: effSma50,
      erDays,
      budgetUsd: effBudget,
    });
    if (!m) continue;
    // Keep reasonable short-put delta band (0.08Δ to 0.35Δ)
    if (m.absDelta < 0.06 || m.absDelta > 0.38) continue;
    enriched.push(m);
  }

  if (!enriched.length) return null;

  // Prefer strikes with non-zero credit/bid when available
  const priced = enriched.filter((m) => m.mid > 0);
  const pool = priced.length ? priced : enriched;

  // Sort by closeness to targetDelta; tie-break within 0.015Δ by liquidity + tighter spread + higher OI
  const ranked = [...pool].sort((a, b) => {
    const da = Math.abs(a.absDelta - targetDelta);
    const db = Math.abs(b.absDelta - targetDelta);
    if (Math.abs(da - db) <= 0.015) {
      if (a.liquid !== b.liquid) return a.liquid ? -1 : 1;
      const sa = a.spreadPct ?? 99;
      const sb = b.spreadPct ?? 99;
      if (Math.abs(sa - sb) >= 3) return sa - sb;
      return b.oi - a.oi;
    }
    return da - db;
  });

  const best = ranked[0];
  const byStrike = [...pool].sort((a, b) => a.strike - b.strike);
  const bestIdx = byStrike.findIndex((m) => m.strike === best.strike);
  const lower = bestIdx > 0 ? byStrike[bestIdx - 1] : null;
  const higher = bestIdx >= 0 && bestIdx + 1 < byStrike.length ? byStrike[bestIdx + 1] : null;

  return {
    ticker: bundle.ticker || stock?.ticker || "",
    spot: round2(spot),
    source: bundle.source || "cboe",
    ...best,
    neighbors: { lower, higher },
  };
}

/**
 * Rank a multi-ticker array of /api/options bundles into a Short Put Screener board.
 * Sorts ER-safe, liquid, high-annualized-yield puts first.
 */
export function buildShortPutBoard(
  bundles,
  {
    stockMap = {},
    rowByTicker = null,
    targetDelta = 0.20,
    minDte = 25,
    maxDte = 30,
    budgetUsd = 40000,
  } = {}
) {
  const rows = [];
  for (const b of Array.isArray(bundles) ? bundles : []) {
    if (!b?.ticker) continue;
    const stock = stockMap?.[b.ticker] || null;
    const meta = rowByTicker instanceof Map ? rowByTicker.get(b.ticker) : rowByTicker?.[b.ticker];
    const cand = pickShortPutCandidate(b, {
      targetDelta,
      minDte,
      maxDte,
      stock,
      ema20: meta?.emaStack?.ema20 ?? null,
      sma50: meta?.emaStack?.ema50 ?? null,
      earningsDays: meta?.erDays ?? stock?.earnings_days ?? null,
      budgetUsd,
    });
    if (!cand) continue;
    rows.push({
      ...cand,
      company: stock?.company || meta?.company || "",
      theme: meta?.theme || stock?.sector || "—",
      layer: meta?.layer || "",
      factorScore: meta?.factorScore?.finalScore ?? null,
      rs: meta?.rs ?? stock?.rs_rank ?? null,
      emaTier: meta?.emaStack?.tier ?? null,
    });
  }

  rows.sort(
    (a, b) =>
      Number(a.erBeforeExpiry) - Number(b.erBeforeExpiry) ||
      Number(b.liquid) - Number(a.liquid) ||
      b.annYieldPct - a.annYieldPct ||
      b.rocPct - a.rocPct ||
      a.ticker.localeCompare(b.ticker)
  );

  return {
    rows,
    counts: {
      total: rows.length,
      erSafe: rows.filter((r) => !r.erBeforeExpiry).length,
      below50d: rows.filter((r) => r.below50d === true).length,
      liquid: rows.filter((r) => r.liquid).length,
    },
  };
}
