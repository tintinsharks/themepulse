import test from "node:test";
import assert from "node:assert/strict";
import {
  computeIntradayProgression,
  formatCumulativeAgentMarkdown,
  isRegularMarketHours,
  upsertSessionSnapshot,
} from "../src/lead/intradayAgentMath.js";

test("isRegularMarketHours enforces 09:30–16:05 ET Mon–Fri and skips weekends/holidays", () => {
  // Dec 22, 2026 (Tue) in EST (UTC-5)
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
  spyChg,
  spyCr,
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
    etTime,
    ptTime: etTime,
    etMins,
    phaseId: "mid-morning",
    phaseLabel: "Mid-Morning Follow-Through",
    mode: "Live Intraday",
    indices: {
      SPY: { chg: spyChg, cr: spyCr, px: 600, maStatus: ">21/>50", belowMajor: false },
      QQQ: { chg: spyChg + 0.1, cr: spyCr, px: 520, maStatus: ">21/>50", belowMajor: false },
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

test("computeIntradayProgression tracks 15m deltas, persistent layers, building conviction, squatting traps, damage sirens & cross-day carryover", () => {
  const pass1 = makePass({
    etTime: "09:30",
    etMins: 570,
    spyChg: 0.55,
    spyCr: 82,
    gateScore: 68,
    damage: [{ ticker: "DMG1", chg: -4.2, zvr: 1.5, cr: 12 }],
    surgingLayers: [
      { key: "CYBER|Platforms", theme: "CYBER", name: "Platforms", medChg: 1.8, vsSpy: 1.25, green: 6, n: 7, avgZvr: 1.5, lyrRs: 96, roc2: 12, isReliefBounce: false, topMovers: ["S", "PANW"] },
      { key: "RETAIL|Apparel", theme: "RETAIL", name: "Apparel", medChg: 1.4, vsSpy: 0.85, green: 5, n: 6, avgZvr: 1.3, lyrRs: 72, roc2: 4, isReliefBounce: false, topMovers: ["ANF"] },
    ],
    trackedTickers: [
      { ticker: "S", theme: "CYBER", layer: "Platforms", px: 34.5, chg: 2.2, zvr: 1.4, cr: 78, rs: 98, dnaScore: 95, dnaTier: "A+", queues: ["DNA", "TML"] },
      { ticker: "TRAP", theme: "RETAIL", layer: "Apparel", px: 52.0, chg: 4.5, zvr: 0.9, cr: 84, rs: 91, dnaScore: null, dnaTier: null, queues: ["GoTo"] },
    ],
  });

  const pass2 = makePass({
    etTime: "09:45",
    etMins: 585,
    spyChg: 0.42,
    spyCr: 66,
    gateScore: 64,
    damage: [
      { ticker: "DMG1", chg: -4.8, zvr: 1.6, cr: 10 },
      { ticker: "DMG2", chg: -5.1, zvr: 1.8, cr: 8 },
    ],
    surgingLayers: [
      { key: "CYBER|Platforms", theme: "CYBER", name: "Platforms", medChg: 2.5, vsSpy: 2.08, green: 6, n: 7, avgZvr: 1.7, lyrRs: 96, roc2: 12, isReliefBounce: false, topMovers: ["S", "PANW"] },
    ],
    trackedTickers: [
      { ticker: "S", theme: "CYBER", layer: "Platforms", px: 35.1, chg: 3.6, zvr: 1.7, cr: 86, rs: 98, dnaScore: 95, dnaTier: "A+", queues: ["DNA", "TML"] },
      { ticker: "TRAP", theme: "RETAIL", layer: "Apparel", px: 50.8, chg: 2.0, zvr: 0.85, cr: 42, rs: 91, dnaScore: null, dnaTier: null, queues: ["GoTo"] },
    ],
  });

  const pass3 = makePass({
    etTime: "10:00",
    etMins: 600,
    spyChg: 0.15,
    spyCr: 40,
    gateScore: 52,
    damage: Array.from({ length: 8 }, (_, i) => ({ ticker: `DMG${i + 1}`, chg: -5.0, zvr: 1.7, cr: 10 })),
    surgingLayers: [
      { key: "CYBER|Platforms", theme: "CYBER", name: "Platforms", medChg: 3.1, vsSpy: 2.95, green: 7, n: 7, avgZvr: 2.0, lyrRs: 96, roc2: 12, isReliefBounce: false, topMovers: ["S", "PANW"] },
      { key: "AI INFRA|Memory", theme: "AI INFRA", name: "Memory", medChg: 2.2, vsSpy: 2.05, green: 5, n: 6, avgZvr: 1.6, lyrRs: 92, roc2: 18, isReliefBounce: false, topMovers: ["CVLT"] },
    ],
    trackedTickers: [
      { ticker: "S", theme: "CYBER", layer: "Platforms", px: 35.6, chg: 4.8, zvr: 2.1, cr: 92, rs: 98, dnaScore: 95, dnaTier: "A+", pivotState: "TRIGGERED", pivotEntry: 34.8, pivotStop: 34.4, pivotRiskPct: 1.1, orh: true, queues: ["DNA", "TML", "30m-TRIGGERED"] },
      { ticker: "TRAP", theme: "RETAIL", layer: "Apparel", px: 49.9, chg: 0.6, zvr: 0.8, cr: 18, rs: 91, dnaScore: null, dnaTier: null, queues: ["GoTo"] },
      { ticker: "CVLT", theme: "AI INFRA", layer: "Memory", px: 192.0, chg: 3.9, zvr: 1.8, cr: 88, rs: 94, dnaScore: 95, dnaTier: "A+", queues: ["DNA"] },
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

  const prog = computeIntradayProgression([pass1, pass2], pass3, prevDayClose);

  assert.equal(prog.passNumber, 3);
  assert.equal(prog.elapsedMins, 30);
  assert.equal(prog.tapeTrajectory.SPY.trend, "REVERSING");
  assert.equal(prog.riskDelta.damageSiren, true);
  assert.equal(prog.riskDelta.dDamage15m, 6);
  assert.equal(prog.riskDelta.newlyDamaged.length, 6);

  // Layer evolution: CYBER|Platforms has 3-pass streak, AI INFRA|Memory is newly surging
  assert.equal(prog.layerProgression.persistentLeaders[0].key, "CYBER|Platforms");
  assert.equal(prog.layerProgression.persistentLeaders[0].streak, 3);
  assert.equal(prog.layerProgression.newlySurging[0].key, "AI INFRA|Memory");

  // Ticker evolution: S is building conviction, CVLT is newly triggered, TRAP is caught squatting
  assert.equal(prog.tickerProgression.buildingConviction[0].ticker, "S");
  assert.equal(prog.tickerProgression.buildingConviction[0].appearances, 3);
  assert.equal(prog.tickerProgression.newTriggers[0].ticker, "CVLT");
  assert.equal(prog.tickerProgression.squattingTraps[0].ticker, "TRAP");

  // Cross-day carryover: S follows through, TRAP fades on Day 2
  assert.equal(prog.crossDayCarryover.followThrough[0].ticker, "S");
  assert.equal(prog.crossDayCarryover.day2Fades[0].ticker, "TRAP");

  // Markdown formatter produces all cumulative sections cleanly
  const md = formatCumulativeAgentMarkdown({
    current: pass3,
    progression: prog,
    history: [pass1, pass2],
    deskNotes: [{ etTime: "09:45", text: "Cyber holding relative strength while SPY softens." }],
  });
  assert.match(md, /Pass #3/);
  assert.match(md, /LEADER DAMAGE SIREN/);
  assert.match(md, /Persistent Leadership Layers/);
  assert.match(md, /Building Conviction/);
  assert.match(md, /Squatting \/ Fading Traps/);
  assert.match(md, /Carryover vs\. Prior Close/);
  assert.match(md, /Prior Desk Notes/);

  // Idempotent upsert deduplicates same-minute runs
  const j1 = upsertSessionSnapshot({ date: "2026-12-22", passes: [pass1] }, pass2);
  assert.equal(j1.passCount, 2);
  const j2 = upsertSessionSnapshot(j1, { ...pass2, marketGate: { ...pass2.marketGate, score: 65 } });
  assert.equal(j2.passCount, 2);
  assert.equal(j2.passes[1].marketGate.score, 65);
});
