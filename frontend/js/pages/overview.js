/**
 * F1 PULSE — Overview (home) page.
 * Loads each section independently: a slow or failing source only affects
 * its own block, which shows a skeleton, an error with retry, or the data.
 */
import * as api from '../api.js';
import { teamOf } from '../api.js';
import { fmtLap, fmtRace } from '../data/model.js';
import { renderDriverBoard, renderConstructorBoard } from '../components/leaderboard.js';
import { lineChart, barChart, makeChart, pairStyles, chartAxis, baseOptions } from '../components/charts.js';
import { getSeason } from '../components/header.js';
import { createLatestRequestTracker } from '../data/sessionMatch.js';
import { $, $$, esc, icon, refreshIcons, countUp, sourcePill, renderError, renderEmpty, renderSkeleton, fmtDate, countryFlag } from '../utils.js';

const season = getSeason();
const COMPOUND_NAMES = { S: 'Soft', M: 'Medium', H: 'Hard' };
const signed = (v) => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(2)}`;
const tyreDot = (c) => `<span class="tyre tyre--${c}" title="${COMPOUND_NAMES[c]}">${c}</span>`;

/** Run a loader into an element with skeleton, error + retry handling. */
async function load(el, loader, render) {
  const run = async () => {
    try { const res = await loader(); render(res); }
    catch (err) { console.error(err); renderError(el, err, run); }
  };
  await run();
}

/** Replace the skeleton placeholder of a feature card with content. */
function fillFeature(id, html) {
  const card = $(id);
  card.querySelector(':scope > .state')?.remove();
  card.querySelector(':scope > .feature__body')?.remove();
  card.insertAdjacentHTML('beforeend', `<div class="feature__body" style="display:flex;flex-direction:column;gap:var(--sp-5)">${html}</div>`);
  refreshIcons();
}
function failFeature(id, err, retry) {
  const card = $(id);
  card.querySelector(':scope > .state')?.remove();
  card.querySelector(':scope > .feature__body')?.remove();
  const holder = document.createElement('div'); holder.className = 'feature__body'; card.append(holder);
  renderError(holder, err, retry);
}

// Shared promises so sections that need the same data don't fetch twice
let standingsP; let nextRaceP; let summaryP;
const standings = () => (standingsP ??= Promise.all([api.getDriverStandings(season), api.getConstructorStandings(season)]));
const nextRace = () => (nextRaceP ??= api.getNextRace(season));
const summary = () => (summaryP ??= api.getSeasonSummary(season));

// ===========================================================================
// C · Season overview
// ===========================================================================
async function initSeason() {
  const heroTag = $('#hero-season-tag');
  if (heroTag) heroTag.textContent = `${season} Championship`;
  const el = $('#season-stats');
  await load(el, summary, ({ data: s, meta }) => {
    el.removeAttribute('aria-busy');
    $('#season-source').innerHTML = sourcePill(meta);
    const pct = s.totalRaces ? (s.completedRaces / s.totalRaces) * 100 : 0;
    const progressNote = s.completedRaces === 0
      ? `Upcoming · ${s.totalRaces} rounds in ${s.season}`
      : (s.totalRaces - s.completedRaces === 0 ? `${s.season} season completed` : `${s.totalRaces - s.completedRaces} remaining in ${s.season}`);
    el.innerHTML = `
      <div class="kpi-cell kpi-cell--primary">
        <div class="kpi-cell__label">${icon('calendar-check', 'i-sm')}Season progress</div>
        <div class="kpi-cell__value"><span data-count="${s.completedRaces}">0</span><small>/ ${s.totalRaces} rounds</small></div>
        <div class="kpi-cell__foot">
          <div class="meter" role="img" aria-label="${s.completedRaces} of ${s.totalRaces} races completed"><span class="meter__fill" style="--w:${pct}%"></span></div>
          <p class="kpi-cell__note">${progressNote}</p>
        </div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-cell__label">${icon('flag', 'i-sm')}Grand Prix weekends</div>
        <div class="kpi-cell__value"><span data-count="${s.totalRaces}">0</span></div>
        <p class="kpi-cell__note">${s.season} FIA calendar</p>
      </div>
      <div class="kpi-cell">
        <div class="kpi-cell__label">${icon('users', 'i-sm')}Active drivers</div>
        <div class="kpi-cell__value"><span data-count="${s.drivers}">0</span></div>
        <p class="kpi-cell__note">${s.constructors ? `Across ${s.constructors} teams` : 'Entry list pending'}</p>
      </div>
      <div class="kpi-cell">
        <div class="kpi-cell__label">${icon('wrench', 'i-sm')}Constructors</div>
        <div class="kpi-cell__value"><span data-count="${s.constructors}">0</span></div>
        <p class="kpi-cell__note">${s.constructors ? 'Two entries each' : '2027 season upcoming'}</p>
      </div>`;
    refreshIcons(); countUp(el);
  });
}

// ===========================================================================
// D · Championship battle
// ===========================================================================
async function initChampionship() {
  const dEl = $('#driver-board'); const cEl = $('#constructor-board'); const snapEl = $('#top3-snapshot');
  renderSkeleton(dEl, { rows: 8 }); renderSkeleton(cEl, { rows: 8 });
  try {
    const [d, c] = await standings();
    $$('[data-source="standings"]').forEach((e) => { e.innerHTML = sourcePill(d.meta); });
    if (!Array.isArray(d.data) || !d.data.length) {
      if (snapEl) snapEl.innerHTML = '';
      renderEmpty(dEl, `${season} Championship Not Started`, 'Driver standings will appear once the season begins.');
      renderEmpty(cEl, `${season} Championship Not Started`, 'Constructor standings will appear once the season begins.');
      return;
    }
    if (snapEl && Array.isArray(d.data) && d.data.length) {
      const top3 = d.data.slice(0, 3);
      const leadPts = top3[0]?.points || 0;
      snapEl.innerHTML = top3.map((drv, idx) => {
        const team = teamOf(drv.teamId);
        const gap = idx === 0 ? 'LEADER' : `-${leadPts - drv.points} PTS`;
        return `
          <article class="top3-card ${idx === 0 ? 'is-leader' : ''}" style="--team:${team.color}">
            <div class="top3-card__pos mono">P${drv.position}</div>
            <div class="top3-card__body">
              <div class="top3-card__team">${esc(team.name)}</div>
              <div class="top3-card__name">${countryFlag(drv.nationality)} ${esc(drv.firstName)} <strong>${esc(drv.lastName)}</strong></div>
            </div>
            <div class="top3-card__pts">
              <strong class="mono">${drv.points}</strong>
              <span class="mono">${gap}</span>
            </div>
          </article>`;
      }).join('');
    }
    renderDriverBoard(dEl, d.data, { limit: 10 });
    renderConstructorBoard(cEl, c.data, { limit: 10 });
  } catch (err) {
    standingsP = null;
    const retry = () => initChampionship();
    if (snapEl) snapEl.innerHTML = '';
    renderError(dEl, err, retry); renderError(cEl, err, retry);
  }
}

// ===========================================================================
// E · Next Grand Prix (+ hero strip)
// ===========================================================================
const tzLabel = (tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value || tz;
const slot = (iso, tz) => {
  const local = fmtDate(iso, { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }, tz).replace(',', ' ·');
  if (tz === 'Asia/Kolkata') return local;
  const ist = fmtDate(iso, { hour: '2-digit', minute: '2-digit', hour12: false }, 'Asia/Kolkata');
  return `${local} (${ist} IST)`;
};

async function initNextRace() {
  const card = $('#gp-card');
  await load(card, nextRace, async ({ data: r, meta }) => {
    nextRaceP = null;
    card.removeAttribute('aria-busy');
    $('[data-source="race"]').innerHTML = sourcePill(meta);
    const tz = r.timezone || 'UTC';
    const distance = r.lengthKm && r.laps ? `${(r.lengthKm * r.laps).toFixed(1)} km` : 'N/A';
    const coords = r.lat != null && r.lng != null ? `${Math.abs(r.lat).toFixed(2)}°${r.lat >= 0 ? 'N' : 'S'} · ${Math.abs(r.lng).toFixed(2)}°${r.lng >= 0 ? 'E' : 'W'}` : '';
    const sessions = r.sessions.map((s, i, a) => `<li class="${i === a.length - 1 ? 'is-race' : ''}">${icon(i === a.length - 1 ? 'flag' : 'clock', 'i-sm')}<span>${esc(s.name)}</span><span class="when">${slot(s.start, tz)}</span></li>`).join('');
    const flag = countryFlag(r.country);
    const raceMs = r.raceDate ? new Date(r.raceDate).getTime() : NaN;
    const hasCountdown = Number.isFinite(raceMs) && raceMs > Date.now() && r.status !== 'completed';
    card.innerHTML = `
      <div class="gp__map">
        <div class="gp__hud">
          <span class="gp__hud-badge">Round ${r.round} · ${esc(r.locality || r.country)}</span>
          <span>${coords}</span>
        </div>
        <svg viewBox="0 0 400 300" role="img" aria-label="Schematic outline of ${esc(r.circuit)}">
          <path class="gp__track-glow" d="${r.trackPath}"/>
          <path class="gp__track" d="${r.trackPath}"/>
          <path class="gp__track-line" d="${r.trackPath}"/>
          <path class="gp__track-live" d="${r.trackPath}" pathLength="100"/>
          <circle class="gp__sf" cx="${r.startFinish.x}" cy="${r.startFinish.y}" r="5.5"/>
          <text x="${r.startFinish.x - 12}" y="${r.startFinish.y + 4}" text-anchor="end" fill="#d1d5db" font-size="11" font-family="JetBrains Mono,monospace">S/F</text>
        </svg>
        <div class="gp__hud">
          <span class="gp__map-label">Schematic outline · not to scale</span>
          <span class="gp__map-label">${r.lengthKm ? r.lengthKm.toFixed(3) + ' km' : ''}${r.laps ? ' · ' + r.laps + ' laps' : ''}</span>
        </div>
      </div>
      <div class="gp__info">
        <div>
          <span class="gp__round-pill">${r.status === 'completed' ? `Season finale · Round ${r.round}` : `Round ${r.round} · Upcoming${r.sprint ? ' · Sprint' : ''}`}</span>
          <h3 class="gp__title">${flag ? `<span class="gp__flag" aria-hidden="true">${flag}</span> ` : ''}${esc(r.name)}</h3>
          <p class="gp__meta"><span>${esc(r.country)}</span><span aria-hidden="true">·</span><span>${fmtDate(r.raceDate, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }, tz)}</span></p>
          <p class="muted" style="margin-top:4px;font-size:var(--fs-sm)">${esc(r.circuit)}</p>
        </div>
        ${hasCountdown
          ? '<div class="countdown" id="countdown" role="timer" aria-label="Time until the race"></div>'
          : `<div class="gp__status-banner"><span class="pill ${r.status === 'completed' ? 'pill--live' : 'pill--est'}">${r.status === 'completed' ? 'Round Completed' : 'Schedule Window'}</span><span class="muted" style="font-size:var(--fs-xs)">${r.status === 'completed' ? 'Final round of the championship calendar' : 'Race weekend underway'}</span></div>`
        }
        <div class="gp__facts">
          <div class="fact"><small>Circuit length</small><strong>${r.lengthKm ? r.lengthKm.toFixed(3) + ' km' : 'N/A'}</strong></div>
          <div class="fact"><small>Laps</small><strong>${r.laps ?? 'N/A'}</strong></div>
          <div class="fact"><small>Race distance</small><strong>${distance}</strong></div>
        </div>
        <div>
          <ul class="schedule" aria-label="Session schedule">${sessions}</ul>
          <p class="muted" style="font-size:var(--fs-xs);margin-top:var(--sp-2)">Circuit local time (${tzLabel(tz)}).${meta.source === 'sample' ? ' Session times are indicative.' : ''}</p>
        </div>
        <div class="gp__weather-wrap" id="gp-weather" aria-live="polite"><span class="skeleton" style="width:100%;height:56px"></span></div>
      </div>`;
    refreshIcons();
    if (hasCountdown) startCountdown(r.raceDate);
    fillHero(r);
    // Weather preview needs the circuit's coordinates
    try {
      const { data: w, meta: wm } = await api.getWeatherForecast(r.lat, r.lng);
      const n = w.now; const f = w.forecast;
      const airMin = Math.round(Math.min(...f.airTemp));
      const airMax = Math.round(Math.max(...f.airTemp));
      const maxRain = Math.max(...f.rainProbability.map((v) => v ?? 0));
      $('#gp-weather').innerHTML = `
        <div class="gp__weather-block">
          <span class="gp__weather-label">${icon('radio', 'i-sm')}Current circuit ${wm.source === 'sample' ? '(sample)' : '(live)'}</span>
          <div class="gp__weather-vals">
            <span>${icon('thermometer', 'i-sm')}Air <span class="mono">${n.airTemp}°C</span></span>
            <span>${icon('sun', 'i-sm')}Track <span class="mono">${n.trackTemp ?? '–'}${n.trackTemp != null ? '°C' : ''}</span></span>
            <span>${icon('cloud-rain', 'i-sm')}Rain <span class="mono">${n.rainProbability ?? '–'}${n.rainProbability != null ? '%' : ''}</span></span>
            <span>${icon('wind', 'i-sm')}Wind <span class="mono">${n.windSpeed} km/h</span></span>
          </div>
        </div>
        <div class="gp__weather-block">
          <span class="gp__weather-label">${icon('calendar-range', 'i-sm')}Weekend forecast</span>
          <div class="gp__weather-vals">
            <span>Air <span class="mono">${airMin}–${airMax}°C</span></span>
            <span>Peak rain <span class="mono">${maxRain}%</span></span>
            ${f.trackTemp ? `<span>Track <span class="mono">${Math.min(...f.trackTemp)}–${Math.max(...f.trackTemp)}°C</span></span>` : ''}
          </div>
        </div>`;
      refreshIcons();
    } catch (err) { $('#gp-weather').textContent = 'Weather preview unavailable right now.'; }
  });
}

let cdTimer;
function startCountdown(iso) {
  const el = $('#countdown'); if (!el) return;
  clearInterval(cdTimer);
  const tick = () => {
    let ms = Math.max(0, new Date(iso) - Date.now());
    const d = Math.floor(ms / 864e5); ms %= 864e5;
    const h = Math.floor(ms / 36e5); ms %= 36e5;
    const m = Math.floor(ms / 6e4); const s = Math.floor((ms % 6e4) / 1e3);
    el.innerHTML = [[d, 'days'], [h, 'hrs'], [m, 'min'], [s, 'sec']].map(([v, l]) => `<div><strong>${String(v).padStart(2, '0')}</strong><small>${l}</small></div>`).join('');
  };
  tick(); cdTimer = setInterval(tick, 1000);
}

async function fillHero(race) {
  const strip = $('#hero-strip');
  try {
    const [{ data: s, meta }, [{ data: drivers }]] = await Promise.all([summary(), standings()]);
    const lead = Array.isArray(drivers) && drivers.length ? drivers[0] : null;
    const progressText = s.completedRaces === 0
      ? `Upcoming · ${s.totalRaces} rounds`
      : `Round ${s.completedRaces} of ${s.totalRaces}`;
    const leaderText = lead ? `${esc(lead.code)} · ${lead.points} pts` : 'Pre-season · TBA';
    strip.innerHTML = `
      <div class="grow"><small>Next Grand Prix</small><strong>${esc(race.name)} · ${fmtDate(race.raceDate, { day: 'numeric', month: 'short' }, race.timezone)}</strong></div>
      <div><small>Season progress</small><strong>${progressText}</strong></div>
      <div><small>Championship leader</small><strong>${leaderText}</strong></div>
      <div style="display:flex;align-items:center">${sourcePill(meta)}</div>`;
  } catch {
    strip.innerHTML = `<div class="grow"><small>Next Grand Prix</small><strong>${esc(race.name)}</strong></div>`;
  }
}

// ===========================================================================
// F · Race intelligence
// ===========================================================================
async function initTyre() {
  try {
    const { data: t, meta } = await api.getRaceIntelligence();
    const list = Object.values(t.compounds).map((c) => `
      <div class="compound"><div class="compound__top">${tyreDot(c.code)}${c.name}</div>
      <strong>+${c.degPerLap.toFixed(3)}s</strong><small>per lap · ~${c.maxLife} laps</small></div>`).join('');
    const tyreLegend = Object.values(t.compounds).map((c) => `<span class="chart-legend__item"><i class="chart-legend__swatch" style="--c:${c.color}"></i>${c.name}</span>`).join('');
    fillFeature('#feat-tyre', `
      <div class="compound-list">${list}</div>
      <div>
        <div class="chart-legend" style="margin-bottom:var(--sp-2)">${tyreLegend}</div>
        <div class="chart-box"><canvas id="tyre-chart" role="img" aria-label="Estimated lap time against tyre age for soft, medium and hard compounds"></canvas></div>
      </div>
      <div class="callout">${tyreDot(t.currentStint.compound)}<span>Current stint ${t.currentStint.age} laps · pit window <strong>L${t.window.from}–L${t.window.to}</strong></span>${sourcePill({ source: 'estimate', note: meta.note })}</div>`);
    const ages = Array.from({ length: 40 }, (_, i) => i + 1);
    lineChart($('#tyre-chart'), {
      labels: ages,
      datasets: Object.values(t.compounds).map((c) => ({ label: c.name, data: t.curves[c.code], borderColor: c.color, backgroundColor: c.color })),
      options: {
        scales: {
          x: { ...chartAxis({ grid: { display: false } }), title: { display: true, text: 'Tyre age (laps)', color: '#6b7280' } },
          y: { ...chartAxis(), ticks: { callback: (v) => fmtLap(v), maxTicksLimit: 5, color: '#9ca3af', padding: 8 } },
        },
        plugins: { tooltip: { callbacks: { title: (i) => `Tyre age ${i[0].label} laps`, label: (c) => ` ${c.dataset.label}  ${fmtLap(c.parsed.y)}` } } },
      },
    });
  } catch (err) { failFeature('#feat-tyre', err, initTyre); }
}

async function initWeatherFeature() {
  try {
    const race = (await nextRace()).data;
    const { data: w, meta } = await api.getWeatherForecast(race.lat, race.lng);
    const n = w.now; const f = w.forecast;
    const g = (ic, label, val, unit, pct) => `<div class="gauge"><small>${icon(ic, 'i-sm')}${label}</small><strong>${val ?? '–'}<span>${val != null ? unit : ''}</span></strong><div class="meter" role="presentation"><span class="meter__fill" style="--w:${pct}%;--team:var(--info)"></span></div></div>`;
    const advice = n.rainProbability >= 40 ? 'Rain risk is high. Keep stop timing flexible and watch the intermediate window.'
      : (n.trackTemp ?? 0) >= 38 ? 'High track temperature raises tyre wear. Harder compounds gain value.'
      : 'Rain risk is low and temperatures are moderate. Standard dry strategies apply.';
    const weatherLegend = [
      '<span class="chart-legend__item"><i class="chart-legend__swatch" style="--c:#3b82f6"></i>Air °C</span>',
      f.trackTemp ? '<span class="chart-legend__item"><i class="chart-legend__swatch" style="--c:#f59e0b"></i>Track °C</span>' : '',
    ].join('');
    fillFeature('#feat-weather', `
      <div class="gauge-grid">
        ${g('sun', 'Track temperature', n.trackTemp, '°C', Math.min(100, (n.trackTemp ?? 0) / 60 * 100))}
        ${g('thermometer', 'Air temperature', n.airTemp, '°C', Math.min(100, n.airTemp / 45 * 100))}
        ${g('cloud-rain', 'Rain probability', n.rainProbability, '%', n.rainProbability ?? 0)}
        ${g('wind', 'Wind speed', n.windSpeed, ' km/h', Math.min(100, n.windSpeed / 40 * 100))}
      </div>
      <div>
        <div class="chart-legend" style="margin-bottom:var(--sp-2)">${weatherLegend}</div>
        <div class="chart-box"><canvas id="weather-chart" role="img" aria-label="Air and track temperature over the race weekend"></canvas></div>
      </div>
      <div class="callout"><span>${esc(advice)}</span>${sourcePill(meta)}</div>`);
    const sets = [{ label: 'Air', data: f.airTemp, borderColor: '#3b82f6', backgroundColor: '#3b82f6' }];
    if (f.trackTemp) sets.push({ label: 'Track', data: f.trackTemp, borderColor: '#f59e0b', backgroundColor: '#f59e0b' });
    lineChart($('#weather-chart'), {
      labels: f.hours, datasets: sets,
      options: {
        scales: { x: { ...chartAxis({ grid: { display: false } }), ticks: { maxTicksLimit: 5, color: '#9ca3af', padding: 8 } }, y: { ...chartAxis(), ticks: { callback: (v) => `${v}°`, maxTicksLimit: 4, color: '#9ca3af', padding: 8 } } },
        plugins: { tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}  ${c.parsed.y}°C` } } },
      },
    });
  } catch (err) { failFeature('#feat-weather', err, initWeatherFeature); }
}

async function initPerfFeature() {
  try {
    const [[{ data: drivers }]] = [await standings()];
    if (!Array.isArray(drivers) || drivers.length < 2) {
      fillFeature('#feat-perf', `<div class="state" style="padding:var(--sp-4) 0"><p class="muted">Driver pace comparison will be available once ${season} race sessions begin.</p></div>`);
      return;
    }
    const [a, b] = drivers; const [sa, sb] = pairStyles(teamOf(a.teamId).color, teamOf(b.teamId).color);
    const [{ data: ra, meta }, { data: rb }] = await Promise.all([api.getDriverRace(a.code, season), api.getDriverRace(b.code, season)]);
    const secA = ra?.sectorAverages || [null, null, null];
    const secB = rb?.sectorAverages || [null, null, null];
    const sectors = secA.map((v, i) => {
      const vb = secB[i];
      if (v == null || vb == null) {
        return `<div class="sector-row"><span class="mono muted">S${i + 1}</span><span class="bar"></span><span class="mono muted" style="font-size:var(--fs-xs)">N/A</span></div>`;
      }
      const d = v - vb; const aFaster = d < 0; const w = Math.min(50, Math.abs(d) / 0.2 * 50);
      return `<div class="sector-row"><span class="mono muted">S${i + 1}</span>
        <span class="bar" role="img" aria-label="Sector ${i + 1}: ${aFaster ? a.code : b.code} faster by ${Math.abs(d).toFixed(3)} seconds"><i style="${aFaster ? 'right:50%' : 'left:50%'};width:${w}%;--team:${aFaster ? sa.color : sb.color}"></i><u style="position:absolute;left:50%;top:0;bottom:0;width:1px;background:var(--border)"></u></span>
        <span class="mono" style="font-size:var(--fs-xs)">${aFaster ? a.code : b.code} −${Math.abs(d).toFixed(3)}s</span></div>`;
    }).join('');
    const ring = (d, r, st) => {
      const cVal = r.consistency != null ? `${r.consistency}%` : '—';
      return `<div style="display:flex;align-items:center;gap:var(--sp-3)"><div class="ring" style="--p:100;background:conic-gradient(${st.color} 100%,var(--bg-elevated) 0)"><strong>${cVal}</strong></div><div><strong>${d.code}</strong><div class="muted" style="font-size:var(--fs-xs)">Pace Variation (CV)</div></div></div>`;
    };
    fillFeature('#feat-perf', `
      <div class="mini-stats">
        <div class="callout" style="--c:${sa.color}"><span>${a.code} average</span><strong>${fmtLap(ra.averageLap)}</strong></div>
        <div class="callout" style="--c:${sb.color}"><span>${b.code} average</span><strong>${fmtLap(rb.averageLap)}</strong></div>
        <div class="callout" style="--c:${sa.color}"><span>${a.code} fastest</span><strong>${fmtLap(ra.fastestLap)}</strong></div>
        <div class="callout" style="--c:${sb.color}"><span>${b.code} fastest</span><strong>${fmtLap(rb.fastestLap)}</strong></div>
      </div>
      <div><p class="muted" style="font-size:var(--fs-xs);margin-bottom:var(--sp-3)">Sector gap, average over clean laps. Bar points to the faster driver.</p><div class="sector-rows">${sectors}</div></div>
      <div class="consistency" style="flex-wrap:wrap;justify-content:space-between">${ring(a, ra, sa)}${ring(b, rb, sb)}</div>
      <p class="muted" style="font-size:var(--fs-xs);display:flex;gap:var(--sp-2);align-items:center;flex-wrap:wrap">${sourcePill(meta)} Lap data is synthetic, not from a real session.</p>`);
  } catch (err) { failFeature('#feat-perf', err, initPerfFeature); }
}

async function initStrategyFeature() {
  try {
    const { data: s, meta } = await api.getRaceIntelligence();
    const laps = s.params.raceLaps;
    const opts = s.strategies.map((o) => `
      <div class="strat-opt ${o.best ? 'is-best' : ''}">
        <div class="strat-opt__top"><span>${esc(o.label)}</span><span class="mono">${fmtRace(o.time)}${o.best ? ' · fastest' : ` · +${o.delta.toFixed(1)}s`}</span></div>
        <div class="stint-bar" role="img" aria-label="${esc(o.label)} stint lengths">${o.stints.map((st) => `<span class="${st.compound}" style="--len:${st.endLap - st.startLap + 1}">${st.compound}</span>`).join('')}</div>
        <div class="pit-ticks" aria-hidden="true">${o.pitLaps.map((l) => `<i style="left:${l / laps * 100}%">L${l}</i>`).join('')}</div>
      </div>`).join('');
    fillFeature('#feat-strat', `
      <div class="strat-opts">${opts}</div>
      <div class="mini-stats">
        <div class="callout" style="--c:var(--success)"><span>Undercut</span><strong>${signed(s.undercut.undercut)}s</strong></div>
        <div class="callout" style="--c:var(--warning)"><span>Overcut</span><strong>${signed(s.undercut.overcut)}s</strong></div>
        <div class="callout" style="--c:var(--info)"><span>Pit window</span><strong>L${s.window.from}–${s.window.to}</strong></div>
        <div class="callout" style="--c:var(--text-muted)"><span>Pit loss</span><strong>${s.params.pitLoss}s</strong></div>
      </div>
      <p class="muted" style="font-size:var(--fs-xs);display:flex;gap:var(--sp-2);align-items:center;flex-wrap:wrap">${sourcePill({ source: 'estimate', note: meta.note })} Calculated from a tyre-wear model with no traffic or safety cars.</p>`);
  } catch (err) { failFeature('#feat-strat', err, initStrategyFeature); }
}

// ===========================================================================
// G · Performance spotlight
// ===========================================================================
const raceCache = new Map();
const spotTracker = createLatestRequestTracker();
let spotAbortController = null;
let spotChartInstance = null;

function destroySpotChart() {
  if (spotChartInstance) {
    spotChartInstance.destroy();
    spotChartInstance = null;
  }
  const canvas = $('#spot-chart');
  const existing = canvas && window.Chart?.getChart ? window.Chart.getChart(canvas) : null;
  if (existing) existing.destroy();
}

function showSpotEmpty(title, subtitle) {
  destroySpotChart();
  const canvas = $('#spot-chart');
  const emptyEl = $('#spot-empty');
  const legend = $('#spot-legend');
  if (legend) legend.innerHTML = '';
  if (canvas) canvas.hidden = true;
  if (emptyEl) {
    emptyEl.hidden = false;
    emptyEl.innerHTML = `<h3>${esc(title)}</h3><p>${esc(subtitle)}</p>`;
  }
}

function showSpotCanvas() {
  const canvas = $('#spot-chart');
  const emptyEl = $('#spot-empty');
  if (emptyEl) {
    emptyEl.hidden = true;
    emptyEl.innerHTML = '';
  }
  if (canvas) canvas.hidden = false;
  return canvas;
}

const getRace = async (code, signal) => {
  const cacheKey = `${season}:${code}`;
  if (!raceCache.has(cacheKey)) {
    const res = await api.getDriverRace(code, season, null, { signal });
    raceCache.set(cacheKey, res);
  }
  return raceCache.get(cacheKey);
};

function emptyDriverRace(code) {
  return { code, laps: [], stints: [], averageLap: null, fastestLap: null, sectorAverages: [null, null, null], consistency: null };
}

async function initSpotlight() {
  const card = $('#spotlight-card');
  try {
    const [{ data: drivers }] = await standings();
    if (!Array.isArray(drivers) || drivers.length < 2) {
      card.removeAttribute('aria-busy');
      renderEmpty(card, `${season} Telemetry Not Yet Available`, `Driver comparison and lap telemetry will appear once ${season} sessions are underway.`);
      return;
    }
    const opts = (sel) => drivers.map((d) => `<option value="${d.code}" ${d.code === sel ? 'selected' : ''}>${esc(d.code)} · ${esc(d.lastName)}</option>`).join('');
    card.removeAttribute('aria-busy');
    card.innerHTML = `
      <div class="spotlight__controls">
        <div class="field"><label for="drvA">Driver 1</label><div class="spotlight__select-wrap"><i class="team-dot" id="dotA"></i><select class="select" id="drvA">${opts(drivers[0].code)}</select></div></div>
        <button class="btn-swap" type="button" id="swap-drivers" aria-label="Swap drivers" title="Swap drivers">${icon('arrow-left-right', 'i-sm')}</button>
        <div class="field"><label for="drvB">Driver 2</label><div class="spotlight__select-wrap"><i class="team-dot" id="dotB"></i><select class="select" id="drvB">${opts(drivers[1].code)}</select></div></div>
        <div class="tabs" role="tablist" aria-label="Comparison type">
          <button class="tab" role="tab" id="tab-laps" aria-selected="true" data-view="laps">Lap times</button>
          <button class="tab" role="tab" id="tab-sectors" aria-selected="false" data-view="sectors">Sectors</button>
          <button class="tab" role="tab" id="tab-stints" aria-selected="false" data-view="stints">Tyre stints</button>
        </div>
      </div>
      <div class="spotlight__body">
        <div role="tabpanel" aria-labelledby="tab-laps" id="spot-panel">
          <div class="legend" id="spot-legend"></div>
          <div class="chart-box chart-box--tall" id="spot-chart-wrap" style="height:360px">
            <canvas id="spot-chart" role="img" aria-label="Driver comparison chart"></canvas>
            <div class="state" id="spot-empty" hidden style="height:100%"></div>
          </div>
          <p class="muted" id="spot-caption" style="font-size:var(--fs-xs);margin-top:var(--sp-3)"></p>
        </div>
        <aside class="spotlight__summary" id="spot-summary" aria-live="polite"></aside>
      </div>`;
    refreshIcons();
    const state = { view: 'laps' };
    const A = $('#drvA'); const B = $('#drvB');
    const byCode = (c) => drivers.find((d) => d.code === c);
    const syncDots = () => {
      $('#dotA')?.style.setProperty('--team', teamOf(byCode(A.value)?.teamId).color);
      $('#dotB')?.style.setProperty('--team', teamOf(byCode(B.value)?.teamId).color);
    };

    const draw = async () => {
      if (spotAbortController) spotAbortController.abort();
      spotAbortController = new AbortController();
      const { signal } = spotAbortController;

      const codeA = A.value;
      const codeB = B.value;
      const view = state.view;
      const ctx = { season: String(season), codeA, codeB, view };
      const reqId = spotTracker.next(ctx);

      syncDots();
      destroySpotChart();
      const legend = $('#spot-legend');
      if (legend) legend.innerHTML = '';
      const panel = $('#spot-panel');
      if (panel) panel.style.opacity = '.45';

      try {
        const [resA, resB] = await Promise.allSettled([getRace(codeA, signal), getRace(codeB, signal)]);
        if (!spotTracker.isCurrent(reqId, ctx)) return;

        const errA = resA.status === 'rejected' ? resA.reason : null;
        const errB = resB.status === 'rejected' ? resB.reason : null;
        if (errA?.isAborted || errB?.isAborted) return;

        const raEnv = resA.status === 'fulfilled' ? resA.value : null;
        const rbEnv = resB.status === 'fulfilled' ? resB.value : null;

        const meta = raEnv?.meta || rbEnv?.meta || { source: 'openf1' };
        $('#spot-source').innerHTML = sourcePill(meta);

        const raData = raEnv?.data || emptyDriverRace(codeA);
        const rbData = rbEnv?.data || emptyDriverRace(codeB);
        const failureNote = (errA && errB)
          ? `API failure (${errA?.message || 'Upstream unavailable'}).`
          : (errA ? `${codeA} telemetry unavailable (${errA?.message || 'Error'}).` : (errB ? `${codeB} telemetry unavailable (${errB?.message || 'Error'}).` : (meta?.note || '')));

        renderSpotlight(view, byCode(codeA), byCode(codeB), raData, rbData, failureNote, Boolean(errA && errB));
      } catch (err) {
        if (err?.isAborted || !spotTracker.isCurrent(reqId, ctx)) return;
        showSpotEmpty('NO LAP TIME DATA AVAILABLE', `API failure: ${err?.message || 'Could not load driver telemetry.'}`);
        renderSummary(byCode(codeA), byCode(codeB), emptyDriverRace(codeA), emptyDriverRace(codeB), teamOf(byCode(codeA)?.teamId), teamOf(byCode(codeB)?.teamId));
      } finally {
        if (spotTracker.isCurrent(reqId, ctx) && panel) {
          panel.style.opacity = '';
        }
      }
    };
    const guard = (changed, other) => { if (A.value === B.value) { const next = drivers.find((d) => d.code !== changed.value); other.value = next.code; } };
    A.addEventListener('change', () => { guard(A, B); draw(); });
    B.addEventListener('change', () => { guard(B, A); draw(); });
    $('#swap-drivers')?.addEventListener('click', () => { const tmp = A.value; A.value = B.value; B.value = tmp; draw(); });
    $$('.tab', card).forEach((t) => t.addEventListener('click', () => {
      state.view = t.dataset.view;
      $$('.tab', card).forEach((x) => x.setAttribute('aria-selected', String(x === t)));
      $('#spot-panel').setAttribute('aria-labelledby', t.id);
      draw();
    }));
    await draw();
  } catch (err) { renderError(card, err, initSpotlight); }
}

function renderSpotlight(view, a, b, ra, rb, statusNote = '', bothFailed = false) {
  destroySpotChart();
  const [sa, sb] = pairStyles(teamOf(a.teamId).color, teamOf(b.teamId).color);
  const legendEl = $('#spot-legend');
  const setDriverLegend = () => {
    if (legendEl) {
      legendEl.innerHTML = [[a, sa], [b, sb]].map(([d, st]) => `<span class="legend-item"><i class="${st.dash.length ? 'dash' : ''}" style="--c:${st.color};background:${st.color}"></i>${esc(d.code)} ${esc(d.lastName)}</span>`).join('');
    }
  };

  if (view === 'laps') {
    const lapsA = Array.isArray(ra?.laps) ? ra.laps : [];
    const lapsB = Array.isArray(rb?.laps) ? rb.laps : [];
    const hasValidLaps = lapsA.some((l) => l?.time != null && l.time > 0) || lapsB.some((l) => l?.time != null && l.time > 0);

    if (!hasValidLaps) {
      const reason = bothFailed
        ? (statusNote || 'API failure retrieving driver telemetry.')
        : (statusNote || 'Missing historical race lap records or live telemetry not yet available for this session.');
      showSpotEmpty('NO LAP TIME DATA AVAILABLE', reason);
      $('#spot-caption').textContent = reason;
      renderSummary(a, b, ra, rb, sa, sb);
      return;
    }

    const canvas = showSpotCanvas();
    setDriverLegend();
    const allLapNums = [...new Set([...lapsA.map((l) => l.lap), ...lapsB.map((l) => l.lap)])].sort((x, y) => x - y);
    const mapA = new Map(lapsA.map((l) => [l.lap, l]));
    const mapB = new Map(lapsB.map((l) => [l.lap, l]));

    spotChartInstance = lineChart(canvas, {
      labels: allLapNums,
      datasets: [[mapA, sa, a], [mapB, sb, b]].map(([lMap, st, d]) => ({
        label: d.code,
        data: allLapNums.map((n) => {
          const entry = lMap.get(n);
          return entry && entry.time != null && entry.time > 0 ? entry.time : null;
        }),
        borderColor: st.color,
        backgroundColor: st.color,
        borderDash: st.dash,
        spanGaps: false,
        _lapMap: lMap,
        _lapNums: allLapNums,
      })),
      options: {
        scales: {
          x: { ...chartAxis({ grid: { display: false } }), title: { display: true, text: 'Lap', color: '#6b7280' } },
          y: { ...chartAxis(), ticks: { callback: (v) => fmtLap(v), maxTicksLimit: 6, color: '#9ca3af', padding: 8 } },
        },
        plugins: {
          tooltip: {
            callbacks: {
              title: (i) => (i?.[0]?.label ? `Lap ${i[0].label}` : ''),
              label: (c) => {
                const lapNum = c.dataset._lapNums[c.dataIndex];
                const l = c.dataset._lapMap.get(lapNum);
                const comp = l?.compound ? ` · ${l.compound}` : '';
                const age = l?.tyreAge != null ? ` (${l.tyreAge}L)` : '';
                return ` ${c.dataset.label}: ${fmtLap(c.parsed.y)}${comp}${age}`;
              },
            },
          },
        },
      },
    });
    $('#spot-caption').textContent = statusNote
      ? `${statusNote} Gaps mark pit in/out or missing laps.`
      : 'Lap time per lap. Gaps mark pit in/out or missing laps. Hover for compound and tyre age.';
  } else if (view === 'sectors') {
    const secA = Array.isArray(ra?.sectorAverages) ? ra.sectorAverages : [null, null, null];
    const secB = Array.isArray(rb?.sectorAverages) ? rb.sectorAverages : [null, null, null];
    const hasValidSectors = [0, 1, 2].some((i) => (secA[i] != null && secA[i] > 0) || (secB[i] != null && secB[i] > 0));

    if (!hasValidSectors) {
      showSpotEmpty('NO SECTOR DATA AVAILABLE', statusNote || 'Sector timing splits are unavailable for the selected drivers.');
      $('#spot-caption').textContent = statusNote || 'Sector timing splits unavailable.';
      renderSummary(a, b, ra, rb, sa, sb);
      return;
    }

    const canvas = showSpotCanvas();
    setDriverLegend();
    const best = [0, 1, 2].map((i) => {
      const vals = [secA[i], secB[i]].filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
      return vals.length ? Math.min(...vals) : null;
    });

    spotChartInstance = barChart(canvas, {
      labels: ['Sector 1', 'Sector 2', 'Sector 3'],
      datasets: [[secA, sa, a], [secB, sb, b]].map(([secs, st, d]) => ({
        label: d.code,
        data: [0, 1, 2].map((i) => (secs[i] != null && best[i] != null ? +(secs[i] - best[i]).toFixed(3) : null)),
        backgroundColor: st.color,
        borderColor: '#1d2027',
        borderWidth: 2,
        maxBarThickness: 56,
        _abs: secs,
      })),
      options: {
        scales: { x: chartAxis({ grid: { display: false } }), y: { ...chartAxis(), beginAtZero: true, ticks: { callback: (v) => `${v.toFixed(2)}s`, color: '#9ca3af', padding: 8 }, title: { display: true, text: 'Gap to fastest in sector', color: '#6b7280' } } },
        plugins: {
          tooltip: {
            callbacks: {
              label: (c) => {
                const absVal = c.dataset._abs?.[c.dataIndex];
                if (absVal == null) return ` ${c.dataset.label}: N/A`;
                return ` ${c.dataset.label}: ${absVal.toFixed(3)}s (${c.parsed.y === 0 ? 'fastest' : '+' + c.parsed.y.toFixed(3) + 's'})`;
              },
            },
          },
        },
      },
    });
    $('#spot-caption').textContent = 'Average sector time over clean laps, shown as the gap to the quicker driver. Zero means fastest in that sector.';
  } else {
    const stintsA = Array.isArray(ra?.stints) ? ra.stints : [];
    const stintsB = Array.isArray(rb?.stints) ? rb.stints : [];
    if (!stintsA.length && !stintsB.length) {
      showSpotEmpty('NO STINT DATA AVAILABLE', statusNote || 'Tyre stint records are unavailable for the selected drivers.');
      $('#spot-caption').textContent = statusNote || 'Tyre stint records unavailable.';
      renderSummary(a, b, ra, rb, sa, sb);
      return;
    }

    const canvas = showSpotCanvas();
    setDriverLegend();
    const rows = [ra, rb];
    const maxStints = Math.max(stintsA.length, stintsB.length, 1);
    const maxLapEnd = Math.max(...[...stintsA, ...stintsB].map((s) => s.endLap || 0), 1);
    const compColors = { S: '#ef4444', M: '#facc15', H: '#e5e7eb', I: '#22c55e', W: '#3b82f6' };
    const datasets = Array.from({ length: maxStints }, (_, i) => ({
      label: `Stint ${i + 1}`,
      data: rows.map((r) => (r.stints?.[i] ? Math.max(0, r.stints[i].endLap - r.stints[i].startLap + 1) : 0)),
      backgroundColor: rows.map((r) => (r.stints?.[i] ? (compColors[r.stints[i].compound] || '#9ca3af') : 'transparent')),
      borderColor: '#1d2027', borderWidth: 2, borderRadius: 4, borderSkipped: false, maxBarThickness: 64,
      _stints: rows.map((r) => r.stints?.[i] || null), _laps: rows.map((r) => r.laps || []),
    }));
    const labels = makeStintLabels();
    spotChartInstance = makeChart(canvas, {
      type: 'bar', plugins: [labels], data: { labels: [a.code, b.code], datasets },
      options: baseOptions({
        indexAxis: 'y', interaction: { mode: 'nearest', intersect: true },
        scales: { x: { ...chartAxis(), stacked: true, max: maxLapEnd, title: { display: true, text: 'Lap', color: '#6b7280' } }, y: { ...chartAxis({ grid: { display: false } }), stacked: true, ticks: { color: '#f5f5f5', font: { family: '"JetBrains Mono"', weight: '600' } } } },
        plugins: {
          tooltip: {
            filter: (c) => c.raw > 0,
            callbacks: {
              title: (i) => i[0]?.label || '',
              label: (c) => {
                const s = c.dataset._stints[c.dataIndex];
                if (!s) return null;
                const ls = c.dataset._laps[c.dataIndex].filter((l) => l.lap >= s.startLap && l.lap <= s.endLap && l.time != null && l.time > 0);
                const avgStr = ls.length ? ` · avg ${fmtLap(ls.reduce((t, l) => t + l.time, 0) / ls.length)}` : '';
                return ` ${COMPOUND_NAMES[s.compound] || s.compound || 'Unknown'} · laps ${s.startLap}–${s.endLap}${avgStr}`;
              },
            },
          },
        },
      }),
    });
    $('#spot-caption').textContent = 'Each block is one stint. Colour and letter show the compound; hover for lap range and average pace.';
  }
  renderSummary(a, b, ra, rb, sa, sb);
}

function makeStintLabels() {
  return {
    id: 'stintLabels',
    afterDatasetsDraw(chart) {
      const { ctx } = chart;
      chart.data.datasets.forEach((ds, di) => {
        chart.getDatasetMeta(di).data.forEach((bar, i) => {
          const s = ds._stints[i]; if (!s || bar.width < 28) return;
          ctx.save(); ctx.font = '700 12px "JetBrains Mono", monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillStyle = s.compound === 'S' ? '#fff' : '#111';
          ctx.fillText(`${s.compound} ${s.endLap - s.startLap + 1}`, bar.x - bar.width / 2, bar.y); ctx.restore();
        });
      });
    },
  };
}

function renderSummary(a, b, ra, rb, sa, sb) {
  const row = (d, st, val, lead) => `<div class="vs-row"><span><i class="team-dot" style="--team:${st.color}"></i>${d.code}</span><b class="${lead ? 'lead' : ''}">${val}</b></div>`;
  const card = (title, va, vb, lowerWins = true) => {
    const aLead = (va != null && vb != null) ? (lowerWins ? va < vb : va > vb) : false;
    return { title, va, vb, aLead };
  };
  const stopsOf = (r) => (Array.isArray(r?.stints) && r.stints.length > 0 ? r.stints.length - 1 : null);
  const fmt = { avg: fmtLap, best: fmtLap, cons: (v) => v != null ? `${v}%` : '—', stops: (v) => (v != null && v >= 0 ? `${v}` : 'N/A') };
  const cards = [
    ['Average lap', 'avg', card('', ra.averageLap, rb.averageLap)],
    ['Fastest lap', 'best', card('', ra.fastestLap, rb.fastestLap)],
    ['Pace variation (CV)', 'cons', card('', ra.consistency, rb.consistency, true)],
    ['Pit stops', 'stops', { va: stopsOf(ra), vb: stopsOf(rb), aLead: false, noLead: true }],
  ];
  $('#spot-summary').innerHTML = cards.map(([title, key, c]) => `<div class="vs-card"><small>${title}</small>${row(a, sa, fmt[key](c.va), !c.noLead && c.aLead && c.va !== c.vb)}${row(b, sb, fmt[key](c.vb), !c.noLead && !c.aLead && c.va !== c.vb)}</div>`).join('');
}

// ===========================================================================
export default async function init() {
  await Promise.allSettled([
    initSeason(), initChampionship(), initNextRace(),
    initTyre(), initWeatherFeature(), initPerfFeature(), initStrategyFeature(),
    initSpotlight(),
  ]);
}
