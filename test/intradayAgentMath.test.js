import test from "node:test";
import assert from "node:assert/strict";
import {
  computeBreakoutScorecard,
  computeIntradayProgression,
  computeOrderTicket,
  detectStealthDivergences,
  detectSympathyClusters,
  evaluateOpenPositions,
  formatClosingWrapMarkdown,
  formatCumulativeAgentMarkdown,
  isRegularMarketHours,
  upsertSessionSnapshot,
} from "../src/lead/intradayAgentMath.js";

test("isRegularMarketHours enforces 09:30–16:05 ET Mon–Fri and skips weekends/holidays", () => {
  assert.equal(isRegularMarketHours(new Date("2026-12-22T14:15:00Z")).open, false); // 09:15 ET pre-market
  assert.equal(isRegularMarketHours(new Date("2026-12-22T14:30:00Z")).open, true);  // 09:30 ET open
  assert.equal(isRegularMarketHours(new Date("2026-12-22T18:00:00Z")).open, true);  // 13:00 ET midday
  assert.equal(isRegularMarketHours(new Date("2026-12-22T21:00:00Z")).open, true);  // 16:00 ET close
  assert.equal(isRegularMarketHours(new Date("2026-12-22T21:15:00Z")).open, false); // 16:15 ET after-hours
  assert.equal(isRegularMarketHours(new Date("2026-12-20T16:00:00Z")).open, false); // Sunday
  assert.equal(
    isRegularMarketHours(new Date("2026-12-25T16:00:00Z"), { isHolidayFn: (d) => d === "2026-12-25" }).open,
    false
  );
});

function makePass({
  etTime,
  etMins,
  weekday = "Tue",
  dayOfMonth = 22,
  spyChg,
  spyCr,
  qqqChg = spyChg + 0.1,
  gateScore,
  damage = [],
  tmlPctGreen = 65,
  tmlPctCr65 = 55,
  surgingLayers = [],
  trackedTickers = [],
}) {
  return {
    ts: `2026-12-22T${etTime}:00.000Z`,
    date: "2026-12-22",
    weekday,
    dayOfMonth,
    etTime,
    ptTime: etTime,
    etMins,
    phaseId: "mid-morning",
    phaseLabel: "Mid-Morning Follow-Through",
    mode: "Live Intraday",
    indices: {
      SPY: { chg: spyChg, cr: spyCr, px: 600, maStatus: ">21/>50", belowMajor: false },
      QQQ: { chg: qqqChg, cr: spyCr, px: 520, maStatus: ">21/>50", belowMajor: false },
    },
    marketGate: {
      decision: gateScore >= 60 ? "YES" : "NO",
      score: gateScore,
      regime: "Uptrend",
      size: gateScore >= 60 ? "FULL" : "NONE",
      vix: 16.5,
      vixChg: -2.0,
      tnx: 4.5,
      breakouts: 14,
      movers: 20,
      redLight: gateScore < 55,
    },
    leaderDamage: { count: damage.length, tickers: damage },
    tmlBreadth: {
      verdict: "MIXED / SELECTIVE",
      green: 30,
      total: 46,
      pctGreen: tmlPctGreen,
      pctCr65: tmlPctCr65,
      medianVsSpy: 0.4,
      nonHealthGreen: 20,
      nonHealthTotal: 28,
    },
    surgingLayers,
    trackedTickers,
  };
}

test("computeIntradayProgression covers all 7 desk modules (Scorecard, Catalyst Queue, Order Tickets, Divergences, Sympathy Clusters, Position Watchdog, EOD Wrap)", () => {
  const pass1 = makePass({
    etTime: "09:30",
    etMins: 570,
    spyChg: 0.55,
    spyCr: 82,
    gateScore: 68,
    tmlPctCr65: 68,
    damage: [{ ticker: "DMG1", chg: -4.2, zvr: 1.5, cr: 12 }],
    surgingLayers: [
      { key: "CYBER|Platforms", theme: "CYBER", name: "Platforms", medChg: 1.8, vsSpy: 1.25, green: 6, n: 7, avgZvr: 1.5, lyrRs: 96, roc2: 12, isReliefBounce: false, topMovers: ["S", "PANW"] },
    ],
    trackedTickers: [
      { ticker: "S", theme: "CYBER", layer: "Platforms", px: 34.5, lod: 33.9, chg: 2.2, zvr: 1.4, cr: 78, rs: 98, dnaScore: 95, dnaTier: "A+", queues: ["DNA", "TML"] },
      { ticker: "TRAP", theme: "RETAIL", layer: "Apparel", px: 52.0, lod: 50.0, chg: 4.5, zvr: 1.3, cr: 84, rs: 91, dnaScore: null, dnaTier: null, queues: ["GoTo"] },
    ],
  });

  const pass2 = makePass({
    etTime: "09:45",
    etMins: 585,
    spyChg: 0.42,
    spyCr: 66,
    gateScore: 64,
    tmlPctCr65: 60,
    damage: [
      { ticker: "DMG1", chg: -4.8, zvr: 1.6, cr: 10 },
      { ticker: "DMG2", chg: -5.1, zvr: 1.8, cr: 8 },
    ],
    surgingLayers: [
      { key: "CYBER|Platforms", theme: "CYBER", name: "Platforms", medChg: 2.5, vsSpy: 2.08, green: 6, n: 7, avgZvr: 1.7, lyrRs: 96, roc2: 12, isReliefBounce: false, topMovers: ["S", "PANW"] },
    ],
    trackedTickers: [
      { ticker: "S", theme: "CYBER", layer: "Platforms", px: 35.1, lod: 33.9, chg: 3.6, zvr: 1.7, cr: 86, rs: 98, dnaScore: 95, dnaTier: "A+", queues: ["DNA", "TML"] },
      { ticker: "TRAP", theme: "RETAIL", layer: "Apparel", px: 50.8, lod: 50.0, chg: 2.0, zvr: 1.1, cr: 42, rs: 91, dnaScore: null, dnaTier: null, queues: ["GoTo"] },
    ],
  });

  const pass3 = makePass({
    etTime: "10:00",
    etMins: 600,
    weekday: "Wed",
    spyChg: 0.15,
    spyCr: 40,
    gateScore: 52,
    tmlPctCr65: 44, // dropped -16% in 15m while SPY still green -> STEALTH DISTRIBUTION!
    damage: Array.from({ length: 8 }, (_, i) => ({ ticker: `DMG${i + 1}`, chg: -5.0, zvr: 1.7, cr: 10 })),
    surgingLayers: [
      { key: "CYBER|Platforms", theme: "CYBER", name: "Platforms", medChg: 3.1, vsSpy: 2.95, green: 7, n: 7, avgZvr: 2.0, lyrRs: 96, roc2: 12, isReliefBounce: false, topMovers: ["S", "PANW"] },
      { key: "AI INFRA|Memory", theme: "AI INFRA", name: "Memory", medChg: 2.2, vsSpy: 2.05, green: 5, n: 6, avgZvr: 1.6, lyrRs: 92, roc2: 18, isReliefBounce: false, topMovers: ["CVLT"] },
    ],
    trackedTickers: [
      { ticker: "S", theme: "CYBER", layer: "Platforms", px: 35.6, lod: 34.4, chg: 4.8, zvr: 2.1, cr: 92, rs: 98, dnaScore: 95, dnaTier: "A+", pivotState: "TRIGGERED", pivotEntry: 34.8, pivotStop: 34.4, pivotRiskPct: 1.1, orh: true, queues: ["DNA", "TML", "30m-TRIGGERED"] },
      { ticker: "PANW", theme: "CYBER", layer: "Platforms", px: 498.0, lod: 486.0, chg: 3.2, zvr: 1.6, cr: 88, rs: 97, dnaScore: 90, dnaTier: "A+", queues: ["DNA", "TML"] },
      { ticker: "TRAP", theme: "RETAIL", layer: "Apparel", px: 49.9, lod: 49.6, chg: 0.6, zvr: 0.8, cr: 18, rs: 91, dnaScore: null, dnaTier: null, queues: ["GoTo"] },
      { ticker: "CVLT", theme: "AI INFRA", layer: "Memory", px: 192.0, lod: 186.0, chg: 3.9, zvr: 1.8, cr: 88, rs: 94, dnaScore: 95, dnaTier: "A+", queues: ["DNA"] },
    ],
  });

  const prevDayClose = {
    date: "2026-12-21",
    marketGate: { score: 66 },
    leaderDamage: { count: 4 },
    trackedTickers: [
      { ticker: "S", chg: 3.4, cr: 90, dnaScore: 95 },
      { ticker: "TRAP", chg: 4.2, cr: 85, dnaScore: 80 },
    ],
  };

  const liveQuotes = new Map([
    ["S", { price: 35.6, change: 4.8, high: 35.8, low: 34.4, zvr: 2.1 }],
    ["BAD", { price: 47.0, change: -5.4, high: 50.0, low: 46.8, zvr: 1.9 }],
  ]);
  const openPositions = [
    { ticker: "S", avgEntry: 34.0, stop: 32.5, shares: 1000, entryDate: "2026-12-18" },
    { ticker: "BAD", avgEntry: 50.0, stop: 47.5, shares: 600, entryDate: "2026-12-22" },
  ];

  const prog = computeIntradayProgression([pass1, pass2], pass3, prevDayClose, {
    openPositions,
    liveQuotes,
    now: new Date("2026-12-22T15:00:00Z"),
  });

  // #1 Breakout Scorecard: S worked (+3.2% since 09:30 call), TRAP failed (-4.0%)
  assert.equal(prog.breakoutScorecard.total, 2);
  assert.equal(prog.breakoutScorecard.working, 1);
  assert.equal(prog.breakoutScorecard.failed, 1);
  assert.equal(prog.breakoutScorecard.verdict, "BREAKOUTS BEING SOLD");

  // #2 Fresh Catalyst Queue catches CVLT and PANW (first pass surging >=3% on ZVR>=1.5x)
  const freshTks = prog.tickerProgression.freshCatalystQueue.map((x) => x.ticker);
  assert.ok(freshTks.includes("CVLT"));
  assert.ok(freshTks.includes("PANW"));

  // #3 Ready-to-Execute Z30-271367 Order Tickets obey $1,500 risk & $100K cap
  assert.ok(prog.orderTickets.length >= 2);
  for (const tk of prog.orderTickets) {
    assert.ok(tk.positionDollars <= 100000);
    assert.ok(tk.dollarRisk <= 1550);
    assert.ok(tk.stopPct <= 5.05);
    assert.match(tk.gateStatus, /FREEZE/);
  }

  // #4 Stealth Distribution detected (SPY green + Damage siren + TML CR collapse)
  assert.ok(prog.divergences.some((d) => d.type === "STEALTH_DISTRIBUTION"));

  // #5 Peer Sympathy Cluster detected (CYBER · Platforms has S + PANW firing together!)
  assert.equal(prog.sympathyClusters[0].subtheme, "CYBER · Platforms");
  assert.equal(prog.sympathyClusters[0].count, 2);
  assert.equal(prog.sympathyClusters[0].isNewCluster, true);

  // #6 Live Open-Position Watchdog flags BAD stop breach & S Patient Pyramid Ready
  assert.equal(prog.positionWatchdog.hasDanger, true);
  const badRow = prog.positionWatchdog.rows.find((r) => r.ticker === "BAD");
  const sRow = prog.positionWatchdog.rows.find((r) => r.ticker === "S");
  assert.equal(badRow.severity, "danger");
  assert.ok(badRow.flags.some((f) => /STOP BREACHED/i.test(f)));
  assert.ok(sRow.flags.some((f) => /PATIENT PYRAMID READY/i.test(f)));

  // Calendar Guardrail catches Wednesday Caution
  assert.ok(prog.calendarFlags.some((f) => /WEDNESDAY CAUTION/i.test(f)));

  // Markdown formatters (Cumulative + EOD Closing Wrap) render cleanly
  const md = formatCumulativeAgentMarkdown({
    current: pass3,
    progression: prog,
    history: [pass1, pass2],
    deskNotes: [{ etTime: "09:45", text: "Cyber leading while SPY fades." }],
  });
  assert.match(md, /FRESH_CATALYST_CHECK:/);
  assert.match(md, /Live Breakout Scorecard/);
  assert.match(md, /Open-Positions Watchdog/);
  assert.match(md, /Peer Sympathy Clusters/);
  assert.match(md, /Ready-to-Execute Tickets/);
  assert.match(md, /STEALTH DISTRIBUTION/);

  const eodMd = formatClosingWrapMarkdown({
    current: pass3,
    progression: prog,
    history: [pass1, pass2],
    deskNotes: [{ etTime: "09:45", text: "Cyber leading." }],
  });
  assert.match(eodMd, /Closing-Bell Wrap/);
  assert.match(eodMd, /Top 5 Tomorrow Morning Watchlist/);
  assert.match(eodMd, /Overnight Position Risk Check/);

  // Idempotent upsert deduplicates same-minute runs
  const j1 = upsertSessionSnapshot({ date: "2026-12-22", passes: [pass1] }, pass2);
  const j2 = upsertSessionSnapshot(j1, { ...pass2, marketGate: { ...pass2.marketGate, score: 65 } });
  assert.equal(j2.passCount, 2);
});

test("detectStealthDivergences catches Stealth Accumulation (Green on Red) and computeOrderTicket caps size at $100K", () => {
  const divs = detectStealthDivergences(
    { SPY: { chg: -0.65 }, QQQ: { chg: -0.82 } },
    { damageSiren: false, dDamage15m: 0, tmlPctGreen: 62, dTmlPctGreen15m: 10 },
    { dnaLiveHits: [{ ticker: "RBRK", chg: 4.1, zvr: 1.8, cr: 90 }, { ticker: "S", chg: 3.2, zvr: 1.6, cr: 85 }] }
  );
  assert.equal(divs[0].type, "STEALTH_ACCUMULATION");

  // Tight 0.4% stop on a $200 stock would want 1,875 shares ($375K) by risk, but MUST cap at $100K (500 shares)!
  const ticket = computeOrderTicket({
    ticker: "NET",
    px: 200,
    pivotState: "TRIGGERED",
    pivotEntry: 200,
    pivotStop: 199.2,
    dnaScore: 90,
    dnaTier: "A+",
  });
  assert.equal(ticket.shares, 500);
  assert.equal(ticket.positionDollars, 100000);
  assert.equal(ticket.dollarRisk, 400);

  // Verify standalone exports work cleanly
  assert.equal(computeBreakoutScorecard([], null).verdict, "BASELINE");
  assert.deepEqual(detectSympathyClusters({ trackedTickers: [] }), []);
  assert.equal(evaluateOpenPositions([]).count, 0);
});
