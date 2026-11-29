// Vercel serverless function: POST /api/brief-why
// On-demand Gemini 2.5 Flash + Google Search grounding synthesis for Go-To theme clusters.
// Explains "why are N Cyber names / M Internet names leading today?" with real cited web sources.

import { requireAuth } from "./auth.js";
import { applyCors } from "./_lib/cors.js";

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_MODEL = "gemini-flash-latest";
const DAILY_LIMIT = 3;
const LATEST_REDIS_KEY = "tp_brief_why_latest";
const USAGE_REDIS_PREFIX = "tp_brief_why_usage_";
const USAGE_TTL_SEC = 48 * 3600;
const FETCH_TIMEOUT_MS = 52_000;

let _latestSaved = null;
const _dailyCounts = new Map();
let _discoveredModel = null;

export function getEtDateString(now = new Date()) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

function hasRedis() {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

async function redisCmd(...args) {
  const resp = await fetch(process.env.UPSTASH_REDIS_REST_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(5000),
  });
  const result = await resp.json();
  if (result.error) throw new Error(result.error);
  return result;
}

function makeUsage(dateStr, used) {
  const safeUsed = Math.max(0, Number.isFinite(Number(used)) ? Math.floor(Number(used)) : 0);
  return {
    date: dateStr,
    used: safeUsed,
    limit: DAILY_LIMIT,
    remaining: Math.max(0, DAILY_LIMIT - safeUsed),
  };
}

async function loadLatestSaved() {
  if (hasRedis()) {
    try {
      const r = await redisCmd("GET", LATEST_REDIS_KEY);
      if (r?.result) {
        const parsed = typeof r.result === "string" ? JSON.parse(r.result) : r.result;
        if (parsed && typeof parsed === "object") {
          _latestSaved = parsed;
          return parsed;
        }
      }
    } catch { /* fall through to in-memory */ }
  }
  return _latestSaved;
}

async function persistLatestSaved(payload) {
  _latestSaved = payload;
  if (hasRedis()) {
    try {
      await redisCmd("SET", LATEST_REDIS_KEY, JSON.stringify(payload));
    } catch { /* best-effort persistence */ }
  }
}

async function getDailyUsage(dateStr) {
  let used = _dailyCounts.get(dateStr) || 0;
  if (hasRedis()) {
    try {
      const r = await redisCmd("GET", `${USAGE_REDIS_PREFIX}${dateStr}`);
      if (r?.result !== null && r?.result !== undefined) {
        const n = Number(r.result);
        if (Number.isFinite(n) && n >= 0) {
          used = Math.floor(n);
          _dailyCounts.set(dateStr, used);
        }
      }
    } catch { /* fall back to in-memory */ }
  }
  return makeUsage(dateStr, used);
}

async function reserveDailySlot(dateStr) {
  if (hasRedis()) {
    const key = `${USAGE_REDIS_PREFIX}${dateStr}`;
    try {
      const r = await redisCmd("INCR", key);
      const n = Number(r?.result);
      if (Number.isFinite(n) && n >= 1) {
        const count = Math.floor(n);
        try {
          await redisCmd("EXPIRE", key, USAGE_TTL_SEC);
        } catch { /* best-effort TTL */ }
        if (count > DAILY_LIMIT) {
          try {
            await redisCmd("DECR", key);
          } catch { /* best-effort rollback */ }
          _dailyCounts.set(dateStr, DAILY_LIMIT);
          return {
            allowed: false,
            usage: makeUsage(dateStr, DAILY_LIMIT),
            reservedInRedis: false,
            released: true,
          };
        }
        _dailyCounts.set(dateStr, count);
        return {
          allowed: true,
          usage: makeUsage(dateStr, count),
          reservedInRedis: true,
          released: false,
        };
      }
    } catch { /* fall back to in-memory reservation */ }
  }

  // Synchronous check-and-increment: atomic within a single Node event loop.
  const cur = _dailyCounts.get(dateStr) || 0;
  if (cur >= DAILY_LIMIT) {
    return {
      allowed: false,
      usage: makeUsage(dateStr, cur),
      reservedInRedis: false,
      released: true,
    };
  }
  const next = cur + 1;
  _dailyCounts.set(dateStr, next);
  return {
    allowed: true,
    usage: makeUsage(dateStr, next),
    reservedInRedis: false,
    released: false,
  };
}

async function releaseDailySlot(dateStr, reservation) {
  if (!reservation || reservation.released) return;
  reservation.released = true;
  const curMem = _dailyCounts.get(dateStr) || 0;
  _dailyCounts.set(dateStr, Math.max(0, curMem - 1));
  if (reservation.reservedInRedis && hasRedis()) {
    try {
      const key = `${USAGE_REDIS_PREFIX}${dateStr}`;
      const r = await redisCmd("DECR", key);
      const n = Number(r?.result);
      if (Number.isFinite(n)) {
        if (n < 0) {
          await redisCmd("SET", key, "0", "EX", USAGE_TTL_SEC);
          _dailyCounts.set(dateStr, 0);
        } else {
          _dailyCounts.set(dateStr, Math.floor(n));
        }
      }
    } catch { /* best-effort rollback */ }
  }
}

function normalizeModelId(m) {
  return String(m || "").trim().replace(/^models\//i, "");
}

function parseVersionScore(id) {
  const m = id.match(/gemini-(\d+)(?:\.(\d+))?/i);
  if (!m) return 0;
  return Number(m[1]) * 100 + Number(m[2] || 0);
}

export function rankFlashModels(models = []) {
  if (!Array.isArray(models)) return [];
  const excludeRe = /(tts|image|audio|live|video|robotics|computer-use|embedding|aqa|veo|imagen|lyria|gemma)/i;
  const candidates = [];
  for (const item of models) {
    const id = normalizeModelId(item?.name);
    const methods = Array.isArray(item?.supportedGenerationMethods) ? item.supportedGenerationMethods : [];
    if (!id || !methods.includes("generateContent")) continue;
    if (!/^gemini-/i.test(id) || excludeRe.test(id)) continue;

    const isFlash = /flash/i.test(id);
    const isLite = /lite/i.test(id);
    const isPreview = /(preview|exp)/i.test(id);
    const isAlias = /latest$/i.test(id);
    const ver = parseVersionScore(id);

    // Prefer: stable Flash (highest version) > latest alias > preview Flash > Flash-Lite > Pro
    let tier = 0;
    if (isFlash && !isLite && !isAlias) tier = isPreview ? 3000 : 4000;
    else if (isFlash && isAlias && !isLite) tier = 3500;
    else if (isFlash && isLite) tier = isPreview ? 2000 : 2500;
    else tier = isPreview ? 500 : 1000;

    candidates.push({ id, isLite, score: tier + ver });
  }
  candidates.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return candidates.map((c) => c.id);
}

export function pickBestFlashModel(models = []) {
  return rankFlashModels(models)[0] || null;
}

async function discoverFlashModels(apiKey, signal) {
  try {
    const r = await fetch(`${GEMINI_BASE}?key=${encodeURIComponent(apiKey)}&pageSize=100`, { signal });
    if (!r.ok) return [];
    const data = await r.json().catch(() => null);
    return rankFlashModels(data?.models || []);
  } catch {
    return [];
  }
}

async function fetchYahooHeadlinesForTickers(tickers = []) {
  const uniq = [...new Set(tickers.filter(Boolean))].slice(0, 6);
  if (!uniq.length) return { byTicker: {}, sources: [] };
  const byTicker = {};
  const sources = [];
  const seenUrl = new Set();

  await Promise.all(
    uniq.map(async (tk) => {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 3500);
      try {
        const r = await fetch(
          `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(tk)}&quotesCount=0&newsCount=3`,
          { headers: { "User-Agent": "Mozilla/5.0" }, signal: ac.signal }
        );
        if (!r.ok) return;
        const d = await r.json().catch(() => null);
        const items = Array.isArray(d?.news) ? d.news : [];
        const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
        const fresh = [];
        for (const n of items) {
          const title = typeof n?.title === "string" ? n.title.trim() : "";
          const pubMs = typeof n?.providerPublishTime === "number" ? n.providerPublishTime * 1000 : null;
          if (!title || (pubMs && pubMs < cutoff)) continue;
          const url = safeUrl(n?.link);
          fresh.push({ ticker: tk, title: title.slice(0, 180) });
          if (url && !seenUrl.has(url) && sources.length < 8) {
            seenUrl.add(url);
            let host = "";
            try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { /* ignore */ }
            sources.push({ title: (n?.publisher || title).slice(0, 90), url, host: host || "finance.yahoo.com" });
          }
          if (fresh.length >= 2) break;
        }
        if (fresh.length) byTicker[tk] = fresh;
      } catch { /* ignore best-effort */ } finally {
        clearTimeout(t);
      }
    })
  );

  return { byTicker, sources };
}

export function _resetBriefWhyState() {
  _latestSaved = null;
  _dailyCounts.clear();
  _discoveredModel = null;
}

function safeUrl(u) {
  return typeof u === "string" && /^https?:\/\//i.test(u.trim()) ? u.trim() : null;
}

function sanitizeClusters(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c) => c && typeof c.theme === "string" && c.theme.trim())
    .slice(0, 6)
    .map((c) => ({
      theme: String(c.theme).trim().slice(0, 48),
      count: Number.isFinite(Number(c.count)) ? Math.round(Number(c.count)) : 0,
      aPlusACount: Number.isFinite(Number(c.aPlusACount)) ? Math.round(Number(c.aPlusACount)) : 0,
      avgChg: Number.isFinite(Number(c.avgChg)) ? +Number(c.avgChg).toFixed(2) : null,
      avgZvr: Number.isFinite(Number(c.avgZvr)) ? +Number(c.avgZvr).toFixed(2) : null,
      breakoutCount: Number.isFinite(Number(c.breakoutCount)) ? Math.round(Number(c.breakoutCount)) : 0,
      pp2Count: Number.isFinite(Number(c.pp2Count)) ? Math.round(Number(c.pp2Count)) : 0,
      rotationStatus: typeof c.rotationStatus === "string" ? c.rotationStatus.slice(0, 16) : null,
      rankNow: Number.isFinite(Number(c.rankNow)) ? Math.round(Number(c.rankNow)) : null,
      subLayers: Array.isArray(c.subLayers)
        ? c.subLayers.slice(0, 3).map((sl) => ({
            name: String(sl?.name || "").slice(0, 48),
            count: Number.isFinite(Number(sl?.count)) ? Math.round(Number(sl.count)) : 0,
          }))
        : [],
      topTickers: Array.isArray(c.topTickers)
        ? c.topTickers.slice(0, 5).map((t) => ({
            ticker: String(t?.ticker || t || "").toUpperCase().replace(/[^A-Z0-9.-]/g, "").slice(0, 10),
            grade: String(t?.grade || "").slice(0, 4),
            aPlusScore: Number.isFinite(Number(t?.aPlusScore)) ? Math.round(Number(t.aPlusScore)) : null,
            chg: Number.isFinite(Number(t?.chg)) ? +Number(t.chg).toFixed(1) : null,
            zvr: Number.isFinite(Number(t?.zvr)) ? +Number(t.zvr).toFixed(1) : null,
          })).filter((t) => t.ticker)
        : [],
      catalysts: Array.isArray(c.catalysts)
        ? c.catalysts.slice(0, 2).map((h) => ({
            ticker: String(h?.ticker || "").slice(0, 10),
            title: String(h?.title || "").slice(0, 180),
          })).filter((h) => h.title)
        : [],
    }));
}

function sanitizeLeaders(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m) => m && typeof m.ticker === "string" && m.ticker.trim())
    .slice(0, 8)
    .map((m) => ({
      ticker: String(m.ticker).toUpperCase().replace(/[^A-Z0-9.-]/g, "").slice(0, 10),
      grade: String(m.grade || "").slice(0, 4),
      aPlusScore: Number.isFinite(Number(m.aPlusScore)) ? Math.round(Number(m.aPlusScore)) : null,
      theme: String(m.theme || "").slice(0, 40),
      layer: String(m.layer || "").slice(0, 48),
      chg: Number.isFinite(Number(m.chg)) ? +Number(m.chg).toFixed(1) : null,
      zvr: Number.isFinite(Number(m.zvr)) ? +Number(m.zvr).toFixed(1) : null,
      cr: Number.isFinite(Number(m.cr)) ? Math.round(Number(m.cr)) : null,
      rs: Number.isFinite(Number(m.rs)) ? Math.round(Number(m.rs)) : null,
      ppCount: Number.isFinite(Number(m.ppCount)) ? Math.round(Number(m.ppCount)) : 0,
      earningsDays: Number.isFinite(Number(m.earningsDays)) ? Math.round(Number(m.earningsDays)) : null,
      topHeadline: typeof m.topHeadline === "string" ? m.topHeadline.slice(0, 180) : null,
    }));
}

function sanitizePageMovers(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m) => m && typeof m.ticker === "string" && m.ticker.trim())
    .slice(0, 50)
    .map((m) => ({
      ticker: String(m.ticker).toUpperCase().replace(/[^A-Z0-9.-]/g, "").slice(0, 10),
      company: String(m.company || "").trim().slice(0, 48),
      theme: String(m.theme || "").slice(0, 36),
      layer: String(m.layer || "").slice(0, 44),
      chg: Number.isFinite(Number(m.chg)) ? +Number(m.chg).toFixed(1) : null,
      zvr: Number.isFinite(Number(m.zvr)) ? +Number(m.zvr).toFixed(1) : null,
      rs: Number.isFinite(Number(m.rs)) ? Math.round(Number(m.rs)) : null,
      earningsDays: Number.isFinite(Number(m.earningsDays)) ? Math.round(Number(m.earningsDays)) : null,
      topHeadline: typeof m.topHeadline === "string" ? m.topHeadline.slice(0, 140) : null,
    }))
    .filter((m) => m.ticker);
}

export function buildCacheKey({ date = "", session = "", clusters = [], pageMovers = [] } = {}) {
  const sig = clusters
    .map((c) => `${c.theme}:${c.count}:${(c.topTickers || []).slice(0, 3).map((t) => t.ticker).join(",")}`)
    .join("|");
  const mSig = pageMovers.length
    ? `::m:${pageMovers.map((m) => m.ticker).join(",")}`
    : "";
  return `${date || "live"}::${session || "intraday"}::${sig}${mSig}`;
}

export function buildWhyPrompt({ date = "", session = "intraday", macro = null, clusters = [], topLeaders = [], pageMovers = [] } = {}) {
  const macroParts = [];
  if (macro && typeof macro === "object") {
    if (macro.spy != null) macroParts.push(`SPY ${macro.spy > 0 ? "+" : ""}${macro.spy}%`);
    if (macro.qqq != null) macroParts.push(`QQQ ${macro.qqq > 0 ? "+" : ""}${macro.qqq}%`);
    if (macro.iwm != null) macroParts.push(`IWM ${macro.iwm > 0 ? "+" : ""}${macro.iwm}%`);
    if (macro.vix != null) macroParts.push(`VIX ${macro.vix}`);
    if (macro.us10y != null) macroParts.push(`10Y ${macro.us10y}%`);
    if (macro.decision) macroParts.push(`Market Gate ${macro.decision}${macro.score != null ? ` (${macro.score}/100)` : ""}`);
  }

  const clusterLines = clusters.map((c) => {
    const subs = c.subLayers.map((sl) => `${sl.name} (${sl.count})`).join(", ") || "General";
    const tks = c.topTickers
      .map((t) => `${t.ticker} (${t.grade}${t.aPlusScore != null ? ` ${t.aPlusScore}` : ""}${t.chg != null ? `, ${t.chg >= 0 ? "+" : ""}${t.chg}%` : ""}${t.zvr != null ? `, ${t.zvr}x vol` : ""})`)
      .join("; ");
    const news = c.catalysts.map((h) => `${h.ticker}: "${h.title}"`).join(" | ");
    return `- ${c.theme}: ${c.count} Go-To names (${c.aPlusACount} A+/A, ${c.breakoutCount} breakouts, ${c.pp2Count} PP2+, avg ${c.avgChg != null ? `${c.avgChg >= 0 ? "+" : ""}${c.avgChg}%` : "—"}, ${c.avgZvr != null ? `${c.avgZvr}x vol` : "—"}) · Sub-layers: ${subs} · Leaders: ${tks}${news ? ` · Recent headlines: ${news}` : ""}`;
  }).join("\n");

  const leaderLines = topLeaders.map((m) =>
    `- ${m.ticker} (${m.grade} ${m.aPlusScore ?? ""}, ${m.theme} · ${m.layer}): ${m.chg != null ? `${m.chg >= 0 ? "+" : ""}${m.chg}%` : "—"}, ${m.zvr != null ? `${m.zvr}x vol` : "—"}, CR ${m.cr ?? "—"}%, RS ${m.rs ?? "—"}${m.ppCount >= 2 ? `, PP${m.ppCount}` : ""}${m.earningsDays != null && m.earningsDays >= 0 && m.earningsDays <= 7 ? `, ER in ${m.earningsDays}d` : ""}${m.topHeadline ? ` · "${m.topHeadline}"` : ""}`
  ).join("\n");

  const moverLines = pageMovers.map((m) =>
    `- ${m.ticker} (${m.company || m.ticker} · ${m.theme}${m.layer ? ` / ${m.layer}` : ""}): ${m.chg != null ? `${m.chg >= 0 ? "+" : ""}${m.chg}%` : "—"}, ${m.zvr != null ? `${m.zvr}x vol` : "—"}, RS ${m.rs ?? "—"}${m.earningsDays != null && m.earningsDays >= 0 && m.earningsDays <= 7 ? `, ER in ${m.earningsDays}d` : ""}${m.topHeadline ? ` · "${m.topHeadline}"` : ""}`
  ).join("\n");

  const moversSchema = pageMovers.length
    ? `,\n  "movers": {\n    "TICKER": "1 crisp IBD-50-style sentence (max 95 chars): what the company does + key growth/catalyst driver (e.g. 'Cloud identity platform gaining enterprise share; earnings in 2d.')."\n  }`
    : "";

  return [
    `You are an institutional US equity momentum trading desk analyst writing a crisp, factual Investor's Business Daily style briefing for ${date || "today"} (${session === "pm" ? "Post-Market Close" : "Intraday"} session).`,
    `Use Google Search to check TODAY's and THIS WEEK's real market news, earnings reports, sector catalysts, analyst actions, and macro drivers explaining WHY these specific themes and stocks are clustering on the trader's Go-To breakout screen.`,
    macroParts.length ? `Macro tape: ${macroParts.join(" · ")}` : "",
    "",
    "Go-To Theme Clusters:",
    clusterLines,
    "",
    topLeaders.length ? `Top Graded Go-To Leaders:\n${leaderLines}` : "",
    "",
    pageMovers.length ? `ThemePulse 50 Page Movers (provide a crisp IBD-style 1-liner for EVERY ticker below):\n${moverLines}` : "",
    "",
    "Return ONLY valid JSON (no markdown commentary outside JSON) with this exact schema:",
    `{
  "macroTakeaway": "1 punchy sentence on what is driving overall sector/theme rotation today (yields, VIX, earnings wave, macro data).",
  "themes": [
    {
      "theme": "Exact theme name from the input list",
      "why": "1-2 concise sentences explaining the real-world catalyst (earnings beats/sympathy, guidance raises, AI/security/consumer demand, upgrades, macro tailwinds) driving this cluster and naming 1-2 key leaders."
    }
  ],
  "standouts": [
    {
      "ticker": "TICKER",
      "kind": "leader | risk",
      "note": "1 crisp sentence: why this A+/A setup stands out OR a concrete risk/trap (e.g. imminent earnings, sympathy laggard, extended)."
    }
  ]${moversSchema}
}`,
    "Rules:",
    "- Cover every theme listed in Go-To Theme Clusters using the exact same theme name string.",
    "- Include 3 standouts total (2 highest-conviction leaders + 1 key risk/trap if applicable, or 3 leaders).",
    pageMovers.length ? `- In "movers", include an entry keyed by exact uppercase ticker for ALL ${pageMovers.length} ThemePulse 50 Page Movers listed above — written in punchy IBD 50 newspaper style (what the company does + growth/catalyst angle, <= 95 chars each).` : "",
    "- Be concrete and factual — cite specific earnings, guidance, upgrades, or macro catalysts found via search. Never invent facts; if a cluster is mostly technical breadth/rotation without a single headline, say so plainly.",
    "- Keep every field tight and scannable for an active trader.",
  ].filter(Boolean).join("\n");
}

export function buildMoversOnlyPrompt(movers = [], { date = "" } = {}) {
  const lines = movers.map((m) =>
    `- ${m.ticker} (${m.company || m.ticker} · ${m.theme}${m.layer ? ` / ${m.layer}` : ""}): ${m.chg != null ? `${m.chg >= 0 ? "+" : ""}${m.chg}%` : "—"}, ${m.zvr != null ? `${m.zvr}x vol` : "—"}, RS ${m.rs ?? "—"}${m.earningsDays != null && m.earningsDays >= 0 && m.earningsDays <= 14 ? `, ER in ${m.earningsDays}d` : ""}${m.topHeadline ? ` · "${m.topHeadline}"` : ""}`
  ).join("\n");
  return [
    `You are an Investor's Business Daily (IBD 50) equity desk editor writing crisp 1-line company/catalyst blurbs for ${date || "today"}.`,
    `For EVERY ticker below (${movers.length} total), write one punchy IBD-50-style sentence (max 95 chars) stating what the company does plus its key growth or tape catalyst.`,
    "",
    lines,
    "",
    `Return ONLY valid JSON: { "movers": { "TICKER": "1 crisp IBD-50-style sentence (<= 95 chars)." } }`,
    `Include EVERY single one of the ${movers.length} tickers above using exact uppercase ticker keys.`,
  ].join("\n");
}

function extractJsonObject(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  let cleaned = text.trim();
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) cleaned = fenced[1].trim();
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first < 0 || last <= first) return null;
  try {
    return JSON.parse(cleaned.slice(first, last + 1));
  } catch {
    return null;
  }
}

export function extractGroundingSources(candidate) {
  const gm = candidate?.groundingMetadata;
  const chunks = Array.isArray(gm?.groundingChunks) ? gm.groundingChunks : [];
  const seen = new Set();
  const sources = [];
  for (const ch of chunks) {
    const web = ch?.web;
    const url = safeUrl(web?.uri);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    let host = "";
    try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { /* ignore */ }
    const title = String(web?.title || host || "Source").trim().slice(0, 90);
    sources.push({ title, url, host });
    if (sources.length >= 8) break;
  }
  return sources;
}

export function parseGeminiWhyResponse(rawJson, expectedThemes = []) {
  const candidate = rawJson?.candidates?.[0] || null;
  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  const text = parts.map((p) => (typeof p?.text === "string" ? p.text : "")).filter(Boolean).join("\n");
  const parsed = extractJsonObject(text);
  const sources = extractGroundingSources(candidate);

  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      error: "parse_failed",
      rawText: text.slice(0, 400),
      sources,
    };
  }

  const macroTakeaway = typeof parsed.macroTakeaway === "string" ? parsed.macroTakeaway.trim().slice(0, 320) : "";
  const themeMap = new Map();
  if (Array.isArray(parsed.themes)) {
    for (const item of parsed.themes) {
      const name = typeof item?.theme === "string" ? item.theme.trim() : "";
      const why = typeof item?.why === "string" ? item.why.trim().slice(0, 420) : "";
      if (name && why) themeMap.set(name.toLowerCase(), { theme: name, why });
    }
  }

  // Align returned theme keys to exact input theme names when available
  const themes = [];
  const used = new Set();
  for (const tName of expectedThemes) {
    const hit = themeMap.get(String(tName).toLowerCase());
    if (hit) {
      themes.push({ theme: tName, why: hit.why });
      used.add(String(tName).toLowerCase());
    }
  }
  for (const [k, v] of themeMap.entries()) {
    if (!used.has(k)) themes.push(v);
  }

  const standouts = Array.isArray(parsed.standouts)
    ? parsed.standouts
        .filter((s) => s && typeof s.ticker === "string" && typeof s.note === "string" && s.note.trim())
        .slice(0, 4)
        .map((s) => ({
          ticker: String(s.ticker).toUpperCase().replace(/[^A-Z0-9.-]/g, "").slice(0, 10),
          kind: s.kind === "risk" ? "risk" : "leader",
          note: String(s.note).trim().slice(0, 260),
        }))
        .filter((s) => s.ticker)
    : [];

  const movers = {};
  if (parsed.movers && typeof parsed.movers === "object" && !Array.isArray(parsed.movers)) {
    for (const [rawTk, rawVal] of Object.entries(parsed.movers)) {
      const tk = String(rawTk || "").toUpperCase().replace(/[^A-Z0-9.-]/g, "").slice(0, 10);
      const line = typeof rawVal === "string"
        ? rawVal.trim().slice(0, 160)
        : (typeof rawVal?.line === "string" ? rawVal.line.trim().slice(0, 160) : typeof rawVal?.note === "string" ? rawVal.note.trim().slice(0, 160) : "");
      if (tk && line) movers[tk] = line;
    }
  } else if (Array.isArray(parsed.movers)) {
    for (const item of parsed.movers) {
      const tk = String(item?.ticker || "").toUpperCase().replace(/[^A-Z0-9.-]/g, "").slice(0, 10);
      const line = String(item?.line || item?.note || item?.blurb || item?.summary || "").trim().slice(0, 160);
      if (tk && line) movers[tk] = line;
    }
  }

  return {
    ok: true,
    macroTakeaway,
    themes,
    standouts,
    movers,
    sources,
  };
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: "GET, POST, OPTIONS" });
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (!requireAuth(req, res)) return;

  const todayEt = getEtDateString();

  if (req.method === "GET") {
    const [saved, usage] = await Promise.all([loadLatestSaved(), getDailyUsage(todayEt)]);
    return res.status(200).json({
      ok: true,
      data: saved || null,
      usage,
    });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  }

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return res.status(503).json({
      ok: false,
      error: "missing_api_key",
      message: "GEMINI_API_KEY is not configured in Vercel Environment Variables. Claim your Google AI Ultra credits in Google AI Studio → API Keys, add GEMINI_API_KEY in Vercel, and redeploy.",
    });
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  if (!body || typeof body !== "object") {
    return res.status(400).json({ ok: false, error: "invalid_body" });
  }

  const date = typeof body.date === "string" ? body.date.slice(0, 24) : "";
  const session = typeof body.session === "string" ? body.session.slice(0, 16) : "intraday";
  const force = Boolean(body.force);
  const clusters = sanitizeClusters(body.clusters);
  const topLeaders = sanitizeLeaders(body.topLeaders);
  const pageMovers = sanitizePageMovers(body.pageMovers);
  if (!clusters.length) {
    return res.status(400).json({ ok: false, error: "no_clusters", message: "No Go-To theme clusters to analyze." });
  }

  const cacheKey = buildCacheKey({ date, session, clusters, pageMovers });
  const saved = await loadLatestSaved();

  if (!force && saved && saved.cacheKey === cacheKey) {
    const usage = await getDailyUsage(todayEt);
    return res.status(200).json({ ...saved, cached: true, usage });
  }

  // Atomically reserve a daily slot BEFORE invoking Gemini so concurrent clicks
  // cannot race past DAILY_LIMIT. Rolled back on transient upstream failures.
  const reservation = await reserveDailySlot(todayEt);
  if (!reservation.allowed) {
    return res.status(429).json({
      ok: false,
      error: "daily_limit_reached",
      usage: reservation.usage,
      data: saved || null,
      message: `Daily lockout active (${reservation.usage.used}/${reservation.usage.limit} Analyze Why runs used today). Saved analysis remains visible until midnight ET.`,
    });
  }

  let model = normalizeModelId(process.env.GEMINI_WHY_MODEL) || _discoveredModel || DEFAULT_MODEL;
  let grounded = true;
  let fallbackSources = [];
  const primaryMovers = pageMovers.slice(0, 25);
  const extraMovers = pageMovers.slice(25, 50);
  const prompt = buildWhyPrompt({ date, session, macro: body.macro || null, clusters, topLeaders, pageMovers: primaryMovers });

  const thinkingConfigFor = (modelId) => {
    if (/gemini-2\.5/i.test(modelId)) return { thinkingBudget: 0 };
    if (/gemini-[3-9]/i.test(modelId)) return { thinkingLevel: "LOW" };
    return { thinkingLevel: "LOW" };
  };

  const callGenerate = (modelId, textPrompt, useSearch, signal, thinkingOverride) => {
    const tc = thinkingOverride === undefined ? thinkingConfigFor(modelId) : thinkingOverride;
    const reqPayload = {
      contents: [{ role: "user", parts: [{ text: textPrompt }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 6144,
        ...(tc ? { thinkingConfig: tc } : {}),
        ...(useSearch ? {} : { responseMimeType: "application/json" }),
      },
    };
    if (useSearch) reqPayload.tools = [{ google_search: {} }];
    return fetch(
      `${GEMINI_BASE}/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify(reqPayload),
      }
    );
  };

  const callWithThinkingSafe = async (modelId, textPrompt, useSearch, signal) => {
    let r = await callGenerate(modelId, textPrompt, useSearch, signal);
    // If an alias (like gemini-flash-latest) maps to a 2.5 model that rejects thinkingLevel,
    // immediately retry with thinkingBudget: 0 (or no thinkingConfig if that also rejects).
    if (r.status === 400) {
      r = await callGenerate(modelId, textPrompt, useSearch, signal, { thinkingBudget: 0 });
      if (r.status === 400) {
        r = await callGenerate(modelId, textPrompt, useSearch, signal, null);
      }
    }
    return r;
  };

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    let discoveredList = null;
    const ensureDiscovered = async () => {
      if (discoveredList === null) discoveredList = await discoverFlashModels(apiKey, ac.signal);
      return discoveredList;
    };

    const runExtraMoversBatch = async (batch, modelId) => {
      if (!batch.length) return {};
      try {
        const p = buildMoversOnlyPrompt(batch, { date });
        const r = await callWithThinkingSafe(modelId, p, false, ac.signal);
        if (!r.ok) return {};
        const j = await r.json().catch(() => null);
        const parsedExtra = parseGeminiWhyResponse(j, []);
        return parsedExtra?.ok && parsedExtra.movers ? parsedExtra.movers : {};
      } catch {
        return {};
      }
    };

    // Run #26–#50 mover 1-liners in parallel with the grounded primary call so all 50 finish fast
    const extraPromise = extraMovers.length ? runExtraMoversBatch(extraMovers, model) : Promise.resolve({});

    let resp = await callWithThinkingSafe(model, prompt, true, ac.signal);

    // 1. If the default/configured model returns 404, query /v1beta/models and retry with live Flash model.
    if (resp.status === 404) {
      const list = await ensureDiscovered();
      const discovered = list[0] || null;
      if (discovered && discovered !== model) {
        _discoveredModel = discovered;
        model = discovered;
        resp = await callWithThinkingSafe(model, prompt, true, ac.signal);
      }
    }

    // 2. If Google Search grounding hits 429 (common on unbilled Free Tier keys where search grounding
    //    or flagship Flash quota is 0), enrich with live Yahoo Finance headlines and retry ungrounded
    //    (and fall back to Flash-Lite if the primary Flash model is also 429).
    if (resp.status === 429) {
      grounded = false;
      const topTks = clusters.map((c) => c.topTickers?.[0]?.ticker).filter(Boolean);
      const news = await fetchYahooHeadlinesForTickers(topTks);
      fallbackSources = news.sources;
      const enrichedClusters = clusters.map((c) => {
        if (c.catalysts?.length) return c;
        const leadTk = c.topTickers?.[0]?.ticker;
        const fresh = leadTk && news.byTicker[leadTk] ? news.byTicker[leadTk] : [];
        return fresh.length ? { ...c, catalysts: fresh } : c;
      });
      const fallbackPrompt = buildWhyPrompt({
        date,
        session,
        macro: body.macro || null,
        clusters: enrichedClusters,
        topLeaders,
        pageMovers: primaryMovers,
      });

      resp = await callWithThinkingSafe(model, fallbackPrompt, false, ac.signal);
      if (resp.status === 429) {
        const list = await ensureDiscovered();
        const liteFallback = list.find((id) => id !== model && /lite/i.test(id))
          || list.find((id) => id !== model);
        if (liteFallback) {
          model = liteFallback;
          resp = await callWithThinkingSafe(model, fallbackPrompt, false, ac.signal);
        }
      }
    }

    if (!resp.ok) {
      await releaseDailySlot(todayEt, reservation);
      const errBody = await resp.text().catch(() => "");
      let upstreamMsg = "";
      try {
        const parsedErr = JSON.parse(errBody);
        upstreamMsg = parsedErr?.error?.message || "";
      } catch { /* ignore */ }
      const isZeroQuota = /limit:\s*0\b/i.test(upstreamMsg) || /free_tier/i.test(upstreamMsg);
      return res.status(resp.status === 429 ? 429 : 502).json({
        ok: false,
        error: resp.status === 429 ? "rate_limited" : "gemini_upstream_error",
        status: resp.status,
        model,
        message: resp.status === 429
          ? (isZeroQuota
            ? `Gemini API quota is 0 for this project (${model}). In Google AI Studio → API Keys, make sure this key's project has billing / Google AI Ultra credits linked, then retry.`
            : `Gemini API rate limit reached (${model})${upstreamMsg ? `: ${upstreamMsg.slice(0, 160)}` : " — wait a moment and try again."}`)
          : `Gemini API returned ${resp.status} (${model})${upstreamMsg ? `: ${upstreamMsg.slice(0, 180)}` : "."}`,
        detail: errBody.slice(0, 240),
      });
    }

    const [raw, extraMap] = await Promise.all([resp.json(), extraPromise]);
    const parsed = parseGeminiWhyResponse(raw, clusters.map((c) => c.theme));
    if (!parsed.ok) {
      await releaseDailySlot(todayEt, reservation);
      return res.status(502).json({
        ok: false,
        error: "parse_failed",
        message: "Gemini returned an unexpected format — try refreshing.",
      });
    }

    const mergedMovers = { ...(parsed.movers || {}), ...(extraMap || {}) };
    // Best-effort fill-in if any of the 50 movers were skipped (e.g. model switched on 404 or dropped a ticker)
    const missingMovers = pageMovers.filter((m) => !mergedMovers[m.ticker]);
    if (missingMovers.length > 0 && missingMovers.length <= 30) {
      const filled = await runExtraMoversBatch(missingMovers, model);
      Object.assign(mergedMovers, filled);
    }

    const sources = parsed.sources?.length ? parsed.sources : fallbackSources;
    const payload = {
      ok: true,
      model,
      grounded,
      generatedAt: new Date().toISOString(),
      cacheKey,
      cached: false,
      macroTakeaway: parsed.macroTakeaway,
      themes: parsed.themes,
      standouts: parsed.standouts,
      movers: mergedMovers,
      sources,
      usage: reservation.usage,
    };

    await persistLatestSaved(payload);

    return res.status(200).json(payload);
  } catch (err) {
    await releaseDailySlot(todayEt, reservation);
    const isAbort = err?.name === "AbortError";
    return res.status(isAbort ? 504 : 502).json({
      ok: false,
      error: isAbort ? "timeout" : "network_error",
      message: isAbort ? "Gemini web-grounded synthesis timed out — try again." : "Failed to reach Gemini API.",
    });
  } finally {
    clearTimeout(timer);
  }
}
