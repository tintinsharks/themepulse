import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isOperatingEquity,
  isStaleBar,
  STALE_BAR_MAX_DAYS,
  scoreZangerCandidate,
  withEpsRating,
  computeTiers,
  isEliteRs,
} from "../src/lead/math.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_PATH = path.resolve(__dirname, "../public/dashboard_data.json");

test("isOperatingEquity excludes ETFs, ETNs, bond/muni/closed-end funds, trusts, baby bonds, SPACs, and index rows", () => {
  // Invalid inputs
  assert.equal(isOperatingEquity(null), false);
  assert.equal(isOperatingEquity(undefined), false);
  assert.equal(isOperatingEquity({}), false);
  assert.equal(isOperatingEquity({ ticker: "" }), false);

  // Explicit flags / quoteType
  assert.equal(isOperatingEquity({ ticker: "ABCD", is_etf: true }), false);
  assert.equal(isOperatingEquity({ ticker: "ABCD", isEtf: true }), false);
  assert.equal(isOperatingEquity({ ticker: "ABCD", quoteType: "ETF" }), false);
  assert.equal(isOperatingEquity({ ticker: "ABCD", quoteType: "MUTUALFUND" }), false);
  assert.equal(isOperatingEquity({ ticker: "ABCD", type: "INDEX" }), false);

  // Known benchmark / index / macro ETFs (even with blank metadata)
  for (const ticker of ["SPY", "QQQ", "IWM", "DIA", "TLT", "GLD", "XLK", "TQQQ", "SQQQ", "HYG", "VIX"]) {
    assert.equal(
      isOperatingEquity({ ticker, company: "", sector: 0, industry: 0 }),
      false,
      `expected ${ticker} to be excluded`
    );
  }

  // Blank pipeline index row for an unlisted ETF ticker
  assert.equal(isOperatingEquity({ ticker: "ZZZ", company: "", sector: 0, industry: 0 }), false);

  // ETFs / bond / muni / income / tech funds & trusts in Financial Services / Asset Management
  const nonEquities = [
    { ticker: "JCPB", company: "JPMorgan Core Plus Bond ETF", sector: "Financial Services", industry: "Asset Management" },
    { ticker: "JMUB", company: "JPMorgan Municipal ETF", sector: "Financial Services", industry: "Asset Management - Bonds" },
    { ticker: "GTOP", company: "Goldman Sachs Technology Opportunities ETF", sector: "Financial Services", industry: "Asset Management" },
    { ticker: "DVGR", company: "DAC 3D Dividend Growth ETF", sector: "Financial Services", industry: "Asset Management - Income" },
    { ticker: "PHYS", company: "Sprott Physical Gold Trust", sector: "Financial Services", industry: "Asset Management" },
    { ticker: "PSLV", company: "Sprott Physical Silver Trust", sector: "Financial Services", industry: "Asset Management" },
    { ticker: "MSDL", company: "Morgan Stanley Direct Lending Fund", sector: "Financial Services", industry: "Financial - Conglomerates" },
    { ticker: "PDI", company: "PIMCO Dynamic Income Fund", sector: "Financial Services", industry: "Asset Management" },
    { ticker: "ETNX", company: "MicroSectors FANG+ ETN", sector: "Financial Services", industry: "Exchange Traded Fund" },
    { ticker: "PBT", company: "Permian Basin Royalty Trust", sector: "Energy", industry: "Oil & Gas Midstream" },
    { ticker: "STRF", company: "MicroStrategy Incorporated 10.00% Series A Perpetual Strife Preferred Stock", sector: "Technology", industry: "Software - Application" },
    { ticker: "RWAYI", company: "Runway Growth Finance Corp. 7.25% Notes due 2031", sector: "Financial Services", industry: "Financial - Credit Services" },
    { ticker: "DDT", company: "Dillards Capital Trust I CAP SECS 7.5%", sector: "Consumer Cyclical", industry: "Department Stores" },
    { ticker: "HYAC", company: "Haymaker Acquisition Corp V", sector: "Financial Services", industry: "Shell Companies" },
    { ticker: "VHCPU", company: "Vine Hill Capital Investment Corp. II", sector: 0, industry: 0 },
    { ticker: "CMCSV", company: "Comcast Corporation Class A Common Stock Ex-Distribution When Issued", sector: "Communication Services", industry: "Telecommunications Services" },
  ];
  for (const s of nonEquities) {
    assert.equal(isOperatingEquity(s), false, `expected ${s.ticker} (${s.company}) to be excluded`);
  }
});

test("isOperatingEquity keeps real operating equities including asset managers, banks, and legitimate REITs", () => {
  const realEquities = [
    { ticker: "NVDA", company: "NVIDIA Corporation", sector: "Technology", industry: "Semiconductors" },
    { ticker: "AAPL", company: "Apple Inc.", sector: "Technology", industry: "Consumer Electronics" },
    { ticker: "PLTR", company: "Palantir Technologies Inc.", sector: "Technology", industry: "Software - Infrastructure" },
    { ticker: "JPM", company: "JPMorgan Chase & Co.", sector: "Financial Services", industry: "Banks - Diversified" },
    { ticker: "AVGO", company: "Broadcom Inc.", sector: "Technology", industry: "Semiconductors" },
    { ticker: "MU", company: "Micron Technology, Inc.", sector: "Technology", industry: "Semiconductors" },
    { ticker: "BX", company: "Blackstone Inc.", sector: "Financial Services", industry: "Asset Management" },
    { ticker: "BLK", company: "BlackRock, Inc.", sector: "Financial Services", industry: "Asset Management" },
    { ticker: "IVZ", company: "Invesco Ltd.", sector: "Financial Services", industry: "Asset Management" },
    { ticker: "CNS", company: "Cohen & Steers, Inc.", sector: "Financial Services", industry: "Asset Management" },
    { ticker: "NTRS", company: "Northern Trust Corporation", sector: "Financial Services", industry: "Asset Management" },
    { ticker: "GS", company: "The Goldman Sachs Group, Inc.", sector: "Financial Services", industry: "Financial - Capital Markets" },
    { ticker: "MS", company: "Morgan Stanley", sector: "Financial Services", industry: "Financial - Capital Markets" },
    { ticker: "NFLX", company: "Netflix, Inc.", sector: "Communication Services", industry: "Entertainment" },
    { ticker: "VRT", company: "Vertiv Holdings Co", sector: "Industrials", industry: "Electrical Equipment & Parts" },
    { ticker: "CCJ", company: "Cameco Corporation", sector: "Energy", industry: "Uranium" },
    { ticker: "CBOE", company: "Cboe Global Markets, Inc.", sector: 0, industry: 0 },
    { ticker: "DLR", company: "Digital Realty Trust, Inc.", sector: "Real Estate", industry: "REIT - Office" },
    { ticker: "CPT", company: "Camden Property Trust", sector: "Real Estate", industry: "REIT - Residential" },
    { ticker: "STWD", company: "Starwood Property Trust, Inc.", sector: "Real Estate", industry: "REIT - Mortgage" },
    { ticker: "BRK-B", company: "Berkshire Hathaway Inc.", sector: "Financial Services", industry: "Insurance - Diversified" },
  ];
  for (const s of realEquities) {
    assert.equal(isOperatingEquity(s), true, `expected ${s.ticker} (${s.company}) to pass`);
  }
});

test("isStaleBar rejects missing dates, >5 calendar day lag, and non-positive close prices", () => {
  assert.equal(STALE_BAR_MAX_DAYS, 5);

  // Fresh bars
  assert.equal(isStaleBar({ close: 150, last_bar_date: "2026-11-27" }, "2026-11-27"), false);
  assert.equal(isStaleBar({ close: 150, last_bar_date: "2026-11-25" }, "2026-11-27"), false);
  assert.equal(isStaleBar({ close: 150, last_bar_date: "2026-11-22" }, "2026-11-27"), false); // exact 5d boundary
  assert.equal(isStaleBar({ price: 42.5, last_bar_date: "2026-11-27" }, new Date("2026-11-27T18:00:00Z")), false);
  assert.equal(isStaleBar({ close: 150, last_bar_date: "2026-11-27" }), false); // no latestBarDate passed

  // Stale bars (>5 calendar days behind latestBarDate)
  assert.equal(isStaleBar({ close: 150, last_bar_date: "2026-11-21" }, "2026-11-27"), true); // 6d behind
  assert.equal(isStaleBar({ close: 42.82, last_bar_date: "2026-11-20" }, "2026-11-27"), true); // 7d behind

  // Missing or malformed last_bar_date
  assert.equal(isStaleBar({ close: 150 }, "2026-11-27"), true);
  assert.equal(isStaleBar({ close: 150, last_bar_date: "" }, "2026-11-27"), true);
  assert.equal(isStaleBar({ close: 150, last_bar_date: null }, "2026-11-27"), true);
  assert.equal(isStaleBar({ close: 150, last_bar_date: "not-a-date" }, "2026-11-27"), true);
  assert.equal(isStaleBar({ close: 150 }), true);

  // Non-positive / invalid close
  assert.equal(isStaleBar({ close: 0, last_bar_date: "2026-11-27" }, "2026-11-27"), true);
  assert.equal(isStaleBar({ close: -10, last_bar_date: "2026-11-27" }, "2026-11-27"), true);
  assert.equal(isStaleBar({ close: NaN, last_bar_date: "2026-11-27" }, "2026-11-27"), true);
  assert.equal(isStaleBar({ last_bar_date: "2026-11-27" }, "2026-11-27"), true);
  assert.equal(isStaleBar(null, "2026-11-27"), true);
});

test("scoreZangerCandidate gives 0 (not 4) EPS points for null EPS and rejects ETFs/bond funds & stale bars", () => {
  const sat = new Date("2026-11-21T18:00:00Z");
  const layer = { theme: "AI Infra", name: "Compute", st: "lead", now: 95 };
  const q = { price: 100, previousClose: 95, dayHigh: 101, dayLow: 95, change: 5.26, volume: 2_500_000 };
  const baseStock = {
    ticker: "ACME",
    company: "Acme Semiconductor Inc.",
    sector: "Technology",
    industry: "Semiconductors",
    close: 100,
    last_bar_date: "2026-11-27",
    avg_dollar_vol_raw: 200e6,
    avg_vol_10d: 1_000_000,
    above_50ma: true,
    rs_rank: 92,
    adr20: 4.0,
    off_52w_high: -2.0,
  };

  // Null EPS must score identically to EPS = 0 (0 pts, not +4 pts)
  const nullEps = scoreZangerCandidate({ s: { ...baseStock, eps_rating: null }, q, layer, tier: "lead", profiles: null, now: sat });
  const zeroEps = scoreZangerCandidate({ s: { ...baseStock, eps_rating: 0 }, q, layer, tier: "lead", profiles: null, now: sat });
  const eps40 = scoreZangerCandidate({ s: { ...baseStock, eps_rating: 40 }, q, layer, tier: "lead", profiles: null, now: sat });

  assert.ok(nullEps && zeroEps && eps40);
  assert.equal(nullEps.score, zeroEps.score, "null EPS should contribute 0 pts, matching EPS=0");
  assert.equal(
    Math.round((eps40.score - nullEps.score) * 10) / 10,
    4.0,
    "EPS=40 should outscore null EPS by exactly +4.0 pts"
  );

  // ETFs & bond funds must be rejected even with unfiltered: true and strong tape
  for (const etf of [
    { ...baseStock, ticker: "SPY", company: "", sector: 0, industry: 0 },
    { ...baseStock, ticker: "QQQ", company: "", sector: 0, industry: 0 },
    { ...baseStock, ticker: "JCPB", company: "JPMorgan Core Plus Bond ETF", sector: "Financial Services", industry: "Asset Management" },
    { ...baseStock, ticker: "JMUB", company: "JPMorgan Municipal ETF", sector: "Financial Services", industry: "Asset Management - Bonds" },
    { ...baseStock, ticker: "GTOP", company: "Goldman Sachs Technology Opportunities ETF", sector: "Financial Services", industry: "Asset Management" },
    { ...baseStock, ticker: "DVGR", company: "DAC 3D Dividend Growth ETF", sector: "Financial Services", industry: "Asset Management - Income" },
  ]) {
    assert.equal(
      scoreZangerCandidate({ s: etf, q, layer, tier: "lead", profiles: null, now: sat, unfiltered: true }),
      null,
      `expected scoreZangerCandidate to reject ${etf.ticker}`
    );
  }

  // Stale bar rejected when latestBarDate is provided
  const stale = scoreZangerCandidate({
    s: { ...baseStock, last_bar_date: "2026-11-20" },
    q,
    layer,
    tier: "lead",
    profiles: null,
    now: sat,
    latestBarDate: "2026-11-27",
  });
  assert.equal(stale, null);
});

test("withEpsRating and computeTiers exclude ETFs/bond funds & stale bars while preserving ETFs in stockMap", () => {
  const qData = [
    { report_date: "2026-09-30", eps: 2.0, eps_yoy: 80 },
    { report_date: "2026-06-30", eps: 1.5, eps_yoy: 60 },
  ];
  const yData = [
    { year: 2025, eps: 6.0 },
    { year: 2024, eps: 4.0 },
  ];
  const stockMap = {
    NVDA: {
      ticker: "NVDA", company: "NVIDIA Corporation", sector: "Technology", industry: "Semiconductors",
      close: 150, last_bar_date: "2026-11-27", avg_dollar_vol_raw: 5e9, above_50ma: true, rs_rank: 96, off_52w_high: -2, adr20: 4.2,
      quarters: qData, annual: yData,
    },
    SPY: {
      ticker: "SPY", company: "", sector: 0, industry: 0,
      close: 728, last_bar_date: "2026-11-27", avg_dollar_vol_raw: 36e9, above_50ma: true, rs_rank: 97, off_52w_high: -1, adr20: 1.9,
      quarters: qData, annual: yData,
    },
    JCPB: {
      ticker: "JCPB", company: "JPMorgan Core Plus Bond ETF", sector: "Financial Services", industry: "Asset Management",
      close: 45.5, last_bar_date: "2026-11-27", avg_dollar_vol_raw: 181e6, above_50ma: true, rs_rank: 96, off_52w_high: -1, adr20: 1.5,
      quarters: qData, annual: yData,
    },
    STALE1: {
      ticker: "STALE1", company: "Old Corp", sector: "Industrials", industry: "Machinery",
      close: 50, last_bar_date: "2026-11-18", avg_dollar_vol_raw: 100e6, above_50ma: true, rs_rank: 98, off_52w_high: -1, adr20: 3.0,
      quarters: qData, annual: yData,
    },
  };

  const rated = withEpsRating(stockMap);
  assert.ok(rated.NVDA.eps_rating > 0, "operating equity should receive eps_rating");
  assert.ok(rated.SPY, "SPY must remain in stockMap for benchmark/index lookup");
  assert.equal(rated.SPY.eps_rating, undefined, "SPY must not receive eps_rating");
  assert.equal(rated.JCPB.eps_rating, undefined, "JCPB must not receive eps_rating");
  assert.equal(rated.STALE1.eps_rating, undefined, "stale bar must not receive eps_rating");

  const tiers = computeTiers(rated, { SPY: { st: "lead" }, JCPB: { st: "lead" }, STALE1: { st: "lead" } });
  assert.equal(tiers.leaders.has("NVDA"), true);
  assert.equal(tiers.eliteRs.has("NVDA"), true);
  for (const bad of ["SPY", "JCPB", "STALE1"]) {
    assert.equal(tiers.leaders.has(bad), false, `${bad} must not enter leaders`);
    assert.equal(tiers.emerging.has(bad), false, `${bad} must not enter emerging`);
    assert.equal(tiers.eliteRs.has(bad), false, `${bad} must not enter eliteRs`);
  }
  assert.equal(isEliteRs(stockMap.SPY), false);
  assert.equal(isEliteRs(stockMap.JCPB), false);
});

test("smoke test against real public/dashboard_data.json purifies universe cleanly", () => {
  const raw = JSON.parse(fs.readFileSync(DASHBOARD_PATH, "utf8"));
  const stocks = raw.stocks || [];
  assert.ok(stocks.length > 2500, `expected >2500 raw stocks, got ${stocks.length}`);

  const byTicker = Object.fromEntries(stocks.map((s) => [s.ticker, s]));
  const latestBarDate = stocks
    .map((s) => s.last_bar_date)
    .filter((d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}/.test(d))
    .sort()
    .at(-1);
  assert.ok(latestBarDate, "dashboard_data.json should have a latestBarDate");

  // Known ETFs / bond funds / trusts in dashboard_data.json must be excluded
  for (const t of ["SPY", "QQQ", "JCPB", "JMUB", "GTOP", "DVGR", "PHYS", "PSLV"]) {
    assert.ok(byTicker[t], `expected ${t} to exist in dashboard_data.json`);
    assert.equal(isOperatingEquity(byTicker[t]), false, `expected ${t} to be excluded by isOperatingEquity`);
  }

  // Known real operating leaders must pass
  for (const t of ["NVDA", "AAPL", "PLTR", "JPM", "AVGO", "MU", "BX", "VRT", "CCJ", "NFLX", "BLK", "CBOE", "DLR"]) {
    assert.ok(byTicker[t], `expected ${t} to exist in dashboard_data.json`);
    assert.equal(isOperatingEquity(byTicker[t]), true, `expected ${t} to pass isOperatingEquity`);
    assert.equal(isStaleBar(byTicker[t], latestBarDate), false, `expected ${t} to be fresh`);
  }

  const operating = stocks.filter((s) => isOperatingEquity(s));
  const freshOperating = operating.filter((s) => !isStaleBar(s, latestBarDate));
  assert.ok(
    operating.length >= 2500 && operating.length <= 3200,
    `expected ~2,500-3,200 operating equities, got ${operating.length}`
  );
  assert.ok(
    freshOperating.length >= 2500 && freshOperating.length <= 3200,
    `expected ~2,500-3,200 fresh operating equities, got ${freshOperating.length}`
  );

  // Full-universe computeTiers & withEpsRating must never include ETFs/bond funds
  const rated = withEpsRating(byTicker);
  assert.ok(rated.SPY && rated.QQQ, "SPY and QQQ must stay in stockMap for benchmark lookups");
  assert.equal(rated.SPY.eps_rating, undefined);
  assert.equal(rated.QQQ.eps_rating, undefined);
  assert.equal(rated.JCPB.eps_rating, undefined);
  assert.equal(rated.JMUB.eps_rating, undefined);
  assert.equal(rated.GTOP.eps_rating, undefined);
  assert.equal(rated.DVGR.eps_rating, undefined);

  const tiers = computeTiers(rated, {});
  for (const t of ["SPY", "QQQ", "JCPB", "JMUB", "GTOP", "DVGR", "PHYS", "PSLV"]) {
    assert.equal(tiers.leaders.has(t), false, `${t} must not be in leaders`);
    assert.equal(tiers.emerging.has(t), false, `${t} must not be in emerging`);
    assert.equal(tiers.eliteRs.has(t), false, `${t} must not be in eliteRs`);
  }
});
