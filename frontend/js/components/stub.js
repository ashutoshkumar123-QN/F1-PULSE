import { icon, refreshIcons, esc } from '../utils.js';

/** Placeholder shown on pages scheduled for a later build phase. Nothing is faked: the page says plainly that it is not built yet. */
export function renderStub({ title, text, phase, ic }) {
  const main = document.querySelector('#page-content');
  main.innerHTML = `
    <div class="page-head"><h1>${esc(title)}</h1><p>${esc(text)}</p></div>
    <div class="stub"><div class="card"><div class="state">${icon(ic)}<h3>Arrives in Phase ${phase}</h3><p>This workspace is part of the next build phase. The navigation, data layer and design system it will use are already in place.</p><a class="btn btn--ghost btn--sm" href="../index.html">Back to Overview</a></div></div></div>`;
  refreshIcons();
}
