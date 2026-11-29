import test from "node:test";
import assert from "node:assert/strict";
import liveHandler, {
  AVG_VOL_CONCURRENCY,
  MAX_AVG_VOL_BACKFILL,
  _getAvgVolCacheSize,
  _resetLiveState,
  isExtendedHours,
  setAvgVolCache,
} from "../api/live.js";
import { createToken } from "../api/auth.js";
import { createMarketQualityStore } from "../src/marketQualityStore.js";

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (data) => { res.body = data; return res; };
  res.end = () => res;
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

test("isExtendedHours returns null on weekends (Sat/Sun) across EST and EDT", () => {
  // Saturday 2026-11-28 (EST, UTC-5): 07:00 ET, 12:00 ET, 18:00 ET
  assert.equal(isExtendedHours(new Date("2026-11-28T12:00:00Z")), null);
  assert.equal(isExtendedHours(new Date("2026-11-28T17:00:00Z")), null);
  assert.equal(isExtendedHours(new Date("2026-11-28T23:00:00Z")), null);
  // Sunday 2026-11-29 (EST, UTC-5): 01:00 ET, 11:00 ET, 20:00 ET
  assert.equal(isExtendedHours(new Date("2026-11-29T06:00:00Z")), null);
  assert.equal(isExtendedHours(new Date("2026-11-29T16:00:00Z")), null);
  assert.equal(isExtendedHours(new Date("2026-11-30T01:00:00Z")), null);
  // Saturday 2026-07-11 (EDT, UTC-4): 08:00 ET, 19:00 ET
  assert.equal(isExtendedHours(new Date("2026-07-11T12:00:00Z")), null);
  assert.equal(isExtendedHours(new Date("2026-07-11T23:00:00Z")), null);
});

test("isExtendedHours classifies weekday premarket, RTH, and aftermarket accurately", () => {
  // Monday 2026-11-23 (EST, UTC-5)
  // 04:00 ET -> premarket
  assert.equal(isExtendedHours(new Date("2026-11-23T09:00:00Z")), "premarket");
  // 09:29 ET -> premarket
  assert.equal(isExtendedHours(new Date("2026-11-23T14:29:00Z")), "premarket");
  // 09:30 ET -> null (RTH)
  assert.equal(isExtendedHours(new Date("2026-11-23T14:30:00Z")), null);
  // 15:59 ET -> null (RTH)
  assert.equal(isExtendedHours(new Date("2026-11-23T20:59:00Z")), null);
  // 16:00 ET -> aftermarket
  assert.equal(isExtendedHours(new Date("2026-11-23T21:00:00Z")), "aftermarket");
  // Tuesday 02:30 ET -> aftermarket (overnight)
  assert.equal(isExtendedHours(new Date("2026-11-24T07:30:00Z")), "aftermarket");

  // Wednesday 2026-07-15 (EDT, UTC-4)
  // 07:30 ET -> premarket
  assert.equal(isExtendedHours(new Date("2026-07-15T11:30:00Z")), "premarket");
  // 11:00 ET -> null (RTH)
  assert.equal(isExtendedHours(new Date("2026-07-15T15:00:00Z")), null);
  // 17:00 ET -> aftermarket
  assert.equal(isExtendedHours(new Date("2026-07-15T21:00:00Z")), "aftermarket");
});

test("pure FMP quote request skips loginFinviz and caps avgVolume profile backfill at 10 (<=5 concurrent)", async () => {
  _resetLiveState();
  const prevFetch = globalThis.fetch;
  const urls = [];
  let activeProfiles = 0;
  let peakProfiles = 0;
  let profileCalls = 0;

  const tickers = Array.from({ length: 25 }, (_, i) => `TK${i + 1}`);

  globalThis.fetch = async (url) => {
    const u = String(url);
    urls.push(u);
    if (u.includes("finviz.com")) {
      throw new Error(`Unexpected Finviz request on pure FMP quote poll: ${u}`);
    }
    if (u.includes("/batch-quote")) {
      return {
        ok: true,
        status: 200,
        json: async () => tickers.map((sym, i) => ({
          symbol: sym,
          name: sym,
          price: 50 + i,
          changePercentage: 1.5,
          volume: 500_000,
          open: 49 + i,
          dayHigh: 51 + i,
          dayLow: 48.5 + i,
          previousClose: 49.25 + i,
        })),
      };
    }
    if (u.includes("/profile?symbol=")) {
      profileCalls++;
      activeProfiles++;
      if (activeProfiles > peakProfiles) peakProfiles = activeProfiles;
      await new Promise((r) => setTimeout(r, 5));
      activeProfiles--;
      return {
        ok: true,
        status: 200,
        json: async () => [{ averageVolume: 1_234_567 }],
      };
    }
    // Yahoo ext-hours calls if test runs during weekday ext hours
    if (u.includes("yahoo.com")) {
      return {
        ok: true,
        status: 200,
        headers: { getSetCookie: () => ["A=1"] },
        text: async () => "crumb123",
        json: async () => ({ quoteResponse: { result: [] } }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
  };

  try {
    await withEnv(
      {
        TP_PIN: "2468",
        TP_SESSION_SECRET: "live-test-secret",
        FMP_API_KEY: "test-fmp-key",
        FINVIZ_COOKIES: undefined,
        FINVIZ_EMAIL: undefined,
        FINVIZ_PASSWORD: undefined,
      },
      async () => {
        const tok = createToken("2468");
        const res = mockRes();
        await liveHandler(
          {
            method: "GET",
            headers: { authorization: `Bearer ${tok}` },
            query: { universe: tickers.join(",") },
          },
          res
        );
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.ok, true);
        assert.equal(res.body.theme_universe.length, 25);
        assert.equal(urls.some((u) => u.includes("finviz.com")), false);
        assert.equal(profileCalls, MAX_AVG_VOL_BACKFILL);
        assert.ok(peakProfiles <= AVG_VOL_CONCURRENCY, `peak concurrency ${peakProfiles} exceeded ${AVG_VOL_CONCURRENCY}`);
        assert.equal(res.body.theme_universe[0].avgVolume, 1_234_567);
      }
    );
  } finally {
    globalThis.fetch = prevFetch;
    _resetLiveState();
  }
});

test("setAvgVolCache bounds cache size by evicting oldest entries", () => {
  _resetLiveState();
  try {
    for (let i = 0; i < 15; i++) {
      setAvgVolCache(`T${i}`, i * 100, Date.now() + 60_000, 10);
    }
    assert.equal(_getAvgVolCacheSize(), 10);
  } finally {
    _resetLiveState();
  }
});

test("?news= response strips analyst._debug and analyst._debugRecom HTML leaks", async () => {
  _resetLiveState();
  const prevFetch = globalThis.fetch;

  const sampleHtml = `
    <html><body>
      <table>
        <tr><td>Target Price</td><td><b>185.00</b></td></tr>
        <tr><td>Recom</td><td><b>1.70</b></td></tr>
        <tr><td>Earnings</td><td><b>May 26 AMC</b></td></tr>
      </table>
    </body></html>
  `;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("finviz.com/quote.ashx")) {
      return { ok: true, status: 200, text: async () => sampleHtml };
    }
    return { ok: true, status: 200, json: async () => [], text: async () => "" };
  };

  try {
    await withEnv(
      {
        TP_PIN: "2468",
        TP_SESSION_SECRET: "live-test-secret",
        FMP_API_KEY: "test-fmp-key",
        FINVIZ_COOKIES: "session=abcdef12345678901234567890",
      },
      async () => {
        const tok = createToken("2468");
        const res = mockRes();
        await liveHandler(
          {
            method: "GET",
            headers: { authorization: `Bearer ${tok}` },
            query: { news: "NVDA" },
          },
          res
        );
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.ok, true);
        assert.equal(res.body.analyst.target_price, "185.00");
        assert.equal(res.body.analyst.recommendation, 1.7);
        assert.equal("_debug" in res.body.analyst, false);
        assert.equal("_debugRecom" in res.body.analyst, false);
      }
    );
  } finally {
    globalThis.fetch = prevFetch;
    _resetLiveState();
  }
});

test("marketQualityStore shares single-flight fetches across consumers, pauses when hidden, and supports refresh()", async () => {
  let t = 1_000_000;
  let hidden = false;
  let calls = 0;
  let release;
  let gate = new Promise((r) => { release = r; });

  const store = createMarketQualityStore({
    now: () => t,
    pollMs: 60_000,
    isHidden: () => hidden,
    fetcher: async () => {
      calls++;
      if (calls === 1) await gate;
      return { ok: true, total: 70 + calls, decision: "YES" };
    },
  });

  const rels = [];
  try {
    // Two consumers mount simultaneously -> only ONE single-flight fetch
    rels.push(store.acquire());
    rels.push(store.acquire());
    await Promise.resolve();
    assert.equal(store._activeCount(), 2);
    assert.equal(calls, 1);

    release();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(store.getData()?.total, 71);

    // Third consumer mounts within 60s TTL -> reuses cached data, zero new fetches
    t += 10_000;
    rels.push(store.acquire());
    await Promise.resolve();
    assert.equal(calls, 1);
    assert.equal(store.getData()?.total, 71);

    // Manual refresh() forces a fresh fetch even within TTL
    const refreshed = await store.refresh();
    assert.equal(calls, 2);
    assert.equal(refreshed.total, 72);

    // Hidden consumer mounting past TTL does not fetch while hidden
    hidden = true;
    t += 70_000;
    rels.push(store.acquire());
    await Promise.resolve();
    assert.equal(calls, 2);
  } finally {
    for (const rel of rels) rel();
  }
  assert.equal(store._activeCount(), 0);
});
