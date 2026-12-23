// GPX & KML parsing, cleaning, simplification, distance math and 20-25 km API chunking.

const EARTH_RADIUS_M = 6371000;

export function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineMeters(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

function getTagText(el, tagName) {
  const nodes = el.getElementsByTagName(tagName);
  if (nodes && nodes.length > 0 && nodes[0].textContent) {
    return nodes[0].textContent.trim();
  }
  return null;
}

/**
 * Parse KML XML text (<LineString><coordinates> and <gx:Track><gx:coord>).
 */
export function parseKml(xmlText) {
  let name = null;
  const rawSegments = [];

  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const parseErr = doc.getElementsByTagName('parsererror');
    if (parseErr && parseErr.length > 0) {
      throw new Error('KML XML parse error');
    }
    name = getTagText(doc, 'name') || null;

    // Standard KML LineString coordinates: lon,lat[,ele]
    const lineStrings = doc.getElementsByTagName('LineString');
    for (let i = 0; i < lineStrings.length; i++) {
      const coordText = getTagText(lineStrings[i], 'coordinates');
      if (!coordText) continue;
      const seg = parseKmlCoordinatesText(coordText);
      if (seg.length > 0) rawSegments.push(seg);
    }

    // Google Earth gx:Track fallback
    if (rawSegments.length === 0) {
      const tracks = doc.getElementsByTagName('gx:Track');
      for (let t = 0; t < tracks.length; t++) {
        const coords = tracks[t].getElementsByTagName('gx:coord');
        const seg = [];
        for (let c = 0; c < coords.length; c++) {
          const parts = coords[c].textContent.trim().split(/\s+/);
          if (parts.length < 2) continue;
          const lon = parseFloat(parts[0]);
          const lat = parseFloat(parts[1]);
          const ele = parts.length >= 3 ? parseFloat(parts[2]) : null;
          if (Number.isFinite(lat) && Number.isFinite(lon)) {
            seg.push({ lat, lon, ele: Number.isFinite(ele) ? ele : null });
          }
        }
        if (seg.length > 0) rawSegments.push(seg);
      }
    }
  } else {
    // Regex fallback for headless Node unit tests
    const nameMatch = xmlText.match(/<name[^>]*>([^<]+)<\/name>/i);
    if (nameMatch) name = nameMatch[1].trim();
    const lsMatches = [...xmlText.matchAll(/<LineString[^>]*>([\s\S]*?)<\/LineString>/gi)];
    for (const m of lsMatches) {
      const cm = m[1].match(/<coordinates[^>]*>([\s\S]*?)<\/coordinates>/i);
      if (!cm) continue;
      const seg = parseKmlCoordinatesText(cm[1]);
      if (seg.length > 0) rawSegments.push(seg);
    }
    if (rawSegments.length === 0) {
      const gxMatches = [...xmlText.matchAll(/<gx:coord[^>]*>([^<]+)<\/gx:coord>/gi)];
      const seg = [];
      for (const m of gxMatches) {
        const parts = m[1].trim().split(/\s+/);
        if (parts.length < 2) continue;
        const lon = parseFloat(parts[0]);
        const lat = parseFloat(parts[1]);
        const ele = parts.length >= 3 ? parseFloat(parts[2]) : null;
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          seg.push({ lat, lon, ele: Number.isFinite(ele) ? ele : null });
        }
      }
      if (seg.length > 0) rawSegments.push(seg);
    }
  }

  return { name, rawSegments, format: 'kml' };
}

function parseKmlCoordinatesText(text) {
  const seg = [];
  const tokens = text.trim().split(/\s+/);
  for (const tok of tokens) {
    if (!tok) continue;
    const parts = tok.split(',');
    if (parts.length < 2) continue;
    const lon = parseFloat(parts[0]);
    const lat = parseFloat(parts[1]);
    const ele = parts.length >= 3 ? parseFloat(parts[2]) : null;
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      seg.push({ lat, lon, ele: Number.isFinite(ele) ? ele : null });
    }
  }
  return seg;
}

/**
 * Parse GPX XML text (works in browser via DOMParser and supports lightweight Node fallback for tests).
 */
export function parseGpx(xmlText) {
  let name = null;
  const rawSegments = [];

  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const parseErr = doc.getElementsByTagName('parsererror');
    if (parseErr && parseErr.length > 0) {
      throw new Error('GPX XML parse error');
    }
    name = getTagText(doc, 'name') || null;

    const trksegs = doc.getElementsByTagName('trkseg');
    if (trksegs.length > 0) {
      for (let s = 0; s < trksegs.length; s++) {
        const pts = trksegs[s].getElementsByTagName('trkpt');
        const seg = [];
        for (let i = 0; i < pts.length; i++) {
          const lat = parseFloat(pts[i].getAttribute('lat'));
          const lon = parseFloat(pts[i].getAttribute('lon'));
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          const eleText = getTagText(pts[i], 'ele');
          const ele = eleText !== null ? parseFloat(eleText) : null;
          seg.push({
            lat,
            lon,
            ele: Number.isFinite(ele) ? ele : null,
          });
        }
        if (seg.length > 0) rawSegments.push(seg);
      }
    }

    if (rawSegments.length === 0) {
      const rtepts = doc.getElementsByTagName('rtept');
      const seg = [];
      for (let i = 0; i < rtepts.length; i++) {
        const lat = parseFloat(rtepts[i].getAttribute('lat'));
        const lon = parseFloat(rtepts[i].getAttribute('lon'));
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        const eleText = getTagText(rtepts[i], 'ele');
        const ele = eleText !== null ? parseFloat(eleText) : null;
        seg.push({
          lat,
          lon,
          ele: Number.isFinite(ele) ? ele : null,
        });
      }
      if (seg.length > 0) rawSegments.push(seg);
    }
  } else {
    // Regex fallback for headless Node unit tests
    const nameMatch = xmlText.match(/<name[^>]*>([^<]+)<\/name>/i);
    if (nameMatch) name = nameMatch[1].trim();
    const segMatches = [...xmlText.matchAll(/<trkseg[^>]*>([\s\S]*?)<\/trkseg>/gi)];
    const sourceBlocks = segMatches.length > 0 ? segMatches.map((m) => m[1]) : [xmlText];
    for (const block of sourceBlocks) {
      const seg = [];
      const ptRegex = /<(?:trkpt|rtept)\b[^>]*lat="([^"]+)"[^>]*lon="([^"]+)"[^>]*>(?:[\s\S]*?<ele>([^<]+)<\/ele>)?[\s\S]*?(?:<\/(?:trkpt|rtept)>|\/>)/gi;
      let m;
      while ((m = ptRegex.exec(block)) !== null) {
        const lat = parseFloat(m[1]);
        const lon = parseFloat(m[2]);
        const ele = m[3] !== undefined ? parseFloat(m[3]) : null;
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          seg.push({ lat, lon, ele: Number.isFinite(ele) ? ele : null });
        }
      }
      if (seg.length === 0) {
        const ptTagRegex = /<(?:trkpt|rtept)\b([^>]*?)\/?>/gi;
        while ((m = ptTagRegex.exec(block)) !== null) {
          const attrs = m[1];
          const latM = attrs.match(/lat="([^"]+)"/i);
          const lonM = attrs.match(/lon="([^"]+)"/i);
          if (!latM || !lonM) continue;
          const lat = parseFloat(latM[1]);
          const lon = parseFloat(lonM[1]);
          if (Number.isFinite(lat) && Number.isFinite(lon)) {
            seg.push({ lat, lon, ele: null });
          }
        }
      }
      if (seg.length > 0) rawSegments.push(seg);
    }
  }

  return { name, rawSegments, format: 'gpx' };
}

/**
 * Auto-detect and parse either GPX or KML based on file extension or XML root tag.
 */
export function parseRouteFile(xmlText, fileName = '') {
  const lower = String(fileName).toLowerCase();
  if (lower.endsWith('.kml') || /<kml[\s>]/i.test(xmlText)) {
    return parseKml(xmlText);
  }
  return parseGpx(xmlText);
}

/**
 * Clean segments, detect gaps, remove near-zero duplicates, simplify to ~spacingM.
 */
export function prepareRoute(rawSegments, { spacingM = 120, gapThresholdM = 1500 } = {}) {
  const flatRaw = rawSegments.flat();
  if (flatRaw.length < 2) {
    throw new Error('NO_TRACK_POINTS');
  }

  let gaps = Math.max(0, rawSegments.length - 1);
  let removedDuplicates = 0;
  let reversedFlags = 0;
  const cleaned = [];

  for (let s = 0; s < rawSegments.length; s++) {
    const seg = rawSegments[s];
    for (let i = 0; i < seg.length; i++) {
      const pt = seg[i];
      if (pt.lat < -90 || pt.lat > 90 || pt.lon < -180 || pt.lon > 180) {
        removedDuplicates++;
        continue;
      }
      if (cleaned.length === 0) {
        cleaned.push({ ...pt });
        continue;
      }
      const prev = cleaned[cleaned.length - 1];
      const d = haversineMeters(prev, pt);
      if (d < 2) {
        removedDuplicates++;
        continue;
      }
      if (d > gapThresholdM) {
        gaps++;
        if (cleaned.length > 2 && haversineMeters(cleaned[cleaned.length - 2], pt) < 30) {
          reversedFlags++;
        }
      }
      cleaned.push({ ...pt });
    }
  }

  if (cleaned.length < 2) {
    throw new Error('NO_TRACK_POINTS');
  }

  const points = [];
  let accumSinceKeep = 0;
  points.push({ ...cleaned[0], distM: 0 });
  for (let i = 1; i < cleaned.length; i++) {
    const d = haversineMeters(cleaned[i - 1], cleaned[i]);
    accumSinceKeep += d;
    if (accumSinceKeep >= spacingM || i === cleaned.length - 1) {
      const prevKept = points[points.length - 1];
      const stepDist = haversineMeters(prevKept, cleaned[i]);
      points.push({
        ...cleaned[i],
        distM: prevKept.distM + stepDist,
      });
      accumSinceKeep = 0;
    }
  }

  const totalDistM = points[points.length - 1].distM;
  const hasElevation = points.some((p) => Number.isFinite(p.ele));

  return {
    points,
    totalDistM,
    hasElevation,
    quality: {
      rawPoints: flatRaw.length,
      cleanPoints: cleaned.length,
      simplifiedPoints: points.length,
      gaps,
      removedDuplicates,
      reversedFlags,
    },
  };
}

/**
 * Split simplified points into 20-25 km overlapping chunks for Overpass API queries.
 */
export function buildChunks(points, { chunkM = null, overlapM = 1500, padDeg = 0.025 } = {}) {
  if (!points || points.length === 0) return [];
  const totalM = points[points.length - 1].distM;
  // Smaller bboxes (20-24 km) keep Overpass responses fast and reliable on long routes
  const effectiveChunkM = chunkM !== null ? chunkM : 24000;
  const chunks = [];

  let startM = 0;
  let index = 0;
  while (startM < totalM || index === 0) {
    const endM = Math.min(totalM, startM + effectiveChunkM);
    const qStart = Math.max(0, startM - overlapM);
    const qEnd = Math.min(totalM, endM + overlapM);

    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;
    const slice = [];

    for (const p of points) {
      if (p.distM >= qStart && p.distM <= qEnd) {
        slice.push(p);
        if (p.lat < minLat) minLat = p.lat;
        if (p.lat > maxLat) maxLat = p.lat;
        if (p.lon < minLon) minLon = p.lon;
        if (p.lon > maxLon) maxLon = p.lon;
      }
    }

    if (slice.length > 0) {
      chunks.push({
        index,
        startM,
        endM,
        bbox: {
          south: minLat - padDeg,
          west: minLon - padDeg,
          north: maxLat + padDeg,
          east: maxLon + padDeg,
        },
        points: slice,
      });
    }

    if (endM >= totalM) break;
    startM = endM;
    index++;
  }

  return chunks;
}

/**
 * Find nearest point on route and its cumulative distance + offset in meters.
 */
export function projectToRoute(points, target) {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < points.length; i++) {
    const d = haversineMeters(points[i], target);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return {
    index: bestIdx,
    distM: points[bestIdx].distM,
    offsetM: bestDist,
    point: points[bestIdx],
  };
}
