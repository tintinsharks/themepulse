#!/usr/bin/env node
// ThemePulse Preset Screens CLI — compact Pullback · Early · Tight Bases · ★ Go-To output
// for external Desk Brief automations, prompts, and intraday email generators.
//
// Usage:
//   node scripts/preset-screens.mjs             # compact Markdown (live quotes if TP_PIN set, else EOD)
//   node scripts/preset-screens.mjs --json      # structured JSON matching Desk Brief presetScreens schema
//   node scripts/preset-screens.mjs --offline   # force EOD pipeline data (no network calls)
//   node scripts/preset-screens.mjs --limit 8   # max picks per preset (default: 8)

import { buildCompactPresetSnapshot, runZangerScan } from "./zanger-scan.mjs";

const fmtPct = (v, d = 1) =>
  typeof v === "number" && Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(d)}%` : "—";

function formatMarkdown(payload) {
  const isPremarket = payload.phase === "premarket";
  const lines = [];
  lines.push(`## ThemePulse Screen Presets — ${payload.et}`);
  lines.push(`_Mode: ${payload.mode} · Pipeline: ${payload.pipelineDate}_`);
  lines.push("");

  const secs = [
    payload.presetScreens?.pullback,
    ...(!isPremarket ? [payload.presetScreens?.early] : []),
    payload.presetScreens?.tightBases,
  ].filter(Boolean);

  for (const sec of secs) {
    const isPb = sec.id === "pullback";
    lines.push(`### ${sec.title} (${sec.totalMatched} matched)`);
    if (!sec.picks.length) {
      lines.push("_No stocks currently match._");
      lines.push("");
      continue;
    }
    lines.push(`| Grade | Ticker | Theme · Layer | RS | Chg% | ${isPb ? "vs 20d" : "Opn%"} | ZVR | ADR | Tags |`);
    lines.push("|-------|--------|---------------|---:|-----:|------:|----:|----:|------|");
    for (const p of sec.picks) {
      const mid = isPb ? fmtPct(p.sma20Pct) : fmtPct(p.fromOpen);
      lines.push(
        `| **${p.grade} ${p.aPlusScore}** | **${p.ticker}** | ${p.theme} · ${p.layer} | ${p.rs ?? "—"} | ${fmtPct(p.chg)} | ${mid} | ${p.zvr != null ? `${p.zvr.toFixed(1)}x` : "—"} | ${p.adr != null ? `${p.adr.toFixed(1)}%` : "—"} | ${p.tags.join(" ") || "—"} |`
      );
    }
    lines.push(`- **Quick Copy**: \`${sec.picks.map((p) => p.ticker).join(",")}\``);
    lines.push("");
  }

  if (!isPremarket && payload.goTo?.topPicks?.length) {
    const gc = payload.goTo.gradeCounts || {};
    lines.push(`### ★ Go-To Top Leaders (${payload.goTo.totalMatched} matched · ${gc["A+"] || 0} A+ · ${gc.A || 0} A)`);
    lines.push("| Grade | Ticker | Theme · Layer | RS | Chg% | ZVR | CR% | ADR |");
    lines.push("|-------|--------|---------------|---:|-----:|----:|----:|----:|");
    for (const m of payload.goTo.topPicks) {
      lines.push(
        `| **${m.grade} ${m.aPlusScore}** | **${m.ticker}**${m.isBreakout ? " 🔥" : ""} | ${m.theme} · ${m.layer} | ${m.rs ?? "—"} | ${fmtPct(m.chg)} | ${m.zvr != null ? `${m.zvr.toFixed(1)}x` : "—"} | ${m.cr != null ? `${m.cr}%` : "—"} | ${m.adr != null ? `${m.adr.toFixed(1)}%` : "—"} |`
      );
    }
    lines.push(`- **Quick Copy**: \`${payload.goTo.topPicks.map((m) => m.ticker).join(",")}\``);
    lines.push("");
  }

  return lines.join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const offline = args.includes("--offline");
  const limIdx = args.indexOf("--limit");
  const limit = limIdx >= 0 && Number.isFinite(Number(args[limIdx + 1]))
    ? Math.max(1, Math.min(20, Number(args[limIdx + 1])))
    : 8;

  const res = await runZangerScan({ offline, write: false });
  const payload = buildCompactPresetSnapshot(res, { limit });
  process.stdout.write(asJson ? `${JSON.stringify(payload, null, 2)}\n` : formatMarkdown(payload));
}

main().catch((err) => {
  console.error("preset-screens error:", err?.message || err);
  process.exit(1);
});
