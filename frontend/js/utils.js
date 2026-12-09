/** F1 PULSE — small shared helpers (no app state, no data). */

export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Lucide icon placeholder; call refreshIcons() after inserting into the DOM. */
export const icon = (name, cls = '') => `<i data-lucide="${name}" class="i ${cls}" aria-hidden="true"></i>`;
export const refreshIcons = () => { if (window.lucide) window.lucide.createIcons(); };

export const prefersReducedMotion = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduced';

/** Path prefix to the project root ('' on index.html, '../' on /pages). */
export const root = () => document.body.dataset.root || '';

export const store = {
  get(key, fallback) { try { return localStorage.getItem(`f1pulse.${key}`) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`f1pulse.${key}`, value); } catch { /* ignore */ } },
};

/** Animate numbers up to their data-count value once they scroll into view. */
export function countUp(scope = document) {
  const els = $$('[data-count]', scope);
  const run = (el) => {
    const target = +el.dataset.count;
    const decimals = +(el.dataset.decimals || 0);
    if (prefersReducedMotion()) { el.textContent = target.toFixed(decimals); return; }
    const dur = 1100; const t0 = performance.now();
    const tick = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      el.textContent = (target * (1 - Math.pow(1 - p, 3))).toFixed(decimals);
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  const io = new IntersectionObserver((entries) => entries.forEach((e) => { if (e.isIntersecting) { run(e.target); io.unobserve(e.target); } }), { threshold: 0.4 });
  els.forEach((el) => io.observe(el));
}

/** Fade sections in once as they enter the viewport. */
export function revealOnScroll(scope = document) {
  const els = $$('.reveal', scope);
  if (!('IntersectionObserver' in window) || prefersReducedMotion()) { els.forEach((e) => e.classList.add('is-in')); return; }
  const io = new IntersectionObserver((entries) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
  els.forEach((el) => io.observe(el));
}

export function toast(message, ms = 3200) {
  let region = $('.toast-region');
  if (!region) { region = document.createElement('div'); region.className = 'toast-region'; region.setAttribute('role', 'status'); document.body.append(region); }
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = message; region.append(t);
  setTimeout(() => t.remove(), ms);
}

/** Label showing where a block of data came from. */
export function sourcePill(meta = {}) {
  const map = {
    sample: ['pill pill--sample', 'Sample data'],
    jolpica: ['pill', 'Jolpica F1'],
    'open-meteo': ['pill', 'Open-Meteo'],
    openf1: ['pill', 'OpenF1'],
    backend: ['pill', 'F1 Pulse API'],
    estimate: ['pill pill--est', 'Estimate'],
  };
  const [cls, label] = map[meta.source] || map.sample;
  return `<span class="${cls}" ${meta.note ? `title="${esc(meta.note)}"` : ''}>${label}</span>`;
}

export function renderSkeleton(el, { rows = 5, height = 44 } = {}) {
  el.setAttribute('aria-busy', 'true');
  el.innerHTML = Array.from({ length: rows }, () => `<div class="skeleton" style="height:${height}px;margin:12px 20px"></div>`).join('');
}

export function renderError(el, err, retry) {
  el.removeAttribute('aria-busy');
  el.innerHTML = `<div class="state state--error" role="alert">${icon('triangle-alert')}<h3>Couldn't load this data</h3><p>${esc(err?.message || 'Unknown error')}. Check your connection, or switch to sample data in Settings.</p>${retry ? '<button class="btn btn--ghost btn--sm" data-retry>Try again</button>' : ''}</div>`;
  refreshIcons();
  if (retry) $('[data-retry]', el)?.addEventListener('click', retry);
}

export function renderEmpty(el, title, text) {
  el.removeAttribute('aria-busy');
  el.innerHTML = `<div class="state">${icon('inbox')}<h3>${esc(title)}</h3><p>${esc(text)}</p></div>`;
  refreshIcons();
}

export const fmtDate = (iso, opts, tz) => new Intl.DateTimeFormat('en-GB', { ...opts, ...(tz ? { timeZone: tz } : {}) }).format(new Date(iso));
export const fmtDelta = (s) => (s === 0 ? '—' : `+${s.toFixed(1)}s`);

const COUNTRY_CODES = {
  australia: 'AU', china: 'CN', japan: 'JP', bahrain: 'BH', 'saudi arabia': 'SA',
  'united states': 'US', usa: 'US', canada: 'CA', monaco: 'MC', spain: 'ES',
  austria: 'AT', 'united kingdom': 'GB', uk: 'GB', 'great britain': 'GB',
  belgium: 'BE', hungary: 'HU', netherlands: 'NL', italy: 'IT',
  azerbaijan: 'AZ', singapore: 'SG', mexico: 'MX', brazil: 'BR',
  qatar: 'QA', 'united arab emirates': 'AE', uae: 'AE', 'abu dhabi': 'AE',
  france: 'FR', germany: 'DE', portugal: 'PT', turkey: 'TR', russia: 'RU',
  british: 'GB', dutch: 'NL', australian: 'AU', monegasque: 'MC', italian: 'IT',
  french: 'FR', thai: 'TH', spanish: 'ES', german: 'DE', 'new zealander': 'NZ',
  brazilian: 'BR', canadian: 'CA', argentine: 'AR', finnish: 'FI', mexican: 'MX',
  japanese: 'JP', chinese: 'CN', danish: 'DK', american: 'US', swiss: 'CH',
};

export function countryFlag(countryOrNat) {
  const key = String(countryOrNat || '').trim().toLowerCase();
  const code = COUNTRY_CODES[key];
  if (!code) return '';
  return String.fromCodePoint(...[...code].map((c) => 0x1F1E6 + c.charCodeAt(0) - 65));
}
