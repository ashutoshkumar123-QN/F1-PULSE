/**
 * F1 PULSE — Weather Intelligence
 *
 * Displays:
 * - Season & Grand Prix / Circuit selector (with optional OpenF1 session selector for track telemetry)
 * - Circuit coordinates, event date, and explicit weather data mode (Historical Archive / Forecast / Reference)
 * - Atmospheric KPIs: Air Temp (2m), Track Temp (OpenF1 only), Humidity, Wind Speed & Compass Direction, Precipitation & Rain Probability
 * - Temporal Chart.js visualizations (Temperature & Humidity; Precipitation & Wind)
 * - Chronological hourly weather log table
 */
import * as api from '../api.js';
import { getSeason } from '../components/header.js';
import { makeChart, chartAxis, baseOptions } from '../components/charts.js';
import { matchSessionsForRace as matchSessionsForEvent, createLatestRequestTracker } from '../data/sessionMatch.js';
import { $, esc, icon, refreshIcons, sourcePill, renderError, renderEmpty, fmtDate, store, countryFlag } from '../utils.js';

// Fallback circuit coordinates ONLY used when calendar entries lack raw lat/lng (e.g. sample mode)
const CIRCUIT_COORDS = {
  'albert park': [-37.8497, 144.968],
  'shanghai': [31.3389, 121.22],
  'suzuka': [34.8431, 136.541],
  'bahrain': [26.0325, 50.5106],
  'jeddah': [21.6319, 39.1044],
  'miami': [25.9581, -80.2389],
  'villeneuve': [45.5, -73.5228],
  'monaco': [43.7347, 7.4206],
  'barcelona': [41.57, 2.2611],
  'red bull ring': [47.2197, 14.7647],
  'silverstone': [52.0786, -1.0169],
  'spa': [50.4372, 5.9714],
  'hungaroring': [47.5789, 19.2486],
  'zandvoort': [52.3888, 4.5409],
  'monza': [45.6156, 9.2811],
  'madring': [40.466, -3.617],
  'baku': [40.3725, 49.8533],
  'marina bay': [1.2914, 103.864],
  'americas': [30.1328, -97.6411],
  'rodríguez': [19.4042, -99.0907],
  'interlagos': [-23.7036, -46.6997],
  'las vegas': [36.1147, -115.173],
  'lusail': [25.49, 51.4542],
  'yas marina': [24.4672, 54.6031],
  'imola': [44.3439, 11.7167],
};

// State
let currentSeason = getSeason();
let races = [];
let selectedRound = null;
let openf1Sessions = [];
let selectedSessionKey = '';
let tempChart = null;
let windChart = null;
const weatherRequestTracker = createLatestRequestTracker();
const weatherSeasonTracker = createLatestRequestTracker();

function resolveCoords(race) {
  const rawLat = race?.raw?.lat != null ? parseFloat(race.raw.lat) : null;
  const rawLng = race?.raw?.lng != null ? parseFloat(race.raw.lng) : null;
  if (rawLat != null && !Number.isNaN(rawLat) && rawLng != null && !Number.isNaN(rawLng)) {
    return { lat: rawLat, lng: rawLng, fromProvider: true };
  }
  const cLower = `${race?.circuit || ''} ${race?.country || ''}`.toLowerCase();
  for (const [key, coords] of Object.entries(CIRCUIT_COORDS)) {
    if (cLower.includes(key)) {
      return { lat: coords[0], lng: coords[1], fromProvider: false };
    }
  }
  return null;
}

function degToCompass(deg) {
  if (deg == null || Number.isNaN(Number(deg))) return null;
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const idx = Math.round(((Number(deg) % 360) / 22.5)) % 16;
  return `${dirs[idx]} (${Math.round(Number(deg))}°)`;
}

function fmtCoord(lat, lng) {
  const latStr = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}`;
  const lngStr = `${Math.abs(lng).toFixed(2)}°${lng >= 0 ? 'E' : 'W'}`;
  return `${latStr} · ${lngStr}`;
}

function destroyCharts() {
  if (tempChart) {
    tempChart.destroy();
    tempChart = null;
  }
  if (windChart) {
    windChart.destroy();
    windChart = null;
  }
}

function updateHeaderMeta(meta) {
  const pill = $('#weather-source-pill');
  if (pill) pill.innerHTML = sourcePill(meta);

  const timeEl = $('#weather-updated-time');
  if (timeEl) {
    if (meta?.fetchedAt) {
      const d = new Date(meta.fetchedAt);
      timeEl.textContent = `Updated ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
    } else {
      timeEl.textContent = '';
    }
  }
}

function readUrlRaceContext() {
  const params = new URLSearchParams(location.search);
  const season = params.get('season');
  const round = params.get('round');
  const race = params.get('race');
  const country = params.get('country');
  const circuit = params.get('circuit');
  const lat = params.get('lat');
  const lng = params.get('lng');
  if (!season && !round && !race && !country && !circuit) return null;
  return { season, round, race, country, circuit, lat, lng };
}

function findMatchingRace(raceList, ctx) {
  if (!ctx || !Array.isArray(raceList) || !raceList.length) return null;
  if (ctx.round != null && ctx.round !== '') {
    const byRound = raceList.find((r) => String(r.round) === String(ctx.round));
    if (byRound) return byRound;
  }
  if (ctx.race) {
    const target = ctx.race.trim().toLowerCase();
    const byName = raceList.find((r) => (r.name || '').trim().toLowerCase() === target);
    if (byName) return byName;
  }
  if (ctx.circuit) {
    const target = ctx.circuit.trim().toLowerCase();
    const byCircuit = raceList.find((r) => (r.circuit || '').trim().toLowerCase().includes(target));
    if (byCircuit) return byCircuit;
  }
  if (ctx.country) {
    const target = ctx.country.trim().toLowerCase();
    const byCountry = raceList.find((r) => (r.country || '').trim().toLowerCase() === target);
    if (byCountry) return byCountry;
  }
  return null;
}

function updateSelectedRaceHeader(race, fallbackCtx = null) {
  const titleEl = $('#weather-page-title');
  const indicatorEl = $('#weather-selected-race-indicator');
  const rName = race?.name || fallbackCtx?.race;
  const rRound = race?.round ?? fallbackCtx?.round;
  const rCountry = race?.country || fallbackCtx?.country;
  const rCircuit = race?.circuit || fallbackCtx?.circuit;

  if (titleEl) {
    titleEl.textContent = rName
      ? `${currentSeason} ${rName} — Weather Analytics`
      : 'Weather Intelligence';
  }

  if (indicatorEl) {
    if (!rName) {
      indicatorEl.innerHTML = '';
      return;
    }
    const flag = countryFlag(rCountry);
    indicatorEl.innerHTML = `
      <span class="pill" style="border-color:var(--red);background:var(--bg-editorial);color:var(--text-primary);gap:8px;height:30px">
        ${flag ? `<span aria-hidden="true">${flag}</span>` : ''}
        <strong class="mono" style="color:var(--red)">R${esc(String(rRound || '–').padStart(2, '0'))}</strong>
        <span>${esc(rCountry || '')}${rCircuit ? ` · ${esc(rCircuit)}` : ''}</span>
      </span>`;
  }
}

function syncUrlRaceContext(race) {
  if (!race || typeof history?.replaceState !== 'function') return;
  const url = new URL(location.href);
  const loc = race.raw?.Circuit?.Location;
  const lat = race.lat ?? loc?.lat;
  const lng = race.lng ?? loc?.long;
  url.searchParams.set('season', String(currentSeason));
  url.searchParams.set('round', String(race.round ?? ''));
  url.searchParams.set('race', String(race.name || ''));
  url.searchParams.set('country', String(race.country || ''));
  url.searchParams.set('circuit', String(race.circuit || ''));
  if (lat != null && lng != null) {
    url.searchParams.set('lat', String(lat));
    url.searchParams.set('lng', String(lng));
  } else {
    url.searchParams.delete('lat');
    url.searchParams.delete('lng');
  }
  history.replaceState(null, '', url.toString());
}

function getSelectedRace() {
  return races.find((r) => String(r.round) === String(selectedRound)) || races[0] || null;
}

function matchSessionsForRace(race) {
  return matchSessionsForEvent(race, openf1Sessions, currentSeason);
}

function syncSessionSelect(race) {
  const sel = $('#weather-session-select');
  if (!sel) return;
  const matched = matchSessionsForRace(race);
  if (!matched.length) {
    sel.classList.add('hidden');
    sel.innerHTML = '';
    selectedSessionKey = '';
    return;
  }
  sel.classList.remove('hidden');
  if (!matched.some((s) => String(s.sessionKey) === String(selectedSessionKey))) {
    const raceSess = matched.find((s) => (s.sessionType || '').toLowerCase() === 'race') || matched[0];
    selectedSessionKey = String(raceSess.sessionKey);
  }
  sel.innerHTML = [
    '<option value="">Atmospheric only (Open-Meteo)</option>',
    ...matched.map((s) => `<option value="${esc(s.sessionKey)}" ${String(s.sessionKey) === String(selectedSessionKey) ? 'selected' : ''}>${esc(s.sessionName)} (${esc(s.status || 'Archived')})</option>`),
  ].join('');
}

function setLoadingSkeletons() {
  const ctx = $('#weather-context-card');
  const metrics = $('#weather-metrics-grid');
  const timeline = $('#weather-timeline-wrap');
  if (ctx) ctx.innerHTML = '<div class="card skeleton" style="height:110px"></div>';
  if (metrics) {
    metrics.innerHTML = [1, 2, 3, 4, 5, 6]
      .map(() => '<div class="card skeleton" style="height:124px"></div>')
      .join('');
  }
  if (timeline) timeline.innerHTML = '<div class="skeleton" style="height:240px"></div>';
}

function modeBadgeInfo(data, race) {
  const mode = data?.mode || (race?.status === 'completed' ? 'historical' : 'forecast');
  if (mode === 'sample') {
    return { cls: 'pill pill--sample', text: 'Sample Weather Data' };
  }
  if (mode === 'historical' || mode === 'historical_recent') {
    return { cls: 'pill', text: 'Historical Event Weather' };
  }
  if (mode === 'far_future') {
    return { cls: 'pill pill--est', text: 'Current Reference (>16d Window)' };
  }
  if (mode === 'forecast') {
    return { cls: 'pill', text: 'Race-Day Forecast' };
  }
  return { cls: 'pill', text: 'Current Circuit Weather' };
}

function renderContextBanner(race, coords, data, meta) {
  const el = $('#weather-context-card');
  if (!el) return;

  const badge = modeBadgeInfo(data, race);
  const locality = race?.raw?.locality ? `${race.raw.locality}, ` : '';
  const dateLabel = race?.date ? fmtDate(`${race.date}T12:00:00Z`, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }, 'UTC') : 'Date TBA';
  const sessionWeather = data?.sessionWeather;

  el.innerHTML = `
    <div class="card" style="padding:var(--sp-5);display:flex;flex-direction:column;gap:var(--sp-4)">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:var(--sp-4);flex-wrap:wrap">
        <div>
          <div style="display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap;margin-bottom:6px">
            <span class="gp__round-pill" style="margin:0">Round ${esc(race.round)} · ${esc(race.status === 'completed' ? 'Completed' : race.status === 'next' ? 'Next Event' : 'Upcoming')}</span>
            <span class="${badge.cls}">${esc(badge.text)}</span>
            ${sessionWeather ? '<span class="pill" title="Track-surface temperature provided by OpenF1">OpenF1 Track Telemetry</span>' : ''}
          </div>
          <h2 style="font-size:clamp(1.25rem,2vw,1.6rem)">${esc(race.name)}</h2>
          <p class="muted" style="font-size:var(--fs-sm);margin-top:4px;display:flex;gap:var(--sp-3);flex-wrap:wrap;align-items:center">
            <span>${icon('map-pin', 'i-sm')} ${esc(race.circuit)} (${esc(locality)}${esc(race.country)})</span>
            <span>${icon('compass', 'i-sm')} <span class="mono">${esc(fmtCoord(coords.lat, coords.lng))}</span></span>
            <span>${icon('calendar', 'i-sm')} ${esc(dateLabel)}</span>
          </p>
        </div>
        ${meta?.fetchedAt ? `
          <div style="text-align:right;font-size:var(--fs-xs)" class="muted">
            <div>Provider timestamp</div>
            <div class="mono" style="color:var(--text-primary);margin-top:2px">${esc(new Date(meta.fetchedAt).toLocaleString())}</div>
          </div>
        ` : ''}
      </div>
      ${meta?.note ? `
        <div class="callout" style="--c:var(--info)">
          ${icon('info', 'i-sm')}
          <span>${esc(meta.note)}</span>
        </div>
      ` : ''}
    </div>
  `;
  refreshIcons();
}

function renderMetricsGrid(data) {
  const el = $('#weather-metrics-grid');
  if (!el) return;

  const n = data?.now || {};
  const f = data?.forecast || {};
  const sw = data?.sessionWeather || null;

  const validAir = (f.airTemp || []).filter((v) => v != null);
  const airRange = validAir.length
    ? `Day range: ${Math.round(Math.min(...validAir))}°C – ${Math.round(Math.max(...validAir))}°C`
    : '2m atmospheric sensor';

  const trackVal = n.trackTemp != null ? `${n.trackTemp}` : 'N/A';
  const trackUnit = n.trackTemp != null ? '°C' : '';
  const trackNote = sw
    ? `OpenF1 telemetry: ${sw.trackTempMin ?? '—'}–${sw.trackTempMax ?? '—'}°C (${sw.samples} samples)`
    : 'Track surface temp is not provided by Open-Meteo (air temp only)';

  const compass = degToCompass(n.windDirection);
  const windVal = n.windSpeed != null ? `${n.windSpeed}` : 'N/A';

  const hasProb = n.rainProbability != null;
  const hasRain = n.rainfall != null;
  const precipVal = hasProb ? `${n.rainProbability}` : 'N/A';
  const precipUnit = hasProb ? '%' : '';
  const precipNote = hasProb
    ? (hasRain ? `Expected rainfall: ${n.rainfall} mm` : 'Atmospheric precipitation probability')
    : (hasRain ? `Observed rainfall: ${n.rainfall} mm · Probability not supplied by archive` : 'Not supplied by weather provider');

  const condText = n.conditionLabel || n.condition || 'Unavailable';

  const cards = [
    {
      ic: 'thermometer',
      label: 'Air Temperature (2m)',
      val: n.airTemp != null ? `${n.airTemp}` : 'N/A',
      unit: n.airTemp != null ? '°C' : '',
      note: airRange,
      color: 'var(--info)',
    },
    {
      ic: 'sun',
      label: 'Track Surface Temp',
      val: trackVal,
      unit: trackUnit,
      note: trackNote,
      color: sw ? 'var(--tyre-medium)' : 'var(--text-muted)',
    },
    {
      ic: 'droplets',
      label: 'Relative Humidity',
      val: n.humidity != null ? `${Math.round(n.humidity)}` : 'N/A',
      unit: n.humidity != null ? '%' : '',
      note: 'Atmospheric moisture at circuit',
      color: 'var(--info)',
    },
    {
      ic: 'wind',
      label: 'Wind Speed & Direction',
      val: windVal,
      unit: n.windSpeed != null ? ' km/h' : '',
      note: compass ? `Direction: ${compass}` : '10m wind vector unavailable',
      color: 'var(--sector-purple)',
    },
    {
      ic: 'cloud-rain',
      label: 'Rain Probability',
      val: precipVal,
      unit: precipUnit,
      note: precipNote,
      color: hasProb
        ? (n.rainProbability >= 40 ? 'var(--warning)' : 'var(--success)')
        : (hasRain && n.rainfall > 0 ? 'var(--warning)' : 'var(--text-muted)'),
    },
    {
      ic: 'cloud-sun',
      label: 'Circuit Condition',
      val: condText,
      unit: '',
      note: n.condition ? `Track state classification: ${n.condition}` : 'WMO weather code classification',
      color: n.condition === 'Rain' ? 'var(--warning)' : 'var(--success)',
      isText: true,
    },
  ];

  el.innerHTML = cards.map((c) => `
    <article class="card" style="padding:var(--sp-5);display:flex;flex-direction:column;justify-content:space-between;gap:var(--sp-3);border-top:2px solid ${c.color}">
      <div style="display:flex;align-items:center;gap:var(--sp-2);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:0.06em;color:var(--text-secondary)">
        ${icon(c.ic, 'i-sm')} <span>${esc(c.label)}</span>
      </div>
      <div class="mono" style="font-size:${c.isText ? 'var(--fs-lg)' : 'clamp(1.6rem,2.4vw,2.15rem)'};font-weight:700;line-height:1.1">
        ${esc(c.val)}<span style="font-size:var(--fs-sm);color:var(--text-secondary);font-weight:500">${esc(c.unit)}</span>
      </div>
      <div class="muted" style="font-size:var(--fs-xs)">${esc(c.note)}</div>
    </article>
  `).join('');
  refreshIcons();
}

function renderCharts(data, race) {
  destroyCharts();

  const f = data?.forecast || {};
  const hours = f.hours || [];
  const tempWrap = $('#weather-temp-chart-wrap');
  const windWrap = $('#weather-wind-chart-wrap');
  const tempLegend = $('#weather-temp-legend');
  const windLegend = $('#weather-wind-legend');

  const chartsSub = $('#weather-charts-sub');
  if (chartsSub && race) {
    const dStr = race.date ? fmtDate(`${race.date}T12:00:00Z`, { day: 'numeric', month: 'short', year: 'numeric' }, 'UTC') : '';
    chartsSub.textContent = `Hourly atmospheric profile for ${race.name} · ${race.circuit} (${dStr || 'Selected event'}).`;
  }

  if (!hours.length) {
    if (tempLegend) tempLegend.innerHTML = '';
    if (windLegend) windLegend.innerHTML = '';
    if (tempWrap) tempWrap.innerHTML = '<div class="state" style="height:100%"><p class="muted">Hourly temperature timeline is not available for this event.</p></div>';
    if (windWrap) windWrap.innerHTML = '<div class="state" style="height:100%"><p class="muted">Hourly precipitation and wind timeline is not available for this event.</p></div>';
    return;
  }

  // Ensure fresh canvas elements inside wraps
  if (tempWrap && !$('#weather-temp-chart')) {
    tempWrap.innerHTML = '<canvas id="weather-temp-chart" role="img" aria-label="Air temperature and relative humidity over time"></canvas>';
  }
  if (windWrap && !$('#weather-wind-chart')) {
    windWrap.innerHTML = '<canvas id="weather-wind-chart" role="img" aria-label="Rain probability, precipitation, and wind speed over time"></canvas>';
  }

  const airSeries = f.airTemp || [];
  const humSeries = f.humidity || [];
  const hasHum = humSeries.some((v) => v != null);

  if (tempLegend) {
    tempLegend.innerHTML = [
      '<span class="chart-legend__item"><i class="chart-legend__swatch" style="--c:#3b82f6"></i>Air Temp (°C)</span>',
      hasHum ? '<span class="chart-legend__item"><i class="chart-legend__swatch" style="--c:#22c55e"></i>Humidity (%)</span>' : '',
    ].join('');
  }

  const tempDatasets = [
    {
      label: 'Air Temp (°C)',
      data: airSeries,
      borderColor: '#3b82f6',
      backgroundColor: '#3b82f6',
      borderWidth: 2.5,
      pointRadius: 2,
      tension: 0.25,
      yAxisID: 'y',
    },
  ];
  if (hasHum) {
    tempDatasets.push({
      label: 'Humidity (%)',
      data: humSeries,
      borderColor: '#22c55e',
      backgroundColor: '#22c55e',
      borderWidth: 2,
      borderDash: [5, 4],
      pointRadius: 0,
      tension: 0.25,
      yAxisID: 'y1',
    });
  }

  const tempScales = {
    x: { ...chartAxis({ grid: { display: false } }), ticks: { maxTicksLimit: 8, color: '#9ca3af' } },
    y: { ...chartAxis(), title: { display: true, text: 'Air Temp (°C)', color: '#9ca3af' }, ticks: { callback: (v) => `${v}°`, color: '#9ca3af' } },
  };
  if (hasHum) {
    tempScales.y1 = {
      position: 'right',
      min: 0,
      max: 100,
      grid: { display: false },
      border: { display: false },
      title: { display: true, text: 'Humidity (%)', color: '#9ca3af' },
      ticks: { callback: (v) => `${v}%`, color: '#9ca3af', maxTicksLimit: 5 },
    };
  }

  tempChart = makeChart($('#weather-temp-chart'), {
    type: 'line',
    data: { labels: hours, datasets: tempDatasets },
    options: baseOptions({
      scales: tempScales,
      plugins: {
        tooltip: {
          callbacks: {
            label: (ctx) => {
              const unit = ctx.dataset.yAxisID === 'y1' ? '%' : '°C';
              return ` ${ctx.dataset.label}: ${ctx.parsed.y ?? '—'}${unit}`;
            },
          },
        },
      },
    }),
  });

  // Chart 2: Precipitation / Rain Prob + Wind Speed
  const probSeries = f.rainProbability || [];
  const precipSeries = f.precipitation || [];
  const windSeries = f.windSpeed || [];
  const useProb = probSeries.some((v) => v != null);
  const hasRainfall = precipSeries.some((v) => v != null && v > 0);

  if (windLegend) {
    if (useProb) {
      windLegend.innerHTML = [
        '<span class="chart-legend__item"><i class="chart-legend__swatch" style="--c:#06b6d4"></i>Rain Prob (%)</span>',
        hasRainfall ? '<span class="chart-legend__item"><i class="chart-legend__swatch" style="--c:#3b82f6"></i>Rainfall (mm)</span>' : '',
        '<span class="chart-legend__item"><i class="chart-legend__swatch" style="--c:#a855f7"></i>Wind Speed (km/h)</span>',
      ].filter(Boolean).join('');
    } else {
      windLegend.innerHTML = [
        '<span class="chart-legend__item"><i class="chart-legend__swatch" style="--c:#06b6d4"></i>Rainfall (mm)</span>',
        '<span class="chart-legend__item muted" style="font-size:var(--fs-xs);color:var(--text-muted);display:flex;align-items:center;gap:4px">(Rain Prob: N/A in archive)</span>',
        '<span class="chart-legend__item"><i class="chart-legend__swatch" style="--c:#a855f7"></i>Wind Speed (km/h)</span>',
      ].join('');
    }
  }

  const windDatasets = [];
  if (useProb) {
    // Rain Probability line is ALWAYS rendered as a visible cyan line series
    windDatasets.push({
      type: 'line',
      label: 'Rain Prob (%)',
      data: probSeries.map((v) => (v != null ? Number(v) : null)),
      borderColor: '#06b6d4',
      backgroundColor: 'rgba(6, 182, 212, 0.12)',
      fill: true,
      borderWidth: 2.5,
      pointRadius: 2.5,
      pointHoverRadius: 5,
      pointBackgroundColor: '#06b6d4',
      pointBorderColor: '#06b6d4',
      tension: 0.25,
      spanGaps: false,
      yAxisID: 'y',
    });
    if (hasRainfall) {
      windDatasets.push({
        type: 'bar',
        label: 'Rainfall (mm)',
        data: precipSeries.map((v) => (v != null ? Number(v) : null)),
        backgroundColor: 'rgba(59, 130, 246, 0.45)',
        borderColor: '#3b82f6',
        borderWidth: 1,
        borderRadius: 3,
        yAxisID: 'y2',
      });
    }
  } else {
    // When provider doesn't supply probability (e.g. historical archive), display observed rainfall
    windDatasets.push({
      type: 'bar',
      label: 'Rainfall (mm)',
      data: precipSeries.map((v) => (v != null ? Number(v) : null)),
      backgroundColor: 'rgba(6, 182, 212, 0.45)',
      borderColor: '#06b6d4',
      borderWidth: 1.5,
      borderRadius: 4,
      yAxisID: 'y',
    });
  }

  windDatasets.push({
    type: 'line',
    label: 'Wind (km/h)',
    data: windSeries.map((v) => (v != null ? Number(v) : null)),
    borderColor: '#a855f7',
    backgroundColor: '#a855f7',
    borderWidth: 2,
    pointRadius: 2,
    pointHoverRadius: 4,
    tension: 0.25,
    spanGaps: false,
    yAxisID: 'y1',
  });

  const windScales = {
    x: { ...chartAxis({ grid: { display: false } }), ticks: { maxTicksLimit: 8, color: '#9ca3af' } },
    y: {
      ...chartAxis(),
      min: 0,
      suggestedMax: useProb ? 100 : 5,
      title: { display: true, text: useProb ? 'Rain Prob (%)' : 'Rainfall (mm)', color: '#9ca3af' },
      ticks: {
        callback: (v) => (useProb ? `${v}%` : `${v} mm`),
        color: '#9ca3af',
        stepSize: useProb ? 25 : undefined,
      },
    },
    y1: {
      position: 'right',
      min: 0,
      grid: { display: false },
      border: { display: false },
      title: { display: true, text: 'Wind (km/h)', color: '#9ca3af' },
      ticks: { color: '#9ca3af', maxTicksLimit: 5 },
    },
  };
  if (useProb && hasRainfall) {
    windScales.y2 = {
      position: 'right',
      min: 0,
      suggestedMax: 5,
      grid: { display: false },
      border: { display: false },
      display: false,
    };
  }

  windChart = makeChart($('#weather-wind-chart'), {
    type: 'line',
    data: { labels: hours, datasets: windDatasets },
    options: baseOptions({
      scales: windScales,
      plugins: {
        tooltip: {
          callbacks: {
            label: (ctx) => {
              const val = ctx.parsed.y;
              if (val == null) return ` ${ctx.dataset.label}: N/A`;
              if (ctx.dataset.label.includes('Prob')) return ` ${ctx.dataset.label}: ${val}%`;
              if (ctx.dataset.label.includes('Rainfall')) return ` ${ctx.dataset.label}: ${Number(val).toFixed(1)} mm`;
              return ` ${ctx.dataset.label}: ${val} km/h`;
            },
          },
        },
      },
    }),
  });
}

function renderTimelineTable(data, race) {
  const wrap = $('#weather-timeline-wrap');
  if (!wrap) return;

  const timelineSub = $('#weather-timeline-sub');
  if (timelineSub && race) {
    timelineSub.textContent = `Chronological hourly observations or forecast for ${race.circuit}.`;
  }

  const f = data?.forecast || {};
  const hours = f.hours || [];
  if (!hours.length) {
    renderEmpty(wrap, 'No hourly weather intervals', 'Hourly timeline data was not returned for this circuit and date.');
    return;
  }

  const rows = hours.map((h, i) => {
    const cond = f.conditions?.[i] || '—';
    const temp = f.airTemp?.[i] != null ? `${Number(f.airTemp[i]).toFixed(1)}°C` : 'N/A';
    const hum = f.humidity?.[i] != null ? `${Math.round(f.humidity[i])}%` : 'N/A';
    const wspd = f.windSpeed?.[i] != null ? `${Math.round(f.windSpeed[i])} km/h` : 'N/A';
    const wdir = f.windDirection?.[i] != null ? degToCompass(f.windDirection[i]) : '';
    const prob = f.rainProbability?.[i] != null ? `${f.rainProbability[i]}%` : 'N/A';
    const rain = f.precipitation?.[i] != null ? `${Number(f.precipitation[i]).toFixed(1)} mm` : 'N/A';

    return `
      <tr>
        <td class="mono" style="font-weight:600">${esc(h)}</td>
        <td>${esc(cond)}</td>
        <td class="mono num">${esc(temp)}</td>
        <td class="mono num">${esc(hum)}</td>
        <td class="mono num">${esc(wspd)}${wdir ? ` <span class="muted" style="font-size:var(--fs-xs)">${esc(wdir)}</span>` : ''}</td>
        <td class="mono num">${esc(prob)}</td>
        <td class="mono num">${esc(rain)}</td>
      </tr>
    `;
  }).join('');

  wrap.innerHTML = `
    <div class="table-wrap">
      <table class="table">
        <thead>
          <tr>
            <th>Time</th>
            <th>Condition</th>
            <th class="num">Air Temp</th>
            <th class="num">Humidity</th>
            <th class="num">Wind</th>
            <th class="num">Rain Prob</th>
            <th class="num">Rainfall</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

async function loadWeather() {
  const race = getSelectedRace();
  if (!race) return;

  const reqContext = {
    season: String(currentSeason),
    round: String(selectedRound ?? ''),
    sessionKey: String(selectedSessionKey || ''),
  };
  const reqId = weatherRequestTracker.next(reqContext);

  const coords = resolveCoords(race);
  if (!coords) {
    renderEmpty($('#weather-context-card'), 'Circuit coordinates unavailable', `No geographic coordinates found for ${race.circuit}.`);
    $('#weather-metrics-grid').innerHTML = '';
    destroyCharts();
    renderEmpty($('#weather-timeline-wrap'), 'Weather unavailable', 'Coordinates are required to query Open-Meteo.');
    return;
  }

  setLoadingSkeletons();

  try {
    const opts = {
      date: race.date || null,
      sessionKey: selectedSessionKey || null,
    };
    const { data, meta } = await api.getWeatherForecast(coords.lat, coords.lng, opts);
    if (!weatherRequestTracker.isCurrent(reqId, reqContext)) return;

    updateHeaderMeta(meta);
    renderContextBanner(race, coords, data, meta);
    renderMetricsGrid(data);
    renderCharts(data, race);
    renderTimelineTable(data, race);
  } catch (err) {
    if (!weatherRequestTracker.isCurrent(reqId, reqContext)) return;
    console.error('Weather Intelligence load error:', err);
    updateHeaderMeta({ source: 'error' });
    destroyCharts();
    renderError($('#weather-context-card'), err, loadWeather);
    $('#weather-metrics-grid').innerHTML = '';
    renderEmpty($('#weather-timeline-wrap'), 'Weather data unavailable', err?.message || 'Provider request failed.');
  }
}

async function loadSeasonData(season, preferredContext = null) {
  const seasonReqId = weatherSeasonTracker.next({ season: String(season) });
  currentSeason = season;
  setLoadingSkeletons();
  if (preferredContext) {
    updateSelectedRaceHeader(null, preferredContext);
  }

  try {
    const calRes = await api.getCalendar(season);
    if (!weatherSeasonTracker.isCurrent(seasonReqId, { season: String(season) })) return;

    races = calRes.data || [];

    if (!races.length) {
      updateSelectedRaceHeader(null, null);
      renderEmpty($('#weather-context-card'), `No races found for ${season}`, 'Try selecting another championship season.');
      $('#weather-metrics-grid').innerHTML = '';
      destroyCharts();
      renderEmpty($('#weather-timeline-wrap'), 'No circuit data', '');
      return;
    }

    const matched = findMatchingRace(races, preferredContext);
    const next = matched || races.find((r) => r.status === 'next') || races.find((r) => r.status === 'upcoming') || races[races.length - 1];
    selectedRound = next.round;
    updateSelectedRaceHeader(next);
    if (preferredContext) {
      syncUrlRaceContext(next);
    }

    const raceSel = $('#weather-race-select');
    if (raceSel) {
      raceSel.innerHTML = races.map((r) => `
        <option value="${esc(r.round)}" ${String(r.round) === String(selectedRound) ? 'selected' : ''}>
          R${esc(r.round)} · ${esc(r.name)} (${esc(r.date)})
        </option>
      `).join('');
    }

    // Fetch OpenF1 sessions independently for optional track temperature enrichment (never blocks Open-Meteo)
    openf1Sessions = [];
    try {
      const sessRes = await api.getLiveTimingSessions(season);
      if (!weatherSeasonTracker.isCurrent(seasonReqId, { season: String(season) })) return;
      if (Array.isArray(sessRes?.data)) {
        openf1Sessions = sessRes.data.filter((s) => String(s.year) === String(season));
      }
    } catch (e) {
      if (!weatherSeasonTracker.isCurrent(seasonReqId, { season: String(season) })) return;
      console.warn('OpenF1 session lookup skipped for weather track enrichment:', e);
    }

    syncSessionSelect(getSelectedRace());
    await loadWeather();
  } catch (err) {
    if (!weatherSeasonTracker.isCurrent(seasonReqId, { season: String(season) })) return;
    console.error('Failed to initialize weather calendar:', err);
    renderError($('#weather-context-card'), err, () => loadSeasonData(season));
    $('#weather-metrics-grid').innerHTML = '';
    destroyCharts();
    renderEmpty($('#weather-timeline-wrap'), 'Calendar unavailable', err?.message || 'Could not load Grand Prix schedule.');
  }
}

function bindEvents() {
  const seasonSel = $('#weather-season-select');
  const raceSel = $('#weather-race-select');
  const sessionSel = $('#weather-session-select');
  const refreshBtn = $('#btn-weather-refresh');

  seasonSel?.addEventListener('change', async () => {
    selectedSessionKey = '';
    store.set('season', seasonSel.value);
    const headerSel = $('#season-select');
    if (headerSel) headerSel.value = seasonSel.value;
    await loadSeasonData(seasonSel.value);
    const activeRace = getSelectedRace();
    if (activeRace) syncUrlRaceContext(activeRace);
  });

  raceSel?.addEventListener('change', async () => {
    selectedRound = raceSel.value;
    selectedSessionKey = '';
    const activeRace = getSelectedRace();
    updateSelectedRaceHeader(activeRace);
    syncUrlRaceContext(activeRace);
    syncSessionSelect(activeRace);
    await loadWeather();
  });

  sessionSel?.addEventListener('change', async () => {
    selectedSessionKey = sessionSel.value;
    await loadWeather();
  });

  refreshBtn?.addEventListener('click', async () => {
    const reqIdAtClick = weatherRequestTracker.currentId() + 1;
    refreshBtn.classList.add('loading');
    try {
      await loadWeather();
    } finally {
      if (weatherRequestTracker.currentId() <= reqIdAtClick) {
        refreshBtn.classList.remove('loading');
      }
    }
  });
}

export default async function init() {
  const urlContext = readUrlRaceContext();
  const seasonSel = $('#weather-season-select');
  let seasons = [2026, 2025, 2024, 2023];
  try {
    const res = await api.getSeasons();
    if (Array.isArray(res?.data) && res.data.length) seasons = res.data;
  } catch (_) {}

  if (urlContext?.season && seasons.map(String).includes(String(urlContext.season))) {
    currentSeason = +urlContext.season;
    store.set('season', currentSeason);
    const headerSel = $('#season-select');
    if (headerSel) headerSel.value = currentSeason;
  }

  if (!seasons.map(String).includes(String(currentSeason))) {
    currentSeason = seasons[0];
  }

  if (seasonSel) {
    seasonSel.innerHTML = seasons.map((y) => `<option value="${y}" ${String(y) === String(currentSeason) ? 'selected' : ''}>${y} Season</option>`).join('');
  }

  bindEvents();
  await loadSeasonData(currentSeason, urlContext);
}
