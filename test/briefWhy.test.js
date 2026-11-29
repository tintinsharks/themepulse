import test from "node:test";
import assert from "node:assert/strict";
import briefWhyHandler, {
  _resetBriefWhyState,
  buildCacheKey,
  buildWhyPrompt,
  extractGroundingSources,
  parseGeminiWhyResponse,
  pickBestFlashModel,
} from "../api/brief-why.js";
import { createToken } from "../api/auth.js";

function mockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    setHeader(k, v) { headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

const SAMPLE_CLUSTERS = [
  {
    theme: "Cybersecurity",
    count: 7,
    aPlusACount: 4,
    avgChg: 4.2,
    avgZvr: 1.9,
    breakoutCount: 3,
    pp2Count: 2,
    subLayers: [{ name: "Zero Trust", count: 4 }, { name: "Endpoint", count: 3 }],
    topTickers: [
      { ticker: "CRWD", grade: "A+", aPlusScore: 88, chg: 5.4, zvr: 2.3 },
      { ticker: "PANW", grade: "A", aPlusScore: 76, chg: 3.1, zvr: 1.7 },
    ],
    catalysts: [{ ticker: "CRWD", title: "CRWD raises full-year ARR guidance on enterprise AI security demand" }],
  },
  {
    theme: "Internet",
    count: 11,
    aPlusACount: 5,
    avgChg: 3.6,
    avgZvr: 1.6,
    breakoutCount: 4,
    pp2Count: 3,
    subLayers: [{ name: "E-Commerce", count: 6 }],
    topTickers: [{ ticker: "APP", grade: "A+", aPlusScore: 84, chg: 6.1, zvr: 2.1 }],
    catalysts: [],
  },
];

test("buildCacheKey produces stable signature from date, session, and cluster leaders", () => {
  const k1 = buildCacheKey({ date: "2026-04-20", session: "intraday", clusters: SAMPLE_CLUSTERS });
  const k2 = buildCacheKey({ date: "2026-04-20", session: "intraday", clusters: SAMPLE_CLUSTERS });
  assert.equal(k1, k2);
  assert.match(k1, /^2026-04-20::intraday::Cybersecurity:7:CRWD,PANW\|Internet:11:APP$/);
});

test("buildWhyPrompt embeds macro tape, clusters, and JSON schema rules", () => {
  const prompt = buildWhyPrompt({
    date: "2026-04-20",
    session: "pm",
    macro: { spy: 0.9, qqq: 1.4, vix: 14.2, us10y: 4.21, decision: "YES", score: 82 },
    clusters: SAMPLE_CLUSTERS,
    topLeaders: [{ ticker: "CRWD", grade: "A+", aPlusScore: 88, theme: "Cybersecurity", layer: "Zero Trust", chg: 5.4, zvr: 2.3, cr: 91, rs: 96, ppCount: 3, earningsDays: 4 }],
  });
  assert.match(prompt, /Post-Market Close/);
  assert.match(prompt, /SPY \+0\.9%/);
  assert.match(prompt, /Cybersecurity: 7 Go-To names/);
  assert.match(prompt, /Internet: 11 Go-To names/);
  assert.match(prompt, /CRWD \(A\+ 88/);
  assert.match(prompt, /ER in 4d/);
  assert.match(prompt, /"macroTakeaway"/);

  const ibdPrompt = buildWhyPrompt({
    date: "2026-04-20",
    session: "intraday",
    clusters: SAMPLE_CLUSTERS,
    pageMovers: [
      { ticker: "STGW", company: "Stagwell Inc.", theme: "Internet", layer: "Adtech", chg: 3.6, zvr: 1.5, rs: 97 },
      { ticker: "OKTA", company: "Okta", theme: "Cyber", layer: "Identity", chg: 2.8, zvr: 1.1, rs: 97, earningsDays: 2 },
    ],
  });
  assert.match(ibdPrompt, /ThemePulse 50 Page Movers/);
  assert.match(ibdPrompt, /STGW \(Stagwell Inc\./);
  assert.match(ibdPrompt, /"movers"/);
});

test("extractGroundingSources dedupes URLs, strips non-http links, and extracts hostnames", () => {
  const sources = extractGroundingSources({
    groundingMetadata: {
      groundingChunks: [
        { web: { uri: "https://www.reuters.com/tech/crwd-guidance", title: "Reuters" } },
        { web: { uri: "https://www.reuters.com/tech/crwd-guidance", title: "Duplicate" } },
        { web: { uri: "javascript:alert(1)", title: "Bad" } },
        { web: { uri: "https://www.cnbc.com/markets/cyber-rally", title: "CNBC Cyber Rally" } },
      ],
    },
  });
  assert.equal(sources.length, 2);
  assert.equal(sources[0].host, "reuters.com");
  assert.equal(sources[1].host, "cnbc.com");
});

test("parseGeminiWhyResponse strips markdown fences, aligns theme names, and normalizes standouts", () => {
  const raw = {
    candidates: [
      {
        content: {
          parts: [
            {
              text: "```json\n" + JSON.stringify({
                macroTakeaway: "Falling 10Y yields sparked broad growth and software accumulation.",
                themes: [
                  { theme: "cybersecurity", why: "CRWD guidance raise sparked sympathy breakouts across Zero Trust peers." },
                  { theme: "Internet", why: "Strong digital ad checks lifted APP and e-commerce leaders." },
                ],
                standouts: [
                  { ticker: "crwd", kind: "leader", note: "A+ institutional breakout on 2.3x vol." },
                  { ticker: "APP", kind: "risk", note: "Approaching earnings next week — manage size." },
                ],
                movers: {
                  crwd: "Cloud endpoint leader rallying on raised enterprise ARR outlook.",
                  APP: "AI adtech platform breaking out on strong digital ad checks.",
                },
              }) + "\n```",
            },
          ],
        },
        groundingMetadata: {
          groundingChunks: [
            { web: { uri: "https://www.barrons.com/articles/cyber", title: "Barron's" } },
          ],
        },
      },
    ],
  };

  const out = parseGeminiWhyResponse(raw, ["Cybersecurity", "Internet"]);
  assert.equal(out.ok, true);
  assert.match(out.macroTakeaway, /Falling 10Y yields/);
  assert.equal(out.themes.length, 2);
  assert.equal(out.themes[0].theme, "Cybersecurity");
  assert.equal(out.themes[1].theme, "Internet");
  assert.equal(out.standouts[0].ticker, "CRWD");
  assert.equal(out.standouts[0].kind, "leader");
  assert.equal(out.standouts[1].kind, "risk");
  assert.equal(out.movers.CRWD, "Cloud endpoint leader rallying on raised enterprise ARR outlook.");
  assert.equal(out.movers.APP, "AI adtech platform breaking out on strong digital ad checks.");
  assert.equal(out.sources[0].host, "barrons.com");
});

test("parseGeminiWhyResponse fails cleanly on non-JSON output", () => {
  const out = parseGeminiWhyResponse({
    candidates: [{ content: { parts: [{ text: "Sorry, cannot produce JSON right now." }] } }],
  }, ["Cybersecurity"]);
  assert.equal(out.ok, false);
  assert.equal(out.error, "parse_failed");
});

test("pickBestFlashModel selects newest stable Flash generateContent model and skips media variants", () => {
  const best = pickBestFlashModel([
    { name: "models/gemini-2.5-flash-image", supportedGenerationMethods: ["generateContent"] },
    { name: "models/gemini-2.5-flash-tts", supportedGenerationMethods: ["generateContent"] },
    { name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] },
    { name: "models/gemini-3-flash-preview", supportedGenerationMethods: ["generateContent"] },
    { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
    { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
  ]);
  assert.equal(best, "gemini-3.8-flash");
});

test("/api/brief-why auto-discovers available Flash model on 404 and retries cleanly", async () => {
  const prevPin = process.env.TP_PIN;
  const prevSecret = process.env.TP_SESSION_SECRET;
  const prevKey = process.env.GEMINI_API_KEY;
  const origFetch = globalThis.fetch;
  _resetBriefWhyState();

  try {
    process.env.TP_PIN = "2468";
    process.env.TP_SESSION_SECRET = "test-secret";
    process.env.GEMINI_API_KEY = "fake-test-key";
    const tok = createToken("2468");
    const authHeaders = { authorization: `Bearer ${tok}` };

    const seenUrls = [];
    globalThis.fetch = async (url) => {
      const s = String(url);
      seenUrls.push(s);
      if (s.includes("gemini-flash-latest:generateContent")) {
        return {
          ok: false,
          status: 404,
          text: async () => JSON.stringify({ error: { message: "models/gemini-flash-latest is not found" } }),
        };
      }
      if (s.includes("/v1beta/models?")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: [
              { name: "models/gemini-3-flash-preview", supportedGenerationMethods: ["generateContent"] },
              { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
            ],
          }),
        };
      }
      if (s.includes("gemini-3.8-flash:generateContent")) {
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
                        macroTakeaway: "Tech led as yields cooled.",
                        themes: [{ theme: "Cybersecurity", why: "CRWD beat estimates." }],
                        standouts: [{ ticker: "CRWD", kind: "leader", note: "Breakout leader." }],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
        };
      }
      throw new Error(`Unexpected URL: ${s}`);
    };

    const res = mockRes();
    await briefWhyHandler(
      { method: "POST", headers: authHeaders, body: { date: "2026-04-21", session: "intraday", clusters: SAMPLE_CLUSTERS } },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.model, "gemini-3.8-flash");
    assert.equal(seenUrls.length, 3);
  } finally {
    _resetBriefWhyState();
    globalThis.fetch = origFetch;
    if (prevPin === undefined) delete process.env.TP_PIN; else process.env.TP_PIN = prevPin;
    if (prevSecret === undefined) delete process.env.TP_SESSION_SECRET; else process.env.TP_SESSION_SECRET = prevSecret;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prevKey;
  }
});

test("/api/brief-why falls back to ungrounded Flash-Lite + Yahoo headlines when Search grounding hits 429", async () => {
  const prevPin = process.env.TP_PIN;
  const prevSecret = process.env.TP_SESSION_SECRET;
  const prevKey = process.env.GEMINI_API_KEY;
  const origFetch = globalThis.fetch;
  _resetBriefWhyState();

  try {
    process.env.TP_PIN = "2468";
    process.env.TP_SESSION_SECRET = "test-secret";
    process.env.GEMINI_API_KEY = "fake-test-key";
    const tok = createToken("2468");
    const authHeaders = { authorization: `Bearer ${tok}` };

    globalThis.fetch = async (url, opts) => {
      const s = String(url);
      if (s.includes("query1.finance.yahoo.com")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            news: [
              {
                title: "APP surges on strong digital ad checks",
                publisher: "Yahoo Finance",
                link: "https://finance.yahoo.com/news/app-ad-checks",
                providerPublishTime: Math.floor(Date.now() / 1000) - 3600,
              },
            ],
          }),
        };
      }
      if (s.includes("/v1beta/models?")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: [
              { name: "models/gemini-flash-latest", supportedGenerationMethods: ["generateContent"] },
              { name: "models/gemini-3.1-flash-lite", supportedGenerationMethods: ["generateContent"] },
            ],
          }),
        };
      }
      if (s.includes("gemini-flash-latest:generateContent")) {
        return {
          ok: false,
          status: 429,
          text: async () => JSON.stringify({ error: { message: "Quota exceeded for metric free_tier, limit: 0" } }),
        };
      }
      if (s.includes("gemini-3.1-flash-lite:generateContent")) {
        const sent = JSON.parse(opts.body);
        assert.equal(sent.tools, undefined);
        assert.equal(sent.generationConfig.responseMimeType, "application/json");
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
                        macroTakeaway: "Software and ad-tech led intraday rotation.",
                        themes: [
                          { theme: "Cybersecurity", why: "CRWD ARR guidance raise drove peer buying." },
                          { theme: "Internet", why: "Strong ad checks lifted APP." },
                        ],
                        standouts: [{ ticker: "APP", kind: "leader", note: "Leading Internet breakout." }],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
        };
      }
      throw new Error(`Unexpected URL: ${s}`);
    };

    const res = mockRes();
    await briefWhyHandler(
      { method: "POST", headers: authHeaders, body: { date: "2026-04-22", session: "intraday", clusters: SAMPLE_CLUSTERS } },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.grounded, false);
    assert.equal(res.body.model, "gemini-3.1-flash-lite");
    assert.equal(res.body.sources[0].host, "finance.yahoo.com");
  } finally {
    _resetBriefWhyState();
    globalThis.fetch = origFetch;
    if (prevPin === undefined) delete process.env.TP_PIN; else process.env.TP_PIN = prevPin;
    if (prevSecret === undefined) delete process.env.TP_SESSION_SECRET; else process.env.TP_SESSION_SECRET = prevSecret;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prevKey;
  }
});

test("/api/brief-why analyzes all 50 movers via parallel 25+25 batches while counting as 1 daily run", async () => {
  const prevPin = process.env.TP_PIN;
  const prevSecret = process.env.TP_SESSION_SECRET;
  const prevKey = process.env.GEMINI_API_KEY;
  const origFetch = globalThis.fetch;
  _resetBriefWhyState();

  try {
    process.env.TP_PIN = "2468";
    process.env.TP_SESSION_SECRET = "test-secret";
    process.env.GEMINI_API_KEY = "fake-test-key";
    const tok = createToken("2468");
    const authHeaders = { authorization: `Bearer ${tok}` };

    const fiftyMovers = Array.from({ length: 50 }, (_, i) => ({
      ticker: `TK${i + 1}`,
      company: `Company ${i + 1}`,
      theme: i % 2 === 0 ? "Cybersecurity" : "Internet",
      layer: "Core",
      chg: 3.1,
      zvr: 1.5,
      rs: 92,
    }));

    let geminiCalls = 0;
    globalThis.fetch = async (_url, opts) => {
      geminiCalls += 1;
      const sent = JSON.parse(opts.body);
      const text = sent.contents[0].parts[0].text;
      const isSecondHalf = text.includes("- TK26 (Company 26");
      const moversOut = {};
      const start = isSecondHalf ? 26 : 1;
      const end = isSecondHalf ? 50 : 25;
      for (let i = start; i <= end; i++) {
        moversOut[`TK${i}`] = `IBD blurb for TK${i}.`;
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
                    text: JSON.stringify(
                      isSecondHalf
                        ? { movers: moversOut }
                        : {
                            macroTakeaway: "Broad growth leadership across 50 movers.",
                            themes: [
                              { theme: "Cybersecurity", why: "Security leaders breaking out." },
                              { theme: "Internet", why: "Digital ad names accelerating." },
                            ],
                            standouts: [{ ticker: "TK1", kind: "leader", note: "Top setup." }],
                            movers: moversOut,
                          }
                    ),
                  },
                ],
              },
            },
          ],
        }),
      };
    };

    const res = mockRes();
    await briefWhyHandler(
      { method: "POST", headers: authHeaders, body: { date: "2026-11-28", session: "intraday", clusters: SAMPLE_CLUSTERS, pageMovers: fiftyMovers } },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(geminiCalls, 2);
    assert.equal(Object.keys(res.body.movers).length, 50);
    assert.equal(res.body.movers.TK1, "IBD blurb for TK1.");
    assert.equal(res.body.movers.TK50, "IBD blurb for TK50.");
    assert.equal(res.body.usage.used, 1);
    assert.equal(res.body.usage.remaining, 2);
  } finally {
    _resetBriefWhyState();
    globalThis.fetch = origFetch;
    if (prevPin === undefined) delete process.env.TP_PIN; else process.env.TP_PIN = prevPin;
    if (prevSecret === undefined) delete process.env.TP_SESSION_SECRET; else process.env.TP_SESSION_SECRET = prevSecret;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prevKey;
  }
});

test("/api/brief-why handles method check, missing API key, empty clusters, live call, and warm cache", async () => {
  const prevPin = process.env.TP_PIN;
  const prevSecret = process.env.TP_SESSION_SECRET;
  const prevKey = process.env.GEMINI_API_KEY;
  const origFetch = globalThis.fetch;
  _resetBriefWhyState();

  try {
    process.env.TP_PIN = "2468";
    process.env.TP_SESSION_SECRET = "test-secret";
    const tok = createToken("2468");
    const authHeaders = { authorization: `Bearer ${tok}` };

    // 1. DELETE -> 405; GET -> 200 with empty saved data & 3/3 remaining
    const rMethod = mockRes();
    await briefWhyHandler({ method: "DELETE", headers: authHeaders }, rMethod);
    assert.equal(rMethod.statusCode, 405);

    const rGetEmpty = mockRes();
    await briefWhyHandler({ method: "GET", headers: authHeaders }, rGetEmpty);
    assert.equal(rGetEmpty.statusCode, 200);
    assert.equal(rGetEmpty.body.data, null);
    assert.equal(rGetEmpty.body.usage.limit, 3);
    assert.equal(rGetEmpty.body.usage.remaining, 3);

    // 2. Missing GEMINI_API_KEY -> 503 with helpful message
    delete process.env.GEMINI_API_KEY;
    const rNoKey = mockRes();
    await briefWhyHandler({ method: "POST", headers: authHeaders, body: { clusters: SAMPLE_CLUSTERS } }, rNoKey);
    assert.equal(rNoKey.statusCode, 503);
    assert.equal(rNoKey.body.error, "missing_api_key");
    assert.match(rNoKey.body.message, /GEMINI_API_KEY/);

    // 3. Empty clusters -> 400
    process.env.GEMINI_API_KEY = "fake-test-key";
    const rEmpty = mockRes();
    await briefWhyHandler({ method: "POST", headers: authHeaders, body: { clusters: [] } }, rEmpty);
    assert.equal(rEmpty.statusCode, 400);
    assert.equal(rEmpty.body.error, "no_clusters");

    // 4. Successful Gemini call + warm cache hit + force refresh
    let fetchCalls = 0;
    globalThis.fetch = async (url, opts) => {
      fetchCalls += 1;
      assert.match(String(url), /generativelanguage\.googleapis\.com/);
      const sent = JSON.parse(opts.body);
      assert.deepEqual(sent.tools, [{ google_search: {} }]);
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
                      macroTakeaway: "Software and internet names led on easing rates.",
                      themes: [
                        { theme: "Cybersecurity", why: "CRWD beat and raised guidance." },
                        { theme: "Internet", why: "Ad-tech demand drove APP breakout." },
                      ],
                      standouts: [
                        { ticker: "CRWD", kind: "leader", note: "Top A+ breakout leader." },
                      ],
                    }),
                  },
                ],
              },
              groundingMetadata: {
                groundingChunks: [
                  { web: { uri: "https://www.reuters.com/markets/test", title: "Reuters" } },
                ],
              },
            },
          ],
        }),
      };
    };

    const reqBody = { date: "2026-04-20", session: "intraday", clusters: SAMPLE_CLUSTERS };
    const r1 = mockRes();
    await briefWhyHandler({ method: "POST", headers: authHeaders, body: reqBody }, r1);
    assert.equal(r1.statusCode, 200);
    assert.equal(r1.body.ok, true);
    assert.equal(r1.body.cached, false);
    assert.equal(fetchCalls, 1);
    assert.equal(r1.body.themes.length, 2);
    assert.equal(r1.body.sources[0].host, "reuters.com");

    // Second call hits warm server cache without invoking Gemini again
    const r2 = mockRes();
    await briefWhyHandler({ method: "POST", headers: authHeaders, body: reqBody }, r2);
    assert.equal(r2.statusCode, 200);
    assert.equal(r2.body.cached, true);
    assert.equal(fetchCalls, 1);

    // Force refresh #2 bypasses saved cache and increments daily usage to 2/3
    const r3 = mockRes();
    await briefWhyHandler({ method: "POST", headers: authHeaders, body: { ...reqBody, force: true } }, r3);
    assert.equal(r3.statusCode, 200);
    assert.equal(r3.body.cached, false);
    assert.equal(fetchCalls, 2);
    assert.equal(r3.body.usage.used, 2);
    assert.equal(r3.body.usage.remaining, 1);

    // GET returns persisted latest analysis without burning quota
    const rGetSaved = mockRes();
    await briefWhyHandler({ method: "GET", headers: authHeaders }, rGetSaved);
    assert.equal(rGetSaved.statusCode, 200);
    assert.equal(rGetSaved.body.data.ok, true);
    assert.equal(rGetSaved.body.usage.used, 2);
    assert.equal(rGetSaved.body.usage.remaining, 1);

    // Force refresh #3 uses the final daily slot (3/3, remaining 0)
    const r4 = mockRes();
    await briefWhyHandler({ method: "POST", headers: authHeaders, body: { ...reqBody, force: true } }, r4);
    assert.equal(r4.statusCode, 200);
    assert.equal(fetchCalls, 3);
    assert.equal(r4.body.usage.used, 3);
    assert.equal(r4.body.usage.remaining, 0);

    // 4th attempt is locked out with HTTP 429 daily_limit_reached, preserving saved data
    const rLocked = mockRes();
    await briefWhyHandler({ method: "POST", headers: authHeaders, body: { ...reqBody, force: true } }, rLocked);
    assert.equal(rLocked.statusCode, 429);
    assert.equal(rLocked.body.error, "daily_limit_reached");
    assert.equal(rLocked.body.usage.used, 3);
    assert.equal(rLocked.body.usage.remaining, 0);
    assert.equal(rLocked.body.data.ok, true);
    assert.equal(fetchCalls, 3);
  } finally {
    globalThis.fetch = origFetch;
    if (prevPin === undefined) delete process.env.TP_PIN; else process.env.TP_PIN = prevPin;
    if (prevSecret === undefined) delete process.env.TP_SESSION_SECRET; else process.env.TP_SESSION_SECRET = prevSecret;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prevKey;
  }
});
