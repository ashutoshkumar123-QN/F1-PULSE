/**
 * F1 PULSE — Phase 3: Strategy Lab
 *
 * Implements:
 * - Season, Grand Prix, Session, and Focus Driver selectors with date/locality matching
 * - Actual Race Strategy Timeline & Driver Stint/Pit Breakdown
 * - Pit-Stop Pattern Comparison (0-stop, 1-stop, 2-stop, 3-stop) & Pit Chart
 * - Strictly Factual Race Strategy Insights
 * - Independent Interactive Strategy Simulator (1–4 strategies, add/remove stops,
 *   optional pace assumptions, documented formula, Chart.js pace & race time comparison)
 */

import * as api from '../api.js';
import { getSeason } from '../components/header.js';
import { makeChart, chartAxis, baseOptions } from '../components/charts.js';
import { fmtLap } from '../data/model.js';
import { matchSessionsForRace as matchSessionsForEvent, verifySessionBelongsToRace, createLatestRequestTracker, pickDefaultRace } from '../data/sessionMatch.js';
import { $, esc, icon, refreshIcons, sourcePill, renderError, renderEmpty, store, countryFlag } from '../utils.js';

const COMPOUND_COLORS = {
  S: '#ef4444',
  M: '#facc15',
  H: '#e5e7eb',
  I: '#22c55e',
  W: '#3b82f6',
  '?': '#9ca3af',
};

const COMPOUND_NAMES = {
  S: 'Soft',
  M: 'Medium',
  H: 'Hard',
  I: 'Intermediate',
  W: 'Wet',
  '?': 'Unavailable',
};

const SIM_COLORS = ['#e10600', '#3b82f6', '#22c55e', '#f97316'];

// State — Historical / Live Strategy
let currentSeason = getSeason();
let races = [];
let selectedRound = null;
let openf1Sessions = [];
let selectedSessionKey = '';
let currentStrategyData = null;
let currentMeta = null;
let selectedDriverCode = 'VER';
let timelineMode = 'focus'; // 'focus' | 'all'
const strategyRequestTracker = createLatestRequestTracker();
const strategySeasonTracker = createLatestRequestTracker();
let strategyAbortController = null;
let countdownTimer = null;

// Chart.js instances
let pitsChartInstance = null;
let simPaceChartInstance = null;
let simTimeChartInstance = null;
let simDeltaChartInstance = null;

// Circuit profiles (from reference Strategy Lab catalog) for realistic simulator defaults
const CIRCUIT_PROFILES = {
  lusail: { raceLaps: 57, pitLossSec: 24.5, baseLapSec: 84.4 },
  'yas marina': { raceLaps: 58, pitLossSec: 21.8, baseLapSec: 87.2 },
  'las vegas': { raceLaps: 50, pitLossSec: 21.2, baseLapSec: 95.8 },
  sakhir: { raceLaps: 57, pitLossSec: 23.2, baseLapSec: 93.4 },
  bahrain: { raceLaps: 57, pitLossSec: 23.2, baseLapSec: 93.4 },
  silverstone: { raceLaps: 52, pitLossSec: 20.5, baseLapSec: 89.6 },
  melbourne: { raceLaps: 58, pitLossSec: 20.8, baseLapSec: 80.5 },
  'albert park': { raceLaps: 58, pitLossSec: 20.8, baseLapSec: 80.5 },
  monza: { raceLaps: 53, pitLossSec: 24.0, baseLapSec: 82.1 },
  spa: { raceLaps: 44, pitLossSec: 22.8, baseLapSec: 106.4 },
  suzuka: { raceLaps: 53, pitLossSec: 22.5, baseLapSec: 93.2 },
  interlagos: { raceLaps: 71, pitLossSec: 21.4, baseLapSec: 72.8 },
};

function findCircuitProfile(circuitName, country = '') {
  const candidates = [circuitName, country].filter(Boolean).map((s) => String(s).toLowerCase().trim());
  for (const cand of candidates) {
    for (const [key, prof] of Object.entries(CIRCUIT_PROFILES)) {
      if (cand.includes(key) || key.includes(cand)) return prof;
    }
  }
  return null;
}

function syncSimulatorToCircuit(circuitName, country = '', raceLapsOverride = null) {
  const prof = findCircuitProfile(circuitName, country);
  const raceLaps = raceLapsOverride || prof?.raceLaps || simGlobal.raceLaps;
  const pitLossSec = prof?.pitLossSec ?? simGlobal.pitLossSec;
  const baseLapSec = prof?.baseLapSec ?? simGlobal.baseLapSec;

  simGlobal.raceLaps = raceLaps;
  simGlobal.pitLossSec = pitLossSec;
  if ($('#sim-race-laps')) $('#sim-race-laps').value = raceLaps;
  if ($('#sim-pit-loss')) $('#sim-pit-loss').value = pitLossSec;
  if (prof && $('#sim-base-lap') && $('#sim-base-lap').value.trim() !== '') {
    simGlobal.baseLapSec = baseLapSec;
    $('#sim-base-lap').value = baseLapSec;
  }

  // Keep pit laps strictly inside 1..raceLaps-1 when switching circuit distances
  simStrategies.forEach((s) => {
    const n = s.stops.length;
    s.stops.forEach((st, idx) => {
      if (st.lap >= raceLaps) {
        st.lap = Math.max(1, Math.round(((idx + 1) / (n + 1)) * raceLaps));
      }
    });
  });
  renderSimulatorBuilder();
}

// State — Interactive Simulator (independent of historical dataset availability)
let simGlobal = {
  raceLaps: 57,
  pitLossSec: 22.0,
  baseLapSec: 85.0,
  fuelEffectPerLap: 0.035,
};

function defaultStrategiesConfig() {
  return [
    {
      name: 'Strategy A · 1-Stop (M → H)',
      startingCompound: 'M',
      stops: [{ lap: 25, compound: 'H' }],
    },
    {
      name: 'Strategy B · 2-Stop (S → M → H)',
      startingCompound: 'S',
      stops: [
        { lap: 15, compound: 'M' },
        { lap: 36, compound: 'H' },
      ],
    },
  ];
}

let simStrategies = defaultStrategiesConfig();
let lastSimResponse = null;

function stopStrategyCountdown() {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

function startStrategyCountdown(targetIso, onZeroCallback) {
  stopStrategyCountdown();
  if (!targetIso) return;

  const targetMs = new Date(targetIso).getTime();
  if (Number.isNaN(targetMs)) return;

  const updateTick = () => {
    const remainingMs = Math.max(0, targetMs - Date.now());
    const totalSeconds = Math.floor(remainingMs / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    const dEl = $('#strat-cd-days');
    const hEl = $('#strat-cd-hours');
    const mEl = $('#strat-cd-mins');
    const sEl = $('#strat-cd-secs');

    if (dEl) dEl.textContent = String(days).padStart(2, '0');
    if (hEl) hEl.textContent = String(hours).padStart(2, '0');
    if (mEl) mEl.textContent = String(minutes).padStart(2, '0');
    if (sEl) sEl.textContent = String(seconds).padStart(2, '0');

    if (remainingMs <= 0) {
      stopStrategyCountdown();
      if (typeof onZeroCallback === 'function') {
        onZeroCallback();
      }
    }
  };

  updateTick();
  countdownTimer = setInterval(updateTick, 1000);
}

function fmtEventDateTime(isoStr, tz, gmtOffset) {
  if (!isoStr) return 'Unavailable';
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return 'Unavailable';
    const dateOpts = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' };
    const timeOpts = { hour: '2-digit', minute: '2-digit', hour12: false };
    if (tz) {
      try {
        const dStr = new Intl.DateTimeFormat([], { ...dateOpts, timeZone: tz }).format(d);
        const tStr = new Intl.DateTimeFormat([], { ...timeOpts, timeZone: tz }).format(d);
        return `${dStr} · ${tStr} (${tz})`;
      } catch (_) {}
    }
    if (gmtOffset) {
      // Shift UTC by gmtOffset (+04:00 or -05:00) for accurate event-local wall clock
      const match = String(gmtOffset).match(/^([+-]?)(\d{2}):(\d{2})/);
      if (match) {
        const sign = match[1] === '-' ? -1 : 1;
        const offsetMs = sign * (parseInt(match[2], 10) * 60 + parseInt(match[3], 10)) * 60000;
        const local = new Date(d.getTime() + offsetMs);
        const dStr = new Intl.DateTimeFormat([], { ...dateOpts, timeZone: 'UTC' }).format(local);
        const tStr = new Intl.DateTimeFormat([], { ...timeOpts, timeZone: 'UTC' }).format(local);
        return `${dStr} · ${tStr} (UTC${match[1] || '+'}${match[2]}:${match[3]})`;
      }
    }
    const dStr = new Intl.DateTimeFormat([], { ...dateOpts, timeZone: 'UTC' }).format(d);
    const tStr = new Intl.DateTimeFormat([], { ...timeOpts, timeZone: 'UTC' }).format(d);
    return `${dStr} · ${tStr} UTC`;
  } catch {
    return 'Unavailable';
  }
}

function fmtUserLocalTime(isoStr) {
  if (!isoStr) return '';
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    const dateStr = d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
    const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
    return `Your local time: ${dateStr}, ${timeStr}`;
  } catch {
    return '';
  }
}

function resolveStrategySessionState(data, sessionObj, race) {
  const dateStart = data?.dateStart || sessionObj?.dateStart || (race?.date && race?.raw?.time ? `${race.date}T${race.raw.time}` : null);
  const dateEnd = data?.dateEnd || sessionObj?.dateEnd || null;
  const gmtOffset = data?.gmtOffset || sessionObj?.gmtOffset || null;
  const tz = race?.timezone || null;

  const startMs = dateStart ? new Date(dateStart).getTime() : NaN;
  const endMs = dateEnd ? new Date(dateEnd).getTime() : NaN;
  const now = Date.now();

  let state = 'unavailable';
  if (!Number.isNaN(startMs)) {
    if (now < startMs) {
      state = 'upcoming';
    } else if (!Number.isNaN(endMs) && now <= endMs) {
      state = 'live';
    } else if (!Number.isNaN(endMs) && now > endMs) {
      state = 'completed';
    } else {
      // No end timestamp: if started > 4h ago treat as completed, else live
      state = (now - startMs) > 4 * 3600 * 1000 ? 'completed' : 'live';
    }
  } else if (data?.status) {
    const st = data.status.toLowerCase();
    if (st === 'completed' || st === 'archived') state = 'completed';
    else if (st === 'live') state = 'live';
    else if (st === 'upcoming') state = 'upcoming';
  } else if (
    race?.status === 'completed'
    || (sessionObj?.year && Number(sessionObj.year) < new Date().getUTCFullYear())
  ) {
    state = 'completed';
  }

  return { state, dateStart, dateEnd, gmtOffset, tz };
}

function destroyHistoricalCharts() {
  if (pitsChartInstance) {
    pitsChartInstance.destroy();
    pitsChartInstance = null;
  }
}

function destroySimCharts() {
  if (simPaceChartInstance) {
    simPaceChartInstance.destroy();
    simPaceChartInstance = null;
  }
  if (simTimeChartInstance) {
    simTimeChartInstance.destroy();
    simTimeChartInstance = null;
  }
  if (simDeltaChartInstance) {
    simDeltaChartInstance.destroy();
    simDeltaChartInstance = null;
  }
}

function updateHeaderMeta(meta) {
  const pill = $('#strategy-source-pill');
  if (pill) pill.innerHTML = sourcePill(meta);

  const timeEl = $('#strategy-updated-time');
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
  const meetingKey = params.get('meetingKey');
  const sessionKey = params.get('sessionKey');
  const circuit = params.get('circuit');
  const country = params.get('country');
  if (!season && !round && !race && !meetingKey && !sessionKey && !circuit && !country) return null;
  return { season, round, race, meetingKey, sessionKey, circuit, country };
}

function findMatchingRace(raceList, ctx) {
  if (!ctx || !Array.isArray(raceList) || !raceList.length) return null;
  if (ctx.round != null && ctx.round !== '') {
    const byRound = raceList.find((r) => String(r.round) === String(ctx.round));
    if (byRound) return byRound;
  }
  if (ctx.meetingKey != null && ctx.meetingKey !== '') {
    const byMeeting = raceList.find((r) => String(r.meetingKey) === String(ctx.meetingKey));
    if (byMeeting) return byMeeting;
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
  const titleEl = $('#strategy-page-title');
  const indicatorEl = $('#strategy-selected-race-indicator');
  const rName = race?.name || fallbackCtx?.race;
  const rRound = race?.round ?? fallbackCtx?.round;
  const rCountry = race?.country || fallbackCtx?.country;
  const rCircuit = race?.circuit || fallbackCtx?.circuit;

  if (titleEl) {
    titleEl.textContent = rName
      ? `${currentSeason} ${rName} — Race Strategy`
      : 'Strategy Lab';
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

function syncUrlRaceContext(race, sessionObj = null) {
  if (!race || typeof history?.replaceState !== 'function') return;
  const url = new URL(location.href);
  url.searchParams.set('season', String(currentSeason));
  url.searchParams.set('round', String(race.round ?? ''));
  url.searchParams.set('race', String(race.name || ''));
  const mKey = sessionObj?.meetingKey ?? race.meetingKey;
  if (mKey != null && mKey !== '') url.searchParams.set('meetingKey', String(mKey));
  else url.searchParams.delete('meetingKey');
  if (selectedSessionKey) url.searchParams.set('sessionKey', String(selectedSessionKey));
  else url.searchParams.delete('sessionKey');
  if (race.circuit) url.searchParams.set('circuit', String(race.circuit));
  if (race.country) url.searchParams.set('country', String(race.country));
  history.replaceState(null, '', url.toString());
}

function getSelectedRace() {
  return races.find((r) => String(r.round) === String(selectedRound)) || races[0] || null;
}

function getSelectedSessionObj() {
  return openf1Sessions.find((s) => String(s.sessionKey) === String(selectedSessionKey)) || null;
}

function matchSessionsForRace(race) {
  return matchSessionsForEvent(race, openf1Sessions, currentSeason);
}

function syncSessionSelect(race, preferredSessionKey = null) {
  const sessionSel = $('#strategy-session-select');
  if (!sessionSel) return;

  const candidates = matchSessionsForRace(race);
  if (!candidates.length) {
    sessionSel.innerHTML = '<option value="">No sessions for this Grand Prix</option>';
    selectedSessionKey = '';
    return;
  }

  const requested = preferredSessionKey
    ? candidates.find((s) => String(s.sessionKey) === String(preferredSessionKey))
    : null;
  const preferred = requested
    || candidates.find((s) => (s.sessionType || s.sessionName || '').toLowerCase().includes('race'))
    || candidates.find((s) => (s.sessionType || s.sessionName || '').toLowerCase().includes('qual'))
    || candidates[0];

  selectedSessionKey = String(preferred.sessionKey);

  sessionSel.innerHTML = candidates.map((s) => {
    const type = s.sessionType || s.sessionName || 'Session';
    const year = s.year ? `[${s.year}] ` : '';
    const status = s.status ? ` (${s.status})` : '';
    const loc = s.circuitName || s.circuitShort || s.country || 'F1';
    return `<option value="${esc(s.sessionKey)}" ${String(s.sessionKey) === String(selectedSessionKey) ? 'selected' : ''}>
      ${esc(year)}${esc(loc)} · ${esc(type)}${esc(status)}
    </option>`;
  }).join('');

  sessionSel.value = selectedSessionKey;
}

function syncDriverSelect(drivers, driverStrategies) {
  const driverSel = $('#strategy-driver-select');
  if (!driverSel) return;

  const list = (Array.isArray(driverStrategies) && driverStrategies.length)
    ? driverStrategies.map((d) => ({ code: d.driverCode, name: d.driverName, number: d.driverNumber, pos: d.position }))
    : (Array.isArray(drivers) ? drivers.map((d) => ({
      code: d.driver_code || d.code || d.driverCode || 'DRV',
      name: d.driver_name || d.name || d.driverName || 'Driver',
      number: d.driver_number || d.number || d.driverNumber || '',
      pos: null,
    })) : []);

  if (!list.length) {
    driverSel.innerHTML = '<option value="">No drivers</option>';
    return;
  }

  if (!list.some((d) => d.code === selectedDriverCode)) {
    selectedDriverCode = list[0].code;
  }

  driverSel.innerHTML = list.map((d) => `
    <option value="${esc(d.code)}" ${d.code === selectedDriverCode ? 'selected' : ''}>
      ${d.pos ? `P${d.pos} · ` : ''}${esc(d.code)} — ${esc(d.name)}
    </option>
  `).join('');
}

function setLoadingSkeletons() {
  const ctx = $('#strategy-context-card');
  if (ctx) ctx.innerHTML = '<div class="card skeleton" style="height:110px"></div>';
  const tl = $('#strategy-timeline-card');
  if (tl) tl.innerHTML = '<div class="skeleton" style="height:240px"></div>';
  const det = $('#strategy-driver-detail-card');
  if (det) det.innerHTML = '<div class="skeleton" style="height:160px"></div>';
  const pat = $('#strategy-patterns-grid');
  if (pat) pat.innerHTML = '<div class="card skeleton" style="height:140px"></div><div class="card skeleton" style="height:140px"></div>';
  const ins = $('#strategy-insights-list');
  if (ins) ins.innerHTML = '<div class="skeleton" style="height:180px"></div>';
}

// ---------------------------------------------------------------------------
// Render: Race Context Banner
// ---------------------------------------------------------------------------
function renderContextBanner(data, meta) {
  const container = $('#strategy-context-card');
  if (!container) return;

  if (!data) {
    renderEmpty(container, 'No session selected', 'Choose a Grand Prix and session above, or use the Strategy Simulator below.');
    return;
  }

  const sessionObj = getSelectedSessionObj();
  const race = getSelectedRace();
  // Authoritative metadata comes from the selected session response, not a mismatched race dropdown
  const circuitDisplay = (data.circuitName && data.circuitName !== 'Circuit')
    ? `${data.circuitName}${data.country ? ', ' + data.country : ''}`
    : (sessionObj?.circuitName ? `${sessionObj.circuitName}${sessionObj.country ? ', ' + sessionObj.country : ''}` : 'Circuit Unavailable');

  const eventLabel = (race && sessionObj && matchSessionsForRace(race).some((s) => String(s.sessionKey) === String(data.sessionKey)))
    ? race.name
    : (data.country ? `${data.country} Grand Prix` : (data.circuitName || 'Grand Prix'));

  const heading = `${eventLabel} — ${data.sessionName || data.sessionType || 'Race'}`;
  const meetingBadge = (data.meetingKey || sessionObj?.meetingKey)
    ? `<span style="font-family:var(--font-mono);font-size:var(--fs-xs);color:var(--text-muted)">Meeting #${esc(data.meetingKey || sessionObj?.meetingKey)}</span>`
    : '';
  const statusClass = (data.status || '').toLowerCase() === 'live' ? 'badge--danger'
    : (data.status || '').toLowerCase() === 'upcoming' ? 'badge--warn'
    : (data.status || '').toLowerCase() === 'unavailable' ? 'badge--muted' : 'badge--ok';

  const compoundsBadges = (data.compoundsUsed || []).length
    ? data.compoundsUsed.map((c) => `<span class="tyre-pill tyre-pill--${esc(c)}" title="${esc(COMPOUND_NAMES[c] || c)}">${esc(c)}</span>`).join(' ')
    : '<span style="color:var(--text-muted);font-size:var(--fs-xs)">Unavailable</span>';

  const noteHtml = meta?.note ? `
    <div style="margin-top:var(--sp-2);padding:var(--sp-2) var(--sp-3);background:rgba(250,204,21,0.08);border:1px solid rgba(250,204,21,0.2);border-radius:var(--radius-sm);font-size:var(--fs-xs);color:var(--amber);display:flex;align-items:center;gap:var(--sp-2)">
      ${icon('info', 'i-sm')} <span>${esc(meta.note)}</span>
    </div>
  ` : '';

  container.innerHTML = `
    <div class="card" style="padding:var(--sp-4) var(--sp-5);display:flex;flex-direction:column;gap:var(--sp-3)">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:var(--sp-3)">
        <div>
          <div style="display:flex;align-items:center;gap:var(--sp-2);margin-bottom:var(--sp-1);flex-wrap:wrap">
            <span class="badge ${statusClass}">${esc(data.status || 'Completed')}</span>
            <span class="pill">${meta?.source === 'sample' ? 'Sample Data' : 'Actual Historical / Live Data'}</span>
            <span style="font-family:var(--font-mono);font-size:var(--fs-xs);color:var(--text-muted)">Session #${esc(data.sessionKey)}</span>
            ${meetingBadge}
          </div>
          <h2 style="font-size:var(--fs-xl);font-weight:700;margin:0;line-height:1.2">${esc(heading)}</h2>
          <p style="color:var(--text-secondary);font-size:var(--fs-sm);margin:var(--sp-1) 0 0 0">
            ${esc(circuitDisplay)} (${esc(data.year || currentSeason)})
          </p>
        </div>
        <div style="display:flex;gap:var(--sp-5);align-items:center;flex-wrap:wrap">
          <div style="text-align:right">
            <span style="display:block;font-size:0.7rem;text-transform:uppercase;color:var(--text-muted);letter-spacing:0.05em">Race Laps</span>
            <span style="font-family:var(--font-mono);font-size:var(--fs-lg);font-weight:700;color:var(--text-primary)">
              ${data.raceLaps != null ? data.raceLaps : 'Unavailable'}
            </span>
          </div>
          <div style="text-align:right">
            <span style="display:block;font-size:0.7rem;text-transform:uppercase;color:var(--text-muted);letter-spacing:0.05em">Pit Telemetry</span>
            <span style="font-family:var(--font-mono);font-size:var(--fs-sm);font-weight:700;color:${data.pitDataAvailable ? 'var(--green)' : 'var(--text-muted)'}">
              ${data.pitDataAvailable ? 'Available' : 'Unavailable'}
            </span>
          </div>
          <div style="text-align:right">
            <span style="display:block;font-size:0.7rem;text-transform:uppercase;color:var(--text-muted);letter-spacing:0.05em">Compounds</span>
            <div style="display:flex;gap:4px;justify-content:flex-end;margin-top:2px">${compoundsBadges}</div>
          </div>
        </div>
      </div>
      ${noteHtml}
    </div>
  `;
  refreshIcons();
}

// ---------------------------------------------------------------------------
// Render: Actual Race Strategy Timeline & Driver Detail Table
// ---------------------------------------------------------------------------
function renderEmptyTimelineState(card, sub, data) {
  stopStrategyCountdown();
  const sessionObj = getSelectedSessionObj();
  const race = getSelectedRace();
  const { state, dateStart, gmtOffset, tz } = resolveStrategySessionState(data, sessionObj, race);

  const gpName = (race && sessionObj && matchSessionsForRace(race).some((s) => String(s.sessionKey) === String(sessionObj.sessionKey)))
    ? race.name
    : (data?.country ? `${data.country} Grand Prix` : (race?.name || 'Grand Prix'));

  const circuitName = (data?.circuitName && data.circuitName !== 'Circuit')
    ? `${data.circuitName}${data.country ? ', ' + data.country : ''}`
    : (sessionObj?.circuitName ? `${sessionObj.circuitName}${sessionObj.country ? ', ' + sessionObj.country : ''}` : (race?.circuit || ''));

  if (state === 'upcoming') {
    if (!dateStart || Number.isNaN(new Date(dateStart).getTime())) {
      if (sub) sub.textContent = 'Official schedule timestamp could not be retrieved.';
      card.innerHTML = `
        <div class="timing-empty-card">
          <div class="timing-empty-status"><span class="badge badge--warn">SESSION START TIME UNAVAILABLE</span></div>
          <h3 class="timing-empty-title">${esc(gpName.toUpperCase())}</h3>
          ${circuitName ? `<p class="timing-empty-sub">${esc(circuitName)}</p>` : ''}
          <p class="timing-empty-sub">We cannot calculate the race countdown because the official schedule could not be retrieved.</p>
        </div>
      `;
      return;
    }

    const eventTimeStr = fmtEventDateTime(dateStart, tz, gmtOffset);
    const localTimeStr = fmtUserLocalTime(dateStart);
    if (sub) sub.textContent = 'The race is approaching. Actual tyre strategy telemetry will become available when the session begins.';

    card.innerHTML = `
      <div class="timing-empty-card">
        <div class="timing-empty-status">
          <span class="badge badge--warn">RACE NOT STARTED</span>
          <span class="pill">Scheduled Session</span>
        </div>
        <h3 class="timing-empty-title">${esc(gpName.toUpperCase())}</h3>
        ${circuitName ? `<p class="timing-empty-sub" style="margin-bottom:0">${esc(circuitName)}</p>` : ''}
        <p class="timing-empty-sub" style="font-family:var(--font-mono);font-size:var(--fs-xs);color:var(--text-secondary)">
          Official Start: ${esc(eventTimeStr)}
        </p>
        <div class="timing-countdown-wrap">
          <div class="timing-countdown-label">RACE STARTS IN</div>
          <div class="timing-countdown-grid" role="timer" aria-live="off">
            <div class="timing-countdown-block">
              <span class="timing-countdown-val" id="strat-cd-days">00</span>
              <span class="timing-countdown-unit">DAYS</span>
            </div>
            <span class="timing-countdown-colon">:</span>
            <div class="timing-countdown-block">
              <span class="timing-countdown-val" id="strat-cd-hours">00</span>
              <span class="timing-countdown-unit">HOURS</span>
            </div>
            <span class="timing-countdown-colon">:</span>
            <div class="timing-countdown-block">
              <span class="timing-countdown-val" id="strat-cd-mins">00</span>
              <span class="timing-countdown-unit">MINUTES</span>
            </div>
            <span class="timing-countdown-colon">:</span>
            <div class="timing-countdown-block">
              <span class="timing-countdown-val" id="strat-cd-secs">00</span>
              <span class="timing-countdown-unit">SECONDS</span>
            </div>
          </div>
          ${localTimeStr ? `<div class="timing-countdown-footnote">${esc(localTimeStr)}</div>` : ''}
        </div>
        <p class="timing-empty-sub" style="margin-top:var(--sp-2)">
          The race is approaching. Actual tyre strategy telemetry will become available when the session begins.
        </p>
      </div>
    `;

    startStrategyCountdown(dateStart, () => {
      // Recheck session status and refresh strategy data when countdown reaches zero
      loadStrategy();
    });
    return;
  }

  if (state === 'live') {
    if (sub) sub.textContent = 'Race is underway. Waiting for tyre stint telemetry.';
    card.innerHTML = `
      <div class="timing-empty-card">
        <div class="timing-empty-status"><span class="badge badge--danger">RACE IN PROGRESS</span></div>
        <h3 class="timing-empty-title">${esc(gpName.toUpperCase())}</h3>
        ${circuitName ? `<p class="timing-empty-sub">${esc(circuitName)}</p>` : ''}
        <p class="timing-empty-sub">Race is underway. Waiting for tyre stint telemetry.</p>
      </div>
    `;
    return;
  }

  if (state === 'completed') {
    if (sub) sub.textContent = 'Historical tyre stint records are unavailable for this completed session.';
    card.innerHTML = `
      <div class="timing-empty-card">
        <div class="timing-empty-status"><span class="badge badge--ok">COMPLETED SESSION</span></div>
        <h3 class="timing-empty-title">TYRE STRATEGY DATA UNAVAILABLE</h3>
        ${circuitName ? `<p class="timing-empty-sub">${esc(gpName)} · ${esc(circuitName)}</p>` : ''}
        <p class="timing-empty-sub">No historical tyre stint telemetry was published for this session. You can still model hypothetical strategies in the Strategy Simulator below.</p>
      </div>
    `;
    return;
  }

  // Unavailable schedule / metadata
  if (sub) sub.textContent = 'Official schedule could not be retrieved.';
  card.innerHTML = `
    <div class="timing-empty-card">
      <div class="timing-empty-status"><span class="badge badge--muted">SCHEDULE UNAVAILABLE</span></div>
      <h3 class="timing-empty-title">SESSION START TIME UNAVAILABLE</h3>
      <p class="timing-empty-sub">We cannot calculate the race countdown because the official schedule could not be retrieved.</p>
    </div>
  `;
}

function renderStrategyTimeline(data) {
  stopStrategyCountdown();
  const card = $('#strategy-timeline-card');
  const sub = $('#strategy-actual-sub');
  if (!card) return;

  const strategies = data?.driverStrategies || [];
  if (!strategies.length) {
    renderEmptyTimelineState(card, sub, data);
    return;
  }

  let maxLap = data.raceLaps || 1;
  strategies.forEach((d) => {
    (d.stints || []).forEach((s) => {
      if (s.endLap > maxLap) maxLap = s.endLap;
    });
  });
  if (maxLap < 5) maxLap = 50;

  let displayList = strategies;
  if (timelineMode === 'focus') {
    const match = strategies.find((d) => d.driverCode === selectedDriverCode);
    displayList = match ? [match] : strategies.slice(0, 1);
    if (sub) {
      sub.textContent = `Focusing on ${displayList[0]?.driverCode || selectedDriverCode} across ${maxLap} laps. Switch to "All Drivers" to inspect the full grid.`;
    }
  } else {
    if (sub) {
      sub.textContent = `Showing reconstructed tyre strategies for all ${strategies.length} drivers across ${maxLap} laps.`;
    }
  }

  const tickStep = maxLap > 50 ? 10 : maxLap > 25 ? 5 : 2;
  const ticks = [];
  for (let l = 1; l <= maxLap; l += tickStep) {
    const pct = ((l - 1) / (maxLap - 1 || 1)) * 100;
    ticks.push(`<div class="timeline-ruler-tick" style="left:calc(140px + (100% - 140px) * ${pct / 100})"><span>L${l}</span></div>`);
  }
  if ((maxLap - 1) % tickStep !== 0) {
    ticks.push(`<div class="timeline-ruler-tick" style="left:calc(100% - 6px)"><span>L${maxLap}</span></div>`);
  }

  const rowsHtml = displayList.map((drv) => {
    const isSelected = drv.driverCode === selectedDriverCode;
    const blocks = (drv.stints || []).map((st) => {
      const cCode = st.compound || '?';
      const bg = COMPOUND_COLORS[cCode] || '#9ca3af';
      const widthPct = (st.lapsCount / maxLap) * 100;
      const ageLabel = st.tyreAgeAtStart != null ? (st.tyreAgeAtStart > 0 ? `+${st.tyreAgeAtStart}L` : 'New') : 'Age N/A';
      const pitInfo = st.pitLap ? ` · Pit L${st.pitLap}${st.pitDuration != null ? ` (${st.pitDuration.toFixed(1)}s)` : ''}` : '';
      const tip = `Stint ${st.stintNumber}: ${st.compoundName} (${ageLabel}), Laps ${st.startLap}–${st.endLap} (${st.lapsCount}L)${pitInfo}`;

      return `
        <div class="timeline-stint-block ${esc(cCode)}"
             style="flex:${st.lapsCount};--compound-bg:${esc(bg)};min-width:${widthPct > 5 ? '44px' : '22px'}"
             title="${esc(tip)}">
          <span class="stint-pill">${esc(cCode)}</span>
          ${widthPct > 6 ? `<span class="stint-laps">L${st.startLap}–L${st.endLap} (${st.lapsCount}L)</span>` : ''}
          ${widthPct > 13 && st.tyreAgeAtStart != null ? `<span class="stint-age-badge">${ageLabel}</span>` : ''}
        </div>
      `;
    }).join('');

    return `
      <div class="timeline-row ${isSelected ? 'timeline-row--selected' : ''}" style="--team-c:${esc(drv.teamColor)}">
        <div class="timeline-driver-info">
          <div class="timeline-driver-color"></div>
          <div class="timeline-driver-text">
            <span class="timeline-driver-code">${drv.position ? `P${drv.position} ` : ''}${esc(drv.driverCode)}</span>
            <span class="timeline-driver-team">${esc(drv.strategyType)} · ${esc(drv.teamName)}</span>
          </div>
        </div>
        <div class="timeline-track">${blocks}</div>
      </div>
    `;
  }).join('');

  card.innerHTML = `
    <div class="timeline-container">
      <div class="timeline-ruler">${ticks.join('')}</div>
      <div style="display:flex;flex-direction:column;gap:var(--sp-1)">${rowsHtml}</div>
    </div>
  `;
}

function renderDriverDetailTable(data) {
  const card = $('#strategy-driver-detail-card');
  if (!card) return;

  const strategies = data?.driverStrategies || [];
  const drv = strategies.find((d) => d.driverCode === selectedDriverCode) || strategies[0];
  if (!drv) {
    card.style.display = 'none';
    card.innerHTML = '';
    return;
  }
  card.style.display = '';

  const rows = (drv.stints || []).map((st) => `
    <tr>
      <td style="font-family:var(--font-mono);font-weight:700">Stint ${st.stintNumber}</td>
      <td>
        <span class="tyre-pill tyre-pill--${esc(st.compound)}" style="width:16px;height:16px;font-size:9px;margin-right:6px">${esc(st.compound)}</span>
        ${esc(st.compoundName)}
      </td>
      <td style="font-family:var(--font-mono)">Lap ${st.startLap}</td>
      <td style="font-family:var(--font-mono)">Lap ${st.endLap}</td>
      <td style="font-family:var(--font-mono);font-weight:600">${st.lapsCount} laps</td>
      <td style="font-family:var(--font-mono)">${st.tyreAgeAtStart != null ? (st.tyreAgeAtStart === 0 ? 'New (0L)' : `Used (${st.tyreAgeAtStart}L)`) : 'Unavailable'}</td>
      <td style="font-family:var(--font-mono)">${st.pitLap != null ? `Lap ${st.pitLap}` : '— (Finish)'}</td>
      <td style="font-family:var(--font-mono)">${st.pitDuration != null ? `${st.pitDuration.toFixed(1)}s` : (st.pitLap != null ? 'Unavailable' : '—')}</td>
      <td style="font-family:var(--font-mono)">${st.meanLapStr || 'Unavailable'}</td>
    </tr>
  `).join('');

  card.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:var(--sp-3);margin-bottom:var(--sp-3)">
      <div style="display:flex;align-items:center;gap:var(--sp-3)">
        <span style="width:4px;height:28px;border-radius:2px;background:${esc(drv.teamColor)}"></span>
        <div>
          <h3 style="font-size:var(--fs-base);margin:0">${esc(drv.driverName)} (${esc(drv.driverCode)}) — Stint &amp; Pit Sequence</h3>
          <span style="font-size:var(--fs-xs);color:var(--text-muted)">${esc(drv.teamName)} · ${esc(drv.strategyType)} · ${drv.totalLaps} laps${drv.position ? ` · P${drv.position} (${esc(drv.status || 'Classified')})` : ''}</span>
        </div>
      </div>
      <div style="display:flex;gap:6px;align-items:center">
        ${(drv.compoundSequence || []).map((c) => `<span class="tyre-pill tyre-pill--${esc(c)}">${esc(c)}</span>`).join('<span style="color:var(--text-muted)">→</span>')}
      </div>
    </div>
    <table class="data-table">
      <thead>
        <tr>
          <th>Stint</th>
          <th>Compound</th>
          <th>Start Lap</th>
          <th>End Lap</th>
          <th>Length</th>
          <th>Starting Age</th>
          <th>Pit Lap</th>
          <th>Pit Duration</th>
          <th>Clean Mean Pace</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

// ---------------------------------------------------------------------------
// Render: Pit Stop Pattern Comparison, Pit Chart, & Insights
// ---------------------------------------------------------------------------
function renderPatternComparison(data) {
  const grid = $('#strategy-patterns-grid');
  if (!grid) return;

  const patterns = data?.patternComparison || [];
  if (!patterns.length) {
    renderEmpty(grid, 'No strategy patterns available', 'Pit-stop pattern grouping requires stint records.');
    return;
  }

  grid.innerHTML = patterns.map((p) => `
    <div class="strategy-pattern-card">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <span style="font-family:var(--font-mono);font-size:var(--fs-lg);font-weight:700;color:var(--text-primary)">${esc(p.strategyType)}</span>
        <span class="badge badge--ok">${p.driverCount} driver${p.driverCount === 1 ? '' : 's'}</span>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--sp-2);font-size:var(--fs-xs)">
        <div>
          <span style="display:block;color:var(--text-muted);text-transform:uppercase;font-size:0.65rem">Avg Pit Duration</span>
          <span style="font-family:var(--font-mono);font-weight:600;color:var(--text-primary)">${p.avgPitDurationSec != null ? `${p.avgPitDurationSec.toFixed(2)}s` : 'Unavailable'}</span>
        </div>
        <div>
          <span style="display:block;color:var(--text-muted);text-transform:uppercase;font-size:0.65rem">Best Finish</span>
          <span style="font-family:var(--font-mono);font-weight:600;color:var(--text-primary)">${p.bestFinishPos != null ? `P${p.bestFinishPos}` : 'Unavailable'}</span>
        </div>
      </div>
      <div style="font-size:var(--fs-xs);color:var(--text-secondary)">
        <strong style="color:var(--text-muted);font-weight:600">Sequences:</strong> ${esc((p.commonSequences || []).join(', ') || 'Unavailable')}
      </div>
      <div style="font-size:0.7rem;color:var(--text-muted);font-family:var(--font-mono)">
        Drivers: ${esc((p.drivers || []).slice(0, 8).join(', '))}${p.drivers?.length > 8 ? ` +${p.drivers.length - 8}` : ''}
      </div>
    </div>
  `).join('');
}

function renderPitsChart(data) {
  destroyHistoricalCharts();
  const canvas = $('#strategy-pits-chart');
  const emptyEl = $('#strategy-pits-empty');
  if (!canvas) return;

  const strategies = data?.driverStrategies || [];
  const pitPoints = [];
  strategies.forEach((drv) => {
    (drv.stints || []).forEach((st) => {
      if (st.pitLap != null) {
        pitPoints.push({
          driver: drv.driverCode,
          lap: st.pitLap,
          duration: st.pitDuration,
          compoundFrom: st.compound,
          color: drv.teamColor || '#e10600',
        });
      }
    });
  });

  if (!pitPoints.length) {
    canvas.hidden = true;
    if (emptyEl) {
      emptyEl.hidden = false;
      emptyEl.innerHTML = '<h3>No pit-stop events</h3><p>No pit stops recorded for this session.</p>';
    }
    return;
  }

  if (emptyEl) {
    emptyEl.hidden = true;
    emptyEl.innerHTML = '';
  }
  canvas.hidden = false;
  const withDuration = pitPoints.filter((p) => p.duration != null);
  if (withDuration.length) {
    pitsChartInstance = makeChart(canvas, {
      type: 'scatter',
      data: {
        datasets: [
          {
            label: 'Actual Pit Stop (Lap vs Duration)',
            data: withDuration.map((p) => ({ x: p.lap, y: p.duration, meta: p })),
            backgroundColor: withDuration.map((p) => p.color),
            borderColor: '#ffffff',
            borderWidth: 1,
            pointRadius: 6,
            pointHoverRadius: 8,
          },
        ],
      },
      options: baseOptions({
        scales: {
          x: chartAxis({ type: 'linear', title: { display: true, text: 'Pit Stop Lap', color: '#9ca3af', font: { size: 10 } } }),
          y: chartAxis({ title: { display: true, text: 'Pit Lane Duration (s)', color: '#9ca3af', font: { size: 10 } } }),
        },
        plugins: {
          tooltip: {
            callbacks: {
              label: (item) => {
                const m = item.raw.meta;
                return `${m.driver}: Lap ${m.lap} · ${m.duration.toFixed(2)}s`;
              },
            },
          },
        },
      }),
    });
  } else {
    // Plot pit stop lap counts when pit durations are unavailable
    const labels = pitPoints.slice(0, 16).map((p) => `${p.driver} (L${p.lap})`);
    pitsChartInstance = makeChart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: 'Pit Stop Lap (Duration Unavailable)',
            data: pitPoints.slice(0, 16).map((p) => p.lap),
            backgroundColor: pitPoints.slice(0, 16).map((p) => p.color),
            borderRadius: 4,
          },
        ],
      },
      options: baseOptions({
        scales: {
          x: chartAxis(),
          y: chartAxis({ title: { display: true, text: 'Lap Number', color: '#9ca3af', font: { size: 10 } } }),
        },
      }),
    });
  }
}

function renderInsights(data) {
  const container = $('#strategy-insights-list');
  if (!container) return;

  const insights = data?.insights || [];
  if (!insights.length) {
    renderEmpty(container, 'No factual observations', 'Insufficient stint or lap records to generate verified observations.');
    return;
  }

  container.innerHTML = insights.map((ins) => `
    <div class="strategy-insight-item ${ins.category === 'observation' ? 'is-observation' : 'is-fact'}">
      <span class="strategy-insight-tag">${ins.category === 'observation' ? 'Analytical Observation' : 'Measured Fact'}</span>
      <span style="color:var(--text-primary);line-height:1.45">${esc(ins.text)}</span>
    </div>
  `).join('');
}

// ---------------------------------------------------------------------------
// Interactive Strategy Simulator
// ---------------------------------------------------------------------------
function renderSimulatorBuilder() {
  const container = $('#sim-strategies-builder');
  if (!container) return;

  container.innerHTML = simStrategies.map((strat, sIdx) => {
    const stopsHtml = strat.stops.map((stop, stIdx) => `
      <div class="sim-stop-row" data-strat="${sIdx}" data-stop="${stIdx}">
        <span style="font-family:var(--font-mono);font-size:11px;color:var(--text-muted)">Stop ${stIdx + 1}</span>
        <input type="number" class="input sim-stop-lap" min="1" max="${simGlobal.raceLaps - 1}" value="${stop.lap}" aria-label="Pit stop ${stIdx + 1} lap" data-strat="${sIdx}" data-stop="${stIdx}">
        <select class="select sim-stop-comp" aria-label="Compound after stop ${stIdx + 1}" data-strat="${sIdx}" data-stop="${stIdx}">
          ${['S', 'M', 'H', 'I', 'W'].map((c) => `<option value="${c}" ${stop.compound === c ? 'selected' : ''}>${COMPOUND_NAMES[c]} (${c})</option>`).join('')}
        </select>
        <button class="btn btn--ghost btn--sm sim-remove-stop" type="button" data-strat="${sIdx}" data-stop="${stIdx}" title="Remove pit stop" aria-label="Remove pit stop">
          ${icon('x', 'i-sm')}
        </button>
      </div>
    `).join('');

    return `
      <div class="sim-strat-card" style="border-top:3px solid ${SIM_COLORS[sIdx % SIM_COLORS.length]}">
        <div class="sim-strat-head">
          <input type="text" class="input sim-strat-name" value="${esc(strat.name)}" data-strat="${sIdx}" aria-label="Strategy name" style="font-weight:700">
          ${simStrategies.length > 1 ? `
            <button class="btn btn--ghost btn--sm sim-remove-strat" type="button" data-strat="${sIdx}" title="Remove strategy" aria-label="Remove strategy">
              ${icon('trash-2', 'i-sm')}
            </button>
          ` : ''}
        </div>
        <div class="sim-field">
          <label>Quick Stop Preset &amp; Starting Compound</label>
          <div style="display:flex;gap:6px;margin-bottom:6px;flex-wrap:wrap">
            ${[1, 2, 3].map((n) => `
              <button type="button" class="btn btn--sm ${strat.stops.length === n ? 'btn--primary' : 'btn--ghost'} sim-quick-stops" data-strat="${sIdx}" data-stops="${n}">
                ${n}-Stop
              </button>
            `).join('')}
          </div>
          <select class="select sim-start-comp" data-strat="${sIdx}" aria-label="Starting compound">
            ${['S', 'M', 'H', 'I', 'W'].map((c) => `<option value="${c}" ${strat.startingCompound === c ? 'selected' : ''}>${COMPOUND_NAMES[c]} (${c})</option>`).join('')}
          </select>
        </div>
        <div class="sim-stops-list">
          ${stopsHtml || '<span style="font-size:var(--fs-xs);color:var(--text-muted)">0-stop configuration (no pit stops)</span>'}
        </div>
        <button class="btn btn--ghost btn--sm sim-add-stop" type="button" data-strat="${sIdx}" ${strat.stops.length >= 4 ? 'disabled' : ''}>
          ${icon('plus', 'i-sm')} Add Pit Stop
        </button>
      </div>
    `;
  }).join('');

  refreshIcons();
}

function showSimError(msg) {
  const box = $('#sim-error-box');
  if (!box) return;
  if (!msg) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  box.style.display = 'block';
  box.innerHTML = `<div class="state state--error" style="padding:var(--sp-3)"><strong>Simulation Input Error:</strong> ${esc(msg)}</div>`;
}

async function runSimulation() {
  showSimError('');

  const raceLaps = parseInt($('#sim-race-laps')?.value || '57', 10);
  const pitLossSec = parseFloat($('#sim-pit-loss')?.value || '22.0');
  const baseLapRaw = $('#sim-base-lap')?.value?.trim();
  const baseLapSec = baseLapRaw === '' || baseLapRaw == null ? null : parseFloat(baseLapRaw);
  const fuelEffectPerLap = parseFloat($('#sim-fuel-effect')?.value || '0.035');

  simGlobal = { raceLaps, pitLossSec, baseLapSec, fuelEffectPerLap };

  const payload = {
    strategies: simStrategies.map((s) => ({
      name: s.name || 'Strategy',
      raceLaps,
      startingCompound: s.startingCompound,
      pitLaps: s.stops.map((st) => parseInt(st.lap, 10)),
      compoundsAfterStop: s.stops.map((st) => st.compound),
      pitLossSec,
      baseLapSec,
      fuelEffectPerLap,
    })),
  };

  try {
    const res = await api.simulateStrategy(payload);
    lastSimResponse = res.data;
    renderSimulationResults(lastSimResponse);
  } catch (err) {
    showSimError(err?.message || 'Invalid simulation parameters.');
  }
}

function renderSimulationResults(simData) {
  destroySimCharts();
  const summaryCard = $('#sim-summary-card');
  const paceCanvas = $('#sim-pace-chart');
  const timeCanvas = $('#sim-time-chart');
  if (!summaryCard || !simData?.results?.length) return;

  const results = simData.results;

  // Build simulated timeline bars + summary comparison table
  const timelineBars = results.map((r, idx) => {
    const blocks = r.stints.map((st) => {
      const bg = COMPOUND_COLORS[st.compound] || '#9ca3af';
      return `
        <div class="timeline-stint-block ${esc(st.compound)}" style="flex:${st.lapsCount};--compound-bg:${esc(bg)}" title="Stint ${st.stintNumber}: ${esc(st.compoundName)}, L${st.startLap}–L${st.endLap} (${st.lapsCount} laps)">
          <span class="stint-pill">${esc(st.compound)}</span>
          <span class="stint-laps">L${st.startLap}–L${st.endLap} (${st.lapsCount}L)</span>
        </div>
      `;
    }).join('');

    return `
      <div class="timeline-row">
        <div class="timeline-driver-info" style="width:170px">
          <div class="timeline-driver-color" style="background:${SIM_COLORS[idx % SIM_COLORS.length]}"></div>
          <div class="timeline-driver-text">
            <span class="timeline-driver-code" style="font-size:var(--fs-xs)">${esc(r.name)}</span>
            <span class="timeline-driver-team">${r.pitStops} stop(s) · ${r.compoundSequence.join(' → ')}</span>
          </div>
        </div>
        <div class="timeline-track">${blocks}</div>
      </div>
    `;
  }).join('');

  const tableRows = results.map((r) => {
    const stintLens = r.stints.map((s) => `${s.compound}:${s.lapsCount}L${s.exceedsOptimalLife ? '!' : ''}`).join(' + ');
    const isFastest = simData.fastestStrategy && r.name === simData.fastestStrategy;
    const deltaText = r.deltaToFastestSec == null
      ? 'Not Estimated'
      : (r.deltaToFastestSec === 0 ? '<span class="badge badge--ok">Fastest</span>' : `+${r.deltaToFastestSec.toFixed(3)}s`);
    const fiaBadge = r.fiaTwoCompoundCompliant
      ? '<span class="badge badge--ok" style="font-size:10px">FIA 2-Comp OK</span>'
      : '<span class="badge badge--warn" style="font-size:10px">1 Comp Only</span>';
    const cliffBadge = r.cliffRisk === 'high'
      ? '<span class="badge badge--danger" style="font-size:10px">High Cliff</span>'
      : (r.cliffRisk === 'moderate' ? '<span class="badge badge--warn" style="font-size:10px">Mod. Cliff</span>' : '<span class="badge badge--ok" style="font-size:10px">Low Cliff</span>');

    return `
      <tr>
        <td style="font-weight:600">${esc(r.name)}</td>
        <td style="font-family:var(--font-mono)">${r.pitStops} (${r.pitLaps.length ? `L${r.pitLaps.join(', L')}` : 'None'})</td>
        <td style="font-family:var(--font-mono)">${esc(stintLens)}</td>
        <td><div style="display:flex;gap:4px;flex-wrap:wrap">${fiaBadge}${cliffBadge}</div></td>
        <td style="font-family:var(--font-mono)">${r.totalPitLossSec.toFixed(1)}s</td>
        <td style="font-family:var(--font-mono);font-weight:700">${r.estimatedTotalTimeStr || 'Omitted (No base pace)'}</td>
        <td style="font-family:var(--font-mono)">${isFastest ? deltaText : deltaText}</td>
      </tr>
    `;
  }).join('');

  const assumptionsHtml = results[0].assumptions.map((a) => `<li>${esc(a)}</li>`).join('');

  summaryCard.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:var(--sp-2);margin-bottom:var(--sp-4)">
      <h3 style="font-size:var(--fs-base);margin:0">Simulated Strategy Timeline &amp; Comparison</h3>
      <span class="pill pill--est">SIMULATED STRATEGY — NOT OFFICIAL RACE DATA</span>
    </div>
    <div style="display:flex;flex-direction:column;gap:var(--sp-2);margin-bottom:var(--sp-4)">
      ${timelineBars}
    </div>
    <div style="overflow-x:auto">
      <table class="data-table">
        <thead>
          <tr>
            <th>Strategy</th>
            <th>Pit Stops</th>
            <th>Stint Lengths</th>
            <th>Rules &amp; Tyre Risk</th>
            <th>Total Pit Loss</th>
            <th>Est. Race Time</th>
            <th>Delta</th>
          </tr>
        </thead>
        <tbody>${tableRows}</tbody>
      </table>
    </div>
    <div class="degradation-disclaimer-box" style="margin-top:var(--sp-4)">
      <div class="degradation-disclaimer-title">
        ${icon('info', 'i-sm')}
        <span>Documented Simulation Model &amp; Assumptions</span>
      </div>
      <p style="margin:0;font-family:var(--font-mono);font-size:11px">${esc(results[0].formulaDescription)}</p>
      <ul style="margin:4px 0 0 18px;padding:0;line-height:1.5">${assumptionsHtml}</ul>
    </div>
  `;
  refreshIcons();

function toggleSimChartEmpty(wrapEl, canvasId, isEmpty, title, message) {
  if (!wrapEl) return null;
  let canvas = wrapEl.querySelector(`#${canvasId}`);
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = canvasId;
    canvas.setAttribute('role', 'img');
    wrapEl.prepend(canvas);
  }
  let emptyEl = wrapEl.querySelector('.chart-empty-state');
  if (isEmpty) {
    canvas.hidden = true;
    if (!emptyEl) {
      emptyEl = document.createElement('div');
      emptyEl.className = 'state chart-empty-state';
      emptyEl.style.padding = 'var(--sp-6)';
      emptyEl.style.height = '100%';
      wrapEl.appendChild(emptyEl);
    }
    emptyEl.hidden = false;
    emptyEl.innerHTML = `<h3>${esc(title)}</h3><p>${esc(message)}</p>`;
    return null;
  }
  if (emptyEl) {
    emptyEl.hidden = true;
    emptyEl.innerHTML = '';
  }
  canvas.hidden = false;
  return canvas;
}

  // Chart 1: Simulated Stint Pace Progression
  const hasPace = results.some((r) => r.hasPaceAssumptions);
  const paceWrap = $('#sim-pace-chart-wrap');
  const activePaceCanvas = toggleSimChartEmpty(
    paceWrap,
    'sim-pace-chart',
    !hasPace,
    'Pace assumptions omitted',
    'Enter a Base Pace (s) above to project lap-by-lap pace curves without inventing assumptions.'
  );
  if (activePaceCanvas) {
    const datasets = results.map((r, idx) => {
      const pts = [];
      r.stints.forEach((st) => {
        (st.lapTimes || []).forEach((lt) => pts.push({ x: lt.lap, y: lt.timeSec }));
      });
      return {
        label: r.name,
        data: pts,
        borderColor: SIM_COLORS[idx % SIM_COLORS.length],
        backgroundColor: SIM_COLORS[idx % SIM_COLORS.length],
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 5,
        tension: 0.15,
      };
    });

    simPaceChartInstance = makeChart(activePaceCanvas, {
      type: 'line',
      data: { datasets },
      options: baseOptions({
        scales: {
          x: chartAxis({ type: 'linear', title: { display: true, text: 'Race Lap', color: '#9ca3af', font: { size: 10 } } }),
          y: chartAxis({
            title: { display: true, text: 'Projected Lap Time (s)', color: '#9ca3af', font: { size: 10 } },
            ticks: { callback: (v) => fmtLap(v) },
          }),
        },
        plugins: {
          tooltip: {
            callbacks: {
              title: (items) => (items?.[0]?.raw?.x ? `Lap ${items[0].raw.x}` : ''),
              label: (item) => `${item.dataset.label}: ${fmtLap(item.parsed.y)} (Simulated)`,
            },
          },
        },
      }),
    });
  }

  // Chart 2: Estimated Race Time Comparison
  const timeWrap = $('#sim-time-chart-wrap');
  const activeTimeCanvas = toggleSimChartEmpty(
    timeWrap,
    'sim-time-chart',
    !hasPace,
    'Total race time not estimated',
    'Provide a Base Pace (s) to compare projected total race times.'
  );
  if (activeTimeCanvas) {
    const timed = results.filter((r) => r.estimatedTotalTimeSec != null);
    simTimeChartInstance = makeChart(activeTimeCanvas, {
      type: 'bar',
      data: {
        labels: timed.map((r) => r.name),
        datasets: [
          {
            label: 'Delta to Fastest Strategy (s)',
            data: timed.map((r) => r.deltaToFastestSec ?? 0),
            backgroundColor: timed.map((_, idx) => SIM_COLORS[idx % SIM_COLORS.length]),
            borderRadius: 4,
          },
        ],
      },
      options: baseOptions({
        scales: {
          x: chartAxis(),
          y: chartAxis({
            beginAtZero: true,
            title: { display: true, text: 'Time Gap to Fastest (seconds)', color: '#9ca3af', font: { size: 10 } },
          }),
        },
        plugins: {
          tooltip: {
            callbacks: {
              label: (item) => {
                const r = timed[item.dataIndex];
                return `${r.estimatedTotalTimeStr} (+${(r.deltaToFastestSec ?? 0).toFixed(3)}s) [Simulated]`;
              },
            },
          },
        },
      }),
    });
  }

  // Chart 3: Lap-by-Lap Cumulative Gap (Strategy B - Strategy A)
  const deltaWrap = $('#sim-delta-chart-wrap');
  const crossBadge = $('#sim-crossover-badge');
  if (crossBadge) {
    crossBadge.innerHTML = simData.crossoverLap != null
      ? `<span class="badge badge--ok" style="font-family:var(--font-mono)">Crossover: Lap ${simData.crossoverLap}</span>`
      : '';
  }
  const deltas = simData.lapDeltas || [];
  const activeDeltaCanvas = toggleSimChartEmpty(
    deltaWrap,
    'sim-delta-chart',
    !hasPace || !deltas.length,
    'Lap-by-lap delta unavailable',
    'Provide a Base Pace (s) and at least 2 strategies to compare lap-by-lap cumulative gap (B − A).'
  );
  if (activeDeltaCanvas) {
    simDeltaChartInstance = makeChart(activeDeltaCanvas, {
        type: 'line',
        data: {
          datasets: [
            {
              label: `${results[1]?.name || 'Strategy B'} − ${results[0]?.name || 'Strategy A'} (s)`,
              data: deltas.map((d) => ({ x: d.lap, y: d.deltaBMinusA })),
              borderColor: '#38bdf8',
              backgroundColor: 'rgba(56, 189, 248, 0.12)',
              fill: true,
              borderWidth: 2,
              pointRadius: 0,
              pointHoverRadius: 5,
              tension: 0.15,
            },
          ],
        },
        options: baseOptions({
          scales: {
            x: chartAxis({ type: 'linear', title: { display: true, text: 'Race Lap', color: '#9ca3af', font: { size: 10 } } }),
            y: chartAxis({ title: { display: true, text: 'Cumulative Gap B − A (s)', color: '#9ca3af', font: { size: 10 } } }),
          },
          plugins: {
            tooltip: {
              callbacks: {
                title: (items) => (items?.[0]?.raw?.x ? `Lap ${items[0].raw.x}` : ''),
                label: (item) => {
                  const v = item.parsed.y;
                  const leader = v < 0 ? 'B ahead by' : (v > 0 ? 'A ahead by' : 'Even');
                  return `${leader} ${Math.abs(v).toFixed(2)}s (Simulated)`;
                },
              },
            },
          },
        }),
      });
  }
}

// ---------------------------------------------------------------------------
// Data Loading
// ---------------------------------------------------------------------------
function buildPreliminarySessionContext(sessionObj, race) {
  if (!sessionObj && !race) return null;
  const resolved = resolveStrategySessionState(null, sessionObj, race);
  const statusMap = {
    upcoming: 'Upcoming',
    live: 'Live',
    completed: 'Completed',
    unavailable: 'Unavailable',
  };
  return {
    sessionKey: sessionObj?.sessionKey || selectedSessionKey || '—',
    meetingKey: sessionObj?.meetingKey || null,
    sessionName: sessionObj?.sessionName || 'Race',
    sessionType: sessionObj?.sessionType || 'Race',
    circuitName: sessionObj?.circuitName || race?.circuit || 'Circuit',
    country: sessionObj?.country || race?.country || '',
    year: sessionObj?.year || currentSeason,
    status: statusMap[resolved.state] || sessionObj?.status || 'Unavailable',
    dateStart: resolved.dateStart,
    dateEnd: resolved.dateEnd,
    gmtOffset: resolved.gmtOffset,
    raceLaps: null,
    pitDataAvailable: false,
    tyreDataAvailable: false,
    compoundsUsed: [],
    driverStrategies: [],
  };
}

async function loadStrategy() {
  if (strategyAbortController) {
    strategyAbortController.abort();
  }
  strategyAbortController = new AbortController();
  const { signal } = strategyAbortController;

  const reqContext = {
    season: String(currentSeason),
    round: String(selectedRound ?? ''),
    sessionKey: String(selectedSessionKey || ''),
  };
  const reqId = strategyRequestTracker.next(reqContext);
  stopStrategyCountdown();
  destroyHistoricalCharts();

  const sessionObj = getSelectedSessionObj();
  const race = getSelectedRace();
  const sessionValid = Boolean(
    selectedSessionKey
    && (!race || !openf1Sessions.length || verifySessionBelongsToRace(selectedSessionKey, race, openf1Sessions, currentSeason))
  );

  if (!sessionValid) {
    const prelim = buildPreliminarySessionContext(null, race);
    if (prelim) {
      renderContextBanner(prelim, {
        source: 'jolpica',
        note: `No OpenF1 session found yet for ${race?.name || 'the selected event'} (${currentSeason}). Schedule is shown from calendar metadata.`,
      });
    } else {
      renderEmpty($('#strategy-context-card'), 'No OpenF1 session found for this Grand Prix', `No matching session was found for ${race?.name || 'the selected event'} (${currentSeason}). You can still run hypothetical simulations below.`);
    }
    renderEmptyTimelineState($('#strategy-timeline-card'), $('#strategy-actual-sub'), prelim);
    const det = $('#strategy-driver-detail-card');
    if (det) { det.style.display = 'none'; det.innerHTML = ''; }
    renderEmpty($('#strategy-patterns-grid'), 'Unavailable', 'No stint telemetry available.');
    renderPitsChart(null);
    renderEmpty($('#strategy-insights-list'), 'Unavailable', 'No stint telemetry available.');
    return;
  }

  const prelim = buildPreliminarySessionContext(sessionObj, race);
  const prelimState = resolveStrategySessionState(null, sessionObj, race);

  // Decoupled rendering: show session context & upcoming countdown immediately
  if (prelim) {
    renderContextBanner(prelim, null);
  }
  if (prelimState.state === 'upcoming') {
    renderEmptyTimelineState($('#strategy-timeline-card'), $('#strategy-actual-sub'), prelim);
    const det = $('#strategy-driver-detail-card');
    if (det) { det.style.display = 'none'; det.innerHTML = ''; }
  } else {
    setLoadingSkeletons();
    if (prelim) renderContextBanner(prelim, null);
  }

  try {
    const res = await api.getSessionStrategy(selectedSessionKey, currentSeason, race?.round || null, { signal });
    if (!strategyRequestTracker.isCurrent(reqId, reqContext)) return;

    currentStrategyData = res.data;
    currentMeta = res.meta;

    updateHeaderMeta(currentMeta);
    syncDriverSelect(currentStrategyData.drivers, currentStrategyData.driverStrategies);

    renderContextBanner(currentStrategyData, currentMeta);
    renderStrategyTimeline(currentStrategyData);
    renderDriverDetailTable(currentStrategyData);
    renderPatternComparison(currentStrategyData);
    renderPitsChart(currentStrategyData);
    renderInsights(currentStrategyData);

    // Sync simulator race distance & circuit defaults to selected Grand Prix
    syncSimulatorToCircuit(
      currentStrategyData.circuitName || race?.circuit,
      currentStrategyData.country || race?.country,
      currentStrategyData.raceLaps,
    );
    await runSimulation();
  } catch (err) {
    if (err?.isAborted || !strategyRequestTracker.isCurrent(reqId, reqContext)) return;
    console.error('Failed to load race strategy data:', err);
    destroyHistoricalCharts();
    syncSimulatorToCircuit(sessionObj?.circuitName || race?.circuit, sessionObj?.country || race?.country, null);

    // Preserve selected session context and show non-destructive telemetry notice
    if (prelim) {
      renderContextBanner(prelim, {
        source: 'openf1',
        note: `Telemetry service unavailable (${err?.message || 'Upstream error'}). Selected session info and Strategy Simulator remain available.`,
      });
    } else {
      renderError($('#strategy-context-card'), err, () => loadStrategy());
    }

    // If upcoming, keep the RACE NOT STARTED countdown visible; otherwise show contained error in timeline
    if (prelimState.state === 'upcoming') {
      renderEmptyTimelineState($('#strategy-timeline-card'), $('#strategy-actual-sub'), prelim);
    } else {
      renderError($('#strategy-timeline-card'), err, () => loadStrategy());
    }

    const det = $('#strategy-driver-detail-card');
    if (det) { det.style.display = 'none'; det.innerHTML = ''; }
    renderEmpty($('#strategy-patterns-grid'), 'Telemetry Unavailable', err?.message || 'Could not retrieve pit-stop pattern comparison.');
    renderPitsChart(null);
    renderEmpty($('#strategy-insights-list'), 'Telemetry Unavailable', 'Could not generate factual insights without upstream stint telemetry.');
  }
}

async function loadSeasonData(season, preferredContext = null) {
  const seasonReqId = strategySeasonTracker.next({ season: String(season) });
  currentSeason = season;
  setLoadingSkeletons();
  if (preferredContext) {
    updateSelectedRaceHeader(null, preferredContext);
  }

  try {
    const calRes = await api.getCalendar(season);
    if (!strategySeasonTracker.isCurrent(seasonReqId, { season: String(season) })) return;

    races = calRes.data || [];

    if (!races.length) {
      updateSelectedRaceHeader(null, null);
      renderEmpty($('#strategy-context-card'), `No races found for ${season}`, 'Select another season or use the Strategy Simulator below.');
      return;
    }

    const matched = findMatchingRace(races, preferredContext);
    const next = matched || pickDefaultRace(races);
    selectedRound = next.round;
    updateSelectedRaceHeader(next);

    const raceSel = $('#strategy-race-select');
    if (raceSel) {
      raceSel.innerHTML = races.map((r) => `
        <option value="${esc(r.round)}" ${String(r.round) === String(selectedRound) ? 'selected' : ''}>
          R${esc(r.round)} · ${esc(r.name)} (${esc(r.date)})
        </option>
      `).join('');
    }

    openf1Sessions = [];
    try {
      const sessRes = await api.getLiveTimingSessions(season);
      if (!strategySeasonTracker.isCurrent(seasonReqId, { season: String(season) })) return;
      if (Array.isArray(sessRes?.data)) openf1Sessions = sessRes.data;
    } catch (e) {
      if (!strategySeasonTracker.isCurrent(seasonReqId, { season: String(season) })) return;
      console.warn('OpenF1 session lookup skipped:', e);
    }

    syncSessionSelect(getSelectedRace(), preferredContext?.sessionKey);
    if (preferredContext) {
      syncUrlRaceContext(getSelectedRace(), getSelectedSessionObj());
    }
    await loadStrategy();
  } catch (err) {
    if (!strategySeasonTracker.isCurrent(seasonReqId, { season: String(season) })) return;
    console.error('Failed to initialize Strategy Lab season data:', err);
    renderError($('#strategy-context-card'), err, () => loadSeasonData(season));
  }
}

function bindEvents() {
  $('#strategy-season-select')?.addEventListener('change', async (e) => {
    store.set('season', e.target.value);
    const headerSel = $('#season-select');
    if (headerSel) headerSel.value = e.target.value;
    await loadSeasonData(e.target.value);
    const activeRace = getSelectedRace();
    if (activeRace) syncUrlRaceContext(activeRace, getSelectedSessionObj());
  });

  $('#strategy-race-select')?.addEventListener('change', async (e) => {
    selectedRound = e.target.value;
    const activeRace = getSelectedRace();
    updateSelectedRaceHeader(activeRace);
    syncSessionSelect(activeRace);
    syncUrlRaceContext(activeRace, getSelectedSessionObj());
    await loadStrategy();
  });

  $('#strategy-session-select')?.addEventListener('change', async (e) => {
    selectedSessionKey = e.target.value;
    syncUrlRaceContext(getSelectedRace(), getSelectedSessionObj());
    await loadStrategy();
  });

  $('#strategy-driver-select')?.addEventListener('change', (e) => {
    selectedDriverCode = e.target.value;
    if (currentStrategyData) {
      renderStrategyTimeline(currentStrategyData);
      renderDriverDetailTable(currentStrategyData);
    }
  });

  $('#btn-strategy-refresh')?.addEventListener('click', async () => {
    const reqIdAtClick = strategyRequestTracker.currentId() + 1;
    const btn = $('#btn-strategy-refresh');
    btn?.classList.add('loading');
    try {
      await loadStrategy();
    } finally {
      if (strategyRequestTracker.currentId() <= reqIdAtClick) {
        btn?.classList.remove('loading');
      }
    }
  });

  $('#btn-strat-focus')?.addEventListener('click', () => {
    timelineMode = 'focus';
    $('#btn-strat-focus').className = 'btn btn--sm btn--primary';
    $('#btn-strat-all').className = 'btn btn--sm btn--ghost';
    if (currentStrategyData) renderStrategyTimeline(currentStrategyData);
  });

  $('#btn-strat-all')?.addEventListener('click', () => {
    timelineMode = 'all';
    $('#btn-strat-all').className = 'btn btn--sm btn--primary';
    $('#btn-strat-focus').className = 'btn btn--sm btn--ghost';
    if (currentStrategyData) renderStrategyTimeline(currentStrategyData);
  });

  // Simulator delegated events
  const builder = $('#sim-strategies-builder');
  builder?.addEventListener('input', (e) => {
    const t = e.target;
    const sIdx = Number(t.dataset.strat);
    if (Number.isNaN(sIdx) || !simStrategies[sIdx]) return;

    if (t.classList.contains('sim-strat-name')) {
      simStrategies[sIdx].name = t.value;
    } else if (t.classList.contains('sim-stop-lap')) {
      const stIdx = Number(t.dataset.stop);
      if (simStrategies[sIdx].stops[stIdx]) {
        simStrategies[sIdx].stops[stIdx].lap = parseInt(t.value || '1', 10);
      }
    }
  });

  builder?.addEventListener('change', (e) => {
    const t = e.target;
    const sIdx = Number(t.dataset.strat);
    if (Number.isNaN(sIdx) || !simStrategies[sIdx]) return;

    if (t.classList.contains('sim-start-comp')) {
      simStrategies[sIdx].startingCompound = t.value;
    } else if (t.classList.contains('sim-stop-comp')) {
      const stIdx = Number(t.dataset.stop);
      if (simStrategies[sIdx].stops[stIdx]) {
        simStrategies[sIdx].stops[stIdx].compound = t.value;
      }
    }
  });

  builder?.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const sIdx = Number(btn.dataset.strat);
    if (Number.isNaN(sIdx) || !simStrategies[sIdx]) return;

    if (btn.classList.contains('sim-quick-stops')) {
      const nStops = parseInt(btn.dataset.stops || '1', 10);
      const fallbackCycle = ['S', 'M', 'H', 'S'];
      const startC = simStrategies[sIdx].startingCompound || 'M';
      const newStops = [];
      for (let i = 0; i < nStops; i++) {
        const lap = Math.max(1, Math.min(simGlobal.raceLaps - 1, Math.round(((i + 1) / (nStops + 1)) * simGlobal.raceLaps)));
        const comp = fallbackCycle[(i + 1) % fallbackCycle.length];
        newStops.push({ lap, compound: comp === startC && nStops === 1 ? 'H' : comp });
      }
      simStrategies[sIdx].stops = newStops;
      renderSimulatorBuilder();
      runSimulation();
    } else if (btn.classList.contains('sim-add-stop')) {
      const stops = simStrategies[sIdx].stops;
      const lastLap = stops.length ? stops[stops.length - 1].lap : 12;
      const nextLap = Math.min(simGlobal.raceLaps - 1, lastLap + 14);
      stops.push({ lap: Math.max(1, nextLap), compound: 'H' });
      renderSimulatorBuilder();
    } else if (btn.classList.contains('sim-remove-stop')) {
      const stIdx = Number(btn.dataset.stop);
      simStrategies[sIdx].stops.splice(stIdx, 1);
      renderSimulatorBuilder();
    } else if (btn.classList.contains('sim-remove-strat')) {
      if (simStrategies.length > 1) {
        simStrategies.splice(sIdx, 1);
        renderSimulatorBuilder();
      }
    }
  });

  $('#btn-sim-swap')?.addEventListener('click', async () => {
    if (simStrategies.length >= 2) {
      const tmp = simStrategies[0];
      simStrategies[0] = simStrategies[1];
      simStrategies[1] = tmp;
      renderSimulatorBuilder();
      await runSimulation();
    }
  });

  $('#btn-sim-add-strat')?.addEventListener('click', () => {
    if (simStrategies.length >= 4) {
      showSimError('You can compare up to 4 strategies at once.');
      return;
    }
    const labels = ['Strategy A', 'Strategy B', 'Strategy C', 'Strategy D'];
    const name = `${labels[simStrategies.length] || 'Strategy'} · Custom`;
    simStrategies.push({
      name,
      startingCompound: 'H',
      stops: [{ lap: Math.min(simGlobal.raceLaps - 5, 32), compound: 'S' }],
    });
    renderSimulatorBuilder();
  });

  $('#btn-sim-run')?.addEventListener('click', async () => {
    await runSimulation();
  });

  $('#btn-sim-reset')?.addEventListener('click', async () => {
    simGlobal = { raceLaps: 57, pitLossSec: 22.0, baseLapSec: 85.0, fuelEffectPerLap: 0.035 };
    if ($('#sim-race-laps')) $('#sim-race-laps').value = 57;
    if ($('#sim-pit-loss')) $('#sim-pit-loss').value = 22.0;
    if ($('#sim-base-lap')) $('#sim-base-lap').value = 85.0;
    if ($('#sim-fuel-effect')) $('#sim-fuel-effect').value = 0.035;
    simStrategies = defaultStrategiesConfig();
    renderSimulatorBuilder();
    await runSimulation();
  });
}

// ---------------------------------------------------------------------------
// Page Initialization
// ---------------------------------------------------------------------------
export default async function init() {
  const urlContext = readUrlRaceContext();
  const seasonSel = $('#strategy-season-select');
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

  window.addEventListener('pagehide', stopStrategyCountdown);
  window.addEventListener('beforeunload', stopStrategyCountdown);
  bindEvents();
  renderSimulatorBuilder();
  await Promise.all([
    loadSeasonData(currentSeason, urlContext),
    runSimulation(),
  ]);
}
