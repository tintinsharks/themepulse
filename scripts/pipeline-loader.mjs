import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeDashboardCore, mergeFundamentals } from "../src/dashboardCodec.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, "..");
const DEFAULT_BASE_URL = "https://themepulse.vercel.app";

function readJsonFile(root, rel) {
  const fullPath = path.join(root, rel);
  if (!fs.existsSync(fullPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(fullPath, "utf8"));
  } catch {
    return null;
  }
}

function extractRunDate(dash) {
  const raw = dash?.pipeline_meta?.last_run || dash?.generated || "";
  return typeof raw === "string" ? raw.trim() : "";
}

function hasCoreStocksStructure(payload) {
  if (!payload || typeof payload !== "object") return false;
  const st = payload.stocks;
  if (Array.isArray(st)) return true;
  return Boolean(st && Array.isArray(st._cols) && Array.isArray(st._rows));
}

function coreStockCount(payload) {
  const st = payload?.stocks;
  if (Array.isArray(st)) return st.length;
  if (st && Array.isArray(st._rows)) return st._rows.length;
  return 0;
}

export function isRemoteNewer(remoteTs, localTs) {
  if (!remoteTs) return false;
  if (!localTs) return true;
  if (remoteTs === localTs) return false;
  const remoteMs = Date.parse(remoteTs);
  const localMs = Date.parse(localTs);
  if (Number.isFinite(remoteMs) && Number.isFinite(localMs)) {
    return remoteMs > localMs;
  }
  return String(remoteTs) > String(localTs);
}

async function fetchJson(url, fetchImpl, timeoutMs) {
  try {
    const opts = {};
    if (typeof timeoutMs === "number" && timeoutMs > 0 && typeof AbortSignal?.timeout === "function") {
      opts.signal = AbortSignal.timeout(timeoutMs);
    }
    const res = await fetchImpl(url, opts);
    if (!res || !res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function loadPipelineBundle({
  root = DEFAULT_ROOT,
  baseUrl = DEFAULT_BASE_URL,
  offline = false,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
} = {}) {
  const resolvedRoot = root || DEFAULT_ROOT;
  const base = (baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");

  const localDash = readJsonFile(resolvedRoot, "public/dashboard_data.json");
  const localRot = readJsonFile(resolvedRoot, "public/data/rs_rotation.json");
  const localHist = readJsonFile(resolvedRoot, "public/data/rank_history.json");
  const localChain = readJsonFile(resolvedRoot, "public/data/chain_layers.json");
  const localLb = readJsonFile(resolvedRoot, "public/data/layer_breadth.json");
  const localProfiles = readJsonFile(resolvedRoot, "public/data/rvol_profiles.json");
  const localMonitor = readJsonFile(resolvedRoot, "public/market_monitor.json");

  const localRun = extractRunDate(localDash);
  const hasLocalStocks = Array.isArray(localDash?.stocks) && localDash.stocks.length > 0;

  let remoteRun = "";
  let useRemote = false;
  let remoteDash = null;
  let remoteRot = null;
  let remoteHist = null;
  let remoteChain = null;
  let remoteLb = null;
  let remoteProfiles = null;
  let remoteMonitor = null;

  if (!offline && typeof fetchImpl === "function") {
    const remoteCore = await fetchJson(`${base}/data/dashboard_core.json`, fetchImpl, timeoutMs);
    if (remoteCore && typeof remoteCore === "object") {
      remoteRun = extractRunDate(remoteCore);
      const remoteValid = hasCoreStocksStructure(remoteCore);
      const remoteCount = coreStockCount(remoteCore);
      const remoteIsNewer =
        remoteValid &&
        (!hasLocalStocks || (remoteCount > 0 && isRemoteNewer(remoteRun, localRun)));

      if (remoteIsNewer) {
        const [fund, rot, hist, chain, lb, profiles, monitor] = await Promise.all([
          fetchJson(`${base}/data/fundamentals.json`, fetchImpl, timeoutMs),
          fetchJson(`${base}/data/rs_rotation.json`, fetchImpl, timeoutMs),
          fetchJson(`${base}/data/rank_history.json`, fetchImpl, timeoutMs),
          fetchJson(`${base}/data/chain_layers.json`, fetchImpl, timeoutMs),
          fetchJson(`${base}/data/layer_breadth.json`, fetchImpl, timeoutMs),
          fetchJson(`${base}/data/rvol_profiles.json`, fetchImpl, timeoutMs),
          fetchJson(`${base}/market_monitor.json`, fetchImpl, timeoutMs),
        ]);

        const decoded = decodeDashboardCore(remoteCore);
        remoteDash = mergeFundamentals(decoded, fund);
        remoteRot = rot;
        remoteHist = hist;
        remoteChain = chain;
        remoteLb = lb;
        remoteProfiles = profiles;
        remoteMonitor = monitor;
        useRemote = true;
      }
    }
  }

  const dash = useRemote ? remoteDash : localDash;
  const rot = useRemote ? (remoteRot?.layers ? remoteRot : localRot) : localRot;
  const hist = (useRemote ? remoteHist ?? localHist : localHist) ?? {};
  const chain = useRemote
    ? (Array.isArray(remoteChain) ? remoteChain : (Array.isArray(localChain) ? localChain : []))
    : (Array.isArray(localChain) ? localChain : []);
  const lb = (useRemote ? remoteLb ?? localLb : localLb) ?? {};
  const profiles = (useRemote ? remoteProfiles ?? localProfiles : localProfiles) ?? null;
  const monitor = (useRemote ? remoteMonitor ?? localMonitor : localMonitor) ?? null;

  if (!dash?.stocks || !rot?.layers) {
    throw new Error("Missing dashboard_data stocks or rs_rotation layers (neither local nor remote available)");
  }

  const pipelineSource = useRemote ? "remote" : "local";
  const pipelineDate = extractRunDate(dash) || "unknown";

  return {
    dash,
    rot,
    hist,
    chain,
    lb,
    profiles,
    monitor,
    pipelineSource,
    pipelineDate,
    localDate: localRun || null,
    remoteDate: remoteRun || null,
  };
}
