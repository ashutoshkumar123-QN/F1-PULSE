import { PAGES, pageUrl } from '../navigation.js';
import { icon } from '../utils.js';

export const logoMark = () => `<svg class="logo__mark" viewBox="0 0 28 28" aria-hidden="true"><rect width="28" height="28" rx="6" fill="#e10600"/><path d="M5 15h5l3-7 4 12 3-5h4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
export const logo = (href) => `<a class="logo" href="${href}" aria-label="F1 PULSE home">${logoMark()}<span class="logo__word">F1 <b>PULSE</b></span></a>`;

function resolveActiveId(activeId) {
  if (activeId === 'calendar' && typeof location !== 'undefined') {
    const view = new URLSearchParams(location.search).get('view');
    if (view === 'results') return 'results';
  }
  return activeId;
}

export function renderSidebar(mount, activeId) {
  const effectiveId = resolveActiveId(activeId);
  const mainPages = PAGES.filter((p) => p.group === 'main');
  const analyticsPages = PAGES.filter((p) => p.group === 'analytics');

  const renderItem = (p) => `
    <a class="nav-item" href="${pageUrl(p)}" ${p.id === effectiveId ? 'aria-current="page"' : ''}>
      ${icon(p.icon)}<span class="nav-item__text">${p.label}</span>
    </a>`;

  mount.innerHTML = `
    <div class="scrim" data-scrim></div>
    <aside class="sidebar" id="sidebar" aria-label="Mobile navigation">
      <div class="sidebar__brand">
        ${logo(pageUrl(PAGES[0]))}
        <button class="icon-btn" id="drawer-close" type="button" aria-label="Close navigation">${icon('x')}</button>
      </div>
      <nav class="sidebar__nav" aria-label="Main">
        <p class="sidebar__label">Championship</p>
        ${mainPages.map(renderItem).join('')}
        <p class="sidebar__label">Analytics</p>
        ${analyticsPages.map(renderItem).join('')}
      </nav>
      <div class="sidebar__foot">
        <button class="nav-item" type="button" data-open-search>${icon('search')}<span class="nav-item__text">Search</span></button>
        <button class="nav-item" type="button" data-open-settings>${icon('settings')}<span class="nav-item__text">Settings</span></button>
      </div>
    </aside>`;
}
