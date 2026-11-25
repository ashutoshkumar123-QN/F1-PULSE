import { PAGES, pageUrl } from '../navigation.js';
import { getDrivers, teamOf } from '../api.js';
import { getSeason } from './header.js';
import { icon, refreshIcons, esc, root, $, $$ } from '../utils.js';

let overlay; let index = null; let active = 0;

async function buildIndex() {
  if (index) return index;
  const pages = PAGES.map((p) => ({ group: 'Pages', label: p.label, hint: p.desc, href: pageUrl(p), icon: p.icon }));
  let drivers = [];
  try {
    const { data } = await getDrivers(getSeason());
    drivers = data.map((d) => ({ group: 'Drivers', label: d.name, hint: `${d.code} · ${teamOf(d.teamId).short}`, href: `${root()}pages/drivers.html?driver=${d.code}`, icon: 'user-round' }));
  } catch { /* search still works for pages */ }
  index = [...pages, ...drivers];
  return index;
}

function render(q = '') {
  const needle = q.trim().toLowerCase();
  const rows = (index || []).filter((r) => !needle || `${r.label} ${r.hint}`.toLowerCase().includes(needle)).slice(0, 12);
  const body = $('#search-results');
  if (!rows.length) { body.innerHTML = `<div class="state">${icon('search-x')}<h3>No results for “${esc(q)}”</h3><p>Try a driver name, a three-letter code, or a page like “tyres”.</p></div>`; refreshIcons(); return; }
  let last = ''; active = 0;
  body.innerHTML = rows.map((r, i) => {
    const head = r.group !== last ? `<div class="search-group">${r.group}</div>` : ''; last = r.group;
    return `${head}<a class="search-result ${i === 0 ? 'is-active' : ''}" href="${r.href}">${icon(r.icon)}<span>${esc(r.label)}</span><small>${esc(r.hint)}</small></a>`;
  }).join('');
  refreshIcons();
}

function setActive(n) {
  const items = $$('.search-result', overlay); if (!items.length) return;
  active = (n + items.length) % items.length;
  items.forEach((el, i) => el.classList.toggle('is-active', i === active));
  items[active].scrollIntoView({ block: 'nearest' });
}

export function closeSearch() { overlay?.classList.remove('is-open'); }

export async function openSearch() {
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" aria-label="Search"><div class="dialog__head">${icon('search')}<input class="search-input" id="search-input" type="search" placeholder="Search drivers and pages" autocomplete="off" aria-label="Search drivers and pages"><button class="icon-btn" type="button" data-close aria-label="Close search">${icon('x')}</button></div><div class="dialog__body" id="search-results"></div></div>`;
    document.body.append(overlay);
    overlay.addEventListener('click', (e) => { if (e.target === overlay || e.target.closest('[data-close]')) closeSearch(); });
    $('#search-input', overlay).addEventListener('input', (e) => render(e.target.value));
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
      else if (e.key === 'Enter') { $$('.search-result', overlay)[active]?.click(); }
      else if (e.key === 'Escape') closeSearch();
    });
    refreshIcons();
  }
  await buildIndex();
  overlay.classList.add('is-open');
  const input = $('#search-input', overlay); input.value = ''; render(); input.focus();
}

export function initSearch() {
  document.addEventListener('click', (e) => { if (e.target.closest('[data-open-search]')) openSearch(); });
  document.addEventListener('keydown', (e) => {
    const typing = /input|textarea|select/i.test(e.target.tagName);
    if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) { e.preventDefault(); openSearch(); }
  });
}
