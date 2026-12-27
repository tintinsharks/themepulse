import test from "node:test";
import assert from "node:assert/strict";

import { buildMarkdown, evaluateScanExecutionGate } from "../scripts/intraday-playbook.mjs";
import {
  isCombinedMarketWindow,
  isUsMarketHalfDay,
  evaluateBrokerPositions,
} from "../scripts/combined-scan.mjs";
import { classifyPtWindow, evaluateSignal, summarize } from "../scripts/backtest-power-hour.mjs";

test("isUsMarketHalfDay detects NYSE 1:00 PM ET early-close days and excludes full holidays/weekends", () => {
  // Thu 2026-12-24 Christmas Eve -> half-day
  assert.equal(isUsMarketHalfDay("2026-12-24"), true);
  // Fri 2026-11-27 Day after Thanksgiving -> half-day
  assert.equal(isUsMarketHalfDay("2026-11-27"), true);
  // Mon 2028-07-03 Day before July 4 -> half-day
  assert.equal(isUsMarketHalfDay("2028-07-03"), true);
  // Fri 2026-07-03 Observed July 4 full holiday -> NOT half-day
  assert.equal(isUsMarketHalfDay("2026-07-03"), false);
  // Fri 2027-12-24 Observed Christmas full holiday -> NOT half-day
  assert.equal(isUsMarketHalfDay("2027-12-24"), false);
  // Regular Wed 2026-12-23 -> NOT half-day
  assert.equal(isUsMarketHalfDay("2026-12-23"), false);
});

test("isCombinedMarketWindow gates RTH 09:28-16:05 ET, NYSE half-days 09:28-13:05 ET, and skips holidays/weekends", () => {
  // Wed 2026-12-23 11:45 ET -> open
  assert.equal(isCombinedMarketWindow(new Date("2026-12-23T11:45:00-05:00")).open, true);
  // Wed 2026-12-23 09:30 ET (6:30 PT) -> open
  assert.equal(isCombinedMarketWindow(new Date("2026-12-23T09:30:00-05:00")).open, true);
  // Wed 2026-12-23 16:00 ET (1:00 PT) -> open
  assert.equal(isCombinedMarketWindow(new Date("2026-12-23T16:00:00-05:00")).open, true);
  // Wed 2026-12-23 09:15 ET (6:15 PT) -> outside
  const early = isCombinedMarketWindow(new Date("2026-12-23T09:15:00-05:00"));
  assert.equal(early.open, false);
  assert.equal(early.reason, "outside_market_hours");
  // Thu 2026-12-24 12:45 ET (9:45 PT) -> half-day open
  const hdOpen = isCombinedMarketWindow(new Date("2026-12-24T12:45:00-05:00"));
  assert.equal(hdOpen.open, true);
  assert.equal(hdOpen.halfDay, true);
  assert.equal(hdOpen.reason, "rth_half_day");
  // Thu 2026-12-24 13:15 ET (10:15 PT) -> half-day closed
  const hdClosed = isCombinedMarketWindow(new Date("2026-12-24T13:15:00-05:00"));
  assert.equal(hdClosed.open, false);
  assert.equal(hdClosed.halfDay, true);
  assert.equal(hdClosed.reason, "half_day_closed");
  // Fri 2026-12-25 11:00 ET -> Christmas holiday
  const hol = isCombinedMarketWindow(new Date("2026-12-25T11:00:00-05:00"));
  assert.equal(hol.open, false);
  assert.equal(hol.reason, "us_market_holiday");
  // Sat 2026-12-26 11:00 ET -> weekend
  const wknd = isCombinedMarketWindow(new Date("2026-12-26T11:00:00-05:00"));
  assert.equal(wknd.open, false);
  assert.equal(wknd.reason, "weekend");
});

test("evaluateBrokerPositions computes 5-position cap, stop breaches, unrealized P&L, and 10d washout cooldowns", () => {
  const now = new Date("2026-12-24T11:00:00-05:00");
  const ledger = {
    synced: true,
    asOf: "2026-12-24",
    account: "Z30-271367",
    maxConcurrentPositions: 5,
    positions: [
      { ticker: "OKTA", shares: 130, avgCost: 230.0, stop: 220.0, entryDate: "2026-12-23" },
      { ticker: "RPD", shares: 400, avgCost: 42.0, stop: 40.0, entryDate: "2026-12-20" },
    ],
    recentStopOuts: [
      { ticker: "SEZL", exitDate: "2026-12-20", pnl: -1400, reason: "stop" },
      { ticker: "OLD", exitDate: "2026-12-01", pnl: -900, reason: "stop" },
    ],
    twoStrikeCooldown: ["AXTI", "LITE", "CRSR", "MU", "HIMS"],
  };
  const liveQuotes = new Map([
    ["OKTA", { price: 235.0, change: 2.1, dayHigh: 236.0, dayLow: 229.0 }],
    ["RPD", { price: 39.5, change: -4.2, dayHigh: 41.5, dayLow: 39.2 }],
  ]);
  const stockMap = {
    OKTA: { earnings_days: 45 },
    RPD: { earnings_days: 5 },
  };
  const st = evaluateBrokerPositions(ledger, { liveQuotes, stockMap, now });
  assert.equal(st.openCount, 2);
  assert.equal(st.atCap, false);
  assert.equal(st.slotsRemaining, 3);
  assert.equal(st.hasAlert, true);
  assert.equal(st.rows[0].alerts.length, 0);
  assert.match(st.rows[1].alerts.join(" "), /STOP BREACHED/);
  assert.match(st.rows[1].alerts.join(" "), /HEAVY SELL/);
  assert.match(st.rows[1].alerts.join(" "), /ER 5d/);
  // SEZL stopped 4 days ago -> active 10d washout (6d remaining); OLD stopped 23d ago -> expired
  assert.equal(st.washoutCooldowns.length, 1);
  assert.equal(st.washoutCooldowns[0].ticker, "SEZL");
  assert.equal(st.washoutCooldowns[0].daysRemaining, 6);
});

test("buildMarkdown with variant=combined renders broker-verified positions (ignoring ThemePulse web portfolio) and half-day banner", () => {
  const now = new Date("2026-12-24T11:45:00-05:00");
  const mockRes = {
    stamp: { pretty: "2026-12-24 11:45 ET", date: "2026-12-24", hhmm: "1145" },
    mode: "Live Intraday (test)",
    pipelineDate: "2026-12-24",
    pipelineSource: "remote",
    spyChg: 0.1,
    breakoutCount: 1,
    moverCount: 1,
    market: {
      futures: [{ name: "S&P 500", price: 6000, changePct: 0.15 }],
      indices: [
        { ticker: "SPY", name: "S&P 500", price: 729.36, change: 0.1, cr: 60, maStatus: "Below 50 & 200" },
        { ticker: "QQQ", name: "Nasdaq 100", price: 671.88, change: 0.4, cr: 78, maStatus: "Below 50 & 200" },
      ],
      monitor: { decision: "CAUTION", score: 63, regime: "Chop", positionSize: "REDUCED" },
      vix: { price: 16.37, change: -5.7 },
      tnx: { price: 5.04, change: 0.4 },
      commentary: [
        "Market Quality 63/100 (CAUTION).",
        "Index action: SPY +0.10% · QQQ +0.40%.",
        "Breadth & rotation: 54% green; 9/11 sectors positive.",
      ],
    },
    leaderDamage: {
      damagedLeaders: [{ ticker: "CDNA", theme: "Healthcare", layer: "Diagnostics", chg: -7.6, zvr: 4.8, cr: 38, rs: 99 }],
    },
    // Unreliable ThemePulse web portfolio alert — must be ignored when brokerState is passed
    portfolioAlerts: {
      alerts: [{ ticker: "STALE_WEB", list: "PORT", chg: -7.4, tags: [{ label: "🔻 Heavy Sell", tone: "bad" }] }],
    },
    zangerMovers: [
      {
        ticker: "BIP",
        theme: "Utilities",
        layer: "Diversified Utilities",
        adr: 3.7,
        chg: 3.3,
        zvr: 2.9,
        cr: 88,
        rs: 91,
        eps: 51,
        epsAccel: false,
        off52: -1.6,
        score: 70.6,
        isBreakout: true,
        isNew: true,
        breakoutTypes: ["ZANGER", "SB$"],
        tier: "lead",
      },
    ],
    headlines: { BIP: [{ title: "Brookfield sells rail unit for $2B", source: "Reuters" }] },
    epMovers: [{ category: "DOG", ticker: "SIF", chg: 46.8, volume: 350000, headline: "SIFCO $230M buyout" }],
    themeFlow: {
      hottest: [{ theme: "Energy", avgChg: 0.93, pctGreen: 76, count: 121, breakouts: 0, topMover: { ticker: "KOS", chg: 15.5 } }],
      coldest: [{ theme: "Semiconductors", avgChg: -3.19, pctGreen: 12, count: 49, breakouts: 0, topMover: { ticker: "CBRS", chg: 2.6 } }],
    },
    layers: [
      {
        theme: "Cyber",
        name: "Platform + Endpoint",
        st: "lead",
        now: 100,
        w1: 100,
        m1: 98,
        held: { held: 20, of: 20 },
        stats: { a50: 100, rs80: 100 },
        flags: [],
      },
    ],
    themeLeaders: [
      { ticker: "PANW", theme: "Cyber", layer: "Platform + Endpoint", adr: 5.4, chg: 1.4, zvr: 0.5, rs: 98, eps: 18, off52: -0.8, rsl: false },
    ],
    liveLayerHeat: { surging: [] },
    stockMap: {},
    liveQuotes: new Map(),
    tickerLayer: {},
    allScored: [],
    goToAnalysis: { totalMatched: 0, themeClusters: [], leaders: [] },
    presetScreens: {},
    delta: { fadedBreakouts: [] },
  };

  const brokerState = evaluateBrokerPositions(
    {
      synced: true,
      asOf: "2026-12-24",
      account: "Z30-271367",
      cash: 274592.26,
      cashPct: 99.64,
      maxConcurrentPositions: 5,
      positions: [{ ticker: "OKTA", shares: 130, avgCost: 230.0, stop: 218.5, entryDate: "2026-12-23" }],
      options: [
        {
          underlying: "APPN",
          contract: "APPN Jan-15-2027 55 Call",
          type: "CALL",
          strike: 55,
          expiry: "2027-01-15",
          contracts: 2,
          currentValue: 720,
          totalPnl: -371.33,
          totalPnlPct: -34.03,
        },
        {
          underlying: "QQQ",
          contract: "QQQ Dec-24-2026 665 Put",
          type: "PUT",
          strike: 665,
          expiry: "2026-12-24",
          contracts: 2,
          currentValue: 12,
          totalPnl: -5931.33,
          totalPnlPct: -99.8,
        },
      ],
      recentStopOuts: [{ ticker: "SEZL", exitDate: "2026-12-22", pnl: -1200, reason: "stop" }],
      twoStrikeCooldown: ["AXTI", "LITE", "CRSR", "MU", "HIMS"],
    },
    {
      liveQuotes: new Map([
        ["OKTA", { price: 235.0, change: 2.1, dayHigh: 236.0, dayLow: 229.0 }],
        ["APPN", { price: 56.96, change: 0.1 }],
        ["QQQ", { price: 677.26, change: 1.21 }],
      ]),
      stockMap: {},
      now,
    }
  );

  const md = buildMarkdown({
    pt: { pretty: "Thu 2026-12-24 08:45 PT", date: "2026-12-24", hhmm: "0845" },
    phase: { id: "mid-morning", title: "8:30 AM PT · Mid-Morning Follow-Through", focus: "Test focus" },
    res: mockRes,
    now,
    variant: "combined",
    brokerState,
    halfDay: true,
  });

  assert.match(md, /# ThemePulse Combined Intraday Scan/);
  assert.match(md, /NYSE Half-Day Early Close/);
  assert.match(md, /EXECUTION GATE: CAUTION PILOT ONLY/);
  assert.match(md, /Broker-Verified Positions & Cooldown Guardrail \(Z30-271367\)/);
  assert.match(md, /\| Ticker \| Sh \| Avg Cost \| Live Px \| Day% \| CR% \| Unrl P&L \| Stop \(Dist\) \| Flags \|/);
  assert.match(md, /\*\*1 \/ 5\*\*/);
  assert.match(md, /Cash: \*\*\$274,592\*\*/);
  assert.match(md, /\*\*OKTA\*\*/);
  assert.match(md, /APPN Jan-15-2027 55 Call.*\+3\.6% ITM/);
  assert.match(md, /QQQ Dec-24-2026 665 Put.*EXPIRES TODAY \(0 DTE\)/);
  assert.match(md, /10-Day Post-Loss Washout Cooldown.*\*\*SEZL\*\*/);
  assert.match(md, /2-Strike 0-Win Cooldown.*`AXTI`/);
  assert.doesNotMatch(md, /STALE_WEB/);
  assert.doesNotMatch(md, /undefined/);
});

test("evaluateScanExecutionGate and evaluateBrokerPositions flag RED LIGHT squat tape and EOD squats even on green days", () => {
  const gate = evaluateScanExecutionGate(
    {
      market: { monitor: { decision: "CAUTION", score: 77 }, indices: [] },
      leaderDamage: { damagedLeaders: [] },
      delta: { holdRate: { holding: 6, totalToday: 108, pct: 6 } },
    },
    { halfDay: true }
  );
  assert.equal(gate.posture, "RED_LIGHT");
  assert.equal(gate.isRedLight, true);
  assert.match(gate.banner, /EXECUTION GATE: RED LIGHT/);
  assert.match(gate.banner, /NO thin-vol/);
  assert.match(gate.banner, /Tier-1 Best Setups with `ZVR ≥ 1\.3×` & `CR ≥ 75%`/);
  assert.match(gate.banner, /Hold Rate 6% < 45%/);
  assert.match(gate.banner, /9:30 AM PT \/ 12:30 PM ET \(Half-Day\)/);
  assert.match(gate.banner, /9:45 AM PT/);

  // Half-day 12:45 ET (9:45 PT) -> inside final 30m EOD window; SN is +0.5% green on day but CR 21% (<25%)
  const eodNow = new Date("2026-12-24T12:45:00-05:00");
  const ledger = {
    synced: true,
    asOf: "2026-12-24",
    account: "Z30-271367",
    maxConcurrentPositions: 5,
    positions: [{ ticker: "SN", shares: 97, avgCost: 249.21, stop: 241.53, entryDate: "2026-12-24" }],
  };
  const liveQuotes = new Map([["SN", { price: 245.84, change: 0.5, dayHigh: 251.0, dayLow: 244.5 }]]);
  const stEod = evaluateBrokerPositions(ledger, { liveQuotes, now: eodNow, isRedLight: true, halfDay: true });
  assert.equal(stEod.rows[0].cr, 21);
  assert.equal(stEod.rows[0].daysHeld, 0);
  assert.match(stEod.rows[0].alerts.join(" "), /CUT EOD SQUAT \(CR 21% < 25%\)/);

  // Earlier in session (10:30 ET) -> softer RED-LIGHT SQUAT warning instead of CUT EOD SQUAT
  const midNow = new Date("2026-12-24T10:30:00-05:00");
  const stMid = evaluateBrokerPositions(ledger, { liveQuotes, now: midNow, isRedLight: true, halfDay: true });
  assert.match(stMid.rows[0].alerts.join(" "), /RED-LIGHT SQUAT \(CR 21% < 25%\)/);
});

test("backtest-power-hour classifies half-day vs regular windows and evaluates -5% stops & EOD squat cuts", () => {
  // Regular day windows
  assert.equal(classifyPtWindow(730, "2026-12-23"), "morning");
  assert.equal(classifyPtWindow(1030, "2026-12-23"), "midday");
  assert.equal(classifyPtWindow(1230, "2026-12-23"), "power");
  // Half-day windows (Christmas Eve 2026-12-24)
  assert.equal(classifyPtWindow(730, "2026-12-24"), "morning");
  assert.equal(classifyPtWindow(900, "2026-12-24"), "midday");
  assert.equal(classifyPtWindow(945, "2026-12-24"), "power");

  // Morning entry that squats Day 0 (CR 10%, -1% drift) then hits -5% stop on Day +1
  const ohlcMap = new Map([
    [
      "TEST",
      [
        { date: "2026-12-10", open: 98, high: 100, low: 97, close: 99 },
        { date: "2026-12-11", open: 100, high: 105, low: 98, close: 98.7 }, // CR = 0.7/7 = 10%
        { date: "2026-12-14", open: 98, high: 98.5, low: 93, close: 94 }, // hits -5% stop ($95)
      ],
    ],
  ]);
  const res = evaluateSignal(
    { ticker: "TEST", date: "2026-12-11", window: "morning", px: 100, zvr: 1.5, cr: 80 },
    ohlcMap
  );
  assert.equal(res.stoppedOut, true);
  assert.equal(res.stoppedRet5d, -5.0);
  assert.equal(res.didEodSquatCut, true);
  assert.ok(Math.abs(res.eodSquatCutRet - -1.3) < 0.05);
  const sum = summarize([res], "Test");
  assert.equal(sum.nFwd, 1);
  assert.equal(sum.stopHitPct, 100);
  assert.ok(sum.squatCutPnlUsd > sum.simPnlUsd);
});
