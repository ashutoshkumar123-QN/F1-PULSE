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
import { createLatestRequestTracker } from '../data/sessionMatch.js';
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

// Controlled Polling & Latest-Request-Wins State
let pollingTimer = null;
let timingAbortController = null;
const timingRequestTracker = createLatestRequestTracker();
const POLLING_INTERVAL_MS = 8000;

// Countdown, Session State and Display Mode
let countdownTimer = null;
let showCompletedTelemetry = false;
let currentSessionState = 'live'; // 'live' | 'upcoming' | 'completed' | 'standby' | 'unavailable'

function getCurrentSession() {
  return availableSessions.find(x => String(x.sessionKey) === String(selectedSessionKey)) || null;
}

function hasValidDriverData(drivers) {
  if (!drivers || !Array.isArray(drivers) || drivers.length === 0) return false;
  return drivers.some(d => d && (d.position != null || d.lap != null || d.lastLapSec != null));
}

function resolveSessionState(session, feed) {
  if (!session && !feed) return 'unavailable';

  const status = (session?.status || feed?.session?.status || '').trim().toLowerCase();
  const dateStart = session?.dateStart || feed?.session?.dateStart;
  const dateEnd = session?.dateEnd || feed?.session?.dateEnd;
  const now = Date.now();
  const startMs = dateStart ? new Date(dateStart).getTime() : null;
  const endMs = dateEnd ? new Date(dateEnd).getTime() : null;

  const hasDrivers = hasValidDriverData(feed?.drivers);

  if (status === 'live') {
    return hasDrivers ? 'live' : 'standby';
  }
  if (status === 'upcoming') {
    return 'upcoming';
  }
  if (status === 'completed' || status === 'archived' || status === 'chequered flag' || status === 'finished') {
    return 'completed';
  }

  // Fall back to timestamp checks
  if (startMs && now < startMs) {
    return 'upcoming';
  }
  if (endMs && now > endMs) {
    return 'completed';
  }
  if (startMs && endMs && startMs <= now && now <= endMs) {
    return hasDrivers ? 'live' : 'standby';
  }
  if (startMs && now >= startMs && !endMs) {
    return 'completed';
  }

  if (hasDrivers) {
    return 'completed';
  }

  return 'unavailable';
}

function isLiveSession() {
  return currentSessionState === 'live' || currentSessionState === 'standby';
}

function stopCountdown() {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

function startCountdown(targetIso, onZeroCallback) {
  stopCountdown();
  if (!targetIso) return;

  const targetMs = new Date(targetIso).getTime();
  if (Number.isNaN(targetMs)) return;

  const updateDisplay = () => {
    const now = Date.now();
    const remainingMs = Math.max(0, targetMs - now);

    const totalSeconds = Math.floor(remainingMs / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    const dEl = $('#cd-days');
    const hEl = $('#cd-hours');
    const mEl = $('#cd-mins');
    const sEl = $('#cd-secs');

    if (dEl) dEl.textContent = String(days).padStart(2, '0');
    if (hEl) hEl.textContent = String(hours).padStart(2, '0');
    if (mEl) mEl.textContent = String(minutes).padStart(2, '0');
    if (sEl) sEl.textContent = String(seconds).padStart(2, '0');

    if (remainingMs <= 0) {
      stopCountdown();
      if (typeof onZeroCallback === 'function') {
        onZeroCallback();
      }
    }
  };

  updateDisplay();
  countdownTimer = setInterval(updateDisplay, 1000);
}

function fmtScheduledLocalTime(isoStr, tz, gmtOffset) {
  if (!isoStr) return 'TBA';
  try {
    const d = new Date(isoStr);
    const opts = { hour: '2-digit', minute: '2-digit', hour12: false };
    if (tz) {
      try {
        opts.timeZone = tz;
        const timeStr = new Intl.DateTimeFormat([], opts).format(d);
        return `${timeStr} (${tz})`;
      } catch {}
    }
    const timeStr = new Intl.DateTimeFormat([], opts).format(d);
    const offsetLabel = gmtOffset ? `UTC${gmtOffset}` : 'UTC';
    return `${timeStr} (${offsetLabel})`;
  } catch {
    return isoStr.includes('T') ? isoStr.split('T')[1].slice(0, 5) : isoStr;
  }
}

function fmtScheduledDate(isoStr, tz) {
  if (!isoStr) return 'TBA';
  try {
    const d = new Date(isoStr);
    const opts = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
    if (tz) {
      try { opts.timeZone = tz; } catch {}
    }
    return new Intl.DateTimeFormat([], opts).format(d);
  } catch {
    return isoStr.split('T')[0];
  }
}

function getUserLocalTime(isoStr) {
  if (!isoStr) return '';
  try {
    const d = new Date(isoStr);
    const dateStr = d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
    const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
    return `Your local time: ${dateStr}, ${timeStr}`;
  } catch {
    return '';
  }
}

function setTelemetrySectionsVisible(visible) {
  const sec2 = $('#timing-secondary-section');
  const sec3 = $('#lap-history-section');
  const searchWrap = $('#timing-search-input')?.closest('.standings-search');
  const towerHead = $('#timing-tower-section .section__head');

  if (sec2) sec2.style.display = visible ? '' : 'none';
  if (sec3) sec3.style.display = visible ? '' : 'none';
  if (searchWrap) searchWrap.style.display = visible ? '' : 'none';
  if (towerHead) {
    const heading = $('#tower-heading');
    const sub = $('#timing-tower-section .section__sub');
    if (heading) heading.textContent = visible ? 'Timing Tower' : 'Session Status & Countdown';
    if (sub) {
      sub.textContent = visible
        ? 'Real-time driver positions, sector splits, interval gaps, and tyre stint metrics.'
        : 'Official event schedule and real-time countdown to the next Grand Prix.';
    }
  }
}

function startPolling() {
  stopPolling();
  if (!isLiveSession()) return;

  pollingTimer = setInterval(async () => {
    if (document.hidden || !isLiveSession()) return;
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

function statusBadge(d) {
  const status = (d.pitStatus || '').toUpperCase();
  if (status === 'IN PIT' || d.inPit) {
    return '<span class="pill pill--sample" style="font-size:10px;padding:1px 6px">PIT</span>';
  }
  if (status === 'RETIRED' || d.retired) {
    return '<span class="muted" style="font-size:var(--fs-xs)">OUT</span>';
  }
  if (status === 'FINISHED') {
    return '<span class="pill" style="font-size:10px;padding:1px 6px;border-color:var(--border-subtle);color:var(--text-secondary)">FINISHED</span>';
  }
  if (status === 'ON TRACK') {
    return '<span class="mono muted" style="font-size:var(--fs-xs)">TRACK</span>';
  }
  return '<span class="mono muted" style="font-size:var(--fs-xs)">UNKNOWN</span>';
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
      showCompletedTelemetry = true;
      stopCountdown();
      stopPolling();

      // Immediately synchronize header to the selected session
      const selSession = getCurrentSession();
      if (selSession) {
        const initialState = selSession.status?.toLowerCase() === 'upcoming' ? 'upcoming' : 'completed';
        renderSessionBanner(selSession, null, initialState);
      }

      await loadTimingFeed({ silent: false });
      if (isLiveSession()) {
        startPolling();
      }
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
function renderSessionBanner(selectedSession, feedSession = null, state = 'live') {
  // Support legacy two-argument call: renderSessionBanner(session, state)
  if (typeof feedSession === 'string') {
    state = feedSession;
    feedSession = null;
  }
  if (!selectedSession && !feedSession) return;

  const sTitle = selectedSession?.sessionName || feedSession?.sessionName || 'Session Details';
  const cTitle = selectedSession?.circuitName || selectedSession?.circuitShort || feedSession?.circuitName || 'Formula 1 Circuit';
  const country = selectedSession?.country || feedSession?.country || '';

  const titleText = country ? `${country} — ${sTitle}` : sTitle;
  $('#timing-session-title').textContent = titleText;

  let subtitleContext = '';
  if (state === 'live') {
    subtitleContext = 'Official live broadcast telemetry.';
  } else if (state === 'upcoming') {
    subtitleContext = 'Scheduled championship event.';
  } else if (state === 'completed') {
    subtitleContext = 'Official session archive.';
  } else {
    subtitleContext = 'Session telemetry unavailable.';
  }
  $('#timing-session-sub').textContent = `${cTitle} · ${subtitleContext}`;

  const statusPill = $('#track-status-pill');
  const statusText = $('#track-status-text');
  const lastRecWrap = $('#last-recorded-lap-wrap');
  const lastRecEl = $('#last-recorded-lap');

  const setLastRecorded = (val) => {
    if (!lastRecWrap || !lastRecEl) return;
    if (val != null && !Number.isNaN(Number(val))) {
      lastRecWrap.hidden = false;
      lastRecEl.textContent = `Lap ${Number(val)}`;
    } else {
      lastRecWrap.hidden = true;
      lastRecEl.textContent = 'N/A';
    }
  };

  if (state === 'upcoming') {
    if (statusPill) {
      statusPill.className = 'timing-status-badge timing-status-badge--unknown';
      statusPill.innerHTML = '<span class="dot dot--idle"></span> <span id="track-status-text">UPCOMING SESSION</span>';
    }
    $('#lap-counter').textContent = '—';
    setLastRecorded(null);
    $('#session-elapsed').textContent = 'Not Started';
    $('#fastest-lap-badge').textContent = 'Pending';
    $('#air-temp-badge').textContent = '—';
    $('#track-temp-badge').textContent = '—';
    return;
  }

  if (state === 'completed') {
    if (statusPill) {
      statusPill.className = 'timing-status-badge timing-status-badge--chequered';
      statusPill.innerHTML = '<span class="dot"></span> <span id="track-status-text">SESSION COMPLETED</span>';
    }
    const session = feedSession || selectedSession || {};
    const scheduledRaw = session.scheduledLaps ?? session.totalLaps;
    const scheduled = (scheduledRaw != null && Number(scheduledRaw) > 0) ? Number(scheduledRaw) : null;
    const recordedRaw = session.lastRecordedLap ?? session.currentLap;
    const recorded = (recordedRaw != null && !Number.isNaN(Number(recordedRaw)) && Number(recordedRaw) > 0) ? Number(recordedRaw) : null;

    if (scheduled != null) {
      const cur = recorded != null ? Math.min(recorded, scheduled) : scheduled;
      $('#lap-counter').textContent = `${cur} / ${scheduled} Laps`;
    } else if (session.sessionType === 'Qualifying') {
      $('#lap-counter').textContent = 'Final';
    } else {
      $('#lap-counter').textContent = 'N/A';
    }
    setLastRecorded(recorded);
    $('#session-elapsed').textContent = session.elapsedTime || 'Finished';
    $('#fastest-lap-badge').textContent = (session.fastestDriver && session.fastestLapTime) ? `${session.fastestDriver} ${session.fastestLapTime}` : 'Recorded';
    $('#air-temp-badge').textContent = session.airTemp != null ? `${session.airTemp}°C` : '—';
    $('#track-temp-badge').textContent = session.trackTemp != null ? `${session.trackTemp}°C` : '—';
    return;
  }

  if (state === 'unavailable') {
    if (statusPill) {
      statusPill.className = 'timing-status-badge timing-status-badge--unknown';
      statusPill.innerHTML = '<span class="dot dot--idle"></span> <span id="track-status-text">DATA UNAVAILABLE</span>';
    }
    $('#lap-counter').textContent = '—';
    setLastRecorded(null);
    $('#session-elapsed').textContent = 'Unavailable';
    $('#fastest-lap-badge').textContent = '—';
    $('#air-temp-badge').textContent = '—';
    $('#track-temp-badge').textContent = '—';
    return;
  }

  // Live or Standby state
  const session = feedSession || selectedSession || {};
  const scheduledRaw = session.scheduledLaps ?? session.totalLaps;
  const scheduled = (scheduledRaw != null && Number(scheduledRaw) > 0) ? Number(scheduledRaw) : null;
  const recordedRaw = session.lastRecordedLap ?? session.currentLap;
  const recorded = (recordedRaw != null && !Number.isNaN(Number(recordedRaw)) && Number(recordedRaw) > 0) ? Number(recordedRaw) : null;
  const cur = (session.currentLap != null && !Number.isNaN(Number(session.currentLap))) ? Number(session.currentLap) : recorded;

  if (scheduled != null && cur != null) {
    $('#lap-counter').textContent = `Lap ${cur} / ${scheduled}`;
  } else if (scheduled != null) {
    $('#lap-counter').textContent = `${scheduled} Laps`;
  } else {
    $('#lap-counter').textContent = 'N/A';
  }
  setLastRecorded(recorded);
  $('#session-elapsed').textContent = session.elapsedTime || 'Live';
  $('#fastest-lap-badge').textContent = (session.fastestDriver && session.fastestLapTime) ? `${session.fastestDriver} ${session.fastestLapTime}` : 'N/A';
  $('#air-temp-badge').textContent = session.airTemp != null ? `${session.airTemp}°C` : 'N/A';
  $('#track-temp-badge').textContent = session.trackTemp != null ? `${session.trackTemp}°C` : 'N/A';

  if (statusPill && statusText) {
    const rawStatus = (session.trackStatus || 'Live').trim();
    statusText.textContent = rawStatus.toUpperCase();
    statusPill.className = 'timing-status-badge';

    const sLower = rawStatus.toLowerCase();
    if (sLower.includes('green') || sLower.includes('clear')) {
      statusPill.classList.add('timing-status-badge--green');
      statusPill.innerHTML = '<span class="dot dot--live"></span> <span id="track-status-text">GREEN FLAG</span>';
    } else if (sLower.includes('yellow') || sLower.includes('vsc') || sLower.includes('safety car')) {
      statusPill.classList.add('timing-status-badge--yellow');
      statusPill.innerHTML = '<span class="dot dot--live"></span> <span id="track-status-text">' + esc(rawStatus.toUpperCase()) + '</span>';
    } else if (sLower.includes('red')) {
      statusPill.classList.add('timing-status-badge--red');
      statusPill.innerHTML = '<span class="dot dot--live"></span> <span id="track-status-text">RED FLAG</span>';
    } else if (sLower.includes('chequered')) {
      statusPill.classList.add('timing-status-badge--chequered');
      statusPill.innerHTML = '<span class="dot"></span> <span id="track-status-text">CHEQUERED FLAG</span>';
    } else {
      statusPill.classList.add('timing-status-badge--green');
      statusPill.innerHTML = '<span class="dot dot--live"></span> <span id="track-status-text">LIVE SESSION</span>';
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

function renderTimingTower(drivers, options = {}) {
  const container = $('#timing-tower-container');
  if (!container) return;

  const filtered = filterAndSortDrivers(drivers);

  const sortIcon = (col) => {
    if (sortState.column !== col) return '';
    return icon(sortState.ascending ? 'chevron-up' : 'chevron-down', 'i-sm');
  };

  if (!filtered.length) {
    container.innerHTML = `
      ${options.bannerHtml || ''}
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
    ${options.bannerHtml || ''}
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
              <td class="tc mono" style="font-weight:700;${isP1 ? 'color:var(--red)' : ''}">${d.position != null ? d.position : '—'}</td>
              <td class="tc mono muted">${d.number != null ? d.number : '—'}</td>
              <td class="tl" style="font-weight:600">
                <span style="display:inline-flex;align-items:center;gap:6px">
                  <span class="team-bar" style="--team:${d.teamColor || '#808080'};height:18px"></span>
                  <strong>${esc(d.code || '—')}</strong>
                  <span class="muted" style="font-weight:400;font-size:var(--fs-xs)">${esc((d.name || '').split(' ').pop())}</span>
                </span>
              </td>
              <td class="tl muted" style="font-size:var(--fs-xs)">${esc(d.teamName || '—')}</td>
              <td class="tc mono">${d.lap != null ? d.lap : '—'}</td>
              <td class="mono font-bold" style="${isP1 ? 'color:#fff' : ''}">${d.lastLap || '—'}</td>
              <td class="tc">${sectorBadge(d.s1, d.s1Status)}</td>
              <td class="tc">${sectorBadge(d.s2, d.s2Status)}</td>
              <td class="tc">${sectorBadge(d.s3, d.s3Status)}</td>
              <td class="mono font-bold" style="font-size:var(--fs-xs)">${d.gap || '—'}</td>
              <td class="mono muted" style="font-size:var(--fs-xs)">${d.interval || '—'}</td>
              <td class="tc">${tyreBadge(d.compound, d.tyreAge)}</td>
              <td class="tc mono">${d.pitCount != null ? d.pitCount : '—'}</td>
              <td class="tc">
                ${statusBadge(d)}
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
      renderTimingTower(drivers, options);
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
              <td class="tc mono">${l.tyreAge != null ? esc(l.tyreAge) : 'N/A'}</td>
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
// Empty State & Countdown Renderers
// ===========================================================================
async function resolveUpcomingTarget(selectedSession) {
  // If selected session itself has a future dateStart, use it
  if (selectedSession?.dateStart && new Date(selectedSession.dateStart).getTime() > Date.now()) {
    let raceName = selectedSession.sessionName === 'Race'
      ? `${selectedSession.year || 2026} ${selectedSession.country || selectedSession.circuitName || ''} Grand Prix`
      : `${selectedSession.year || 2026} ${selectedSession.country || ''} — ${selectedSession.sessionName}`;
    if (raceName.toLowerCase().includes('united arab emirates')) {
      raceName = `${selectedSession.year || 2026} Abu Dhabi Grand Prix`;
    }
    return {
      name: raceName,
      circuit: selectedSession.circuitName || 'Formula 1 Circuit',
      country: selectedSession.country || '',
      raceDate: selectedSession.dateStart,
      timezone: selectedSession.country?.toLowerCase().includes('emirates') ? 'Asia/Dubai' : null,
      gmtOffset: selectedSession.gmtOffset || null,
    };
  }

  // Otherwise retrieve next race from calendar API
  try {
    const res = await api.getNextRace();
    if (res?.data?.raceDate) {
      return {
        name: res.data.name,
        circuit: res.data.circuit,
        country: res.data.country,
        raceDate: res.data.raceDate,
        timezone: res.data.timezone || null,
        gmtOffset: null,
      };
    }
  } catch (e) {
    console.warn('Could not fetch next race schedule', e);
  }
  return null;
}

async function renderUpcomingState(selectedSession, feed) {
  stopCountdown();
  const container = $('#timing-tower-container');
  if (!container) return;

  const target = await resolveUpcomingTarget(selectedSession);
  if (!target || !target.raceDate) {
    renderScheduleUnavailable();
    return;
  }

  const formattedDate = fmtScheduledDate(target.raceDate, target.timezone);
  const scheduledTime = fmtScheduledLocalTime(target.raceDate, target.timezone, target.gmtOffset);
  const localFootnote = getUserLocalTime(target.raceDate);

  container.innerHTML = `
    <div class="timing-empty-state">
      <div class="timing-empty-state__badge">
        <span class="dot dot--idle"></span> NO LIVE RACE SESSION
      </div>
      <p class="timing-empty-state__tagline">The grid is quiet. The next race is approaching.</p>

      <div class="timing-empty-card">
        <div class="timing-empty-card__meta">
          <span class="section__eyebrow" style="margin-bottom:2px">NEXT RACE</span>
          <h2 class="timing-empty-card__title">${esc(target.name)}</h2>
          <div class="timing-empty-card__details">
            <span>${icon('map-pin', 'i-sm')} ${esc(target.circuit)}${target.country ? ` · ${esc(target.country)}` : ''}</span>
            <span>${icon('calendar', 'i-sm')} ${esc(formattedDate)}</span>
            <span>${icon('clock', 'i-sm')} Scheduled: <strong>${esc(scheduledTime)}</strong></span>
          </div>
        </div>

        <div class="timing-countdown-wrap">
          <span class="timing-countdown-label">RACE STARTS IN</span>
          <div class="timing-countdown-grid" id="race-countdown-timer" role="timer" aria-live="polite">
            <div class="timing-countdown-block">
              <span class="timing-countdown-val" id="cd-days">00</span>
              <span class="timing-countdown-unit">DAYS</span>
            </div>
            <span class="timing-countdown-colon">:</span>
            <div class="timing-countdown-block">
              <span class="timing-countdown-val" id="cd-hours">00</span>
              <span class="timing-countdown-unit">HOURS</span>
            </div>
            <span class="timing-countdown-colon">:</span>
            <div class="timing-countdown-block">
              <span class="timing-countdown-val" id="cd-mins">00</span>
              <span class="timing-countdown-unit">MINUTES</span>
            </div>
            <span class="timing-countdown-colon">:</span>
            <div class="timing-countdown-block">
              <span class="timing-countdown-val" id="cd-secs">00</span>
              <span class="timing-countdown-unit">SECONDS</span>
            </div>
          </div>
          ${localFootnote ? `<p class="timing-countdown-footnote">${esc(localFootnote)}</p>` : ''}
        </div>

        <div class="timing-empty-actions">
          <button class="btn btn--secondary btn--sm" id="btn-recheck-countdown">
            ${icon('refresh-cw', 'i-sm')} Recheck Track Status
          </button>
          <a href="../index.html" class="btn btn--ghost btn--sm">
            ${icon('calendar', 'i-sm')} View 2026 Race Calendar
          </a>
        </div>
      </div>
    </div>
  `;
  refreshIcons();

  $('#btn-recheck-countdown')?.addEventListener('click', async () => {
    await loadTimingFeed({ silent: false });
  });

  startCountdown(target.raceDate, async () => {
    await loadTimingFeed({ silent: false });
  });
}

async function renderCompletedState(selectedSession, feed) {
  stopCountdown();
  const container = $('#timing-tower-container');
  if (!container) return;

  // Retrieve next upcoming race
  let nextRace = null;
  try {
    const res = await api.getNextRace();
    if (res?.data?.raceDate && new Date(res.data.raceDate).getTime() > Date.now()) {
      nextRace = res.data;
    }
  } catch (e) {
    console.warn('Failed to retrieve next race for completed state', e);
  }

  const hasTelemetry = hasValidDriverData(feed?.drivers);

  let nextRaceMarkup = '';
  if (nextRace && nextRace.raceDate) {
    const formattedDate = fmtScheduledDate(nextRace.raceDate, nextRace.timezone);
    const scheduledTime = fmtScheduledLocalTime(nextRace.raceDate, nextRace.timezone);
    const localFootnote = getUserLocalTime(nextRace.raceDate);

    nextRaceMarkup = `
      <div class="timing-empty-card">
        <div class="timing-empty-card__meta">
          <span class="section__eyebrow" style="margin-bottom:2px">NEXT GRAND PRIX</span>
          <h2 class="timing-empty-card__title">${esc(nextRace.name)}</h2>
          <div class="timing-empty-card__details">
            <span>${icon('map-pin', 'i-sm')} ${esc(nextRace.circuit)}${nextRace.country ? ` · ${esc(nextRace.country)}` : ''}</span>
            <span>${icon('calendar', 'i-sm')} ${esc(formattedDate)}</span>
            <span>${icon('clock', 'i-sm')} Scheduled: <strong>${esc(scheduledTime)}</strong></span>
          </div>
        </div>

        <div class="timing-countdown-wrap">
          <span class="timing-countdown-label">RACE STARTS IN</span>
          <div class="timing-countdown-grid" id="race-countdown-timer" role="timer" aria-live="polite">
            <div class="timing-countdown-block">
              <span class="timing-countdown-val" id="cd-days">00</span>
              <span class="timing-countdown-unit">DAYS</span>
            </div>
            <span class="timing-countdown-colon">:</span>
            <div class="timing-countdown-block">
              <span class="timing-countdown-val" id="cd-hours">00</span>
              <span class="timing-countdown-unit">HOURS</span>
            </div>
            <span class="timing-countdown-colon">:</span>
            <div class="timing-countdown-block">
              <span class="timing-countdown-val" id="cd-mins">00</span>
              <span class="timing-countdown-unit">MINUTES</span>
            </div>
            <span class="timing-countdown-colon">:</span>
            <div class="timing-countdown-block">
              <span class="timing-countdown-val" id="cd-secs">00</span>
              <span class="timing-countdown-unit">SECONDS</span>
            </div>
          </div>
          ${localFootnote ? `<p class="timing-countdown-footnote">${esc(localFootnote)}</p>` : ''}
        </div>

        <div class="timing-empty-actions">
          ${hasTelemetry ? `
            <button class="btn btn--secondary btn--sm" id="btn-toggle-telemetry">
              ${icon('bar-chart-2', 'i-sm')} View Completed Race Telemetry
            </button>
          ` : ''}
          <a href="drivers.html" class="btn btn--ghost btn--sm">
            ${icon('user-round', 'i-sm')} View Driver Analytics & Results
          </a>
        </div>
      </div>
    `;
  } else {
    nextRaceMarkup = `
      <div class="timing-empty-card">
        <p class="muted">Upcoming race schedule is currently updating.</p>
        <div class="timing-empty-actions">
          ${hasTelemetry ? `
            <button class="btn btn--secondary btn--sm" id="btn-toggle-telemetry">
              ${icon('bar-chart-2', 'i-sm')} View Completed Race Telemetry
            </button>
          ` : ''}
          <a href="drivers.html" class="btn btn--ghost btn--sm">
            ${icon('user-round', 'i-sm')} View Driver Analytics & Results
          </a>
        </div>
      </div>
    `;
  }

  container.innerHTML = `
    <div class="timing-empty-state">
      <div class="timing-empty-state__badge timing-empty-state__badge--completed">
        ${icon('flag', 'i-sm')} RACE SESSION COMPLETED
      </div>
      <p class="timing-empty-state__tagline">This race has finished. Get ready for the next Grand Prix.</p>
      ${nextRaceMarkup}
    </div>
  `;
  refreshIcons();

  $('#btn-toggle-telemetry')?.addEventListener('click', () => {
    showCompletedTelemetry = true;
    loadTimingFeed({ silent: false });
  });

  if (nextRace?.raceDate) {
    startCountdown(nextRace.raceDate, async () => {
      await loadTimingFeed({ silent: false });
    });
  }
}

function renderScheduleUnavailable(selectedSession = null) {
  stopCountdown();
  setTelemetrySectionsVisible(false);
  const container = $('#timing-tower-container');
  if (!container) return;

  const sName = selectedSession?.sessionName || 'Upcoming race';

  container.innerHTML = `
    <div class="timing-empty-state">
      <div class="timing-empty-state__badge timing-empty-state__badge--alert">
        ${icon('alert-circle', 'i-sm')} RACE SCHEDULE UNAVAILABLE
      </div>
      <p class="timing-empty-state__tagline" style="margin-top:var(--sp-4);font-weight:500;color:var(--text-primary)">
        We couldn't retrieve the upcoming race schedule for ${esc(sName)}.
      </p>
      <p class="muted" style="font-size:var(--fs-xs);margin-top:4px">
        The upstream calendar provider may be temporarily undergoing maintenance.
      </p>
      <div class="timing-empty-actions" style="margin-top:var(--sp-6)">
        <button class="btn btn--secondary btn--sm" id="btn-retry-schedule">
          ${icon('refresh-cw', 'i-sm')} Try Again
        </button>
        <a href="../index.html" class="btn btn--ghost btn--sm">
          ${icon('home', 'i-sm')} Return to Overview
        </a>
      </div>
    </div>
  `;
  refreshIcons();

  $('#btn-retry-schedule')?.addEventListener('click', async () => {
    await loadTimingFeed({ silent: false });
  });
}

async function renderSessionUnavailable(selectedSession, errorMsg = '') {
  stopCountdown();
  setTelemetrySectionsVisible(false);
  const container = $('#timing-tower-container');
  if (!container) return;

  const sName = selectedSession?.sessionName || 'Selected session';
  const cName = selectedSession?.circuitName || selectedSession?.country || 'Formula 1 Grand Prix';

  // Decoupled: attempt next race retrieval independently
  let nextRaceCard = '';
  try {
    const res = await api.getNextRace();
    if (res?.data?.raceDate && new Date(res.data.raceDate).getTime() > Date.now()) {
      const nr = res.data;
      const formattedDate = fmtScheduledDate(nr.raceDate, nr.timezone);
      const scheduledTime = fmtScheduledLocalTime(nr.raceDate, nr.timezone);
      nextRaceCard = `
        <div class="timing-empty-card" style="margin-top:var(--sp-6)">
          <div class="timing-empty-card__meta">
            <span class="section__eyebrow" style="margin-bottom:2px">NEXT GRAND PRIX</span>
            <h3 class="timing-empty-card__title">${esc(nr.name)}</h3>
            <div class="timing-empty-card__details">
              <span>${icon('map-pin', 'i-sm')} ${esc(nr.circuit)}${nr.country ? ` · ${esc(nr.country)}` : ''}</span>
              <span>${icon('calendar', 'i-sm')} ${esc(formattedDate)}</span>
              <span>${icon('clock', 'i-sm')} Scheduled: <strong>${esc(scheduledTime)}</strong></span>
            </div>
          </div>
          <div class="timing-countdown-wrap">
            <span class="timing-countdown-label">STARTS IN</span>
            <div class="timing-countdown-grid" id="race-countdown-timer" role="timer" aria-live="polite">
              <div class="timing-countdown-block"><span class="timing-countdown-val" id="cd-days">00</span><span class="timing-countdown-unit">DAYS</span></div>
              <span class="timing-countdown-colon">:</span>
              <div class="timing-countdown-block"><span class="timing-countdown-val" id="cd-hours">00</span><span class="timing-countdown-unit">HOURS</span></div>
              <span class="timing-countdown-colon">:</span>
              <div class="timing-countdown-block"><span class="timing-countdown-val" id="cd-mins">00</span><span class="timing-countdown-unit">MINUTES</span></div>
              <span class="timing-countdown-colon">:</span>
              <div class="timing-countdown-block"><span class="timing-countdown-val" id="cd-secs">00</span><span class="timing-countdown-unit">SECONDS</span></div>
            </div>
          </div>
        </div>
      `;
      startCountdown(nr.raceDate);
    }
  } catch (e) {
    console.warn('Independent next-race schedule fetch in unavailable state failed:', e);
  }

  container.innerHTML = `
    <div class="timing-empty-state">
      <div class="timing-empty-state__badge timing-empty-state__badge--alert">
        ${icon('alert-circle', 'i-sm')} SESSION DATA UNAVAILABLE
      </div>
      <p class="timing-empty-state__tagline" style="margin-top:var(--sp-4);font-weight:500;color:var(--text-primary)">
        Unable to retrieve telemetry or results for ${esc(sName)} at ${esc(cName)}.
      </p>
      <p class="muted" style="font-size:var(--fs-xs);margin-top:4px">
        ${esc(errorMsg || 'The upstream telemetry provider did not return data for this session identifier.')}
      </p>
      <div class="timing-empty-actions" style="margin-top:var(--sp-6)">
        <button class="btn btn--secondary btn--sm" id="btn-retry-session">
          ${icon('refresh-cw', 'i-sm')} Try Again
        </button>
        <a href="standings.html" class="btn btn--ghost btn--sm">
          ${icon('award', 'i-sm')} View Standings
        </a>
      </div>
      ${nextRaceCard}
    </div>
  `;
  refreshIcons();

  $('#btn-retry-session')?.addEventListener('click', async () => {
    await loadTimingFeed({ silent: false });
  });
}

function renderStandbyState(selectedSession, feed) {
  stopCountdown();
  setTelemetrySectionsVisible(false);
  const container = $('#timing-tower-container');
  if (!container) return;

  container.innerHTML = `
    <div class="timing-empty-state">
      <div class="timing-empty-state__badge">
        <span class="dot dot--live"></span> RACE SESSION STARTING SOON
      </div>
      <p class="timing-empty-state__tagline">
        The session is underway or starting shortly. Waiting for driver telemetry to appear on track.
      </p>
      <div class="timing-empty-actions" style="margin-top:var(--sp-6)">
        <button class="btn btn--secondary btn--sm" id="btn-recheck-standby">
          ${icon('refresh-cw', 'i-sm')} Check Telemetry Stream
        </button>
      </div>
    </div>
  `;
  refreshIcons();

  $('#btn-recheck-standby')?.addEventListener('click', async () => {
    await loadTimingFeed({ silent: false });
  });
}

// ===========================================================================
// Main Loader Pipeline & Controlled Polling
// ===========================================================================
async function loadTimingFeed(opts = { silent: false }) {
  if (timingAbortController) {
    timingAbortController.abort();
  }
  timingAbortController = new AbortController();
  const { signal } = timingAbortController;

  const selectedSession = getCurrentSession();
  const reqContext = {
    sessionKey: String(selectedSessionKey || ''),
    meetingKey: String(selectedSession?.meetingKey ?? ''),
    season: String(selectedSession?.year ?? ''),
  };
  const reqId = timingRequestTracker.next(reqContext);

  const towerWrap = $('#timing-tower-container');
  if (!opts.silent && towerWrap) {
    towerWrap.innerHTML = '<div class="skeleton" style="height:480px;border-radius:0"></div>';
  }

  try {
    const res = await api.getTimingFeed(selectedSessionKey, { signal });
    if (!timingRequestTracker.isCurrent(reqId, reqContext)) return;

    timingFeedData = res.data;
    currentMeta = res.meta;

    updateHeaderMeta(currentMeta);

    currentSessionState = resolveSessionState(selectedSession, timingFeedData);
    renderSessionBanner(selectedSession, timingFeedData?.session, currentSessionState);

    if (currentSessionState === 'live') {
      stopCountdown();
      setTelemetrySectionsVisible(true);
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
      if (!timingRequestTracker.isCurrent(reqId, reqContext)) return;

      if (!pollingTimer && !document.hidden) {
        startPolling();
      }
    } else if (currentSessionState === 'standby') {
      stopCountdown();
      renderStandbyState(selectedSession, timingFeedData);
      if (!pollingTimer && !document.hidden) {
        startPolling();
      }
    } else if (currentSessionState === 'upcoming') {
      stopPolling();
      setTelemetrySectionsVisible(false);
      await renderUpcomingState(selectedSession, timingFeedData);
    } else if (currentSessionState === 'completed') {
      stopPolling();
      if (hasValidDriverData(timingFeedData?.drivers)) {
        setTelemetrySectionsVisible(true);
        const sType = selectedSession?.sessionType || timingFeedData?.session?.sessionType || 'Session';
        renderTimingTower(timingFeedData.drivers, {
          bannerHtml: `
            <div style="background:var(--bg-secondary);border-bottom:1px solid var(--border-soft);padding:var(--sp-3) var(--sp-5);display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:var(--sp-2)">
              <div style="display:flex;align-items:center;gap:var(--sp-2)">
                <span class="timing-status-badge timing-status-badge--chequered" style="padding:2px 8px;font-size:10px">ARCHIVED CLASSIFICATION</span>
                <span class="muted" style="font-size:var(--fs-xs)">Official session classification for ${esc(selectedSession?.sessionName || timingFeedData?.session?.sessionName || sType)}</span>
              </div>
            </div>
          `
        });
        renderSectorBests(timingFeedData.sectorBest);
        renderRaceControl(timingFeedData.raceControl);

        if (timingFeedData.drivers?.length) {
          if (!timingFeedData.drivers.some(d => d.code === selectedDriverCode)) {
            selectedDriverCode = timingFeedData.drivers[0].code;
          }
        }

        initLapDriverSelect(timingFeedData.drivers);
        await updateSelectedDriverTelemetry();
        if (!timingRequestTracker.isCurrent(reqId, reqContext)) return;
      } else {
        setTelemetrySectionsVisible(false);
        await renderCompletedState(selectedSession, timingFeedData);
      }
    } else {
      // unavailable state
      stopPolling();
      stopCountdown();
      await renderSessionUnavailable(selectedSession);
    }
  } catch (err) {
    if (err?.isAborted || !timingRequestTracker.isCurrent(reqId, reqContext)) return;
    console.error('Failed to load live timing feed', err);
    updateHeaderMeta({ source: 'error' });
    stopPolling();
    stopCountdown();

    const isUpcoming = selectedSession?.status?.toLowerCase() === 'upcoming' ||
      (selectedSession?.dateStart && new Date(selectedSession.dateStart).getTime() > Date.now());

    if (isUpcoming) {
      currentSessionState = 'upcoming';
      renderSessionBanner(selectedSession, null, 'upcoming');
      setTelemetrySectionsVisible(false);
      await renderUpcomingState(selectedSession, null);
    } else {
      currentSessionState = 'unavailable';
      renderSessionBanner(selectedSession, null, 'unavailable');
      setTelemetrySectionsVisible(false);
      await renderSessionUnavailable(selectedSession, err?.message);
    }
  }
}

function setupEventListeners() {
  // Manual refresh button
  $('#btn-manual-refresh')?.addEventListener('click', async () => {
    const reqIdAtClick = timingRequestTracker.currentId() + 1;
    const btn = $('#btn-manual-refresh');
    if (btn) btn.classList.add('loading');
    try {
      await loadTimingFeed({ silent: false });
    } finally {
      if (btn && timingRequestTracker.currentId() <= reqIdAtClick) {
        btn.classList.remove('loading');
      }
    }
  });

  // Search input filter
  $('#timing-search-input')?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    if (timingFeedData?.drivers && currentSessionState === 'live') {
      renderTimingTower(timingFeedData.drivers);
    }
  });

  // Tab visibility changes: pause polling when hidden, resume when visible
  document.addEventListener('visibilitychange', handleVisibilityChange);

  // Unload cleanup: remove background intervals
  window.addEventListener('beforeunload', () => {
    stopPolling();
    stopCountdown();
  });
  window.addEventListener('pagehide', () => {
    stopPolling();
    stopCountdown();
  });
}

// ===========================================================================
// Default Export
// ===========================================================================
export default async function init() {
  await initSessionSelector();
  setupEventListeners();
  await loadTimingFeed({ silent: false });
}
