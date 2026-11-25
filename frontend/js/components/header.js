import { PAGES, pageUrl } from '../navigation.js';
import { getNextRace, getSeasons, getMode } from '../api.js';
import { icon, refreshIcons, store, $ } from '../utils.js';
import { logo } from './sidebar.js';

export const getSeason = () => +store.get('season', 2026);

export function renderHeader(mount, activeId) {
  const nav = PAGES.map((p) => `<a href="${pageUrl(p)}" ${p.id === activeId ? 'aria-current="page"' : ''}>${p.short}</a>`).join('');
  mount.innerHTML = `
    <header class="header">
      <button class="icon-btn header__menu" type="button" aria-label="Open navigation" aria-controls="sidebar" aria-expanded="false">${icon('menu', 'i-lg')}</button>
      <span class="header__brand">${logo(pageUrl(PAGES[0]))}</span>
      <nav class="header__nav" aria-label="Quick links">${nav}</nav>
      <span class="header__spacer"></span>
      <div class="header__actions">
        <span class="pill pill--status" id="race-status" aria-live="polite"><span class="dot dot--idle"></span><span class="pill__text skeleton" style="width:130px">&nbsp;</span></span>
        <label class="sr-only" for="season-select">Season</label>
        <select class="select season-select" id="season-select"></select>
        <button class="icon-btn" type="button" data-open-search aria-label="Search" data-tooltip="Search  ⌘K">${icon('search')}</button>
        <button class="icon-btn" type="button" data-open-settings aria-label="Profile and settings" data-tooltip="Settings">${icon('circle-user-round')}</button>
      </div>
    </header>`;

  fillSeasons();
  fillStatus();
  refreshIcons();
}

async function fillSeasons() {
  const sel = $('#season-select');
  const { data } = await getSeasons();
  const live = getMode() === 'live';
  const current = getSeason();
  sel.innerHTML = data.map((s) => {
    const locked = !live && s !== 2026;
    return `<option value="${s}" ${s === current ? 'selected' : ''} ${locked ? 'disabled' : ''}>${s} Season${locked ? ' (live mode)' : ''}</option>`;
  }).join('');
  sel.addEventListener('change', () => { store.set('season', sel.value); location.reload(); });
}

function untilText(ms) {
  if (ms <= 0) return 'Race weekend';
  const d = Math.floor(ms / 864e5); const h = Math.floor((ms % 864e5) / 36e5); const m = Math.floor((ms % 36e5) / 6e4);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${m}m`;
}

async function fillStatus() {
  const el = $('#race-status');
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
