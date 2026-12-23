// Export enriched.gpx (Organic Maps compatible) and standalone offline HTML briefing.

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function symbolForCategory(cat) {
  if (cat === 'water') return 'Water Source';
  if (cat === 'camp') return 'Campground';
  if (cat === 'shelter') return 'Shelter';
  if (cat === 'village') return 'Residence';
  if (cat === 'shop') return 'Convenience Store';
  if (cat === 'health') return 'Medical Facility';
  if (cat === 'viewpoint') return 'Scenic Area';
  if (cat === 'road') return 'Trailhead';
  return 'Flag';
}

export function buildEnrichedGpx(briefing) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="ULAK Offline Route Briefing" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <metadata><name>${escapeXml(briefing.routeName)}</name><time>${escapeXml(briefing.createdAt)}</time></metadata>`,
  ];

  // Stage end waypoints
  for (const st of briefing.stages) {
    const pt = briefing.points.find((p) => p.distM >= st.endM) || briefing.points[briefing.points.length - 1];
    if (!pt) continue;
    const wName = `Etap ${st.number} Sonu (${(st.distM / 1000).toFixed(1)} km)`;
    const desc = `${st.hours} sa | +${st.ascentM}m | Su ~${st.waterCarry.suggestedL}L | ${st.anchor.name || st.anchor.type}`;
    lines.push(
      `  <wpt lat="${pt.lat.toFixed(6)}" lon="${pt.lon.toFixed(6)}"><name>${escapeXml(wName)}</name><desc>${escapeXml(desc)}</desc><sym>Flag</sym></wpt>`
    );
  }

  // Water, camp, shelter, village, shop, health, viewpoint POIs (skip towers for clean Organic Maps view)
  const interesting = briefing.pois.filter((p) =>
    ['water', 'camp', 'shelter', 'village', 'shop', 'health', 'viewpoint'].includes(p.category)
  );
  for (const p of interesting) {
    const label = p.name ? `${p.name} (${p.category})` : `${p.category} ${(p.distM / 1000).toFixed(1)}km`;
    const risk = p.seasonalRisk ? ' | seasonal/dry risk' : '';
    const desc = `KM ${(p.distM / 1000).toFixed(1)} | off-trail ${p.offsetM}m${risk}`;
    lines.push(
      `  <wpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><name>${escapeXml(label)}</name><desc>${escapeXml(desc)}</desc><sym>${symbolForCategory(p.category)}</sym></wpt>`
    );
  }

  lines.push('  <trk>');
  lines.push(`    <name>${escapeXml(briefing.routeName)}</name>`);
  lines.push('    <trkseg>');
  for (const p of briefing.points) {
    const ele = Number.isFinite(p.ele) ? `<ele>${p.ele.toFixed(1)}</ele>` : '';
    lines.push(`      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${ele}</trkpt>`);
  }
  lines.push('    </trkseg>');
  lines.push('  </trk>');
  lines.push('</gpx>');
  return lines.join('\n');
}

function buildInlineElevationSvg(points) {
  if (!points || points.length < 2) return '';
  const maxSamples = 180;
  const step = Math.max(1, Math.ceil(points.length / maxSamples));
  const sampled = [];
  for (let i = 0; i < points.length; i += step) sampled.push(points[i]);
  if (sampled[sampled.length - 1] !== points[points.length - 1]) sampled.push(points[points.length - 1]);

  const w = 680;
  const h = 220;
  const padL = 54;
  const padR = 16;
  const padT = 18;
  const padB = 30;
  const startD = sampled[0].distM || 0;
  const endD = sampled[sampled.length - 1].distM || 1;
  const spanD = Math.max(1, endD - startD);
  const eles = sampled.map((p) => (Number.isFinite(p.ele) ? p.ele : 0));
  const minE = Math.min(...eles);
  const maxE = Math.max(...eles);
  const rangeE = Math.max(40, maxE - minE);
  const x = (d) => padL + ((d - startD) / spanD) * (w - padL - padR);
  const y = (e) => padT + (1 - (e - minE) / rangeE) * (h - padT - padB);
  const line = sampled.map((p) => `${x(p.distM || 0).toFixed(1)},${y(Number.isFinite(p.ele) ? p.ele : 0).toFixed(1)}`).join(' ');
  const area = `${padL},${h - padB} ${line} ${w - padR},${h - padB}`;

  return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block;margin:12px 0" role="img" aria-label="Elevation profile">
    <line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="#2b3138" stroke-width="1"/>
    <line x1="${padL}" y1="${h - padB}" x2="${w - padR}" y2="${h - padB}" stroke="#2b3138" stroke-width="1"/>
    <polygon points="${area}" fill="#3d8bfd" fill-opacity="0.16"/>
    <polyline points="${line}" fill="none" stroke="#3d8bfd" stroke-width="2" stroke-linejoin="round"/>
    <text x="${padL - 8}" y="${padT + 5}" fill="#9aa3ad" font-size="13" font-weight="500" text-anchor="end">${Math.round(maxE)}m</text>
    <text x="${padL - 8}" y="${h - padB + 4}" fill="#9aa3ad" font-size="13" font-weight="500" text-anchor="end">${Math.round(minE)}m</text>
    <text x="${padL}" y="${h - 8}" fill="#9aa3ad" font-size="13" font-weight="500">${(startD / 1000).toFixed(1)} km</text>
    <text x="${w - padR}" y="${h - 8}" fill="#9aa3ad" font-size="13" font-weight="500" text-anchor="end">${(endD / 1000).toFixed(1)} km</text>
  </svg>`;
}

export function buildOfflineHtml(briefing, t) {
  const s = briefing.summary;
  const stageRows = briefing.stages
    .map(
      (st) => `<tr>
        <td>${st.number}</td>
        <td>${(st.distM / 1000).toFixed(1)} km</td>
        <td>+${st.ascentM} / -${st.descentM} m</td>
        <td>${st.hours} ${escapeHtml(t('hrUnit'))}</td>
        <td>${st.waterCarry.suggestedL.toFixed(1)} L</td>
        <td>${st.sun.sunrise}–${st.sun.sunset}${st.sun.tzLabel ? ` <span style="color:#9aa3ad;font-size:11px">(${escapeHtml(st.sun.tzLabel)})</span>` : ''}</td>
        <td>${escapeHtml(st.anchor.name || st.anchor.type)}</td>
      </tr>`
    )
    .join('\n');

  const signalRows = (briefing.signal?.bands || [])
    .map((b) => {
      const reasons = (b.reasons || [])
        .map((r) => {
          const key = `reason_${r}`;
          const tr = t(key);
          return tr && tr !== key ? tr : r;
        })
        .join(' · ');
      const cellInfo = b.nearestCell ? ` · ~${(b.nearestCell.distM / 1000).toFixed(1)} km [${(b.nearestCell.radios || []).join('/')}]` : '';
      const bandKey = b.band === 'high' ? 'bandHigh' : b.band === 'dead' ? 'bandDead' : 'bandUncertain';
      const bandLabel = t(bandKey) !== bandKey ? t(bandKey) : b.band;
      return `<tr>
        <td>${(b.startM / 1000).toFixed(1)}–${(b.endM / 1000).toFixed(1)} km</td>
        <td>${escapeHtml(bandLabel)}</td>
        <td>${escapeHtml(reasons + cellInfo)}</td>
      </tr>`;
    })
    .join('\n');

  const keyPois = (briefing.pois || [])
    .filter((p) => ['water', 'camp', 'shelter', 'village', 'shop', 'health'].includes(p.category))
    .slice(0, 150);
  const poiRows = keyPois
    .map((p) => {
      const catKey = `cat${p.category.charAt(0).toUpperCase()}${p.category.slice(1)}`;
      const catText = t(catKey) !== catKey ? t(catKey) : p.category;
      const seasonal = p.seasonalRisk ? ` (${t('seasonalTag')})` : '';
      const coords = `${Number(p.lat).toFixed(5)}, ${Number(p.lon).toFixed(5)}`;
      return `<tr>
        <td>${(p.distM / 1000).toFixed(1)} km</td>
        <td>${escapeHtml(catText)}</td>
        <td>${escapeHtml((p.name || t('unnamed')) + seasonal)}</td>
        <td>${p.offsetM} m</td>
        <td>${escapeHtml(coords)}</td>
      </tr>`;
    })
    .join('\n');
  const elevSvg = buildInlineElevationSvg(briefing.points);

  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ULAK — ${escapeHtml(briefing.routeName)}</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;background:#121417;color:#e6e8eb;margin:0;padding:24px;line-height:1.5;font-variant-numeric:tabular-nums;}
  .wrap{max-width:900px;margin:0 auto;}
  h1,h2{margin:0 0 12px;font-weight:600;letter-spacing:-.01em;}
  h2{margin-top:28px;font-size:16px;border-bottom:1px solid #2b3138;padding-bottom:6px;}
  .meta{color:#9aa3ad;font-size:13px;margin-bottom:20px;}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:18px;}
  .card{border:1px solid #2b3138;background:#181b20;padding:12px;border-radius:4px;}
  .label{font-size:11px;color:#9aa3ad;text-transform:uppercase;}
  .val{font-size:18px;font-weight:600;margin-top:4px;}
  table{width:100%;border-collapse:collapse;font-size:13px;}
  th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #2b3138;}
  th{color:#9aa3ad;font-weight:500;}
  .warn{border-left:3px solid #d49b38;background:#1c1914;padding:10px 12px;font-size:13px;margin-top:16px;}
  footer{margin-top:32px;color:#7e8792;font-size:12px;border-top:1px solid #2b3138;padding-top:12px;}
</style>
</head>
<body>
<div class="wrap">
  <h1>ULAK · ${escapeHtml(briefing.routeName)}</h1>
  <div class="meta">${escapeHtml(briefing.createdAt.slice(0, 16).replace('T', ' '))} · ${escapeHtml(t('disclaimerShort'))}</div>
  <div class="grid">
    <div class="card"><div class="label">${escapeHtml(t('metricDist'))}</div><div class="val">${(s.totalDistM / 1000).toFixed(1)} km</div></div>
    <div class="card"><div class="label">${escapeHtml(t('metricAscent'))}</div><div class="val">+${s.ascentM} m</div></div>
    <div class="card"><div class="label">${escapeHtml(t('metricEffort'))}</div><div class="val">${s.totalHours} sa</div></div>
    <div class="card"><div class="label">${escapeHtml(t('metricDry'))}</div><div class="val">${(s.longestDry.distM / 1000).toFixed(1)} km</div></div>
    <div class="card"><div class="label">${escapeHtml(t('metricWaterCarry'))}</div><div class="val">${s.longestDry.suggestedL.toFixed(1)} L</div></div>
  </div>
  <div class="warn">${escapeHtml(t('sourceWarning'))}</div>
  ${elevSvg}
  <h2>${escapeHtml(t('tabStages'))}</h2>
  <table>
    <thead><tr><th>#</th><th>${escapeHtml(t('distance'))}</th><th>${escapeHtml(t('ascent'))}/${escapeHtml(t('descent'))}</th><th>${escapeHtml(t('duration'))}</th><th>${escapeHtml(t('carryL'))}</th><th>${escapeHtml(t('daylightLabel'))}</th><th>${escapeHtml(t('endPoint'))}</th></tr></thead>
    <tbody>${stageRows}</tbody>
  </table>
  <h2>${escapeHtml(t('tabSignal'))}</h2>
  <p class="meta">${escapeHtml(t('signalDisclaimer'))}</p>
  <table>
    <thead><tr><th>${escapeHtml(t('colRange'))}</th><th>${escapeHtml(t('colBand'))}</th><th>${escapeHtml(t('colReason'))}</th></tr></thead>
    <tbody>${signalRows}</tbody>
  </table>
  <h2>${escapeHtml(t('exportPoisTitle'))}</h2>
  <table>
    <thead><tr><th>${escapeHtml(t('colKm'))}</th><th>${escapeHtml(t('colType'))}</th><th>${escapeHtml(t('colName'))}</th><th>${escapeHtml(t('colOffset'))}</th><th>${escapeHtml(t('coordsLabel'))}</th></tr></thead>
    <tbody>${poiRows}</tbody>
  </table>
  <footer>${escapeHtml(t('footerAttrib'))}</footer>
</div>
</body>
</html>`;
}

export async function triggerDownload(filename, content, mimeType) {
  try {
    const cap = typeof window !== 'undefined' ? window.Capacitor : null;
    if (cap?.Plugins?.Filesystem && cap?.Plugins?.Share) {
      const writeRes = await cap.Plugins.Filesystem.writeFile({
        path: filename,
        data: content,
        directory: 'CACHE',
        encoding: 'utf8',
      });
      await cap.Plugins.Share.share({
        title: filename,
        url: writeRes.uri,
      });
      return;
    }
  } catch {
    // Fall through to standard browser download
  }

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
