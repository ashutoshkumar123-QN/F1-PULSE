/**
 * F1 PULSE — Race Calendar & Results Page
 */
import * as api from '../api.js';
import { getSeason } from '../components/header.js';
import { matchSessionsForRace } from '../data/sessionMatch.js';
import { $, $$, esc, icon, refreshIcons, sourcePill, renderError, renderEmpty, fmtDate, countryFlag, store, toast } from '../utils.js';

let currentSeason = getSeason();
let allRaces = [];
let testingEvent = null;
let activeFilter = 'all';
let searchQuery = '';
let calCdTimer = null;

function isPreSeasonTest(race) {
  const n = String(race.name || '').toLowerCase();
  return race.eventType === 'testing' || race.round === 0 || n.includes('testing') || n.includes('pre-season');
}

function formatEventDates(race) {
  const dateStr = race.date;
  if (!dateStr) return { badge: 'TBA', full: 'Date TBA' };
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return { badge: dateStr, full: dateStr };
  const day = String(d.getUTCDate()).padStart(2, '0');
  const month = d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' }).toUpperCase();

  if (race.weekendStart && race.weekendEnd) {
    const ws = new Date(race.weekendStart);
    const we = new Date(race.weekendEnd);
    const sDay = ws.getUTCDate();
    const sMon = ws.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' });
    const eDay = we.getUTCDate();
    const eMon = we.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' });
    const yr = we.getUTCFullYear();
    const range = sMon === eMon ? `${sDay}–${eDay} ${eMon} ${yr}` : `${sDay} ${sMon} – ${eDay} ${eMon} ${yr}`;
    return { badge: `${day} ${month}`, full: range };
  }

  const full = fmtDate(dateStr, { day: 'numeric', month: 'long', year: 'numeric' }, 'UTC');
  return { badge: `${day} ${month}`, full };
}

function formatRaceTimes(race) {
  const iso = race.raceTime || (race.date && race.raw?.time ? `${race.date}T${race.raw.time}` : null);
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';

  const tz = race.timezone || 'UTC';
  const tzShort = new Intl.DateTimeFormat('en-GB', { timeZone: tz, timeZoneName: 'short' })
    .formatToParts(dt)
    .find((p) => p.type === 'timeZoneName')?.value || tz;
  const localStr = fmtDate(iso, { hour: '2-digit', minute: '2-digit', hour12: false }, tz);
  const istStr = fmtDate(iso, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }, 'Asia/Kolkata');

  return `
    <div class="cal-card__times mono">
      <span class="cal-card__time-pill" title="Circuit local time">${esc(localStr)} ${esc(tzShort)}</span>
      <span class="cal-card__time-pill" title="Indian Standard Time">${esc(istStr)} IST</span>
    </div>`;
}

function pickNextFutureRace(races) {
  const now = Date.now();
  const future = races.filter((r) => {
    if (isPreSeasonTest(r) || r.status === 'completed') return false;
    const iso = r.raceTime || `${r.date}T12:00:00Z`;
    const ms = new Date(iso).getTime();
    return Number.isFinite(ms) && ms > now;
  });
  return future.find((r) => r.status === 'next') || future[0] || null;
}

function renderNextRaceBanner() {
  const banner = $('#cal-next-banner');
  if (!banner) return;
  clearInterval(calCdTimer);
  const next = pickNextFutureRace(allRaces);
  if (!next) {
    banner.innerHTML = '';
    return;
  }
  const iso = next.raceTime || `${next.date}T12:00:00Z`;
  const flag = countryFlag(next.country);
  const tz = next.timezone || 'UTC';
  const { full } = formatEventDates(next);
  const istRace = next.raceTime ? `${fmtDate(iso, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }, 'Asia/Kolkata')} IST` : '';

  banner.innerHTML = `
    <div class="cal-next-banner">
      <div class="cal-next-banner__info">
        <span class="cal-next-banner__eyebrow">Next Grand Prix · Round ${String(next.round).padStart(2, '0')}${next.sprint ? ' · Sprint Weekend' : ''}</span>
        <div class="cal-next-banner__title">${flag ? `${flag} ` : ''}${esc(next.name)}</div>
        <div class="cal-next-banner__meta mono">${esc(next.circuit)} · ${esc(full)}${next.raceStartLocal ? ` · ${esc(next.raceStartLocal)} (${esc(tz)})` : ''}${istRace ? ` · ${esc(istRace)}` : ''}</div>
      </div>
      <div class="cal-next-banner__countdown" id="cal-countdown" role="timer" aria-label="Countdown to ${esc(next.name)}"></div>
    </div>`;

  const cdEl = $('#cal-countdown');
  const tick = () => {
    if (!cdEl) return;
    let ms = Math.max(0, new Date(iso).getTime() - Date.now());
    const d = Math.floor(ms / 864e5); ms %= 864e5;
    const h = Math.floor(ms / 36e5); ms %= 36e5;
    const m = Math.floor(ms / 6e4); const s = Math.floor((ms % 6e4) / 1e3);
    cdEl.innerHTML = [[d, 'days'], [h, 'hrs'], [m, 'min'], [s, 'sec']]
      .map(([v, l]) => `<div><strong>${String(v).padStart(2, '0')}</strong><small>${l}</small></div>`)
      .join('');
  };
  tick();
  calCdTimer = setInterval(tick, 1000);
}

function renderTestingBanner() {
  const el = $('#cal-testing-banner');
  if (!el) return;
  if (!testingEvent || currentSeason !== 2027) {
    el.innerHTML = '';
    return;
  }
  const flag = countryFlag(testingEvent.country);
  const { full } = formatEventDates(testingEvent);
  const weatherParams = new URLSearchParams({
    season: String(currentSeason),
    round: '0',
    race: String(testingEvent.name),
    country: String(testingEvent.country),
    circuit: String(testingEvent.circuit),
    lat: String(testingEvent.lat ?? ''),
    lng: String(testingEvent.lng ?? ''),
  });
  el.innerHTML = `
    <div class="cal-testing-banner">
      <div>
        <span class="cal-status cal-status--test">Pre-Season Testing · Non-Championship</span>
        <h3 style="margin-top:6px;font-size:var(--fs-base)">${flag ? `${flag} ` : ''}${esc(testingEvent.name)} — ${esc(testingEvent.circuit)}</h3>
        <p class="mono muted" style="font-size:var(--fs-xs);margin-top:2px">${esc(full)} · ${esc(testingEvent.locality || testingEvent.country)}</p>
      </div>
      <a class="cal-card__link cal-card__link--weather" href="../pages/weather.html?${weatherParams.toString()}">${icon('cloud-sun', 'i-sm')}Circuit Weather</a>
    </div>`;
  refreshIcons();
}

function renderCalendar() {
  const grid = $('#calendar-grid');
  if (!grid) return;

  const sorted = [...allRaces].sort((a, b) => (a.round || 0) - (b.round || 0));
  const q = searchQuery.trim().toLowerCase();
  const filtered = sorted.filter((r) => {
    if (activeFilter === 'upcoming' && r.status === 'completed') return false;
    if (activeFilter === 'completed' && r.status !== 'completed') return false;
    if (q) {
      const hay = `${r.name} ${r.country} ${r.circuit} round ${r.round} ${r.sprint ? 'sprint' : ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    renderEmpty(grid, 'No matching rounds', 'Try clearing the search query or switching the round filter.');
    return;
  }

  grid.innerHTML = filtered.map((r) => {
    const isTest = isPreSeasonTest(r);
    const flag = countryFlag(r.country);
    const { badge, full } = formatEventDates(r);
    const statusMap = {
      next: { cls: 'cal-status--next', label: 'Next Round' },
      completed: { cls: 'cal-status--done', label: 'Completed' },
      upcoming: { cls: 'cal-status--upcoming', label: 'Scheduled' },
      scheduled: { cls: 'cal-status--upcoming', label: 'Scheduled' },
    };
    const st = isTest
      ? { cls: 'cal-status--test', label: 'Pre-Season Test' }
      : (statusMap[r.status] || statusMap.upcoming);

    // Only render result preview when actual result fields exist
    const hasResult = r.status === 'completed' && r.winner;
    const resultBlock = hasResult
      ? `<div class="cal-card__result">
           <span class="team-bar" style="--team:${esc(r.winnerTeamColor || 'var(--red)')}"></span>
           <div><small>Race Winner</small><strong>${esc(r.winner)}</strong></div>
         </div>`
      : '';

    const loc = r.raw?.Circuit?.Location;
    const lat = r.lat ?? r.raw?.lat ?? loc?.lat ?? '';
    const lng = r.lng ?? r.raw?.lng ?? loc?.long ?? '';
    const weatherParams = new URLSearchParams({
      season: String(currentSeason),
      round: String(r.round ?? ''),
      race: String(r.name || ''),
      country: String(r.country || ''),
      circuit: String(r.circuit || ''),
      ...(lat !== '' && lng !== '' ? { lat: String(lat), lng: String(lng) } : {}),
    });

    const tyreParams = new URLSearchParams({
      season: String(currentSeason),
      round: String(r.round ?? ''),
      race: String(r.name || ''),
      circuit: String(r.circuit || ''),
      country: String(r.country || ''),
    });

    const strategyParams = new URLSearchParams({
      season: String(currentSeason),
      round: String(r.round ?? ''),
      race: String(r.name || ''),
      ...(r.meetingKey != null ? { meetingKey: String(r.meetingKey) } : {}),
      ...(r.sessionKey != null ? { sessionKey: String(r.sessionKey) } : {}),
      ...(r.circuit ? { circuit: String(r.circuit) } : {}),
      ...(r.country ? { country: String(r.country) } : {}),
    });

    const defaultHref = `../pages/weather.html?${weatherParams.toString()}`;
    const sprintBadge = r.sprint ? '<span class="cal-sprint-badge">Sprint</span>' : '';
    const timesBlock = formatRaceTimes(r);

    return `
      <article class="cal-card is-clickable ${r.status === 'next' ? 'is-next' : ''} ${isTest ? 'is-test' : ''}" data-href="${esc(defaultHref)}" tabindex="0" aria-label="Round ${r.round}: ${esc(r.name)}">
        <div class="cal-card__top">
          <span class="cal-card__round mono">${isTest ? 'TEST' : `ROUND ${String(r.round).padStart(2, '0')}`}</span>
          <span class="cal-card__date-badge mono">${esc(badge)}</span>
        </div>
        <div class="cal-card__head">
          <div class="cal-card__country">
            ${flag ? `<span class="cal-card__flag" aria-hidden="true">${flag}</span>` : ''}
            <span>${esc(r.country)}</span>
          </div>
          <div class="cal-card__badges">
            ${sprintBadge}
            <span class="cal-status ${st.cls}">${st.label}</span>
          </div>
        </div>
        <h3 class="cal-card__title">${esc(r.name)}</h3>
        <p class="cal-card__circuit">${icon('map-pin', 'i-sm')}${esc(r.circuit)}</p>
        <p class="cal-card__full-date mono">${esc(full)}</p>
        ${timesBlock}
        ${resultBlock}
        <div class="cal-card__foot">
          <a class="cal-card__link cal-card__link--weather" href="../pages/weather.html?${weatherParams.toString()}">${icon('cloud-sun', 'i-sm')}Weather</a>
          <a class="cal-card__link cal-card__link--tyres" href="../pages/tyres.html?${tyreParams.toString()}">${icon('circle-dot', 'i-sm')}Tyres</a>
          <a class="cal-card__link cal-card__link--strategy" href="../pages/strategy.html?${strategyParams.toString()}">${icon('route', 'i-sm')}Strategy</a>
        </div>
      </article>`;
  }).join('');

  $$('.cal-card.is-clickable', grid).forEach((card) => {
    const navigate = (e) => {
      if (e.target.closest('a, button')) return;
      const href = card.dataset.href;
      if (href) location.href = href;
    };
    card.addEventListener('click', navigate);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.target.closest('a, button')) return;
        e.preventDefault();
        navigate(e);
      }
    });
  });

  refreshIcons();
}

function downloadICS() {
  if (!allRaces.length) return;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//F1 PULSE//Race Calendar//EN',
    `X-WR-CALNAME:F1 PULSE ${currentSeason} Calendar`,
  ];
  allRaces.forEach((r) => {
    if (!r.date) return;
    const dt = r.date.replace(/-/g, '');
    lines.push(
      'BEGIN:VEVENT',
      `UID:f1pulse-${currentSeason}-r${r.round}@f1pulse.local`,
      `DTSTART;VALUE=DATE:${dt}`,
      `SUMMARY:R${r.round} ${r.name}`,
      `LOCATION:${r.circuit}, ${r.country}`,
      'END:VEVENT'
    );
  });
  lines.push('END:VCALENDAR');
  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `f1-pulse-${currentSeason}-calendar.ics`;
  a.click();
  URL.revokeObjectURL(url);
  toast(`Downloaded ${currentSeason} calendar (.ics)`);
}

async function setupSeasonSelector() {
  const sel = $('#cal-season-select');
  const wrap = $('#cal-season-dropdown');
  const btn = $('#cal-season-btn');
  const labelEl = $('#cal-season-label');
  const menu = $('#cal-season-menu');
  if (!sel) return;

  const setOpen = (open) => {
    if (!wrap || !btn) return;
    wrap.classList.toggle('is-open', open);
    btn.setAttribute('aria-expanded', String(open));
  };

  const syncButtonLabel = () => {
    if (!labelEl) return;
    const activeOpt = sel.options[sel.selectedIndex];
    labelEl.textContent = activeOpt ? activeOpt.textContent.replace(/[▼▾]/g, '').trim() : `${currentSeason} Season`;
  };

  try {
    const { data: seasons } = await api.getSeasons();
    const live = api.getMode() === 'live';
    sel.innerHTML = seasons.map((s) => {
      const locked = !live && s !== 2027 && s !== 2026;
      return `<option value="${s}" ${s === currentSeason ? 'selected' : ''} ${locked ? 'disabled' : ''}>${s} Season${locked ? ' (live mode)' : ''}</option>`;
    }).join('');

    if (menu) {
      menu.innerHTML = seasons.map((s) => {
        const locked = !live && s !== 2027 && s !== 2026;
        const selected = s === currentSeason;
        return `
          <li role="presentation">
            <button type="button" role="option" class="season-dropdown__option" data-value="${s}" aria-selected="${selected}" ${locked ? 'disabled' : ''}>
              <span>${s} Season${locked ? ' (live mode)' : ''}</span>
              ${selected ? icon('check', 'i-sm') : ''}
            </button>
          </li>`;
      }).join('');
      refreshIcons();
    }

    syncButtonLabel();

    sel.addEventListener('change', () => {
      currentSeason = +sel.value;
      store.set('season', currentSeason);
      const headerSel = $('#season-select');
      if (headerSel) headerSel.value = currentSeason;
      syncButtonLabel();
      if (menu) {
        $$('.season-dropdown__option', menu).forEach((opt) => {
          const isSel = +opt.dataset.value === currentSeason;
          opt.setAttribute('aria-selected', String(isSel));
          const existingCheck = opt.querySelector('svg, [data-lucide]');
          if (isSel && !existingCheck) opt.insertAdjacentHTML('beforeend', icon('check', 'i-sm'));
          if (!isSel && existingCheck) existingCheck.remove();
        });
        refreshIcons();
      }
      loadCalendar();
    });

    if (btn && menu && wrap) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        setOpen(!wrap.classList.contains('is-open'));
      });

      menu.addEventListener('click', (e) => {
        const opt = e.target.closest('.season-dropdown__option');
        if (!opt || opt.disabled) return;
        const nextVal = opt.dataset.value;
        setOpen(false);
        if (sel.value !== nextVal) {
          sel.value = nextVal;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        btn.focus();
      });

      document.addEventListener('click', (e) => {
        if (!wrap.contains(e.target)) setOpen(false);
      });

      wrap.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          setOpen(false);
          btn.focus();
        }
      });
    }
  } catch (err) {
    console.error('Failed to load seasons', err);
  }
}

async function loadCalendar() {
  const grid = $('#calendar-grid');
  const titleEl = $('#cal-page-title');
  const isResultsView = new URLSearchParams(location.search).get('view') === 'results';
  if (titleEl) {
    titleEl.textContent = isResultsView ? `${currentSeason} Race Results` : `${currentSeason} Race Calendar`;
  }

  try {
    const [{ data, meta }, testRes] = await Promise.all([
      api.getCalendar(currentSeason),
      api.getPreSeasonTesting(currentSeason).catch(() => ({ data: null })),
    ]);
    allRaces = Array.isArray(data) ? data : [];
    testingEvent = testRes?.data || null;
    const pill = $('#cal-source-pill');
    if (pill) pill.innerHTML = sourcePill(meta);
    const countEl = $('#cal-round-count');
    if (countEl) {
      const done = allRaces.filter((r) => r.status === 'completed').length;
      const sprints = allRaces.filter((r) => r.sprint).length;
      countEl.textContent = sprints > 0
        ? `${done}/${allRaces.length} rounds completed · ${sprints} Sprints`
        : `${done}/${allRaces.length} rounds completed`;
    }
    renderNextRaceBanner();
    renderTestingBanner();
    renderCalendar();

    // Non-blocking enrichment: attach OpenF1 meetingKey & race sessionKey to Strategy links
    const enrichSeason = currentSeason;
    api.getLiveTimingSessions(enrichSeason).then((sessRes) => {
      if (enrichSeason !== currentSeason || !Array.isArray(sessRes?.data)) return;
      let updated = false;
      allRaces.forEach((race) => {
        const matched = matchSessionsForRace(race, sessRes.data, enrichSeason);
        if (!matched.length) return;
        const preferred = matched.find((s) => (s.sessionType || s.sessionName || '').toLowerCase().includes('race'))
          || matched[0];
        if (preferred?.meetingKey != null) { race.meetingKey = preferred.meetingKey; updated = true; }
        if (preferred?.sessionKey != null) { race.sessionKey = preferred.sessionKey; updated = true; }
      });
      if (updated) renderCalendar();
    }).catch(() => {});
  } catch (err) {
    renderError(grid, err, loadCalendar);
  }
}

export default async function init() {
  const view = new URLSearchParams(location.search).get('view');
  if (view === 'results') {
    activeFilter = 'completed';
    $$('.tabs .tab').forEach((t) => {
      t.setAttribute('aria-selected', String(t.dataset.filter === 'completed'));
    });
  }

  $$('.tabs .tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      activeFilter = tab.dataset.filter || 'all';
      $$('.tabs .tab').forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
      renderCalendar();

    // Non-blocking enrichment: attach OpenF1 meetingKey & race sessionKey to Strategy links
    const enrichSeason = currentSeason;
    api.getLiveTimingSessions(enrichSeason).then((sessRes) => {
      if (enrichSeason !== currentSeason || !Array.isArray(sessRes?.data)) return;
      let updated = false;
      allRaces.forEach((race) => {
        const matched = matchSessionsForRace(race, sessRes.data, enrichSeason);
        if (!matched.length) return;
        const preferred = matched.find((s) => (s.sessionType || s.sessionName || '').toLowerCase().includes('race'))
          || matched[0];
        if (preferred?.meetingKey != null) { race.meetingKey = preferred.meetingKey; updated = true; }
        if (preferred?.sessionKey != null) { race.sessionKey = preferred.sessionKey; updated = true; }
      });
      if (updated) renderCalendar();
    }).catch(() => {});
    });
  });

  $('#cal-search-input')?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderCalendar();

    // Non-blocking enrichment: attach OpenF1 meetingKey & race sessionKey to Strategy links
    const enrichSeason = currentSeason;
    api.getLiveTimingSessions(enrichSeason).then((sessRes) => {
      if (enrichSeason !== currentSeason || !Array.isArray(sessRes?.data)) return;
      let updated = false;
      allRaces.forEach((race) => {
        const matched = matchSessionsForRace(race, sessRes.data, enrichSeason);
        if (!matched.length) return;
        const preferred = matched.find((s) => (s.sessionType || s.sessionName || '').toLowerCase().includes('race'))
          || matched[0];
        if (preferred?.meetingKey != null) { race.meetingKey = preferred.meetingKey; updated = true; }
        if (preferred?.sessionKey != null) { race.sessionKey = preferred.sessionKey; updated = true; }
      });
      if (updated) renderCalendar();
    }).catch(() => {});
  });

  $('#btn-export-ics')?.addEventListener('click', downloadICS);

  await setupSeasonSelector();
  await loadCalendar();
}
