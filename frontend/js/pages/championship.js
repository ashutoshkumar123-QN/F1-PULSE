/**
 * F1 PULSE — Phase 2: Championship Intelligence Page Module
 *
 * Implements:
 * - Season selection and synchronization with shared store/API
 * - Real-time KPI calculations (Leader, Total Points, Drivers, Constructors)
 * - Top 3 Drivers Championship Battle (Podium)
 * - Drivers & Constructors Standings tables with instant search & multi-column sorting
 * - Points distribution horizontal bar charts (Chart.js) with team identity colors
 * - Statistical analytics calculations (battle margins, ties, win shares)
 * - Error boundaries, loading skeletons, retry capability & sample/live source tags
 */

import * as api from '../api.js';
import { teamOf } from '../api.js';
import { getSeason } from '../components/header.js';
import { makeChart, chartAxis, baseOptions } from '../components/charts.js';
import { $, $$, esc, icon, refreshIcons, countUp, sourcePill, renderError, store, countryFlag } from '../utils.js';

// State management for championship page
let currentSeason = getSeason();
let activeCategory = 'drivers'; // 'drivers' | 'constructors'
let activeChartType = 'drivers'; // 'drivers' | 'constructors'
let searchQuery = '';
let sortState = {
  column: 'position', // 'position' | 'name' | 'team' | 'wins' | 'points'
  ascending: true,
};

let driverData = [];
let constructorData = [];
let seasonSummaryData = null;
let currentMeta = null;
let chartInstance = null;

// ===========================================================================
// Helpers
// ===========================================================================
function deltaPill(n) {
  if (n === null || n === undefined) return '<span class="muted" title="Not available in this dataset">–</span>';
  if (n === 0) return '<span class="board__delta is-flat" title="No position change">–</span>';
  const up = n > 0;
  return `<span class="board__delta ${up ? 'pos' : 'neg'}" title="${up ? 'Up' : 'Down'} ${Math.abs(n)} position(s)">${icon(up ? 'arrow-up' : 'arrow-down', 'i-sm')}${Math.abs(n)}</span>`;
}

function formatRelativeTime(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return `Updated ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  } catch {
    return '';
  }
}

// ===========================================================================
// A. Season Selection & Header Meta
// ===========================================================================
async function setupSeasonSelector() {
  const sel = $('#champ-season-select');
  if (!sel) return;

  try {
    const { data: seasons } = await api.getSeasons();
    const live = api.getMode() === 'live';
    
    sel.innerHTML = seasons.map((s) => {
      const locked = !live && s !== 2027 && s !== 2026;
      return `<option value="${s}" ${s === currentSeason ? 'selected' : ''} ${locked ? 'disabled' : ''}>${s} Season${locked ? ' (live mode only)' : ''}</option>`;
    }).join('');

    sel.addEventListener('change', () => {
      currentSeason = +sel.value;
      store.set('season', currentSeason);
      // Synchronize with header select if present
      const headerSel = $('#season-select');
      if (headerSel) headerSel.value = currentSeason;
      loadAllData();
    });
  } catch (err) {
    console.error('Failed to load seasons in championship page', err);
  }
}

function updateHeaderMeta(meta) {
  const pillEl = $('#champ-source-pill');
  if (pillEl) pillEl.innerHTML = sourcePill(meta);

  const timeEl = $('#champ-updated-time');
  if (timeEl) timeEl.textContent = formatRelativeTime(meta?.fetchedAt);
}

// ===========================================================================
// B. Championship Overview (KPI Ribbon)
// ===========================================================================
function renderOverviewKPIs(drivers, constructors, summary) {
  const el = $('#champ-kpi-ribbon');
  if (!el) return;

  el.removeAttribute('aria-busy');

  const leader = drivers[0];
  const leaderTeam = leader ? teamOf(leader.teamId) : null;
  const totalPts = drivers.reduce((sum, d) => sum + (d.points || 0), 0);
  const totalRaces = summary?.totalRaces || 24;
  const completedRaces = summary?.completedRaces || 0;

  el.innerHTML = `
    <div class="kpi-cell kpi-cell--primary" style="${leaderTeam ? `--team:${leaderTeam.color}` : ''}">
      <div class="kpi-cell__label">${icon('trophy', 'i-sm')}Championship Leader</div>
      <div class="kpi-cell__value" style="font-size:clamp(1.6rem, 2.4vw, 2.1rem)">
        ${leader ? `<span>${esc(leader.name)}</span>` : '–'}
      </div>
      <div class="kpi-cell__foot">
        <p class="kpi-cell__note" style="display:flex;align-items:center;gap:6px">
          ${leaderTeam ? `<i class="team-dot" style="--team:${leaderTeam.color}"></i>${esc(leaderTeam.name)} · <strong>${leader.points} pts</strong>` : ''}
        </p>
      </div>
    </div>

    <div class="kpi-cell">
      <div class="kpi-cell__label">${icon('gauge', 'i-sm')}Total Championship Points</div>
      <div class="kpi-cell__value"><span data-count="${totalPts}">0</span></div>
      <p class="kpi-cell__note">Distributed across ${completedRaces} of ${totalRaces} rounds</p>
    </div>

    <div class="kpi-cell">
      <div class="kpi-cell__label">${icon('users', 'i-sm')}Classified Drivers</div>
      <div class="kpi-cell__value"><span data-count="${drivers.length}">0</span></div>
      <p class="kpi-cell__note">${drivers.filter(d => d.points > 0).length} point-scoring drivers</p>
    </div>

    <div class="kpi-cell">
      <div class="kpi-cell__label">${icon('shield', 'i-sm')}Constructors</div>
      <div class="kpi-cell__value"><span data-count="${constructors.length}">0</span></div>
      <p class="kpi-cell__note">${constructors.filter(c => c.wins > 0).length} race-winning team(s)</p>
    </div>
  `;

  refreshIcons();
  countUp(el);
}

// ===========================================================================
// F. Championship Battle (Top 3 Contenders)
// ===========================================================================
function renderPodiumBattle(drivers) {
  const el = $('#podium-battle');
  if (!el) return;

  el.removeAttribute('aria-busy');
  const top3 = drivers.slice(0, 3);
  if (!top3.length) {
    el.innerHTML = '<div class="state" style="grid-column:1/-1"><h3>No driver data</h3><p>Driver standings are currently empty for this season.</p></div>';
    return;
  }

  const p1 = top3[0];
  const p2 = top3[1];
  const p3 = top3[2];

  // Visual broadcast arrangement: P2 (left), P1 (center elevated), P3 (right)
  const order = [p2, p1, p3].filter(Boolean);

  el.innerHTML = order.map((d) => {
    const isP1 = d.position === 1;
    const team = teamOf(d.teamId);
    const gapFromLeader = isP1 ? 'CHAMPIONSHIP LEADER' : `−${p1.points - d.points} pts deficit`;

    return `
      <article class="podium-card ${isP1 ? 'podium-card--p1' : ''}" style="--team:${team.color}">
        <div>
          <div class="podium-card__rank">
            <span class="podium-badge">${isP1 ? 'P1 · Leader' : `P${d.position}`}</span>
            ${d.number ? `<span class="mono muted" style="font-size:var(--fs-xs)">#${d.number}</span>` : ''}
          </div>
          <div class="podium-card__driver">
            <span class="podium-card__name">${esc(d.name)}</span>
            <span class="podium-card__team">
              <i class="team-dot" style="--team:${team.color}"></i>
              ${esc(team.name)}
            </span>
          </div>
        </div>

        <div class="podium-card__metrics">
          <div class="podium-metric">
            <small>Points</small>
            <strong>${d.points}</strong>
            <span class="gap">${gapFromLeader}</span>
          </div>
          <div class="podium-metric">
            <small>Race Wins</small>
            <strong>${d.wins}</strong>
            <span class="gap">${d.podiums != null ? `${d.podiums} podiums` : 'Official wins'}</span>
          </div>
        </div>
      </article>
    `;
  }).join('');

  refreshIcons();
}

// ===========================================================================
// C & D. Standings Tables (Drivers & Constructors with Search & Sorting)
// ===========================================================================
function filterAndSortData(items, isDriver) {
  const query = searchQuery.trim().toLowerCase();
  let filtered = items.filter((item) => {
    if (!query) return true;
    if (isDriver) {
      const team = teamOf(item.teamId);
      return (
        item.name.toLowerCase().includes(query) ||
        item.code?.toLowerCase().includes(query) ||
        team.name.toLowerCase().includes(query) ||
        team.short.toLowerCase().includes(query)
      );
    } else {
      return (
        item.name.toLowerCase().includes(query) ||
        item.short?.toLowerCase().includes(query)
      );
    }
  });

  const { column, ascending } = sortState;

  filtered.sort((a, b) => {
    let valA, valB;
    if (column === 'position') {
      valA = a.position;
      valB = b.position;
    } else if (column === 'name') {
      valA = a.name.toLowerCase();
      valB = b.name.toLowerCase();
    } else if (column === 'team') {
      valA = teamOf(a.teamId).name.toLowerCase();
      valB = teamOf(b.teamId).name.toLowerCase();
    } else if (column === 'wins') {
      valA = a.wins;
      valB = b.wins;
    } else if (column === 'podiums') {
      valA = a.podiums ?? -1;
      valB = b.podiums ?? -1;
    } else if (column === 'points') {
      valA = a.points;
      valB = b.points;
    } else {
      valA = a.position;
      valB = b.position;
    }

    if (valA < valB) return ascending ? -1 : 1;
    if (valA > valB) return ascending ? 1 : -1;
    return a.position - b.position;
  });

  return filtered;
}

function renderStandingsTable() {
  const container = $('#standings-table-container');
  if (!container) return;

  const isDriver = activeCategory === 'drivers';
  const rawData = isDriver ? driverData : constructorData;
  const items = filterAndSortData(rawData, isDriver);
  const maxPts = Math.max(...rawData.map(d => d.points), 1);
  const p1Pts = rawData.length ? rawData[0].points : 0;

  const sortIcon = (col) => {
    if (sortState.column !== col) return '';
    return icon(sortState.ascending ? 'chevron-up' : 'chevron-down', 'i-sm');
  };

  const sortClass = (col) => `sortable ${sortState.column === col ? 'sort-active' : ''}`;

  if (!items.length) {
    container.innerHTML = `
      <div class="state" style="padding:var(--sp-7)">
        ${icon('search-x')}
        <h3>No results found</h3>
        <p>No matching ${isDriver ? 'drivers' : 'constructors'} for “${esc(searchQuery)}”.</p>
      </div>
    `;
    refreshIcons();
    return;
  }

  if (isDriver) {
    container.innerHTML = `
      <table class="champ-table" aria-label="Drivers Championship Classification">
        <thead>
          <tr>
            <th class="${sortClass('position')}" data-sort="position" style="width:60px">Pos ${sortIcon('position')}</th>
            <th class="${sortClass('name')}" data-sort="name">Driver ${sortIcon('name')}</th>
            <th>Nationality</th>
            <th class="${sortClass('team')}" data-sort="team">Team ${sortIcon('team')}</th>
            <th class="${sortClass('wins')} num" data-sort="wins">Wins ${sortIcon('wins')}</th>
            <th class="${sortClass('podiums')} num" data-sort="podiums">Podiums ${sortIcon('podiums')}</th>
            <th class="${sortClass('points')} num" data-sort="points">Points ${sortIcon('points')}</th>
            <th class="num" style="width:90px">Gap</th>
            <th style="width:70px">Trend</th>
            <th class="pts-meter-cell" aria-hidden="true">Points Share</th>
          </tr>
        </thead>
        <tbody>
          ${items.map((d) => {
            const team = teamOf(d.teamId);
            const isP1 = d.position === 1;
            const gap = isP1 ? 'Leader' : `−${p1Pts - d.points}`;
            const initials = d.code || `${d.firstName?.[0] || ''}${d.lastName?.[0] || ''}`;
            const flag = countryFlag(d.nationality);

            return `
              <tr class="${isP1 ? 'champ-row--p1' : ''}" style="--team:${team.color}">
                <td class="mono ${isP1 ? 'pos' : ''}" style="font-weight:700">
                  ${d.position}
                </td>
                <td>
                  <div class="driver-cell">
                    <span class="driver-avatar" style="border-color:${team.color}">${esc(initials)}</span>
                    <div class="driver-name-group">
                      <strong>${esc(d.name)}</strong>
                      ${d.number ? `<small class="mono">#${d.number}</small>` : ''}
                    </div>
                  </div>
                </td>
                <td>
                  <span class="nat-cell">${flag ? `<span aria-hidden="true">${flag}</span>` : ''}<span>${esc(d.nationality || '–')}</span></span>
                </td>
                <td>
                  <span style="display:inline-flex;align-items:center;gap:6px">
                    <i class="team-dot" style="--team:${team.color}"></i>
                    ${esc(team.name)}
                  </span>
                </td>
                <td class="num mono font-bold">${d.wins}</td>
                <td class="num mono ${d.podiums == null ? 'muted' : ''}">${d.podiums != null ? d.podiums : '–'}</td>
                <td class="num mono" style="font-size:var(--fs-base);font-weight:700;color:var(--text-primary)">
                  ${d.points}
                </td>
                <td class="num mono muted" style="font-size:var(--fs-xs)">${gap}</td>
                <td>${deltaPill(d.positionChange)}</td>
                <td class="pts-meter-cell">
                  <div class="meter" role="presentation">
                    <span class="meter__fill" style="--w:${(d.points / maxPts * 100).toFixed(1)}%;--team:${team.color}"></span>
                  </div>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
  } else {
    container.innerHTML = `
      <table class="champ-table" aria-label="Constructors Championship Classification">
        <thead>
          <tr>
            <th class="${sortClass('position')}" data-sort="position" style="width:60px">Pos ${sortIcon('position')}</th>
            <th class="${sortClass('name')}" data-sort="name">Constructor ${sortIcon('name')}</th>
            <th class="${sortClass('wins')} num" data-sort="wins">Wins ${sortIcon('wins')}</th>
            <th class="${sortClass('points')} num" data-sort="points">Points ${sortIcon('points')}</th>
            <th class="num" style="width:90px">Gap</th>
            <th style="width:70px">Trend</th>
            <th class="pts-meter-cell" aria-hidden="true">Points Share</th>
          </tr>
        </thead>
        <tbody>
          ${items.map((c) => {
            const isP1 = c.position === 1;
            const gap = isP1 ? 'Leader' : `−${p1Pts - c.points}`;

            return `
              <tr class="${isP1 ? 'champ-row--p1' : ''}" style="--team:${c.color}">
                <td class="mono ${isP1 ? 'pos' : ''}" style="font-weight:700">
                  ${c.position}
                </td>
                <td>
                  <span style="display:inline-flex;align-items:center;gap:8px">
                    <span class="team-bar" style="--team:${c.color}"></span>
                    <strong style="font-size:var(--fs-base)">${esc(c.name)}</strong>
                  </span>
                </td>
                <td class="num mono font-bold">${c.wins}</td>
                <td class="num mono" style="font-size:var(--fs-base);font-weight:700;color:var(--text-primary)">
                  ${c.points}
                </td>
                <td class="num mono muted" style="font-size:var(--fs-xs)">${gap}</td>
                <td>${deltaPill(c.positionChange)}</td>
                <td class="pts-meter-cell">
                  <div class="meter" role="presentation">
                    <span class="meter__fill" style="--w:${(c.points / maxPts * 100).toFixed(1)}%;--team:${c.color}"></span>
                  </div>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
  }

  refreshIcons();

  // Attach sorting header events
  $$('th.sortable', container).forEach((th) => {
    th.addEventListener('click', () => {
      const col = th.dataset.sort;
      if (sortState.column === col) {
        sortState.ascending = !sortState.ascending;
      } else {
        sortState.column = col;
        sortState.ascending = col === 'name' || col === 'team';
      }
      renderStandingsTable();
    });
  });
}

function setupToolbarEvents() {
  const driversTab = $('#tab-drivers');
  const constrTab = $('#tab-constructors');
  const searchInput = $('#standings-search-input');

  driversTab?.addEventListener('click', () => {
    activeCategory = 'drivers';
    driversTab.setAttribute('aria-selected', 'true');
    constrTab.setAttribute('aria-selected', 'false');
    sortState = { column: 'position', ascending: true };
    renderStandingsTable();
  });

  constrTab?.addEventListener('click', () => {
    activeCategory = 'constructors';
    constrTab.setAttribute('aria-selected', 'true');
    driversTab.setAttribute('aria-selected', 'false');
    sortState = { column: 'position', ascending: true };
    renderStandingsTable();
  });

  searchInput?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderStandingsTable();
  });
}

// ===========================================================================
// E. Points Distribution Horizontal Bar Charts
// ===========================================================================
function renderPointsChart() {
  const canvas = $('#points-dist-chart');
  if (!canvas) return;

  const isDriver = activeChartType === 'drivers';
  const dataList = (isDriver ? driverData : constructorData).slice(0, 15); // Top 15 for readable density
  const legendEl = $('#points-chart-legend');
  const captionEl = $('#chart-caption');

  if (!dataList.length) {
    if (chartInstance) chartInstance.destroy();
    return;
  }

  const labels = dataList.map(d => isDriver ? `${d.code || d.lastName}` : (d.short || d.name));
  const points = dataList.map(d => d.points);
  const colors = dataList.map(d => isDriver ? teamOf(d.teamId).color : d.color);

  if (legendEl) {
    const topTeams = [...new Set(dataList.map(d => isDriver ? teamOf(d.teamId).short : (d.short || d.name)))].slice(0, 6);
    legendEl.innerHTML = topTeams.map(t => {
      const match = dataList.find(d => (isDriver ? teamOf(d.teamId).short : (d.short || d.name)) === t);
      const col = isDriver ? teamOf(match.teamId).color : match.color;
      return `<span class="chart-legend__item"><i class="chart-legend__swatch" style="--c:${col}"></i>${esc(t)}</span>`;
    }).join('');
  }

  if (captionEl) {
    captionEl.textContent = isDriver 
      ? 'Top 15 Drivers points distribution colored by team identity. Hover bars for exact points tally.'
      : 'Constructors points distribution. Reflects combined constructor championship standing.';
  }

  const chartConfig = {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: 'Points',
        data: points,
        backgroundColor: colors,
        borderColor: '#1d2027',
        borderWidth: 1.5,
        borderRadius: 4,
        maxBarThickness: 28,
        _items: dataList,
      }],
    },
    options: baseOptions({
      indexAxis: 'y',
      scales: {
        x: {
          ...chartAxis(),
          title: { display: true, text: 'Championship Points', color: '#6b7280' },
          grid: { color: 'rgba(255,255,255,0.06)' },
        },
        y: {
          ...chartAxis({ grid: { display: false } }),
          ticks: { color: '#f5f5f5', font: { family: '"JetBrains Mono", monospace', weight: '600' } },
        },
      },
      plugins: {
        tooltip: {
          callbacks: {
            title: (items) => {
              const item = dataList[items[0].dataIndex];
              return isDriver ? `${item.name} (#${item.number || '–'})` : item.name;
            },
            label: (context) => {
              const item = dataList[context.dataIndex];
              const teamName = isDriver ? teamOf(item.teamId).name : item.name;
              return [
                ` Points: ${context.parsed.x}`,
                ` Team: ${teamName}`,
                ` Wins: ${item.wins}`,
              ];
            },
          },
        },
      },
    }),
  };

  chartInstance = makeChart(canvas, chartConfig);
}

function setupChartTabEvents() {
  const driverChartTab = $('#chart-tab-drivers');
  const constrChartTab = $('#chart-tab-constructors');

  driverChartTab?.addEventListener('click', () => {
    activeChartType = 'drivers';
    driverChartTab.setAttribute('aria-selected', 'true');
    constrChartTab.setAttribute('aria-selected', 'false');
    renderPointsChart();
  });

  constrChartTab?.addEventListener('click', () => {
    activeChartType = 'constructors';
    constrChartTab.setAttribute('aria-selected', 'true');
    driverChartTab.setAttribute('aria-selected', 'false');
    renderPointsChart();
  });
}

// ===========================================================================
// G. Season Statistics Insights Calculations
// ===========================================================================
function renderSeasonStats(drivers, constructors) {
  const grid = $('#champ-stats-grid');
  if (!grid) return;

  if (!drivers.length) {
    grid.innerHTML = '<div class="state" style="grid-column:1/-1"><h3>No statistics available</h3></div>';
    return;
  }

  // 1. Closest Battle (smallest non-zero gap between adjacent drivers)
  let closestGap = Infinity;
  let closestPair = null;
  for (let i = 0; i < drivers.length - 1; i++) {
    const gap = drivers[i].points - drivers[i + 1].points;
    if (gap >= 0 && gap < closestGap) {
      closestGap = gap;
      closestPair = [drivers[i], drivers[i + 1]];
    }
  }

  // 2. Highest race wins
  const maxWins = Math.max(...drivers.map(d => d.wins), 0);
  const winLeaders = drivers.filter(d => d.wins === maxWins && d.wins > 0);

  // 3. Win Dominance Share (% of all wins won by the leader)
  const totalWins = drivers.reduce((sum, d) => sum + d.wins, 0);
  const winShare = totalWins > 0 && winLeaders.length ? ((winLeaders[0].wins / totalWins) * 100).toFixed(0) : 0;

  // 4. Equal points / tied drivers
  const tiesCount = drivers.filter((d, i, arr) => 
    arr.some((other, j) => i !== j && other.points === d.points && d.points > 0)
  ).length;

  grid.innerHTML = `
    <article class="champ-stat-card">
      <div class="champ-stat-card__head">
        ${icon('swords', 'i-sm')}Closest Points Battle
      </div>
      <div class="champ-stat-card__val">
        ${closestPair ? `${closestGap} <span style="font-size:var(--fs-sm);color:var(--text-secondary)">pts gap</span>` : '–'}
      </div>
      <p class="champ-stat-card__sub">
        ${closestPair ? `P${closestPair[0].position} ${closestPair[0].code} vs P${closestPair[1].position} ${closestPair[1].code}` : 'No battles detected'}
      </p>
    </article>

    <article class="champ-stat-card">
      <div class="champ-stat-card__head">
        ${icon('flag', 'i-sm')}Most Race Wins
      </div>
      <div class="champ-stat-card__val">
        ${winLeaders.length ? `${winLeaders[0].wins} <span style="font-size:var(--fs-sm);color:var(--text-secondary)">victories</span>` : '0 wins'}
      </div>
      <p class="champ-stat-card__sub">
        ${winLeaders.length ? winLeaders.map(d => `${d.code} (${teamOf(d.teamId).short})`).join(', ') : 'No recorded victories'}
      </p>
    </article>

    <article class="champ-stat-card">
      <div class="champ-stat-card__head">
        ${icon('pie-chart', 'i-sm')}Victory Share
      </div>
      <div class="champ-stat-card__val">
        ${winShare}%
      </div>
      <p class="champ-stat-card__sub">
        ${winLeaders.length ? `${winLeaders[0].code} won ${winLeaders[0].wins} of ${totalWins} completed races` : 'Across active grid'}
      </p>
    </article>

    <article class="champ-stat-card">
      <div class="champ-stat-card__head">
        ${icon('equal', 'i-sm')}Tied Drivers
      </div>
      <div class="champ-stat-card__val">
        ${tiesCount} <span style="font-size:var(--fs-sm);color:var(--text-secondary)">on equal pts</span>
      </div>
      <p class="champ-stat-card__sub">
        Decided by countback (highest finish position)
      </p>
    </article>
  `;

  refreshIcons();
}

// ===========================================================================
// Main Loader Pipeline
// ===========================================================================
async function loadAllData() {
  const content = $('#page-content');
  if (!content) return;

  // Set skeletons in place
  $('#champ-kpi-ribbon')?.setAttribute('aria-busy', 'true');
  $('#podium-battle')?.setAttribute('aria-busy', 'true');
  const tableContainer = $('#standings-table-container');
  if (tableContainer) {
    tableContainer.innerHTML = '<div class="skeleton" style="height:380px;border-radius:0"></div>';
  }

  try {
    const [driversRes, constructorsRes, summaryRes] = await Promise.all([
      api.getDriverStandings(currentSeason),
      api.getConstructorStandings(currentSeason),
      api.getSeasonSummary(currentSeason),
    ]);

    driverData = driversRes.data || [];
    constructorData = constructorsRes.data || [];
    seasonSummaryData = summaryRes.data || null;
    currentMeta = driversRes.meta;

    updateHeaderMeta(currentMeta);
    renderOverviewKPIs(driverData, constructorData, seasonSummaryData);
    renderPodiumBattle(driverData);
    renderStandingsTable();
    renderPointsChart();
    renderSeasonStats(driverData, constructorData);
  } catch (err) {
    console.error('Failed to load championship data', err);
    updateHeaderMeta({ source: 'error' });
    if (tableContainer) {
      renderError(tableContainer, err, () => loadAllData());
    }
  }
}

// ===========================================================================
// Default Export
// ===========================================================================
export default async function init() {
  currentSeason = getSeason();
  await setupSeasonSelector();
  setupToolbarEvents();
  setupChartTabEvents();
  await loadAllData();
}
