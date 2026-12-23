// Global & Turkey offline OpenCelliD cell tower loader.
// Primary: lazy-loaded 4x4-degree tiles (`data/cells/manifest.json` + `t_<lat>_<lon>.json`).
// Fallback: legacy single-file `data/tr-cells.json` if tiles are unavailable.
//
// Tuple schema: [lat, lon, mncMask, ratMask, samples]
//   mncMask: 1 = Turkcell, 2 = Vodafone, 4 = Turk Telekom (7 = generic multi-operator outside TR)
//   ratMask: 1 = GSM(2G), 2 = UMTS(3G), 4 = LTE(4G), 8 = NR(5G)

const CELLS_BASE =
  typeof window !== 'undefined' && window.ULAK_CELLS_BASE_URL
    ? String(window.ULAK_CELLS_BASE_URL).replace(/\/$/, '')
    : 'data/cells';
const MANIFEST_URL = `${CELLS_BASE}/manifest.json`;
const TILES_DIR = CELLS_BASE;
const LEGACY_TR_URL = 'data/tr-cells.json';

export const OPERATOR_BITS = {
  turkcell: 1,
  vodafone: 2,
  tt: 4,
};

export function decodeOperators(mncMask) {
  const out = [];
  if (mncMask & 1) out.push('Turkcell');
  if (mncMask & 2) out.push('Vodafone');
  if (mncMask & 4) out.push('TT');
  return out;
}

export function decodeRadios(ratMask) {
  const out = [];
  if (ratMask & 1) out.push('2G');
  if (ratMask & 2) out.push('3G');
  if (ratMask & 4) out.push('4G');
  if (ratMask & 8) out.push('5G');
  return out;
}

let cachedManifest = undefined; // undefined = not tried, null = unavailable, obj = { tileDeg, tileSet }
const cachedTiles = new Map(); // key -> array of tuples
let cachedLegacyCells = undefined;

function getRouteBounds(points, padDeg = 0.12) {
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
  return {
    minLat: minLat - padDeg,
    maxLat: maxLat + padDeg,
    minLon: minLon - padDeg,
    maxLon: maxLon + padDeg,
  };
}

export function getRequiredTileKeys(points, tileDeg = 4, padDeg = 0.12) {
  if (!points || points.length === 0) return [];
  const { minLat, maxLat, minLon, maxLon } = getRouteBounds(points, padDeg);
  const keys = [];
  const startLat = Math.floor(minLat / tileDeg) * tileDeg;
  const endLat = Math.floor(maxLat / tileDeg) * tileDeg;
  const startLon = Math.floor(minLon / tileDeg) * tileDeg;
  const endLon = Math.floor(maxLon / tileDeg) * tileDeg;
  for (let ty = startLat; ty <= endLat; ty += tileDeg) {
    for (let tx = startLon; tx <= endLon; tx += tileDeg) {
      keys.push(`${ty}_${tx}`);
    }
  }
  return keys;
}

async function loadManifest(signal = null) {
  if (cachedManifest) return cachedManifest;
  try {
    const resp = await fetch(MANIFEST_URL, { signal });
    if (!resp.ok) {
      return null;
    }
    const data = await resp.json();
    if (data && Array.isArray(data.tiles)) {
      cachedManifest = {
        tileDeg: Number(data.tileDeg) || 4,
        tileSet: new Set(data.tiles),
      };
      return cachedManifest;
    }
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error('ABORTED');
  }
  return null;
}

export async function loadTrCellPack(signal = null) {
  if (cachedLegacyCells !== undefined) return cachedLegacyCells;
  try {
    const resp = await fetch(LEGACY_TR_URL, { signal });
    if (!resp.ok) {
      cachedLegacyCells = null;
      return null;
    }
    const data = await resp.json();
    if (data && Array.isArray(data.cells)) {
      cachedLegacyCells = data.cells;
      return cachedLegacyCells;
    }
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error('ABORTED');
  }
  cachedLegacyCells = null;
  return null;
}

/**
 * Filter clustered cell towers inside padded route bounding box.
 * Uses ~12 km default pad so off-route towers visible from ridges are included.
 */
export function queryTrCellPack(points, cells, { padDeg = 0.12 } = {}) {
  if (!points || points.length === 0 || !cells || cells.length === 0) return [];
  const { minLat, maxLat, minLon, maxLon } = getRouteBounds(points, padDeg);
  const out = [];
  for (const row of cells) {
    const [lat, lon, mncMask, ratMask, samples] = row;
    if (lat < minLat || lat > maxLat || lon < minLon || lon > maxLon) continue;
    out.push({ lat, lon, mncMask, ratMask, samples: samples || 1 });
  }
  return out;
}

/**
 * Lazy-load only the global 4x4 cell tiles intersecting the route (zero 404s via manifest).
 * Falls back transparently to legacy `data/tr-cells.json` if tiles are absent.
 */
export async function loadGlobalCellTowers(
  points,
  { padDeg = 0.12, signal = null, allowOnline = true, preferLocalTr = false } = {}
) {
  if (!points || points.length === 0) return null;

  // Prefer bundled TR dataset directly so Turkey routes make zero remote tile requests.
  if (preferLocalTr) {
    const legacy = await loadTrCellPack(signal);
    if (legacy) return queryTrCellPack(points, legacy, { padDeg });
  }

  const isRemoteBase = /^https?:\/\//i.test(CELLS_BASE);
  if (!allowOnline && isRemoteBase) {
    const legacy = await loadTrCellPack(signal);
    return legacy ? queryTrCellPack(points, legacy, { padDeg }) : null;
  }

  const manifest = await loadManifest(signal);
  if (manifest) {
    const needed = getRequiredTileKeys(points, manifest.tileDeg, padDeg).filter((k) =>
      manifest.tileSet.has(k)
    );
    if (needed.length === 0) return [];

    await Promise.all(
      needed.map(async (key) => {
        if (cachedTiles.has(key)) return;
        try {
          const resp = await fetch(`${TILES_DIR}/t_${key}.json`, { signal });
          if (resp.ok) {
            const arr = await resp.json();
            if (Array.isArray(arr)) cachedTiles.set(key, arr);
          }
        } catch (err) {
          if (err?.name === 'AbortError') throw new Error('ABORTED');
        }
      })
    );

    const combined = [];
    for (const key of needed) {
      const tile = cachedTiles.get(key);
      if (tile) combined.push(...tile);
    }
    return queryTrCellPack(points, combined, { padDeg });
  }

  // Fallback to legacy single-file TR pack
  const legacy = await loadTrCellPack(signal);
  return legacy ? queryTrCellPack(points, legacy, { padDeg }) : null;
}
