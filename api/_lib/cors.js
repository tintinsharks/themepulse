// api/_lib/cors.js — Shared CORS helper for Vercel serverless API routes.
// Underscore directory `api/_lib/` is excluded from Vercel's 12-function cap.

export const ALLOWED_ORIGINS = new Set([
  "https://themepulse.vercel.app",
  "http://localhost:5173",
  "http://localhost:4173",
  "http://localhost:3000",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:4173",
]);

function normalizeOrigin(raw) {
  const trimmed = String(raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function isAllowedOrigin(origin) {
  if (typeof origin !== "string" || !origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;

  const vercelUrl = normalizeOrigin(process.env.VERCEL_URL);
  if (vercelUrl && origin === vercelUrl) return true;

  const vercelBranchUrl = normalizeOrigin(process.env.VERCEL_BRANCH_URL);
  if (vercelBranchUrl && origin === vercelBranchUrl) return true;

  return false;
}

export function applyCors(
  req,
  res,
  { methods = "GET, OPTIONS", headers = "Content-Type, Authorization" } = {}
) {
  const origin = req?.headers?.origin;
  const allowed = isAllowedOrigin(origin);
  if (allowed) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", methods);
  res.setHeader("Access-Control-Allow-Headers", headers);
  return allowed;
}
