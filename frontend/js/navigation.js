/**
 * F1 PULSE — Navigation: page registry, active state, mobile drawer,
 * analytics dropdown, and smooth page transitions.
 */
import { $, $$, root } from './utils.js';

export const PAGES = [
  { id: 'overview', label: 'Overview', short: 'Overview', href: 'index.html', icon: 'layout-dashboard', desc: 'Editorial race intelligence & snapshot', group: 'main' },
  { id: 'calendar', label: 'Race Calendar', short: 'Calendar', href: 'pages/calendar.html', icon: 'calendar-days', desc: 'Full season schedule & Grand Prix rounds', group: 'main' },
  { id: 'results', label: 'Race Results', short: 'Results', href: 'pages/calendar.html?view=results', icon: 'flag', desc: 'Completed rounds and season results', group: 'main' },
  { id: 'championship', label: 'Championship', short: 'Championship', href: 'pages/championship.html', icon: 'trophy', desc: 'Driver and constructor standings', group: 'main' },
  { id: 'drivers', label: 'Driver Analytics', short: 'Drivers', href: 'pages/drivers.html', icon: 'user-round', desc: 'Pace, sectors and consistency', group: 'main' },
  { id: 'timing', label: 'Live Timing', short: 'Live Timing', href: 'pages/timing.html', icon: 'timer', desc: 'Timing tower, sectors and gaps', group: 'main' },
  { id: 'strategy', label: 'Strategy Lab', short: 'Strategy', href: 'pages/strategy.html', icon: 'route', desc: 'One-stop vs two-stop modelling', group: 'analytics' },
  { id: 'tyres', label: 'Tyre Analysis', short: 'Tyres', href: 'pages/tyres.html', icon: 'circle-dot', desc: 'Degradation and stint analysis', group: 'analytics' },
  { id: 'weather', label: 'Weather Intelligence', short: 'Weather', href: 'pages/weather.html', icon: 'cloud-sun', desc: 'Conditions and their strategy impact', group: 'analytics' },
];

export const pageUrl = (page) => root() + page.href;

function setDrawer(open) {
  document.documentElement.dataset.drawer = open ? 'open' : 'closed';
  $('.header__menu')?.setAttribute('aria-expanded', String(open));
}

export function initNavigation() {
  // Mobile drawer
  $('.header__menu')?.addEventListener('click', () => setDrawer(document.documentElement.dataset.drawer !== 'open'));
  $('.scrim')?.addEventListener('click', () => setDrawer(false));
  $('#drawer-close')?.addEventListener('click', () => setDrawer(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      setDrawer(false);
      $$('.nav-dropdown.is-open').forEach((d) => d.classList.remove('is-open'));
    }
  });

  // Analytics dropdown toggle for keyboard/touch
  const ddBtn = $('#analytics-dropdown-btn');
  const ddWrap = $('#analytics-dropdown');
  if (ddBtn && ddWrap) {
    ddBtn.addEventListener('click', (e) => {
      const open = ddWrap.classList.toggle('is-open');
      ddBtn.setAttribute('aria-expanded', String(open));
      e.stopPropagation();
    });
    document.addEventListener('click', (e) => {
      if (!ddWrap.contains(e.target)) {
        ddWrap.classList.remove('is-open');
        ddBtn.setAttribute('aria-expanded', 'false');
      }
    });
  }

  // Page transitions: fade out, then navigate
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || a.target === '_blank') return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin) return;
    if (url.pathname === location.pathname && url.hash) return; // in-page anchor
    if (url.pathname === location.pathname && url.search === location.search && !url.hash) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    setDrawer(false);
    document.body.classList.add('is-leaving');
    setTimeout(() => { location.href = a.href; }, 140);
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted) document.body.classList.remove('is-leaving'); });
}
