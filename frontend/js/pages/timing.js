/**
 * F1 PULSE — Phase 4: Live Timing & Race Control Center
 *
 * Implements:
 * - Session selection (Historical OpenF1 archive / Simulated broadcast sessions)
 * - Track status and live session summary banner (Laps, Elapsed, Track status, Weather)
 * - Broadcast Timing Tower:
 *   * Pos, No, Driver abbreviation, Constructor with livery accent
 *   * Lap, Last Lap, Sector 1, Sector 2, Sector 3 (Purple = Session Best, Green = Personal Best, Yellow = Slower)
 *   * Gap to leader, Interval to car ahead
 *   * Tyre compound badge, Tyre age, Pit count, Pit status
 *   * Interactive sorting (Pos, Driver, Gap, Last Lap) and search filter
 * - Sector session bests panel with motorsport timing conventions
 * - Driver tyre strategy panel (Current compound, tyre age, pit stops, previous stints)
 * - Real-time chronological Race Control incident feed with severity color tags
 * - Lap history table and Chart.js stint pace progression trace for inspected driver
 * - Manual refresh and graceful error handling
 */

import * as api from '../api.js';
import { teamOf } from '../api.js';
import { fmtLap } from '../data/model.js';
import { makeChart, lineChart, chartAxis, baseOptions } from '../components/charts.js';
import { $, $$, esc, icon, refreshIcons, sourcePill, renderError } from '../utils.js';

// State
let selectedSessionKey = 'sample_qatar_race';
let availableSessions = [];
let timingFeedData = null;
let currentMeta = null;
let selectedDriverCode = 'NOR';
let searchQuery = '';
let sortState = {
  column: 'position', // 'position' | 'driver' | 'gap' | 'lastLap'
  ascending: true,
};
let lapChartInstance = null;

// Controlled Polling State
let pollingTimer = null;
let isFetchingFeed = false;
const POLLING_INTERVAL_MS = 8000;

function getCurrentSessionStatus() {
  const s = availableSessions.find(x => String(x.sessionKey) === String(selectedSessionKey));
  return s?.status || 'Archived';
}

function isLiveSession() {
  return getCurrentSessionStatus().toLowerCase() === 'live';
}

function startPolling() {
  stopPolling();
  if (!isLiveSession()) return;

  pollingTimer = setInterval(async () => {
    if (document.hidden) return;
    if (isFetchingFeed) return;
    await loadTimingFeed({ silent: true });
  }, POLLING_INTERVAL_MS);
}

function stopPolling() {
  if (pollingTimer) {
    clearInterval(pollingTimer);
    pollingTimer = null;
  }
}

function handleVisibilityChange() {
  if (document.hidden) {
    stopPolling();
  } else {
    if (isLiveSession()) {
      loadTimingFeed({ silent: true });
      startPolling();
    }
  }
}

// ===========================================================================
// Helpers
// ===========================================================================
function sectorBadge(secStr, status) {
  if (!secStr || secStr === '—') return '<span class="muted">—</span>';
  const cls = status === 'purple' ? 'sector-tag--purple' : (status === 'green' ? 'sector-tag--green' : 'sector-tag--yellow');
  return `<span class="sector-tag ${cls}">${esc(secStr)}</span>`;
}

function tyreBadge(compound, age) {
  if (!compound || compound === '—') return '<span class="muted">—</span>';
  return `<span style="display:inline-flex;align-items:center;gap:6px"><span class="tyre-pill tyre-pill--${compound}">${compound}</span> <small class="mono muted">L${age || 0}</small></span>`;
}

// ===========================================================================
// Session Selector & Header
// ===========================================================================
async function initSessionSelector() {
  const sel = $('#timing-session-select');
  if (!sel) return;

  try {
    const { data: sessions } = await api.getLiveTimingSessions();
    availableSessions = sessions || [];

    if (availableSessions.length && !availableSessions.some(s => String(s.sessionKey) === String(selectedSessionKey))) {
      selectedSessionKey = availableSessions[0].sessionKey;
    }

    sel.innerHTML = availableSessions.map(s => `
      <option value="${s.sessionKey}" ${String(s.sessionKey) === String(selectedSessionKey) ? 'selected' : ''}>
        ${s.year} ${s.country || s.circuitName || ''} — ${s.sessionName} (${s.status || 'Archived'})
      </option>
    `).join('');

    sel.addEventListener('change', async () => {
      selectedSessionKey = sel.value;
      stopPolling();
      await loadTimingFeed({ silent: false });
      startPolling();
    });
  } catch (err) {
    console.error('Failed to load timing sessions', err);
  }
}

function updateHeaderMeta(meta) {
  const pillEl = $('#timing-source-pill');
  if (pillEl) pillEl.innerHTML = sourcePill(meta);

  const timeEl = $('#timing-updated-time');
  if (timeEl && meta?.fetchedAt) {
    const d = new Date(meta.fetchedAt);
    timeEl.textContent = `Updated ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
  }
}

// ===========================================================================
// Track Status & Session Summary Banner
// ===========================================================================
function renderSessionBanner(session) {
  if (!session) return;

  $('#timing-session-title').textContent = session.sessionName || 'Session Details';
  $('#timing-session-sub').textContent = `${session.circuitName || 'Formula 1 Circuit'} · Official session telemetry.`;

  const curLap = session.currentLap != null ? session.currentLap : '—';
  const totLaps = session.totalLaps != null ? session.totalLaps : 'N/A';
  $('#lap-counter').textContent = totLaps !== 'N/A' ? `${curLap} / ${totLaps}` : (curLap !== '—' ? `Lap ${curLap}` : 'N/A');
  $('#session-elapsed').textContent = session.elapsedTime || 'N/A';
  $('#fastest-lap-badge').textContent = (session.fastestDriver && session.fastestLapTime) ? `${session.fastestDriver} ${session.fastestLapTime}` : 'N/A';
  $('#air-temp-badge').textContent = session.airTemp != null ? `${session.airTemp}°C` : 'N/A';
  $('#track-temp-badge').textContent = session.trackTemp != null ? `${session.trackTemp}°C` : 'N/A';

  const statusPill = $('#track-status-pill');
  const statusText = $('#track-status-text');

  if (statusPill && statusText) {
    const rawStatus = (session.trackStatus || 'Unknown').trim();
    statusText.textContent = rawStatus.toUpperCase();
    statusPill.className = 'timing-status-badge';

    const sLower = rawStatus.toLowerCase();
    if (sLower.includes('green') || sLower.includes('clear')) {
      statusPill.classList.add('timing-status-badge--green');
    } else if (sLower.includes('yellow') || sLower.includes('vsc') || sLower.includes('safety car')) {
      statusPill.classList.add('timing-status-badge--yellow');
    } else if (sLower.includes('red')) {
      statusPill.classList.add('timing-status-badge--red');
    } else if (sLower.includes('chequered')) {
      statusPill.classList.add('timing-status-badge--chequered');
    } else {
      statusPill.classList.add('timing-status-badge--unknown');
    }
  }
}

// ===========================================================================
// Timing Tower Table (Sorting, Filtering, P1 Highlight, Sectors)
// ===========================================================================
function parseGapValue(gapStr, isLeader = false) {
  if (isLeader) return 0;
  if (!gapStr || typeof gapStr !== 'string') return 999999;
  const str = gapStr.trim().toUpperCase();
  if (str === 'LEADER' || str === '0' || str === '0.0' || str === '+0.000') return 0;
  if (str.includes('LAP')) {
    const lapMatch = str.match(/(\d+)\s*LAP/);
    const laps = lapMatch ? parseInt(lapMatch[1], 10) : 1;
    return 10000 + laps * 100;
  }
  if (str === 'OUT' || str === 'DNF' || str === 'RETIRED' || str === '—') return 999999;
  const match = str.match(/\+?([0-9.]+)/);
  if (match) {
    const val = parseFloat(match[1]);
    return Number.isNaN(val) ? 999999 : val;
  }
  return 999999;
}

function filterAndSortDrivers(drivers) {
  const q = searchQuery.trim().toLowerCase();
  let list = drivers.filter(d => {
    if (!q) return true;
    return (
      d.name.toLowerCase().includes(q) ||
      d.code.toLowerCase().includes(q) ||
      d.teamName.toLowerCase().includes(q) ||
      String(d.number).includes(q)
    );
  });

  const { column, ascending } = sortState;
  list.sort((a, b) => {
    let valA, valB;
    if (column === 'position') {
      valA = a.position;
      valB = b.position;
    } else if (column === 'driver') {
      valA = a.code;
      valB = b.code;
    } else if (column === 'gap') {
      valA = parseGapValue(a.gap, a.position === 1);
      valB = parseGapValue(b.gap, b.position === 1);
    } else if (column === 'lastLap') {
      valA = a.lastLapSec || 999;
      valB = b.lastLapSec || 999;
    } else {
      valA = a.position;
      valB = b.position;
    }

    if (valA < valB) return ascending ? -1 : 1;
    if (valA > valB) return ascending ? 1 : -1;
    return a.position - b.position;
  });

  return list;
}

function renderTimingTower(drivers) {
  const container = $('#timing-tower-container');
  if (!container) return;

  const filtered = filterAndSortDrivers(drivers);

  const sortIcon = (col) => {
    if (sortState.column !== col) return '';
    return icon(sortState.ascending ? 'chevron-up' : 'chevron-down', 'i-sm');
  };

  if (!filtered.length) {
    container.innerHTML = `
      <div class="state" style="padding:var(--sp-7)">
        ${icon('search-x')}
        <h3>No drivers found</h3>
        <p>No results matching “${esc(searchQuery)}”.</p>
      </div>
    `;
    refreshIcons();
    return;
  }

  container.innerHTML = `
    <table class="timing-table" aria-label="Formula 1 Broadcast Timing Tower">
      <thead>
        <tr>
          <th class="tc sortable" data-sort="position" style="width:50px">Pos ${sortIcon('position')}</th>
          <th class="tc" style="width:45px">No</th>
          <th class="tl sortable" data-sort="driver">Driver ${sortIcon('driver')}</th>
          <th class="tl">Constructor</th>
          <th class="tc" style="width:50px">Lap</th>
          <th class="sortable" data-sort="lastLap">Last Lap ${sortIcon('lastLap')}</th>
          <th class="tc" style="width:85px">S1</th>
          <th class="tc" style="width:85px">S2</th>
          <th class="tc" style="width:85px">S3</th>
          <th class="sortable" data-sort="gap">Gap ${sortIcon('gap')}</th>
          <th>Interval</th>
          <th class="tc" style="width:80px">Tyre</th>
          <th class="tc" style="width:50px">Stops</th>
          <th class="tc" style="width:90px">Status</th>
        </tr>
      </thead>
      <tbody>
        ${filtered.map(d => {
          const isP1 = d.position === 1;
          const isSelected = d.code === selectedDriverCode;
          const isRet = d.retired;

          return `
            <tr class="${isP1 ? 'is-leader' : ''} ${isSelected ? 'is-selected' : ''} ${isRet ? 'is-retired' : ''}" data-driver="${d.code}">
              <td class="tc mono" style="font-weight:700;${isP1 ? 'color:var(--red)' : ''}">${d.position}</td>
              <td class="tc mono muted">${d.number}</td>
              <td class="tl" style="font-weight:600">
                <span style="display:inline-flex;align-items:center;gap:6px">
                  <span class="team-bar" style="--team:${d.teamColor};height:18px"></span>
                  <strong>${d.code}</strong>
                  <span class="muted" style="font-weight:400;font-size:var(--fs-xs)">${esc(d.name.split(' ').pop())}</span>
                </span>
              </td>
              <td class="tl muted" style="font-size:var(--fs-xs)">${esc(d.teamName)}</td>
              <td class="tc mono">${d.lap}</td>
              <td class="mono font-bold" style="${isP1 ? 'color:#fff' : ''}">${d.lastLap}</td>
              <td class="tc">${sectorBadge(d.s1, d.s1Status)}</td>
              <td class="tc">${sectorBadge(d.s2, d.s2Status)}</td>
              <td class="tc">${sectorBadge(d.s3, d.s3Status)}</td>
              <td class="mono font-bold" style="font-size:var(--fs-xs)">${d.gap}</td>
              <td class="mono muted" style="font-size:var(--fs-xs)">${d.interval}</td>
              <td class="tc">${tyreBadge(d.compound, d.tyreAge)}</td>
              <td class="tc mono">${d.pitCount}</td>
              <td class="tc">
                ${d.inPit ? '<span class="pill pill--sample" style="font-size:10px;padding:1px 6px">PIT</span>' : (isRet ? '<span class="muted" style="font-size:var(--fs-xs)">OUT</span>' : '<span class="mono muted" style="font-size:var(--fs-xs)">TRACK</span>')}
              </td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;

  refreshIcons();

  // Attach row click to select driver
  $$('tbody tr', container).forEach(tr => {
    tr.addEventListener('click', () => {
      const code = tr.dataset.driver;
      if (code) {
        selectedDriverCode = code;
        updateSelectedDriverTelemetry();
        // Update table selection highlight
        $$('tbody tr', container).forEach(r => r.classList.toggle('is-selected', r.dataset.driver === code));
      }
    });
  });

  // Attach header sorting
  $$('th.sortable', container).forEach(th => {
    th.addEventListener('click', () => {
      const col = th.dataset.sort;
      if (sortState.column === col) {
        sortState.ascending = !sortState.ascending;
      } else {
        sortState.column = col;
        sortState.ascending = col === 'position' || col === 'driver';
      }
      renderTimingTower(drivers);
    });
  });
}

// ===========================================================================
// Sector Bests & Tyre Stint Strategy
// ===========================================================================
function renderSectorBests(sectorBest) {
  const container = $('#best-sectors-container');
  if (!container || !sectorBest) return;

  const items = [
    { name: 'Sector 1', data: sectorBest.s1 },
    { name: 'Sector 2', data: sectorBest.s2 },
    { name: 'Sector 3', data: sectorBest.s3 },
  ];

  container.innerHTML = items.map(item => {
    const hasData = item.data && item.data.time != null && item.data.time !== '' && item.data.time !== 'null';
    if (!hasData) {
      return `
        <div class="best-sector-cell">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <small class="muted">${item.name}</small>
          </div>
          <strong class="mono" style="font-size:var(--fs-lg);color:var(--text-muted);margin-top:2px">—</strong>
          <small style="color:var(--text-secondary);font-size:var(--fs-xs)">
            No benchmark recorded
          </small>
        </div>
      `;
    }
    return `
      <div class="best-sector-cell">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <small class="muted">${item.name}</small>
          <span class="sector-tag sector-tag--purple">PURPLE</span>
        </div>
        <strong class="mono" style="font-size:var(--fs-lg);color:var(--text-primary);margin-top:2px">${item.data.time}s</strong>
        <small style="display:flex;align-items:center;gap:4px;color:var(--text-secondary);font-size:var(--fs-xs)">
          <strong>${esc(item.data.driver || '—')}</strong>${item.data.team ? ` · ${esc(item.data.team)}` : ''}
        </small>
      </div>
    `;
  }).join('');
}

function renderDriverStrategy(driver) {
  const container = $('#selected-driver-strategy-box');
  const title = $('#selected-driver-tyre-title');
  if (!container || !driver) return;

  if (title) {
    title.textContent = `${driver.code || 'Driver'} Strategy & Stint Telemetry`;
  }

  const team = teamOf(driver.teamId);
  const compoundNames = { S: 'Soft', M: 'Medium', H: 'Hard', I: 'Intermediate', W: 'Wet' };
  const compoundLabel = compoundNames[driver.compound] || (driver.compound ? `${driver.compound} Compound` : 'Unknown Compound');
  const stintText = driver.tyreAge != null ? `Current Stint: ${driver.tyreAge} Laps` : 'Stint: N/A';
  const stopsText = driver.pitCount != null ? driver.pitCount : 'N/A';
  const statusText = driver.pitStatus ? esc(driver.pitStatus) : 'UNKNOWN';
  const compoundPill = driver.compound
    ? `<span class="tyre-pill tyre-pill--${driver.compound}" style="width:34px;height:34px;font-size:14px">${esc(driver.compound)}</span>`
    : `<span class="tyre-pill" style="width:34px;height:34px;font-size:14px;background:var(--surface-muted);color:var(--text-muted)">?</span>`;

  container.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:var(--sp-3)">
      <div style="display:flex;align-items:center;gap:var(--sp-3)">
        ${compoundPill}
        <div>
          <strong style="display:block;font-size:var(--fs-base)">${compoundLabel}</strong>
          <small class="muted font-mono">${stintText}</small>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:var(--sp-4);font-family:var(--font-mono);font-size:var(--fs-sm)">
        <div><small class="muted" style="display:block;font-size:var(--fs-xs)">STOPS</small><strong>${stopsText}</strong></div>
        <div><small class="muted" style="display:block;font-size:var(--fs-xs)">STATUS</small><strong style="${driver.inPit ? 'color:var(--warning)' : ''}">${statusText}</strong></div>
        <div><small class="muted" style="display:block;font-size:var(--fs-xs)">CONSTRUCTOR</small><strong style="color:${team.color}">${esc(driver.teamName || '—')}</strong></div>
      </div>
    </div>
  `;
}

// ===========================================================================
// Race Control Event Feed
// ===========================================================================
function renderRaceControl(events) {
  const feed = $('#race-control-feed');
  if (!feed) return;

  if (currentMeta?.note && currentMeta.note.toLowerCase().includes('race_control')) {
    feed.innerHTML = '<div class="muted" style="padding:var(--sp-4);font-size:var(--fs-sm)">Race control feed unavailable from provider.</div>';
    return;
  }

  if (!events || !events.length) {
    feed.innerHTML = '<div class="muted" style="padding:var(--sp-4);font-size:var(--fs-sm)">No race control incidents logged for this session.</div>';
    return;
  }

  feed.innerHTML = events.map(ev => `
    <div class="rc-event rc-event--${ev.severity || 'info'}">
      <div class="rc-event__head">
        <span>${esc(ev.time || '')} · LAP ${ev.lap != null ? esc(ev.lap) : '—'}</span>
        <span class="mono" style="font-weight:700">${esc(ev.flag || '')}</span>
      </div>
      <div class="rc-event__body">${esc(ev.message || '')}</div>
    </div>
  `).join('');
}

// ===========================================================================
// Lap History & Telemetry Trace
// ===========================================================================
async function updateSelectedDriverTelemetry() {
  const driver = timingFeedData?.drivers?.find(d => d.code === selectedDriverCode) || timingFeedData?.drivers?.[0];
  if (!driver) return;

  renderDriverStrategy(driver);

  // Sync select dropdown
  const lapSelect = $('#lap-driver-select');
  if (lapSelect && lapSelect.value !== driver.code) {
    lapSelect.value = driver.code;
  }

  // Fetch or generate lap history for this driver
  const sessionKeyParam = (selectedSessionKey && selectedSessionKey !== 'sample_qatar_race') ? selectedSessionKey : null;
  const { data: raceData } = await api.getDriverRace(driver.code, undefined, sessionKeyParam);
  const laps = raceData?.laps || [];

  // Update Lap count text
  $('#lap-table-count').textContent = `${laps.length} Laps Logged`;

  // Render Lap Table
  const tableWrap = $('#timing-lap-table-wrap');
  if (tableWrap) {
    tableWrap.innerHTML = `
      <table class="timing-table" style="font-size:var(--fs-xs)">
        <thead>
          <tr>
            <th class="tc">Lap</th>
            <th>Lap Time</th>
            <th class="tc">Tyre</th>
            <th class="tc">Age</th>
            <th class="tc">Status</th>
          </tr>
        </thead>
        <tbody>
          ${laps.slice().reverse().map(l => `
            <tr>
              <td class="tc mono font-bold">${l.lap}</td>
              <td class="mono">${l.time ? fmtLap(l.time) : '<span class="muted">PIT IN/OUT</span>'}</td>
              <td class="tc"><span class="tyre-pill tyre-pill--${l.compound}">${l.compound}</span></td>
              <td class="tc mono">${l.tyreAge}</td>
              <td class="tc">${l.pit ? '<span class="pill pill--sample" style="font-size:9px;padding:0 4px">PIT</span>' : '<span class="muted">CLEAN</span>'}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  // Render Clean Lap Pace Chart (excluding pit in/out laps)
  const canvas = $('#timing-lap-chart');
  if (canvas) {
    const validLaps = laps.map(l => l.pit ? null : l.time);
    const labels = laps.map(l => l.lap);
    const team = teamOf(driver.teamId);

    if (lapChartInstance) lapChartInstance.destroy();

    lapChartInstance = lineChart(canvas, {
      labels,
      datasets: [{
        label: `${driver.code} Lap Time`,
        data: validLaps,
        borderColor: team.color,
        borderWidth: 2,
        tension: 0.15,
        spanGaps: false, // Discontinuous trace across pit laps
        pointRadius: 0,
        pointHoverRadius: 5,
      }],
      options: {
        scales: {
          x: { ...chartAxis(), title: { display: true, text: 'Lap', color: '#6b7280' } },
          y: {
            ...chartAxis(),
            ticks: { callback: v => fmtLap(v) },
            title: { display: true, text: 'Lap Time', color: '#6b7280' },
          },
        },
      },
    });
  }
}

function initLapDriverSelect(drivers) {
  const sel = $('#lap-driver-select');
  if (!sel || !drivers) return;

  sel.innerHTML = drivers.map(d => `
    <option value="${d.code}" ${d.code === selectedDriverCode ? 'selected' : ''}>
      ${d.code} — ${d.name} (${d.teamName})
    </option>
  `).join('');

  sel.addEventListener('change', () => {
    selectedDriverCode = sel.value;
    updateSelectedDriverTelemetry();
    // Update tower selection
    $$('#timing-tower-container tbody tr').forEach(r => r.classList.toggle('is-selected', r.dataset.driver === selectedDriverCode));
  });
}

// ===========================================================================
// Main Loader Pipeline & Controlled Polling
// ===========================================================================
async function loadTimingFeed(opts = { silent: false }) {
  if (isFetchingFeed) return;
  isFetchingFeed = true;

  const towerWrap = $('#timing-tower-container');
  if (!opts.silent && towerWrap) {
    towerWrap.innerHTML = '<div class="skeleton" style="height:480px;border-radius:0"></div>';
  }

  try {
    const res = await api.getTimingFeed(selectedSessionKey);
    timingFeedData = res.data;
    currentMeta = res.meta;

    updateHeaderMeta(currentMeta);
    renderSessionBanner(timingFeedData.session);
    renderTimingTower(timingFeedData.drivers);
    renderSectorBests(timingFeedData.sectorBest);
    renderRaceControl(timingFeedData.raceControl);

    // If inspected driver is not present in this session, default to leader
    if (timingFeedData.drivers?.length) {
      if (!timingFeedData.drivers.some(d => d.code === selectedDriverCode)) {
        selectedDriverCode = timingFeedData.drivers[0].code;
      }
    }

    initLapDriverSelect(timingFeedData.drivers);
    await updateSelectedDriverTelemetry();

    // Start or stop live polling dynamically
    if (isLiveSession()) {
      if (!pollingTimer && !document.hidden) {
        startPolling();
      }
    } else {
      stopPolling();
    }
  } catch (err) {
    console.error('Failed to load live timing feed', err);
    updateHeaderMeta({ source: 'error' });
    stopPolling();
    if (towerWrap && !opts.silent) {
      renderError(towerWrap, err, () => loadTimingFeed({ silent: false }));
    }
  } finally {
    isFetchingFeed = false;
  }
}

function setupEventListeners() {
  // Manual refresh button
  $('#btn-manual-refresh')?.addEventListener('click', async () => {
    if (isFetchingFeed) return;
    const btn = $('#btn-manual-refresh');
    if (btn) btn.classList.add('loading');
    try {
      await loadTimingFeed({ silent: false });
    } finally {
      if (btn) btn.classList.remove('loading');
    }
  });

  // Search input filter
  $('#timing-search-input')?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    if (timingFeedData?.drivers) {
      renderTimingTower(timingFeedData.drivers);
    }
  });

  // Tab visibility changes: pause polling when hidden, resume when visible
  document.addEventListener('visibilitychange', handleVisibilityChange);

  // Unload cleanup: remove background intervals
  window.addEventListener('beforeunload', stopPolling);
  window.addEventListener('pagehide', stopPolling);
}

// ===========================================================================
// Default Export
// ===========================================================================
export default async function init() {
  await initSessionSelector();
  setupEventListeners();
  await loadTimingFeed({ silent: false });
}
