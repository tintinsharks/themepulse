import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_GOTO_PRESET,
  TODAYS_BEST_PRESET,
  buildGoToBriefingAnalysis,
  buildPresetScreensDigest,
  detectCatalystDrivers,
  filterGoToCandidates,
  isRowMechanicalLockIn,
} from "../src/lead/gotoAnalysis.js";
import { buildEmailHtml, buildMarkdown } from "../scripts/zanger-briefing.mjs";

test("filterGoToCandidates enforces Go-To default quality gates and theme exclusions", () => {
  const sample = [
    // Valid Cyber leader
    { ticker: "RPD", theme: "Cyber", layer: "Threat Operations", off52: -11, isFresh: true, avgDollarVol: 35e6, adr: 8.5, chg: 7.2, zvr: 3.2, cr: 97, rs: 93 },
    // Excluded theme (Utilities)
    { ticker: "NEE", theme: "Utilities", layer: "Power", off52: -4, isFresh: true, avgDollarVol: 250e6, adr: 4.0, chg: 3.0, zvr: 2.0, cr: 90, rs: 85 },
    // Healthcare excluded
    { ticker: "VRTX", theme: "Healthcare", layer: "Biotech", off52: -2, isFresh: true, avgDollarVol: 400e6, adr: 4.2, chg: 4.0, zvr: 2.0, cr: 88, rs: 88 },
    // Too thin (<$20M)
    { ticker: "THIN", theme: "Software", layer: "SaaS", off52: -5, isFresh: true, avgDollarVol: 8e6, adr: 6.0, chg: 6.0, zvr: 2.5, cr: 95, rs: 90 },
    // Slow ADR (<3.5%)
    { ticker: "SLOW", theme: "Software", layer: "Enterprise", off52: -3, isFresh: true, avgDollarVol: 500e6, adr: 1.8, chg: 1.5, zvr: 2.0, cr: 85, rs: 82 },
    // Extended (not fresh)
    { ticker: "EXT", theme: "Software", layer: "Cloud", off52: -1, isFresh: false, avgDollarVol: 100e6, adr: 6.0, chg: 5.0, zvr: 2.2, cr: 92, rs: 95 },
  ];

  const out = filterGoToCandidates(sample, { preset: DEFAULT_GOTO_PRESET });
  assert.deepEqual(out.map((r) => r.ticker), ["RPD"]);
});

test("buildGoToBriefingAnalysis ranks descending by grade, groups theme clusters, and synthesizes 'Why?'", () => {
  const now = new Date("2026-11-27T16:05:00-05:00");
  const allScored = [
    { ticker: "RPD", theme: "Cyber", layer: "Threat Operations", layerStatus: "lead", off52: -11, isFresh: true, emaStack: true, ppCount: 3, avgDollarVol: 35e6, adr: 8.5, chg: 7.2, fromOpen: 5.1, zvr: 3.2, cr: 97, rs: 93, breakoutTypes: ["ZANGER", "SB4%", "QMAG"], isBreakout: true, qualifiesZanger: true },
    { ticker: "S", theme: "Cyber", layer: "Platform + Endpoint", layerStatus: "lead", off52: -9, isFresh: true, emaStack: true, ppCount: 2, avgDollarVol: 250e6, adr: 6.2, chg: 5.0, fromOpen: 3.5, zvr: 2.1, cr: 96, rs: 92, breakoutTypes: ["ZANGER", "SB4%"], isBreakout: true, qualifiesZanger: true },
    { ticker: "QLYS", theme: "Cyber", layer: "Platform + Endpoint", layerStatus: "lead", off52: -8, isFresh: true, emaStack: true, ppCount: 2, avgDollarVol: 160e6, adr: 7.4, chg: 4.8, fromOpen: 3.0, zvr: 1.7, cr: 93, rs: 91, breakoutTypes: ["SB4%"], isBreakout: true, qualifiesZanger: true },
    { ticker: "MTCH", theme: "Internet", layer: "Streaming / Media", layerStatus: "lag", off52: -10, isFresh: true, emaStack: false, ppCount: 1, avgDollarVol: 155e6, adr: 3.6, chg: 3.5, fromOpen: 2.0, zvr: 4.5, cr: 82, rs: 74, breakoutTypes: ["SB$"], isBreakout: true, qualifiesZanger: true },
    { ticker: "PENN", theme: "Internet", layer: "Streaming / Media", layerStatus: "lag", off52: -12, isFresh: true, emaStack: true, ppCount: 0, avgDollarVol: 60e6, adr: 4.5, chg: -1.2, fromOpen: -1.5, zvr: 1.1, cr: 30, rs: 80, breakoutTypes: [], isBreakout: false, qualifiesZanger: false },
  ];

  const headlines = new Map([
    ["RPD", [{ title: "Rapid7 beats estimates and raises guidance on strong AI security demand", source: "Finviz", date: "Nov-26-26" }]],
    ["S", [{ title: "SentinelOne upgraded to Outperform after ransomware deal wins", source: "Benzinga", date: "Nov-27-26" }]],
    ["MTCH", [{ title: "Stale Q1 earnings blurb from months ago", source: "SeekingAlpha", date: "May-01-26" }]],
  ]);

  const analysis = buildGoToBriefingAnalysis({
    allScored,
    preset: DEFAULT_GOTO_PRESET,
    layers: [{ theme: "Cyber", name: "Platform + Endpoint", st: "lead", now: 92, w1: 86 }],
    themes: [{ theme: "Cyber", st: "lead", now: 92, w1: 86 }],
    headlines,
    now,
  });

  assert.equal(analysis.totalMatched, 5);
  assert.equal(analysis.leaders[0].ticker, "RPD");
  assert.equal(analysis.leaders[0].grade, "A+");
  // Descending grade/score order
  for (let i = 1; i < analysis.leaders.length; i++) {
    assert.ok(analysis.leaders[i - 1].aPlusScore >= analysis.leaders[i].aPlusScore);
  }
  // Cyber cluster leads with 3 A+/A names and detects fresh catalyst drivers
  const cyber = analysis.themeClusters[0];
  assert.equal(cyber.theme, "Cyber");
  assert.equal(cyber.count, 3);
  assert.equal(cyber.aPlusACount, 3);
  assert.match(cyber.why, /Platform \+ Endpoint \(2\)/);
  assert.match(cyber.why, /Leading rotation/i);
  assert.match(cyber.why, /earnings beats|analyst upgrades|AI \/ cloud \/ security demand/i);
  assert.equal(cyber.catalysts.length, 2);

  // Stale May headline on MTCH should be filtered out by <=14d freshness check
  const internet = analysis.themeClusters.find((c) => c.theme === "Internet");
  assert.equal(internet.catalysts.length, 0);

  // External AI narrative override works cleanly
  const withAi = buildGoToBriefingAnalysis({
    allScored,
    preset: DEFAULT_GOTO_PRESET,
    externalWhyByTheme: { Cyber: "AI custom synthesis: enterprise zero-trust budget flush." },
    now,
  });
  assert.equal(withAi.themeClusters[0].aiWhy, "AI custom synthesis: enterprise zero-trust budget flush.");

  // Appended to intraday/close Markdown & Email HTML, omitted for premarket
  const baseCtx = {
    stamp: { date: "2026-11-27", hhmm: "1605", hours: 16, minutes: 5, pretty: "Fri Nov 27 · 4:05 PM ET" },
    mode: "Test",
    clock: { session: "2026-11-27", rth: false },
    pipelineDate: "2026-11-27",
    leadingLayers: [],
    emergingLayers: [],
    zangerMovers: [],
    themeLeaders: [],
    headlines,
    market: {},
    goToAnalysis: analysis,
  };
  const closeMd = buildMarkdown({ ...baseCtx, phase: { id: "close", label: "CLOSING BELL WRAP", subtitle: "", accent: "#38bdf8" } });
  assert.match(closeMd, /Go-To Screen — Leading Tickers by Grade & Theme Clusters/);
  assert.match(closeMd, /\*\*Cyber \(3 names/);

  const closeHtml = buildEmailHtml({ ...baseCtx, phase: { id: "close", label: "CLOSING BELL WRAP", subtitle: "", accent: "#38bdf8" } });
  assert.match(closeHtml, /Go-To Screen: Theme Clusters &amp; Leading Tickers/);
  assert.match(closeHtml, /Open Go-To Screen/);
  assert.ok(
    closeHtml.indexOf("Go-To Screen: Theme Clusters") < closeHtml.indexOf("Breakouts &amp; Volume Movers"),
    "Go-To Screen should appear above Breakouts & Volume Movers"
  );

  const preMd = buildMarkdown({ ...baseCtx, phase: { id: "premarket", label: "PRE-MARKET BRIEF", subtitle: "", accent: "#fbbf24" } });
  assert.doesNotMatch(preMd, /Go-To Screen — Leading Tickers by Grade/);

  assert.ok(detectCatalystDrivers(["Company beats by $0.10 and raises guidance"]).includes("earnings beats"));
});

test("buildPresetScreensDigest evaluates tuned Pullback, Early, and Tight Bases presets and renders in email/markdown", () => {
  const now = new Date("2026-12-01T15:30:00-05:00");
  const stockMap = {
    PBK: { close: 42, above_50ma: true, sma20_pct: 0.7, off_52w_high: -14, pullback_vol_ratio: 0.85, avg_dollar_vol_raw: 90e6, touch_8w: 1 },
    PBHI: { close: 50, above_50ma: true, sma20_pct: 2.5, off_52w_high: -8, pullback_vol_ratio: 0.9, avg_dollar_vol_raw: 90e6 },
    ERLY: { close: 88, above_50ma: true, sma20_pct: 3.1, off_52w_high: -6, ema_stack: true, avg_dollar_vol_raw: 180e6 },
    CHASE: { close: 110, above_50ma: true, sma20_pct: 3.0, off_52w_high: -4, ema_stack: true, avg_dollar_vol_raw: 180e6 },
    COIL: { close: 64, above_50ma: true, sma20_pct: 2.2, off_52w_high: -5, ema_stack: true, two_day_tight: 1, avg_dollar_vol_raw: 120e6 },
  };
  const allScored = [
    // Valid Pullback (+0.7% vs 20d SMA now qualifies under <= 1.0% tune; RS 87, ADR 4.2%)
    { ticker: "PBK", inCoreBase: true, theme: "Retail", layer: "Specialty", price: 42, off52: -14, sma20Pct: 0.7, isFresh: false, emaStack: false, avgDollarVol: 90e6, adr: 4.2, chg: 0.4, fromOpen: 0.2, zvr: 0.9, cr: 62, rs: 87 },
    // Too far above 20d (+2.5%) for Pullback
    { ticker: "PBHI", inCoreBase: true, theme: "Retail", layer: "Specialty", price: 50, off52: -8, sma20Pct: 2.5, isFresh: true, emaStack: false, avgDollarVol: 90e6, adr: 4.5, chg: -0.5, fromOpen: -0.4, zvr: 0.9, cr: 45, rs: 89 },
    // Valid Early wake-up (RS 90, ADR 4.8%, green +2.1%, <= 1.15x ADR)
    { ticker: "ERLY", inCoreBase: true, theme: "Software", layer: "Cloud", price: 88, off52: -6, sma20Pct: 3.1, isFresh: true, emaStack: true, avgDollarVol: 180e6, adr: 4.8, chg: 2.1, fromOpen: 1.6, zvr: 1.4, cr: 82, rs: 90 },
    // Chased (+8.5% > 1.15x 4.5% ADR) -> excluded from Early
    { ticker: "CHASE", inCoreBase: true, theme: "Software", layer: "Cloud", price: 110, off52: -4, sma20Pct: 3.0, isFresh: true, emaStack: true, avgDollarVol: 180e6, adr: 4.5, chg: 8.5, fromOpen: 6.0, zvr: 2.8, cr: 94, rs: 95 },
    // Valid Tight Base (2DT, RS 84, ADR 4.0%, Fresh + EMA + <=15% 52wH)
    { ticker: "COIL", inCoreBase: true, theme: "AI Infra", layer: "Networking", price: 64, off52: -5, sma20Pct: 2.2, isFresh: true, emaStack: true, avgDollarVol: 120e6, adr: 4.0, chg: -0.3, fromOpen: -0.2, zvr: 0.8, cr: 55, rs: 84 },
  ];

  const digest = buildPresetScreensDigest({ allScored, stockMap, now });
  assert.deepEqual(digest.pullback.picks.map((p) => p.ticker), ["PBK"]);
  assert.ok(digest.pullback.picks[0].tags.includes("8W"));
  assert.deepEqual(digest.early.picks.map((p) => p.ticker), ["ERLY"]);
  assert.deepEqual(digest.tightBases.picks.map((p) => p.ticker), ["COIL"]);
  assert.ok(digest.tightBases.picks[0].tags.includes("2DT"));

  const baseCtx = {
    stamp: { date: "2026-12-01", hhmm: "1005", hours: 10, minutes: 5, pretty: "Tue Dec 1 · 10:05 AM ET" },
    mode: "Test",
    clock: { session: "2026-12-01", rth: true },
    pipelineDate: "2026-12-01",
    leadingLayers: [],
    emergingLayers: [],
    zangerMovers: [],
    themeLeaders: [],
    headlines: new Map(),
    market: {},
    presetScreens: digest,
  };

  const openHtml = buildEmailHtml({ ...baseCtx, phase: { id: "open", label: "OPENING BELL BRIEF", subtitle: "", accent: "#22c55e" } });
  assert.match(openHtml, /Screen Presets/);
  assert.match(openHtml, /\?view=brief&preset=pullback/);
  assert.match(openHtml, /\?view=brief&preset=early/);
  assert.match(openHtml, /\?view=brief&preset=tight/);
  assert.match(openHtml, /PBK/);
  assert.match(openHtml, /ERLY/);
  assert.match(openHtml, /COIL/);

  const preHtml = buildEmailHtml({ ...baseCtx, phase: { id: "premarket", label: "PRE-MARKET BRIEF", subtitle: "", accent: "#fbbf24" } });
  assert.match(preHtml, /Pullback \(50d\/8w Leaders\)/);
  assert.match(preHtml, /Tight Bases \(2-Day Tight Coils\)/);
  assert.doesNotMatch(preHtml, /Early \(Coiled Wake-Ups\)/);

  const openMd = buildMarkdown({ ...baseCtx, phase: { id: "open", label: "OPENING BELL BRIEF", subtitle: "", accent: "#22c55e" } });
  assert.match(openMd, /## Screen Presets — Pullback · Early · Tight Bases/);
  assert.match(openMd, /\*\*Pullback\*\*: `PBK`/);
  assert.match(openMd, /\*\*Tight Bases \(2DT\)\*\*: `COIL`/);
});

test("TODAYS_BEST_PRESET & isRowMechanicalLockIn enforce all 5 mechanical gates while passing strong uptrend and rotation breakouts", () => {
  const sample = [
    // Rotation breakout (2+ tags, CR 99%, ZVR 1.6x, +11.1%, RS 93) — MUST PASS
    { ticker: "MU", isBreakout: true, breakoutTypes: ["SB4%", "SB$", "QMAG"], avgDollarVol: 24e9, adr: 7.3, zvr: 1.6, rs: 93, off52: -22, chg: 11.1, cr: 99, theme: "AI Infra" },
    // Clean uptrend leader breakout (single ZANGER tag still passes!) — MUST PASS
    { ticker: "PRCH", isBreakout: true, breakoutTypes: ["ZANGER"], avgDollarVol: 45e6, adr: 5.3, zvr: 2.5, rs: 98, off52: -6, chg: 3.2, cr: 91, theme: "Software" },
    // Squat (CR < 75%) — MUST EXCLUDE
    { ticker: "SQUAT", isBreakout: true, breakoutTypes: ["SB4%", "SB$"], avgDollarVol: 60e6, adr: 5.0, zvr: 2.0, rs: 92, off52: -5, chg: 5.0, cr: 62, theme: "Software" },
    // Opening climax blowoff (ZVR > 8x, e.g. NAVN 19.7x) — MUST EXCLUDE
    { ticker: "CLIMAX", isBreakout: true, breakoutTypes: ["ZANGER", "SB4%", "SB$", "QMAG"], avgDollarVol: 93e6, adr: 8.0, zvr: 12.3, rs: 98, off52: -2, chg: 19.4, cr: 82, theme: "Software" },
    // Small pop (Chg < 3%) — MUST EXCLUDE
    { ticker: "SMALL", isBreakout: true, breakoutTypes: ["SB$", "QMAG"], avgDollarVol: 80e6, adr: 4.5, zvr: 2.0, rs: 90, off52: -4, chg: 2.1, cr: 90, theme: "Consumer" },
    // Single non-Zanger/QMAG tag (SB$ only) — MUST EXCLUDE
    { ticker: "ONE_TAG", isBreakout: true, breakoutTypes: ["SB$"], avgDollarVol: 90e6, adr: 4.5, zvr: 2.0, rs: 88, off52: -5, chg: 3.8, cr: 92, theme: "Consumer" },
    // Non-breakout red leader — MUST EXCLUDE
    { ticker: "RPD", isBreakout: false, breakoutTypes: [], avgDollarVol: 45e6, adr: 6.0, zvr: 3.3, rs: 96, off52: -10, chg: -12.9, cr: 5, theme: "Cyber" },
    // Oversold dead-cat bounce with RS < 50 — MUST EXCLUDE
    { ticker: "BTDR", isBreakout: true, breakoutTypes: ["SB4%", "SB$"], avgDollarVol: 51e6, adr: 15.7, zvr: 1.4, rs: 12, off52: -60, chg: 22.0, cr: 97, theme: "Fintech" },
    // Weak volume breakout (ZVR < 1.3) — MUST EXCLUDE
    { ticker: "WEAKV", isBreakout: true, breakoutTypes: ["SB4%", "SB$"], avgDollarVol: 80e6, adr: 4.5, zvr: 1.1, rs: 88, off52: -5, chg: 4.1, cr: 85, theme: "Software" },
    // Illiquid breakout (<$20M) — MUST EXCLUDE
    { ticker: "THIN", isBreakout: true, breakoutTypes: ["SB4%", "SB$"], avgDollarVol: 8e6, adr: 6.0, zvr: 2.4, rs: 91, off52: -4, chg: 8.0, cr: 92, theme: "Software" },
  ];

  assert.equal(isRowMechanicalLockIn(sample[0]), true);
  assert.equal(isRowMechanicalLockIn(sample[1]), true);
  assert.equal(isRowMechanicalLockIn(sample[2]), false);
  assert.equal(isRowMechanicalLockIn(sample[3]), false);
  assert.equal(isRowMechanicalLockIn(sample[4]), false);
  assert.equal(isRowMechanicalLockIn(sample[5]), false);

  const hits = filterGoToCandidates(sample, { preset: TODAYS_BEST_PRESET });
  assert.deepEqual(hits.map((r) => r.ticker), ["MU", "PRCH"]);
  assert.equal(TODAYS_BEST_PRESET.onlyLockIn, true);
  assert.deepEqual(TODAYS_BEST_PRESET.defaultSort, { k: "aplus", d: -1 });
});

