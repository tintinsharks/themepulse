// api/_lib/schwab.js — Charles Schwab Production OAuth 2.0 + Market Data Options API
//
// Stores OAuth access_token (30m) + refresh_token (7d) in Upstash Redis (`tp_schwab_tokens`)
// with automatic background access-token refresh and warm-instance coalescing.
//
// Required Vercel Environment Variables (never commit secrets):
//   SCHWAB_CLIENT_ID
//   SCHWAB_CLIENT_SECRET
//   SCHWAB_REDIRECT_URI (optional; defaults to https://themepulse.vercel.app/api/schwab-callback)
//   UPSTASH_REDIS_REST_URL
//   UPSTASH_REDIS_REST_TOKEN
//   TP_SESSION_SECRET (for signing OAuth CSRF state)

import crypto from "crypto";

const SCHWAB_AUTH_URL = "https://api.schwabapi.com/v1/oauth/authorize";
const SCHWAB_TOKEN_URL = "https://api.schwabapi.com/v1/oauth/token";
const SCHWAB_CHAINS_URL = "https://api.schwabapi.com/marketdata/v1/chains";
const DEFAULT_REDIRECT_URI = "https://themepulse.vercel.app/api/schwab-callback";
const REDIS_TOKEN_KEY = "tp_schwab_tokens";
const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // Schwab refresh token validity (7 days)
const STATE_TTL_MS = 15 * 60 * 1000; // 15-minute OAuth login window

let _memTokens = null;
let _refreshInflight = null;

export function isSchwabConfigured() {
  return Boolean(
    (process.env.SCHWAB_CLIENT_ID || "").trim() &&
      (process.env.SCHWAB_CLIENT_SECRET || "").trim()
  );
}

export function getSchwabRedirectUri() {
  return (process.env.SCHWAB_REDIRECT_URI || DEFAULT_REDIRECT_URI).trim();
}

function getBasicAuthHeader() {
  const id = (process.env.SCHWAB_CLIENT_ID || "").trim();
  const secret = (process.env.SCHWAB_CLIENT_SECRET || "").trim();
  return `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
}

async function redisCmd(...args) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const tok = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !tok) return null;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${tok}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(6000),
  });
  if (!resp.ok) throw new Error(`Upstash HTTP ${resp.status}`);
  const data = await resp.json();
  if (data.error) throw new Error(data.error);
  return data.result ?? null;
}

export async function loadSchwabTokens({ bypassMem = false } = {}) {
  if (!bypassMem && _memTokens) return _memTokens;
  try {
    const raw = await redisCmd("GET", REDIS_TOKEN_KEY);
    if (!raw) return null;
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (parsed && parsed.refresh_token) {
      _memTokens = parsed;
      return parsed;
    }
  } catch { /* ignore redis hiccup */ }
  return null;
}

export async function saveSchwabTokens(tokens) {
  _memTokens = tokens;
  try {
    await redisCmd("SET", REDIS_TOKEN_KEY, JSON.stringify(tokens));
  } catch { /* keep warm memory copy even if Redis write fails */ }
}

export async function clearSchwabTokens() {
  _memTokens = null;
  try {
    await redisCmd("DEL", REDIS_TOKEN_KEY);
  } catch { /* ignore */ }
}

// ── Signed CSRF state parameter (uses TP_SESSION_SECRET) ─────────────────────
function getStateSecret() {
  return (process.env.TP_SESSION_SECRET || process.env.SCHWAB_CLIENT_SECRET || "").trim();
}

export function createOAuthState() {
  const secret = getStateSecret();
  if (!secret) throw new Error("TP_SESSION_SECRET not configured");
  const payload = Buffer.from(
    JSON.stringify({ ts: Date.now(), nonce: crypto.randomBytes(8).toString("hex") })
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyOAuthState(state) {
  const secret = getStateSecret();
  if (!state || !secret) return false;
  const parts = String(state).split(".");
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  const ba = Buffer.from(sig);
  const bb = Buffer.from(expected);
  if (ba.length !== bb.length || !crypto.timingSafeEqual(ba, bb)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof parsed.ts === "number" && Date.now() - parsed.ts <= STATE_TTL_MS;
  } catch {
    return false;
  }
}

export function buildSchwabAuthorizeUrl() {
  const clientId = (process.env.SCHWAB_CLIENT_ID || "").trim();
  const redirectUri = getSchwabRedirectUri();
  const state = createOAuthState();
  const qs = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    state,
  });
  return `${SCHWAB_AUTH_URL}?${qs.toString()}`;
}

export async function exchangeSchwabCode(code) {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: String(code || "").trim(),
    redirect_uri: getSchwabRedirectUri(),
  });
  const resp = await fetch(SCHWAB_TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: getBasicAuthHeader(),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
    signal: AbortSignal.timeout(10000),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || !json.access_token || !json.refresh_token) {
    throw new Error(json.error_description || json.error || `Schwab token HTTP ${resp.status}`);
  }
  const nowMs = Date.now();
  const expiresInSec = Number(json.expires_in) || 1800;
  const record = {
    access_token: json.access_token,
    refresh_token: json.refresh_token,
    token_type: json.token_type || "Bearer",
    access_expires_at: nowMs + expiresInSec * 1000,
    refresh_expires_at: nowMs + REFRESH_TTL_MS,
    updated_at: new Date(nowMs).toISOString(),
  };
  await saveSchwabTokens(record);
  return record;
}

async function refreshSchwabAccessToken(existing) {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: existing.refresh_token,
  });
  const resp = await fetch(SCHWAB_TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: getBasicAuthHeader(),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
    signal: AbortSignal.timeout(9000),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || !json.access_token) {
    if (resp.status === 400 || resp.status === 401) {
      await clearSchwabTokens();
    }
    throw new Error(json.error_description || json.error || `Schwab refresh HTTP ${resp.status}`);
  }
  const nowMs = Date.now();
  const expiresInSec = Number(json.expires_in) || 1800;
  const updated = {
    access_token: json.access_token,
    refresh_token: json.refresh_token || existing.refresh_token,
    token_type: json.token_type || "Bearer",
    access_expires_at: nowMs + expiresInSec * 1000,
    // Keep original 7-day refresh expiry unless Schwab rotated refresh_token
    refresh_expires_at:
      json.refresh_token && json.refresh_token !== existing.refresh_token
        ? nowMs + REFRESH_TTL_MS
        : existing.refresh_expires_at,
    updated_at: new Date(nowMs).toISOString(),
  };
  await saveSchwabTokens(updated);
  return updated;
}

export async function getValidSchwabAccessToken() {
  if (!isSchwabConfigured()) return null;
  const tok = await loadSchwabTokens();
  if (!tok || !tok.refresh_token) return null;

  const nowMs = Date.now();
  if (tok.refresh_expires_at && nowMs >= tok.refresh_expires_at) {
    return null;
  }
  if (tok.access_token && tok.access_expires_at && nowMs < tok.access_expires_at - 90 * 1000) {
    return tok.access_token;
  }

  // Coalesce concurrent refreshes in warm serverless instances
  if (!_refreshInflight) {
    _refreshInflight = refreshSchwabAccessToken(tok)
      .then((next) => next.access_token)
      .catch(() => null)
      .finally(() => {
        _refreshInflight = null;
      });
  }
  return _refreshInflight;
}

export async function getSchwabStatus() {
  const configured = isSchwabConfigured();
  const redisConfigured = Boolean(
    process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
  );
  if (!configured) {
    return { configured: false, redisConfigured, connected: false, expiresInHours: null, needsReconnect: true };
  }
  const tok = await loadSchwabTokens({ bypassMem: true });
  if (!tok || !tok.refresh_token) {
    return { configured: true, redisConfigured, connected: false, expiresInHours: null, needsReconnect: true };
  }
  const nowMs = Date.now();
  const remMs = (tok.refresh_expires_at || 0) - nowMs;
  const connected = remMs > 0;
  const expiresInHours = connected ? Math.round((remMs / 3600000) * 10) / 10 : 0;
  return {
    configured: true,
    redisConfigured,
    connected,
    expiresInHours,
    refreshExpiresAt: tok.refresh_expires_at ? new Date(tok.refresh_expires_at).toISOString() : null,
    updatedAt: tok.updated_at || null,
    needsReconnect: !connected || expiresInHours < 24,
  };
}

// ── Pure Normalizer: Schwab Market Data Chain JSON -> ThemePulse Full Bundle ──
function cleanGreek(v, decimals = 3) {
  if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) >= 500) return null;
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
}

function cleanSchwabIv(v) {
  // Schwab reports IV in percent (e.g. 52.4 -> 0.524), and uses -999 for missing
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0.5 || v >= 500) return null;
  return Math.round((v / 100) * 10000) / 10000;
}

function isoToUnix(iso) {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function calcDte(unix, nowMs) {
  const expCloseMs = unix * 1000 + 20 * 3600 * 1000;
  return Math.max(0, Math.round((expCloseMs - nowMs) / (24 * 3600 * 1000)));
}

export function normalizeSchwabChainPayload(json, ticker, nowMs = Date.now()) {
  if (!json || json.status === "FAILED") return null;

  const u = json.underlying || {};
  const spot =
    (Number.isFinite(json.underlyingPrice) && json.underlyingPrice > 0 ? json.underlyingPrice : null) ??
    (Number.isFinite(u.mark) && u.mark > 0 ? u.mark : null) ??
    (Number.isFinite(u.last) && u.last > 0 ? u.last : null) ??
    (Number.isFinite(u.close) && u.close > 0 ? u.close : null);
  if (!spot) return null;

  const prevClose = Number.isFinite(u.close) && u.close > 0 ? u.close : null;
  const changePct =
    Number.isFinite(u.percentChange)
      ? Math.round(u.percentChange * 100) / 100
      : prevClose
        ? Math.round(((spot / prevClose) - 1) * 10000) / 100
        : null;

  const byExp = new Map();

  const ingestMap = (expMap, type) => {
    if (!expMap || typeof expMap !== "object") return;
    for (const [expKey, strikesObj] of Object.entries(expMap)) {
      const expIso = String(expKey).split(":")[0];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expIso)) continue;
      const expUnix = isoToUnix(expIso);
      if (!expUnix) continue;
      // Purge already-expired expirations
      if (expUnix * 1000 + 21 * 3600 * 1000 < nowMs) continue;

      let bucket = byExp.get(expUnix);
      if (!bucket) {
        bucket = {
          unix: expUnix,
          date: expIso,
          dte: calcDte(expUnix, nowMs),
          calls: [],
          puts: [],
        };
        byExp.set(expUnix, bucket);
      }

      for (const [strikeKey, arr] of Object.entries(strikesObj || {})) {
        const c = Array.isArray(arr) ? arr[0] : arr;
        if (!c) continue;
        const strike = Number.isFinite(c.strikePrice) ? c.strikePrice : Number(strikeKey);
        if (!(strike > 0)) continue;

        const bid = Number.isFinite(c.bid) && c.bid >= 0 ? c.bid : 0;
        const ask = Number.isFinite(c.ask) && c.ask >= 0 ? c.ask : 0;
        const last = Number.isFinite(c.last) && c.last >= 0 ? c.last : 0;

        const row = {
          sym: String(c.symbol || "").replace(/\s+/g, ""),
          strike,
          bid,
          ask,
          last,
          chg: Number.isFinite(c.netChange) ? Math.round(c.netChange * 100) / 100 : null,
          chgPct: Number.isFinite(c.percentChange) ? Math.round(c.percentChange * 100) / 100 : null,
          vol: Number.isFinite(c.totalVolume) ? c.totalVolume : 0,
          oi: Number.isFinite(c.openInterest) ? c.openInterest : 0,
          iv: cleanSchwabIv(c.volatility),
          delta: cleanGreek(c.delta, 3),
          gamma: cleanGreek(c.gamma, 5),
          theta: cleanGreek(c.theta, 3),
          vega: cleanGreek(c.vega, 3),
          itm: Boolean(c.inTheMoney ?? (type === "call" ? strike < spot : strike > spot)),
          exp: expUnix,
        };
        if (type === "call") bucket.calls.push(row);
        else bucket.puts.push(row);
      }
    }
  };

  ingestMap(json.callExpDateMap, "call");
  ingestMap(json.putExpDateMap, "put");

  const expirations = [...byExp.values()]
    .filter((b) => b.calls.length || b.puts.length)
    .sort((a, b) => a.unix - b.unix)
    .map((b) => {
      b.calls.sort((x, y) => x.strike - y.strike);
      b.puts.sort((x, y) => x.strike - y.strike);
      return { unix: b.unix, date: b.date, dte: b.dte };
    });

  if (!expirations.length) return null;

  const iv30 = cleanSchwabIv(json.volatility);

  return {
    source: "schwab",
    ticker: String(json.symbol || ticker || "").toUpperCase(),
    name: u.description || "",
    spot,
    changePct,
    prevClose,
    iv30,
    stale: false,
    staleAsOf: null,
    expirations,
    byExp,
    asOf: new Date(nowMs).toISOString(),
  };
}

export async function fetchSchwabOptionsFull(ticker, { timeoutMs = 8000 } = {}) {
  const accessToken = await getValidSchwabAccessToken();
  if (!accessToken) return null;

  // Schwab uses $SPX / $VIX for index symbols, plain ticker for equities/ETFs
  const sym = String(ticker || "").trim().toUpperCase().replace(/^\^/, "$");
  const qs = new URLSearchParams({
    symbol: sym,
    contractType: "ALL",
    includeUnderlyingQuote: "TRUE",
    strategy: "SINGLE",
    range: "ALL",
  });

  const resp = await fetch(`${SCHWAB_CHAINS_URL}?${qs.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (resp.status === 401) {
    // Force a single retry with fresh token if access_token was revoked early
    const tok = await loadSchwabTokens({ bypassMem: true });
    if (tok?.refresh_token) {
      try {
        const refreshed = await refreshSchwabAccessToken(tok);
        const retry = await fetch(`${SCHWAB_CHAINS_URL}?${qs.toString()}`, {
          headers: { Authorization: `Bearer ${refreshed.access_token}`, Accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!retry.ok) return null;
        return normalizeSchwabChainPayload(await retry.json(), ticker);
      } catch {
        return null;
      }
    }
    return null;
  }
  if (!resp.ok) return null;
  const json = await resp.json();
  return normalizeSchwabChainPayload(json, ticker);
}
