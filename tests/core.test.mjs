import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseRouteFile, prepareRoute, buildChunks } from '../src/gpx.js';
import { getSunTimes } from '../src/suncalc.js';
import { computeElevationStats, enrichElevation } from '../src/elevation.js';
import { estimateWaterCarryLiters, buildBriefing } from '../src/analysis.js';
import { buildEnrichedGpx, buildOfflineHtml } from '../src/export.js';
import { createI18n } from '../src/i18n.js';
import { isRouteInTurkey, queryTrPoiPack } from '../src/tr-pack.js';
import { queryTrCellPack, decodeOperators, decodeRadios } from '../src/cell-pack.js';
import { computeSignalBands } from '../src/analysis.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const samplePath = path.join(__dirname, '..', 'samples', 'likya-ovacik-kabak.gpx');
const sampleXml = fs.readFileSync(samplePath, 'utf8');

// 1. GPX parse, prepare, chunking
const parsed = parseRouteFile(sampleXml, 'likya-ovacik-kabak.gpx');
assert.ok(parsed.name.includes('Likya'), 'GPX name should parse');
assert.ok(parsed.rawSegments.length === 1, 'Should have 1 segment');
assert.equal(parsed.format, 'gpx', 'Should detect gpx format');

// 1b. KML parse check (LineString coordinates: lon,lat,ele)
const sampleKml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Likya KML Test</name>
    <Placemark>
      <LineString>
        <coordinates>
          29.1465,36.5772,360
          29.1398,36.5648,495
          29.1318,36.5421,685
          29.1292,36.5256,640
        </coordinates>
      </LineString>
    </Placemark>
  </Document>
</kml>`;
const parsedKml = parseRouteFile(sampleKml, 'route.kml');
assert.equal(parsedKml.format, 'kml', 'Should detect kml format');
assert.equal(parsedKml.name, 'Likya KML Test', 'Should parse KML name');
const prepKml = prepareRoute(parsedKml.rawSegments);
assert.ok(prepKml.totalDistM > 4000, `Expected KML dist > 4km, got ${prepKml.totalDistM}`);
assert.ok(prepKml.hasElevation, 'KML should preserve elevation');

const prepared = prepareRoute(parsed.rawSegments);
assert.ok(prepared.totalDistM > 18000 && prepared.totalDistM < 32000, `Unexpected dist: ${prepared.totalDistM}`);
assert.ok(prepared.hasElevation, 'Sample GPX has elevation');

const chunks = buildChunks(prepared.points, { chunkM: 12000, overlapM: 1000 });
assert.ok(chunks.length >= 2, `Expected >=2 chunks, got ${chunks.length}`);

// 2. Elevation stats
const ele = computeElevationStats(prepared.points);
assert.ok(ele.ascentM > 400, `Expected ascent > 400m, got ${ele.ascentM}`);
assert.ok(ele.descentM > 300, `Expected descent > 300m, got ${ele.descentM}`);

// 3. Offline SunCalc (summer vs winter daylight sanity in Turkey)
const summer = getSunTimes(new Date('2026-06-21T12:00:00Z'), 36.5, 29.13, 180);
const winter = getSunTimes(new Date('2026-12-21T12:00:00Z'), 36.5, 29.13, 180);
assert.ok(summer.daylightHours > 14, `Expected >14h summer daylight, got ${summer.daylightHours}`);
assert.ok(winter.daylightHours < 10.5, `Expected <10.5h winter daylight, got ${winter.daylightHours}`);

// 4. Water carry estimator (rounded up to 0.5 L)
const waterMild = estimateWaterCarryLiters({ distM: 10000, ascentM: 500, tempProfile: 'mild' });
assert.equal((waterMild.suggestedL * 2) % 1, 0, 'Water carry must round to 0.5 L step');
const waterHot = estimateWaterCarryLiters({ distM: 10000, ascentM: 500, tempProfile: 'hot' });
assert.ok(waterHot.suggestedL >= waterMild.suggestedL, 'Hot profile >= mild profile');

// 5. Full briefing with synthetic POIs
const mockPois = [
  { id: 'node:1', lat: 36.5256, lon: 29.1292, name: 'Faralya', category: 'village', subType: 'village', seasonalRisk: false, distM: 6000, offsetM: 120 },
  { id: 'node:2', lat: 36.4890, lon: 29.1301, name: 'Kaynak 1', category: 'water', subType: 'spring', seasonalRisk: true, distM: 10200, offsetM: 80 },
  { id: 'node:3', lat: 36.4622, lon: 29.1286, name: 'Kabak Kamp', category: 'camp', subType: 'camp_site', seasonalRisk: false, distM: 13500, offsetM: 200 },
  { id: 'node:4', lat: 36.4352, lon: 29.1538, name: null, category: 'tower', subType: 'communication', seasonalRisk: false, distM: 17000, offsetM: 900 },
  { id: 'way:5', lat: 36.4959, lon: 29.1310, name: null, category: 'road', subType: 'track', seasonalRisk: false, distM: 9500, offsetM: 150 },
];

const briefing = buildBriefing({
  routeName: parsed.name,
  points: prepared.points,
  pois: mockPois,
  quality: prepared.quality,
  chunksCount: chunks.length,
  options: { targetHours: 5, tempProfile: 'hot', startDate: '2026-05-10' },
});

assert.ok(briefing.stages.length >= 1, 'Should produce at least 1 stage');
assert.equal(briefing.signal.error, null, 'Signal model must succeed without error');
assert.ok(briefing.signal.bands.length >= 1, 'Signal bands should exist');
assert.ok(briefing.summary.longestDry.suggestedL >= 0.5, 'Longest dry stretch water carry must be valid');

// 6. Export checks
const gpxOut = buildEnrichedGpx(briefing);
assert.ok(gpxOut.includes('<wpt '), 'Enriched GPX must contain waypoints');
assert.ok(gpxOut.includes('Faralya'), 'Enriched GPX must include village POI');

const i18n = createI18n('tr');
const htmlOut = buildOfflineHtml(briefing, i18n.t);
assert.ok(htmlOut.includes('<!doctype html>'), 'Offline HTML must be standalone document');
assert.ok(htmlOut.includes('ULAK'), 'Offline HTML must contain title');

// 7. Hybrid TR POI pack logic
assert.equal(isRouteInTurkey(prepared.points), true, 'Lycian sample should be inside Turkey');
assert.equal(isRouteInTurkey([{ lat: 46.5, lon: 7.9 }]), false, 'Alps should be outside Turkey');
const mockTrPack = [
  ['n:101', 36.5256, 29.1292, 'shop', 'convenience', 'Test Bakkal', 0],
  ['n:102', 36.4890, 29.1301, 'health', 'pharmacy', 'Test Eczane', 0],
  ['n:103', 41.0082, 28.9784, 'water', 'fountain', 'Far Away', 0],
];
const localMatched = queryTrPoiPack(prepared.points, mockTrPack);
assert.equal(localMatched.length, 2, 'Should filter out far-away TR POIs');
assert.equal(localMatched[0].category, 'shop', 'Shop category preserved');


// 8. OpenCelliD offline tower clustering & signal model check
const mockCellsRaw = [
  [36.5256, 29.1292, 1 | 4, 1 | 4, 42], // Turkcell + TT, 2G + 4G near route
  [36.5000, 29.1400, 2, 1, 10],          // Vodafone, 2G only near route
  [41.0082, 28.9784, 1, 4, 100],         // Far away (Istanbul)
];
const nearCells = queryTrCellPack(prepared.points, mockCellsRaw);
assert.equal(nearCells.length, 2, 'Should keep only nearby cell towers');
assert.deepEqual(decodeOperators(nearCells[0].mncMask), ['Turkcell', 'TT'], 'Decode operator bitmask');
assert.deepEqual(decodeRadios(nearCells[0].ratMask), ['2G', '4G'], 'Decode radio bitmask');

const sigAll = computeSignalBands(prepared.points, mockPois, { cellTowers: nearCells, operator: 'all' });
assert.equal(sigAll.source, 'opencellid', 'Should use opencellid source when towers present');
assert.ok(sigAll.bands.some((b) => b.nearestCell && b.nearestCell.distM <= 3000), 'Should record nearestCell distance');

const sigVodafone = computeSignalBands(prepared.points, mockPois, { cellTowers: nearCells, operator: 'vodafone' });
assert.ok(sigVodafone.bands.some((b) => b.reasons.includes('gsm_only')), 'Should flag 2G-only Vodafone coverage');

const sigFallback = computeSignalBands(prepared.points, mockPois, { cellTowers: null });
assert.equal(sigFallback.source, 'osm-heuristic', 'Should gracefully fall back when tr-cells.json is absent');


// 9. Elevation skips network when GPX already has real elevation profile
const demSkip = await enrichElevation(prepared.points, { allowOnline: true });
assert.equal(demSkip.source, 'gpx', 'Should skip Open-Meteo when GPX already has real elevation');
assert.equal(demSkip.usedFallback, false, 'Should not mark fallback when GPX elevation is valid');

// 10. Longitude-based timezone sanity check (US West Coast vs Turkey)
const usPoints = [
  { lat: 37.73, lon: -119.56, ele: 1200, distM: 0 },
  { lat: 37.75, lon: -119.50, ele: 1400, distM: 6000 },
  { lat: 37.77, lon: -119.45, ele: 1550, distM: 12000 },
];
const usBrief = buildBriefing({
  routeName: 'US Timezone Test',
  points: usPoints,
  pois: [],
  quality: { rawPoints: 3, cleanPoints: 3, simplifiedPoints: 3, gaps: 0 },
  chunksCount: 1,
  options: { targetHours: 6, tempProfile: 'mild', startDate: '2026-06-21' },
});
const usRiseH = Number(usBrief.stages[0].sun.sunrise.split(':')[0]);
assert.ok(usRiseH >= 4 && usRiseH <= 7, `Expected US local sunrise ~05:30, got ${usBrief.stages[0].sun.sunrise}`);

// 11. Offline HTML export includes inline SVG, POI coordinates, and translated signal reasons
assert.ok(htmlOut.includes('<svg '), 'Offline HTML should include inline elevation SVG');
assert.ok(htmlOut.includes('36.52560, 29.12920'), 'Offline HTML should include POI coordinates');
assert.ok(!htmlOut.includes('village_near') && !htmlOut.includes('cell_near'), 'Offline HTML should translate signal reason codes');

// 12. Regression: stage water carry uses longest dry stretch within that stage (not full stage without water)
const wetPois = [
  { id: 'w:1', lat: 36.55, lon: 29.14, name: 'W1', category: 'water', subType: 'spring', seasonalRisk: false, distM: 3000, offsetM: 50 },
  { id: 'w:2', lat: 36.53, lon: 29.13, name: 'W2', category: 'water', subType: 'spring', seasonalRisk: false, distM: 6000, offsetM: 50 },
  { id: 'w:3', lat: 36.51, lon: 29.13, name: 'W3', category: 'water', subType: 'spring', seasonalRisk: false, distM: 9000, offsetM: 50 },
  { id: 'w:4', lat: 36.49, lon: 29.13, name: 'W4', category: 'water', subType: 'spring', seasonalRisk: false, distM: 12000, offsetM: 50 },
  { id: 'w:5', lat: 36.47, lon: 29.13, name: 'W5', category: 'water', subType: 'spring', seasonalRisk: false, distM: 15000, offsetM: 50 },
  { id: 'w:6', lat: 36.45, lon: 29.14, name: 'W6', category: 'water', subType: 'spring', seasonalRisk: false, distM: 18500, offsetM: 50 },
];
const wetBrief = buildBriefing({
  routeName: 'Wet Route Test',
  points: prepared.points,
  pois: wetPois,
  quality: prepared.quality,
  chunksCount: 1,
  options: { targetHours: 12, tempProfile: 'mild', startDate: '2026-06-01' },
});
assert.equal(wetBrief.stages.length, 1, 'Wet test route should be 1 stage');
assert.equal(
  wetBrief.stages[0].waterCarry.suggestedL,
  wetBrief.summary.longestDry.suggestedL,
  'Stage water carry must match longest dry stretch within the stage'
);
assert.ok(wetBrief.stages[0].waterCarry.suggestedL < 2.5, `Expected <2.5 L on wet stage, got ${wetBrief.stages[0].waterCarry.suggestedL}`);

// 13. Regression: invalid startDate never crashes
const badDateBrief = buildBriefing({
  routeName: 'Bad Date Test',
  points: prepared.points,
  pois: [],
  quality: prepared.quality,
  chunksCount: 1,
  options: { startDate: 'not-a-date' },
});
assert.match(badDateBrief.options.startDate, /^\d{4}-\d{2}-\d{2}$/, 'Invalid startDate should fall back to valid ISO date');

// 14. Regression: short < 500 m track still produces 1 stage
const tinyBrief = buildBriefing({
  routeName: 'Tiny 300m',
  points: [prepared.points[0], { ...prepared.points[1], distM: 300 }],
  pois: [],
  quality: { rawPoints: 2, cleanPoints: 2, simplifiedPoints: 2, gaps: 0 },
  chunksCount: 1,
});
assert.equal(tinyBrief.stages.length, 1, 'Short 300m route must produce 1 stage');
assert.equal(tinyBrief.summary.stageCount, 1, 'Short route summary stageCount must be 1');

console.log('ALL ULAK CORE TESTS PASSED:', {
  distKm: (prepared.totalDistM / 1000).toFixed(2),
  ascentM: ele.ascentM,
  descentM: ele.descentM,
  stages: briefing.stages.length,
  longestDryKm: (briefing.summary.longestDry.distM / 1000).toFixed(2),
  waterCarryL: briefing.summary.longestDry.suggestedL,
  signalBands: briefing.signal.bands.length,
});
