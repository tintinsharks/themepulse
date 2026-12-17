import test from "node:test";
import assert from "node:assert/strict";

import {
  buildMarkdown,
  fetch30mPivots,
  fetchDailyVcsMap,
  select30mPivotCandidates,
} from "../scripts/intraday-playbook.mjs";

function etSec(dateStr, hhmm) {
  return Math.floor(new Date(`${dateStr}T${hhmm}:00-05:00`).getTime() / 1000);
}

// Build realistic 2-day 30m RTH bars where EMA10 > EMA20 (uptrend),
// Day 2 breaks above Opening Range High (ORH_BO), pulls back 2 red bars near EMA10,
// and arms or triggers a tight 30m pivot.
function makeArmed30mBars({ triggered = false } = {}) {
  const bars = [];
  const d1Start = etSec("2026-12-15", "09:30");
  // Day 1: 13 steady uptrend bars (100 -> 106) to establish EMA10 > EMA20
  for (let i = 0; i < 13; i++) {
    const o = 100 + i * 0.45;
    const c = o + 0.4;
    bars.push({
      time: d1Start + i * 1800,
      open: +o.toFixed(2),
      high: +(c + 0.15).toFixed(2),
      low: +(o - 0.1).toFixed(2),
      close: +c.toFixed(2),
      volume: 120000,
    });
  }
  const d2Start = etSec("2026-12-16", "09:30");
  // Day 2 bar 0 (09:30): Opening range 106.0 -> 107.2
  bars.push({
    time: d2Start,
    open: 106.2,
    high: 107.2,
    low: 106.0,
    close: 107.0,
    volume: 250000,
  });
  // Day 2 bar 1 (10:00): ORH breakout push to 108.6
  bars.push({
    time: d2Start + 1800,
    open: 107.0,
    high: 108.6,
    low: 106.9,
    close: 108.4,
    volume: 220000,
  });
  // Day 2 bar 2 (10:30): Red pullback bar #1 (light volume)
  bars.push({
    time: d2Start + 3600,
    open: 108.4,
    high: 108.5,
    low: 107.7,
    close: 107.9,
    volume: 90000,
  });
  // Day 2 bar 3 (11:00): Red pullback bar #2 holding above EMA (tight stop ~107.4, entry ~108.05)
  bars.push({
    time: d2Start + 5400,
    open: 107.9,
    high: 108.05,
    low: 107.4,
    close: 107.6,
    volume: 85000,
  });
  if (triggered) {
    // Day 2 bar 4 (11:30): Reversal trigger above 108.05
    bars.push({
      time: d2Start + 7200,
      open: 107.65,
      high: 108.8,
      low: 107.55,
      close: 108.7,
      volume: 210000,
    });
  }
  return bars;
}

function makeStock(overrides = {}) {
  return {
    ticker: "ANET",
    company: "Arista Networks",
    sector: "Technology",
    industry: "Networking",
    close: 108.0,
    price: 108.0,
    change_pct: 3.2,
    rel_volume: 2.1,
    closing_range: 84,
    cr_pct: 84,
    market_cap_raw: 110e9,
    avg_dollar_vol_raw: 650e6,
    avg_volume_raw: 6_000_000,
    avg_vol_10d: 6_000_000,
    rs_rank: 96,
    eps_rating: 94,
    eps_accel: true,
    eps_yoy: 45,
    eps_yoy_prev: 30,
    sales_yoy: 32,
    sales_yoy_prev: 25,
    roe: 0.36,
    sma20_lvl: 104,
    sma20_pct: 3.8,
    sma50_lvl: 98,
    sma50_pct: 10.2,
    sma200_lvl: 85,
    sma200_pct: 27.0,
    ema20_lvl: 104.5,
    ema20_pct: 3.3,
    ma8w_lvl: 100,
    pct_from_8w: 8.0,
    ma8w_rising: true,
    above_50ma: true,
    ema_stack: true,
    tt_mask: 0b1111111,
    hi52_lvl: 110,
    off_52w_high: -1.8,
    above_52w_low: 72,
    return_1w: 5.5,
    return_1m: 16.0,
    return_3m: 34.0,
    return_6m: 62.0,
    return_1y: 88.0,
    adr20: 3.8,
    adr5: 2.9,
    adr_pct: 3.8,
    pp_count_30d: 3,
    udv20: 1.7,
    pullback_vol_ratio: 0.65,
    base_weeks: 5,
    base_pos_pct: 82,
    two_day_tight: 1,
    consol_valid: true,
    rs_line_new_high: 1,
    rsl_hi_ago: 0,
    nh20: 1,
    shares_float_raw: 95e6,
    insider_own_pct: 14,
    inst_own_pct: 68,
    inst_net_change_pct: 7.4,
    inst_holder_count: 240,
    inst_new_holders: 18,
    inst_current_quarter: "2026Q3",
    last_bar_date: "2026-12-16",
    ...overrides,
  };
}

test("fetch30mPivots reads d.items payload, detects ORH_BO, and returns scored pivotByTicker", async () => {
  const armedBars = makeArmed30mBars({ triggered: false });
  const trigBars = makeArmed30mBars({ triggered: true });
  const calls = [];

  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      async json() {
        return {
          ok: true,
          // Matches /api/ohlc actual response key `items`
          items: {
            ANET: armedBars,
            NVDA: { bars: trigBars },
          },
        };
      },
    };
  };

  const priceByTicker = new Map([
    ["ANET", 107.85],
    ["NVDA", 108.7],
  ]);
  const stockMap = {
    ANET: { rs_rank: 96, adr20: 3.8 },
    NVDA: { rs_rank: 98, adr20: 4.1 },
  };

  const { orhSet, pivotByTicker } = await fetch30mPivots(
    ["ANET", "NVDA"],
    "test-token",
    { priceByTicker, stockMap, fetchImpl: mockFetch, baseUrl: "https://example.test" }
  );

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/example\.test\/api\/ohlc\?tickers=ANET%2CNVDA&interval=30m&range=5d$/);
  assert.equal(calls[0].init.headers.Authorization, "Bearer test-token");

  assert.equal(orhSet.has("ANET"), true);
  assert.equal(orhSet.has("NVDA"), true);

  const anet = pivotByTicker.get("ANET");
  assert.ok(anet);
  assert.equal(anet.state, "ARMED");
  assert.equal(anet.badge, "ARMED");
  assert.equal(anet.actionable, true);
  assert.equal(anet.orStatus, "ORH_BO");
  assert.equal(typeof anet.score, "number");
  assert.equal(typeof anet.entry, "number");
  assert.equal(typeof anet.stop, "number");
  assert.equal(typeof anet.riskPct, "number");
  assert.ok(anet.riskPct > 0 && anet.riskPct <= 2.0);
  assert.match(anet.summary, /armed/i);

  const nvda = pivotByTicker.get("NVDA");
  assert.ok(nvda);
  assert.equal(nvda.state, "TRIGGERED");
  assert.equal(nvda.badge, "TRIGGERED");
  assert.equal(nvda.actionable, true);
  assert.equal(nvda.orStatus, "ORH_BO");
});

test("fetch30mPivots batches up to 48 unique tickers in chunks of 24 (max 2 requests)", async () => {
  const tickers = Array.from({ length: 60 }, (_, i) => `TK${String(i + 1).padStart(2, "0")}`);
  tickers.push("TK01", "TK02"); // duplicates should be stripped
  const requestedChunks = [];

  const mockFetch = async (url) => {
    const parsed = new URL(url);
    const list = parsed.searchParams.get("tickers").split(",");
    requestedChunks.push(list);
    return { ok: true, async json() { return { items: {} }; } };
  };

  await fetch30mPivots(tickers, "tok", { fetchImpl: mockFetch, baseUrl: "https://example.test" });

  assert.equal(requestedChunks.length, 2);
  assert.equal(requestedChunks[0].length, 24);
  assert.equal(requestedChunks[1].length, 24);
  assert.equal(requestedChunks[0][0], "TK01");
  assert.equal(requestedChunks[1][23], "TK48");
});

test("select30mPivotCandidates prioritizes TML, Tier-1, queues, and coiled/APEX capped at 48", () => {
  const stockMap = {
    TML1: makeStock({ ticker: "TML1", rs_rank: 99, market_cap_raw: 50e9, avg_dollar_vol_raw: 300e6 }),
    SMALL: makeStock({ ticker: "SMALL", rs_rank: 99, market_cap_raw: 2e9, avg_dollar_vol_raw: 300e6 }),
  };
  const res = {
    stockMap,
    bestSetups: {
      tier1: [{ ticker: "TIER1" }],
      coiledWatch: [{ ticker: "COIL1" }],
    },
    presetScreens: {
      tightBases: { picks: [{ ticker: "TB1" }] },
      early: { picks: [{ ticker: "EARLY1" }] },
    },
    goToAnalysis: { leaders: [{ ticker: "GOTO1" }] },
    confluence: { rows: [{ t: "APEX1", conviction: "APEX" }] },
  };

  const cands = select30mPivotCandidates(res);
  assert.deepEqual(cands, ["TML1", "TIER1", "TB1", "EARLY1", "GOTO1", "APEX1", "COIL1"]);
  assert.equal(cands.includes("SMALL"), false);
});

test("buildMarkdown renders stale banner, TML Pulse, Cross-Scanner, Armed Pivots, EP/DE-Ready, ER guardrails, and buyout quarantine", () => {
  const now = new Date("2026-12-18T15:30:00Z"); // Fri Dec 18, 2026 10:30 AM ET
  const layers = [
    {
      key: "AI Infra|AI Networking",
      theme: "AI Infra",
      name: "AI Networking",
      st: "lead",
      now: 95,
      w1: 90,
      m1: 82,
      tks: ["ANET", "MU", "CRTO"],
    },
    {
      key: "Biotech|Oncology",
      theme: "Biotech",
      name: "Oncology",
      st: "emerg",
      now: 88,
      w1: 82,
      m1: 75,
      tks: ["LLY"],
    },
  ];
  const tickerLayer = {
    ANET: layers[0],
    MU: layers[0],
    CRTO: layers[0],
    EPX: layers[0],
    PEG1: layers[0],
    LLY: layers[1],
  };

  const stockMap = {
    // Non-health TML + peer ER guardrail from MU (same layer, $10B+ reporting in 1d)
    ANET: makeStock({
      ticker: "ANET",
      close: 108.0,
      change_pct: 3.4,
      rs_rank: 97,
      eps_rating: 95,
      earnings_days: 22,
    }),
    // Major $10B+ peer in AI Networking reporting earnings in 1 day -> triggers ⚠️ ER 1d on MU and ⚠️ Peer ER: MU (1d) on ANET
    MU: makeStock({
      ticker: "MU",
      company: "Micron Tech",
      close: 112.0,
      change_pct: 2.1,
      hi52_lvl: 116.0,
      off_52w_high: -3.4,
      market_cap_raw: 120e9,
      avg_dollar_vol_raw: 900e6,
      avg_volume_raw: 8_000_000,
      avg_vol_10d: 8_000_000,
      rs_rank: 95,
      eps_rating: 90,
      earnings_days: 1,
      earnings_display: "1d",
    }),
    // Healthcare/Biotech TML
    LLY: makeStock({
      ticker: "LLY",
      company: "Eli Lilly",
      sector: "Healthcare",
      industry: "Biotech",
      close: 900.0,
      change_pct: 1.8,
      market_cap_raw: 800e9,
      avg_dollar_vol_raw: 2_500e6,
      rs_rank: 94,
      eps_rating: 96,
      earnings_days: 30,
    }),
    // Day-0 EP trigger
    EPX: makeStock({
      ticker: "EPX",
      company: "Episodic Pivot Corp",
      close: 50.0,
      price: 50.0,
      change_pct: 12.5,
      rel_volume: 4.5,
      market_cap_raw: 6e9,
      avg_dollar_vol_raw: 120e6,
      rs_rank: 92,
      adr20: 4.5,
      earnings_days: -1,
      earnings_display: "-1d",
      _newsPipe: [{ title: "EPX crushes EPS and raises FY guidance" }],
    }),
    // DE-Ready PEG setup
    PEG1: makeStock({
      ticker: "PEG1",
      company: "Delayed Entry Tech",
      close: 64.0,
      price: 64.0,
      change_pct: 2.8,
      rel_volume: 1.9,
      market_cap_raw: 8e9,
      avg_dollar_vol_raw: 140e6,
      rs_rank: 93,
      adr20: 3.5,
      earnings_days: 60,
    }),
    // Intraday M&A buyout pin — MUST be quarantined and excluded from actionable sections!
    CRTO: makeStock({
      ticker: "CRTO",
      company: "Criteo SA",
      close: 42.0,
      price: 42.0,
      change_pct: 26.0,
      rel_volume: 11.2,
      off_52w_high: -0.4,
      hi52_lvl: 42.2,
      market_cap_raw: 3e9,
      avg_dollar_vol_raw: 80e6,
      rs_rank: 91,
      _newsPipe: [{ title: "Criteo agrees to acquire / all-cash buyout offer at $42.50" }],
    }),
  };

  const liveQuotes = new Map([
    ["ANET", { price: 108.5, rthPrice: 108.5, change: 3.4, volume: 2_500_000, dayHigh: 109.0, dayLow: 106.0, previousClose: 104.93 }],
    ["MU", { price: 112.0, rthPrice: 112.0, change: 2.1, volume: 2_800_000, dayHigh: 113.0, dayLow: 110.0, previousClose: 109.7 }],
    ["LLY", { price: 905.0, rthPrice: 905.0, change: 1.8, volume: 1_500_000, dayHigh: 910.0, dayLow: 895.0, previousClose: 889.0 }],
    ["EPX", { price: 56.25, rthPrice: 56.25, open: 55.5, previousClose: 50.0, change: 12.5, volume: 4_500_000, dayHigh: 56.8, dayLow: 54.8 }],
    ["PEG1", { price: 65.5, rthPrice: 65.5, open: 64.2, previousClose: 63.7, change: 2.8, volume: 2_000_000, dayHigh: 65.8, dayLow: 63.9 }],
    ["CRTO", { price: 42.0, rthPrice: 42.0, open: 41.9, previousClose: 33.3, change: 26.0, volume: 25_000_000, dayHigh: 42.15, dayLow: 41.8, topHeadline: "Criteo enters all-cash buyout agreement" }],
  ]);

  const pivotByTicker = new Map([
    [
      "ANET",
      {
        state: "ARMED",
        badge: "ARMED",
        score: 91.5,
        actionable: true,
        entry: 108.6,
        stop: 107.2,
        riskPct: 1.29,
        target2R: 111.4,
        orStatus: "ORH_BO",
        summary: "30m pivot armed above $108.60",
      },
    ],
  ]);

  const anetRow = {
    ticker: "ANET",
    theme: "AI Infra",
    layer: "AI Networking",
    price: 108.5,
    chg: 3.4,
    fromOpen: 2.0,
    zvr: 2.2,
    cr: 84,
    rs: 97,
    eps: 95,
    off52: -1.8,
    adr: 3.8,
    grade: "A+",
    aPlusScore: 95,
    isBreakout: true,
    breakoutTypes: ["2DT"],
    inCoreBase: true,
    topHeadline: "Arista expands AI Ethernet switching",
  };
  const muRow = {
    ticker: "MU",
    theme: "AI Infra",
    layer: "AI Networking",
    price: 112.0,
    chg: 2.1,
    fromOpen: 1.2,
    zvr: 1.8,
    cr: 75,
    rs: 95,
    eps: 90,
    off52: -2.5,
    adr: 4.1,
    grade: "A",
    aPlusScore: 88,
    isBreakout: false,
    tags: ["Tight"],
    inCoreBase: true,
    topHeadline: "Micron HBM demand strong",
  };
  const crtoRow = {
    ticker: "CRTO",
    theme: "AI Infra",
    layer: "AI Networking",
    price: 42.0,
    chg: 26.0,
    fromOpen: 0.2,
    zvr: 11.2,
    cr: 70,
    rs: 91,
    eps: 80,
    off52: -0.4,
    adr: 3.2,
    grade: "A+",
    aPlusScore: 94,
    isBreakout: true,
    breakoutTypes: ["BO"],
    inCoreBase: true,
    topHeadline: "All-cash buyout offer",
  };

  const res = {
    mode: "LIVE",
    // Tue Dec 15 vs Fri Dec 18 -> 3 business days old -> STALE!
    pipelineDate: "2026-12-15",
    pipelineLastRun: "2026-12-15",
    pipelineSource: "remote",
    stamp: { pretty: "Fri 2026-12-18 10:30 ET" },
    spyChg: 0.6,
    breakoutCount: 4,
    moverCount: 12,
    market: {
      indices: [{ ticker: "SPY", change: 0.6, fromOpen: 0.4, cr: 72 }],
      monitor: { decision: "RISK ON", score: 78 },
    },
    leaderDamage: { damagedLeaders: [] },
    liveLayerHeat: { surging: [] },
    layers,
    tickerLayer,
    stockMap,
    liveQuotes,
    allScored: [anetRow, muRow, crtoRow],
    presetScreens: {
      tightBases: { totalMatched: 3, picks: [anetRow, muRow, crtoRow] },
      early: { totalMatched: 1, picks: [crtoRow] },
      pullback: { totalMatched: 0, picks: [] },
    },
    goToAnalysis: {
      totalMatched: 2,
      gradeCounts: { "A+": 1, A: 1 },
      leaders: [anetRow, muRow, crtoRow],
      themeClusters: [],
    },
    epSignals: [
      {
        ticker: "PEG1",
        gap_pct: 14.5,
        gap_date: "2026-12-08",
        days_ago: 8,
        gap_vol_ratio: 3.8,
        consol: { de_ready: true, trigger: 65.0, pattern: "Tight Flag" },
      },
    ],
    pegSetups: [
      {
        ticker: "PEG1",
        days_since: 8,
        gap_pct: 14.5,
        gap_date: "2026-12-08",
        held_gap: true,
        gap_hold: 5,
        gap_hold_label: "HELD",
        retracement: 18,
        vol_contraction: 0.55,
        pattern: "Tight Flag",
        score: 88,
      },
    ],
    historicalEarningsMovers: [
      { ticker: "EPX", days_ago: 0, genuine_ep: true, ep_quality_label: "A+", magna_score: 90 },
    ],
  };

  const md = buildMarkdown({
    pt: { date: "2026-12-18", pretty: "Fri 2026-12-18 07:30 PT" },
    phase: { id: "open-thrust", title: "7:05 AM PT · Opening Thrust & 30m ORH", focus: "Test focus" },
    res,
    orhSet: new Set(["ANET"]),
    pivotByTicker,
    now,
  });

  // 1. Header pipeline source + stale pipeline warning
  assert.match(md, /Pipeline: 2026-12-15 \(remote\)/);
  assert.match(md, /> ⚠️ \*\*STALE PIPELINE \(3 trading days old — 2026-12-15\)\*\* — refresh pipeline before sizing entries\./);

  // 2. Section 1B: TML Live Pulse & Breadth
  assert.match(md, /## 1B\. 👑 True Market Leaders \(TML\) Live Pulse/);
  assert.match(md, /\*\*TML Breadth \(BROAD LEADER STRENGTH\)\*\*: 3\/3 green \(100%\)/);
  assert.match(md, /\| \*\*ANET\*\* \| AI Infra · AI Networking \|/);
  assert.match(md, /Healthcare\/Biotech TMLs.*\*\*LLY\*\*/);
  assert.match(md, /\*\*Quick Copy \(TMLs\)\*\*: `ANET,MU`/);

  // 3. Section 1C: Cross-Scanner Leaders, Armed 30m Pivots, Specialist Triggers, Buyout Pins
  assert.match(md, /## 1C\. 🔥 Cross-Scanner Leaders, Armed 30m Pivots & Specialist Triggers/);
  assert.match(md, /🎯 Tight Armed \/ Triggered 30m Pivots.*ANET.*ARMED \$108\.60 \/ Stop \$107\.20 · 1\.3% · OR ORH_BO/);
  assert.match(md, /⚡ Specialist Triggers — Day-0 EP \/ BGU.*\*\*EPX\*\*/);
  assert.match(md, /⚡ Specialist Triggers — DE-Ready PEG.*\*\*PEG1\*\*/);
  assert.match(md, /🚫 Quarantined Buyout Pins.*\*\*CRTO\*\* — Intraday M&A buyout pin/);

  // 4. Earnings & Peer-ER guardrails across sections
  assert.match(md, /⚠️ ER 1d/);
  assert.match(md, /⚠️ Peer ER: MU \(1d\)/);

  // 5. 30m Pivot badge in Section 4 Actionable Setup Queues
  const sec4 = md.slice(md.indexOf("## 4. Actionable Setup Queues"));
  assert.match(sec4, /ORH\+30m-ARMED 2DT \| \*\*ANET\*\*/);
  assert.match(sec4, /⚠️ Peer ER: MU \(1d\)/);
  assert.match(sec4, /⚠️ ER 1d/);

  // 6. Quarantined buyout pin (CRTO) MUST NOT appear in Tier-1, Section 4, Section 5, or Quick Copy
  const afterSec1C = md.slice(md.indexOf("## 🎯 Tier-1 Best Setups"));
  assert.equal(afterSec1C.includes("CRTO"), false, "CRTO buyout pin leaked into actionable sections");
  assert.equal(md.includes("Quick Copy (TMLs): `CRTO"), false);
});

test("buildMarkdown omits stale banner when pipeline is fresh and falls back to PEG watch when no DE-Ready", () => {
  const now = new Date("2026-12-16T15:30:00Z"); // Same day as pipelineDate
  const stockMap = {
    PEGW: makeStock({
      ticker: "PEGW",
      close: 55.0,
      price: 55.0,
      change_pct: 1.5,
      market_cap_raw: 6e9,
      avg_dollar_vol_raw: 90e6,
      rs_rank: 91,
    }),
  };
  const res = {
    mode: "LIVE",
    pipelineDate: "2026-12-16",
    pipelineLastRun: "2026-12-16",
    pipelineSource: "local",
    stamp: { pretty: "Wed 2026-12-16 10:30 ET" },
    spyChg: 0.4,
    market: { indices: [] },
    leaderDamage: { damagedLeaders: [] },
    liveLayerHeat: { surging: [] },
    layers: [],
    tickerLayer: {},
    stockMap,
    liveQuotes: new Map(),
    allScored: [],
    presetScreens: {},
    goToAnalysis: null,
    pegSetups: [
      {
        ticker: "PEGW",
        days_since: 10,
        gap_pct: 12.0,
        gap_date: "2026-12-04",
        held_gap: true,
        gap_hold: 4,
        gap_hold_label: "BASING",
        retracement: 25,
        vol_contraction: 0.6,
        pattern: "PEG Base",
        score: 76,
      },
    ],
  };

  const md = buildMarkdown({
    pt: { date: "2026-12-16", pretty: "Wed 2026-12-16 07:30 PT" },
    phase: { id: "open-thrust", title: "7:05 AM PT", focus: "Test" },
    res,
    now,
  });

  assert.equal(md.includes("STALE PIPELINE"), false);
  assert.match(md, /Pipeline: 2026-12-16 \(local\)/);
  assert.match(md, /⚡ Specialist Watch — Consolidating PEGs.*\*\*PEGW\*\*/);
});

function makeCompressedDailyBars({ totalDays = 80, coilDays = 18 } = {}) {
  const bars = [];
  const wideDays = totalDays - coilDays;
  for (let i = 0; i < wideDays; i++) {
    const wave = Math.sin(i * 0.6) * 5.0;
    const base = 90 + (i / wideDays) * 14 + wave;
    bars.push({
      open: +(base - 1.5).toFixed(2),
      high: +(base + 3.2).toFixed(2),
      low: +(base - 3.4).toFixed(2),
      close: +(base + (i % 2 === 0 ? 1.8 : -1.6)).toFixed(2),
      volume: 2_200_000,
    });
  }
  for (let j = 0; j < coilDays; j++) {
    const c = +(106.0 + (j % 2 === 0 ? 0.15 : -0.15)).toFixed(2);
    bars.push({
      open: 106.0,
      high: +(c + 0.25).toFixed(2),
      low: +(c - 0.25).toFixed(2),
      close: c,
      volume: 550_000,
    });
  }
  return bars;
}

test("fetchDailyVcsMap parses d.items payload, computes VCS with live breakout confirmation, and batches 48 in chunks of 24", async () => {
  const coilBars = makeCompressedDailyBars();
  const calls = [];

  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      async json() {
        return {
          ok: true,
          items: {
            ANET: coilBars,
            NVDA: { bars: coilBars },
          },
        };
      },
    };
  };

  const priceByTicker = new Map([
    ["ANET", 106.1],
    ["NVDA", 107.2], // breaks above 13d rangeHigh (~106.40)
  ]);
  const zvrByTicker = new Map([
    ["ANET", 1.0],
    ["NVDA", 2.3], // ZVR >= 1.5 confirms breakout
  ]);

  const vcsMap = await fetchDailyVcsMap(["ANET", "NVDA"], "test-token", {
    priceByTicker,
    zvrByTicker,
    fetchImpl: mockFetch,
    baseUrl: "https://example.test",
  });

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/example\.test\/api\/ohlc\?tickers=ANET%2CNVDA&interval=1d$/);
  assert.equal(calls[0].init.headers.Authorization, "Bearer test-token");

  const anet = vcsMap.get("ANET");
  const nvda = vcsMap.get("NVDA");
  assert.ok(anet && anet.ok);
  assert.ok(anet.score >= 80, `expected ANET VCS >= 80, got ${anet.score}`);
  assert.equal(anet.zone, "critical");
  assert.equal(anet.isHigherLow, true);
  assert.equal(anet.range.breakoutConfirmed, false);

  assert.ok(nvda && nvda.ok);
  assert.equal(nvda.range.breakingOut, true);
  assert.equal(nvda.range.breakoutConfirmed, true);

  // Batching check: 55 tickers + duplicates -> 2 chunks of 24 (capped at 48)
  const tickers = Array.from({ length: 55 }, (_, i) => `V${String(i + 1).padStart(2, "0")}`);
  tickers.push("V01", "V02");
  const requestedChunks = [];
  const batchFetch = async (url) => {
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get("interval"), "1d");
    requestedChunks.push(parsed.searchParams.get("tickers").split(","));
    return { ok: true, async json() { return { items: {} }; } };
  };

  await fetchDailyVcsMap(tickers, "tok", { fetchImpl: batchFetch, baseUrl: "https://example.test" });
  assert.equal(requestedChunks.length, 2);
  assert.equal(requestedChunks[0].length, 24);
  assert.equal(requestedChunks[1].length, 24);
  assert.equal(requestedChunks[0][0], "V01");
  assert.equal(requestedChunks[1][23], "V48");
});

test("buildMarkdown renders VCS 80+ Critical Compression & Coiled Ranges callout and inline VCS flags while quarantining buyout pins", () => {
  const now = new Date("2026-12-16T15:30:00Z");
  const layer = {
    key: "AI Infra|AI Networking",
    theme: "AI Infra",
    name: "AI Networking",
    st: "lead",
    now: 95,
    w1: 90,
    m1: 82,
    tks: ["NVDA", "ANET", "MU", "CRTO"],
  };
  const stockMap = {
    NVDA: makeStock({ ticker: "NVDA", close: 121.5, price: 121.5, rs_rank: 98, rel_volume: 2.4, earnings_days: 30 }),
    ANET: makeStock({ ticker: "ANET", close: 108.5, price: 108.5, rs_rank: 97, rel_volume: 1.4, earnings_days: 22 }),
    MU: makeStock({ ticker: "MU", close: 112.0, price: 112.0, rs_rank: 95, rel_volume: 1.1, earnings_days: 1 }),
    CRTO: makeStock({
      ticker: "CRTO",
      close: 42.0,
      price: 42.0,
      hi52_lvl: 42.2,
      off_52w_high: -0.4,
      rel_volume: 11.5,
      rs_rank: 91,
      _newsPipe: [{ title: "Criteo agrees to acquire / all-cash buyout offer" }],
    }),
  };
  const tickerLayer = { NVDA: layer, ANET: layer, MU: layer, CRTO: layer };
  const vcsByTicker = new Map([
    [
      "NVDA",
      {
        ok: true,
        score: 82.0,
        prevScore: 86.0,
        zone: "critical",
        shortLabel: "CRIT",
        daysTight: 6,
        isHigherLow: true,
        range: { high: 120.0, low: 115.0, pct: 4.35, distToBreakoutPct: -1.23, breakingOut: true, breakoutConfirmed: true },
      },
    ],
    [
      "ANET",
      {
        ok: true,
        score: 84.4,
        prevScore: 82.0,
        zone: "critical",
        shortLabel: "CRIT",
        daysTight: 5,
        isHigherLow: true,
        range: { high: 109.2, low: 104.5, pct: 4.5, distToBreakoutPct: 0.65, breakingOut: false, breakoutConfirmed: false },
      },
    ],
    [
      "MU",
      {
        ok: true,
        score: 68.1,
        prevScore: 65.0,
        zone: "developing",
        shortLabel: "DEV",
        daysTight: 0,
        isHigherLow: true,
        range: { high: 114.0, low: 108.0, pct: 5.56, distToBreakoutPct: 1.79, breakingOut: false, breakoutConfirmed: false },
      },
    ],
    [
      "CRTO",
      {
        ok: true,
        score: 94.0,
        prevScore: 91.0,
        zone: "critical",
        shortLabel: "CRIT",
        daysTight: 9,
        isHigherLow: true,
        range: { high: 42.1, low: 41.6, pct: 1.2, distToBreakoutPct: 0.24, breakingOut: true, breakoutConfirmed: true },
      },
    ],
  ]);

  const res = {
    mode: "LIVE",
    pipelineDate: "2026-12-16",
    pipelineLastRun: "2026-12-16",
    pipelineSource: "local",
    stamp: { pretty: "Wed 2026-12-16 10:30 ET" },
    spyChg: 0.5,
    market: { indices: [] },
    leaderDamage: { damagedLeaders: [] },
    liveLayerHeat: { surging: [] },
    layers: [layer],
    tickerLayer,
    stockMap,
    liveQuotes: new Map(),
    allScored: [],
    presetScreens: {},
    goToAnalysis: null,
  };

  const md = buildMarkdown({
    pt: { date: "2026-12-16", pretty: "Wed 2026-12-16 07:30 PT" },
    phase: { id: "open-thrust", title: "7:05 AM PT", focus: "Test" },
    res,
    vcsByTicker,
    now,
  });

  // Inline VCS badges in Section 1B & Section 1C
  const sec1B = md.slice(md.indexOf("## 1B."), md.indexOf("## 1C."));
  assert.match(sec1B, /⚡VCS BO/);
  assert.match(sec1B, /VCS 84🟢 5d/);
  assert.match(sec1B, /VCS 68🔵/);

  const sec1C = md.slice(md.indexOf("## 1C."));
  assert.match(sec1C, /⚡VCS BO/);
  assert.match(sec1C, /VCS 84🟢 5d/);
  assert.match(sec1C, /VCS 68🔵/);

  // VCS 80+ Critical Compression & Coiled Ranges callout table + Quick Copy
  assert.match(sec1C, /### 🗜 VCS 80\+ Critical Compression & Coiled Ranges/);
  assert.match(sec1C, /\| \*\*NVDA\*\* \| 82🟢 \| 6d \| HL \| \$115\.00–\$120\.00 \(4\.3%\) \| \*\*⚡ BO CONFIRMED\*\* \|/);
  assert.match(sec1C, /\| \*\*ANET\*\* \| 84🟢 \| 5d \| HL \| \$104\.50–\$109\.20 \(4\.5%\) \| \+0\.7% \|/);
  assert.match(sec1C, /\| \*\*MU\*\* \| 68🔵 \| 0d \| HL \| \$108\.00–\$114\.00 \(5\.6%\) \| \+1\.8% \|/);
  assert.match(sec1C, /- \*\*Quick Copy \(VCS\)\*\*: `NVDA,ANET,MU`/);

  // Quarantined buyout pin must not appear inside the VCS table or Quick Copy (VCS)
  const vcsSec = sec1C.slice(sec1C.indexOf("### 🗜 VCS 80+"));
  assert.equal(vcsSec.includes("CRTO"), false, "CRTO buyout pin leaked into VCS callout");
});
