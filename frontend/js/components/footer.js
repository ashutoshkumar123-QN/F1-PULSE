import { PAGES, pageUrl } from '../navigation.js';
import { logo } from './sidebar.js';

export function renderFooter(mount) {
  const links = PAGES.map((p) => `<li><a href="${pageUrl(p)}">${p.label}</a></li>`).join('');
  mount.className = 'footer';
  mount.innerHTML = `
    <div class="container">
      <div class="footer__grid">
        <div>${logo(pageUrl(PAGES[0]))}<p class="footer__about">Race intelligence and analytics for Formula 1: timing, standings, weather, tyres and strategy in one place.</p></div>
        <div><h4>Explore</h4><ul>${links.split('</li>').slice(0, 4).join('</li>')}</li></ul></div>
        <div><h4>Analyse</h4><ul>${links.split('</li>').slice(4, 7).join('</li>')}</li></ul></div>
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
