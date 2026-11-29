// ──────────────────────────────────────────────────────────────────────────
// Pure helpers for Cmd/Ctrl+K Command Palette ranking and the
// Equity-to-Options Risk Bridge (zero React/DOM deps — Node unit-testable).
// ──────────────────────────────────────────────────────────────────────────

export const EQUITY_RISK_STORAGE_KEY = "tp-quick-risk-usd";
export const OPTIONS_HORIZON_STORAGE_KEY = "tp-options-horizon";
export const OPTIONS_HORIZONS = ["short", "swing", "leaps"];

export function parseEquityRiskBudget(raw) {
  if (raw == null) return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) / 100 : null;
  }
  const cleaned = String(raw).trim().replace(/[$,\s]/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

export function readEquityRiskBudget(storage) {
  const store = storage !== undefined
    ? storage
    : (typeof localStorage !== "undefined" ? localStorage : null);
  if (!store || typeof store.getItem !== "function") return null;
  try {
    return parseEquityRiskBudget(store.getItem(EQUITY_RISK_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function formatEquityRiskLabel(amount) {
  const n = parseEquityRiskBudget(amount);
  if (n == null) return "";
  if (Number.isInteger(n)) return `$${n.toLocaleString("en-US")}`;
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function resolveOptionsHorizon(raw, fallback = "swing") {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return OPTIONS_HORIZONS.includes(v) ? v : fallback;
}

function subsequenceBonus(needle, haystack) {
  if (!needle || !haystack || needle.length > haystack.length) return -1;
  let ni = 0;
  let firstIdx = -1;
  let lastIdx = -1;
  let consecutive = 0;
  let prevIdx = -2;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack[hi] === needle[ni]) {
      if (firstIdx < 0) firstIdx = hi;
      if (hi === prevIdx + 1) consecutive++;
      prevIdx = hi;
      lastIdx = hi;
      ni++;
    }
  }
  if (ni !== needle.length) return -1;
  const span = Math.max(1, lastIdx - firstIdx + 1);
  const density = needle.length / span;
  return Math.round(density * 60 + consecutive * 10 - firstIdx * 2);
}

function hasWordPrefix(text, prefix) {
  if (!text || !prefix) return false;
  const words = text.split(/[\s.,/&()-]+/);
  for (let i = 0; i < words.length; i++) {
    if (words[i].startsWith(prefix)) return true;
  }
  return false;
}

function numOrNull(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Pure ranking engine for the Cmd/Ctrl+K Command Palette.
 *
 * Ranking hierarchy for non-empty queries:
 *   1. Exact ticker match (10000+)
 *   2. Ticker prefix match (~8000)
 *   3. Company name match (startsWith / word-prefix / substring / multi-token, ~6000-6850)
 *   4. Ticker substring match (~5800)
 *   5. Quick view & action matches (exact / prefix / substring / fuzzy, ~3800-5200)
 *   6. Fuzzy subsequence matches on ticker / company (~2200-3150)
 *
 * Empty query returns default actions in declared order.
 */
export function rankPaletteItems(query, { stocks = [], actions = [], limit = 24 } = {}) {
  const maxItems = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 24;
  const actionList = Array.isArray(actions) ? actions.filter(Boolean) : [];
  const q = String(query ?? "").trim();

  if (!q) {
    return actionList.slice(0, maxItems).map((action, idx) => ({
      ...action,
      id: action.id || `action:${idx}`,
      itemType: "action",
      matchType: "default",
      score: 1000 - idx,
    }));
  }

  const qUpper = q.toUpperCase();
  const qLower = q.toLowerCase();
  const tokens = qLower.split(/\s+/).filter(Boolean);
  const hasSpaces = tokens.length > 1;
  const stockList = Array.isArray(stocks)
    ? stocks
    : (stocks && typeof stocks === "object" ? Object.values(stocks) : []);

  const results = [];

  for (let i = 0; i < stockList.length; i++) {
    const s = stockList[i];
    if (!s || typeof s !== "object") continue;
    const ticker = String(s.ticker || "").trim().toUpperCase();
    if (!ticker) continue;
    const company = String(s.company || s.name || "").trim();
    const companyLower = company.toLowerCase();
    const rs = numOrNull(s.rs_rank ?? s.rs);
    const chg = numOrNull(s.chg_live ?? s.change_pct ?? s.chg);
    const price = numOrNull(s.px_live ?? s.price ?? s.close);
    const rsBonus = rs != null ? rs * 0.5 : 0;

    let score = -1;
    let matchType = "";

    if (!hasSpaces && ticker === qUpper) {
      score = 10000 + rsBonus;
      matchType = "exact-ticker";
    } else if (!hasSpaces && ticker.startsWith(qUpper)) {
      score = 8000 - (ticker.length - qUpper.length) * 15 + rsBonus;
      matchType = "prefix-ticker";
    } else if (companyLower && companyLower.startsWith(qLower)) {
      score = 6800 + rsBonus;
      matchType = "company";
    } else if (companyLower && hasWordPrefix(companyLower, qLower)) {
      score = 6400 + rsBonus;
      matchType = "company";
    } else if (companyLower && companyLower.includes(qLower)) {
      score = 6000 + rsBonus;
      matchType = "company";
    } else if (hasSpaces && companyLower) {
      const combined = `${ticker.toLowerCase()} ${companyLower}`;
      if (tokens.every((tk) => combined.includes(tk))) {
        score = 6000 + rsBonus;
        matchType = "company";
      }
    } else if (!hasSpaces && qUpper.length >= 2 && ticker.includes(qUpper)) {
      score = 5800 - ticker.indexOf(qUpper) * 15 - ticker.length * 4 + rsBonus;
      matchType = "contains-ticker";
    } else if (!hasSpaces && qUpper.length >= 2) {
      const bonus = subsequenceBonus(qUpper, ticker);
      if (bonus >= 0) {
        score = 3000 + bonus - ticker.length * 6 + rsBonus;
        matchType = "fuzzy-ticker";
      } else if (qLower.length >= 3 && companyLower) {
        const cBonus = subsequenceBonus(qLower, companyLower);
        if (cBonus >= 0) {
          score = 2200 + cBonus + rsBonus;
          matchType = "fuzzy-company";
        }
      }
    }

    if (score >= 0) {
      results.push({
        id: `stock:${ticker}`,
        itemType: "stock",
        ticker,
        company,
        rs,
        chg,
        price,
        sector: s.sector || "",
        matchType,
        score,
        stock: s,
      });
    }
  }

  for (let i = 0; i < actionList.length; i++) {
    const a = actionList[i];
    const label = String(a.label || "").trim();
    const labelLower = label.toLowerCase();
    const subLower = String(a.subtitle || "").toLowerCase();
    const kwList = Array.isArray(a.keywords)
      ? a.keywords.map((k) => String(k).toLowerCase()).filter(Boolean)
      : [];
    const hay = [labelLower, subLower, ...kwList].filter(Boolean).join(" ");

    let score = -1;
    let matchType = "";

    if (labelLower === qLower || kwList.includes(qLower)) {
      score = 5200 - i;
      matchType = "exact-action";
    } else if (labelLower.startsWith(qLower) || kwList.some((k) => k.startsWith(qLower))) {
      score = 4900 - i;
      matchType = "prefix-action";
    } else if (
      hay.includes(qLower)
      || (hasSpaces && tokens.every((tk) => hay.includes(tk)))
    ) {
      score = 4500 - i;
      matchType = "action";
    } else if (!hasSpaces && qLower.length >= 2) {
      const bonus = subsequenceBonus(qLower, labelLower);
      if (bonus >= 0) {
        score = 3800 + Math.min(80, Math.max(0, bonus)) - i;
        matchType = "fuzzy-action";
      }
    }

    if (score >= 0) {
      results.push({
        ...a,
        id: a.id || `action:${i}`,
        itemType: "action",
        matchType,
        score,
      });
    }
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const rsDiff = (b.rs ?? -1) - (a.rs ?? -1);
    if (rsDiff !== 0) return rsDiff;
    const nameA = a.ticker || a.label || "";
    const nameB = b.ticker || b.label || "";
    return nameA.localeCompare(nameB);
  });

  return results.slice(0, maxItems);
}
