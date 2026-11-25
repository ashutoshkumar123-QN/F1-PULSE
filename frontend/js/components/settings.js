import { getMode, setMode, getSeasons } from '../api.js';
import { getSeason } from './header.js';
import { icon, refreshIcons, store, $ } from '../utils.js';

let overlay;

const row = (id, title, text, on) => `
  <div class="setting"><div><strong>${title}</strong><p>${text}</p></div>
  <button class="switch" role="switch" id="${id}" aria-checked="${on}" aria-label="${title}"></button></div>`;

function build() {
  overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `
    <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <div class="dialog__head"><h2 id="settings-title">Settings</h2><button class="icon-btn" type="button" data-close aria-label="Close settings">${icon('x')}</button></div>
      <div class="dialog__body">
        <div class="setting"><div><strong>Season</strong><p>Switch championship year (historical seasons require live API mode).</p></div>
          <select class="select" id="set-season" aria-label="Season"></select>
        </div>
        ${row('set-live', 'Use live public APIs', 'Standings, calendar and weather load from Jolpica and Open-Meteo. Anything without a live source stays labelled as sample data.', getMode() === 'live')}
        ${row('set-motion', 'Reduce motion', 'Turns off count-ups, page fades and chart animations.', document.documentElement.dataset.motion === 'reduced')}
        ${row('set-collapse', 'Compact sidebar', 'Show icons only in the desktop sidebar.', document.documentElement.dataset.sidebar === 'collapsed')}
      </div>
    </div>`;
  document.body.append(overlay);
  refreshIcons();

  getSeasons().then(({ data }) => {
    const sel = $('#set-season', overlay);
    if (!sel) return;
    const live = getMode() === 'live';
    const current = getSeason();
    sel.innerHTML = data.map((s) => {
      const locked = !live && s !== 2026;
      return `<option value="${s}" ${s === current ? 'selected' : ''} ${locked ? 'disabled' : ''}>${s}${locked ? ' (live)' : ''}</option>`;
    }).join('');
    sel.addEventListener('change', () => { store.set('season', sel.value); location.reload(); });
  });

  overlay.addEventListener('click', (e) => { if (e.target === overlay || e.target.closest('[data-close]')) close(); });
  overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

  const toggle = (id, fn) => $(id, overlay).addEventListener('click', (e) => {
    const b = e.currentTarget; const on = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(on)); fn(on);
  });
  toggle('#set-live', (on) => { setMode(on ? 'live' : 'sample'); location.reload(); });
  toggle('#set-motion', (on) => { document.documentElement.dataset.motion = on ? 'reduced' : 'normal'; store.set('motion', on ? 'reduced' : 'normal'); });
  toggle('#set-collapse', (on) => {
    document.documentElement.dataset.sidebar = on ? 'collapsed' : 'expanded';
    store.set('sidebar', on ? 'collapsed' : 'expanded');
    $('.sidebar__collapse')?.setAttribute('aria-expanded', String(!on));
    window.dispatchEvent(new Event('resize'));
  });
}

const close = () => overlay?.classList.remove('is-open');

export function openSettings() {
  if (!overlay) build();
  overlay.classList.add('is-open');
  $('.switch', overlay).focus();
}

export function initSettings() {
  document.addEventListener('click', (e) => { if (e.target.closest('[data-open-settings]')) openSettings(); });
}
