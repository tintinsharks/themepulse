// api/_lib/yahoo.js — Shared bounded LRU cache + Yahoo Finance crumb/cookie helper.
// Underscore directory `api/_lib/` is excluded from Vercel's 12-function cap.

export const YAHOO_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const YAHOO_HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
const CRUMB_TTL_MS = 10 * 60 * 1000;

/**
 * Bounded LRU cache with optional per-entry TTL.
 * Accessing a live key promotes it to most-recently-used.
 */
export function createLruCache(maxEntries = 100) {
  const limit = Math.max(1, Math.floor(Number(maxEntries) || 1));
  const map = new Map();

  return {
    get(key, now = Date.now()) {
      const entry = map.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt !== null && entry.expiresAt <= now) {
        map.delete(key);
        return undefined;
      }
      // Refresh LRU order: delete and re-insert at tail (MRU).
      map.delete(key);
      map.set(key, entry);
      return entry.value;
    },

    set(key, value, ttlMs = null, now = Date.now()) {
      if (map.has(key)) {
        map.delete(key);
      } else {
        while (map.size >= limit) {
          const oldestKey = map.keys().next().value;
          if (oldestKey === undefined) break;
          map.delete(oldestKey);
        }
      }
      const expiresAt =
        ttlMs !== null && ttlMs !== undefined && Number.isFinite(Number(ttlMs))
          ? now + Number(ttlMs)
          : null;
      map.set(key, { value, expiresAt });
      return this;
    },

    has(key, now = Date.now()) {
      const entry = map.get(key);
      if (!entry) return false;
      if (entry.expiresAt !== null && entry.expiresAt <= now) {
        map.delete(key);
        return false;
      }
      return true;
    },

    delete(key) {
      return map.delete(key);
    },

    clear() {
      map.clear();
    },

    keys() {
      return map.keys();
    },

    get size() {
      return map.size;
    },

    get maxEntries() {
      return limit;
    },
  };
}

let _crumb = null;
let _cookies = null;
let _host = YAHOO_HOSTS[0];
let _expiry = 0;

export function _resetYahooCrumbCache() {
  _crumb = null;
  _cookies = null;
  _host = YAHOO_HOSTS[0];
  _expiry = 0;
}

function extractSetCookies(resp) {
  const list = resp?.headers?.getSetCookie?.();
  if (Array.isArray(list) && list.length > 0) {
    return list.map((c) => String(c).split(";")[0]).filter(Boolean).join("; ");
  }
  const raw = resp?.headers?.get?.("set-cookie");
  if (!raw) return "";
  return String(raw)
    .split(/,(?=\s*[A-Za-z0-9_.-]+=)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

async function fetchCrumbPass(fetchImpl, timeoutMs) {
  const initResp = await fetchImpl("https://fc.yahoo.com", {
    headers: { "User-Agent": YAHOO_USER_AGENT },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const cookieStr = extractSetCookies(initResp);

  let lastStatus = 0;
  let sawAuthError = false;
  for (const host of YAHOO_HOSTS) {
    try {
      const crumbResp = await fetchImpl(`https://${host}/v1/test/getcrumb`, {
        headers: {
          "User-Agent": YAHOO_USER_AGENT,
          Cookie: cookieStr,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      lastStatus = crumbResp.status;
      if (crumbResp.status === 401 || crumbResp.status === 403) {
        sawAuthError = true;
        continue;
      }
      if (crumbResp.ok) {
        const crumb = (await crumbResp.text()).trim();
        if (crumb) {
          return { ok: true, crumb, cookies: cookieStr, host };
        }
      }
    } catch {
      // Try next host on transient network/timeout errors.
    }
  }
  return { ok: false, lastStatus, sawAuthError };
}

/**
 * Fetch and cache Yahoo Finance v7 crumb + session cookies.
 * Tries query1 then query2, and retries once with fresh cookies on 401/403.
 */
export async function getYahooCrumb({
  forceRefresh = false,
  fetchImpl = globalThis.fetch,
  timeoutMs = 7000,
} = {}) {
  if (!forceRefresh && _crumb && _cookies !== null && Date.now() < _expiry) {
    return { crumb: _crumb, cookies: _cookies, host: _host };
  }

  let res = await fetchCrumbPass(fetchImpl, timeoutMs);
  if (!res.ok && res.sawAuthError) {
    // Re-bootstrap cookies from fc.yahoo.com once on 401/403.
    res = await fetchCrumbPass(fetchImpl, timeoutMs);
  }
  if (!res.ok) {
    throw new Error(`Yahoo crumb failed: ${res.lastStatus}`);
  }

  _crumb = res.crumb;
  _cookies = res.cookies;
  _host = res.host;
  _expiry = Date.now() + CRUMB_TTL_MS;
  return { crumb: _crumb, cookies: _cookies, host: _host };
}

/**
 * Execute a Yahoo Finance request with cached crumb/cookies, retrying once
 * with a force-refreshed crumb when Yahoo responds 401 or 403.
 */
export async function fetchYahooWithCrumb(
  buildUrl,
  { fetchImpl = globalThis.fetch, timeoutMs = 9000 } = {}
) {
  let creds = await getYahooCrumb({ forceRefresh: false, fetchImpl });
  let resp = await fetchImpl(buildUrl(creds), {
    headers: {
      "User-Agent": YAHOO_USER_AGENT,
      Cookie: creds.cookies,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (resp.status === 401 || resp.status === 403) {
    creds = await getYahooCrumb({ forceRefresh: true, fetchImpl });
    resp = await fetchImpl(buildUrl(creds), {
      headers: {
        "User-Agent": YAHOO_USER_AGENT,
        Cookie: creds.cookies,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  }
  return resp;
}
