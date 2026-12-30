import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCalmSurfaceModel,
  calmCellColor,
  evaluateCampaignOnStrikes,
  evaluateSurfaceSelection,
  quantizeEqualizer,
  resolveRealizedVol,
} from "../src/lead/calmSurfaceMath.js";

const SAMPLE_SURFACE = {
  strikes: [215, 225, 235, 245, 260, 275, 290, 305, 320],
  rows: [
    {
      unix: 1799452800,
      date: "2027-01-08",
      dte: 10,
      isMonthly: false,
      atmIv: 0.44,
      cells: [
        { k: 215, p: { mid: 0.35, iv: 0.56, d: -0.04, t: -0.05, v: 0.05 }, c: null },
        { k: 225, p: { mid: 0.72, iv: 0.52, d: -0.08, t: -0.08, v: 0.09 }, c: null },
        { k: 235, p: { mid: 1.55, iv: 0.49, d: -0.15, t: -0.12, v: 0.14 }, c: null },
        { k: 245, p: { mid: 3.15, iv: 0.46, d: -0.26, t: -0.16, v: 0.19 }, c: null },
        { k: 260, p: { mid: 8.10, iv: 0.44, d: -0.47, t: -0.19, v: 0.24 }, c: { mid: 9.20, iv: 0.44, d: 0.53, t: -0.20, v: 0.24 } },
        { k: 275, p: null, c: { mid: 3.80, iv: 0.44, d: 0.31, t: -0.17, v: 0.20 } },
        { k: 290, p: null, c: { mid: 1.35, iv: 0.45, d: 0.14, t: -0.11, v: 0.13 } },
        { k: 305, p: null, c: { mid: 0.45, iv: 0.47, d: 0.06, t: -0.06, v: 0.06 } },
        { k: 320, p: null, c: { mid: 0.18, iv: 0.49, d: 0.02, t: -0.03, v: 0.03 } },
      ],
    },
    {
      unix: 1800662400,
      date: "2027-01-22",
      dte: 24,
      isMonthly: true,
      atmIv: 0.48,
      cells: [
        { k: 215, p: { mid: 1.16, iv: 0.58, d: -0.06, t: -0.05, v: 0.08 }, c: null },
        { k: 225, p: { mid: 2.15, iv: 0.55, d: -0.11, t: -0.07, v: 0.13 }, c: null },
        { k: 235, p: { mid: 3.89, iv: 0.52, d: -0.19, t: -0.10, v: 0.19 }, c: null },
        { k: 245, p: { mid: 6.40, iv: 0.50, d: -0.29, t: -0.12, v: 0.24 }, c: null },
        { k: 260, p: { mid: 12.10, iv: 0.48, d: -0.46, t: -0.14, v: 0.28 }, c: { mid: 14.90, iv: 0.48, d: 0.54, t: -0.15, v: 0.28 } },
        { k: 275, p: null, c: { mid: 8.60, iv: 0.48, d: 0.37, t: -0.13, v: 0.26 } },
        { k: 290, p: null, c: { mid: 4.55, iv: 0.49, d: 0.23, t: -0.10, v: 0.20 } },
        { k: 305, p: null, c: { mid: 2.36, iv: 0.51, d: 0.14, t: -0.08, v: 0.14 } },
        { k: 320, p: null, c: { mid: 1.10, iv: 0.53, d: 0.08, t: -0.05, v: 0.09 } },
      ],
    },
    {
      unix: 1805500800,
      date: "2027-03-19",
      dte: 80,
      isMonthly: true,
      atmIv: 0.56,
      cells: [
        { k: 215, p: { mid: 4.80, iv: 0.62, d: -0.12, t: -0.04, v: 0.22 }, c: null },
        { k: 225, p: { mid: 6.90, iv: 0.60, d: -0.17, t: -0.05, v: 0.27 }, c: null },
        { k: 235, p: { mid: 9.80, iv: 0.58, d: -0.24, t: -0.06, v: 0.32 }, c: null },
        { k: 245, p: { mid: 13.40, iv: 0.57, d: -0.32, t: -0.07, v: 0.36 }, c: null },
        { k: 260, p: { mid: 20.10, iv: 0.56, d: -0.45, t: -0.08, v: 0.41 }, c: { mid: 24.40, iv: 0.56, d: 0.55, t: -0.09, v: 0.41 } },
        { k: 275, p: null, c: { mid: 16.50, iv: 0.55, d: 0.42, t: -0.08, v: 0.39 } },
        { k: 290, p: null, c: { mid: 11.20, iv: 0.56, d: 0.31, t: -0.07, v: 0.34 } },
        { k: 305, p: null, c: { mid: 7.30, iv: 0.57, d: 0.22, t: -0.06, v: 0.28 } },
        { k: 320, p: null, c: { mid: 4.65, iv: 0.58, d: 0.15, t: -0.05, v: 0.22 } },
      ],
    },
  ],
};

test("buildCalmSurfaceModel resolves ER boundary, ATM column, and Rich-vs-Cheap coloring", () => {
  const model = buildCalmSurfaceModel(SAMPLE_SURFACE, {
    spot: 262.59,
    hv20: 0.40,
    erDays: 54,
    mode: "rich",
    selectedExpUnix: 1800662400,
  });

  assert.ok(model);
  assert.equal(model.activeRowIdx, 1);
  assert.equal(model.atmCol, 4); // 260 is closest to 262.59
  assert.equal(model.rows[0].erCrossed, false);
  assert.equal(model.rows[1].erCrossed, false);
  assert.equal(model.rows[2].erCrossed, true);
  assert.equal(model.rows[2].isFirstPostEr, true);
  // Jan 22 $235P has IV 52% vs 40% HV -> +12 vol pts rich (warm amber rgb)
  assert.equal(model.rows[1].cells[2].metricVal, 12);
  assert.match(model.rows[1].cells[2].fill, /^rgba\(234,/);
});

test("evaluateSurfaceSelection computes exact Put Credit Spread credit, Greeks, and capped payoff", () => {
  const row = SAMPLE_SURFACE.rows[1]; // Jan 22
  const spread = evaluateSurfaceSelection(row, SAMPLE_SURFACE.strikes, {
    spot: 262.59,
    colA: 0, // $215P
    colB: 2, // $235P
  });

  assert.ok(spread);
  assert.equal(spread.kind, "spread");
  assert.equal(spread.isCreditSpread, true);
  assert.equal(spread.longStrike, 215);
  assert.equal(spread.shortStrike, 235);
  assert.equal(spread.priceValue, 2.73); // 3.89 - 1.16
  assert.equal(spread.delta, 0.13); // -0.06 - (-0.19)
  assert.equal(spread.payoffs[0], -17.27); // at 215: -(20 - 2.73) max loss per share
  assert.equal(spread.payoffs[2], 2.73); // at 235: full credit kept
  assert.equal(spread.payoffs[7], 2.73); // at 305: full credit kept
});

test("evaluateCampaignOnStrikes computes exact CRWD Put-Protected Covered Strangle payoff & net Greeks", () => {
  const row = SAMPLE_SURFACE.rows[1]; // Jan 22
  const camp = evaluateCampaignOnStrikes(row, SAMPLE_SURFACE.strikes, {
    spot: 262.59,
    entryPx: 264.82,
    shares: 150,
    putQty: 1,
    callQty: 1,
    shortPutStrike: 235,
    longPutStrike: 215,
    shortCallStrike: 305,
  });

  assert.ok(camp);
  assert.equal(camp.kind, "campaign");
  assert.equal(camp.priceValue, 509); // (3.89 - 1.16 + 2.36) * 100
  // Net delta = 1.50 shares + (-0.06 - -0.19) put spread + (0 - 0.14) short call = 1.49
  assert.equal(camp.delta, 1.49);
  // Upside at $320 > $305 call strike still gains via 50 uncapped shares!
  assert.ok(camp.payoffs[8] > camp.payoffs[7]);
});

test("quantizeEqualizer & calmCellColor handle signed payoffs, skew smiles, and ADR HV fallback", () => {
  const eq = quantizeEqualizer([-1000, -250, 0, 500, 2000], { maxBars: 6, signed: true });
  assert.equal(eq[0].sign, -1);
  assert.equal(eq[0].bars, 3);
  assert.equal(eq[4].sign, 1);
  assert.equal(eq[4].bars, 6);

  assert.match(calmCellColor("today", 0.5, { minIv: 0.2, maxIv: 0.8 }), /^rgba\(/);
  assert.match(calmCellColor("rich", -8), /^rgba\(59, 130, 246,/);

  const hv = resolveRealizedVol([], 5.25);
  assert.ok(hv != null && hv > 0.5 && hv < 0.8);
});
