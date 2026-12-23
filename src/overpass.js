// Hardened Overpass API client for long routes (200-500+ km):
// - Verified CORS-friendly mirror pool with sticky healthy mirror + per-mirror cooldown
// - Single lightweight core POI query (water/camp/shelter/village/tower) — no heavy highway ways
// - Sub-split retry pass for failed chunks (halves bbox on timeout/overload)
// - Validates real JSON `elements` (rejects HTML/XHTML 200 error pages)
// - Local cache of successful chunk results so retries/re-runs don't re-hit Overpass
// - OSM ID deduplication

import { projectToRoute } from './gpx.js';

const MIRRORS = [
  { url: 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', cooldownUntil: 0, okCount: 0, failCount: 0 },
  { url: 'https://overpass-api.de/api/interpreter', cooldownUntil: 0, okCount: 0, failCount: 0 },
  { url: 'https://z.overpass-api.de/api/interpreter', cooldownUntil: 0, okCount: 0, failCount: 0 },
  { url: 'https://lz4.overpass-api.de/api/interpreter', cooldownUntil: 0, okCount: 0, failCount: 0 },
];

const CHUNK_CACHE_PREFIX = 'ulak_osm_chunk_v4:';
const CHUNK_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function bboxKey(bbox) {
  return `${bbox.south.toFixed(3)},${bbox.west.toFixed(3)},${bbox.north.toFixed(3)},${bbox.east.toFixed(3)}`;
}

function readChunkCache(key) {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(CHUNK_CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.elements)) return null;
    if (Date.now() - (parsed.ts || 0) > CHUNK_CACHE_TTL_MS) {
      localStorage.removeItem(CHUNK_CACHE_PREFIX + key);
      return null;
    }
    return parsed.elements;
  } catch {
    return null;
  }
}

function writeChunkCache(key, elements) {
  try {
    if (typeof localStorage === 'undefined') return;
    // Keep cache lean: only store fields ULAK actually uses
    const slim = elements.map((el) => ({
      type: el.type,
      id: el.id,
      lat: el.lat,
      lon: el.lon,
      center: el.center,
      tags: el.tags,
    }));
    localStorage.setItem(CHUNK_CACHE_PREFIX + key, JSON.stringify({ ts: Date.now(), elements: slim }));
  } catch {
    // Quota exceeded or unavailable — silently ignore
  }
}

function buildCorePoiQuery(bbox, timeoutSec = 25) {
  const b = `${bbox.south.toFixed(4)},${bbox.west.toFixed(4)},${bbox.north.toFixed(4)},${bbox.east.toFixed(4)}`;
  return `
[out:json][timeout:${timeoutSec}];
(
  node["amenity"~"^(drinking_water|water_point|fountain|shelter|pharmacy|clinic|hospital|doctors)$"](${b});
  node["natural"="spring"](${b});
  node["man_made"~"^(water_well|cistern|mast)$"](${b});
  node["tourism"~"^(alpine_hut|wilderness_hut|camp_site|caravan_site|guest_house|viewpoint)$"](${b});
  node["place"~"^(village|hamlet|town)$"](${b});
  node["shop"~"^(convenience|supermarket|general|bakery|grocery)$"](${b});
  node["tower:type"="communication"](${b});
);
out center tags qt 600;
`.trim();
}

function classifyElement(el) {
  const tags = el.tags || {};
  if (
    tags.amenity === 'drinking_water' ||
    tags.natural === 'spring' ||
    tags.amenity === 'water_point' ||
    tags.amenity === 'fountain' ||
    tags.man_made === 'water_well' ||
    tags.man_made === 'cistern'
  ) {
    const seasonal =
      tags.seasonal === 'yes' ||
      tags.intermittent === 'yes' ||
      tags.man_made === 'cistern' ||
      tags.natural === 'spring';
    return {
      category: 'water',
      subType: tags.amenity || tags.natural || tags.man_made || 'water',
      seasonalRisk: seasonal,
    };
  }
  if (
    tags.amenity === 'shelter' ||
    tags.tourism === 'alpine_hut' ||
    tags.tourism === 'wilderness_hut'
  ) {
    return {
      category: 'shelter',
      subType: tags.tourism || tags.amenity,
      seasonalRisk: false,
    };
  }
  if (tags.tourism === 'camp_site' || tags.tourism === 'caravan_site') {
    return {
      category: 'camp',
      subType: tags.tourism,
      seasonalRisk: false,
    };
  }
  if (
    tags.amenity === 'pharmacy' ||
    tags.amenity === 'clinic' ||
    tags.amenity === 'hospital' ||
    tags.amenity === 'doctors'
  ) {
    return {
      category: 'health',
      subType: tags.amenity,
      seasonalRisk: false,
    };
  }
  if (tags.shop) {
    return {
      category: 'shop',
      subType: tags.shop,
      seasonalRisk: false,
    };
  }
  if (tags.tourism === 'viewpoint') {
    return {
      category: 'viewpoint',
      subType: 'viewpoint',
      seasonalRisk: false,
    };
  }
  if (
    tags.place === 'village' ||
    tags.place === 'hamlet' ||
    tags.place === 'town' ||
    tags.tourism === 'guest_house'
  ) {
    return {
      category: 'village',
      subType: tags.place || tags.tourism,
      seasonalRisk: false,
    };
  }
  if (tags.man_made === 'mast' || tags['tower:type'] === 'communication') {
    return {
      category: 'tower',
      subType: tags['tower:type'] || tags.man_made,
      seasonalRisk: false,
    };
  }
  return null;
}

function getOrderedMirrors() {
  const now = Date.now();
  // Always keep proven healthy mirrors (okCount > 0) ahead of unproven/failing mirrors,
  // even after a brief transient 504/429.
  const proven = MIRRORS.filter((m) => m.okCount > 0).sort((a, b) => {
    const aCooling = a.cooldownUntil > now ? 1 : 0;
    const bCooling = b.cooldownUntil > now ? 1 : 0;
    if (aCooling !== bCooling) return aCooling - bCooling;
    return b.okCount - a.okCount;
  });
  const restReady = MIRRORS.filter((m) => m.okCount === 0 && m.cooldownUntil <= now).sort(
    (a, b) => a.failCount - b.failCount
  );
  const restCooling = MIRRORS.filter((m) => m.okCount === 0 && m.cooldownUntil > now).sort(
    (a, b) => a.cooldownUntil - b.cooldownUntil
  );
  return [...proven, ...restReady, ...restCooling];
}

function markMirrorOk(m) {
  m.okCount++;
  m.cooldownUntil = 0;
}

function markMirrorFail(m, status) {
  m.failCount++;
  // Keep cooldown short on proven mirrors so a single transient 504 never causes cascading failures
  const isProven = m.okCount > 0;
  const cdMs = isProven
    ? 4500
    : status === 429 || status === 502 || status === 504
      ? 12000
      : 8000;
  m.cooldownUntil = Date.now() + cdMs;
}

async function runOverpassQuery(query, signal, { perAttemptTimeoutMs = 18000, maxAttempts = MIRRORS.length } = {}) {
  const candidates = getOrderedMirrors().slice(0, maxAttempts);
  let lastError = null;

  for (let attempt = 0; attempt < candidates.length; attempt++) {
    if (signal?.aborted) throw new Error('ABORTED');
    const mirror = candidates[attempt];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), perAttemptTimeoutMs);
    const onParentAbort = () => controller.abort();
    signal?.addEventListener('abort', onParentAbort, { once: true });

    try {
      const resp = await fetch(mirror.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });

      if (resp.status === 406 || resp.status === 429 || resp.status >= 500) {
        markMirrorFail(mirror, resp.status);
        lastError = new Error(`HTTP ${resp.status} from ${mirror.url}`);
        await sleep(mirror.okCount > 0 ? 2200 : 500 * (attempt + 1));
        continue;
      }
      if (!resp.ok) {
        markMirrorFail(mirror, resp.status);
        lastError = new Error(`HTTP ${resp.status}`);
        continue;
      }

      const text = await resp.text();
      if (!text.trim().startsWith('{')) {
        // Reject HTML/XHTML error pages returned with HTTP 200
        markMirrorFail(mirror, 502);
        lastError = new Error(`Non-JSON response from ${mirror.url}`);
        continue;
      }

      const data = JSON.parse(text);
      if (Array.isArray(data.elements)) {
        markMirrorOk(mirror);
        return data.elements;
      }
      markMirrorFail(mirror, 500);
      lastError = new Error(`Missing elements array from ${mirror.url}`);
    } catch (err) {
      if (signal?.aborted) throw new Error('ABORTED');
      markMirrorFail(mirror, 504);
      lastError = err;
      await sleep(mirror.okCount > 0 ? 2200 : 500 * (attempt + 1));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }

  throw lastError || new Error('OVERPASS_FAILED');
}

function splitBbox(bbox) {
  const latSpan = bbox.north - bbox.south;
  const lonSpan = bbox.east - bbox.west;
  if (latSpan >= lonSpan) {
    const mid = (bbox.south + bbox.north) / 2;
    return [
      { ...bbox, north: mid + 0.005 },
      { ...bbox, south: mid - 0.005 },
    ];
  }
  const mid = (bbox.west + bbox.east) / 2;
  return [
    { ...bbox, east: mid + 0.005 },
    { ...bbox, west: mid - 0.005 },
  ];
}

async function fetchChunkElements(bbox, signal) {
  const key = bboxKey(bbox);
  const cached = readChunkCache(key);
  if (cached) {
    return { elements: cached, fromCache: true };
  }

  // Single lightweight core POI query (water, camp, shelter, village/resupply, tower)
  const elements = await runOverpassQuery(buildCorePoiQuery(bbox, 25), signal);
  writeChunkCache(key, elements);
  return { elements, fromCache: false };
}

function ingestElements(elements, points, maxOffsetM, dedup) {
  for (const el of elements) {
    const cls = classifyElement(el);
    if (!cls) continue;
    const lat = Number.isFinite(el.lat) ? el.lat : el.center?.lat;
    const lon = Number.isFinite(el.lon) ? el.lon : el.center?.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const key = `${el.type}:${el.id}`;
    if (dedup.has(key)) continue;

    const proj = projectToRoute(points, { lat, lon });
    const limit = cls.category === 'tower' ? 4500 : maxOffsetM;
    if (proj.offsetM > limit) continue;

    const name = el.tags?.name || el.tags?.['name:tr'] || el.tags?.['name:en'] || null;
    dedup.set(key, {
      id: key,
      lat,
      lon,
      name,
      category: cls.category,
      subType: cls.subType,
      seasonalRisk: cls.seasonalRisk,
      distM: Math.round(proj.distM),
      offsetM: Math.round(proj.offsetM),
    });
  }
}

export async function fetchOverpassPois(
  points,
  chunks,
  { allowOnline = true, maxOffsetM = 2000, onProgress = null, signal = null } = {}
) {
  if (!allowOnline) {
    return { pois: [], failedChunks: 0, failedChunksList: [], cachedChunks: 0, totalChunks: chunks.length, source: 'offline' };
  }

  const dedup = new Map();
  const retryQueue = [];
  const failedChunksList = [];
  let cachedChunks = 0;

  // Pass 1: all chunks sequentially with patient spacing to avoid Overpass rate-limits
  let okCount = 0;
  for (let i = 0; i < chunks.length; i++) {
    if (signal?.aborted) throw new Error('ABORTED');
    const chunk = chunks[i];
    try {
      const res = await fetchChunkElements(chunk.bbox, signal);
      ingestElements(res.elements, points, maxOffsetM, dedup);
      okCount++;
      if (res.fromCache) cachedChunks++;
      if (!res.fromCache && i < chunks.length - 1) await sleep(2400);
    } catch (err) {
      if (err?.message === 'ABORTED') throw err;
      retryQueue.push(chunk);
    }

    if (onProgress) {
      onProgress(i + 1, chunks.length, `ok: ${okCount} · retry: ${retryQueue.length}`);
    }
  }

  // Automatic patient recovery rounds (up to 4 passes, progressively calmer + bbox sub-splitting)
  let pending = retryQueue.map((chunk) => ({ chunk, bboxes: [chunk.bbox] }));
  const roundWaitsMs = [3500, 6000, 9000, 12000];

  for (let round = 0; round < roundWaitsMs.length && pending.length > 0; round++) {
    if (signal?.aborted) throw new Error('ABORTED');
    const waitMs = roundWaitsMs[round];
    if (onProgress) {
      onProgress(
        chunks.length - pending.length,
        chunks.length,
        `retry ${round + 1}/${roundWaitsMs.length} · ${pending.length} left`
      );
    }
    await sleep(waitMs);

    const nextPending = [];
    for (let r = 0; r < pending.length; r++) {
      if (signal?.aborted) throw new Error('ABORTED');
      const item = pending[r];
      // From round 2 onward, split any stubborn bbox into two halves for lighter Overpass load
      const targetBboxes =
        round >= 1 && item.bboxes.length === 1 ? splitBbox(item.bboxes[0]) : item.bboxes;
      const stillMissingBboxes = [];

      for (const bbox of targetBboxes) {
        if (signal?.aborted) throw new Error('ABORTED');
        try {
          const res = await fetchChunkElements(bbox, signal);
          ingestElements(res.elements, points, maxOffsetM, dedup);
        } catch (err) {
          if (err?.message === 'ABORTED') throw err;
          stillMissingBboxes.push(bbox);
        }
        await sleep(1600);
      }

      if (stillMissingBboxes.length > 0) {
        nextPending.push({ chunk: item.chunk, bboxes: stillMissingBboxes });
      }
      if (onProgress) {
        const doneCount = chunks.length - nextPending.length - (pending.length - r - 1);
        onProgress(
          Math.max(0, Math.min(chunks.length, doneCount)),
          chunks.length,
          `retry ${round + 1}/${roundWaitsMs.length} · ${nextPending.length + (pending.length - r - 1)} left`
        );
      }
    }
    pending = nextPending;
  }

  for (const item of pending) {
    failedChunksList.push({
      index: item.chunk.index,
      startM: Math.round(item.chunk.startM),
      endM: Math.round(item.chunk.endM),
      bbox: item.chunk.bbox,
    });
  }

  const failedChunks = failedChunksList.length;
  const pois = [...dedup.values()].sort((a, b) => a.distM - b.distM);
  return {
    pois,
    failedChunks,
    failedChunksList,
    cachedChunks,
    totalChunks: chunks.length,
    source:
      failedChunks === 0
        ? 'overpass'
        : failedChunks < chunks.length
          ? 'overpass-partial'
          : 'overpass-failed',
  };
}

/**
 * Retry only previously failed chunks and merge newly found POIs with existing ones (OSM ID dedup).
 */
export async function retryMissingOverpassChunks(
  points,
  existingPois,
  failedChunksList,
  { maxOffsetM = 2000, onProgress = null, signal = null } = {}
) {
  const dedup = new Map();
  for (const p of existingPois || []) {
    dedup.set(p.id, p);
  }

  const stillFailed = [];
  for (let i = 0; i < failedChunksList.length; i++) {
    if (signal?.aborted) throw new Error('ABORTED');
    const chunk = failedChunksList[i];
    if (onProgress) onProgress(i, failedChunksList.length);
    try {
      const res = await fetchChunkElements(chunk.bbox, signal);
      ingestElements(res.elements, points, maxOffsetM, dedup);
    } catch (err) {
      if (err?.message === 'ABORTED') throw err;
      // Sub-split fallback for stubborn chunk
      const halves = splitBbox(chunk.bbox);
      let recovered = true;
      for (const subBbox of halves) {
        try {
          await sleep(900);
          const subRes = await fetchChunkElements(subBbox, signal);
          ingestElements(subRes.elements, points, maxOffsetM, dedup);
        } catch (subErr) {
          if (subErr?.message === 'ABORTED') throw subErr;
          recovered = false;
        }
      }
      if (!recovered) stillFailed.push(chunk);
    }
    if (onProgress) onProgress(i + 1, failedChunksList.length);
    if (i < failedChunksList.length - 1) await sleep(1000);
  }

  const pois = [...dedup.values()].sort((a, b) => a.distM - b.distM);
  return {
    pois,
    failedChunks: stillFailed.length,
    failedChunksList: stillFailed,
  };
}
