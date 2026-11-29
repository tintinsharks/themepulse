import test from "node:test";
import assert from "node:assert/strict";
import {
  createLruCache,
  createOhlcStore,
  computeVcpSeries,
  DEFAULT_OHLC_TTL_MS,
  INTRADAY_OHLC_TTL_MS,
} from "../src/ohlcStore.js";
import { createNewsStore } from "../src/newsStore.js";

function makeJsonResp(body, ok = true) {
  return {
    ok,
    status: ok ? 200 : 500,
    async json() {
      return body;
    },
  };
}

// Reference O(N * HIST_LB * (ADR_LB + TIGHT_LB)) VCP implementation from
// DailyChartSVG prior to the O(N) sliding-window refactor.
function referenceVcpSeries(ohlc) {
  const vcpScores = new Array(ohlc.length).fill(null);
  const TIGHT_LB = 5, ADR_LB = 20, HIST_LB = 50;
  for (let i = 0; i < ohlc.length; i++) {
    if (i < Math.max(TIGHT_LB, ADR_LB) - 1) continue;
    let adrSum = 0, adrCount = 0;
    for (let j = i - ADR_LB + 1; j <= i; j++) {
      if (j < 0) continue;
      const mid = (ohlc[j].high + ohlc[j].low) / 2;
      if (mid > 0) { adrSum += ((ohlc[j].high - ohlc[j].low) / mid) * 100; adrCount++; }
    }
    if (adrCount === 0) continue;
    const adr = adrSum / adrCount;
    if (adr <= 0) continue;
    let hiC = -Infinity, loC = Infinity, hiH = -Infinity, loL = Infinity;
    for (let j = i - TIGHT_LB + 1; j <= i; j++) {
      if (j < 0) continue;
      hiC = Math.max(hiC, ohlc[j].close); loC = Math.min(loC, ohlc[j].close);
      hiH = Math.max(hiH, ohlc[j].high); loL = Math.min(loL, ohlc[j].low);
    }
    const midC = (hiC + loC) / 2, midHL = (hiH + loL) / 2;
    if (midC <= 0 || midHL <= 0) continue;
    const closeSpread = ((hiC - loC) / midC) * 100 / adr;
    const swingSpread = ((hiH - loL) / midHL) * 100 / adr;
    const rawScore = (closeSpread + swingSpread) / 2;
    let histMin = rawScore, histMax = rawScore;
    for (let h = i - HIST_LB + 1; h <= i; h++) {
      if (h < Math.max(TIGHT_LB, ADR_LB) - 1 || h < 0) continue;
      let hAdrSum = 0, hAdrN = 0;
      for (let j2 = h - ADR_LB + 1; j2 <= h; j2++) {
        if (j2 < 0) continue;
        const mid = (ohlc[j2].high + ohlc[j2].low) / 2;
        if (mid > 0) { hAdrSum += ((ohlc[j2].high - ohlc[j2].low) / mid) * 100; hAdrN++; }
      }
      if (hAdrN === 0) continue;
      const hAdr = hAdrSum / hAdrN;
      if (hAdr <= 0) continue;
      let hHiC = -Infinity, hLoC = Infinity, hHiH = -Infinity, hLoL = Infinity;
      for (let j2 = h - TIGHT_LB + 1; j2 <= h; j2++) {
        if (j2 < 0) continue;
        hHiC = Math.max(hHiC, ohlc[j2].close); hLoC = Math.min(hLoC, ohlc[j2].close);
        hHiH = Math.max(hHiH, ohlc[j2].high); hLoL = Math.min(hLoL, ohlc[j2].low);
      }
      const hMidC = (hHiC + hLoC) / 2, hMidHL = (hHiH + hLoL) / 2;
      if (hMidC <= 0 || hMidHL <= 0) continue;
      const hRaw = (((hHiC - hLoC) / hMidC) * 100 / hAdr + ((hHiH - hLoL) / hMidHL) * 100 / hAdr) / 2;
      histMin = Math.min(histMin, hRaw);
      histMax = Math.max(histMax, hRaw);
    }
    const range = histMax - histMin;
    vcpScores[i] = range > 0 ? Math.max(0, Math.min(100, ((rawScore - histMin) / range) * 100)) : 50;
  }
  return vcpScores;
}

function makeSyntheticBars(n) {
  const bars = [];
  let price = 100;
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  for (let i = 0; i < n; i++) {
    // Alternate wide volatile regimes and tight VCP contractions
    const tight = i % 60 >= 40 && i % 60 <= 52;
    const volScale = tight ? 0.006 : 0.035;
    const drift = (rand() - 0.48) * volScale;
    const open = price;
    const close = Math.max(1, open * (1 + drift));
    const spread = Math.abs(open - close) + open * volScale * (0.3 + rand());
    const high = Math.max(open, close) + spread * 0.5;
    const low = Math.max(0.5, Math.min(open, close) - spread * 0.5);
    bars.push({
      date: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
      open: +open.toFixed(2),
      high: +high.toFixed(2),
      low: +low.toFixed(2),
      close: +close.toFixed(2),
      volume: Math.round(500_000 + rand() * 2_000_000),
    });
    price = close;
  }
  return bars;
}

test("createLruCache enforces LRU ordering, maxEntries eviction, and TTL expiration", () => {
  let t = 1_000_000;
  const lru = createLruCache(3, { now: () => t });

  lru.set("A", 1, 10_000);
  lru.set("B", 2, 10_000);
  lru.set("C", 3, 10_000);
  assert.equal(lru.size, 3);

  // Accessing "A" promotes it to most-recently-used -> "B" is now oldest
  assert.equal(lru.get("A"), 1);
  lru.set("D", 4, 10_000);
  assert.equal(lru.size, 3);
  assert.equal(lru.get("B"), undefined);
  assert.equal(lru.get("A"), 1);
  assert.equal(lru.get("C"), 3);
  assert.equal(lru.get("D"), 4);

  // Updating an existing key refreshes its position and TTL
  t += 6_000;
  lru.set("C", 30, 10_000);
  t += 5_000; // A & D are now 11s old (expired); C is 5s old (fresh)
  assert.equal(lru.get("A"), undefined);
  assert.equal(lru.get("D"), undefined);
  assert.equal(lru.get("C"), 30);
  assert.equal(lru.has("C"), true);

  // Per-lookup TTL override expires even fresher entries
  assert.equal(lru.get("C", 4_000), undefined);
  assert.equal(lru.size, 0);
});

test("ohlcStore enforces interval-specific TTLs (5m daily/weekly vs 45s intraday) and LRU bound", () => {
  let t = 2_000_000;
  const store = createOhlcStore({
    maxEntries: 2,
    now: () => t,
    fetcher: async () => { throw new Error("unexpected network call"); },
  });

  const dailyBars = [{ date: "2026-11-28", open: 10, high: 11, low: 9.5, close: 10.5, volume: 100 }];
  const intraBars = [{ time: 1700000000, open: 10, high: 10.4, low: 9.9, close: 10.2, volume: 50 }];

  store.setCached("nvda", "1d", dailyBars);
  store.setCached("nvda", "30m", intraBars);
  assert.equal(store.size, 2);
  assert.deepEqual(store.getCached("NVDA", "1d"), dailyBars);
  assert.deepEqual(store.getCached("NVDA", "30m"), intraBars);

  // Advance past 45s intraday TTL but still under 5m daily TTL
  t += INTRADAY_OHLC_TTL_MS + 1;
  assert.equal(store.getCached("NVDA", "30m"), null);
  assert.deepEqual(store.getCached("NVDA", "1d"), dailyBars);

  // Advance past 5m daily TTL
  t += DEFAULT_OHLC_TTL_MS;
  assert.equal(store.getCached("NVDA", "1d"), null);

  // LRU bound of 2 evicts least-recently-used ticker
  store.setCached("AAPL", "1d", dailyBars);
  store.setCached("MSFT", "1d", dailyBars);
  store.getCached("AAPL", "1d"); // promote AAPL
  store.setCached("META", "1d", dailyBars);
  assert.equal(store.size, 2);
  assert.equal(store.getCached("MSFT", "1d"), null);
  assert.deepEqual(store.getCached("AAPL", "1d"), dailyBars);
  assert.deepEqual(store.getCached("META", "1d"), dailyBars);
});

test("ohlcStore.fetchSingle deduplicates concurrent in-flight requests and isolates single-caller aborts", async () => {
  let calls = 0;
  let release;
  const gate = new Promise((res) => { release = res; });

  const store = createOhlcStore({
    fetcher: async (url) => {
      calls++;
      assert.match(url, /\/api\/ohlc\?ticker=NVDA&interval=1d/);
      await gate;
      return makeJsonResp({
        ok: true,
        ohlc: [
          { date: "2026-11-27", open: 100, high: 105, low: 99, close: 104, volume: 1000 },
          { date: "2026-11-28", open: 104, high: 108, low: 103, close: null, volume: 500 },
        ],
      });
    },
  });

  const ac1 = new AbortController();
  const p1 = store.fetchSingle("NVDA", "1d", { signal: ac1.signal });
  const p2 = store.fetchSingle("nvda", "1d"); // pinned waiter

  // Aborting caller 1 rejects p1 without killing caller 2's shared request
  ac1.abort();
  await assert.rejects(p1, { name: "AbortError" });

  release();
  const bars = await p2;
  assert.equal(calls, 1);
  assert.equal(bars.length, 1); // null-close bar filtered out
  assert.equal(bars[0].close, 104);
  assert.equal(store.inflightSize, 0);

  // Subsequent call hits cache with 0 network calls
  const cached = await store.fetchSingle("NVDA", "1d");
  assert.equal(calls, 1);
  assert.deepEqual(cached, bars);
});

test("ohlcStore.fetchBatch short-circuits cache hits and fetches chunks with bounded parallelism", async () => {
  const requestedChunks = [];
  const streamedChunks = [];
  let active = 0;
  let maxActive = 0;

  const store = createOhlcStore({
    fetcher: async (url) => {
      active++;
      maxActive = Math.max(maxActive, active);
      const u = new URL(url, "http://localhost");
      const tks = u.searchParams.get("tickers").split(",");
      requestedChunks.push(tks);
      // Small delay so concurrent workers overlap measurably
      await new Promise((r) => setTimeout(r, 15));
      active--;
      const items = {};
      for (const tk of tks) {
        items[tk] = [{ date: "2026-11-28", open: 10, high: 12, low: 9, close: 11, volume: 1000 }];
      }
      return makeJsonResp({ ok: true, items });
    },
  });

  // Pre-seed T0 and T1 in cache
  const seeded = [{ date: "2026-11-28", open: 50, high: 55, low: 49, close: 54, volume: 2000 }];
  store.setCached("T0", "1d", seeded);
  store.setCached("T1", "1d", seeded);

  const tickers = ["T0", "T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9", "T2"];
  const res = await store.fetchBatch(tickers, "1d", {
    chunkSize: 2,
    concurrency: 2,
    onChunk: (patch) => streamedChunks.push(Object.keys(patch)),
  });

  // Cache hits T0 & T1 skipped; 8 missing tickers split into 4 chunks of 2
  assert.deepEqual(requestedChunks, [
    ["T2", "T3"],
    ["T4", "T5"],
    ["T6", "T7"],
    ["T8", "T9"],
  ]);
  assert.equal(maxActive, 2);
  assert.equal(streamedChunks.length, 4);
  assert.equal(Object.keys(res).length, 10);
  assert.deepEqual(res.T0, seeded);
  assert.equal(res.T9[0].close, 11);

  // Second call for the exact same batch makes 0 additional network calls
  const countBefore = requestedChunks.length;
  const res2 = await store.fetchBatch(tickers, "1d", { chunkSize: 2, concurrency: 2 });
  assert.equal(requestedChunks.length, countBefore);
  assert.equal(res2.T5[0].close, 11);
});

test("newsStore deduplicates concurrent fetches, enforces LRU eviction and TTL, and bounds batch concurrency", async () => {
  let t = 5_000_000;
  let calls = 0;
  let active = 0;
  let maxActive = 0;
  let releaseFirst;
  const firstGate = new Promise((r) => { releaseFirst = r; });

  const store = createNewsStore({
    maxEntries: 3,
    ttlMs: 5 * 60 * 1000,
    now: () => t,
    fetcher: async (url) => {
      calls++;
      active++;
      maxActive = Math.max(maxActive, active);
      const u = new URL(url, "http://localhost");
      const tk = u.searchParams.get("news");
      if (tk === "NVDA" && calls === 1) await firstGate;
      else await new Promise((r) => setTimeout(r, 10));
      active--;
      return makeJsonResp({ news: [{ title: `${tk} beats EPS`, source: "Wire", date: "Today" }] });
    },
  });

  // Concurrent single-flight deduplication
  const p1 = store.fetchTickerNews("NVDA");
  const p2 = store.fetchTickerNews("nvda");
  releaseFirst();
  const [n1, n2] = await Promise.all([p1, p2]);
  assert.equal(calls, 1);
  assert.deepEqual(n1, n2);
  assert.equal(store.getCachedNews("NVDA").news[0].title, "NVDA beats EPS");

  // Batch fetch skips cached NVDA and respects concurrency = 2
  maxActive = 0;
  const batch = await store.fetchBatchNews(["NVDA", "PLTR", "AVGO", "META", "AMD"], { concurrency: 2 });
  assert.equal(calls, 5); // 1 + 4 missing
  assert.equal(maxActive, 2);
  assert.equal(batch.NVDA.news[0].title, "NVDA beats EPS");
  assert.equal(batch.AMD.news[0].title, "AMD beats EPS");

  // Bounded at maxEntries = 3 (most recently written/accessed retained)
  assert.equal(store.size, 3);

  // TTL expiry clears stale entries
  t += 5 * 60 * 1000 + 1;
  assert.equal(store.getCachedNews("AMD"), null);
});

test("computeVcpSeries matches reference O(N*50*25) output and runs fast on 500 bars", () => {
  const bars = makeSyntheticBars(500);
  // Inject edge-case flat bar & zero-mid bar
  bars[120] = { date: "2026-05-01", open: 100, high: 100, low: 100, close: 100, volume: 0 };
  bars[250] = { date: "2026-09-01", open: 0, high: 0, low: 0, close: 0, volume: 0 };

  const expected = referenceVcpSeries(bars);

  const t0 = performance.now();
  const actual = computeVcpSeries(bars);
  const elapsedMs = performance.now() - t0;

  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    if (expected[i] == null) {
      assert.equal(actual[i], null, `index ${i} expected null`);
    } else {
      assert.ok(
        actual[i] != null && Math.abs(actual[i] - expected[i]) < 1e-9,
        `index ${i}: actual=${actual[i]} expected=${expected[i]}`
      );
    }
  }

  // Should complete in sub-millisecond to a few milliseconds (generous bound for CI)
  assert.ok(elapsedMs < 25, `computeVcpSeries(500 bars) took ${elapsedMs.toFixed(2)}ms, expected < 25ms`);

  // Edge cases: empty & short arrays
  assert.deepEqual(computeVcpSeries([]), []);
  assert.deepEqual(computeVcpSeries(bars.slice(0, 10)), new Array(10).fill(null));
});
