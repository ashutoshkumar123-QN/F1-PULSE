import { PAGES, pageUrl } from '../navigation.js';
import { getNextRace, getSeasons, getMode } from '../api.js';
import { icon, refreshIcons, store, $ } from '../utils.js';
import { logo } from './sidebar.js';

export const getSeason = () => +store.get('season', 2027);

function resolveActiveId(activeId) {
  if (activeId === 'calendar' && typeof location !== 'undefined') {
    const view = new URLSearchParams(location.search).get('view');
    if (view === 'results') return 'results';
  }
  return activeId;
}

export function renderHeader(mount, activeId) {
  const effectiveId = resolveActiveId(activeId);
  const mainPages = PAGES.filter((p) => p.group === 'main');
  const analyticsPages = PAGES.filter((p) => p.group === 'analytics');
  const isAnalyticsActive = analyticsPages.some((p) => p.id === effectiveId);

  const mainNav = mainPages
    .map((p) => `<a class="header__link" href="${pageUrl(p)}" ${p.id === effectiveId ? 'aria-current="page"' : ''}>${p.short}</a>`)
    .join('');

  const analyticsItems = analyticsPages
    .map((p) => `
      <a class="nav-dropdown__item" href="${pageUrl(p)}" ${p.id === effectiveId ? 'aria-current="page"' : ''}>
        ${icon(p.icon, 'i-sm')}
        <span><strong>${p.label}</strong><small>${p.desc}</small></span>
      </a>`)
    .join('');

  const utilityLinks = analyticsPages
    .map((p) => `<a href="${pageUrl(p)}" ${p.id === effectiveId ? 'aria-current="page"' : ''}>${p.short}</a>`)
    .join('');

  const live = getMode() === 'live';

  mount.innerHTML = `
    <div class="site-header">
      <div class="utility-bar" aria-label="Utility bar">
        <div class="utility-bar__inner">
          <div class="utility-bar__left">
            <label class="sr-only" for="season-select">Season</label>
            <select class="select utility-select season-select" id="season-select" aria-label="Select season"></select>
            <span class="utility-sep" aria-hidden="true"></span>
            <span class="pill pill--status" id="race-status" aria-live="polite" style="height:24px;padding:0 10px;font-size:0.7rem">
              <span class="dot dot--idle"></span><span class="pill__text skeleton" style="width:120px">&nbsp;</span>
            </span>
            <span class="pill ${live ? 'pill--live' : 'pill--sample'}" id="mode-status-pill" style="height:24px;padding:0 10px;font-size:0.7rem" title="Configured data source mode">
              ${live ? 'Live API' : 'Sample Mode'}
            </span>
          </div>
          <div class="utility-bar__right">
            <nav class="utility-links" aria-label="Analytics quick links">${utilityLinks}</nav>
            <span class="utility-sep utility-links-sep" aria-hidden="true"></span>
            <button class="utility-btn" type="button" data-open-search aria-label="Search" data-tooltip="Search  ⌘K">
              ${icon('search', 'i-sm')}<span>Search</span>
            </button>
            <button class="utility-btn" type="button" data-open-settings aria-label="Settings">
              ${icon('settings', 'i-sm')}<span>Settings</span>
            </button>
          </div>
        </div>
      </div>

      <header class="header">
        <div class="header__inner">
          <button class="icon-btn header__menu" type="button" aria-label="Open navigation" aria-controls="sidebar" aria-expanded="false">
            ${icon('menu', 'i-lg')}
          </button>
          <span class="header__brand">${logo(pageUrl(PAGES[0]))}</span>
          <nav class="header__nav" aria-label="Primary navigation">
            ${mainNav}
            <div class="nav-dropdown" id="analytics-dropdown">
              <button class="header__link" id="analytics-dropdown-btn" type="button" aria-haspopup="true" aria-expanded="false" ${isAnalyticsActive ? 'aria-current="page"' : ''}>
                Analytics ${icon('chevron-down', 'i-sm')}
              </button>
              <div class="nav-dropdown__menu" role="menu">
                ${analyticsItems}
              </div>
            </div>
          </nav>
          <span class="header__spacer"></span>
          <div class="header__actions">
            <a class="btn btn--primary btn--sm" href="${pageUrl(PAGES.find((p) => p.id === 'timing'))}">
              <span class="dot dot--live" style="background:#fff"></span> Live Timing
            </a>
          </div>
        </div>
      </header>
    </div>`;

  fillSeasons();
  fillStatus();
  refreshIcons();
}

async function fillSeasons() {
  const sel = $('#season-select');
  if (!sel) return;
  const { data } = await getSeasons();
  const live = getMode() === 'live';
  const current = getSeason();
  sel.innerHTML = data.map((s) => {
    const locked = !live && s !== 2027 && s !== 2026;
    return `<option value="${s}" ${s === current ? 'selected' : ''} ${locked ? 'disabled' : ''}>${s} Season${locked ? ' (live mode)' : ''}</option>`;
  }).join('');
  sel.addEventListener('change', () => { store.set('season', sel.value); location.reload(); });
}

function untilText(ms) {
  if (ms <= 0) return 'Race weekend';
  const d = Math.floor(ms / 864e5); const h = Math.floor((ms % 864e5) / 36e5); const m = Math.floor((ms % 36e5) / 60e3);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${m}m`;
}

async function fillStatus() {
  const el = $('#race-status');
  if (!el) return;
  try {
    const { data: race, meta } = await getNextRace(getSeason());
    const short = race.name.replace(' Grand Prix', ' GP');
    const tick = () => {
      const ms = new Date(race.raceDate) - Date.now();
      const label = ms <= 0 ? (race.status === 'completed' ? `${short} · completed` : `${short} · weekend`) : `${short} in ${untilText(ms)}`;
      el.innerHTML = `<span class="dot dot--idle"></span><span class="pill__text">${label}${meta.source === 'sample' ? ' · sample' : ''}</span>`;
    };
    tick(); setInterval(tick, 30000);
  } catch {
    el.innerHTML = '<span class="dot"></span><span class="pill__text">Status unavailable</span>';
  }
}
