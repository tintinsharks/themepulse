import test from "node:test";
import assert from "node:assert/strict";
import {
  TRADE_INTENT_LOG_KEY,
  MAX_INTENT_LOG_ENTRIES,
  evaluatePreTradeChecklist,
  readIntentLog,
  saveIntentLog,
  recordTradeIntent,
  reconcileIntentsWithCampaigns,
} from "./tradeIntentMath.js";

const CLEAN_INPUT = {
  ticker: "NVDA",
  sector: "Technology",
  industry: "Semiconductors",
  riskUsd: 1500,
  stopPct: 3.5,
  positionUsd: 42857,
  dow: 2, // Tuesday
  marketCap: 3.2e12,
  adrPct: 4.2,
  openPosCount: 2,
  inPortfolio: false,
  lastLossDaysAgo: null,
  preBuyFlags: [],
};

test("evaluatePreTradeChecklist returns 7/7 green A+ Plan when all checks pass", () => {
  const res = evaluatePreTradeChecklist(CLEAN_INPUT);
  assert.equal(res.total, 7);
  assert.equal(res.passed, 7);
  assert.equal(res.failedCount, 0);
  assert.equal(res.hardFails, 0);
  assert.equal(res.softFails, 0);
  assert.equal(res.scorePct, 100);
  assert.equal(res.grade, "A+");
  assert.equal(res.tone, "green");
  assert.equal(res.badgeLabel, "✓ 7/7 Plan");
  assert.deepEqual(
    res.checks.map((c) => c.id),
    ["vehicle", "sector", "cooldown", "stop_risk", "sizing", "dna", "tape_timing"]
  );
  assert.ok(res.checks.every((c) => c.ok === true));
});

test("checklist item 1 (vehicle): bans 2x/3x leveraged & inverse ETFs while allowing unlevered index ETFs", () => {
  for (const etf of ["SQQQ", "TQQQ", "TRADR2X", "SOXL", "FOO3X"]) {
    const res = evaluatePreTradeChecklist({ ...CLEAN_INPUT, ticker: etf });
    const veh = res.checks.find((c) => c.id === "vehicle");
    assert.equal(veh.ok, false, `${etf} should fail vehicle check`);
    assert.equal(veh.hard, true);
    assert.equal(res.hardFails >= 1, true);
    assert.equal(res.tone, "red");
    assert.ok(res.badgeLabel.startsWith("🚫"));
  }

  // Unlevered index ETF QQQ passes vehicle, sector (A+ HEDGE), and DNA (exempt from cap/ADR)
  const qqq = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    ticker: "QQQ",
    sector: null,
    marketCap: null,
    adrPct: 1.4,
  });
  assert.equal(qqq.passed, 7);
  assert.equal(qqq.tone, "green");
  assert.equal(qqq.badgeLabel, "✓ 7/7 Plan");
});

test("checklist item 2 (sector): fails hard on bleed sectors, soft on Healthcare churn, passes Strike/Neutral", () => {
  const bleed = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    ticker: "NUE",
    sector: "Basic Materials",
  });
  const bleedCheck = bleed.checks.find((c) => c.id === "sector");
  assert.equal(bleedCheck.ok, false);
  assert.equal(bleedCheck.hard, true);
  assert.equal(bleed.passed, 6);
  assert.equal(bleed.hardFails, 1);
  assert.equal(bleed.tone, "red");
  assert.equal(bleed.badgeLabel, "🚫 1 Flag");

  const hc = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    ticker: "LLY",
    sector: "Healthcare",
  });
  const hcCheck = hc.checks.find((c) => c.id === "sector");
  assert.equal(hcCheck.ok, false);
  assert.equal(hcCheck.hard, false);
  assert.equal(hc.passed, 6);
  assert.equal(hc.hardFails, 0);
  assert.equal(hc.softFails, 1);
  assert.equal(hc.tone, "amber");
  assert.equal(hc.badgeLabel, "⚠ 1 Flag");

  const ind = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    ticker: "GEV",
    sector: "Industrials",
  });
  assert.equal(ind.checks.find((c) => c.id === "sector").ok, true);
  assert.equal(ind.passed, 7);
});

test("checklist item 3 (cooldown): enforces 10d post-loss washout and 2-strike 0-win repeat without falsely failing sector", () => {
  // 10d washout (inclusive at 0..10, passes at 11)
  const cool5 = evaluatePreTradeChecklist({ ...CLEAN_INPUT, lastLossDaysAgo: 5 });
  assert.equal(cool5.checks.find((c) => c.id === "cooldown").ok, false);
  assert.equal(cool5.checks.find((c) => c.id === "cooldown").hard, true);
  assert.equal(cool5.tone, "red");
  assert.equal(cool5.badgeLabel, "🚫 1 Flag");

  const cool10 = evaluatePreTradeChecklist({ ...CLEAN_INPUT, lastLossDaysAgo: 10 });
  assert.equal(cool10.checks.find((c) => c.id === "cooldown").ok, false);

  const cool11 = evaluatePreTradeChecklist({ ...CLEAN_INPUT, lastLossDaysAgo: 11 });
  assert.equal(cool11.checks.find((c) => c.id === "cooldown").ok, true);
  assert.equal(cool11.passed, 7);

  // 2-strike 0-win repeat ticker in Technology (LITE: 5x 0W) fails cooldown, NOT sector
  const lite = evaluatePreTradeChecklist({ ...CLEAN_INPUT, ticker: "LITE", sector: "Technology" });
  assert.equal(lite.checks.find((c) => c.id === "sector").ok, true);
  assert.equal(lite.checks.find((c) => c.id === "cooldown").ok, false);
  assert.equal(lite.checks.find((c) => c.id === "cooldown").hard, true);
  assert.equal(lite.passed, 6);
  assert.equal(lite.tone, "red");

  // Repeat winning ticker (SNDK) passes cooldown
  const sndk = evaluatePreTradeChecklist({ ...CLEAN_INPUT, ticker: "SNDK", sector: "Technology" });
  assert.equal(sndk.checks.find((c) => c.id === "cooldown").ok, true);
  assert.equal(sndk.passed, 7);
});

test("checklist item 4 (stop_risk): enforces $2,000 max risk and -5.0% max stop ceilings", () => {
  // Exact boundaries pass
  const edge = evaluatePreTradeChecklist({ ...CLEAN_INPUT, riskUsd: 2000, stopPct: 5.0 });
  assert.equal(edge.checks.find((c) => c.id === "stop_risk").ok, true);
  assert.equal(edge.passed, 7);

  // Risk breach
  const hiRisk = evaluatePreTradeChecklist({ ...CLEAN_INPUT, riskUsd: 2250, stopPct: 3.5 });
  assert.equal(hiRisk.checks.find((c) => c.id === "stop_risk").ok, false);
  assert.equal(hiRisk.checks.find((c) => c.id === "stop_risk").hard, true);
  assert.equal(hiRisk.tone, "red");

  // Stop breach (both positive and negative stopPct input supported)
  const widePos = evaluatePreTradeChecklist({ ...CLEAN_INPUT, riskUsd: 1500, stopPct: 6.2 });
  assert.equal(widePos.checks.find((c) => c.id === "stop_risk").ok, false);
  const wideNeg = evaluatePreTradeChecklist({ ...CLEAN_INPUT, riskUsd: 1500, stopPct: -6.2 });
  assert.equal(wideNeg.checks.find((c) => c.id === "stop_risk").ok, false);
});

test("checklist item 5 (sizing): enforces $100K initial cap & <5 open positions (exempting already held)", () => {
  // Exact boundary passes
  const boundary = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    positionUsd: 100000,
    openPosCount: 4,
    inPortfolio: false,
  });
  assert.equal(boundary.checks.find((c) => c.id === "sizing").ok, true);

  // >$100K initial cap -> soft fail (amber, 1 Flag)
  const overPos = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    positionUsd: 125000,
    openPosCount: 2,
    inPortfolio: false,
  });
  assert.equal(overPos.checks.find((c) => c.id === "sizing").ok, false);
  assert.equal(overPos.checks.find((c) => c.id === "sizing").hard, false);
  assert.equal(overPos.tone, "amber");
  assert.equal(overPos.badgeLabel, "⚠ 1 Flag");

  // 5 open positions fails when not held, passes when already held (inPortfolio: true)
  const open5 = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    openPosCount: 5,
    inPortfolio: false,
  });
  assert.equal(open5.checks.find((c) => c.id === "sizing").ok, false);
  assert.equal(open5.tone, "amber");

  const open5Held = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    openPosCount: 5,
    inPortfolio: true,
  });
  assert.equal(open5Held.checks.find((c) => c.id === "sizing").ok, true);
  assert.equal(open5Held.passed, 7);

  // 6+ open positions when not held -> hard fail (red)
  const open6 = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    openPosCount: 6,
    inPortfolio: false,
  });
  assert.equal(open6.checks.find((c) => c.id === "sizing").ok, false);
  assert.equal(open6.checks.find((c) => c.id === "sizing").hard, true);
  assert.equal(open6.tone, "red");
});

test("checklist item 6 (dna): checks $10B+ cap & ADR >= 3.5% (soft fail) and exempts index ETFs", () => {
  const exact = evaluatePreTradeChecklist({ ...CLEAN_INPUT, marketCap: 10e9, adrPct: 3.5 });
  assert.equal(exact.checks.find((c) => c.id === "dna").ok, true);

  const smallCap = evaluatePreTradeChecklist({ ...CLEAN_INPUT, marketCap: 4.2e9, adrPct: 5.0 });
  const c1 = smallCap.checks.find((c) => c.id === "dna");
  assert.equal(c1.ok, false);
  assert.equal(c1.hard, false);
  assert.equal(smallCap.tone, "amber");
  assert.equal(smallCap.badgeLabel, "⚠ 1 Flag");

  const slowAdr = evaluatePreTradeChecklist({ ...CLEAN_INPUT, marketCap: 80e9, adrPct: 2.4 });
  assert.equal(slowAdr.checks.find((c) => c.id === "dna").ok, false);

  const spy = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    ticker: "SPY",
    sector: null,
    marketCap: null,
    adrPct: 1.1,
  });
  assert.equal(spy.checks.find((c) => c.id === "dna").ok, true);
});

test("checklist item 7 (tape_timing): flags ER<=10d, <50d, >2.5x 20d ext, intraday fade, and Wed caution", () => {
  // Wednesday caution alone -> 1 soft flag (amber)
  const wed = evaluatePreTradeChecklist({ ...CLEAN_INPUT, dow: 3 });
  assert.equal(wed.checks.find((c) => c.id === "tape_timing").ok, false);
  assert.equal(wed.checks.find((c) => c.id === "tape_timing").hard, false);
  assert.equal(wed.tone, "amber");
  assert.equal(wed.badgeLabel, "⚠ 1 Flag");

  // Two soft fails (Wed + small cap) -> red "🚫 2 Flags"
  const twoSoft = evaluatePreTradeChecklist({ ...CLEAN_INPUT, dow: 3, marketCap: 5e9 });
  assert.equal(twoSoft.failedCount, 2);
  assert.equal(twoSoft.hardFails, 0);
  assert.equal(twoSoft.softFails, 2);
  assert.equal(twoSoft.tone, "red");
  assert.equal(twoSoft.badgeLabel, "🚫 2 Flags");

  // <50d -> hard fail (red)
  const b50 = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    preBuyFlags: [{ id: "below50", label: "⚠ <50d (-4%)", tone: "red" }],
  });
  assert.equal(b50.checks.find((c) => c.id === "tape_timing").ok, false);
  assert.equal(b50.checks.find((c) => c.id === "tape_timing").hard, true);
  assert.equal(b50.tone, "red");

  // ER <= 10d (amber 7d vs red 2d)
  const er7 = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    preBuyFlags: [{ id: "er", label: "⚠ ER 7d", tone: "amber" }],
  });
  assert.equal(er7.checks.find((c) => c.id === "tape_timing").ok, false);
  assert.equal(er7.tone, "amber");

  const er2 = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    preBuyFlags: [{ id: "er", label: "⚠ ER 2d", tone: "red" }],
  });
  assert.equal(er2.checks.find((c) => c.id === "tape_timing").hard, true);
  assert.equal(er2.tone, "red");

  // >2.5x 20d ext and intraday fade
  const ext = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    preBuyFlags: [{ id: "ext20", label: "⚠ 20d 2.9×", tone: "amber" }],
  });
  assert.equal(ext.checks.find((c) => c.id === "tape_timing").ok, false);

  const fade = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    preBuyFlags: [{ id: "fade", label: "⚠ Opn -1.2%", tone: "amber" }],
  });
  assert.equal(fade.checks.find((c) => c.id === "tape_timing").ok, false);

  // Non-timing flag (ext50) does not trigger tape_timing failure
  const ext50Only = evaluatePreTradeChecklist({
    ...CLEAN_INPUT,
    preBuyFlags: [{ id: "ext50", label: "⚠ 50d +18%", tone: "amber" }],
  });
  assert.equal(ext50Only.checks.find((c) => c.id === "tape_timing").ok, true);
  assert.equal(ext50Only.passed, 7);
});

test("readIntentLog and saveIntentLog work safely in Node and with custom storage", () => {
  // Without localStorage in Node -> safe defaults
  assert.deepEqual(readIntentLog(), []);
  assert.equal(saveIntentLog([{ id: "x" }]), false);

  // With mock storage
  const map = new Map();
  const mockStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };

  assert.equal(saveIntentLog([{ id: "i1", ticker: "NVDA" }], mockStorage), true);
  assert.ok(map.has(TRADE_INTENT_LOG_KEY));
  assert.deepEqual(readIntentLog(mockStorage), [{ id: "i1", ticker: "NVDA" }]);

  // Corrupt JSON safely returns []
  map.set(TRADE_INTENT_LOG_KEY, "{not-valid-json");
  assert.deepEqual(readIntentLog(mockStorage), []);
});

test("recordTradeIntent deduplicates within 2 minutes, prepends new entries, and caps at MAX_INTENT_LOG_ENTRIES", () => {
  const baseTs = Date.parse("2026-12-18T15:00:00Z");
  const cleanChecklist = evaluatePreTradeChecklist(CLEAN_INPUT);

  const first = recordTradeIntent([], {
    ts: baseTs,
    date: "2026-12-18",
    ticker: "NVDA",
    entry: 140.0,
    stop: 135.1,
    shares: 306,
    positionUsd: 42840,
    riskUsd: 1499.4,
    stopLabel: "LoD",
    checklist: cleanChecklist,
    orderText: "BUY 306 NVDA @ 140.00 | STOP 135.10 (-3.5%)",
  });

  assert.equal(first.length, 1);
  assert.equal(first[0].ticker, "NVDA");
  assert.equal(first[0].date, "2026-12-18");
  assert.equal(first[0].passed, 7);
  assert.equal(first[0].total, 7);
  assert.equal(first[0].tone, "green");
  assert.deepEqual(first[0].failedIds, []);
  assert.deepEqual(first[0].failedLabels, []);
  assert.equal(first[0].stopPct, 3.5);
  assert.equal(first[0].stopLabel, "LoD");
  assert.ok(first[0].orderText.includes("BUY 306 NVDA"));

  // Duplicate same ticker + date + entry within 90s -> replaces without increasing count
  const dup = recordTradeIntent(first, {
    ts: baseTs + 90_000,
    date: "2026-12-18",
    ticker: "nvda",
    entry: 140.002,
    stop: 135.0,
    shares: 300,
    positionUsd: 42000,
    riskUsd: 1500,
    stopLabel: "Prev L",
    checklist: cleanChecklist,
    orderText: "BUY 300 NVDA @ 140.00 | STOP 135.00",
  });
  assert.equal(dup.length, 1);
  assert.equal(dup[0].shares, 300);
  assert.equal(dup[0].stopLabel, "Prev L");

  // Same ticker + date + entry AFTER 2 minutes (125s) -> NOT deduplicated, prepended
  const afterWindow = recordTradeIntent(dup, {
    ts: baseTs + 90_000 + 125_000,
    date: "2026-12-18",
    ticker: "NVDA",
    entry: 140.0,
    stop: 135.0,
    shares: 300,
    positionUsd: 42000,
    riskUsd: 1500,
    checklist: cleanChecklist,
  });
  assert.equal(afterWindow.length, 2);
  assert.ok(afterWindow[0].ts > afterWindow[1].ts);

  // Different entry within 30s -> NOT deduplicated
  const diffEntry = recordTradeIntent(afterWindow, {
    ts: baseTs + 90_000 + 150_000,
    date: "2026-12-18",
    ticker: "NVDA",
    entry: 142.5,
    stop: 137.0,
    shares: 272,
    positionUsd: 38760,
    riskUsd: 1496,
    checklist: cleanChecklist,
  });
  assert.equal(diffEntry.length, 3);
  assert.equal(diffEntry[0].entry, 142.5);

  // Does not mutate original array
  assert.equal(first.length, 1);

  // Cap at MAX_INTENT_LOG_ENTRIES (250)
  const seeded = Array.from({ length: MAX_INTENT_LOG_ENTRIES }, (_, i) => ({
    id: `old-${i}`,
    ts: baseTs - (i + 10) * 600_000,
    date: "2026-11-01",
    ticker: "AAPL",
    entry: 200 + i,
    failedIds: [],
    failedLabels: [],
  }));
  const capped = recordTradeIntent(seeded, {
    ts: baseTs,
    date: "2026-12-18",
    ticker: "SN",
    entry: 110,
    checklist: cleanChecklist,
  });
  assert.equal(capped.length, MAX_INTENT_LOG_ENTRIES);
  assert.equal(capped[0].ticker, "SN");
});

test("reconcileIntentsWithCampaigns matches 0..3d root tickers and compares clean vs override expectancy", () => {
  const intents = [
    // Clean intent 1: matches same day (0d) -> BIG WIN (+$8,000)
    {
      id: "i1",
      ts: 1000,
      date: "2026-11-10",
      ticker: "SN",
      entry: 100,
      passed: 7,
      total: 7,
      tone: "green",
      failedIds: [],
      failedLabels: [],
    },
    // Clean intent 2: matches +3 calendar days (Fri -> Mon) -> WIN (+$2,000)
    {
      id: "i2",
      ts: 2000,
      date: "2026-12-04",
      ticker: "SNDK",
      entry: 50,
      passed: 7,
      total: 7,
      tone: "green",
      failedIds: [],
      failedLabels: [],
    },
    // Clean intent 3: unmatched (campaign entered 4 days later -> outside 0..3d)
    {
      id: "i3",
      ts: 3000,
      date: "2026-12-01",
      ticker: "NVDA",
      entry: 140,
      passed: 7,
      total: 7,
      tone: "green",
      failedIds: [],
      failedLabels: [],
    },
    // Override intent 1: matches +1 day -> LOSS (-$2,500)
    {
      id: "i4",
      ts: 4000,
      date: "2026-12-08",
      ticker: "LITE",
      entry: 80,
      passed: 5,
      total: 7,
      tone: "red",
      failedIds: ["cooldown", "stop_risk"],
      failedLabels: ["Cooldown Clear (10d / 2-Strike)", "Risk ≤ $2K & Stop ≤ -5%"],
    },
    // Override intent 2: matches +2 days -> LOSS (-$1,500)
    {
      id: "i5",
      ts: 5000,
      date: "2026-12-10",
      ticker: "SQQQ",
      entry: 30,
      passed: 6,
      total: 7,
      tone: "red",
      failedIds: ["vehicle"],
      failedLabels: ["Clean Vehicle (No 2×/3× ETF)"],
    },
    // Override intent 3: campaign entered BEFORE intent (-1d) -> should NOT match
    {
      id: "i6",
      ts: 6000,
      date: "2026-12-15",
      ticker: "BOX",
      entry: 45,
      passed: 6,
      total: 7,
      tone: "amber",
      failedIds: ["dna"],
      failedLabels: ["Liquid Leader DNA ($10B+ / 3.5% ADR)"],
    },
  ];

  const campaigns = [
    { id: "c1", t: "SN#2", m: "Nov", type: "L", cost: 50000, proc: 58000, entryDate: "2026-11-10", exitDate: "2026-11-24", avgEntryPrice: 100.2 },
    { id: "c2", t: "SNDK#4", m: "Dec", type: "L", cost: 40000, proc: 42000, entryDate: "2026-12-07", exitDate: "2026-12-12", avgEntryPrice: 50.1 },
    { id: "c3", t: "NVDA", m: "Dec", type: "L", cost: 50000, proc: 55000, entryDate: "2026-12-05", exitDate: "2026-12-10" }, // +4d: out of range
    { id: "c4", t: "LITE#5", m: "Dec", type: "L", cost: 45000, proc: 42500, entryDate: "2026-12-09", exitDate: "2026-12-11" },
    { id: "c5", t: "SQQQ#2", m: "Dec", type: "L", cost: 30000, proc: 28500, entryDate: "2026-12-12", exitDate: "2026-12-12" },
    { id: "c6", t: "BOX#1", m: "Dec", type: "L", cost: 30000, proc: 30500, entryDate: "2026-12-14", exitDate: "2026-12-16" }, // -1d: before intent
    { id: "c7", t: "SN#1", m: "Jan", type: "L", cost: 20000, proc: 21000 }, // no entryDate: safely ignored
  ];

  const rec = reconcileIntentsWithCampaigns(intents, campaigns);

  assert.equal(rec.totalIntents, 6);
  assert.equal(rec.matchedCount, 4);
  assert.equal(rec.unmatchedCount, 2);

  // Clean intents: 3 logged, 2 matched (+$8,000 and +$2,000 => +$10,000 net, 100% WR, +$5,000 exp)
  assert.equal(rec.cleanIntents.logged, 3);
  assert.equal(rec.cleanIntents.matched, 2);
  assert.equal(rec.cleanIntents.n, 2);
  assert.equal(rec.cleanIntents.wins, 2);
  assert.equal(rec.cleanIntents.losses, 0);
  assert.equal(rec.cleanIntents.winRate, 100);
  assert.equal(rec.cleanIntents.net, 10000);
  assert.equal(rec.cleanIntents.expectancy, 5000);

  // Override intents: 3 logged, 2 matched (-$2,500 and -$1,500 => -$4,000 net, 0% WR, -$2,000 exp)
  assert.equal(rec.overrideIntents.logged, 3);
  assert.equal(rec.overrideIntents.matched, 2);
  assert.equal(rec.overrideIntents.n, 2);
  assert.equal(rec.overrideIntents.wins, 0);
  assert.equal(rec.overrideIntents.losses, 2);
  assert.equal(rec.overrideIntents.winRate, 0);
  assert.equal(rec.overrideIntents.net, -4000);
  assert.equal(rec.overrideIntents.expectancy, -2000);

  // Edge delta clearly shows clean outperforming overrides
  assert.equal(rec.edgeDelta.expectancy, 7000);
  assert.equal(rec.edgeDelta.winRate, 100);
  assert.equal(rec.edgeDelta.net, 14000);

  // Verify exact day deltas & unmatched rows
  assert.equal(rec.matches[0].diffDays, 0);
  assert.equal(rec.matches[1].diffDays, 3);
  assert.equal(rec.matches[2].matched, false); // +4d excluded
  assert.equal(rec.matches[3].diffDays, 1);
  assert.equal(rec.matches[4].diffDays, 2);
  assert.equal(rec.matches[5].matched, false); // -1d excluded

  // Per-flag attribution tracks overridden rule costs
  assert.equal(rec.byFlagId.cooldown.matched, 1);
  assert.equal(rec.byFlagId.cooldown.net, -2500);
  assert.equal(rec.byFlagId.vehicle.matched, 1);
  assert.equal(rec.byFlagId.vehicle.net, -1500);
  assert.equal(rec.byFlagId.dna.logged, 1);
  assert.equal(rec.byFlagId.dna.matched, 0);
});

test("reconcileIntentsWithCampaigns avoids double-counting a single campaign across two nearby intents", () => {
  const intents = [
    { id: "early", ts: 1000, date: "2026-12-01", ticker: "NVDA", entry: 138, failedIds: ["tape_timing"] },
    { id: "sameDay", ts: 2000, date: "2026-12-02", ticker: "NVDA", entry: 140, failedIds: [] },
  ];
  const campaigns = [
    { id: "c1", t: "NVDA", m: "Dec", type: "L", cost: 40000, proc: 44000, entryDate: "2026-12-02", avgEntryPrice: 140.1 },
  ];
  const rec = reconcileIntentsWithCampaigns(intents, campaigns);
  assert.equal(rec.matchedCount, 1);
  assert.equal(rec.matches[0].matched, false);
  assert.equal(rec.matches[1].matched, true);
  assert.equal(rec.matches[1].diffDays, 0);
  assert.equal(rec.cleanIntents.net, 4000);
  assert.equal(rec.overrideIntents.matched, 0);
});
