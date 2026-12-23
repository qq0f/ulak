// Hybrid offline Turkey POI pack loader.
// If `data/tr-pois.json` exists and the route lies inside Turkey bounds,
// extracts nearby POIs locally in <1s with zero Overpass API calls.
// Otherwise returns null so the app falls back seamlessly to Overpass.

import { projectToRoute } from './gpx.js';

const TR_BOUNDS = { south: 35.8, north: 42.2, west: 25.5, east: 45.0 };
const PACK_URL = 'data/tr-pois.json';

let cachedPack = undefined; // undefined = not tried, null = unavailable, array = loaded

export function isRouteInTurkey(points) {
  if (!points || points.length === 0) return false;
  let inside = 0;
  for (const p of points) {
    if (
      p.lat >= TR_BOUNDS.south &&
      p.lat <= TR_BOUNDS.north &&
      p.lon >= TR_BOUNDS.west &&
      p.lon <= TR_BOUNDS.east
    ) {
      inside++;
    }
  }
  return inside / points.length >= 0.85;
}

export async function loadTrPoiPack(signal = null) {
  if (cachedPack !== undefined) return cachedPack;
  try {
    const resp = await fetch(PACK_URL, { signal });
    if (!resp.ok) {
      cachedPack = null;
      return null;
    }
    const data = await resp.json();
    if (data && Array.isArray(data.pois)) {
      cachedPack = data.pois;
      return cachedPack;
    }
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error('ABORTED');
  }
  cachedPack = null;
  return null;
}

/**
 * Filter compact pack entries ([id, lat, lon, cat, subType, name, seasonal]) around route corridor.
 */
export function queryTrPoiPack(points, pack, { maxOffsetM = 2000 } = {}) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }
  const padDeg = 0.05;
  minLat -= padDeg;
  maxLat += padDeg;
  minLon -= padDeg;
  maxLon += padDeg;

  const dedup = new Map();
  for (const row of pack) {
    const [id, lat, lon, category, subType, name, seasonal] = row;
    if (lat < minLat || lat > maxLat || lon < minLon || lon > maxLon) continue;
    const key = String(id);
    if (dedup.has(key)) continue;

    const proj = projectToRoute(points, { lat, lon });
    const limit = category === 'tower' ? 4500 : maxOffsetM;
    if (proj.offsetM > limit) continue;

    dedup.set(key, {
      id: key,
      lat,
      lon,
      name: name || null,
      category,
      subType: subType || category,
      seasonalRisk: Boolean(seasonal),
      distM: Math.round(proj.distM),
      offsetM: Math.round(proj.offsetM),
    });
  }

  return [...dedup.values()].sort((a, b) => a.distM - b.distM);
}
