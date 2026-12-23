// Lightweight zero-dependency interactive Web Mercator map (Canvas).
// Supports pan/zoom, OSM/OpenTopoMap tiles with offline schematic grid fallback,
// route line (optional signal band coloring), stage markers, and clickable POIs.

const TILE_SIZE = 256;

function lonToWorldX(lon, zoom) {
  return ((lon + 180) / 360) * TILE_SIZE * Math.pow(2, zoom);
}

function latToWorldY(lat, zoom) {
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat));
  const rad = (clamped * Math.PI) / 180;
  return (
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) *
    TILE_SIZE *
    Math.pow(2, zoom)
  );
}

function worldXToLon(x, zoom) {
  return (x / (TILE_SIZE * Math.pow(2, zoom))) * 360 - 180;
}

function worldYToLat(y, zoom) {
  const n = Math.PI - (2 * Math.PI * y) / (TILE_SIZE * Math.pow(2, zoom));
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

function tileUrl(layer, z, x, y) {
  if (layer === 'topo') {
    return `https://tile.opentopomap.org/${z}/${x}/${y}.png`;
  }
  return `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
}

const POI_COLORS = {
  water: '#4da3ff',
  camp: '#5aa878',
  shelter: '#68b896',
  village: '#e6eaee',
  shop: '#e2a34b',
  health: '#e06c65',
  viewpoint: '#8ab4f8',
  road: '#a0abb8',
};

const BAND_COLORS = {
  high: '#5aa878',
  uncertain: '#b89847',
  dead: '#c75b53',
};

const CAT_KEYS = {
  water: 'catWater',
  camp: 'catCamp',
  shelter: 'catShelter',
  village: 'catVillage',
  shop: 'catShop',
  health: 'catHealth',
  viewpoint: 'catViewpoint',
  road: 'catRoad',
  tower: 'catTower',
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function createInteractiveMap(container, briefing, options = {}) {
  const t = options.t || ((k) => k);
  const onSelectPoi = options.onSelectPoi || null;
  let layer = options.initialLayer || 'osm'; // 'osm' | 'topo' | 'offline'
  let showSignalColors = false;
  let activeCats = new Set(['water', 'camp', 'shelter', 'village', 'shop', 'health', 'viewpoint']);

  const canvas = document.createElement('canvas');
  canvas.className = 'ulak-map-canvas';
  container.innerHTML = '';
  container.appendChild(canvas);

  const infoBox = document.createElement('div');
  infoBox.className = 'map-info-box hidden';
  container.appendChild(infoBox);

  const ctx = canvas.getContext('2d');
  const tileCache = new Map();
  let width = 800;
  let height = 420;
  let zoom = 11;
  let centerLat = 36.5;
  let centerLon = 29.13;
  let selectedPoi = null;
  let screenPois = [];
  let isDragging = false;
  let dragMoved = false;
  let lastX = 0;
  let lastY = 0;
  let rafPending = false;

  function computeBounds(pts) {
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;
    for (const p of pts) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
    }
    return { minLat, maxLat, minLon, maxLon };
  }

  function resize() {
    const rect = container.getBoundingClientRect();
    width = Math.max(280, Math.floor(rect.width || 800));
    height = Math.max(300, Math.floor(rect.height || 420));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function fitBounds() {
    const pts = briefing.points || [];
    if (pts.length === 0) return;
    const b = computeBounds(pts);
    centerLat = (b.minLat + b.maxLat) / 2;
    centerLon = (b.minLon + b.maxLon) / 2;
    for (let z = 15; z >= 5; z--) {
      const dx = Math.abs(lonToWorldX(b.maxLon, z) - lonToWorldX(b.minLon, z));
      const dy = Math.abs(latToWorldY(b.minLat, z) - latToWorldY(b.maxLat, z));
      if (dx <= width * 0.8 && dy <= height * 0.78) {
        zoom = z;
        break;
      }
      zoom = z;
    }
    scheduleDraw();
  }

  function project(lat, lon) {
    const cx = lonToWorldX(centerLon, zoom);
    const cy = latToWorldY(centerLat, zoom);
    return {
      x: width / 2 + (lonToWorldX(lon, zoom) - cx),
      y: height / 2 + (latToWorldY(lat, zoom) - cy),
    };
  }

  function scheduleDraw() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      draw();
    });
  }

  function drawGrid(isDark) {
    ctx.fillStyle = isDark ? '#14181d' : '#eef1f4';
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.08)';
    ctx.lineWidth = 1;
    const step = 64;
    for (let x = (width / 2) % step; x < width; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = (height / 2) % step; y < height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  }

  function drawTiles(isDark) {
    if (layer === 'offline') return;
    const cx = lonToWorldX(centerLon, zoom);
    const cy = latToWorldY(centerLat, zoom);
    const topLeftX = cx - width / 2;
    const topLeftY = cy - height / 2;
    const maxTile = Math.pow(2, zoom);

    const startTX = Math.floor(topLeftX / TILE_SIZE);
    const endTX = Math.floor((topLeftX + width) / TILE_SIZE);
    const startTY = Math.floor(topLeftY / TILE_SIZE);
    const endTY = Math.floor((topLeftY + height) / TILE_SIZE);

    ctx.save();
    if (isDark && layer === 'osm') {
      ctx.filter = 'brightness(0.72) contrast(1.06) saturate(0.72)';
    } else if (isDark && layer === 'topo') {
      ctx.filter = 'brightness(0.76) contrast(1.05)';
    }

    for (let tx = startTX; tx <= endTX; tx++) {
      for (let ty = startTY; ty <= endTY; ty++) {
        if (ty < 0 || ty >= maxTile) continue;
        const wrapX = ((tx % maxTile) + maxTile) % maxTile;
        const key = `${layer}/${zoom}/${wrapX}/${ty}`;
        let entry = tileCache.get(key);
        if (!entry) {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          entry = { img, loaded: false, failed: false };
          img.onload = () => {
            entry.loaded = true;
            scheduleDraw();
          };
          img.onerror = () => {
            entry.failed = true;
          };
          img.src = tileUrl(layer, zoom, wrapX, ty);
          tileCache.set(key, entry);
        }
        if (entry.loaded) {
          const dx = tx * TILE_SIZE - topLeftX;
          const dy = ty * TILE_SIZE - topLeftY;
          ctx.drawImage(entry.img, dx, dy, TILE_SIZE, TILE_SIZE);
        }
      }
    }
    ctx.restore();
  }

  function findSignalColorForDist(distM) {
    const bands = briefing.signal?.bands || [];
    for (const b of bands) {
      if (distM >= b.startM && distM <= b.endM) return BAND_COLORS[b.band] || '#3d8bfd';
    }
    return '#3d8bfd';
  }

  function drawRoute() {
    const pts = briefing.points || [];
    if (pts.length < 2) return;

    // Subtle dark casing so line pops on OSM/Topo
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const p = project(pts[i].lat, pts[i].lon);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 5;
    ctx.stroke();

    if (!showSignalColors) {
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const p = project(pts[i].lat, pts[i].lon);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.strokeStyle = '#3d8bfd';
      ctx.lineWidth = 2.8;
      ctx.stroke();
    } else {
      ctx.lineWidth = 3.2;
      for (let i = 1; i < pts.length; i++) {
        const a = project(pts[i - 1].lat, pts[i - 1].lon);
        const b = project(pts[i].lat, pts[i].lon);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = findSignalColorForDist((pts[i - 1].distM + pts[i].distM) / 2);
        ctx.stroke();
      }
    }

    // Start & End markers
    const startP = project(pts[0].lat, pts[0].lon);
    const endP = project(pts[pts.length - 1].lat, pts[pts.length - 1].lon);
    drawBadgeCircle(startP.x, startP.y, '#5aa878', 'S');
    drawBadgeCircle(endP.x, endP.y, '#d96459', 'F');

    // Stage boundary markers
    const stages = briefing.stages || [];
    for (let i = 0; i < stages.length - 1; i++) {
      const st = stages[i];
      const pt = pts.find((p) => p.distM >= st.endM);
      if (!pt) continue;
      const sp = project(pt.lat, pt.lon);
      drawBadgeCircle(sp.x, sp.y, '#d49b38', `E${st.number}`);
    }
  }

  function drawBadgeCircle(x, y, fill, label) {
    ctx.beginPath();
    ctx.arc(x, y, 10, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#111417';
    ctx.stroke();
    ctx.fillStyle = '#111417';
    ctx.font = 'bold 9px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y + 0.5);
  }

  function drawPoiGlyph(category, x, y, color, s) {
    ctx.save();
    ctx.translate(x, y);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.45;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (category === 'water') {
      // Minimal droplet
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.65);
      ctx.bezierCurveTo(s * 0.55, -s * 0.05, s * 0.55, s * 0.55, 0, s * 0.62);
      ctx.bezierCurveTo(-s * 0.55, s * 0.55, -s * 0.55, -s * 0.05, 0, -s * 0.65);
      ctx.closePath();
      ctx.fill();
    } else if (category === 'camp') {
      // Minimal tent
      ctx.beginPath();
      ctx.moveTo(-s * 0.62, s * 0.48);
      ctx.lineTo(0, -s * 0.58);
      ctx.lineTo(s * 0.62, s * 0.48);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, s * 0.02);
      ctx.lineTo(0, s * 0.48);
      ctx.stroke();
    } else if (category === 'shelter') {
      // Minimal hut / roof
      ctx.beginPath();
      ctx.moveTo(-s * 0.6, -s * 0.05);
      ctx.lineTo(0, -s * 0.55);
      ctx.lineTo(s * 0.6, -s * 0.05);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-s * 0.42, -s * 0.02);
      ctx.lineTo(-s * 0.42, s * 0.52);
      ctx.lineTo(s * 0.42, s * 0.52);
      ctx.lineTo(s * 0.42, -s * 0.02);
      ctx.stroke();
    } else if (category === 'village') {
      // Minimal settlement houses / square
      ctx.beginPath();
      ctx.rect(-s * 0.48, -s * 0.05, s * 0.48, s * 0.52);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-s * 0.58, -s * 0.05);
      ctx.lineTo(-s * 0.24, -s * 0.45);
      ctx.lineTo(s * 0.1, -s * 0.05);
      ctx.stroke();
      ctx.beginPath();
      ctx.rect(s * 0.12, -s * 0.32, s * 0.38, s * 0.79);
      ctx.stroke();
    } else if (category === 'shop') {
      // Minimal shopping bag / resupply box
      ctx.beginPath();
      ctx.rect(-s * 0.48, -s * 0.16, s * 0.96, s * 0.68);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -s * 0.16, s * 0.28, Math.PI, 0, false);
      ctx.stroke();
    } else if (category === 'health') {
      // Minimal medical cross
      const t = s * 0.22;
      const len = s * 0.56;
      ctx.beginPath();
      ctx.moveTo(-len, 0);
      ctx.lineTo(len, 0);
      ctx.moveTo(0, -len);
      ctx.lineTo(0, len);
      ctx.lineWidth = Math.max(2, t * 1.4);
      ctx.stroke();
      ctx.lineWidth = 1.45;
    } else if (category === 'viewpoint') {
      // Minimal eye / viewpoint
      ctx.beginPath();
      ctx.moveTo(-s * 0.62, 0);
      ctx.quadraticCurveTo(0, -s * 0.58, s * 0.62, 0);
      ctx.quadraticCurveTo(0, s * 0.58, -s * 0.62, 0);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.17, 0, Math.PI * 2);
      ctx.fill();
    } else if (category === 'road') {
      // Minimal dashed bailout road / track
      ctx.beginPath();
      ctx.moveTo(-s * 0.52, s * 0.48);
      ctx.lineTo(-s * 0.18, -s * 0.48);
      ctx.moveTo(s * 0.52, s * 0.48);
      ctx.lineTo(s * 0.18, -s * 0.48);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, s * 0.32);
      ctx.lineTo(0, s * 0.06);
      ctx.moveTo(0, -s * 0.12);
      ctx.lineTo(0, -s * 0.34);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.38, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawPois() {
    screenPois = [];
    const pois = briefing.pois || [];
    const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
    const badgeBg = isDark ? 'rgba(17,20,23,0.92)' : 'rgba(255,255,255,0.94)';

    for (const poi of pois) {
      if (!activeCats.has(poi.category)) continue;
      const p = project(poi.lat, poi.lon);
      if (p.x < -16 || p.x > width + 16 || p.y < -16 || p.y > height + 16) continue;
      const isSelected = selectedPoi && selectedPoi.id === poi.id;
      const color =
        poi.category === 'village'
          ? isDark
            ? '#e6eaee'
            : '#2c3643'
          : POI_COLORS[poi.category] || (isDark ? '#e6eaee' : '#1b2026');
      const r = isSelected ? 12.5 : zoom >= 12 ? 10 : 8.5;

      // Subtle flat badge circle so the minimal icon stays readable over OSM/Topo tiles
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = badgeBg;
      ctx.fill();
      ctx.lineWidth = isSelected ? 2.2 : 1.3;
      ctx.strokeStyle = isSelected ? (isDark ? '#ffffff' : '#111417') : color;
      ctx.stroke();

      drawPoiGlyph(poi.category, p.x, p.y, color, r * 0.72);
      screenPois.push({ poi, x: p.x, y: p.y, r: Math.max(11, r + 3) });
    }
  }

  function drawScaleAndAttrib(isDark) {
    ctx.fillStyle = isDark ? 'rgba(17,20,23,0.72)' : 'rgba(255,255,255,0.82)';
    ctx.fillRect(width - 210, height - 20, 204, 16);
    ctx.fillStyle = isDark ? '#c6cfd8' : '#333';
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const attrib = layer === 'topo' ? '© OpenTopoMap · © OSM' : layer === 'osm' ? '© OpenStreetMap contributors' : 'Offline schematic grid';
    ctx.fillText(attrib, width - 12, height - 12);
  }

  function draw() {
    const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
    drawGrid(isDark);
    drawTiles(isDark);
    drawRoute();
    drawPois();
    drawScaleAndAttrib(isDark);
  }

  function updateInfoBox(poi) {
    if (!poi) {
      infoBox.classList.add('hidden');
      infoBox.innerHTML = '';
      return;
    }
    const risk = poi.seasonalRisk
      ? `<span class="badge badge-warn">${escapeHtml(t('seasonalTag'))}</span>`
      : '';
    const catName = CAT_KEYS[poi.category] ? t(CAT_KEYS[poi.category]) : poi.category;
    infoBox.innerHTML = `
      <div class="map-info-head">
        <strong>${escapeHtml(poi.name || t('unnamed'))}</strong>
        <button type="button" class="btn-ghost btn-sm" data-close-info>×</button>
      </div>
      <div class="small muted">
        ${escapeHtml(catName)} · KM ${(poi.distM / 1000).toFixed(1)} · ${escapeHtml(t('colOffset'))}: ${poi.offsetM} m ${risk}
      </div>
      <div class="small muted" style="font-family:ui-monospace,monospace;">${poi.lat.toFixed(5)}, ${poi.lon.toFixed(5)}</div>
    `;
    infoBox.classList.remove('hidden');
    infoBox.querySelector('[data-close-info]')?.addEventListener('click', () => {
      selectedPoi = null;
      updateInfoBox(null);
      scheduleDraw();
    });
  }

  function panBy(dx, dy) {
    const cx = lonToWorldX(centerLon, zoom) - dx;
    const cy = latToWorldY(centerLat, zoom) - dy;
    centerLon = worldXToLon(cx, zoom);
    centerLat = Math.max(-85, Math.min(85, worldYToLat(cy, zoom)));
    scheduleDraw();
  }

  function zoomBy(delta) {
    const next = Math.max(5, Math.min(16, zoom + delta));
    if (next !== zoom) {
      zoom = next;
      scheduleDraw();
    }
  }

  function pickPoi(px, py) {
    let best = null;
    let bestD = Infinity;
    for (const item of screenPois) {
      const d = Math.hypot(item.x - px, item.y - py);
      if (d <= item.r && d < bestD) {
        best = item.poi;
        bestD = d;
      }
    }
    selectedPoi = best;
    updateInfoBox(best);
    if (best && onSelectPoi) onSelectPoi(best);
    scheduleDraw();
  }

  const activePointers = new Map();
  let pinchStartDist = 0;

  function getPinchDistance() {
    const pts = [...activePointers.values()];
    if (pts.length < 2) return 0;
    return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
  }

  canvas.addEventListener('pointerdown', (e) => {
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    canvas.setPointerCapture(e.pointerId);
    if (activePointers.size === 1) {
      isDragging = true;
      dragMoved = false;
      lastX = e.clientX;
      lastY = e.clientY;
    } else if (activePointers.size === 2) {
      isDragging = false;
      dragMoved = true;
      pinchStartDist = getPinchDistance();
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 2) {
      const dist = getPinchDistance();
      if (pinchStartDist > 0) {
        if (dist - pinchStartDist >= 42) {
          zoomBy(1);
          pinchStartDist = dist;
        } else if (pinchStartDist - dist >= 42) {
          zoomBy(-1);
          pinchStartDist = dist;
        }
      }
      return;
    }

    if (!isDragging || activePointers.size !== 1) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) dragMoved = true;
    lastX = e.clientX;
    lastY = e.clientY;
    panBy(dx, dy);
  });

  function handlePointerEnd(e, isCancel) {
    activePointers.delete(e.pointerId);
    if (activePointers.size === 1) {
      const [remain] = activePointers.values();
      lastX = remain.x;
      lastY = remain.y;
      isDragging = true;
      pinchStartDist = 0;
      return;
    }
    if (activePointers.size === 0) {
      isDragging = false;
      pinchStartDist = 0;
      if (!isCancel && !dragMoved) {
        const rect = canvas.getBoundingClientRect();
        pickPoi(e.clientX - rect.left, e.clientY - rect.top);
      }
    }
  }

  canvas.addEventListener('pointerup', (e) => handlePointerEnd(e, false));
  canvas.addEventListener('pointercancel', (e) => handlePointerEnd(e, true));

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1 : -1);
    },
    { passive: false }
  );

  const onResize = () => {
    resize();
    scheduleDraw();
  };
  let resizeObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(onResize);
    resizeObserver.observe(container);
  } else {
    window.addEventListener('resize', onResize);
  }

  resize();
  fitBounds();

  return {
    setLayer(next) {
      layer = next;
      scheduleDraw();
    },
    setSignalOverlay(flag) {
      showSignalColors = Boolean(flag);
      scheduleDraw();
    },
    toggleCategory(cat, enabled) {
      if (enabled) activeCats.add(cat);
      else activeCats.delete(cat);
      scheduleDraw();
    },
    zoomIn: () => zoomBy(1),
    zoomOut: () => zoomBy(-1),
    fit: () => fitBounds(),
    refresh: () => {
      resize();
      scheduleDraw();
    },
    destroy: () => {
      if (resizeObserver) resizeObserver.disconnect();
      else window.removeEventListener('resize', onResize);
    },
  };
}
