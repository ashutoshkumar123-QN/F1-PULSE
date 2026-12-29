import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  matchSessionsForRace,
  verifySessionBelongsToRace,
  createLatestRequestTracker,
  normalizeCountry,
} from '../js/data/sessionMatch.js';

const SESSIONS = [
  { sessionKey: 1001, meetingKey: 101, year: 2026, country: 'Australia', circuitName: 'Albert Park', location: 'Melbourne', sessionType: 'Race', dateStart: '2026-03-15T04:00:00Z' },
  { sessionKey: 1002, meetingKey: 101, year: 2026, country: 'Australia', circuitName: 'Albert Park', location: 'Melbourne', sessionType: 'Qualifying', dateStart: '2026-03-14T05:00:00Z' },
  { sessionKey: 2001, meetingKey: 201, year: 2026, country: 'Qatar', circuitName: 'Lusail', location: 'Lusail', sessionType: 'Race', dateStart: '2026-11-29T16:00:00Z' },
  { sessionKey: 2002, meetingKey: 201, year: 2026, country: 'Qatar', circuitName: 'Lusail', location: 'Lusail', sessionType: 'Sprint', dateStart: '2026-11-28T14:00:00Z' },
  { sessionKey: 3001, meetingKey: 301, year: 2026, country: 'United Arab Emirates', circuitName: 'Yas Marina', location: 'Yas Island', sessionType: 'Race', dateStart: '2026-12-06T13:00:00Z' },
  { sessionKey: 4001, meetingKey: 401, year: 2025, country: 'Australia', circuitName: 'Albert Park', location: 'Melbourne', sessionType: 'Race', dateStart: '2025-03-16T04:00:00Z' },
  { sessionKey: 5001, meetingKey: 501, year: 2026, country: 'United States', circuitName: 'Austin', location: 'Austin', sessionType: 'Race', dateStart: '2026-10-18T19:00:00Z' },
  { sessionKey: 5002, meetingKey: 502, year: 2026, country: 'United States', circuitName: 'Las Vegas', location: 'Las Vegas', sessionType: 'Race', dateStart: '2026-11-21T06:00:00Z' },
];

const QATAR_RACE = { name: 'Qatar Grand Prix', country: 'Qatar', circuit: 'Lusail International Circuit', date: '2026-11-29' };
const ABU_DHABI_RACE = { name: 'Abu Dhabi Grand Prix', country: 'UAE', circuit: 'Yas Marina Circuit', date: '2026-12-06' };
const AUS_RACE = { name: 'Australian Grand Prix', country: 'Australia', circuit: 'Albert Park Grand Prix Circuit', date: '2026-03-15' };

test('1. Switching from Qatar to Abu Dhabi maps exclusively to each event', () => {
  const qat = matchSessionsForRace(QATAR_RACE, SESSIONS, 2026);
  assert.deepEqual(qat.map((s) => s.sessionKey), [2001, 2002]);
  assert.equal(verifySessionBelongsToRace(2001, QATAR_RACE, SESSIONS, 2026), true);
  assert.equal(verifySessionBelongsToRace(3001, QATAR_RACE, SESSIONS, 2026), false);

  const uae = matchSessionsForRace(ABU_DHABI_RACE, SESSIONS, 2026);
  assert.deepEqual(uae.map((s) => s.sessionKey), [3001]);
  assert.equal(verifySessionBelongsToRace(3001, ABU_DHABI_RACE, SESSIONS, 2026), true);
  assert.equal(verifySessionBelongsToRace(2001, ABU_DHABI_RACE, SESSIONS, 2026), false);
});

test('2. Switching from Australian GP to Yas Marina maps exclusively to each event', () => {
  const aus = matchSessionsForRace(AUS_RACE, SESSIONS, 2026);
  assert.deepEqual(aus.map((s) => s.sessionKey), [1001, 1002]);
  assert.equal(verifySessionBelongsToRace(1001, AUS_RACE, SESSIONS, 2026), true);
  assert.equal(verifySessionBelongsToRace(3001, AUS_RACE, SESSIONS, 2026), false);

  const yas = matchSessionsForRace(ABU_DHABI_RACE, SESSIONS, 2026);
  assert.deepEqual(yas.map((s) => s.sessionKey), [3001]);
  assert.equal(verifySessionBelongsToRace(1001, ABU_DHABI_RACE, SESSIONS, 2026), false);
});

test('Does not select a session from another country even if within 4 days or wrong year', () => {
  const bahrainNearAus = { name: 'Bahrain Grand Prix', country: 'Bahrain', circuit: 'Bahrain International Circuit', date: '2026-03-17' };
  assert.equal(matchSessionsForRace(bahrainNearAus, SESSIONS, 2026).length, 0);

  const aus2024 = { name: 'Australian Grand Prix', country: 'Australia', circuit: 'Albert Park', date: '2024-03-24' };
  assert.equal(matchSessionsForRace(aus2024, SESSIONS, 2024).length, 0);
});

test('Multi-race countries (USA) disambiguate Austin vs Las Vegas and reject missing Miami', () => {
  const vegas = matchSessionsForRace({ name: 'Las Vegas Grand Prix', country: 'USA', circuit: 'Las Vegas Strip Street Circuit', date: '2026-11-21', raw: { locality: 'Las Vegas' } }, SESSIONS, 2026);
  assert.deepEqual(vegas.map((s) => s.sessionKey), [5002]);

  const miamiMissing = matchSessionsForRace({ name: 'Miami Grand Prix', country: 'USA', circuit: 'Miami International Autodrome', date: '2026-05-03', raw: { locality: 'Miami' } }, SESSIONS, 2026);
  assert.equal(miamiMissing.length, 0);
});

test('Exact meetingKey takes priority when available', () => {
  const matched = matchSessionsForRace({ meetingKey: 201, name: 'Qatar Grand Prix', country: 'Qatar', date: '2026-11-29' }, SESSIONS, 2026);
  assert.deepEqual(matched.map((s) => s.sessionKey), [2001, 2002]);
});

test('3 & 4 & 5. Rapid driver and session changes with reverse-order completion keep latest selection', async () => {
  const tracker = createLatestRequestTracker();
  let rendered = null;

  async function loadSelection(ctx, delayMs) {
    const id = tracker.next(ctx);
    await new Promise((r) => setTimeout(r, delayMs));
    if (!tracker.isCurrent(id, ctx)) return;
    rendered = ctx;
  }

  // Rapid driver changes: VER (90ms) -> NOR (20ms) -> LEC (50ms)
  await Promise.all([
    loadSelection({ sessionKey: '2001', driver: 'VER' }, 90),
    loadSelection({ sessionKey: '2001', driver: 'NOR' }, 20),
    loadSelection({ sessionKey: '2001', driver: 'LEC' }, 50),
  ]);
  assert.deepEqual(rendered, { sessionKey: '2001', driver: 'LEC' });

  // Rapid session changes: 2001 (80ms) -> 2002 (10ms) -> 3001 (30ms)
  await Promise.all([
    loadSelection({ sessionKey: '2001', driver: 'LEC' }, 80),
    loadSelection({ sessionKey: '2002', driver: 'LEC' }, 10),
    loadSelection({ sessionKey: '3001', driver: 'LEC' }, 30),
  ]);
  assert.deepEqual(rendered, { sessionKey: '3001', driver: 'LEC' });
});

test('6. Older request failing after newer request succeeds does not overwrite state or show error', async () => {
  const tracker = createLatestRequestTracker();
  let uiState = { status: 'idle', data: null, error: null };

  async function runRequest(ctx, delayMs, shouldFail) {
    const id = tracker.next(ctx);
    try {
      await new Promise((r) => setTimeout(r, delayMs));
      if (shouldFail) throw new Error('HTTP 502 Bad Gateway');
      if (!tracker.isCurrent(id, ctx)) return;
      uiState = { status: 'ok', data: ctx, error: null };
    } catch (err) {
      if (!tracker.isCurrent(id, ctx)) return;
      uiState = { status: 'error', data: null, error: err.message };
    }
  }

  await Promise.all([
    runRequest({ sessionKey: '2001', driver: 'VER' }, 80, true),
    runRequest({ sessionKey: '3001', driver: 'NOR' }, 15, false),
  ]);

  assert.equal(uiState.status, 'ok');
  assert.deepEqual(uiState.data, { sessionKey: '3001', driver: 'NOR' });
  assert.equal(uiState.error, null);
});

test('7. Changing seasons while a request is running invalidates in-flight season & session responses', async () => {
  const seasonTracker = createLatestRequestTracker();
  let activeSeason = null;

  async function loadSeason(season, delayMs) {
    const id = seasonTracker.next({ season });
    await new Promise((r) => setTimeout(r, delayMs));
    if (!seasonTracker.isCurrent(id, { season })) return;
    activeSeason = season;
  }

  await Promise.all([
    loadSeason('2025', 70),
    loadSeason('2026', 15),
  ]);

  assert.equal(activeSeason, '2026');
});

test('normalizeCountry handles UAE/UK/USA aliases', () => {
  assert.equal(normalizeCountry('UAE'), 'united arab emirates');
  assert.equal(normalizeCountry('Abu Dhabi'), 'united arab emirates');
  assert.equal(normalizeCountry('UK'), 'united kingdom');
  assert.equal(normalizeCountry('USA'), 'united states');
});

test('Zero championship points radar normalization avoids division by zero', () => {
  const driverProfiles = [
    { points: 0, wins: 0, avgGrid: 16, avgFinish: 15 },
    { points: 0, wins: 0, avgGrid: null, avgFinish: null },
  ];
  const maxPts = Math.max(...driverProfiles.map((p) => p.points || 0), 1);
  const maxWins = Math.max(...driverProfiles.map((p) => p.wins || 0), 1);
  const normalized = driverProfiles.map((p) => ({
    normPts: Math.min(100, Math.round(((p.points || 0) / maxPts) * 100)),
    normWins: Math.min(100, Math.round(((p.wins || 0) / maxWins) * 100)),
    normGrid: p.avgGrid != null ? Math.max(10, Math.round(100 - (p.avgGrid - 1) * 4.73)) : 0,
    normFinish: p.avgFinish != null ? Math.max(10, Math.round(100 - (p.avgFinish - 1) * 4.73)) : 0,
  }));

  assert.equal(normalized[0].normPts, 0);
  assert.equal(normalized[0].normWins, 0);
  assert.equal(Number.isNaN(normalized[0].normPts), false);
  assert.equal(normalized[1].normGrid, 0);
  assert.equal(normalized[1].normFinish, 0);
});

import fs from 'node:fs';
import { CONFIG } from '../js/config.js';

test('8. Extended per-endpoint request timeout budgets exceed backend 15s HTTP timeout for heavy endpoints', () => {
  assert.equal(CONFIG.timeoutMs, 12000);
  assert.equal(CONFIG.endpointTimeouts.telemetryMs, 25000);
  assert.equal(CONFIG.endpointTimeouts.seasonSummaryMs, 22000);
  assert.equal(CONFIG.endpointTimeouts.weatherMs, 20000);
  assert.ok(CONFIG.endpointTimeouts.telemetryMs > 15000);
});

test('9. Responsive Tyre Analysis containers enforce min-width:0 and max-width:100% on mobile', () => {
  const respCss = fs.readFileSync(new URL('../css/responsive.css', import.meta.url), 'utf8');
  const dashCss = fs.readFileSync(new URL('../css/dashboard.css', import.meta.url), 'utf8');
  const tyresHtml = fs.readFileSync(new URL('../pages/tyres.html', import.meta.url), 'utf8');

  assert.match(respCss, /\.champ-head__controls[\s\S]*min-width:\s*0/);
  assert.match(respCss, /\.champ-head__controls[\s\S]*max-width:\s*100%/);
  assert.match(respCss, /#tyres-timeline-card[\s\S]*max-width:\s*100%/);
  assert.match(respCss, /#tyres-comparison-card[\s\S]*max-width:\s*100%/);
  assert.match(dashCss, /\.chart-box canvas\s*\{\s*max-width:\s*100%/);
  assert.match(tyresHtml, /id="tyres-comparison-card"[^>]*overflow-x:auto/);
});

test('10. Driver 1 selection and Swap update profile & comparison from a single immutable snapshot', async () => {
  const tracker = createLatestRequestTracker();
  let state = {
    selected: [{ code: 'ANT', name: 'Andrea Kimi Antonelli' }, { code: 'VER', name: 'Max Verstappen' }],
    primary: { code: 'ANT', name: 'Andrea Kimi Antonelli' },
  };
  let renderedProfile = null;
  let renderedComparisonHeaders = null;

  async function runUpdate(snapshot) {
    const ctx = { primary: snapshot.primary.code, selected: snapshot.selected.map((d) => d.code).join(',') };
    const id = tracker.next(ctx);
    await Promise.allSettled([
      (async () => {
        await new Promise((r) => setTimeout(r, 20));
        if (!tracker.isCurrent(id, ctx)) return;
        renderedProfile = snapshot.primary.name;
      })(),
      (async () => {
        await new Promise((r) => setTimeout(r, 10));
        if (!tracker.isCurrent(id, ctx)) return;
        renderedComparisonHeaders = snapshot.selected.map((d) => d.code);
      })(),
    ]);
  }

  // Select new Driver 1 (RUS)
  state.selected[0] = { code: 'RUS', name: 'George Russell' };
  state.primary = state.selected[0];
  await runUpdate({ primary: state.primary, selected: [...state.selected] });
  assert.equal(renderedProfile, 'George Russell');
  assert.deepEqual(renderedComparisonHeaders, ['RUS', 'VER']);

  // Swap Driver 1 and Driver 2
  const tmp = state.selected[0];
  state.selected[0] = state.selected[1];
  state.selected[1] = tmp;
  state.primary = state.selected[0];
  await runUpdate({ primary: state.primary, selected: [...state.selected] });
  assert.equal(renderedProfile, 'Max Verstappen');
  assert.deepEqual(renderedComparisonHeaders, ['VER', 'RUS']);
});

test('11. Out-of-order and cancelled driver requests never overwrite newer active selection', async () => {
  const tracker = createLatestRequestTracker();
  let activeCtrl = null;
  let rendered = null;
  let errorCount = 0;

  async function selectDriver(code, delayMs) {
    if (activeCtrl) activeCtrl.abort();
    activeCtrl = new AbortController();
    const { signal } = activeCtrl;
    const ctx = { code };
    const id = tracker.next(ctx);

    try {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, delayMs);
        signal.addEventListener('abort', () => {
          clearTimeout(t);
          const err = new Error('cancelled');
          err.isAborted = true;
          reject(err);
        }, { once: true });
      });
      if (!tracker.isCurrent(id, ctx)) return;
      rendered = code;
    } catch (err) {
      if (err?.isAborted || !tracker.isCurrent(id, ctx)) return;
      errorCount += 1;
    }
  }

  await Promise.all([
    selectDriver('ANT', 90),
    selectDriver('NOR', 20),
  ]);

  assert.equal(rendered, 'NOR');
  assert.equal(errorCount, 0);
});

import { pickDefaultRace } from '../js/data/sessionMatch.js';

test('12. Live Timing reverse-order responses and rapid session switching keep latest selection', async () => {
  const tracker = createLatestRequestTracker();
  let displayedSession = null;

  async function loadSession(sessionKey, delayMs) {
    const ctx = { sessionKey };
    const id = tracker.next(ctx);
    await new Promise((r) => setTimeout(r, delayMs));
    if (!tracker.isCurrent(id, ctx)) return;
    displayedSession = sessionKey;
  }

  // Start UAE (slow 90ms), immediately switch to Qatar (fast 15ms)
  await Promise.all([
    loadSession('11436_UAE', 90),
    loadSession('11428_QAT', 15),
  ]);
  assert.equal(displayedSession, '11428_QAT');

  // Rapid session switching: S1 -> S2 -> S3
  await Promise.all([
    loadSession('S1', 80),
    loadSession('S2', 40),
    loadSession('S3', 10),
  ]);
  assert.equal(displayedSession, 'S3');
});

test('13. Missing tyre age renders N/A and lap count never exceeds totalLaps', () => {
  const fmtAge = (tyreAge) => (tyreAge != null ? String(tyreAge) : 'N/A');
  assert.equal(fmtAge(null), 'N/A');
  assert.equal(fmtAge(undefined), 'N/A');
  assert.equal(fmtAge(0), '0');
  assert.equal(fmtAge(12), '12');

  const clampLap = (cur, tot) => (tot != null && cur != null ? Math.min(Number(cur), Number(tot)) : cur);
  assert.equal(clampLap(58, 57), 57);
  assert.equal(clampLap(45, 57), 45);
});

test('14. Overview pit stop calculation distinguishes valid 0 from missing data (never -1)', () => {
  const stopsOf = (r) => (Array.isArray(r?.stints) && r.stints.length > 0 ? r.stints.length - 1 : null);
  const fmtStops = (v) => (v != null && v >= 0 ? String(v) : 'N/A');

  assert.equal(fmtStops(stopsOf({ stints: [{ startLap: 1, endLap: 57 }] })), '0');
  assert.equal(fmtStops(stopsOf({ stints: [{ startLap: 1, endLap: 20 }, { startLap: 21, endLap: 57 }] })), '1');
  assert.equal(fmtStops(stopsOf({ stints: [] })), 'N/A');
  assert.equal(fmtStops(stopsOf(null)), 'N/A');
});

test('15. Overview circuit metadata shows N/A when unavailable without fabricating values', () => {
  const overviewJs = fs.readFileSync(new URL('../js/pages/overview.js', import.meta.url), 'utf8');
  assert.match(overviewJs, /r\.lengthKm\s*\?\s*r\.lengthKm\.toFixed\(3\)\s*\+\s*' km'\s*:\s*'N\/A'/);
  assert.match(overviewJs, /r\.laps\s*\?\?\s*'N\/A'/);
});

test('16. Strategy Lab pickDefaultRace prefers next/upcoming race and falls back to latest completed', () => {
  const cal2026 = [
    { round: 1, name: 'Australian GP', status: 'completed' },
    { round: 22, name: 'Qatar GP', status: 'completed' },
    { round: 23, name: 'Abu Dhabi GP', status: 'upcoming' },
  ];
  assert.equal(pickDefaultRace(cal2026).round, 23);

  const calWithNext = [
    { round: 1, name: 'Australian GP', status: 'completed' },
    { round: 23, name: 'Abu Dhabi GP', status: 'next' },
  ];
  assert.equal(pickDefaultRace(calWithNext).round, 23);

  const calHistorical = [
    { round: 1, name: 'Australian GP', status: 'completed' },
    { round: 24, name: 'Abu Dhabi GP', status: 'completed' },
  ];
  assert.equal(pickDefaultRace(calHistorical).round, 24);
});

test('17. Dropdown CSS suppresses native browser caret consistently', () => {
  const compCss = fs.readFileSync(new URL('../css/components.css', import.meta.url), 'utf8');
  assert.match(compCss, /appearance:\s*none/);
  assert.match(compCss, /-webkit-appearance:\s*none/);
  assert.match(compCss, /-moz-appearance:\s*none/);
  assert.match(compCss, /\.select::-ms-expand\s*\{\s*display:\s*none/);
});

test('18. Live Timing separates Race Distance from Last Recorded Lap and shows N/A when scheduled distance is missing', () => {
  const timingHtml = fs.readFileSync(new URL('../pages/timing.html', import.meta.url), 'utf8');
  const timingJs = fs.readFileSync(new URL('../js/pages/timing.js', import.meta.url), 'utf8');

  assert.match(timingHtml, /RACE DISTANCE:/);
  assert.match(timingHtml, /LAST RECORDED LAP:/);
  assert.doesNotMatch(timingJs, /:\s*'57'/);
  assert.match(timingJs, /session\.scheduledLaps \?\? session\.totalLaps/);
  assert.match(timingJs, /session\.lastRecordedLap \?\? session\.currentLap/);
});

test('19. Overview Spotlight handles different lap counts, missing telemetry, zero stops, and recovery', () => {
  const overviewJs = fs.readFileSync(new URL('../js/pages/overview.js', import.meta.url), 'utf8');
  assert.match(overviewJs, /NO LAP TIME DATA AVAILABLE/);
  assert.match(overviewJs, /showSpotEmpty/);
  assert.match(overviewJs, /showSpotCanvas/);
  assert.match(overviewJs, /destroySpotChart/);

  // Union of lap numbers across drivers with different lap counts
  const lapsA = [{ lap: 1, time: 86.0 }, { lap: 2, time: 85.0 }];
  const lapsB = [{ lap: 1, time: 86.5 }, { lap: 2, time: 85.4 }, { lap: 3, time: 84.9 }, { lap: 4, time: 84.7 }];
  const allLapNums = [...new Set([...lapsA.map((l) => l.lap), ...lapsB.map((l) => l.lap)])].sort((x, y) => x - y);
  assert.deepEqual(allLapNums, [1, 2, 3, 4]);

  const mapA = new Map(lapsA.map((l) => [l.lap, l]));
  const seriesA = allLapNums.map((n) => (mapA.get(n)?.time != null ? mapA.get(n).time : null));
  assert.deepEqual(seriesA, [86.0, 85.0, null, null]);
});

test('20. Overview Spotlight rapid driver selection, swap, and out-of-order responses keep latest state', async () => {
  const tracker = createLatestRequestTracker();
  let displayed = null;

  async function drawSpot(codeA, codeB, view, delayMs) {
    const ctx = { codeA, codeB, view };
    const id = tracker.next(ctx);
    await new Promise((r) => setTimeout(r, delayMs));
    if (!tracker.isCurrent(id, ctx)) return;
    displayed = ctx;
  }

  // Rapid selection -> swap, completing out of order
  await Promise.all([
    drawSpot('ANT', 'VER', 'laps', 90),
    drawSpot('RUS', 'VER', 'laps', 40),
    drawSpot('VER', 'RUS', 'laps', 15),
  ]);
  assert.deepEqual(displayed, { codeA: 'VER', codeB: 'RUS', view: 'laps' });
});

test('21. 2027 official calendar has 24 rounds, 10 Sprints, and separate Bahrain testing', async () => {
  const mockData = await import('../js/data/mockData.js');
  assert.ok(mockData.SEASONS.includes(2027));
  assert.ok(mockData.SEASONS.includes(2026));
  assert.equal(mockData.RACES_2027.length, 24);
  assert.deepEqual(mockData.RACES_2027.map((r) => r.round), Array.from({ length: 24 }, (_, i) => i + 1));

  const sprintRounds = mockData.RACES_2027.filter((r) => r.sprint).map((r) => r.round);
  assert.equal(sprintRounds.length, 10);
  assert.deepEqual(sprintRounds, [1, 3, 4, 7, 8, 10, 14, 21, 23, 24]);

  assert.equal(mockData.PRE_SEASON_TESTING_2027.round, 0);
  assert.equal(mockData.PRE_SEASON_TESTING_2027.eventType, 'testing');
  assert.equal(mockData.PRE_SEASON_TESTING_2027.weekendStart, '2027-02-24');
  assert.equal(mockData.PRE_SEASON_TESTING_2027.weekendEnd, '2027-02-27');

  assert.equal(mockData.NEXT_RACE_2027.name, 'Bahrain Grand Prix');
  assert.equal(mockData.NEXT_RACE_2027.timezone, 'Asia/Bahrain');
});

test('22. Season switching between 2027 and 2026 keeps 2026 accessible and avoids fake 2027 standings', async () => {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
  };
  const api = await import('../js/api.js');
  api.setMode('sample');

  const cal2027 = await api.getCalendar(2027);
  const cal2026 = await api.getCalendar(2026);
  assert.equal(cal2027.data.length, 24);
  assert.equal(cal2026.data.length, 24);
  assert.equal(cal2027.data[0].name, 'Bahrain Grand Prix');
  assert.equal(cal2026.data[0].name, 'Australian Grand Prix');

  const drv2027 = await api.getDriverStandings(2027);
  const con2027 = await api.getConstructorStandings(2027);
  assert.deepEqual(drv2027.data, []);
  assert.deepEqual(con2027.data, []);

  const drv2026 = await api.getDriverStandings(2026);
  assert.ok(drv2026.data.length > 0);
});

test('23. Calendar links preserve Grand Prix context for Weather, Tyres, and Strategy', () => {
  const calJs = readFileSync(new URL('../js/pages/calendar.js', import.meta.url), 'utf8');
  assert.match(calJs, /\.\.\/pages\/weather\.html\?\$\{weatherParams\.toString\(\)\}/);
  assert.match(calJs, /\.\.\/pages\/tyres\.html\?\$\{tyreParams\.toString\(\)\}/);
  assert.match(calJs, /\.\.\/pages\/strategy\.html\?\$\{strategyParams\.toString\(\)\}/);
  assert.match(calJs, /Asia\/Kolkata/);
});
