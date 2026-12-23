// Core offline analysis engine:
// - Naismith effort calculation
// - Smart stage splitting with anchor snapping (village -> camp/shelter -> water -> flat)
// - Longest dry stretch + transparent Water Carry Estimator
// - Nearest bailout road per stage
// - Isolated 3-band signal probability model (never breaks the main briefing)

import { computeElevationStats } from './elevation.js';
import { getSunTimes } from './suncalc.js';
import { haversineMeters } from './gpx.js';
import { OPERATOR_BITS, decodeOperators, decodeRadios } from './cell-pack.js';

export const WATER_RATES = {
  cool: 0.40,
  mild: 0.55,
  hot: 0.80,
};

/**
 * Naismith rule: 4.5 km/h flat + 1 hour per 600 m ascent.
 */
function lastSundayUtc(year, monthIndex) {
  const d = new Date(Date.UTC(year, monthIndex + 1, 0));
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.getUTCDate();
}

function nthSundayUtc(year, monthIndex, n) {
  const first = new Date(Date.UTC(year, monthIndex, 1));
  const firstSun = 1 + ((7 - first.getUTCDay()) % 7);
  return firstSun + (n - 1) * 7;
}

function isEuDst(date) {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();
  const day = date.getUTCDate();
  if (m > 2 && m < 9) return true; // Apr..Sep
  if (m === 2) return day >= lastSundayUtc(y, 2);
  if (m === 9) return day < lastSundayUtc(y, 9);
  return false;
}

function isUsDst(date) {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();
  const day = date.getUTCDate();
  if (m > 2 && m < 10) return true; // Apr..Oct
  if (m === 2) return day >= nthSundayUtc(y, 2, 2);
  if (m === 10) return day < nthSundayUtc(y, 10, 1);
  return false;
}

function formatUtcLabel(offsetMinutes, approx = false) {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absH = Math.abs(offsetMinutes) / 60;
  const hStr = Number.isInteger(absH) ? String(absH) : absH.toFixed(1);
  return `${approx ? '~' : ''}UTC${sign}${hStr}`;
}

export function estimateTzOffset(lat, lon, date) {
  // Armenia / Georgia (Caucasus): fixed UTC+4 year-round (check east of Turkey border first)
  if ((lat >= 38.8 && lat <= 43.6 && lon >= 44.85 && lon <= 47.5) || (lat >= 41.3 && lat <= 43.6 && lon >= 40.0 && lon <= 47.5)) {
    return { offsetMinutes: 240, label: 'UTC+4' };
  }
  // Turkey: fixed UTC+3 year-round
  if (lat >= 35.8 && lat <= 42.2 && lon >= 25.5 && lon <= 44.85) {
    return { offsetMinutes: 180, label: 'UTC+3' };
  }
  // Japan: fixed UTC+9
  if (lat >= 24.0 && lat <= 46.0 && lon >= 122.0 && lon <= 154.0) {
    return { offsetMinutes: 540, label: 'UTC+9' };
  }
  // UK / Ireland / Portugal
  if ((lat >= 49.5 && lat <= 61.0 && lon >= -11.0 && lon <= 1.8) || (lat >= 36.8 && lat <= 42.2 && lon >= -9.8 && lon <= -6.2)) {
    const off = isEuDst(date) ? 60 : 0;
    return { offsetMinutes: off, label: formatUtcLabel(off) };
  }
  // Greece / Bulgaria / Romania / Baltics / Finland (EET/EEST)
  if (lat >= 34.5 && lat <= 70.5 && lon >= 19.5 && lon <= 31.8) {
    const off = isEuDst(date) ? 180 : 120;
    return { offsetMinutes: off, label: formatUtcLabel(off) };
  }
  // Continental Europe (CET/CEST: FR, IT, CH, DE, ES, AT, NO, SE, PL, etc.)
  if (lat >= 35.0 && lat <= 71.5 && lon >= -9.5 && lon < 24.5) {
    const off = isEuDst(date) ? 120 : 60;
    return { offsetMinutes: off, label: formatUtcLabel(off) };
  }
  // US / Canada rough longitude band with DST
  if (lat >= 24.0 && lat <= 60.0 && lon >= -130.0 && lon <= -60.0) {
    const stdOff = Math.round(lon / 15) * 60;
    const off = isUsDst(date) ? stdOff + 60 : stdOff;
    return { offsetMinutes: off, label: formatUtcLabel(off, true) };
  }
  const approxOff = Math.round(lon / 15) * 60;
  return { offsetMinutes: approxOff, label: formatUtcLabel(approxOff, true) };
}

export function naismithHours(distM, ascentM, flatKmh = 4.5) {
  const flatHours = distM / 1000 / flatKmh;
  const climbHours = Math.max(0, ascentM) / 600;
  return flatHours + climbHours;
}

/**
 * Transparent Water Carry Estimator (per ULAK spec):
 * (dry stretch Naismith hours * temp rate) + (0.30 L per +500m climb) + 20% buffer,
 * rounded up to nearest 0.5 L.
 */
export function estimateWaterCarryLiters({ distM, ascentM, tempProfile = 'mild' }) {
  const rate = WATER_RATES[tempProfile] ?? WATER_RATES.mild;
  const hours = naismithHours(distM, ascentM);
  const baseL = hours * rate;
  const climbBonusL = (Math.max(0, ascentM) / 500) * 0.30;
  const rawL = (baseL + climbBonusL) * 1.20;
  const roundedL = Math.max(0.5, Math.ceil(rawL * 2) / 2);
  return {
    rate,
    hours: Number(hours.toFixed(2)),
    baseL: Number(baseL.toFixed(2)),
    climbBonusL: Number(climbBonusL.toFixed(2)),
    rawWithBufferL: Number(rawL.toFixed(2)),
    suggestedL: roundedL,
  };
}

function slicePoints(points, startM, endM) {
  const out = points.filter((p) => p.distM >= startM && p.distM <= endM);
  if (out.length < 2) {
    const startIdx = Math.max(0, points.findIndex((p) => p.distM >= startM));
    const endIdx = Math.min(points.length - 1, Math.max(startIdx + 1, points.findIndex((p) => p.distM >= endM)));
    return points.slice(startIdx, endIdx + 1);
  }
  return out;
}

function findNearestPoi(pois, distM, categories) {
  let best = null;
  let bestGap = Infinity;
  for (const p of pois) {
    if (!categories.includes(p.category)) continue;
    const gap = Math.abs(p.distM - distM);
    if (gap < bestGap) {
      bestGap = gap;
      best = p;
    }
  }
  return best ? { ...best, alongGapM: Math.round(bestGap) } : null;
}

function chooseStageAnchor(pois, points, minM, maxM, targetM) {
  const candidates = pois.filter(
    (p) =>
      p.distM >= minM &&
      p.distM <= maxM &&
      p.offsetM <= 1200 &&
      ['village', 'shop', 'shelter', 'camp', 'water'].includes(p.category)
  );

  const priority = { village: 4, shop: 4, shelter: 3, camp: 3, water: 2 };
  if (candidates.length > 0) {
    candidates.sort((a, b) => {
      const pa = priority[a.category] || 0;
      const pb = priority[b.category] || 0;
      if (pb !== pa) return pb - pa;
      return Math.abs(a.distM - targetM) - Math.abs(b.distM - targetM);
    });
    const best = candidates[0];
    return {
      distM: best.distM,
      type: best.category === 'shelter' ? 'camp' : best.category,
      name: best.name || null,
      poi: best,
      hasFacility: true,
    };
  }

  // Fallback: pick flattest point near targetM within [minM, maxM]
  let bestFlat = null;
  let lowestSlope = Infinity;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    if (p.distM < minM || p.distM > maxM) continue;
    const run = points[i + 1].distM - points[i - 1].distM;
    if (run <= 0) continue;
    const slope = Math.abs((points[i + 1].ele ?? 0) - (points[i - 1].ele ?? 0)) / run;
    const weighted = slope + Math.abs(p.distM - targetM) / 50000;
    if (weighted < lowestSlope) {
      lowestSlope = weighted;
      bestFlat = p;
    }
  }
  const distM = bestFlat ? bestFlat.distM : targetM;
  return {
    distM: Math.round(distM),
    type: 'flat',
    name: null,
    poi: null,
    hasFacility: false,
  };
}

export function computeDryStretches(points, pois, tempProfile = 'mild') {
  const startBase = points[0]?.distM ?? 0;
  const totalM = points[points.length - 1]?.distM ?? startBase;
  const waterPoints = pois
    .filter(
      (p) =>
        p.category === 'water' &&
        p.offsetM <= 1200 &&
        p.distM >= startBase &&
        p.distM <= totalM
    )
    .sort((a, b) => a.distM - b.distM);

  const stops = [startBase, ...waterPoints.map((w) => w.distM), totalM];
  const stretches = [];
  for (let i = 1; i < stops.length; i++) {
    const startM = stops[i - 1];
    const endM = stops[i];
    const distM = endM - startM;
    if (distM < 100) continue;
    const segPts = slicePoints(points, startM, endM);
    const ele = computeElevationStats(segPts);
    const water = estimateWaterCarryLiters({ distM, ascentM: ele.ascentM, tempProfile });
    stretches.push({
      startM: Math.round(startM),
      endM: Math.round(endM),
      distM: Math.round(distM),
      ascentM: ele.ascentM,
      ...water,
    });
  }

  let longest = stretches[0] || {
    startM: Math.round(startBase),
    endM: Math.round(totalM),
    distM: Math.round(Math.max(0, totalM - startBase)),
    ascentM: computeElevationStats(points).ascentM,
    ...estimateWaterCarryLiters({
      distM: Math.max(0, totalM - startBase),
      ascentM: computeElevationStats(points).ascentM,
      tempProfile,
    }),
  };
  for (const s of stretches) {
    if (s.distM > longest.distM) longest = s;
  }

  return { waterCount: waterPoints.length, stretches, longest };
}

/**
 * Isolated 3-band signal probability model (every ~1 km slice).
 * Returns { bands, error } so failures never break the core route briefing.
 */
export function computeSignalBands(
  points,
  pois,
  { sliceM = 1000, cellTowers = null, operator = 'all' } = {}
) {
  try {
    const totalM = points[points.length - 1].distM;
    const towers = pois.filter((p) => p.category === 'tower');
    const settlements = pois.filter((p) => p.category === 'village' || p.category === 'shop' || p.category === 'health');

    const opBit = OPERATOR_BITS[operator] || 0;
    const usableCells = Array.isArray(cellTowers)
      ? (opBit ? cellTowers.filter((c) => (c.mncMask & opBit) !== 0) : cellTowers)
      : [];
    const useOpenCellId = usableCells.length > 0;

    const bands = [];
    for (let startM = 0; startM < totalM; startM += sliceM) {
      const endM = Math.min(totalM, startM + sliceM);
      const midM = (startM + endM) / 2;
      const seg = slicePoints(points, startM, endM);
      const midPt = seg[Math.floor(seg.length / 2)] || points[0];
      const midEle = midPt.ele ?? 0;

      // Local terrain relief: compare mid elevation against ±2 km neighbors
      const context = slicePoints(points, Math.max(0, midM - 2000), Math.min(totalM, midM + 2000));
      const avgEle = context.reduce((s, p) => s + (p.ele ?? 0), 0) / Math.max(1, context.length);
      const relief = midEle - avgEle; // >0 ridge/open, <0 deep valley

      let score = 0;
      const reasons = [];
      let nearestCell = null;

      if (useOpenCellId) {
        let bestDist = Infinity;
        let bestTower = null;
        for (const c of usableCells) {
          const d = haversineMeters(midPt, c);
          if (d < bestDist) {
            bestDist = d;
            bestTower = c;
          }
        }
        if (bestTower && bestDist <= 10500) {
          nearestCell = {
            distM: Math.round(bestDist),
            operators: decodeOperators(bestTower.mncMask),
            radios: decodeRadios(bestTower.ratMask),
          };
          if (bestDist <= 3000) {
            score += 3;
            reasons.push('cell_near');
          } else if (bestDist <= 6500) {
            score += 2;
            reasons.push('cell_mid');
          } else {
            score += 1;
            reasons.push('cell_far');
          }
          // Note 2G-only emergency/SMS coverage vs broadband
          if ((bestTower.ratMask & (4 | 8)) === 0 && (bestTower.ratMask & 1) !== 0) {
            reasons.push('gsm_only');
          }
        }
      }

      // Per-slice OSM tower fallback when OpenCelliD is absent or sparse (>10.5 km) in rural areas
      if (!nearestCell) {
        let bestTowerDist = Infinity;
        for (const t of towers) {
          const d = haversineMeters(midPt, t);
          if (d < bestTowerDist) bestTowerDist = d;
        }
        if (bestTowerDist <= 2800) {
          score += 2;
          reasons.push('tower_near');
        } else if (bestTowerDist <= 5500) {
          score += 1;
          reasons.push('tower_mid');
        }
      }

      // Settlement/infrastructure proxy (crow-fly distance)
      let bestSettleDist = Infinity;
      for (const s of settlements) {
        const d = haversineMeters(midPt, s);
        if (d < bestSettleDist) bestSettleDist = d;
      }
      if (bestSettleDist <= 2000) {
        score += useOpenCellId ? 1 : 2;
        reasons.push('village_near');
      } else if (bestSettleDist <= 4200) {
        score += 1;
        reasons.push('village_mid');
      }

      if (relief >= 35) {
        score += 1;
        reasons.push('ridge');
      } else if (relief <= -40) {
        score -= 1;
        reasons.push('valley');
      }

      let band = 'uncertain';
      if (score >= 3) band = 'high';
      else if (score <= 0) band = 'dead';
      // Avoid marking spots right next to a village/shop/health POI as "dead" purely due to local valley relief
      if (band === 'dead' && reasons.includes('village_near')) {
        band = 'uncertain';
      }

      bands.push({
        startM: Math.round(startM),
        endM: Math.round(endM),
        band,
        score,
        reliefM: Math.round(relief),
        nearestCell,
        reasons: reasons.length > 0 ? reasons : [useOpenCellId ? 'sparse_cells' : 'sparse_osm'],
      });
    }

    // Merge consecutive identical bands for clean reading
    const merged = [];
    for (const b of bands) {
      const prev = merged[merged.length - 1];
      if (prev && prev.band === b.band) {
        prev.endM = b.endM;
        prev.reasons = [...new Set([...prev.reasons, ...b.reasons])].slice(0, 3);
        if (b.nearestCell && (!prev.nearestCell || b.nearestCell.distM < prev.nearestCell.distM)) {
          prev.nearestCell = b.nearestCell;
        }
      } else {
        merged.push({ ...b });
      }
    }

    return {
      bands: merged,
      source: useOpenCellId ? 'opencellid' : 'osm-heuristic',
      operator,
      error: null,
    };
  } catch (err) {
    return { bands: [], source: 'error', operator, error: String(err?.message || err) };
  }
}

export function buildBriefing({
  routeName,
  points,
  pois,
  quality,
  chunksCount,
  osmStatus = null,
  cellTowers = null,
  options = {},
}) {
  const targetHours = Math.min(12, Math.max(3, Number(options.targetHours) || 6));
  const tempProfile = WATER_RATES[options.tempProfile] ? options.tempProfile : 'mild';
  const parsedStart = options.startDate ? new Date(`${options.startDate}T12:00:00`) : new Date();
  const startDate = Number.isNaN(parsedStart.getTime()) ? new Date() : parsedStart;
  const startDateStr = startDate.toISOString().slice(0, 10);

  const totalDistM = points[points.length - 1].distM;
  const totalEle = computeElevationStats(points);
  const totalHours = naismithHours(totalDistM, totalEle.ascentM);
  const dry = computeDryStretches(points, pois, tempProfile);

  // Smart stage splitting
  const stages = [];
  let cursorM = 0;
  let stageNum = 1;

  while (
    (cursorM < totalDistM && (stages.length === 0 || totalDistM - cursorM > 500)) ||
    (totalDistM === 0 && points.length >= 2 && stages.length === 0)
  ) {
    const remainingPts = slicePoints(points, cursorM, totalDistM);
    const remainingEle = computeElevationStats(remainingPts);
    const remainingHours = naismithHours(totalDistM - cursorM, remainingEle.ascentM);

    let endM = totalDistM;
    let anchor = {
      distM: Math.round(totalDistM),
      type: 'flat',
      name: null,
      hasFacility: false,
    };

    if (remainingHours <= targetHours * 1.2) {
      const endPoi = findNearestPoi(pois, totalDistM, ['village', 'shop', 'shelter', 'camp', 'water']);
      if (endPoi && endPoi.alongGapM <= 1500) {
        anchor = {
          distM: Math.round(totalDistM),
          type: endPoi.category === 'shelter' ? 'camp' : endPoi.category,
          name: endPoi.name,
          hasFacility: true,
        };
      }
      endM = totalDistM;
    } else {
      // Find distance where cumulative Naismith effort reaches targetHours
      let targetM = cursorM + 18000;
      let minM = cursorM + 10000;
      let maxM = Math.min(totalDistM, cursorM + 26000);
      let accAsc = 0;
      let prevEle = remainingPts[0].ele ?? 0;
      for (let i = 1; i < remainingPts.length; i++) {
        const curEle = remainingPts[i].ele ?? prevEle;
        if (curEle - prevEle > 4) {
          accAsc += curEle - prevEle;
          prevEle = curEle;
        } else if (curEle - prevEle < -4) {
          prevEle = curEle;
        }
        const hrs = naismithHours(remainingPts[i].distM - cursorM, accAsc);
        if (hrs >= targetHours * 0.78 && minM === cursorM + 10000) minM = remainingPts[i].distM;
        if (hrs >= targetHours) {
          targetM = remainingPts[i].distM;
          maxM = Math.min(totalDistM, targetM + 4500);
          break;
        }
      }
      anchor = chooseStageAnchor(pois, points, minM, maxM, targetM);
      endM = Math.min(totalDistM, Math.max(cursorM + 2000, anchor.distM));
    }

    const segPts = slicePoints(points, cursorM, endM);
    const ele = computeElevationStats(segPts);
    const distM = endM - cursorM;
    const hours = naismithHours(distM, ele.ascentM);
    const stageDate = new Date(startDate.getTime() + (stageNum - 1) * 86400000);
    const midPt = segPts[Math.floor(segPts.length / 2)] || points[0];
    const tz = estimateTzOffset(midPt.lat, midPt.lon, stageDate);
    const sun = { ...getSunTimes(stageDate, midPt.lat, midPt.lon, tz.offsetMinutes), tzLabel: tz.label };
    const nearestVillage = findNearestPoi(pois, endM, ['village']);

    const stagePois = pois.filter((p) => p.distM >= cursorM && p.distM <= endM);
    const stageDry = computeDryStretches(segPts, stagePois, tempProfile);
    const stageWater = stageDry.longest;
    const waterInStage = stagePois.filter((p) => p.category === 'water').length;
    const headlampRisk = sun.daylightHours !== null && hours > sun.daylightHours - 1.0;

    stages.push({
      number: stageNum,
      date: stageDate.toISOString().slice(0, 10),
      startM: Math.round(cursorM),
      endM: Math.round(endM),
      distM: Math.round(distM),
      ascentM: ele.ascentM,
      descentM: ele.descentM,
      steepSegments: ele.steepSegments,
      hours: Number(hours.toFixed(1)),
      anchor,
      waterCount: waterInStage,
      waterCarry: stageWater,
      sun,
      headlampRisk,
      bailout: nearestVillage
        ? {
            name: nearestVillage.name,
            category: nearestVillage.category,
            offsetM: nearestVillage.offsetM,
            distM: nearestVillage.distM,
          }
        : null,
    });

    cursorM = endM;
    stageNum++;
    if (stageNum > 60) break; // safety guard
  }

  const signal = computeSignalBands(points, pois, { cellTowers, operator: options.operator || "all" });
  const villageCount = pois.filter((p) => p.category === 'village' && p.offsetM <= 2000).length;

  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
    routeName: routeName || 'ULAK Route',
    options: { targetHours, tempProfile, startDate: startDateStr },
    quality: { ...quality, chunksCount },
    osmStatus: osmStatus || { failedChunks: 0, totalChunks: chunksCount, failedChunksList: [] },
    summary: {
      totalDistM: Math.round(totalDistM),
      ascentM: totalEle.ascentM,
      descentM: totalEle.descentM,
      minEle: totalEle.minEle,
      maxEle: totalEle.maxEle,
      steepCount: totalEle.steepSegments.length,
      totalHours: Number(totalHours.toFixed(1)),
      stageCount: stages.length,
      waterCount: dry.waterCount,
      longestDry: dry.longest,
      bailoutCount: villageCount,
    },
    stages,
    dryStretches: dry.stretches,
    signal,
    pois: pois.filter((p) => p.category !== 'tower' || p.offsetM <= 2500),
    points,
  };
}
