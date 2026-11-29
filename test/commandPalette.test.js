import test from "node:test";
import assert from "node:assert/strict";
import {
  EQUITY_RISK_STORAGE_KEY,
  rankPaletteItems,
  parseEquityRiskBudget,
  readEquityRiskBudget,
  formatEquityRiskLabel,
  resolveOptionsHorizon,
} from "../src/components/commandPaletteMath.js";

const SAMPLE_ACTIONS = [
  { id: "view:brief", kind: "view", label: "BRIEF", subtitle: "Daily Brief & Live Tape", keywords: ["brief", "tape", "zanger"] },
  { id: "view:ibd", kind: "view", label: "IBD SHEET", subtitle: "ThemePulse 50 newspaper spread", keywords: ["ibd", "sheet", "50"] },
  { id: "view:qqq", kind: "view", label: "QQQ", subtitle: "Nasdaq-100 internals", keywords: ["qqq", "ndx", "nasdaq"] },
  { id: "view:scanner", kind: "view", label: "SCANNER", subtitle: "Live scanner", keywords: ["scanner", "30m", "pivot"] },
  { id: "view:options", kind: "view", label: "OPTIONS", subtitle: "Options playbook", keywords: ["options", "calls", "puts"] },
  { id: "view:cockpit", kind: "view", label: "⚡ COCKPIT", subtitle: "Execution drawer", keywords: ["cockpit", "drawer"] },
  { id: "action:theme", kind: "action", label: "Toggle Dark/Light Mode", subtitle: "Switch theme", keywords: ["theme", "dark", "light"] },
  { id: "action:focus", kind: "action", label: "Open Focus ⚡", subtitle: "Focus list", keywords: ["focus", "fc"] },
  { id: "action:journal", kind: "action", label: "Open Schwab Journal", subtitle: "CSV import & post-analysis", keywords: ["schwab", "journal", "csv"] },
];

const SAMPLE_STOCKS = [
  { ticker: "NV", company: "Sample Exact Ticker Corp", rs_rank: 75, change_pct: 1.2 },
  { ticker: "NVDA", company: "NVIDIA Corporation", rs_rank: 98, chg_live: 4.5, change_pct: 2.1 },
  { ticker: "NVT", company: "nVent Electric plc", rs_rank: 88, change_pct: -0.6 },
  { ticker: "ENOV", company: "NV Systems Holdings", rs_rank: 82, change_pct: 0.9 },
  { ticker: "AMD", company: "Advanced Micro Devices Inc.", rs_rank: 91, change_pct: 3.2 },
  { ticker: "PLTR", company: "Palantir Technologies Inc.", rs_rank: 99, change_pct: 5.4 },
  { ticker: "QQQ", company: "Invesco QQQ Trust", rs_rank: 80, change_pct: 0.8 },
  { ticker: "SCHW", company: "Charles Schwab Corporation", rs_rank: 76, change_pct: 0.4 },
];

test("rankPaletteItems returns default actions in order when query is empty or whitespace", () => {
  const empty = rankPaletteItems("", { stocks: SAMPLE_STOCKS, actions: SAMPLE_ACTIONS });
  assert.equal(empty.length, SAMPLE_ACTIONS.length);
  assert.deepEqual(
    empty.map((x) => x.label),
    SAMPLE_ACTIONS.map((x) => x.label)
  );
  assert.ok(empty.every((x) => x.itemType === "action" && x.matchType === "default"));

  const ws = rankPaletteItems("   ", { stocks: SAMPLE_STOCKS, actions: SAMPLE_ACTIONS, limit: 4 });
  assert.equal(ws.length, 4);
  assert.equal(ws[0].label, "BRIEF");
  assert.equal(ws[3].label, "SCANNER");
});

test("rankPaletteItems strictly ranks exact ticker > prefix ticker > company match > actions", () => {
  const actionsWithNv = [
    ...SAMPLE_ACTIONS,
    { id: "action:nv", kind: "action", label: "NV", subtitle: "Action matching NV", keywords: ["nv"] },
  ];
  const res = rankPaletteItems("nv", { stocks: SAMPLE_STOCKS, actions: actionsWithNv });
  const ids = res.map((r) => r.id);

  const idxExact = ids.indexOf("stock:NV");
  const idxPrefixNvt = ids.indexOf("stock:NVT");
  const idxPrefixNvda = ids.indexOf("stock:NVDA");
  const idxCompany = ids.indexOf("stock:ENOV");
  const idxAction = ids.indexOf("action:nv");

  assert.ok(idxExact === 0, `expected exact ticker NV first, got ${ids.join(", ")}`);
  assert.ok(idxPrefixNvt > idxExact && idxPrefixNvda > idxExact);
  assert.ok(idxCompany > idxPrefixNvt && idxCompany > idxPrefixNvda);
  assert.ok(idxAction > idxCompany, `expected company match above action, got ${ids.join(", ")}`);

  // Exact ticker match QQQ beats QQQ view action
  const qqqRes = rankPaletteItems("QQQ", { stocks: SAMPLE_STOCKS, actions: SAMPLE_ACTIONS });
  assert.equal(qqqRes[0].id, "stock:QQQ");
  assert.equal(qqqRes[0].matchType, "exact-ticker");
  assert.equal(qqqRes[1].id, "view:qqq");
});

test("rankPaletteItems matches company names (startsWith, word-prefix, multi-token) and preserves live RS/Chg%", () => {
  const byCompany = rankPaletteItems("nvidia", { stocks: SAMPLE_STOCKS, actions: SAMPLE_ACTIONS });
  assert.equal(byCompany[0].ticker, "NVDA");
  assert.equal(byCompany[0].matchType, "company");
  assert.equal(byCompany[0].rs, 98);
  assert.equal(byCompany[0].chg, 4.5); // chg_live takes precedence over change_pct

  const byWord = rankPaletteItems("micro", { stocks: SAMPLE_STOCKS, actions: SAMPLE_ACTIONS });
  assert.equal(byWord[0].ticker, "AMD");

  const byTokens = rankPaletteItems("palantir tech", { stocks: SAMPLE_STOCKS, actions: SAMPLE_ACTIONS });
  assert.equal(byTokens[0].ticker, "PLTR");
});

test("rankPaletteItems finds quick views & actions by label or keyword and supports fuzzy ticker match", () => {
  const darkRes = rankPaletteItems("dark", { stocks: SAMPLE_STOCKS, actions: SAMPLE_ACTIONS });
  assert.equal(darkRes[0].id, "action:theme");

  const journalRes = rankPaletteItems("journal", { stocks: SAMPLE_STOCKS, actions: SAMPLE_ACTIONS });
  assert.equal(journalRes[0].id, "action:journal");

  const focusRes = rankPaletteItems("focus", { stocks: SAMPLE_STOCKS, actions: SAMPLE_ACTIONS });
  assert.equal(focusRes[0].id, "action:focus");

  const ibdRes = rankPaletteItems("ibd", { stocks: SAMPLE_STOCKS, actions: SAMPLE_ACTIONS });
  assert.equal(ibdRes[0].id, "view:ibd");

  const fuzzyRes = rankPaletteItems("plr", { stocks: SAMPLE_STOCKS, actions: SAMPLE_ACTIONS });
  assert.ok(fuzzyRes.some((r) => r.ticker === "PLTR" && r.matchType === "fuzzy-ticker"));
});

test("rankPaletteItems accepts stockMap objects and handles ~3,000 tickers with limit", () => {
  const stockMap = {};
  for (let i = 0; i < 3000; i++) {
    const t = `T${String(i).padStart(4, "0")}`;
    stockMap[t] = { ticker: t, company: `Company ${i}`, rs_rank: i % 100, change_pct: (i % 9) - 4 };
  }
  stockMap.NVDA = { ticker: "NVDA", company: "NVIDIA Corporation", rs_rank: 99, change_pct: 3.5 };

  const res = rankPaletteItems("T00", { stocks: stockMap, actions: SAMPLE_ACTIONS, limit: 15 });
  assert.equal(res.length, 15);
  assert.ok(res.every((r) => r.ticker.startsWith("T00")));
  // Higher RS ranks first among equal-length prefixes
  assert.ok((res[0].rs ?? 0) >= (res[res.length - 1].rs ?? 0));
});

test("Equity-to-Options Risk Bridge helpers parse, read, and format tp-quick-risk-usd safely", () => {
  assert.equal(parseEquityRiskBudget(500), 500);
  assert.equal(parseEquityRiskBudget("1250"), 1250);
  assert.equal(parseEquityRiskBudget("$2,500.50"), 2500.5);
  assert.equal(parseEquityRiskBudget("0"), null);
  assert.equal(parseEquityRiskBudget("-100"), null);
  assert.equal(parseEquityRiskBudget("abc"), null);
  assert.equal(parseEquityRiskBudget(null), null);

  const mockStorage = {
    data: { [EQUITY_RISK_STORAGE_KEY]: "750" },
    getItem(k) { return this.data[k] ?? null; },
  };
  assert.equal(readEquityRiskBudget(mockStorage), 750);

  const brokenStorage = {
    getItem() { throw new Error("storage blocked"); },
  };
  assert.equal(readEquityRiskBudget(brokenStorage), null);
  assert.equal(readEquityRiskBudget(null), null);

  assert.equal(formatEquityRiskLabel(500), "$500");
  assert.equal(formatEquityRiskLabel(1250), "$1,250");
  assert.equal(formatEquityRiskLabel(125.5), "$125.50");
  assert.equal(formatEquityRiskLabel(0), "");
});

test("resolveOptionsHorizon validates short/swing/leaps and falls back cleanly", () => {
  assert.equal(resolveOptionsHorizon("short"), "short");
  assert.equal(resolveOptionsHorizon("SWING"), "swing");
  assert.equal(resolveOptionsHorizon("leaps"), "leaps");
  assert.equal(resolveOptionsHorizon("weekly"), "swing");
  assert.equal(resolveOptionsHorizon(null, "short"), "short");
});
