import { PAGES, pageUrl } from '../navigation.js';
import { logo } from './sidebar.js';

export function renderFooter(mount) {
  const mainLinks = PAGES.filter((p) => p.group === 'main').map((p) => `<li><a href="${pageUrl(p)}">${p.label}</a></li>`).join('');
  const analyticsLinks = PAGES.filter((p) => p.group === 'analytics').map((p) => `<li><a href="${pageUrl(p)}">${p.label}</a></li>`).join('');
  mount.className = 'footer';
  mount.innerHTML = `
    <div class="container">
      <div class="footer__grid">
        <div>${logo(pageUrl(PAGES[0]))}<p class="footer__about">Race intelligence and analytics for Formula 1: timing, standings, weather, tyres and strategy in one place.</p></div>
        <div><h4>Championship</h4><ul>${mainLinks}</ul></div>
        <div><h4>Analytics</h4><ul>${analyticsLinks}</ul></div>
        <div><h4>Data sources</h4><ul>
          <li><a href="https://api.jolpi.ca/ergast/" target="_blank" rel="noopener">Jolpica F1 — standings and calendar</a></li>
          <li><a href="https://openf1.org" target="_blank" rel="noopener">OpenF1 — timing and telemetry</a></li>
          <li><a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo — weather</a></li>
        </ul></div>
      </div>
      <div class="footer__legal">
        <span>© 2026 F1 PULSE. Unofficial fan-made project, not affiliated with Formula 1 or the FIA. F1 is a trademark of Formula One Licensing BV.</span>
        <span>Figures marked “Sample data” are synthetic.</span>
      </div>
    </div>`;
}
