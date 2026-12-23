// Open-Meteo Elevation API batch fetcher (Copernicus GLO-90, max 100 coords/request).
// Falls back cleanly to GPX elevation when offline or on error.

const ENDPOINT = 'https://api.open-meteo.com/v1/elevation';
const BATCH_SIZE = 100;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function enrichElevation(points, { allowOnline = true, forceDem = false, onProgress = null, signal = null } = {}) {
  const allHaveEle = points.length > 0 && points.every((p) => Number.isFinite(p.ele));
  let eleSpan = 0;
  if (allHaveEle) {
    let minE = Infinity;
    let maxE = -Infinity;
    for (const p of points) {
      if (p.ele < minE) minE = p.ele;
      if (p.ele > maxE) maxE = p.ele;
    }
    eleSpan = maxE - minE;
  }

  // Skip remote DEM calls when the GPX/KML already carries real elevation profile
  if (allHaveEle && eleSpan >= 5 && !forceDem) {
    return {
      points: points.map((p) => ({ ...p })),
      source: 'gpx',
      usedFallback: false,
    };
  }

  if (!allowOnline) {
    return {
      points: points.map((p) => ({ ...p, ele: Number.isFinite(p.ele) ? p.ele : 0 })),
      source: allHaveEle ? 'gpx' : 'flat-fallback',
      usedFallback: !allHaveEle,
    };
  }

  const out = points.map((p) => ({ ...p }));
  let fetchedAny = false;
  let failedAny = false;
  const totalBatches = Math.ceil(out.length / BATCH_SIZE);

  for (let b = 0; b < totalBatches; b++) {
    if (signal?.aborted) throw new Error('ABORTED');
    const start = b * BATCH_SIZE;
    const end = Math.min(out.length, start + BATCH_SIZE);
    const batch = out.slice(start, end);
    const lats = batch.map((p) => p.lat.toFixed(5)).join(',');
    const lons = batch.map((p) => p.lon.toFixed(5)).join(',');
    const url = `${ENDPOINT}?latitude=${lats}&longitude=${lons}`;

    try {
      const resp = await fetch(url, { signal });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (Array.isArray(data.elevation) && data.elevation.length === batch.length) {
        for (let i = 0; i < batch.length; i++) {
          const v = data.elevation[i];
          if (Number.isFinite(v)) {
            out[start + i].ele = v;
            fetchedAny = true;
          }
        }
      } else {
        failedAny = true;
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw new Error('ABORTED');
      failedAny = true;
    }

    if (onProgress) onProgress(b + 1, totalBatches);
    if (b < totalBatches - 1) await sleep(120);
  }

  // Fill any missing values via linear interpolation or 0
  let lastValid = 0;
  for (let i = 0; i < out.length; i++) {
    if (Number.isFinite(out[i].ele)) {
      lastValid = out[i].ele;
    } else {
      out[i].ele = lastValid;
    }
  }

  return {
    points: out,
    source: fetchedAny && !failedAny ? 'open-meteo' : fetchedAny ? 'open-meteo-partial' : 'gpx-fallback',
    usedFallback: failedAny || !fetchedAny,
  };
}

/**
 * Compute smoothed ascent/descent and detect steep climb segments (>= 18% avg grade over >= 400m).
 */
export function computeElevationStats(points, { noiseThresholdM = 4 } = {}) {
  let ascentM = 0;
  let descentM = 0;
  let minEle = Infinity;
  let maxEle = -Infinity;
  const steepSegments = [];

  if (points.length === 0) {
    return { ascentM: 0, descentM: 0, minEle: 0, maxEle: 0, steepSegments: [] };
  }

  // Simple 3-point moving average to reduce GPS/DEM jitter
  const smooth = points.map((p, i) => {
    const a = points[Math.max(0, i - 1)].ele ?? 0;
    const b = p.ele ?? 0;
    const c = points[Math.min(points.length - 1, i + 1)].ele ?? 0;
    return (a + b + c) / 3;
  });

  let ref = smooth[0];
  for (let i = 0; i < smooth.length; i++) {
    const e = smooth[i];
    if (e < minEle) minEle = e;
    if (e > maxEle) maxEle = e;
    const diff = e - ref;
    if (diff >= noiseThresholdM) {
      ascentM += diff;
      ref = e;
    } else if (diff <= -noiseThresholdM) {
      descentM += -diff;
      ref = e;
    }
  }

  // Detect steep climbs over ~500m windows
  let windowStart = 0;
  let activeSteep = null;
  for (let i = 1; i < points.length; i++) {
    while (windowStart < i && points[i].distM - points[windowStart].distM > 500) {
      windowStart++;
    }
    const run = points[i].distM - points[windowStart].distM;
    if (run < 350) continue;
    const rise = smooth[i] - smooth[windowStart];
    const grade = (rise / run) * 100;
    if (grade >= 18) {
      if (!activeSteep) {
        activeSteep = {
          startM: points[windowStart].distM,
          endM: points[i].distM,
          maxGrade: grade,
          gainM: rise,
        };
      } else {
        activeSteep.endM = points[i].distM;
        activeSteep.maxGrade = Math.max(activeSteep.maxGrade, grade);
        activeSteep.gainM = Math.max(activeSteep.gainM, rise);
      }
    } else if (activeSteep) {
      steepSegments.push({
        startM: Math.round(activeSteep.startM),
        endM: Math.round(activeSteep.endM),
        maxGrade: Math.round(activeSteep.maxGrade),
      });
      activeSteep = null;
    }
  }
  if (activeSteep) {
    steepSegments.push({
      startM: Math.round(activeSteep.startM),
      endM: Math.round(activeSteep.endM),
      maxGrade: Math.round(activeSteep.maxGrade),
    });
  }

  return {
    ascentM: Math.round(ascentM),
    descentM: Math.round(descentM),
    minEle: Math.round(minEle === Infinity ? 0 : minEle),
    maxEle: Math.round(maxEle === -Infinity ? 0 : maxEle),
    steepSegments,
  };
}
