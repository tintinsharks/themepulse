import test from "node:test";
import assert from "node:assert/strict";
import { ALLOWED_ORIGINS, applyCors } from "../api/_lib/cors.js";
import {
  createLruCache,
  getYahooCrumb,
  fetchYahooWithCrumb,
  _resetYahooCrumbCache,
} from "../api/_lib/yahoo.js";
import authHandler, { createToken } from "../api/auth.js";
import briefWhyHandler, { _resetBriefWhyState } from "../api/brief-why.js";
import ohlcHandler, { _resetOhlcCache } from "../api/ohlc.js";
import earningsHandler, { _resetEarningsCache, _getEarningsCacheStats } from "../api/earnings.js";
import userdataHandler, { mergeUserState } from "../api/userdata.js";

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null, ended: false };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (data) => { res.body = data; return res; };
  res.end = () => { res.ended = true; return res; };
  return res;
}

function withEnv(overrides, fn) {
  const prev = {};
  for (const k of Object.keys(overrides)) {
    prev[k] = process.env[k];
    if (overrides[k] === undefined) delete process.env[k];
    else process.env[k] = overrides[k];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of Object.keys(overrides)) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    });
}

// ── 1. applyCors ──────────────────────────────────────────────────────────────
test("applyCors allows trusted origins + VERCEL_URL and blocks unknown origins (no wildcard)", async () => {
  assert.ok(ALLOWED_ORIGINS.has("https://themepulse.vercel.app"));
  assert.ok(ALLOWED_ORIGINS.has("http://localhost:5173"));
  assert.ok(ALLOWED_ORIGINS.has("http://localhost:4173"));

  await withEnv({ VERCEL_URL: "themepulse-preview-abc.vercel.app" }, () => {
    // Allowed production origin
    const rProd = mockRes();
    const okProd = applyCors({ headers: { origin: "https://themepulse.vercel.app" } }, rProd);
    assert.equal(okProd, true);
    assert.equal(rProd.headers["Access-Control-Allow-Origin"], "https://themepulse.vercel.app");
    assert.equal(rProd.headers["Vary"], "Origin");
    assert.equal(rProd.headers["Access-Control-Allow-Methods"], "GET, OPTIONS");

    // Allowed Vercel preview deployment origin via VERCEL_URL
    const rPreview = mockRes();
    const okPreview = applyCors(
      { headers: { origin: "https://themepulse-preview-abc.vercel.app" } },
      rPreview,
      { methods: "GET, POST, OPTIONS" }
    );
    assert.equal(okPreview, true);
    assert.equal(rPreview.headers["Access-Control-Allow-Origin"], "https://themepulse-preview-abc.vercel.app");
    assert.equal(rPreview.headers["Access-Control-Allow-Methods"], "GET, POST, OPTIONS");

    // Untrusted origin must NOT receive Access-Control-Allow-Origin or wildcard *
    const rEvil = mockRes();
    const okEvil = applyCors({ headers: { origin: "https://evil.example.com" } }, rEvil);
    assert.equal(okEvil, false);
    assert.equal(rEvil.headers["Access-Control-Allow-Origin"], undefined);
    assert.equal(rEvil.headers["Vary"], "Origin");
  });
});

// ── 2. createLruCache ─────────────────────────────────────────────────────────
test("createLruCache enforces maxEntries with true LRU eviction and TTL expiry", () => {
  const cache = createLruCache(3);
  let now = 1_000_000;

  cache.set("A", 1, 5000, now);
  cache.set("B", 2, 5000, now);
  cache.set("C", 3, 5000, now);
  assert.equal(cache.size, 3);

  // Touch A so B becomes least recently used
  assert.equal(cache.get("A", now), 1);

  // Inserting D evicts B (not A!)
  cache.set("D", 4, 5000, now);
  assert.equal(cache.size, 3);
  assert.equal(cache.get("B", now), undefined);
  assert.equal(cache.get("A", now), 1);
  assert.equal(cache.get("C", now), 3);
  assert.equal(cache.get("D", now), 4);

  // TTL expiration
  now += 5001;
  assert.equal(cache.has("A", now), false);
  assert.equal(cache.get("C", now), undefined);
  assert.equal(cache.size, 1); // only D hasn't been checked yet
  assert.equal(cache.get("D", now), undefined);
  assert.equal(cache.size, 0);
});

// ── 3. getYahooCrumb + fetchYahooWithCrumb ────────────────────────────────────
test("getYahooCrumb falls back from query1 to query2 and retries on 401/403", async () => {
  _resetYahooCrumbCache();
  const seen = [];
  let quoteCalls = 0;

  const mockFetch = async (url) => {
    const u = String(url);
    seen.push(u);
    if (u === "https://fc.yahoo.com") {
      return { ok: true, status: 200, headers: { getSetCookie: () => ["A1=cookie_val; Path=/"] } };
    }
    if (u.includes("query1.finance.yahoo.com/v1/test/getcrumb")) {
      return { ok: false, status: 500, text: async () => "" };
    }
    if (u.includes("query2.finance.yahoo.com/v1/test/getcrumb")) {
      return { ok: true, status: 200, text: async () => (quoteCalls === 0 ? "crumb_v1" : "crumb_v2") };
    }
    if (u.includes("/v7/finance/quote")) {
      quoteCalls += 1;
      if (quoteCalls === 1) {
        return { ok: false, status: 401, json: async () => ({}) };
      }
      assert.match(u, /crumb=crumb_v2/);
      return { ok: true, status: 200, json: async () => ({ quoteResponse: { result: [{ symbol: "SPY" }] } }) };
    }
    throw new Error(`Unexpected URL ${u}`);
  };

  try {
    const creds = await getYahooCrumb({ fetchImpl: mockFetch });
    assert.equal(creds.crumb, "crumb_v1");
    assert.equal(creds.host, "query2.finance.yahoo.com");
    assert.equal(creds.cookies, "A1=cookie_val");

    // Cached second call makes zero extra fetches
    const callsBefore = seen.length;
    const cached = await getYahooCrumb({ fetchImpl: mockFetch });
    assert.equal(cached.crumb, "crumb_v1");
    assert.equal(seen.length, callsBefore);

    // 401 on quote automatically force-refreshes crumb and retries once
    const resp = await fetchYahooWithCrumb(
      ({ crumb, host }) => `https://${host}/v7/finance/quote?symbols=SPY&crumb=${crumb}`,
      { fetchImpl: mockFetch }
    );
    assert.equal(resp.ok, true);
    assert.equal(quoteCalls, 2);
  } finally {
    _resetYahooCrumbCache();
  }
});

// ── 4. Atomic /api/brief-why pre-reservation, concurrent 429 block & 5xx rollback ──
test("/api/brief-why atomically pre-reserves via Redis INCR, blocks concurrent overflow with 429, and rolls back via DECR on 5xx/network errors", async () => {
  _resetBriefWhyState();
  const origFetch = globalThis.fetch;

  const SAMPLE_CLUSTERS = [
    {
      theme: "Cybersecurity",
      count: 6,
      aPlusACount: 3,
      avgChg: 3.5,
      avgZvr: 1.8,
      topTickers: [{ ticker: "CRWD", grade: "A+", aPlusScore: 88, chg: 4.2, zvr: 2.1 }],
    },
  ];

  // Mock Upstash Redis with atomic INCR / DECR / GET / SET / EXPIRE
  const redisStore = new Map();
  const redisLog = [];
  let geminiCalls = 0;
  let geminiMode = "ok"; // "ok" | "503" | "network"
  let releaseGemini;
  let geminiGate = Promise.resolve();

  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u === "https://redis.briefwhy.test") {
      const [cmd, key, arg] = JSON.parse(opts.body);
      redisLog.push([cmd, key]);
      if (cmd === "GET") {
        return { ok: true, json: async () => ({ result: redisStore.get(key) ?? null }) };
      }
      if (cmd === "SET") {
        redisStore.set(key, String(arg));
        return { ok: true, json: async () => ({ result: "OK" }) };
      }
      if (cmd === "EXPIRE") {
        return { ok: true, json: async () => ({ result: 1 }) };
      }
      if (cmd === "INCR") {
        const next = (Number(redisStore.get(key)) || 0) + 1;
        redisStore.set(key, String(next));
        return { ok: true, json: async () => ({ result: next }) };
      }
      if (cmd === "DECR") {
        const next = (Number(redisStore.get(key)) || 0) - 1;
        redisStore.set(key, String(next));
        return { ok: true, json: async () => ({ result: next }) };
      }
      throw new Error(`Unexpected redis cmd ${cmd}`);
    }
    if (u.includes("generativelanguage.googleapis.com")) {
      geminiCalls += 1;
      await geminiGate;
      if (geminiMode === "503") {
        return { ok: false, status: 503, text: async () => JSON.stringify({ error: { message: "Backend unavailable" } }) };
      }
      if (geminiMode === "network") {
        throw new Error("ECONNRESET");
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      macroTakeaway: "Cyber leaders led accumulation.",
                      themes: [{ theme: "Cybersecurity", why: "Strong ARR demand." }],
                      standouts: [{ ticker: "CRWD", kind: "leader", note: "A+ breakout." }],
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    }
    throw new Error(`Unexpected URL ${u}`);
  };

  try {
    await withEnv(
      {
        TP_PIN: "2468",
        TP_SESSION_SECRET: "brief-atomic-secret",
        GEMINI_API_KEY: "test-gemini-key",
        UPSTASH_REDIS_REST_URL: "https://redis.briefwhy.test",
        UPSTASH_REDIS_REST_TOKEN: "test-redis-token",
      },
      async () => {
        const tok = createToken("2468");
        const headers = {
          authorization: `Bearer ${tok}`,
          origin: "https://themepulse.vercel.app",
        };

        // 1. OPTIONS preflight returns CORS headers cleanly
        const rOpt = mockRes();
        await briefWhyHandler({ method: "OPTIONS", headers }, rOpt);
        assert.equal(rOpt.statusCode, 200);
        assert.equal(rOpt.headers["Access-Control-Allow-Origin"], "https://themepulse.vercel.app");

        // 2. Transient 503 rolls back reservation via DECR (usage returns to 0/3)
        geminiMode = "503";
        const r503 = mockRes();
        await briefWhyHandler(
          { method: "POST", headers, body: { date: "2026-11-29", session: "intraday", clusters: SAMPLE_CLUSTERS } },
          r503
        );
        assert.equal(r503.statusCode, 502);
        assert.equal(r503.body.error, "gemini_upstream_error");
        assert.ok(redisLog.some(([cmd]) => cmd === "INCR"), "must pre-reserve via INCR");
        assert.ok(redisLog.some(([cmd]) => cmd === "DECR"), "must roll back via DECR on 5xx");

        // 3. Network failure also rolls back via DECR (usage remains 0/3)
        geminiMode = "network";
        const rNet = mockRes();
        await briefWhyHandler(
          { method: "POST", headers, body: { date: "2026-11-29", session: "intraday", clusters: SAMPLE_CLUSTERS } },
          rNet
        );
        assert.equal(rNet.statusCode, 502);
        assert.equal(rNet.body.error, "network_error");

        const rUsageAfterRollbacks = mockRes();
        await briefWhyHandler({ method: "GET", headers }, rUsageAfterRollbacks);
        assert.equal(rUsageAfterRollbacks.body.usage.used, 0);
        assert.equal(rUsageAfterRollbacks.body.usage.remaining, 3);

        // 4. Concurrent storm: 5 simultaneous force POSTs while Gemini is in-flight
        //    Only 3 may reach Gemini; 2 must immediately reject with 429 daily_limit_reached!
        geminiMode = "ok";
        geminiCalls = 0;
        geminiGate = new Promise((resolve) => { releaseGemini = resolve; });

        const responses = Array.from({ length: 5 }, () => mockRes());
        const promises = responses.map((res, idx) =>
          briefWhyHandler(
            {
              method: "POST",
              headers,
              body: { date: `2026-11-2${idx}`, session: "intraday", force: true, clusters: SAMPLE_CLUSTERS },
            },
            res
          )
        );
        // Yield so all 5 hit INCR before releasing Gemini
        await new Promise((r) => setTimeout(r, 15));
        releaseGemini();
        await Promise.all(promises);

        const okCount = responses.filter((r) => r.statusCode === 200).length;
        const blockedCount = responses.filter(
          (r) => r.statusCode === 429 && r.body?.error === "daily_limit_reached"
        ).length;
        assert.equal(okCount, 3, "exactly DAILY_LIMIT=3 concurrent requests should succeed");
        assert.equal(blockedCount, 2, "excess concurrent requests must be rejected with 429 daily_limit_reached");
        assert.equal(geminiCalls, 3, "Gemini must never be invoked for over-limit concurrent clicks");

        // Final Redis count is clamped cleanly at 3 (over-limit INCRs were rolled back)
        const rFinal = mockRes();
        await briefWhyHandler({ method: "GET", headers }, rFinal);
        assert.equal(rFinal.body.usage.used, 3);
        assert.equal(rFinal.body.usage.remaining, 0);
      }
    );
  } finally {
    globalThis.fetch = origFetch;
    _resetBriefWhyState();
  }
});

// ── 5. /api/auth?health=1 ─────────────────────────────────────────────────────
test("GET /api/auth?health=1 returns config booleans + nodeVersion without leaking secrets", async () => {
  await withEnv(
    {
      TP_PIN: "9999",
      TP_SESSION_SECRET: "super-secret-value-do-not-leak",
      UPSTASH_REDIS_REST_URL: "https://redis.secret.example",
      UPSTASH_REDIS_REST_TOKEN: "redis-secret-token",
      FMP_API_KEY: "fmp-secret-key",
      GEMINI_API_KEY: undefined,
    },
    async () => {
      const res = mockRes();
      await authHandler(
        {
          method: "GET",
          query: { health: "1" },
          headers: { origin: "http://localhost:5173" },
        },
        res
      );
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers["Access-Control-Allow-Origin"], "http://localhost:5173");
      assert.equal(res.headers["Cache-Control"], "private, no-store");
      assert.deepEqual(res.body, {
        ok: true,
        configured: true,
        redisConfigured: true,
        fmpConfigured: true,
        geminiConfigured: false,
        nodeVersion: process.version,
      });
      const serialized = JSON.stringify(res.body);
      assert.equal(serialized.includes("super-secret"), false);
      assert.equal(serialized.includes("fmp-secret"), false);
      assert.equal(serialized.includes("redis-secret"), false);
    }
  );
});

// ── 6. api/ohlc.js private Cache-Control + failed reasons + CORS ─────────────
test("GET /api/ohlc returns private, max-age=30, reports failed ticker reasons, and enforces CORS", async () => {
  _resetOhlcCache();
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("symbol=BROKEN")) {
      return { ok: false, status: 503, json: async () => ({}) };
    }
    if (u.includes("historical-chart/")) {
      return {
        ok: true,
        status: 200,
        json: async () => [
          { date: "2026-11-29 10:00:00", open: 100, high: 102, low: 99, close: 101.5, volume: 40000 },
        ],
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => [
        { date: "2026-11-28", open: 100, high: 103, low: 99, close: 102, volume: 1000000 },
      ],
    };
  };

  try {
    await withEnv(
      { TP_PIN: "2468", TP_SESSION_SECRET: "ohlc-hardening-secret", FMP_API_KEY: "test-fmp" },
      async () => {
        const tok = createToken("2468");

        // Batch mode: private Cache-Control, failed ticker reasons, untrusted origin omitted
        const rBatch = mockRes();
        await ohlcHandler(
          {
            method: "GET",
            query: { tickers: "NVDA,BROKEN", interval: "30m" },
            headers: { authorization: `Bearer ${tok}`, origin: "https://untrusted.test" },
          },
          rBatch
        );
        assert.equal(rBatch.statusCode, 200);
        assert.equal(rBatch.headers["Cache-Control"], "private, max-age=30");
        assert.equal(rBatch.headers["Access-Control-Allow-Origin"], undefined);
        assert.equal(rBatch.body.items.NVDA.length, 1);
        assert.equal(rBatch.body.items.BROKEN, undefined);
        assert.match(rBatch.body.failed.BROKEN, /503/);

        // Single-ticker mode: private, max-age=30 + allowed origin
        const rSingle = mockRes();
        await ohlcHandler(
          {
            method: "GET",
            query: { ticker: "AAPL", interval: "1d" },
            headers: { authorization: `Bearer ${tok}`, origin: "https://themepulse.vercel.app" },
          },
          rSingle
        );
        assert.equal(rSingle.statusCode, 200);
        assert.equal(rSingle.headers["Cache-Control"], "private, max-age=30");
        assert.equal(rSingle.headers["Access-Control-Allow-Origin"], "https://themepulse.vercel.app");
      }
    );
  } finally {
    globalThis.fetch = origFetch;
    _resetOhlcCache();
  }
});

// ── 7. api/earnings.js bounded caches + partial failure warnings ──────────────
test("GET /api/earnings uses bounded LRU caches and attaches warnings on partial upstream failure", async () => {
  _resetEarningsCache();
  const origFetch = globalThis.fetch;

  const stats = _getEarningsCacheStats();
  assert.equal(stats.tickerMax, 500);
  assert.equal(stats.weekMax, 30);

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/news/stock")) {
      return { ok: false, status: 503, json: async () => null };
    }
    if (u.includes("/income-statement")) {
      throw new Error("socket hang up");
    }
    if (u.includes("/earnings?")) {
      return {
        ok: true,
        status: 200,
        json: async () => [{ date: "2026-10-20", epsActual: 1.5, epsEstimated: 1.3, revenueActual: 1000, revenueEstimated: 950 }],
      };
    }
    return { ok: true, status: 200, json: async () => [] };
  };

  try {
    await withEnv(
      { TP_PIN: "2468", TP_SESSION_SECRET: "earnings-secret", FMP_API_KEY: "test-fmp" },
      async () => {
        const tok = createToken("2468");
        const res = mockRes();
        await earningsHandler(
          {
            method: "GET",
            query: { ticker: "NVDA" },
            headers: { authorization: `Bearer ${tok}`, origin: "https://themepulse.vercel.app" },
          },
          res
        );
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers["Access-Control-Allow-Origin"], "https://themepulse.vercel.app");
        assert.equal(res.body.ticker, "NVDA");
        assert.equal(res.body.history.length, 1);
        assert.ok(Array.isArray(res.body.warnings));
        assert.equal(res.body.warnings.length, 2);
        assert.ok(res.body.warnings.some((w) => w.includes("news:") && w.includes("503")));
        assert.ok(res.body.warnings.some((w) => w.includes("income:") && w.includes("socket hang up")));
      }
    );
  } finally {
    globalThis.fetch = origFetch;
    _resetEarningsCache();
  }
});

// ── 8. api/userdata.js versioned optimistic concurrency & merge-retry ─────────
test("api/userdata increments monotonic _rev, retries CAS conflict, and merges concurrent saves without clobbering", async () => {
  const origFetch = globalThis.fetch;

  // Verify pure mergeUserState unions lists, alerts, and trades while honoring delete tombstones
  const merged = mergeUserState(
    {
      _rev: 4,
      watchlist: ["NVDA", "CRWD"],
      customAlerts: [{ id: "NVDA:above:140", ticker: "NVDA", type: "above", price: 140, createdAt: "2026-11-28T10:00:00.000Z" }],
      equityTrades: [{ assetType: "stock", symbol: "NVDA", underlying: "NVDA", opened: "2026-11-01", closed: "2026-11-10", shares: 100, realized: 500, importedAt: "2026-11-28T10:00:00.000Z" }],
      listOps: { "watchlist:CRWD": { op: "add", at: "2026-11-28T10:00:00.000Z" } },
    },
    {
      watchlist: ["NVDA", "PLTR"],
      customAlerts: [{ id: "PLTR:below:90", ticker: "PLTR", type: "below", price: 90, createdAt: "2026-11-28T10:05:00.000Z" }],
      equityTrades: [{ assetType: "stock", symbol: "PLTR", underlying: "PLTR", opened: "2026-11-02", closed: "2026-11-12", shares: 50, realized: 300, importedAt: "2026-11-28T10:05:00.000Z" }],
      listOps: { "watchlist:PLTR": { op: "add", at: "2026-11-28T10:05:00.000Z" } },
    },
    "2026-11-28T10:06:00.000Z"
  );
  assert.equal(merged._rev, 5);
  assert.deepEqual(merged.watchlist, ["NVDA", "CRWD", "PLTR"]);
  assert.equal(merged.customAlerts.length, 2);
  assert.equal(merged.equityTrades.length, 2);

  // Full handler test simulating a real CAS conflict on attempt 1 (Tab A commits while Tab B is mid-flight)
  const store = new Map();
  store.set(
    "tp_user_state",
    JSON.stringify({
      _rev: 1,
      watchlist: ["NVDA"],
      portfolio: [],
      focus: [],
      ondeck: [],
      listOps: {},
      customAlerts: [],
      wheelTrades: [],
      equityTrades: [],
    })
  );

  let evalAttempts = 0;
  let injectedConflict = false;
  let alwaysConflict = false;

  globalThis.fetch = async (_url, opts) => {
    const args = JSON.parse(opts.body);
    const cmd = args[0];
    if (cmd === "GET") {
      return { ok: true, json: async () => ({ result: store.get(args[1]) ?? null }) };
    }
    if (cmd === "EVAL") {
      evalAttempts += 1;
      const key = args[3];
      const expectedRev = Number(args[4]);
      const serialized = args[5];

      // Simulate Tab A winning the race right before Tab B's first EVAL
      if (!injectedConflict) {
        injectedConflict = true;
        store.set(
          key,
          JSON.stringify({
            _rev: 2,
            watchlist: ["NVDA", "CRWD"],
            portfolio: [],
            focus: [],
            ondeck: [],
            listOps: { "watchlist:CRWD": { op: "add", at: "2026-11-29T10:00:00.000Z" } },
            customAlerts: [
              { id: "CRWD:above:400", ticker: "CRWD", type: "above", price: 400, createdAt: "2026-11-29T10:00:00.000Z" },
            ],
            wheelTrades: [],
            equityTrades: [],
          })
        );
      }

      if (alwaysConflict) {
        return { ok: true, json: async () => ({ result: 0 }) };
      }

      const cur = store.get(key) ? JSON.parse(store.get(key)) : null;
      const curRev = cur && Number.isFinite(Number(cur._rev)) ? Number(cur._rev) : 0;
      if (curRev !== expectedRev) {
        return { ok: true, json: async () => ({ result: 0 }) };
      }
      store.set(key, serialized);
      return { ok: true, json: async () => ({ result: 1 }) };
    }
    throw new Error(`Unexpected cmd ${cmd}`);
  };

  try {
    await withEnv(
      {
        TP_PIN: "2468",
        TP_SESSION_SECRET: "userdata-cas-secret",
        UPSTASH_REDIS_REST_URL: "https://redis.userdata.test",
        UPSTASH_REDIS_REST_TOKEN: "test-token",
      },
      async () => {
        const tok = createToken("2468");
        const headers = {
          authorization: `Bearer ${tok}`,
          origin: "https://themepulse.vercel.app",
        };

        // Tab B posts its update (adding PLTR + alert) while Tab A raced ahead to _rev: 2
        const res = mockRes();
        await userdataHandler(
          {
            method: "POST",
            headers,
            query: {},
            body: {
              watchlist: ["NVDA", "PLTR"],
              customAlerts: [
                { id: "PLTR:below:85", ticker: "PLTR", type: "below", price: 85, createdAt: "2026-11-29T10:01:00.000Z" },
              ],
              listOps: { "watchlist:PLTR": { op: "add", at: "2026-11-29T10:01:00.000Z" } },
            },
          },
          res
        );

        assert.equal(res.statusCode, 200);
        assert.equal(evalAttempts, 2, "first CAS should conflict, retry #1 should merge and commit");
        assert.equal(res.body._rev, 3, "monotonic _rev should advance from 2 -> 3");
        assert.deepEqual(res.body.watchlist, ["NVDA", "CRWD", "PLTR"], "both Tab A and Tab B tickers preserved");
        assert.deepEqual(
          res.body.customAlerts.map((a) => a.id).sort(),
          ["CRWD:above:400", "PLTR:below:85"],
          "both Tab A and Tab B alerts preserved"
        );
        assert.equal(res.headers["Access-Control-Allow-Origin"], "https://themepulse.vercel.app");

        // Exhausting all 3 retries (4 attempts total) returns HTTP 409 conflict
        alwaysConflict = true;
        evalAttempts = 0;
        const rConflict = mockRes();
        await userdataHandler(
          { method: "POST", headers, query: {}, body: { watchlist: ["META"] } },
          rConflict
        );
        assert.equal(rConflict.statusCode, 409);
        assert.equal(rConflict.body.error, "conflict");
        assert.equal(evalAttempts, 4, "1 initial attempt + 3 retries = 4 CAS attempts");
      }
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});
