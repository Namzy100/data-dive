import { useState, useEffect, useRef, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { MapContainer, TileLayer, Marker, Popup, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import LOCATIONS_DATA from "./dineiq_locations.json";

delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
});

const META = LOCATIONS_DATA["__meta__"] || {};
const ALL_NEIGHBORHOODS = META.neighborhoods || [];

const CUISINES_STANDARD = [
  "Italian", "Chinese", "Mexican", "Japanese", "Indian", "American",
  "Mediterranean", "Thai", "Vietnamese", "French", "Korean", "Middle Eastern",
  "Ethiopian", "Peruvian", "Spanish", "Greek", "Lebanese", "Brazilian",
];
const CUISINES_FUSION = ["Asian Fusion", "Latin Fusion", "Modern American", "Mediterranean Fusion"];
const ALL_CUISINES = [...CUISINES_STANDARD, ...CUISINES_FUSION];

const PRICES = [
  { value: 1, label: "Budget", sub: "Under $15", sym: "$" },
  { value: 2, label: "Casual", sub: "$15–$35", sym: "$$" },
  { value: 3, label: "Upscale", sub: "$35–$60", sym: "$$$" },
  { value: 4, label: "Fine Dining", sub: "$60+", sym: "$$$$" },
];

const CLUSTER_COLORS = {
  "Young Urban Core": "#f97316",
  "Hispanic Community": "#ef4444",
  "Established Mixed Suburbs": "#22c55e",
  "Affluent Professional": "#3b82f6",
  "Majority Black / Underserved": "#a855f7",
};

// Score color + label
const SC = s => s >= 72 ? "#10b981" : s >= 58 ? "#f59e0b" : "#ef4444";
const SCORE_LABEL = s => s >= 80 ? "Excellent opportunity" : s >= 70 ? "Strong potential" : s >= 58 ? "Moderate potential" : "High risk";
const CONFIDENCE = loc => {
  const n = loc.details?.n_nearby_competitors || 0;
  const cuisine = loc.score_breakdown?.cuisine_fit || 0;
  const tract = loc.score_breakdown?.tract_opportunity || 0;
  if (tract >= 70 && cuisine >= 50 && n <= 8) return { label: "High confidence", color: "#10b981" };
  if (tract >= 55 && cuisine >= 35) return { label: "Medium confidence", color: "#f59e0b" };
  return { label: "Lower confidence", color: "#ef4444" };
};

// Generate bullet why-this-works
function generateBullets(loc) {
  const bullets = [];
  const n = loc.details?.n_nearby_competitors || 0;
  const income = loc.details?.median_income || 0;
  const edu = loc.details?.pct_college_educated || 0;
  const capture = loc.details?.huff_market_capture || 0.5;
  const prior = loc.details?.prior_stars || 0;
  const rent = loc.details?.est_monthly_rent_2000sqft || 0;
  const tract = loc.score_breakdown?.tract_opportunity || 0;

  if (tract >= 70) bullets.push(`Top-ranked ${loc.cluster} tract — strong restaurant success history`);
  if (n <= 4) bullets.push(`Only ${n} competing restaurants within 500m — rare low-competition spot`);
  else if (n <= 8) bullets.push(`${n} nearby competitors — manageable competition`);
  if (income >= 90000) bullets.push(`High-income customer base ($${(income / 1000).toFixed(0)}K median)`);
  else if (income >= 65000) bullets.push(`Solid middle-income market ($${(income / 1000).toFixed(0)}K median)`);
  if (edu >= 55) bullets.push(`${edu.toFixed(0)}% college-educated — adventurous, willing to spend`);
  if (capture < 0.05) bullets.push("No single restaurant dominates — open market for new entrant");
  if (prior >= 4.0) bullets.push(`Previously hosted a ${prior.toFixed(1)}★ business — proven food destination`);
  if (rent < 3000) bullets.push(`Affordable rent estimate (~$${(rent / 1000).toFixed(1)}K/mo for 2K sqft)`);

  return bullets.slice(0, 4);
}

// Generate risk bullets
function generateRisks(loc) {
  const risks = [];
  const n = loc.details?.n_nearby_competitors || 0;
  const income = loc.details?.median_income || 0;
  const unemployment = loc.details?.unemployment_rate || 0;
  const cuisine = loc.score_breakdown?.cuisine_fit || 0;
  const rent = loc.details?.est_monthly_rent_2000sqft || 0;
  const capture = loc.details?.huff_market_capture || 0;
  const renter = loc.details?.pct_renter || 0;

  if (n > 15) risks.push(`High competition — ${n} restaurants nearby will make differentiation difficult`);
  else if (n > 8) risks.push(`${n} nearby restaurants — you'll need a clear point of difference`);
  if (income < 50000) risks.push("Lower median income may limit average spend per customer");
  if (unemployment > 10) risks.push(`${unemployment.toFixed(1)}% unemployment — reduced disposable income in area`);
  if (cuisine < 35) risks.push("Demographic mix is a weak match for this cuisine type");
  if (rent > 7000) risks.push(`High estimated rent (~$${(rent / 1000).toFixed(1)}K/mo) — tight margins`);
  if (capture > 0.15) risks.push("One restaurant already dominates local demand — hard to compete");
  if (renter < 30) risks.push("Owner-occupied area — lower density of frequent dining-out customers");

  return risks.slice(0, 3);
}

function parsePrompt(text) {
  const lower = text.toLowerCase();
  let cuisine = null, price = null;
  for (const c of ALL_CUISINES) {
    if (lower.includes(c.toLowerCase())) { cuisine = c; break; }
  }
  if (!cuisine) {
    if (lower.includes("fusion")) {
      if (lower.includes("asian")) cuisine = "Asian Fusion";
      else if (lower.includes("latin")) cuisine = "Latin Fusion";
      else if (lower.includes("med")) cuisine = "Mediterranean Fusion";
      else cuisine = "Modern American";
    }
  }
  if (lower.match(/fine.?din|luxury|\$\$\$\$|white.?table/)) price = 4;
  else if (lower.match(/upscale|mid.?range|\$\$\$|sit.?down/)) price = 3;
  else if (lower.match(/casual|everyday|\$\$|affordable|family/)) price = 2;
  else if (lower.match(/budget|cheap|fast.?food|quick|\$[^$]|low.?cost/)) price = 1;
  const m = lower.match(/\$(\d+)k/);
  if (m && !price) { const a = parseInt(m[1]); price = a < 50 ? 1 : a < 150 ? 2 : a < 300 ? 3 : 4; }
  return { cuisine, price };
}

function getLocations(cuisine, price, filters = {}) {
  const raw = LOCATIONS_DATA[cuisine]?.[String(price)] || [];
  return raw.filter(loc => {
    if (filters.neighborhood && filters.neighborhood !== "all" && loc.neighborhood !== filters.neighborhood) return false;
    if (filters.competition && filters.competition !== "all") {
      const n = loc.details?.n_nearby_competitors || 0;
      if (filters.competition === "low" && n > 4) return false;
      if (filters.competition === "medium" && (n <= 4 || n > 12)) return false;
      if (filters.competition === "high" && n <= 12) return false;
    }
    if (filters.maxRent) {
      if ((loc.details?.est_monthly_rent_2000sqft || 0) > filters.maxRent) return false;
    }
    return true;
  });
}

function makeIcon(score, rank, selected) {
  const color = SC(score);
  const size = selected ? 48 : rank === 1 ? 44 : 36;
  const svg = `<svg width="${size}" height="${size}" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg">
    <circle cx="24" cy="24" r="${size / 2 - 3}" fill="${color}" opacity="${selected ? 1 : 0.9}"/>
    <circle cx="24" cy="24" r="${size / 2 - 3}" fill="none" stroke="white" stroke-width="2.5"/>
    <text x="24" y="29" text-anchor="middle" fill="white" font-size="${size > 40 ? 14 : 12}" font-weight="800" font-family="DM Sans,sans-serif">${rank}</text>
  </svg>`;
  return L.divIcon({ html: svg, className: "", iconSize: [size, size], iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2] });
}

function MapFlyTo({ lat, lon }) {
  const map = useMap();
  useEffect(() => { if (lat && lon) map.flyTo([lat, lon], 15, { duration: 1.2 }); }, [lat, lon]);
  return null;
}

function ResetView() {
  const map = useMap();
  useEffect(() => { map.setView([39.952, -75.165], 13); }, []);
  return null;
}

function ScoreRing({ score, size = 64 }) {
  const color = SC(score);
  const r = (size - 8) / 2;
  const circ = 2 * Math.PI * r;
  return (
    <div style={{ position: "relative", width: size, height: size, flexShrink: 0 }}>
      <svg width={size} height={size} style={{ transform: "rotate(-90deg)", position: "absolute" }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#1e293b" strokeWidth={5} />
        <motion.circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={5}
          strokeLinecap="round" strokeDasharray={circ}
          initial={{ strokeDashoffset: circ }}
          animate={{ strokeDashoffset: circ - (score / 100) * circ }}
          transition={{ duration: 1.2, ease: "easeOut" }}
        />
      </svg>
      <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
        <span style={{ fontSize: size > 55 ? 18 : 13, fontWeight: 900, color, lineHeight: 1, fontFamily: "'DM Sans',sans-serif" }}>{score}</span>
        <span style={{ fontSize: 8, color: "#475569", fontFamily: "'DM Sans',sans-serif" }}>/100</span>
      </div>
    </div>
  );
}

function Bar({ label, value, color }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
        <span style={{ fontSize: 12, color: "#64748b", fontFamily: "'DM Sans',sans-serif" }}>{label}</span>
        <span style={{ fontSize: 12, color: "#e2e8f0", fontWeight: 700, fontFamily: "'DM Sans',sans-serif" }}>{Math.round(value)}</span>
      </div>
      <div style={{ height: 5, background: "#1e293b", borderRadius: 3, overflow: "hidden" }}>
        <motion.div initial={{ width: 0 }} animate={{ width: `${value}%` }}
          transition={{ duration: 0.9, ease: "easeOut" }}
          style={{ height: "100%", background: color, borderRadius: 3 }} />
      </div>
    </div>
  );
}

// ── Location Card ──────────────────────────────────────────────────────────
function LocationCard({ loc, rank, onSelect, onCompare, isSelected, isComparing, delay }) {
  const cc = CLUSTER_COLORS[loc.cluster] || "#64748b";
  const n = loc.details?.n_nearby_competitors || 0;
  const compColor = n <= 4 ? "#10b981" : n <= 12 ? "#f59e0b" : "#ef4444";
  const compLabel = n <= 4 ? "Low competition" : n <= 12 ? "Medium competition" : "High competition";
  const conf = CONFIDENCE(loc);
  const isTop = rank === 1;
  const scoreLabel = SCORE_LABEL(loc.score);
  const scoreColor = SC(loc.score);

  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}
      transition={{ delay, duration: 0.35, ease: "easeOut" }}
      onClick={() => onSelect(loc)}
      style={{
        background: isSelected ? "#0d1f30" : isTop ? "#0d1520" : "#0d1117",
        border: `1px solid ${isSelected ? "#3b82f6" : isTop ? scoreColor + "55" : "#1e293b"}`,
        borderLeft: isTop ? `4px solid ${scoreColor}` : undefined,
        borderRadius: 14, padding: isTop ? "22px 20px" : "16px 18px",
        cursor: "pointer", transition: "all 0.15s",
      }}
    >
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
        <div style={{
          width: isTop ? 34 : 28, height: isTop ? 34 : 28, borderRadius: 9, flexShrink: 0, marginTop: 2,
          background: rank === 1 ? "#fbbf24" : rank === 2 ? "#94a3b8" : rank === 3 ? "#cd7c2f" : "#1e293b",
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: isTop ? 14 : 12, fontWeight: 800, color: rank <= 3 ? "#000" : "#64748b",
          fontFamily: "'DM Sans',sans-serif",
          boxShadow: isTop ? "0 0 14px #fbbf2455" : undefined,
        }}>{rank}</div>

        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: isTop ? 17 : 14, fontWeight: 800, color: "#f1f5f9", fontFamily: "'Fraunces',serif", marginBottom: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {loc.address}
          </div>
          <div style={{ fontSize: 12, color: "#475569", fontFamily: "'DM Sans',sans-serif", marginBottom: 8 }}>
            📍 {loc.neighborhood} · {loc.zip}
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "3px 9px", borderRadius: 999, background: `${cc}18`, border: `1px solid ${cc}33`, fontSize: 10, color: cc, fontFamily: "'DM Sans',sans-serif", fontWeight: 600 }}>
              <span style={{ width: 5, height: 5, borderRadius: "50%", background: cc, display: "inline-block" }} />{loc.cluster}
            </span>
            <span style={{ padding: "3px 9px", borderRadius: 999, background: `${compColor}18`, border: `1px solid ${compColor}33`, fontSize: 10, color: compColor, fontFamily: "'DM Sans',sans-serif", fontWeight: 600 }}>
              {compLabel}
            </span>
          </div>
        </div>

        {/* Score + label */}
        <div style={{ flexShrink: 0, textAlign: "center" }}>
          <ScoreRing score={loc.score} size={isTop ? 68 : 52} />
          <div style={{ fontSize: 9, color: scoreColor, fontFamily: "'DM Sans',sans-serif", fontWeight: 700, marginTop: 4, textAlign: "center", maxWidth: 72 }}>
            {scoreLabel}
          </div>
        </div>
      </div>

      {/* Stats */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 6, marginTop: 14 }}>
        {[
          { l: "Income", v: `$${((loc.details?.median_income || 0) / 1000).toFixed(0)}K` },
          { l: "Rivals", v: `${n}` },
          { l: "Est. Rent", v: `$${((loc.details?.est_monthly_rent_2000sqft || 0) / 1000).toFixed(1)}K/mo` },
          { l: "Prior ★", v: `${(loc.details?.prior_stars || 0).toFixed(1)}` },
        ].map(({ l, v }) => (
          <div key={l} style={{ background: "#080c10", borderRadius: 9, padding: "8px 10px" }}>
            <div style={{ fontSize: 9, color: "#334155", fontFamily: "'DM Sans',sans-serif", marginBottom: 2 }}>{l}</div>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#94a3b8", fontFamily: "'DM Sans',sans-serif" }}>{v}</div>
          </div>
        ))}
      </div>

      {/* Confidence + reason preview */}
      <div style={{ marginTop: 10, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ fontSize: 10, color: conf.color, fontFamily: "'DM Sans',sans-serif", fontWeight: 600 }}>
          ● {conf.label}
        </span>
        <span style={{ fontSize: 10, color: "#334155", fontFamily: "'DM Sans',sans-serif" }}>
          Based on {n} nearby rivals · ${((loc.details?.median_income || 0) / 1000).toFixed(0)}K income match
        </span>
      </div>

      {/* Actions */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 10 }}
        onClick={e => e.stopPropagation()}>
        <button onClick={() => onSelect(loc)}
          style={{ fontSize: 12, color: "#3b82f6", background: "none", border: "none", cursor: "pointer", fontFamily: "'DM Sans',sans-serif", padding: 0, fontWeight: 600 }}>
          Full analysis →
        </button>
        <button onClick={e => { e.stopPropagation(); onCompare(loc); }}
          style={{
            padding: "5px 12px", borderRadius: 7, fontSize: 11, cursor: "pointer", fontFamily: "'DM Sans',sans-serif", fontWeight: 600,
            border: isComparing ? "1px solid #3b82f6" : "1px solid #1e293b",
            background: isComparing ? "#1d4ed820" : "transparent",
            color: isComparing ? "#3b82f6" : "#475569", transition: "all 0.12s"
          }}>
          {isComparing ? "✓ Added" : "+ Compare"}
        </button>
      </div>
    </motion.div>
  );
}

// ── Detail Drawer ──────────────────────────────────────────────────────────
function DetailDrawer({ loc, onClose, onCompare, isComparing }) {
  if (!loc) return null;
  const cc = CLUSTER_COLORS[loc.cluster] || "#64748b";
  const n = loc.details?.n_nearby_competitors || 0;
  const compColor = n <= 4 ? "#10b981" : n <= 12 ? "#f59e0b" : "#ef4444";
  const scoreColor = SC(loc.score);
  const conf = CONFIDENCE(loc);
  const bullets = generateBullets(loc);
  const risks = generateRisks(loc);

  return (
    <>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        onClick={onClose}
        style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.65)", zIndex: 998 }} />
      <motion.div
        initial={{ x: "100%" }} animate={{ x: 0 }} exit={{ x: "100%" }}
        transition={{ duration: 0.3, ease: "easeOut" }}
        style={{ position: "fixed", top: 0, right: 0, bottom: 0, width: Math.min(500, window.innerWidth - 20), background: "#0d1117", borderLeft: "1px solid #1e293b", zIndex: 999, overflowY: "auto" }}
      >
        {/* Header */}
        <div style={{ padding: "16px 24px", borderBottom: "1px solid #1e293b", position: "sticky", top: 0, background: "#0d1117", zIndex: 10, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <div style={{ fontSize: 10, color: "#475569", letterSpacing: "0.1em", textTransform: "uppercase", fontFamily: "'DM Sans',sans-serif" }}>Full Analysis</div>
            <div style={{ fontSize: 13, color: "#64748b", fontFamily: "'DM Sans',sans-serif", marginTop: 2 }}>{loc.address} · {loc.neighborhood}</div>
          </div>
          <button onClick={onClose}
            style={{ background: "#1e293b", border: "none", color: "#94a3b8", width: 32, height: 32, borderRadius: 9, cursor: "pointer", fontSize: 16, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700 }}>
            ✕
          </button>
        </div>

        <div style={{ padding: "24px" }}>

          {/* Score hero */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20, padding: "20px", background: "#080c10", borderRadius: 14, border: `1px solid ${scoreColor}33` }}>
            <div>
              <div style={{ fontSize: 42, fontWeight: 900, color: scoreColor, fontFamily: "'Fraunces',serif", lineHeight: 1 }}>{loc.score}</div>
              <div style={{ fontSize: 12, color: "#475569", fontFamily: "'DM Sans',sans-serif", marginTop: 2 }}>out of 100</div>
              <div style={{ fontSize: 14, fontWeight: 700, color: scoreColor, fontFamily: "'DM Sans',sans-serif", marginTop: 6 }}>{SCORE_LABEL(loc.score)}</div>
              <div style={{ fontSize: 11, color: conf.color, fontFamily: "'DM Sans',sans-serif", marginTop: 4, fontWeight: 600 }}>● {conf.label}</div>
            </div>
            <ScoreRing score={loc.score} size={84} />
          </div>

          {/* Address */}
          <div style={{ padding: "16px", background: "#080c10", borderRadius: 12, border: "1px solid #1e293b", marginBottom: 16 }}>
            <div style={{ fontSize: 10, color: "#475569", textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 8, fontFamily: "'DM Sans',sans-serif" }}>📍 Location</div>
            <div style={{ fontFamily: "'Fraunces',serif", fontSize: 20, fontWeight: 900, color: "#f1f5f9", marginBottom: 3 }}>{loc.address}</div>
            <div style={{ fontSize: 13, color: "#64748b", fontFamily: "'DM Sans',sans-serif", marginBottom: 8 }}>{loc.neighborhood} · Philadelphia, PA {loc.zip}</div>
            <div style={{ display: "flex", gap: 8 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "3px 10px", borderRadius: 999, background: `${cc}18`, border: `1px solid ${cc}33`, fontSize: 10, color: cc, fontFamily: "'DM Sans',sans-serif", fontWeight: 600 }}>
                <span style={{ width: 5, height: 5, borderRadius: "50%", background: cc, display: "inline-block" }} />{loc.cluster}
              </span>
              {loc.details?.zoning && loc.details.zoning !== "nan" && (
                <span style={{ padding: "3px 10px", borderRadius: 999, background: "#1e293b", border: "1px solid #334155", fontSize: 10, color: "#64748b", fontFamily: "'DM Sans',sans-serif" }}>
                  {loc.details.zoning}
                </span>
              )}
            </div>
          </div>

          {/* Rent */}
          <div style={{ padding: "16px", background: "#080c10", borderRadius: 12, border: "1px solid #1e293b", marginBottom: 16 }}>
            <div style={{ fontSize: 10, color: "#475569", textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 12, fontFamily: "'DM Sans',sans-serif" }}>💰 Estimated Monthly Rent</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div>
                <div style={{ fontSize: 26, fontWeight: 900, color: "#10b981", fontFamily: "'Fraunces',serif", lineHeight: 1 }}>${((loc.details?.est_monthly_rent_2000sqft || 0) / 1000).toFixed(1)}K</div>
                <div style={{ fontSize: 11, color: "#475569", fontFamily: "'DM Sans',sans-serif", marginTop: 2 }}>for ~2,000 sqft/mo</div>
              </div>
              <div>
                <div style={{ fontSize: 26, fontWeight: 900, color: "#f59e0b", fontFamily: "'Fraunces',serif", lineHeight: 1 }}>${(loc.details?.rent_per_sqft_monthly || 0).toFixed(2)}</div>
                <div style={{ fontSize: 11, color: "#475569", fontFamily: "'DM Sans',sans-serif", marginTop: 2 }}>per sqft / month</div>
              </div>
            </div>
            <div style={{ marginTop: 10, fontSize: 11, color: "#334155", fontFamily: "'DM Sans',sans-serif" }}>
              Estimated from OPA assessed market value using 7% cap rate. Actual rent may vary.
            </div>
          </div>

          {/* Why this works — BULLET POINTS */}
          <div style={{ padding: "16px", background: "#061a0e", borderRadius: 12, border: "1px solid #10b98133", marginBottom: 16 }}>
            <div style={{ fontSize: 10, color: "#10b981", textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 12, fontFamily: "'DM Sans',sans-serif", fontWeight: 700 }}>✓ Why this works</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {bullets.map((b, i) => (
                <div key={i} style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                  <span style={{ color: "#10b981", fontSize: 13, marginTop: 1, flexShrink: 0 }}>•</span>
                  <span style={{ fontSize: 13, color: "#94a3b8", lineHeight: 1.6, fontFamily: "'DM Sans',sans-serif" }}>{b}</span>
                </div>
              ))}
            </div>
          </div>

          {/* What could go wrong — RISKS */}
          {risks.length > 0 && (
            <div style={{ padding: "16px", background: "#1a0808", borderRadius: 12, border: "1px solid #ef444433", marginBottom: 16 }}>
              <div style={{ fontSize: 10, color: "#ef4444", textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 12, fontFamily: "'DM Sans',sans-serif", fontWeight: 700 }}>⚠ What could go wrong</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {risks.map((r, i) => (
                  <div key={i} style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                    <span style={{ color: "#ef4444", fontSize: 13, marginTop: 1, flexShrink: 0 }}>•</span>
                    <span style={{ fontSize: 13, color: "#94a3b8", lineHeight: 1.6, fontFamily: "'DM Sans',sans-serif" }}>{r}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Score breakdown */}
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 10, color: "#475569", textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 12, fontFamily: "'DM Sans',sans-serif" }}>📊 Score Breakdown</div>
            <Bar label="Tract Opportunity" value={loc.score_breakdown?.tract_opportunity || 0} color="#3b82f6" />
            <Bar label="Competition Gap" value={loc.score_breakdown?.competition_gap || 0} color="#10b981" />
            <Bar label="Cuisine Fit" value={loc.score_breakdown?.cuisine_fit || 0} color="#f59e0b" />
            <Bar label="Price / Income Fit" value={loc.score_breakdown?.price_fit || 0} color="#8b5cf6" />
            <Bar label="Rent Fit" value={loc.score_breakdown?.rent_fit || 0} color="#06b6d4" />
            <Bar label="Prior Location" value={loc.score_breakdown?.prior_signal || 0} color="#ec4899" />
          </div>

          {/* Key metrics */}
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 10, color: "#475569", textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 12, fontFamily: "'DM Sans',sans-serif" }}>🏘️ Key Metrics</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              {[
                { k: "Median Income", v: `$${((loc.details?.median_income || 0) / 1000).toFixed(0)}K` },
                { k: "College Educated", v: `${loc.details?.pct_college_educated || 0}%` },
                { k: "Nearby Rivals", v: `${n}`, c: compColor },
                { k: "Rival Avg Stars", v: `${(loc.details?.avg_competitor_stars || 0).toFixed(1)}★` },
                { k: "Renter Rate", v: `${loc.details?.pct_renter || 0}%` },
                { k: "Unemployment", v: `${loc.details?.unemployment_rate || 0}%` },
                { k: "Market Capture", v: `${((loc.details?.huff_market_capture || 0) * 100).toFixed(1)}%` },
                { k: "Active Licenses", v: `${loc.details?.n_active_food_licenses || 0}` },
              ].map(({ k, v, c }) => (
                <div key={k} style={{ background: "#080c10", borderRadius: 10, padding: "12px 14px", border: "1px solid #1e293b" }}>
                  <div style={{ fontSize: 10, color: "#334155", fontFamily: "'DM Sans',sans-serif", marginBottom: 4 }}>{k}</div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: c || "#cbd5e1", fontFamily: "'DM Sans',sans-serif" }}>{v}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Demographics */}
          <div style={{ padding: "16px", background: "#080c10", borderRadius: 12, border: "1px solid #1e293b", marginBottom: 16 }}>
            <div style={{ fontSize: 10, color: "#475569", textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 12, fontFamily: "'DM Sans',sans-serif" }}>👥 Demographics</div>
            {[
              { l: "White", p: loc.details?.pct_white || 0, c: "#94a3b8" },
              { l: "Black", p: loc.details?.pct_black || 0, c: "#a855f7" },
              { l: "Hispanic/Latino", p: loc.details?.pct_hispanic_latino || 0, c: "#ef4444" },
              { l: "Asian", p: loc.details?.pct_asian || 0, c: "#f59e0b" },
              { l: "Foreign Born", p: loc.details?.pct_foreign_born || 0, c: "#06b6d4" },
            ].map(({ l, p, c }) => (
              <div key={l} style={{ marginBottom: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                  <span style={{ fontSize: 12, color: "#64748b", fontFamily: "'DM Sans',sans-serif" }}>{l}</span>
                  <span style={{ fontSize: 12, color: "#94a3b8", fontFamily: "'DM Sans',sans-serif", fontWeight: 600 }}>{p.toFixed(1)}%</span>
                </div>
                <div style={{ height: 4, background: "#1e293b", borderRadius: 2 }}>
                  <div style={{ height: "100%", width: `${Math.min(p, 100)}%`, background: c, borderRadius: 2 }} />
                </div>
              </div>
            ))}
          </div>

          {/* Prior business */}
          <div style={{ padding: "16px", background: "#080c10", borderRadius: 12, border: "1px solid #1e293b", marginBottom: 20 }}>
            <div style={{ fontSize: 10, color: "#475569", textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 10, fontFamily: "'DM Sans',sans-serif" }}>🏪 Previously at This Address</div>
            <div style={{ fontSize: 15, fontWeight: 700, color: "#f1f5f9", fontFamily: "'DM Sans',sans-serif", marginBottom: 4 }}>{loc.details?.prior_name || loc.name}</div>
            <div style={{ fontSize: 12, color: "#475569", fontFamily: "'DM Sans',sans-serif", marginBottom: 8 }}>
              {(loc.details?.categories || "").split(",").slice(0, 3).join(" · ")}
            </div>
            <div style={{ fontSize: 15, color: SC((loc.details?.prior_stars || 3) * 20), fontFamily: "'DM Sans',sans-serif", fontWeight: 700 }}>
              {"★".repeat(Math.round(loc.details?.prior_stars || 3))}{"☆".repeat(5 - Math.round(loc.details?.prior_stars || 3))} {(loc.details?.prior_stars || 0).toFixed(1)}
            </div>
          </div>

          <button onClick={() => onCompare(loc)}
            style={{
              width: "100%", padding: "15px", borderRadius: 12, fontSize: 14, fontWeight: 700, cursor: "pointer", fontFamily: "'DM Sans',sans-serif", transition: "all 0.15s",
              border: isComparing ? "1px solid #3b82f6" : "1px solid #1e293b",
              background: isComparing ? "#1d4ed820" : "#0f172a",
              color: isComparing ? "#3b82f6" : "#94a3b8"
            }}>
            {isComparing ? "✓ Added to comparison" : "+ Add to comparison"}
          </button>
        </div>
      </motion.div>
    </>
  );
}

// ── Compare Top 3 Panel ────────────────────────────────────────────────────
function ComparePanel({ items, onRemove, onClose }) {
  const METRICS = [
    { key: "score", label: "Overall Score", fmt: v => `${v}/100`, higher: true },
    { key: "details.median_income", label: "Median Income", fmt: v => `$${(v / 1000).toFixed(0)}K`, higher: true },
    { key: "details.n_nearby_competitors", label: "Nearby Rivals", fmt: v => `${v}`, higher: false },
    { key: "details.est_monthly_rent_2000sqft", label: "Monthly Rent", fmt: v => `$${(v / 1000).toFixed(1)}K`, higher: false },
    { key: "details.pct_college_educated", label: "College Educated", fmt: v => `${v}%`, higher: true },
    { key: "details.prior_stars", label: "Prior Stars", fmt: v => `${v}★`, higher: true },
    { key: "score_breakdown.tract_opportunity", label: "Tract Score", fmt: v => `${v}`, higher: true },
    { key: "score_breakdown.competition_gap", label: "Comp. Gap", fmt: v => `${v}`, higher: true },
    { key: "score_breakdown.cuisine_fit", label: "Cuisine Fit", fmt: v => `${v}`, higher: true },
    { key: "score_breakdown.rent_fit", label: "Rent Fit", fmt: v => `${v}`, higher: true },
  ];
  function get(obj, path) { return path.split(".").reduce((o, k) => o?.[k], obj); }

  return (
    <motion.div initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }}
      transition={{ duration: 0.3, ease: "easeOut" }}
      style={{ position: "fixed", bottom: 0, left: 0, right: 0, zIndex: 150, background: "#0d1117", borderTop: "2px solid #1e293b", maxHeight: "58vh", overflowY: "auto" }}>
      <div style={{ padding: "16px 28px", display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #0f172a", position: "sticky", top: 0, background: "#0d1117" }}>
        <div>
          <span style={{ fontSize: 17, fontWeight: 800, color: "#f1f5f9", fontFamily: "'Fraunces',serif" }}>Compare Locations</span>
          <div style={{ fontSize: 11, color: "#334155", fontFamily: "'DM Sans',sans-serif", marginTop: 2 }}>Best value highlighted in green</div>
        </div>
        <button onClick={onClose} style={{ background: "#1e293b", border: "none", color: "#94a3b8", width: 30, height: 30, borderRadius: 8, cursor: "pointer", fontSize: 14, fontWeight: 700 }}>✕</button>
      </div>
      <div style={{ padding: "0 28px 28px", overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: "'DM Sans',sans-serif", minWidth: 480 }}>
          <thead>
            <tr>
              <td style={{ padding: "12px 10px", fontSize: 10, color: "#334155", textTransform: "uppercase", letterSpacing: "0.08em", width: 140 }}>Metric</td>
              {items.map(item => {
                const conf = CONFIDENCE(item);
                return (
                  <td key={item.id} style={{ padding: "12px 10px", textAlign: "center", minWidth: 160 }}>
                    <div style={{ fontSize: 13, fontWeight: 800, color: "#f1f5f9", marginBottom: 2 }}>{item.address}</div>
                    <div style={{ fontSize: 11, color: "#475569", marginBottom: 4 }}>{item.neighborhood}</div>
                    <div style={{ fontSize: 10, color: conf.color, fontWeight: 600 }}>● {conf.label}</div>
                    <button onClick={() => onRemove(item.id)} style={{ fontSize: 10, color: "#ef444488", background: "none", border: "none", cursor: "pointer", marginTop: 6 }}>Remove</button>
                  </td>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {METRICS.map(({ key, label, fmt, higher }) => {
              const vals = items.map(i => get(i, key));
              const best = higher ? Math.max(...vals) : Math.min(...vals);
              return (
                <tr key={key} style={{ borderTop: "1px solid #0f172a" }}>
                  <td style={{ padding: "10px 12px", fontSize: 12, color: "#64748b" }}>{label}</td>
                  {items.map((item, idx) => {
                    const v = vals[idx];
                    const isBest = v === best;
                    return (
                      <td key={item.id} style={{ padding: "10px 12px", textAlign: "center", background: isBest ? "#061a0e" : undefined }}>
                        <span style={{ fontSize: 14, fontWeight: isBest ? 800 : 400, color: isBest ? "#10b981" : "#64748b" }}>
                          {fmt(v)}{isBest && <span style={{ marginLeft: 4, fontSize: 10 }}>✓</span>}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </motion.div>
  );
}

// ── Map ────────────────────────────────────────────────────────────────────
function DineIQMap({ locations, selectedId, flyTo, onSelect }) {
  return (
    <MapContainer center={[39.952, -75.165]} zoom={13}
      style={{ height: "100%", width: "100%" }} zoomControl={false}>
      <TileLayer url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png" attribution='&copy; CARTO' />
      <ResetView />
      {flyTo && <MapFlyTo lat={flyTo.lat} lon={flyTo.lon} />}
      {locations.map((loc, i) => (
        <Marker key={loc.id} position={[loc.lat, loc.lon]}
          icon={makeIcon(loc.score, i + 1, loc.id === selectedId)}
          eventHandlers={{ click: () => onSelect(loc) }}>
          <Popup>
            <div style={{ fontFamily: "'DM Sans',sans-serif", minWidth: 200 }}>
              <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 3 }}>{loc.address}</div>
              <div style={{ fontSize: 11, color: "#666", marginBottom: 6 }}>{loc.neighborhood} · {loc.zip}</div>
              <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginBottom: 3 }}>
                <span style={{ fontSize: 22, fontWeight: 900, color: SC(loc.score) }}>{loc.score}</span>
                <span style={{ fontSize: 11, color: "#999" }}>/100 · {SCORE_LABEL(loc.score)}</span>
              </div>
              <div style={{ fontSize: 11, color: "#666" }}>
                ${((loc.details?.est_monthly_rent_2000sqft || 0) / 1000).toFixed(1)}K/mo · {loc.details?.n_nearby_competitors || 0} rivals
              </div>
            </div>
          </Popup>
        </Marker>
      ))}
    </MapContainer>
  );
}

// ── Filter Bar ─────────────────────────────────────────────────────────────
function FilterBar({ filters, onChange }) {
  const sel = { padding: "7px 12px", borderRadius: 9, border: "1px solid #1e293b", background: "#0d1117", color: "#94a3b8", fontSize: 12, cursor: "pointer", fontFamily: "'DM Sans',sans-serif" };
  return (
    <div style={{ padding: "10px 16px", background: "#0a0f17", borderBottom: "1px solid #0f172a", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <span style={{ fontSize: 10, color: "#334155", fontFamily: "'DM Sans',sans-serif", letterSpacing: "0.1em", textTransform: "uppercase" }}>Filter:</span>
      <select style={sel} value={filters.neighborhood || "all"} onChange={e => onChange({ ...filters, neighborhood: e.target.value })}>
        <option value="all">All neighbourhoods</option>
        {ALL_NEIGHBORHOODS.map(n => <option key={n} value={n}>{n}</option>)}
      </select>
      <select style={sel} value={filters.competition || "all"} onChange={e => onChange({ ...filters, competition: e.target.value })}>
        <option value="all">All competition levels</option>
        <option value="low">Low (≤4 rivals)</option>
        <option value="medium">Medium (5–12)</option>
        <option value="high">High (12+)</option>
      </select>
      <select style={sel} value={filters.maxRent || ""} onChange={e => onChange({ ...filters, maxRent: e.target.value ? parseInt(e.target.value) : null })}>
        <option value="">Any rent</option>
        <option value="2000">Under $2K/mo</option>
        <option value="3500">Under $3.5K/mo</option>
        <option value="5000">Under $5K/mo</option>
        <option value="8000">Under $8K/mo</option>
      </select>
      {Object.values(filters).some(Boolean) && (
        <button onClick={() => onChange({ neighborhood: null, competition: null, maxRent: null })}
          style={{ padding: "6px 12px", borderRadius: 8, border: "1px solid #ef444433", background: "transparent", color: "#ef4444", fontSize: 11, cursor: "pointer", fontFamily: "'DM Sans',sans-serif" }}>
          Clear filters
        </button>
      )}
    </div>
  );
}

const STYLES = `
  @import url('https://fonts.googleapis.com/css2?family=Fraunces:ital,wght@0,400;0,700;0,900;1,400;1,700&family=DM+Sans:wght@400;500;600;700;800&display=swap');
  *, *::before, *::after { box-sizing:border-box; margin:0; padding:0; }
  ::selection { background:#3b82f633; color:#f1f5f9; }
  ::-webkit-scrollbar { width:4px; }
  ::-webkit-scrollbar-track { background:#080c10; }
  ::-webkit-scrollbar-thumb { background:#1e293b; border-radius:2px; }
  .leaflet-container { background:#0a0f17 !important; }
  .leaflet-popup-content-wrapper { background:#fff; border-radius:12px; box-shadow:0 8px 32px #00000066; padding:0; }
  .leaflet-popup-content { margin:0; padding:14px 16px; }
  .leaflet-popup-tip { background:#fff; }
  .leaflet-popup-close-button { color:#999 !important; font-size:18px !important; top:8px !important; right:10px !important; }
  .c-btn { padding:8px 15px; border-radius:999px; border:1px solid #1e293b; background:transparent; color:#475569; font-size:13px; cursor:pointer; font-family:'DM Sans',sans-serif; font-weight:500; transition:all 0.12s; }
  .c-btn:hover { border-color:#3b82f655; color:#cbd5e1; background:#0f172a; }
  .c-btn.on { border-color:#10b981; color:#10b981; background:#10b98112; font-weight:700; }
  .c-btn.hint { border-color:#3b82f633; color:#3b82f6; background:#3b82f610; }
  .c-btn.fusion { border-style:dashed; }
  .c-btn.fusion.on { border-style:solid; }
  .p-card { padding:18px 16px; border-radius:14px; border:1px solid #1e293b; background:transparent; cursor:pointer; text-align:left; transition:all 0.12s; font-family:'DM Sans',sans-serif; width:100%; }
  .p-card:hover { border-color:#3b82f633; background:#0f172a; }
  .p-card.on { border-color:#10b981; background:#10b98108; }
  .p-card.hint { border-color:#3b82f633; background:#3b82f608; }
  .go-btn { padding:16px 44px; border-radius:12px; background:#10b981; color:#fff; border:none; font-size:16px; font-weight:700; cursor:pointer; font-family:'DM Sans',sans-serif; transition:all 0.2s; }
  .go-btn:hover:not(:disabled) { background:#059669; transform:translateY(-2px); box-shadow:0 10px 28px #10b98144; }
  .go-btn:disabled { opacity:0.25; cursor:not-allowed; }
  .prompt-ta { width:100%; background:transparent; border:none; outline:none; color:#f1f5f9; font-family:'DM Sans',sans-serif; font-size:15px; line-height:1.7; resize:none; }
  .prompt-ta::placeholder { color:#1e293b; }
  @keyframes blink { 0%,100%{opacity:1} 50%{opacity:0} }
  .blink { animation:blink 0.9s step-end infinite; }
`;

// ── LANDING ────────────────────────────────────────────────────────────────
function Landing({ onStart }) {
  return (
    <div style={{ minHeight: "100vh", background: "#080c10", color: "#f1f5f9" }}>
      <nav style={{ padding: "20px 48px", display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #0f172a" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 36, height: 36, borderRadius: 10, background: "linear-gradient(135deg,#10b981,#3b82f6)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20 }}>🍽</div>
          <span style={{ fontSize: 22, fontWeight: 900, fontFamily: "'Fraunces',serif" }}>DineIQ</span>
        </div>
        <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} onClick={onStart}
          style={{ padding: "11px 26px", borderRadius: 10, background: "#10b981", color: "#fff", border: "none", fontSize: 14, fontWeight: 700, cursor: "pointer", fontFamily: "'DM Sans',sans-serif" }}>
          Get Started →
        </motion.button>
      </nav>

      <div style={{ maxWidth: 900, margin: "0 auto", padding: "96px 48px 72px", textAlign: "center" }}>
        <motion.div initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7 }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "7px 18px", borderRadius: 999, background: "#10b98115", border: "1px solid #10b98133", fontSize: 12, color: "#10b981", marginBottom: 28, fontWeight: 600, fontFamily: "'DM Sans',sans-serif" }}>
            ✦ Analysing 2,800+ locations using real rent data, demographics and competition patterns
          </div>
          <h1 style={{ fontFamily: "'Fraunces',serif", fontSize: "clamp(44px,6.5vw,80px)", fontWeight: 900, lineHeight: 1.05, color: "#f1f5f9", marginBottom: 20, letterSpacing: "-0.025em" }}>
            Don't guess where to open.<br />
            <em style={{ color: "#10b981" }}>Use data to find your best location.</em>
          </h1>
          <p style={{ fontSize: 18, color: "#475569", lineHeight: 1.8, maxWidth: 560, margin: "0 auto 16px", fontFamily: "'DM Sans',sans-serif" }}>
            DineIQ scores every vacant restaurant space in Philadelphia against real OPA rent data, neighbourhood demographics, and live competition density.
          </p>
          <p style={{ fontSize: 14, color: "#334155", marginBottom: 44, fontFamily: "'DM Sans',sans-serif" }}>
            Every recommendation includes what works, what could go wrong, and a confidence rating.
          </p>
          <motion.button whileHover={{ scale: 1.02, boxShadow: "0 10px 36px #10b98144" }} whileTap={{ scale: 0.98 }} onClick={onStart}
            style={{ padding: "18px 44px", borderRadius: 14, background: "#10b981", color: "#fff", border: "none", fontSize: 17, fontWeight: 700, cursor: "pointer", fontFamily: "'DM Sans',sans-serif" }}>
            Find My Location →
          </motion.button>
        </motion.div>

        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.6 }}
          style={{ display: "flex", justifyContent: "center", gap: 52, marginTop: 72, flexWrap: "wrap", paddingTop: 48, borderTop: "1px solid #0f172a" }}>
          {[{ n: "2,829", l: "Candidate Spaces" }, { n: "22", l: "Cuisine Types" }, { n: "408", l: "Census Tracts" }, { n: "0.758", l: "Model R²" }].map(({ n, l }) => (
            <div key={l} style={{ textAlign: "center" }}>
              <div style={{ fontSize: 30, fontWeight: 900, color: "#f1f5f9", fontFamily: "'Fraunces',serif" }}>{n}</div>
              <div style={{ fontSize: 12, color: "#334155", marginTop: 5, fontFamily: "'DM Sans',sans-serif" }}>{l}</div>
            </div>
          ))}
        </motion.div>
      </div>

      <div style={{ maxWidth: 900, margin: "0 auto", padding: "0 48px 96px" }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 16 }}>
          {[
            { n: "01", t: "Describe your concept", b: "Tell us your cuisine type and price range. Add a plain English description for smarter results." },
            { n: "02", t: "We score every location", b: "Our model evaluates 2,829 closed food-service spaces using real demographics, OPA rent data, and competition density." },
            { n: "03", t: "Get a full analysis", b: "Each recommendation includes opportunity score, confidence rating, 'why this works', risks, and side-by-side comparison." },
          ].map(({ n, t, b }) => (
            <div key={n} style={{ background: "#0d1117", border: "1px solid #1e293b", borderRadius: 16, padding: "26px" }}>
              <div style={{ fontSize: 11, color: "#10b981", letterSpacing: "0.15em", fontFamily: "'DM Sans',sans-serif", fontWeight: 700, marginBottom: 14 }}>{n}</div>
              <div style={{ fontSize: 17, fontWeight: 800, color: "#f1f5f9", fontFamily: "'Fraunces',serif", marginBottom: 10 }}>{t}</div>
              <div style={{ fontSize: 13, color: "#475569", lineHeight: 1.7, fontFamily: "'DM Sans',sans-serif" }}>{b}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ── INPUT PAGE ─────────────────────────────────────────────────────────────
function InputPage({ onSearch, onBack }) {
  const [prompt, setPrompt] = useState("");
  const [cuisine, setCuisine] = useState("");
  const [price, setPrice] = useState(null);
  const [parsed, setParsed] = useState({ cuisine: null, price: null });

  useEffect(() => {
    if (!prompt.trim()) { setParsed({ cuisine: null, price: null }); return; }
    const p = parsePrompt(prompt);
    setParsed(p);
    if (p.cuisine && !cuisine) setCuisine(p.cuisine);
    if (p.price && !price) setPrice(p.price);
  }, [prompt]);

  const ec = cuisine || parsed.cuisine;
  const ep = price || parsed.price;
  const canGo = ec && ep;

  return (
    <div style={{ minHeight: "100vh", background: "#080c10", color: "#f1f5f9" }}>
      <nav style={{ padding: "18px 48px", display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #0f172a" }}>
        <button onClick={onBack} style={{ background: "none", border: "none", cursor: "pointer", fontFamily: "'Fraunces',serif", fontWeight: 900, color: "#f1f5f9", fontSize: 22 }}>DineIQ</button>
        <span style={{ fontSize: 13, color: "#334155", fontFamily: "'DM Sans',sans-serif" }}>Philadelphia · 2,829 spaces · 22 cuisines</span>
      </nav>

      <div style={{ maxWidth: 700, margin: "0 auto", padding: "56px 32px 80px" }}>
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
          <h2 style={{ fontFamily: "'Fraunces',serif", fontSize: 36, fontWeight: 900, color: "#f1f5f9", marginBottom: 8, letterSpacing: "-0.02em" }}>Tell us about your restaurant</h2>
          <p style={{ fontSize: 15, color: "#475569", marginBottom: 36, fontFamily: "'DM Sans',sans-serif" }}>Describe your concept in plain English, or use the selectors below.</p>

          <div style={{ border: "1px solid #1e293b", borderRadius: 14, padding: "16px 20px", background: "#0d1117", marginBottom: 24, position: "relative" }}>
            <textarea className="prompt-ta" rows={3} value={prompt}
              onChange={e => setPrompt(e.target.value)}
              onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canGo) onSearch(ec, ep); }}
              placeholder={`e.g. "I want to open a budget Chinese restaurant in Fishtown — where should I open it?"`}
            />
            {prompt && <button onClick={() => { setPrompt(""); setParsed({ cuisine: null, price: null }); }} style={{ position: "absolute", top: 12, right: 12, background: "#1e293b", border: "none", color: "#64748b", width: 26, height: 26, borderRadius: 7, cursor: "pointer", fontSize: 13 }}>✕</button>}
          </div>

          <AnimatePresence>
            {(parsed.cuisine || parsed.price) && (
              <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}
                style={{ marginBottom: 20, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ fontSize: 12, color: "#334155", fontFamily: "'DM Sans',sans-serif" }}>Detected:</span>
                {parsed.cuisine && <span style={{ padding: "4px 13px", borderRadius: 999, border: "1px solid #3b82f633", background: "#3b82f610", color: "#3b82f6", fontSize: 12, fontWeight: 600, fontFamily: "'DM Sans',sans-serif" }}>🍴 {parsed.cuisine}</span>}
                {parsed.price && <span style={{ padding: "4px 13px", borderRadius: 999, border: "1px solid #3b82f633", background: "#3b82f610", color: "#3b82f6", fontSize: 12, fontWeight: 600, fontFamily: "'DM Sans',sans-serif" }}>💰 {PRICES.find(p => p.value === parsed.price)?.label}</span>}
                <span style={{ fontSize: 11, color: "#1e293b", fontFamily: "'DM Sans',sans-serif" }}>Override below if needed</span>
              </motion.div>
            )}
          </AnimatePresence>

          <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "24px 0" }}>
            <div style={{ flex: 1, height: 1, background: "#0f172a" }} />
            <span style={{ fontSize: 11, color: "#1e293b", fontFamily: "'DM Sans',sans-serif", letterSpacing: "0.1em" }}>OR SELECT MANUALLY</span>
            <div style={{ flex: 1, height: 1, background: "#0f172a" }} />
          </div>

          <div style={{ marginBottom: 28 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#64748b", marginBottom: 14, display: "flex", alignItems: "center", gap: 8, fontFamily: "'DM Sans',sans-serif" }}>
              <span style={{ width: 24, height: 24, borderRadius: 7, background: ec ? "#10b981" : "#1e293b", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, color: "#fff", fontWeight: 800 }}>{ec ? "✓" : "1"}</span>
              Cuisine Type {ec && <span style={{ color: "#10b981" }}>— {ec}</span>}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 7, marginBottom: 12 }}>
              {CUISINES_STANDARD.map(c => (
                <button key={c} className={`c-btn ${cuisine === c ? "on" : parsed.cuisine === c && cuisine !== c ? "hint" : ""}`}
                  onClick={() => setCuisine(cuisine === c ? "" : c)}>{c}</button>
              ))}
            </div>
            <div style={{ fontSize: 11, color: "#334155", fontFamily: "'DM Sans',sans-serif", marginBottom: 8, letterSpacing: "0.06em", fontWeight: 600 }}>✦ FUSION CONCEPTS</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
              {CUISINES_FUSION.map(c => (
                <button key={c} className={`c-btn fusion ${cuisine === c ? "on" : parsed.cuisine === c && cuisine !== c ? "hint" : ""}`}
                  onClick={() => setCuisine(cuisine === c ? "" : c)}>{c}</button>
              ))}
            </div>
          </div>

          <div style={{ marginBottom: 40 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#64748b", marginBottom: 14, display: "flex", alignItems: "center", gap: 8, fontFamily: "'DM Sans',sans-serif" }}>
              <span style={{ width: 24, height: 24, borderRadius: 7, background: ep ? "#10b981" : "#1e293b", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, color: "#fff", fontWeight: 800 }}>{ep ? "✓" : "2"}</span>
              Price Range {ep && <span style={{ color: "#10b981" }}>— {PRICES.find(p => p.value === ep)?.label}</span>}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 10 }}>
              {PRICES.map(p => (
                <button key={p.value} className={`p-card ${price === p.value ? "on" : parsed.price === p.value && price !== p.value ? "hint" : ""}`}
                  onClick={() => setPrice(price === p.value ? null : p.value)}>
                  <div style={{ fontFamily: "'Fraunces',serif", fontSize: 24, color: price === p.value ? "#10b981" : parsed.price === p.value ? "#3b82f6" : "#1e293b", marginBottom: 8 }}>{p.sym}</div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: price === p.value ? "#10b981" : "#64748b", fontFamily: "'DM Sans',sans-serif" }}>{p.label}</div>
                  <div style={{ fontSize: 11, color: "#1e293b", marginTop: 3, fontFamily: "'DM Sans',sans-serif" }}>{p.sub}</div>
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
            <button className="go-btn" disabled={!canGo} onClick={() => onSearch(ec, ep)}>Find Best Locations →</button>
            <span style={{ fontSize: 12, color: "#1e293b", fontFamily: "'DM Sans',sans-serif" }}>
              {canGo ? "⌘ + Enter to search" : "Select cuisine and price range to continue"}
            </span>
          </div>
        </motion.div>
      </div>
    </div>
  );
}

// ── RESULTS PAGE ───────────────────────────────────────────────────────────
function ResultsPage({ cuisine, price, onBack }) {
  const [filters, setFilters] = useState({ neighborhood: null, competition: null, maxRent: null });
  const [selectedId, setSelectedId] = useState(null);
  const [drawerLoc, setDrawerLoc] = useState(null);
  const [comparing, setComparing] = useState([]);
  const [showCompare, setShowCompare] = useState(false);
  const [flyTo, setFlyTo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadIdx, setLoadIdx] = useState(0);

  const locations = useMemo(() => getLocations(cuisine, price, filters), [cuisine, price, filters]);
  const allCount = useMemo(() => getLocations(cuisine, price, {}).length, [cuisine, price]);
  const top3 = useMemo(() => getLocations(cuisine, price, {}).slice(0, 3), [cuisine, price]);

  const STEPS = [
    "Scanning 2,829 candidate spaces...",
    "Loading OPA rent estimates...",
    "Running XGBoost opportunity model...",
    "Generating confidence ratings...",
    "Ranking by opportunity score...",
  ];

  useEffect(() => {
    let i = 0;
    const id = setInterval(() => {
      i++; setLoadIdx(i);
      if (i >= STEPS.length) { clearInterval(id); setTimeout(() => { setLoading(false); setSelectedId(locations[0]?.id || null); }, 200); }
    }, 280);
    return () => clearInterval(id);
  }, []);

  function selectLoc(loc) { setSelectedId(loc.id); setFlyTo({ lat: loc.lat, lon: loc.lon }); setDrawerLoc(loc); }
  function toggleCompare(loc) {
    setComparing(prev => {
      if (prev.find(l => l.id === loc.id)) return prev.filter(l => l.id !== loc.id);
      if (prev.length >= 3) return prev;
      return [...prev, loc];
    });
  }
  function compareTop3() { setComparing(top3); setShowCompare(true); }

  return (
    <div style={{ minHeight: "100vh", background: "#080c10", color: "#f1f5f9", display: "flex", flexDirection: "column" }}>
      <nav style={{ padding: "14px 24px", display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #0f172a", position: "sticky", top: 0, background: "#080c10", zIndex: 100, flexShrink: 0 }}>
        <span style={{ fontFamily: "'Fraunces',serif", fontWeight: 900, color: "#f1f5f9", fontSize: 22, cursor: "pointer" }} onClick={onBack}>DineIQ</span>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {/* KILLER FEATURE: Compare Top 3 */}
          {!loading && (
            <button onClick={compareTop3}
              style={{ padding: "8px 16px", borderRadius: 9, background: "linear-gradient(135deg,#1d4ed8,#7c3aed)", border: "none", color: "#fff", fontSize: 13, fontWeight: 700, cursor: "pointer", fontFamily: "'DM Sans',sans-serif" }}>
              ⚡ Compare Top 3
            </button>
          )}
          {comparing.length > 0 && (
            <button onClick={() => setShowCompare(!showCompare)}
              style={{ padding: "8px 14px", borderRadius: 9, background: "#3b82f620", border: "1px solid #3b82f655", color: "#3b82f6", fontSize: 13, fontWeight: 700, cursor: "pointer", fontFamily: "'DM Sans',sans-serif" }}>
              My Compare ({comparing.length}) {showCompare ? "▼" : "▲"}
            </button>
          )}
          <button onClick={onBack}
            style={{ padding: "8px 14px", borderRadius: 9, background: "transparent", border: "1px solid #1e293b", color: "#475569", fontSize: 13, cursor: "pointer", fontFamily: "'DM Sans',sans-serif" }}>
            ← New Search
          </button>
        </div>
      </nav>

      <AnimatePresence>
        {loading && (
          <motion.div initial={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.4 }}
            style={{ position: "fixed", inset: 0, background: "#080c10", zIndex: 300, display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column" }}>
            <div style={{ fontFamily: "'Fraunces',serif", fontSize: 28, fontWeight: 900, color: "#f1f5f9", marginBottom: 40 }}>
              Analysing {allCount} locations...
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12, alignItems: "flex-start" }}>
              {STEPS.map((msg, i) => (
                <div key={i} style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 14, color: i < loadIdx ? "#334155" : i === loadIdx ? "#f1f5f9" : "#1e293b", fontFamily: "'DM Sans',sans-serif", transition: "color 0.3s" }}>
                  <span style={{ width: 22, height: 22, borderRadius: "50%", border: `2px solid ${i <= loadIdx ? "#10b981" : "#1e293b"}`, background: i < loadIdx ? "#10b981" : "transparent", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, color: "#fff", flexShrink: 0, transition: "all 0.3s" }}>
                    {i < loadIdx ? "✓" : i === loadIdx ? <span className="blink">●</span> : ""}
                  </span>
                  {msg}
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {!loading && (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", height: "calc(100vh - 57px)" }}>
          <FilterBar filters={filters} onChange={setFilters} />
          <div style={{ flex: 1, display: "grid", gridTemplateColumns: "430px 1fr", overflow: "hidden" }}>
            <div style={{ overflowY: "auto", borderRight: "1px solid #0f172a", display: "flex", flexDirection: "column" }}>
              <div style={{ padding: "14px 14px 10px", borderBottom: "1px solid #0f172a", background: "#080c10", position: "sticky", top: 0, zIndex: 10 }}>
                <div style={{ fontSize: 12, color: "#334155", marginBottom: 4, fontFamily: "'DM Sans',sans-serif" }}>
                  {locations.length} locations · {cuisine} · {PRICES.find(p => p.value === price)?.label}
                  {Object.values(filters).some(Boolean) && <span style={{ color: "#f59e0b", marginLeft: 8 }}>· Filtered</span>}
                </div>
                <h2 style={{ fontFamily: "'Fraunces',serif", fontSize: 20, fontWeight: 900, color: "#f1f5f9" }}>Top locations ranked</h2>
                {locations.length === 0 && <div style={{ marginTop: 8, fontSize: 12, color: "#ef4444", fontFamily: "'DM Sans',sans-serif" }}>No results match your filters.</div>}
              </div>

              <div style={{ padding: "10px", display: "flex", flexDirection: "column", gap: 8 }}>
                {locations.map((loc, i) => (
                  <LocationCard key={loc.id} loc={loc} rank={i + 1}
                    onSelect={selectLoc} onCompare={toggleCompare}
                    isSelected={selectedId === loc.id}
                    isComparing={!!comparing.find(l => l.id === loc.id)}
                    delay={i * 0.03}
                  />
                ))}
              </div>

              <div style={{ margin: "8px 10px 20px", padding: "12px 14px", background: "#0a0f17", borderRadius: 10, fontSize: 11, color: "#1e293b", lineHeight: 1.8, fontFamily: "'DM Sans',sans-serif" }}>
                <strong style={{ color: "#2a3a4a" }}>Model: </strong>
                XGBoost (CV R²=0.758) + Huff Gravity + OPA rent estimates. Census ACS 2022 · Yelp Open Dataset · Philadelphia FIPS 42101. Rent estimates based on 7% cap rate applied to OPA market values — for indicative purposes only.
              </div>
            </div>

            <div style={{ position: "relative", overflow: "hidden" }}>
              <DineIQMap locations={locations.slice(0, 15)} selectedId={selectedId} flyTo={flyTo} onSelect={selectLoc} />
            </div>
          </div>
        </div>
      )}

      <AnimatePresence>
        {drawerLoc && (
          <DetailDrawer loc={drawerLoc} onClose={() => setDrawerLoc(null)}
            onCompare={toggleCompare}
            isComparing={!!comparing.find(l => l.id === drawerLoc.id)} />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showCompare && comparing.length > 0 && (
          <ComparePanel items={comparing}
            onRemove={id => setComparing(prev => prev.filter(l => l.id !== id))}
            onClose={() => setShowCompare(false)} />
        )}
      </AnimatePresence>
    </div>
  );
}

export default function App() {
  const [screen, setScreen] = useState("landing");
  const [params, setParams] = useState({ cuisine: "", price: null });
  function handleSearch(cuisine, price) { setParams({ cuisine, price }); setScreen("results"); }

  return (
    <>
      <style>{STYLES}</style>
      <AnimatePresence mode="wait">
        {screen === "landing" && (
          <motion.div key="landing" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
            <Landing onStart={() => setScreen("input")} />
          </motion.div>
        )}
        {screen === "input" && (
          <motion.div key="input" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
            <InputPage onSearch={handleSearch} onBack={() => setScreen("landing")} />
          </motion.div>
        )}
        {screen === "results" && (
          <motion.div key="results" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }} style={{ height: "100vh", overflow: "hidden" }}>
            <ResultsPage cuisine={params.cuisine} price={params.price} onBack={() => setScreen("input")} />
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}