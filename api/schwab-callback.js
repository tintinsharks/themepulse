// api/schwab-callback.js — Charles Schwab OAuth 2.0 Handler
// Matches Schwab Portal Callback URL: https://themepulse.vercel.app/api/schwab-callback
//
// Routes:
//   GET /api/schwab-callback?action=status  (PIN Bearer auth) → Schwab connection status & expiry
//   GET /api/schwab-callback?action=login   (PIN Bearer auth) → Returns signed Schwab OAuth authorize URL
//   GET /api/schwab-callback?code=...&state=... (Schwab redirect) → Exchanges code, persists to Upstash Redis, redirects to /?view=strangle&schwab=connected

import { requireAuth } from "./auth.js";
import { applyCors } from "./_lib/cors.js";
import {
  buildSchwabAuthorizeUrl,
  exchangeSchwabCode,
  getSchwabStatus,
  isSchwabConfigured,
  verifyOAuthState,
} from "./_lib/schwab.js";

export const config = { maxDuration: 15 };

function htmlMessage(title, detail, isError = false) {
  const color = isError ? "#f87171" : "#4ade80";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>
<body style="background:#090e1a;color:#f1f5f9;font-family:ui-monospace,Menlo,monospace;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;">
  <div style="max-width:480px;background:#0f172a;border:1px solid rgba(148,163,184,0.25);border-radius:12px;padding:22px 24px;">
    <h2 style="margin:0 0 8px;color:${color};font-size:16px;">${title}</h2>
    <p style="margin:0 0 16px;color:#cbd5e1;font-size:13px;line-height:1.5;">${detail}</p>
    <a href="/?view=strangle" style="display:inline-block;padding:7px 14px;border-radius:6px;background:rgba(56,189,248,0.18);border:1px solid rgba(56,189,248,0.55);color:#38bdf8;text-decoration:none;font-weight:700;font-size:12px;">Return to ThemePulse Strangle Studio →</a>
  </div>
</body></html>`;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: "GET, OPTIONS" });
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "GET only" });

  const { action, code, state, error: oauthErr, error_description: oauthErrDesc } = req.query || {};

  // ── 1. Authenticated JSON endpoints for ThemePulse frontend ────────────────
  if (action === "status") {
    if (!requireAuth(req, res)) return;
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const status = await getSchwabStatus();
      return res.status(200).json({ ok: true, ...status });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e?.message || "Schwab status check failed" });
    }
  }

  if (action === "login") {
    if (!requireAuth(req, res)) return;
    res.setHeader("Cache-Control", "private, no-store");
    if (!isSchwabConfigured()) {
      return res.status(503).json({
        ok: false,
        error: "SCHWAB_CLIENT_ID and SCHWAB_CLIENT_SECRET must be set in Vercel Environment Variables",
      });
    }
    try {
      const authUrl = buildSchwabAuthorizeUrl();
      return res.status(200).json({ ok: true, authUrl });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e?.message || "Failed to build Schwab auth URL" });
    }
  }

  // ── 2. Browser OAuth Redirect Callback from Schwab ─────────────────────────
  res.setHeader("Cache-Control", "private, no-store");
  if (oauthErr) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res
      .status(400)
      .send(htmlMessage("Schwab Login Cancelled / Failed", String(oauthErrDesc || oauthErr), true));
  }

  if (!code) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res
      .status(400)
      .send(htmlMessage("Missing Authorization Code", "Start Schwab login from the Connect Schwab button inside ThemePulse.", true));
  }

  if (!verifyOAuthState(state)) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res
      .status(403)
      .send(htmlMessage("Invalid or Expired OAuth State", "Please click Connect Schwab inside ThemePulse again (login links expire after 15 minutes).", true));
  }

  try {
    await exchangeSchwabCode(code);
    res.writeHead(302, { Location: "/?view=strangle&schwab=connected" });
    return res.end();
  } catch (e) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res
      .status(502)
      .send(htmlMessage("Schwab Token Exchange Failed", String(e?.message || "Unknown error"), true));
  }
}
