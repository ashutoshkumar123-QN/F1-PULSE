/**
 * F1 PULSE — Tyre Analysis Module
 *
 * Implements:
 * - Season, Grand Prix, Session, Driver and Compare Driver interactive selectors
 * - Session Location & Context Banner with source pills and data status
 * - Tyre Compound Overview (Soft, Medium, Hard, Intermediate, Wet) with stint/driver/lap metrics
 * - Stint Timeline with visual stacked bars, lap ranges, tyre starting age, and pit transitions
 * - Interactive timeline mode toggle ('Focus Selected' vs 'All Drivers')
 * - Tyre Pace Analysis with Chart.js:
 *   * Lap Time Progression by compound with pit in/out, standing start and outlier annotations
 *   * Stint-to-Stint Pace Performance (Mean vs Median lap times with consistency CV%)
 * - Tyre Degradation Analysis with defensible OLS regression slopes and motorsport methodology disclaimer
 * - Head-to-Head Driver Comparison with shared compound pace deltas and strategy divergence
 */

import * as api from '../api.js';
import { teamOf } from '../api.js';
import { getSeason } from '../components/header.js';
import { makeChart, chartAxis, baseOptions } from '../components/charts.js';
import { fmtLap } from '../data/model.js';
import { matchSessionsForRace as matchSessionsForEvent, verifySessionBelongsToRace, createLatestRequestTracker } from '../data/sessionMatch.js';
import { $, $$, esc, icon, refreshIcons, sourcePill, renderError, renderEmpty, store, countryFlag } from '../utils.js';

// Compound colors matching motorsport standards
const COMPOUND_COLORS = {
  S: '#ef4444',
  M: '#facc15',
  H: '#e5e7eb',
  I: '#22c55e',
  W: '#3b82f6',
};

const COMPOUND_NAMES = {
  S: 'Soft',
  M: 'Medium',
  H: 'Hard',
  I: 'Intermediate',
  W: 'Wet',
};

// State
let currentSeason = getSeason();
let races = [];
let selectedRound = null;
let openf1Sessions = [];
let selectedSessionKey = '';
let currentTyreData = null;
let currentMeta = null;
let selectedDriverCode = 'VER';
let selectedCompareCode = '';
let timelineMode = 'selected'; // 'selected' | 'all'
let paceChartInstance = null;
let stintPaceChartInstance = null;
let tyresAbortController = null;
const tyresRequestTracker = createLatestRequestTracker();
const seasonRequestTracker = createLatestRequestTracker();

// Formatters
function fmtLapTime(sec) {
  if (sec == null || sec === '' || Number.isNaN(Number(sec))) return '—';
  return fmtLap(sec);
}

function destroyCharts() {
  if (paceChartInstance) {
    paceChartInstance.destroy();
    paceChartInstance = null;
  }
  if (stintPaceChartInstance) {
    stintPaceChartInstance.destroy();
    stintPaceChartInstance = null;
  }
}

function updateHeaderMeta(meta) {
  const pill = $('#tyres-source-pill');
  if (pill) pill.innerHTML = sourcePill(meta);

  const timeEl = $('#tyres-updated-time');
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
  const circuit = params.get('circuit');
  const country = params.get('country');
  if (!season && !round && !race && !circuit && !country) return null;
  return { season, round, race, circuit, country };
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
  const titleEl = $('#tyres-page-title');
  const indicatorEl = $('#tyres-selected-race-indicator');
  const rName = race?.name || fallbackCtx?.race;
  const rRound = race?.round ?? fallbackCtx?.round;
  const rCountry = race?.country || fallbackCtx?.country;
  const rCircuit = race?.circuit || fallbackCtx?.circuit;

  if (titleEl) {
    titleEl.textContent = rName
      ? `${currentSeason} ${rName} — Tyre Strategy`
      : 'Tyre Analysis';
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
  url.searchParams.set('season', String(currentSeason));
  url.searchParams.set('round', String(race.round ?? ''));
  url.searchParams.set('race', String(race.name || ''));
  url.searchParams.set('circuit', String(race.circuit || ''));
  url.searchParams.set('country', String(race.country || ''));
  history.replaceState(null, '', url.toString());
}

function getSelectedRace() {
  return races.find((r) => String(r.round) === String(selectedRound)) || races[0] || null;
}

function matchSessionsForRace(race) {
  return matchSessionsForEvent(race, openf1Sessions, currentSeason);
}

function syncSessionSelect(race) {
  const sessionSel = $('#tyres-session-select');
  if (!sessionSel) return;

  const candidateSessions = matchSessionsForRace(race);
  if (!candidateSessions.length) {
    sessionSel.innerHTML = '<option value="">No sessions available</option>';
    selectedSessionKey = '';
    return;
  }

  // Prefer Race, then Qualifying, then first session
  const preferred = candidateSessions.find((s) => (s.sessionType || s.sessionName || '').toLowerCase().includes('race'))
    || candidateSessions.find((s) => (s.sessionType || s.sessionName || '').toLowerCase().includes('qual'))
    || candidateSessions[0];

  selectedSessionKey = String(preferred.sessionKey);

  sessionSel.innerHTML = candidateSessions.map((s) => {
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

function syncDriverSelects(drivers) {
  const driverSel = $('#tyres-driver-select');
  const compareSel = $('#tyres-compare-select');
  if (!driverSel || !compareSel || !Array.isArray(drivers) || !drivers.length) return;

  const driverList = drivers.map((d) => ({
    code: d.driver_code || d.code || d.driverCode || 'DRV',
    number: d.driver_number || d.number || d.driverNumber || '',
    name: d.driver_name || d.name || d.driverName || 'Driver',
    team: d.team_name || d.team || d.teamName || '',
    color: d.team_color || d.color || d.teamColor || '#9ca3af',
  }));

  // Ensure selectedDriverCode exists in driverList
  if (!driverList.some((d) => d.code === selectedDriverCode)) {
    selectedDriverCode = driverList[0].code;
  }

  // Ensure selectedCompareCode is valid
  if (selectedCompareCode && !driverList.some((d) => d.code === selectedCompareCode)) {
    selectedCompareCode = '';
  }

  driverSel.innerHTML = driverList.map((d) => `
    <option value="${esc(d.code)}" ${d.code === selectedDriverCode ? 'selected' : ''}>
      ${esc(d.code)} · ${esc(d.name)}${d.number ? ` (#${esc(d.number)})` : ''}
    </option>
  `).join('');

  compareSel.innerHTML = `
    <option value="" ${!selectedCompareCode ? 'selected' : ''}>Compare Driver: None</option>
    ${driverList
      .filter((d) => d.code !== selectedDriverCode)
      .map((d) => `
        <option value="${esc(d.code)}" ${d.code === selectedCompareCode ? 'selected' : ''}>
          Compare: ${esc(d.code)} · ${esc(d.name)}
        </option>
      `).join('')}
  `;
}

function setLoadingSkeletons() {
  const ctx = $('#tyres-context-card');
  if (ctx) ctx.innerHTML = '<div class="card skeleton" style="height:110px"></div>';

  const comp = $('#tyres-compounds-grid');
  if (comp) comp.innerHTML = '<div class="card skeleton" style="height:130px"></div><div class="card skeleton" style="height:130px"></div><div class="card skeleton" style="height:130px"></div>';

  const timeCard = $('#tyres-timeline-card');
  if (timeCard) timeCard.innerHTML = '<div class="skeleton" style="height:260px"></div>';

  const deg = $('#tyres-degradation-card');
  if (deg) deg.innerHTML = '<div class="skeleton" style="height:180px"></div>';

  const cmp = $('#tyres-comparison-card');
  if (cmp) cmp.innerHTML = '<div class="skeleton" style="height:220px"></div>';
}

// ---------------------------------------------------------------------------
// Render: Context Banner
// ---------------------------------------------------------------------------
function renderContextBanner(data, meta) {
  const container = $('#tyres-context-card');
  if (!container) return;

  if (!data) {
    renderEmpty(container, 'Session unavailable', 'Please select a session from the dropdown above.');
    return;
  }

  const selectedRace = getSelectedRace();
  const sessionType = data.sessionType || (data.sessionName ? data.sessionName : 'Race');
  const heading = selectedRace
    ? `${selectedRace.name} — ${sessionType}`
    : (data.sessionName || 'Grand Prix Session');

  let circuitDisplay = 'Circuit';
  if (data.circuitName && data.circuitName !== 'Circuit') {
    circuitDisplay = `${data.circuitName}${data.country ? ' · ' + data.country : ''}`;
  } else if (selectedRace?.circuit) {
    circuitDisplay = `${selectedRace.circuit}${selectedRace.country ? ' · ' + selectedRace.country : ''}`;
  }

  const sessionYear = data.year || selectedRace?.year || currentSeason;
  const statusClass = (data.status || '').toLowerCase() === 'live' ? 'badge--danger'
    : (data.status || '').toLowerCase() === 'upcoming' ? 'badge--warn' : 'badge--ok';

  const partialNote = meta?.note ? `
    <div style="margin-top:var(--sp-2);padding:var(--sp-2) var(--sp-3);background:rgba(250,204,21,0.08);border:1px solid rgba(250,204,21,0.2);border-radius:var(--radius-sm);font-size:var(--fs-xs);color:var(--amber);display:flex;align-items:center;gap:var(--sp-2)">
      ${icon('info', 'i-sm')} <span>${esc(meta.note)}</span>
    </div>
  ` : '';

  container.innerHTML = `
    <div class="card" style="padding:var(--sp-4) var(--sp-5);display:flex;flex-direction:column;gap:var(--sp-3)">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:var(--sp-3)">
        <div>
          <div style="display:flex;align-items:center;gap:var(--sp-2);margin-bottom:var(--sp-1)">
            <span class="badge ${statusClass}">${esc(data.status || 'Completed')}</span>
            <span style="font-family:var(--font-mono);font-size:var(--fs-xs);color:var(--text-muted)">Session #${esc(data.sessionKey)}</span>
          </div>
          <h2 style="font-size:var(--fs-xl);font-weight:700;margin:0;line-height:1.2">
            ${esc(heading)}
          </h2>
          <p style="color:var(--text-secondary);font-size:var(--fs-sm);margin:var(--sp-1) 0 0 0">
            ${esc(circuitDisplay)} (${esc(sessionYear)})
          </p>
        </div>
        <div style="display:flex;gap:var(--sp-4);align-items:center;flex-wrap:wrap">
          <div style="text-align:right">
            <span style="display:block;font-size:0.7rem;text-transform:uppercase;color:var(--text-muted);letter-spacing:0.05em">Field Drivers</span>
            <span style="font-family:var(--font-mono);font-size:var(--fs-lg);font-weight:700;color:var(--text-primary)">
              ${data.drivers?.length || 0}
            </span>
          </div>
          <div style="text-align:right">
            <span style="display:block;font-size:0.7rem;text-transform:uppercase;color:var(--text-muted);letter-spacing:0.05em">Stints Recorded</span>
            <span style="font-family:var(--font-mono);font-size:var(--fs-lg);font-weight:700;color:var(--text-primary)">
              ${data.stints?.length || 0}
            </span>
          </div>
          <div style="text-align:right">
            <span style="display:block;font-size:0.7rem;text-transform:uppercase;color:var(--text-muted);letter-spacing:0.05em">Compounds Active</span>
            <span style="font-family:var(--font-mono);font-size:var(--fs-lg);font-weight:700;color:var(--text-primary)">
              ${data.compounds?.length || 0}
            </span>
          </div>
        </div>
      </div>
      ${partialNote}
    </div>
  `;
  refreshIcons();
}

// ---------------------------------------------------------------------------
// Render: Compound Overview Cards
// ---------------------------------------------------------------------------
function renderCompoundOverview(compounds) {
  const container = $('#tyres-compounds-grid');
  if (!container) return;

  if (!Array.isArray(compounds) || !compounds.length) {
    renderEmpty(container, 'No compound usage recorded', 'No tyre compounds were utilized in this session.');
    return;
  }

  container.innerHTML = compounds.map((c) => {
    const code = c.compound || 'M';
    const color = c.color || COMPOUND_COLORS[code] || '#9ca3af';
    const name = c.name || COMPOUND_NAMES[code] || code;
    const avgLen = c.avgStintLength != null ? `${Number(c.avgStintLength).toFixed(1)} laps` : '—';

    return `
      <div class="tyre-compound-card" style="--compound-c:${esc(color)}">
        <div class="tyre-compound-head">
          <div style="display:flex;align-items:center;gap:var(--sp-2)">
            <span class="tyre-pill tyre-pill--${esc(code)}">${esc(code)}</span>
            <span style="font-weight:600;font-size:var(--fs-sm);color:var(--text-primary)">${esc(name)}</span>
          </div>
          <span style="font-family:var(--font-mono);font-size:var(--fs-xs);color:var(--text-muted)">Pirelli</span>
        </div>
        <div class="tyre-compound-metrics">
          <div class="tyre-compound-metric">
            <span class="val">${c.stintsCount || 0}</span>
            <span class="lbl">Stints Run</span>
          </div>
          <div class="tyre-compound-metric">
            <span class="val">${c.driversCount || 0}</span>
            <span class="lbl">Drivers Used</span>
          </div>
          <div class="tyre-compound-metric">
            <span class="val">${c.totalLaps || 0}</span>
            <span class="lbl">Total Laps</span>
          </div>
          <div class="tyre-compound-metric">
            <span class="val">${avgLen}</span>
            <span class="lbl">Avg Stint</span>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// ---------------------------------------------------------------------------
// Render: Stint Timeline
// ---------------------------------------------------------------------------
function renderStintTimeline(stints, drivers, selectedDriver, comparison, mode) {
  const card = $('#tyres-timeline-card');
  const sub = $('#tyres-timeline-sub');
  if (!card) return;

  if (!Array.isArray(stints) || !stints.length) {
    renderEmpty(card, 'No tyre stint data available', 'Stint allocations and pit sequences are not available for this session state.');
    if (sub) sub.textContent = 'No stint records available for this session.';
    return;
  }

  // Calculate max lap across all stints
  let maxLap = 1;
  stints.forEach((s) => {
    const end = s.endLap || (s.startLap + s.lapsCount - 1) || 1;
    if (end > maxLap) maxLap = end;
  });
  if (maxLap < 10) maxLap = 57;

  // Group stints by driver
  const stintsByDriver = new Map();
  stints.forEach((s) => {
    const code = s.driverCode || 'DRV';
    if (!stintsByDriver.has(code)) stintsByDriver.set(code, []);
    stintsByDriver.get(code).push(s);
  });

  // Map drivers metadata
  const driverMap = new Map();
  if (Array.isArray(drivers)) {
    drivers.forEach((d) => {
      const code = d.driver_code || d.code || d.driverCode;
      if (code) {
        driverMap.set(code, {
          code,
          name: d.driver_name || d.name || d.driverName || code,
          number: d.driver_number || d.number || d.driverNumber || '',
          team: d.team_name || d.team || d.teamName || '',
          color: d.team_color || d.color || d.teamColor || '#9ca3af',
        });
      }
    });
  }

  // Determine list of drivers to display
  let displayDriverCodes = [];
  const primaryCode = selectedDriver?.driverCode || selectedDriverCode;
  const compareCode = comparison?.driver2?.driverCode || selectedCompareCode;

  if (mode === 'selected') {
    displayDriverCodes = [primaryCode];
    if (compareCode && compareCode !== primaryCode && stintsByDriver.has(compareCode)) {
      displayDriverCodes.push(compareCode);
    }
    if (sub) {
      sub.textContent = `Focusing on ${displayDriverCodes.join(' & ')} across ${maxLap} laps. Toggle "All Drivers" to view entire field.`;
    }
  } else {
    displayDriverCodes = Array.from(stintsByDriver.keys());
    // Sort selected driver to top, then alphabetical
    displayDriverCodes.sort((a, b) => {
      if (a === primaryCode) return -1;
      if (b === primaryCode) return 1;
      if (a === compareCode) return -1;
      if (b === compareCode) return 1;
      return a.localeCompare(b);
    });
    if (sub) {
      sub.textContent = `Displaying all ${displayDriverCodes.length} drivers across ${maxLap} laps.`;
    }
  }

  // Build ruler tick marks
  const tickStep = maxLap > 50 ? 10 : maxLap > 25 ? 5 : 2;
  const rulerTicks = [];
  for (let l = 1; l <= maxLap; l += tickStep) {
    const pct = ((l - 1) / (maxLap - 1 || 1)) * 100;
    rulerTicks.push(`
      <div class="timeline-ruler-tick" style="left:calc(140px + (100% - 140px) * ${pct / 100})">
        <span>L${l}</span>
      </div>
    `);
  }
  // Always include end lap
  if ((maxLap - 1) % tickStep !== 0) {
    rulerTicks.push(`
      <div class="timeline-ruler-tick" style="left:calc(100% - 6px)">
        <span>L${maxLap}</span>
      </div>
    `);
  }

  // Build driver rows
  const driverRows = displayDriverCodes.map((code) => {
    const dStints = stintsByDriver.get(code) || [];
    const meta = driverMap.get(code) || {
      code,
      name: code,
      number: '',
      team: '',
      color: '#9ca3af',
    };
    const isSelected = code === primaryCode || code === compareCode;

    // Sort stints by stint number / start lap
    dStints.sort((a, b) => a.startLap - b.startLap);

    const stintBlocks = dStints.map((stint, idx) => {
      const cCode = stint.compound || 'M';
      const color = COMPOUND_COLORS[cCode] || '#facc15';
      const laps = stint.lapsCount || (stint.endLap - stint.startLap + 1) || 1;
      const widthPct = Math.max(2, (laps / maxLap) * 100);
      const startLap = stint.startLap || 1;
      const endLap = stint.endLap || (startLap + laps - 1);
      const age = stint.tyreAgeAtStart || 0;
      const ageBadge = age > 0 ? `<span class="stint-age-badge">+${age}L</span>` : '<span class="stint-age-badge" style="background:rgba(0,0,0,0.2)">New</span>';

      const pitNote = stint.pitDuration ? ` · Pit: ${Number(stint.pitDuration).toFixed(1)}s` : '';
      const tooltip = `Stint ${stint.stintNumber || (idx + 1)}: ${esc(stint.compoundName || cCode)} (${age > 0 ? `+${age}L Used` : 'New'}), Laps ${startLap}–${endLap} (${laps} laps)${pitNote}`;

      return `
        <div class="timeline-stint-block ${esc(cCode)}"
             style="flex:${laps};--compound-bg:${esc(color)};min-width:${widthPct > 5 ? '48px' : '24px'}"
             title="${esc(tooltip)}"
             role="button"
             tabindex="0"
             aria-label="${esc(tooltip)}">
          <span class="stint-pill">${esc(cCode)}</span>
          ${widthPct > 6 ? `<span class="stint-laps">L${startLap}–${endLap} (${laps}L)</span>` : ''}
          ${widthPct > 12 ? ageBadge : ''}
        </div>
      `;
    }).join('');

    return `
      <div class="timeline-row ${isSelected ? 'timeline-row--selected' : ''}" style="--team-c:${esc(meta.color)}">
        <div class="timeline-driver-info">
          <div class="timeline-driver-color"></div>
          <div class="timeline-driver-text">
            <span class="timeline-driver-code">${esc(meta.code)}${meta.number ? ` <span style="font-size:0.75rem;color:var(--text-muted);font-weight:400">#${esc(meta.number)}</span>` : ''}</span>
            <span class="timeline-driver-team" title="${esc(meta.team || meta.name)}">${esc(meta.team || meta.name)}</span>
          </div>
        </div>
        <div class="timeline-track">
          ${stintBlocks}
        </div>
      </div>
    `;
  }).join('');

  card.innerHTML = `
    <div class="timeline-container">
      <div class="timeline-ruler">
        ${rulerTicks.join('')}
      </div>
      <div style="display:flex;flex-direction:column;gap:var(--sp-1)">
        ${driverRows}
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Render: Tyre Pace Analysis Charts & Empty-State Classification
// ---------------------------------------------------------------------------
function classifyTyrePaceState({ data = null, meta = null, selectedDriver = null, error = null } = {}) {
  if (error) {
    const msg = String(error?.message || error?.detail || '').toLowerCase();
    const isRateLimit = error?.status === 429 || msg.includes('429') || msg.includes('rate limit');
    if (isRateLimit) {
      return {
        kind: 'rate_limited',
        paceTitle: 'Rate-limited by upstream provider',
        paceDesc: 'OpenF1 is temporarily rate-limiting requests. Please wait a few seconds and click Refresh.',
        stintTitle: 'Rate-limited by upstream provider',
        stintDesc: 'Stint pace summary will load once the upstream rate limit clears.',
      };
    }
    return {
      kind: 'api_failure',
      paceTitle: 'Telemetry request failed',
      paceDesc: error?.message ? `Could not load lap telemetry (${error.message}).` : 'Could not load lap telemetry from the backend.',
      stintTitle: 'Telemetry request failed',
      stintDesc: 'Stint pace summary is unavailable due to an upstream API error.',
    };
  }

  const noteStr = String(meta?.note || '').toLowerCase();
  if (noteStr.includes('429') || noteStr.includes('rate limit')) {
    return {
      kind: 'rate_limited',
      paceTitle: 'Rate-limited by upstream provider',
      paceDesc: meta.note,
      stintTitle: 'Rate-limited by upstream provider',
      stintDesc: 'Stint pace summary is temporarily unavailable due to rate limiting.',
    };
  }

  const status = String(data?.status || '').toLowerCase();
  if (status === 'upcoming') {
    return {
      kind: 'upcoming',
      paceTitle: 'Upcoming session — race has not started',
      paceDesc: 'Lap pace telemetry will appear once the session begins and cars complete timed laps.',
      stintTitle: 'Upcoming session — race has not started',
      stintDesc: 'Stint pace summary will populate after the first pit stints are recorded.',
    };
  }

  if (noteStr.includes('unavailable upstream sources') && noteStr.includes('laps')) {
    return {
      kind: 'api_failure',
      paceTitle: 'Lap telemetry source unavailable',
      paceDesc: meta.note,
      stintTitle: 'Lap telemetry source unavailable',
      stintDesc: 'Stint pace averages cannot be computed without lap timing records.',
    };
  }

  const stints = Array.isArray(selectedDriver?.paceByStint) ? selectedDriver.paceByStint : [];
  if (!stints.length) {
    if (status === 'live') {
      return {
        kind: 'live_no_laps',
        paceTitle: 'Live session — no lap data yet',
        paceDesc: 'Waiting for completed timed laps from the live timing feed.',
        stintTitle: 'Live session — no stint pace yet',
        stintDesc: 'Stint pace summary will appear as drivers complete laps.',
      };
    }
    return {
      kind: 'completed_no_laps',
      paceTitle: 'Completed session — no lap records returned',
      paceDesc: 'No stint or lap timing records were returned by OpenF1 for this driver/session.',
      stintTitle: 'Completed session — no stint records returned',
      stintDesc: 'No stint pace summary is available for this session.',
    };
  }

  const totalLapEntries = stints.reduce((acc, s) => acc + (Array.isArray(s.laps) ? s.laps.length : 0), 0);
  const hasTimedLap = stints.some((s) => (s.laps || []).some((l) => l.timeSec != null && l.timeSec > 0));
  if (!hasTimedLap) {
    if (totalLapEntries === 0) {
      return status === 'live'
        ? {
            kind: 'live_no_laps',
            paceTitle: 'Live session — no lap data yet',
            paceDesc: 'Stints are active, but no completed lap times have been recorded yet.',
            stintTitle: 'Live session — no stint pace yet',
            stintDesc: 'Stint pace summary requires completed timed laps.',
          }
        : {
            kind: 'completed_no_laps',
            paceTitle: 'Completed session — no lap records returned',
            paceDesc: 'Stint allocations exist, but no lap records were returned for this driver.',
            stintTitle: 'Completed session — no stint pace available',
            stintDesc: 'Stint pace summary requires recorded lap times.',
          };
    }
    return {
      kind: 'missing_lap_times',
      paceTitle: 'Lap records missing valid lap times',
      paceDesc: 'Lap entries were returned for this driver, but none contain a valid lap duration.',
      stintTitle: 'Stint pace unavailable — missing lap times',
      stintDesc: 'Mean and median stint pace cannot be calculated without valid lap durations.',
    };
  }

  return { kind: 'valid' };
}

function showChartEmptyState(canvasEl, emptyEl, legendEl, title, message) {
  if (legendEl) legendEl.innerHTML = '';
  if (canvasEl) canvasEl.hidden = true;
  if (emptyEl) {
    emptyEl.hidden = false;
    emptyEl.innerHTML = `<h3>${esc(title)}</h3><p>${esc(message)}</p>`;
  }
}

function showChartCanvas(canvasEl, emptyEl) {
  if (emptyEl) {
    emptyEl.hidden = true;
    emptyEl.innerHTML = '';
  }
  if (canvasEl) canvasEl.hidden = false;
}

function renderPaceChartEmptyStates(stateInfo) {
  destroyCharts();
  const paceCanvas = $('#tyres-pace-chart');
  const paceEmpty = $('#tyres-pace-empty');
  const paceLegend = $('#tyres-pace-legend');
  const stintCanvas = $('#tyres-stint-pace-chart');
  const stintEmpty = $('#tyres-stint-pace-empty');
  const stintLegend = $('#tyres-stint-legend');

  showChartEmptyState(
    paceCanvas,
    paceEmpty,
    paceLegend,
    stateInfo?.paceTitle || 'No lap pace telemetry',
    stateInfo?.paceDesc || 'Lap-by-lap pace records are unavailable for this driver.'
  );
  showChartEmptyState(
    stintCanvas,
    stintEmpty,
    stintLegend,
    stateInfo?.stintTitle || 'No stint pace summary',
    stateInfo?.stintDesc || 'Stint comparison requires completed race laps.'
  );
}

function renderPaceCharts(selectedDriver, comparison, data = currentTyreData, meta = currentMeta) {
  destroyCharts();

  const paceCanvas = $('#tyres-pace-chart');
  const paceEmpty = $('#tyres-pace-empty');
  const stintCanvas = $('#tyres-stint-pace-chart');
  const stintEmpty = $('#tyres-stint-pace-empty');
  const paceLegend = $('#tyres-pace-legend');
  const stintLegend = $('#tyres-stint-legend');

  const stateInfo = classifyTyrePaceState({ data, meta, selectedDriver });
  if (stateInfo.kind !== 'valid') {
    renderPaceChartEmptyStates(stateInfo);
    return;
  }

  // --- CHART 1: Lap Time Progression ---
  const d1Stints = selectedDriver.paceByStint;
  const d2Stints = comparison?.driver2?.paceByStint || [];
  const compDriver = comparison?.driver2 || null;

  // Build datasets for Primary Driver
  const progressionDatasets = [];
  const legendItems = [];

  d1Stints.forEach((stint) => {
    const cCode = stint.compound || 'M';
    const color = COMPOUND_COLORS[cCode] || '#facc15';
    const cName = stint.compoundName || COMPOUND_NAMES[cCode] || cCode;
    const label = `${selectedDriver.driverCode} · Stint ${stint.stintNumber} (${cName})`;

    const pointColors = [];
    const pointRadii = [];
    const pointStyles = [];
    const pointBorderColors = [];
    const dataPoints = [];

    (stint.laps || []).forEach((lap) => {
      if (lap.timeSec != null && lap.timeSec > 0) {
        dataPoints.push({ x: lap.lap, y: lap.timeSec, lapData: lap });

        if (lap.isValid) {
          pointColors.push(color);
          pointRadii.push(3);
          pointStyles.push('circle');
          pointBorderColors.push(color);
        } else {
          // Outlier or pit lap: hollow triangle with alert border
          pointColors.push('transparent');
          pointRadii.push(5);
          pointStyles.push('triangle');
          pointBorderColors.push('#f87171');
        }
      }
    });

    if (dataPoints.length) {
      progressionDatasets.push({
        label,
        data: dataPoints,
        borderColor: color,
        backgroundColor: color,
        borderWidth: 2,
        tension: 0.15,
        spanGaps: false,
        pointBackgroundColor: pointColors,
        pointBorderColor: pointBorderColors,
        pointRadius: pointRadii,
        pointHoverRadius: 6,
        pointStyle: pointStyles,
      });

      legendItems.push(`
        <span style="display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-xs);font-family:var(--font-mono);color:var(--text-secondary)">
          <span class="tyre-pill tyre-pill--${esc(cCode)}" style="width:14px;height:14px;font-size:8px">${esc(cCode)}</span>
          ${esc(selectedDriver.driverCode)} S${stint.stintNumber}
        </span>
      `);
    }
  });

  // If Comparison Driver is selected, add their progression
  if (compDriver && d2Stints.length) {
    const d2Color = compDriver.teamColor || '#60a5fa';

    d2Stints.forEach((stint) => {
      const cCode = stint.compound || 'M';
      const cName = stint.compoundName || COMPOUND_NAMES[cCode] || cCode;
      const label = `${compDriver.driverCode} · Stint ${stint.stintNumber} (${cName})`;
      const dataPoints = [];

      (stint.laps || []).forEach((lap) => {
        if (lap.timeSec != null && lap.timeSec > 0) {
          dataPoints.push({ x: lap.lap, y: lap.timeSec, lapData: lap });
        }
      });

      if (dataPoints.length) {
        progressionDatasets.push({
          label,
          data: dataPoints,
          borderColor: d2Color,
          backgroundColor: d2Color,
          borderWidth: 1.5,
          borderDash: [5, 4],
          tension: 0.15,
          spanGaps: false,
          pointRadius: 2,
          pointHoverRadius: 5,
        });
      }
    });

    if (progressionDatasets.some((ds) => ds.label.startsWith(`${compDriver.driverCode} ·`))) {
      legendItems.push(`
        <span style="display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-xs);font-family:var(--font-mono);color:var(--text-secondary)">
          <span style="width:16px;height:2px;border-top:2px dashed ${esc(d2Color)}"></span>
          ${esc(compDriver.driverCode)} (Dashed)
        </span>
      `);
    }
  }

  if (paceCanvas && progressionDatasets.length) {
    showChartCanvas(paceCanvas, paceEmpty);
    legendItems.push(`
      <span style="display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-xs);color:var(--text-muted)">
        <span style="color:#f87171;font-size:10px">▲</span> Excluded (Pit / Outlier)
      </span>
    `);
    if (paceLegend) paceLegend.innerHTML = legendItems.join('<span style="color:var(--border)">·</span>');

    paceChartInstance = makeChart(paceCanvas, {
      type: 'line',
      data: { datasets: progressionDatasets },
      options: baseOptions({
        scales: {
          x: chartAxis({
            type: 'linear',
            title: { display: true, text: 'Lap Number', color: '#9ca3af', font: { size: 10 } },
            ticks: { stepSize: 5 },
          }),
          y: chartAxis({
            title: { display: true, text: 'Lap Time', color: '#9ca3af', font: { size: 10 } },
            ticks: {
              callback: (val) => fmtLapTime(val),
            },
          }),
        },
        plugins: {
          tooltip: {
            callbacks: {
              title: (items) => (items?.[0]?.raw?.x ? `Lap ${items[0].raw.x}` : ''),
              label: (item) => {
                const raw = item.raw;
                const time = fmtLapTime(raw.y);
                const base = `${item.dataset.label}: ${time}`;
                if (raw?.lapData?.isValid === false) {
                  const reason = raw.lapData.filterReason || 'Excluded from regression';
                  return [base, `⚠ ${reason}`];
                }
                return base;
              },
            },
          },
        },
      }),
    });
  } else {
    showChartEmptyState(
      paceCanvas,
      paceEmpty,
      paceLegend,
      'Lap records missing valid lap times',
      'No valid lap durations were available to plot for this driver.'
    );
  }

  // --- CHART 2: Stint Pace Performance (Bar Chart) ---
  const stintLabels = [];
  const meanPaceData = [];
  const medianPaceData = [];
  const d2MeanPaceData = [];

  d1Stints.forEach((stint) => {
    stintLabels.push(`S${stint.stintNumber} (${stint.compound || 'M'})`);
    meanPaceData.push(stint.meanLapSec || null);
    medianPaceData.push(stint.medianLapSec || null);
  });

  if (compDriver && d2Stints.length) {
    d2Stints.forEach((stint, idx) => {
      if (idx < stintLabels.length) {
        d2MeanPaceData.push(stint.meanLapSec || null);
      }
    });
  }

  const allSecs = [...meanPaceData, ...medianPaceData, ...d2MeanPaceData].filter((v) => v != null && v > 0);
  if (stintCanvas && stintLabels.length && allSecs.length) {
    showChartCanvas(stintCanvas, stintEmpty);
    const stintDatasets = [
      {
        label: `${selectedDriver.driverCode} Mean Pace`,
        data: meanPaceData,
        backgroundColor: '#facc15',
        borderRadius: 4,
      },
      {
        label: `${selectedDriver.driverCode} Median Pace`,
        data: medianPaceData,
        backgroundColor: '#3b82f6',
        borderRadius: 4,
      },
    ];

    if (compDriver && d2MeanPaceData.some((v) => v != null && v > 0)) {
      stintDatasets.push({
        label: `${compDriver.driverCode} Mean Pace`,
        data: d2MeanPaceData,
        backgroundColor: '#f97316',
        borderRadius: 4,
      });
    }

    if (stintLegend) {
      stintLegend.innerHTML = stintDatasets.map((d) => `
        <span style="display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-xs);font-family:var(--font-mono);color:var(--text-secondary)">
          <span style="width:10px;height:10px;background:${d.backgroundColor};border-radius:2px"></span>
          ${esc(d.label)}
        </span>
      `).join('<span style="color:var(--border)">·</span>');
    }

    const minSec = Math.floor(Math.min(...allSecs)) - 1;
    const maxSec = Math.ceil(Math.max(...allSecs)) + 1;

    stintPaceChartInstance = makeChart(stintCanvas, {
      type: 'bar',
      data: {
        labels: stintLabels,
        datasets: stintDatasets,
      },
      options: baseOptions({
        scales: {
          x: chartAxis({
            title: { display: true, text: 'Stint Sequence', color: '#9ca3af', font: { size: 10 } },
          }),
          y: chartAxis({
            min: minSec,
            max: maxSec,
            title: { display: true, text: 'Lap Pace (mm:ss.sss)', color: '#9ca3af', font: { size: 10 } },
            ticks: {
              callback: (val) => fmtLapTime(val),
            },
          }),
        },
        plugins: {
          tooltip: {
            callbacks: {
              label: (item) => `${item.dataset.label}: ${fmtLapTime(item.parsed.y)}`,
            },
          },
        },
      }),
    });
  } else {
    showChartEmptyState(
      stintCanvas,
      stintEmpty,
      stintLegend,
      'No stint pace summary available',
      'Clean representative laps are required to compute mean and median stint pace.'
    );
  }
}

// ---------------------------------------------------------------------------
// Render: Tyre Degradation Analysis
// ---------------------------------------------------------------------------
function renderDegradationAnalysis(selectedDriver, filteringPolicy) {
  const container = $('#tyres-degradation-card');
  if (!container) return;

  if (!selectedDriver || !Array.isArray(selectedDriver.paceByStint) || !selectedDriver.paceByStint.length) {
    renderEmpty(container, 'No degradation data available', 'Degradation slopes require clean consecutive laps in completed stints.');
    return;
  }

  const stintCards = selectedDriver.paceByStint.map((stint) => {
    const cCode = stint.compound || 'M';
    const cColor = COMPOUND_COLORS[cCode] || '#facc15';
    const cName = stint.compoundName || COMPOUND_NAMES[cCode] || cCode;
    const slope = stint.degradationSlopeSecPerLap;

    let slopeText = '—';
    let slopeClass = 'is-neutral';
    let slopeDesc = 'Insufficient clean laps (<4 laps)';

    if (slope != null) {
      const sign = slope > 0 ? '+' : '';
      slopeText = `${sign}${slope.toFixed(3)} s/lap`;
      if (slope > 0.05) {
        slopeClass = 'is-positive';
        slopeDesc = 'High pace degradation observed';
      } else if (slope > 0) {
        slopeClass = 'is-positive';
        slopeDesc = 'Moderate tyre degradation';
      } else {
        slopeClass = 'is-negative';
        slopeDesc = 'Negative pace slope observed (lap times decreasing over stint)';
      }
    }

    const cvText = stint.consistencyCV != null ? `${stint.consistencyCV.toFixed(2)}%` : '—';
    const cleanLaps = `${stint.validLaps || 0} / ${stint.totalLaps || 0}`;

    return `
      <div class="degradation-stint-card" style="border-top:2px solid ${esc(cColor)}">
        <div class="degradation-stint-head">
          <div style="display:flex;align-items:center;gap:var(--sp-2)">
            <span class="tyre-pill tyre-pill--${esc(cCode)}">${esc(cCode)}</span>
            <span style="font-weight:600;font-size:var(--fs-sm);color:var(--text-primary)">
              Stint ${stint.stintNumber} · ${esc(cName)}
            </span>
          </div>
          <span style="font-size:var(--fs-xs);color:var(--text-muted);font-family:var(--font-mono)">
            L${stint.startLap}–L${stint.endLap}
          </span>
        </div>
        <div>
          <span style="display:block;font-size:0.7rem;text-transform:uppercase;color:var(--text-muted);letter-spacing:0.05em">
            Pace Slope (Δt / Δlap)
          </span>
          <div class="degradation-slope-val ${slopeClass}">${esc(slopeText)}</div>
          <span style="font-size:var(--fs-xs);color:var(--text-secondary)">${esc(slopeDesc)}</span>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--sp-2);margin-top:auto;padding-top:var(--sp-2);border-top:1px solid var(--border-soft)">
          <div>
            <span style="display:block;font-size:0.68rem;text-transform:uppercase;color:var(--text-muted)">Clean Laps</span>
            <span style="font-family:var(--font-mono);font-size:var(--fs-sm);font-weight:600">${cleanLaps}</span>
          </div>
          <div>
            <span style="display:block;font-size:0.68rem;text-transform:uppercase;color:var(--text-muted)">Pace CV%</span>
            <span style="font-family:var(--font-mono);font-size:var(--fs-sm);font-weight:600">${cvText}</span>
          </div>
        </div>
      </div>
    `;
  }).join('');

  // Overall session pace degradation
  const overallSlope = selectedDriver.overallDegradationSecPerLap != null
    ? `${selectedDriver.overallDegradationSecPerLap > 0 ? '+' : ''}${selectedDriver.overallDegradationSecPerLap.toFixed(3)} s/lap`
    : '—';

  const disclaimer = filteringPolicy?.degradationDisclaimer
    || 'Degradation slope represents observed lap time delta in seconds per lap over clean laps. Observed pace is influenced by tyre wear, fuel burn-off (~0.035s/lap advantage), track rubbering-in, dirty air, and driver tyre management. It does not measure physical rubber wear percentage.';

  container.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:var(--sp-3);margin-bottom:var(--sp-4)">
      <div>
        <span style="font-size:var(--fs-xs);color:var(--text-muted);text-transform:uppercase;letter-spacing:0.05em">Driver Focus</span>
        <h3 style="font-size:var(--fs-base);margin:0;color:var(--text-primary)">
          ${esc(selectedDriver.driverName || selectedDriver.driverCode)} (${esc(selectedDriver.teamName || 'F1')})
        </h3>
      </div>
      <div style="display:flex;gap:var(--sp-4);align-items:center">
        <div>
          <span style="display:block;font-size:0.68rem;text-transform:uppercase;color:var(--text-muted)">Overall Pace Slope</span>
          <span style="font-family:var(--font-mono);font-size:var(--fs-base);font-weight:700;color:var(--text-primary)">${esc(overallSlope)}</span>
        </div>
        <div>
          <span style="display:block;font-size:0.68rem;text-transform:uppercase;color:var(--text-muted)">Avg Stint Length</span>
          <span style="font-family:var(--font-mono);font-size:var(--fs-base);font-weight:700;color:var(--text-primary)">
            ${selectedDriver.avgStintLaps ? selectedDriver.avgStintLaps.toFixed(1) + ' Laps' : '—'}
          </span>
        </div>
      </div>
    </div>

    <div class="degradation-grid">
      ${stintCards}
    </div>

    <div class="degradation-disclaimer-box">
      <div class="degradation-disclaimer-title">
        ${icon('alert-circle', 'i-sm')}
        <span>Motorsport Degradation Methodology & Operational Constraints</span>
      </div>
      <p style="margin:0;line-height:1.5">${esc(disclaimer)}</p>
      <div style="display:flex;gap:var(--sp-3);flex-wrap:wrap;margin-top:var(--sp-1);font-family:var(--font-mono);font-size:11px;color:var(--text-muted)">
        <span>• Fuel Burn Effect: ~0.035s / lap</span>
        <span>• Clean Lap Threshold: ≥4 laps</span>
        <span>• Outlier Filter: >112% Stint Median</span>
        <span>• Pit In/Out Laps Excluded</span>
      </div>
    </div>
  `;
  refreshIcons();
}

// ---------------------------------------------------------------------------
// Render: Driver Comparison
// ---------------------------------------------------------------------------
function renderDriverComparison(comparison, selectedDriver) {
  const container = $('#tyres-comparison-card');
  const sub = $('#tyres-comparison-sub');
  if (!container) return;

  if (!comparison || !comparison.driver2) {
    if (sub) sub.textContent = 'Select a comparison driver from the header controls to view head-to-head metrics.';
    renderEmpty(
      container,
      'Select a comparison driver',
      'Use the "Compare Driver" dropdown in the page header to inspect head-to-head compound strategies, stint durability, and pace deltas.'
    );
    return;
  }

  const d1 = comparison.driver1;
  const d2 = comparison.driver2;
  const h2h = comparison.headToHead || {};

  if (sub) {
    sub.textContent = `Head-to-head tyre strategy and compound telemetry: ${d1.driverCode} vs ${d2.driverCode}.`;
  }

  // Shared compound deltas table
  const sharedCompounds = h2h.sharedCompounds || [];
  let compoundDeltaRows = '';

  if (sharedCompounds.length && h2h.compoundPaceDelta) {
    compoundDeltaRows = sharedCompounds.map((comp) => {
      const deltaInfo = h2h.compoundPaceDelta[comp] || {};
      const cCode = deltaInfo.compound || comp;
      const cName = deltaInfo.compoundName || COMPOUND_NAMES[cCode] || cCode;
      const d1Mean = deltaInfo.driver1MeanSec != null ? fmtLapTime(deltaInfo.driver1MeanSec) : '—';
      const d2Mean = deltaInfo.driver2MeanSec != null ? fmtLapTime(deltaInfo.driver2MeanSec) : '—';
      const deltaSec = deltaInfo.deltaSec;

      let deltaBadge = '—';
      if (deltaSec != null) {
        const sign = deltaSec > 0 ? '+' : '';
        const faster = deltaInfo.fasterDriver || (deltaSec < 0 ? d1.driverCode : d2.driverCode);
        deltaBadge = `<span class="badge ${faster === d1.driverCode ? 'badge--ok' : 'badge--warn'}" style="font-family:var(--font-mono);font-size:10px">
          ${esc(faster)} faster by ${Math.abs(deltaSec).toFixed(3)}s
        </span>`;
      }

      return `
        <tr>
          <td class="col-d1">${d1Mean}</td>
          <td class="col-metric">
            <div style="display:flex;align-items:center;justify-content:center;gap:6px">
              <span class="tyre-pill tyre-pill--${esc(cCode)}" style="width:16px;height:16px;font-size:9px">${esc(cCode)}</span>
              <span style="font-weight:600">${esc(cName)} Pace</span>
            </div>
            <div style="margin-top:2px">${deltaBadge}</div>
          </td>
          <td class="col-d2">${d2Mean}</td>
        </tr>
      `;
    }).join('');
  } else {
    compoundDeltaRows = `
      <tr>
        <td colspan="3" style="text-align:center;color:var(--text-muted);padding:var(--sp-4)">
          No shared compounds used between drivers in this session.
        </td>
      </tr>
    `;
  }

  container.innerHTML = `
    <!-- Driver Profiles Header -->
    <div class="compare-profiles-row">
      <div class="compare-profile-card">
        <div class="compare-driver-color" style="--c:${esc(d1.teamColor || '#ef4444')}"></div>
        <div>
          <div class="compare-driver-code">${esc(d1.driverCode)} <span style="font-size:var(--fs-sm);font-weight:400;color:var(--text-muted)">#${esc(d1.driverNumber)}</span></div>
          <div class="compare-driver-name">${esc(d1.driverName)} · ${esc(d1.teamName)}</div>
        </div>
      </div>
      <div class="compare-vs-badge">VS</div>
      <div class="compare-profile-card" style="justify-content:flex-end;text-align:right">
        <div>
          <div class="compare-driver-code">${esc(d2.driverCode)} <span style="font-size:var(--fs-sm);font-weight:400;color:var(--text-muted)">#${esc(d2.driverNumber)}</span></div>
          <div class="compare-driver-name">${esc(d2.driverName)} · ${esc(d2.teamName)}</div>
        </div>
        <div class="compare-driver-color" style="--c:${esc(d2.teamColor || '#3b82f6')}"></div>
      </div>
    </div>

    <!-- Metrics Table -->
    <table class="compare-metrics-table">
      <thead>
        <tr>
          <th style="text-align:right">${esc(d1.driverCode)}</th>
          <th>Telemetry Metric</th>
          <th style="text-align:left">${esc(d2.driverCode)}</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td class="col-d1">${(d1.compoundsUsed || []).map((c) => `<span class="tyre-pill tyre-pill--${esc(c)}" style="width:14px;height:14px;font-size:8px;margin-left:2px">${esc(c)}</span>`).join('')}</td>
          <td class="col-metric">Compounds Utilized</td>
          <td class="col-d2">${(d2.compoundsUsed || []).map((c) => `<span class="tyre-pill tyre-pill--${esc(c)}" style="width:14px;height:14px;font-size:8px;margin-right:2px">${esc(c)}</span>`).join('')}</td>
        </tr>
        <tr>
          <td class="col-d1">${d1.stints?.length || 0} stints (${d1.totalPits || 0} stops)</td>
          <td class="col-metric">Stints &amp; Pit Stops</td>
          <td class="col-d2">${d2.stints?.length || 0} stints (${d2.totalPits || 0} stops)</td>
        </tr>
        <tr>
          <td class="col-d1">${d1.avgStintLaps ? d1.avgStintLaps.toFixed(1) + ' laps' : '—'}</td>
          <td class="col-metric">Average Stint Length</td>
          <td class="col-d2">${d2.avgStintLaps ? d2.avgStintLaps.toFixed(1) + ' laps' : '—'}</td>
        </tr>
        <tr>
          <td class="col-d1">${d1.overallDegradationSecPerLap != null ? (d1.overallDegradationSecPerLap > 0 ? '+' : '') + d1.overallDegradationSecPerLap.toFixed(3) + 's/lap' : '—'}</td>
          <td class="col-metric">Observed Pace Slope</td>
          <td class="col-d2">${d2.overallDegradationSecPerLap != null ? (d2.overallDegradationSecPerLap > 0 ? '+' : '') + d2.overallDegradationSecPerLap.toFixed(3) + 's/lap' : '—'}</td>
        </tr>
        ${compoundDeltaRows}
      </tbody>
    </table>
  `;
  refreshIcons();
}

// ---------------------------------------------------------------------------
// Data Fetch & Synchronization (Latest-Request-Wins + AbortController)
// ---------------------------------------------------------------------------
function clearOutdatedPaceVisuals() {
  destroyCharts();
  const paceLegend = $('#tyres-pace-legend');
  const stintLegend = $('#tyres-stint-legend');
  if (paceLegend) paceLegend.innerHTML = '';
  if (stintLegend) stintLegend.innerHTML = '';
}

async function loadTyres() {
  if (tyresAbortController) {
    tyresAbortController.abort();
  }
  tyresAbortController = new AbortController();
  const { signal } = tyresAbortController;

  const race = getSelectedRace();
  const reqContext = {
    season: String(currentSeason),
    round: String(selectedRound ?? ''),
    sessionKey: String(selectedSessionKey || ''),
    driver: String(selectedDriverCode || ''),
    compare: String(selectedCompareCode || ''),
  };
  const reqId = tyresRequestTracker.next(reqContext);

  clearOutdatedPaceVisuals();

  if (!selectedSessionKey || (race && openf1Sessions.length && !verifySessionBelongsToRace(selectedSessionKey, race, openf1Sessions, currentSeason))) {
    const isUpcoming = race?.status === 'upcoming' || race?.status === 'next';
    currentTyreData = null;
    currentMeta = null;
    updateHeaderMeta({ source: 'jolpica' });
    renderEmpty(
      $('#tyres-context-card'),
      isUpcoming ? 'Upcoming Grand Prix — no session telemetry yet' : 'No matching OpenF1 session found',
      race
        ? `No unambiguous OpenF1 session was found for ${race.name} (${currentSeason}).`
        : 'Select a Grand Prix and session above.'
    );
    renderEmpty($('#tyres-compounds-grid'), 'Unavailable', 'No session selected.');
    renderEmpty($('#tyres-timeline-card'), 'Unavailable', 'No session selected.');
    renderPaceChartEmptyStates(
      isUpcoming
        ? {
            kind: 'upcoming',
            paceTitle: 'Upcoming session — race has not started',
            paceDesc: 'Lap pace telemetry will appear once the session begins and cars complete timed laps.',
            stintTitle: 'Upcoming session — race has not started',
            stintDesc: 'Stint pace summary will populate after the first pit stints are recorded.',
          }
        : {
            kind: 'completed_no_laps',
            paceTitle: 'No session telemetry available',
            paceDesc: 'No matching OpenF1 session was found for the selected Grand Prix.',
            stintTitle: 'No stint pace summary',
            stintDesc: 'Select a completed or live session to inspect stint pace.',
          }
    );
    renderEmpty($('#tyres-degradation-card'), 'Unavailable', 'No session selected.');
    renderEmpty($('#tyres-comparison-card'), 'Unavailable', 'No session selected.');
    return;
  }

  setLoadingSkeletons();

  try {
    const res = await api.getSessionTyres(selectedSessionKey, selectedDriverCode, selectedCompareCode, { signal });
    if (!tyresRequestTracker.isCurrent(reqId, reqContext)) return;

    currentTyreData = res.data;
    currentMeta = res.meta;

    updateHeaderMeta(currentMeta);

    // Sync driver dropdowns with actual drivers present in session
    if (currentTyreData?.drivers) {
      syncDriverSelects(currentTyreData.drivers);
    }

    // Render components
    renderContextBanner(currentTyreData, currentMeta);
    renderCompoundOverview(currentTyreData.compounds);
    renderStintTimeline(currentTyreData.stints, currentTyreData.drivers, currentTyreData.selectedDriver, currentTyreData.comparison, timelineMode);
    renderPaceCharts(currentTyreData.selectedDriver, currentTyreData.comparison, currentTyreData, currentMeta);
    renderDegradationAnalysis(currentTyreData.selectedDriver, currentTyreData.filteringPolicy);
    renderDriverComparison(currentTyreData.comparison, currentTyreData.selectedDriver);
  } catch (err) {
    if (err?.isAborted || !tyresRequestTracker.isCurrent(reqId, reqContext)) return;
    console.error('Failed to load tyre telemetry:', err);
    clearOutdatedPaceVisuals();
    renderError($('#tyres-context-card'), err, () => loadTyres());
    renderEmpty($('#tyres-compounds-grid'), 'Unavailable', 'Could not load tyre compounds.');
    renderEmpty($('#tyres-timeline-card'), 'Unavailable', 'Could not load tyre stints.');
    renderPaceChartEmptyStates(classifyTyrePaceState({ error: err }));
    renderEmpty($('#tyres-degradation-card'), 'Unavailable', 'Could not load degradation analysis.');
    renderEmpty($('#tyres-comparison-card'), 'Unavailable', 'Could not load driver comparison.');
  }
}

async function loadSeasonData(season, preferredContext = null) {
  const seasonReqId = seasonRequestTracker.next({ season: String(season) });
  currentSeason = season;
  setLoadingSkeletons();
  if (preferredContext) {
    updateSelectedRaceHeader(null, preferredContext);
  }

  try {
    const calRes = await api.getCalendar(season);
    if (!seasonRequestTracker.isCurrent(seasonReqId, { season: String(season) })) return;

    races = calRes.data || [];

    if (!races.length) {
      updateSelectedRaceHeader(null, null);
      renderEmpty($('#tyres-context-card'), `No Grand Prix races found for ${season}`, 'Select another championship season.');
      renderPaceChartEmptyStates({
        paceTitle: 'No Grand Prix races found',
        paceDesc: `No calendar races were returned for ${season}.`,
        stintTitle: 'No stint pace summary',
        stintDesc: 'Select another championship season.',
      });
      return;
    }

    const matched = findMatchingRace(races, preferredContext);
    const next = matched
      || races.find((r) => r.status === 'next')
      || races.find((r) => r.status === 'upcoming')
      || races[races.length - 1];
    selectedRound = next.round;
    updateSelectedRaceHeader(next);
    if (preferredContext) {
      syncUrlRaceContext(next);
    }

    const raceSel = $('#tyres-race-select');
    if (raceSel) {
      raceSel.innerHTML = races.map((r) => `
        <option value="${esc(r.round)}" ${String(r.round) === String(selectedRound) ? 'selected' : ''}>
          R${esc(r.round)} · ${esc(r.name)} (${esc(r.date)})
        </option>
      `).join('');
    }

    // Fetch OpenF1 sessions
    openf1Sessions = [];
    try {
      const sessRes = await api.getLiveTimingSessions(season);
      if (!seasonRequestTracker.isCurrent(seasonReqId, { season: String(season) })) return;
      if (Array.isArray(sessRes?.data)) {
        openf1Sessions = sessRes.data;
      }
    } catch (e) {
      if (!seasonRequestTracker.isCurrent(seasonReqId, { season: String(season) })) return;
      console.warn('Session lookup skipped:', e);
    }

    syncSessionSelect(getSelectedRace());
    await loadTyres();
  } catch (err) {
    if (!seasonRequestTracker.isCurrent(seasonReqId, { season: String(season) })) return;
    console.error('Failed to initialize season data for tyres:', err);
    renderError($('#tyres-context-card'), err, () => loadSeasonData(season));
    renderPaceChartEmptyStates(classifyTyrePaceState({ error: err }));
  }
}

function bindEvents() {
  const seasonSel = $('#tyres-season-select');
  const raceSel = $('#tyres-race-select');
  const sessionSel = $('#tyres-session-select');
  const driverSel = $('#tyres-driver-select');
  const compareSel = $('#tyres-compare-select');
  const refreshBtn = $('#btn-tyres-refresh');
  const btnTimelineSelected = $('#btn-timeline-selected');
  const btnTimelineAll = $('#btn-timeline-all');

  seasonSel?.addEventListener('change', async () => {
    store.set('season', seasonSel.value);
    const headerSel = $('#season-select');
    if (headerSel) headerSel.value = seasonSel.value;
    await loadSeasonData(seasonSel.value);
    const activeRace = getSelectedRace();
    if (activeRace) syncUrlRaceContext(activeRace);
  });

  raceSel?.addEventListener('change', async () => {
    selectedRound = raceSel.value;
    const activeRace = getSelectedRace();
    updateSelectedRaceHeader(activeRace);
    syncUrlRaceContext(activeRace);
    syncSessionSelect(activeRace);
    await loadTyres();
  });

  sessionSel?.addEventListener('change', async () => {
    selectedSessionKey = sessionSel.value;
    await loadTyres();
  });

  driverSel?.addEventListener('change', async () => {
    selectedDriverCode = driverSel.value;
    await loadTyres();
  });

  compareSel?.addEventListener('change', async () => {
    selectedCompareCode = compareSel.value;
    await loadTyres();
  });

  refreshBtn?.addEventListener('click', async () => {
    const reqIdAtClick = tyresRequestTracker.currentId() + 1;
    refreshBtn.classList.add('loading');
    try {
      await loadTyres();
    } finally {
      if (tyresRequestTracker.currentId() <= reqIdAtClick) {
        refreshBtn.classList.remove('loading');
      }
    }
  });

  btnTimelineSelected?.addEventListener('click', () => {
    timelineMode = 'selected';
    btnTimelineSelected.className = 'btn btn--sm btn--primary';
    if (btnTimelineAll) btnTimelineAll.className = 'btn btn--sm btn--ghost';
    if (currentTyreData) {
      renderStintTimeline(currentTyreData.stints, currentTyreData.drivers, currentTyreData.selectedDriver, currentTyreData.comparison, timelineMode);
    }
  });

  btnTimelineAll?.addEventListener('click', () => {
    timelineMode = 'all';
    btnTimelineAll.className = 'btn btn--sm btn--primary';
    if (btnTimelineSelected) btnTimelineSelected.className = 'btn btn--sm btn--ghost';
    if (currentTyreData) {
      renderStintTimeline(currentTyreData.stints, currentTyreData.drivers, currentTyreData.selectedDriver, currentTyreData.comparison, timelineMode);
    }
  });
}

// ---------------------------------------------------------------------------
// Page Initialization
// ---------------------------------------------------------------------------
export default async function init() {
  const urlContext = readUrlRaceContext();
  const seasonSel = $('#tyres-season-select');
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
    seasonSel.innerHTML = seasons.map((y) => `
      <option value="${y}" ${String(y) === String(currentSeason) ? 'selected' : ''}>
        ${y} Season
      </option>
    `).join('');
  }

  bindEvents();
  await loadSeasonData(currentSeason, urlContext);
}
