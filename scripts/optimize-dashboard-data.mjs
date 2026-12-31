// Build-time optimizer for public/dashboard_data.json -> dist/data/{dashboard_core,fundamentals}.json.
// Never mutates public/dashboard_data.json so stock-pipeline pushes stay conflict-free.
//
// Usage:
//   node scripts/optimize-dashboard-data.mjs [srcPath] [outDir]
// Defaults:
//   srcPath = public/dashboard_data.json
//   outDir  = dist/data

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { encodeDashboardSplit } from "../src/dashboardCodec.js";
import { updatePowerFlagHistoryFile } from "./update-power-flag-history.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

export function optimizeDashboardData({
  srcPath = path.join(ROOT, "public/dashboard_data.json"),
  outDir = path.join(ROOT, "dist/data"),
  quiet = false,
} = {}) {
  if (!fs.existsSync(srcPath)) {
    if (!quiet) console.warn(`[optimize-dashboard] skipped: ${srcPath} not found`);
    return null;
  }

  const rawBuf = fs.readFileSync(srcPath);
  const raw = JSON.parse(rawBuf.toString("utf8"));
  const { core, fundamentals, stats } = encodeDashboardSplit(raw);

  fs.mkdirSync(outDir, { recursive: true });
  const coreJson = JSON.stringify(core);
  const fundJson = JSON.stringify(fundamentals);

  const corePath = path.join(outDir, "dashboard_core.json");
  const fundPath = path.join(outDir, "fundamentals.json");
  fs.writeFileSync(corePath, coreJson);
  fs.writeFileSync(fundPath, fundJson);

  updatePowerFlagHistoryFile({
    srcDashPath: srcPath,
    outPath: path.join(outDir, "power_flag_history.json"),
    quiet,
  });

  const rawGz = zlib.gzipSync(rawBuf).length;
  const coreGz = zlib.gzipSync(coreJson).length;
  const fundGz = zlib.gzipSync(fundJson).length;
  const rawPct = Math.round((1 - coreJson.length / rawBuf.length) * 100);
  const gzPct = Math.round((1 - coreGz / rawGz) * 100);

  const summary = {
    corePath,
    fundPath,
    rawBytes: rawBuf.length,
    coreBytes: coreJson.length,
    fundBytes: fundJson.length,
    rawGzipBytes: rawGz,
    coreGzipBytes: coreGz,
    fundGzipBytes: fundGz,
    rawSavingsPct: rawPct,
    gzipSavingsPct: gzPct,
    ...stats,
  };

  if (!quiet) {
    console.log(
      `[optimize-dashboard] ${stats.stockCount} stocks (${stats.columnCount} cols) | ` +
      `raw ${(rawBuf.length / 1e6).toFixed(2)} MB -> core ${(coreJson.length / 1e6).toFixed(2)} MB (-${rawPct}%) + ` +
      `fundamentals ${(fundJson.length / 1e6).toFixed(2)} MB | ` +
      `gzip ${(rawGz / 1024).toFixed(0)} KB -> core ${(coreGz / 1024).toFixed(0)} KB (-${gzPct}%) + ` +
      `fundamentals ${(fundGz / 1024).toFixed(0)} KB`
    );
  }
  return summary;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const srcPath = process.argv[2] ? path.resolve(process.argv[2]) : undefined;
  const outDir = process.argv[3] ? path.resolve(process.argv[3]) : undefined;
  optimizeDashboardData({ srcPath, outDir });
}
