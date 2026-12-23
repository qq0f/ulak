import { createI18n } from './i18n.js';
import { parseRouteFile, prepareRoute, buildChunks } from './gpx.js';
import { enrichElevation } from './elevation.js';
import { fetchOverpassPois, retryMissingOverpassChunks } from './overpass.js';
import { isRouteInTurkey, loadTrPoiPack, queryTrPoiPack } from './tr-pack.js';
import { loadGlobalCellTowers } from './cell-pack.js';
import { buildBriefing, computeSignalBands } from './analysis.js';
import { saveBriefing, listBriefings, deleteBriefing } from './storage.js';
import { buildEnrichedGpx, buildOfflineHtml, triggerDownload } from './export.js';
import { createInteractiveMap } from './map.js';

let mapController = null;

const state = {
  lang: localStorage.getItem('ulak_lang') || 'tr',
  theme: localStorage.getItem('ulak_theme') || 'dark',
  rawGpxText: null,
  rawFileName: null,
  briefing: null,
  notices: [],
  activeTab: 'summary',
  selectedStage: null,
  poiFilter: 'all',
  signalOperator: 'all',
  showOperatorFilter: false,
  cellTowers: null,
  abortController: null,
};

let i18n = createI18n(state.lang);

const els = {
  langToggle: document.getElementById('langToggle'),
  themeToggle: document.getElementById('themeToggle'),
  inputView: document.getElementById('inputView'),
  briefingView: document.getElementById('briefingView'),
  dropzone: document.getElementById('dropzone'),
  gpxFileInput: document.getElementById('gpxFileInput'),
  sampleBtn: document.getElementById('sampleBtn'),
  selectedFileInfo: document.getElementById('selectedFileInfo'),
  optionsSummaryText: document.getElementById('optionsSummaryText'),
  targetHoursInput: document.getElementById('targetHoursInput'),
  tempProfileInput: document.getElementById('tempProfileInput'),
  startDateInput: document.getElementById('startDateInput'),
  onlineFetchInput: document.getElementById('onlineFetchInput'),
  runBtn: document.getElementById('runBtn'),
  cancelBtn: document.getElementById('cancelBtn'),
  progressArea: document.getElementById('progressArea'),
  progressText: document.getElementById('progressText'),
  progressFill: document.getElementById('progressFill'),
  errorBox: document.getElementById('errorBox'),
  savedList: document.getElementById('savedList'),
  routeTitle: document.getElementById('routeTitle'),
  routeMeta: document.getElementById('routeMeta'),
  statusBanners: document.getElementById('statusBanners'),
  tabContent: document.getElementById('tabContent'),
  newRouteBtn: document.getElementById('newRouteBtn'),
  exportGpxBtn: document.getElementById('exportGpxBtn'),
  exportHtmlBtn: document.getElementById('exportHtmlBtn'),
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.theme);
  els.themeToggle.textContent = state.theme === 'dark' ? i18n.t('themeLight') : i18n.t('themeDark');
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', state.theme === 'dark' ? '#14181e' : '#ffffff');
  }
  try {
    window.UlakSystemUI?.setLightBars?.(state.theme === 'light');
  } catch {}
}

function applyI18n() {
  i18n = createI18n(state.lang);
  document.documentElement.lang = state.lang;
  els.langToggle.textContent = state.lang === 'tr' ? 'EN' : 'TR';
  for (const node of document.querySelectorAll('[data-i18n]')) {
    const key = node.getAttribute('data-i18n');
    node.textContent = i18n.t(key);
  }
  applyTheme();
  updateOptionsSummary();
  if (state.briefing) renderBriefing();
  renderSavedList();
}

function formatSignalReasons(reasons) {
  if (!Array.isArray(reasons) || reasons.length === 0) return '';
  return reasons
    .map((r) => {
      const key = `reason_${r}`;
      const translated = i18n.t(key);
      return translated !== key ? translated : r;
    })
    .join(' · ');
}

function updateOptionsSummary() {
  if (!els.optionsSummaryText) return;
  const hrs = els.targetHoursInput?.value || '6';
  const tVal = els.tempProfileInput?.value || 'mild';
  const tempKeyMap = {
    cool: 'tempCoolShort',
    mild: 'tempMildShort',
    hot: 'tempHotShort',
  };
  const tempLabel = i18n.t(tempKeyMap[tVal] || 'tempMildShort');
  const modeLabel = els.onlineFetchInput?.checked ? i18n.t('modeOnline') : i18n.t('modeOffline');
  els.optionsSummaryText.textContent = `${hrs} ${i18n.t('hrUnit')} · ${tempLabel} · ${modeLabel}`;
}

function setProgress(pct, text) {
  els.progressArea.classList.remove('hidden');
  els.progressFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  els.progressText.textContent = text;
}

function showError(msg) {
  els.errorBox.textContent = msg;
  els.errorBox.classList.remove('hidden');
}

function clearError() {
  els.errorBox.textContent = '';
  els.errorBox.classList.add('hidden');
}

function setSelectedGpx(text, fileName) {
  state.rawGpxText = text;
  state.rawFileName = fileName;
  const kb = (text.length / 1024).toFixed(1);
  els.selectedFileInfo.textContent = `${fileName} (${kb} KB)`;
  els.selectedFileInfo.classList.remove('hidden');
  els.runBtn.disabled = false;
  clearError();
}

async function renderSavedList() {
  const items = await listBriefings();
  if (items.length === 0) {
    els.savedList.innerHTML = `<div class="muted small">${esc(i18n.t('noSaved'))}</div>`;
    return;
  }
  els.savedList.innerHTML = items
    .map(
      (item) => `
      <div class="saved-item">
        <div>
          <strong>${esc(item.routeName)}</strong>
          <div class="muted small">${(item.summary.totalDistM / 1000).toFixed(1)} km · +${item.summary.ascentM} m · ${item.summary.stageCount} ${esc(i18n.t('stageLabel').toLowerCase())} · ${esc(item.createdAt.slice(0, 10))}</div>
        </div>
        <div class="btn-row">
          <button class="btn btn-sm" data-open-id="${esc(item.id)}" type="button">${esc(i18n.t('open'))}</button>
          <button class="btn-ghost btn-sm" data-del-id="${esc(item.id)}" type="button">${esc(i18n.t('delete'))}</button>
        </div>
      </div>`
    )
    .join('');

  for (const btn of els.savedList.querySelectorAll('[data-open-id]')) {
    btn.addEventListener('click', () => {
      const found = items.find((x) => x.id === btn.dataset.openId);
      if (found) {
        const inTr = isRouteInTurkey(found.points || []);
        state.briefing = found;
        state.notices = [];
        state.activeTab = 'summary';
        state.selectedStage = null;
        state.cellTowers = null;
        state.showOperatorFilter = inTr;
        state.signalOperator = found.signal?.operator || 'all';
        showBriefingView();
        loadGlobalCellTowers(found.points || [], {
          allowOnline: els.onlineFetchInput?.checked ?? true,
          preferLocalTr: inTr,
        })
          .then((loaded) => {
            if (state.briefing?.id !== found.id) return;
            state.cellTowers = loaded;
            if (state.activeTab === 'signal') {
              els.tabContent.innerHTML = renderSignalTab(state.briefing);
              wireSignalTab(state.briefing);
            }
          })
          .catch(() => {});
      }
    });
  }
  for (const btn of els.savedList.querySelectorAll('[data-del-id]')) {
    btn.addEventListener('click', async () => {
      await deleteBriefing(btn.dataset.delId);
      renderSavedList();
    });
  }
}

function showInputView() {
  mapController?.destroy?.();
  mapController = null;
  els.inputView.classList.remove('hidden');
  els.briefingView.classList.add('hidden');
  renderSavedList();
}

function showBriefingView() {
  els.inputView.classList.add('hidden');
  els.briefingView.classList.remove('hidden');
  renderBriefing();
}

function buildElevationSvgFromPoints(pts, stages = [], label = '') {
  if (!pts || pts.length < 2) return '';
  const compact = typeof window !== 'undefined' && window.innerWidth <= 640;
  const baseW = compact ? 440 : 840;
  const h = compact ? 232 : 240;
  const padR = compact ? 16 : 18;
  const padT = 36;
  const padB = 34;
  const axisFont = compact ? 13 : 12;
  const stageFont = compact ? 12 : 11;
  const strokeW = compact ? 2.2 : 2.0;

  const minStageStep = compact ? 52 : 48;
  const scrollable = stages.length > 6;
  const padL = scrollable ? 14 : compact ? 56 : 58;
  const w = scrollable ? Math.max(baseW, padL + padR + stages.length * minStageStep) : baseW;
  const svgStyle = scrollable ? ` style="min-width:${Math.round(w * (compact ? 0.86 : 1))}px"` : '';

  const startD = pts[0].distM;
  const endD = pts[pts.length - 1].distM;
  const spanD = Math.max(1, endD - startD);
  const eles = pts.map((p) => p.ele ?? 0);
  const minE = Math.min(...eles);
  const maxE = Math.max(...eles);
  const rangeE = Math.max(40, maxE - minE);

  const x = (d) => padL + ((d - startD) / spanD) * (w - padL - padR);
  const y = (e) => padT + (1 - (e - minE) / rangeE) * (h - padT - padB);

  const linePts = pts.map((p) => `${x(p.distM).toFixed(1)},${y(p.ele ?? 0).toFixed(1)}`).join(' ');
  const areaPts = `${padL},${h - padB} ${linePts} ${w - padR},${h - padB}`;

  let lastLabelX = -Infinity;
  let row = 0;
  const stageLines = stages
    .slice(0, -1)
    .map((st) => {
      const sx = x(st.endM);
      const sxStr = sx.toFixed(1);
      const tag = `E${st.number}`;
      const pillW = Math.max(26, tag.length * (compact ? 8.5 : 8) + 10);
      let pillY = 4;
      if (sx - lastLabelX < 34) {
        row = row === 0 ? 1 : 0;
        pillY = row === 1 ? 19 : 4;
      } else {
        row = 0;
      }
      lastLabelX = sx;
      const pillX = Math.max(padL, Math.min(w - padR - pillW, sx - pillW / 2));
      return `<line x1="${sxStr}" y1="${padT}" x2="${sxStr}" y2="${h - padB}" stroke="var(--warn)" stroke-dasharray="4 3" stroke-width="1.2" stroke-opacity="0.8"/>
        <rect x="${pillX.toFixed(1)}" y="${pillY}" width="${pillW.toFixed(1)}" height="17" rx="4" fill="var(--warn-bg)" stroke="var(--warn)" stroke-width="0.9"/>
        <text x="${(pillX + pillW / 2).toFixed(1)}" y="${(pillY + 12.5).toFixed(1)}" fill="var(--warn)" font-size="${stageFont}" font-weight="600" text-anchor="middle">${tag}</text>`;
    })
    .join('');

  const midE = Math.round(minE + rangeE / 2);
  const tickCount = scrollable ? Math.max(4, Math.round(w / 140)) : 3;
  const xTicks = [];
  for (let i = 0; i < tickCount; i++) {
    const frac = tickCount === 1 ? 0 : i / (tickCount - 1);
    const dVal = startD + frac * (endD - startD);
    const tx = x(dVal);
    const anchor = i === 0 ? 'start' : i === tickCount - 1 ? 'end' : 'middle';
    xTicks.push(
      `<text x="${tx.toFixed(1)}" y="${h - 10}" fill="var(--text-muted)" font-size="${axisFont}" font-weight="500" text-anchor="${anchor}">${(dVal / 1000).toFixed(1)} km</text>`
    );
  }

  const inlineYLabels = scrollable
    ? ''
    : `<text x="${padL - 8}" y="${padT + 4}" fill="var(--text-muted)" font-size="${axisFont}" font-weight="500" text-anchor="end">${Math.round(maxE)}m</text>
      <text x="${padL - 8}" y="${(y(midE) + 4).toFixed(1)}" fill="var(--text-muted)" font-size="${axisFont}" font-weight="500" text-anchor="end">${midE}m</text>
      <text x="${padL - 8}" y="${h - padB + 4}" fill="var(--text-muted)" font-size="${axisFont}" font-weight="500" text-anchor="end">${Math.round(minE)}m</text>`;

  const metaParts = [
    `<span>Min <strong>${Math.round(minE)} m</strong></span>`,
    `<span>Max <strong>${Math.round(maxE)} m</strong></span>`,
  ];
  if (stages.length > 1) {
    metaParts.push(`<span><strong>${stages.length}</strong> ${esc(i18n.t('stageLabel').toLowerCase())}</span>`);
  }
  if (scrollable) {
    metaParts.push(`<span class="elev-scroll-hint">↔</span>`);
  }

  const svgMarkup = `<svg viewBox="0 0 ${w} ${h}"${svgStyle} role="img" aria-label="${esc(label || i18n.t('elevProfileTitle'))}">
      <line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="var(--border)" stroke-width="1"/>
      <line x1="${padL}" y1="${y(midE).toFixed(1)}" x2="${w - padR}" y2="${y(midE).toFixed(1)}" stroke="var(--border)" stroke-dasharray="2 3" stroke-width="1"/>
      <line x1="${padL}" y1="${h - padB}" x2="${w - padR}" y2="${h - padB}" stroke="var(--border)" stroke-width="1"/>
      <polygon points="${areaPts}" fill="var(--accent)" fill-opacity="0.16"/>
      <polyline points="${linePts}" fill="none" stroke="var(--accent)" stroke-width="${strokeW}" stroke-linejoin="round"/>
      ${stageLines}
      ${inlineYLabels}
      ${xTicks.join('')}
    </svg>`;

  if (scrollable) {
    const topPct = (padT / h) * 100;
    const botPct = (padB / h) * 100;
    return `
  <div class="elev-meta">${metaParts.join('')}</div>
  <div class="elev-scroll-layout">
    <div class="elev-y-axis" style="padding-top:${((padT - 8) / h * 100).toFixed(1)}%;padding-bottom:${((padB - 8) / h * 100).toFixed(1)}%;" aria-hidden="true">
      <span style="top:${topPct.toFixed(1)}%">${Math.round(maxE)}m</span>
      <span style="top:${((padT + (h - padT - padB) / 2) / h * 100).toFixed(1)}%">${midE}m</span>
      <span style="top:${(100 - botPct).toFixed(1)}%">${Math.round(minE)}m</span>
    </div>
    <div class="chart-box">${svgMarkup}</div>
  </div>`;
  }

  return `
  <div class="elev-meta">${metaParts.join('')}</div>
  <div class="chart-box">${svgMarkup}</div>`;
}

function buildElevationSvg(briefing) {
  return buildElevationSvgFromPoints(briefing.points, briefing.stages, i18n.t('elevProfileTitle'));
}

function anchorLabel(type) {
  if (type === 'village') return i18n.t('anchorVillage');
  if (type === 'shop') return i18n.t('anchorShop');
  if (type === 'camp' || type === 'shelter') return i18n.t('anchorCamp');
  if (type === 'water') return i18n.t('anchorWater');
  return i18n.t('anchorFlat');
}

function catLabel(cat) {
  const map = {
    water: 'catWater',
    shelter: 'catShelter',
    camp: 'catCamp',
    village: 'catVillage',
    shop: 'catShop',
    health: 'catHealth',
    viewpoint: 'catViewpoint',
    road: 'catRoad',
    tower: 'catTower',
  };
  return i18n.t(map[cat] || 'catAll');
}

function bandLabel(band) {
  if (band === 'high') return i18n.t('bandHigh');
  if (band === 'dead') return i18n.t('bandDead');
  return i18n.t('bandUncertain');
}

function renderSummaryTab(b) {
  const s = b.summary;
  const q = b.quality;
  return `
    <div class="metrics-grid">
      <div class="metric-card"><div class="metric-label">${esc(i18n.t('metricDist'))}</div><div class="metric-val">${(s.totalDistM / 1000).toFixed(1)} ${esc(i18n.t('kmUnit'))}</div></div>
      <div class="metric-card"><div class="metric-label">${esc(i18n.t('metricAscent'))}</div><div class="metric-val">+${s.ascentM} ${esc(i18n.t('mUnit'))}</div></div>
      <div class="metric-card"><div class="metric-label">${esc(i18n.t('metricDescent'))}</div><div class="metric-val">-${s.descentM} ${esc(i18n.t('mUnit'))}</div></div>
      <div class="metric-card"><div class="metric-label">${esc(i18n.t('metricEffort'))}</div><div class="metric-val">${s.totalHours} ${esc(i18n.t('hrUnit'))}</div></div>
      <div class="metric-card"><div class="metric-label">${esc(i18n.t('metricDry'))}</div><div class="metric-val ${s.longestDry.distM > 12000 ? 'warn' : ''}">${(s.longestDry.distM / 1000).toFixed(1)} ${esc(i18n.t('kmUnit'))}</div></div>
      <div class="metric-card"><div class="metric-label">${esc(i18n.t('metricWaterCarry'))}</div><div class="metric-val water">${s.longestDry.suggestedL.toFixed(1)} ${esc(i18n.t('lUnit'))}</div></div>
      <div class="metric-card"><div class="metric-label">${esc(i18n.t('metricStages'))}</div><div class="metric-val">${s.stageCount}</div></div>
      <div class="metric-card"><div class="metric-label">${esc(i18n.t('metricBailouts'))}</div><div class="metric-val">${s.bailoutCount}</div></div>
    </div>

    <div class="panel">
      <h2 class="section-title">${esc(i18n.t('elevProfileTitle'))}</h2>
      ${buildElevationSvg(b)}
    </div>

    <div class="alert alert-warn">${esc(i18n.t('sourceWarning'))}</div>

    <div class="panel">
      <h2 class="section-title">${esc(i18n.t('gpxQualityTitle'))}</h2>
      <div class="stage-stats">
        <div><div class="stat-k">${esc(i18n.t('rawPoints'))}</div><div class="stat-v">${q.rawPoints}</div></div>
        <div><div class="stat-k">${esc(i18n.t('cleanPoints'))}</div><div class="stat-v">${q.cleanPoints}</div></div>
        <div><div class="stat-k">${esc(i18n.t('pointsSimplified'))}</div><div class="stat-v">${q.simplifiedPoints}</div></div>
        <div><div class="stat-k">${esc(i18n.t('gapsDetected'))}</div><div class="stat-v">${q.gaps}</div></div>
        <div><div class="stat-k">${esc(i18n.t('chunksCount'))}</div><div class="stat-v">${q.chunksCount}</div></div>
      </div>
    </div>
  `;
}

function buildStageSlice(b, st) {
  const pts = b.points.filter((p) => p.distM >= st.startM && p.distM <= st.endM);
  const stagePts = pts.length >= 2 ? pts : b.points;
  const stagePois = b.pois.filter((p) => p.category !== 'tower' && p.distM >= st.startM && p.distM <= st.endM);
  const stageBands = (b.signal?.bands || [])
    .filter((seg) => seg.endM > st.startM && seg.startM < st.endM)
    .map((seg) => ({
      ...seg,
      startM: Math.max(st.startM, seg.startM),
      endM: Math.min(st.endM, seg.endM),
    }));
  return { stagePts, stagePois, stageBands };
}

function renderStageDetail(b, st) {
  const { stagePts, stagePois, stageBands } = buildStageSlice(b, st);
  const spanM = Math.max(1, st.endM - st.startM);
  const signalStrip = stageBands
    .map((seg) => {
      const pct = Math.max(1, ((seg.endM - seg.startM) / spanM) * 100);
      return `<div class="signal-seg ${seg.band}" style="width:${pct.toFixed(2)}%" title="${(seg.startM / 1000).toFixed(1)}-${(seg.endM / 1000).toFixed(1)} km: ${bandLabel(seg.band)}"></div>`;
    })
    .join('');

  const poiRows = stagePois
    .map(
      (p) => `
      <tr>
        <td>${(p.distM / 1000).toFixed(1)}</td>
        <td>${esc(catLabel(p.category))}</td>
        <td>${esc(p.name || i18n.t('unnamed'))}${p.seasonalRisk ? ` <span class="badge badge-warn">${esc(i18n.t('seasonalTag'))}</span>` : ''}</td>
        <td>${p.offsetM} m</td>
      </tr>`
    )
    .join('');

  const steepList =
    st.steepSegments.length > 0
      ? `<div class="alert alert-warn"><strong>${esc(i18n.t('steepRanges'))}:</strong> ${st.steepSegments
          .map((s) => `${(s.startM / 1000).toFixed(1)}–${(s.endM / 1000).toFixed(1)} km (~%${s.maxGrade})`)
          .join(' · ')}</div>`
      : '';

  const hasPrev = st.number > 1;
  const hasNext = st.number < b.stages.length;

  return `
    <div class="stage-detail-nav">
      <button id="backToStagesBtn" class="btn btn-sm" type="button">${esc(i18n.t('allStages'))}</button>
      <div class="btn-row">
        <button id="prevStageBtn" class="btn btn-sm" type="button" ${hasPrev ? '' : 'disabled'}>${esc(i18n.t('prevStage'))}</button>
        <button id="nextStageBtn" class="btn btn-sm" type="button" ${hasNext ? '' : 'disabled'}>${esc(i18n.t('nextStage'))}</button>
      </div>
    </div>

    <div class="stage-card">
      <div class="stage-head">
        <div class="stage-title">${esc(i18n.t('stageLabel'))} ${st.number} · ${(st.startM / 1000).toFixed(1)}–${(st.endM / 1000).toFixed(1)} km</div>
        <div class="small muted">${esc(st.date)}</div>
      </div>
      <div class="metrics-grid" style="margin-bottom:10px;">
        <div class="metric-card"><div class="metric-label">${esc(i18n.t('distance'))}</div><div class="metric-val">${(st.distM / 1000).toFixed(1)} km</div></div>
        <div class="metric-card"><div class="metric-label">${esc(i18n.t('ascent'))} / ${esc(i18n.t('descent'))}</div><div class="metric-val">+${st.ascentM} / -${st.descentM} m</div></div>
        <div class="metric-card"><div class="metric-label">${esc(i18n.t('duration'))}</div><div class="metric-val">${st.hours} ${esc(i18n.t('hrUnit'))}</div></div>
        <div class="metric-card"><div class="metric-label">${esc(i18n.t('carryL'))}</div><div class="metric-val water">${st.waterCarry.suggestedL.toFixed(1)} L</div></div>
      </div>
      <div class="stage-stats">
        <div class="stat-wide"><div class="stat-k">${esc(i18n.t('daylightLabel'))}</div><div class="stat-v">${st.sun.sunrise}–${st.sun.sunset}${st.sun.tzLabel ? ` (${esc(st.sun.tzLabel)})` : ''} (${esc(i18n.t('civilDusk'))}: ${st.sun.civilDusk})</div></div>
        <div class="stat-wide"><div class="stat-k">${esc(i18n.t('endPoint'))}</div><div class="stat-v">${esc(st.anchor.name ? `${st.anchor.name} · ` : '')}${esc(anchorLabel(st.anchor.type))}</div></div>
        <div><div class="stat-k">${esc(i18n.t('nearestRoad'))}</div><div class="stat-v">${st.bailout ? `${esc(st.bailout.name || '')} (${st.bailout.offsetM} m)`.trim() : '—'}</div></div>
        <div><div class="stat-k">${esc(i18n.t('waterFormulaTitle'))}</div><div class="stat-v small">${st.waterCarry.baseL} L + ${st.waterCarry.climbBonusL} L (+%20)</div></div>
      </div>
      <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:6px;">
        ${!st.anchor.hasFacility ? `<span class="badge badge-warn">${esc(i18n.t('noFacilityWarn'))}</span>` : ''}
        ${st.headlampRisk ? `<span class="badge badge-warn">${esc(i18n.t('headlampWarn'))}</span>` : ''}
        ${st.waterCount > 0 ? `<span class="badge badge-water">${esc(i18n.t('catWater'))}: ${st.waterCount}</span>` : ''}
      </div>
    </div>

    ${steepList}

    <div class="panel">
      <h2 class="section-title">${esc(i18n.t('stageElev'))}</h2>
      ${buildElevationSvgFromPoints(stagePts, [], i18n.t('stageElev'))}
    </div>

    ${renderMapPanelMarkup('stage', { mapClass: 'map-stage-wrap stage-map-wrap', title: i18n.t('tabMap') })}

    <div class="panel">
      <h2 class="section-title">${esc(i18n.t('stageSignal'))}</h2>
      <div class="signal-strip">${signalStrip || ''}</div>
      <div class="small muted">${esc(i18n.t('signalDisclaimer'))}</div>
    </div>

    <div class="panel table-wrap">
      <h2 class="section-title">${esc(i18n.t('stagePois'))} (${stagePois.length})</h2>
      <table>
        <thead><tr><th>${esc(i18n.t('colKm'))}</th><th>${esc(i18n.t('colType'))}</th><th>${esc(i18n.t('colName'))}</th><th>${esc(i18n.t('colOffset'))}</th></tr></thead>
        <tbody>${poiRows || `<tr><td colspan="4" class="muted">${esc(i18n.t('noStagePois'))}</td></tr>`}</tbody>
      </table>
    </div>
  `;
}

function renderStagesTab(b) {
  if (state.selectedStage !== null) {
    const st = b.stages.find((x) => x.number === state.selectedStage);
    if (st) return renderStageDetail(b, st);
    state.selectedStage = null;
  }

  return b.stages
    .map(
      (st) => `
      <div class="stage-card clickable" data-stage-num="${st.number}" role="button" tabindex="0">
        <div class="stage-head">
          <div class="stage-title">${esc(i18n.t('stageLabel'))} ${st.number} · ${(st.startM / 1000).toFixed(1)}–${(st.endM / 1000).toFixed(1)} km</div>
          <div class="small muted">${esc(st.date)} · <strong>${esc(i18n.t('inspectStage'))}</strong></div>
        </div>
        <div class="stage-stats">
          <div><div class="stat-k">${esc(i18n.t('distance'))}</div><div class="stat-v">${(st.distM / 1000).toFixed(1)} km</div></div>
          <div><div class="stat-k">${esc(i18n.t('ascent'))} / ${esc(i18n.t('descent'))}</div><div class="stat-v">+${st.ascentM} / -${st.descentM} m</div></div>
          <div><div class="stat-k">${esc(i18n.t('duration'))}</div><div class="stat-v">${st.hours} ${esc(i18n.t('hrUnit'))}</div></div>
          <div><div class="stat-k">${esc(i18n.t('carryL'))}</div><div class="stat-v">${st.waterCarry.suggestedL.toFixed(1)} L</div></div>
          <div class="stat-wide"><div class="stat-k">${esc(i18n.t('daylightLabel'))}</div><div class="stat-v">${st.sun.sunrise}–${st.sun.sunset}${st.sun.tzLabel ? ` (${esc(st.sun.tzLabel)})` : ''} (${esc(i18n.t('civilDusk'))}: ${st.sun.civilDusk})</div></div>
          <div class="stat-wide"><div class="stat-k">${esc(i18n.t('endPoint'))}</div><div class="stat-v">${esc(st.anchor.name ? `${st.anchor.name} · ` : '')}${esc(anchorLabel(st.anchor.type))}</div></div>
          <div><div class="stat-k">${esc(i18n.t('nearestRoad'))}</div><div class="stat-v">${st.bailout ? `${st.bailout.offsetM} m` : '—'}</div></div>
        </div>
        <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:6px;">
          ${!st.anchor.hasFacility ? `<span class="badge badge-warn">${esc(i18n.t('noFacilityWarn'))}</span>` : ''}
          ${st.steepSegments.length > 0 ? `<span class="badge badge-warn">${esc(i18n.t('steepWarn'))} (${st.steepSegments.length})</span>` : ''}
          ${st.headlampRisk ? `<span class="badge badge-warn">${esc(i18n.t('headlampWarn'))}</span>` : ''}
          ${st.waterCount > 0 ? `<span class="badge badge-water">${esc(i18n.t('catWater'))}: ${st.waterCount}</span>` : ''}
        </div>
      </div>`
    )
    .join('');
}

function wireStagesTab(b) {
  if (state.selectedStage !== null) {
    const st = b.stages.find((x) => x.number === state.selectedStage);
    document.getElementById('backToStagesBtn')?.addEventListener('click', () => {
      state.selectedStage = null;
      renderBriefing();
    });
    document.getElementById('prevStageBtn')?.addEventListener('click', () => {
      if (state.selectedStage > 1) {
        state.selectedStage -= 1;
        renderBriefing();
      }
    });
    document.getElementById('nextStageBtn')?.addEventListener('click', () => {
      if (state.selectedStage < b.stages.length) {
        state.selectedStage += 1;
        renderBriefing();
      }
    });
    const stageMapPanel = document.getElementById('stageMapPanel');
    if (stageMapPanel && st) {
      const { stagePts, stagePois, stageBands } = buildStageSlice(b, st);
      mapController = wireMapPanel(stageMapPanel, 'stageMapContainer', {
        points: stagePts,
        pois: stagePois,
        stages: [],
        signal: { bands: stageBands },
      });
    }
    return;
  }

  for (const card of els.tabContent.querySelectorAll('[data-stage-num]')) {
    const open = () => {
      state.selectedStage = Number(card.dataset.stageNum);
      renderBriefing();
    };
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  }
}

function renderWaterTab(b) {
  const longest = b.summary.longestDry;
  const stretchRows = b.dryStretches
    .map(
      (st) => `
      <tr>
        <td>${(st.startM / 1000).toFixed(1)}–${(st.endM / 1000).toFixed(1)} km</td>
        <td>${(st.distM / 1000).toFixed(1)} km</td>
        <td>+${st.ascentM} m</td>
        <td>${st.hours} ${esc(i18n.t('hrUnit'))}</td>
        <td><strong>${st.suggestedL.toFixed(1)} L</strong></td>
      </tr>`
    )
    .join('');

  return `
    <div class="panel">
      <h2 class="section-title">${esc(i18n.t('waterFormulaTitle'))}</h2>
      <p class="small muted">${esc(i18n.t('waterFormulaNote'))}</p>
      <div class="metrics-grid">
        <div class="metric-card"><div class="metric-label">${esc(i18n.t('metricDry'))}</div><div class="metric-val">${(longest.distM / 1000).toFixed(1)} km</div></div>
        <div class="metric-card"><div class="metric-label">${esc(i18n.t('metricWaterCarry'))}</div><div class="metric-val water">${longest.suggestedL.toFixed(1)} L</div></div>
        <div class="metric-card"><div class="metric-label">${esc(i18n.t('waterBase'))} (${longest.rate} L/${esc(i18n.t('hrUnit'))})</div><div class="metric-val">${longest.baseL} L</div></div>
        <div class="metric-card"><div class="metric-label">${esc(i18n.t('waterClimbBonus'))}</div><div class="metric-val">+${longest.climbBonusL} L</div></div>
      </div>
      <div class="alert alert-warn">${esc(i18n.t('campAddNote'))}</div>
    </div>
    <div class="panel table-wrap">
      <table>
        <thead><tr><th>${esc(i18n.t('colRange'))}</th><th>${esc(i18n.t('distance'))}</th><th>${esc(i18n.t('ascent'))}</th><th>${esc(i18n.t('duration'))}</th><th>${esc(i18n.t('carryL'))}</th></tr></thead>
        <tbody>${stretchRows}</tbody>
      </table>
    </div>
  `;
}

function renderSignalTab(b) {
  const sig = b.signal || {};
  const bands = sig.bands || [];
  const totalM = b.summary.totalDistM || 1;
  const hasCells = Array.isArray(state.cellTowers) && state.cellTowers.length > 0;
  const ops = [
    { id: 'all', label: i18n.t('opAll') },
    { id: 'turkcell', label: 'TCELL' },
    { id: 'vodafone', label: 'VF' },
    { id: 'tt', label: 'TT' },
  ];
  const opChips = hasCells && state.showOperatorFilter
    ? `<div class="filter-row" style="margin-bottom:10px;display:flex;flex-wrap:wrap;gap:6px;align-items:center">
        ${ops
          .map(
            (op) => `<button class="filter-chip ${state.signalOperator === op.id ? 'active' : ''}" data-op="${op.id}" type="button">${esc(op.label)}</button>`
          )
          .join('')}
        <span class="small muted" style="margin-left:auto">${esc(sig.source === 'opencellid' ? i18n.t('sigSourceOpenCellId') : i18n.t('sigSourceOsm'))}</span>
      </div>`
    : `<div class="small muted" style="margin-bottom:8px">${esc(sig.source === 'opencellid' ? i18n.t('sigSourceOpenCellId') : i18n.t('sigSourceOsm'))}</div>`;

  const strip = bands
    .map((seg) => {
      const pct = Math.max(0.5, ((seg.endM - seg.startM) / totalM) * 100);
      return `<div class="signal-seg ${seg.band}" style="width:${pct.toFixed(2)}%" title="${(seg.startM / 1000).toFixed(1)}-${(seg.endM / 1000).toFixed(1)} km: ${bandLabel(seg.band)}"></div>`;
    })
    .join('');

  const rows = bands
    .map((seg) => {
      const cellInfo = seg.nearestCell
        ? ` · ~${(seg.nearestCell.distM / 1000).toFixed(1)} km [${seg.nearestCell.radios.join('/')}]`
        : '';
      return `
      <tr>
        <td>${(seg.startM / 1000).toFixed(1)}–${(seg.endM / 1000).toFixed(1)} km</td>
        <td><span class="badge badge-${seg.band}">${esc(bandLabel(seg.band))}</span></td>
        <td class="small muted">${esc(formatSignalReasons(seg.reasons))} (Δ${seg.reliefM} m)${esc(cellInfo)}</td>
      </tr>`;
    })
    .join('');

  return `
    <div class="alert alert-warn">${esc(i18n.t('signalDisclaimer'))}</div>
    <div class="panel">
      ${opChips}
      <div class="signal-strip">${strip}</div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>${esc(i18n.t('colRange'))}</th><th>${esc(i18n.t('colBand'))}</th><th>${esc(i18n.t('colReason'))}</th></tr></thead>
          <tbody>${rows || `<tr><td colspan="3" class="muted">${esc(i18n.t('osmNote'))}</td></tr>`}</tbody>
        </table>
      </div>
    </div>
  `;
}

function wireSignalTab(b) {
  for (const chip of els.tabContent.querySelectorAll('[data-op]')) {
    chip.addEventListener('click', () => {
      state.signalOperator = chip.dataset.op;
      b.signal = computeSignalBands(b.points, b.pois, {
        cellTowers: state.cellTowers,
        operator: state.signalOperator,
      });
      els.tabContent.innerHTML = renderSignalTab(b);
      wireSignalTab(b);
    });
  }
}

function renderPoisTab(b) {
  const cats = ['all', 'water', 'camp', 'shelter', 'village', 'shop', 'health', 'viewpoint'];
  const chips = cats
    .map(
      (c) => `<button class="filter-chip ${state.poiFilter === c ? 'active' : ''}" data-cat="${c}" type="button">${esc(catLabel(c))}</button>`
    )
    .join('');

  const visiblePois = b.pois.filter((p) => p.category !== 'tower');
  const filtered = state.poiFilter === 'all' ? visiblePois : visiblePois.filter((p) => p.category === state.poiFilter);
  const rows = filtered
    .slice(0, 300)
    .map(
      (p) => `
      <tr>
        <td>${(p.distM / 1000).toFixed(1)}</td>
        <td>${esc(catLabel(p.category))}</td>
        <td>${esc(p.name || i18n.t('unnamed'))}${p.seasonalRisk ? ` <span class="badge badge-warn">${esc(i18n.t('seasonalTag'))}</span>` : ''}</td>
        <td>${p.offsetM} m</td>
      </tr>`
    )
    .join('');

  return `
    <div class="filter-row">${chips}</div>
    <div class="panel table-wrap">
      <table>
        <thead><tr><th>${esc(i18n.t('colKm'))}</th><th>${esc(i18n.t('colType'))}</th><th>${esc(i18n.t('colName'))}</th><th>${esc(i18n.t('colOffset'))}</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="4" class="muted">${esc(i18n.t('noPois'))}</td></tr>`}</tbody>
      </table>
    </div>
  `;
}

function renderMapPanelMarkup(prefix, { mapClass = 'map-stage-wrap', title = '' } = {}) {
  const cats = ['water', 'camp', 'shelter', 'village', 'shop', 'health', 'viewpoint'];
  const catChips = cats
    .map(
      (c) => `<button class="filter-chip active" data-map-cat="${c}" type="button">${esc(catLabel(c))}</button>`
    )
    .join('');

  return `
    <div class="panel" id="${esc(prefix)}MapPanel">
      ${title ? `<h2 class="section-title">${esc(title)}</h2>` : ''}
      <div class="map-toolbar">
        <div class="map-group">
          <button class="filter-chip active" data-map-layer="osm" type="button">${esc(i18n.t('mapLayerOsm'))}</button>
          <button class="filter-chip" data-map-layer="topo" type="button">${esc(i18n.t('mapLayerTopo'))}</button>
          <button class="filter-chip" data-map-layer="offline" type="button">${esc(i18n.t('mapLayerOffline'))}</button>
          <button class="filter-chip" data-map-signal type="button">${esc(i18n.t('mapSignalOverlay'))}</button>
        </div>
        <div class="map-group">
          <button class="btn btn-sm" data-map-zoom="in" type="button">+</button>
          <button class="btn btn-sm" data-map-zoom="out" type="button">−</button>
          <button class="btn btn-sm" data-map-zoom="fit" type="button">${esc(i18n.t('mapFit'))}</button>
        </div>
      </div>
      <div class="filter-row">${catChips}</div>
      <div id="${esc(prefix)}MapContainer" class="${esc(mapClass)}"></div>
      <div class="small muted" style="margin-top:8px;">${esc(i18n.t('mapHint'))}</div>
    </div>
  `;
}

function wireMapPanel(panelEl, containerId, mapData) {
  const container = document.getElementById(containerId);
  if (!panelEl || !container) return null;
  const ctrl = createInteractiveMap(container, mapData, { t: i18n.t, initialLayer: 'osm' });

  const layerBtns = panelEl.querySelectorAll('[data-map-layer]');
  for (const btn of layerBtns) {
    btn.addEventListener('click', () => {
      for (const x of layerBtns) x.classList.remove('active');
      btn.classList.add('active');
      ctrl.setLayer(btn.dataset.mapLayer);
    });
  }

  let signalOn = false;
  panelEl.querySelector('[data-map-signal]')?.addEventListener('click', (e) => {
    signalOn = !signalOn;
    e.currentTarget.classList.toggle('active', signalOn);
    ctrl.setSignalOverlay(signalOn);
  });

  for (const btn of panelEl.querySelectorAll('[data-map-cat]')) {
    btn.addEventListener('click', () => {
      const next = !btn.classList.contains('active');
      btn.classList.toggle('active', next);
      ctrl.toggleCategory(btn.dataset.mapCat, next);
    });
  }

  panelEl.querySelector('[data-map-zoom="in"]')?.addEventListener('click', () => ctrl.zoomIn());
  panelEl.querySelector('[data-map-zoom="out"]')?.addEventListener('click', () => ctrl.zoomOut());
  panelEl.querySelector('[data-map-zoom="fit"]')?.addEventListener('click', () => ctrl.fit());

  return ctrl;
}

function renderMapTab() {
  return renderMapPanelMarkup('main', { mapClass: 'map-stage-wrap' });
}

function wireMapTab(b) {
  const panelEl = document.getElementById('mainMapPanel');
  mapController = wireMapPanel(panelEl, 'mainMapContainer', b);
}

function renderBriefing() {
  const b = state.briefing;
  if (!b) return;
  els.routeTitle.textContent = b.routeName;
  els.routeMeta.textContent = `${b.createdAt.slice(0, 16).replace('T', ' ')} · ${(b.summary.totalDistM / 1000).toFixed(1)} km · ${b.summary.stageCount} ${i18n.t('stageLabel').toLowerCase()}`;

  const missing = b.osmStatus?.failedChunksList || [];
  const missingBanner =
    missing.length > 0
      ? `<div class="alert alert-warn" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
          <span>${esc(i18n.t('overpassPartial'))} (${missing.length}/${b.osmStatus?.totalChunks || b.quality.chunksCount})</span>
          <button id="retryMissingBtn" class="btn btn-sm" type="button">${esc(i18n.t('retryMissingBtn'))}</button>
        </div>`
      : '';

  const gapsCount = b.quality?.gaps || 0;
  const gapsBanner =
    gapsCount >= 3
      ? `<div class="alert alert-warn">${esc(i18n.t('gapsHighWarn'))} (${gapsCount})</div>`
      : '';

  els.statusBanners.innerHTML =
    gapsBanner +
    missingBanner +
    state.notices.map((n) => `<div class="alert alert-warn">${esc(n)}</div>`).join('');

  document.getElementById('retryMissingBtn')?.addEventListener('click', () => handleRetryMissing());

  for (const btn of document.querySelectorAll('.tab')) {
    btn.classList.toggle('active', btn.dataset.tab === state.activeTab);
  }

  mapController?.destroy?.();
  mapController = null;
  if (state.activeTab === 'summary') els.tabContent.innerHTML = renderSummaryTab(b);
  else if (state.activeTab === 'map') {
    els.tabContent.innerHTML = renderMapTab();
    wireMapTab(b);
  } else if (state.activeTab === 'stages') {
    els.tabContent.innerHTML = renderStagesTab(b);
    wireStagesTab(b);
  } else if (state.activeTab === 'water') els.tabContent.innerHTML = renderWaterTab(b);
  else if (state.activeTab === 'signal') {
    els.tabContent.innerHTML = renderSignalTab(b);
    wireSignalTab(b);
  }
  else if (state.activeTab === 'pois') {
    els.tabContent.innerHTML = renderPoisTab(b);
    for (const chip of els.tabContent.querySelectorAll('[data-cat]')) {
      chip.addEventListener('click', () => {
        state.poiFilter = chip.dataset.cat;
        renderBriefing();
      });
    }
  }
}

async function runPipeline() {
  if (!state.rawGpxText) return;
  clearError();
  state.notices = [];
  state.abortController = new AbortController();
  const { signal } = state.abortController;

  els.runBtn.disabled = true;
  els.cancelBtn.classList.remove('hidden');

  try {
    setProgress(8, i18n.t('stepParse'));
    const parsed = parseRouteFile(state.rawGpxText, state.rawFileName);
    const prepared = prepareRoute(parsed.rawSegments);
    const chunks = buildChunks(prepared.points);
    const allowOnline = els.onlineFetchInput.checked;

    setProgress(22, i18n.t('stepDem'));
    const dem = await enrichElevation(prepared.points, {
      allowOnline,
      signal,
      onProgress: (done, total) => setProgress(22 + (done / total) * 20, `${i18n.t('stepDem')} (${done}/${total})`),
    });
    if (allowOnline && dem.usedFallback) state.notices.push(i18n.t('demFallback'));

    setProgress(45, `${i18n.t('stepOsm')} (0/${chunks.length})`);
    let osm = null;
    if (isRouteInTurkey(dem.points)) {
      const trPack = await loadTrPoiPack(signal);
      if (trPack) {
        const localPois = queryTrPoiPack(dem.points, trPack);
        osm = {
          pois: localPois,
          failedChunks: 0,
          failedChunksList: [],
          totalChunks: 1,
          source: 'tr-pack',
        };
        state.notices.push(i18n.t('trPackUsed'));
        setProgress(80, i18n.t('trPackUsed'));
      }
    }

    if (!osm) {
      osm = await fetchOverpassPois(dem.points, chunks, {
        allowOnline,
        signal,
        onProgress: (done, total, detail) =>
          setProgress(
            45 + (done / total) * 35,
            `${i18n.t('stepOsm')} (${done}/${total})${detail ? ` · ${detail}` : ''}`
          ),
      });
      if (!allowOnline) state.notices.push(i18n.t('offlineModeUsed'));
    }

    const inTurkey = isRouteInTurkey(dem.points);
    const cellTowers = await loadGlobalCellTowers(dem.points, {
      signal,
      allowOnline,
      preferLocalTr: inTurkey,
    });
    state.cellTowers = cellTowers;
    state.showOperatorFilter = inTurkey;
    state.signalOperator = 'all';

    setProgress(85, i18n.t('stepAnalyze'));
    const briefing = buildBriefing({
      routeName: parsed.name || state.rawFileName.replace(/\.(gpx|kml)$/i, ''),
      points: dem.points,
      pois: osm.pois,
      quality: prepared.quality,
      chunksCount: chunks.length,
      osmStatus: {
        failedChunks: osm.failedChunks,
        totalChunks: chunks.length,
        failedChunksList: osm.failedChunksList || [],
      },
      cellTowers,
      options: {
        targetHours: Number(els.targetHoursInput.value) || 6,
        tempProfile: els.tempProfileInput.value,
        startDate: els.startDateInput.value,
      },
    });

    setProgress(95, i18n.t('stepSave'));
    await saveBriefing(briefing);

    setProgress(100, i18n.t('done'));
    state.briefing = briefing;
    state.activeTab = 'summary';
    state.selectedStage = null;
    showBriefingView();
  } catch (err) {
    if (err?.message === 'ABORTED') {
      els.progressArea.classList.add('hidden');
    } else if (err?.message === 'NO_TRACK_POINTS') {
      showError(i18n.t('invalidGpx'));
    } else {
      showError(String(err?.message || err));
    }
  } finally {
    els.runBtn.disabled = !state.rawGpxText;
    els.cancelBtn.classList.add('hidden');
    state.abortController = null;
  }
}

async function handleRetryMissing() {
  const b = state.briefing;
  const missing = b?.osmStatus?.failedChunksList || [];
  if (!b || missing.length === 0) return;

  const btn = document.getElementById('retryMissingBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = `${i18n.t('retryingMissing')} (0/${missing.length})…`;
  }

  try {
    const res = await retryMissingOverpassChunks(b.points, b.pois, missing, {
      onProgress: (done, total) => {
        const liveBtn = document.getElementById('retryMissingBtn');
        if (liveBtn) liveBtn.textContent = `${i18n.t('retryingMissing')} (${done}/${total})…`;
      },
    });

    const updated = buildBriefing({
      routeName: b.routeName,
      points: b.points,
      pois: res.pois,
      quality: b.quality,
      chunksCount: b.quality.chunksCount,
      osmStatus: {
        failedChunks: res.failedChunks,
        totalChunks: b.osmStatus?.totalChunks || b.quality.chunksCount,
        failedChunksList: res.failedChunksList,
      },
      cellTowers: state.cellTowers,
      options: { ...b.options, operator: state.signalOperator },
    });
    updated.id = b.id; // overwrite same offline saved record cleanly
    await saveBriefing(updated);
    state.briefing = updated;
    state.notices = res.failedChunks === 0 ? [i18n.t('missingFixed')] : [];
    renderBriefing();
  } catch (err) {
    state.notices = [String(err?.message || err)];
    renderBriefing();
  }
}

// Event wiring
els.langToggle.addEventListener('click', () => {
  state.lang = state.lang === 'tr' ? 'en' : 'tr';
  localStorage.setItem('ulak_lang', state.lang);
  applyI18n();
});

els.themeToggle.addEventListener('click', () => {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('ulak_theme', state.theme);
  applyTheme();
});

els.gpxFileInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  setSelectedGpx(text, file.name);
});

els.sampleBtn.addEventListener('click', async () => {
  try {
    const resp = await fetch('samples/likya-ovacik-kabak.gpx');
    const text = await resp.text();
    setSelectedGpx(text, 'likya-ovacik-kabak.gpx');
  } catch {
    showError('Sample GPX could not be loaded.');
  }
});

['dragenter', 'dragover'].forEach((ev) => {
  els.dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    els.dropzone.classList.add('drag-over');
  });
});

['dragleave', 'drop'].forEach((ev) => {
  els.dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    els.dropzone.classList.remove('drag-over');
  });
});

els.dropzone.addEventListener('drop', async (e) => {
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  const text = await file.text();
  setSelectedGpx(text, file.name);
});

els.runBtn.addEventListener('click', runPipeline);
els.cancelBtn.addEventListener('click', () => state.abortController?.abort());
els.newRouteBtn.addEventListener('click', showInputView);

els.exportGpxBtn.addEventListener('click', () => {
  if (!state.briefing) return;
  const slug = state.briefing.routeName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'route';
  triggerDownload(`${slug}-enriched.gpx`, buildEnrichedGpx(state.briefing), 'application/gpx+xml');
});

els.exportHtmlBtn.addEventListener('click', () => {
  if (!state.briefing) return;
  const slug = state.briefing.routeName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'route';
  triggerDownload(`${slug}-briefing.html`, buildOfflineHtml(state.briefing, i18n.t), 'text/html;charset=utf-8');
});

for (const btn of document.querySelectorAll('.tab')) {
  btn.addEventListener('click', () => {
    state.activeTab = btn.dataset.tab;
    if (state.activeTab !== 'stages') state.selectedStage = null;
    renderBriefing();
  });
}

// Init
for (const inp of [els.targetHoursInput, els.tempProfileInput, els.startDateInput, els.onlineFetchInput]) {
  inp?.addEventListener('change', updateOptionsSummary);
}
els.startDateInput.value = new Date().toISOString().slice(0, 10);
applyI18n();
