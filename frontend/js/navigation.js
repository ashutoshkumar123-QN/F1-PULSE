/**
 * F1 PULSE — Navigation: page registry, active state, sidebar collapse,
 * mobile drawer and page transitions.
 */
import { $, $$, root, store } from './utils.js';

export const PAGES = [
  { id: 'overview', label: 'Overview', short: 'Overview', href: 'index.html', icon: 'layout-dashboard', desc: 'Season snapshot and race intelligence' },
  { id: 'timing', label: 'Live Timing', short: 'Timing', href: 'pages/timing.html', icon: 'timer', desc: 'Timing tower, sectors and gaps' },
  { id: 'championship', label: 'Championship', short: 'Championship', href: 'pages/championship.html', icon: 'trophy', desc: 'Driver and constructor standings' },
  { id: 'drivers', label: 'Driver Analytics', short: 'Drivers', href: 'pages/drivers.html', icon: 'user-round', desc: 'Pace, sectors and consistency' },
  { id: 'weather', label: 'Weather Intelligence', short: 'Weather', href: 'pages/weather.html', icon: 'cloud-sun', desc: 'Conditions and their strategy impact' },
  { id: 'tyres', label: 'Tyre Analysis', short: 'Tyres', href: 'pages/tyres.html', icon: 'circle-dot', desc: 'Degradation and stint analysis' },
  { id: 'strategy', label: 'Strategy Lab', short: 'Strategy', href: 'pages/strategy.html', icon: 'route', desc: 'One-stop vs two-stop modelling' },
];

export const pageUrl = (page) => root() + page.href;

/** Mark the active link and position the sliding red indicator. */
function placeIndicator() {
  const nav = $('.sidebar__nav');
  const active = $('.nav-item[aria-current="page"]', nav);
  const bar = $('.nav-indicator', nav);
  if (!nav || !active || !bar) return;
  bar.style.setProperty('--y', `${active.offsetTop + (active.offsetHeight - 24) / 2}px`);
  bar.classList.add('is-ready');
}

function setDrawer(open) {
  document.documentElement.dataset.drawer = open ? 'open' : 'closed';
  $('.header__menu')?.setAttribute('aria-expanded', String(open));
}

export function initNavigation() {
  placeIndicator();
  // Recalculate after fonts load and after the collapse transition
  document.fonts?.ready.then(placeIndicator);
  window.addEventListener('resize', placeIndicator);
  $('.sidebar')?.addEventListener('transitionend', (e) => { if (e.propertyName === 'width') placeIndicator(); });

  // Collapse
  $('.sidebar__collapse')?.addEventListener('click', () => {
    const html = document.documentElement;
    const next = html.dataset.sidebar === 'collapsed' ? 'expanded' : 'collapsed';
    html.dataset.sidebar = next; store.set('sidebar', next);
    $('.sidebar__collapse').setAttribute('aria-expanded', String(next === 'expanded'));
    placeIndicator();
  });

  // Mobile drawer
  $('.header__menu')?.addEventListener('click', () => setDrawer(document.documentElement.dataset.drawer !== 'open'));
  $('.scrim')?.addEventListener('click', () => setDrawer(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setDrawer(false); });

  // Page transitions: fade out, then navigate
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || a.target === '_blank') return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin) return;
    if (url.pathname === location.pathname && url.hash) return; // in-page anchor
    if (url.pathname === location.pathname && !url.hash) { e.preventDefault(); return; }
    e.preventDefault();
    setDrawer(false);
    document.body.classList.add('is-leaving');
    setTimeout(() => { location.href = a.href; }, 150);
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted) document.body.classList.remove('is-leaving'); });
}
