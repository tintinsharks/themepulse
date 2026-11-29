import crypto from "crypto";
import { applyCors } from "./_lib/cors.js";

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function getSecret() {
  return process.env.TP_SESSION_SECRET || "";
}

function createToken(pin) {
  const secret = getSecret();
  if (!secret) throw new Error("TP_SESSION_SECRET not configured");
  const payload = Buffer.from(JSON.stringify({ pin, ts: Date.now() })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  const secret = getSecret();
  if (!token || !secret || !process.env.TP_PIN) return false;
  try {
    const [payload, sig] = token.split(".");
    if (!payload || !sig) return false;
    const expected = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
    if (!safeEqual(sig, expected)) return false;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (Date.now() - data.ts > 30 * 24 * 60 * 60 * 1000) return false;
    return safeEqual(String(data.pin ?? ""), process.env.TP_PIN);
  } catch {
    return false;
  }
}

function extractBearer(req) {
  const auth = req.headers?.authorization || "";
  return auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
}

function requireAuth(req, res) {
  if (!process.env.TP_PIN || !getSecret()) {
    res.setHeader("Cache-Control", "private, no-store");
    res.status(503).json({ ok: false, error: "Auth not configured (set TP_PIN and TP_SESSION_SECRET)" });
    return false;
  }
  if (!verifyToken(extractBearer(req))) {
    res.setHeader("Cache-Control", "private, no-store");
    res.status(401).json({ ok: false, error: "PIN unlock required" });
    return false;
  }
  return true;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: "GET, POST, OPTIONS" });
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method === "OPTIONS") return res.status(200).end();

  if (req.method === "GET") {
    const configured = Boolean(process.env.TP_PIN && getSecret());
    if (req.query?.health === "1" || req.query?.health === "true") {
      return res.status(200).json({
        ok: true,
        configured,
        redisConfigured: Boolean(
          process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
        ),
        fmpConfigured: Boolean(process.env.FMP_API_KEY),
        geminiConfigured: Boolean((process.env.GEMINI_API_KEY || "").trim()),
        nodeVersion: process.version,
      });
    }
    const authenticated = configured && verifyToken(extractBearer(req));
    return res.status(200).json({ ok: true, configured, authenticated });
  }

  if (req.method !== "POST") return res.status(405).json({ error: "GET or POST only" });

  const { pin } = req.body || {};
  if (!pin) return res.status(400).json({ ok: false, error: "PIN required" });
  if (!process.env.TP_PIN || !getSecret()) {
    return res.status(500).json({ ok: false, error: "Auth not configured" });
  }
  if (!safeEqual(String(pin), process.env.TP_PIN)) {
    return res.status(401).json({ ok: false, error: "Invalid PIN" });
  }

  return res.status(200).json({ ok: true, token: createToken(pin) });
}

export { verifyToken, createToken, extractBearer, requireAuth };
