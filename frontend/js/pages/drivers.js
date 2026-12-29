/**
 * F1 PULSE — Phase 3: Driver Analytics & Performance Intelligence
 *
 * Implements:
 * - Multi-driver selection (up to 3 drivers, no duplicates)
 * - Deep driver performance overview (Position, Points, Wins, Podiums, Poles, Avg Finish, Best/Worst)
 * - Comprehensive driver profile with initials badge and team livery
 * - Normalized radar comparison chart + points & metric leader matrix
 * - Race-by-race finishing position & points trend analysis
 * - Representative clean lap pace trace, fuel-corrected consistency index, and sector breakdown
 * - Full sample/live Jolpica data integration, loading skeletons, error states, and responsive styling
 */

import * as api from '../api.js';
import { teamOf } from '../api.js';
import { getSeason } from '../components/header.js';
import { fmtLap } from '../data/model.js';
import { makeChart, lineChart, chartAxis, baseOptions, pairStyles } from '../components/charts.js';
import { createLatestRequestTracker } from '../data/sessionMatch.js';
import { $, $$, esc, icon, refreshIcons, countUp, sourcePill, renderError, store } from '../utils.js';

// State
let currentSeason = getSeason();
let allDrivers = [];
let selectedDrivers = []; // Array of Driver objects (up to 3)
let primaryDriver = null; // The main active driver
let raceTrendType = 'positions'; // 'positions' | 'points'

let radarChartInstance = null;
let raceTrendChartInstance = null;
let lapPaceChartInstance = null;
let driversAbortController = null;
const driversSeasonTracker = createLatestRequestTracker();
const driversUiTracker = createLatestRequestTracker();

// Cache for race results and telemetry to avoid redundant network hits
const driverResultsCache = new Map();
const driverTelemetryCache = new Map();

function destroyDriversCharts() {
  if (radarChartInstance) {
    radarChartInstance.destroy();
    radarChartInstance = null;
  }
  if (raceTrendChartInstance) {
    raceTrendChartInstance.destroy();
    raceTrendChartInstance = null;
  }
  if (lapPaceChartInstance) {
    lapPaceChartInstance.destroy();
    lapPaceChartInstance = null;
  }
  const radarLegend = $('#radar-chart-legend');
  const raceLegend = $('#race-trend-legend');
  const lapLegend = $('#lap-chart-legend');
  if (radarLegend) radarLegend.innerHTML = '';
  if (raceLegend) raceLegend.innerHTML = '';
  if (lapLegend) lapLegend.innerHTML = '';
}

async function fetchDriverResults(code, season = currentSeason, signal = undefined) {
  const key = `${code}_${season}`;
  if (!driverResultsCache.has(key)) {
    const res = await api.getDriverSeasonResults(code, season, { signal });
    driverResultsCache.set(key, res);
  }
  return driverResultsCache.get(key);
}

async function fetchDriverTelemetry(code, season = currentSeason, signal = undefined) {
  const key = `${code}_${season}`;
  if (!driverTelemetryCache.has(key)) {
    const res = await api.getDriverRace(code, season, null, { signal });
    driverTelemetryCache.set(key, res);
  }
  return driverTelemetryCache.get(key);
}

// ===========================================================================
// A. Season Selector & Header Meta
// ===========================================================================
async function setupSeasonSelector() {
  const sel = $('#drivers-season-select');
  if (!sel) return;

  try {
    const { data: seasons } = await api.getSeasons();
    const live = api.getMode() === 'live';

    sel.innerHTML = seasons.map((s) => {
      const locked = !live && s !== 2027 && s !== 2026;
      return `<option value="${s}" ${s === currentSeason ? 'selected' : ''} ${locked ? 'disabled' : ''}>${s} Season${locked ? ' (live mode only)' : ''}</option>`;
    }).join('');

    sel.addEventListener('change', () => {
      currentSeason = +sel.value;
      store.set('season', currentSeason);
      const headerSel = $('#season-select');
      if (headerSel) headerSel.value = currentSeason;
      driverResultsCache.clear();
      driverTelemetryCache.clear();
      selectedDrivers = [];
      primaryDriver = null;
      loadAllDrivers();
    });
  } catch (err) {
    console.error('Failed to load seasons in drivers page', err);
  }
}

function updateHeaderMeta(meta) {
  const pillEl = $('#drivers-source-pill');
  if (pillEl) pillEl.innerHTML = sourcePill(meta);

  const timeEl = $('#drivers-updated-time');
  if (timeEl && meta?.fetchedAt) {
    const d = new Date(meta.fetchedAt);
    timeEl.textContent = `Updated ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }
}

// ===========================================================================
// B. Multi-Driver Selection, Comparison Controls & Chips
// ===========================================================================
function renderDriverDropdowns(snapshot = { selected: selectedDrivers }) {
  const d1Select = $('#driver-1-select');
  const d2Select = $('#driver-2-select');
  if (!d1Select || !d2Select || !allDrivers.length) return;

  const buildOptions = (selectedCode) => {
    return allDrivers.map(d => {
      const posStr = d.position ? `P${d.position} ` : '';
      return `<option value="${d.code}" ${d.code === selectedCode ? 'selected' : ''}>${posStr}${esc(d.name)} (${d.code})</option>`;
    }).join('');
  };

  const code1 = snapshot.selected[0]?.code;
  const code2 = snapshot.selected[1]?.code;

  d1Select.innerHTML = buildOptions(code1);
  d2Select.innerHTML = buildOptions(code2);
}

let dropdownsInitialized = false;
function setupDriverDropdowns() {
  if (dropdownsInitialized) return;
  const d1Select = $('#driver-1-select');
  const d2Select = $('#driver-2-select');
  const swapBtn = $('#btn-swap-drivers');
  if (!d1Select && !d2Select && !swapBtn) return;
  dropdownsInitialized = true;

  if (d1Select) {
    d1Select.addEventListener('change', () => {
      const newCode = d1Select.value;
      if (!newCode || newCode === selectedDrivers[0]?.code) return;

      const newDriver = allDrivers.find(d => d.code === newCode);
      if (!newDriver) return;

      if (selectedDrivers[1] && newCode === selectedDrivers[1].code) {
        swapDrivers();
        return;
      }

      selectedDrivers[0] = newDriver;
      primaryDriver = newDriver;
      updateUI();
    });
  }

  if (d2Select) {
    d2Select.addEventListener('change', () => {
      const newCode = d2Select.value;
      if (!newCode || newCode === selectedDrivers[1]?.code) return;

      const newDriver = allDrivers.find(d => d.code === newCode);
      if (!newDriver) return;

      if (selectedDrivers[0] && newCode === selectedDrivers[0].code) {
        swapDrivers();
        return;
      }

      if (selectedDrivers.length >= 2) {
        selectedDrivers[1] = newDriver;
      } else {
        selectedDrivers.push(newDriver);
      }
      updateUI();
    });
  }

  if (swapBtn) {
    swapBtn.addEventListener('click', () => {
      swapDrivers();
    });
  }
}

function swapDrivers() {
  if (selectedDrivers.length < 2) return;
  const temp = selectedDrivers[0];
  selectedDrivers[0] = selectedDrivers[1];
  selectedDrivers[1] = temp;
  primaryDriver = selectedDrivers[0];
  updateUI();
}

function renderDriverChips(snapshot = { primary: primaryDriver, selected: selectedDrivers }) {
  const chipsContainer = $('#selected-driver-chips');
  if (!chipsContainer) return;

  chipsContainer.innerHTML = snapshot.selected.map((d) => {
    const team = teamOf(d.teamId);
    const isPrimary = d.code === snapshot.primary?.code;
    return `
      <div class="driver-chip ${isPrimary ? 'is-primary' : ''}" style="--team:${team.color}" data-code="${d.code}">
        <span class="mono">${d.code}</span>
        <span>${esc(d.lastName)}</span>
        ${snapshot.selected.length > 1 ? `<button class="driver-chip__remove" type="button" aria-label="Remove ${d.lastName}" data-remove="${d.code}">${icon('x', 'i-sm')}</button>` : ''}
      </div>
    `;
  }).join('');

  refreshIcons();

  // Attach chip events: click to set primary, remove button to remove
  $$('.driver-chip', chipsContainer).forEach((chip) => {
    chip.addEventListener('click', (e) => {
      if (e.target.closest('[data-remove]')) return;
      const code = chip.dataset.code;
      const match = selectedDrivers.find(d => d.code === code);
      if (match && match.code !== primaryDriver?.code) {
        selectedDrivers = [match, ...selectedDrivers.filter(d => d.code !== match.code)];
        primaryDriver = match;
        updateUI();
      }
    });
  });

  $$('[data-remove]', chipsContainer).forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const code = btn.dataset.remove;
      removeDriver(code);
    });
  });
}

function addDriver(code) {
  if (selectedDrivers.length >= 3) return;
  const match = allDrivers.find(d => d.code === code);
  if (!match || selectedDrivers.some(d => d.code === code)) return;

  selectedDrivers.push(match);
  updateUI();
}

function removeDriver(code) {
  if (selectedDrivers.length <= 1) return; // Keep at least one driver
  selectedDrivers = selectedDrivers.filter(d => d.code !== code);
  if (primaryDriver.code === code) {
    primaryDriver = selectedDrivers[0];
  }
  updateUI();
}

let searchInitialized = false;
function setupDriverSearch() {
  if (searchInitialized) return;
  const input = $('#driver-add-search');
  const dropdown = $('#driver-search-dropdown');
  if (!input || !dropdown) return;
  searchInitialized = true;

  const renderDropdown = () => {
    const query = input.value.trim().toLowerCase();
    const available = allDrivers.filter(d => !selectedDrivers.some(sel => sel.code === d.code));
    const filtered = available.filter(d => {
      const team = teamOf(d.teamId);
      return (
        d.name.toLowerCase().includes(query) ||
        d.code.toLowerCase().includes(query) ||
        team.name.toLowerCase().includes(query)
      );
    }).slice(0, 8);

    if (!filtered.length) {
      dropdown.innerHTML = `<div style="padding:10px 14px;color:var(--text-muted);font-size:var(--fs-xs)">${selectedDrivers.length >= 3 ? 'Max 3 drivers selected' : 'No matching drivers'}</div>`;
    } else {
      dropdown.innerHTML = filtered.map(d => {
        const team = teamOf(d.teamId);
        return `
          <div class="search-result" style="cursor:pointer;padding:8px 12px" data-add="${d.code}">
            <i class="team-dot" style="--team:${team.color}"></i>
            <strong>${esc(d.name)}</strong>
            <small class="mono">${d.code}</small>
            <span class="muted" style="margin-left:auto;font-size:var(--fs-xs)">${esc(team.short)}</span>
          </div>
        `;
      }).join('');
    }

    dropdown.classList.remove('hidden');

    // Attach click handlers
    $$('[data-add]', dropdown).forEach(item => {
      item.addEventListener('click', () => {
        addDriver(item.dataset.add);
        input.value = '';
        dropdown.classList.add('hidden');
      });
    });
  };

  input.addEventListener('focus', renderDropdown);
  input.addEventListener('input', renderDropdown);

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#driver-add-search') && !e.target.closest('#driver-search-dropdown')) {
      dropdown.classList.add('hidden');
    }
  });
}

// ===========================================================================
// C & D. Primary Driver Profile & Performance Overview
// ===========================================================================
async function renderDriverProfile(snapshot, reqId, reqContext, signal) {
  const container = $('#driver-hero-container');
  const driver = snapshot?.primary;
  if (!container || !driver) return;

  const team = teamOf(driver.teamId);
  const initials = driver.code || `${driver.firstName?.[0] || ''}${driver.lastName?.[0] || ''}`;

  // Fetch season results for finishing calculations
  let results = [];
  try {
    const resObj = await fetchDriverResults(driver.code, snapshot.season, signal);
    results = resObj?.data || [];
  } catch (err) {
    if (err?.isAborted) throw err;
  }
  if (reqId != null && !driversUiTracker.isCurrent(reqId, reqContext)) return;
  const resList = results || [];

  const finishes = resList.map(r => r.position).filter(p => p != null && Number.isFinite(p) && p > 0);
  const grids = resList.map(r => r.grid).filter(g => g != null && Number.isFinite(g) && g > 0);
  const totalStarts = resList.length;
  const classifiedFinishes = finishes.length;

  const avgFinish = classifiedFinishes > 0 ? (finishes.reduce((a, b) => a + b, 0) / classifiedFinishes).toFixed(1) : '–';
  const avgGrid = grids.length > 0 ? (grids.reduce((a, b) => a + b, 0) / grids.length).toFixed(1) : '–';
  const bestFinish = classifiedFinishes > 0 ? Math.min(...finishes) : '–';
  const worstFinish = classifiedFinishes > 0 ? Math.max(...finishes) : '–';

  // Nationality and DOB - never use fake fallback placeholders; show actual or em dash
  const nationality = driver.nationality ? esc(driver.nationality) : '—';
  const dob = driver.dob ? new Date(driver.dob).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '—';

  // Points per race should divide by actual race starts (total completed rounds contested)
  const ptsPerRace = (totalStarts > 0 && driver.points != null) ? (driver.points / totalStarts).toFixed(1) : '–';

  // Net positions gained: compare only when both average grid and average finish are computed
  const netGain = (avgGrid !== '–' && avgFinish !== '–') ? +(+avgGrid - +avgFinish).toFixed(1) : null;
  const netGainFormatted = netGain != null ? (netGain > 0 ? `+${netGain}` : `${netGain}`) : '–';

  // Podiums: official count if available, otherwise tally P1-P3 from completed race results
  const podiumsCount = driver.podiums != null
    ? driver.podiums
    : (totalStarts > 0 ? resList.filter(r => r.position != null && r.position >= 1 && r.position <= 3).length : null);
  const podiumsDisplay = podiumsCount != null ? `${podiumsCount}` : '—';

  const winsCount = driver.wins != null
    ? driver.wins
    : (totalStarts > 0 ? resList.filter(r => r.position === 1).length : 0);

  // Subtitles that distinguish actual 0 vs no completed starts
  const finishSubtitle = totalStarts > 0
    ? `${classifiedFinishes} classified of ${totalStarts} starts`
    : `No race starts in ${currentSeason}`;
  const ptsSubtitle = totalStarts > 0
    ? `Points / ${totalStarts} race starts`
    : `No race starts in ${currentSeason}`;
  const podiumsSubtitle = podiumsCount != null
    ? 'Top 3 finishes'
    : `No race starts in ${currentSeason}`;

  container.innerHTML = `
    <!-- Driver Spotlight Card -->
    <article class="card driver-card-primary" style="--team:${team.color}">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:var(--sp-4)">
        <div>
          <div style="display:flex;align-items:center;gap:8px">
            <span class="mono muted" style="font-size:var(--fs-sm);font-weight:700">#${driver.number || '–'}</span>
            <span class="pill" style="font-size:var(--fs-xs);padding:2px 8px;border-color:var(--team);color:var(--text-primary)">
              <i class="team-dot" style="--team:${team.color}"></i> ${esc(team.name)}
            </span>
          </div>
          <h2 style="font-size:clamp(1.6rem, 2.4vw, 2.2rem);margin-top:var(--sp-2);line-height:1.1">${esc(driver.name)}</h2>
          <p class="muted" style="font-size:var(--fs-sm);margin-top:4px">World Drivers' Championship Contender</p>
        </div>
        <div class="driver-badge-large" style="--team:${team.color}">${esc(initials)}</div>
      </div>

      <div class="driver-meta-grid">
        <div class="driver-meta-item">
          <small>Nationality</small>
          <strong>${nationality}</strong>
        </div>
        <div class="driver-meta-item">
          <small>Date of Birth</small>
          <strong>${dob}</strong>
        </div>
        <div class="driver-meta-item">
          <small>Best Finish</small>
          <strong>${bestFinish !== '–' ? `P${bestFinish}` : '—'}</strong>
        </div>
        <div class="driver-meta-item">
          <small>Worst Finish</small>
          <strong>${worstFinish !== '–' ? `P${worstFinish}` : '—'}</strong>
        </div>
      </div>
    </article>

    <!-- Key Metrics Ribbon -->
    <div class="driver-metrics-ribbon">
      <div class="metric-box">
        <small>${icon('trophy', 'i-sm')}Championship Rank</small>
        <strong>P${driver.position}</strong>
        <span class="muted" style="font-size:var(--fs-xs)">Official standing</span>
      </div>
      <div class="metric-box">
        <small>${icon('award', 'i-sm')}Season Points</small>
        <strong style="color:var(--text-primary)">${driver.points}</strong>
        <span class="muted" style="font-size:var(--fs-xs)">WDC Points tally</span>
      </div>
      <div class="metric-box">
        <small>${icon('flag', 'i-sm')}Grand Prix Wins</small>
        <strong>${winsCount}</strong>
        <span class="muted" style="font-size:var(--fs-xs)">Race victories</span>
      </div>
      <div class="metric-box">
        <small>${icon('podium', 'i-sm')}Podium Finishes</small>
        <strong>${podiumsDisplay}</strong>
        <span class="muted" style="font-size:var(--fs-xs)">${podiumsSubtitle}</span>
      </div>
      <div class="metric-box">
        <small>${icon('gauge', 'i-sm')}Avg Finish Position</small>
        <strong>${avgFinish !== '–' ? `P${avgFinish}` : '—'}</strong>
        <span class="muted" style="font-size:var(--fs-xs)">${finishSubtitle}</span>
      </div>
      <div class="metric-box">
        <small>${icon('timer', 'i-sm')}Avg Grid Position</small>
        <strong>${avgGrid !== '–' ? `P${avgGrid}` : '—'}</strong>
        <span class="muted" style="font-size:var(--fs-xs)">Qualifying benchmark</span>
      </div>
      <div class="metric-box">
        <small>${icon('zap', 'i-sm')}Net Positions Gained</small>
        <strong class="${netGain != null && netGain > 0 ? 'pos' : netGain != null && netGain < 0 ? 'neg' : ''}">
          ${netGainFormatted}
        </strong>
        <span class="muted" style="font-size:var(--fs-xs)">Grid to finish delta</span>
      </div>
      <div class="metric-box">
        <small>${icon('trending-up', 'i-sm')}Points Per Race</small>
        <strong>${ptsPerRace}</strong>
        <span class="muted" style="font-size:var(--fs-xs)">${ptsSubtitle}</span>
      </div>
    </div>
  `;

  refreshIcons();
  countUp(container);
}

// ===========================================================================
// E. Head-to-Head Comparison (Matrix Table & Radar Chart)
// ===========================================================================
async function renderComparisonSection(snapshot, reqId, reqContext, signal) {
  const matrixContainer = $('#comparison-matrix-container');
  const radarLegend = $('#radar-chart-legend');
  const radarCanvas = $('#driver-radar-chart');
  const driversList = snapshot?.selected || [];

  if (!matrixContainer || !driversList.length) return;

  // Gather stats for all selected drivers from the immutable snapshot
  const driverProfiles = await Promise.all(driversList.map(async (d) => {
    let results = [];
    try {
      const resObj = await fetchDriverResults(d.code, snapshot.season, signal);
      results = resObj?.data || [];
    } catch (err) {
      if (err?.isAborted) throw err;
    }
    const finishes = results.map(r => r.position).filter(p => p != null && Number.isFinite(p) && p > 0);
    const grids = results.map(r => r.grid).filter(g => g != null && Number.isFinite(g) && g > 0);
    const avgFinish = finishes.length ? +(finishes.reduce((a, b) => a + b, 0) / finishes.length).toFixed(2) : null;
    const avgGrid = grids.length ? +(grids.reduce((a, b) => a + b, 0) / grids.length).toFixed(2) : null;
    const podiumsCount = d.podiums != null
      ? d.podiums
      : (results.length > 0 ? results.filter(r => r.position != null && r.position >= 1 && r.position <= 3).length : null);
    
    // Optional telemetry for modeled consistency (never blocks comparison matrix if unavailable)
    let tel = null;
    try {
      const telObj = await fetchDriverTelemetry(d.code, snapshot.season, signal);
      tel = telObj?.data || null;
    } catch (err) {
      if (err?.isAborted) throw err;
    }

    return {
      driver: d,
      team: teamOf(d.teamId),
      points: d.points,
      wins: d.wins,
      podiums: podiumsCount,
      avgFinish,
      avgGrid,
      consistency: tel?.consistency != null ? tel.consistency : null,
      bestLap: tel?.fastestLap || null,
    };
  }));
  if (reqId != null && !driversUiTracker.isCurrent(reqId, reqContext)) return;

  // Define metrics rows for comparison
  const metrics = [
    { label: 'Championship Points', key: 'points', higherWins: true, fmt: v => v != null ? `${v}` : '—' },
    { label: 'Race Wins', key: 'wins', higherWins: true, fmt: v => v != null ? `${v}` : '—' },
    { label: 'Podiums', key: 'podiums', higherWins: true, fmt: v => v != null ? `${v}` : '—' },
    { label: 'Average Finish Position', key: 'avgFinish', higherWins: false, fmt: v => v != null ? `P${v}` : '—' },
    { label: 'Average Grid Position', key: 'avgGrid', higherWins: false, fmt: v => v != null ? `P${v}` : '—' },
    { label: 'Pace Variation (CV%)', key: 'consistency', higherWins: false, fmt: v => v != null ? `${v}%` : '—' },
  ];

  matrixContainer.innerHTML = `
    <table class="comparison-table" aria-label="Head to Head Driver Comparison Matrix">
      <thead>
        <tr>
          <th>Performance Metric</th>
          ${driverProfiles.map(p => `
            <th>
              <span style="display:inline-flex;align-items:center;gap:6px">
                <i class="team-dot" style="--team:${p.team.color}"></i> ${esc(p.driver.code)}
              </span>
            </th>
          `).join('')}
        </tr>
      </thead>
      <tbody>
        ${metrics.map(m => {
          const validProfiles = driverProfiles.filter(p => p[m.key] != null);
          const vals = validProfiles.map(p => p[m.key]);
          const hasMultiple = validProfiles.length > 1;
          const bestVal = vals.length ? (m.higherWins ? Math.max(...vals) : Math.min(...vals)) : null;

          return `
            <tr>
              <td><strong>${m.label}</strong></td>
              ${driverProfiles.map(p => {
                const val = p[m.key];
                const isLeader = hasMultiple && val != null && val === bestVal && vals.some(v => v !== bestVal);
                return `
                  <td class="${isLeader ? 'is-winner' : ''}">
                    ${m.fmt(val)} ${isLeader ? '★' : ''}
                  </td>
                `;
              }).join('')}
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;

  // Render Radar Chart Legend
  if (radarLegend) {
    radarLegend.innerHTML = driverProfiles.map(p => `
      <span class="chart-legend__item">
        <i class="chart-legend__swatch" style="--c:${p.team.color}"></i> ${esc(p.driver.code)}
      </span>
    `).join('');
  }

  // Normalize Radar Chart Data (0 - 100 Scale)
  const radarLabels = ['Points', 'Race Wins', 'Grid Position', 'Finish Pace'];
  
  // Normalization bounds
  const maxPts = Math.max(...driverProfiles.map(p => p.points || 0), 1);
  const maxWins = Math.max(...driverProfiles.map(p => p.wins || 0), 1);

  const radarDatasets = driverProfiles.map(p => {
    // Normalizations: 100 is perimeter (best), 0 is center
    const normPts = Math.min(100, Math.round(((p.points || 0) / maxPts) * 100));
    const normWins = Math.min(100, Math.round(((p.wins || 0) / maxWins) * 100));
    // Grid: P1 = 100%, P20 = 10%, no starts = 0
    const normGrid = p.avgGrid != null ? Math.max(10, Math.round(100 - (p.avgGrid - 1) * 4.73)) : 0;
    // Finish: P1 = 100%, P20 = 10%, no starts = 0
    const normFinish = p.avgFinish != null ? Math.max(10, Math.round(100 - (p.avgFinish - 1) * 4.73)) : 0;

    return {
      label: p.driver.code,
      data: [normPts, normWins, normGrid, normFinish],
      borderColor: p.team.color,
      backgroundColor: colorMix(p.team.color, 0.18),
      borderWidth: 2,
      pointBackgroundColor: p.team.color,
      pointRadius: 4,
      _raw: {
        points: p.points ?? '—',
        wins: p.wins ?? '—',
        avgGrid: p.avgGrid != null ? `P${p.avgGrid}` : '—',
        avgFinish: p.avgFinish != null ? `P${p.avgFinish}` : '—',
      },
    };
  });

  if (radarCanvas) {
    if (radarChartInstance) radarChartInstance.destroy();
    radarChartInstance = new window.Chart(radarCanvas, {
      type: 'radar',
      data: {
        labels: radarLabels,
        datasets: radarDatasets,
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const raw = ctx.dataset._raw;
                const idx = ctx.dataIndex;
                const key = ['points', 'wins', 'avgGrid', 'avgFinish'][idx];
                return ` ${ctx.dataset.label}: ${ctx.raw}/100 index (Actual: ${raw[key]})`;
              },
            },
          },
        },
        scales: {
          r: {
            angleLines: { color: 'rgba(255,255,255,0.08)' },
            grid: { color: 'rgba(255,255,255,0.06)' },
            pointLabels: {
              font: { family: '"Space Grotesk", sans-serif', size: 11, weight: '600' },
              color: '#9ca3af',
            },
            ticks: { display: false, maxTicksLimit: 5, backdropColor: 'transparent' },
            suggestedMin: 0,
            suggestedMax: 100,
          },
        },
      },
    });
  }
}

function colorMix(hex, alpha) {
  const n = parseInt(hex.replace('#', ''), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ===========================================================================
// F. Race Performance & Finishing Trend Chart
// ===========================================================================
async function renderRaceTrendChart(snapshot, reqId, reqContext, signal) {
  const canvas = $('#race-trend-chart');
  const legend = $('#race-trend-legend');
  const caption = $('#race-chart-caption');
  const chartBox = canvas?.closest('.chart-box');
  const driversList = snapshot?.selected || [];

  if (!canvas || !driversList.length) return;

  const resultsList = await Promise.all(driversList.map(async (d) => {
    try {
      return await fetchDriverResults(d.code, snapshot.season, signal);
    } catch (err) {
      if (err?.isAborted) throw err;
      return { data: [] };
    }
  }));
  if (reqId != null && !driversUiTracker.isCurrent(reqId, reqContext)) return;

  // Derive union of all completed rounds across all selected drivers (sorted numerically by round)
  const roundMap = new Map();
  resultsList.forEach(rl => {
    (rl?.data || []).forEach(r => {
      if (r && r.round != null && !roundMap.has(r.round)) {
        roundMap.set(r.round, r.raceName || `Round ${r.round}`);
      }
    });
  });
  const sortedRounds = Array.from(roundMap.keys()).sort((a, b) => a - b);
  const rounds = sortedRounds.map(r => `R${r}`);

  if (legend) {
    legend.innerHTML = driversList.map(d => {
      const team = teamOf(d.teamId);
      return `<span class="chart-legend__item"><i class="chart-legend__swatch" style="--c:${team.color}"></i> ${esc(d.name)}</span>`;
    }).join('');
  }

  const isPos = raceTrendType === 'positions';
  if (caption) {
    caption.textContent = isPos
      ? 'Official race finishing position per round (P1 at top; gaps indicate DNF / retirement).'
      : 'Points scored per round over the course of the championship season.';
  }

  let emptyMsgEl = chartBox?.querySelector('.chart-empty-message');

  if (sortedRounds.length === 0) {
    if (raceTrendChartInstance) {
      raceTrendChartInstance.destroy();
      raceTrendChartInstance = null;
    }
    canvas.style.display = 'none';
    if (!emptyMsgEl && chartBox) {
      emptyMsgEl = document.createElement('div');
      emptyMsgEl.className = 'chart-empty-message';
      emptyMsgEl.style.cssText = 'display:flex;align-items:center;justify-content:center;height:100%;color:var(--text-muted);font-size:var(--fs-sm);text-align:center;padding:var(--sp-4);';
      chartBox.appendChild(emptyMsgEl);
    }
    if (emptyMsgEl) {
      emptyMsgEl.textContent = `No completed race results available for the selected driver(s) in the ${currentSeason} season.`;
      emptyMsgEl.style.display = 'flex';
    }
    return;
  }

  if (emptyMsgEl) {
    emptyMsgEl.style.display = 'none';
  }
  canvas.style.display = 'block';

  const datasets = driversList.map((d, i) => {
    const team = teamOf(d.teamId);
    const res = resultsList[i]?.data || [];
    const resByRound = new Map();
    res.forEach(r => {
      if (r && r.round != null) resByRound.set(r.round, r);
    });

    // Map each round in sortedRounds to driver's result
    const dataVals = sortedRounds.map(roundNum => {
      const r = resByRound.get(roundNum);
      if (!r) return null; // Driver did not participate in this round
      if (isPos) {
        return r.position != null && Number.isFinite(r.position) ? r.position : null;
      }
      return r.points != null && Number.isFinite(r.points) ? r.points : 0;
    });

    const roundResults = sortedRounds.map(roundNum => resByRound.get(roundNum) || null);

    return {
      label: d.code,
      data: dataVals,
      borderColor: team.color,
      backgroundColor: team.color,
      borderWidth: 2.5,
      tension: 0.15,
      spanGaps: false, // DNF / DNS are gaps in line
      pointRadius: 4,
      pointHoverRadius: 6,
      _roundResults: roundResults,
    };
  });

  const chartOpts = baseOptions({
    scales: {
      x: {
        ...chartAxis(),
        title: { display: true, text: 'Championship Round', color: '#6b7280' },
      },
      y: {
        ...chartAxis(),
        reverse: isPos, // Reverse so P1 is top of chart
        min: isPos ? 1 : 0,
        suggestedMax: isPos ? 20 : 26,
        title: { display: true, text: isPos ? 'Finishing Position' : 'Points Scored', color: '#6b7280' },
        ticks: {
          callback: (v) => isPos ? (v >= 1 && Number.isInteger(v) ? `P${v}` : '') : `${v} pts`,
          stepSize: isPos ? 2 : 5,
        },
      },
    },
    plugins: {
      tooltip: {
        callbacks: {
          title: (items) => {
            const roundNum = sortedRounds[items[0].dataIndex];
            const raceName = roundMap.get(roundNum) || `Round ${roundNum}`;
            return `${raceName} (Round ${roundNum})`;
          },
          label: (ctx) => {
            const r = ctx.dataset._roundResults?.[ctx.dataIndex];
            if (isPos) {
              if (!r) return ` ${ctx.dataset.label}: Did not start (DNS)`;
              if (r.position == null) return ` ${ctx.dataset.label}: DNF (${r.status || 'Retired'})`;
              return ` ${ctx.dataset.label}: Finish P${r.position} (Started P${r.grid ?? '—'})`;
            }
            if (!r) return ` ${ctx.dataset.label}: 0 pts (DNS)`;
            const posLabel = r.position != null ? `P${r.position}` : (r.positionText || r.status || 'DNF');
            return ` ${ctx.dataset.label}: ${ctx.raw} pts (${posLabel})`;
          },
        },
      },
    },
  });

  if (raceTrendChartInstance) raceTrendChartInstance.destroy();
  raceTrendChartInstance = makeChart(canvas, {
    type: 'line',
    data: { labels: rounds, datasets },
    options: chartOpts,
  });
}

function setupRaceTrendTabs() {
  const tabPos = $('#race-tab-positions');
  const tabPts = $('#race-tab-points');

  tabPos?.addEventListener('click', () => {
    raceTrendType = 'positions';
    tabPos.setAttribute('aria-selected', 'true');
    tabPts.setAttribute('aria-selected', 'false');
    renderRaceTrendChart({ season: currentSeason, primary: primaryDriver, selected: [...selectedDrivers] });
  });

  tabPts?.addEventListener('click', () => {
    raceTrendType = 'points';
    tabPts.setAttribute('aria-selected', 'true');
    tabPos.setAttribute('aria-selected', 'false');
    renderRaceTrendChart({ season: currentSeason, primary: primaryDriver, selected: [...selectedDrivers] });
  });
}

// ===========================================================================
// G & H. Representative Lap Pace & Consistency Intelligence
// ===========================================================================
async function renderLapPaceSection(snapshot, reqId, reqContext, signal) {
  const metricsEl = $('#consistency-metrics-container');
  const paceTag = $('#pace-source-tag');
  const lapLegend = $('#lap-chart-legend');
  const lapCanvas = $('#lap-pace-chart');
  const pDriver = snapshot?.primary;
  const driversList = snapshot?.selected || [];

  if (!metricsEl || !pDriver) return;

  let primaryTel = null;
  let meta = { source: 'openf1' };
  try {
    const resObj = await fetchDriverTelemetry(pDriver.code, snapshot.season, signal);
    primaryTel = resObj?.data || null;
    meta = resObj?.meta || meta;
  } catch (err) {
    if (err?.isAborted) throw err;
  }
  if (reqId != null && !driversUiTracker.isCurrent(reqId, reqContext)) return;
  const primaryTeam = teamOf(pDriver.teamId);

  if (paceTag) {
    paceTag.innerHTML = sourcePill(meta);
  }

  // Sector time shares - rendered independently per sector
  const [s1, s2, s3] = Array.isArray(primaryTel?.sectorAverages) ? primaryTel.sectorAverages : [null, null, null];
  const avgLap = primaryTel?.averageLap;
  const bestLap = primaryTel?.fastestLap;
  const consistencyScore = primaryTel?.consistency != null ? primaryTel.consistency : '—';

  const renderSectorRow = (label, sVal) => {
    const isValidVal = typeof sVal === 'number' && Number.isFinite(sVal) && sVal > 0;
    const canRenderBar = isValidVal && typeof avgLap === 'number' && Number.isFinite(avgLap) && avgLap > 0;

    const barContent = canRenderBar
      ? `<i style="left:0;width:${Math.min(100, Math.max(0, (sVal / avgLap) * 100)).toFixed(1)}%;--team:${primaryTeam.color}"></i>`
      : '';

    const valContent = isValidVal
      ? `<span class="mono">${sVal.toFixed(3)}s</span>`
      : `<span class="mono muted">N/A</span>`;

    return `
      <div class="sector-row">
        <span class="mono muted">${label}</span>
        <span class="bar">${barContent}</span>
        ${valContent}
      </div>
    `;
  };

  const sectorMarkup = `
    <div style="margin-top:var(--sp-4)">
      <p class="muted" style="font-size:var(--fs-xs);margin-bottom:var(--sp-2)">Sector splits (Clean lap distribution):</p>
      <div class="sector-rows">
        ${renderSectorRow('S1', s1)}
        ${renderSectorRow('S2', s2)}
        ${renderSectorRow('S3', s3)}
      </div>
    </div>
  `;

  metricsEl.innerHTML = `
    <div class="consistency-stat-grid">
      <div class="metric-box">
        <small>${icon('gauge', 'i-sm')}Pace Variation (CV)</small>
        <strong style="color:var(--success)">${consistencyScore !== '—' ? `${consistencyScore}%` : '—'}</strong>
        <span class="muted" style="font-size:var(--fs-xs)">Coefficient of Variation (σ/μ) · Lower % = more consistent</span>
      </div>
      <div class="metric-box">
        <small>${icon('zap', 'i-sm')}Fastest Clean Lap</small>
        <strong>${fmtLap(bestLap)}</strong>
        <span class="muted" style="font-size:var(--fs-xs)">Best non-pit representative lap</span>
      </div>
      <div class="metric-box">
        <small>${icon('timer', 'i-sm')}Stint Average Pace</small>
        <strong>${fmtLap(avgLap)}</strong>
        <span class="muted" style="font-size:var(--fs-xs)">Mean over clean green-flag laps</span>
      </div>
    </div>
    ${sectorMarkup}
  `;

  // Multi-driver lap pace traces
  if (lapLegend) {
    lapLegend.innerHTML = driversList.map(d => {
      const team = teamOf(d.teamId);
      return `<span class="chart-legend__item"><i class="chart-legend__swatch" style="--c:${team.color}"></i> ${esc(d.code)}</span>`;
    }).join('');
  }

  const allTel = await Promise.all(driversList.map(async (d) => {
    try {
      return await fetchDriverTelemetry(d.code, snapshot.season, signal);
    } catch (err) {
      if (err?.isAborted) throw err;
      return { data: null };
    }
  }));
  if (reqId != null && !driversUiTracker.isCurrent(reqId, reqContext)) return;

  const maxLaps = Math.max(...allTel.map(t => t.data?.laps?.length || 0), 0);
  const lapBox = lapCanvas?.closest('.chart-box');
  let lapEmptyEl = lapBox?.querySelector('.chart-empty-message');

  if (!maxLaps || !allTel.some(t => (t.data?.laps || []).some(l => l?.time != null))) {
    if (lapPaceChartInstance) {
      lapPaceChartInstance.destroy();
      lapPaceChartInstance = null;
    }
    if (lapLegend) lapLegend.innerHTML = '';
    if (lapCanvas) lapCanvas.style.display = 'none';
    if (!lapEmptyEl && lapBox) {
      lapEmptyEl = document.createElement('div');
      lapEmptyEl.className = 'chart-empty-message';
      lapEmptyEl.style.cssText = 'display:flex;align-items:center;justify-content:center;height:100%;color:var(--text-muted);font-size:var(--fs-sm);text-align:center;padding:var(--sp-4);';
      lapBox.appendChild(lapEmptyEl);
    }
    if (lapEmptyEl) {
      lapEmptyEl.textContent = `No clean lap-by-lap pace telemetry available for the selected driver(s) in ${snapshot.season}.`;
      lapEmptyEl.style.display = 'flex';
    }
    refreshIcons();
    return;
  }

  if (lapEmptyEl) lapEmptyEl.style.display = 'none';
  if (lapCanvas) lapCanvas.style.display = 'block';

  const lapLabels = Array.from({ length: Math.max(maxLaps, 30) }, (_, i) => i + 1);

  const lapDatasets = driversList.map((d, idx) => {
    const team = teamOf(d.teamId);
    const laps = allTel[idx]?.data?.laps || [];
    return {
      label: d.code,
      data: laps.map(l => l.time), // pit laps are null and cleanly span gaps
      borderColor: team.color,
      borderWidth: 2,
      pointRadius: 0,
      pointHoverRadius: 4,
      spanGaps: false,
    };
  });

  if (lapCanvas) {
    if (lapPaceChartInstance) lapPaceChartInstance.destroy();
    lapPaceChartInstance = lineChart(lapCanvas, {
      labels: lapLabels,
      datasets: lapDatasets,
      options: {
        scales: {
          x: { ...chartAxis(), title: { display: true, text: 'Lap Number', color: '#6b7280' } },
          y: { ...chartAxis(), ticks: { callback: v => fmtLap(v) }, title: { display: true, text: 'Lap Time', color: '#6b7280' } },
        },
      },
    });
  }

  refreshIcons();
}

// ===========================================================================
// Master UI Sync (Latest-Request-Wins + AbortController)
// ===========================================================================
async function updateUI() {
  if (driversAbortController) {
    driversAbortController.abort();
  }
  driversAbortController = new AbortController();
  const { signal } = driversAbortController;

  const snapshot = {
    season: currentSeason,
    primary: primaryDriver,
    selected: [...selectedDrivers],
  };

  const reqContext = {
    season: String(snapshot.season),
    primary: String(snapshot.primary?.code || ''),
    selected: snapshot.selected.map((d) => d.code).join(','),
  };
  const reqId = driversUiTracker.next(reqContext);

  destroyDriversCharts();
  renderDriverChips(snapshot);
  renderDriverDropdowns(snapshot);
  if (!snapshot.primary) return;

  const settled = await Promise.allSettled([
    renderDriverProfile(snapshot, reqId, reqContext, signal),
    renderComparisonSection(snapshot, reqId, reqContext, signal),
    renderRaceTrendChart(snapshot, reqId, reqContext, signal),
    renderLapPaceSection(snapshot, reqId, reqContext, signal),
  ]);

  if (!driversUiTracker.isCurrent(reqId, reqContext)) return;
  for (const res of settled) {
    if (res.status === 'rejected' && !res.reason?.isAborted) {
      console.error('Failed to update driver analytics section:', res.reason);
    }
  }
}

async function loadAllDrivers() {
  const seasonCtx = { season: String(currentSeason) };
  const seasonReqId = driversSeasonTracker.next(seasonCtx);
  destroyDriversCharts();

  try {
    const res = await api.getDrivers(currentSeason);
    if (!driversSeasonTracker.isCurrent(seasonReqId, seasonCtx)) return;

    allDrivers = res.data || [];
    updateHeaderMeta(res.meta);

    // Initial default selection: Top 2 drivers for immediate comparison
    if (!selectedDrivers.length || !allDrivers.some(d => d.code === primaryDriver?.code)) {
      selectedDrivers = allDrivers.slice(0, 2);
      primaryDriver = selectedDrivers[0];
    }

    setupDriverSearch();
    setupDriverDropdowns();
    await updateUI();
  } catch (err) {
    if (err?.isAborted || !driversSeasonTracker.isCurrent(seasonReqId, seasonCtx)) return;
    console.error('Failed to load drivers', err);
    updateHeaderMeta({ source: 'error' });
    const container = $('#page-content');
    if (container) {
      renderError(container, err, () => loadAllDrivers());
    }
  }
}

// ===========================================================================
// Default Bootstrap Export
// ===========================================================================
export default async function init() {
  currentSeason = getSeason();
  await setupSeasonSelector();
  setupRaceTrendTabs();
  setupDriverDropdowns();
  await loadAllDrivers();
}
