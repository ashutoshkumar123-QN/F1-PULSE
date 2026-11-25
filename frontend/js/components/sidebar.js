import { PAGES, pageUrl } from '../navigation.js';
import { icon } from '../utils.js';

export const logoMark = () => `<svg class="logo__mark" viewBox="0 0 28 28" aria-hidden="true"><rect width="28" height="28" rx="7" fill="#e10600"/><path d="M5 15h5l3-7 4 12 3-5h4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
export const logo = (href) => `<a class="logo" href="${href}" aria-label="F1 PULSE home">${logoMark()}<span class="logo__word">F1 <b>PULSE</b></span></a>`;

export function renderSidebar(mount, activeId) {
  const items = PAGES.map((p) => `
    <a class="nav-item" href="${pageUrl(p)}" data-tip="${p.label}" ${p.id === activeId ? 'aria-current="page"' : ''}>
      ${icon(p.icon)}<span class="nav-item__text">${p.label}</span>
    </a>`).join('');

  mount.innerHTML = `
    <div class="scrim" data-scrim></div>
    <aside class="sidebar" id="sidebar" aria-label="Primary">
      <div class="sidebar__brand">${logo(pageUrl(PAGES[0]))}</div>
      <nav class="sidebar__nav" aria-label="Main">
        <span class="nav-indicator" aria-hidden="true"></span>
        <p class="sidebar__label">Race intelligence</p>
        ${items}
      </nav>
      <div class="sidebar__foot">
        <button class="nav-item" type="button" data-open-settings data-tip="Settings">${icon('settings')}<span class="nav-item__text">Settings</span></button>
        <button class="nav-item sidebar__collapse" type="button" data-tip="Expand sidebar" aria-expanded="true" aria-controls="sidebar">${icon('chevrons-left')}<span class="nav-item__text">Collapse</span></button>
      </div>
    </aside>`;
}
