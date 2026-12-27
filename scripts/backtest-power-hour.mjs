#!/usr/bin/env node
// Backtest: Morning vs Midday vs Power Hour Entries + EOD Squat Cut + RED LIGHT Filter
// Uses actual ThemePulse intraday archive (public/data/briefs/brief-*.json + reports/playbook|combined-*.md)
// paired with live daily OHLC bars from https://themepulse.vercel.app/api/ohlc.
//
// Usage:
//   node scripts/backtest-power-hour.mjs            # runs backtest and writes reports/backtest-latest.md + dated copy
//   node scripts/backtest-power-hour.mjs --no-write # stdout only (do not write reports/)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isUsMarketHalfDay } from "./combined-scan.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const BRIEFS_DIR = path.join(ROOT, "public/data/briefs");
const REPORTS_DIR = path.join(ROOT, "reports");
const BASE_URL = (process.env.TP_BASE_URL || "https://themepulse.vercel.app").replace(/\/$/, "");

function loadEnvLocal() {
  const p = path.join(ROOT, ".env.local");
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[m[1]]) process.env[m[1]] = val;
  }
}

async function getToken() {
  loadEnvLocal();
  const pin = process.env.TP_PIN;
  if (!pin) throw new Error("TP_PIN missing in .env.local");
  const r = await fetch(`${BASE_URL}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin }),
    signal: AbortSignal.timeout(15000),
  });
  const d = await r.json();
  if (!r.ok || !d.ok || !d.token) throw new Error(`Auth failed: ${r.status}`);
  return d.token;
}

async function fetchDailyOhlcAll(tickers, token) {
  const unique = [...new Set(tickers)].filter((t) => /^[A-Z][A-Z0-9.-]{0,6}$/.test(t));
  const out = new Map();
  const batchSize = 24;
  for (let i = 0; i < unique.length; i += batchSize) {
    const chunk = unique.slice(i, i + batchSize);
    const url = `${BASE_URL}/api/ohlc?tickers=${encodeURIComponent(chunk.join(","))}&interval=1d`;
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) {
      console.error(`OHLC batch ${i} failed: ${r.status}`);
      continue;
    }
    const d = await r.json();
    const items = d?.items || d?.tickers || d?.data || {};
    for (const tk of chunk) {
      const entry = items[tk];
      const bars = Array.isArray(entry) ? entry : entry?.bars;
      if (!Array.isArray(bars) || !bars.length) continue;
      const norm = bars
        .map((b) => {
          let date = b.date || b.d || null;
          if (!date && (b.t || b.time || b.timestamp)) {
            const ts = Number(b.t ?? b.time ?? b.timestamp);
            const ms = ts > 1e12 ? ts : ts * 1000;
            date = new Date(ms).toISOString().slice(0, 10);
          }
          return {
            date: date ? String(date).slice(0, 10) : null,
            open: Number(b.open ?? b.o),
            high: Number(b.high ?? b.h),
            low: Number(b.low ?? b.l),
            close: Number(b.close ?? b.c),
            volume: Number(b.volume ?? b.v ?? 0),
          };
        })
        .filter((b) => b.date && Number.isFinite(b.close) && b.close > 0)
        .sort((a, b) => a.date.localeCompare(b.date));
      if (norm.length) out.set(tk, norm);
    }
  }
  return out;
}

export function classifyPtWindow(hhmm, date) {
  const halfDay = Boolean(date && isUsMarketHalfDay(date));
  const mins = Math.floor(hhmm / 100) * 60 + (hhmm % 100);
  if (halfDay) {
    if (mins < 8 * 60 + 30) return "morning";
    if (mins < 9 * 60 + 30) return "midday";
    return "power";
  }
  if (mins < 9 * 60) return "morning"; // 6:30 - 8:59 PT (9:30 - 11:59 ET)
  if (mins < 12 * 60) return "midday"; // 9:00 - 11:59 PT (12:00 - 14:59 ET)
  return "power"; // 12:00 - 13:30 PT (15:00 - 16:30 ET)
}

function parseRegimeFromBrief(j) {
  const reg = j.regime;
  const txt = typeof reg === "string" ? reg : JSON.stringify(reg || "") + " " + (j.headline || "");
  if (/RISK[\s-]*OFF|RED\s*LIGHT|GATE[:\s]*NO\b|"decision"\s*:\s*"NO"/i.test(txt)) return "NO";
  if (/CAUTION|CHOP|SELECTIVE|REDUCED|MIXED/i.test(txt)) return "CAUTION";
  if (/RISK[\s-]*ON|BULL|YES|GREEN|GO\b/i.test(txt)) return "YES";
  return "UNKNOWN";
}

// Dataset 1: public/data/briefs/brief-YYYY-MM-DD-*.json
export function loadBriefBreakouts(briefsDir = BRIEFS_DIR) {
  if (!fs.existsSync(briefsDir)) return [];
  const files = fs
    .readdirSync(briefsDir)
    .filter((f) => /^brief-\d{4}-\d{2}-\d{2}-.*\.json$/.test(f))
    .sort();
  const signals = [];
  const seen = new Set();

  for (const f of files) {
    const mIntraday = f.match(/^brief-(\d{4}-\d{2}-\d{2})-intraday-(\d{4})\.json$/);
    const mPm = f.match(/^brief-(\d{4}-\d{2}-\d{2})-pm\.json$/);
    if (!mIntraday && !mPm) continue;
    const date = mIntraday ? mIntraday[1] : mPm[1];
    const hhmm = mIntraday ? Number(mIntraday[2]) : 1315;
    const window = classifyPtWindow(hhmm, date);

    const j = JSON.parse(fs.readFileSync(path.join(briefsDir, f), "utf8"));
    const regime = parseRegimeFromBrief(j);
    const bos = Array.isArray(j.breakouts) ? j.breakouts : [];
    for (const b of bos) {
      const tk = String(b.ticker || "").toUpperCase().trim();
      if (!tk) continue;
      const key = `${date}|${window}|${tk}`;
      if (seen.has(key)) continue;
      seen.add(key);
      signals.push({
        source: "brief",
        date,
        hhmm,
        window,
        regime,
        ticker: tk,
        px: typeof b.price === "number" && b.price > 0 ? b.price : null,
        chgPct: typeof b.chgPct === "number" ? b.chgPct : null,
        zvr: typeof b.zvr === "number" ? b.zvr : null,
        cr: typeof b.cr === "number" ? b.cr : null,
        rs: typeof b.rs === "number" ? b.rs : null,
        layer: b.layer || "",
        note: b.note || "",
        isSkipTrap: /skip|trap|stage 4|avoid/i.test(b.note || ""),
      });
    }
  }
  return signals;
}

// Dataset 2: reports/playbook-YYYY-MM-DD-*.md & reports/combined-YYYY-MM-DD-*.md
export function loadPlaybookTier1(reportsDir = REPORTS_DIR) {
  if (!fs.existsSync(reportsDir)) return [];
  const files = fs
    .readdirSync(reportsDir)
    .filter((f) => /^(playbook|combined)-\d{4}-\d{2}-\d{2}-\d{4}-PT\.md$/.test(f))
    .sort();
  const signals = [];
  const seen = new Set();

  for (const f of files) {
    const m = f.match(/^(playbook|combined)-(\d{4}-\d{2}-\d{2})-(\d{4})-PT\.md$/);
    if (!m) continue;
    const date = m[2];
    const hhmm = Number(m[3]);
    if (hhmm < 630 || hhmm > 1330) continue;
    const window = classifyPtWindow(hhmm, date);

    const txt = fs.readFileSync(path.join(reportsDir, f), "utf8");
    const isRedLight = /RED LIGHT/i.test(txt);
    const isCaution = !isRedLight && /CAUTION/i.test(txt);
    const regime = isRedLight ? "NO" : isCaution ? "CAUTION" : "YES";
    const ldMatch = txt.match(/Leader Damage(?:\s*\((\d+)\)|\s*:\s*\*\*(\d+)\*\*)/);
    const leaderDamage = ldMatch ? Number(ldMatch[1] ?? ldMatch[2] ?? 0) : 0;

    const t1Section = txt.split("## 🎯 Tier-1 Best Setups")[1]?.split("\n## ")[0] || "";
    for (const line of t1Section.split("\n")) {
      if (!line.startsWith("| **")) continue;
      const cols = line.split("|").map((s) => s.trim());
      const tk = (cols[2] || "").replace(/\*/g, "").trim();
      if (!tk || !/^[A-Z][A-Z0-9.-]*$/.test(tk)) continue;
      const pxM = (cols[5] || "").match(/\$([\d.]+)/);
      const chgM = (cols[6] || "").match(/([+-]?[\d.]+)%/);
      const zvrM = (cols[8] || "").match(/([\d.]+)[×x]/i);
      const crM = (cols[9] || "").match(/(\d+)%/);
      const rsM = (cols[10] || "").match(/^(\d+)/);
      const key = `${date}|${window}|${tk}`;
      if (seen.has(key)) continue;
      seen.add(key);
      signals.push({
        source: "tier1",
        date,
        hhmm,
        window,
        regime,
        leaderDamage,
        ticker: tk,
        grade: (cols[3] || "").replace(/\*/g, "").trim(),
        px: pxM ? Number(pxM[1]) : null,
        chgPct: chgM ? Number(chgM[1]) : null,
        zvr: zvrM ? Number(zvrM[1]) : null,
        cr: crM ? Number(crM[1]) : null,
        rs: rsM ? Number(rsM[1]) : null,
        execCheck: cols[11] || "",
      });
    }
  }
  return signals;
}

export function evaluateSignal(sig, ohlcMap) {
  const bars = ohlcMap.get(sig.ticker);
  if (!bars || bars.length < 3) return null;
  const idx = bars.findIndex((b) => b.date === sig.date);
  if (idx < 1) return null;

  const prevBar = bars[idx - 1];
  const day0 = bars[idx];

  let entryPx = sig.px;
  if (entryPx == null && sig.chgPct != null && prevBar.close > 0) {
    entryPx = prevBar.close * (1 + sig.chgPct / 100);
    if (day0.low > 0 && day0.high > 0) {
      entryPx = Math.max(day0.low, Math.min(day0.high, entryPx));
    }
  }
  if (entryPx == null || entryPx <= 0) return null;
  if (sig.window === "power" && sig.px == null) {
    entryPx = day0.close;
  }

  const day0CR = day0.high > day0.low ? ((day0.close - day0.low) / (day0.high - day0.low)) * 100 : 50;
  const day0ChgFromPrev = ((day0.close / prevBar.close) - 1) * 100;
  const day0DriftPct = ((day0.close / entryPx) - 1) * 100;

  const fwd = bars.slice(idx + 1, idx + 6);
  const retAt = (k) => (fwd.length >= k ? ((fwd[k - 1].close / entryPx) - 1) * 100 : null);

  // Simulate -5.0% hard stop over up to 5 trading days
  const stopPx = entryPx * 0.95;
  let stoppedOut = false;
  let stopDay = null;
  let stoppedRet5d = null;
  if (fwd.length >= 1) {
    if (sig.window !== "power" && day0.close <= stopPx) {
      stoppedOut = true;
      stopDay = 0;
      stoppedRet5d = Math.min(-5.0, day0DriftPct);
    } else {
      for (let d = 0; d < fwd.length; d++) {
        const b = fwd[d];
        if (b.open <= stopPx) {
          stoppedOut = true;
          stopDay = d + 1;
          stoppedRet5d = ((b.open / entryPx) - 1) * 100;
          break;
        }
        if (b.low <= stopPx) {
          stoppedOut = true;
          stopDay = d + 1;
          stoppedRet5d = -5.0;
          break;
        }
      }
      if (!stoppedOut) {
        const lastBar = fwd[Math.min(4, fwd.length - 1)];
        stoppedRet5d = ((lastBar.close / entryPx) - 1) * 100;
      }
    }
  }

  // Simulate EOD Squat Cut (exit at Day 0 close if morning/midday entry closes with CR < 25%)
  let eodSquatCutRet = stoppedRet5d;
  const didEodSquatCut = sig.window !== "power" && day0CR < 25;
  if (didEodSquatCut) {
    eodSquatCutRet = day0DriftPct;
  }

  const closeTo1d = fwd.length >= 1 ? ((fwd[0].close / day0.close) - 1) * 100 : null;
  const closeTo3d = fwd.length >= 3 ? ((fwd[2].close / day0.close) - 1) * 100 : null;
  const closeTo5d = fwd.length >= 5 ? ((fwd[4].close / day0.close) - 1) * 100 : null;

  return {
    ...sig,
    entryPx,
    day0Close: day0.close,
    day0CR,
    day0ChgFromPrev,
    day0DriftPct,
    day0Held: day0ChgFromPrev > 0 && day0CR >= 60,
    day0Squatted: day0CR < 40 || day0ChgFromPrev <= 0,
    fwdDays: fwd.length,
    ret1d: retAt(1),
    ret3d: retAt(3),
    ret5d: retAt(5),
    stoppedOut,
    stopDay,
    stoppedRet5d,
    didEodSquatCut,
    eodSquatCutRet,
    closeTo1d,
    closeTo3d,
    closeTo5d,
  };
}

export function summarize(rows, label) {
  const valid = rows.filter(Boolean);
  const withFwd = valid.filter((r) => r.stoppedRet5d != null);
  const with1d = valid.filter((r) => r.ret1d != null);
  const with3d = valid.filter((r) => r.ret3d != null);
  const with5d = valid.filter((r) => r.ret5d != null);

  const avg = (arr, fn) => (arr.length ? arr.reduce((s, r) => s + fn(r), 0) / arr.length : null);
  const med = (arr, fn) => {
    if (!arr.length) return null;
    const s = arr.map(fn).sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const pct = (n, d) => (d ? (n / d) * 100 : null);

  const wins = withFwd.filter((r) => r.stoppedRet5d > 0);
  const losses = withFwd.filter((r) => r.stoppedRet5d <= 0);
  const sumW = wins.reduce((s, r) => s + r.stoppedRet5d, 0);
  const sumL = Math.abs(losses.reduce((s, r) => s + r.stoppedRet5d, 0));
  const pf = sumL > 0 ? sumW / sumL : sumW > 0 ? 99 : 0;

  // At $30K position ($1,500 risk on -5% stop): 1% return = $300
  const simPnlUsd = withFwd.reduce((s, r) => s + r.stoppedRet5d * 300, 0);
  const squatCutPnlUsd = withFwd.reduce((s, r) => s + r.eodSquatCutRet * 300, 0);

  return {
    label,
    n: valid.length,
    nFwd: withFwd.length,
    day0HeldPct: pct(valid.filter((r) => r.day0Held).length, valid.length),
    day0SquatPct: pct(valid.filter((r) => r.day0Squatted).length, valid.length),
    avgDay0Drift: avg(valid, (r) => r.day0DriftPct),
    avg1d: avg(with1d, (r) => r.ret1d),
    avg3d: avg(with3d, (r) => r.ret3d),
    avg5dRaw: avg(with5d, (r) => r.ret5d),
    wrStop5d: pct(wins.length, withFwd.length),
    avgStop5d: avg(withFwd, (r) => r.stoppedRet5d),
    medStop5d: med(withFwd, (r) => r.stoppedRet5d),
    stopHitPct: pct(withFwd.filter((r) => r.stoppedOut).length, withFwd.length),
    pf,
    simPnlUsd,
    squatCutAvg: avg(withFwd, (r) => r.eodSquatCutRet),
    squatCutPnlUsd,
  };
}

function fmt(v, suffix = "%", dec = 2) {
  if (v == null || !Number.isFinite(v)) return "—";
  const sign = suffix === "%" && v > 0 ? "+" : "";
  return `${sign}${v.toFixed(dec)}${suffix}`;
}

function fmtUsd(v) {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : "-"}$${Math.abs(Math.round(v)).toLocaleString("en-US")}`;
}

function renderSummaryTable(title, summaries) {
  const lines = [
    `## ${title}`,
    "",
    "| Cohort | N (Fwd) | Day0 Hold% | Day0 Drift | +1d Raw | +3d Raw | +5d (-5% Stop) | WR (-5% Stop) | Stop% | PF | Sim $ (@$1.5K Risk) |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const s of summaries) {
    lines.push(
      `| ${s.label} | ${s.n} (${s.nFwd}) | ${s.day0HeldPct != null ? s.day0HeldPct.toFixed(0) + "%" : "—"} | ${fmt(s.avgDay0Drift)} | ${fmt(s.avg1d)} | ${fmt(s.avg3d)} | ${fmt(s.avgStop5d)} | ${s.wrStop5d != null ? s.wrStop5d.toFixed(1) + "%" : "—"} | ${s.stopHitPct != null ? s.stopHitPct.toFixed(0) + "%" : "—"} | ${s.pf.toFixed(2)} | ${fmtUsd(s.simPnlUsd)} |`
    );
  }
  lines.push("");
  return lines.join("\n");
}

export function renderBacktestMarkdown({ briefEval, tier1Eval, tickerCount, runDate }) {
  const bClean = briefEval.filter((r) => !r.isSkipTrap && (r.rs == null || r.rs >= 75));
  const dates = [...new Set([...bClean, ...tier1Eval].map((r) => r.date))].sort();
  const span = dates.length ? `${dates[0]} → ${dates[dates.length - 1]}` : "—";

  const lines = [
    `# ThemePulse Power Hour, Volume-Confirmation & EOD Squat Backtest`,
    "",
    `_Generated ${runDate} · Sample span: **${dates.length} trading days** (${span}) · Evaluated **${briefEval.length}** brief breakouts + **${tier1Eval.length}** Playbook Tier-1 setups across **${tickerCount}** tickers · Stop model: \`-5.0%\` hard stop, \`$1,500\` risk (\`$30K\` position)._`,
    "",
  ];

  lines.push(
    renderSummaryTable("1. Intraday Breakouts (RS ≥ 75, Excl. Skip Traps): Entry Window Comparison", [
      summarize(bClean.filter((r) => r.window === "morning"), "Morning (6:30–8:59 PT) — ALL"),
      summarize(bClean.filter((r) => r.window === "morning" && (r.zvr ?? 0) >= 1.3 && (r.cr ?? 0) >= 75), "Morning — Vol-Confirmed (ZVR ≥ 1.3×, CR ≥ 75%)"),
      summarize(bClean.filter((r) => r.window === "morning" && ((r.zvr ?? 0) < 1.3 || (r.cr ?? 0) < 75)), "Morning — Thin Vol / Weak CR"),
      summarize(bClean.filter((r) => r.window === "midday"), "Midday (9:00–11:59 PT) — ALL"),
      summarize(bClean.filter((r) => r.window === "power"), "Power Hour (12:00–13:30 PT / PM) — ALL"),
      summarize(bClean.filter((r) => r.window === "power" && (r.zvr ?? 0) >= 1.3 && (r.cr ?? 0) >= 75), "Power Hour — Rule (CR ≥ 75%, ZVR ≥ 1.3×)"),
    ])
  );

  lines.push(
    renderSummaryTable("2. Brief Breakouts by Regime (RED LIGHT / CAUTION vs. GREEN / GO)", [
      summarize(bClean.filter((r) => r.regime === "NO" && r.window === "morning"), "RED LIGHT (NO) — Morning"),
      summarize(bClean.filter((r) => r.regime === "NO" && r.window === "power" && (r.zvr ?? 0) >= 1.3 && (r.cr ?? 0) >= 75), "RED LIGHT (NO) — Power Hour Rule"),
      summarize(bClean.filter((r) => r.regime === "CAUTION" && r.window === "morning"), "CAUTION — Morning"),
      summarize(bClean.filter((r) => r.regime === "CAUTION" && r.window === "power" && (r.zvr ?? 0) >= 1.3 && (r.cr ?? 0) >= 75), "CAUTION — Power Hour Rule"),
      summarize(bClean.filter((r) => r.regime === "YES" && r.window === "morning"), "GREEN (YES) — Morning"),
      summarize(bClean.filter((r) => r.regime === "YES" && r.window === "power" && (r.zvr ?? 0) >= 1.3 && (r.cr ?? 0) >= 75), "GREEN (YES) — Power Hour Rule"),
    ])
  );

  const t1MorningVol = summarize(tier1Eval.filter((r) => r.window === "morning" && (r.zvr ?? 0) >= 1.3 && (r.cr ?? 0) >= 75), "Tier-1 Morning — Vol-Confirmed (ZVR ≥ 1.3×, CR ≥ 75%)");
  const t1MorningThin = summarize(tier1Eval.filter((r) => r.window === "morning" && (r.zvr ?? 0) < 1.3), "Tier-1 Morning — Thin Vol (< 1.3×)");
  const t1PowerRule = summarize(tier1Eval.filter((r) => r.window === "power" && (r.zvr ?? 0) >= 1.3 && (r.cr ?? 0) >= 75), "Tier-1 Power Hour — Rule (CR ≥ 75%, ZVR ≥ 1.3×)");

  lines.push(
    renderSummaryTable("3. Playbook Tier-1 Best Setups (Exact Live $Px): Morning vs. Power Hour", [
      summarize(tier1Eval.filter((r) => r.window === "morning"), "Tier-1 Morning (6:30–8:59 PT) — ALL"),
      t1MorningVol,
      t1MorningThin,
      summarize(tier1Eval.filter((r) => r.window === "midday"), "Tier-1 Midday (9:00–11:59 PT)"),
      summarize(tier1Eval.filter((r) => r.window === "power"), "Tier-1 Power Hour (12:00–13:15 PT) — ALL"),
      t1PowerRule,
    ])
  );

  lines.push(
    renderSummaryTable("4. Tier-1 Setups Split by RED LIGHT Gate", [
      summarize(tier1Eval.filter((r) => r.regime === "NO" && r.window === "morning"), "RED LIGHT — Tier-1 Morning (ALL)"),
      summarize(tier1Eval.filter((r) => r.regime === "NO" && r.window === "morning" && (r.zvr ?? 0) >= 1.3 && (r.cr ?? 0) >= 75), "RED LIGHT — Tier-1 Morning Vol-Confirmed"),
      summarize(tier1Eval.filter((r) => r.regime === "NO" && r.window === "power"), "RED LIGHT — Tier-1 Power Hour (ALL)"),
      summarize(tier1Eval.filter((r) => r.regime === "NO" && r.window === "power" && (r.zvr ?? 0) >= 1.3 && (r.cr ?? 0) >= 75), "RED LIGHT — Tier-1 Power Hour Rule"),
      summarize(tier1Eval.filter((r) => r.regime !== "NO" && r.window === "morning"), "CAUTION/GO — Tier-1 Morning"),
      summarize(tier1Eval.filter((r) => r.regime !== "NO" && r.window === "power"), "CAUTION/GO — Tier-1 Power Hour (ALL)"),
    ])
  );

  const allMorning = [...bClean, ...tier1Eval].filter((r) => r.window === "morning" && r.fwdDays >= 1);
  const squats25 = allMorning.filter((r) => r.day0CR < 25);
  const midCR = allMorning.filter((r) => r.day0CR >= 25 && r.day0CR < 75);
  const strong75 = allMorning.filter((r) => r.day0CR >= 75);

  lines.push("## 5. EOD Squat Cut Test (What Happens Over Next 1–5 Days AFTER Day-0 Close?)");
  lines.push("");
  lines.push("| Day-0 Closing Range (Morning Entries) | N | Avg Day0 Drift | Next +1d (Close→Close) | Next +3d (Close→Close) | Next +5d (Close→Close) | +5d Total (-5% Stop) | Stop-Out% |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const [lbl, grp] of [
    ["Day-0 Squat (CR < 25%)", squats25],
    ["Day-0 Mid (CR 25%–74%)", midCR],
    ["Day-0 Strong (CR ≥ 75%)", strong75],
  ]) {
    const avg = (fn) => {
      const a = grp.map(fn).filter((x) => x != null && Number.isFinite(x));
      return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
    };
    const stopPct = grp.length ? (grp.filter((r) => r.stoppedOut).length / grp.length) * 100 : null;
    lines.push(
      `| ${lbl} | ${grp.length} | ${fmt(avg((r) => r.day0DriftPct))} | ${fmt(avg((r) => r.closeTo1d))} | ${fmt(avg((r) => r.closeTo3d))} | ${fmt(avg((r) => r.closeTo5d))} | ${fmt(avg((r) => r.stoppedRet5d))} | ${stopPct != null ? stopPct.toFixed(0) + "%" : "—"} |`
    );
  }
  lines.push("");

  const mHold = summarize(allMorning, "Morning ALL — Hold Overnight (-5% Stop)");
  const squatDeltaUsd = mHold.squatCutPnlUsd - mHold.simPnlUsd;
  lines.push(
    `- **Morning EOD Squat Cut Impact (@ $1.5K Risk)**: Hold Overnight = **${fmtUsd(mHold.simPnlUsd)}** (avg ${fmt(mHold.avgStop5d)}) vs. Cut EOD Squats (\`CR < 25%\`) = **${fmtUsd(mHold.squatCutPnlUsd)}** (avg ${fmt(mHold.squatCutAvg)}) → Delta: **${fmtUsd(squatDeltaUsd)}** across ${squats25.length}/${allMorning.length} squat cuts.`
  );
  lines.push("");

  lines.push("## Rule Calibration Check");
  lines.push("");
  lines.push(
    `- **Tier-1 Morning Vol-Confirmed (\`ZVR ≥ 1.3×, CR ≥ 75%\`)**: N=${t1MorningVol.nFwd} · PF **${t1MorningVol.pf.toFixed(2)}** · WR **${t1MorningVol.wrStop5d != null ? t1MorningVol.wrStop5d.toFixed(1) + "%" : "—"}** · Stop% **${t1MorningVol.stopHitPct != null ? t1MorningVol.stopHitPct.toFixed(0) + "%" : "—"}** · Sim **${fmtUsd(t1MorningVol.simPnlUsd)}**`
  );
  lines.push(
    `- **Tier-1 Morning Thin Vol (\`ZVR < 1.3×\`)**: N=${t1MorningThin.nFwd} · PF **${t1MorningThin.pf.toFixed(2)}** · WR **${t1MorningThin.wrStop5d != null ? t1MorningThin.wrStop5d.toFixed(1) + "%" : "—"}** · Stop% **${t1MorningThin.stopHitPct != null ? t1MorningThin.stopHitPct.toFixed(0) + "%" : "—"}** · Sim **${fmtUsd(t1MorningThin.simPnlUsd)}**`
  );
  lines.push(
    `- **Tier-1 Power Hour Rule (\`CR ≥ 75%, ZVR ≥ 1.3×\`)**: N=${t1PowerRule.nFwd} · PF **${t1PowerRule.pf.toFixed(2)}** · WR **${t1PowerRule.wrStop5d != null ? t1PowerRule.wrStop5d.toFixed(1) + "%" : "—"}** · Stop% **${t1PowerRule.stopHitPct != null ? t1PowerRule.stopHitPct.toFixed(0) + "%" : "—"}** · Sim **${fmtUsd(t1PowerRule.simPnlUsd)}**`
  );
  lines.push("");

  return lines.join("\n");
}

async function main() {
  const noWrite = process.argv.includes("--no-write");
  const briefSigs = loadBriefBreakouts();
  const tier1Sigs = loadPlaybookTier1();
  const allTickers = [...briefSigs.map((s) => s.ticker), ...tier1Sigs.map((s) => s.ticker), "SPY", "QQQ"];

  console.error(`Parsed ${briefSigs.length} brief breakout signals and ${tier1Sigs.length} playbook Tier-1 signals.`);
  console.error(`Fetching daily OHLC for ${new Set(allTickers).size} unique tickers from ${BASE_URL}/api/ohlc...`);

  const token = await getToken();
  const ohlcMap = await fetchDailyOhlcAll(allTickers, token);
  console.error(`Fetched daily OHLC for ${ohlcMap.size} tickers.`);

  const briefEval = briefSigs.map((s) => evaluateSignal(s, ohlcMap)).filter(Boolean);
  const tier1Eval = tier1Sigs.map((s) => evaluateSignal(s, ohlcMap)).filter(Boolean);

  const runDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
  const md = renderBacktestMarkdown({
    briefEval,
    tier1Eval,
    tickerCount: ohlcMap.size,
    runDate,
  });

  if (!noWrite) {
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    const latestPath = path.join(REPORTS_DIR, "backtest-latest.md");
    const datedPath = path.join(REPORTS_DIR, `backtest-${runDate}.md`);
    fs.writeFileSync(latestPath, md, "utf8");
    fs.writeFileSync(datedPath, md, "utf8");
    console.error(`Saved ${latestPath} and ${datedPath}`);
  }

  console.log(md);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error("Backtest failed:", err?.message || err);
    const code = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|fetch failed|TimeoutError/i.test(String(err?.message || err)) ? 2 : 1;
    process.exit(code);
  });
}
