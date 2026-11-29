import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  collectEpLiveCandidates,
  evaluateDay0EpBgu,
  evaluatePegDeFlags,
  indexEarningsMovers,
} from "../src/lead/epBguMath.js";

function makeStock(ticker, overrides = {}) {
  return {
    ticker,
    close: 50,
    price: 50,
    adr20: 4.5,
    avg_dollar_vol_raw: 120e6,
    avg_volume_raw: 2.4e6,
    rel_volume: 1.1,
    change_pct: 1.0,
    cr_pct: 70,
    rs_rank: 92,
    day_low: 49,
    ...overrides,
  };
}

test("evaluateDay0EpBgu classifies live EP vs BGU, computes LOD risk, and filters fades/illiquid/pinned", () => {
  const stockMap = {
    NVDA: makeStock("NVDA", { adr20: 5.0, rs_rank: 96, avg_er_move: 8.5, _newsPipe: [{ title: "Beats EPS & raises guide" }] }),
    CRDO: makeStock("CRDO", { adr20: 6.0, rs_rank: 94 }),
    EXTD: makeStock("EXTD", { adr20: 4.0, rs_rank: 91 }),
    FADE: makeStock("FADE", { adr20: 4.0, rs_rank: 88 }),
    LOWV: makeStock("LOWV", { adr20: 4.0, rs_rank: 90 }),
    TINY: makeStock("TINY", { avg_dollar_vol_raw: 5e6, avg_volume_raw: 100e3 }),
    PINN: makeStock("PINN", { adr20: 0.4, adr5: 0.3, rel_volume: 4.0 }), // buyout-pinned
  };

  const quotes = new Map([
    // Textbook EP: +12.5% gap, 3.4x ZVR, tight 4.5% LOD risk (<= 8%) -> ACTIONABLE EP
    ["NVDA", { rthPrice: 112.5, open: 112.5, previousClose: 100, dayLow: 107.4, dayHigh: 114.0, change: 12.5, volume: 12e6 }],
    // Textbook BGU: +5.2% gap (>= max(4, 0.75*6=4.5)), 2.0x ZVR, holding near high -> ACTIONABLE BGU
    ["CRDO", { rthPrice: 53.0, open: 52.6, previousClose: 50, dayLow: 51.0, dayHigh: 53.4, change: 6.0, volume: 5e6 }],
    // Extended off LOD: +10% gap, 3.0x ZVR, 12% risk to LOD (> max(8, 1.25*4)=8) -> WAIT 30m
    ["EXTD", { rthPrice: 55.0, open: 55.0, previousClose: 50, dayLow: 48.4, dayHigh: 55.5, change: 10.0, volume: 6e6 }],
    // Fading gap: CR = (50.2 - 50.0) / (55.0 - 50.0) = 4% < 50% -> rejected
    ["FADE", { rthPrice: 50.2, open: 54.0, previousClose: 50, dayLow: 50.0, dayHigh: 55.0, change: 0.4, volume: 8e6 }],
    // Low volume: ZVR 1.1x < 1.5x -> rejected
    ["LOWV", { rthPrice: 54.0, open: 53.5, previousClose: 50, dayLow: 52.5, dayHigh: 54.2, change: 8.0, volume: 2e6 }],
    // Illiquid -> rejected
    ["TINY", { rthPrice: 55.0, open: 55.0, previousClose: 50, dayLow: 53.0, dayHigh: 55.5, change: 10.0, volume: 2e5 }],
    // Buyout-pinned -> rejected
    ["PINN", { rthPrice: 55.0, open: 55.0, previousClose: 50, dayLow: 54.8, dayHigh: 55.1, change: 10.0, volume: 9e6 }],
  ]);

  const zvrMap = { NVDA: 3.4, CRDO: 2.0, EXTD: 3.0, FADE: 3.5, LOWV: 1.1, TINY: 4.0, PINN: 4.0 };
  const rows = evaluateDay0EpBgu({
    stockMap,
    quotes,
    historicalEarningsMovers: [
      { ticker: "NVDA", days_ago: 0, ep_quality_label: "GENUINE", magna_score: 5, genuine_ep: true },
    ],
    zvrOf: (s) => zvrMap[s.ticker],
  });

  assert.deepEqual(rows.map((r) => r.t), ["NVDA", "CRDO", "EXTD"]);
  assert.equal(rows[0].kind, "EP");
  assert.equal(rows[0].status, "ACTIONABLE");
  assert.equal(rows[0].stop, 107.4);
  assert.equal(rows[0].genuineEp, true);
  assert.ok(rows[0].riskPct > 4 && rows[0].riskPct < 5);

  assert.equal(rows[1].kind, "BGU");
  assert.equal(rows[1].status, "ACTIONABLE");

  assert.equal(rows[2].kind, "EP");
  assert.equal(rows[2].status, "WAIT 30m");
  assert.equal(rows[2].actionable, false);
});

test("evaluateDay0EpBgu falls back to fresh pipeline ep_signals (days_ago <= 1) off-hours", () => {
  const stockMap = {
    HPQ: makeStock("HPQ", { close: 31.15, day_low: 29.8, cr_pct: 78, rel_volume: 2.8, change_pct: 11.5 }),
    OLD: makeStock("OLD", { close: 40, day_low: 38, cr_pct: 80, rel_volume: 3.0, change_pct: 9.0 }),
  };
  const rows = evaluateDay0EpBgu({
    stockMap,
    quotes: new Map(),
    epSignals: [
      { ticker: "HPQ", days_ago: 0, gap_pct: 9.2, change_pct: 11.5, vol_ratio: 2.8, close_range: 78 },
      { ticker: "OLD", days_ago: 4, gap_pct: 12.0, change_pct: 12.0, vol_ratio: 3.5, close_range: 85 },
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].t, "HPQ");
  assert.equal(rows[0].isLiveGap, false);
  assert.equal(rows[0].kind, "EP");
});

test("evaluatePegDeFlags pins DE READY first, merges peg_setups + ep_signals, and enforces hold/contraction gates", () => {
  const stockMap = {
    AMTM: makeStock("AMTM", { close: 25.2, day_low: 24.5, rs_rank: 89 }),
    BRZE: makeStock("BRZE", { close: 46.5, day_low: 45.8, rs_rank: 95 }),
    HPQ: makeStock("HPQ", { close: 31.15, day_low: 30.1, rs_rank: 84 }),
    FADE: makeStock("FADE", { close: 20.0, day_low: 19.2, rs_rank: 80 }),
    DEEP: makeStock("DEEP", { close: 30.0, day_low: 29.0, rs_rank: 85 }),
  };

  const rows = evaluatePegDeFlags({
    stockMap,
    quotes: new Map([["AMTM", { rthPrice: 25.3, change: 1.4, dayLow: 24.7 }]]),
    pegSetups: [
      {
        ticker: "BRZE",
        pattern: "Flat Top Squeeze",
        score: 208.3,
        gap_pct: 51.6,
        gap_date: "2026-10-20",
        days_since: 20,
        retracement: 2.0,
        vol_contraction: 0.09,
        gap_hold: 5,
        gap_hold_label: "HELD",
        held_gap: true,
        vol_ratio: 25.6,
      },
      // Failed gap hold -> rejected
      {
        ticker: "FADE",
        pattern: "PEG Base",
        score: 90,
        gap_pct: 15,
        days_since: 8,
        retracement: 25,
        vol_contraction: 0.4,
        gap_hold: 1,
        gap_hold_label: "FADING",
        held_gap: false,
      },
      // Deep retracement (>50%) -> rejected
      {
        ticker: "DEEP",
        pattern: "PEG Base",
        score: 120,
        gap_pct: 14,
        days_since: 10,
        retracement: 62,
        vol_contraction: 0.3,
        gap_hold: 4,
        gap_hold_label: "HELD",
        held_gap: true,
      },
    ],
    epSignals: [
      {
        ticker: "AMTM",
        date: "2026-11-24",
        days_ago: 3,
        gap_pct: 13.9,
        vol_ratio: 5.2,
        consol: {
          days_since: 2,
          pullback_pct: -2.1,
          vol_contraction: 0.35,
          held_gap: true,
          gap_hold_score: 4,
          gap_hold_label: "BASING",
          de_ready: true,
          de_trigger: 25.57,
        },
      },
      {
        ticker: "HPQ",
        date: "2026-11-25",
        days_ago: 2,
        gap_pct: 7.2,
        vol_ratio: 2.8,
        consol: {
          days_since: 1,
          pullback_pct: -3.5,
          vol_contraction: 0.32,
          held_gap: true,
          gap_hold_score: 4,
          gap_hold_label: "HELD",
          de_ready: false,
        },
      },
    ],
    historicalEarningsMovers: [
      { ticker: "BRZE", days_ago: 20, ep_quality_label: "ELITE", magna_score: 4, genuine_ep: true },
    ],
  });

  assert.deepEqual(rows.map((r) => r.t), ["AMTM", "BRZE", "HPQ"]);
  assert.equal(rows[0].deReady, true);
  assert.equal(rows[0].pattern, "DE READY");
  assert.equal(rows[0].deTrigger, 25.57);
  assert.ok(rows[0].distToTriggerPct < 0 && rows[0].distToTriggerPct > -2);
  assert.equal(rows[1].pattern, "Flat Top");
  assert.equal(rows[1].epQuality, "ELITE");
  assert.equal(rows[2].pattern, "EP Flag");
});

test("indexEarningsMovers keeps freshest / highest-quality row and collectEpLiveCandidates filters liquid names", () => {
  const hem = indexEarningsMovers([
    { ticker: "KT", days_ago: 1, ep_quality_label: "DECENT" },
    { ticker: "KT", days_ago: 1, ep_quality_label: "STRONG" },
    { ticker: "KT", days_ago: 5, ep_quality_label: "GENUINE" },
  ]);
  assert.equal(hem.get("KT").ep_quality_label, "STRONG");

  const stockMap = {
    BRZE: makeStock("BRZE"),
    ER0: makeStock("ER0", { earnings_days: 0 }),
    ILLIQ: makeStock("ILLIQ", { avg_dollar_vol_raw: 2e6, avg_volume_raw: 40e3, earnings_days: 0 }),
  };
  const cands = collectEpLiveCandidates({
    stockMap,
    pegSetups: [{ ticker: "BRZE", days_since: 12 }],
  });
  assert.deepEqual(cands.sort(), ["BRZE", "ER0"]);
});

test("recent last_earnings_surprise_date (within 14d) triggers hasFreshEr for EP classification and live candidate collection", () => {
  const isoDaysAgo = (days) => {
    const d = new Date(Date.now() - days * 86400000);
    return d.toISOString().slice(0, 10);
  };
  const stockMap = {
    FRESH: makeStock("FRESH", { adr20: 4.0, rs_rank: 92, last_earnings_surprise_date: isoDaysAgo(2) }),
    STALE: makeStock("STALE", { adr20: 4.0, rs_rank: 92, last_earnings_surprise_date: isoDaysAgo(30) }),
  };

  // Gap >= 8% with ZVR 1.8x (< 2.5x) and no news/hem: only hasFreshEr promotes BGU -> EP
  const quotes = new Map([
    ["FRESH", { rthPrice: 55.0, open: 54.5, previousClose: 50, dayLow: 53.5, dayHigh: 55.5, change: 10.0, volume: 4e6 }],
    ["STALE", { rthPrice: 55.0, open: 54.5, previousClose: 50, dayLow: 53.5, dayHigh: 55.5, change: 10.0, volume: 4e6 }],
  ]);
  const rows = evaluateDay0EpBgu({
    stockMap,
    quotes,
    zvrOf: () => 1.8,
  });
  const byTicker = new Map(rows.map((r) => [r.t, r]));
  assert.equal(byTicker.get("FRESH")?.kind, "EP");
  assert.match(byTicker.get("FRESH")?.catalystTip || "", /Fresh ER catalyst/);
  assert.equal(byTicker.get("STALE")?.kind, "BGU");
  assert.doesNotMatch(byTicker.get("STALE")?.catalystTip || "", /Fresh ER catalyst/);

  // collectEpLiveCandidates includes recent ER reporter (within 14d) without pegSetups/epSignals/news
  const cands = collectEpLiveCandidates({ stockMap });
  assert.deepEqual(cands, ["FRESH"]);
});

test("real dashboard_data.json produces liquid PEG/DE setups without throwing", () => {
  const p = path.resolve("public/dashboard_data.json");
  if (!fs.existsSync(p)) return;
  const d = JSON.parse(fs.readFileSync(p, "utf8"));
  const stockMap = {};
  for (const s of d.stocks || []) if (s.ticker) stockMap[s.ticker] = s;
  const pegRows = evaluatePegDeFlags({
    stockMap,
    pegSetups: d.peg_setups || [],
    epSignals: d.ep_signals || [],
    historicalEarningsMovers: d.historical_earnings_movers || [],
  });
  assert.ok(pegRows.length > 10, `expected >10 liquid PEG/DE setups, got ${pegRows.length}`);
  // DE READY rows must be pinned before non-DE rows
  const firstNonDe = pegRows.findIndex((r) => !r.deReady);
  if (firstNonDe > 0) {
    assert.ok(pegRows.slice(firstNonDe).every((r) => !r.deReady));
  }
});
