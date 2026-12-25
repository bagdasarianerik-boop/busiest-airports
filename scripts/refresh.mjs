const AIRPORTS = [
  { code: "JFK", lat: 40.6413, lon: -73.7781 },
  { code: "EWR", lat: 40.6895, lon: -74.1745 },
  { code: "DFW", lat: 32.8998, lon: -97.0403 },
  { code: "LAX", lat: 33.9416, lon: -118.4085 },
  { code: "ORD", lat: 41.9742, lon: -87.9073 },
  { code: "DEN", lat: 39.8561, lon: -104.6737 },
  { code: "ATL", lat: 33.6407, lon: -84.4277 },
  { code: "MIA", lat: 25.7959, lon: -80.287 },
  { code: "CLT", lat: 35.214, lon: -80.9431 },
  { code: "YVR", lat: 49.1947, lon: -123.1792 },
];

function miles(aLat, aLon, bLat, bLon) {
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLon = ((bLon - aLon) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(s));
}

const pulled = [];
for (const a of AIRPORTS) {
  const res = await fetch(`https://api.adsb.lol/v2/lat/${a.lat}/lon/${a.lon}/dist/25`, { headers: { accept: "application/json" } });
  if (res.status === 429) {
    await new Promise((r) => setTimeout(r, 1500));
    const retry = await fetch(`https://api.adsb.lol/v2/lat/${a.lat}/lon/${a.lon}/dist/25`, { headers: { accept: "application/json" } });
    if (!retry.ok) throw new Error(`adsb ${a.code} ${retry.status}`);
    const data = await retry.json();
    const now = typeof data.now === "number" ? (data.now < 1e12 ? data.now * 1000 : data.now) : Date.now();
    pulled.push({ airport: a, ac: Array.isArray(data.ac) ? data.ac : [], now });
    continue;
  }
  if (!res.ok) throw new Error(`adsb ${a.code} ${res.status}`);
  const data = await res.json();
  const now = typeof data.now === "number" ? (data.now < 1e12 ? data.now * 1000 : data.now) : Date.now();
  pulled.push({ airport: a, ac: Array.isArray(data.ac) ? data.ac : [], now });
  await new Promise((r) => setTimeout(r, 400));
}

const byHex = new Map();
for (const row of pulled) {
  for (const ac of row.ac) {
    const flight = (ac.flight || "").trim().toUpperCase();
    if (!flight || !ac.hex) continue;
    const dist = typeof ac.lat === "number" && typeof ac.lon === "number" ? miles(ac.lat, ac.lon, row.airport.lat, row.airport.lon) : 25;
    const prev = byHex.get(ac.hex);
    if (prev && prev.dist <= dist) continue;
    byHex.set(ac.hex, {
      hex: ac.hex.toLowerCase(),
      flight,
      type: (ac.t || "").trim(),
      alt: ac.alt_baro === "ground" || typeof ac.alt_baro !== "number" ? "ground" : ac.alt_baro,
      airport: row.airport.code,
      lat: typeof ac.lat === "number" ? Math.round(ac.lat * 1000) / 1000 : null,
      lon: typeof ac.lon === "number" ? Math.round(ac.lon * 1000) / 1000 : null,
      gs: typeof ac.gs === "number" ? Math.round(ac.gs) : null,
      dist,
    });
  }
}

const fs = await import("node:fs/promises");
let previous = {};
try {
  previous = JSON.parse(await fs.readFile(new URL("../snapshot.json", import.meta.url), "utf8"));
} catch {
  previous = {};
}

function delayText(part) {
  let reason = part.reason || "";
  if (/compacted demand/i.test(reason)) reason = "volume";
  else reason = reason.replace(/^VOL:/i, "").replace(/[_]+/g, " ").trim();
  const side = /depart/i.test(part.kind) ? "Departures" : /arriv/i.test(part.kind) ? "Arrivals" : "Delays";
  const min = (part.min || "").replace(" minutes", "");
  const max = (part.max || "").replace(" minutes", " min");
  const span = min && max ? `${min}–${max}` : max || min;
  const trend = part.trend ? part.trend.toLowerCase() : "";
  return [side, span, reason, trend].filter(Boolean).join(" · ");
}

async function delayCodes() {
  const wanted = new Set(AIRPORTS.map((a) => a.code));
  const res = await fetch("https://nasstatus.faa.gov/api/airport-status-information", { headers: { accept: "application/xml" } });
  if (!res.ok) throw new Error(`faa ${res.status}`);
  const xml = await res.text();
  const byCode = new Map();
  for (const block of xml.split("<Delay_type>").slice(1)) {
    const name = (block.match(/<Name>([^<]*)<\/Name>/) || [])[1] || "";
    if (/closure/i.test(name)) continue;
    const pieces = block.split("<Delay>").slice(1);
    const chunks = pieces.length ? pieces : [block];
    for (const chunk of chunks) {
      for (const match of chunk.matchAll(/<ARPT>\s*([A-Z]{3})\s*<\/ARPT>/g)) {
        const code = match[1];
        if (!wanted.has(code)) continue;
        const part = {
          kind: (chunk.match(/Arrival_Departure Type="([^"]+)"/) || [])[1] || "",
          min: (chunk.match(/<Min>([^<]*)<\/Min>/) || [])[1] || "",
          max: (chunk.match(/<Max>([^<]*)<\/Max>/) || [])[1] || "",
          trend: (chunk.match(/<Trend>([^<]*)<\/Trend>/) || [])[1] || "",
          reason: (chunk.match(/<Reason>([^<]*)<\/Reason>/) || [])[1] || name,
        };
        const list = byCode.get(code) || [];
        list.push(delayText(part));
        byCode.set(code, list);
      }
    }
  }
  return [...byCode.entries()].map(([code, lines]) => ({ code, text: lines.join(" / ") }));
}

let delays = [];
try {
  delays = await delayCodes();
} catch (err) {
  console.error(String(err));
  delays = previous.delays || [];
}

async function pullEmergencies() {
  const fresh = previous.emergencyAt && Date.now() - previous.emergencyAt < 80 * 60 * 1000 && Array.isArray(previous.emergencies);
  if (fresh) return { emergencies: previous.emergencies, emergencyAt: previous.emergencyAt };
  const emergencies = [];
  const seen = new Set();
  for (const code of ["7700", "7600", "7500"]) {
    const res = await fetch(`https://api.adsb.lol/v2/squawk/${code}`, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`squawk ${code} ${res.status}`);
    const data = await res.json();
    for (const ac of data.ac || []) {
      if (!ac.hex || seen.has(ac.hex)) continue;
      seen.add(ac.hex);
      const flight = (ac.flight || "").trim().toUpperCase();
      emergencies.push({
        hex: String(ac.hex).toLowerCase(),
        flight: flight || (ac.r || "").trim().toUpperCase() || String(ac.hex).toLowerCase(),
        type: (ac.t || "").trim(),
        alt: ac.alt_baro === "ground" || typeof ac.alt_baro !== "number" ? "ground" : ac.alt_baro,
        squawk: code,
        lat: typeof ac.lat === "number" ? Math.round(ac.lat * 100) / 100 : null,
        lon: typeof ac.lon === "number" ? Math.round(ac.lon * 100) / 100 : null,
        gs: typeof ac.gs === "number" ? Math.round(ac.gs) : null,
      });
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return { emergencies, emergencyAt: Date.now() };
}

let emergency = { emergencies: previous.emergencies || [], emergencyAt: previous.emergencyAt || 0 };
try {
  emergency = await pullEmergencies();
} catch (err) {
  console.error(String(err));
}

const snapshot = {
  taken: Math.max(...pulled.map((row) => row.now)),
  rows: pulled.map((row) => ({ code: row.airport.code, density: row.ac.length })),
  delays,
  emergencies: emergency.emergencies,
  emergencyAt: emergency.emergencyAt,
  flights: [...byHex.values()].map(({ dist, ...plane }) => plane),
};

await fs.writeFile(new URL("../snapshot.json", import.meta.url), JSON.stringify(snapshot));
console.log(`wrote ${snapshot.flights.length} flights, ${snapshot.emergencies.length} emergency at ${new Date(snapshot.taken).toISOString()}`);
