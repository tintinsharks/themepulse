// ── Trade alerts: polls live quotes for portfolio ∪ focus ∪ watchlist ∪ customAlerts
// during RTH and fires when (a) a name crosses its DE trigger, (b) a watched name
// fires BO conditions, (c) a PORTFOLIO name shows heavy distribution, or (d) an
// armed custom alert triggers (above pivot, below stop, or ORH break). Deduped per
// ticker+type per day; optional desktop notifications + opt-in Web Audio chime.

import { useEffect, useState } from "react";
import { quoteStore } from "../liveQuotes.js";
import { closingRange, sessionElapsedFrac } from "../lead/math.js";
import {
  useLocalStorageList,
  useCustomAlerts,
  evaluateCustomAlert,
} from "../hooks/useUserData.js";

export const ALERTS_AUDIO_KEY = "tp-alerts-audio";

export function isAlertAudioEnabled() {
  try {
    return localStorage.getItem(ALERTS_AUDIO_KEY) === "1";
  } catch {
    return false;
  }
}

export function setAlertAudioEnabled(enabled) {
  try {
    localStorage.setItem(ALERTS_AUDIO_KEY, enabled ? "1" : "0");
    window.dispatchEvent(new CustomEvent("tp-alerts-audio-changed", { detail: !!enabled }));
  } catch { /* noop */ }
}

/** Gentle two-note Web Audio API sine chime (opt-in only, silently no-ops if unavailable). */
export function playAlertChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [
      { freq: 880, start: 0, dur: 0.11 },
      { freq: 1174.66, start: 0.09, dur: 0.14 },
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      gain.gain.setValueAtTime(0.0001, now + n.start);
      gain.gain.exponentialRampToValueAtTime(0.06, now + n.start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.01);
    }
    setTimeout(() => {
      try { ctx.close(); } catch { /* noop */ }
    }, 350);
  } catch { /* ignore audio errors */ }
}

export function useTradeAlerts(stockMap) {
  const [portfolio] = useLocalStorageList("themepulse-portfolio");
  const [focus] = useLocalStorageList("themepulse-focus");
  const [watchlist] = useLocalStorageList("themepulse-watchlist");
  const { alerts: customAlerts } = useCustomAlerts();
  const [alerts, setAlerts] = useState([]);
  const seenKey = () => `tp-alerts-seen-${new Date().toISOString().slice(0, 10)}`;
  const customSig = (customAlerts || [])
    .map((a) => `${a.id}:${a.ticker}:${a.type}:${a.price ?? ""}`)
    .join(",");

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const et = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
      const day = et.getDay();
      const mins = et.getHours() * 60 + et.getMinutes();
      if (day === 0 || day === 6 || mins < 570 || mins >= 960) return; // RTH Mon-Fri only
      const alertTickers = (customAlerts || []).map((a) => a.ticker).filter(Boolean);
      const alertSet = new Set(alertTickers);
      const names = [...new Set([...portfolio, ...focus, ...watchlist, ...alertTickers])]
        .filter((t) => stockMap?.[t] || alertSet.has(t));
      if (!names.length) return;
      try {
        const qMap = await quoteStore.fetchQuotes(names, { maxAgeMs: 50000 });
        const qs = [...qMap.values()];
        const frac = Math.max(0.02, sessionElapsedFrac());
        let seen; try { seen = new Set(JSON.parse(localStorage.getItem(seenKey()) || "[]")); } catch { seen = new Set(); }
        const fresh = [];
        const timeStr = et.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
        const push = (t, type, msg, dedupKey) => {
          const k = dedupKey || `${t}|${type}`;
          if (seen.has(k)) return;
          seen.add(k);
          fresh.push({ t, type, msg, time: timeStr });
        };

        qs.forEach((q) => {
          const t = q?.ticker; if (!t) return;
          const st = stockMap?.[t] || {};
          const price = q.rthPrice ?? q.price;
          const chg = q.change;
          const vol = q.volume;
          const avg = st.avg_vol_10d_prior || st.avg_volume_raw || q.avgVolume || 0;
          let zvr = null;
          if (vol && avg > 0) {
            zvr = Math.round((vol / (avg * frac)) * 100);
            if (chg != null && chg < 0) zvr = -zvr;
          }
          const cr = closingRange(q, st);
          // (a) DE trigger break
          if (st.de_ready && st.de_trigger && price != null && price >= st.de_trigger) {
            push(t, "DE", `crossed its DE trigger ${st.de_trigger} — delayed-entry breakout`);
          }
          // (b) BO firing (portfolio, focus, or watchlist)
          if ((st.off_52w_high ?? -100) >= -6 && chg != null && chg > 0 && chg >= (st.adr_pct || 4) &&
              zvr != null && zvr >= 130 && cr != null && cr >= 60) {
            push(t, "BO", `breakout conditions firing (+${chg.toFixed(1)}%, ZVR ${zvr}%)`);
          }
          // (c) DIST on a portfolio holding
          if (portfolio.includes(t) && zvr != null && zvr <= -180) {
            push(t, "DIST", `heavy distribution (ZVR ${zvr}%) — holdings guard`);
          }
        });

        // (d) Armed custom alerts (above pivot / below stop / ORH break)
        for (const al of customAlerts || []) {
          const q = qMap.get(al.ticker);
          const st = stockMap?.[al.ticker];
          const hit = evaluateCustomAlert(al, q, st);
          if (hit) {
            push(hit.ticker, hit.type, hit.msg, hit.dedupKey);
          }
        }

        if (fresh.length && !stop) {
          try { localStorage.setItem(seenKey(), JSON.stringify([...seen])); } catch { /* noop */ }
          setAlerts((prev) => [...fresh, ...prev].slice(0, 30));
          if (isAlertAudioEnabled()) {
            playAlertChime();
          }
          if (typeof window.Notification !== "undefined" && window.Notification.permission === "granted" &&
              localStorage.getItem("tp-alerts-desktop") === "1") {
            fresh.forEach((a) => { try { new window.Notification(`${a.t} — ${a.type}`, { body: a.msg }); } catch { /* noop */ } });
          }
        }
      } catch { /* ignore */ }
    };
    tick();
    const id = setInterval(tick, 60000);
    return () => { stop = true; clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [portfolio.join(","), focus.join(","), watchlist.join(","), customSig, stockMap]);
  return alerts;
}

export function AlertsBell({ alerts, onTicker, ARIA }) {
  const [open, setOpen] = useState(false);
  const [desk, setDesk] = useState(() => {
    try { return localStorage.getItem("tp-alerts-desktop") === "1"; } catch { return false; }
  });
  const [audioOn, setAudioOn] = useState(isAlertAudioEnabled);
  const { alerts: customAlerts } = useCustomAlerts();

  useEffect(() => {
    const onAudioChanged = (e) => {
      if (typeof e?.detail === "boolean") setAudioOn(e.detail);
      else setAudioOn(isAlertAudioEnabled());
    };
    window.addEventListener("tp-alerts-audio-changed", onAudioChanged);
    return () => window.removeEventListener("tp-alerts-audio-changed", onAudioChanged);
  }, []);

  const toggleDesk = async () => {
    if (!desk && typeof window.Notification !== "undefined" && window.Notification.permission !== "granted") {
      const perm = await window.Notification.requestPermission();
      if (perm !== "granted") return;
    }
    const n = !desk; setDesk(n);
    try { localStorage.setItem("tp-alerts-desktop", n ? "1" : "0"); } catch { /* noop */ }
  };

  const toggleAudio = () => {
    const next = !audioOn;
    setAudioOn(next);
    setAlertAudioEnabled(next);
    if (next) playAlertChime();
  };

  const C = {
    DE: "#fb923c",
    BO: "#a855f7",
    DIST: "#ef4444",
    PIVOT: ARIA.cyan || "#22d3ee",
    STOP: ARIA.red || "#ef4444",
    ORH: ARIA.green || "#22c55e",
  };

  return (
    <div style={{ position: "fixed", bottom: 16, right: 16, zIndex: 60, fontFamily: "monospace" }}>
      {open && (
        <div style={{ position: "absolute", bottom: 40, right: 0, width: 310, maxHeight: 340, overflowY: "auto", background: ARIA.bgCard, border: `1px solid ${ARIA.border}`, borderRadius: 8, boxShadow: ARIA.shadow || "0 8px 24px rgba(0,0,0,0.5)", padding: 8 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, marginBottom: 6 }}>
            <span style={{ fontSize: 9, fontWeight: 800, color: ARIA.text, textTransform: "uppercase", letterSpacing: 0.5 }}>
              Trade alerts{customAlerts.length ? ` · ${customAlerts.length} armed` : ""}
            </span>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <button
                type="button"
                onClick={toggleAudio}
                title="Play a gentle Web Audio chime when an alert fires (opt-in)"
                style={{ fontSize: 7.5, padding: "1px 6px", borderRadius: 3, cursor: "pointer", fontFamily: "monospace", border: `1px solid ${audioOn ? ARIA.cyan || ARIA.green : ARIA.border}`, color: audioOn ? ARIA.cyan || ARIA.green : ARIA.textMuted, background: "transparent" }}
              >
                {audioOn ? "🔊 chime" : "🔇 chime"}
              </button>
              <button
                type="button"
                onClick={toggleDesk}
                title="Fire desktop notifications when new alerts arrive"
                style={{ fontSize: 7.5, padding: "1px 6px", borderRadius: 3, cursor: "pointer", fontFamily: "monospace", border: `1px solid ${desk ? ARIA.green : ARIA.border}`, color: desk ? ARIA.green : ARIA.textMuted, background: "transparent" }}
              >
                {desk ? "✓ desktop" : "desktop off"}
              </button>
            </div>
          </div>
          {alerts.length === 0 && (
            <div style={{ fontSize: 8.5, color: ARIA.textMuted, padding: "6px 0", lineHeight: 1.4 }}>
              No alerts today. Watches portfolio, focus, watchlist &amp; armed custom alerts (pivot / stop / ORH) during market hours.
            </div>
          )}
          {alerts.map((a, i) => (
            <div key={i} onClick={() => { onTicker && onTicker(a.t); setOpen(false); }}
              style={{ display: "flex", alignItems: "baseline", gap: 6, padding: "3px 4px", borderRadius: 4, cursor: "pointer", fontSize: 9 }}
              onMouseEnter={(e) => { e.currentTarget.style.background = ARIA.bgHover; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}>
              <span style={{ fontSize: 7, fontWeight: 800, color: C[a.type] || ARIA.text, border: `1px solid ${(C[a.type] || ARIA.border)}66`, borderRadius: 2, padding: "0 3px", flexShrink: 0 }}>{a.type}</span>
              <span style={{ fontWeight: 700, color: ARIA.text, flexShrink: 0 }}>{a.t}</span>
              <span style={{ color: ARIA.textDim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.msg}</span>
              <span style={{ color: ARIA.textMuted, fontSize: 7.5, marginLeft: "auto", flexShrink: 0 }}>{a.time}</span>
            </div>
          ))}
        </div>
      )}
      <button onClick={() => setOpen((v) => !v)} title="Trade alerts — DE triggers, BO firing, distribution, and armed pivot/stop/ORH alerts (portfolio + focus + watchlist, RTH)"
        style={{ width: 34, height: 34, borderRadius: 17, cursor: "pointer", background: ARIA.bgCard, border: `1px solid ${alerts.length ? "#fb923c" : customAlerts.length ? (ARIA.cyan || ARIA.border) : ARIA.border}`, color: alerts.length ? "#fb923c" : customAlerts.length ? (ARIA.cyan || ARIA.textMuted) : ARIA.textMuted, fontSize: 14, position: "relative", boxShadow: ARIA.shadow || "0 2px 10px rgba(0,0,0,0.4)" }}>
        🔔
        {alerts.length > 0 && <span style={{ position: "absolute", top: -4, right: -4, minWidth: 14, height: 14, borderRadius: 7, background: "#fb923c", color: "#0a0a14", fontSize: 8, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 3px" }}>{alerts.length}</span>}
      </button>
    </div>
  );
}
