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
      dist,
    });
  }
}

const snapshot = {
  taken: Math.max(...pulled.map((row) => row.now)),
  rows: pulled.map((row) => ({ code: row.airport.code, density: row.ac.length })),
  flights: [...byHex.values()].map(({ dist, ...plane }) => plane),
};

await import("node:fs/promises").then((fs) => fs.writeFile(new URL("../snapshot.json", import.meta.url), JSON.stringify(snapshot)));
console.log(`wrote ${snapshot.flights.length} flights at ${new Date(snapshot.taken).toISOString()}`);
