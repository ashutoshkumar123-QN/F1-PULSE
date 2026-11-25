import { teamOf } from '../api.js';
import { esc, icon } from '../utils.js';

function delta(n) {
  if (!n) return '<span class="board__delta is-flat" title="No change">–</span>';
  const up = n > 0;
  return `<span class="board__delta ${up ? 'pos' : 'neg'}" title="${up ? 'Up' : 'Down'} ${Math.abs(n)} since last race">${icon(up ? 'arrow-up' : 'arrow-down', 'i-sm')}${Math.abs(n)}</span>`;
}

/** Drivers' championship table. drivers: Driver[] (see mockData.js) */
export function renderDriverBoard(el, drivers, { limit = 10 } = {}) {
  const rows = drivers.slice(0, limit);
  const top = Math.max(...drivers.map((d) => d.points), 1);
  el.removeAttribute('aria-busy');
  el.innerHTML = `
    <div class="board__cols" aria-hidden="true"><span>#</span><span></span><span>Driver</span><span>Wins</span><span>Pts / Gap</span><span>±</span></div>
    <ol class="board">${rows.map((d) => {
      const t = teamOf(d.teamId);
      const isLeader = d.position === 1;
      const isPodium = d.position <= 3;
      const gap = isLeader ? 'LEADER' : `−${top - d.points}`;
      return `<li class="board__row ${isLeader ? 'board__row--leader' : ''}" style="--team:${t.color}">
        <span class="board__pos ${isPodium ? 'board__pos--podium' : ''}">${d.position}</span><span class="team-bar"></span>
        <span class="board__who"><span class="board__name">${d.number ? `<span class="board__num">#${d.number}</span>` : ''}<b>${esc(d.firstName)}</b>${esc(d.lastName)}</span><span class="board__team"><i class="team-dot" style="width:7px;height:7px;--team:${t.color}"></i>${esc(t.short)}</span></span>
        <span class="board__wins" title="Wins">${d.wins} W</span>
        <span class="board__pts-wrap"><span class="board__pts">${d.points}</span><span class="board__gap">${gap}</span></span>
        ${delta(d.positionChange)}
        <span class="board__bar meter" role="presentation"><span class="meter__fill" data-w="${(d.points / top * 100).toFixed(1)}"></span></span>
      </li>`;
    }).join('')}</ol>`;
  animateMeters(el);
}

/** Constructors' championship table. teams: Constructor[] */
export function renderConstructorBoard(el, teams, { limit = 10 } = {}) {
  const rows = teams.slice(0, limit);
  const top = Math.max(...teams.map((t) => t.points), 1);
  el.removeAttribute('aria-busy');
  el.innerHTML = `
    <div class="board__cols" aria-hidden="true"><span>#</span><span></span><span>Constructor</span><span>Wins</span><span>Pts / Gap</span></div>
    <ol class="board">${rows.map((t) => {
      const isLeader = t.position === 1;
      const isPodium = t.position <= 3;
      const gap = isLeader ? 'LEADER' : `−${top - t.points}`;
      return `<li class="board__row ${isLeader ? 'board__row--leader' : ''}" style="--team:${t.color}">
        <span class="board__pos ${isPodium ? 'board__pos--podium' : ''}">${t.position}</span><span class="team-bar"></span>
        <span class="board__who"><span class="board__name">${esc(t.name)}</span><span class="board__team"><i class="team-dot" style="width:7px;height:7px;--team:${t.color}"></i>${esc(t.short)}</span></span>
        <span class="board__wins" title="Wins">${t.wins} W</span>
        <span class="board__pts-wrap"><span class="board__pts">${t.points}</span><span class="board__gap">${gap}</span></span>
        <span class="board__bar meter" role="presentation"><span class="meter__fill" data-w="${(t.points / top * 100).toFixed(1)}"></span></span>
      </li>`;
    }).join('')}</ol>`;
  el.firstElementChild.classList.add('board--teams');
  el.classList.add('board--teams');
  animateMeters(el);
}

function animateMeters(el) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    el.querySelectorAll('.meter__fill').forEach((m) => m.style.setProperty('--w', `${m.dataset.w}%`));
  }));
}
