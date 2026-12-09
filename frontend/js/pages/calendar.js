/**
 * F1 PULSE — Race Calendar & Results Page
 */
import * as api from '../api.js';
import { getSeason } from '../components/header.js';
import { matchSessionsForRace } from '../data/sessionMatch.js';
import { $, $$, esc, icon, refreshIcons, sourcePill, renderError, renderEmpty, fmtDate, countryFlag, store, toast } from '../utils.js';

let currentSeason = getSeason();
let allRaces = [];
let activeFilter = 'all';
let searchQuery = '';

function isPreSeasonTest(race) {
  const n = String(race.name || '').toLowerCase();
  return race.round === 0 || n.includes('testing') || n.includes('pre-season');
}

function formatEventDates(dateStr) {
  if (!dateStr) return { badge: 'TBA', full: 'Date TBA' };
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return { badge: dateStr, full: dateStr };
  const day = String(d.getUTCDate()).padStart(2, '0');
  const month = d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' }).toUpperCase();
  const full = fmtDate(dateStr, { day: 'numeric', month: 'long', year: 'numeric' }, 'UTC');
  return { badge: `${day} ${month}`, full };
}

function renderCalendar() {
  const grid = $('#calendar-grid');
  if (!grid) return;

  const q = searchQuery.trim().toLowerCase();
  const filtered = allRaces.filter((r) => {
    if (activeFilter === 'upcoming' && r.status === 'completed') return false;
    if (activeFilter === 'completed' && r.status !== 'completed') return false;
    if (q) {
      const hay = `${r.name} ${r.country} ${r.circuit} round ${r.round}`.toLowerCase();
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
    const { badge, full } = formatEventDates(r.date);
    const statusMap = {
      next: { cls: 'cal-status--next', label: 'Next Round' },
      completed: { cls: 'cal-status--done', label: 'Completed' },
      upcoming: { cls: 'cal-status--upcoming', label: 'Upcoming' },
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
    const lat = r.lat ?? loc?.lat ?? '';
    const lng = r.lng ?? loc?.long ?? '';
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

    return `
      <article class="cal-card ${r.status === 'next' ? 'is-next' : ''} ${isTest ? 'is-test' : ''}">
        <div class="cal-card__top">
          <span class="cal-card__round mono">${isTest ? 'TEST' : `ROUND ${String(r.round).padStart(2, '0')}`}</span>
          <span class="cal-card__date-badge mono">${esc(badge)}</span>
        </div>
        <div class="cal-card__head">
          <div class="cal-card__country">
            ${flag ? `<span class="cal-card__flag" aria-hidden="true">${flag}</span>` : ''}
            <span>${esc(r.country)}</span>
          </div>
          <span class="cal-status ${st.cls}">${st.label}</span>
        </div>
        <h3 class="cal-card__title">${esc(r.name)}</h3>
        <p class="cal-card__circuit">${icon('map-pin', 'i-sm')}${esc(r.circuit)}</p>
        <p class="cal-card__full-date mono">${esc(full)}</p>
        ${resultBlock}
        <div class="cal-card__foot">
          <a class="cal-card__link cal-card__link--weather" href="../pages/weather.html?${weatherParams.toString()}">${icon('cloud-sun', 'i-sm')}Weather</a>
          <a class="cal-card__link cal-card__link--tyres" href="../pages/tyres.html?${tyreParams.toString()}">${icon('circle-dot', 'i-sm')}Tyres</a>
          <a class="cal-card__link cal-card__link--strategy" href="../pages/strategy.html?${strategyParams.toString()}">${icon('route', 'i-sm')}Strategy</a>
        </div>
      </article>`;
  }).join('');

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
      const locked = !live && s !== 2026;
      return `<option value="${s}" ${s === currentSeason ? 'selected' : ''} ${locked ? 'disabled' : ''}>${s} Season${locked ? ' (live mode)' : ''}</option>`;
    }).join('');

    if (menu) {
      menu.innerHTML = seasons.map((s) => {
        const locked = !live && s !== 2026;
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
    const { data, meta } = await api.getCalendar(currentSeason);
    allRaces = Array.isArray(data) ? data : [];
    const pill = $('#cal-source-pill');
    if (pill) pill.innerHTML = sourcePill(meta);
    const countEl = $('#cal-round-count');
    if (countEl) {
      const done = allRaces.filter((r) => r.status === 'completed').length;
      countEl.textContent = `${done}/${allRaces.length} rounds completed`;
    }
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
