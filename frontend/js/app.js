/**
 * F1 PULSE — App bootstrap.
 * Every HTML page loads only this module. It mounts the shared shell
 * (sidebar, header, footer, search, settings), then loads the page module
 * named in <body data-page="…"> and calls its default `init()`.
 */
import { initNavigation } from './navigation.js';
import { renderSidebar } from './components/sidebar.js';
import { renderHeader } from './components/header.js';
import { renderFooter } from './components/footer.js';
import { initSearch } from './components/search.js';
import { initSettings } from './components/settings.js';
import { setupCharts } from './components/charts.js';
import { $, refreshIcons, revealOnScroll, countUp } from './utils.js';

async function boot() {
  const page = document.body.dataset.page;

  renderSidebar($('#sidebar-mount'), page);
  renderHeader($('#header-mount'), page);
  renderFooter($('#footer-mount'));
  refreshIcons();
  initNavigation();
  initSearch();
  initSettings();
  setupCharts();

  try {
    const mod = await import(`./pages/${page}.js?v=2`);
    await mod.default?.();
  } catch (err) {
    console.error(`[F1 PULSE] page "${page}" failed to load`, err);
    $('#main')?.insertAdjacentHTML('afterbegin', `<div class="container"><div class="state state--error" role="alert"><h3>This page failed to load</h3><p>${String(err.message)}. If you opened the file directly, serve the folder over HTTP (see README).</p></div></div>`);
  }
  refreshIcons();
  revealOnScroll();
  countUp();
}

boot();
